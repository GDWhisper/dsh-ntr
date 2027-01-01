import {
  BOOKKEEPING_UPDATES, USER_ECHO_UPDATES,
  EventHub,
  acpToolCallDelta,
  acpToolCallFromUpdate,
  CompactionEnvelopeFilter,
  compactCompletionLine,
  describeUnhandledUpdate,
  formatCompactionNotification,
  isChildSessionUpdate,
  isFinalToolCallStatus,
  TurnCreditsAccumulator,
  updateContentToText,
  type AcpToolCallSnapshot,
  type Transcript,
} from '../impl.ts'
import type { AcpEvent, StreamChunk } from '../protocol.ts'
import { TurnUsageLedger } from './turn-usage-ledger.ts'
import { BACKGROUND_REPORT_MAX, recordAcpToolOutput, releaseAllToolOutputWaiters } from './registries.ts'
import { AsyncQueue } from './async-queue.ts'
// Type-only edge into the manager; erased completely at runtime, so the
// manager → controller value import stays acyclic.
import type { BridgeManager } from './manager.ts'
import type { LiveSession } from './live-session.ts'
import { releasePromptSlot } from './session-lifecycle.ts'
import { activeDrain, drainOf, isConsumedDrain, markNotice, openDrainGeneration, startDrain, stopDrain, touchDrain } from './drain-record.ts'
import { ReplayEchoGuard, isTextualContent } from './agy-echo-guard.ts'
import { expiredChatLine, permissionChatLine } from './expired-ask.ts'
import {
  KNOWN_TOOL_CALL_MAX,
  chunkTextOf,
  codebuddyMetaOf,
  isAmbientOwned,
  isRetiredAmbientId,
  retireAmbientId,
  reviveAmbientId,
} from './turn-facts.ts'
import type { SegmentFinishReason, SegmentState, TurnSettle } from './turn-segment.ts'
import { AmbientWaitService } from './ambient-wait.ts'
import { BackgroundHoldService } from './background-hold.ts'
import { TurnBurstMeter } from './turn-burst.ts'
import { commitNtrAdvisorTail, notifyNtrAdvisorToolCompleted, resetNtrAdvisorTail } from './advisor-ntr.ts'
export {
  KNOWN_TOOL_CALL_MAX,
  RETIRED_AMBIENT_RECENT_MIN_MS,
  chunkTextOf,
  clearAmbientState,
  codebuddyMetaOf,
  dispatchWithinWindows,
  expireAmbientDrain,
  hasPendingBackgroundWork,
  hasRecentRetiredAmbient,
  isRetiredAmbientId,
  permissionToolName,
  retireAmbientId,
  reviveAmbientId,
  silenceWindowsOf,
} from './turn-facts.ts'
export { activeDrain, drainOf, isConsumedDrain, markNotice, openDrainGeneration, startDrain, stopDrain, touchDrain }

export type { LiveSession } from './live-session.ts'

// ---- Segmented turn streaming ----

/**
 * How long a card-bearing segment waits for the agent to stop disclosing the
 * open call's arguments before the block is settled.
 *
 * The settling rule (`docs/acp-convergence.md` §1.8) cuts a segment at the
 * next non-tool event — for a long-running tool, the agent's next words come
 * only AFTER it finished. The host's "preparing" row reads the operation from
 * the args JSON's `description`: the first delta carries the announce's args,
 * but an ACP restatement is a whole replacement no concatenating
 * `argumentsDelta` can express, so it otherwise reaches the row only at segment
 * close. A short quiet window closes the tool-call BLOCK (not the segment): the
 * `block-end` re-settles the row's args so the restated operation shows while
 * the tool still runs; host-side settle, watchdog and continuation are unchanged.
 *
 * Long enough to batch the announce → rewrite burst observed on
 * CodeBuddy (all within the same tick or two), short enough to read as live.
 */
const CARD_SETTLE_QUIET_MS = 500

/**
 * The state of ONE ACP prompt, shared across every driver step of the turn.
 *
 * The controller owns the hub subscription (for the whole agent-side turn, not
 * per stream() call), the transcript cursor (segments resume by replaying
 * `transcript.since(cursor)` — events that arrive while no segment is open are
 * recorded, never lost), the seen-call registry (a call id gets exactly one
 * card per turn, wherever its restatements land), and the turn-level facts
 * (`sawVisibleBlock`) that outlive any single segment.
 */
export class TurnStreamController {
  private segment: SegmentState | undefined
  private settled = false
  /** Whether the turn's closing work already ran (see `closeTurn`). */
  private closedTurn = false
  private disposed = false
  private readonly seenCalls = new Set<string>()
  private readonly completedToolCalls = new Set<string>()
  private readonly announcedKinds = new Map<string, string>()
  /** Narrative lines (permission asks) that arrived while no segment was open. */
  private readonly pendingProse: string[] = []
  sawVisibleBlock = false
  handoffInjected = false
  /**
   * This turn already rolled its provisional lock back (a zero-output first
   * turn cancelled before its prompt settled). A LATE close of the same turn
   * must not mistake that for a commit and clear the pending handoff.
   */
  private firstTurnRolledBack = false
  /** The first-turn commit callback already ran for this turn (fires at most once). */
  private handoffNotified = false
  /**
   * Whether THIS turn streamed its own prose (text or reasoning), i.e. an
   * answer that is not the background drain's. Tool cards do not count — a
   * drain that only ran tools delivered no words to the conversation.
   */
  private sawAgentProse = false
  /**
   * Whether any `agent_message_chunk` text reached the plane. Reasoning does
   * not count: a steer whose drain only thought is still a turn with no answer
   * text, and must say so when it closes.
   */
  private sawVisibleText = false
  /**
   * The visible answer text this turn streamed (agent MESSAGE chunks only, in
   * order). `closeTurn` publishes it as
   * {@link LiveSession.lastTurnAnswerText}, so the transcript watcher can tell
   * the turn's own answer — written late — from a new report.
   *
   * Bounded by {@link BACKGROUND_REPORT_MAX}: the field keeps only the newest
   * slice and `turnAnswerOverflow` records that the beginning was dropped, so
   * `closeTurn` publishes `undefined` instead of a prefix (a truncated prefix
   * would silently misclassify a genuinely new answer as this turn's own).
   * {@link handoffText} trims the same slice further for a local-child reprompt.
   */
  private turnAnswerText = ''
  /** The answer exceeded {@link BACKGROUND_REPORT_MAX}; no equality evidence. */
  private turnAnswerOverflow = false
  /**
   * The replay deduplication guard for the late step Antigravity flushes at
   * this turn's start (thought and text, each with its own key). Its lifetime
   * is event-bound: the record dies at this turn's close, not on a clock.
   */
  private readonly echoGuard: ReplayEchoGuard
  /**
   * The drain run ids whose visible answer text this turn FOLDED (the fold
   * treatment set). `closeTurn`'s quiet close reads it to decide the
   * `retireAmbientId` delivery PER RUN: only an answer the user has SEEN is
   * delivered — a close that printed nothing but the deferral line must leave
   * the id unconsumed, or a run that revives with the real answer would be
   * eaten by the consumed drain record and never reach the chat.
   *
   * Per RUN id, never one turn-level bit: one turn can fold run A's answer
   * while the ambient record has already moved to run B. A turn-level bit would
   * then consume B (which delivered nothing — its revival could never wake
   * again) and spare A (whose answer is already on screen — its revival would
   * answer the same text twice). Ids, not "folded anything".
   */
  private readonly foldedDrainIds = new Set<string>()
  /**
   * The CodeBuddy request id this turn has adopted as its own (from the
   * prompt RESPONSE's `conversationRequestId`, or from the first update that
   * named one). Used to keep a background drain's prose out of the user's
   * answer; `undefined` means "unknown" and nothing is split (fail-open).
   */
  private turnRequestId?: string
  /**
   * The prompt response named no conversation turn while a drain this session
   * retired RECENTLY may still be running without re-announcing. The turn still
   * settles at once (a drain record that no update revived is not waited on),
   * but its zero-output report says the turn may have been folded into that run
   * instead of blaming the agent and suggesting a resend.
   */
  private recentRetiredDrain = false
  /** The outcome of a settle whose closing work is waiting one macrotask (see `settle`). */
  private pendingOutcome?: TurnSettle
  private closeScheduled = false
  /**
   * The bounded wait that settles an open card's block while the agent is
   * still running the tool (see {@link CARD_SETTLE_QUIET_MS}). Only armed for
   * a segment whose open card has disclosed arguments.
   */
  private cardSettleTimer?: ReturnType<typeof setTimeout>
  private cursorSeq: number
  private readonly usageLedger = new TurnUsageLedger()
  /** Agent-reported credit consumption for this turn (CodeBuddy ledger / Qoder cumulative delta). */
  private readonly creditsLedger: TurnCreditsAccumulator
  /** The turn's burst metric (live frames only; finalized before `turn/end`). */
  private readonly burst: TurnBurstMeter
  /**
   * The ambient wait (a prompt the agent folded into a drain it was already
   * running) and the detached-worker hold (a turn kept open for the workers its
   * `Agent` call dispatched). Both own their clocks and records; the controller
   * keeps the segment, the fold and the single closing path.
   */
  private readonly ambient: AmbientWaitService
  private readonly background: BackgroundHoldService
  /**
   * When this controller was built. Only a drain announced AFTER this moment
   * may be adopted by the hold: an `ambient` record that predates the turn is
   * some earlier run's, and folding its text would mix two answers.
   */
  private readonly constructedAt: number

  private readonly compactionStatuses = new Map<string, string>()

  constructor(
    private readonly manager: BridgeManager,
    private readonly hub: EventHub,
    readonly session: LiveSession,
    readonly turnId: string,
    /** Releases the agent-side turn slot (the `beginTurn` settler; idempotent). */
    private readonly endTurn: () => void,
    private readonly rollbackFirstTurn: (session: LiveSession) => void,
    private readonly compactPrompt: boolean = false,
    private readonly onFirstTurnCommitted?: (session: LiveSession) => void,
  ) {
    this.turnSeqAtStart = session.turnSeq
    this.cursorSeq = session.transcript.head
    this.constructedAt = Date.now()
    this.echoGuard = new ReplayEchoGuard(session, this.constructedAt)
    this.creditsLedger = new TurnCreditsAccumulator(session.creditTotal)
    this.ambient = new AmbientWaitService({
      session,
      segment: () => this.segment,
      canStartWait: () => !this.settled && !this.disposed,
      endTurn: () => this.endTurn(),
      sawVisibleText: () => this.sawVisibleText,
      closeTurn: (outcome, options) => this.closeTurn(outcome, options),
      fold: (seg, update, seq) => this.foldInto(seg, update, seq),
      emitProse: (seg, type, text) => this.emitProse(seg, type, text),
    }, manager.ambientTuning)
    this.background = new BackgroundHoldService({
      session,
      segment: () => this.segment,
      canOpenHold: () => !this.settled && !this.disposed && !this.closedTurn && !this.stale,
      endTurn: () => this.endTurn(),
      closeTurn: (outcome, options) => this.closeTurn(outcome, options),
      terminalizeDispatches: ids => this.manager.terminalizeSessionDispatches(session, 'unknown', ids),
      notice: line => this.hub.broadcast({ type: 'agent/notice', agentId: session.agentId, level: 'info', text: line.trim() }),
      fold: (seg, update, seq) => this.foldInto(seg, update, seq),
      emitProse: (seg, type, text) => this.emitProse(seg, type, text),
    }, this.ambient, manager.backgroundTuning, manager.ambientTuning, this.constructedAt)
    this.burst = new TurnBurstMeter({
      session,
      turnId,
      broadcast: frame => this.hub.broadcast(frame),
      noteBurst: (outputTokens, burstMs) => this.manager.noteSessionBurst(session, outputTokens, burstMs),
    }, session.transcript.head)
    this.unsubscribe = hub.subscribe(event => this.onEvent(event))
    resetNtrAdvisorTail(session, this.cursorSeq)
  }

  private readonly unsubscribe: () => void
  private readonly turnSeqAtStart: number

  /** The transcript cursor: everything at or below it is already folded or recorded. */
  get replayCursor(): number {
    return this.cursorSeq
  }

  /** Whether the agent already settled its `session/prompt` for this turn. */
  get hasSettled(): boolean { return this.settled }
  /** Whether closing work already ran or this controller is stale. */
  get isTurnClosed(): boolean { return this.closedTurn || this.stale }

  /** Whether a segment is on air — the agent is expected to speak into a live driver step. */
  get hasOpenSegment(): boolean {
    return this.segment !== undefined && !this.segment.finished
  }

  /** Generation guard: a controller whose turn has been superseded must not touch the session. */
  get stale(): boolean {
    return this.disposed || this.session.turnSeq !== this.turnSeqAtStart
  }

  /**
   * Open the next segment and replay everything that landed since the cursor.
   * Visible events fold into the new segment (a card that was announced
   * between segments opens here); tool records are idempotent. Replaying may
   * itself finish the segment (card followed by prose — the prose belongs to
   * the NEXT message): the replay stops AT the cutting event without
   * consuming it, so the next segment replays it again.
   */
  startSegment(): SegmentState {
    // The host has committed the previous step's assistant message before it
    // starts the next driver step; advance the NTR advisor tail cursor past it.
    commitNtrAdvisorTail(this.session, this.cursorSeq)
    // A step opening on an already settled turn (the response landed a tick
    // ago and the tail drain is still scheduled) closes that turn FIRST: the
    // step must read a settled controller and the session must not stay
    // `running` across the macrotask boundary — the host's next prompt would be
    // refused as busy for no reason.
    this.flushScheduledClose()
    // A step opening is the HOST handing the turn back to the agent — this
    // runs for the first step and for each continuation after the host
    // executed a card. The watchdog measures the stretch the AGENT holds the
    // floor, so the bounded gap a host step owns must not count as agent
    // silence; resetting here cannot mask a later agent silence because the
    // reset itself is bounded by one driver step.
    this.session.lastAgentActivityAt = Date.now()
    const seg: SegmentState = {
      queue: new AsyncQueue<StreamChunk>(),
      index: -1,
      activeType: null,
      activeText: '',
      outputChars: 0,
      activeToolCall: undefined,
      hasCard: false,
      // A segment opened DURING an ambient wait (never the steered first step,
      // which marks its own) inherits the suppression: the drain's tools still
      // stay transcript-only until the turn closes. A detached-worker hold
      // suppresses its cards for the same reason, and a PARKED hold must
      // suppress from the first replayed update on — the drain's TaskOutput
      // arrives in exactly that step.
      ambient: this.ambient.waiting || this.background.hasHold(),
      cardSettled: false,
      settledArgsRaw: '',
      finished: false,
    }
    this.segment = seg
    const entries = this.session.transcript.since(this.cursorSeq)
    for (const entry of entries) {
      if (seg.finished) break
      const update = entry.update as Record<string, unknown>
      // The live path's splits, mirrored: a drain's prose parked between steps
      // is still not this turn's answer (foreign ids; ambient-owned, id unknown).
      if (this.isForeignAmbientText(update)) {
        this.recordWithoutSegment(update)
        this.cursorSeq = entry.seq
        continue
      }
      if (!seg.ambient && this.turnRequestId === undefined && isAmbientOwned(this.session, update)) {
        this.recordWithoutSegment(update)
        this.cursorSeq = entry.seq
        continue
      }
      if (!this.foldInto(seg, update, entry.seq)) break
      this.cursorSeq = entry.seq
    }
    if (!seg.finished && this.pendingProse.length > 0) {
      // Narrative that arrived between segments (a permission ask during card
      // execution): it belongs to the turn's story, so it opens this segment.
      const lines = this.pendingProse.splice(0, this.pendingProse.length).join('')
      this.emitProse(seg, 'reasoning', lines)
    }
    if (!seg.finished) {
      // The host opened the continuation step for the Agent card: the hold
      // finally has a driver step to speak the drain's answer into.
      this.background.adoptParked(seg)
    }
    if (this.settled) this.finishAfterSettle(seg)
    return seg
  }

  /** Finish the segment on air (if any). Used by cancel paths and teardown. */
  finishActive(reason: SegmentFinishReason): void {
    if (this.segment !== undefined) this.finishSegment(this.segment, reason)
  }

  /** Whether this turn already streamed prose of its own (not a drain's). */
  get hasAgentProse(): boolean {
    return this.sawAgentProse
  }

  /** Bounded visible answer text for a local-child cancel-and-reopen handoff. */
  get handoffText(): string | undefined {
    return this.turnAnswerText === '' ? undefined : this.turnAnswerText
  }

  /**
   * The prompt response named no conversation turn while a drain the session
   * retired recently may still be running (and did not re-announce): the turn
   * cannot be held open, but a zero-output report must not blame the agent.
   * See `hasRecentRetiredAmbient` for the window.
   */
  noteRecentRetiredDrain(): void {
    this.recentRetiredDrain = true
  }

  /** A dispatch created while this turn was on air: the only work a hold waits for. */
  noteTurnDispatch(toolCallId: string): void {
    this.background.noteTurnDispatch(toolCallId)
  }

  /** Whether the prompt response should keep this turn open for a detached worker. */
  detachedHoldWanted(holdWorkerPhase: boolean): boolean {
    return this.background.detachedHoldWanted(holdWorkerPhase)
  }

  /**
   * Keep the turn open for a background drain the agent folded our prompt into
   * (see `AmbientWaitService.begin`): the response released the prompt slot but
   * the real answer streams under the drain's request id. A turn with no live
   * driver step cannot fold anything, so it closes the ordinary way.
   */
  awaitAmbient(requestId: string, stopReason: string): void {
    if (this.ambient.begin(requestId, stopReason) === 'no-segment') this.settle({ kind: 'stop', stopReason })
  }

  /**
   * Hold the turn open for the detached worker(s) its `Agent` tool calls
   * dispatched (see `BackgroundHoldService.holdForBackgroundDispatch`).
   */
  holdForBackgroundDispatch(stopReason: string, requestId?: string): void {
    this.background.holdForBackgroundDispatch(stopReason, requestId)
  }

  /** A session-level dispatch frame landed (see `BackgroundHoldService.onDispatchFrame`). */
  onBackgroundDispatchFrame(): void {
    this.background.onDispatchFrame()
  }

  /** The agent announced the drain that carries a detached worker's report. */
  onBackgroundDrainAnnounced(requestId: string): void {
    this.background.onDrainAnnounced(requestId)
  }

  /** Every known dispatch reported: a live hold moves to its drain phase. */
  onAllDispatchesCompleted(): void {
    this.background.onAllDispatchesCompleted()
  }

  /** A worker's own tool call moved: the long-tier silence evidence (see `onWorkerToolCall`). */
  onWorkerToolCall(kind: string, toolCallId: string, status: string): void {
    this.background.onWorkerToolCall(kind, toolCallId, status)
  }

  /** The agent settled its `session/prompt`. Ends the turn's streaming face. */
  settle(outcome: TurnSettle): void {
    if (this.settled) return
    if (outcome.kind !== 'error' && outcome.usage !== undefined) this.usageLedger.recordPromptUsage(outcome.usage)
    // `settled` is claimed NOW (a second settle, a cancel or a watchdog that
    // races the tail drain must find the turn already spoken for), but the
    // CLOSING work waits one macrotask: the SDK dispatches `session/update`
    // notifications independently of the `session/prompt` RESPONSE, so the
    // agent's last chunks can still be queued when this lands (see
    // `settleTranscript`). Only what already reached the transcript is read —
    // one macrotask, never an open-ended wait.
    this.settled = true
    this.ambient.clear()
    this.ambient.dropPending()
    // An outside ending (watchdog, cancel) abandons a detached-worker hold: its
    // run is no longer this turn's, so its id is retired before the close.
    this.background.clear({ retire: true })
    this.pendingOutcome = outcome
    this.closeScheduled = true
    setImmediate(() => { this.flushScheduledClose() })
  }

  /**
   * Force the local end of this turn — the cancel fallback and any watchdog
   * that reached the controller. Runs the SAME closing work as a normal settle
   * (`closeTurn`): the ambient clocks stop, the on-air segment closes (so the
   * driver step parked on its queue ends), exactly one `turn/end` goes out
   * with THIS turn's id, the session stops running and the prompt slot is
   * released. Idempotent: a turn that already closed ignores the call.
   */
  forceFinalize(outcome: TurnSettle): void {
    if (this.stale || this.closedTurn) return
    this.ambient.clear()
    // A forced ending abandons a detached-worker hold: retire its run's id so
    // its late words stay transcript-only for the next turn.
    this.background.clear({ retire: true })
    // A settle's deferred tail read is moot once this close runs: the turn is
    // over now, and the pending macrotask must not drain anything into it.
    this.pendingOutcome = undefined
    this.closeScheduled = false
    this.closeTurn(outcome)
  }

  /**
   * Run the deferred closing work now, when a driver step is about to open on
   * an already settled turn: the continuation step must see the closed turn
   * (and the session NOT left `running` across the macrotask boundary).
   * Idempotent — the scheduled tick then finds nothing left to do.
   */
  private flushScheduledClose(): void {
    if (!this.closeScheduled) return
    this.closeScheduled = false
    const outcome = this.pendingOutcome
    this.pendingOutcome = undefined
    if (outcome === undefined) return
    // A DISPOSE that raced this queued close cleared it (see `dispose`), so a
    // close still scheduled here belongs to a settle that landed AFTER the
    // stream was retired (a crash rejects its prompt only after the teardown).
    // That turn still ends through its own queue and real id — the teardown's
    // releaseAll frame carried an empty id.
    this.drainTail()
    this.closeTurn(outcome)
  }

  /**
   * Fold the notifications that reached the transcript but not the segment:
   * the tail a response raced past. Stops AT a cutting event without consuming
   * it (same rule as `startSegment`) — its next segment is not this turn's.
   */
  private drainTail(): void {
    // The deferred read belongs to the turn that scheduled it. If the turn was
    // retired or a NEWER turn already began (turnSeq moved on) in this one
    // macrotask window, everything past the cursor is the successor's: folding
    // it here would leak its text into this turn's driver step.
    if (this.stale) return
    const seg = this.segment
    if (seg === undefined || seg.finished) return
    for (const entry of this.session.transcript.since(this.cursorSeq)) {
      if (seg.finished) break
      const update = entry.update as Record<string, unknown>
      // The live path's splits, mirrored: the tail's drain prose is not this
      // turn's answer; record what the registry needs, never fold it.
      if (this.isForeignAmbientText(update)) {
        this.recordWithoutSegment(update)
        this.cursorSeq = entry.seq
        continue
      }
      if (!seg.ambient && this.turnRequestId === undefined && isAmbientOwned(this.session, update)) {
        this.recordWithoutSegment(update)
        this.cursorSeq = entry.seq
        continue
      }
      if (!this.foldInto(seg, update, entry.seq)) break
      this.cursorSeq = entry.seq
    }
  }

  /**
   * End the turn exactly once: burst metrics, ONE `turn/end`, the provisional
   * lock, the closing text, the segment, the session flags, the prompt slot.
   *
   * `ambient.line` marks a controlled ambient ending: the given line closes
   * the segment when the turn carried no answer text, instead of the generic
   * zero-output warning (which would blame the agent for a turn the drain
   * simply had not finished yet). `ambient.keepAmbient` says the ending was the
   * CEILING, not silence: see the drain-record comment below.
   */
  private closeTurn(outcome: TurnSettle, ambient?: { line?: string; keepAmbient?: boolean; requestId?: string }): void {
    if (this.closedTurn) return
    this.closedTurn = true
    // A closed turn is a settled turn, whichever path got here first (an
    // ambient ending does not go through `settle`).
    this.settled = true
    this.ambient.clear()
    this.ambient.dropPending()
    // Whoever closed this turn already decided what happens to the held
    // run's record (`BackgroundHoldService.close` retired or kept it); only
    // the clocks are still ours to drop.
    this.background.clear()
    // A worker that is still running is NOT terminalized here: it outlives
    // this turn (see `LiveSession.backgroundDispatches`), and only a session
    // teardown writes `unknown` for it. The turn closing is not evidence the
    // worker stopped.
    // A late answer to a SUPERSEDED turn still has to close this controller's
    // queue (a continuation step may be parked on it) and its settle gate —
    // but it must not touch the session the NEWER turn now owns, nor release
    // process-wide waiters that belong to that turn.
    const current = this.session.turnSeq === this.turnSeqAtStart
    if (current) {
      // A user cancel stops THIS turn's workers on the agent side too, and an
      // ERROR / watchdog ending means the agent stopped responding: neither
      // leaves a worker that can still report. Only this turn's own dispatches
      // are touched — a worker left over from an EARLIER turn may still run.
      if (outcome.kind === 'cancelled') this.manager.terminalizeSessionDispatches(this.session, 'cancelled', this.background.dispatchIds)
      else if (outcome.kind === 'error') this.manager.terminalizeSessionDispatches(this.session, 'unknown', this.background.dispatchIds)
    }
    const reason: SegmentFinishReason = outcome.kind === 'cancelled'
      ? { kind: 'aborted', failure: { message: 'Turn was cancelled', code: 'CANCELLED' } }
      : outcome.kind === 'error'
        ? { kind: 'error', failure: { message: outcome.message, code: outcome.code ?? 'INTERNAL' } }
        : { kind: 'stop' }
    if (current) {
      // An ambient ending that came from SILENCE retires the drain record with
      // its turn: a record that outlives the wait would make the NEXT instant
      // answer with no conversation request id look steered (see
      // `awaitAmbient`), holding a normal turn open for a drain this one
      // already finished waiting on. A HARD ceiling ending is the opposite
      // evidence — the drain was still ticking when the turn was cut — so the
      // record SURVIVES (activity clock refreshed; `ambientStaleMs` expires it
      // lazily) precisely so the next prompt folded into the same drain is
      // still recognised as steered. The notice ring is never cleared here:
      // a repeated announcement of the same run must stay silent, and the set
      // is bounded where entries are added.
      if (ambient !== undefined) {
        if (ambient.keepAmbient === true) {
          touchDrain(this.session.drains, activeDrain(this.session.drains)?.requestId, Date.now())
        } else {
          // Silence closed this wait, but silence is not proof the run ended: a
          // queued message or a long tool can make the drain speak again. So
          // RETIRE its id before dropping the record — a revived run's late
          // text must stay in the ACP transcript view instead of teaching the
          // NEXT turn the drain's id and mixing the drain's answer into the
          // user's (a double answer). The trade-off is deliberate: a next
          // prompt the agent folds into that same revived drain may not receive
          // the drain's text on the chat plane (transcript-only); a double
          // answer is worse.
          //
          // `delivery` is evidence-based and PER RUN (see `foldedDrainIds`): an
          // id is marked consumed only when this turn actually FOLDED that
          // run's visible answer. A zero-output close (just the deferral line
          // above) delivered nothing — same evidence rule as the stale expiry's
          // `'none'` — so the id stays unconsumed and a run that revives
          // with the real answer can still wake the chat.
          if (ambient.requestId !== undefined) retireAmbientId(this.session, ambient.requestId, this.foldedDrainIds.has(ambient.requestId) ? 'turn' : 'none')
          // Runs this turn folded whose id the retire above did not cover (the
          // ambient record moved to another run mid-turn): their answers WERE
          // delivered, so consume them too — a revived run must never answer
          // the same text a second time.
          for (const id of this.foldedDrainIds) {
            if (id !== ambient.requestId) retireAmbientId(this.session, id, 'turn')
          }
          stopDrain(this.session.drains, activeDrain(this.session.drains)?.requestId)
        }
      }
      // The turn's burst aggregate must be visible before the turn is marked
      // over: the final `turn/metrics` lands first, then `turn/end` flips the
      // session/pill state. Persisting and broadcasting share one value.
      this.burst.finalize()
      // The agent's own credit total lands before `turn/end` flips the pill
      // state; only chat-plane turns have a DSH conversation to attach it to.
      const credits = this.creditsLedger.total()
      const freeCredits = this.creditsLedger.freeTotal()
      if ((credits > 0 || freeCredits > 0) && this.sawVisibleBlock && this.session.dshSessionId !== undefined) {
        this.hub.broadcast({
          type: 'turn/credits',
          sessionId: this.session.sessionId,
          dshSessionId: this.session.dshSessionId,
          turnId: this.turnId,
          credits,
          ...(freeCredits > 0 ? { freeCredits } : {}),
          at: Date.now(),
        })
      }
      if (outcome.kind === 'cancelled') {
        this.hub.broadcast({ type: 'turn/end', sessionId: this.session.sessionId, turnId: this.turnId, stopReason: 'cancelled' })
      } else if (outcome.kind === 'error') {
        // `errorKind` rides along only when the host classified the failure:
        // a quota refusal is the one error a browser surface acts on (the
        // composer's dock card), so it must not have to re-read the message.
        this.hub.broadcast({
          type: 'turn/end',
          sessionId: this.session.sessionId,
          turnId: this.turnId,
          error: outcome.message,
          ...(outcome.errorKind !== undefined ? { errorKind: outcome.errorKind } : {}),
        })
      } else {
        this.hub.broadcast({ type: 'turn/end', sessionId: this.session.sessionId, turnId: this.turnId, stopReason: outcome.stopReason })
      }
      // The provisional lock settles BEFORE any synthesized warning below: the
      // warning is our text, not evidence that the first turn delivered anything.
      //
      // An AMBIENT ending ends the provisional phase WITHOUT a rollback: a
      // deferral to a background drain is not a failed first turn, the drain's
      // text still lands in the ACP transcript view, and rolling the lock back
      // would close the session under it — dropping exactly the output the
      // deferred turn promised. The lock therefore becomes permanent.
      const wasProvisional = this.session.provisionalLock === true
      const rolledBack = this.firstTurnRolledBack
        || (wasProvisional && !this.sawVisibleBlock && ambient === undefined && !(outcome.kind === 'error' && outcome.errorKind === 'quota'))
      if (wasProvisional) {
        this.session.provisionalLock = false
        if (rolledBack) {
          this.firstTurnRolledBack = true
          this.rollbackFirstTurn(this.session)
        }
      }
      this.noteFirstTurnCommitted(wasProvisional, rolledBack)
    }
    const seg = this.segment
    // Echo guard retirement (Antigravity): this turn WAS the replay's chance,
    // whether or not a segment is still on air — a turn can close after its
    // last segment finished, and a dead key must not outlive it. A turn that
    // ends while still holding a strict prefix must not drop it: a normal stop
    // emits what it held (duplicate is better than lost); a cancel / error
    // discards it, as does a close with no segment to speak into.
    if (current) {
      const held = this.echoGuard.takeHeld()
      if (seg !== undefined && outcome.kind === 'stop' && !seg.finished) {
        if (held.thought !== undefined && held.thought !== '') this.emitProse(seg, 'reasoning', held.thought)
        if (held.text !== undefined && held.text !== '') this.emitProse(seg, 'text', held.text)
      }
    }
    if (seg !== undefined) {
      if (ambient !== undefined) {
        // The ambient line is OUR report, so it only appears when the drain
        // delivered no answer text of its own; reasoning alone does not count.
        if (ambient.line !== undefined && current) this.emitProse(seg, 'text', ambient.line)
      } else if (current && outcome.kind === 'stop' && !this.sawVisibleBlock) {
        // The silent-failure report: a normal stop with nothing the chat
        // plane renders. Aborted or failing turns need no extra hint; this
        // is specifically "protocol says success, the bubble is empty".
        this.emitProse(seg, 'text', this.zeroOutputLine(outcome.stopReason, outcome.refusal))
      }
      this.finishSegment(seg, reason)
    }
    // When no segment is on air (the turn ended on a card) the FINAL
    // continuation step collects the tail: `startSegment` sees `settled` and
    // finishes it with the appropriate closing line.
    if (current) {
      this.session.running = false
      // The turn is over: no call from it can still earn the long tool window.
      this.session.activeToolCalls.clear()
      releaseAllToolOutputWaiters()
      // Publish the turn's own visible answer BEFORE a transcript watch may
      // arm: a late write of exactly this text is not a new background answer.
      // An answer past the bound is published as `undefined` — losing the
      // equality evidence only risks the same text appearing twice, which is
      // the fail-open direction the whole late-output path follows.
      this.session.lastTurnAnswerText = this.turnAnswerOverflow || this.turnAnswerText === ''
        ? undefined
        : this.turnAnswerText
      // Rotate the turn's tool-call ids into the completed-turn set (Antigravity
      // replays them on the next prompt) and start the late-output watch. Only
      // a chat turn that ended on its own can have post-turn work: an ambient
      // close already folded its answer, and a cancel / error owns no promise.
      this.rotateTurnToolCalls()
      if (ambient === undefined && outcome.kind === 'stop') {
        this.manager.armLateOutputWatch(this.session, Date.now())
      }
    }
    this.endTurn()
    // The controller stays indexed only while a continuation step can still
    // come for its cards. A cancelled, failed, or card-less turn has none: retire
    // it now; the next turn's `rememberTurnStream` would anyway. An ambient turn
    // ALWAYS retires: its suppressed calls never open cards, so keeping the index
    // would pin the controller (and its session id) to a turn nobody can continue.
    if (!current) this.retire()
    else if (ambient !== undefined || outcome.kind !== 'stop' || this.seenCalls.size === 0) this.dispose()
  }

  /**
   * Move this turn's tool-call ids into the completed-turn set, so the agent's
   * replay of them on the NEXT prompt opens no second card. Antigravity-only
   * state: a session without the sets is untouched.
   */
  private rotateTurnToolCalls(): void {
    const known = this.session.knownToolCalls
    if (known === undefined) return
    for (const callId of this.session.turnToolCalls ?? []) known.add(callId)
    while (known.size > KNOWN_TOOL_CALL_MAX) {
      const oldest = known.values().next().value
      if (oldest === undefined) break
      known.delete(oldest)
    }
    this.session.turnToolCalls = new Set<string>()
  }

  /**
   * Cancelled by the user: finish the on-air segment and release the turn's
   * slots. An AMBIENT turn has already released the prompt slot (its response
   * landed) and holds no segment the cancel fallback could close, so the
   * cancel closes the turn itself with the cancelled stop.
   */
  abortActiveSegment(): void {
    if (this.stale) return
    this.ambient.dropPending()
    if (this.closeScheduled) {
      // `settle` claimed the turn but queued its closing work for the next
      // macrotask. An abort landing inside that window must not let the
      // scheduled close broadcast the RESPONSE's stop reason while the segment
      // already finished `aborted`: drop the queued outcome and close NOW with
      // the cancelled one, so `turn/end` and the segment's finish agree.
      this.closeScheduled = false
      this.pendingOutcome = undefined
      this.closeTurn({ kind: 'cancelled' })
      return
    }
    if (this.ambient.waiting) {
      this.settle({ kind: 'cancelled' })
      return
    }
    if (this.background.hasHold()) {
      // A detached-worker hold is a turn whose prompt response already landed
      // (the slot is free) and whose segment is still open on purpose: the
      // cancel ends OUR face of it now, once, and the held run's id is retired
      // so its late text cannot join the next turn.
      this.background.clear({ retire: true })
      this.settle({ kind: 'cancelled' })
      return
    }
    this.finishActive({ kind: 'aborted', failure: { message: 'aborted', code: 'ABORTED' } })
    // The agent may take its time acknowledging the cancel, but OUR face of the
    // turn ends now: the session stops running, the HOST's prompt slot is
    // released, and a provisional first lock settles against what was shown.
    // The AGENT-side gate stays claimed: the prompt is still in flight over
    // there, and a second prompt sent into that window would be a concurrent
    // `session/prompt` the protocol forbids — `claimTurn` waits it out, and
    // `settle` (or the cancel fallback) opens it.
    this.session.running = false
    releasePromptSlot(this.session, this.turnSeqAtStart)
    const wasProvisional = this.session.provisionalLock === true
    const rolledBack = wasProvisional && !this.sawVisibleBlock
    if (wasProvisional) {
      this.session.provisionalLock = false
      if (rolledBack) {
        this.firstTurnRolledBack = true
        this.rollbackFirstTurn(this.session)
      }
    }
    this.noteFirstTurnCommitted(wasProvisional, rolledBack)
    releaseAllToolOutputWaiters()
  }

  /**
   * Tell the manager ONCE that the turn carrying the portable handoff (or the
   * provisional first turn) committed. A rollback — including one already
   * performed by the abort path, whose late prompt response closes this same
   * turn again — never reports a commit, so `pendingHandoff` survives it.
   */
  private noteFirstTurnCommitted(wasProvisional: boolean, rolledBack: boolean): void {
    if (rolledBack || this.handoffNotified) return
    if (!wasProvisional && !this.handoffInjected) return
    this.handoffNotified = true
    this.onFirstTurnCommitted?.(this.session)
  }

  /**
   * Stop observing and release the manager's index. Idempotent.
   *
   * The segment is CLOSED here (aborted) before unsubscribing: a driver step
   * parked on its queue (`yield* segment.queue`) only ends when the queue
   * closes, and a controller replaced by the conversation's next turn would
   * otherwise leave that step hanging forever. An already finished segment is a
   * no-op, and the session's flags are left alone — a superseded turn must not
   * mark the newer turn's session idle.
   */
  dispose(): void {
    if (this.disposed) return
    // A settle may have queued its closing work for the next macrotask: this
    // close owns the turn now, so that tick must not broadcast a second
    // `turn/end` (with this turn's real id) over the teardown.
    this.closeScheduled = false
    this.pendingOutcome = undefined
    this.finishActive({ kind: 'aborted', failure: { message: 'turn stream retired', code: 'RETIRED' } })
    this.ambient.clear()
    this.ambient.dropPending()
    // A successor turn must never fold this hold's drain or worker text: the
    // abandoned run's id is retired before the subscription goes away.
    this.background.clear({ retire: true })
    // A still-running worker is NOT terminalized here: retiring a turn is not
    // evidence its worker stopped. Only a session teardown writes `unknown`
    // (see `AgentBridge.onSessionBackgroundTeardown`).
    this.retire()
    releaseAllToolOutputWaiters()
  }

  /**
   * Stop observing and release the manager's index WITHOUT touching the
   * process-wide tool-output waiters. A late settle of a superseded turn must
   * use this: those waiters now belong to the turn on air, and waking them
   * early would hand the guard a "no output" answer for a tool still running.
   */
  retire(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearCardSettle()
    this.unsubscribe()
    // The session must not keep pointing at a retired turn: the stall watchdog
    // reads this slot as "what is streaming now". A newer controller may have
    // replaced it since, and that one is not ours to clear.
    if (this.session.turnController === this) this.session.turnController = undefined
    this.manager.forgetTurnStream(this)
  }

  // ---- internals ----

  /**
   * Settle the open tool card's BLOCK once the agent goes quiet.
   *
   * Why this exists: the host's live "preparing" row reads the operation from
   * the args JSON's `description`. The first delta carries the announce's args,
   * but an ACP restatement is a whole replacement the concatenating accumulator
   * cannot express as a delta. Waiting for the next non-tool event therefore
   * delays a restated operation until the agent speaks again, and a long-running
   * tool speaks only after it finished. Closing the block on a short quiet window
   * re-settles the row's args (the restated operation) while the tool still runs.
   *
   * The SEGMENT stays open: the card is still its last block, the host still
   * settles the message (and executes the card) on the next non-tool event,
   * and the watchdog / continuation semantics do not move. Skipped when the
   * card disclosed no arguments (nothing to settle, and the agent may still
   * disclose them) and in ambient segments (they open no cards).
   */
  private armCardSettle(seg: SegmentState): void {
    if (this.disposed || seg.finished || seg.ambient) return
    const call = seg.activeToolCall
    if (seg.activeType !== 'tool-call' || call === undefined) return
    if (call.argsRaw === '' || (seg.cardSettled && call.argsRaw === seg.settledArgsRaw)) return
    // Before first settle: debounce so announce -> rewrite bursts fold into one block-end.
    // After first settle: throttle at CARD_SETTLE_QUIET_MS so streaming restatements refresh without starvation.
    if (seg.cardSettled) {
      if (this.cardSettleTimer !== undefined) return
    } else {
      this.clearCardSettle()
    }
    const timer = setTimeout(() => {
      this.cardSettleTimer = undefined
      if (this.disposed || this.segment !== seg || seg.finished) return
      if (seg.ambient) return
      if (seg.activeType !== 'tool-call' || seg.activeToolCall === undefined) return
      if (seg.activeToolCall.argsRaw === '' || (seg.cardSettled && seg.activeToolCall.argsRaw === seg.settledArgsRaw)) return
      this.settleOpenCard(seg)
    }, CARD_SETTLE_QUIET_MS)
    // Never pin the process open for a display timer alone.
    timer.unref?.()
    this.cardSettleTimer = timer
  }

  /** Cancel the pending block settle (its segment closed, or a newer card replaced it). */
  private clearCardSettle(): void {
    if (this.cardSettleTimer === undefined) return
    clearTimeout(this.cardSettleTimer)
    this.cardSettleTimer = undefined
  }

  /**
   * Close/refresh the open tool-call block WITHOUT ending the segment, so the
   * host's live row settles or refreshes its arguments while the tool runs.
   */
  private settleOpenCard(seg: SegmentState): void {
    if (seg.finished) return
    const call = seg.activeToolCall
    if (seg.activeType !== 'tool-call' || call === undefined) return
    if (seg.cardSettled && call.argsRaw === seg.settledArgsRaw) return
    seg.cardSettled = true
    seg.settledArgsRaw = call.argsRaw
    seg.queue.push({
      type: 'block-end',
      index: seg.index,
      block: { type: 'tool-call' as const, id: call.callId, name: call.name, arguments: call.argsRaw },
    })
    seg.activeText = ''
  }

  private finishSegment(seg: SegmentState, reason: SegmentFinishReason): void {
    if (seg.finished) return
    // A block settle belongs to the segment that armed it; every close cancels it.
    this.clearCardSettle()
    seg.envelope?.flush()
    seg.finished = true
    if (seg.activeType !== null) {
      seg.queue.push({
        type: 'block-end',
        index: seg.index,
        block: seg.activeType === 'tool-call' && seg.activeToolCall !== undefined
          ? { type: 'tool-call' as const, id: seg.activeToolCall.callId, name: seg.activeToolCall.name, arguments: seg.activeToolCall.argsRaw }
          : { type: seg.activeType as 'reasoning' | 'text', text: seg.activeText },
      })
      seg.activeType = null
      seg.activeToolCall = undefined
    }
    const usage = this.usageLedger.takeSegmentUsage(seg.outputChars)
    if (usage !== undefined) seg.queue.push({ type: 'usage', usage })
    seg.queue.push({ type: 'finish', reason })
    seg.queue.close()
    if (this.segment === seg) this.segment = undefined
  }

  /** A segment opened on an already-settled turn: replay, then close it out. */
  private finishAfterSettle(seg: SegmentState): void {
    if (seg.finished) return
    if (this.sawVisibleBlock) {
      // The turn delivered its message(s); this last continuation step has
      // nothing new to show. An empty assistant message is not something the
      // plane can render honestly, so close with a one-line pointer.
      if (seg.index < 0 && this.pendingProse.length === 0) {
        const line = `\n[dsh-ntr] agent "${this.session.agentId}" executed its tool call(s) but sent no text reply this turn — the tool details are in the ACP transcript view.\n`
        this.emitProse(seg, 'text', line)
      }
      this.finishSegment(seg, { kind: 'stop' })
    } else {
      // A settled turn that never showed anything: the zero-output warning the
      // plane would have gotten from a single-stream turn (constraint 23).
      const line = this.zeroOutputLine()
      if (seg.index < 0) this.emitProse(seg, 'text', line)
      this.finishSegment(seg, { kind: 'stop' })
    }
  }

  /**
   * The "protocol says success, the bubble is empty" line. When a recently
   * retired drain may have taken the prompt without re-announcing itself, say
   * that instead of blaming the agent: the output exists in the transcript.
   *
   * A `refusal` stop reason is the agent's OWN verdict, not a silent failure:
   * it answered the prompt and declined to do the work. Saying "no visible
   * output" would read as a host-side gap and send the user looking for a bug
   * that is not there — and `refusal` carries the agent's reason, which is the
   * one stop reason that does (constraint 29: nothing the agent sent is
   * dropped), so it is quoted when the agent gave one.
   */
  private zeroOutputLine(stopReason?: string, refusal?: string): string {
    if (stopReason === 'refusal') {
      const detail = refusal === undefined || refusal === '' ? '' : `: ${refusal}`
      return `\n[dsh-ntr] agent "${this.session.agentId}" refused this turn${detail}.\n`
    }
    if (this.recentRetiredDrain) {
      return `\n[dsh-ntr] agent "${this.session.agentId}" produced no visible output this turn; it may have been folded into a background run; its output is in the ACP transcript view.\n`
    }
    if (this.compactPrompt) {
      return compactCompletionLine(this.session.agentId, stopReason)
    }
    const reason = stopReason === undefined ? '' : ` (stop reason: ${stopReason})`
    return `\n[dsh-ntr] agent "${this.session.agentId}" ended the turn with no visible output${reason}. Some agents fold upstream failures — auth, billing, rate limits — into a normal stop; try resending, and check the agent process logs if it repeats.\n`
  }

  private onEvent(event: unknown): void {
    if (this.disposed) return
    const row = event as { type?: string; sessionId?: string }
    if (row.sessionId !== undefined && row.sessionId !== this.session.sessionId) return
    if (row.type === 'session/update') {
      const typed = event as { sessionId: string; seq: number; update: unknown }
      // Any update restarts ambient quiet; worker phases renew on worker evidence.
      this.ambient.noteActivity()
      this.background.noteActivity()
      const update = typed.update as Record<string, unknown>
      // Detached-worker / drain bookkeeping now lives on the SESSION (see
      // `BridgeManager.trackSessionBackgroundDispatch`): it has to outlive this
      // controller, so this turn only consumes segment content here.
      if (typed.seq <= this.cursorSeq) return
      // Foreign drain prose stays transcript-only; unknown ids fail open.
      this.noteTurnRequestId(update)
      if (this.isForeignAmbientText(update)) {
        this.recordWithoutSegment(update)
        // Advance past it only when nothing is left unconsumed behind it: the
        // event that CUT the previous segment is parked for the next one, and
        // jumping the cursor over it would lose its text for good. The replay
        // applies the same foreign split, so leaving this one behind is safe.
        if (typed.seq === this.cursorSeq + 1) this.cursorSeq = typed.seq
        return
      }
      // The turn's OWN request id is still unknown and this update belongs to
      // the background drain: folding it now could teach `noteTurnRequestId` the
      // drain's id, mixing its text into the answer. Withhold until the response
      // decides (see `pendingAmbientUpdates`); advance past it only when nothing
      // is left unconsumed behind it — jumping a parked frame loses its text for good.
      if (this.turnRequestId === undefined
        && !this.ambient.waiting
        && isAmbientOwned(this.session, update)) {
        this.ambient.bufferUpdate(typed.seq, update)
        if (typed.seq === this.cursorSeq + 1) this.cursorSeq = typed.seq
        return
      }
      this.noteLiveAnswer(update)
      // Live-only burst accounting runs BEFORE the segment cursor: prose that
      // arrives between segments still belongs to this turn's output, and its
      // gaps are real. Replay never reaches this path.
      this.burst.observe(typed)
      if (String(update.sessionUpdate ?? '') === 'usage_update') {
        this.usageLedger.observeUsageUpdate(update, typed.seq)
        this.creditsLedger.observe(update, typed.seq)
      }
      const seg = this.segment
      if (seg === undefined || seg.finished) {
        // Between segments: tool outputs still reach the shared registry (the
        // guard's virtual tool may be parked on this very record), but the
        // cursor does NOT advance — the next segment replays everything since
        // it, which re-records those idempotently and folds the prose the agent
        // streamed while its cards executed on the host.
        this.recordWithoutSegment(update)
        return
      }
      // The cursor advances only past events fully consumed into this
      // segment; the event that CUTS the segment belongs to the next one.
      if (this.foldInto(seg, update, typed.seq)) this.cursorSeq = typed.seq
    } else if (row.type === 'permission/request') {
      this.burst.noteBreak()
      const typed = event as Extract<AcpEvent, { type: 'permission/request' }>
      this.pushProse(permissionChatLine(typed))
    } else if (row.type === 'permission/expired') {
      this.burst.noteBreak()
      const typed = event as Extract<AcpEvent, { type: 'permission/expired' }>
      this.pushProse(expiredChatLine(typed))
    }
  }

  /** Capture live answer text even when a card boundary parks it for replay. */
  private noteLiveAnswer(update: Record<string, unknown>): void {
    if (update.sessionUpdate !== 'agent_message_chunk' || isChildSessionUpdate(update) || isAmbientOwned(this.session, update)) return
    const text = chunkTextOf(update.content)
    if (text === '') return
    const answer = this.turnAnswerText + text
    this.turnAnswerOverflow ||= answer.length > BACKGROUND_REPORT_MAX
    this.turnAnswerText = answer.slice(-BACKGROUND_REPORT_MAX)
  }

  /**
   * Put one narrative line into the turn's prose stream.
   *
   * A card-bearing segment must stay the segment's LAST block, so a line that
   * arrives while a card is open is parked for the next segment instead of
   * streaming below the card. A line that arrives between segments waits for
   * the next one to open.
   */
  private pushProse(line: string): void {
    if (line === '') return
    const seg = this.segment
    if (seg === undefined || seg.finished) {
      this.pendingProse.push(line)
      return
    }
    if (seg.hasCard) {
      this.pendingProse.push(line)
      this.finishSegment(seg, { kind: 'stop' })
      return
    }
    this.emitProse(seg, 'reasoning', line)
  }

  /** Events that arrive between segments: recorded, replayed into the next one. */
  private recordWithoutSegment(update: Record<string, unknown>): void {
    const kind = String(update.sessionUpdate ?? '')
    if (kind === 'tool_call' || kind === 'tool_call_update') this.noteToolRecord(update)
  }

  /** Record a tool call's output (idempotent) and wake any waiter. */
  private noteToolRecord(update: Record<string, unknown>): void {
    const callId = typeof update.toolCallId === 'string' ? update.toolCallId.trim() : ''
    if (callId === '') return
    recordAcpToolOutput(callId, updateContentToText(update.content), isFinalToolCallStatus(update.status))
  }

  /**
   * Whether this update is the drained run's ANSWER text — the text a quiet
   * close must count as delivered (`foldedDrainIds`, one entry per run): the
   * wait's own run, a hold's accepted run, or a run the session still owns as
   * ambient.
   */
  private isDrainAnswerText(update: Record<string, unknown>): boolean {
    const requestId = codebuddyMetaOf(update)?.requestId
    if (requestId === undefined) return false
    if (this.ambient.requestId() === requestId) return true
    const hold = this.background.activeHold()
    if (hold !== undefined) return hold.acceptedIds.has(requestId)
    return isAmbientOwned(this.session, update)
  }

  /** Learn this turn's own CodeBuddy request id from the first update naming one. */
  private noteTurnRequestId(update: Record<string, unknown>): void {
    if (this.turnRequestId !== undefined) return
    if (isChildSessionUpdate(update)) return
    const meta = codebuddyMetaOf(update)
    // While a hold runs, the only ids this turn owns are the drain ids it
    // accepted (see `BackgroundHold.acceptedIds`) — and those belong to the
    // background run, never to a second "own turn id" that would outlive the
    // hold. Nothing else may be adopted.
    if (this.background.activeHold() !== undefined) return
    const requestId = meta?.requestId
    // A background drain's update names THE DRAIN, never this turn: adopting it
    // would make `isForeignAmbientText` pass the drain's own text through. A
    // RETIRED drain (its wait closed on silence, the run revived) is the same
    // trap — that id belongs to the background run whichever turn is on air.
    if (requestId === undefined || requestId === activeDrain(this.session.drains)?.requestId) return
    if (isRetiredAmbientId(this.session, requestId)) return
    this.turnRequestId = requestId
  }

  /** Adopt the request id the prompt RESPONSE declared for this turn. */
  adoptTurnRequestId(requestId: string): void {
    // A retired drain id is never this turn's own: adopting it would make the
    // background run's prose pass `isForeignAmbientText` as the answer. The
    // response still ends a normal turn, so the withheld drain buffer is
    // dropped either way (the transcript keeps it).
    if (!isRetiredAmbientId(this.session, requestId)) this.turnRequestId = requestId
    // A normal turn: whatever the drain streamed while the id was unknown was
    // never this turn's answer. Drop it (the transcript keeps it) — it must not
    // surface when a later segment replays or when the turn flushes anything.
    this.ambient.dropPending()
  }

  /**
   * Prose of the session's background drain while this turn runs on its OWN
   * request id: it belongs to the background run, not to the user's answer.
   * Fail-open by design — an unknown turn id splits nothing, and a turn that
   * was itself folded into the drain keeps its prose.
   */
  private isForeignAmbientText(update: Record<string, unknown>): boolean {
    const meta = codebuddyMetaOf(update)
    const requestId = meta?.requestId
    // A detached worker's / child session's own turn is never this session's answer, whichever
    // turn is on air (the fold-level guard lives in `foldInto` as well, for
    // the replay paths that never ask this question).
    if (isChildSessionUpdate(update)) return true
    // A detached-worker hold owns the drain phase: any run it accepted (the
    // response's id, an announcement that named a different one) is this
    // turn's answer, and every OTHER id is background noise — whatever the
    // turn's own id says. Parked holds count: the response already owns them.
    const hold = this.background.activeHold()
    if (hold !== undefined) {
      if (requestId === undefined) return false
      return !hold.acceptedIds.has(requestId)
    }
    // The drain THIS turn is waiting on owns its text unconditionally: the
    // wait was opened for this id (a revived drain may still carry a retired
    // mark if the update raced the revival), so the whole steered answer must
    // reach the user instead of being filtered as background noise.
    if (requestId !== undefined && this.ambient.requestId() === requestId) return false
    // A RETIRED drain is foreign even though its record is gone: the quiet
    // close only means WE stopped waiting, not that the run ended. Its late
    // text must never join the turn now on air — even before that turn has
    // learned a request id of its own (the fail-open below does not apply to
    // an id known to be a background run).
    if (isRetiredAmbientId(this.session, requestId)) return true
    if (this.turnRequestId === undefined) return false
    if (requestId === undefined || requestId === this.turnRequestId) return false
    const ambient = activeDrain(this.session.drains)
    return ambient !== undefined && requestId === ambient.requestId
  }

  /**
   * The turn's whole fold, shared by live events and segment replay. Visible
   * non-tool events END a card-bearing segment instead of joining it — that is
   * the segmentation rule that puts each card between two assistant messages.
   * Returns whether the event was consumed into this segment: the cutting
   * event is left unconsumed (and thus behind the cursor) for the next one.
   *
   * `seq` is the update's transcript position when the caller has one: the
   * detached-worker hold uses it to count only the answer text that arrived
   * AFTER the hold began (a parked hold replays the parent's earlier ack).
   */
  private foldInto(seg: SegmentState, update: Record<string, unknown>, seq?: number): boolean {
    const kind = String(update.sessionUpdate ?? '')
    // A DETACHED WORKER's own turn: its words and tools are the worker's, not
    // this session's answer. The transcript keeps them (the ACP view is where
    // the user can read them) and the shared tool-output registry still sees
    // the call, but nothing reaches this turn's message and no card opens for
    // the host to execute. This applies to EVERY turn, not just a hold.
    if (isChildSessionUpdate(update)) {
      this.noteToolRecord(update)
      return true
    }
    if (kind === 'agent_thought_chunk' || kind === 'agent_message_chunk') {
      let text = chunkTextOf(update.content)
      if (text === '') return true
      // The agent flushes the delivered late step (thinking AND content) at
      // the start of the next prompt: the guard swallows exactly that replay
      // per kind and fails open on any deviation (a real answer must never be
      // eaten). Ambient / background segments are not this turn's answer.
      if (!seg.ambient && isTextualContent(update.content) && this.echoGuard.active()) {
        const emitted = this.echoGuard.feed(kind === 'agent_message_chunk' ? 'text' : 'thought', text)
        if (emitted === undefined) return true
        text = emitted
        if (text === '') return true
      }
      if (seg.hasCard) {
        this.finishSegment(seg, { kind: 'stop' })
        return false
      }
      if (kind === 'agent_message_chunk') {
        text = (seg.envelope ??= new CompactionEnvelopeFilter()).feed(text)
        if (text === '') return true
      }
      seg.outputChars += text.length
      // "The turn's own answer", as opposed to a background drain's prose that
      // happens to stream through the same session (see `isForeignAmbientText`).
      if (!isAmbientOwned(this.session, update)) this.sawAgentProse = true
      if (kind === 'agent_message_chunk') {
        this.sawVisibleText = true
        // The fold treatment set (see `foldedDrainIds`): text that belongs to
        // a drain being folded is an answer DELIVERED to the user, recorded
        // under THAT run's id — the quiet close's per-run `delivery` decision
        // must reflect it even when the ambient record has moved on to another
        // run.
        const drainId = codebuddyMetaOf(update)?.requestId
        if (drainId !== undefined && this.isDrainAnswerText(update)) this.foldedDrainIds.add(drainId)
        // A hold's closing line asks whether ITS runs delivered answer text.
        // The parent's interim acknowledgement arrived before the hold and
        // already set `sawVisibleText`, so the hold keeps its own counter —
        // and only text that arrived after the hold began counts (a parked
        // hold replays that earlier ack from the transcript).
        const hold = this.background.activeHold()
        if (hold !== undefined && (seq === undefined || seq > hold.floorSeq)) {
          hold.answerChars += text.length
        }
      }
      this.emitProse(seg, kind === 'agent_thought_chunk' ? 'reasoning' : 'text', text)
      return true
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.noteToolRecord(update)
      const callId = typeof update.toolCallId === 'string' ? update.toolCallId : ''
      if (callId !== '' && this.session.knownToolCalls?.has(callId) === true) {
        // A replay of a COMPLETED turn's tool frame: its card already sits in an
        // earlier assistant message, so open no second card and start no
        // continuation step. The output still reaches the shared registry.
        return true
      }
      if (seg.ambient || isAmbientOwned(this.session, update)) {
        // A background drain's tools stay in the transcript: opening a card
        // would make the host execute a tool and propose a continuation step
        // for a turn whose answer has not started yet. The ownership check
        // covers a NORMAL turn too — its own segment is not ambient, but a
        // drain can stream a tool call on the same session while it runs, and
        // that call is not this turn's work.
        return true
      }
      const snapshot = acpToolCallFromUpdate(update)
      if (snapshot === undefined) return true
      const activeSameCall = seg.activeType === 'tool-call' && seg.activeToolCall?.callId === snapshot.callId
      const bareStatusOnly = kind === 'tool_call_update' && snapshot.name === '' && snapshot.argsRaw === ''
      if (bareStatusOnly && !this.seenCalls.has(snapshot.callId) && !activeSameCall) return true
      if (isFinalToolCallStatus(update.status) && !this.completedToolCalls.has(snapshot.callId)) {
        this.completedToolCalls.add(snapshot.callId)
        notifyNtrAdvisorToolCompleted(this.manager, this.session)
      }
      if (seg.activeType === 'tool-call' && seg.activeToolCall?.callId === snapshot.callId) {
        const deltas = acpToolCallDelta(seg.activeToolCall, update)
        // An early-settled block is already sealed on the host side: never emit
        // concatenating deltas after settle. If arguments changed, re-arm a
        // throttled `block-end` refresh so the preparing row updates mid-run.
        if (seg.cardSettled) {
          if (seg.activeToolCall.argsRaw !== seg.settledArgsRaw) this.armCardSettle(seg)
          return true
        }
        for (const delta of deltas) {
          seg.queue.push(delta.kind === 'name'
            ? { type: 'tool-call-delta', index: seg.index, id: seg.activeToolCall.callId, name: delta.name, argumentsDelta: '' }
            : { type: 'tool-call-delta', index: seg.index, id: seg.activeToolCall.callId, argumentsDelta: delta.text })
        }
        // The agent may have JUST disclosed the real command (the announce
        // often carries only a placeholder title): restart the settle window
        // so the live row can show that text while the tool runs.
        this.armCardSettle(seg)
        return true
      }
      if (this.seenCalls.has(snapshot.callId)) return true // a restatement of a card already settled
      // A BARE status-only update for a call this turn never announced is not
      // a card. The real wire sends the detached dispatch's completion exactly
      // that way (no `_meta`, no title, no input); a turn that begins after the
      // dispatch belongs to another turn's card, and opening one here would
      // make the host execute a phantom tool.
      if (kind === 'tool_call_update' && snapshot.name === '' && snapshot.argsRaw === '') return true
      this.seenCalls.add(snapshot.callId)
      this.openToolCallBlock(seg, snapshot)
      // Let the host's live row settle this card's real command after a short
      // quiet window, instead of waiting for the next non-tool event.
      this.armCardSettle(seg)
      return true
    } else if (kind === 'compaction_update' || kind === 'compaction_summary_chunk') {
      const text = formatCompactionNotification(update, this.compactionStatuses)
      if (text === undefined) return true
      if (seg.hasCard) {
        this.finishSegment(seg, { kind: 'stop' })
        return false
      }
      seg.outputChars += text.length
      this.emitProse(seg, 'text', `\n${text}\n`)
      return true
    } else if (kind === 'usage_update') {
      this.usageLedger.observeUsageUpdate(update, seq)
      return true
    } else if (!BOOKKEEPING_UPDATES.has(kind) && !USER_ECHO_UPDATES.has(kind)) {
      const text = describeUnhandledUpdate(kind, update)
      if (this.announcedKinds.get(kind) === text) return true
      if (seg.hasCard) {
        this.finishSegment(seg, { kind: 'stop' })
        return false
      }
      this.announcedKinds.set(kind, text)
      this.emitProse(seg, 'text', `\n${text}\n`)
      return true
    }
    return true
  }

  private emitProse(seg: SegmentState, type: 'reasoning' | 'text', text: string): void {
    if (seg.finished) return
    if (seg.activeType !== type) {
      if (seg.activeType === 'tool-call') this.clearCardSettle()
      if (seg.activeType !== null) {
        seg.queue.push({
          type: 'block-end',
          index: seg.index,
          block: seg.activeType === 'tool-call' && seg.activeToolCall !== undefined
            ? { type: 'tool-call' as const, id: seg.activeToolCall.callId, name: seg.activeToolCall.name, arguments: seg.activeToolCall.argsRaw }
            : { type: seg.activeType as 'reasoning' | 'text', text: seg.activeText },
        })
      }
      seg.index += 1
      seg.activeType = type
      seg.activeText = ''
      this.sawVisibleBlock = true
      seg.queue.push({ type: 'block-start', index: seg.index, blockType: type })
    }
    seg.activeText += text
    seg.queue.push({ type: type === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: seg.index, text })
  }

  /**
   * Open a tool-call block for one call. Two adjacent tool calls share a block
   * TYPE, so the switch helper's type-equality early return cannot be used
   * here — every call needs its own block.
   */
  private openToolCallBlock(seg: SegmentState, snapshot: AcpToolCallSnapshot): void {
    if (seg.finished) return
    if (seg.activeType === 'tool-call') this.clearCardSettle()
    if (seg.activeType !== null) {
      seg.queue.push({
        type: 'block-end',
        index: seg.index,
        block: seg.activeType === 'tool-call' && seg.activeToolCall !== undefined
          ? { type: 'tool-call' as const, id: seg.activeToolCall.callId, name: seg.activeToolCall.name, arguments: seg.activeToolCall.argsRaw }
          : { type: seg.activeType as 'reasoning' | 'text', text: seg.activeText },
      })
    }
    seg.index += 1
    seg.activeType = 'tool-call'
    seg.activeText = ''
    seg.activeToolCall = snapshot
    // A NEW card owns its own settle window; the previous card's settlement
    // (if any) closed with the block-end above.
    seg.cardSettled = false
    seg.settledArgsRaw = ''
    this.sawVisibleBlock = true
    seg.hasCard = true
    seg.queue.push({ type: 'block-start', index: seg.index, blockType: 'tool-call' })
    seg.queue.push({
      type: 'tool-call-delta',
      index: seg.index,
      id: snapshot.callId,
      ...(snapshot.name === '' ? {} : { name: snapshot.name }),
      argumentsDelta: snapshot.argsRaw,
    })
  }
}
