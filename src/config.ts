import z from '@deepseek-ai/schemastery'

export interface Config {
  enabled: boolean
  summaryInstruction: string
}

export const Config = z.object({
  enabled: z.boolean().description('Register the summary tool.').default(true),
  summaryInstruction: z.string()
    .description('Extra guidance appended to proactive compaction summaries when the backend supports it.')
    .default(''),
})

export const DEFAULT_CONFIG: Config = {
  enabled: true,
  summaryInstruction: '',
}
