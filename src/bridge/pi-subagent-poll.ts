/**
 * Pi (`pi-acp` + `pi-subagents`) background subagent status poller.
 *
 * `pi-acp` forwards `subagent` / `subagent_resume` / `subagent_wait` as plain
 * tool calls with no ACP subagent `_meta`. The live state of detached runs
 * lives in `%TEMP%/pi-subagents-user-star/async-subagent-runs/<runId>/status.json`
 * (and `process-terminal.json`). This service polls those files read-only,
 * keeps non-terminal dispatches inside the shared two-tier silence windows
 * (`dispatchWithinWindows`), and terminalizes them on completion, failure,
 * cancellation, or silence expiry. It never closes a turn or kills a process.
 */
import { findPiAsyncRunDir, readPiRunSnapshot } from './pi-subagents-files.ts'
import { dispatchWithinWindows } from './turn-facts.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BackgroundDispatch, BridgeTuning } from './types.ts'
import { clearFactStop, factDispatchesOf, registerFactStop } from './subagent-adapter.ts'
import { clipSubagentLabel } from './shape.ts'

export const PI_ADAPTER_ID = 'pi'
const ACTIVE_RUN_TOOL_KEY = 'pi:active-run'

/** Per-dispatch runtime metadata for polling (distinct from `childConversationId`). */
export interface PiDispatchMeta {
  activeRunId: string
  asyncDir?: string
  sessionFile?: string
}

/** External capabilities needed by {@link PiSubagentPollService}. */
export interface PiSubagentPollWiring {
  agentDir(session: LiveSession): string | undefined
  tuning(): Required<BridgeTuning>
  silenceWindows(): { silenceMs: number; openToolCeilingMs: number }
}

/** Injected callbacks from the owning Pi adapter / `SubagentService`. */
export interface PiSubagentPollDeps extends PiSubagentPollWiring {
  metaOf(session: LiveSession, toolCallId: string): PiDispatchMeta | undefined
  terminalize(
    session: LiveSession,
    toolCallId: string,
    status: 'completed' | 'failed' | 'cancelled' | 'unknown',
    error?: string,
    endedAt?: number,
  ): void
  noteActivity(session: LiveSession, dispatch: BackgroundDispatch): void
}

interface SessionWatch {
  readonly session: LiveSession
  pollTimer?: ReturnType<typeof setInterval>
  finished: boolean
  stop: () => void
}

export class PiSubagentPollService {
  private readonly watches = new Map<string, SessionWatch>()

  constructor(private readonly deps: PiSubagentPollDeps) {}

  get armedCount(): number {
    return this.watches.size
  }

  /** Ensure a read-only poll watch exists for a live Pi background dispatch (idempotent). */
  arm(session: LiveSession, dispatch: BackgroundDispatch): void {
    if (lifecycleOf(session) !== 'live') return
    if (dispatch.terminal !== undefined) return
    if (this.watches.has(session.sessionId)) return
    const created: SessionWatch = {
      session,
      finished: false,
      stop: () => { this.disarmWatch(created) },
    }
    const pollMs = Math.max(1, this.deps.tuning().agyLateOutputPollMs)
    const timer = setInterval(() => { this.tick(created) }, pollMs)
    timer.unref?.()
    created.pollTimer = timer
    this.watches.set(session.sessionId, created)
    registerFactStop(session, PI_ADAPTER_ID, created.stop)
  }

  /** Stop this session's poll watch outright (teardown boundary). */
  disarm(session: LiveSession): void {
    const watch = this.watches.get(session.sessionId)
    if (watch !== undefined) this.disarmWatch(watch)
    else clearFactStop(session, PI_ADAPTER_ID)
  }

  /** Reconcile after a terminalize batch; stop watching when nothing lives. */
  prune(session: LiveSession): void {
    const watch = this.watches.get(session.sessionId)
    if (watch !== undefined) this.reconcile(watch)
  }

  private tick(watch: SessionWatch): void {
    if (watch.finished) return
    const session = watch.session
    if (lifecycleOf(session) !== 'live') {
      this.disarmWatch(watch)
      return
    }
    const live = this.liveDispatches(session)
    if (live.length === 0) {
      this.disarmWatch(watch)
      return
    }
    const now = Date.now()
    for (const dispatch of live) {
      if (dispatch.terminal !== undefined) continue
      const meta = this.deps.metaOf(session, dispatch.toolCallId)
      if (meta === undefined) continue
      const runDir = findPiAsyncRunDir(meta.activeRunId, { explicitDir: meta.asyncDir })
      if (runDir === undefined) continue
      meta.asyncDir = runDir
      const snapshot = readPiRunSnapshot(runDir)
      if (snapshot === undefined) continue
      if (snapshot.sessionFile !== undefined && meta.sessionFile === undefined) {
        meta.sessionFile = snapshot.sessionFile
      }

      let changed = false
      const activityAt = snapshot.lastActivityAt
      if (activityAt !== undefined && activityAt > dispatch.lastActivityAt) {
        dispatch.lastActivityAt = activityAt
        changed = true
      }
      if (snapshot.toolCount > dispatch.counts.toolCalls) {
        dispatch.counts.toolCalls = snapshot.toolCount
        changed = true
      }
      if (snapshot.turnCount > dispatch.counts.updates) {
        dispatch.counts.updates = snapshot.turnCount
        changed = true
      }
      if (snapshot.agent !== undefined && dispatch.subagentType === undefined) {
        dispatch.subagentType = snapshot.agent
      }
      if (!dispatch.catalogLabelIdentified && (snapshot.agent !== undefined || snapshot.label !== undefined)) {
        const line = snapshot.agent !== undefined && snapshot.label !== undefined && snapshot.label !== snapshot.agent
          ? `${snapshot.agent} · ${snapshot.label}`
          : (snapshot.label ?? snapshot.agent ?? dispatch.catalogLabel)
        dispatch.catalogLabel = clipSubagentLabel(line)
        dispatch.catalogLabelIdentified = true
        changed = true
      }
      if (snapshot.isRunning && !snapshot.processObserved) {
        // Keep the first-seen timestamp (never `?? now`) so a stuck run still
        // hits `openToolCeilingMs` instead of pinning idle release forever.
        dispatch.openWorkerToolCalls ??= new Map()
        if (!dispatch.openWorkerToolCalls.has(ACTIVE_RUN_TOOL_KEY)) {
          dispatch.openWorkerToolCalls.set(ACTIVE_RUN_TOOL_KEY, activityAt ?? dispatch.startedAt)
        }
      } else {
        dispatch.openWorkerToolCalls?.delete(ACTIVE_RUN_TOOL_KEY)
      }

      if (snapshot.terminal !== undefined) {
        this.deps.terminalize(session, dispatch.toolCallId, snapshot.terminal, snapshot.error, snapshot.endedAt)
        continue
      }
      if (changed) this.deps.noteActivity(session, dispatch)
    }

    const windows = this.deps.silenceWindows()
    for (const dispatch of live) {
      if (dispatch.terminal !== undefined) continue
      if (!dispatchWithinWindows(dispatch, windows.silenceMs, windows.openToolCeilingMs, now)) {
        this.deps.terminalize(session, dispatch.toolCallId, 'unknown')
      }
    }
    this.reconcile(watch)
  }

  private liveDispatches(session: LiveSession): BackgroundDispatch[] {
    const dispatches = factDispatchesOf(session, PI_ADAPTER_ID)
    if (dispatches === undefined) return []
    return [...dispatches.values()].filter(dispatch => dispatch.terminal === undefined)
  }

  private reconcile(watch: SessionWatch): void {
    if (this.liveDispatches(watch.session).length === 0) this.disarmWatch(watch)
  }

  private disarmWatch(watch: SessionWatch): void {
    if (watch.finished) return
    watch.finished = true
    if (watch.pollTimer !== undefined) clearInterval(watch.pollTimer)
    const key = watch.session.sessionId
    if (this.watches.get(key) === watch) this.watches.delete(key)
    clearFactStop(watch.session, PI_ADAPTER_ID, watch.stop)
  }
}
