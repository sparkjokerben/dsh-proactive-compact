import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { classifyCompactionError, resolveCompaction } from './compaction.js'

const agent = { id: 'agent-1' } as unknown as Agent

type ServiceFor = (agent: Agent, name: string) => unknown

function makeCtx(agentPresets: { serviceFor: ServiceFor } | undefined, host: unknown) {
  const get = vi.fn((name: string) => {
    if (name === 'agentPresets') return agentPresets
    if (name === 'compaction') return host
    return undefined
  })
  return { ctx: { get } as unknown as Context, get }
}

function manualError(code: string): Error {
  return Object.assign(new Error('manual compaction failed'), { name: 'ManualCompactionError', code })
}

describe('resolveCompaction', () => {
  it('prefers the preset-scoped backend without querying the host', () => {
    const scoped = { kind: 'scoped' }
    const host = { kind: 'host' }
    const serviceFor = vi.fn(() => scoped)
    const { ctx, get } = makeCtx({ serviceFor }, host)

    expect(resolveCompaction(ctx, agent)).toBe(scoped)
    expect(serviceFor).toHaveBeenCalledWith(agent, 'compaction')
    expect(get).not.toHaveBeenCalledWith('compaction')
  })

  it('falls back to the host backend when the preset has none', () => {
    const host = { kind: 'host' }
    const serviceFor = vi.fn(() => undefined)
    const { ctx } = makeCtx({ serviceFor }, host)

    expect(resolveCompaction(ctx, agent)).toBe(host)
    expect(serviceFor).toHaveBeenCalledWith(agent, 'compaction')
  })

  it('falls back to the host backend when no preset registry is mounted', () => {
    const host = { kind: 'host' }
    const { ctx, get } = makeCtx(undefined, host)

    expect(resolveCompaction(ctx, agent)).toBe(host)
    expect(get).toHaveBeenCalledWith('agentPresets')
  })

  it('falls back to the host backend when preset resolution throws', () => {
    const host = { kind: 'host' }
    const serviceFor = vi.fn((): unknown => {
      throw new Error('preset revision unavailable')
    })
    const { ctx } = makeCtx({ serviceFor }, host)

    expect(() => resolveCompaction(ctx, agent)).not.toThrow()
    expect(resolveCompaction(ctx, agent)).toBe(host)
  })

  it('returns undefined when neither composition mounts a backend', () => {
    const { ctx } = makeCtx(undefined, undefined)

    expect(resolveCompaction(ctx, agent)).toBeUndefined()
  })
})

describe('classifyCompactionError', () => {
  it('classifies a busy manual compaction error', () => {
    expect(classifyCompactionError(manualError('busy'))).toBe('busy')
  })

  it('classifies a cancelled manual compaction error', () => {
    expect(classifyCompactionError(manualError('cancelled'))).toBe('cancelled')
  })

  it('classifies other manual compaction codes as other', () => {
    expect(classifyCompactionError(manualError('changed'))).toBe('other')
  })

  it('classifies a plain Error as other', () => {
    expect(classifyCompactionError(new Error('boom'))).toBe('other')
  })

  it('classifies non-Error values as other', () => {
    expect(classifyCompactionError('ManualCompactionError')).toBe('other')
    expect(classifyCompactionError({ name: 'ManualCompactionError', code: 'busy' })).toBe('other')
    expect(classifyCompactionError(undefined)).toBe('other')
  })
})
