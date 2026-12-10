/**
 * The ambient wait: an agent that answered `session/prompt` at once because it
 * folded our message into a background drain it is already running.
 *
 * The service owns the wait's clocks, the withheld-update buffer and the
 * decision of when the turn closes; the controller keeps the driver segment,
 * the fold and the single closing path (`closeTurn`) and reaches them through
 * {@link AmbientWaitHost}. Extracted from `turn-stream.ts` (P5 split); the
 * timing rules are unchanged — see `awaitAmbient` in docs/AGENTS protocol §6.
 */
import type { LiveSession } from './live-session.ts'
import type { SegmentState, TurnSettle } from './turn-segment.ts'
import { backgroundDeferralLine, codebuddyMetaOf } from './turn-facts.ts'

/** One ambient wait's clocks and the stop reason it will close the turn with. */
interface AmbientWait {
  /** The drain's request id: the turn is waiting on this run, not on its own. */
  requestId: string
  quietTimer: ReturnType<typeof setTimeout>
  hardTimer: ReturnType<typeof setTimeout>
  /** The stop reason the agent's `session/prompt` response carried. */
  stopReason: string
  /**
   * Whether the CEILING closed this wait (the drain was still ticking) rather
   * than silence. A hard ending must keep the session's drain record: the next
   * prompt may be folded into the same run, and it is still alive.
   */
  hard?: boolean
}

/** An update withheld from the segment until the turn's own request id is known. */
export interface PendingAmbientUpdate {
  seq: number
  update: Record<string, unknown>
  /** `JSON.stringify(update).length`, kept so eviction need not re-serialize. */
  chars: number
}

/**
 * Bounds on the updates withheld while a turn's own request id is still
 * unknown (see {@link AmbientWaitService.bufferUpdate}). The buffer exists
 * only for the response window of one prompt, but a chatty drain could stream
 * for a while inside it; over the bound the OLDEST entries are dropped — the
 * transcript still has every one of them.
 */
const PENDING_AMBIENT_MAX_ENTRIES = 200
const PENDING_AMBIENT_MAX_CHARS = 64 * 1024

/** How the wait ended a call: it armed, ignored the call, or closed the turn. */
export type AmbientAwaitOutcome = 'waiting' | 'ignored' | 'no-segment'

export interface AmbientWaitHost {
  readonly session: LiveSession
  /** The driver step on air, if any. */
  segment(): SegmentState | undefined
  /** Whether a wait may begin (`!settled`, not disposed, not already waiting is the service's own state). */
  canStartWait(): boolean
  /** The agent no longer holds a prompt for this turn (the response landed). */
  endTurn(): void
  /** Whether any visible answer TEXT reached the plane this turn (reasoning does not count). */
  sawVisibleText(): boolean
  /** End the turn through the controller's single closing path. */
  closeTurn(outcome: TurnSettle, ambient?: { line?: string; keepAmbient?: boolean; requestId?: string }): void
  /** Fold one update into the segment (the controller's single fold). */
  fold(seg: SegmentState, update: Record<string, unknown>, seq?: number): boolean
  /** Emit prose into the segment. */
  emitProse(seg: SegmentState, type: 'reasoning' | 'text', text: string): void
}

/** The ambient quiet / ceiling windows, read once from the manager's tuning. */
export interface AmbientTuning {
  quietMs: number
  maxMs: number
}

export class AmbientWaitService {
  private wait?: AmbientWait
  private readonly pendingUpdates: PendingAmbientUpdate[] = []
  private pendingChars = 0
  /**
   * Whether the bounded buffer dropped at least one update. The flush then
   * says so in the conversation instead of silently losing the front of the
   * drain's output (constraint 29: ACP payloads are never dropped silently).
   */
  private pendingTruncated = false

  constructor(
    private readonly host: AmbientWaitHost,
    private readonly tuning: AmbientTuning,
  ) {}

  /** Whether an ambient wait is in progress (the turn is the drain's). */
  get waiting(): boolean {
    return this.wait !== undefined
  }

  /** The run this turn waits on, when it waits on one. */
  requestId(): string | undefined {
    return this.wait?.requestId
  }

  /**
   * Keep the turn open for a background drain the agent folded our prompt into.
   *
   * THE SHAPE: the agent answered `session/prompt` at once (CodeBuddy returns
   * `end_turn` in ~14ms when it merges the message into a drain it is already
   * running) and the real answer streams afterwards under the DRAIN's request
   * id. Closing on the response would cut the turn before its text exists —
   * which is exactly the bug this state exists for. So:
   *
   * - the agent-side prompt slot is released (`endTurn`: the response HAS
   *   landed) but the turn is NOT settled: `settled` means "the turn is over",
   *   and it is not — no `turn/end`, no `running = false`, no segment close;
   * - the segment keeps folding the session's updates, with cards suppressed
   *   (see `SegmentState.ambient`): the host must not execute a background
   *   tool for a turn whose answer has not begun;
   * - any update on the session resets the quiet clock, and the drain's end is
   *   its silence (a `session_end` is rejected by the SDK's schema and never
   *   reaches us — never wait for one); a hard ceiling closes what never ends.
   *
   * `no-segment` means there was no live driver step to speak into and the
   * caller closes the turn the ordinary way: nothing can be folded, so holding
   * state that renders nothing would be wrong.
   */
  begin(requestId: string, stopReason: string): AmbientAwaitOutcome {
    if (!this.host.canStartWait() || this.wait !== undefined) return 'ignored'
    const seg = this.host.segment()
    if (seg === undefined || seg.finished) {
      this.dropPending()
      return 'no-segment'
    }
    seg.ambient = true
    // The response landed: the agent no longer holds a prompt for this turn.
    this.host.endTurn()
    // The drain may have spoken BEFORE the response was judged. Those updates
    // were withheld while this turn's own request id was unknowable (see
    // `pendingUpdates`); the turn IS the drain, so they are its answer —
    // folded in arrival order, now that `seg.ambient` suppresses their cards.
    this.flushInto(seg)
    if (seg.finished) return 'no-segment'
    const wait: AmbientWait = {
      requestId,
      quietTimer: setTimeout(() => { this.onQuiet(wait) }, this.tuning.quietMs),
      hardTimer: setTimeout(() => { this.onHard(wait) }, this.tuning.maxMs),
      stopReason,
    }
    wait.quietTimer.unref?.()
    wait.hardTimer.unref?.()
    this.wait = wait
    return 'waiting'
  }

  /** Any session update is evidence the drain still works: push the quiet clock out. */
  noteActivity(): void {
    const wait = this.wait
    if (wait === undefined) return
    clearTimeout(wait.quietTimer)
    wait.quietTimer = setTimeout(() => { this.onQuiet(wait) }, this.tuning.quietMs)
    wait.quietTimer.unref?.()
  }

  /** The drain went quiet: the turn ends with the stop reason the response gave. */
  private onQuiet(wait: AmbientWait): void {
    if (this.wait !== wait) return
    this.finish(wait)
  }

  /** The drain outlived the ceiling: say where the rest will land, then close. */
  private onHard(wait: AmbientWait): void {
    if (this.wait !== wait) return
    const seg = this.host.segment()
    if (seg !== undefined && !seg.finished) {
      this.host.emitProse(seg, 'text', `\n[dsh-ntr] agent "${this.host.session.agentId}" is still running a background task; the rest of its output will appear in the ACP transcript view.\n`)
    }
    // The ceiling is evidence the drain is STILL RUNNING (unlike a quiet close),
    // so the ending keeps the session's drain record; see `closeTurn`.
    wait.hard = true
    // The hard explanation already says the turn was cut short; the deferred
    // line would only repeat it in different words.
    this.finish(wait, { announceDeferral: false })
  }

  /**
   * Close an ambient wait exactly once. A turn that produced no answer TEXT
   * says so: the drain's output is in the ACP transcript view, and this
   * bubble must not be empty (the zero-output report, reworded for a turn that
   * was deferred rather than failed).
   */
  private finish(wait: AmbientWait, options?: { announceDeferral?: boolean }): void {
    if (this.wait !== wait) return
    const line = options?.announceDeferral === false || this.host.sawVisibleText()
      ? undefined
      : backgroundDeferralLine(this.host.session.agentId)
    this.host.closeTurn(
      { kind: 'stop', stopReason: wait.stopReason },
      { line, keepAmbient: wait.hard === true, requestId: wait.requestId },
    )
  }

  /** Drop the ambient wait's clocks (the turn is being closed by someone else). */
  clear(): void {
    const wait = this.wait
    if (wait === undefined) return
    this.wait = undefined
    clearTimeout(wait.quietTimer)
    clearTimeout(wait.hardTimer)
  }

  /**
   * Withhold one drain update until the prompt response says what this turn is.
   * Bounded; the transcript keeps every dropped entry.
   */
  bufferUpdate(seq: number, update: Record<string, unknown>): void {
    const chars = JSON.stringify(update).length
    this.pendingUpdates.push({ seq, update, chars })
    this.pendingChars += chars
    while (this.pendingUpdates.length > PENDING_AMBIENT_MAX_ENTRIES
      || (this.pendingChars > PENDING_AMBIENT_MAX_CHARS && this.pendingUpdates.length > 1)) {
      const dropped = this.pendingUpdates.shift()
      if (dropped === undefined) break
      this.pendingChars -= dropped.chars
      this.pendingTruncated = true
    }
  }

  /** Fold the withheld drain updates into the now-ambient segment, once, in order. */
  private flushInto(seg: SegmentState): void {
    if (this.pendingUpdates.length === 0) {
      this.pendingTruncated = false
      return
    }
    const truncated = this.pendingTruncated
    this.pendingTruncated = false
    const pending = this.pendingUpdates.splice(0, this.pendingUpdates.length)
    this.pendingChars = 0
    if (truncated && !seg.finished) {
      // The front of the drain's output was evicted from the bounded buffer:
      // say so rather than letting the turn quietly start mid-story.
      this.host.emitProse(seg, 'text', '\n[dsh-ntr] background output was truncated; the ACP transcript view still has every update.\n')
    }
    for (const entry of pending) {
      if (seg.finished) break
      this.host.fold(seg, entry.update, entry.seq)
    }
  }

  /**
   * Hand the withheld updates belonging to `acceptedIds` to a detached-worker
   * hold, and drop the rest. The rest is some OTHER run's text: it is dropped
   * (the transcript keeps it), never leaked into this turn's answer.
   *
   * Returns the accepted entries and whether the bounded buffer had already
   * evicted the front of them, so the caller can say so in the conversation.
   */
  takePendingFor(acceptedIds: ReadonlySet<string>): { entries: PendingAmbientUpdate[]; truncated: boolean } {
    const pending = this.pendingUpdates.splice(0, this.pendingUpdates.length)
    this.pendingChars = 0
    const truncated = this.pendingTruncated
    this.pendingTruncated = false
    const entries = pending.filter(entry => {
      const requestId = codebuddyMetaOf(entry.update)?.requestId
      return requestId !== undefined && acceptedIds.has(requestId)
    })
    return { entries, truncated }
  }

  /** Drop withheld drain updates: this turn is not the drain, or it is closing. */
  dropPending(): void {
    this.pendingUpdates.length = 0
    this.pendingChars = 0
    this.pendingTruncated = false
  }
}
