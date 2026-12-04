import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { apply } from './index.js'

type When = (context: { agent: Agent }) => boolean

interface Registered {
  definition: { name: string; parameters: Record<string, unknown> }
  options?: { when?: When }
}

/** Engine shape whose constructor name marks the shipped basic backend. */
class BasicCompactionEngine {
  compactIfNeeded = vi.fn()
}

/** Unrelated backend shape. */
class OtherEngine {
  compactIfNeeded = vi.fn()
}

function makeAgent(): { agent: Agent; scopedRegister: ReturnType<typeof vi.fn> } {
  const scopedRegister = vi.fn(() => vi.fn())
  const agent = {
    id: 'agent-1',
    ctx: { tools: { register: scopedRegister } },
  } as unknown as Agent
  return { agent, scopedRegister }
}

function makeHarness(host?: unknown, systemPrompt?: unknown) {
  const disposers: Array<() => void> = []
  const registered: Registered[] = []
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>()
  const unregister = vi.fn()
  const register = vi.fn((definition: Registered['definition'], options?: { when?: When }) => {
    registered.push({ definition, options })
    return unregister
  })
  const on = vi.fn((name: string, handler: (payload: unknown) => unknown) => {
    const entries = listeners.get(name) ?? []
    entries.push(handler)
    listeners.set(name, entries)
    return () => {
      listeners.set(name, (listeners.get(name) ?? []).filter(entry => entry !== handler))
    }
  })
  const effect = vi.fn((execute: () => unknown) => {
    const disposer = execute()
    if (typeof disposer === 'function') disposers.push(disposer as () => void)
    return disposer
  })
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }
  const get = (name: string) => (name === 'compaction' ? host : name === 'systemPrompt' ? systemPrompt : undefined)
  const projectionsRegister = vi.fn(() => Promise.resolve({ dispose: vi.fn(async () => {}) }))
  const child = () => ({ effect, get, logger, sessionProjections: { register: projectionsRegister } } as unknown as Context)
  const inject = vi.fn((_deps: string[], callback: (ctx: Context) => unknown) => callback(child()))
  const ctx = { effect, get, inject, on, logger, tools: { register } } as unknown as Context

  const fire = (name: string, payload: unknown): void => {
    for (const handler of listeners.get(name) ?? []) handler(payload)
  }

  return { ctx, effect, on, register, registered, disposers, fire, logger }
}

describe('apply', () => {
  it('does nothing when disabled', () => {
    const harness = makeHarness()

    apply(harness.ctx, { enabled: false, summaryInstruction: '' })

    expect(harness.effect).not.toHaveBeenCalled()
    expect(harness.register).not.toHaveBeenCalled()
    expect(harness.on).not.toHaveBeenCalled()
  })

  it('registers the base tool through a scoped effect when enabled', () => {
    const harness = makeHarness({ compactIfNeeded: vi.fn() })

    apply(harness.ctx, { enabled: true, summaryInstruction: '' })

    // Tool, prompt sections, projection, and variant cleanup.
    expect(harness.effect).toHaveBeenCalledTimes(5)
    expect(harness.register).toHaveBeenCalledTimes(1)
    expect(harness.registered[0]?.definition.name).toBe('proactive_compact')
    expect(harness.registered[0]?.options?.when).toBeTypeOf('function')
    // The global definition is the no-guidance variant.
    expect(harness.registered[0]?.definition.parameters).not.toHaveProperty('properties.focus')
  })

  it('enables the base tool only when the agent has a backend', () => {
    const enabled = makeHarness({ compactIfNeeded: vi.fn() })
    apply(enabled.ctx, { enabled: true, summaryInstruction: '' })
    expect(enabled.registered[0]?.options?.when?.({ agent: makeAgent().agent })).toBe(true)

    const disabled = makeHarness()
    apply(disabled.ctx, { enabled: true, summaryInstruction: '' })
    expect(disabled.registered[0]?.options?.when?.({ agent: makeAgent().agent })).toBe(false)
  })

  it('adds a scoped guidance variant for a basic backend agent', () => {
    const harness = makeHarness(new BasicCompactionEngine())
    apply(harness.ctx, { enabled: true, summaryInstruction: 'keep decisions' })
    const { agent, scopedRegister } = makeAgent()

    harness.fire('agent/created', { agent })

    expect(scopedRegister).toHaveBeenCalledTimes(1)
    const [definition] = scopedRegister.mock.calls[0] as [Registered['definition']]
    expect(definition.name).toBe('proactive_compact')
    expect(definition.parameters).toMatchObject({
      properties: { focus: { type: 'string', maxLength: 1000 } },
    })
  })

  it('does not add a scoped variant for an unsupported backend', () => {
    const harness = makeHarness(new OtherEngine())
    apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()

    harness.fire('agent/created', { agent })

    expect(scopedRegister).not.toHaveBeenCalled()
  })

  it('disposes the agent variant on agent disposal', () => {
    const harness = makeHarness(new BasicCompactionEngine())
    apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()
    harness.fire('agent/created', { agent })
    const dispose = scopedRegister.mock.results[0]?.value as () => void

    harness.fire('agent/disposed', { agent })

    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps agent creation working when variant registration fails', () => {
    const harness = makeHarness(new BasicCompactionEngine())
    apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const scopedRegister = vi.fn(() => {
      throw new Error('scope unavailable')
    })
    const agent = { id: 'agent-1', ctx: { tools: { register: scopedRegister } } } as unknown as Agent

    expect(() => harness.fire('agent/created', { agent })).not.toThrow()
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.stringContaining('summary-guidance variant'))
  })

  it('appends guidance at every configured system-prompt order', () => {
    const section = vi.fn((_entry: { name: string; order: number; text: string; interpolate?: boolean }) => vi.fn())
    const harness = makeHarness({ compactIfNeeded: vi.fn() }, { section })

    apply(harness.ctx)

    expect(section).toHaveBeenCalledTimes(4)
    expect(section.mock.calls.map(([entry]) => entry.order)).toEqual([500, 3100, 5000, 10200])
    expect(section.mock.calls[0]?.[0]).toMatchObject({
      name: 'proactive-compact:guidance:500',
      interpolate: false,
    })
    expect((section.mock.calls[0]?.[0] as unknown as { text: () => string }).text()).toContain('proactive_compact')
  })

  it('deduplicates orders and skips non-finite values', () => {
    const section = vi.fn((_entry: { order: number }) => vi.fn())
    const harness = makeHarness(undefined, { section })

    apply(harness.ctx, { promptOrders: [10200, 10200, Number.NaN, 500] })

    expect(section).toHaveBeenCalledTimes(2)
  })

  it('renders blank text when the instruction is blank', () => {
    const section = vi.fn((_entry: { text: () => string }) => vi.fn())
    const harness = makeHarness(undefined, { section })

    apply(harness.ctx, { promptInstruction: '  ' })

    expect(section).toHaveBeenCalledTimes(4)
    expect(section.mock.calls[0]?.[0].text()).toBe('')
  })
})
