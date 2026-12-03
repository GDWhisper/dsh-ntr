/** Runtime state for one local-child cancel-and-reopen handoff. */
import { hasPromptSlot, lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession, TurnStreamController } from './turn-stream.ts'

export interface LocalChildReprompt {
  readonly turnSeq: number
  readonly messageId?: string
  readonly partialText?: string
}

/** Tracks the single replacement admitted for one live child turn. */
export class LocalChildRepromptService {
  private readonly pending = new WeakMap<LiveSession, LocalChildReprompt>()

  /** Whether this exact child turn can still be cancelled and replaced. */
  canReplace(session: LiveSession | undefined, controller: TurnStreamController | undefined): boolean {
    return session !== undefined
      && lifecycleOf(session) === 'live'
      && controller !== undefined
      && controller.session === session
      && !controller.stale
      && !controller.hasSettled
      && hasPromptSlot(session)
      // Aborting an empty provisional first turn rolls the lock back and closes
      // the ACP session; the replacement would then run without the task prompt.
      && (session.provisionalLock !== true || controller.sawVisibleBlock)
      && !this.pending.has(session)
  }

  /** Capture the interrupted output before the host abort closes the stream. */
  prepare(session: LiveSession, controller: TurnStreamController, messageId?: string): LocalChildReprompt | undefined {
    if (!this.canReplace(session, controller)) return undefined
    const partialText = controller.handoffText
    const reprompt: LocalChildReprompt = {
      turnSeq: session.turnSeq,
      ...(messageId === undefined ? {} : { messageId }),
      ...(partialText === undefined ? {} : { partialText }),
    }
    this.pending.set(session, reprompt)
    return reprompt
  }

  /** The replacement belonging to this session generation and message, if any. */
  matching(session: LiveSession, messageId?: string): LocalChildReprompt | undefined {
    const reprompt = this.pending.get(session)
    if (reprompt === undefined) return undefined
    if (reprompt.turnSeq !== session.turnSeq) {
      this.pending.delete(session)
      return undefined
    }
    if (reprompt.messageId !== undefined && messageId !== undefined && reprompt.messageId !== messageId) return undefined
    return reprompt
  }

  consume(session: LiveSession, messageId?: string): LocalChildReprompt | undefined {
    const reprompt = this.matching(session, messageId)
    if (reprompt !== undefined) this.pending.delete(session)
    return reprompt
  }

  clear(session: LiveSession): void {
    this.pending.delete(session)
  }
}
