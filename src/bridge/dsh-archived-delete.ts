/**
 * Host-side deletion of archived DSH conversations.
 *
 * DSH has no UI-facing session delete; only its session-persistence seam
 * supports one (`capabilities().delete` + `reserveDeletion`). The archive set
 * and the workspace account are separate host state and must be cleared with
 * `detachSession` then `unarchiveSession` — detach first so a failure between
 * the two writes leaves the id hidden in the archive set, never visible as an
 * active conversation whose log is already gone. This module keeps that
 * orchestration behind a small structural seam so the session-admin service
 * never imports the host packages and tests can drive it with plain objects.
 */

import { AcpError } from '../impl.ts'
import { describeError } from './errors.ts'

/** The held write reservation one archived DSH conversation returns. */
export interface DshDeletionReservationLike {
  delete(): Promise<void>
  release(): Promise<void>
}

/** Structural view of `ctx.sessionPersistence`'s deletion surface. */
export interface DshSessionStorageLike {
  capabilities?: () => { readonly delete?: unknown } | undefined
  reserveDeletion?: (sessionId: string) => Promise<DshDeletionReservationLike>
}

/** Structural view of the workspace entity fields the cleanup needs. */
export interface DshWorkspaceAccountLike {
  accounts?: (sessionId: string) => boolean
  /** Fallback membership read for hosts before `accounts()` existed. */
  sessionIds?: readonly unknown[]
  detachSession?: (sessionId: string) => Promise<void>
}

/** Structural view of `workspaceRegistry`'s archive set and session cleanup. */
export interface DshWorkspaceRegistryLike {
  archivedSessionIds?: readonly unknown[]
  unarchiveSession?: (sessionId: string) => Promise<void>
  list?: () => readonly DshWorkspaceAccountLike[]
}

export interface DshArchivedDeleteServices {
  sessionPersistence?: DshSessionStorageLike
  workspaceRegistry?: DshWorkspaceRegistryLike
}

export interface DshArchivedDeleteFailure {
  sessionId: string
  message: string
}

export interface DshArchivedDeleteReport {
  /** Ids whose stored log was deleted (archive/workspace cleanup may still be pending). */
  deleted: string[]
  /** Ids whose deletion did not happen; the caller leaves the agent session untouched. */
  failed: DshArchivedDeleteFailure[]
  /** The log is gone but one or more host memberships could not be cleared. */
  cleanupFailures: DshArchivedDeleteFailure[]
}

export interface DshArchivedDeleteHost {
  /** Whether this host exposes the persistence deletion + archive cleanup seams. */
  readonly supported: boolean
  /**
   * Delete the given archived DSH conversations. Every write lock is taken
   * before the first log is removed, so an already-open conversation refuses
   * the whole call without deleting anything.
   */
  delete(sessionIds: readonly string[]): Promise<DshArchivedDeleteReport>
}

/** Whether the host has both halves of a complete archived-conversation delete. */
export function dshArchivedDeleteSupported(services: DshArchivedDeleteServices): boolean {
  const persistence = services.sessionPersistence
  if (persistence === undefined || typeof persistence.reserveDeletion !== 'function') return false
  try {
    if (persistence.capabilities?.()?.delete !== true) return false
  } catch {
    return false
  }
  const registry = services.workspaceRegistry
  if (registry === undefined
    || typeof registry.unarchiveSession !== 'function'
    || typeof registry.list !== 'function') return false
  try {
    // The registry is registered before its domain starts and its getter throws
    // then; fail closed until the service is initialized.
    return Array.isArray(registry.archivedSessionIds)
  } catch {
    return false
  }
}

function uniqueIds(sessionIds: readonly string[]): string[] {
  return [...new Set(sessionIds)]
}

function isAlreadyOwned(error: unknown): boolean {
  return error instanceof Error && error.name === 'SessionAlreadyOwnedError'
}

function readArchivedIds(registry: DshWorkspaceRegistryLike): Set<string> {
  const ids = new Set<string>()
  for (const id of registry.archivedSessionIds ?? []) {
    if (typeof id === 'string') ids.add(id)
  }
  return ids
}

function archivedSetError(error: unknown): AcpError {
  return new AcpError('session_delete_failed', `acp: cannot read the DSH archive set: ${describeError(error)}`)
}

/** Build the per-request host face the native session delete talks to. */
export function createDshArchivedDeleteHost(services: DshArchivedDeleteServices): DshArchivedDeleteHost {
  return {
    get supported(): boolean { return dshArchivedDeleteSupported(services) },
    async delete(rawIds: readonly string[]): Promise<DshArchivedDeleteReport> {
      if (!dshArchivedDeleteSupported(services)) {
        throw new AcpError('session_delete_unsupported', 'acp: this host cannot delete archived DSH conversations')
      }
      const report: DshArchivedDeleteReport = { deleted: [], failed: [], cleanupFailures: [] }
      const ids = uniqueIds(rawIds)
      if (ids.length === 0) return report
      const persistence = services.sessionPersistence!
      const registry = services.workspaceRegistry!
      let archived: Set<string>
      try { archived = readArchivedIds(registry) } catch (error) { throw archivedSetError(error) }
      for (const id of ids) {
        if (!archived.has(id)) {
          throw new AcpError('session_delete_failed', `acp: DSH conversation "${id}" is no longer archived; refresh the list and try again`)
        }
      }

      const held: Array<{ sessionId: string; reservation: DshDeletionReservationLike }> = []
      const releaseHeld = async (): Promise<void> => {
        for (const entry of held.reverse()) {
          try { await entry.reservation.release() } catch { /* the delete result is already settled */ }
        }
      }
      try {
        for (const id of ids) {
          try {
            held.push({ sessionId: id, reservation: await persistence.reserveDeletion!(id) })
          } catch (error) {
            if (isAlreadyOwned(error)) {
              throw new AcpError('session_in_use', `acp: DSH conversation "${id}" is still in use by an active writer; close it or restart DSH, then try again`)
            }
            throw new AcpError('session_delete_failed', `acp: cannot lock archived DSH conversation "${id}": ${describeError(error)}`)
          }
        }
      } catch (error) {
        await releaseHeld()
        throw error
      }

      // Re-read after taking every lock: an unarchive in the meantime must not
      // turn this confirmed archived-only delete into deleting a live session.
      try {
        let stillArchived: Set<string>
        try { stillArchived = readArchivedIds(registry) } catch (error) { throw archivedSetError(error) }
        for (const id of ids) {
          if (!stillArchived.has(id)) {
            throw new AcpError('session_delete_failed', `acp: DSH conversation "${id}" is no longer archived; the delete was cancelled without removing anything`)
          }
        }
      } catch (error) {
        await releaseHeld()
        throw error
      }

      try {
        for (const { sessionId, reservation } of held) {
          try {
            await reservation.delete()
          } catch (error) {
            report.failed.push({ sessionId, message: describeError(error) })
            continue
          }
          report.deleted.push(sessionId)
          let detached = true
          // Detach BEFORE unarchiving: otherwise a failure between the two
          // host writes leaves the deleted conversation visible in the active
          // sidebar. Leaving it archived keeps it hidden.
          try {
            for (const workspace of registry.list!()) {
              let accounted = false
              try {
                accounted = typeof workspace.accounts === 'function'
                  ? workspace.accounts(sessionId) === true
                  : Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)
              } catch (error) {
                report.cleanupFailures.push({ sessionId, message: `workspace account: ${describeError(error)}` })
                detached = false
                continue
              }
              if (!accounted) continue
              if (typeof workspace.detachSession !== 'function') {
                report.cleanupFailures.push({ sessionId, message: 'workspace account: detachSession is unavailable' })
                detached = false
                continue
              }
              try {
                await workspace.detachSession(sessionId)
              } catch (error) {
                report.cleanupFailures.push({ sessionId, message: `workspace account: ${describeError(error)}` })
                detached = false
              }
            }
          } catch (error) {
            report.cleanupFailures.push({ sessionId, message: `workspace list: ${describeError(error)}` })
            detached = false
          }
          if (!detached) continue
          try {
            await registry.unarchiveSession!(sessionId)
          } catch (error) {
            report.cleanupFailures.push({ sessionId, message: `archive set: ${describeError(error)}` })
          }
        }
      } finally {
        await releaseHeld()
      }
      return report
    },
  }
}
