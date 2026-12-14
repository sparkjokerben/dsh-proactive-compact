/**
 * proactive-compact: a model-callable tool that condenses older history at any
 * checkpoint the model chooses and continues the current turn.
 * @module @gooftoken/dsh-proactive-compact
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Config } from './config.js'
import { DEFAULT_CONFIG, DEFAULT_PROMPT_INSTRUCTION, DEFAULT_PROMPT_ORDERS, readLive } from './config.js'
import { createFocusBridge, supportsFocus } from './focus.js'
import { proactiveCompactProjection } from './projection.js'
import { PromptSections } from './prompt-sections.js'
import { compactionAvailable, createTool, TOOL_NAME } from './tool.js'

export { Config } from './config.js'

export const name = 'proactive-compact'
export const inject = ['tools', 'agents']

type LegacyToolRegistrar = {
  register(tool: ReturnType<typeof createTool>, options: { when: (context: { agent: Agent }) => boolean }): () => void
}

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
 * Register the base tool for every agent, the guidance bridge, one scoped
 * tool variant per agent whose compaction backend can accept guidance, the
 * live system-prompt sections, and the debug projection.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - plugin configuration; defaults apply when omitted.
 */
export async function apply(ctx: Context, config: Partial<Config> = DEFAULT_CONFIG): Promise<void> {
  const enabled = config?.enabled ?? DEFAULT_CONFIG.enabled
  const instruction = config?.summaryInstruction ?? DEFAULT_CONFIG.summaryInstruction
  if (!enabled) return

  const when = compactionAvailable(ctx)
  const bridge = createFocusBridge(ctx)
  const variants = new Map<Agent, () => void>()

  const disposeVariant = (agent: Agent): void => {
    const dispose = variants.get(agent)
    if (dispose === undefined) return
    variants.delete(agent)
    try {
      dispose()
    } catch (error) {
      warnVariantFailure(ctx, agent, error)
    }
  }

  const sections = new PromptSections(ctx, {
    instruction: () => readLive(config?.promptInstruction, DEFAULT_PROMPT_INSTRUCTION),
    orders: () => readLive(config?.promptOrders, DEFAULT_PROMPT_ORDERS),
  })
  sections.sync()
  ctx.effect(() => () => sections.dispose(), 'proactive-compact prompt sections')

  ctx.inject(['sessionProjections'], (projectionCtx) => {
    projectionCtx.effect(() => {
      let disposed = false
      let handle: { dispose(): Promise<void> } | undefined
      // The projection package resolves its own zod copy, so the generic contract
      // does not accept this structurally identical definition without a cast.
      const projections = projectionCtx.sessionProjections as unknown as {
        register(definition: typeof proactiveCompactProjection): Promise<{ dispose(): Promise<void> }>
      }
      void projections.register(proactiveCompactProjection).then((registered) => {
        handle = registered
        if (disposed) void registered.dispose()
      }).catch((error: unknown) => {
        ctx.logger.warn(`proactive-compact: could not register the debug projection: ${error instanceof Error ? error.message : String(error)}`)
      })
      return () => {
        disposed = true
        if (handle !== undefined) void handle.dispose()
      }
    }, 'proactive-compact projection')
  })

  // Scoped variants shadow the base tool only for the agents that can use them.
  // They live on each agent's context, so unloading this plugin must dispose them too.
  ctx.effect(() => () => {
    for (const agent of [...variants.keys()]) disposeVariant(agent)
  }, 'proactive-compact variants')

  if (typeof (ctx.tools as unknown as { include?: unknown }).include === 'function') {
    const { AgentToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
    const registry = new AgentToolRegistry()
    ctx.effect(() => registry.register(createTool(ctx)), 'proactive-compact tool')
    ctx.tools.include(registry)

    const syncAgent = (agent: Agent): void => {
      let usable: boolean
      try {
        usable = when({ agent })
      } catch {
        usable = false
      }
      try {
        registry.set(agent, usable ? [TOOL_NAME] : [])
      } catch (error) {
        ctx.logger.warn(`proactive-compact: could not update the summary tool for agent "${agent.id}": ${error instanceof Error ? error.message : String(error)}`)
      }
      if (!usable || !supportsFocus(ctx, agent)) {
        disposeVariant(agent)
        return
      }
      if (variants.has(agent)) return
      try {
        variants.set(agent, agent.ctx.tools.register(createTool(ctx, { focus: true, instruction, bridge })))
      } catch (error) {
        warnVariantFailure(ctx, agent, error)
      }
    }

    ctx.on('session/event', (session, event) => {
      const stepBoundary = event.type === 'step/start' || event.type === 'turn/start'
      if (stepBoundary) {
        try {
          sections.sync()
        } catch (error) {
          ctx.logger.warn(`proactive-compact: prompt section sync failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (!stepBoundary && event.type !== 'agent-preset/selected') return
      const agent = ctx.agents.get(session.id)
      if (agent !== undefined) syncAgent(agent)
    })

    for (const agent of ctx.agents.list()) syncAgent(agent)

    ctx.on('agent/created', ({ agent }) => {
      syncAgent(agent)
      return undefined
    })

    ctx.on('agent/disposed', ({ agent }) => {
      disposeVariant(agent)
    })
    return
  }

  // 旧版 DSH：register 支持 when 条件注册，工具自身按 agent 判断可用性。
  const tools = ctx.tools as unknown as LegacyToolRegistrar
  ctx.effect(() => tools.register(createTool(ctx), { when }), 'proactive-compact tool')

  ctx.on('session/event', (_session, event) => {
    if (event.type !== 'step/start' && event.type !== 'turn/start') return
    try {
      sections.sync()
    } catch (error) {
      ctx.logger.warn(`proactive-compact: prompt section sync failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  ctx.on('agent/created', ({ agent }) => {
    if (!supportsFocus(ctx, agent)) return undefined
    try {
      const agentTools = agent.ctx.tools as unknown as LegacyToolRegistrar
      variants.set(agent, agentTools.register(
        createTool(ctx, { focus: true, instruction, bridge }),
        { when },
      ))
    } catch (error) {
      warnVariantFailure(ctx, agent, error)
    }
    return undefined
  })

  ctx.on('agent/disposed', ({ agent }) => {
    disposeVariant(agent)
  })
}
