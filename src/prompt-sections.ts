/** Live system-prompt sections for the proactive_compact guidance. */
import type { Context } from '@deepseek-ai/cordis'

/** Minimal shape of the host system-prompt registry used by this plugin. */
interface SystemPromptSection {
  name: string
  order: number
  text: string | (() => string)
  interpolate?: boolean
}

/** The slice of `ctx.systemPrompt` this plugin relies on. */
interface SystemPromptLike {
  section(section: SystemPromptSection): () => void
}

/** Values read fresh on every sync or prompt assembly. */
export interface PromptGuidance {
  /** Current guidance text; empty text renders no section. */
  instruction(): string
  /** Current section orders. */
  orders(): number[]
}

/**
 * Keep one registered section per live order and refresh the order set when the
 * settings form changes it. Section text stays a callback, so content edits need
 * no re-registration and apply on the next assembly.
 */
export class PromptSections {
  private disposers: Array<() => void> = []
  private ordersKey: string | undefined

  constructor(private readonly ctx: Context, private readonly guidance: PromptGuidance) {}

  /** Re-register when the order set changed; retried until the service exists. */
  sync(): void {
    let orders: number[]
    try {
      orders = [...new Set(this.guidance.orders().filter(Number.isFinite))].sort((left, right) => left - right)
    } catch {
      return
    }
    const key = orders.join(',')
    if (key === this.ordersKey) return
    const systemPrompt = this.ctx.get('systemPrompt') as SystemPromptLike | undefined
    if (systemPrompt === undefined) return
    this.disposeSections()
    this.ordersKey = key
    for (const order of orders) {
      this.disposers.push(systemPrompt.section({
        name: `proactive-compact:guidance:${order}`,
        order,
        interpolate: false,
        text: () => {
          const value = this.guidance.instruction()
          return value.trim() === '' ? '' : value
        },
      }))
    }
  }

  /** Remove every registered section. */
  dispose(): void {
    this.disposeSections()
    this.ordersKey = undefined
  }

  private disposeSections(): void {
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // A disposed service already dropped its sections.
      }
    }
  }
}
