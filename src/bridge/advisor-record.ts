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

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:dsh-ntr/advisor': { enabled: boolean }
  }
}

export const ADVISOR_RECORD_TYPE = 'plugin:dsh-ntr/advisor' as const

/** The slice of a live host session the record reader/writer touches. */
export interface AdvisorRecordSessionLike {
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
    if (typeof data?.enabled === 'boolean') enabled = data.enabled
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
