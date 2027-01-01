import type { Context } from '@deepseek-ai/cordis'

export const PROMPT_ORDER = 2100

export const PROMPT_TEXT = 'Use summary as part of your normal workflow: '
  + 'when you are about to enter a new sub-phase or earlier history is full of noise, '
  + 'persist or write the details that must survive into a handoff, '
  + 'use focus to specify what the summary should prioritize, '
  + 'and then call summary—the first call can preview context usage, '
  + 'and the second call actually performs compaction. '
  + 'Compaction is generally unnecessary at or below 20% context usage, '
  + 'and usually appropriate above 25%.'

interface SystemPromptSection {
  name: string
  order: number
  text: string
  interpolate?: boolean
}

interface SystemPromptLike {
  section(section: SystemPromptSection): () => void
}

export function registerPromptGuidance(ctx: Context): void {
  ctx.inject(['systemPrompt'], (promptCtx) => {
    const systemPrompt = promptCtx.get('systemPrompt') as SystemPromptLike | undefined
    if (systemPrompt === undefined) return
    promptCtx.effect(() => systemPrompt.section({
      name: 'proactive-compact:guidance',
      order: PROMPT_ORDER,
      interpolate: false,
      text: PROMPT_TEXT,
    }), 'proactive-compact prompt guidance')
  })
}
