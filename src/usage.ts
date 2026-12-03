/** Context occupancy read from the host token meter before a compaction. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-token-meter'

/** What the preview reports: next-request pressure and the route's context window. */
export interface ContextUsage {
  readonly usedTokens: number
  readonly contextWindow?: number
}

/**
 * Read the current context pressure for the agent's session.
 * @param ctx - host context carrying the token meter.
 * @param agent - agent whose session is measured.
 * @returns usage, or undefined when this host cannot measure it.
 */
export function readContextUsage(ctx: Context, agent: Agent): ContextUsage | undefined {
  const meter = ctx.get('tokenMeter')
  if (meter === undefined) return undefined
  try {
    const usedTokens = Math.max(0, Math.round(meter.measure(agent.session).totalTokens))
    const { contextWindow } = meter.contextPressure(agent.session)
    return {
      usedTokens,
      ...contextWindow === undefined || contextWindow <= 0 ? {} : { contextWindow },
    }
  } catch {
    // Usage is advisory: a measurement failure must not block the compaction.
    return undefined
  }
}
