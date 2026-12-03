import { describe, expect, it, vi } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { createFocusBridge, renderFocusGuidance, supportsFocus } from './focus.js'

type StreamHandler = (
  options: {
    purpose?: string
    sessionId?: unknown
    messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }>
  },
  next: () => AsyncIterable<unknown>,
) => AsyncIterable<unknown>

const emptyStream = (): AsyncIterable<unknown> => (async function* () {})()

function makeBridge(): { bridge: ReturnType<typeof createFocusBridge>; stream: () => StreamHandler; on: ReturnType<typeof vi.fn> } {
  let handler: StreamHandler | undefined
  const on = vi.fn((name: string, listener: StreamHandler) => {
    if (name === 'llm/stream') handler = listener
    return vi.fn()
  })
  const effect = vi.fn((execute: () => unknown) => execute())
  const ctx = { on, effect, get: () => undefined } as unknown as Context
  const bridge = createFocusBridge(ctx)
  return {
    bridge,
    on,
    stream: () => {
      if (handler === undefined) throw new Error('llm/stream listener not installed')
      return handler
    },
  }
}

describe('renderFocusGuidance', () => {
  it('emits per-call focus before the deployment instruction', () => {
    expect(renderFocusGuidance({ instruction: 'keep decisions', focus: 'exact API names' })).toBe(
      'The following are the key points to focus on when generating this summary:'
      + '\n- exact API names\n- keep decisions',
    )
  })

  it('trims every part and skips empty ones', () => {
    expect(renderFocusGuidance({ instruction: '  ', focus: '  keep X  ' }))
      .toContain('- keep X')
    expect(renderFocusGuidance({ instruction: '', focus: '   ' })).toBeUndefined()
  })
})

describe('createFocusBridge', () => {
  it('installs a global llm/stream listener through the effect', () => {
    const { on } = makeBridge()
    expect(on).toHaveBeenCalledWith('llm/stream', expect.any(Function), { global: true })
  })

  it('appends guidance to the matching compaction call only', () => {
    const { bridge, stream } = makeBridge()
    bridge.remember('session-1', { instruction: 'keep decisions', focus: 'exact API names' })
    const next = vi.fn(() => emptyStream())
    const messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> = []
    const options = { purpose: 'compaction', sessionId: 'session-1', messages }

    stream()(options, next)

    expect(next).toHaveBeenCalledTimes(1)
    // The original array is untouched; the call receives a new one.
    expect(messages).toHaveLength(0)
    expect(options.messages).toHaveLength(1)
    const appended = options.messages[0]
    expect(appended?.role).toBe('user')
    expect(appended?.content[0]?.text).toContain('The following are the key points to focus on when generating this summary')
    expect(appended?.content[0]?.text).toContain('- exact API names')
    expect(appended?.content[0]?.text).toContain('- keep decisions')
  })

  it('ignores other auxiliary purposes', () => {
    const { bridge, stream } = makeBridge()
    bridge.remember('session-1', { instruction: 'keep decisions' })
    const next = vi.fn(() => emptyStream())
    const options = { purpose: 'session-title', sessionId: 'session-1', messages: [] as never[] }

    stream()(options, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(options.messages).toHaveLength(0)
  })

  it('ignores other sessions and forgotten guidance', () => {
    const { bridge, stream } = makeBridge()
    bridge.remember('session-1', { instruction: 'keep decisions' })
    const next = vi.fn(() => emptyStream())

    const other = { purpose: 'compaction', sessionId: 'session-2', messages: [] as never[] }
    stream()(other, next)
    expect(other.messages).toHaveLength(0)

    bridge.forget('session-1')
    const forgotten = { purpose: 'compaction', sessionId: 'session-1', messages: [] as never[] }
    stream()(forgotten, next)
    expect(forgotten.messages).toHaveLength(0)
  })
})

describe('supportsFocus', () => {
  class BasicCompactionEngine {}
  class DerivedEngine extends BasicCompactionEngine {}
  class OtherEngine {}

  const agent = { id: 'agent-1' } as unknown as Agent

  function ctxWith(engine: unknown): Context {
    return {
      get: (name: string) => (name === 'compaction' ? engine : undefined),
    } as unknown as Context
  }

  it('accepts the shipped basic backend and its subclasses', () => {
    expect(supportsFocus(ctxWith(new BasicCompactionEngine()), agent)).toBe(true)
    expect(supportsFocus(ctxWith(new DerivedEngine()), agent)).toBe(true)
    expect(supportsFocus(ctxWith({ constructor: { name: 'BasicCompactionEngine' } }), agent)).toBe(true)
  })

  it('rejects other backends and a missing backend', () => {
    expect(supportsFocus(ctxWith(new OtherEngine()), agent)).toBe(false)
    expect(supportsFocus(ctxWith(undefined), agent)).toBe(false)
  })
})
