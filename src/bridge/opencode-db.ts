/**
 * Read-only access to OpenCode's local SQLite store (`opencode.db`) for
 * background `subagent` lifecycle tracking and on-demand detail reads.
 *
 * OpenCode's `subagent` tool completes immediately on the ACP wire with
 * `"The subagent is working in the background (sessionID: ses_...)"`; if the
 * child keeps running after the parent turn ends, no ACP `session/update`
 * frames arrive until the next turn. OpenCode persists the child session's
 * state (`session_v2`), messages (`session_message`), and parts
 * (`session_part`) in `~/.local/share/opencode/opencode.db` (or
 * `$XDG_DATA_HOME/opencode/opencode.db`).
 *
 * Every read is strictly read-only (`{ readOnly: true }`), lazy-loads
 * `node:sqlite`, and fails open (returns `undefined` or an explicit
 * `unreadable` notice) when the DB or runtime support is absent.
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpAgentDef, SubagentDetailEntry, SubagentDetailResult } from '../protocol.ts'
import { MAX_SUBAGENT_DETAIL_ENTRIES } from '../protocol.ts'
import { boundSubagentDetailEntry } from '../subagent-records.ts'

interface SqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined
  all(...params: unknown[]): Array<Record<string, unknown>>
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  close(): void
}

type DatabaseSyncConstructor = new (path: string, options?: { readOnly?: boolean; timeout?: number }) => SqliteDatabase

const require = createRequire(import.meta.url)

function loadDatabaseSync(): DatabaseSyncConstructor | undefined {
  try {
    const mod = require('node:sqlite') as { DatabaseSync?: DatabaseSyncConstructor }
    return typeof mod.DatabaseSync === 'function' ? mod.DatabaseSync : undefined
  } catch {
    return undefined
  }
}

/** Resolve OpenCode's `opencode.db` path from agent env / process XDG_DATA_HOME / home. */
export function openCodeDbPath(def?: Pick<AcpAgentDef, 'env'>): string {
  const xdg = def?.env?.XDG_DATA_HOME ?? process.env.XDG_DATA_HOME
  const dataHome = typeof xdg === 'string' && xdg !== '' ? xdg : join(homedir(), '.local', 'share')
  return join(dataHome, 'opencode', 'opencode.db')
}

function withReadOnlyDb<T>(dbPath: string, fn: (db: SqliteDatabase) => T): T | undefined {
  if (dbPath === '' || !existsSync(dbPath)) return undefined
  const DatabaseSync = loadDatabaseSync()
  if (DatabaseSync === undefined) return undefined
  let db: SqliteDatabase | undefined
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 500 })
    return fn(db)
  } catch {
    return undefined
  } finally {
    try {
      db?.close()
    } catch {
      // Best effort: closing a read-only handle never alters results.
    }
  }
}

function safeJsonParse(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function formatErrorValue(err: unknown): string | undefined {
  if (typeof err === 'string' && err !== '') return err
  if (err !== null && typeof err === 'object' && !Array.isArray(err)) {
    const rec = err as Record<string, unknown>
    const msg = nonEmpty(rec.message)
    if (msg !== undefined) return msg
    try {
      return JSON.stringify(err)
    } catch {
      return String(err)
    }
  }
  return undefined
}

/** Live snapshot of one OpenCode child session read from `opencode.db`. */
export interface OpenCodeChildSnapshot {
  id: string
  title?: string
  agent?: string
  lastActivityAt: number
  counts: { updates: number; toolCalls: number; textChars: number }
  openToolCalls: Map<string, number>
  terminal?: 'completed' | 'failed' | 'cancelled' | 'unknown'
  endedAt?: number
  error?: string
}

/** Child session metadata row used for parent-based creation recovery. */
export interface OpenCodeChildCreation {
  childId: string
  title?: string
  agent?: string
  createdAt: number
}

/**
 * Find child sessions created under `parentSessionId` in `session_v2`.
 * Used as a fallback if the ACP wire result omitted `sessionID: ses_...`.
 */
export function findOpenCodeChildrenByParent(dbPath: string, parentSessionId: string): OpenCodeChildCreation[] {
  if (parentSessionId === '') return []
  return withReadOnlyDb(dbPath, db => {
    const rows = db.prepare(
      'SELECT id, title, agent, time_created FROM session_v2 WHERE parent_id = ? ORDER BY time_created ASC',
    ).all(parentSessionId)
    const out: OpenCodeChildCreation[] = []
    for (const row of rows) {
      const childId = nonEmpty(row.id)
      const createdAt = finiteNumber(row.time_created)
      if (childId === undefined || createdAt === undefined) continue
      out.push({
        childId,
        ...(nonEmpty(row.title) === undefined ? {} : { title: String(row.title) }),
        ...(nonEmpty(row.agent) === undefined ? {} : { agent: String(row.agent) }),
        createdAt,
      })
    }
    return out
  }) ?? []
}

/**
 * Read one child session's current lifecycle state, counters, and open tool
 * calls from `opencode.db`. Returns `undefined` when the DB or session row
 * cannot be read.
 */
export function readOpenCodeChildSnapshot(dbPath: string, childSessionId: string): OpenCodeChildSnapshot | undefined {
  if (childSessionId === '') return undefined
  return withReadOnlyDb(dbPath, db => {
    const sessionRow = db.prepare(
      'SELECT id, title, agent, time_created, time_updated, time_idle, idle_outcome, time_busy FROM session_v2 WHERE id = ?',
    ).get(childSessionId)
    if (sessionRow === undefined) return undefined

    const createdAt = finiteNumber(sessionRow.time_created) ?? 0
    let lastActivityAt = finiteNumber(sessionRow.time_updated) ?? createdAt
    const timeIdle = finiteNumber(sessionRow.time_idle)
    const timeBusy = finiteNumber(sessionRow.time_busy)
    const idleOutcome = nonEmpty(sessionRow.idle_outcome)

    const partRows = db.prepare(
      'SELECT ordinal, type, call_id, time_created, time_updated, data FROM session_part WHERE session_id = ? ORDER BY time_created ASC, ordinal ASC',
    ).all(childSessionId)

    let toolCalls = 0
    let textChars = 0
    const openToolCalls = new Map<string, number>()

    for (const row of partRows) {
      const partUpdated = finiteNumber(row.time_updated) ?? finiteNumber(row.time_created) ?? 0
      if (partUpdated > lastActivityAt) lastActivityAt = partUpdated
      const type = nonEmpty(row.type)
      const data = safeJsonParse(row.data)
      if (type === 'text' || type === 'reasoning') {
        const text = typeof data?.text === 'string' ? data.text : ''
        textChars += text.length
      } else if (type === 'tool') {
        toolCalls += 1
        const callId = nonEmpty(row.call_id) ?? nonEmpty(data?.id)
        const state = data?.state !== null && typeof data?.state === 'object' && !Array.isArray(data?.state)
          ? data.state as Record<string, unknown>
          : undefined
        const status = nonEmpty(state?.status)
        if (callId !== undefined) {
          if (status === 'completed' || status === 'failed' || status === 'error' || status === 'cancelled') {
            openToolCalls.delete(callId)
          } else {
            const started = finiteNumber(row.time_created) ?? lastActivityAt
            openToolCalls.set(callId, openToolCalls.get(callId) ?? started)
          }
        }
      }
    }

    let terminal: OpenCodeChildSnapshot['terminal']
    let endedAt: number | undefined
    let error: string | undefined

    const isIdle = idleOutcome !== undefined
      && (timeIdle !== undefined ? (timeBusy === undefined || timeIdle >= timeBusy) : timeBusy === undefined)
    if (isIdle) {
      endedAt = timeIdle ?? lastActivityAt
      if (endedAt > lastActivityAt) lastActivityAt = endedAt
      if (idleOutcome === 'succeeded') {
        terminal = 'completed'
      } else if (idleOutcome === 'failed' || idleOutcome === 'error') {
        terminal = 'failed'
        const msgRows = db.prepare(
          'SELECT data FROM session_message WHERE session_id = ? ORDER BY time_created DESC LIMIT 5',
        ).all(childSessionId)
        for (const msg of msgRows) {
          const parsed = safeJsonParse(msg.data)
          const formatted = formatErrorValue(parsed?.error)
          if (formatted !== undefined) {
            error = formatted
            break
          }
        }
      } else if (idleOutcome === 'cancelled' || idleOutcome === 'aborted') {
        terminal = 'cancelled'
      } else {
        terminal = 'unknown'
      }
    }

    return {
      id: childSessionId,
      ...(nonEmpty(sessionRow.title) === undefined ? {} : { title: String(sessionRow.title) }),
      ...(nonEmpty(sessionRow.agent) === undefined ? {} : { agent: String(sessionRow.agent) }),
      lastActivityAt,
      counts: {
        updates: partRows.length,
        toolCalls,
        textChars,
      },
      openToolCalls,
      ...(terminal === undefined ? {} : { terminal }),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(error === undefined ? {} : { error }),
    }
  })
}

const NOTICE_SEQ = Number.MAX_SAFE_INTEGER

function openCodeNotice(notice: 'unreadable'): SubagentDetailEntry {
  return { seq: NOTICE_SEQ, source: 'opencode-db', update: { notice } }
}

/**
 * Bounded on-demand detail read for an OpenCode child session from `opencode.db`.
 * Maps `session_part` rows (and any terminal `session_message` error) into
 * `source: 'opencode-db'` entries, never throwing.
 */
export function readOpenCodeChildDetail(dbPath: string | undefined, childSessionId: string): SubagentDetailResult {
  if (dbPath === undefined || childSessionId === '') {
    return { entries: [openCodeNotice('unreadable')], refreshable: true }
  }
  const result = withReadOnlyDb<SubagentDetailResult>(dbPath, db => {
    const sessionRow = db.prepare('SELECT id FROM session_v2 WHERE id = ?').get(childSessionId)
    if (sessionRow === undefined) {
      return { entries: [openCodeNotice('unreadable')], refreshable: true }
    }
    const partRows = db.prepare(
      'SELECT message_id, ordinal, type, call_id, time_created, data FROM session_part WHERE session_id = ? ORDER BY time_created ASC, ordinal ASC',
    ).all(childSessionId)
    const msgRows = db.prepare(
      'SELECT id, time_created, data FROM session_message WHERE session_id = ? ORDER BY time_created ASC',
    ).all(childSessionId)

    const entries: SubagentDetailEntry[] = []
    let seq = 1
    for (const row of partRows) {
      const type = nonEmpty(row.type) ?? 'unknown'
      const data = safeJsonParse(row.data)
      const createdAt = finiteNumber(row.time_created)
      let payload: Record<string, unknown>
      if (type === 'text' || type === 'reasoning') {
        payload = {
          kind: type,
          text: typeof data?.text === 'string' ? data.text : '',
          ...(createdAt === undefined ? {} : { createdAt }),
        }
      } else if (type === 'tool') {
        const state = data?.state !== null && typeof data?.state === 'object' && !Array.isArray(data?.state)
          ? data.state as Record<string, unknown>
          : undefined
        const toolName = nonEmpty(data?.name)
          ?? nonEmpty(data?.tool)
          ?? nonEmpty(state?.title)
          ?? nonEmpty(row.call_id)
          ?? 'tool'
        const status = nonEmpty(state?.status)
        const errorText = formatErrorValue(state?.error)
        const output = state?.content ?? state?.output
        payload = {
          kind: 'tool',
          title: toolName,
          ...(status === undefined ? {} : { status }),
          ...(state?.input === undefined ? {} : { input: state.input }),
          ...(output === undefined ? {} : { output }),
          ...(errorText === undefined ? {} : { error: errorText }),
          ...(createdAt === undefined ? {} : { createdAt }),
        }
      } else {
        payload = {
          kind: type,
          ...(data ?? { raw: row.data }),
          ...(createdAt === undefined ? {} : { createdAt }),
        }
      }
      entries.push({ ...boundSubagentDetailEntry(seq, payload), source: 'opencode-db' })
      seq += 1
    }

    for (const msg of msgRows) {
      const data = safeJsonParse(msg.data)
      const errorText = formatErrorValue(data?.error)
      if (errorText === undefined) continue
      const createdAt = finiteNumber(msg.time_created)
      entries.push({
        ...boundSubagentDetailEntry(seq, {
          kind: 'error',
          error: errorText,
          ...(nonEmpty(data?.outcome) === undefined ? {} : { status: String(data?.outcome) }),
          ...(createdAt === undefined ? {} : { createdAt }),
        }),
        source: 'opencode-db',
      })
      seq += 1
    }

    if (entries.length <= MAX_SUBAGENT_DETAIL_ENTRIES) {
      return { entries, refreshable: true }
    }
    return {
      entries: entries.slice(-MAX_SUBAGENT_DETAIL_ENTRIES),
      omitted: entries.length - MAX_SUBAGENT_DETAIL_ENTRIES,
      refreshable: true,
    }
  })
  return result ?? { entries: [openCodeNotice('unreadable')], refreshable: true }
}

/** Baseline position of one OpenCode parent session in `opencode.db` at turn close. */
export interface OpenCodeParentBaseline {
  baselineSeq: number
  sessionUpdatedAt: number
  partCount: number
  partMaxUpdatedAt: number
  completedShellIds: string[]
}

/** One completed off-turn wakeup cycle observed in OpenCode's parent session. */
export interface OpenCodeParentCycle {
  endSeq: number
  hasUserPrompt: boolean
  text: string
  toolCount: number
  emptyBody?: boolean
  error?: string
  outcome?: string
}

/** Incremental poll result for one OpenCode parent session after `afterSeq`. */
export interface OpenCodeParentUpdates {
  sessionUpdatedAt: number
  partCount: number
  partMaxUpdatedAt: number
  isBusy: boolean
  completedShellIds: string[]
  completedCycle?: OpenCodeParentCycle
  hasMoreAfterCycle: boolean
  fallbackCandidate?: OpenCodeParentCycle
}

const BACKGROUND_SHELL_TAG_PATTERN = /<background-result\b[^>]*\bkind=["']shell["'][^>]*>[\s\S]*?(?:shell\s*ID|shellID|shellId)\s*[:=]\s*["']?(sh_[A-Za-z0-9_-]+)/gi
const SHELL_ID_GLOBAL_PATTERN = /\b(sh_[A-Za-z0-9_-]+)\b/g

function pushUniqueShellId(out: string[], id: string | undefined): void {
  if (id !== undefined && !out.includes(id)) out.push(id)
}

function collectShellIdsFromText(out: string[], text: string | undefined): void {
  if (text === undefined || text === '') return
  BACKGROUND_SHELL_TAG_PATTERN.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = BACKGROUND_SHELL_TAG_PATTERN.exec(text)) !== null) {
    pushUniqueShellId(out, m[1])
  }
}

function collectShellIdsFromMessage(
  db: SqliteDatabase,
  sessionId: string,
  msg: { id: string; type: string | undefined; data: Record<string, unknown> | undefined },
  out: string[],
): void {
  if (msg.type !== 'synthetic') return
  const data = msg.data
  if (data !== undefined) {
    const meta = data.metadata
    if (meta !== null && typeof meta === 'object' && !Array.isArray(meta)) {
      const rec = meta as Record<string, unknown>
      if (rec.source === 'shell') {
        pushUniqueShellId(out, nonEmpty(rec.shellID) ?? nonEmpty(rec.shellId))
      }
    }
    if (typeof data.text === 'string') {
      collectShellIdsFromText(out, data.text)
    }
  }
  const partRows = db.prepare(
    'SELECT data FROM session_part WHERE session_id = ? AND message_id = ?',
  ).all(sessionId, msg.id)
  for (const part of partRows) {
    const parsed = safeJsonParse(part.data)
    if (typeof parsed?.text === 'string') {
      collectShellIdsFromText(out, parsed.text)
      if (parsed.text.includes('<background-result')) {
        SHELL_ID_GLOBAL_PATTERN.lastIndex = 0
        let sm: RegExpExecArray | null
        while ((sm = SHELL_ID_GLOBAL_PATTERN.exec(parsed.text)) !== null) {
          pushUniqueShellId(out, sm[1])
        }
      }
    }
  }
}

function messageErrorText(data: Record<string, unknown> | undefined): string | undefined {
  if (data === undefined || data.error === undefined) return undefined
  const err = data.error
  if (err !== null && typeof err === 'object' && !Array.isArray(err)) {
    if ((err as Record<string, unknown>).type === 'aborted') return undefined
  }
  return formatErrorValue(err)
}

function summarizeCycleMessages(
  db: SqliteDatabase,
  sessionId: string,
  cycleRows: Array<{ id: string; seq: number; type: string | undefined; data: Record<string, unknown> | undefined }>,
  endSeq: number,
  outcome: string | undefined,
): OpenCodeParentCycle {
  const hasUserPrompt = cycleRows.some(row => row.type === 'user')
  const assistantRows = cycleRows.filter(row => row.type === 'assistant')
  const partsByMessage = new Map<string, Array<{ type: string | undefined; data: Record<string, unknown> | undefined }>>()
  if (assistantRows.length > 0) {
    const placeholders = assistantRows.map(() => '?').join(', ')
    const partRows = db.prepare(
      `SELECT message_id, type, data FROM session_part WHERE session_id = ? AND message_id IN (${placeholders}) ORDER BY time_created ASC, ordinal ASC`,
    ).all(sessionId, ...assistantRows.map(row => row.id))
    for (const part of partRows) {
      const msgId = nonEmpty(part.message_id)
      if (msgId === undefined) continue
      const list = partsByMessage.get(msgId) ?? []
      list.push({ type: nonEmpty(part.type), data: safeJsonParse(part.data) })
      partsByMessage.set(msgId, list)
    }
  }

  const msgTexts: string[] = []
  let toolCount = 0
  let error: string | undefined
  for (const msg of assistantRows) {
    if (error === undefined) error = messageErrorText(msg.data)
    const parts = partsByMessage.get(msg.id) ?? []
    let combined = ''
    for (const part of parts) {
      if (part.type === 'text' && typeof part.data?.text === 'string') {
        combined += part.data.text
      } else if (part.type === 'tool') {
        toolCount += 1
      }
    }
    if (combined.trim() !== '') msgTexts.push(combined)
  }

  if (error === undefined && (outcome === 'failed' || outcome === 'error')) {
    error = 'OpenCode background turn failed.'
  }

  return {
    endSeq,
    hasUserPrompt,
    text: msgTexts.join('\n\n'),
    toolCount,
    ...(cycleRows.length === 0 ? { emptyBody: true } : {}),
    ...(error === undefined ? {} : { error }),
    ...(outcome === undefined ? {} : { outcome }),
  }
}

/**
 * Capture the parent session's message baseline in `opencode.db` when a chat
 * turn closes. Returns `undefined` when the DB or session row is absent.
 */
export function readOpenCodeParentBaseline(dbPath: string, sessionId: string): OpenCodeParentBaseline | undefined {
  if (sessionId === '') return undefined
  return withReadOnlyDb(dbPath, db => {
    const sessionRow = db.prepare(
      'SELECT time_updated FROM session_v2 WHERE id = ?',
    ).get(sessionId)
    if (sessionRow === undefined) return undefined

    const recentMsgs = db.prepare(
      'SELECT id, seq, type, data FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT 100',
    ).all(sessionId)

    let maxSeq = 0
    let lastUserSeq = -1
    let earliestIdleAfterUser: number | undefined
    const completedShellIds: string[] = []

    for (const row of recentMsgs) {
      const seq = finiteNumber(row.seq) ?? 0
      if (seq > maxSeq) maxSeq = seq
      const id = nonEmpty(row.id)
      const type = nonEmpty(row.type)
      if (type === 'user' && seq > lastUserSeq) lastUserSeq = seq
      if (id !== undefined) {
        collectShellIdsFromMessage(db, sessionId, { id, type, data: safeJsonParse(row.data) }, completedShellIds)
      }
    }
    if (lastUserSeq >= 0) {
      for (const row of recentMsgs) {
        const seq = finiteNumber(row.seq) ?? 0
        if (nonEmpty(row.type) === 'idle' && seq > lastUserSeq) {
          if (earliestIdleAfterUser === undefined || seq < earliestIdleAfterUser) earliestIdleAfterUser = seq
        }
      }
    }

    const partStats = db.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(MAX(time_updated), 0) AS maxTu FROM session_part WHERE session_id = ?',
    ).get(sessionId)

    return {
      baselineSeq: earliestIdleAfterUser ?? maxSeq,
      sessionUpdatedAt: finiteNumber(sessionRow.time_updated) ?? 0,
      partCount: finiteNumber(partStats?.cnt) ?? 0,
      partMaxUpdatedAt: finiteNumber(partStats?.maxTu) ?? 0,
      completedShellIds,
    }
  })
}

/**
 * Read parent session updates after `afterSeq` from `opencode.db`, isolating
 * the next completed `idle` cycle (if any) without skipping subsequent cycles.
 */
export function readOpenCodeParentUpdates(
  dbPath: string,
  sessionId: string,
  afterSeq: number,
): OpenCodeParentUpdates | undefined {
  if (sessionId === '') return undefined
  return withReadOnlyDb(dbPath, db => {
    const sessionRow = db.prepare(
      'SELECT time_updated, time_busy, time_idle, idle_outcome FROM session_v2 WHERE id = ?',
    ).get(sessionId)
    if (sessionRow === undefined) return undefined

    const timeBusy = finiteNumber(sessionRow.time_busy)
    const timeIdle = finiteNumber(sessionRow.time_idle)
    const isBusy = timeBusy !== undefined && (timeIdle === undefined || timeBusy > timeIdle)
    const sessionIdleOutcome = nonEmpty(sessionRow.idle_outcome)

    const partStats = db.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(MAX(time_updated), 0) AS maxTu FROM session_part WHERE session_id = ?',
    ).get(sessionId)

    const rawMsgs = db.prepare(
      'SELECT id, seq, type, time_created, data FROM session_message WHERE session_id = ? AND seq > ? ORDER BY seq ASC',
    ).all(sessionId, afterSeq)

    const parsedMsgs: Array<{ id: string; seq: number; type: string | undefined; timeCreated: number; data: Record<string, unknown> | undefined }> = []
    const completedShellIds: string[] = []
    let firstIdleIdx = -1

    for (let i = 0; i < rawMsgs.length; i += 1) {
      const row = rawMsgs[i]!
      const id = nonEmpty(row.id)
      const seq = finiteNumber(row.seq)
      if (id === undefined || seq === undefined) continue
      const type = nonEmpty(row.type)
      const data = safeJsonParse(row.data)
      collectShellIdsFromMessage(db, sessionId, { id, type, data }, completedShellIds)
      if (firstIdleIdx < 0 && type === 'idle') firstIdleIdx = parsedMsgs.length
      parsedMsgs.push({ id, seq, type, timeCreated: finiteNumber(row.time_created) ?? 0, data })
    }

    let completedCycle: OpenCodeParentCycle | undefined
    let fallbackCandidate: OpenCodeParentCycle | undefined
    let hasMoreAfterCycle = false

    if (firstIdleIdx >= 0) {
      const idleRow = parsedMsgs[firstIdleIdx]!
      const outcome = nonEmpty(idleRow.data?.outcome) ?? sessionIdleOutcome
      completedCycle = summarizeCycleMessages(db, sessionId, parsedMsgs.slice(0, firstIdleIdx), idleRow.seq, outcome)
      hasMoreAfterCycle = parsedMsgs.length > firstIdleIdx + 1
    } else if (!isBusy && sessionIdleOutcome !== undefined && parsedMsgs.length > 0) {
      const assistants = parsedMsgs.filter(row => row.type === 'assistant')
      const lastAssistant = assistants.at(-1)
      const lastMsgTime = parsedMsgs.at(-1)!.timeCreated
      const settledAtIdle = timeIdle !== undefined && timeIdle >= lastMsgTime
      const isFailureOutcome = (sessionIdleOutcome === 'failed' || sessionIdleOutcome === 'error') && settledAtIdle
      const finished = (lastAssistant !== undefined
        && (nonEmpty(lastAssistant.data?.finish) === 'stop'
          || messageErrorText(lastAssistant.data) !== undefined
          || settledAtIdle))
        || isFailureOutcome
      if (finished) {
        const endSeq = parsedMsgs.at(-1)!.seq
        fallbackCandidate = summarizeCycleMessages(db, sessionId, parsedMsgs, endSeq, sessionIdleOutcome)
      }
    }

    return {
      sessionUpdatedAt: finiteNumber(sessionRow.time_updated) ?? 0,
      partCount: finiteNumber(partStats?.cnt) ?? 0,
      partMaxUpdatedAt: finiteNumber(partStats?.maxTu) ?? 0,
      isBusy,
      completedShellIds,
      ...(completedCycle === undefined ? {} : { completedCycle }),
      hasMoreAfterCycle,
      ...(fallbackCandidate === undefined ? {} : { fallbackCandidate }),
    }
  })
}
