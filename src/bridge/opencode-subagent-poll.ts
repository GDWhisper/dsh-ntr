/**
 * OpenCode background subagent DB polling (see `docs/plan/backlog/acp-subagent-native-visibility.md`).
 *
 * When OpenCode invokes its internal `subagent` tool, the wire tool call
 * completes immediately with `"The subagent is working in the background
 * (sessionID: ses_...)"`. If the child runs past the parent ACP turn's
 * `end_turn`, no further ACP frames arrive until the next turn — OpenCode
 * persists the child's progress and outcome (`session_v2.idle_outcome`) in
 * `opencode.db`.
 *
 * This service arms one read-only watch per session with pending OpenCode
 * background dispatches, polls `opencode.db` for child activity / open tools /
 * completion / failure, and keeps non-terminal dispatches counted inside the
 * shared two-tier silence windows (`dispatchWithinWindows`). It NEVER closes a
 * turn, kills a process, or writes to `opencode.db`.
 */
import {
  findOpenCodeChildrenByParent,
  readOpenCodeChildSnapshot,
} from './opencode-db.ts'
import { dispatchWithinWindows } from './turn-stream.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BackgroundDispatch, BridgeTuning } from './types.ts'
import { clearFactStop, factDispatchesOf, registerFactStop } from './subagent-adapter.ts'
import { clipSubagentLabel } from './shape.ts'

export const OPENCODE_ADAPTER_ID = 'opencode'

const CREATION_CLAIM_EARLY_MS = 15_000
const CREATION_CLAIM_WINDOW_MS = 60_000

/** External capabilities needed by {@link OpenCodeSubagentPollService}. */
export interface OpenCodeSubagentPollWiring {
  dbPath(session: LiveSession): string | undefined
  tuning(): Required<BridgeTuning>
  silenceWindows(): { silenceMs: number; openToolCeilingMs: number }
}

/** Injected callbacks from the owning adapter / `SubagentService`. */
export interface OpenCodeSubagentPollDeps extends OpenCodeSubagentPollWiring {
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
  readonly dbPath?: string
  pollTimer?: ReturnType<typeof setInterval>
  finished: boolean
  stop: () => void
}

export class OpenCodeSubagentPollService {
  private readonly watches = new Map<string, SessionWatch>()

  constructor(private readonly deps: OpenCodeSubagentPollDeps) {}

  get armedCount(): number {
    return this.watches.size
  }

  /** Ensure a poll watch exists for one live OpenCode background dispatch (idempotent). */
  arm(session: LiveSession, dispatch: BackgroundDispatch): void {
    if (lifecycleOf(session) !== 'live') return
    if (dispatch.terminal !== undefined) return
    if (!this.watches.has(session.sessionId)) {
      const created: SessionWatch = {
        session,
        dbPath: this.deps.dbPath(session),
        finished: false,
        stop: () => { this.disarmWatch(created) },
      }
      const pollMs = Math.max(1, this.deps.tuning().agyLateOutputPollMs)
      const timer = setInterval(() => { this.tick(created) }, pollMs)
      timer.unref?.()
      created.pollTimer = timer
      this.watches.set(session.sessionId, created)
      registerFactStop(session, OPENCODE_ADAPTER_ID, created.stop)
    }
  }

  /** Stop this session's poll watch outright (teardown boundary). */
  disarm(session: LiveSession): void {
    const watch = this.watches.get(session.sessionId)
    if (watch !== undefined) this.disarmWatch(watch)
    else clearFactStop(session, OPENCODE_ADAPTER_ID)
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
    if (watch.dbPath !== undefined) {
      this.claimMissingChildIds(watch.dbPath, session, live)
      for (const dispatch of live) {
        if (dispatch.terminal !== undefined) continue
        const childId = dispatch.childConversationId
        if (childId === undefined) continue
        const snapshot = readOpenCodeChildSnapshot(watch.dbPath, childId)
        if (snapshot === undefined) continue

        let changed = false
        if (snapshot.lastActivityAt > dispatch.lastActivityAt) {
          dispatch.lastActivityAt = snapshot.lastActivityAt
          changed = true
        }
        if (snapshot.counts.updates > dispatch.counts.updates) {
          dispatch.counts.updates = snapshot.counts.updates
          changed = true
        }
        if (snapshot.counts.toolCalls > dispatch.counts.toolCalls) {
          dispatch.counts.toolCalls = snapshot.counts.toolCalls
          changed = true
        }
        if (snapshot.counts.textChars > dispatch.counts.textChars) {
          dispatch.counts.textChars = snapshot.counts.textChars
          changed = true
        }
        if (snapshot.counts.updates > 0) {
          dispatch.openWorkerToolCalls = snapshot.openToolCalls
        }
        if (snapshot.agent !== undefined && dispatch.subagentType === undefined) {
          dispatch.subagentType = snapshot.agent
        }
        if (!dispatch.catalogLabelIdentified && (snapshot.agent !== undefined || snapshot.title !== undefined)) {
          const line = snapshot.agent !== undefined && snapshot.title !== undefined
            ? `${snapshot.agent} · ${snapshot.title}`
            : (snapshot.title ?? snapshot.agent ?? dispatch.catalogLabel)
          dispatch.catalogLabel = clipSubagentLabel(line)
          dispatch.catalogLabelIdentified = true
          changed = true
        }
        if (snapshot.terminal !== undefined) {
          this.deps.terminalize(session, dispatch.toolCallId, snapshot.terminal, snapshot.error, snapshot.endedAt)
          continue
        }
        if (changed) this.deps.noteActivity(session, dispatch)
      }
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

  private claimMissingChildIds(dbPath: string, session: LiveSession, live: readonly BackgroundDispatch[]): void {
    const dispatches = factDispatchesOf(session, OPENCODE_ADAPTER_ID)
    if (dispatches === undefined) return
    const eligible = live
      .filter(dispatch => dispatch.childConversationId === undefined && dispatch.status === 'completed')
      .sort((a, b) => a.startedAt - b.startedAt)
    if (eligible.length === 0) return

    const claimed = new Set<string>()
    for (const d of dispatches.values()) {
      if (d.childConversationId !== undefined) claimed.add(d.childConversationId)
    }
    const candidates = findOpenCodeChildrenByParent(dbPath, session.acpSessionId)
      .filter(row => !claimed.has(row.childId))
    if (candidates.length === 0) return

    for (const dispatch of eligible) {
      const index = candidates.findIndex(row =>
        row.createdAt >= dispatch.startedAt - CREATION_CLAIM_EARLY_MS
        && row.createdAt <= dispatch.startedAt + CREATION_CLAIM_WINDOW_MS)
      if (index < 0) continue
      const match = candidates.splice(index, 1)[0]!
      dispatch.childConversationId = match.childId
      if (match.agent !== undefined && dispatch.subagentType === undefined) dispatch.subagentType = match.agent
      if (!dispatch.catalogLabelIdentified && (match.agent !== undefined || match.title !== undefined)) {
        const line = match.agent !== undefined && match.title !== undefined
          ? `${match.agent} · ${match.title}`
          : (match.title ?? match.agent ?? dispatch.catalogLabel)
        dispatch.catalogLabel = clipSubagentLabel(line)
        dispatch.catalogLabelIdentified = true
      }
      this.deps.noteActivity(session, dispatch)
    }
  }

  private liveDispatches(session: LiveSession): BackgroundDispatch[] {
    const dispatches = factDispatchesOf(session, OPENCODE_ADAPTER_ID)
    if (dispatches === undefined) return []
    return [...dispatches.values()].filter(dispatch => dispatch.terminal === undefined)
  }

  private reconcile(watch: SessionWatch): void {
    const live = this.liveDispatches(watch.session)
    if (live.length === 0) this.disarmWatch(watch)
  }

  private disarmWatch(watch: SessionWatch): void {
    if (watch.finished) return
    watch.finished = true
    if (watch.pollTimer !== undefined) clearInterval(watch.pollTimer)
    const key = watch.session.sessionId
    if (this.watches.get(key) === watch) this.watches.delete(key)
    clearFactStop(watch.session, OPENCODE_ADAPTER_ID, watch.stop)
  }
}
