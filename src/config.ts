/** Plugin configuration. */
import z from '@deepseek-ai/schemastery'

export interface Config {
  /** Register the proactive_compact tool at all. */
  enabled: boolean
  /**
   * Extra guidance appended to every proactive compaction summary when the
   * resolved backend supports summary guidance. Empty by default.
   */
  summaryInstruction: string
}

export const Config = z.object({
  enabled: z.boolean().description('Register the proactive_compact tool.').default(true),
  summaryInstruction: z.string()
    .description('Extra guidance appended to proactive compaction summaries when the backend supports it.')
    .default(''),
})

/** Defaults used when a direct caller or a config-less Loader row omits the object. */
export const DEFAULT_CONFIG: Config = { enabled: true, summaryInstruction: '' }
