import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'

import { FOCUS_MAX_CHARS, type FocusGuidance } from './focus.js'
import type { PreviewDraft, PreviewGate } from './gate.js'
import { compactionAvailable, createTool, HANDOFF_MAX_CHARS, TOOL_NAME } from './tool.js'

const agent = { id: 'agent-1', session: { id: 'session-main' } } as unknown as Agent

type ServiceFor = (agent: Agent, name: string) => unknown

interface MeterMock {
  measure: (session: unknown) => { totalTokens: number }
  contextPressure: (session: unknown) => { contextWindow?: number }
}

interface CtxOptions {
  agentPresets?: { serviceFor: ServiceFor }
  host?: unknown
  tokenMeter?: MeterMock
}

function makeCtx(options: CtxOptions = {}): Context {
  return {
    get: (name: string) => {
      if (name === 'agentPresets') return options.agentPresets
      if (name === 'compaction') return options.host
      if (name === 'tokenMeter') return options.tokenMeter
      return undefined
    },
    on: () => () => {},
  } as unknown as Context
}

/** Test double for the real step gate: the call after a preview confirms it. */
class ManualGate implements PreviewGate {
  private readonly pending = new WeakMap<Session, PreviewDraft>()

  preview(session: Session, draft: PreviewDraft = {}): void {
    this.pending.set(session, draft)
  }

  confirm(session: Session): PreviewDraft | undefined {
    const draft = this.pending.get(session)
    this.pending.delete(session)
    return draft
  }
}

function makeMeter(totalTokens: number, contextWindow?: number): MeterMock {
  return {
    measure: vi.fn(() => ({ totalTokens })),
    contextPressure: vi.fn(() => (contextWindow === undefined ? {} : { contextWindow })),
  }
}

function makeTool(host?: unknown, meter?: MeterMock, gate: PreviewGate = new ManualGate()): ReturnType<typeof createTool> {
  return createTool(makeCtx({ host, tokenMeter: meter }), { gate })
}

type Execute = ReturnType<typeof createTool>['execute']
type RunContext = Parameters<Execute>[1]

interface Outcome {
  status: 'preview' | 'compacted' | 'unchanged'
  message: string
  usedTokens?: number
  contextWindow?: number
  percent?: number
  shadowedItems?: number
  shadowedTokens?: number
  handoff?: string
  reason?: 'no-range' | 'busy'
  warning?: string
}

function makeExec(override: { agent?: Agent; signal?: AbortSignal } = {}): RunContext {
  return {
    agent: override.agent,
    signal: override.signal ?? new AbortController().signal,
  } as unknown as RunContext
}

/** Drive the alternating protocol: preview first, then the compaction call. */
async function executeAfterPreview(
  tool: ReturnType<typeof createTool>,
  args: unknown,
  exec: RunContext,
): Promise<Outcome> {
  await tool.execute({}, exec)
  return (await tool.execute(args, exec)) as Outcome
}

describe('proactive_compact definition', () => {
  const tool = makeTool()

  it('uses the model-facing name', () => {
    expect(tool.name).toBe('proactive_compact')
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

  it('declares status, message, usage, compaction, reason, and warning outputs', () => {
    expect(tool.output.schema.required).toEqual(['status', 'message'])
    expect(tool.output.schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['preview', 'compacted', 'unchanged'] },
        message: { type: 'string' },
        usedTokens: { type: 'number' },
        contextWindow: { type: 'number' },
        percent: { type: 'number' },
        shadowedItems: { type: 'number' },
        shadowedTokens: { type: 'number' },
        handoff: { type: 'string' },
        reason: { type: 'string', enum: ['no-range', 'busy'] },
        warning: { type: 'string' },
      },
    })
  })

  it('renders the result message as text content', () => {
    expect(tool.output.render({}, { status: 'compacted', message: 'history condensed' })).toEqual([
      { type: 'text', text: 'history condensed' },
    ])
  })
})

describe('proactive_compact execute', () => {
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

    const outcome = await executeAfterPreview(
      tool,
      { handoff: 'a'.repeat(HANDOFF_MAX_CHARS) },
      makeExec({ agent }),
    )

    expect(outcome.status).toBe('unchanged')
    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('accepts an empty handoff and omits the resume note', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    const outcome = await executeAfterPreview(tool, { handoff: '' }, makeExec({ agent }))

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).not.toContain('Resume:')
  })

  it('accepts an omitted handoff on the compaction call and omits the resume note', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    const outcome = await executeAfterPreview(tool, {}, makeExec({ agent }))

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).not.toContain('Resume:')
  })

  it('rejects on the compaction call when no backend is mounted', async () => {
    const tool = makeTool()

    await expect(executeAfterPreview(tool, {}, makeExec({ agent }))).rejects.toThrow(/compaction backend/)
  })

  it('compacts through the backend and reports the outcome', async () => {
    const signal = new AbortController().signal
    const result = { shadowedSeqs: [11, 12, 13], shadowedTokenCount: 987 }
    const compactIfNeeded = vi.fn(async () => result)
    const tool = makeTool({ compactIfNeeded })

    const outcome = await executeAfterPreview(
      tool,
      { handoff: 'ship the next phase' },
      makeExec({ agent, signal }),
    )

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

    const outcome = await executeAfterPreview(tool, {}, makeExec({ agent }))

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

    const outcome = await executeAfterPreview(tool, {}, makeExec({ agent }))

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

    await expect(executeAfterPreview(tool, {}, makeExec({ agent }))).rejects.toBe(failure)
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
      executeAfterPreview(tool, {}, makeExec({ agent, signal: controller.signal })),
    ).rejects.toBe(busy)
  })
})

describe('proactive_compact preview', () => {
  const sessionAgent = { id: 'agent-1', session: { id: 'session-1' } } as unknown as Agent
  const otherAgent = { id: 'agent-2', session: { id: 'session-2' } } as unknown as Agent

  it('reports usage without compacting on the first call', async () => {
    const compactIfNeeded = vi.fn()
    const meter = makeMeter(63400, 128000)
    const tool = makeTool({ compactIfNeeded }, meter)

    const outcome = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(outcome.status).toBe('preview')
    expect(outcome.usedTokens).toBe(63400)
    expect(outcome.contextWindow).toBe(128000)
    expect(outcome.percent).toBe(50)
    expect(outcome.message).toContain('63,400')
    expect(outcome.message).toContain('128,000')
    expect(outcome.message).toContain('(50%)')
    expect(outcome.message).toContain('call proactive_compact again')
    expect(outcome.message).not.toContain('summary now in your context')
    expect(compactIfNeeded).not.toHaveBeenCalled()
    expect(meter.measure).toHaveBeenCalledWith(sessionAgent.session)
  })

  it('compacts on the second call', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1, 2], shadowedTokenCount: 30 }))
    const tool = makeTool({ compactIfNeeded }, makeMeter(1000, 8000))

    const first = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome
    const second = (await tool.execute(
      { handoff: 'next' },
      makeExec({ agent: sessionAgent }),
    )) as Outcome

    expect(first.status).toBe('preview')
    expect(second.status).toBe('compacted')
    expect(second.message).toContain('Resume: next')
    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('reuses the preview handoff when the compaction call omits it', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({ handoff: 'from preview' }, makeExec({ agent }))
    const outcome = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).toContain('Resume: from preview')
    expect(outcome.handoff).toBe('from preview')
    expect(outcome.warning).toBeUndefined()
    expect(outcome.message).not.toContain('Warning:')
  })

  it('warns when the compaction handoff differs from the preview', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({ handoff: 'from preview' }, makeExec({ agent }))
    const outcome = (await tool.execute({ handoff: 'from execution' }, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).toContain('Resume: from execution')
    expect(outcome.warning).toBe('This call overrides the preview for handoff.')
    expect(outcome.message).toContain('Warning: This call overrides the preview for handoff.')
  })

  it('keeps the warning on an unchanged outcome', async () => {
    const compactIfNeeded = vi.fn(async () => null)
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({ handoff: 'from preview' }, makeExec({ agent }))
    const outcome = (await tool.execute({ handoff: 'from execution' }, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('unchanged')
    expect(outcome.warning).toBe('This call overrides the preview for handoff.')
    expect(outcome.message).toContain('Warning: This call overrides the preview for handoff.')
  })

  it('accepts the same handoff after trimming without a warning', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({ handoff: 'next' }, makeExec({ agent }))
    const outcome = (await tool.execute({ handoff: '  next  ' }, makeExec({ agent }))) as Outcome

    expect(outcome.warning).toBeUndefined()
  })

  it('does not warn about a value the preview omitted', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({}, makeExec({ agent }))
    const outcome = (await tool.execute({ handoff: 'added later' }, makeExec({ agent }))) as Outcome

    expect(outcome.message).toContain('Resume: added later')
    expect(outcome.warning).toBeUndefined()
  })

  it('returns to a preview after a compaction', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded }, makeMeter(1000, 8000))

    const first = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome
    const second = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome
    const third = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(first.status).toBe('preview')
    expect(second.status).toBe('compacted')
    expect(third.status).toBe('preview')
    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('keeps the phase per agent', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded }, makeMeter(1000, 8000))

    const first = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome
    const other = (await tool.execute({}, makeExec({ agent: otherAgent }))) as Outcome
    const second = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(first.status).toBe('preview')
    expect(other.status).toBe('preview')
    expect(second.status).toBe('compacted')
    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('re-arms the preview after a failed compaction', async () => {
    const failure = new Error('backend exploded')
    const compactIfNeeded = vi.fn(async () => {
      throw failure
    })
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({}, makeExec({ agent: sessionAgent }))
    await expect(tool.execute({}, makeExec({ agent: sessionAgent }))).rejects.toBe(failure)
    const again = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(again.status).toBe('preview')
  })

  it('does not consume the phase on invalid arguments', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = makeTool({ compactIfNeeded })

    await tool.execute({}, makeExec({ agent: sessionAgent }))
    await expect(
      tool.execute({ handoff: 42 }, makeExec({ agent: sessionAgent })),
    ).rejects.toThrow(/invalid handoff/)
    const outcome = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(outcome.status).toBe('compacted')
  })

  it('omits the window when the route reports none', async () => {
    const tool = makeTool(undefined, makeMeter(5000))

    const outcome = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(outcome.usedTokens).toBe(5000)
    expect(outcome.contextWindow).toBeUndefined()
    expect(outcome.percent).toBeUndefined()
    expect(outcome.message).toContain('5,000')
    expect(outcome.message).toContain('context window size is currently unavailable')
  })

  it('still previews when the host cannot measure usage', async () => {
    const compactIfNeeded = vi.fn()
    const tool = makeTool({ compactIfNeeded })

    const outcome = (await tool.execute({}, makeExec({ agent }))) as Outcome

    expect(outcome.status).toBe('preview')
    expect(outcome.usedTokens).toBeUndefined()
    expect(outcome.contextWindow).toBeUndefined()
    expect(outcome.message).toContain('unavailable')
    expect(outcome.message).toContain('call proactive_compact again')
    expect(compactIfNeeded).not.toHaveBeenCalled()
  })

  it('previews without resolving a compaction backend', async () => {
    const tool = makeTool(undefined, makeMeter(1000, 8000))

    const outcome = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(outcome.status).toBe('preview')
  })
})

describe('proactive_compact step gate', () => {
  function makeGatedTool(host: unknown): {
    tool: ReturnType<typeof createTool>
    fireStep: (session: Session) => void
  } {
    const listeners: Array<(session: unknown, event: unknown) => void> = []
    const ctx = {
      get: (name: string) => (name === 'compaction' ? host : undefined),
      on: (name: string, listener: (session: unknown, event: unknown) => void) => {
        if (name === 'session/event') listeners.push(listener)
        return () => {}
      },
    } as unknown as Context
    return {
      tool: createTool(ctx),
      fireStep: (session) => {
        for (const listener of listeners) listener(session, { type: 'step/start' })
      },
    }
  }

  const gatedAgent = { id: 'agent-g', session: { id: 'session-g' } } as unknown as Agent

  it('compacts when the next step confirms the preview', async () => {
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const { tool, fireStep } = makeGatedTool({ compactIfNeeded })

    const first = (await tool.execute({}, makeExec({ agent: gatedAgent }))) as Outcome
    fireStep(gatedAgent.session)
    const second = (await tool.execute({}, makeExec({ agent: gatedAgent }))) as Outcome

    expect(first.status).toBe('preview')
    expect(second.status).toBe('compacted')
    expect(compactIfNeeded).toHaveBeenCalledTimes(1)
  })

  it('re-previews when the model takes another step first', async () => {
    const compactIfNeeded = vi.fn()
    const { tool, fireStep } = makeGatedTool({ compactIfNeeded })

    const first = (await tool.execute({}, makeExec({ agent: gatedAgent }))) as Outcome
    fireStep(gatedAgent.session)
    fireStep(gatedAgent.session)
    const second = (await tool.execute({}, makeExec({ agent: gatedAgent }))) as Outcome

    expect(first.status).toBe('preview')
    expect(second.status).toBe('preview')
    expect(compactIfNeeded).not.toHaveBeenCalled()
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

describe('proactive_compact summary guidance', () => {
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

  it('exposes focus only on the guidance variant', () => {
    const base = makeTool()
    expect(base.parameters).not.toHaveProperty('properties.focus')
    const variant = createTool(makeCtx({ host: { compactIfNeeded: vi.fn() } }), {
      focus: true,
      instruction: 'keep decisions',
      bridge: makeBridge(),
      gate: new ManualGate(),
    })
    expect(variant.parameters).toMatchObject({
      properties: { focus: { type: 'string', maxLength: FOCUS_MAX_CHARS, description: expect.any(String) } },
    })
    expect(variant.description).toBe(base.description)
  })

  it('remembers per-call guidance and forgets it afterwards', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: 'keep decisions',
      bridge,
      gate: new ManualGate(),
    })

    const outcome = await executeAfterPreview(
      tool,
      { focus: 'exact API names', handoff: 'next' },
      makeExec({ agent: focusAgent() }),
    )

    expect(outcome.status).toBe('compacted')
    expect(bridge.remember).toHaveBeenCalledWith('session-1', {
      instruction: 'keep decisions',
      focus: 'exact API names',
    })
    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('reuses the preview focus when the compaction call omits it', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: '',
      bridge,
      gate: new ManualGate(),
    })

    const sessionAgent = focusAgent()
    await tool.execute(
      { focus: 'from preview', handoff: 'next' },
      makeExec({ agent: sessionAgent }),
    )
    const outcome = (await tool.execute({}, makeExec({ agent: sessionAgent }))) as Outcome

    expect(outcome.status).toBe('compacted')
    expect(outcome.message).toContain('Resume: next')
    expect(outcome.warning).toBeUndefined()
    expect(bridge.remember).toHaveBeenCalledWith('session-1', { instruction: '', focus: 'from preview' })
  })

  it('warns when the compaction focus differs from the preview', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: '',
      bridge,
      gate: new ManualGate(),
    })

    const sessionAgent = focusAgent()
    await tool.execute({ focus: 'from preview' }, makeExec({ agent: sessionAgent }))
    const outcome = (await tool.execute(
      { focus: 'from execution' },
      makeExec({ agent: sessionAgent }),
    )) as Outcome

    expect(outcome.warning).toBe('This call overrides the preview for focus.')
    expect(outcome.message).toContain('Warning: This call overrides the preview for focus.')
    expect(bridge.remember).toHaveBeenCalledWith('session-1', { instruction: '', focus: 'from execution' })
  })

  it('warns about both overridden preview arguments', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: '',
      bridge,
      gate: new ManualGate(),
    })

    const sessionAgent = focusAgent()
    await tool.execute(
      { focus: 'preview focus', handoff: 'preview handoff' },
      makeExec({ agent: sessionAgent }),
    )
    const outcome = (await tool.execute(
      { focus: 'execution focus', handoff: 'execution handoff' },
      makeExec({ agent: sessionAgent }),
    )) as Outcome

    expect(outcome.warning).toBe('This call overrides the preview for handoff and focus.')
  })

  it('remembers the deployment instruction without a per-call focus', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => ({ shadowedSeqs: [1], shadowedTokenCount: 10 }))
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: 'keep decisions',
      bridge,
      gate: new ManualGate(),
    })

    await executeAfterPreview(tool, {}, makeExec({ agent: focusAgent() }))

    expect(bridge.remember).toHaveBeenCalledWith('session-1', { instruction: 'keep decisions' })
    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('does not remember guidance during the preview call', async () => {
    const bridge = makeBridge()
    const tool = createTool(makeCtx({ host: { compactIfNeeded: vi.fn() } }), {
      focus: true,
      instruction: 'keep decisions',
      bridge,
      gate: new ManualGate(),
    })

    const outcome = (await tool.execute(
      { focus: 'exact API names', handoff: 'next' },
      makeExec({ agent: focusAgent() }),
    )) as Outcome

    expect(outcome.status).toBe('preview')
    expect(bridge.remember).not.toHaveBeenCalled()
    expect(bridge.forget).not.toHaveBeenCalled()
  })

  it('does not remember empty guidance', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn(async () => null)
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: '',
      bridge,
      gate: new ManualGate(),
    })

    await executeAfterPreview(tool, { focus: '   ' }, makeExec({ agent: focusAgent() }))

    expect(bridge.remember).not.toHaveBeenCalled()
    expect(bridge.forget).toHaveBeenCalledWith('session-1')
  })

  it('rejects an invalid focus without reaching the backend', async () => {
    const bridge = makeBridge()
    const compactIfNeeded = vi.fn()
    const tool = createTool(makeCtx({ host: { compactIfNeeded } }), {
      focus: true,
      instruction: '',
      bridge,
      gate: new ManualGate(),
    })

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

    const outcome = await executeAfterPreview(tool, { focus: 'ignored' }, makeExec({ agent: focusAgent() }))

    expect(outcome.status).toBe('compacted')
  })
})
