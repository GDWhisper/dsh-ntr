/**
 * The idle-release clock and the predicates behind it (constraint 19).
 *
 * A bridge releases its child after a FULL quiet window, but only when nothing
 * would be interrupted — a turn in flight, an unanswered ask, a probe, a resume,
 * a start, or background work that outlives a closed turn. The rules themselves
 * are not about any one process field, so they live here, reading the bridge's
 * live facts through {@link IdleReleaseHost}; the bridge keeps the thin
 * `touch()` / `clearIdleTimer()` wrappers its call sites already speak.
 *
 * Extracted from `agent-bridge.ts` (P5 split). The windows, the re-arm on every
 * activity, and the "silent release" semantics are unchanged — see
 * `AgentBridge.releaseIfIdle` docs in AGENTS protocol §5.
 */
import type { BridgeState } from './types.ts'
import type { LiveSession } from './live-session.ts'
import { isSettling } from './session-lifecycle.ts'
import { hasPendingBackgroundWork } from './turn-facts.ts'

/**
 * The bridge counters an idle check reads. A snapshot, not live fields: the
 * service must never reach into the bridge's private maps, and every value
 * here is a plain read that cannot run user code.
 */
export interface IdleWorkSnapshot {
  pendingProbes: number
  pendingCreates: number
  pendingForks: number
  resuming: number
  starting: boolean
  /** `session/prompt` requests on air, by session (including closed-session leftovers). */
  pendingPrompts: ReadonlyMap<string, number>
  /** mode / config commands on air, by session. */
  pendingCommands: ReadonlyMap<string, number>
  permissionSessionIds: string[]
  elicitationSessionIds: string[]
}

export interface IdleReleaseHost {
  readonly agentId: string
  state(): BridgeState
  sessions(): ReadonlyMap<string, LiveSession>
  released(): ReadonlyMap<string, LiveSession>
  /** Whether the agent advertises `session/load`, i.e. a parked session can come back. */
  supportsLoad(): boolean
  work(): IdleWorkSnapshot
  /** Park every session as `released` (the SILENT idle teardown). */
  release(reason: string): void
}

/** The windows and background-tunings the idle clock measures with, fixed at construction. */
export interface IdleReleaseTuning {
  /** The deployment-wide default; a hot write replaces it (see `applyDefault`). */
  defaultIdleTimeoutMs: number
  /** The short window a probe-only child lives by. */
  probeIdleTimeoutMs: number
  ambientStaleMs: number
  dispatchSilenceMs: number
  openToolCeilingMs: number
}

export class IdleReleaseService {
  /** Armed while READY; fires the idle-release check. */
  private timer?: ReturnType<typeof setTimeout>
  /** Last observable activity; the idle window is measured from here. */
  private lastActivityAt = 0
  /**
   * Whether a REAL session has ever been registered on this bridge. Probes
   * bypass session bookkeeping, so a bridge that has never hosted anything was
   * spawned by a probe and honors the probe window; the first registered
   * session flips it to the agent's own residency semantics.
   */
  private hosted = false
  private defaultIdleTimeoutMs: number
  /** The chat window the clock last adopted; {@link applyDefault} re-arms only when it moves. */
  private adoptedIdleTimeoutMs: number

  constructor(
    private readonly host: IdleReleaseHost,
    private readonly tuning: IdleReleaseTuning,
    /**
     * The agent's own residency promise (`AcpAgentDef.idleTimeoutMs`), when it
     * declares one. Read live, not copied: `agent/clear-idle-timeout` edits the
     * shared definition in place while this bridge keeps running.
     */
    private readonly defIdleTimeoutMs: () => number | undefined,
  ) {
    this.defaultIdleTimeoutMs = tuning.defaultIdleTimeoutMs
    this.adoptedIdleTimeoutMs = this.idleTimeoutMs
  }

  /**
   * The idle-release window this agent honors for its CHAT process: its own
   * field, else the host default. This is the number the panel prefills and
   * displays, so it must keep meaning "the chat residency the user configured"
   * even while the current child is a probe spawn that will actually die much
   * sooner.
   */
  get idleTimeoutMs(): number {
    return this.defIdleTimeoutMs() ?? this.defaultIdleTimeoutMs
  }

  /**
   * The window that governs THIS child right now. A bridge that has never
   * hosted a real session exists only because a probe spawned it, and a probe
   * process has no stake in how long a CHAT process may wait for its next
   * message — it gets the short probe window unconditionally (even when the
   * agent asks for permanent residency, which is a promise about the chat
   * process). The first registered session flips the bridge to the agent's own
   * semantics.
   */
  private get currentIdleTimeoutMs(): number {
    if (!this.hosted) return this.tuning.probeIdleTimeoutMs
    return this.idleTimeoutMs
  }

  /** A real session registered: from here the process lives by the agent's own rules. */
  noteHostedSession(): void {
    this.hosted = true
  }

  /**
   * Adopt a rewritten host-default idle window (the settings page's write), and
   * pick up an in-place edit of the agent's own window (`agent/clear-idle-timeout`).
   *
   * An agent that names its own `idleTimeoutMs` keeps it (that promise is
   * about the agent, not about the deployment), and a probe-only child keeps
   * the short probe window.
   *
   * The timer is re-armed whenever the chat window actually moved, so the new
   * window governs from NOW: an already armed timer still holds the old window,
   * so a shortened window would not take effect until the old one elapsed. The
   * comparison is against the ADOPTED window, not the previous default: a
   * cleared per-agent window leaves the default untouched yet moves the window.
   */
  applyDefault(defaultIdleTimeoutMs: number): void {
    this.defaultIdleTimeoutMs = defaultIdleTimeoutMs
    const window = this.idleTimeoutMs
    if (window === this.adoptedIdleTimeoutMs) return
    this.adoptedIdleTimeoutMs = window
    this.touch()
  }

  /** Cancel the armed window (teardown, or a re-arm about to happen). */
  clear(): void {
    if (this.timer === undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /**
   * Restart the idle-release clock. Every observable activity calls this, so a
   * bridge is only ever released after a FULL quiet window — never while it is
   * being used. Rescheduling here keeps the window measured from the LATEST
   * activity; letting an already-armed timer fire early would not.
   */
  touch(): void {
    this.lastActivityAt = Date.now()
    this.clear()
    this.arm()
  }

  /**
   * Arm the single idle timer for a full window from the last activity. The
   * callback re-checks {@link canRelease} anyway, so a late activity that lands
   * while it runs can only postpone the release.
   */
  private arm(): void {
    if (this.currentIdleTimeoutMs <= 0 || this.host.state() !== 'ready' || this.timer !== undefined) return
    const timer = setTimeout(() => {
      this.timer = undefined
      this.releaseIfIdle()
    }, Math.max(0, this.lastActivityAt + this.currentIdleTimeoutMs - Date.now()))
    timer.unref?.()
    this.timer = timer
  }

  /**
   * Release a READY agent that has been quiet for a full window. Releasing
   * parks its sessions as `released` (not closed), and the next prompt resumes
   * them on a fresh child through `session/load` — the same path a crash uses.
   *
   * The teardown is SILENT by design: an idle release is the expected lifecycle
   * of a resting process, not a fault (see constraint 19).
   */
  private releaseIfIdle(): void {
    if (this.host.state() !== 'ready') return
    if (!this.canRelease()) {
      // Busy after all: the quiet window starts now, not at the last event.
      this.touch()
      return
    }
    this.host.release(`agent "${this.host.agentId}" was released after ${String(Math.round(this.currentIdleTimeoutMs / 1000))}s idle`)
  }

  /**
   * Work a teardown would interrupt: a turn in flight (or one the agent is
   * still settling after an abort), a permission ask waiting for an answer, a
   * probe, a resume, or a start. A registered-but-idle session is NOT work.
   */
  hasActiveWork(includeClosedPrompts = true): boolean {
    const work = this.host.work()
    const pendingPrompts = includeClosedPrompts
      ? work.pendingPrompts.size
      : this.pendingPromptsOnServableSessions(work)
    if (work.pendingProbes > 0
      || pendingPrompts > 0
      || work.pendingCreates > 0
      || work.pendingForks > 0
      || work.pendingCommands.size > 0
      || work.resuming > 0
      || work.permissionSessionIds.length > 0
      || work.elicitationSessionIds.length > 0
      || work.starting) return true
    for (const session of this.host.sessions().values()) {
      if (session.running || isSettling(session)) return true
      if (this.hasBackgroundWork(session)) return true
    }
    return false
  }

  /**
   * Outstanding prompts that belong to a session this bridge can still serve
   * (live or parked). A request left behind by a CLOSED session is the abort /
   * rollback case: it must keep the child alive until it settles, so `prune`
   * and workspace moves use the strict count. But an agent that NEVER answers
   * must not pin the process forever — constraint 19's idle clock needs an end
   * point, and the agent will not give one. The idle release therefore ignores
   * closed-session requests only.
   */
  private pendingPromptsOnServableSessions(work: IdleWorkSnapshot): number {
    let total = 0
    for (const [sessionId, count] of work.pendingPrompts) {
      if (this.host.sessions().has(sessionId) || this.host.released().has(sessionId)) total += count
    }
    return total
  }

  /** Background work that outlives a closed turn (drains, detached workers, shells). */
  private hasBackgroundWork(session: LiveSession): boolean {
    return hasPendingBackgroundWork(
      session,
      this.tuning.ambientStaleMs,
      this.tuning.dispatchSilenceMs,
      this.tuning.openToolCeilingMs,
    )
  }

  /**
   * Active work on this bridge EXCEPT `session`'s own — what a restart-carrying
   * reclaim (the stall watchdog's follow-up) would destroy. Killing this child
   * restarts every ACP session on the connection, so a live conversation that
   * is mid-turn, mid-resume, or waiting on a human pins the process: its
   * context is the one thing a restart cannot give back.
   *
   * `session`'s OWN mode/config command is deliberately not counted: an agent
   * that ignores `session/set_mode` would otherwise make its own stall
   * unrecoverable — the command's counter is exactly the evidence of the wedge.
   */
  hasOtherActiveWork(session: LiveSession): boolean {
    const work = this.host.work()
    if (work.pendingProbes > 0
      || work.pendingCreates > 0
      || work.pendingForks > 0
      || work.resuming > 0
      || work.starting) return true
    for (const sessionId of work.pendingCommands.keys()) {
      if (sessionId !== session.sessionId) return true
    }
    if (work.permissionSessionIds.some(id => id !== session.sessionId)) return true
    if (work.elicitationSessionIds.some(id => id !== session.sessionId)) return true
    for (const other of this.host.sessions().values()) {
      if (other === session) continue
      if (other.running || isSettling(other)) return true
      if (this.hasBackgroundWork(other)) return true
    }
    return false
  }

  /**
  * Nothing depends on this child's identity right now: no live session and no
  * work. This is the WORKSPACE MOVE's predicate. It stays stricter than the
  * idle release on purpose: an idle live session still pins the process to its
  * spawn cwd, so moving would trade workspace-aware agent state for a restart
  * on every cross-workspace turn.
  */
  isQuiet(): boolean {
    if (this.hasActiveWork()) return false
    // Hidden advisor sessions are disposable: a workspace move may drop their
    // bindings instead of letting one pin this shared process to the old cwd.
    for (const session of this.host.sessions().values()) {
      if (session.hidden !== true) return false
    }
    return true
  }

  /**
   * Nothing is left here that a later turn could resume: no live session, no
   * parked record, no work. A per-session holder (A1) is then safe to drop; an
   * agent-wide holder is never dropped because it IS the agent's process slot.
   */
  isDiscardable(): boolean {
    return this.host.sessions().size === 0 && !this.hasActiveWork() && this.host.released().size === 0
  }

  /**
   * A turn is in flight (or the agent has not settled its response yet) on any
   * of this bridge's sessions. `settled` only stays non-undefined while the
   * agent's answer is outstanding — the settler clears it on completion — so
   * this is real work, not an idle session.
   */
  hasActiveTurn(): boolean {
    for (const session of this.host.sessions().values()) {
      if (session.running || isSettling(session)) return true
    }
    return false
  }

  /** An idle teardown is safe when nothing is WORKING (see `blocker`). */
  private canRelease(): boolean {
    return this.host.state() === 'ready' && this.blocker() === undefined
  }

  /** The idle timer's own eligibility, plus the reason an on-demand release must skip. */
  blocker(): 'busy' | 'no-resume' | undefined {
    if (this.hasActiveWork(false)) return 'busy'
    if (!this.host.supportsLoad()) {
      // Hidden advisor sessions are disposable: an agent that cannot
      // session/load them must still be allowed to idle-release. Its hidden
      // record is closed lazily by the advisor's resume path when next used.
      for (const session of this.host.sessions().values()) {
        if (session.hidden !== true) return 'no-resume'
      }
    }
    return undefined
  }

  /**
   * Archive release is the same park as an idle release, but it may fire while
   * the conversation is quiet even if OTHER conversations on this process are
   * live. It never fires while any work is outstanding, and never for an agent
   * that cannot reload a parked session.
   */
  canReleaseForArchive(): boolean {
    return this.host.state() === 'ready' && this.host.supportsLoad() && !this.hasActiveWork(false)
  }
}
