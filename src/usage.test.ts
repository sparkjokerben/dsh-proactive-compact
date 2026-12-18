import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { readContextUsage } from './usage.js'

const agent = { session: { id: 'session-1' } } as unknown as Agent

function makeCtx(meter?: unknown): Context {
  return {
    get: (name: string) => (name === 'tokenMeter' ? meter : undefined),
  } as unknown as Context
}

function makeMeter(totalTokens: number, contextWindow?: number) {
  return {
    measure: vi.fn(() => ({ totalTokens })),
    contextPressure: vi.fn(() => (contextWindow === undefined ? {} : { contextWindow })),
  }
}

describe('readContextUsage', () => {
  it('reads the measured next-request pressure and the route window', () => {
    const meter = makeMeter(63400.4, 128000)

    expect(readContextUsage(makeCtx(meter), agent)).toEqual({
      usedTokens: 63400,
      contextWindow: 128000,
    })
    expect(meter.measure).toHaveBeenCalledWith(agent.session)
    expect(meter.contextPressure).toHaveBeenCalledWith(agent.session)
  })

  it('omits a window the route never reported', () => {
    const meter = makeMeter(5000)

    expect(readContextUsage(makeCtx(meter), agent)).toEqual({ usedTokens: 5000 })
  })

  it('omits a non-positive window', () => {
    const meter = makeMeter(5000, 0)

    expect(readContextUsage(makeCtx(meter), agent)).toEqual({ usedTokens: 5000 })
  })

  it('returns undefined when the host mounts no token meter', () => {
    expect(readContextUsage(makeCtx(), agent)).toBeUndefined()
  })

  it('returns undefined when measurement fails', () => {
    const meter = {
      measure: vi.fn(() => {
        throw new Error('replay failed')
      }),
      contextPressure: vi.fn(),
    }

    expect(readContextUsage(makeCtx(meter), agent)).toBeUndefined()
  })
})
