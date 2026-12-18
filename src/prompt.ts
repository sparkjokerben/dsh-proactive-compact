/** Fixed system-prompt guidance for the summary tool. */
import type { Context } from '@deepseek-ai/cordis'

/** Position of the guidance in the assembled system prompt. */
export const PROMPT_ORDER = 2100

/** Built-in text; fixed so the cached prompt prefix stays stable. */
export const PROMPT_TEXT = 'Use `summary` as part of your normal workflow: '
  + 'when you are about to enter a new sub-phase or earlier history is full of noise, '
  + 'persist or write the details that must survive into a handoff, '
  + 'use `focus` to specify what the summary should prioritize, '
  + 'and then call `tools.summary`—the first call can preview context usage, '
  + 'and the second call actually performs compaction. '
  + 'Compaction is generally unnecessary at or below 20% context usage, '
  + 'and usually appropriate above 25%.'

/** Minimal shape of the host system-prompt registry used by this plugin. */
interface SystemPromptSection {
  name: string
  order: number
  text: string
  interpolate?: boolean
}

/** The slice of `ctx.systemPrompt` this plugin relies on. */
interface SystemPromptLike {
  section(section: SystemPromptSection): () => void
}

/**
 * Register the fixed guidance for every agent. The service may mount after
 * this plugin, so wait for it instead of reading it once.
 * @param ctx - plugin context carrying the injection registry.
 */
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
