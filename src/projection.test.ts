import { describe, expect, it } from 'vitest'

import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionHeader, SessionLogOffset } from '@deepseek-ai/dsh-session/types'

import { proactiveCompactProjection as projection } from './projection.js'

let seq = 0
function event(type: string, data: unknown): SessionEvent {
  seq += 1
  return { type, data, seq, time: seq * 1000 } as unknown as SessionEvent
}

function call(callId: string, turn: number, step: number, args = '{}'): SessionEvent {
  return event('tool/call', { turn, step, callId, name: 'summary', arguments: args })
}

function result(callId: string, text: string, isError = false): SessionEvent {
  return event('tool/result', {
    turn: 1, step: 0,
    message: { toolCallId: callId, content: [{ type: 'text', text }], isError },
  })
}

function initial() {
  seq = 0
  return projection.init({} as SessionHeader, 0 as SessionLogOffset)
}

describe('proactiveCompact projection', () => {
  it('bumps state version to invalidate v2 checkpoints', () => {
    expect(projection.stateVersion).toBe(3)
  })

  it('lifts preview usage out of the message', () => {
    let state = initial()
    state = projection.apply(state, call('a', 1, 0, '{"handoff":"continue"}'))
    state = projection.apply(state, result('a',
      'Current context: about 12,345 / 1,000,000 tokens used (1%). This is a pre-compaction confirmation.'))

    expect(state.totals).toEqual({ calls: 1, previews: 1, executions: 0, errors: 0 })
    expect(state.view.calls[0]).toMatchObject({
      callId: 'a', status: 'preview', usedTokens: 12345, contextWindow: 1000000, percent: 1, handoff: 'continue',
    })
  })

  it('lifts compaction details and the resume note', () => {
    let state = initial()
    state = projection.apply(state, call('b', 2, 1))
    state = projection.apply(state, result('b',
      'Earlier conversation history (3 conversation items, approximately 120 tokens) has been condensed into a summary. '
      + 'Do not treat the summary as truth; key facts still need to be re-verified.\n\nResume: keep going'))

    expect(state.totals).toEqual({ calls: 1, previews: 0, executions: 1, errors: 0 })
    expect(state.view.calls[0]).toMatchObject({
      status: 'compacted', shadowedItems: 3, shadowedTokens: 120, handoff: 'keep going',
    })
  })

  it('classifies unchanged, failure, and unrelated calls', () => {
    let state = initial()
    state = projection.apply(state, event('tool/call', { turn: 1, step: 0, callId: 'x', name: 'bash', arguments: '{}' }))
    expect(state.totals.calls).toBe(0)

    state = projection.apply(state, call('c', 1, 0))
    state = projection.apply(state, result('c', 'Another context compaction is already running, so this call did not create a summary.'))
    expect(state.view.calls[0]).toMatchObject({ status: 'unchanged', reason: 'busy' })
    expect(state.totals.executions).toBe(1)

    state = projection.apply(state, call('d', 1, 1))
    state = projection.apply(state, result('d', 'boom', true))
    expect(state.view.calls[1]).toMatchObject({ status: 'error', error: 'boom' })
    expect(state.totals.errors).toBe(1)
  })

  it('produces a schema-valid client view', () => {
    let state = initial()
    state = projection.apply(state, call('a', 1, 0))
    state = projection.apply(state, result('a', 'Current context: about 100 tokens; the context window size is currently unavailable and is typically 1M. Preview.'))
    expect(projection.wire?.viewSchema.parse(state.view)).toEqual(state.view)
  })
})
