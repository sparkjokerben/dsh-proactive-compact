/** Per-Session debug projection for summary activity. */
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { TOOL_NAME } from './tool.js'

/** Calls retained in fold state; the view shows the newest slice. */
const MAX_CALLS = 200
/** Calls returned to the client panel. */
const VIEW_CALLS = 100

const totalsSchema = z.object({
  calls: z.number().int().nonnegative(),
  compacted: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
})

const callSchema = z.object({
  callId: z.string().min(1),
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  status: z.enum(['pending', 'compacted', 'unchanged', 'error', 'unknown']),
  at: z.number().optional(),
  handoff: z.string().optional(),
  focus: z.string().optional(),
  reason: z.string().optional(),
  shadowedItems: z.number().optional(),
  shadowedTokens: z.number().optional(),
  error: z.string().optional(),
  note: z.string().optional(),
})

export type ProactiveCall = z.infer<typeof callSchema>

const viewSchema = z.object({
  totals: totalsSchema,
  calls: z.array(callSchema),
})

export type ProactiveCompactView = z.infer<typeof viewSchema>

const stateSchema = z.object({
  calls: z.array(callSchema),
  totals: totalsSchema,
  view: viewSchema,
})

export type ProactiveCompactState = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    proactiveCompact: ProactiveCompactView
  }
}

/** Text of one tool-result message. */
function resultText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: 'text'; text: string } => (
      typeof block === 'object' && block !== null
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string'
    ))
    .map(block => block.text)
    .join('\n')
}

/** Classify one rendered tool result and lift its numbers back out. */
function outcome(call: ProactiveCall, text: string, isError: boolean, errorReason?: string): ProactiveCall {
  if (isError) {
    return {
      ...call,
      status: 'error',
      ...errorReason === undefined ? {} : { error: errorReason },
      ...errorReason !== undefined || text === '' ? {} : { error: text.slice(0, 300) },
    }
  }
  if (text.startsWith('Earlier conversation history (')) {
    const match = /Earlier conversation history \((\d+) conversation items, approximately ([\d,]+) tokens\)/u.exec(text)
    const resume = /\n\nResume: ([\s\S]*)$/u.exec(text)
    return {
      ...call,
      status: 'compacted',
      ...match === null
        ? {}
        : { shadowedItems: Number(match[1]), shadowedTokens: Number((match[2] ?? '').replaceAll(',', '')) },
      ...resume === null ? {} : { handoff: resume[1]?.trim() },
    }
  }
  if (text.startsWith('No summary was created because')) {
    return { ...call, status: 'unchanged', reason: 'no-range' }
  }
  if (text.startsWith('Another context compaction')) {
    return { ...call, status: 'unchanged', reason: 'busy' }
  }
  return { ...call, status: 'unknown', note: text.slice(0, 300) }
}

/** Rebuild the client view from fold state. */
function rebuilt(state: ProactiveCompactState): ProactiveCompactState {
  return { ...state, view: { totals: state.totals, calls: state.calls.slice(-VIEW_CALLS) } }
}

function apply(state: ProactiveCompactState, event: import('@deepseek-ai/dsh-session').SessionEvent): ProactiveCompactState {
  switch (event.type) {
    case 'tool/call': {
      if (event.data.name !== TOOL_NAME) return state
      let handoff: string | undefined
      let focus: string | undefined
      try {
        const args = JSON.parse(event.data.arguments) as { handoff?: unknown; focus?: unknown }
        if (typeof args?.handoff === 'string') handoff = args.handoff
        if (typeof args?.focus === 'string') focus = args.focus
      } catch {
        // Malformed argument JSON already failed in the tool.
      }
      const call: ProactiveCall = {
        callId: event.data.callId,
        turn: event.data.turn,
        step: event.data.step,
        status: 'pending',
        ...handoff === undefined ? {} : { handoff },
        ...focus === undefined ? {} : { focus },
      }
      return rebuilt({
        ...state,
        calls: [...state.calls, call].slice(-MAX_CALLS),
        totals: { ...state.totals, calls: state.totals.calls + 1 },
      })
    }
    case 'tool/result': {
      const index = state.calls.findIndex(call => call.callId === event.data.message.toolCallId)
      if (index < 0) return state
      const current = state.calls[index]
      if (current === undefined || current.status !== 'pending') return state
      const call = outcome(
        { ...current, at: event.time },
        resultText(event.data.message.content),
        event.data.message.isError === true,
        event.data.error?.reason,
      )
      const calls = [...state.calls]
      calls[index] = call
      const totals = { ...state.totals }
      if (call.status === 'compacted') totals.compacted += 1
      else if (call.status === 'unchanged') totals.unchanged += 1
      else if (call.status === 'error') totals.errors += 1
      return rebuilt({ ...state, calls, totals })
    }
    default:
      return state
  }
}

/** Whole-log fold and Client view of summary usage. */
export const proactiveCompactProjection: ProjectionDefinition<'proactiveCompact', ProactiveCompactState> = {
  key: 'proactiveCompact',
  stateVersion: 2,
  stateSchema,
  init: () => {
    const totals = { calls: 0, compacted: 0, unchanged: 0, errors: 0 }
    return { calls: [], totals, view: { totals, calls: [] } }
  },
  apply,
  wire: { summary: false, viewSchema, view: state => state.view },
}
