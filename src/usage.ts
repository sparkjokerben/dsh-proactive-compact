import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-token-meter'

export interface ContextUsage {
  readonly usedTokens: number
  readonly contextWindow?: number
}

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
    return undefined
  }
}
