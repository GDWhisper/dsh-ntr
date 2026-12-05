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
