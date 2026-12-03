/**
 * Additional guidance for a compaction summary.
 *
 * The default compaction backend hard-codes its summary prompt and offers no
 * configuration hook. Its summarization call is still visible on the public
 * `llm/stream` waterfall with `purpose: 'compaction'` and the session id, so a
 * scoped bridge appends one extra directive to that call. Only agents whose
 * backend is the shipped basic engine get this capability; other backends keep
 * a tool definition without the guidance parameter.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { resolveCompaction } from './compaction.js'

export const FOCUS_MAX_CHARS = 1000

const BASIC_BACKEND_NAME = 'BasicCompactionEngine'

const GUIDANCE_HEADER = 'The following are the key points to focus on when generating this summary:'

/** Guidance remembered for one compaction attempt. */
export interface FocusGuidance {
  /** Deployment-level instruction from plugin configuration. */
  readonly instruction: string
  /** Per-call emphasis supplied by the model. */
  readonly focus?: string
}

/** Per-session guidance window owned by one plugin instance. */
export interface FocusBridge {
  /** Remember guidance for the session's next compaction summary call. */
  remember(sessionId: string, guidance: FocusGuidance): void
  /** Drop the session's guidance after the compaction attempt settles. */
  forget(sessionId: string): void
}

/** Render the appended directive, or undefined when it carries no guidance. */
export function renderFocusGuidance(guidance: FocusGuidance): string | undefined {
  const parts = [guidance.focus?.trim() ?? '', guidance.instruction.trim()]
    .filter(part => part.length > 0)
  if (parts.length === 0) return undefined
  return `${GUIDANCE_HEADER}\n${parts.map(part => `- ${part}`).join('\n')}`
}

/** Whether the agent's resolved backend is the shipped basic engine (or a subclass). */
export function supportsFocus(ctx: Context, agent: Agent): boolean {
  const engine = resolveCompaction(ctx, agent)
  if (engine === undefined) return false
  let current: object | null = engine
  while (current !== null) {
    const name = (current as { readonly constructor?: { readonly name?: string } }).constructor?.name
    if (name === BASIC_BACKEND_NAME) return true
    current = Object.getPrototypeOf(current) as object | null
  }
  return false
}

/**
 * Install the `llm/stream` bridge and return its per-session guidance window.
 * @param ctx - host context that owns the listener.
 * @returns the remember/forget window.
 */
export function createFocusBridge(ctx: Context): FocusBridge {
  const pending = new Map<string, FocusGuidance>()
  ctx.effect(() => ctx.on('llm/stream', (options, next): AsyncIterable<StreamChunk> => {
    // The compaction backend stamps auxiliary summarization calls with this pair.
    const purpose = (options as { readonly purpose?: string }).purpose
    if (purpose !== 'compaction' || options.sessionId === undefined) return next()
    const guidance = pending.get(String(options.sessionId))
    if (guidance === undefined) return next()
    const text = renderFocusGuidance(guidance)
    if (text === undefined) return next()
    options.messages = [...options.messages, { role: 'user', content: [{ type: 'text', text }] }]
    return next()
  }, { global: true }), 'proactive-compact focus guidance')
  return {
    remember(sessionId: string, guidance: FocusGuidance): void {
      pending.set(sessionId, guidance)
    },
    forget(sessionId: string): void {
      pending.delete(sessionId)
    },
  }
}
