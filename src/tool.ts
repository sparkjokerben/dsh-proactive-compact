/** Model-facing summary tool over the agent's compaction backend. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { classifyCompactionError, resolveCompaction } from './compaction.js'
import type { FocusBridge } from './focus.js'
import { FOCUS_MAX_CHARS } from './focus.js'

export const TOOL_NAME = 'summary'
export const HANDOFF_MAX_CHARS = 2000

const DESCRIPTION = 'When you are about to enter a new sub-phase or the previous context has become full of noise, '
  + 'you can first persist the parts whose details need to be preserved (such as the complete plan, key decisions, etc.) to disk, '
  + 'and then call this tool to condense the previous conversation history into a summary, '
  + 'so as to reduce context contamination and context usage.'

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

/** Arguments the model may supply; arguments are not registry-validated without defineTool. */
interface ToolArgs {
  readonly handoff?: unknown
  readonly focus?: unknown
}

/** Canonical tool result; the message is derived from these fields. */
interface ToolOutcome {
  readonly status: 'compacted' | 'unchanged'
  readonly message: string
  /** Conversation items replaced by the summary. */
  readonly shadowedItems?: number
  /** Estimated tokens of the replaced items. */
  readonly shadowedTokens?: number
  /** Resume note carried into the compaction result. */
  readonly handoff?: string
  /** Why no summary was created. */
  readonly reason?: 'no-range' | 'busy'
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

/** Compose the outcome prose from the canonical fields alone. */
function baseMessage(facts: ToolFacts): string {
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
  return { ...facts, message: baseMessage(facts) }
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

  const run = async (args: unknown, exec: ToolRunContext): Promise<ToolOutcome> => {
    const parsed = readArgs(args)
    const handoff = readHandoff(parsed.handoff)
    const focus = focusEnabled ? readFocus(parsed.focus) : undefined
    const agent = exec.agent
    if (agent === undefined) throw new Error(`${TOOL_NAME} requires a calling agent`)
    const engine = resolveCompaction(ctx, agent)
    if (engine === undefined) throw new Error(`${TOOL_NAME} requires a mounted compaction backend`)

    const bridge = focusEnabled ? options.bridge : undefined
    const sessionId = bridge === undefined ? undefined : String(agent.session.id)
    const instruction = options.instruction ?? ''
    if (bridge !== undefined && sessionId !== undefined && (focus !== undefined || instruction.length > 0)) {
      bridge.remember(sessionId, { instruction, ...focus === undefined ? {} : { focus } })
    }
    try {
      // The agent is mid-turn, so the idle-only compactNow path is unavailable.
      // The overflow trigger is the seam's only forced reduction below threshold.
      const result = await engine.compactIfNeeded(agent, 'context-overflow', exec.signal)
      if (result === null) {
        return withMessage({ status: 'unchanged', reason: 'no-range' })
      }
      return withMessage({
        status: 'compacted',
        shadowedItems: result.shadowedSeqs.length,
        shadowedTokens: result.shadowedTokenCount,
        ...handoff === undefined ? {} : { handoff },
      })
    } catch (error) {
      if (exec.signal.aborted) throw error
      if (classifyCompactionError(error) === 'busy') {
        return withMessage({ status: 'unchanged', reason: 'busy' })
      }
      throw error
    } finally {
      if (bridge !== undefined && sessionId !== undefined) bridge.forget(sessionId)
    }
  }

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
          status: { type: 'string', enum: ['compacted', 'unchanged'] },
          message: { type: 'string' },
          shadowedItems: { type: 'number', description: 'Conversation items replaced by the summary.' },
          shadowedTokens: { type: 'number', description: 'Estimated tokens of the replaced items.' },
          handoff: { type: 'string', description: 'Resume note carried into the compaction result.' },
          reason: { type: 'string', enum: ['no-range', 'busy'], description: 'Why no summary was created.' },
        },
        required: ['status', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: readMessage(value) }],
    },
    execute: run,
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
