/**
 * Focused tests for Session management enhancements:
 * - `agent/session-delete-batch`: shared probe reuse, per-item fault isolation, archived/orphan/DSH counters,
 * - `agent/session-archive-dsh`: archiving unarchived linked DSH conversations and refusing live sessions,
 * - `agent/session-list` with `allDirectories: true`: cross-project disk & ACP scans, linked DSH titles, sizeBytes & preview,
 * - RPC dispatch validation for new endpoints,
 * - pure panel helpers (sorting, age filtering, orphan bucket, selection math, range selection).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchRpc, EventHub, parseCodeBuddyTranscriptLine, type AcpManager } from '../src/impl.ts'
import { listCodeBuddySessionsOnDisk } from '../src/bridge/codebuddy-session-disk.ts'
import { createAgySessionSizeEstimator, createDshArchiveHost, createDshSessionTitlesLookup } from '../src/bridge/session-admin-helpers.ts'
import { SessionAdminService, type SessionAdminFallbacks, type SessionAdminHost } from '../src/bridge/session-admin-service.ts'
import type { AgentBridge } from '../src/bridge/agent-bridge.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import type { AcpAgentDef, NativeSessionItemView, NativeSessionRow } from '../src/protocol.ts'
import {
  countSessionBuckets,
  filterNativeSessions,
  selectableRangeIds,
  sortNativeSessions,
  summarizeSelection,
  totalKnownSizeBytes,
} from '../src/client/panel/native-sessions-helpers.ts'

const tempDirs: string[] = []
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

function makeBatchService(opts: {
  kind?: 'acp' | 'codebuddy'
  rows?: NativeSessionRow[]
  local?: Array<Record<string, unknown>>
  existence?: Record<string, 'present' | 'archived' | 'absent' | 'unknown'>
  titles?: Record<string, string>
  canArchiveDsh?: boolean
  canDeleteArchivedDsh?: boolean
  failDeleteIds?: ReadonlySet<string>
} = {}) {
  const cwd = makeTempDir('ntr-sa-batch-')
  const kind = opts.kind ?? 'acp'
  const def = (
    kind === 'codebuddy'
      ? { id: 'a1', command: 'codebuddy', args: ['--acp'], cwd }
      : { id: 'a1', command: 'pi', args: ['--acp'], cwd }
  ) as unknown as AcpAgentDef
  const existence = opts.existence ?? {}
  const archivedCalls: string[][] = []
  const deletedDshCalls: string[][] = []
  const deleteWireCalls: string[] = []
  const listWireInputs: Array<{ cwd?: string; cursor?: string }> = []
  const bridge = {
    initResult: {
      agentCapabilities: {
        sessionCapabilities: kind === 'acp' ? { list: {}, delete: {} } : {},
      },
    },
    listAgentSessions: vi.fn(async (input: { cwd?: string; cursor?: string }) => {
      listWireInputs.push(input)
      return { sessions: opts.rows ?? [] }
    }),
    deleteAgentSession: vi.fn(async (sessionId: string) => {
      deleteWireCalls.push(sessionId)
      if (opts.failDeleteIds?.has(sessionId) === true) throw new Error(`boom ${sessionId}`)
    }),
  }
  const host: SessionAdminHost = {
    defOf: id => id === 'a1' ? def : undefined,
    isAgentDeleted: () => false,
    liveBridgeCaps: () => undefined,
    cachedBridgeCaps: () => kind === 'acp' ? { list: true, delete: true } : undefined,
    probeBridge: vi.fn(() => bridge as unknown as AgentBridge),
    releaseProbe: vi.fn(),
    localSessions: () => (opts.local ?? []) as unknown as LiveSession[],
    advisorOwnership: () => 'none',
    beginDshSessionExistenceCheck: () => async (id: string) => existence[id] ?? 'absent',
    canDeleteArchivedDsh: () => opts.canDeleteArchivedDsh === true,
    deleteArchivedDsh: vi.fn(async ids => {
      deletedDshCalls.push([...ids])
      return { deleted: [...ids], failed: [], cleanupFailures: [] }
    }),
    lookupDshSessionTitles: async ids => {
      const map = new Map<string, string>()
      for (const id of ids) {
        const title = opts.titles?.[id]
        if (title !== undefined) map.set(id, title)
      }
      return map
    },
    canArchiveDsh: () => opts.canArchiveDsh === true,
    archiveDsh: vi.fn(async ids => {
      archivedCalls.push([...ids])
      return { archived: [...ids], alreadyArchived: [] }
    }),
    knownCwds: () => [cwd],
    pruneOrphanRecords: vi.fn(() => 1),
    invalidateAdvisorBinding: vi.fn(),
    hub: new EventHub(),
  }
  const fallbacks: SessionAdminFallbacks = {
    listCodeBuddyDisk: vi.fn(async (_def, qCwd) => {
      listWireInputs.push({ ...(qCwd === undefined ? {} : { cwd: qCwd }) })
      return { sessions: opts.rows ?? [] }
    }),
    deleteCodeBuddyDisk: vi.fn(async (_def, id) => {
      deleteWireCalls.push(id)
      if (opts.failDeleteIds?.has(id) === true) throw new Error(`disk boom ${id}`)
    }),
    deleteAgyClean: vi.fn(async () => {}),
  }
  return { service: new SessionAdminService(host, fallbacks), host, bridge, fallbacks, cwd, archivedCalls, deletedDshCalls, deleteWireCalls, listWireInputs }
}

describe('SessionAdminService batch delete, allDirectories, titles, and archiveLinkedDsh', () => {
  it('reuses ONE ACP probe bridge across a batch delete and isolates per-item failures', async () => {
    const env = makeBatchService({
      local: [
        { sessionId: 'loc-live', agentId: 'a1', acpSessionId: 's-live', dshSessionId: 'dsh-live', lifecycle: 'live' },
        { sessionId: 'loc-arch', agentId: 'a1', acpSessionId: 's-arch', dshSessionId: 'dsh-arch', lifecycle: 'parked' },
        { sessionId: 'loc-orphan', agentId: 'a1', acpSessionId: 's-orphan', dshSessionId: 'dsh-gone', lifecycle: 'parked' },
      ],
      existence: { 'dsh-arch': 'archived', 'dsh-gone': 'absent' },
      canDeleteArchivedDsh: true,
      failDeleteIds: new Set(['s-err']),
    })
    const result = await env.service.deleteBatch(
      'a1',
      ['s-free', 's-live', 's-arch', 's-orphan', 's-err', 's-free'],
      { allowArchived: true, deleteArchivedDsh: true },
    )
    expect(result.deleted).toEqual(['s-free', 's-arch', 's-orphan'])
    expect(result.cleanedOrphans).toBe(1)
    expect(result.unlinkedArchived).toBe(1)
    expect(result.deletedArchivedDshCount).toBe(1)
    expect(result.failed.map(f => ({ id: f.sessionId, code: f.code }))).toEqual([
      { id: 's-live', code: 'session_in_use' },
      { id: 's-err', code: 'session_delete_failed' },
    ])
    // Only ONE probe acquired and released for the entire batch (s-free, s-arch, s-orphan, s-err).
    expect(env.host.probeBridge).toHaveBeenCalledTimes(1)
    expect(env.host.releaseProbe).toHaveBeenCalledTimes(1)
    expect(env.deleteWireCalls).toEqual(['s-free', 's-arch', 's-orphan', 's-err'])
  })

  it('lists across all directories when allDirectories is true and attaches linked DSH titles', async () => {
    const env = makeBatchService({
      rows: [
        { sessionId: 's-1', cwd: '/proj-a', title: 'Task A' },
        { sessionId: 's-2', cwd: '/proj-b', title: 'Task B' },
      ],
      local: [
        { sessionId: 'loc-1', agentId: 'a1', acpSessionId: 's-1', dshSessionId: 'dsh-1', lifecycle: 'parked' },
      ],
      existence: { 'dsh-1': 'present' },
      titles: { 'dsh-1': 'Fix build pipeline' },
      canArchiveDsh: true,
    })
    const result = await env.service.list('a1', { allDirectories: true })
    expect(result.allDirectories).toBe(true)
    expect(result.cwd).toBe('')
    expect(result.canArchiveDsh).toBe(true)
    expect(result.supportsAllDirectories).toBe(true)
    expect(env.listWireInputs).toEqual([{}])
    expect(result.sessions[0]?.owner?.linkedDshSessions).toEqual([
      { dshSessionId: 'dsh-1', title: 'Fix build pipeline', state: 'present' },
    ])
  })

  it('archives unarchived linked DSH conversations for parked sessions and refuses live sessions', async () => {
    const env = makeBatchService({
      local: [
        { sessionId: 'loc-p', agentId: 'a1', acpSessionId: 's-present', dshSessionId: 'dsh-p', lifecycle: 'parked' },
        { sessionId: 'loc-l', agentId: 'a1', acpSessionId: 's-live', dshSessionId: 'dsh-l', lifecycle: 'live' },
      ],
      existence: { 'dsh-p': 'present' },
      canArchiveDsh: true,
    })
    const archived = await env.service.archiveLinkedDsh('a1', 's-present')
    expect(archived).toEqual({ archived: ['dsh-p'], alreadyArchived: [] })
    expect(env.archivedCalls).toEqual([['dsh-p']])
    await expect(env.service.archiveLinkedDsh('a1', 's-live')).rejects.toMatchObject({ code: 'session_in_use' })
  })

  it('returns partial deleteBatch report if the agent is deleted mid-batch and maps active archive errors to session_in_use', async () => {
    let deletedAgent = false
    const cwd = makeTempDir('ntr-sa-mid-')
    const def = { id: 'a1', command: 'pi', args: ['--acp'], cwd } as unknown as AcpAgentDef
    const bridge = {
      initResult: { agentCapabilities: { sessionCapabilities: { list: {}, delete: {} } } },
      listAgentSessions: vi.fn(async () => ({ sessions: [] })),
      deleteAgentSession: vi.fn(async (id: string) => {
        if (id === 's-1') deletedAgent = true
      }),
    }
    const activeErr = new Error('session is open in workspace')
    activeErr.name = 'WorkspaceActiveSessionError'
    const host: SessionAdminHost = {
      defOf: id => id === 'a1' && !deletedAgent ? def : undefined,
      isAgentDeleted: () => deletedAgent,
      liveBridgeCaps: () => undefined,
      cachedBridgeCaps: () => ({ list: true, delete: true }),
      probeBridge: vi.fn(() => bridge as unknown as AgentBridge),
      releaseProbe: vi.fn(),
      localSessions: () => [{ sessionId: 'l1', agentId: 'a1', acpSessionId: 's-p', dshSessionId: 'dsh-p', lifecycle: 'parked' }] as unknown as LiveSession[],
      advisorOwnership: () => 'none',
      beginDshSessionExistenceCheck: () => async () => 'present',
      canDeleteArchivedDsh: () => false,
      deleteArchivedDsh: vi.fn(async () => ({ deleted: [], failed: [], cleanupFailures: [] })),
      canArchiveDsh: () => true,
      archiveDsh: vi.fn(async () => { throw activeErr }),
      knownCwds: () => [cwd],
      pruneOrphanRecords: vi.fn(() => 0),
      invalidateAdvisorBinding: vi.fn(),
      hub: new EventHub(),
    }
    const svc = new SessionAdminService(host)
    await expect(svc.archiveLinkedDsh('a1', 's-p')).rejects.toMatchObject({ code: 'session_in_use' })
    const batch = await svc.deleteBatch('a1', ['s-1', 's-2', 's-3'])
    expect(batch.deleted).toEqual(['s-1'])
    expect(batch.failed.map(f => ({ id: f.sessionId, code: f.code }))).toEqual([
      { id: 's-2', code: 'unknown_agent' },
      { id: 's-3', code: 'unknown_agent' },
    ])
  })

  it('estimates Antigravity disk sizes across .db + .db-wal + .db-shm and rejects unsafe session ids', () => {
    const root = makeTempDir('ntr-agy-size-')
    const convDir = join(root, 'conversations')
    mkdirSync(convDir, { recursive: true })
    writeFileSync(join(convDir, 'agy-1.db'), Buffer.alloc(1000))
    writeFileSync(join(convDir, 'agy-1.db-wal'), Buffer.alloc(250))
    writeFileSync(join(convDir, 'agy-1.db-shm'), Buffer.alloc(50))
    const def = { id: 'agy', command: 'agy', args: ['acp', '--app-data-dir', root], cwd: root } as unknown as AcpAgentDef
    const estimator = createAgySessionSizeEstimator(def)
    expect(estimator('agy-1')).toBe(1300)
    expect(estimator('missing-id')).toBeUndefined()
    expect(estimator('../escape')).toBeUndefined()
  })
})

describe('CodeBuddy disk allDirectories, sizeBytes, and preview extraction', () => {
  it('extracts preview from first human user line and supports all-directory disk scanning with sizes', async () => {
    const parsed = parseCodeBuddyTranscriptLine(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '  Refactor   the router  ' }] } }))
    expect(parsed.preview).toBe('Refactor the router')

    const configDir = makeTempDir('ntr-cb-disk-')
    const p1 = join(configDir, 'projects', 'proj1')
    const p2 = join(configDir, 'projects', 'proj2')
    mkdirSync(p1, { recursive: true })
    mkdirSync(p2, { recursive: true })
    const cwdA = makeTempDir('ntr-cb-cwda-')
    const cwdB = makeTempDir('ntr-cb-cwdb-')
    writeFileSync(join(p1, 'cb-a.jsonl'), [
      JSON.stringify({ type: 'session-meta', sessionId: 'cb-a', cwd: cwdA }),
      JSON.stringify({ type: 'ai-title', aiTitle: 'Alpha' }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Hello from Alpha' } }),
    ].join('\n'))
    writeFileSync(join(p2, 'cb-b.jsonl'), [
      JSON.stringify({ type: 'session-meta', sessionId: 'cb-b', cwd: cwdB }),
      JSON.stringify({ type: 'user', content: 'Hello from Beta' }),
    ].join('\n'))
    const def = { id: 'cb', command: 'codebuddy', args: ['--acp'], cwd: cwdA, env: { CODEBUDDY_CONFIG_DIR: configDir } } as unknown as AcpAgentDef
    const all = await listCodeBuddySessionsOnDisk(def, undefined, { ...process.env, CODEBUDDY_CONFIG_DIR: configDir })
    expect(all.sessions.map(s => s.sessionId).sort()).toEqual(['cb-a', 'cb-b'])
    const rowA = all.sessions.find(s => s.sessionId === 'cb-a')!
    expect(rowA.title).toBe('Alpha')
    expect(rowA.preview).toBe('Hello from Alpha')
    expect(rowA.sizeBytes).toBeGreaterThan(0)
    const filtered = await listCodeBuddySessionsOnDisk(def, cwdA, { ...process.env, CODEBUDDY_CONFIG_DIR: configDir })
    expect(filtered.sessions.map(s => s.sessionId)).toEqual(['cb-a'])
  })
})

describe('Session admin host helpers and RPC dispatch validation', () => {
  it('reads title snapshots best-effort and archives idempotently', async () => {
    const lookup = createDshSessionTitlesLookup({
      sessionQuery: {
        readTitleSnapshots: async () => [
          { status: 'fulfilled', sessionId: 's1', value: { title: { title: 'My Chat' } } },
          { status: 'rejected', sessionId: 's2' },
        ],
      },
    })
    const map = await lookup(['s1', 's2'])
    expect(map.get('s1')).toBe('My Chat')
    expect(map.has('s2')).toBe(false)

    const archivedIds = ['s-old']
    const archiveHost = createDshArchiveHost({
      archivedSessionIds: archivedIds,
      archiveSession: async id => { archivedIds.push(id) },
    })
    expect(archiveHost.supported).toBe(true)
    await expect(archiveHost.archive(['s-old', 's-new'])).resolves.toEqual({ archived: ['s-new'], alreadyArchived: ['s-old'] })
  })

  it('validates agent/session-delete-batch, agent/session-archive-dsh, and allDirectories in dispatchRpc', async () => {
    const deleteAgentSessionsBatch = vi.fn(async () => ({ deleted: ['a'], failed: [], cleanedOrphans: 0, unlinkedArchived: 0, deletedArchivedDshCount: 0 }))
    const archiveAgentSessionDsh = vi.fn(async () => ({ archived: ['d1'], alreadyArchived: [] }))
    const listAgentSessions = vi.fn(async () => ({ agentId: 'm', cwd: '', allDirectories: true, sessions: [], canList: true, canDelete: true }))
    const manager = { deleteAgentSessionsBatch, archiveAgentSessionDsh, listAgentSessions } as unknown as AcpManager

    await expect(dispatchRpc(manager, 'agent/session-list', { agentId: 'm', allDirectories: true })).resolves.toMatchObject({ ok: true })
    expect(listAgentSessions).toHaveBeenCalledWith('m', { allDirectories: true })
    await expect(dispatchRpc(manager, 'agent/session-list', { agentId: 'm', allDirectories: 'yes' })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })

    await expect(dispatchRpc(manager, 'agent/session-delete-batch', { agentId: 'm', sessionIds: [] })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'agent/session-delete-batch', { agentId: 'm', sessionIds: ['a'], deleteArchivedDsh: true })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'agent/session-delete-batch', { agentId: 'm', sessionIds: ['a'], allowArchived: true, deleteArchivedDsh: true })).resolves.toMatchObject({ ok: true })
    expect(deleteAgentSessionsBatch).toHaveBeenCalledWith('m', ['a'], { allowArchived: true, deleteArchivedDsh: true })

    await expect(dispatchRpc(manager, 'agent/session-archive-dsh', { agentId: 'm', sessionId: 's1', dshSessionIds: ['d1'] })).resolves.toMatchObject({ ok: true })
    expect(archiveAgentSessionDsh).toHaveBeenCalledWith('m', 's1', ['d1'])
    await expect(dispatchRpc(manager, 'agent/session-archive-dsh', { agentId: 'm', sessionId: 's1', dshSessionIds: [] })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
  })
})

describe('Native sessions pure helpers (sorting, age filter, orphan bucket, selection math)', () => {
  const now = Date.parse('2026-06-01T00:00:00Z')
  const sample: NativeSessionItemView[] = [
    { sessionId: 's1', cwd: '/proj-a', title: 'Beta', updatedAt: '2026-05-31T00:00:00Z', sizeBytes: 500, deletable: true },
    { sessionId: 's2', cwd: '/proj-b', title: 'Alpha', updatedAt: '2026-05-15T00:00:00Z', sizeBytes: 4000, deletable: true, owner: { kind: 'chat', state: 'parked', hostSession: 'absent' } },
    { sessionId: 's3', cwd: '/proj-a', title: 'Gamma', updatedAt: '2026-04-01T00:00:00Z', sizeBytes: 2000, deletable: false, deleteBlockReason: 'owner_archived', owner: { kind: 'chat', state: 'parked', hostSession: 'archived', linkedDshSessions: [{ dshSessionId: 'dsh-3', title: 'Release notes', state: 'archived' }] } },
    { sessionId: 's4', cwd: '/proj-a', title: 'Delta', updatedAt: '2026-05-30T00:00:00Z', deletable: false, deleteBlockReason: 'session_in_use', owner: { kind: 'chat', state: 'live' } },
  ]

  it('counts orphan bucket separately and filters by age, path, and linked DSH title', () => {
    expect(countSessionBuckets(sample, true)).toEqual({ all: 4, deletable: 2, orphan: 1, archived: 1, blocked: 1 })
    expect(filterNativeSessions(sample, 'orphan', '', true, 'all', now).map(r => r.sessionId)).toEqual(['s2'])
    expect(filterNativeSessions(sample, 'all', '', true, '7d', now).map(r => r.sessionId)).toEqual(['s2', 's3'])
    expect(filterNativeSessions(sample, 'all', '', true, '30d', now).map(r => r.sessionId)).toEqual(['s3'])
    expect(filterNativeSessions(sample, 'all', 'proj-b', true, 'all', now).map(r => r.sessionId)).toEqual(['s2'])
    expect(filterNativeSessions(sample, 'all', 'release notes', true, 'all', now).map(r => r.sessionId)).toEqual(['s3'])
  })

  it('sorts by newest, oldest, title, and largest, and computes selection breakdown & Shift range', () => {
    expect(sortNativeSessions(sample, 'newest').map(r => r.sessionId)).toEqual(['s1', 's4', 's2', 's3'])
    expect(sortNativeSessions(sample, 'oldest').map(r => r.sessionId)).toEqual(['s3', 's2', 's4', 's1'])
    expect(sortNativeSessions(sample, 'title').map(r => r.sessionId)).toEqual(['s2', 's1', 's4', 's3'])
    expect(sortNativeSessions(sample, 'largest').map(r => r.sessionId)).toEqual(['s2', 's3', 's1', 's4'])
    expect(totalKnownSizeBytes(sample)).toBe(6500)
    expect(summarizeSelection(sample, new Set(['s1', 's3', 's4']), true)).toEqual({
      ids: ['s1', 's3'],
      total: 2,
      deletableCount: 1,
      archivedCount: 1,
      knownSizeBytes: 2500,
    })
    // Shift-click skips non-selectable s4 when ranging across sample.
    expect(selectableRangeIds(sample, 's1', 's4', true)).toEqual(['s1', 's2', 's3'])
  })
})
