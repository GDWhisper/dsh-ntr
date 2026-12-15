/**
 * Per-session advisor switch stored as a session plugin record (D24 / R10).
 *
 * Written through `@deepseek-ai/dsh-session-store`'s `appendPluginRecord` via a
 * dynamic import — the host package is the first RUNTIME host dependency in the
 * Node half. A host without the export reads as "no record" (the settings-page
 * default applies) instead of failing plugin load. The record is `ignorable`,
 * never enters the model-visible surface, and fork / resume inherit it with
 * the rest of the log.
 */

import type { Session } from '@deepseek-ai/dsh-session'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pluginStateDir, stateDirExplicit } from './state-paths.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:dsh-ntr/advisor': { enabled: boolean | null }
  }
}

export const ADVISOR_RECORD_TYPE = 'plugin:dsh-ntr/advisor' as const

/** The slice of a live host session the record reader/writer touches. */
export interface AdvisorRecordSessionLike {
  id?: unknown
  header?: unknown
  seq?: number
  events?: readonly unknown[]
  snapshotEvents?(): readonly unknown[]
  readEvents?(fromSeq?: number, toSeqExclusive?: number): Promise<readonly unknown[]>
}

interface SessionStoreModule {
  appendPluginRecord?: (session: unknown, type: string, data: unknown) => unknown
  pluginRecordOf?: (event: unknown) => { type?: unknown; data?: unknown } | undefined
}

let storePromise: Promise<SessionStoreModule | undefined> | undefined

function loadSessionStore(): Promise<SessionStoreModule | undefined> {
  if (storePromise === undefined) {
    storePromise = import('@deepseek-ai/dsh-session-store')
      .then(mod => mod as unknown as SessionStoreModule)
      .catch(() => undefined)
  }
  return storePromise
}

/**
 * Read the newest `plugin:dsh-ntr/advisor` record from a live session log.
 * `undefined` means no record, an unreadable log, or a host without the API —
 * every one of which falls back to the settings-page default.
 */
export async function readAdvisorSessionRecord(session: AdvisorRecordSessionLike | undefined): Promise<boolean | undefined> {
  if (session === undefined || session === null) return undefined
  const store = await loadSessionStore()
  if (typeof store?.pluginRecordOf !== 'function') return undefined
  let events: readonly unknown[]
  try {
    if (typeof session.readEvents === 'function') events = await session.readEvents()
    else if (typeof session.snapshotEvents === 'function') events = session.snapshotEvents()
    else if (Array.isArray(session.events)) events = session.events
    else return undefined
  } catch {
    return undefined
  }
  let enabled: boolean | undefined
  for (const event of events) {
    let record: { type?: unknown; data?: unknown } | undefined
    try { record = store.pluginRecordOf(event) } catch { record = undefined }
    if (record?.type !== ADVISOR_RECORD_TYPE) continue
    const data = record.data as { enabled?: unknown } | undefined
    if (data?.enabled === null) enabled = undefined
    else if (typeof data?.enabled === 'boolean') enabled = data.enabled
  }
  return enabled
}

/** Append one advisor switch record; `false` when the host or session cannot take it. */
export async function appendAdvisorSessionRecord(session: unknown, enabled: boolean): Promise<boolean> {
  if (session === undefined || session === null) return false
  const store = await loadSessionStore()
  if (typeof store?.appendPluginRecord !== 'function') return false
  try {
    store.appendPluginRecord(session as Session, ADVISOR_RECORD_TYPE, { enabled })
    return true
  } catch {
    return false
  }
}

const ADVISOR_SESSIONS_FILE = 'advisor-sessions.json'
const ADVISOR_SESSIONS_VERSION = 1

function advisorSessionsPath(): string | undefined {
  if (!stateDirExplicit() && (process.env.VITEST !== undefined || process.env.NODE_ENV === 'test')) {
    return undefined
  }
  try {
    return join(pluginStateDir(), ADVISOR_SESSIONS_FILE)
  } catch {
    return undefined
  }
}

/** Read the fallback switch map; a missing or malformed file reads as empty.
 *  A `null` value is an explicit "follow the default" tombstone for a forked
 *  session, distinct from an absent key (which may inherit the parent). */
function readStoredSwitches(): Record<string, boolean | null> {
  const path = advisorSessionsPath()
  if (path === undefined || !existsSync(path)) return {}
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    const raw = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? ((parsed as { sessions?: unknown }).sessions ?? parsed)
      : undefined
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, boolean | null> = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (key !== '' && (typeof value === 'boolean' || value === null)) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function writeStoredSwitch(sessionId: string, enabled: boolean | null): boolean {
  const path = advisorSessionsPath()
  if (path === undefined) return false
  try {
    const sessions = readStoredSwitches()
    sessions[sessionId] = enabled
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ version: ADVISOR_SESSIONS_VERSION, sessions }, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
}

function sessionIdOf(session: unknown): string | undefined {
  if (session === null || typeof session !== 'object') return undefined
  const id = (session as { id?: unknown }).id
  return typeof id === 'string' && id !== '' ? id : undefined
}

function parentSessionIdOf(session: unknown): string | undefined {
  if (session === null || typeof session !== 'object') return undefined
  const header = (session as { header?: unknown }).header
  if (header === null || typeof header !== 'object') return undefined
  const parent = (header as { parentSession?: unknown }).parentSession
  return typeof parent === 'string' && parent !== '' ? parent : undefined
}

/**
 * Read the newest advisor switch for one session: the session log record
 * first, then the plugin-side fallback file. `undefined` means no record.
 *
 * The fallback exists because `appendPluginRecord` requires the host's exact
 * Session class; a linked/installed plugin resolves its own copy of
 * `@deepseek-ai/dsh-session-store`, so a write from the plugin copy throws on
 * the host's Session instance. Reading records stays pure and works on either.
 */
export async function readAdvisorSessionSwitch(session: unknown): Promise<boolean | undefined> {
  const recorded = await readAdvisorSessionRecord(session as AdvisorRecordSessionLike | undefined)
  if (recorded !== undefined) return recorded
  const id = sessionIdOf(session)
  if (id === undefined) return undefined
  const stored = readStoredSwitches()
  if (Object.prototype.hasOwnProperty.call(stored, id)) {
    const own = stored[id]
    return own === null ? undefined : own
  }
  const parent = parentSessionIdOf(session)
  if (parent !== undefined && parent !== id && Object.prototype.hasOwnProperty.call(stored, parent)) {
    const inherited = stored[parent]
    return inherited === null ? undefined : inherited
  }
  return undefined
}

/**
 * Write one advisor switch: try the host session plugin record first, then
 * fall back to the plugin-side file when the host API refuses the cross-copy
 * Session instance (or the package is absent). `false` means neither path took.
 */
export async function appendAdvisorSessionSwitch(session: unknown, enabled: boolean | null): Promise<boolean> {
  if (enabled === null) {
    const id = sessionIdOf(session)
    if (id === undefined) return false
    const logRemoved = await clearAdvisorSessionRecord(session)
    // A forked session with a stored parent switch needs an explicit tombstone:
    // deleting its own key would make the next read inherit the parent again.
    const parent = parentSessionIdOf(session)
    const stored = readStoredSwitches()
    const inheritsParent = parent !== undefined && parent !== id
      && Object.prototype.hasOwnProperty.call(stored, parent) && stored[parent] !== null
    const fileRemoved = inheritsParent ? writeStoredSwitch(id, null) : removeStoredSwitch(id)
    return logRemoved || fileRemoved
  }
  if (await appendAdvisorSessionRecord(session, enabled)) return true
  const id = sessionIdOf(session)
  if (id === undefined) return false
  return writeStoredSwitch(id, enabled)
}

async function clearAdvisorSessionRecord(session: unknown): Promise<boolean> {
  if (session === undefined || session === null) return false
  const store = await loadSessionStore()
  if (typeof store?.appendPluginRecord !== 'function') return false
  try {
    store.appendPluginRecord(session as Session, ADVISOR_RECORD_TYPE, { enabled: null })
    return true
  } catch {
    return false
  }
}

function removeStoredSwitch(sessionId: string): boolean {
  const path = advisorSessionsPath()
  if (path === undefined) return false
  try {
    const sessions = readStoredSwitches()
    delete sessions[sessionId]
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ version: ADVISOR_SESSIONS_VERSION, sessions }, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
}
