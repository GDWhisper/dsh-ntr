/**
 * Auxiliary host helpers for `SessionAdminService`:
 * - linked DSH conversation titles (best-effort via `sessionQuery.readTitleSnapshots`),
 * - archiving unarchived DSH conversations directly (`workspaceRegistry.archiveSession`),
 * - optional local disk size estimation for Antigravity (`conversations/<id>.db`),
 * - pure linked-DSH ownership projection.
 *
 * Extracted into its own module so `session-admin-service.ts` stays well under
 * the file-size warning band while adding batch delete, archive, and enrichment.
 */

import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { childEnv, nativeSessionFileIdOk } from '../impl.ts'
import { isAntigravityCommand, type AcpAgentDef, type NativeSessionLinkedDshView } from '../protocol.ts'
import { agyStoreRoot } from './agy-transcript.ts'
import type { NativeOwnerRef } from './session-admin-service.ts'

const TITLE_BATCH_SIZE = 40

export interface DshSessionTitleLookupServices {
  sessionQuery?: { readTitleSnapshots?: (sessionIds: readonly string[]) => Promise<readonly unknown[]> }
}

export type DshSessionTitlesLookup = (dshSessionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function extractTitleFromSnapshot(result: unknown): { sessionId: string; title: string } | undefined {
  if (!isRecord(result) || result.status !== 'fulfilled' || !isRecord(result.value)) return undefined
  const value = result.value
  const session = isRecord(value.session) ? value.session : undefined
  const sessionId =
    typeof result.sessionId === 'string' && result.sessionId !== ''
      ? result.sessionId
      : session !== undefined && typeof session.id === 'string' && session.id !== ''
        ? session.id
        : undefined
  const titleObj = isRecord(value.title) ? value.title : undefined
  const rawTitle = titleObj !== undefined && typeof titleObj.title === 'string' ? titleObj.title.trim() : ''
  if (sessionId === undefined || rawTitle === '') return undefined
  return { sessionId, title: rawTitle }
}

/** Best-effort batch title reader backed by `ctx.sessionQuery.readTitleSnapshots`. Never throws. */
export function createDshSessionTitlesLookup(services: DshSessionTitleLookupServices): DshSessionTitlesLookup {
  return async dshSessionIds => {
    const out = new Map<string, string>()
    const read = services.sessionQuery?.readTitleSnapshots
    if (typeof read !== 'function') return out
    const unique = [...new Set(dshSessionIds.filter(id => id !== ''))]
    for (let offset = 0; offset < unique.length; offset += TITLE_BATCH_SIZE) {
      const batch = unique.slice(offset, offset + TITLE_BATCH_SIZE)
      try {
        const results = await read.call(services.sessionQuery, batch)
        for (const result of results) {
          const parsed = extractTitleFromSnapshot(result)
          if (parsed !== undefined) out.set(parsed.sessionId, parsed.title)
        }
      } catch { /* titles are presentation-only; fail open */ }
    }
    return out
  }
}

export interface DshArchiveWorkspaceRegistryLike {
  archivedSessionIds?: readonly unknown[]
  archiveSession?: (sessionId: string) => Promise<void>
}

export interface DshArchiveHost {
  readonly supported: boolean
  archive(sessionIds: readonly string[]): Promise<{ archived: string[]; alreadyArchived: string[] }>
}

export function dshArchiveSupported(registry: DshArchiveWorkspaceRegistryLike | undefined): boolean {
  if (registry === undefined || typeof registry.archiveSession !== 'function') return false
  try {
    return Array.isArray(registry.archivedSessionIds)
  } catch {
    return false
  }
}

export function createDshArchiveHost(registry: DshArchiveWorkspaceRegistryLike | undefined): DshArchiveHost {
  return {
    get supported(): boolean { return dshArchiveSupported(registry) },
    async archive(rawIds: readonly string[]): Promise<{ archived: string[]; alreadyArchived: string[] }> {
      const archived: string[] = []
      const alreadyArchived: string[] = []
      if (!dshArchiveSupported(registry)) return { archived, alreadyArchived }
      const current = new Set<string>(
        (registry!.archivedSessionIds ?? []).filter((id): id is string => typeof id === 'string'),
      )
      for (const id of new Set(rawIds)) {
        if (id === '') continue
        if (current.has(id)) {
          alreadyArchived.push(id)
          continue
        }
        try {
          await registry!.archiveSession!(id)
          archived.push(id)
          current.add(id)
        } catch (error) {
          const prefix = archived.length > 0
            ? `Archived ${archived.length} conversation(s), then failed on "${id}": `
            : ''
          const err = error instanceof Error ? error : new Error(String(error))
          const wrapped = new Error(`${prefix}${err.message}`)
          wrapped.name = err.name
          throw wrapped
        }
      }
      return { archived, alreadyArchived }
    },
  }
}

const LINKED_STATE_ORDER: Record<NativeSessionLinkedDshView['state'], number> = {
  live: 0,
  present: 1,
  unknown: 2,
  archived: 3,
  absent: 4,
}

/** Collapse per-session local owner refs into deduplicated linked DSH conversations. */
export function collectLinkedDshSessions(
  refs: readonly NativeOwnerRef[],
  titles?: ReadonlyMap<string, string>,
): NativeSessionLinkedDshView[] {
  const byId = new Map<string, NativeSessionLinkedDshView['state']>()
  for (const ref of refs) {
    if (ref.dshSessionId === undefined || ref.dshSessionId === '') continue
    const state: NativeSessionLinkedDshView['state'] = ref.state === 'live'
      ? 'live'
      : (ref.hostSession ?? 'unknown')
    const prev = byId.get(ref.dshSessionId)
    if (prev === undefined || LINKED_STATE_ORDER[state] < LINKED_STATE_ORDER[prev]) {
      byId.set(ref.dshSessionId, state)
    }
  }
  return [...byId.entries()]
    .map(([dshSessionId, state]) => {
      const title = titles?.get(dshSessionId)
      return {
        dshSessionId,
        ...(title === undefined || title === '' ? {} : { title }),
        state,
      }
    })
    .sort((a, b) => (LINKED_STATE_ORDER[a.state] - LINKED_STATE_ORDER[b.state]) || a.dshSessionId.localeCompare(b.dshSessionId))
}

/** Build a per-list-request Antigravity disk-size reader (resolves env & store root once). */
export function createAgySessionSizeEstimator(def: AcpAgentDef): (sessionId: string) => number | undefined {
  if (!isAntigravityCommand(def)) return () => undefined
  let convDir: string | undefined
  try {
    const env = childEnv(process.env, def.env ?? {})
    const root = agyStoreRoot(def, env)
    if (root !== null) convDir = join(root, 'conversations')
  } catch {
    convDir = undefined
  }
  if (convDir === undefined) return () => undefined
  const resolvedDir = convDir
  return (sessionId: string): number | undefined => {
    if (!nativeSessionFileIdOk(sessionId)) return undefined
    let total = 0
    let found = false
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
      try {
        const st = lstatSync(join(resolvedDir, `${sessionId}${suffix}`))
        if (st.isFile() && !st.isSymbolicLink()) {
          total += st.size
          found = true
        }
      } catch { /* optional companion file */ }
    }
    return found ? total : undefined
  }
}

/** Convenience single-session disk size lookup for Antigravity (`conversations/<id>.db` + wal/shm). */
export function estimateAgySessionSizeBytes(def: AcpAgentDef, sessionId: string): number | undefined {
  return createAgySessionSizeEstimator(def)(sessionId)
}
