import { describe, expect, it } from 'vitest'

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'

import { StepPreviewGate } from './gate.js'

type Listener = (session: Session, event: SessionEvent) => void

const session = { id: 'session-1' } as unknown as Session
const otherSession = { id: 'session-2' } as unknown as Session

function makeGate(): {
  gate: StepPreviewGate
  fire: (target: Session, event: SessionEvent) => void
} {
  const listeners: Listener[] = []
  const ctx = {
    on: (name: string, listener: Listener) => {
      if (name === 'session/event') listeners.push(listener)
      return () => {}
    },
  } as unknown as Context
  return {
    gate: new StepPreviewGate(ctx),
    fire: (target, event) => {
      for (const listener of listeners) listener(target, event)
    },
  }
}

function stepStart(): SessionEvent {
  return { type: 'step/start', seq: 1, time: 0, data: { turn: 1, step: 2 } } as unknown as SessionEvent
}

function turnStart(): SessionEvent {
  return { type: 'turn/start', seq: 1, time: 0, data: { turn: 2 } } as unknown as SessionEvent
}

function turnEnd(): SessionEvent {
  return { type: 'turn/end', seq: 1, time: 0, data: { turn: 1, reason: 'completed' } } as unknown as SessionEvent
}

describe('StepPreviewGate', () => {
  it('rejects a confirmation without a preview', () => {
    const { gate } = makeGate()

    expect(gate.confirm(session)).toBeUndefined()
  })

  it('confirms in the step immediately after the preview', () => {
    const { gate, fire } = makeGate()

    gate.preview(session)
    fire(session, stepStart())

    expect(gate.confirm(session)).toEqual({})
    expect(gate.confirm(session)).toBeUndefined()
  })

  it('expires after a second step start', () => {
    const { gate, fire } = makeGate()

    gate.preview(session)
    fire(session, stepStart())
    fire(session, stepStart())

    expect(gate.confirm(session)).toBeUndefined()
  })

  it('does not confirm within the preview step', () => {
    const { gate } = makeGate()

    gate.preview(session)

    expect(gate.confirm(session)).toBeUndefined()
  })

  it('expires at a turn boundary', () => {
    const { gate, fire } = makeGate()

    gate.preview(session)
    fire(session, turnStart())
    expect(gate.confirm(session)).toBeUndefined()

    gate.preview(session)
    fire(session, turnEnd())
    expect(gate.confirm(session)).toBeUndefined()
  })

  it('counts steps per session', () => {
    const { gate, fire } = makeGate()

    gate.preview(session)
    fire(otherSession, stepStart())
    fire(otherSession, stepStart())

    expect(gate.confirm(session)).toBeUndefined()
  })

  it('returns the draft from the preview', () => {
    const { gate, fire } = makeGate()

    gate.preview(session, { handoff: 'next', focus: 'exact names' })
    fire(session, stepStart())

    expect(gate.confirm(session)).toEqual({ handoff: 'next', focus: 'exact names' })
  })

  it('starts a new cycle after a confirmation', () => {
    const { gate, fire } = makeGate()

    gate.preview(session)
    fire(session, stepStart())
    expect(gate.confirm(session)).toEqual({})

    gate.preview(session)
    fire(session, stepStart())
    expect(gate.confirm(session)).toEqual({})
  })
})
