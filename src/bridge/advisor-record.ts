/**
 * Per-session advisor configuration stored as a session plugin record (D24 / R10).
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
import type {
  AcpAdvisorSessionConfig,
  AcpAdvisorSessionPatch,
  AcpAdvisorSessionRoute,
} from '../protocol.ts'
import { parseAdvisorSessionRoute } from '../impl/advisor-settings.ts'
import { ADVISOR_EFFORT_MAX } from '../protocol.ts'
import { pluginStateDir, stateDirExplicit } from './state-paths.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:dsh-ntr/advisor': {
      enabled?: boolean | null
      route?: AcpAdvisorSessionRoute | null
      reasoningEffort?: string | null
    }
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

interface AdvisorLogPatch {
  hasEnabled: boolean
  enabled?: boolean | null
  hasRoute: boolean
  route?: AcpAdvisorSessionRoute | null
  hasEffort: boolean
  effort?: string | null
}

/** Parse one persisted effort value: `null` is a tombstone, strings are trimmed and capped. */
function parseStoredEffort(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null }
  if (typeof raw !== 'string' || raw.length > ADVISOR_EFFORT_MAX) return { ok: false }
  const trimmed = raw.trim()
  return { ok: true, value: trimmed === '' ? null : trimmed }
}

function cloneRoute(route: AcpAdvisorSessionRoute): AcpAdvisorSessionRoute {
  const parsed = parseAdvisorSessionRoute(route)
  if (parsed !== undefined) return parsed
  return { channel: route.channel }
}

async function readAdvisorLogPatch(session: AdvisorRecordSessionLike | undefined): Promise<AdvisorLogPatch> {
  const patch: AdvisorLogPatch = { hasEnabled: false, hasRoute: false, hasEffort: false }
  if (session === undefined || session === null) return patch
  const store = await loadSessionStore()
  if (typeof store?.pluginRecordOf !== 'function') return patch
  let events: readonly unknown[]
  try {
    if (typeof session.readEvents === 'function') events = await session.readEvents()
    else if (typeof session.snapshotEvents === 'function') events = session.snapshotEvents()
    else if (Array.isArray(session.events)) events = session.events
    else return patch
  } catch {
    return patch
  }
  for (const event of events) {
    let record: { type?: unknown; data?: unknown } | undefined
    try { record = store.pluginRecordOf(event) } catch { record = undefined }
    if (record?.type !== ADVISOR_RECORD_TYPE) continue
    const data = record.data
    if (data === null || typeof data !== 'object' || Array.isArray(data)) continue
    const body = data as Record<string, unknown>
    if (Object.prototype.hasOwnProperty.call(body, 'enabled')) {
      if (body.enabled === null || typeof body.enabled === 'boolean') {
        patch.hasEnabled = true
        patch.enabled = body.enabled
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'route')) {
      if (body.route === null) {
        patch.hasRoute = true
        patch.route = null
      } else {
        const route = parseAdvisorSessionRoute(body.route)
        if (route !== undefined) {
          patch.hasRoute = true
          patch.route = route
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'reasoningEffort')) {
      const parsed = parseStoredEffort(body.reasoningEffort)
      if (parsed.ok) {
        patch.hasEffort = true
        patch.effort = parsed.value
      }
    }
  }
  return patch
}

/**
 * Read the newest `plugin:dsh-ntr/advisor` record from a live session log.
 * `undefined` means no record, an unreadable log, or a host without the API —
 * every one of which falls back to the settings-page default.
 */
export async function readAdvisorSessionRecord(
  session: AdvisorRecordSessionLike | undefined,
): Promise<AcpAdvisorSessionConfig | undefined> {
  const log = await readAdvisorLogPatch(session)
  const config: AcpAdvisorSessionConfig = {}
  if (log.hasEnabled && typeof log.enabled === 'boolean') config.enabled = log.enabled
  if (log.hasRoute && log.route !== undefined && log.route !== null) config.route = cloneRoute(log.route)
  if (log.hasEffort && typeof log.effort === 'string' && log.effort !== '') config.reasoningEffort = log.effort
  return config.enabled === undefined && config.route === undefined && config.reasoningEffort === undefined
    ? undefined
    : config
}

function cleanPatch(patch: AcpAdvisorSessionPatch): AcpAdvisorSessionPatch | undefined {
  const out: AcpAdvisorSessionPatch = {}
  if (patch.enabled !== undefined) out.enabled = patch.enabled
  if (patch.route !== undefined) {
    if (patch.route === null) {
      out.route = null
    } else {
      const route = parseAdvisorSessionRoute(patch.route)
      if (route === undefined) return undefined
      out.route = route
    }
  }
  if (patch.reasoningEffort !== undefined) {
    if (patch.reasoningEffort === null) {
      out.reasoningEffort = null
    } else {
      const parsed = parseStoredEffort(patch.reasoningEffort)
      if (!parsed.ok) return undefined
      out.reasoningEffort = parsed.value
    }
  }
  return out.enabled === undefined && out.route === undefined && out.reasoningEffort === undefined ? undefined : out
}

/** Append one advisor config patch; `false` when the host or session cannot take it. */
export async function appendAdvisorSessionRecord(session: unknown, patch: AcpAdvisorSessionPatch): Promise<boolean> {
  if (session === undefined || session === null) return false
  const clean = cleanPatch(patch)
  if (clean === undefined) return false
  const store = await loadSessionStore()
  if (typeof store?.appendPluginRecord !== 'function') return false
  try {
    store.appendPluginRecord(session as Session, ADVISOR_RECORD_TYPE, clean)
    return true
  } catch {
    return false
  }
}

const ADVISOR_SESSIONS_FILE = 'advisor-sessions.json'
const ADVISOR_SESSIONS_VERSION = 2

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

function parseStoredEntry(value: unknown): AcpAdvisorSessionPatch | undefined {
  if (typeof value === 'boolean' || value === null) return { enabled: value }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const body = value as Record<string, unknown>
  const out: AcpAdvisorSessionPatch = {}
  if (Object.prototype.hasOwnProperty.call(body, 'enabled')) {
    if (body.enabled === null || typeof body.enabled === 'boolean') out.enabled = body.enabled
  }
  if (Object.prototype.hasOwnProperty.call(body, 'route')) {
    if (body.route === null) {
      out.route = null
    } else {
      const route = parseAdvisorSessionRoute(body.route)
      if (route !== undefined) out.route = route
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, 'reasoningEffort')) {
    const parsed = parseStoredEffort(body.reasoningEffort)
    if (parsed.ok) out.reasoningEffort = parsed.value
  }
  return out.enabled === undefined && out.route === undefined && out.reasoningEffort === undefined ? undefined : out
}

/** Read the fallback config map; a missing or malformed file reads as empty.
 *  Legacy boolean/null entries migrate to `{ enabled }`; an explicit `null`
 *  axis is a "follow the default" tombstone for a forked session, distinct
 *  from an absent key (which may inherit the parent). */
function readStoredSessions(): Record<string, AcpAdvisorSessionPatch> {
  const path = advisorSessionsPath()
  if (path === undefined || !existsSync(path)) return {}
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    const raw = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? ((parsed as { sessions?: unknown }).sessions ?? parsed)
      : undefined
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, AcpAdvisorSessionPatch> = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (key === '') continue
      const entry = parseStoredEntry(value)
      if (entry !== undefined) out[key] = entry
    }
    return out
  } catch {
    return {}
  }
}

function writeStoredConfig(session: unknown, sessionId: string, patch: AcpAdvisorSessionPatch): boolean {
  const path = advisorSessionsPath()
  if (path === undefined) return false
  try {
    const sessions = readStoredSessions()
    const prev = sessions[sessionId] ?? {}
    const next: AcpAdvisorSessionPatch = {
      ...(prev.enabled === undefined ? {} : { enabled: prev.enabled }),
      ...(prev.route === undefined ? {} : { route: prev.route }),
      ...(prev.reasoningEffort === undefined ? {} : { reasoningEffort: prev.reasoningEffort }),
    }
    if (patch.enabled !== undefined) next.enabled = patch.enabled
    if (patch.route !== undefined) next.route = patch.route
    if (patch.reasoningEffort !== undefined) next.reasoningEffort = patch.reasoningEffort
    const parentId = parentSessionIdOf(session)
    const parent = parentId !== undefined && parentId !== sessionId ? sessions[parentId] : undefined
    const keepsTombstone = (axis: 'enabled' | 'route' | 'reasoningEffort'): boolean => {
      const inherited = parent?.[axis]
      return inherited !== undefined && inherited !== null
    }
    if (next.enabled === null && !keepsTombstone('enabled')) delete next.enabled
    if (next.route === null && !keepsTombstone('route')) delete next.route
    if (next.reasoningEffort === null && !keepsTombstone('reasoningEffort')) delete next.reasoningEffort
    if (next.enabled === undefined && next.route === undefined && next.reasoningEffort === undefined) delete sessions[sessionId]
    else sessions[sessionId] = next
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
 * Read one session's advisor config: per axis, the session log record first,
 * then the plugin-side fallback file (own entry, then inherited parent entry).
 *
 * The fallback exists because `appendPluginRecord` requires the host's exact
 * Session class; a linked/installed plugin resolves its own copy of
 * `@deepseek-ai/dsh-session-store`, so a write from the plugin copy throws on
 * the host's Session instance. Reading records stays pure and works on either.
 */
export async function readAdvisorSessionConfig(session: unknown): Promise<AcpAdvisorSessionConfig> {
  const log = await readAdvisorLogPatch(session as AdvisorRecordSessionLike | undefined)
  const id = sessionIdOf(session)
  const stored = id === undefined ? {} : readStoredSessions()
  const own = id === undefined ? undefined : stored[id]
  const parentId = parentSessionIdOf(session)
  const parent = parentId !== undefined && parentId !== id ? stored[parentId] : undefined
  const out: AcpAdvisorSessionConfig = {}
  const enabled = log.hasEnabled
    ? log.enabled
    : own !== undefined && Object.prototype.hasOwnProperty.call(own, 'enabled')
      ? own.enabled
      : parent !== undefined && Object.prototype.hasOwnProperty.call(parent, 'enabled')
        ? parent.enabled
        : undefined
  if (typeof enabled === 'boolean') out.enabled = enabled
  const route = log.hasRoute
    ? log.route
    : own !== undefined && Object.prototype.hasOwnProperty.call(own, 'route')
      ? own.route
      : parent !== undefined && Object.prototype.hasOwnProperty.call(parent, 'route')
        ? parent.route
        : undefined
  if (route !== undefined && route !== null) out.route = cloneRoute(route)
  const effort = log.hasEffort
    ? log.effort
    : own !== undefined && Object.prototype.hasOwnProperty.call(own, 'reasoningEffort')
      ? own.reasoningEffort
      : parent !== undefined && Object.prototype.hasOwnProperty.call(parent, 'reasoningEffort')
        ? parent.reasoningEffort
        : undefined
  if (typeof effort === 'string' && effort !== '') out.reasoningEffort = effort
  return out
}

/**
 * Write one advisor config patch: try the host session plugin record first,
 * then fall back to the plugin-side file when the host API refuses the
 * cross-copy Session instance (or the package is absent). Only patched axes
 * are written; `null` clears one axis without touching the other. `false`
 * means neither path took.
 */
export async function appendAdvisorSessionConfig(session: unknown, patch: AcpAdvisorSessionPatch): Promise<boolean> {
  const clean = cleanPatch(patch)
  if (clean === undefined) return false
  if (await appendAdvisorSessionRecord(session, clean)) return true
  const id = sessionIdOf(session)
  if (id === undefined) return false
  return writeStoredConfig(session, id, clean)
}
