import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { FOCUS_MAX_CHARS, type FocusGuidance } from './focus.js'
import { compactionAvailable, createTool, HANDOFF_MAX_CHARS, TOOL_NAME } from './tool.js'

const agent = { id: 'agent-1', session: { id: 'session-main' } } as unknown as Agent

type ServiceFor = (agent: Agent, name: string) => unknown

interface CtxOptions {
  agentPresets?: { serviceFor: ServiceFor }
  host?: unknown
}

function makeCtx(options: CtxOptions = {}): Context {
  return {
    get: (name: string) => {
      if (name === 'agentPresets') return options.agentPresets
      if (name === 'compaction') return options.host
      return undefined
    },
    on: () => () => {},
  } as unknown as Context
}

function makeTool(host?: unknown): ReturnType<typeof createTool> {
  return createTool(makeCtx({ host }))
}

type Execute = ReturnType<typeof createTool>['execute']
type RunContext = Parameters<Execute>[1]

interface Outcome {
  status: 'compacted' | 'unchanged'
  message: string
  shadowedItems?: number
  shadowedTokens?: number
  handoff?: string
  reason?: 'no-range' | 'busy'
}

function makeExec(override: { agent?: Agent; signal?: AbortSignal } = {}): RunContext {
  return {
    agent: override.agent,
    signal: override.signal ?? new AbortController().signal,
  } as unknown as RunContext
}

describe('summary definition', () => {
  const tool = makeTool()

  it('uses the model-facing name', () => {
    expect(tool.name).toBe('summary')
    expect(tool.name).toBe(TOOL_NAME)
  })

  it('carries a non-empty description', () => {
    expect(typeof tool.description).toBe('string')
    expect(tool.description.length).toBeGreaterThan(0)
  })

  it('declares only the optional handoff parameter', () => {
    expect(tool.parameters).toEqual({
      type: 'object',
      properties: {
        handoff: { type: 'string', maxLength: HANDOFF_MAX_CHARS, description: expect.any(String) },
      },
      additionalProperties: false,
    })
  })

  it('declares status, message, compaction, and reason outputs', () => {
    expect(tool.output.schema.required).toEqual(['status', 'message'])
    expect(tool.output.schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['compacted', 'unchanged'] },
        message: { type: 'string' },
        shadowedItems: { type: 'number' },
        shadowedTokens: { type: 'number' },
        handoff: { type: 'string' },
        reason: { type: 'string', enum: ['no-range', 'busy'] },
      },
    })
  })

  it('renders the result message as text content', () => {
    expect(tool.output.render({}, { status: 'compacted', message: 'history condensed' })).toEqual([
      { type: 'text', text: 'history condensed' },
    ])
  })
})

describe('summary execute', () => {
  it('rejects without a calling agent before reaching the backend', async () => {
    const compactIfNeeded = vi.fn()
    const tool = makeTool({ compactIfNeeded })

    await expect(tool.execute({}, makeExec())).rejects.toThrow(/agent/)
    expect(compactIfNeeded).not.toHaveBeenCalled()
  })

  it('rejects a non-string handoff', async () => {
    const tool = makeTool()

    await expect(tool.execute({ handoff: 42 }, makeExec({ agent }))).rejects.toThrow(/invalid handoff/)
  })

  it('rejects a handoff longer than the limit', async () => {
    const tool = makeTool()

    await expect(
      tool.execute({ handoff: 'a'.repeat(HANDOFF_MAX_CHARS + 1) }, makeExec({ agent })),
    ).rejects.toThrow(/invalid handoff/)
  })

  it('accepts a handoff exactly at the limit', async () => {
    const compactIfNeeded = vi.fn(async () => null)
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute(
      { handoff: 'a'.repeat(HANDOFF_MAX_CHARS) },
      makeExec({ agent }),
    )) as Outcome

    expect(outcome.status).toBe('unchanged')
    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('accepts an empty handoff and omits the resume note', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute({ handoff: '' }, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).not.toContain('Resume:')
  })

  it('accepts an omitted handoff and omits the resume note', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).not.toContain('Resume:')
  })

  it('rejects when no backend is mounted', async () => {
    const tool = makeTool()

    await expect(tool.execute({}, makeExec({ agent }))).rejects.toThrow(/compaction backend/)
  })

  it('compacts through the backend and reports the outcome', async () => {
    const signal = new AbortController().signal
    const result = { shadowedSeqs: [11, 12, 13], shadowedTokenCount: 987 }
    const compactIfNeeded = vi.fn(async () => result)
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute(
      { handoff: 'ship the next phase' },
      makeExec({ agent, signal }),
    )) as Outcome

    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
    expect(compactIfNeeded).toHaveBeenCalledWith(agent, 'context-overflow', signal)
    expect(outcome.status).toBe('compacted')
    expect(outcome.message).toContain('3 conversation items')
    expect(outcome.message).toContain('approximately 987 tokens')
    expect(outcome.message).toContain('Resume: ship the next phase')
    expect(outcome.shadowedItems).toBe(3)
    expect(outcome.shadowedTokens).toBe(987)
    expect(outcome.handoff).toBe('ship the next phase')
  })

  it('reports an unchanged conversation when there is nothing to compact', async () => {
    const compactIfNeeded = vi.fn(async () => null)
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(outcome).toEqual({
      status: 'unchanged',
      reason: 'no-range',
      message: expect.stringContaining('No summary was created'),
    })
  })

  it('reports an unchanged conversation when another compaction is running', async () => {
    const busy = Object.assign(new Error('locked'), { name: 'ManualCompactionError', code: 'busy' })
    const compactIfNeeded = vi.fn(async () => {
      throw busy
    })
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('unchanged')
    expect(outcome.reason).toBe('busy')
    expect(outcome.message).toContain('already running')
  })

  it('rethrows unexpected backend failures unchanged', async () => {
    const failure = new Error('backend exploded')
    const compactIfNeeded = vi.fn(async () => {
      throw failure
    })
    const tool = makeTool({ compactIfNeeded })

    await expect(tool.execute({}, makeExec({ agent }))).rejects.toBe(failure)
  })

  it('rethrows the original failure when the signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const busy = Object.assign(new Error('caller cancelled'), {
      name: 'ManualCompactionError',
      code: 'busy',
    })
    const compactIfNeeded = vi.fn(async () => {
      throw busy
    })
    const tool = makeTool({ compactIfNeeded })

    await expect(
      tool.execute({}, makeExec({ agent, signal: controller.signal })),
    ).rejects.toBe(busy)
  })

  it('compacts on every call without a confirmation step', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1, 2], shadowedTokenCount: 30 }))
    const tool = makeTool({ compactIfNeeded })

    const first = (await tool.execute({}, makeExec({ agent }))) as Outcome
    const second = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(first.status).toBe('compacted')
    expect(second.status).toBe('compacted')
    expect(compactIfNeeded).toHaveBeenCalledTimes(2)
  })

  it('does not consume a phase on invalid arguments', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    await expect(
      tool.execute({ handoff: 42 }, makeExec({ agent })),
    ).rejects.toThrow(/invalid handoff/)
    const outcome = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('compacted')
  })
})

describe('compactionAvailable', () => {
  it('returns true when the agent has a compaction backend', () => {
    const when = compactionAvailable(makeCtx({ host: { compactIfNeeded: vi.fn() } }))

    expect(when({ agent })).toBe(true)
  })

  it('returns false when no compaction backend is mounted', () => {
    const when = compactionAvailable(makeCtx())

    expect(when({ agent })).toBe(false)
  })

  it('returns false when preset resolution throws and no host backend exists', () => {
    const serviceFor = vi.fn((): unknown => {
      throw new Error('preset unavailable')
    })
    const when = compactionAvailable(makeCtx({ agentPresets: { serviceFor } }))

    expect(when({ agent })).toBe(false)
  })
})

describe('summary summary guidance', () => {
  function makeBridge(): {
    remember: ReturnType<typeof vi.fn<(sessionId: string, guidance: FocusGuidance) => void>>
    forget: ReturnType<typeof vi.fn<(sessionId: string) => void>>
  } {
    return {
      remember: vi.fn<(sessionId: string, guidance: FocusGuidance) => void>(),
      forget: vi.fn<(sessionId: string) => void>(),
    }
  }

  function focusAgent(): Agent {
    return { id: 'agent-1', session: { id: 'session-1' } } as unknown as Agent
  }

  function makeFocusTool(host: unknown, bridge: ReturnType<typeof makeBridge>, instruction = ''): ReturnType<typeof createTool> {
    return createTool(makeCtx({ host }), { focus: true, instruction, bridge })
  }

  it('exposes focus only on the guidance variant', () => {
    const base = makeTool()
    expect(base.parameters).not.toHaveProperty('properties.focus')
    const variant = makeFocusTool({ compactIfNeeded: vi.fn() }, makeBridge(), 'keep decisions')
    expect(variant.parameters).toMatchObject({
      properties: { focus: { type: 'string', maxLength: FOCUS_MAX_CHARS, description: expect.any(String) } },
    })
    expect(variant.description).toBe(base.description)
  })

  it('remembers per-call guidance and forgets it afterwards', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeFocusTool({ compactIfNeeded }, bridge, 'keep decisions')

    const outcome = (await tool.execute(
      { focus: 'exact API names', handoff: 'next' },
      makeExec({ agent: focusAgent() }),
    )) as Outcome

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).toContain('Resume: next')
    expect(bridge.remember).toHaveBeenCalledWith('session-1', {
      instruction: 'keep decisions',
      focus: 'exact API names',
    })
    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('remembers the deployment instruction without a per-call focus', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeFocusTool({ compactIfNeeded }, bridge, 'keep decisions')

    await tool.execute({}, makeExec({ agent: focusAgent() }))

    expect(bridge.remember).toHaveBeenCalledWith('session-1', { instruction: 'keep decisions' })
    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('does not remember empty guidance', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => null)
    const tool = makeFocusTool({ compactIfNeeded }, bridge)

    await tool.execute({ focus: '   ' }, makeExec({ agent: focusAgent() }))

    expect(bridge.remember).not.toHaveBeenCalled()
    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('forgets guidance after a failed compaction', async () => {
    const bridge = makeBridge()
    const failure = new Error('backend exploded')
    const compactIfNeeded = vi.fn(async () => {
      throw failure
    })
    const tool = makeFocusTool({ compactIfNeeded }, bridge, 'keep decisions')

    await expect(tool.execute({}, makeExec({ agent: focusAgent() }))).rejects.toBe(failure)

    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('rejects an invalid focus without reaching the backend', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn()
    const tool = makeFocusTool({ compactIfNeeded }, bridge)

    await expect(tool.execute({ focus: 42 }, makeExec({ agent: focusAgent() }))).rejects.toThrow(/invalid focus/)
    await expect(
      tool.execute({ focus: 'a'.repeat(FOCUS_MAX_CHARS + 1) }, makeExec({ agent: focusAgent() })),
    ).rejects.toThrow(/invalid focus/)
    expect(compactIfNeeded).not.toHaveBeenCalled()
    expect(bridge.remember).not.toHaveBeenCalled()
  })

  it('ignores a focus argument on the base tool', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 5 }))
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute({ focus: 'ignored' }, makeExec({ agent: focusAgent() }))) as Outcome

    expect(outcome.status).toBe('compacted')
  })
})
