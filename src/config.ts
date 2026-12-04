/** Plugin configuration. */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Aggressive default guidance appended to the system prompt. */
export const DEFAULT_PROMPT_INSTRUCTION = 'Use proactive_compact as part of your normal workflow, not as a last resort: '
  + 'when a sub-phase ends or earlier history is mostly noise, save the details that must survive into the handoff, '
  + 'then call proactive_compact twice — the first call previews usage, the second compacts. '
  + 'Compact early rather than waiting for the context window to fill, and continue the task in the same turn.'

/** Section orders used by default: plan policy, MCP/tool guidance, tools SDK, persona suffix. */
export const DEFAULT_PROMPT_ORDERS = [500, 3100, 5000, 10200]

/** A value the Loader supplies as a live reference; direct callers pass a plain value. */
export type Live<T> = Volatile<T> | T

/** Read a live-or-plain config value. */
export function readLive<T>(value: Live<T> | undefined, fallback: T): T {
  if (value === undefined) return fallback
  if (typeof value === 'object' && value !== null && typeof (value as Volatile<T>).get === 'function') {
    return ((value as Volatile<T>).get() ?? fallback) as T
  }
  return value as T
}

export interface Config {
  /** Register the proactive_compact tool at all. */
  enabled: boolean
  /**
   * Extra guidance appended to every proactive compaction summary when the
   * resolved backend supports summary guidance. Empty by default.
   */
  summaryInstruction: string
  /** Live system-prompt guidance; an empty string renders no section. */
  promptInstruction: Live<string>
  /** Live system-prompt section orders; the panel edits this reference in place. */
  promptOrders: Live<number[]>
}

export const Config = z.object({
  enabled: z.boolean().description('Register the proactive_compact tool.').default(true),
  summaryInstruction: z.string()
    .description('Extra guidance appended to proactive compaction summaries when the backend supports it.')
    .default(''),
  promptInstruction: z.string()
    .description('System-prompt guidance for proactive_compact; empty disables it.')
    .default(DEFAULT_PROMPT_INSTRUCTION)
    .volatile(),
  promptOrders: z.array(z.number())
    .description('System-prompt section orders used for the guidance.')
    .default([...DEFAULT_PROMPT_ORDERS])
    .volatile(),
})

/** Defaults used when a direct caller or a config-less Loader row omits the object. */
export const DEFAULT_CONFIG: Config = {
  enabled: true,
  summaryInstruction: '',
  promptInstruction: DEFAULT_PROMPT_INSTRUCTION,
  promptOrders: [...DEFAULT_PROMPT_ORDERS],
}
