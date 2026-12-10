/**
 * The detached-worker hold: a turn kept open for the `Agent` tool call(s) that
 * handed work to workers running off-turn, plus the drain that carries their
 * report (constraint 23's second controlled ambient-family exception).
 *
 * The service owns the hold records, their clocks and the dispatch bookkeeping
 * (which dispatches this turn created, which worker tool calls are open). The
 * controller keeps the driver segment, the fold, the closing path and the
 * manager's terminalize call; the service reaches them through
 * {@link BackgroundHoldHost}. Extracted from `turn-stream.ts` (P5 split): the
 * two-phase window rules are unchanged — see `holdForBackgroundDispatch` docs.
 */
import type { BackgroundDispatch, BridgeTuning } from './types.ts'
import type { LiveSession } from './live-session.ts'
import type { SegmentState, TurnSettle } from './turn-segment.ts'
import type { AmbientWaitService } from './ambient-wait.ts'
import { activeDrain, startDrain, stopDrain, touchDrain } from './drain-record.ts'
import { backgroundDeferralLine, chunkTextOf, retireAmbientId, reviveAmbientId } from './turn-facts.ts'

/**
 * A turn held open for the detached worker its `Agent` call dispatched.
 *
 * Two phases, because their liveness signals differ:
 * - `worker`: at least one worker runs off-turn and may be silent for tens of
 *   seconds between model calls — its clock is a SILENCE window
 *   ({@link BridgeTuning.backgroundTaskMaxMs}) pushed out by every dispatch /
 *   worker update, plus an optional whole-hold ceiling
 *   ({@link BridgeTuning.backgroundTaskCeilingMs}). It ends when EVERY known
 *   dispatch reported (completed / failed); a drain announcement is recorded
 *   meanwhile but arms no clock.
 * - `drain`: every dispatch reported and the background turn that carries
 *   their report is (or is about to start) — the existing ambient windows
 *   apply (`ambientQuietMs` quiet, reset by every update; `ambientMaxMs`
 *   ceiling from the switch).
 */
interface BackgroundHold {
  /** The stop reason the prompt RESPONSE carried (what the turn closes with). */
  stopReason: string
  /** The run this hold currently waits on: the response's id or the last announcement. */
  requestId?: string
  /**
   * Every drain id this hold may fold text from: the response's
   * `conversationRequestId` / `requestId` plus every announced id. A run
   * announced before the response may name a different id than the response —
   * both are this turn's answer, and anything else stays background noise.
   */
  acceptedIds: Set<string>
  phase: 'worker' | 'drain'
  /**
   * Agent MESSAGE text folded into this hold. The parent's interim
   * acknowledgement ("已派…") landed before the hold and is not the drained
   * run's answer: a hold that never received that answer must still say where
   * it will appear.
   */
  answerChars: number
  /**
   * The transcript head when the hold began. Text at or below it arrived
   * before the hold — a parked hold replays the parent's ack from there — so
   * it is not counted in {@link answerChars}; the drain updates withheld for
   * the response are the exception and are counted explicitly when flushed.
   */
  floorSeq: number
  quietTimer?: ReturnType<typeof setTimeout>
  hardTimer?: ReturnType<typeof setTimeout>
  /** Absolute whole-hold ceiling; absent when the tuning disables it (0). */
  ceilingTimer?: ReturnType<typeof setTimeout>  /**
   * The bounded wait for a driver step to speak into. Only while the hold is
   * PARKED (`pendingBackgroundHold`): the response landed between steps, and
   * the host is expected to open the continuation step for the Agent card.
   */
  graceTimer?: ReturnType<typeof setTimeout>
  /** Whether the run's ids were already released (a close, cancel or teardown). */
  retired: boolean
}

export interface BackgroundHoldHost {
  readonly session: LiveSession
  /** The driver step on air, if any. */
  segment(): SegmentState | undefined
  /** Whether a hold may begin (`!settled`, not disposed, turn not closed, not stale). */
  canOpenHold(): boolean
  /** The agent no longer holds a prompt for this turn (the response landed). */
  endTurn(): void
  /** End the turn through the controller's single closing path. */
  closeTurn(outcome: TurnSettle, ambient?: { line?: string; keepAmbient?: boolean; requestId?: string }): void
  /** Mark every dispatch the turn knows as `unknown` (the worker never finished). */
  terminalizeDispatches(ids?: ReadonlySet<string>): void
  /** Write a line into the settings log (`agent/notice`). */
  notice(line: string): void
  /** Fold one update into the segment (the controller's single fold). */
  fold(seg: SegmentState, update: Record<string, unknown>, seq?: number): boolean
  /** Emit prose into the segment. */
  emitProse(seg: SegmentState, type: 'reasoning' | 'text', text: string): void
}

/** The hold's own windows, read once from the manager's tuning at construction. */
export interface BackgroundHoldTuning {
  taskMaxMs: number
  toolMaxMs: number
  ceilingMs: number
  graceMs: number
}

export class BackgroundHoldService {
  /** The detached-worker hold in progress, once a segment carries it. */
  private hold?: BackgroundHold
  /**
   * A hold parked because the prompt response landed while NO driver segment
   * was open (the host is between steps, about to execute the Agent card). It
   * begins when the next `startSegment` opens — or closes after a bounded
   * grace so a host that never opens one does not hang the turn.
   */
  private parked?: BackgroundHold
  /**
   * Tool calls FROM the worker's own turn (updates carrying
   * `parentToolCallId`) that have not reported completed / failed. They are
   * the long-tier evidence for the worker phase's silence window: a worker
   * blocked inside one command is alive, not gone (see
   * {@link BridgeTuning.backgroundTaskToolMs}).
   */
  private readonly workerToolCalls = new Set<string>()
  /**
   * The ids of dispatches THIS turn created. A hold may only wait for work the
   * turn itself handed out: a completed worker of an EARLIER turn still sits
   * in the session map, and waiting on it would hold an unrelated successor
   * turn against a drain it does not own.
   */
  private readonly turnDispatchIds = new Set<string>()

  constructor(
    private readonly host: BackgroundHoldHost,
    private readonly ambient: AmbientWaitService,
    private readonly tuning: BackgroundHoldTuning,
    private readonly ambientWindows: { quietMs: number; maxMs: number },
    /**
     * When the owning controller was built. Only a drain announced AFTER this
     * moment may be adopted by the hold: an `ambient` record that predates the
     * turn is some earlier run's, and folding its text would mix two answers.
     */
    private readonly constructedAt: number,
  ) {}

  /** The ids of dispatches this turn created (the closing path terminalizes exactly these). */
  get dispatchIds(): ReadonlySet<string> {
    return this.turnDispatchIds
  }

  /** The hold this turn is inside — adopted, or parked waiting for a step. */
  activeHold(): BackgroundHold | undefined {
    return this.hold ?? this.parked
  }

  /** Whether any hold exists (adopted or parked). */
  hasHold(): boolean {
    return this.hold !== undefined || this.parked !== undefined
  }

  /**
   * Detached-worker records live on the SESSION, not on this turn: a worker
   * that outlives the turn still reports, and the record has to move with it
   * (see {@link LiveSession.backgroundDispatches}). The hold still waits for
   * ALL of a turn's dispatches, but the map survives its controller.
   */
  private get dispatches(): Map<string, BackgroundDispatch> {
    return this.host.session.backgroundDispatches ??= new Map()
  }

  /** A dispatch created while this turn was on air: the only work a hold waits for. */
  noteTurnDispatch(toolCallId: string): void {
    this.turnDispatchIds.add(toolCallId)
  }

  /**
   * Whether the prompt response should keep this turn open for a detached
   * worker.
   *
   * With `backgroundHoldWorkerPhase` (a deployment tuning key) the answer is
   * whenever any dispatch is still running OR a detached one already reported
   * and left its drain pending. Without it, a RUNNING worker does not hold the
   * turn: the user keeps talking while it runs, and its report lands in the
   * transcript / NTR view. Only the short last window — every dispatch reported
   * and a detached one emitted worker updates, so the drain carrying the report
   * is imminent — is held.
   *
   * A synchronous `Agent` / `Task` call (completed, never declared
   * `isBackground`) matches neither and closes normally.
   */
  detachedHoldWanted(holdWorkerPhase: boolean): boolean {
    let drainPending = false
    for (const toolCallId of this.turnDispatchIds) {
      const dispatch = this.dispatches.get(toolCallId)
      if (dispatch === undefined) continue
      if (!dispatch.completed) {
        if (!holdWorkerPhase) return false
        return true
      }
      if (dispatch.detached && dispatch.sawWorkerUpdate) drainPending = true
    }
    return drainPending
  }

  /** Every dispatch THIS TURN knows about reported (no dispatch counts as done). */
  private allDispatchesCompleted(): boolean {
    for (const toolCallId of this.turnDispatchIds) {
      const dispatch = this.dispatches.get(toolCallId)
      if (dispatch !== undefined && !dispatch.completed) return false
    }
    return true
  }

  /**
   * A step opened: a parked hold finally has a driver segment to speak the
   * drain's answer into.
   */
  adoptParked(seg: SegmentState): void {
    const parked = this.parked
    if (parked === undefined || seg.finished) return
    this.adopt(seg, parked)
  }

  /**
   * Hold the turn open for the detached worker(s) its `Agent` tool calls
   * dispatched — the second controlled ambient-family exception (constraint
   * 23), not a new idle watchdog.
   *
   * THE SHAPE (measured against CodeBuddy 2.179.0, multitask on): the
   * coordinator opens an `Agent` call that hands work to a background worker,
   * says "已派…", and the `session/prompt` RESPONSE arrives normally while the
   * worker keeps running. The worker's own updates (requestId B +
   * `parentToolCallId`) never touch this session's message; when it finishes,
   * the agent starts a background DRAIN (requestId A — the response's own
   * `conversationRequestId`) whose steps carry the report and the final answer.
   * Nothing tells the client the worker is running: no `session_end` (the SDK's
   * schema rejects it) and an `agentPhase` idle tick even fires BETWEEN the
   * worker and the drain. So the response cannot close the turn.
   *
   * The hold:
   * - releases the agent-side prompt slot (`endTurn`: the response landed)
   *   while keeping `running` and the driver step open;
   * - marks the segment background, so EVERY tool call for the rest of the
   *   hold — the workers', the drain's TaskOutput — stays transcript-only and
   *   the final message carries text with no card in front of it;
   * - waits in two phases: the worker phase's clock is a SILENCE window
   *   ({@link BridgeTuning.backgroundTaskMaxMs}) that every dispatch / worker
   *   update pushes out, so a long task that keeps reporting is never cut at a
   *   fixed total runtime. It ends when ALL known dispatches reported, after
   *   which the drain phase uses the ambient windows. An optional absolute
   *   ceiling ({@link BridgeTuning.backgroundTaskCeilingMs}, default none)
   *   bounds a zombie that keeps talking forever.
   */
  holdForBackgroundDispatch(stopReason: string, requestId?: string): void {
    if (!this.host.canOpenHold()) return
    if (this.activeHold() !== undefined) return
    const hold: BackgroundHold = {
      stopReason,
      requestId,
      acceptedIds: new Set<string>(),
      phase: 'worker',
      answerChars: 0,
      floorSeq: this.host.session.transcript.head,
      retired: false,
    }
    if (requestId !== undefined) hold.acceptedIds.add(requestId)
    // A drain announced while this turn was ALREADY on air belongs to it (the
    // announcement may have named a different id than the response). One that
    // predates the turn is some earlier run's, and folding its text would mix
    // two answers.
    const announced = activeDrain(this.host.session.drains)
    if (announced !== undefined && announced.startedAt >= this.constructedAt) {
      hold.acceptedIds.add(announced.requestId)
      if (hold.requestId === undefined) hold.requestId = announced.requestId
    }
    // The response landed: the agent no longer holds a prompt for this turn.
    this.host.endTurn()
    hold.hardTimer = setTimeout(() => { this.onHard(hold) }, this.silenceMs())
    hold.hardTimer.unref?.()
    this.armCeiling(hold)
    const seg = this.host.segment()
    if (seg !== undefined && !seg.finished) {
      this.adopt(seg, hold)
    } else {
      // The response landed BETWEEN driver steps: the host is about to execute
      // the Agent card and open its continuation step. Park the hold for that
      // step, with a bounded wait — a host that never opens one must not hang
      // the turn forever.
      hold.graceTimer = setTimeout(() => { this.onGraceExpired(hold) }, this.tuning.graceMs)
      hold.graceTimer.unref?.()
      this.parked = hold
    }
    // A FAST detached worker may already have reported (even before the
    // response): with every known dispatch complete there is no worker phase
    // left to wait out, so the drain phase starts now.
    if (this.allDispatchesCompleted()) this.startDrain(hold)
  }

  /** Give a (possibly parked) hold a driver segment: cards off for the rest of it. */
  private adopt(seg: SegmentState, hold: BackgroundHold): void {
    if (hold.graceTimer !== undefined) {
      clearTimeout(hold.graceTimer)
      hold.graceTimer = undefined
    }
    if (this.parked === hold) this.parked = undefined
    seg.ambient = true
    this.hold = hold
    // The drain may have spoken BEFORE the response was judged. Those updates
    // were withheld while this turn's own id was unknown
    // (`pendingAmbientUpdates`); only the runs THIS hold owns are its answer —
    // another run's withheld text is dropped (the transcript keeps it).
    this.flushPending(seg, hold)
    // The parked grace owns the wait while no step is on air; now that one is,
    // a hold whose drain phase already began arms its quiet clock.
    if (hold.phase === 'drain') this.armQuiet(hold)
  }

  /**
   * The worker phase is over once EVERY known dispatch reported: the drain
   * that carries their reports is (about to be) running, so the existing
   * ambient windows take over, measured from HERE.
   *
   * An announced run is accepted immediately, but while any dispatch is still
   * incomplete it only records the id and switches the hold's primary run —
   * arming the quiet clock there would let a drain that spoke early cut the
   * turn off before its other worker ever reports.
   */
  private startDrain(hold: BackgroundHold, requestId?: string): void {
    if (hold !== this.hold && hold !== this.parked) return
    if (requestId !== undefined) {
      hold.acceptedIds.add(requestId)
      hold.requestId = requestId
    }
    if (!this.allDispatchesCompleted()) return
    if (hold.phase === 'drain') {
      if (this.hold === hold) this.armQuiet(hold)
      return
    }
    hold.phase = 'drain'
    if (hold.hardTimer !== undefined) clearTimeout(hold.hardTimer)
    hold.hardTimer = setTimeout(() => { this.onHard(hold) }, this.ambientWindows.maxMs)
    hold.hardTimer.unref?.()
    // A parked hold belongs to the grace until a driver step opens; a hold
    // with a step arms its quiet clock now.
    if (this.hold === hold) this.armQuiet(hold)
  }

  /**
   * A dispatch that lands while the drain phase already began means the
   * coordinator handed out NEW work: the worker phase is back, and with it the
   * absence of a quiet window.
   */
  private enterWorkerPhase(hold: BackgroundHold): void {
    if (hold.phase === 'worker') return
    hold.phase = 'worker'
    if (hold.quietTimer !== undefined) {
      clearTimeout(hold.quietTimer)
      hold.quietTimer = undefined
    }
    if (hold.hardTimer !== undefined) clearTimeout(hold.hardTimer)
    hold.hardTimer = setTimeout(() => { this.onHard(hold) }, this.silenceMs())
    hold.hardTimer.unref?.()
  }

  /** Push the drain phase's quiet clock out: every update is evidence of work. */
  private armQuiet(hold: BackgroundHold): void {
    if (hold.quietTimer !== undefined) clearTimeout(hold.quietTimer)
    hold.quietTimer = setTimeout(() => { this.onQuiet(hold) }, this.ambientWindows.quietMs)
    hold.quietTimer.unref?.()
  }

  /**
   * Evidence from a live dispatch / worker: the worker phase is SILENCE-based,
   * so each update pushes its deadline out. A long task that keeps reporting is
   * never cut at a fixed total runtime; only a genuinely quiet worker is.
   */
  private noteWorkerActivity(): void {
    const hold = this.activeHold()
    if (hold === undefined || hold.phase !== 'worker' || hold.retired) return
    if (hold.hardTimer !== undefined) clearTimeout(hold.hardTimer)
    hold.hardTimer = setTimeout(() => { this.onHard(hold) }, this.silenceMs())
    hold.hardTimer.unref?.()
  }

  /**
   * The worker phase's silence window, by the worker's LAST KNOWN state: an
   * open worker tool call gets the long tier (`toolMaxMs`), an idle one the
   * short tier (`taskMaxMs`). Same shape as the main turn's
   * `turnStallMs` / `turnStallToolMs` pair.
   */
  private silenceMs(): number {
    return this.workerToolCalls.size > 0 ? this.tuning.toolMaxMs : this.tuning.taskMaxMs
  }

  /** Arm the hold's optional absolute ceiling (0 = unlimited). */
  private armCeiling(hold: BackgroundHold): void {
    if (this.tuning.ceilingMs <= 0) return
    hold.ceilingTimer = setTimeout(() => { this.onHard(hold) }, this.tuning.ceilingMs)
    hold.ceilingTimer.unref?.()
  }

  /**
   * Any session update restarts the drain phase's quiet clock. Only an
   * ADOPTED hold has a quiet clock: a parked hold's wait belongs to its grace
   * timer, and the worker phase is pushed forward only by dispatch / worker
   * evidence (see `noteWorkerActivity`).
   */
  noteActivity(): void {
    const hold = this.hold
    if (hold === undefined || hold.phase !== 'drain') return
    this.armQuiet(hold)
  }

  /** The drained run went quiet: the turn ends with the stop reason the response gave. */
  private onQuiet(hold: BackgroundHold): void {
    if (this.hold !== hold || hold.phase !== 'drain') return
    this.close(hold, { hard: false })
  }

  /** The hold went silent past its window, or outlived the absolute ceiling. */
  private onHard(hold: BackgroundHold): void {
    if (hold !== this.hold && hold !== this.parked) return
    // The ceiling is the evidence the worker (or its drain) never finished:
    // a row that keeps `running` here would pin the idle clock forever.
    this.host.terminalizeDispatches()
    this.close(hold, { hard: true })
  }

  /**
   * No driver step opened inside the grace: the host is not coming back for
   * this turn's Agent card. Close it the way a quiet ambient ending does — the
   * deferral line, never the zero-output blame — and keep ONE drain record:
   * the worker may still report into a run no turn is waiting on.
   *
   * A parked hold has NO segment by definition, so the chat plane has nowhere
   * to put the deferral line: it goes to the settings log (`agent/notice`)
   * instead of being parked on prose nobody will read.
   */
  private onGraceExpired(hold: BackgroundHold): void {
    if (this.parked !== hold) return
    this.parked = undefined
    // No step came back for this turn: nobody is left to read a report, so the
    // unfinished rows must not stay `running` (they would pin the idle clock).
    this.host.terminalizeDispatches()
    this.clearTimers(hold)
    const line = hold.answerChars > 0 ? undefined : backgroundDeferralLine(this.host.session.agentId)
    this.releaseIds(hold, { hard: true })
    if (line !== undefined) this.host.notice(line)
    this.host.closeTurn({ kind: 'stop', stopReason: hold.stopReason }, { line, keepAmbient: true, requestId: hold.requestId })
  }

  /**
   * Close a detached-worker hold exactly once. A turn that folded NO answer
   * text from its held runs says where the rest of the output will land (the
   * deferral wording, never the silent-failure blame); the parent's interim
   * acknowledgement does not count as that answer.
   *
   * Ownership of the drain ids at close (`releaseIds`): a quiet close retires
   * every accepted id and drops the session record; a hard or grace close
   * keeps exactly ONE record, because the run is provably still going and a
   * later update or re-announcement must revive it normally.
   */
  private close(hold: BackgroundHold, options: { hard: boolean }): void {
    if (this.parked === hold) this.parked = undefined
    else if (this.hold === hold) this.hold = undefined
    else return
    this.clearTimers(hold)
    const line = hold.answerChars > 0 ? undefined : backgroundDeferralLine(this.host.session.agentId)
    this.releaseIds(hold, { hard: options.hard })
    const seg = this.host.segment()
    const onAir = seg !== undefined && !seg.finished
    // With no segment on air the closing line has no chat bubble to land in:
    // log it, so the fact is recorded rather than silently dropped.
    if (line !== undefined && !onAir) this.host.notice(line)
    this.host.closeTurn(
      { kind: 'stop', stopReason: hold.stopReason },
      { line, keepAmbient: options.hard, requestId: hold.requestId },
    )
  }

  /** Drop a hold's clocks. The hold object itself stays for its `retired` mark. */
  private clearTimers(hold: BackgroundHold): void {
    if (hold.quietTimer !== undefined) clearTimeout(hold.quietTimer)
    if (hold.hardTimer !== undefined) clearTimeout(hold.hardTimer)
    if (hold.ceilingTimer !== undefined) clearTimeout(hold.ceilingTimer)
    if (hold.graceTimer !== undefined) clearTimeout(hold.graceTimer)
    hold.quietTimer = undefined
    hold.hardTimer = undefined
    hold.ceilingTimer = undefined
    hold.graceTimer = undefined
  }

  /**
   * Drop every hold clock (teardown / a forced ending). `retire` also gives up
   * every accepted run id — a SUCCESSOR turn must never fold the abandoned
   * hold's drain or worker text into its own answer.
   */
  clear(options?: { retire?: boolean }): void {
    const parked = this.parked
    if (parked !== undefined) {
      this.parked = undefined
      this.clearTimers(parked)
      if (options?.retire === true) this.releaseIds(parked, { hard: false })
    }
    const hold = this.hold
    if (hold === undefined) return
    this.hold = undefined
    this.clearTimers(hold)
    if (options?.retire === true) this.releaseIds(hold, { hard: false })
  }

  /**
   * Settle what happens to the session's drain records when a hold closes.
   *
   * `hard: false` (quiet close, cancel, teardown): the run is no longer waited
   * on, so EVERY accepted id is retired — its late text stays transcript-only
   * for whatever turn runs next — and the session record is dropped if it
   * names one of them.
   *
   * `hard: true` (ceiling / parked grace): the run is provably still going.
   * Exactly ONE record survives — the session's current drain if it has one,
   * else the hold's primary run — with its activity clock refreshed; the other
   * accepted ids are retired. A hold whose primary id had no session record
   * CREATES one, so a successor's `noteTurnRequestId` cannot adopt that id.
   * Every accepted id therefore ends up either retired or owned by the
   * session's single active drain record; never both unowned and unretired.
   */
  private releaseIds(hold: BackgroundHold, options: { hard: boolean }): void {
    if (hold.retired) return
    hold.retired = true
    if (!options.hard) {
      // `delivery` mirrors the quiet-close rule in `closeTurn`: an id is marked
      // consumed only when the hold actually SHOWED the run's answer text. A
      // zero-answer close printed just the deferral line — the answer was never
      // delivered, so a revived run must still be able to wake the chat.
      const active = activeDrain(this.host.session.drains)?.requestId
      for (const id of hold.acceptedIds) retireAmbientId(this.host.session, id, hold.answerChars > 0 ? 'turn' : 'none')
      if (active !== undefined && hold.acceptedIds.has(active)) stopDrain(this.host.session.drains, active)
      return
    }
    const survivor = activeDrain(this.host.session.drains)?.requestId ?? hold.requestId
    for (const id of hold.acceptedIds) {
      if (id === survivor) continue
      retireAmbientId(this.host.session, id, 'turn')
    }
    if (survivor === undefined) return
    const now = Date.now()
    if (activeDrain(this.host.session.drains)?.requestId === survivor) {
      touchDrain(this.host.session.drains, survivor, now)
    } else {
      this.host.session.drains = startDrain(this.host.session.drains, survivor, now, now, hold.answerChars > 0)
    }
    // The surviving run is alive, not retired (an earlier wait of this turn
    // may have retired it before it spoke again).
    reviveAmbientId(this.host.session, survivor)
  }

  /**
   * Fold the withheld drain updates that belong to this hold into its segment.
   * The rest of the buffer was some OTHER run's text: it is dropped here (the
   * transcript keeps it), never leaked into this turn's answer.
   */
  private flushPending(seg: SegmentState, hold: BackgroundHold): void {
    const { entries, truncated } = this.ambient.takePendingFor(hold.acceptedIds)
    if (entries.length === 0) return
    if (truncated && !seg.finished) {
      // The front of the drain's output was evicted from the bounded buffer:
      // say so rather than letting the turn quietly start mid-story.
      this.host.emitProse(seg, 'text', '\n[dsh-ntr] background output was truncated; the ACP transcript view still has every update.\n')
    }
    for (const entry of entries) {
      if (seg.finished) break
      this.host.fold(seg, entry.update, entry.seq)
      // The buffered drain text arrived BEFORE the hold, but it IS the held
      // run's answer: below the hold's floor it was not counted by `foldInto`,
      // so count it here (the floor exists to skip the parent's earlier ack,
      // not the drain's own words).
      if (entry.seq <= hold.floorSeq
        && String(entry.update.sessionUpdate ?? '') === 'agent_message_chunk') {
        hold.answerChars += chunkTextOf(entry.update.content).length
      }
    }
  }

  /**
   * A session-level dispatch frame landed. A live hold pushes its worker
   * silence clock; once every known dispatch reported, the hold moves to its
   * drain phase.
   */
  onDispatchFrame(): void {
    this.noteWorkerActivity()
    const held = this.activeHold()
    if (held === undefined) return
    if (!this.allDispatchesCompleted()) {
      // New work handed out after the drain phase began: the worker phase (and
      // its silence window) is back, so no drain quiet clock may cut the turn.
      this.enterWorkerPhase(held)
      return
    }
    this.startDrain(held)
  }

  /** The agent announced the drain that carries a detached worker's report. */
  onDrainAnnounced(requestId: string): void {
    const held = this.activeHold()
    if (held === undefined) return
    this.noteWorkerActivity()
    this.startDrain(held, requestId)
  }

  /** Every known dispatch reported: a live hold moves to its drain phase. */
  onAllDispatchesCompleted(): void {
    if (!this.allDispatchesCompleted()) return
    const held = this.activeHold()
    if (held !== undefined) this.startDrain(held)
  }

  /**
   * A worker's own tool call moved: the long-tier silence evidence for a
   * worker-phase hold (see `silenceMs`). No-op for a turn that is already
   * closed (the worker now reports through the session record).
   */
  onWorkerToolCall(kind: string, toolCallId: string, status: string): void {
    if (toolCallId === '' || (kind !== 'tool_call' && kind !== 'tool_call_update')) return
    if (status === 'completed' || status === 'failed') this.workerToolCalls.delete(toolCallId)
    else if (status === 'pending' || status === 'in_progress') this.workerToolCalls.add(toolCallId)
    else if (kind === 'tool_call' && status === '') this.workerToolCalls.add(toolCallId)
    // The set decides the NEXT window's tier, so the silence clock has to be
    // re-armed with the new tier now (a worker entering a long tool switches
    // the hold from the short tier to the long one).
    this.noteWorkerActivity()
  }
}
