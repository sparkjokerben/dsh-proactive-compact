/** Model-facing proactive_compact tool over the agent's compaction backend. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { classifyCompactionError, resolveCompaction } from './compaction.js'
import type { FocusBridge } from './focus.js'
import { FOCUS_MAX_CHARS } from './focus.js'
import type { PreviewGate } from './gate.js'
import { StepPreviewGate } from './gate.js'
import { readContextUsage } from './usage.js'

export const TOOL_NAME = 'proactive_compact'
export const HANDOFF_MAX_CHARS = 2000

const DESCRIPTION = 'When you believe that a small phase of the task has just been completed, '
  + 'or that the previous context is full of noise, '
  + 'and the context whose details need to be preserved '
  + '(such as the complete plan, key decisions, etc.) has already been persisted to disk, '
  + 'you can call this tool to condense the previous conversation history into a summary, '
  + 'thereby reducing context pollution and context usage.'

const FOCUS_DESCRIPTION = 'The key points to focus on when generating this summary '
  + '(at most 1000 characters, optional).'

const HANDOFF_DESCRIPTION = 'The task to continue after this compaction. '
  + 'After a summary is successfully created, '
  + 'this text will be appended at the end in the form of `Resume:` '
  + '(at most 2000 characters, optional).'

const NOTHING_TO_COMPACT = 'No summary was created because no safe compactable range was available. '
  + 'Oversized tool results may still have been truncated.'

const BUSY = 'Another context compaction is already running, '
  + 'so this call did not create a summary.'

/** The prompt shared by every preview that creates no summary. */
const PREVIEW_SUFFIX = `This is a pre-compaction confirmation; no summary was created. If you confirm the compaction, call ${TOOL_NAME} again immediately; if compaction is unnecessary, simply ignore this.`

/** Arguments the model may supply; arguments are not registry-validated without defineTool. */
interface ToolArgs {
  readonly handoff?: unknown
  readonly focus?: unknown
}

/** Canonical tool result; the message is derived from these fields. */
interface ToolOutcome {
  readonly status: 'preview' | 'compacted' | 'unchanged'
  readonly message: string
  /** Estimated tokens the next request would carry. */
  readonly usedTokens?: number
  /** Route context capacity, when the provider reports one. */
  readonly contextWindow?: number
  /** `usedTokens` as a rounded percentage of `contextWindow`. */
  readonly percent?: number
  /** Conversation items replaced by the summary. */
  readonly shadowedItems?: number
  /** Estimated tokens of the replaced items. */
  readonly shadowedTokens?: number
  /** Resume note carried into the compaction result. */
  readonly handoff?: string
  /** Why no summary was created. */
  readonly reason?: 'no-range' | 'busy'
  /** Set when the compaction call overrides preview arguments. */
  readonly warning?: string
}

type ToolFacts = Omit<ToolOutcome, 'message'>

/** Per-call capability choices for one tool definition. */
export interface ToolOptions {
  /** Expose and forward the summary-guidance parameter. */
  readonly focus?: boolean
  /** Deployment-level summary guidance appended to supported compactions. */
  readonly instruction?: string
  /** Guidance window used when `focus` is enabled. */
  readonly bridge?: FocusBridge
  /** Step-scoped preview gate; a per-context gate is created when omitted. */
  readonly gate?: PreviewGate
}

/** Read only plain-object arguments, tolerating malformed JSON from the model. */
function readArgs(raw: unknown): ToolArgs {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as ToolArgs : {}
}

/** Validate and normalize the optional resume note. */
function readHandoff(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new Error(`invalid handoff: expected a string of at most ${HANDOFF_MAX_CHARS} characters`)
  }
  const handoff = raw.trim()
  if (handoff.length > HANDOFF_MAX_CHARS) {
    throw new Error(`invalid handoff: expected at most ${HANDOFF_MAX_CHARS} characters, got ${handoff.length}`)
  }
  return handoff.length === 0 ? undefined : handoff
}

/** Validate and normalize the optional summary emphasis. */
function readFocus(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new Error(`invalid focus: expected a string of at most ${FOCUS_MAX_CHARS} characters`)
  }
  const focus = raw.trim()
  if (focus.length > FOCUS_MAX_CHARS) {
    throw new Error(`invalid focus: expected at most ${FOCUS_MAX_CHARS} characters, got ${focus.length}`)
  }
  return focus.length === 0 ? undefined : focus
}

const tokenFormat = new Intl.NumberFormat('en-US')

/** Group token counts for readability. */
function formatTokens(value: number): string {
  return tokenFormat.format(value)
}

/** Compose the outcome prose from the canonical fields alone. */
function baseMessage(facts: ToolFacts): string {
  if (facts.status === 'preview') {
    if (facts.usedTokens === undefined) {
      return `Context usage is currently unavailable. ${PREVIEW_SUFFIX}`
    }
    const used = `about ${formatTokens(facts.usedTokens)}`
    if (facts.contextWindow === undefined) {
      return `Current context: ${used} tokens; the context window size is currently unavailable and is typically 1M. ${PREVIEW_SUFFIX}`
    }
    const percent = facts.percent ?? Math.round((facts.usedTokens / facts.contextWindow) * 100)
    return `Current context: ${used} / ${formatTokens(facts.contextWindow)} tokens used (${percent}%). ${PREVIEW_SUFFIX}`
  }
  if (facts.status === 'compacted') {
    const items = facts.shadowedItems ?? 0
    const tokens = facts.shadowedTokens ?? 0
    const summary = `Earlier conversation history (${items} conversation items, approximately ${tokens} tokens) has been condensed into a summary. Do not treat the summary as truth; key facts still need to be re-verified.`
    return facts.handoff === undefined ? summary : `${summary}\n\nResume: ${facts.handoff}`
  }
  return facts.reason === 'busy' ? BUSY : NOTHING_TO_COMPACT
}

/** Attach the presentation text to a canonical outcome. */
function withMessage(facts: ToolFacts): ToolOutcome {
  return { ...facts, message: baseMessage(facts) + (facts.warning === undefined ? '' : `\n\nWarning: ${facts.warning}`) }
}

/** Extract the result message a canonical value carries. */
function readMessage(value: unknown): string {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const message = (value as { readonly message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return ''
}

/**
 * Build the tool for one plugin context.
 * @param ctx - host context used to resolve the agent's compaction backend.
 * @param options - whether this definition exposes summary guidance.
 * @returns the registry-ready tool definition.
 */
export function createTool(ctx: Context, options: ToolOptions = {}): ToolDefinition {
  const focusEnabled = options.focus === true
  const gate = options.gate ?? new StepPreviewGate(ctx)
  return {
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        handoff: { type: 'string', maxLength: HANDOFF_MAX_CHARS, description: HANDOFF_DESCRIPTION },
        ...focusEnabled
          ? { focus: { type: 'string', maxLength: FOCUS_MAX_CHARS, description: FOCUS_DESCRIPTION } }
          : {},
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['preview', 'compacted', 'unchanged'] },
          message: { type: 'string' },
          usedTokens: { type: 'number', description: 'Estimated tokens the next request would carry.' },
          contextWindow: { type: 'number', description: 'Route context capacity, when reported.' },
          percent: { type: 'number', description: 'usedTokens as a rounded percentage of contextWindow.' },
          shadowedItems: { type: 'number', description: 'Conversation items replaced by the summary.' },
          shadowedTokens: { type: 'number', description: 'Estimated tokens of the replaced items.' },
          handoff: { type: 'string', description: 'Resume note carried into the compaction result.' },
          reason: { type: 'string', enum: ['no-range', 'busy'], description: 'Why no summary was created.' },
          warning: { type: 'string', description: 'Set when the compaction call overrides preview arguments.' },
        },
        required: ['status', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: readMessage(value) }],
    },
    async execute(args: unknown, exec: ToolRunContext): Promise<ToolOutcome> {
      const parsed = readArgs(args)
      const handoff = readHandoff(parsed.handoff)
      const focus = focusEnabled ? readFocus(parsed.focus) : undefined
      const agent = exec.agent
      if (agent === undefined) throw new Error(`${TOOL_NAME} requires a calling agent`)

      const draft = gate.confirm(agent.session)
      if (draft === undefined) {
        gate.preview(agent.session, {
          ...handoff === undefined ? {} : { handoff },
          ...focus === undefined ? {} : { focus },
        })
        const usage = readContextUsage(ctx, agent)
        return withMessage({
          status: 'preview',
          ...usage === undefined
            ? {}
            : {
                usedTokens: usage.usedTokens,
                ...usage.contextWindow === undefined
                  ? {}
                  : {
                      contextWindow: usage.contextWindow,
                      percent: Math.round((usage.usedTokens / usage.contextWindow) * 100),
                    },
              },
        })
      }

      const resolvedHandoff = handoff ?? draft.handoff
      const resolvedFocus = focus ?? draft.focus
      const overridden = [
        ...(handoff !== undefined && draft.handoff !== undefined && handoff !== draft.handoff ? ['handoff'] : []),
        ...(focus !== undefined && draft.focus !== undefined && focus !== draft.focus ? ['focus'] : []),
      ]
      const warning = overridden.length === 0
        ? undefined
        : `This call overrides the preview for ${overridden.join(' and ')}.`

      const engine = resolveCompaction(ctx, agent)
      if (engine === undefined) throw new Error(`${TOOL_NAME} requires a mounted compaction backend`)
      const bridge = focusEnabled ? options.bridge : undefined
      const sessionId = bridge === undefined ? undefined : String(agent.session.id)
      const instruction = options.instruction ?? ''
      if (bridge !== undefined && sessionId !== undefined && (resolvedFocus !== undefined || instruction.length > 0)) {
        bridge.remember(sessionId, { instruction, ...resolvedFocus === undefined ? {} : { focus: resolvedFocus } })
      }
      try {
        // The agent is mid-turn, so the idle-only compactNow path is unavailable.
        // The overflow trigger is the seam's only forced reduction below threshold.
        const result = await engine.compactIfNeeded(agent, 'context-overflow', exec.signal)
        if (result === null) {
          return withMessage({
            status: 'unchanged',
            reason: 'no-range',
            ...warning === undefined ? {} : { warning },
          })
        }
        return withMessage({
          status: 'compacted',
          shadowedItems: result.shadowedSeqs.length,
          shadowedTokens: result.shadowedTokenCount,
          ...resolvedHandoff === undefined ? {} : { handoff: resolvedHandoff },
          ...warning === undefined ? {} : { warning },
        })
      } catch (error) {
        if (exec.signal.aborted) throw error
        if (classifyCompactionError(error) === 'busy') {
          return withMessage({
            status: 'unchanged',
            reason: 'busy',
            ...warning === undefined ? {} : { warning },
          })
        }
        throw error
      } finally {
        if (bridge !== undefined && sessionId !== undefined) bridge.forget(sessionId)
      }
    },
  }
}

/** Activation condition: expose the tool only to agents whose composition mounts a backend. */
export function compactionAvailable(ctx: Context): (context: { agent: Agent }) => boolean {
  return ({ agent }) => {
    try {
      return resolveCompaction(ctx, agent) !== undefined
    } catch {
      return false
    }
  }
}
