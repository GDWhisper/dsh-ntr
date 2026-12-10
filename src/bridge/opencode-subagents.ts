/**
 * OpenCode internal subagent recognition and lifecycle tracking
 * (`subagent` / `task` tools on `opencode acp`).
 *
 * OpenCode 2.4.5's `subagent` tool completes immediately on the ACP wire with
 * `"The subagent is working in the background (sessionID: ses_...)"` and
 * streams child tool calls into the parent session using prefixed IDs
 * (`ses_<id>:<innerCallId>`). If the child continues past `end_turn`, only
 * OpenCode's local SQLite DB (`opencode.db`) observes completion / failure.
 *
 * Implements the five-verb {@link SubagentFactAdapter} contract without
 * touching CodeBuddy's turn-coupled hold or ambient drain semantics.
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { updateContentToText } from '../impl.ts'
import type { AcpAgentDef, SubagentDetailResult, SubagentRecord, SubagentStatus } from '../protocol.ts'
import { isOpenCodeCommand } from '../protocol.ts'
import { dispatchRecord, pruneSessionDispatches } from './dispatch-shape.ts'
import { openCodeDbPath, readOpenCodeChildDetail } from './opencode-db.ts'
import {
  OPENCODE_ADAPTER_ID,
  OpenCodeSubagentPollService,
  type OpenCodeSubagentPollWiring,
} from './opencode-subagent-poll.ts'
import { clipSubagentLabel, nonEmptyStringOf, rawInputObjectOf } from './shape.ts'
import {
  factDispatchesOf,
  hasPendingFactDispatches,
  terminalizeFactDispatches,
  type SubagentAdapterContext,
  type SubagentFactAdapter,
  type SubagentFactLabel,
} from './subagent-adapter.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BackgroundDispatch } from './types.ts'

const SES_PREFIX_PATTERN = /^(ses_[A-Za-z0-9_-]+):(.+)$/
const SES_ID_TEXT_PATTERN = /(?:sessionID|sessionId|task_id)\s*:\s*(ses_[A-Za-z0-9_-]+)/
const SES_ID_EXACT_PATTERN = /^ses_[A-Za-z0-9_-]+$/
const SHELL_ID_TEXT_PATTERN = /Command moved to the background\s*\(shell ID:\s*(sh_[A-Za-z0-9_-]+)\)/i
const SHELL_ID_EXACT_PATTERN = /^sh_[A-Za-z0-9_-]+$/
const BACKGROUND_LAUNCH_HINT = /working in the background/i

function rawToolNameOf(update: Record<string, unknown>): string | undefined {
  const direct = nonEmptyStringOf(update.name)
  if (direct !== undefined) return direct
  const meta = update._meta
  if (meta !== null && typeof meta === 'object' && !Array.isArray(meta)) {
    for (const [key, value] of Object.entries(meta as Record<string, unknown>)) {
      if (key.endsWith('toolName') && typeof value === 'string' && value !== '') return value
    }
  }
  return undefined
}

function isOpenCodeSubagentDispatchFrame(update: Record<string, unknown>): 'subagent' | 'task' | undefined {
  const rawName = (rawToolNameOf(update) ?? nonEmptyStringOf(update.title) ?? '').trim().toLowerCase()
  if (rawName === 'subagent') return 'subagent'
  if (rawName === 'task') return 'task'
  const input = rawInputObjectOf(update)
  if (input !== undefined && nonEmptyStringOf(input.subagent_type) !== undefined && nonEmptyStringOf(input.prompt) !== undefined) {
    return 'task'
  }
  return undefined
}

/** Extract `ses_...` from OpenCode tool output / metadata / text. */
export function parseOpenCodeSessionId(raw: Record<string, unknown>): string | undefined {
  for (const container of [raw.rawOutput, raw.metadata, raw._meta]) {
    if (container !== null && typeof container === 'object' && !Array.isArray(container)) {
      const obj = container as Record<string, unknown>
      for (const key of ['sessionID', 'sessionId', 'task_id']) {
        const val = nonEmptyStringOf(obj[key])
        if (val !== undefined && SES_ID_EXACT_PATTERN.test(val)) return val
      }
    }
  }
  const texts: string[] = []
  if (raw.content !== undefined) {
    const contentText = typeof raw.content === 'string' ? raw.content : updateContentToText(raw.content)
    if (contentText !== '') texts.push(contentText)
  }
  if (typeof raw.rawOutput === 'string' && raw.rawOutput !== '') texts.push(raw.rawOutput)
  for (const text of texts) {
    const m = SES_ID_TEXT_PATTERN.exec(text)
    if (m?.[1] !== undefined) return m[1]
  }
  return undefined
}

function hasBackgroundLaunchText(raw: Record<string, unknown>): boolean {
  if (raw.content !== undefined) {
    const text = typeof raw.content === 'string' ? raw.content : updateContentToText(raw.content)
    if (BACKGROUND_LAUNCH_HINT.test(text)) return true
  }
  return typeof raw.rawOutput === 'string' && BACKGROUND_LAUNCH_HINT.test(raw.rawOutput)
}

/** Extract `sh_...` when an OpenCode `shell` tool call moves into the background. */
export function parseOpenCodeShellId(raw: Record<string, unknown>): string | undefined {
  const rawOut = raw.rawOutput
  const nestedMeta = rawOut !== null && typeof rawOut === 'object' && !Array.isArray(rawOut)
    ? (rawOut as Record<string, unknown>).metadata
    : undefined
  for (const container of [rawOut, nestedMeta, raw.metadata, raw._meta]) {
    if (container !== null && typeof container === 'object' && !Array.isArray(container)) {
      const obj = container as Record<string, unknown>
      for (const key of ['shellID', 'shellId']) {
        const val = nonEmptyStringOf(obj[key])
        if (val !== undefined && SHELL_ID_EXACT_PATTERN.test(val)) return val
      }
    }
  }
  const texts: string[] = []
  if (raw.content !== undefined) {
    const contentText = typeof raw.content === 'string' ? raw.content : updateContentToText(raw.content)
    if (contentText !== '') texts.push(contentText)
  }
  if (typeof raw.rawOutput === 'string' && raw.rawOutput !== '') texts.push(raw.rawOutput)
  for (const text of texts) {
    const m = SHELL_ID_TEXT_PATTERN.exec(text)
    if (m?.[1] !== undefined) return m[1]
  }
  return undefined
}

/** Label + identity extraction for an OpenCode `subagent` / `task` frame. */
export function openCodeDispatchLabel(
  update: Record<string, unknown>,
  fallbackKind?: 'subagent' | 'task',
): SubagentFactLabel | undefined {
  const kind = isOpenCodeSubagentDispatchFrame(update) ?? fallbackKind
  if (kind === undefined) return undefined
  const input = rawInputObjectOf(update) ?? {}
  const type = nonEmptyStringOf(input.agent)
    ?? nonEmptyStringOf(input.subagent_type)
    ?? nonEmptyStringOf(input.subagentType)
  const detail = nonEmptyStringOf(input.description)
    ?? nonEmptyStringOf(input.name)
    ?? nonEmptyStringOf(input.prompt)
  const title = nonEmptyStringOf(update.title)
  const usableTitle = title !== undefined && title.toLowerCase() !== kind ? title : undefined
  const head = type ?? kind
  const body = detail ?? usableTitle
  const line = body === undefined || body === head ? head : `${head} · ${body}`
  return {
    label: clipSubagentLabel(line),
    identified: type !== undefined || detail !== undefined || usableTitle !== undefined,
    ...(type === undefined ? {} : { type }),
  }
}

export function openCodeDispatchStatus(dispatch: BackgroundDispatch): SubagentStatus {
  if (dispatch.terminal !== undefined) return dispatch.terminal
  if (dispatch.childConversationId !== undefined || dispatch.status === 'in_progress') return 'running'
  return 'pending'
}

export interface OpenCodeSubagentHost {
  noteRecords(records: readonly SubagentRecord[], options: { announce: boolean; persist: boolean }): void
  reportCatalog(session: LiveSession, childId: string, label: string): boolean
  poll?(session: LiveSession, dispatch: BackgroundDispatch): void
}

export class OpenCodeSubagentTracker {
  constructor(private readonly host: OpenCodeSubagentHost) {}

  track(session: LiveSession, update: SessionUpdate): void {
    if (session.loadingHistory === true) return
    const raw = update as Record<string, unknown>
    const kind = String(raw.sessionUpdate ?? '')
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return
    const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId.trim() : ''
    if (toolCallId === '') return

    const now = Date.now()
    const dispatches = factDispatchesOf(session, OPENCODE_ADAPTER_ID, true)!

    // Child tool calls emitted into the parent ACP stream carry `<ses_id>:<callId>`.
    // Route them before background-shell detection so a child's shell call updates
    // child metrics without polluting the parent's `backgroundShells`.
    const childPrefix = SES_PREFIX_PATTERN.exec(toolCallId)
    if (childPrefix?.[1] !== undefined && childPrefix[2] !== undefined) {
      const childSessionId = childPrefix[1]
      const innerCallId = childPrefix[2]
      for (const dispatch of dispatches.values()) {
        if (dispatch.childConversationId !== childSessionId) continue
        dispatch.lastActivityAt = now
        dispatch.counts.updates += 1
        if (dispatch.terminal !== undefined) return
        if (kind === 'tool_call') dispatch.counts.toolCalls += 1
        const status = typeof raw.status === 'string' ? raw.status : ''
        const openTools = dispatch.openWorkerToolCalls ??= new Map<string, number>()
        if (status === 'completed' || status === 'failed' || status === 'error' || status === 'cancelled') openTools.delete(innerCallId)
        else if (status === 'pending' || status === 'in_progress' || kind === 'tool_call') {
          openTools.set(innerCallId, openTools.get(innerCallId) ?? now)
        }
        this.sync(session, dispatch)
        return
      }
      return
    }

    const shellId = parseOpenCodeShellId(raw)
    if (shellId !== undefined) {
      const shells = session.backgroundShells ??= new Map<string, number>()
      if (!shells.has(shellId)) shells.set(shellId, now)
      return
    }

    const known = dispatches.get(toolCallId)
    if (known !== undefined) {
      known.lastActivityAt = now
      known.counts.updates += 1
      if (known.terminal !== undefined) return
      const status = typeof raw.status === 'string' ? raw.status : ''
      if (status !== '') known.status = status
      if (known.childConversationId === undefined) {
        const childId = parseOpenCodeSessionId(raw)
        if (childId !== undefined) known.childConversationId = childId
      }
      this.refreshLabel(known, raw)
      const isBackgroundLaunch = known.childConversationId !== undefined || hasBackgroundLaunchText(raw)
      if ((status === 'completed' || status === 'failed') && (!isBackgroundLaunch || status === 'failed')) {
        known.completed = true
        known.terminal = status === 'failed' ? 'failed' : 'completed'
        known.endedAt = now
        if (status === 'failed') known.error = raw.content ?? raw.rawOutput
      }
      this.reportCatalog(session, known)
      this.sync(session, known)
      if (known.terminal === undefined) this.host.poll?.(session, known)
      return
    }

    if (kind !== 'tool_call') return
    const fact = openCodeDispatchLabel(raw)
    if (fact === undefined) return
    const status = typeof raw.status === 'string' ? raw.status : ''
    const childId = parseOpenCodeSessionId(raw)
    const isBackgroundLaunch = childId !== undefined || hasBackgroundLaunchText(raw)
    const terminalImmediate = (status === 'completed' || status === 'failed') && (!isBackgroundLaunch || status === 'failed')
    const dispatch: BackgroundDispatch = {
      toolCallId,
      status,
      completed: terminalImmediate,
      detached: true,
      sawWorkerUpdate: false,
      catalogLabel: fact.label,
      catalogLabelIdentified: fact.identified,
      catalogReported: false,
      startedAt: now,
      lastActivityAt: now,
      ...(childId === undefined ? {} : { childConversationId: childId }),
      ...(terminalImmediate
        ? {
            terminal: status === 'failed' ? 'failed' as const : 'completed' as const,
            endedAt: now,
            ...(status === 'failed' ? { error: raw.content ?? raw.rawOutput } : {}),
          }
        : {}),
      ...(fact.type === undefined ? {} : { subagentType: fact.type }),
      counts: { updates: 1, toolCalls: 0, textChars: 0 },
    }
    dispatches.set(toolCallId, dispatch)
    pruneSessionDispatches(dispatches)
    session.turnController?.noteTurnDispatch(toolCallId)
    this.sync(session, dispatch)
    this.reportCatalog(session, dispatch)
    if (dispatch.terminal === undefined) this.host.poll?.(session, dispatch)
  }

  refresh(session: LiveSession, dispatch: BackgroundDispatch): void {
    this.reportCatalog(session, dispatch)
    this.sync(session, dispatch)
  }

  terminalize(
    session: LiveSession,
    status: 'completed' | 'failed' | 'cancelled' | 'unknown',
    onlyIds?: ReadonlySet<string>,
  ): SubagentRecord[] {
    return terminalizeFactDispatches(factDispatchesOf(session, OPENCODE_ADAPTER_ID), session.dshSessionId, status, onlyIds)
  }

  private refreshLabel(dispatch: BackgroundDispatch, raw: Record<string, unknown>): void {
    if (dispatch.catalogReported) return
    const fallbackKind = dispatch.catalogLabel === 'task' ? 'task' : 'subagent'
    const fact = openCodeDispatchLabel(raw, fallbackKind)
    if (fact === undefined) return
    if (!fact.identified && dispatch.catalogLabelIdentified) return
    dispatch.catalogLabel = fact.label
    dispatch.catalogLabelIdentified = fact.identified
    if (dispatch.subagentType === undefined && fact.type !== undefined) {
      dispatch.subagentType = fact.type
    }
  }

  private reportCatalog(session: LiveSession, dispatch: BackgroundDispatch): void {
    if (dispatch.catalogReported) return
    if (!dispatch.catalogLabelIdentified && dispatch.terminal === undefined && dispatch.childConversationId === undefined) return
    if (this.host.reportCatalog(session, `acp:${dispatch.toolCallId}`, dispatch.catalogLabel)) {
      dispatch.catalogReported = true
    }
  }

  private sync(session: LiveSession, dispatch: BackgroundDispatch): void {
    const dshSessionId = session.dshSessionId
    if (dshSessionId === undefined) return
    const status = openCodeDispatchStatus(dispatch)
    const transition = dispatch.reportedStatus !== status
    if (transition) dispatch.reportedStatus = status
    this.host.noteRecords(
      [{ ...dispatchRecord(dispatch, dshSessionId), status }],
      { announce: transition, persist: transition },
    )
  }
}

export interface OpenCodeSubagentAdapterOptions {
  /** Override whether a definition launches OpenCode (test seam; defaults to `isOpenCodeCommand`). */
  isAgent?(def: AcpAgentDef): boolean
  /** Resolve OpenCode's DB path for a session (test seam; defaults to `openCodeDbPath(def)`). */
  dbPath?(session: LiveSession): string | undefined
  /** Optional DB poll wiring; omitted when no poll is wired. */
  poll?: OpenCodeSubagentPollWiring
  /** Shared host capabilities handed by `SubagentService`. */
  ctx: SubagentAdapterContext
}

/**
 * Construct the OpenCode observational subagent adapter implementing the
 * five-verb {@link SubagentFactAdapter} contract.
 */
export function createOpenCodeSubagentAdapter(options: OpenCodeSubagentAdapterOptions): SubagentFactAdapter {
  let poll: OpenCodeSubagentPollService | undefined
  const tracker = new OpenCodeSubagentTracker({
    noteRecords: (records, opts) => { options.ctx.noteRecords(records, opts) },
    reportCatalog: (session, childId, label) => options.ctx.reportCatalog(session, childId, label),
    ...(options.poll === undefined ? {} : { poll: (session, dispatch) => { poll?.arm(session, dispatch) } }),
  })
  if (options.poll !== undefined) {
    poll = new OpenCodeSubagentPollService({
      ...options.poll,
      terminalize: (session, toolCallId, status, error, endedAt) => {
        const dispatch = factDispatchesOf(session, OPENCODE_ADAPTER_ID)?.get(toolCallId)
        if (status === 'failed' && error !== undefined && dispatch !== undefined) dispatch.error = error
        const records = tracker.terminalize(session, status, new Set([toolCallId]))
        if (records.length > 0) {
          if (endedAt !== undefined && dispatch !== undefined) {
            dispatch.endedAt = endedAt
            records[0]!.endedAt = endedAt
          }
          options.ctx.noteRecords(records, { announce: true, persist: true })
          if (status === 'failed') {
            const label = records[0]?.label ?? toolCallId
            const reason = error === undefined ? 'unknown error' : error.length > 500 ? `${error.slice(0, 500)}…` : error
            options.ctx.broadcastNotice(session, 'error', `acp: background worker "${label}" failed: ${reason}`)
          }
        }
        poll?.prune(session)
      },
      noteActivity: (session, dispatch) => { tracker.refresh(session, dispatch) },
    })
  }
  const matches = options.isAgent ?? isOpenCodeCommand
  const resolveDbPath = options.dbPath ?? options.poll?.dbPath ?? (() => openCodeDbPath())
  return {
    id: OPENCODE_ADAPTER_ID,
    matchesAgent: matches,
    label: openCodeDispatchLabel,
    recognize: (session, update) => { tracker.track(session, update) },
    observe: (session, dispatch) => { poll?.arm(session, dispatch) },
    activeWork: (session, silenceMs, openToolCeilingMs, now, withinWindows) =>
      hasPendingFactDispatches(session, OPENCODE_ADAPTER_ID, silenceMs, openToolCeilingMs, now, withinWindows),
    detail: (sessions, record) => {
      if (record?.childConversationId === undefined || !record.childConversationId.startsWith('ses_')) {
        return undefined
      }
      let dbPath: string | undefined
      for (const session of sessions) {
        dbPath = resolveDbPath(session)
        if (dbPath !== undefined) break
      }
      return readOpenCodeChildDetail(dbPath ?? openCodeDbPath(), record.childConversationId)
    },
    terminalize: (session, status, onlyIds) => tracker.terminalize(session, status, onlyIds),
    prune: session => { poll?.prune(session) },
    disarm: session => { poll?.disarm(session) },
    ...(poll === undefined ? {} : { armedCount: () => poll.armedCount }),
  }
}
