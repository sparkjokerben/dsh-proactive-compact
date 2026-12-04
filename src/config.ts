/** Plugin configuration. */
import z from '@deepseek-ai/schemastery'

/** Aggressive default guidance appended to the system prompt. */
export const DEFAULT_PROMPT_INSTRUCTION = 'Use proactive_compact as part of your normal workflow, not as a last resort: '
  + 'when a sub-phase ends or earlier history is mostly noise, save the details that must survive into the handoff, '
  + 'then call proactive_compact twice — the first call previews usage, the second compacts. '
  + 'Compact early rather than waiting for the context window to fill, and continue the task in the same turn.'

/** Section orders used by default: plan policy, MCP/tool guidance, tools SDK, persona suffix. */
export const DEFAULT_PROMPT_ORDERS = [500, 3100, 5000, 10200]

export interface Config {
  /** Register the proactive_compact tool at all. */
  enabled: boolean
  /**
   * Extra guidance appended to every proactive compaction summary when the
   * resolved backend supports summary guidance. Empty by default.
   */
  summaryInstruction: string
  /** System-prompt guidance for proactive_compact; an empty string disables the section. */
  promptInstruction: string
  /** Section orders at which the guidance is appended; duplicates are ignored. */
  promptOrders: number[]
}

export const Config = z.object({
  enabled: z.boolean().description('Register the proactive_compact tool.').default(true),
  summaryInstruction: z.string()
    .description('Extra guidance appended to proactive compaction summaries when the backend supports it.')
    .default(''),
  promptInstruction: z.string()
    .description('System-prompt guidance for proactive_compact; empty disables it.')
    .default(DEFAULT_PROMPT_INSTRUCTION),
  promptOrders: z.array(z.number())
    .description('System-prompt section orders used for the guidance.')
    .default([...DEFAULT_PROMPT_ORDERS]),
})

/** Defaults used when a direct caller or a config-less Loader row omits the object. */
export const DEFAULT_CONFIG: Config = {
  enabled: true,
  summaryInstruction: '',
  promptInstruction: DEFAULT_PROMPT_INSTRUCTION,
  promptOrders: [...DEFAULT_PROMPT_ORDERS],
}
