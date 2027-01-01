import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'

export interface PreviewDraft {
  readonly handoff?: string
  readonly focus?: string
}

export interface PreviewGate {
  preview(session: Session, draft?: PreviewDraft): void
  confirm(session: Session): PreviewDraft | undefined
}

interface PendingPreview {
  seenSteps: number
  readonly draft: PreviewDraft
}

export class StepPreviewGate implements PreviewGate {
  private readonly pending = new WeakMap<Session, PendingPreview>()

  constructor(ctx: Context) {
    ctx.on('session/event', (session, event) => {
      if (event.type === 'step/start') {
        const pending = this.pending.get(session)
        if (pending === undefined) return
        if (pending.seenSteps >= 1) {
          this.pending.delete(session)
          return
        }
        pending.seenSteps += 1
        return
      }
      if (event.type === 'turn/start' || event.type === 'turn/end') {
        this.pending.delete(session)
      }
    })
  }

  preview(session: Session, draft: PreviewDraft = {}): void {
    this.pending.set(session, { seenSteps: 0, draft })
  }

  confirm(session: Session): PreviewDraft | undefined {
    const pending = this.pending.get(session)
    this.pending.delete(session)
    return pending?.seenSteps === 1 ? pending.draft : undefined
  }
}
