/**
 * Observational subagent adapter for Pi (`pi-acp` + `pi-subagents`).
 *
 * `pi-acp` emits `subagent`, `subagent_resume`, and `subagent_wait` as plain
 * ACP tool calls with no subagent `_meta`. This adapter:
 * - tracks detached async `subagent` launches (`Async: <agent> [<runId>]`),
 * - tracks synchronous `subagent` runs directly to wire terminal state,
 * - reactivates (or creates, when the initial sync run had no wire id) a
 *   persisted `pi:<fromRunId>` row on `subagent_resume` with replay guards,
 * - treats `subagent_wait` completion lines as backup terminal evidence,
 * - delegates live status polling to `PiSubagentPollService` (`status.json` +
 *   `process-terminal.json`), and
 * - serves read-only child details from `run-0/session.jsonl`.
 *
 * Purely observational: never holds a turn or kills a process.
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { isPiCommand, type AcpAgentDef, type SubagentDetailResult, type SubagentRecord, type SubagentStatus } from '../protocol.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BackgroundDispatch } from './types.ts'
import {
  factDispatchesOf,
  hasPendingFactDispatches,
  terminalizeFactDispatches,
  type SubagentAdapterContext,
  type SubagentFactAdapter,
  type SubagentFactLabel,
} from './subagent-adapter.ts'
import { dispatchRecord, pruneSessionDispatches } from './dispatch-shape.ts'
import { clipSubagentLabel } from './shape.ts'
import {
  findPiAsyncRunDir,
  findPiChildSessionFile,
  parsePiSubagentAsyncLaunch,
  parsePiSubagentRawInput,
  parsePiSubagentResume,
  parsePiSubagentWait,
  parsePiToolName,
  PI_CHILD_PREFIX,
  piAgentDir,
  piUpdateText,
  readPiRunSnapshot,
  stripPiChildPrefix,
} from './pi-subagents-files.ts'
import { readPiChildDetail } from './pi-subagent-detail.ts'
import {
  PI_ADAPTER_ID,
  PiSubagentPollService,
  type PiDispatchMeta,
  type PiSubagentPollWiring,
} from './pi-subagent-poll.ts'

const MAX_REACTIVATION_IDS = 32
const ERROR_CLIP = 500

export interface PiSubagentTrackerHost {
  noteRecords(records: readonly SubagentRecord[], options: { announce: boolean; persist: boolean }): void
  reportCatalog(session: LiveSession, childId: string, label: string): boolean
  broadcastNotice(session: LiveSession, level: 'info' | 'error', text: string): void
  poll?(session: LiveSession, dispatch: BackgroundDispatch): void
  prunePoll?(session: LiveSession): void
  recordForChild?(dshSessionId: string, childConversationId: string): SubagentRecord | undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function formatPiLabel(agent?: string, label?: string, fallback = 'subagent'): string {
  if (agent !== undefined && label !== undefined && label !== agent) {
    return clipSubagentLabel(`${agent} · ${label}`)
  }
  return clipSubagentLabel(label ?? agent ?? fallback)
}

function clipError(text: string): string {
  return text.length > ERROR_CLIP ? `${text.slice(0, ERROR_CLIP)}…` : text
}

/** Label extractor for `pi-subagents` tool calls (implements `SubagentFactAdapter.label`). */
export function piDispatchLabel(raw: Record<string, unknown>): SubagentFactLabel | undefined {
  const tool = parsePiToolName(raw)
  if (tool !== 'subagent' && tool !== 'subagent_resume') return undefined
  const hints = parsePiSubagentRawInput(raw.rawInput)
  const identified = hints.agent !== undefined || hints.label !== undefined
  return {
    label: formatPiLabel(hints.agent, hints.label, tool),
    identified,
    ...(hints.agent === undefined ? {} : { type: hints.agent }),
  }
}

/** Derive `SubagentStatus` for one Pi dispatch row. */
export function piDispatchStatus(dispatch: BackgroundDispatch): SubagentStatus {
  if (dispatch.terminal !== undefined) return dispatch.terminal
  if (dispatch.childConversationId !== undefined || dispatch.status === 'in_progress') return 'running'
  return 'pending'
}

/** Rebuild a Pi dispatch row from its persisted record after a host restart. */
export function piDispatchFromRecord(record: SubagentRecord): BackgroundDispatch {
  const terminal = record.status === 'completed' || record.status === 'failed'
    || record.status === 'cancelled' || record.status === 'unknown'
    ? record.status
    : undefined
  return {
    toolCallId: record.toolCallId,
    status: terminal ?? record.status,
    completed: terminal !== undefined,
    detached: true,
    sawWorkerUpdate: false,
    catalogReported: true,
    catalogLabel: record.label,
    catalogLabelIdentified: record.label !== '' && record.label !== 'subagent' && record.label !== 'subagent_resume',
    startedAt: record.startedAt,
    lastActivityAt: record.lastActivityAt,
    ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
    ...(terminal === undefined ? {} : { terminal }),
    ...(record.error === undefined ? {} : { error: record.error }),
    ...(record.type === undefined ? {} : { subagentType: record.type }),
    ...(record.childConversationId === undefined ? {} : { childConversationId: record.childConversationId }),
    ...(record.reactivatedAt === undefined ? {} : { reactivatedAt: record.reactivatedAt }),
    ...(record.reactivationCallIds === undefined
      ? {}
      : { reactivationCallIds: new Set(record.reactivationCallIds) }),
    counts: { ...record.counts },
    reportedStatus: record.status,
  }
}

function recordReactivationId(dispatch: BackgroundDispatch, callId: string): void {
  dispatch.reactivationCallIds ??= new Set()
  dispatch.reactivationCallIds.add(callId)
  if (dispatch.reactivationCallIds.size > MAX_REACTIVATION_IDS) {
    const oldest = dispatch.reactivationCallIds.values().next().value
    if (oldest !== undefined) dispatch.reactivationCallIds.delete(oldest)
  }
}

export class PiSubagentTracker {
  private readonly metaBySession = new Map<string, Map<string, PiDispatchMeta>>()
  private readonly pendingToolKind = new Map<string, Map<string, 'subagent' | 'subagent_resume' | 'subagent_wait'>>()

  constructor(private readonly host: PiSubagentTrackerHost) {}

  metaOf(session: LiveSession, toolCallId: string): PiDispatchMeta | undefined {
    return this.metaBySession.get(session.sessionId)?.get(toolCallId)
  }

  /** Drop per-session runtime tables on disarm/teardown so closed sessions do not leak. */
  forget(session: LiveSession): void {
    this.metaBySession.delete(session.sessionId)
    this.pendingToolKind.delete(session.sessionId)
  }

  private pruneMeta(session: LiveSession, dispatches: ReadonlyMap<string, BackgroundDispatch>): void {
    const metaMap = this.metaBySession.get(session.sessionId)
    if (metaMap === undefined) return
    for (const id of metaMap.keys()) {
      if (!dispatches.has(id)) metaMap.delete(id)
    }
    if (metaMap.size === 0) this.metaBySession.delete(session.sessionId)
  }

  /** Find any known session file for a persisted `pi:<runId>` across active sessions. */
  sessionFileOf(sessions: readonly LiveSession[], childConversationId: string): string | undefined {
    const runId = stripPiChildPrefix(childConversationId)
    if (runId === undefined) return undefined
    for (const session of sessions) {
      const dispatches = factDispatchesOf(session, PI_ADAPTER_ID)
      const metaMap = this.metaBySession.get(session.sessionId)
      if (dispatches !== undefined && metaMap !== undefined) {
        for (const dispatch of dispatches.values()) {
          if (dispatch.childConversationId !== childConversationId) continue
          const meta = metaMap.get(dispatch.toolCallId)
          if (meta?.sessionFile !== undefined) return meta.sessionFile
          if (meta !== undefined) {
            const runDir = findPiAsyncRunDir(meta.activeRunId, { explicitDir: meta.asyncDir })
            const snap = runDir === undefined ? undefined : readPiRunSnapshot(runDir)
            if (snap?.sessionFile !== undefined) {
              meta.sessionFile = snap.sessionFile
              return snap.sessionFile
            }
          }
        }
      }
    }
    const directDir = findPiAsyncRunDir(runId)
    const directSnap = directDir === undefined ? undefined : readPiRunSnapshot(directDir)
    return directSnap?.sessionFile
  }

  private setMeta(session: LiveSession, toolCallId: string, meta: PiDispatchMeta): void {
    let map = this.metaBySession.get(session.sessionId)
    if (map === undefined) {
      map = new Map()
      this.metaBySession.set(session.sessionId, map)
    }
    map.set(toolCallId, meta)
  }

  private noteToolKind(
    session: LiveSession,
    toolCallId: string,
    kind: 'subagent' | 'subagent_resume' | 'subagent_wait',
  ): void {
    let map = this.pendingToolKind.get(session.sessionId)
    if (map === undefined) {
      map = new Map()
      this.pendingToolKind.set(session.sessionId, map)
    }
    map.set(toolCallId, kind)
    if (map.size > 256) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
  }

  track(session: LiveSession, update: SessionUpdate): void {
    if (session.loadingHistory === true) return
    const raw = asRecord(update)
    if (raw === undefined) return
    const kind = raw.sessionUpdate
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return
    const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId : ''
    if (toolCallId === '') return

    const namedTool = parsePiToolName(raw)
    if (namedTool !== undefined) this.noteToolKind(session, toolCallId, namedTool)
    const tool = namedTool ?? this.pendingToolKind.get(session.sessionId)?.get(toolCallId)
    if (tool === undefined) return

    const now = Date.now()
    if (tool === 'subagent_wait') {
      this.handleWait(session, raw)
      return
    }
    if (tool === 'subagent_resume') {
      this.handleResume(session, raw, toolCallId, now)
      return
    }
    this.handleSubagent(session, raw, toolCallId, kind, now)
  }

  private handleWait(session: LiveSession, raw: Record<string, unknown>): void {
    const status = typeof raw.status === 'string' ? raw.status : ''
    if (status !== 'completed' && status !== 'failed') return
    const text = piUpdateText(raw)
    if (text === '') return
    const parsed = parsePiSubagentWait(text)
    if (parsed === undefined || parsed.terminal === undefined) return

    const dispatches = factDispatchesOf(session, PI_ADAPTER_ID)
    if (dispatches === undefined) return
    const metaMap = this.metaBySession.get(session.sessionId)
    for (const dispatch of dispatches.values()) {
      if (dispatch.terminal !== undefined) continue
      const meta = metaMap?.get(dispatch.toolCallId)
      // When metadata tracks an active resumed run id, match only that id so a
      // stale `subagent_wait` for `fromRunId` cannot close the new resumed run.
      const matches = meta !== undefined
        ? meta.activeRunId === parsed.runId
        : dispatch.childConversationId === `${PI_CHILD_PREFIX}${parsed.runId}`
      if (!matches) continue
      let error: string | undefined
      let endedAt: number | undefined
      if (meta !== undefined) {
        const runDir = findPiAsyncRunDir(meta.activeRunId, { explicitDir: meta.asyncDir })
        const snap = runDir === undefined ? undefined : readPiRunSnapshot(runDir)
        if (snap !== undefined) {
          error = snap.error
          endedAt = snap.endedAt
        }
      }
      if (parsed.terminal === 'failed' && error === undefined) error = parsed.outcome
      this.terminalizeOne(session, dispatch.toolCallId, parsed.terminal, error, endedAt)
      this.host.prunePoll?.(session)
      return
    }
  }

  private handleResume(
    session: LiveSession,
    raw: Record<string, unknown>,
    toolCallId: string,
    now: number,
  ): void {
    const status = typeof raw.status === 'string' ? raw.status : ''
    if (status !== 'completed') return
    const text = piUpdateText(raw)
    const info = parsePiSubagentResume(text)
    if (info === undefined) return

    const dispatches = factDispatchesOf(session, PI_ADAPTER_ID, true)!
    const canonicalChildId = `${PI_CHILD_PREFIX}${info.fromRunId}`

    let existing: BackgroundDispatch | undefined
    for (const dispatch of dispatches.values()) {
      if (dispatch.childConversationId === canonicalChildId) {
        existing = dispatch
        break
      }
    }
    if (existing === undefined && session.dshSessionId !== undefined) {
      const record = this.host.recordForChild?.(session.dshSessionId, canonicalChildId)
      if (record !== undefined) {
        existing = piDispatchFromRecord(record)
        dispatches.set(existing.toolCallId, existing)
        pruneSessionDispatches(dispatches)
        this.pruneMeta(session, dispatches)
      }
    }

    const meta: PiDispatchMeta = {
      activeRunId: info.runId,
      ...(info.asyncDir === undefined ? {} : { asyncDir: info.asyncDir }),
      ...(info.sessionFile === undefined ? {} : { sessionFile: info.sessionFile }),
    }

    if (existing !== undefined) {
      if (existing.reactivationCallIds?.has(toolCallId)) return
      recordReactivationId(existing, toolCallId)
      delete existing.terminal
      delete existing.endedAt
      delete existing.error
      existing.completed = false
      existing.status = 'running'
      existing.detached = true
      existing.reactivatedAt = Math.max(now, (existing.reactivatedAt ?? 0) + 1)
      existing.lastActivityAt = now
      if (info.agent !== undefined && existing.subagentType === undefined) {
        existing.subagentType = info.agent
      }
      if (!existing.catalogLabelIdentified && info.agent !== undefined) {
        existing.catalogLabel = formatPiLabel(info.agent)
        existing.catalogLabelIdentified = true
      }
      this.setMeta(session, existing.toolCallId, meta)
      this.reportCatalog(session, existing)
      this.sync(session, existing)
      this.host.poll?.(session, existing)
      return
    }

    const label = formatPiLabel(info.agent, undefined, 'subagent')
    const dispatch: BackgroundDispatch = {
      toolCallId,
      status: 'running',
      completed: false,
      detached: true,
      sawWorkerUpdate: false,
      catalogReported: false,
      catalogLabel: label,
      catalogLabelIdentified: info.agent !== undefined,
      subagentType: info.agent,
      childConversationId: canonicalChildId,
      startedAt: now,
      lastActivityAt: now,
      counts: { updates: 0, toolCalls: 0, textChars: 0 },
    }
    recordReactivationId(dispatch, toolCallId)
    dispatches.set(toolCallId, dispatch)
    pruneSessionDispatches(dispatches)
    this.pruneMeta(session, dispatches)
    this.setMeta(session, toolCallId, meta)
    session.turnController?.noteTurnDispatch(toolCallId)
    this.reportCatalog(session, dispatch)
    this.sync(session, dispatch)
    this.host.poll?.(session, dispatch)
  }

  private handleSubagent(
    session: LiveSession,
    raw: Record<string, unknown>,
    toolCallId: string,
    kind: 'tool_call' | 'tool_call_update',
    now: number,
  ): void {
    const dispatches = factDispatchesOf(session, PI_ADAPTER_ID, true)!
    const existing = dispatches.get(toolCallId)
    const status = typeof raw.status === 'string' ? raw.status : ''
    const hints = parsePiSubagentRawInput(raw.rawInput)

    if (existing !== undefined) {
      if (existing.terminal !== undefined) return
      existing.lastActivityAt = now
      if (hints.agent !== undefined && existing.subagentType === undefined) existing.subagentType = hints.agent
      if (!existing.catalogLabelIdentified && (hints.agent !== undefined || hints.label !== undefined)) {
        existing.catalogLabel = formatPiLabel(hints.agent, hints.label, existing.catalogLabel)
        existing.catalogLabelIdentified = true
      }

      const text = piUpdateText(raw)
      if (status === 'failed') {
        this.terminalizeOne(session, toolCallId, 'failed', text === '' ? undefined : text, now)
        this.host.prunePoll?.(session)
        return
      }
      const launch = text === '' ? undefined : parsePiSubagentAsyncLaunch(text)
      if (launch !== undefined) {
        existing.detached = true
        existing.childConversationId = `${PI_CHILD_PREFIX}${launch.runId}`
        existing.status = 'running'
        if (existing.subagentType === undefined) existing.subagentType = launch.agent
        if (!existing.catalogLabelIdentified) {
          existing.catalogLabel = formatPiLabel(launch.agent, hints.label, launch.agent)
          existing.catalogLabelIdentified = true
        }
        const asyncDir = findPiAsyncRunDir(launch.runId)
        this.setMeta(session, toolCallId, {
          activeRunId: launch.runId,
          ...(asyncDir === undefined ? {} : { asyncDir }),
        })
        this.reportCatalog(session, existing)
        this.sync(session, existing)
        this.host.poll?.(session, existing)
        return
      }

      if (status === 'completed') {
        if (existing.childConversationId !== undefined) {
          this.sync(session, existing)
          this.host.poll?.(session, existing)
          return
        }
        this.terminalizeOne(session, toolCallId, 'completed', undefined, now)
        return
      }

      if (status !== '') existing.status = status
      this.sync(session, existing)
      return
    }

    if (kind !== 'tool_call' && status !== 'completed' && status !== 'failed') return

    const text = piUpdateText(raw)
    if (status === 'failed') {
      const dispatch: BackgroundDispatch = {
        toolCallId,
        status: 'failed',
        completed: true,
        detached: false,
        sawWorkerUpdate: false,
        catalogReported: false,
        catalogLabel: formatPiLabel(hints.agent, hints.label, 'subagent'),
        catalogLabelIdentified: hints.agent !== undefined || hints.label !== undefined,
        ...(hints.agent === undefined ? {} : { subagentType: hints.agent }),
        startedAt: now,
        lastActivityAt: now,
        counts: { updates: 0, toolCalls: 0, textChars: 0 },
      }
      dispatches.set(toolCallId, dispatch)
      pruneSessionDispatches(dispatches)
      this.pruneMeta(session, dispatches)
      session.turnController?.noteTurnDispatch(toolCallId)
      this.terminalizeOne(session, toolCallId, 'failed', text === '' ? undefined : text, now)
      return
    }
    const launch = text === '' ? undefined : parsePiSubagentAsyncLaunch(text)
    const agent = launch?.agent ?? hints.agent
    const label = formatPiLabel(agent, hints.label, 'subagent')
    const dispatch: BackgroundDispatch = {
      toolCallId,
      status: launch !== undefined ? 'running' : (status === '' ? 'pending' : status),
      completed: false,
      detached: launch !== undefined,
      sawWorkerUpdate: false,
      catalogReported: false,
      catalogLabel: label,
      catalogLabelIdentified: agent !== undefined || hints.label !== undefined,
      ...(agent === undefined ? {} : { subagentType: agent }),
      ...(launch === undefined ? {} : { childConversationId: `${PI_CHILD_PREFIX}${launch.runId}` }),
      startedAt: now,
      lastActivityAt: now,
      counts: { updates: 0, toolCalls: 0, textChars: 0 },
    }
    dispatches.set(toolCallId, dispatch)
    pruneSessionDispatches(dispatches)
    this.pruneMeta(session, dispatches)
    session.turnController?.noteTurnDispatch(toolCallId)

    if (launch !== undefined) {
      const asyncDir = findPiAsyncRunDir(launch.runId)
      this.setMeta(session, toolCallId, {
        activeRunId: launch.runId,
        ...(asyncDir === undefined ? {} : { asyncDir }),
      })
      this.reportCatalog(session, dispatch)
      this.sync(session, dispatch)
      this.host.poll?.(session, dispatch)
      return
    }

    if (status === 'completed' || status === 'failed') {
      const error = status === 'failed' && text !== '' ? text : undefined
      this.terminalizeOne(session, toolCallId, status === 'failed' ? 'failed' : 'completed', error, now)
      return
    }

    this.sync(session, dispatch)
  }

  terminalizeOne(
    session: LiveSession,
    toolCallId: string,
    status: 'completed' | 'failed' | 'cancelled' | 'unknown',
    error?: string,
    endedAt?: number,
  ): void {
    const dispatches = factDispatchesOf(session, PI_ADAPTER_ID)
    const dispatch = dispatches?.get(toolCallId)
    if (dispatch === undefined || dispatch.terminal !== undefined) return
    const now = endedAt ?? Date.now()
    dispatch.terminal = status
    dispatch.completed = true
    dispatch.status = status
    dispatch.endedAt = now
    if (now > dispatch.lastActivityAt) dispatch.lastActivityAt = now
    if (error !== undefined && error !== '') dispatch.error = error
    dispatch.openWorkerToolCalls?.clear()
    this.reportCatalog(session, dispatch)
    this.sync(session, dispatch)
    if (status === 'failed') {
      const reason = error !== undefined && error !== '' ? clipError(error) : 'no reason given'
      this.host.broadcastNotice(session, 'error', `acp: background worker "${dispatch.catalogLabel}" failed: ${reason}`)
    }
  }

  terminalize(
    session: LiveSession,
    status: 'completed' | 'failed' | 'cancelled' | 'unknown',
    onlyIds?: ReadonlySet<string>,
  ): SubagentRecord[] {
    const dispatches = factDispatchesOf(session, PI_ADAPTER_ID)
    if (dispatches === undefined) return []
    const records = terminalizeFactDispatches(dispatches, session.dshSessionId, status, onlyIds)
    if (onlyIds === undefined) this.forget(session)
    return records
  }

  noteActivity(session: LiveSession, dispatch: BackgroundDispatch): void {
    this.reportCatalog(session, dispatch)
    this.sync(session, dispatch)
  }

  private reportCatalog(session: LiveSession, dispatch: BackgroundDispatch): void {
    if (dispatch.catalogReported || session.dshSessionId === undefined) return
    if (!dispatch.catalogLabelIdentified && dispatch.childConversationId === undefined && dispatch.terminal === undefined) {
      return
    }
    const ok = this.host.reportCatalog(session, `acp:${dispatch.toolCallId}`, dispatch.catalogLabel)
    if (ok) dispatch.catalogReported = true
  }

  private sync(session: LiveSession, dispatch: BackgroundDispatch): void {
    const dshSessionId = session.dshSessionId
    if (dshSessionId === undefined) return
    const status = piDispatchStatus(dispatch)
    const transition = dispatch.reportedStatus !== status
    dispatch.reportedStatus = status
    const record: SubagentRecord = { ...dispatchRecord(dispatch, dshSessionId), status }
    this.host.noteRecords([record], { announce: transition, persist: transition })
  }
}

export interface PiSubagentAdapterOptions {
  isAgent?(def: AcpAgentDef): boolean
  poll?: PiSubagentPollWiring
  ctx: SubagentAdapterContext
}

/** Build the Pi (`pi-acp` + `pi-subagents`) observational adapter. */
export function createPiSubagentAdapter(options: PiSubagentAdapterOptions): SubagentFactAdapter {
  let poll: PiSubagentPollService | undefined
  const tracker = new PiSubagentTracker({
    noteRecords: (records, opts) => { options.ctx.noteRecords(records, opts) },
    reportCatalog: (session, childId, label) => options.ctx.reportCatalog(session, childId, label),
    broadcastNotice: (session, level, text) => { options.ctx.broadcastNotice(session, level, text) },
    ...(options.ctx.recordForChild === undefined ? {} : { recordForChild: options.ctx.recordForChild }),
    poll: (session, dispatch) => { poll?.arm(session, dispatch) },
    prunePoll: session => { poll?.prune(session) },
  })
  if (options.poll !== undefined) {
    poll = new PiSubagentPollService({
      ...options.poll,
      metaOf: (session, toolCallId) => tracker.metaOf(session, toolCallId),
      terminalize: (session, toolCallId, status, error, endedAt) => {
        tracker.terminalizeOne(session, toolCallId, status, error, endedAt)
        poll?.prune(session)
      },
      noteActivity: (session, dispatch) => { tracker.noteActivity(session, dispatch) },
    })
  }
  const matches = options.isAgent ?? isPiCommand
  return {
    id: PI_ADAPTER_ID,
    matchesAgent: matches,
    label: piDispatchLabel,
    recognize: (session, update) => { tracker.track(session, update) },
    observe: (session, dispatch) => { poll?.arm(session, dispatch) },
    activeWork: (session, silenceMs, openToolCeilingMs, now, withinWindows) =>
      hasPendingFactDispatches(session, PI_ADAPTER_ID, silenceMs, openToolCeilingMs, now, withinWindows),
    detail: (sessions, record) => {
      const childConversationId = record?.childConversationId
      if (childConversationId === undefined) return undefined
      const runId = stripPiChildPrefix(childConversationId)
      if (runId === undefined) return undefined
      let sessionFile = tracker.sessionFileOf(sessions, childConversationId)
      if (sessionFile === undefined) {
        for (const session of sessions) {
          const agentDir = options.poll?.agentDir(session) ?? piAgentDir()
          sessionFile = findPiChildSessionFile(agentDir, session.acpSessionId, runId)
          if (sessionFile !== undefined) break
        }
      }
      return readPiChildDetail(sessionFile)
    },
    terminalize: (session, status, onlyIds) => tracker.terminalize(session, status, onlyIds),
    prune: session => { poll?.prune(session) },
    disarm: session => {
      poll?.disarm(session)
      tracker.forget(session)
    },
    ...(poll === undefined ? {} : { armedCount: () => poll.armedCount }),
  }
}
