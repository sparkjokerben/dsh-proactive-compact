/**
 * Resolve the compaction backend an agent actually uses.
 *
 * Web profiles disable the host-level backend and mount one inside each preset's
 * isolated compaction group, so the preset-scoped service is authoritative. The
 * host service is the fallback for preset-free compositions and for presets that
 * do not mount a backend of their own.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'

export type CompactionFailureKind = 'cancelled' | 'busy' | 'other'

/**
 * Read the agent's compaction engine without ever throwing, so tool activation
 * can rely on it.
 * @param ctx - host context that can reach the preset registry and host services.
 * @param agent - agent whose preset-scoped backend is preferred.
 * @returns the engine, or undefined when this composition mounts none.
 */
export function resolveCompaction(ctx: Context, agent: Agent): CompactionEngine | undefined {
  try {
    const scoped = ctx.get('agentPresets')?.serviceFor(agent, 'compaction')
    if (scoped !== undefined) return scoped
  } catch {
    // An unresolvable preset revision falls back to the host composition.
  }
  return ctx.get('compaction')
}

/**
 * Classify an expected manual-compaction failure. The seam deliberately keeps
 * this class out of the public type surface, so recognition is by identity name
 * and its stable `code`.
 * @param error - value thrown by a compaction backend.
 * @returns the failure class; anything unknown is `other`.
 */
export function classifyCompactionError(error: unknown): CompactionFailureKind {
  if (!(error instanceof Error) || error.name !== 'ManualCompactionError') return 'other'
  const code = (error as { readonly code?: unknown }).code
  if (code === 'cancelled') return 'cancelled'
  if (code === 'busy') return 'busy'
  return 'other'
}
