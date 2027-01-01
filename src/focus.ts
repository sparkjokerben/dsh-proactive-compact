import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { resolveCompaction } from './compaction.js'

export const FOCUS_MAX_CHARS = 1000

const BASIC_BACKEND_NAME = 'BasicCompactionEngine'

const GUIDANCE_HEADER = 'The following are the key points to focus on when generating this summary:'

export interface FocusGuidance {
  readonly instruction: string
  readonly focus?: string
}

export interface FocusBridge {
  remember(sessionId: string, guidance: FocusGuidance): void
  forget(sessionId: string): void
}

export function renderFocusGuidance(guidance: FocusGuidance): string | undefined {
  const parts = [guidance.focus?.trim() ?? '', guidance.instruction.trim()]
    .filter(part => part.length > 0)
  if (parts.length === 0) return undefined
  return `${GUIDANCE_HEADER}\n${parts.map(part => `- ${part}`).join('\n')}`
}

export function supportsFocus(ctx: Context, agent: Agent): boolean {
  const engine = resolveCompaction(ctx, agent)
  if (engine === undefined) return false
  let current: object | null = engine
  while (current !== null) {
    const name = (current as { readonly constructor?: { readonly name?: string } }).constructor?.name
    if (name === BASIC_BACKEND_NAME) return true
    current = Object.getPrototypeOf(current) as object | null
  }
  return false
}

export function createFocusBridge(ctx: Context): FocusBridge {
  const pending = new Map<string, FocusGuidance>()
  ctx.effect(() => ctx.on('llm/stream', (options, next): AsyncIterable<StreamChunk> => {
    const purpose = (options as { readonly purpose?: string }).purpose
    if (purpose !== 'compaction' || options.sessionId === undefined) return next()
    const guidance = pending.get(String(options.sessionId))
    if (guidance === undefined) return next()
    const text = renderFocusGuidance(guidance)
    if (text === undefined) return next()
    options.messages = [...options.messages, { role: 'user', content: [{ type: 'text', text }] }]
    return next()
  }, { global: true }), 'proactive-compact focus guidance')
  return {
    remember(sessionId: string, guidance: FocusGuidance): void {
      pending.set(sessionId, guidance)
    },
    forget(sessionId: string): void {
      pending.delete(sessionId)
    },
  }
}
