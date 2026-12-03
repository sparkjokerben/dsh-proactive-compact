/**
 * proactive-compact: a model-callable tool that condenses older history at any
 * checkpoint the model chooses and continues the current turn.
 * @module @gooftoken/dsh-proactive-compact
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Config } from './config.js'
import { DEFAULT_CONFIG } from './config.js'
import { createFocusBridge, supportsFocus } from './focus.js'
import { StepPreviewGate } from './gate.js'
import { compactionAvailable, createTool } from './tool.js'

export { Config } from './config.js'

export const name = 'proactive-compact'
export const inject = ['tools']

/**
 * Warn about one variant-registration failure without failing agent creation.
 * @param ctx - plugin context carrying the logger.
 * @param agent - agent whose variant could not register.
 * @param error - thrown value.
 */
function warnVariantFailure(ctx: Context, agent: Agent, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  ctx.logger.warn(`proactive-compact: could not add the summary-guidance variant for agent "${agent.id}": ${message}`)
}

/**
 * Register the base tool for every agent, the guidance bridge, and one scoped
 * tool variant per agent whose compaction backend can accept guidance.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - plugin configuration; defaults apply when omitted.
 */
export function apply(ctx: Context, config: Config = DEFAULT_CONFIG): void {
  const enabled = config?.enabled ?? DEFAULT_CONFIG.enabled
  const instruction = config?.summaryInstruction ?? DEFAULT_CONFIG.summaryInstruction
  if (!enabled) return

  const when = compactionAvailable(ctx)
  const bridge = createFocusBridge(ctx)
  const gate = new StepPreviewGate(ctx)
  const variants = new Map<Agent, () => void>()

  ctx.effect(() => ctx.tools.register(createTool(ctx, { gate }), { when }), 'proactive-compact tool')

  // Scoped variants shadow the base tool only for the agents that can use them.
  // They live on each agent's context, so unloading this plugin must dispose them too.
  ctx.effect(() => () => {
    for (const dispose of variants.values()) {
      try {
        dispose()
      } catch (error) {
        ctx.logger.warn(`proactive-compact: variant disposal failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    variants.clear()
  }, 'proactive-compact variants')

  ctx.on('agent/created', ({ agent }) => {
    if (!supportsFocus(ctx, agent)) return undefined
    try {
      variants.set(agent, agent.ctx.tools.register(
        createTool(ctx, { focus: true, instruction, bridge, gate }),
        { when },
      ))
    } catch (error) {
      warnVariantFailure(ctx, agent, error)
    }
    return undefined
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const dispose = variants.get(agent)
    variants.delete(agent)
    if (dispose === undefined) return
    try {
      dispose()
    } catch (error) {
      warnVariantFailure(ctx, agent, error)
    }
  })
}
