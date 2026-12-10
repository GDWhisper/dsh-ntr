/**
 * Deliver OpenCode's post-turn parent-session output (background shell /
 * internal subagent wakeups) via read-only `opencode.db` observation.
 *
 * OpenCode 2.4.5's `cli.acp.turn.background` wakes the parent session after
 * `end_turn` when background shells or subagents report back, and writes every
 * wakeup turn into `opencode.db` (`session_v2`, `session_message`,
 * `session_part`) ending with a `type = 'idle'` marker row. Unlike Antigravity,
 * OpenCode does NOT replay post-turn wakeups on the next `session/prompt`, and
 * multiple consecutive wakeups (e.g. a background test shell followed by a
 * subagent review and `git commit`) can occur after one `turn/end`.
 *
 * Watching `opencode.db` gives exact wakeup boundaries (never splitting across
 * long LLM TTFT pauses between tool steps), captures wakeup failures that
 * OpenCode's background loop does not emit over ACP, prunes completed
 * `backgroundShells`, and keeps the watch armed across sequential wakeups
 * until the idle/ceiling bounds or the next user turn.
 *
 * Strictly read-only and non-controlling: NEVER closes a turn, sends a prompt,
 * kills a process, or writes to `opencode.db`.
 */
import { existsSync } from 'node:fs'
import { isOpenCodeCommand, type AcpAgentDef } from '../protocol.ts'
import {
  readOpenCodeParentBaseline,
  readOpenCodeParentUpdates,
  type OpenCodeParentCycle,
} from './opencode-db.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BridgeTuning } from './types.ts'

const MAX_CYCLES_PER_TICK = 10

interface OpenCodeWatch {
  readonly session: LiveSession
  readonly dbPath: string
  baselineSeq: number
  lastSessionUpdatedAt: number
  lastPartCount: number
  lastPartMaxUpdatedAt: number
  lastFallbackEndSeq: number
  deliveredFallbackFailure: boolean
  deliveredAny: boolean
  pollTimer?: ReturnType<typeof setInterval>
  quietTimer?: ReturnType<typeof setTimeout>
  deadlineTimer?: ReturnType<typeof setTimeout>
  ceilingTimer?: ReturnType<typeof setTimeout>
  finished: boolean
  stop: () => void
}

/** What {@link OpenCodeLateOutputService} needs from the bridge manager, injected. */
export interface OpenCodeLateOutputDeps {
  /** Override whether an agent definition is OpenCode (test seam; defaults to `isOpenCodeCommand`). */
  isAgent?(def: AcpAgentDef): boolean
  /** Resolve OpenCode's `opencode.db` path for `def`, or `undefined` when unavailable. */
  dbPath(def: AcpAgentDef): string | undefined
  /** The live tuning object (defaults already applied). */
  tuning(): Required<BridgeTuning>
  /** Manager operations (all injected closures, never importing back). */
  host: {
    defOf(agentId: string): AcpAgentDef | undefined
    isBusy(session: LiveSession): boolean
    deliver(session: LiveSession, text: string, failure?: boolean): boolean
  }
}

function foldWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export class OpenCodeLateOutputService {
  private readonly watches = new Map<string, OpenCodeWatch>()

  constructor(private readonly deps: OpenCodeLateOutputDeps) {}

  get armedCount(): number {
    return this.watches.size
  }

  /** Whether this session currently has an active OpenCode parent DB watch. */
  isWatching(session: LiveSession): boolean {
    return this.watches.has(session.sessionId)
  }

  /** Whether `agentId` runs OpenCode. */
  isAgentFor(agentId: string): boolean {
    const def = this.deps.host.defOf(agentId)
    return def !== undefined && this.matchesAgent(def)
  }

  /**
   * Start watching an OpenCode parent session in `opencode.db` after a chat
   * turn closed cleanly. Fails open (arms nothing) when disabled, non-OpenCode,
   * non-live, or when `opencode.db` / the session row is missing (allowing the
   * generic idle wire collector to act as fallback).
   */
  arm(session: LiveSession, _closedAt: number): void {
    const tuning = this.deps.tuning()
    if (!tuning.agyLateOutput) return
    if (tuning.agyLateOutputMaxMs <= 0) return
    if (session.dshSessionId === undefined) return
    if (lifecycleOf(session) !== 'live') return
    const def = this.deps.host.defOf(session.agentId)
    if (def === undefined || !this.matchesAgent(def)) return
    const dbPath = this.deps.dbPath(def)
    if (dbPath === undefined || dbPath === '' || !existsSync(dbPath)) return

    this.disarm(session)

    const baseline = readOpenCodeParentBaseline(dbPath, session.acpSessionId)
    if (baseline === undefined) return

    this.pruneShells(session, baseline.completedShellIds)

    const pollMs = Math.max(1, tuning.agyLateOutputPollMs)
    const watch: OpenCodeWatch = {
      session,
      dbPath,
      baselineSeq: baseline.baselineSeq,
      lastSessionUpdatedAt: baseline.sessionUpdatedAt,
      lastPartCount: baseline.partCount,
      lastPartMaxUpdatedAt: baseline.partMaxUpdatedAt,
      lastFallbackEndSeq: baseline.baselineSeq,
      deliveredFallbackFailure: false,
      deliveredAny: false,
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

  /** Stop this session's watch, if any. Idempotent. */
  disarm(session: LiveSession): void {
    const watch = this.watches.get(session.sessionId)
    if (watch !== undefined) this.disarmWatch(watch)
    else if (session.stopLateWatch !== undefined) session.stopLateWatch = undefined
  }

  private matchesAgent(def: AcpAgentDef): boolean {
    return this.deps.isAgent === undefined ? isOpenCodeCommand(def) : this.deps.isAgent(def)
  }

  private pruneShells(session: LiveSession, completedShellIds: readonly string[]): void {
    const shells = session.backgroundShells
    if (shells === undefined || completedShellIds.length === 0) return
    for (const id of completedShellIds) shells.delete(id)
  }

  private poll(watch: OpenCodeWatch): void {
    if (watch.finished) return
    const session = watch.session
    if (lifecycleOf(session) !== 'live' || this.deps.host.isBusy(session)) {
      this.disarmWatch(watch)
      return
    }

    for (let cycleIndex = 0; cycleIndex < MAX_CYCLES_PER_TICK; cycleIndex += 1) {
      if (watch.finished) return
      if (lifecycleOf(session) !== 'live' || this.deps.host.isBusy(session)) {
        this.disarmWatch(watch)
        return
      }
      const updates = readOpenCodeParentUpdates(watch.dbPath, session.acpSessionId, watch.baselineSeq)
      if (updates === undefined) return

      this.pruneShells(session, updates.completedShellIds)
      session.backgroundBusyAt = updates.isBusy ? Date.now() : undefined

      const dbGrew = updates.sessionUpdatedAt > watch.lastSessionUpdatedAt
        || updates.partCount > watch.lastPartCount
        || updates.partMaxUpdatedAt > watch.lastPartMaxUpdatedAt
      const fallbackSeq = updates.fallbackCandidate?.endSeq
      const fallbackGrew = fallbackSeq !== undefined && fallbackSeq > watch.lastFallbackEndSeq
      const active = dbGrew || fallbackGrew || updates.isBusy || updates.completedCycle !== undefined

      if (active) {
        if (updates.sessionUpdatedAt > watch.lastSessionUpdatedAt) watch.lastSessionUpdatedAt = updates.sessionUpdatedAt
        if (updates.partCount > watch.lastPartCount) watch.lastPartCount = updates.partCount
        if (updates.partMaxUpdatedAt > watch.lastPartMaxUpdatedAt) watch.lastPartMaxUpdatedAt = updates.partMaxUpdatedAt
        if (fallbackSeq !== undefined && fallbackSeq > watch.lastFallbackEndSeq) watch.lastFallbackEndSeq = fallbackSeq
        this.armIdleDeadline(watch)
      }

      if (updates.completedCycle !== undefined) {
        if (watch.quietTimer !== undefined) {
          clearTimeout(watch.quietTimer)
          watch.quietTimer = undefined
        }
        this.deliverCycle(watch, updates.completedCycle)
        if (!updates.hasMoreAfterCycle) return
        continue
      }

      if (updates.fallbackCandidate !== undefined) {
        // Only (re-)arm quiet when DB state actually grew or no timer is active yet;
        // otherwise repeated idle polls (pollMs < quietMs) would reset quietTimer forever.
        if (dbGrew || fallbackGrew || watch.quietTimer === undefined) this.armQuiet(watch)
        return
      }

      if (watch.quietTimer !== undefined) {
        clearTimeout(watch.quietTimer)
        watch.quietTimer = undefined
      }
      return
    }
  }

  private armQuiet(watch: OpenCodeWatch): void {
    if (watch.quietTimer !== undefined) clearTimeout(watch.quietTimer)
    const quietMs = Math.max(0, this.deps.tuning().agyLateOutputQuietMs)
    const timer = setTimeout(() => {
      watch.quietTimer = undefined
      this.onQuiet(watch)
    }, quietMs)
    timer.unref?.()
    watch.quietTimer = timer
  }

  private onQuiet(watch: OpenCodeWatch): void {
    if (watch.finished) return
    const session = watch.session
    if (lifecycleOf(session) !== 'live' || this.deps.host.isBusy(session)) {
      this.disarmWatch(watch)
      return
    }
    const updates = readOpenCodeParentUpdates(watch.dbPath, session.acpSessionId, watch.baselineSeq)
    if (updates === undefined) return
    this.pruneShells(session, updates.completedShellIds)
    session.backgroundBusyAt = updates.isBusy ? Date.now() : undefined
    if (updates.completedCycle !== undefined) {
      this.poll(watch)
      return
    }
    if (updates.fallbackCandidate !== undefined) {
      this.deliverCycle(watch, updates.fallbackCandidate, true)
    }
  }

  private armIdleDeadline(watch: OpenCodeWatch): void {
    if (watch.deadlineTimer !== undefined) clearTimeout(watch.deadlineTimer)
    const timer = setTimeout(() => {
      watch.deadlineTimer = undefined
      this.settle(watch)
    }, Math.max(1, this.deps.tuning().agyLateOutputMaxMs))
    timer.unref?.()
    watch.deadlineTimer = timer
  }

  private settle(watch: OpenCodeWatch): void {
    if (watch.finished) return
    const session = watch.session
    session.backgroundBusyAt = undefined
    const servable = lifecycleOf(session) === 'live' && !this.deps.host.isBusy(session)
    if (servable) {
      for (let i = 0; i < MAX_CYCLES_PER_TICK; i += 1) {
        const updates = readOpenCodeParentUpdates(watch.dbPath, session.acpSessionId, watch.baselineSeq)
        if (updates === undefined) break
        this.pruneShells(session, updates.completedShellIds)
        const cycle = updates.completedCycle ?? updates.fallbackCandidate
        if (cycle === undefined) break
        this.deliverCycle(watch, cycle, updates.completedCycle === undefined)
        if (!updates.hasMoreAfterCycle) break
      }
    }
    this.disarmWatch(watch)
  }

  private deliverCycle(watch: OpenCodeWatch, cycle: OpenCodeParentCycle, fromFallback = false): void {
    watch.baselineSeq = Math.max(watch.baselineSeq, cycle.endSeq)
    if (cycle.emptyBody === true && watch.deliveredFallbackFailure) {
      watch.deliveredFallbackFailure = false
      return
    }
    if (cycle.emptyBody !== true) watch.deliveredFallbackFailure = false
    if (cycle.hasUserPrompt) return
    if (cycle.text.trim() !== '') {
      if (!watch.deliveredAny && this.isOwnTurnAnswer(watch.session, cycle.text)) return
      this.deliver(watch, cycle.text, false)
      watch.deliveredAny = true
      return
    }
    if (cycle.error !== undefined) {
      this.deliver(watch, cycle.error, true)
      if (fromFallback) watch.deliveredFallbackFailure = true
      watch.deliveredAny = true
      return
    }
    if (cycle.toolCount > 0 && cycle.outcome === 'succeeded') {
      this.deliver(
        watch,
        `Background task completed (executed ${String(cycle.toolCount)} tool call(s); details in the ACP transcript view).`,
        false,
      )
      watch.deliveredAny = true
    }
  }

  private isOwnTurnAnswer(session: LiveSession, text: string): boolean {
    const shown = session.lastTurnAnswerText
    if (shown === undefined) return false
    return foldWhitespace(shown) === foldWhitespace(text)
  }

  private deliver(watch: OpenCodeWatch, text: string, failure: boolean): void {
    try {
      this.deps.host.deliver(watch.session, text, failure)
    } catch {
      // Fail-open: timer callbacks must never throw.
    }
  }

  private disarmWatch(watch: OpenCodeWatch): void {
    if (watch.finished) return
    watch.finished = true
    if (watch.pollTimer !== undefined) clearInterval(watch.pollTimer)
    if (watch.quietTimer !== undefined) clearTimeout(watch.quietTimer)
    if (watch.deadlineTimer !== undefined) clearTimeout(watch.deadlineTimer)
    if (watch.ceilingTimer !== undefined) clearTimeout(watch.ceilingTimer)
    watch.session.backgroundBusyAt = undefined
    const key = watch.session.sessionId
    if (this.watches.get(key) === watch) this.watches.delete(key)
    if (watch.session.stopLateWatch === watch.stop) watch.session.stopLateWatch = undefined
  }
}
