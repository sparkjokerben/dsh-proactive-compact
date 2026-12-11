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
  it('lifts compaction details and the resume note', () => {
    let state = initial()
    state = projection.apply(state, call('b', 2, 1, '{"handoff":"next","focus":"exact names"}'))
    state = projection.apply(state, result('b',
      'Earlier conversation history (3 conversation items, approximately 1,200 tokens) has been condensed into a summary. '
      + 'Do not treat the summary as truth; key facts still need to be re-verified.\n\nResume: keep going'))

    expect(state.totals).toEqual({ calls: 1, compacted: 1, unchanged: 0, errors: 0 })
    expect(state.view.calls[0]).toMatchObject({
      callId: 'b', turn: 2, step: 1, status: 'compacted', shadowedItems: 3, shadowedTokens: 1200,
      handoff: 'keep going', focus: 'exact names',
    })
  })

  it('classifies unchanged, failure, and unrelated calls', () => {
    let state = initial()
    state = projection.apply(state, event('tool/call', { turn: 1, step: 0, callId: 'x', name: 'bash', arguments: '{}' }))
    expect(state.totals.calls).toBe(0)

    state = projection.apply(state, call('c', 1, 0))
    state = projection.apply(state, result('c', 'Another context compaction is already running, so this call did not create a summary.'))
    expect(state.view.calls[0]).toMatchObject({ status: 'unchanged', reason: 'busy' })
    expect(state.totals.unchanged).toBe(1)

    state = projection.apply(state, call('d', 1, 1))
    state = projection.apply(state, result('d', 'No summary was created because no safe compactable range was available.'))
    expect(state.view.calls[1]).toMatchObject({ status: 'unchanged', reason: 'no-range' })
    expect(state.totals.unchanged).toBe(2)

    state = projection.apply(state, call('e', 1, 2))
    state = projection.apply(state, result('e', 'boom', true))
    expect(state.view.calls[2]).toMatchObject({ status: 'error', error: 'boom' })
    expect(state.totals.errors).toBe(1)
  })

  it('keeps an unrecognized result as unknown', () => {
    let state = initial()
    state = projection.apply(state, call('f', 1, 0))
    state = projection.apply(state, result('f', 'something else entirely'))

    expect(state.view.calls[0]).toMatchObject({ status: 'unknown', note: 'something else entirely' })
    expect(state.totals).toEqual({ calls: 1, compacted: 0, unchanged: 0, errors: 0 })
  })

  it('produces a schema-valid client view', () => {
    let state = initial()
    state = projection.apply(state, call('a', 1, 0))
    state = projection.apply(state, result('a',
      'Earlier conversation history (2 conversation items, approximately 100 tokens) has been condensed into a summary. '
      + 'Do not treat the summary as truth; key facts still need to be re-verified.'))
    expect(projection.wire?.viewSchema.parse(state.view)).toEqual(state.view)
  })
})
