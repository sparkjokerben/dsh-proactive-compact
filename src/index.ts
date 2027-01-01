import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Config } from './config.js'
import { DEFAULT_CONFIG } from './config.js'
import { createFocusBridge, supportsFocus } from './focus.js'
import { StepPreviewGate } from './gate.js'
import { proactiveCompactProjection } from './projection.js'
import { registerPromptGuidance } from './prompt.js'
import { compactionAvailable, createTool, TOOL_NAME } from './tool.js'

export { Config } from './config.js'

export const name = 'proactive-compact'
export const inject = ['tools', 'agents']

type LegacyToolRegistrar = {
  register(tool: ReturnType<typeof createTool>, options: { when: (context: { agent: Agent }) => boolean }): () => void
}

function warnVariantFailure(ctx: Context, agent: Agent, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  ctx.logger.warn(`proactive-compact: could not add the summary-guidance variant for agent "${agent.id}": ${message}`)
}

export async function apply(ctx: Context, config: Partial<Config> = DEFAULT_CONFIG): Promise<void> {
  const enabled = config?.enabled ?? DEFAULT_CONFIG.enabled
  const instruction = config?.summaryInstruction ?? DEFAULT_CONFIG.summaryInstruction
  if (!enabled) return

  registerPromptGuidance(ctx)

  const when = compactionAvailable(ctx)
  const bridge = createFocusBridge(ctx)
  const gate = new StepPreviewGate(ctx)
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

  ctx.inject(['sessionProjections'], (projectionCtx) => {
    projectionCtx.effect(() => {
      let disposed = false
      let handle: { dispose(): Promise<void> } | undefined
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

  ctx.effect(() => () => {
    for (const agent of [...variants.keys()]) disposeVariant(agent)
  }, 'proactive-compact variants')

  if (typeof (ctx.tools as unknown as { include?: unknown }).include === 'function') {
    const { AgentToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
    const registry = new AgentToolRegistry()
    ctx.effect(() => registry.register(createTool(ctx, { gate })), 'proactive-compact tool')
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
        variants.set(agent, agent.ctx.tools.register(createTool(ctx, { focus: true, instruction, bridge, gate })))
      } catch (error) {
        warnVariantFailure(ctx, agent, error)
      }
    }

    ctx.on('session/event', (session, event) => {
      if (event.type !== 'step/start' && event.type !== 'turn/start' && event.type !== 'agent-preset/selected') return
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

  const tools = ctx.tools as unknown as LegacyToolRegistrar
  ctx.effect(() => tools.register(createTool(ctx, { gate }), { when }), 'proactive-compact tool')

  ctx.on('agent/created', ({ agent }) => {
    if (!supportsFocus(ctx, agent)) return undefined
    try {
      const agentTools = agent.ctx.tools as unknown as LegacyToolRegistrar
      variants.set(agent, agentTools.register(
        createTool(ctx, { focus: true, instruction, bridge, gate }),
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
