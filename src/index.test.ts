import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { apply } from './index.js'
import { PROMPT_TEXT } from './prompt.js'

/** Engine shape whose constructor name marks the shipped basic backend. */
class BasicCompactionEngine {
  compactIfNeeded = vi.fn()
}

/** Unrelated backend shape. */
class OtherEngine {
  compactIfNeeded = vi.fn()
}

interface RegisteredTool {
  name: string
  parameters: Record<string, unknown>
}

interface ExecutableTool extends RegisteredTool {
  execute(args: unknown, exec: { agent?: Agent; signal?: AbortSignal }): Promise<{ status?: string; handoff?: string }>
}

interface ToolRegistryLike {
  get(name: string, scope?: Agent): RegisteredTool | undefined
}

type HarnessMode = 'modern' | 'legacy'

function makeAgent(id = 'agent-1'): { agent: Agent; scopedRegister: ReturnType<typeof vi.fn> } {
  const scopedRegister = vi.fn(() => vi.fn())
  const agent = {
    id,
    session: { id: `session-${id}` },
    ctx: { tools: { register: scopedRegister } },
  } as unknown as Agent
  return { agent, scopedRegister }
}

function makeHarness(host?: unknown, initialAgents: Agent[] = [], mode: HarnessMode = 'modern', withSystemPrompt = true) {
  let currentHost = host
  const setHost = (next: unknown): void => { currentHost = next }
  const disposers: Array<() => void> = []
  const registries: ToolRegistryLike[] = []
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const include = vi.fn((registry: ToolRegistryLike) => {
    registries.push(registry)
    return vi.fn()
  })
  const register = vi.fn((_tool: RegisteredTool, _options?: { when?: (context: { agent: Agent }) => boolean }) => vi.fn())
  const on = vi.fn((name: string, handler: (...args: unknown[]) => unknown) => {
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
  const agents = {
    list: vi.fn(() => initialAgents),
    get: vi.fn((id: unknown) => initialAgents.find(agent => (agent as { id?: unknown }).id === id)),
  }
  const section = vi.fn((_definition: { name: string; order: number; text: string; interpolate?: boolean }) => vi.fn())
  const get = vi.fn((name: string) => (
    name === 'compaction' ? currentHost : name === 'systemPrompt' && withSystemPrompt ? { section } : undefined
  ))
  const projectionsRegister = vi.fn(() => Promise.resolve({ dispose: vi.fn(async () => {}) }))
  const child = () => ({ effect, get, logger, sessionProjections: { register: projectionsRegister } } as unknown as Context)
  const inject = vi.fn((_deps: string[], callback: (ctx: Context) => unknown) => callback(child()))
  const tools = mode === 'modern' ? { include } : { register }
  const ctx = { effect, get, inject, on, logger, tools, agents } as unknown as Context

  const fire = (name: string, ...args: unknown[]): void => {
    for (const handler of listeners.get(name) ?? []) handler(...args)
  }

  return { ctx, effect, get, inject, section, on, include, register, registries, disposers, fire, logger, agents, setHost }
}

describe('apply', () => {
  it('does nothing when disabled', async () => {
    const harness = makeHarness()

    await apply(harness.ctx, { enabled: false, summaryInstruction: '' })

    expect(harness.effect).not.toHaveBeenCalled()
    expect(harness.include).not.toHaveBeenCalled()
    expect(harness.on).not.toHaveBeenCalled()
  })

  it('registers the base tool in an AgentToolRegistry included in ctx.tools', async () => {
    const harness = makeHarness({ compactIfNeeded: vi.fn() })

    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })

    // Prompt guidance, focus bridge, projection, variant cleanup, and tool registration.
    expect(harness.effect).toHaveBeenCalledTimes(5)
    expect(harness.include).toHaveBeenCalledTimes(1)
    const registry = harness.registries[0]
    expect(registry?.get('summary')?.name).toBe('summary')
    // The base definition is the no-guidance variant.
    expect(registry?.get('summary')?.parameters).not.toHaveProperty('properties.focus')
  })

  it('offers the base tool only to agents with a compaction backend', async () => {
    const enabled = makeHarness({ compactIfNeeded: vi.fn() })
    await apply(enabled.ctx, { enabled: true, summaryInstruction: '' })
    const enabledAgent = makeAgent('enabled-agent').agent
    enabled.fire('agent/created', { agent: enabledAgent })
    expect(enabled.registries[0]?.get('summary', enabledAgent)).toBeDefined()

    const disabled = makeHarness()
    await apply(disabled.ctx, { enabled: true, summaryInstruction: '' })
    const disabledAgent = makeAgent('disabled-agent').agent
    disabled.fire('agent/created', { agent: disabledAgent })
    expect(disabled.registries[0]?.get('summary', disabledAgent)).toBeUndefined()
  })

  it('updates agents that already exist when the plugin loads', async () => {
    const { agent, scopedRegister } = makeAgent()
    const harness = makeHarness(new BasicCompactionEngine(), [agent])

    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })

    expect(harness.registries[0]?.get('summary', agent)).toBeDefined()
    expect(scopedRegister).toHaveBeenCalledTimes(1)
  })

  it('adds a scoped guidance variant for a basic backend agent', async () => {
    const harness = makeHarness(new BasicCompactionEngine())
    await apply(harness.ctx, { enabled: true, summaryInstruction: 'keep decisions' })
    const { agent, scopedRegister } = makeAgent()

    harness.fire('agent/created', { agent })

    expect(scopedRegister).toHaveBeenCalledTimes(1)
    const [definition] = scopedRegister.mock.calls[0] as [RegisteredTool]
    expect(definition.name).toBe('summary')
    expect(definition.parameters).toMatchObject({
      properties: { focus: { type: 'string', maxLength: 1000 } },
    })
  })

  it('does not add a scoped variant for an unsupported backend', async () => {
    const harness = makeHarness(new OtherEngine())
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()

    harness.fire('agent/created', { agent })

    expect(harness.registries[0]?.get('summary', agent)).toBeDefined()
    expect(scopedRegister).not.toHaveBeenCalled()
  })

  it('shares the preview gate across the base tool and scoped variant on modern DSH', async () => {
    const engine = new BasicCompactionEngine()
    engine.compactIfNeeded.mockResolvedValue({ shadowedSeqs: [1], shadowedTokenCount: 10 })
    const harness = makeHarness(engine)
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()
    harness.fire('agent/created', { agent })
    const base = harness.registries[0]?.get('summary', agent) as unknown as ExecutableTool
    const variant = scopedRegister.mock.calls[0]?.[0] as unknown as ExecutableTool
    const exec = { agent, signal: new AbortController().signal }

    expect((await base.execute({ handoff: 'keep this' }, exec)).status).toBe('preview')
    expect(engine.compactIfNeeded).not.toHaveBeenCalled()
    harness.fire('session/event', agent.session, { type: 'step/start' })
    const confirmed = await variant.execute({}, exec)

    expect(confirmed).toMatchObject({ status: 'compacted', handoff: 'keep this' })
    expect(engine.compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('disposes the agent variant on agent disposal', async () => {
    const harness = makeHarness(new BasicCompactionEngine())
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()
    harness.fire('agent/created', { agent })
    const dispose = scopedRegister.mock.results[0]?.value as () => void

    harness.fire('agent/disposed', { agent })

    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps agent creation working when variant registration fails', async () => {
    const harness = makeHarness(new BasicCompactionEngine())
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const scopedRegister = vi.fn(() => {
      throw new Error('scope unavailable')
    })
    const agent = { id: 'agent-1', ctx: { tools: { register: scopedRegister } } } as unknown as Agent

    expect(() => harness.fire('agent/created', { agent })).not.toThrow()
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.stringContaining('summary-guidance variant'))
  })

  it('recomputes the tool set when an agent preset is selected', async () => {
    const { agent, scopedRegister } = makeAgent('session-1')
    const harness = makeHarness(undefined, [agent])
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    expect(harness.registries[0]?.get('summary', agent)).toBeUndefined()

    harness.setHost(new BasicCompactionEngine())
    harness.fire('session/event', { id: 'session-1' }, { type: 'agent-preset/selected' })

    expect(harness.registries[0]?.get('summary', agent)).toBeDefined()
    expect(scopedRegister).toHaveBeenCalledTimes(1)
  })

  it.each(['modern', 'legacy'] as const)('registers the fixed guidance section at order 2100 on %s DSH', async (mode) => {
    const harness = makeHarness(new BasicCompactionEngine(), [], mode)

    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })

    expect(harness.inject).toHaveBeenCalledWith(['systemPrompt'], expect.any(Function))
    expect(harness.section).toHaveBeenCalledTimes(1)
    expect(harness.section.mock.calls[0]?.[0]).toEqual({
      name: 'proactive-compact:guidance',
      order: 2100,
      interpolate: false,
      text: PROMPT_TEXT,
    })
  })

  it('registers no guidance when the host has no system prompt', async () => {
    const harness = makeHarness(undefined, [], 'modern', false)

    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })

    expect(harness.section).not.toHaveBeenCalled()
  })

  it('registers the base tool with when on legacy DSH', async () => {
    const harness = makeHarness(undefined, [], 'legacy')

    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })

    expect(harness.include).not.toHaveBeenCalled()
    expect(harness.register).toHaveBeenCalledTimes(1)
    const [definition, options] = harness.register.mock.calls[0] as [RegisteredTool, { when: (context: { agent: Agent }) => boolean }]
    expect(definition.name).toBe('summary')
    expect(definition.parameters).not.toHaveProperty('properties.focus')
    const { agent } = makeAgent()
    expect(options.when({ agent })).toBe(false)
    harness.setHost({ compactIfNeeded: vi.fn() })
    expect(options.when({ agent })).toBe(true)
  })

  it('registers a scoped variant with when for a basic backend on legacy DSH', async () => {
    const harness = makeHarness(new BasicCompactionEngine(), [], 'legacy')
    await apply(harness.ctx, { enabled: true, summaryInstruction: 'keep decisions' })
    const { agent, scopedRegister } = makeAgent()

    harness.fire('agent/created', { agent })

    expect(scopedRegister).toHaveBeenCalledTimes(1)
    const [definition, options] = scopedRegister.mock.calls[0] as [RegisteredTool, { when: (context: { agent: Agent }) => boolean }]
    expect(definition.name).toBe('summary')
    expect(definition.parameters).toMatchObject({
      properties: { focus: { type: 'string', maxLength: 1000 } },
    })
    expect(options.when({ agent })).toBe(true)
  })

  it('does not register a variant for an unsupported backend on legacy DSH', async () => {
    const harness = makeHarness(new OtherEngine(), [], 'legacy')
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()

    harness.fire('agent/created', { agent })

    expect(harness.register).toHaveBeenCalledTimes(1)
    expect(scopedRegister).not.toHaveBeenCalled()
  })

  it('shares the preview gate on legacy DSH', async () => {
    const engine = new BasicCompactionEngine()
    engine.compactIfNeeded.mockResolvedValue({ shadowedSeqs: [1], shadowedTokenCount: 10 })
    const harness = makeHarness(engine, [], 'legacy')
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()
    harness.fire('agent/created', { agent })
    const base = harness.register.mock.calls[0]?.[0] as unknown as ExecutableTool
    const variant = scopedRegister.mock.calls[0]?.[0] as unknown as ExecutableTool
    const exec = { agent, signal: new AbortController().signal }

    expect((await base.execute({ handoff: 'keep this' }, exec)).status).toBe('preview')
    expect(engine.compactIfNeeded).not.toHaveBeenCalled()
    harness.fire('session/event', agent.session, { type: 'step/start' })
    const confirmed = await variant.execute({}, exec)

    expect(confirmed).toMatchObject({ status: 'compacted', handoff: 'keep this' })
    expect(engine.compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('disposes the agent variant on agent disposal on legacy DSH', async () => {
    const harness = makeHarness(new BasicCompactionEngine(), [], 'legacy')
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent, scopedRegister } = makeAgent()
    harness.fire('agent/created', { agent })
    const dispose = scopedRegister.mock.results[0]?.value as () => void

    harness.fire('agent/disposed', { agent })

    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('does not query the agents service on the legacy path', async () => {
    const harness = makeHarness(new BasicCompactionEngine(), [], 'legacy')
    await apply(harness.ctx, { enabled: true, summaryInstruction: '' })
    const { agent } = makeAgent('session-1')

    harness.fire('session/event', { id: 'session-1' }, { type: 'agent-preset/selected' })
    harness.fire('session/event', { id: 'session-1' }, { type: 'step/start' })
    harness.fire('agent/created', { agent })

    expect(harness.agents.list).not.toHaveBeenCalled()
    expect(harness.agents.get).not.toHaveBeenCalled()
  })
})
