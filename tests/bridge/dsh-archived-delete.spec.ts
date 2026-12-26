/**
 * Host-side deletion of archived DSH conversations: the persistence
 * reservation, archive-set cleanup and workspace-account cleanup are one
 * ordered operation behind `createDshArchivedDeleteHost`.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  createDshArchivedDeleteHost,
  dshArchivedDeleteSupported,
  type DshArchivedDeleteServices,
  type DshDeletionReservationLike,
} from '../../src/bridge/dsh-archived-delete.ts'

const ownedError = () => Object.assign(new Error('session is already owned'), { name: 'SessionAlreadyOwnedError' })

function makeWorld(options: {
  capabilitiesDelete?: unknown
  archive?: string[]
  workspaces?: string[]
  failDelete?: ReadonlySet<string>
  failReserve?: ReadonlySet<string>
  failUnarchive?: ReadonlySet<string>
  failDetach?: ReadonlySet<string>
  reserveError?: unknown
  afterReserve?: (sessionId: string) => void
} = {}) {
  const archived = new Set(options.archive ?? ['dsh-a', 'dsh-b'])
  const workspaces = (options.workspaces ?? ['dsh-a']).map(id => ({
    accounts: vi.fn((sessionId: string) => sessionId === id),
    detachSession: vi.fn(async () => {
      order.push(`detach:${id}`)
      if (options.failDetach?.has(id) === true) throw new Error('detach failed')
    }),
  }))
  const order: string[] = []
  const reservations = new Map<string, DshDeletionReservationLike & { release: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> }>()
  const persistence = {
    capabilities: () => ({ delete: options.capabilitiesDelete ?? true }),
    reserveDeletion: vi.fn(async (sessionId: string) => {
      order.push(`reserve:${sessionId}`)
      if (options.failReserve?.has(sessionId) === true) throw options.reserveError ?? new Error('lock failed')
      options.afterReserve?.(sessionId)
      const reservation = {
        delete: vi.fn(async () => {
          order.push(`delete:${sessionId}`)
          if (options.failDelete?.has(sessionId) === true) throw new Error('delete failed')
        }),
        release: vi.fn(async () => { order.push(`release:${sessionId}`) }),
      }
      reservations.set(sessionId, reservation)
      return reservation
    }),
  }
  const workspaceRegistry = {
    get archivedSessionIds(): string[] { return [...archived] },
    unarchiveSession: vi.fn(async (sessionId: string) => {
      order.push(`unarchive:${sessionId}`)
      if (options.failUnarchive?.has(sessionId) === true) throw new Error('unarchive failed')
      archived.delete(sessionId)
    }),
    list: () => workspaces,
  }
  const services: DshArchivedDeleteServices = { sessionPersistence: persistence, workspaceRegistry }
  return { services, archived, workspaces, reservations, order, persistence, workspaceRegistry }
}

describe('dshArchivedDeleteSupported', () => {
  it('needs persistence deletion plus the archive-set and workspace cleanup seams', () => {
    const { services } = makeWorld()
    expect(dshArchivedDeleteSupported(services)).toBe(true)
    expect(dshArchivedDeleteSupported({ ...services, sessionPersistence: { ...services.sessionPersistence, capabilities: () => ({ delete: false }) } })).toBe(false)
    expect(dshArchivedDeleteSupported({ ...services, sessionPersistence: { capabilities: () => ({ delete: true }) } })).toBe(false)
    expect(dshArchivedDeleteSupported({ ...services, workspaceRegistry: { archivedSessionIds: [], list: () => [] } })).toBe(false)
    expect(dshArchivedDeleteSupported({ sessionPersistence: services.sessionPersistence })).toBe(false)
    expect(dshArchivedDeleteSupported({ ...services, sessionPersistence: { ...services.sessionPersistence, capabilities: () => { throw new Error('boom') } } })).toBe(false)
  })
})

describe('createDshArchivedDeleteHost', () => {
  it('locks every conversation before deleting, then clears archive set and workspace accounts', async () => {
    const world = makeWorld({ workspaces: ['dsh-a', 'dsh-b'] })
    const host = createDshArchivedDeleteHost(world.services)
    expect(host.supported).toBe(true)
    const report = await host.delete(['dsh-a', 'dsh-b', 'dsh-a'])

    expect(report).toEqual({ deleted: ['dsh-a', 'dsh-b'], failed: [], cleanupFailures: [] })
    expect(world.archived.size).toBe(0)
    expect(world.workspaceRegistry.unarchiveSession).toHaveBeenCalledTimes(2)
    expect(world.workspaces[0]?.detachSession).toHaveBeenCalledWith('dsh-a')
    expect(world.workspaces[1]?.detachSession).toHaveBeenCalledWith('dsh-b')
    // Both write reservations exist before the first stored log is removed.
    expect(world.order.slice(0, 2)).toEqual(['reserve:dsh-a', 'reserve:dsh-b'])
    expect(world.order.indexOf('delete:dsh-a')).toBeGreaterThan(1)
    expect(world.order.indexOf('detach:dsh-a')).toBeLessThan(world.order.indexOf('unarchive:dsh-a'))
    expect(world.order.indexOf('detach:dsh-b')).toBeLessThan(world.order.indexOf('unarchive:dsh-b'))
    for (const reservation of world.reservations.values()) expect(reservation.release).toHaveBeenCalledTimes(1)
  })

  it('refuses ids that are no longer archived and touches nothing', async () => {
    const world = makeWorld({ archive: ['dsh-a'] })
    const host = createDshArchivedDeleteHost(world.services)
    await expect(host.delete(['dsh-gone'])).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(world.persistence.reserveDeletion).not.toHaveBeenCalled()
  })

  it('releases earlier reservations and deletes nothing when a later lock fails', async () => {
    const world = makeWorld({ failReserve: new Set(['dsh-b']) })
    const host = createDshArchivedDeleteHost(world.services)
    await expect(host.delete(['dsh-a', 'dsh-b'])).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(world.reservations.get('dsh-a')?.release).toHaveBeenCalledTimes(1)
    expect(world.reservations.get('dsh-a')?.delete).not.toHaveBeenCalled()
    expect(world.archived.has('dsh-a')).toBe(true)
  })

  it('answers session_in_use when an archived conversation still has an active writer', async () => {
    const world = makeWorld({ failReserve: new Set(['dsh-a']), reserveError: ownedError() })
    const host = createDshArchivedDeleteHost(world.services)
    await expect(host.delete(['dsh-a'])).rejects.toMatchObject({ code: 'session_in_use' })
    expect(world.archived.has('dsh-a')).toBe(true)
  })

  it('reports a failed log delete without clearing that conversation archive entry', async () => {
    const world = makeWorld({ failDelete: new Set(['dsh-b']), workspaces: ['dsh-a', 'dsh-b'] })
    const host = createDshArchivedDeleteHost(world.services)
    const report = await host.delete(['dsh-a', 'dsh-b'])
    expect(report.deleted).toEqual(['dsh-a'])
    expect(report.failed).toEqual([{ sessionId: 'dsh-b', message: 'delete failed' }])
    expect(world.archived.has('dsh-b')).toBe(true)
    expect(world.workspaceRegistry.unarchiveSession).not.toHaveBeenCalledWith('dsh-b')
    expect(world.reservations.get('dsh-b')?.release).toHaveBeenCalledTimes(1)
  })

  it('surfaces archive-set and workspace cleanup failures after the log is gone', async () => {
    const world = makeWorld({
      failUnarchive: new Set(['dsh-a']),
      failDetach: new Set(['dsh-b']),
      workspaces: ['dsh-a', 'dsh-b'],
    })
    const host = createDshArchivedDeleteHost(world.services)
    const report = await host.delete(['dsh-a', 'dsh-b'])
    expect(report.deleted).toEqual(['dsh-a', 'dsh-b'])
    expect(report.failed).toEqual([])
    expect(report.cleanupFailures).toEqual([
      { sessionId: 'dsh-a', message: 'archive set: unarchive failed' },
      { sessionId: 'dsh-b', message: 'workspace account: detach failed' },
    ])
    // A failed detach deliberately keeps the archive entry: hidden beats resurrected.
    expect(world.archived.has('dsh-b')).toBe(true)
    expect(world.workspaceRegistry.unarchiveSession).not.toHaveBeenCalledWith('dsh-b')
  })

  it('re-checks the archive set after locking and deletes nothing when an id was unarchived meanwhile', async () => {
    let world!: ReturnType<typeof makeWorld>
    world = makeWorld({ afterReserve: id => { if (id === 'dsh-a') world.archived.delete('dsh-b') } })
    const host = createDshArchivedDeleteHost(world.services)
    await expect(host.delete(['dsh-a', 'dsh-b'])).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(world.reservations.get('dsh-a')?.delete).not.toHaveBeenCalled()
    expect(world.reservations.get('dsh-b')?.delete).not.toHaveBeenCalled()
    expect(world.reservations.get('dsh-a')?.release).toHaveBeenCalledTimes(1)
    expect(world.reservations.get('dsh-b')?.release).toHaveBeenCalledTimes(1)
  })

  it('fails closed when the archive-set getter throws before the registry is started', () => {
    const { services } = makeWorld()
    Object.defineProperty(services.workspaceRegistry!, 'archivedSessionIds', {
      configurable: true,
      get() { throw new Error('workspace registry is not started yet') },
    })
    expect(dshArchivedDeleteSupported(services)).toBe(false)
    expect(createDshArchivedDeleteHost(services).supported).toBe(false)
  })

  it('falls back to workspace.sessionIds when accounts() is unavailable', async () => {
    const world = makeWorld({ workspaces: ['dsh-a'] })
    Object.assign(world.workspaces[0]!, { accounts: undefined, sessionIds: ['dsh-a'] })
    const host = createDshArchivedDeleteHost(world.services)
    await expect(host.delete(['dsh-a'])).resolves.toMatchObject({ deleted: ['dsh-a'], cleanupFailures: [] })
    expect(world.workspaces[0]?.detachSession).toHaveBeenCalledWith('dsh-a')
    expect(world.archived.has('dsh-a')).toBe(false)
  })

  it('rejects a host without the delete seams and treats an empty request as a no-op', async () => {
    const unsupported = createDshArchivedDeleteHost({})
    expect(unsupported.supported).toBe(false)
    await expect(unsupported.delete(['dsh-a'])).rejects.toMatchObject({ code: 'session_delete_unsupported' })
    const world = makeWorld()
    await expect(createDshArchivedDeleteHost(world.services).delete([])).resolves.toEqual({ deleted: [], failed: [], cleanupFailures: [] })
    expect(world.persistence.reserveDeletion).not.toHaveBeenCalled()
  })
})
