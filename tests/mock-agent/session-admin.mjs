/**
 * Native session management for the mock agent (`session/list` /
 * `session/delete`).
 *
 * Opt-in, exactly like the fork / auth surfaces: a default mock declares no
 * session capabilities, so existing specs keep seeing an agent that never
 * offered these methods. Knobs:
 *
 *  - `MOCK_SESSION_LIST=1`   → advertise `sessionCapabilities.list`
 *  - `MOCK_SESSION_DELETE=1` → advertise `sessionCapabilities.delete`
 *  - `MOCK_SESSION_ADMIN_LOG=<path>` → append every request as one JSON line
 *  - `MOCK_SESSION_ADMIN_PAGE=<n>`   → page size (default 2)
 *  - `MOCK_SESSION_ADMIN_MODE=hang`  → the request never answers
 *  - `MOCK_SESSION_ADMIN_MODE=error` → the request fails
 *
 * The seeded rows are created on the first list from the requested cwd, so a
 * test can point the query at its own temporary directory and still get
 * deterministic ids and a second cwd to prove filtering.
 */

import { appendFileSync } from 'node:fs'

const PAGE_SIZE = Number.parseInt(process.env.MOCK_SESSION_ADMIN_PAGE ?? '2', 10) || 2

/** sessionId → SessionInfo-shaped row (agent-side persistence stand-in). */
const rows = new Map()
let seeded = false

function log(method, params) {
  const path = process.env.MOCK_SESSION_ADMIN_LOG
  if (path === undefined || path === '') return
  appendFileSync(path, `${JSON.stringify({ method, params })}\n`)
}

function seed(cwd) {
  if (seeded) return
  seeded = true
  const base = typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd()
  rows.set('native-a', { sessionId: 'native-a', cwd: base, title: 'Native A', updatedAt: '2026-01-02T03:04:05Z' })
  rows.set('native-b', { sessionId: 'native-b', cwd: base, title: 'Native B', updatedAt: '2026-01-01T00:00:00Z' })
  rows.set('native-c', { sessionId: 'native-c', cwd: base })
  rows.set('native-other', { sessionId: 'native-other', cwd: `${base}/other`, title: 'Other cwd' })
}

async function gate(method, params) {
  log(method, params)
  if (process.env.MOCK_SESSION_ADMIN_MODE === 'hang') await new Promise(() => {})
  if (process.env.MOCK_SESSION_ADMIN_MODE === 'error') throw new Error(`mock ${method} failed`)
}

export function mockSessionAdminCapabilities(env = process.env) {
  return {
    ...(env.MOCK_SESSION_LIST === '1' ? { list: {} } : {}),
    ...(env.MOCK_SESSION_DELETE === '1' ? { delete: {} } : {}),
  }
}

export async function mockListSessions(ctx) {
  await gate('session/list', ctx.params)
  seed(ctx.params.cwd)
  const cwd = ctx.params.cwd
  const matching = [...rows.values()].filter(row => typeof cwd !== 'string' || cwd === '' || row.cwd === cwd)
  const start = Number.parseInt(ctx.params.cursor ?? '0', 10) || 0
  const page = matching.slice(start, start + PAGE_SIZE).map(row => ({ ...row }))
  const next = start + PAGE_SIZE < matching.length ? String(start + PAGE_SIZE) : undefined
  return { sessions: page, ...(next === undefined ? {} : { nextCursor: next }) }
}

export async function mockDeleteSession(ctx) {
  await gate('session/delete', ctx.params)
  seed(undefined)
  if (!rows.delete(ctx.params.sessionId)) throw new Error(`mock session/delete: unknown session ${String(ctx.params.sessionId)}`)
  return {}
}
