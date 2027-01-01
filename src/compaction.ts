import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'

export type CompactionFailureKind = 'cancelled' | 'busy' | 'other'

export function resolveCompaction(ctx: Context, agent: Agent): CompactionEngine | undefined {
  try {
    const scoped = ctx.get('agentPresets')?.serviceFor(agent, 'compaction')
    if (scoped !== undefined) return scoped
  } catch {
    // An unresolvable preset revision falls back to the host composition.
  }
  return ctx.get('compaction')
}

export function classifyCompactionError(error: unknown): CompactionFailureKind {
  if (!(error instanceof Error) || error.name !== 'ManualCompactionError') return 'other'
  const code = (error as { readonly code?: unknown }).code
  if (code === 'cancelled') return 'cancelled'
  if (code === 'busy') return 'busy'
  return 'other'
}
