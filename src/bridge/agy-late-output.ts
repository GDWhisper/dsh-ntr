/**
 * Deliver Antigravity's post-turn output as a background report (see
 * docs/plan/archive/antigravity-late-output.md).
 *
 * After `end_turn` the agent keeps working without a `session/prompt` in
 * flight, and it sends no `session/update` in that window: the answer lands
 * only in its private transcript. This service arms a bounded transcript
 * watch when a chat turn closes, waits for the new `PLANNER_RESPONSE` to go
 * quiet, and hands its text to {@link SubagentService.deliverLateReport}. When
 * no answer comes but the measured background-failure report does, it surfaces
 * that failure instead of disarming silently (session-a12ff72b: a worker died
 * on a network EOF and the user saw nothing for 40 minutes).
 *
 * Two clocks bound the watch. The IDLE window (`agyLateOutputMaxMs`) is pushed
 * forward by EVERY new transcript step — a `SYSTEM_MESSAGE` / `GENERIC` / tool
 * step is evidence the background run is still alive, so a long subagent that
 * writes nothing for a while is not cut off the moment its answer finally
 * lands. The HARD CEILING (`agyLateOutputCeilingMs`, `0` = none) is an absolute
 * cap from arm time that no activity extends, so a run that never goes quiet
 * cannot poll forever. (The parent transcript stays silent while a child works
 * in its OWN brain, so the idle window must be generous enough to outlast such
 * a run; monitoring the child transcript is a separate feature.)
 *
 * It NEVER closes a turn, kills a process or alters `running`: it is a new
 * SOURCE for the delivery family, not a watchdog.
 */
import { existsSync } from 'node:fs'
import {
  AgyTranscriptTail,
  agySystemFailureText,
  agyTranscriptPaths,
  lateAnswerText,
  lateAnswerThought,
  transcriptStepSecond,
  type TranscriptStep,
} from './agy-transcript.ts'
import type { AcpAgentDef } from '../protocol.ts'
import type { BridgeTuning } from './types.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'

/** One armed watch; at most one per LiveSession. */
interface LateWatch {
  readonly session: LiveSession
  readonly tail: AgyTranscriptTail
  readonly closedAt: number
  /** Highest `step_index` at arm time: nothing at or below it is a late answer. */
  baselineStepIndex: number
  readonly steps: TranscriptStep[]
  /** The measured background-failure payload, when a failure report arrived. */
  failureText?: string
  pollTimer?: ReturnType<typeof setInterval>
  quietTimer?: ReturnType<typeof setTimeout>
  /** Idle deadline: pushed forward by every new step (see `armIdleDeadline`). */
  deadlineTimer?: ReturnType<typeof setTimeout>
  /** Absolute hard cap from arm time; activity never extends it. */
  ceilingTimer?: ReturnType<typeof setTimeout>
  /** Cleared by the timer callbacks so a disarmed watch cannot deliver. */
  finished: boolean
  /** The session's `stopLateWatch` target; lets teardown disarm exactly this watch. */
  stop: () => void
}

/** What the late-output service needs from the bridge manager, injected. */
export interface AgyLateOutputDeps {
  /** Whether an agent definition is Antigravity (overridable in tests). */
  isAgent(def: AcpAgentDef): boolean
  /** Antigravity's store root, or `undefined` when it cannot be named. */
  storeRoot(def: AcpAgentDef): string | undefined
  /** The live tuning object (defaults already applied). */
  tuning(): Required<BridgeTuning>
  /** The manager operations the watch needs (every one a closure, no import back). */
  host: {
    /** The definition of one agent id. */
    defOf(agentId: string): AcpAgentDef | undefined
    /** Whether the session is running a turn or holding the agent's prompt slot. */
    isBusy(session: LiveSession): boolean
    /**
     * Hand one late payload to the chat plane; false when nothing accepted it.
     * `failure` selects the failure wake (no echo guard: agy never replays a
     * failure it did not write as a planner step); otherwise it is an answer.
     */
    deliver(session: LiveSession, text: string, thought?: string, failure?: boolean): boolean
  }
}

/**
 * Whitespace-folded text: the agent's own write may differ from the delivered
 * text only in line wrapping, so equality is judged on the folded form.
 */
function foldWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export class AgyLateOutputService {
  private readonly watches = new Map<string, LateWatch>()

  constructor(private readonly deps: AgyLateOutputDeps) {}

  /**
   * Number of armed watches. Observability ONLY (tests prove that a teardown
   * really withdrew its watch): nothing in the delivery decision reads it.
   */
  get armedCount(): number {
    return this.watches.size
  }

  /** Whether this session currently has an active transcript watch. */
  isWatching(session: LiveSession): boolean {
    return this.watches.has(session.sessionId)
  }

  /** Whether this agent id runs Antigravity (the caller gates session state on it). */
  isAgentFor(agentId: string): boolean {
    const def = this.deps.host.defOf(agentId)
    return def !== undefined && this.deps.isAgent(def)
  }

  /**
   * Start watching a conversation's transcript after a chat turn closed.
   *
   * Preconditions are all read-only checks: the agent is Antigravity, the
   * session is a chat session, it is alive, and its ACP id can name a path.
   * A failed precondition arms nothing — no caller observes an error.
   */
  arm(session: LiveSession, closedAt: number): void {
    const tuning = this.deps.tuning()
    if (!tuning.agyLateOutput) return
    if (tuning.agyLateOutputMaxMs <= 0) return
    if (session.dshSessionId === undefined) return
    if (lifecycleOf(session) !== 'live') return
    const def = this.deps.host.defOf(session.agentId)
    if (def === undefined || !this.deps.isAgent(def)) return
    const storeRoot = this.deps.storeRoot(def)
    if (storeRoot === undefined) return
    const paths = agyTranscriptPaths(storeRoot, session.acpSessionId)
    if (paths.length === 0) return
    // One watch per session: a new turn supersedes the previous one.
    this.disarm(session)
    // Both candidates must ALREADY exist: a tail built on a missing file has a
    // 0/0 baseline, and the first flush after the file appears would present
    // the whole session history as a late answer. No file, no watch.
    const path = paths.find(candidate => existsSync(candidate))
    if (path === undefined) return
    const tail = new AgyTranscriptTail(path)
    tail.baseline()
    const pollMs = Math.max(1, tuning.agyLateOutputPollMs)
    const watch: LateWatch = {
      session,
      tail,
      closedAt,
      baselineStepIndex: tail.lastStepIndex,
      steps: [],
      finished: false,
      stop: () => { this.disarmWatch(watch) },
    }
    const pollTimer = setInterval(() => { this.poll(watch) }, pollMs)
    pollTimer.unref?.()
    watch.pollTimer = pollTimer
    this.armIdleDeadline(watch)
    const ceilingMs = tuning.agyLateOutputCeilingMs
    if (ceilingMs > 0) {
      const ceilingTimer = setTimeout(() => { this.settle(watch) }, Math.max(1, ceilingMs))
      ceilingTimer.unref?.()
      watch.ceilingTimer = ceilingTimer
    }
    this.watches.set(session.sessionId, watch)
    session.stopLateWatch = watch.stop
  }

  /** Stop this session's watch, if any. Idempotent; safe from a teardown. */
  disarm(session: LiveSession): void {
    const watch = this.watches.get(session.sessionId)
    if (watch !== undefined) this.disarmWatch(watch)
    else if (session.stopLateWatch !== undefined) session.stopLateWatch = undefined
  }

  /** One poll: liveness, busy and new-step checks, all fail-open. */
  private poll(watch: LateWatch): void {
    if (watch.finished) return
    const session = watch.session
    if (lifecycleOf(session) !== 'live' || this.deps.host.isBusy(session)) {
      // A busy session will fold the backlog itself on its next prompt; this
      // watch must not deliver a second copy of it.
      this.disarmWatch(watch)
      return
    }
    const steps = watch.tail.readNew()
    if (steps.length === 0) return
    // ANY new step is evidence the background run is alive: push the idle
    // deadline out, even for a non-answer step (a subagent report or a tool
    // frame). Only the hard ceiling is immune to this extension.
    this.armIdleDeadline(watch)
    // The measured failure report (sender=system) is session-level evidence a
    // background worker died: keep its payload so a quiet with no answer can
    // surface it instead of disarming silently.
    let sawFailure = false
    for (const step of steps) {
      const failure = agySystemFailureText(step)
      if (failure !== undefined) { watch.failureText = failure; sawFailure = true }
    }
    const floorSecond = Math.floor(watch.closedAt / 1_000)
    const candidates = steps.filter(step => {
      // Only planner responses are kept: fewer bytes held, and no sub-agent
      // report ever enters the late-answer buffer.
      if (step.type !== 'PLANNER_RESPONSE') return false
      if (step.stepIndex <= watch.baselineStepIndex) return false
      // A line with NO timestamp cannot be told apart from history: fail
      // closed. A line that reaches us through this filter is new AND dated.
      const second = transcriptStepSecond(step.createdAt)
      return second !== undefined && second >= floorSecond
    })
    if (candidates.length > 0) {
      watch.steps.push(...candidates)
      this.armQuiet(watch)
    } else if (sawFailure) {
      // No answer yet, but a failure arrived: run the same quiet window so a
      // late answer that still follows wins, and a quiet failure surfaces.
      this.armQuiet(watch)
    }
  }

  /** Restart the quiet window; every new step extends it. */
  private armQuiet(watch: LateWatch): void {
    if (watch.quietTimer !== undefined) clearTimeout(watch.quietTimer)
    const quietMs = Math.max(0, this.deps.tuning().agyLateOutputQuietMs)
    const timer = setTimeout(() => {
      watch.quietTimer = undefined
      this.onQuiet(watch)
    }, quietMs)
    timer.unref?.()
    watch.quietTimer = timer
  }

  /** Quiet after new steps: deliver the answer, or keep waiting on an empty one. */
  private onQuiet(watch: LateWatch): void {
    if (watch.finished) return
    const text = lateAnswerText(watch.steps)
    if (text.trim() === '') {
      // No answer: a measured failure surfaces now; otherwise the answer may
      // still follow (background tool frames only), so keep waiting.
      if (watch.failureText !== undefined) {
        this.deliver(watch, watch.failureText, undefined, true)
        this.disarmWatch(watch)
      }
      return
    }
    if (this.isOwnTurnAnswer(watch.session, text)) {
      // The turn's own answer, written late: nothing to announce. A failure
      // report in the same window is still NEW information — surface it before
      // standing down ("answer wins" means a real new answer, not this echo).
      if (watch.failureText !== undefined) this.deliver(watch, watch.failureText, undefined, true)
      this.disarmWatch(watch)
      return
    }
    this.deliver(watch, text, lateAnswerThought(watch.steps))
    this.disarmWatch(watch)
  }

  /** (Re-)arm the idle deadline against the CURRENT tuning window. */
  private armIdleDeadline(watch: LateWatch): void {
    if (watch.deadlineTimer !== undefined) clearTimeout(watch.deadlineTimer)
    const timer = setTimeout(() => {
      watch.deadlineTimer = undefined
      this.settle(watch)
    }, Math.max(1, this.deps.tuning().agyLateOutputMaxMs))
    timer.unref?.()
    watch.deadlineTimer = timer
  }

  /**
   * A clock elapsed (idle window or hard ceiling): deliver whatever arrived
   * when the session is idle, then stop. An answer wins over a failure; with
   * neither, disarm silently — the answer, if any, is still in the transcript
   * for the next prompt.
   */
  private settle(watch: LateWatch): void {
    if (watch.finished) return
    const session = watch.session
    const servable = lifecycleOf(session) === 'live' && !this.deps.host.isBusy(session)
    const text = lateAnswerText(watch.steps)
    if (text.trim() !== '' && servable) {
      this.deliver(watch, text, lateAnswerThought(watch.steps))
    } else if (watch.failureText !== undefined && servable) {
      this.deliver(watch, watch.failureText, undefined, true)
    }
    this.disarmWatch(watch)
  }

  /**
   * Whether this text is the answer the closed turn already displayed. The
   * agent's own transcript write may re-wrap lines, so both sides are
   * whitespace-folded before the comparison (folded HERE, not per poll: a
   * 256 KiB answer must not be re-folded on every tick).
   */
  private isOwnTurnAnswer(session: LiveSession, text: string): boolean {
    const shown = session.lastTurnAnswerText
    if (shown === undefined) return false
    return foldWhitespace(shown) === foldWhitespace(text)
  }

  /** Hand one payload over. A session the host no longer accepts throws nothing. */
  private deliver(watch: LateWatch, text: string, thought?: string, failure = false): void {
    // A failure is new text the turn never showed; only an answer can be the
    // turn's own late write.
    if (!failure && this.isOwnTurnAnswer(watch.session, text)) return
    try {
      this.deps.host.deliver(watch.session, text, thought, failure)
    } catch {
      // Fail-open: a delivery path must never throw into a timer.
    }
  }

  /** Clear every timer and forget the record; safe to call twice. */
  private disarmWatch(watch: LateWatch): void {
    if (watch.finished) return
    watch.finished = true
    if (watch.pollTimer !== undefined) clearInterval(watch.pollTimer)
    if (watch.quietTimer !== undefined) clearTimeout(watch.quietTimer)
    if (watch.deadlineTimer !== undefined) clearTimeout(watch.deadlineTimer)
    if (watch.ceilingTimer !== undefined) clearTimeout(watch.ceilingTimer)
    const key = watch.session.sessionId
    if (this.watches.get(key) === watch) this.watches.delete(key)
    if (watch.session.stopLateWatch === watch.stop) watch.session.stopLateWatch = undefined
  }
}
