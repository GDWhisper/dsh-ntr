/**
 * Native session management wire calls and their bounded answer cleaning.
 *
 * Extracted from `agent-bridge.ts` so that file only keeps thin methods (it is
 * near the size cap). The list answer is AGENT DATA: every field is cleaned
 * here, malformed rows are dropped instead of failing the page, and a missing
 * or mistyped `sessions` array is the only shape that rejects the whole call.
 */

import {
  SESSION_ADMIN_CURSOR_MAX,
  SESSION_ADMIN_CWD_MAX,
  SESSION_ADMIN_DIRS_MAX,
  SESSION_ADMIN_ID_MAX,
  SESSION_ADMIN_LIST_MAX,
  SESSION_ADMIN_TITLE_MAX,
  SESSION_ADMIN_UPDATED_MAX,
  type AcpAgentDef,
  type NativeSessionListPage,
  type NativeSessionRow,
} from '../protocol.ts'
import { AcpError } from '../impl.ts'
import { methods, type ClientConnection, type InitializeResponse } from '@agentclientprotocol/sdk'

/** Accept a string field only when it is non-empty and within `max` characters. */
function boundedString(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= max ? value : undefined
}

/** Clean one listed row, or `undefined` when it lacks an addressable id / cwd. */
function sanitizeRow(raw: unknown): NativeSessionRow | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  const sessionId = boundedString(row.sessionId, SESSION_ADMIN_ID_MAX)
  const cwd = boundedString(row.cwd, SESSION_ADMIN_CWD_MAX)
  if (sessionId === undefined || cwd === undefined) return undefined
  // Titles are prose: an overlong one is clipped rather than costing the row.
  const title = typeof row.title === 'string' && row.title !== ''
    ? row.title.slice(0, SESSION_ADMIN_TITLE_MAX)
    : undefined
  const updatedAt = boundedString(row.updatedAt, SESSION_ADMIN_UPDATED_MAX)
  let additionalDirectories: string[] | undefined
  if (Array.isArray(row.additionalDirectories)) {
    const dirs = row.additionalDirectories
      .map(value => boundedString(value, SESSION_ADMIN_CWD_MAX))
      .filter((value): value is string => value !== undefined)
      .slice(0, SESSION_ADMIN_DIRS_MAX)
    if (dirs.length > 0) additionalDirectories = dirs
  }
  return {
    sessionId,
    cwd,
    ...(title === undefined ? {} : { title }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(additionalDirectories === undefined ? {} : { additionalDirectories }),
  }
}

/**
 * Bound and clean one `session/list` answer.
 *
 * A missing / non-array `sessions` field means the agent did not answer the
 * question at all: that is `session_list_failed`. Every other shape problem is
 * local to one row and drops only that row.
 */
export function sanitizeSessionListResult(raw: unknown): NativeSessionListPage {
  if (typeof raw !== 'object' || raw === null) {
    throw new AcpError('session_list_failed', 'acp: session/list returned no body')
  }
  const body = raw as Record<string, unknown>
  if (!Array.isArray(body.sessions)) {
    throw new AcpError('session_list_failed', 'acp: session/list returned no session list')
  }
  const sessions: NativeSessionRow[] = []
  for (const entry of body.sessions) {
    if (sessions.length >= SESSION_ADMIN_LIST_MAX) break
    const row = sanitizeRow(entry)
    if (row !== undefined) sessions.push(row)
  }
  const nextCursor = boundedString(body.nextCursor, SESSION_ADMIN_CURSOR_MAX)
  return { sessions, ...(nextCursor === undefined ? {} : { nextCursor }) }
}

/**
 * The bridge seam these calls need. A structural host, not `AgentBridge`
 * itself, so this module never reverse-imports the class that owns the
 * teardown paths. The live connection arrives as a separate getter because it
 * changes with every (re)start.
 */
export interface SessionAdminOpsHost {
  readonly def: AcpAgentDef
  /** The CURRENT handshake (absent before the first `initialize`). */
  readonly initResult?: InitializeResponse
  ensureReady(): Promise<void>
  withSessionAdminTimeout<T>(request: Promise<T>, what: string): Promise<T>
}

/** The CURRENT handshake's two bits; `undefined` before any `initialize`. */
function sessionCapsOf(host: SessionAdminOpsHost): { list: boolean; delete: boolean } | undefined {
  const caps = host.initResult?.agentCapabilities?.sessionCapabilities
  return caps === undefined ? undefined : { list: caps.list != null, delete: caps.delete != null }
}

/**
 * The probe-scoped list call: capability gate, one ACP request, bounded answer.
 * The caller owns `pendingProbes` bookkeeping around this call.
 */
export async function runListAgentSessions(
  host: SessionAdminOpsHost,
  conn: () => ClientConnection | undefined,
  input: { cwd?: string; cursor?: string },
): Promise<NativeSessionListPage> {
  await host.ensureReady()
  const live = conn()
  if (live === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
  if (sessionCapsOf(host)?.list !== true) {
    throw new AcpError('session_list_unsupported', `acp: agent "${host.def.id}" does not advertise the session/list capability`)
  }
  const request = live.agent.request(methods.agent.session.list, {
    ...(input.cwd === undefined || input.cwd === '' ? {} : { cwd: input.cwd }),
    ...(input.cursor === undefined || input.cursor === '' ? {} : { cursor: input.cursor }),
  })
  return sanitizeSessionListResult(await host.withSessionAdminTimeout(request, 'session/list'))
}

/** The probe-scoped delete call. No local state is touched here. */
export async function runDeleteAgentSession(
  host: SessionAdminOpsHost,
  conn: () => ClientConnection | undefined,
  sessionId: string,
): Promise<void> {
  await host.ensureReady()
  const live = conn()
  if (live === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
  if (sessionCapsOf(host)?.delete !== true) {
    throw new AcpError('session_delete_unsupported', `acp: agent "${host.def.id}" does not advertise the session/delete capability`)
  }
  await host.withSessionAdminTimeout(
    live.agent.request(methods.agent.session.delete, { sessionId }),
    'session/delete',
  )
}

/**
 * Bound one native session management request WITHOUT killing the connection.
 *
 * Deliberately not `withStartupTimeout`: that one tears the child down on
 * expiry, and a non-isolated agent serves `session/list` on the SHARED chat
 * connection — a slow list must never kill a running conversation. The loser
 * promise gets a catch sink here because the agent may answer (or the
 * connection may close) after we stopped waiting.
 */
export function raceSessionAdminTimeout<T>(
  request: Promise<T>,
  what: string,
  timeoutMs: number,
  agentId: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AcpError('session_admin_timeout', `acp: agent "${agentId}" did not answer ${what} within ${String(timeoutMs)}ms`))
    }, timeoutMs)
    timer.unref?.()
  })
  return Promise.race([request, timeout]).finally(() => {
    clearTimeout(timer)
    void request.catch(() => { /* the timeout answer already settled this call */ })
  })
}
