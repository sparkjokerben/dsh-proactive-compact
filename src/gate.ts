/** Step-scoped gate for the two-phase proactive compaction protocol. */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'

/** Arguments carried from the preview into the compaction call. */
export interface PreviewDraft {
  readonly handoff?: string
  readonly focus?: string
}

/** A preview shown in one step, offered to the step that follows. */
export interface PreviewGate {
  /** Record that this call showed a preview in the current step. */
  preview(session: Session, draft?: PreviewDraft): void
  /** Consume a preview when the call runs in the step immediately after it. */
  confirm(session: Session): PreviewDraft | undefined
}

interface PendingPreview {
  /** Steps seen since the preview: 0 in the preview step, 1 in the confirming step. */
  seenSteps: number
  readonly draft: PreviewDraft
}

/**
 * Keep a preview alive only for the next assistant step.
 *
 * A preview is recorded in step N. The model sees its result in step N+1,
 * which is the only step where the next call may compact. If the model keeps
 * working instead, the second `step/start` after the preview expires it, and a
 * later call previews again. Turn boundaries also expire it.
 */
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
