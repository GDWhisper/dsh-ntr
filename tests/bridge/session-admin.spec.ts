/**
 * Native session management (`session/list` / `session/delete`).
 *
 * This file starts with the bounded answer cleaning (pure) and grows into the
 * wire tests for the probe-scoped list / delete calls.
 */

import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventHub, Transcript, resolveSessionAdminCwd } from '../../src/impl.ts'
import { BridgeManager } from '../../src/bridge.ts'
import {
  SESSION_ADMIN_CURSOR_MAX,
  SESSION_ADMIN_CWDS_MAX,
  SESSION_ADMIN_CWD_MAX,
  SESSION_ADMIN_DIRS_MAX,
  SESSION_ADMIN_ID_MAX,
  SESSION_ADMIN_LIST_MAX,
  SESSION_ADMIN_TITLE_MAX,
  SESSION_ADMIN_UPDATED_MAX,
} from '../../src/protocol.ts'
import { sanitizeSessionListResult, raceSessionAdminTimeout } from '../../src/bridge/session-admin-ops.ts'
import type { AgentBridge } from '../../src/bridge/agent-bridge.ts'
import { AcpAdvisorBindingStore, type StoredAdvisorAcpBinding } from '../../src/bridge/advisor-acp-store.ts'
import { AdvisorAcpSessions } from '../../src/bridge/advisor-acp-session.ts'
import { AcpAdvisorAcpRunner } from '../../src/bridge/advisor-acp.ts'
import { routeBindingRegistry } from '../../src/bridge/registries.ts'
import { createDshSessionExistsProbe, describeNativeOwnership, SessionAdminService } from '../../src/bridge/session-admin-service.ts'
import { SessionRegistryService, type SessionRegistryHost } from '../../src/bridge/session-registry-service.ts'
import { freshSessionFacts } from '../../src/bridge/session-lifecycle.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'
import { def as mockDef } from './harness.ts'

describe('sanitizeSessionListResult', () => {
  const row = (extra: Record<string, unknown> = {}) => ({ sessionId: 's-1', cwd: '/work', ...extra })

  it('keeps the full documented row shape', () => {
    expect(sanitizeSessionListResult({
      sessions: [row({ title: 'T', updatedAt: '2026-01-01T00:00:00Z', additionalDirectories: ['/a', '/b'] })],
      nextCursor: 'next',
    })).toEqual({
      sessions: [{
        sessionId: 's-1',
        cwd: '/work',
        title: 'T',
        updatedAt: '2026-01-01T00:00:00Z',
        additionalDirectories: ['/a', '/b'],
      }],
      nextCursor: 'next',
    })
  })

  it('drops malformed rows without failing the page', () => {
    const answer = sanitizeSessionListResult({
      sessions: [
        null,
        'nope',
        {},
        { sessionId: '', cwd: '/work' },
        { sessionId: 'no-cwd' },
        { sessionId: 's-2', cwd: '' },
        row(),
      ],
    })
    expect(answer.sessions.map(entry => entry.sessionId)).toEqual(['s-1'])
  })

  it('bounds every field and truncates titles instead of dropping the row', () => {
    const answer = sanitizeSessionListResult({
      sessions: [row({
        title: 'x'.repeat(SESSION_ADMIN_TITLE_MAX + 10),
        updatedAt: 'y'.repeat(SESSION_ADMIN_UPDATED_MAX + 1),
        additionalDirectories: Array.from({ length: SESSION_ADMIN_DIRS_MAX + 5 }, (_, i) => `/d${String(i)}`),
      })],
      nextCursor: 'c'.repeat(SESSION_ADMIN_CURSOR_MAX + 1),
    })
    expect(answer.sessions[0]?.title).toHaveLength(SESSION_ADMIN_TITLE_MAX)
    expect(answer.sessions[0]?.updatedAt).toBeUndefined()
    expect(answer.sessions[0]?.additionalDirectories).toHaveLength(SESSION_ADMIN_DIRS_MAX)
    expect(answer.nextCursor).toBeUndefined()
  })

  it('drops rows with overlong ids or cwds', () => {
    const answer = sanitizeSessionListResult({
      sessions: [
        row({ sessionId: 'i'.repeat(SESSION_ADMIN_ID_MAX + 1) }),
        row({ cwd: 'c'.repeat(SESSION_ADMIN_CWD_MAX + 1) }),
        row(),
      ],
    })
    expect(answer.sessions.map(entry => entry.sessionId)).toEqual(['s-1'])
  })

  it('caps the page at the documented row limit', () => {
    const sessions = Array.from({ length: SESSION_ADMIN_LIST_MAX + 10 }, (_, i) => row({ sessionId: `s-${String(i)}` }))
    expect(sanitizeSessionListResult({ sessions }).sessions).toHaveLength(SESSION_ADMIN_LIST_MAX)
  })

  it('rejects an answer with no sessions array as session_list_failed', () => {
    expect(() => sanitizeSessionListResult({})).toThrow(expect.objectContaining({ code: 'session_list_failed' }))
    expect(() => sanitizeSessionListResult({ sessions: 'nope' })).toThrow(/session list/)
    expect(() => sanitizeSessionListResult(null)).toThrow(/no body/)
  })
})

describe('native session capabilities', () => {
  const paths = () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-session-admin-'))
    return { config: join(dir, 'agents.json'), catalog: join(dir, 'model-catalog.json') }
  }
  const readCatalog = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as {
    agents?: Record<string, { sessionCaps?: { list: boolean; delete: boolean } }>
  }

  it('records the initialize verdicts and persists them', async () => {
    const { config, catalog } = paths()
    const manager = new BridgeManager([
      { ...mockDef, env: { MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' } },
    ], new EventHub(), 500, config, catalog, false)
    try {
      expect(manager.catalog.sessionCapsOf('mock')).toBeUndefined()
      await manager.probeAgentModels('mock')
      expect(manager.catalog.sessionCapsOf('mock')).toEqual({ list: true, delete: true })
      expect(readCatalog(catalog).agents?.mock?.sessionCaps).toEqual({ list: true, delete: true })
    } finally {
      await manager.shutdownAll()
    }
  })

  it('serves the last known bits while down and refreshes them on the next initialize', async () => {
    const { config, catalog } = paths()
    const first = new BridgeManager([
      { ...mockDef, env: { MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' } },
    ], new EventHub(), 500, config, catalog, false)
    try {
      await first.probeAgentModels('mock')
    } finally {
      await first.shutdownAll()
    }

    // A cold boot reads the cache; no process may be needed to know this.
    const second = new BridgeManager([{ ...mockDef, env: {} }], new EventHub(), 500, config, catalog, false)
    try {
      expect(second.catalog.sessionCapsOf('mock')).toEqual({ list: true, delete: true })
      // The next REAL handshake is the authority: this mock declares neither.
      await second.probeAgentModels('mock')
      expect(second.catalog.sessionCapsOf('mock')).toEqual({ list: false, delete: false })
      expect(readCatalog(catalog).agents?.mock?.sessionCaps).toEqual({ list: false, delete: false })
    } finally {
      await second.shutdownAll()
    }
  })

  it('does not force a single-session agent to "unsupported"', async () => {
    const { config, catalog } = paths()
    const manager = new BridgeManager([
      { ...mockDef, id: 'codebuddy', env: { MOCK_SESSION_LIST: '1' } },
    ], new EventHub(), 500, config, catalog, false)
    try {
      await manager.probeAgentModels('codebuddy')
      expect(manager.catalog.sessionCapsOf('codebuddy')).toEqual({ list: true, delete: false })
    } finally {
      await manager.shutdownAll()
    }
  })

  it('drops the cache on forgetAgent and ignores half-written cache rows', async () => {
    const { config, catalog } = paths()
    writeFileSync(catalog, JSON.stringify({
      version: 3,
      agents: {
        half: { sessionCaps: { list: true } },
        ghost: { sessionCaps: { list: true, delete: true } },
      },
    }))
    const manager = new BridgeManager([mockDef], new EventHub(), 500, config, catalog, false)
    try {
      expect(manager.catalog.sessionCapsOf('half')).toBeUndefined()
      expect(manager.catalog.sessionCapsOf('ghost')).toEqual({ list: true, delete: true })
      manager.catalog.forgetAgent('ghost')
      expect(manager.catalog.sessionCapsOf('ghost')).toBeUndefined()
      expect(readCatalog(catalog).agents?.ghost?.sessionCaps).toBeUndefined()
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('native session wire calls', () => {
  type ProbeManager = {
    bridgeRegistry: {
      bridgeFor(agentId: string, scope: { kind: string }): AgentBridge
      pruneProbeBridge(agentId: string): void
      bridges: Map<string, AgentBridge>
    }
  }

  const setup = (env: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-session-wire-'))
    const log = join(dir, 'requests.log')
    const hub = new EventHub()
    const manager = new BridgeManager([
      { ...mockDef, env: { MOCK_SESSION_ADMIN_LOG: log, ...env } },
    ], hub, 500, join(dir, 'agents.json'), join(dir, 'model-catalog.json'), false)
    const probe = manager as unknown as ProbeManager
    return { dir, log, hub, manager, probe }
  }

  const readLog = (path: string): Array<{ method: string; params: Record<string, unknown> }> => {
    try {
      return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { method: string; params: Record<string, unknown> })
    } catch {
      return []
    }
  }

  it('lists and deletes through the agent, sending only cwd / cursor / sessionId', async () => {
    const { dir, log, manager, probe } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    const bridge = probe.bridgeRegistry.bridgeFor('mock', { kind: 'probe' })
    try {
      const first = await bridge.listAgentSessions({ cwd: dir })
      expect(first.sessions.map(row => row.sessionId)).toEqual(['native-a', 'native-b'])
      expect(first.nextCursor).toBe('2')

      const second = await bridge.listAgentSessions({ cwd: dir, cursor: '2' })
      expect(second.sessions.map(row => row.sessionId)).toEqual(['native-c'])
      expect(second.nextCursor).toBeUndefined()

      await bridge.deleteAgentSession('native-a')
      const after = await bridge.listAgentSessions({ cwd: dir })
      expect(after.sessions.map(row => row.sessionId)).toEqual(['native-b', 'native-c'])

      const requests = readLog(log)
      expect(requests.map(entry => entry.method)).toEqual(['session/list', 'session/list', 'session/delete', 'session/list'])
      expect(requests[0]?.params).toEqual({ cwd: dir })
      expect(requests[1]?.params).toEqual({ cwd: dir, cursor: '2' })
      expect(requests[2]?.params).toEqual({ sessionId: 'native-a' })
    } finally {
      probe.bridgeRegistry.pruneProbeBridge('mock')
      await manager.shutdownAll()
    }
  })

  it('refuses both calls before the wire when the capability is absent', async () => {
    const { dir, log, manager, probe } = setup()
    const bridge = probe.bridgeRegistry.bridgeFor('mock', { kind: 'probe' })
    try {
      await expect(bridge.listAgentSessions({ cwd: dir })).rejects.toMatchObject({ code: 'session_list_unsupported' })
      await expect(bridge.deleteAgentSession('native-a')).rejects.toMatchObject({ code: 'session_delete_unsupported' })
      // The handshake ran; no session/list or session/delete request did.
      expect(readLog(log)).toEqual([])
    } finally {
      probe.bridgeRegistry.pruneProbeBridge('mock')
      await manager.shutdownAll()
    }
  })

  it('times out without killing a shared connection that hosts a real session', async () => {
    const { dir, manager, probe } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_ADMIN_MODE: 'hang' })
    const bridge = probe.bridgeRegistry.bridgeFor('mock', { kind: 'probe' })
    try {
      // A real session makes this the SHARED, hosted connection the timeout
      // must leave alone.
      const live = await bridge.createSession(dir)
      const pidBefore = (bridge as unknown as { child?: { pid?: number } }).child?.pid
      // The product budget is 30 s; the test only needs the same code path.
      ;(bridge as unknown as { withSessionAdminTimeout: <T>(request: Promise<T>, what: string) => Promise<T> })
        .withSessionAdminTimeout = (request, what) => raceSessionAdminTimeout(request, what, 80, 'mock')

      await expect(bridge.listAgentSessions({ cwd: dir })).rejects.toMatchObject({ code: 'session_admin_timeout' })
      expect(bridge.view().state).toBe('ready')
      expect((bridge as unknown as { child?: { pid?: number } }).child?.pid).toBe(pidBefore)
      expect(bridge.sessionList.map(session => session.sessionId)).toContain(live.sessionId)
      // Still serviceable: a new session/open request is answered after the
      // timed-out list is still hanging on the wire.
      const next = await bridge.createSession(dir)
      expect(next.acpSessionId).toBeTruthy()
    } finally {
      probe.bridgeRegistry.pruneProbeBridge('mock')
      await manager.shutdownAll()
    }
  })

  it('stops an isolated probe bridge immediately after the call', async () => {
    const a1Dir = mkdtempSync(join(tmpdir(), 'acp-session-a1-'))
    // A1: the probe scope gets its own child, so pruning cannot affect a chat.
    const a1 = new BridgeManager([
      { ...mockDef, id: 'codebuddy', env: { MOCK_SESSION_LIST: '1' } },
    ], new EventHub(), 500, join(a1Dir, 'agents.json'), join(a1Dir, 'model-catalog.json'), false)
    const a1Probe = a1 as unknown as ProbeManager
    const a1Bridge = a1Probe.bridgeRegistry.bridgeFor('codebuddy', { kind: 'probe' })
    try {
      const page = await a1Bridge.listAgentSessions({ cwd: a1Dir })
      expect(page.sessions.length).toBeGreaterThan(0)
      a1Probe.bridgeRegistry.pruneProbeBridge('codebuddy')
      // Isolated probe: discarded at once, not after the probe idle window.
      expect(a1Probe.bridgeRegistry.bridges.size).toBe(0)
    } finally {
      await a1.shutdownAll()
    }
  })
})

describe('native session ownership', () => {
  it('treats no local reference as deletable with no owner', () => {
    expect(describeNativeOwnership([], 'none')).toEqual({ deletable: true, goneDshSessionIds: [], archivedDshSessionIds: [] })
  })

  it('refuses a live reference of any kind as session_in_use', () => {
    for (const kind of ['chat', 'child', 'advisor', 'ephemeral'] as const) {
      const verdict = describeNativeOwnership([{ kind, state: 'live' }], 'none')
      expect(verdict.deletable).toBe(false)
      expect(verdict.deleteBlockReason).toBe('session_in_use')
      expect(verdict.detail).toBe('live')
      expect(verdict.owner).toEqual({ kind, state: 'live' })
    }
  })

  it('refuses a parked resident advisor session even without a disk checkpoint', () => {
    const verdict = describeNativeOwnership([{ kind: 'advisor', state: 'parked' }], 'none')
    expect(verdict).toMatchObject({
      deletable: false,
      deleteBlockReason: 'session_in_use',
      detail: 'resident_advisor',
      owner: { kind: 'advisor', state: 'parked' },
    })
  })

  it('refuses a parked chat/child whose DSH conversation still exists', () => {
    const verdict = describeNativeOwnership([{ kind: 'chat', state: 'parked', dshSessionId: 'd1', hostSession: 'present' }], 'none')
    expect(verdict).toMatchObject({
      deletable: false,
      deleteBlockReason: 'owner_present',
      detail: 'owner_present',
      owner: { kind: 'chat', state: 'parked', hostSession: 'present' },
    })
  })

  it('allows a parked chat/child whose DSH conversation is confirmed gone and collects it for cleanup', () => {
    const verdict = describeNativeOwnership([
      { kind: 'chat', state: 'parked', dshSessionId: 'd1', hostSession: 'absent' },
      { kind: 'child', state: 'parked', dshSessionId: 'd2', hostSession: 'absent' },
    ], 'none')
    expect(verdict).toMatchObject({
      deletable: true,
      goneDshSessionIds: ['d1', 'd2'],
      owner: { kind: 'child', state: 'parked', hostSession: 'absent' },
    })
    expect(verdict.deleteBlockReason).toBeUndefined()
  })

  it('refuses an unverifiable parked reference as owner_unverified', () => {
    const verdict = describeNativeOwnership([{ kind: 'chat', state: 'parked', dshSessionId: 'd1', hostSession: 'unknown' }], 'none')
    expect(verdict).toMatchObject({
      deletable: false,
      deleteBlockReason: 'owner_unverified',
      detail: 'owner_unverified',
      owner: { kind: 'chat', state: 'parked', hostSession: 'unknown' },
    })
  })

  it('fails closed for a parked ephemeral record with no DSH conversation to verify', () => {
    const verdict = describeNativeOwnership([{ kind: 'ephemeral', state: 'parked', hostSession: 'unknown' }], 'none')
    expect(verdict).toMatchObject({ deletable: false, deleteBlockReason: 'owner_unverified' })
  })

  it('refuses a persisted advisor checkpoint and an unreadable advisor cache', () => {
    expect(describeNativeOwnership([], 'owned')).toMatchObject({
      deletable: false,
      deleteBlockReason: 'session_in_use',
      detail: 'advisor_binding',
    })
    expect(describeNativeOwnership([], 'unverified')).toMatchObject({
      deletable: false,
      deleteBlockReason: 'owner_unverified',
      detail: 'owner_unverified',
    })
  })

  it('marks parked archived-only references as owner_archived and collects them for explicit unlink', () => {
    const verdict = describeNativeOwnership([
      { kind: 'chat', state: 'parked', dshSessionId: 'd-arch', hostSession: 'archived' },
    ], 'none')
    expect(verdict).toMatchObject({
      deletable: false,
      deleteBlockReason: 'owner_archived',
      detail: 'owner_archived',
      owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
      goneDshSessionIds: [],
      archivedDshSessionIds: ['d-arch'],
    })
  })

  it('merges multiple references most-conservatively', () => {
    const absent = { kind: 'chat' as const, state: 'parked' as const, dshSessionId: 'd1', hostSession: 'absent' as const }
    const archived = { kind: 'chat' as const, state: 'parked' as const, dshSessionId: 'd-arch', hostSession: 'archived' as const }
    expect(describeNativeOwnership([absent, { kind: 'chat', state: 'live' }], 'none').deleteBlockReason).toBe('session_in_use')
    expect(describeNativeOwnership([absent, { kind: 'advisor', state: 'parked' }], 'none').detail).toBe('resident_advisor')
    expect(describeNativeOwnership([absent], 'owned').detail).toBe('advisor_binding')
    expect(describeNativeOwnership([absent, { kind: 'chat', state: 'parked', dshSessionId: 'd2', hostSession: 'present' }], 'none').detail).toBe('owner_present')
    expect(describeNativeOwnership([absent, { kind: 'chat', state: 'parked', dshSessionId: 'd2', hostSession: 'unknown' }], 'none').detail).toBe('owner_unverified')
    expect(describeNativeOwnership([absent], 'unverified').detail).toBe('owner_unverified')
    expect(describeNativeOwnership([archived, { kind: 'chat', state: 'parked', dshSessionId: 'd2', hostSession: 'present' }], 'none').detail).toBe('owner_present')
    expect(describeNativeOwnership([archived, { kind: 'chat', state: 'parked', dshSessionId: 'd2', hostSession: 'unknown' }], 'none').detail).toBe('owner_unverified')
    expect(describeNativeOwnership([archived, absent], 'none')).toMatchObject({
      deletable: false,
      deleteBlockReason: 'owner_archived',
      detail: 'owner_archived',
      goneDshSessionIds: ['d1'],
      archivedDshSessionIds: ['d-arch'],
    })
    // The badge names the most conservative reference (advisor over a parked chat).
    expect(describeNativeOwnership([absent, { kind: 'advisor', state: 'parked' }], 'none').owner).toEqual({ kind: 'advisor', state: 'parked' })
  })
})

describe('DSH session existence probe', () => {
  it('answers present from the live store first', async () => {
    const probe = createDshSessionExistsProbe({ liveSession: id => (id === 'live-1' ? {} : undefined) })
    expect(await probe('live-1')).toBe('present')
    expect(await probe('other')).toBe('unknown')
  })

  it('uses one listSessions snapshot per probe and answers present/absent from it', async () => {
    let calls = 0
    const query = {
      records: [{ header: { id: 'persisted-1' } }],
      listSessions() {
        calls += 1
        return Promise.resolve(this.records)
      },
    }
    const probe = createDshSessionExistsProbe({ sessionQuery: query, sessionPersistence: {} })
    expect(await probe('persisted-1')).toBe('present')
    expect(await probe('persisted-2')).toBe('absent')
    expect(await probe('persisted-1')).toBe('present')
    expect(calls).toBe(1)
  })

  it('does not trust listSessions without sessionPersistence (the corpus would list live sessions only)', async () => {
    const query = { listSessions: async () => [{ header: { id: 'persisted-1' } }] }
    const probe = createDshSessionExistsProbe({ sessionQuery: query })
    expect(await probe('persisted-1')).toBe('unknown')
  })

  it('answers unknown when listSessions throws, still calling it once per probe', async () => {
    let calls = 0
    const query = { listSessions: async () => { calls += 1; throw new Error('corpus down') } }
    const probe = createDshSessionExistsProbe({ sessionQuery: query, sessionPersistence: {} })
    expect(await probe('a')).toBe('unknown')
    expect(await probe('b')).toBe('unknown')
    expect(calls).toBe(1)
  })

  it('falls back to sessionPersistence.stat (present / absent / unknown)', async () => {
    const probe = createDshSessionExistsProbe({
      sessionPersistence: {
        stat: (id: string) => {
          if (id === 'present') return { header: {} }
          if (id === 'absent') return undefined
          throw new Error('io')
        },
      },
    })
    expect(await probe('present')).toBe('present')
    expect(await probe('absent')).toBe('absent')
    expect(await probe('broken')).toBe('unknown')
  })

  it('answers unknown when no source can answer', async () => {
    expect(await createDshSessionExistsProbe({})('any')).toBe('unknown')
  })

  it('classifies existing archived conversations as archived while keeping absent ids absent', async () => {
    let archivedCalls = 0
    const probe = createDshSessionExistsProbe({
      liveSession: id => (id === 'live-arch' ? {} : undefined),
      sessionQuery: {
        listSessions: async () => [{ header: { id: 'persisted-arch' } }, { header: { id: 'persisted-active' } }],
      },
      sessionPersistence: {},
      archivedSessionIds: () => {
        archivedCalls += 1
        return ['live-arch', 'persisted-arch', 'stale-gone']
      },
    })
    expect(await probe('live-arch')).toBe('archived')
    expect(await probe('persisted-arch')).toBe('archived')
    expect(await probe('persisted-active')).toBe('present')
    expect(await probe('stale-gone')).toBe('absent')
    expect(archivedCalls).toBe(1)
  })

  it('falls back to present when reading archivedSessionIds throws', async () => {
    const probe = createDshSessionExistsProbe({
      liveSession: () => ({}),
      archivedSessionIds: () => { throw new Error('workspace not ready') },
    })
    expect(await probe('any')).toBe('present')
  })
})

describe('advisor binding inspection and invalidation', () => {
  const stored = (reviewedSessionId: string, acpSessionId: string, agentId = 'mock'): StoredAdvisorAcpBinding => ({
    reviewedSessionId,
    sessionId: `hidden-${reviewedSessionId}`,
    acpSessionId,
    agentId,
    model: 'm',
    effort: null,
    cwd: '/work',
    fingerprint: 'f',
    cursor: { anchorId: 'a1', anchorHash: 'a'.repeat(64), tailHashes: [], diffHash: null, spentTokens: 0 },
  })

  const withStore = async (fn: (store: AcpAdvisorBindingStore, file: string, dir: string) => void | Promise<void>): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-session-advisor-'))
    try {
      await fn(new AcpAdvisorBindingStore(join(dir, 'advisor-bindings.json')), join(dir, 'advisor-bindings.json'), dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('inspects fail-closed: missing file none, matching entry owned, corrupt file unverified', async () => {
    await withStore((store, file) => {
      expect(store.inspectByAcpSessionId('mock', 'acp-1')).toBe('none')
      expect(store.save(stored('rev-a', 'acp-1'))).toBe(true)
      expect(store.inspectByAcpSessionId('mock', 'acp-1')).toBe('owned')
      expect(store.inspectByAcpSessionId('other', 'acp-1')).toBe('none')
      expect(store.inspectByAcpSessionId('mock', 'acp-2')).toBe('none')
      writeFileSync(file, '{ not json', 'utf-8')
      expect(store.inspectByAcpSessionId('mock', 'acp-1')).toBe('unverified')
      writeFileSync(file, JSON.stringify({ version: 99, bindings: {} }), 'utf-8')
      expect(store.inspectByAcpSessionId('mock', 'acp-1')).toBe('unverified')
    })
  })

  it('deletes every checkpoint sharing one agent-side ACP session id, scoped to its agent', async () => {
    await withStore(store => {
      store.save(stored('rev-a', 'acp-shared'))
      store.save(stored('rev-b', 'acp-shared'))
      store.save(stored('rev-b-other', 'acp-shared', 'other'))
      store.save(stored('rev-c', 'acp-other'))
      expect(store.deleteByAcpSessionId('mock', 'acp-shared')).toBe(true)
      expect(store.list().map(entry => entry.reviewedSessionId)).toEqual(['rev-b-other', 'rev-c'])
      expect(store.deleteByAcpSessionId('mock', 'missing')).toBe(true)
    })
  })

  it('dropByAcpSessionId clears memory + disk bindings and tombstones failed store deletes', async () => {
    await withStore(async (store) => {
      store.save(stored('rev-a', 'acp-shared'))
      store.save(stored('rev-b', 'acp-shared'))
      store.save(stored('rev-other', 'acp-shared', 'other'))
      const sessions = new AdvisorAcpSessions(store)
      let closed = 0
      const port = { cancel: async () => {}, closeSession: async () => { closed += 1 } }
      const owner = {}
      const otherOwner = {}
      sessions.put(owner, {
        owner, reviewedSessionId: 'rev-a', sessionId: 'hidden-a', acpSessionId: 'acp-shared', cwd: '/work',
        agentId: 'mock', model: 'm', effort: null, fingerprint: 'f',
        cursor: { anchorId: 'a1', anchorSignature: 'sig', tailKeys: [], diffText: undefined, spentTokens: 0 },
        port, busy: false, retired: false,
      })
      sessions.put(otherOwner, {
        owner: otherOwner, reviewedSessionId: 'rev-other', sessionId: 'hidden-other', acpSessionId: 'acp-shared', cwd: '/work',
        agentId: 'other', model: 'm', effort: null, fingerprint: 'f',
        cursor: { anchorId: 'a1', anchorSignature: 'sig', tailKeys: [], diffText: undefined, spentTokens: 0 },
        port, busy: false, retired: false,
      })
      sessions.dropByAcpSessionId('mock', 'acp-shared')
      expect(sessions.get(owner, 'rev-a')).toBeUndefined()
      // Another agent may mint the same ACP id: its binding must survive.
      expect(sessions.get(otherOwner, 'rev-other')).toBeDefined()
      await Promise.resolve()
      expect(closed).toBe(1)
      expect(store.list().map(entry => entry.reviewedSessionId)).toEqual(['rev-other'])
    })

    // A failing store delete must not let restore resurrect the checkpoint.
    const failed = new Set<string>()
    const fakeStore = {
      get: (id: string) => (id === 'rev-a' ? stored('rev-a', 'acp-shared') : undefined),
      list: () => [stored('rev-a', 'acp-shared')],
      deleteByAcpSessionId: () => false,
      delete: (id: string) => { failed.add(id); return false },
      save: () => true,
    } as unknown as AcpAdvisorBindingStore
    const sessions = new AdvisorAcpSessions(fakeStore)
    const port = { cancel: async () => {}, closeSession: async () => {} }
    sessions.dropByAcpSessionId('mock', 'acp-shared')
    expect(sessions.restore({}, 'rev-a', port, { messages: [], diffText: undefined })).toBeUndefined()
    expect(failed.has('rev-a')).toBe(true)
  })

  it('exposes the agent-side invalidation through the ACP runner', async () => {
    await withStore(store => {
      store.save(stored('rev-a', 'acp-1'))
      new AcpAdvisorAcpRunner(store).invalidateByAcpSessionId('mock', 'acp-1')
      expect(store.list()).toEqual([])
    })
  })
})

describe('forgetConfirmedGoneAcpSession', () => {
  const session = (over: Partial<LiveSession> & Pick<LiveSession, 'sessionId' | 'agentId' | 'acpSessionId'>): LiveSession => ({
    cwd: '/work',
    running: false,
    turnSeq: 0,
    ...freshSessionFacts(),
    lastAgentActivityAt: 1,
    activeToolCalls: new Set(),
    transcript: new Transcript(50),
    ...over,
  })

  const harness = () => {
    const calls = { persisted: 0, forgottenSubagents: [] as string[], droppedHolders: [] as Array<[string, string]> }
    const host: SessionRegistryHost = {
      hub: new EventHub(),
      defOf: () => mockDef,
      subagents: { recordsFor: () => undefined, forget: id => { calls.forgottenSubagents.push(id) } },
      canForkNow: () => false,
      forkSession: async () => { throw new Error('unused') },
      patchChatChoice: () => {},
      applyChatChoice: async () => {},
      applyAgentDefaultMode: async () => {},
      syncConversationRoute: () => {},
      persistAgents: () => { calls.persisted += 1 },
      closeSessionHolder: () => {},
      dropReleasedHolder: (agentId, acpSessionId) => { calls.droppedHolders.push([agentId, acpSessionId]) },
    }
    return { registry: new SessionRegistryService(host), calls }
  }

  it('does nothing when the confirmed-gone set is empty', () => {
    const { registry, calls } = harness()
    registry.putSession(session({ sessionId: 's1', agentId: 'mock', acpSessionId: 'acp-1', dshSessionId: 'dsh-1', lifecycle: 'parked' }))
    expect(registry.forgetConfirmedGoneAcpSession('mock', 'acp-1', new Set())).toBe(0)
    expect([...registry.sessions()]).toHaveLength(1)
    expect(calls.droppedHolders).toEqual([])
    registry.dispose()
  })

  it('removes the orphan row, its pick, route pin and subagent records', () => {
    const { registry, calls } = harness()
    registry.putSession(session({ sessionId: 's1', agentId: 'mock', acpSessionId: 'acp-1', dshSessionId: 'dsh-1', lifecycle: 'parked' }))
    registry.setChoice('dsh-1', { agentId: 'mock', locked: true })
    routeBindingRegistry().conversations.set('dsh-1', 'mock')
    try {
      expect(registry.forgetConfirmedGoneAcpSession('mock', 'acp-1', new Set(['dsh-1']))).toBe(1)
      expect([...registry.sessions()]).toHaveLength(0)
      expect(registry.hasChoice('dsh-1')).toBe(false)
      expect(routeBindingRegistry().conversations.has('dsh-1')).toBe(false)
      expect(calls.forgottenSubagents).toEqual(['dsh-1'])
      expect(calls.persisted).toBeGreaterThan(0)
      expect(calls.droppedHolders).toEqual([['mock', 'acp-1']])
    } finally {
      routeBindingRegistry().conversations.delete('dsh-1')
      registry.dispose()
    }
  })

  it('leaves pick and route alone while another live ACP session owns the same DSH conversation', () => {
    const { registry } = harness()
    registry.putSession(session({ sessionId: 's1', agentId: 'mock', acpSessionId: 'acp-1', dshSessionId: 'dsh-1', lifecycle: 'parked' }))
    // The record map is keyed by dshSessionId + agentId: a second ACP session
    // for the same conversation belongs to another agent.
    registry.putSession(session({ sessionId: 's2', agentId: 'other', acpSessionId: 'acp-2', dshSessionId: 'dsh-1', lifecycle: 'live' }))
    registry.setChoice('dsh-1', { agentId: 'mock', locked: true })
    routeBindingRegistry().conversations.set('dsh-1', 'mock')
    try {
      expect(registry.forgetConfirmedGoneAcpSession('mock', 'acp-1', new Set(['dsh-1']))).toBe(1)
      expect([...registry.sessions()].map(entry => entry.sessionId)).toEqual(['s2'])
      expect(registry.hasChoice('dsh-1')).toBe(true)
      expect(routeBindingRegistry().conversations.has('dsh-1')).toBe(true)
    } finally {
      routeBindingRegistry().conversations.delete('dsh-1')
      registry.dispose()
    }
  })

  it('ignores closed rows when deciding whether the conversation is still owned', () => {
    const { registry, calls } = harness()
    registry.putSession(session({ sessionId: 's1', agentId: 'mock', acpSessionId: 'acp-1', dshSessionId: 'dsh-1', lifecycle: 'parked' }))
    registry.putSession(session({ sessionId: 's2', agentId: 'other', acpSessionId: 'acp-2', dshSessionId: 'dsh-1', lifecycle: 'closed' }))
    registry.setChoice('dsh-1', { agentId: 'mock', locked: true })
    try {
      expect(registry.forgetConfirmedGoneAcpSession('mock', 'acp-1', new Set(['dsh-1']))).toBe(1)
      expect(registry.hasChoice('dsh-1')).toBe(false)
      // The same non-closed rule governs `forgetDshSession`: a closed sibling
      // must not keep the conversation's subagent records alive.
      expect(calls.forgottenSubagents).toEqual(['dsh-1'])
    } finally {
      registry.dispose()
    }
  })

  it('leaves other agents / sessions and non-gone conversations untouched', () => {
    const { registry, calls } = harness()
    registry.putSession(session({ sessionId: 's1', agentId: 'mock', acpSessionId: 'acp-1', dshSessionId: 'dsh-1', lifecycle: 'parked' }))
    registry.putSession(session({ sessionId: 's2', agentId: 'mock', acpSessionId: 'acp-1', dshSessionId: 'dsh-keep', lifecycle: 'parked' }))
    registry.putSession(session({ sessionId: 's3', agentId: 'other', acpSessionId: 'acp-other', dshSessionId: 'dsh-1', lifecycle: 'parked' }))
    try {
      expect(registry.forgetConfirmedGoneAcpSession('mock', 'acp-1', new Set(['dsh-1']))).toBe(1)
      expect([...registry.sessions()].map(entry => entry.sessionId)).toEqual(['s2', 's3'])
      // Still drops any parked holder for the target agent-side session.
      expect(calls.droppedHolders).toEqual([['mock', 'acp-1']])
    } finally {
      registry.dispose()
    }
  })

  it('still asks the holder cleanup even when dshSessionMap has no matching row', () => {
    const { registry, calls } = harness()
    try {
      expect(registry.forgetConfirmedGoneAcpSession('mock', 'acp-orphan', new Set(['dsh-gone']))).toBe(0)
      expect(calls.droppedHolders).toEqual([['mock', 'acp-orphan']])
    } finally {
      registry.dispose()
    }
  })
})

describe('SessionAdminService caps cwd bounds', () => {
  it('keeps cwds within SESSION_ADMIN_CWDS_MAX and still includes defaultCwd', () => {
    const def = { ...mockDef, id: 'cap-agent', cwd: '/default-cwd' }
    const known = Array.from({ length: SESSION_ADMIN_CWDS_MAX + 10 }, (_, i) => `/cand-${String(i)}`)
    const service = new SessionAdminService({
      defOf: id => id === 'cap-agent' ? def : undefined,
      isAgentDeleted: () => false,
      liveBridgeCaps: () => undefined,
      cachedBridgeCaps: () => undefined,
      probeBridge: () => { throw new Error('unused') },
      releaseProbe: () => {},
      localSessions: () => [],
      advisorOwnership: () => 'none',
      beginDshSessionExistenceCheck: () => async () => 'unknown',
      canDeleteArchivedDsh: () => false,
      deleteArchivedDsh: async () => ({ deleted: [], failed: [], cleanupFailures: [] }),
      knownCwds: () => known,
      pruneOrphanRecords: () => 0,
      invalidateAdvisorBinding: () => {},
      hub: new EventHub(),
    } as never)
    const caps = service.caps('cap-agent')
    expect(caps.defaultCwd).toBe('/default-cwd')
    expect(caps.cwds).toHaveLength(SESSION_ADMIN_CWDS_MAX)
    expect(caps.cwds).toContain('/default-cwd')
    expect(caps.cwds.at(-1)).toBe('/default-cwd')
  })
})

describe('SessionAdminService through the bridge manager', () => {
  const setup = (env: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-session-service-'))
    const log = join(dir, 'requests.log')
    const manager = new BridgeManager([
      { ...mockDef, env: { MOCK_SESSION_ADMIN_LOG: log, ...env } },
    ], new EventHub(), 500, join(dir, 'agents.json'), join(dir, 'model-catalog.json'), false)
    const close = async (): Promise<void> => {
      await manager.shutdownAll()
      rmSync(dir, { recursive: true, force: true })
    }
    const requests = (): Array<{ method: string; params: Record<string, unknown> }> => {
      try {
        return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
          .map(line => JSON.parse(line) as { method: string; params: Record<string, unknown> })
      } catch { return [] }
    }
    return { dir, log, manager, close, requests }
  }

  it('caps are memory-only before any handshake, then list/delete drive the probe', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      const expectedCwd = resolveSessionAdminCwd(mockDef.cwd, p => realpathSync(p))
      const before = manager.agentSessionCaps('mock')
      expect(before).toMatchObject({ agentId: 'mock', known: false, canList: false, canDelete: false, defaultCwd: expectedCwd })
      expect(before.cwds).toContain(resolveSessionAdminCwd(mockDef.cwd, p => realpathSync(p)))
      // Reading caps never spawns a process.
      expect(manager.agentViews()[0]?.state).toBe('stopped')

      const listed = await manager.listAgentSessions('mock', {})
      expect(listed).toMatchObject({ agentId: 'mock', cwd: expectedCwd, canList: true, canDelete: true, nextCursor: '2' })
      expect(listed.sessions.map(row => row.sessionId)).toEqual(['native-a', 'native-b'])
      expect(listed.sessions.every(row => row.deletable)).toBe(true)
      expect(manager.agentSessionCaps('mock')).toMatchObject({ known: true, canList: true, canDelete: true })

      expect(await manager.deleteAgentSession('mock', 'native-a')).toEqual({ deleted: true, cleanedOrphan: false })
      const next = await manager.listAgentSessions('mock', { cwd: '' })
      expect(next.sessions.map(row => row.sessionId)).toEqual(['native-b', 'native-c'])
      expect(next.nextCursor).toBeUndefined()
      expect(dir.length).toBeGreaterThan(0)
    } finally {
      await close()
    }
  }, 30_000)

  it('rejects bad cwds, unknown agents and empty session ids before any wire call', async () => {
    const { manager, close, requests } = setup({ MOCK_SESSION_LIST: '1' })
    try {
      await expect(manager.listAgentSessions('missing', {})).rejects.toMatchObject({ code: 'unknown_agent' })
      await expect(manager.listAgentSessions('mock', { cwd: 'relative/dir' })).rejects.toMatchObject({ code: 'bad_cwd' })
      await expect(manager.listAgentSessions('mock', { cwd: `/${'a'.repeat(5000)}` })).rejects.toMatchObject({ code: 'bad_cwd' })
      await expect(manager.deleteAgentSession('mock', '')).rejects.toMatchObject({ code: 'bad_payload' })
      await expect(manager.deleteAgentSession('missing', 'native-a')).rejects.toMatchObject({ code: 'unknown_agent' })
      expect(requests()).toEqual([])
    } finally {
      await close()
    }
  }, 30_000)

  it('refuses list/delete before the wire when capabilities are known absent', async () => {
    const { dir, manager, close, requests } = setup()
    try {
      await expect(manager.listAgentSessions('mock', { cwd: dir })).rejects.toMatchObject({ code: 'session_list_unsupported' })
      expect(manager.agentSessionCaps('mock')).toMatchObject({ known: true, canList: false, canDelete: false })
      // Now cached as unsupported: the delete is refused without another spawn.
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_delete_unsupported' })
      expect(requests()).toEqual([])
    } finally {
      await close()
    }
  }, 30_000)

  it('lists candidate cwds from recent sessions first, then def.cwd and allowed roots', async () => {
    const { dir, manager, close } = setup()
    try {
      const session = await manager.getOrCreateDshSession('dsh-cwd', 'mock')
      session.cwd = dir
      const caps = manager.agentSessionCaps('mock')
      expect(caps.cwds[0]).toBe(resolveSessionAdminCwd(dir, p => realpathSync(p)))
      expect(caps.cwds).toContain(resolveSessionAdminCwd(mockDef.cwd, p => realpathSync(p)))
      expect(caps.cwds).toContain(resolveSessionAdminCwd(mockDef.allowedCwdRoots?.[0] ?? '', p => realpathSync(p)))
    } finally {
      await close()
    }
  }, 30_000)

  it('deletes a parked orphan whose DSH conversation is gone and cleans local records', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id => id === 'dsh-gone' ? 'absent' : 'unknown')
      const session = await manager.getOrCreateDshSession('dsh-gone', 'mock')
      session.acpSessionId = 'native-a'
      manager.patchChatChoice('dsh-gone', { agentId: 'mock', locked: true })
      routeBindingRegistry().conversations.set('dsh-gone', 'mock')
      expect(manager.releaseChatSession('dsh-gone').status).toBe('released')
      expect(manager.chatSessions('dsh-gone')[0]?.released).toBe(true)

      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: true,
        owner: { kind: 'chat', state: 'parked', hostSession: 'absent' },
      })
      expect(await manager.deleteAgentSession('mock', 'native-a')).toEqual({ deleted: true, cleanedOrphan: true })
      expect(manager.chatSessions('dsh-gone')).toEqual([])
      expect(manager.chatChoice('dsh-gone')).toBeUndefined()
      expect(routeBindingRegistry().conversations.has('dsh-gone')).toBe(false)
      const bridge = (manager as unknown as { bridgeRegistry: { bridges: Map<string, AgentBridge> } }).bridgeRegistry.bridges.get('mock')
      expect(bridge?.releasedList.some(entry => entry.acpSessionId === 'native-a')).toBe(false)
    } finally {
      routeBindingRegistry().conversations.delete('dsh-gone')
      await close()
    }
  }, 30_000)

  it('refuses a parked session whose DSH conversation still exists', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async () => 'present')
      const session = await manager.getOrCreateDshSession('dsh-present', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-present')
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'owner_present',
        owner: { kind: 'chat', state: 'parked', hostSession: 'present' },
      })
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_in_use' })
      await expect(manager.deleteAgentSession('mock', 'native-a', { allowArchived: true })).rejects.toMatchObject({ code: 'session_in_use' })
      expect(manager.chatSessions('dsh-present')[0]?.released).toBe(true)
    } finally {
      await close()
    }
  }, 30_000)

  it('refuses an archived parked session without allowArchived and unlinks + deletes it with allowArchived', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id => (id === 'dsh-archived' ? 'archived' : 'absent'))
      const session = await manager.getOrCreateDshSession('dsh-archived', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-archived')
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'owner_archived',
        owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
      })
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_in_use' })
      expect(manager.chatSessions('dsh-archived')).toHaveLength(1)

      const result = await manager.deleteAgentSession('mock', 'native-a', { allowArchived: true })
      expect(result).toEqual({ deleted: true, cleanedOrphan: false, unlinkedArchived: true })
      expect(manager.chatSessions('dsh-archived')).toEqual([])
    } finally {
      await close()
    }
  }, 30_000)

  it('cleans both archived and absent refs under allowArchived while still refusing unverified refs', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id =>
        id === 'dsh-arch' ? 'archived' : id === 'dsh-gone' ? 'absent' : 'unknown',
      )
      const arch = await manager.getOrCreateDshSession('dsh-arch', 'mock')
      arch.acpSessionId = 'native-a'
      const gone = await manager.getOrCreateDshSession('dsh-gone', 'mock')
      gone.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-arch')
      manager.releaseChatSession('dsh-gone')
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'owner_archived',
        owner: { kind: 'chat', state: 'parked', hostSession: 'archived' },
      })
      const result = await manager.deleteAgentSession('mock', 'native-a', { allowArchived: true })
      expect(result).toEqual({ deleted: true, cleanedOrphan: true, unlinkedArchived: true })
      expect(manager.chatSessions('dsh-arch')).toEqual([])
      expect(manager.chatSessions('dsh-gone')).toEqual([])

      const unknown = await manager.getOrCreateDshSession('dsh-unknown', 'mock')
      unknown.acpSessionId = 'native-b'
      manager.releaseChatSession('dsh-unknown')
      await expect(manager.deleteAgentSession('mock', 'native-b', { allowArchived: true }))
        .rejects.toMatchObject({ code: 'session_owner_unverified' })
    } finally {
      await close()
    }
  }, 30_000)

  it('fails closed when no DSH existence resolver is wired (unknown -> session_owner_unverified)', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      const session = await manager.getOrCreateDshSession('dsh-unknown', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-unknown')
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'owner_unverified',
        owner: { kind: 'chat', state: 'parked', hostSession: 'unknown' },
      })
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_owner_unverified' })
      expect(manager.chatSessions('dsh-unknown')[0]?.released).toBe(true)
    } finally {
      await close()
    }
  }, 30_000)

  it('refuses a parked resident advisor session as session_in_use', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      const advisor = await manager.getOrCreateDshSession(undefined, 'mock')
      advisor.acpSessionId = 'native-b'
      advisor.hidden = true
      expect(manager.releaseIdleProcesses('mock').released.length).toBe(1)
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-b')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'session_in_use',
        owner: { kind: 'advisor', state: 'parked' },
      })
      await expect(manager.deleteAgentSession('mock', 'native-b')).rejects.toMatchObject({ code: 'session_in_use' })
    } finally {
      await close()
    }
  }, 30_000)

  it('refuses a LIVE session as session_in_use without releasing it', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      const live = await manager.getOrCreateDshSession('dsh-live', 'mock')
      live.acpSessionId = 'native-a'
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'session_in_use',
        owner: { kind: 'chat', state: 'live' },
      })
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_in_use' })
      expect(manager.chatSessions('dsh-live')[0]?.released).toBeFalsy()
    } finally {
      await close()
    }
  }, 30_000)

  it('fails closed for a parked child record with no DSH conversation', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      const session = await manager.getOrCreateDshSession(undefined, 'mock')
      session.acpSessionId = 'native-a'
      session.delegatedChild = true
      expect(manager.releaseIdleProcesses('mock').released.length).toBe(1)
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({
        deletable: false,
        deleteBlockReason: 'owner_unverified',
        owner: { kind: 'child', state: 'parked' },
      })
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_owner_unverified' })
    } finally {
      await close()
    }
  }, 30_000)

  it('refuses advisor-owned sessions, fails closed on an unreadable cache, and invalidates after a clean delete', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    const invalidated: string[] = []
    manager.setAdvisorSessionHooks({
      inspectByAcpSessionId: (_agentId, acpSessionId) => acpSessionId === 'native-a' ? 'owned' : acpSessionId === 'native-c' ? 'unverified' : 'none',
      invalidateByAcpSessionId: (agentId, acpSessionId) => { invalidated.push(`${agentId}:${acpSessionId}`) },
    })
    try {
      const listed = await manager.listAgentSessions('mock', { cwd: dir })
      expect(listed.sessions.find(row => row.sessionId === 'native-a')).toMatchObject({ deletable: false, deleteBlockReason: 'session_in_use' })
      expect(listed.sessions.find(row => row.sessionId === 'native-b')).toMatchObject({ deletable: true })
      await expect(manager.deleteAgentSession('mock', 'native-a')).rejects.toMatchObject({ code: 'session_in_use' })
      const page2 = await manager.listAgentSessions('mock', { cwd: dir, cursor: listed.nextCursor })
      expect(page2.sessions.find(row => row.sessionId === 'native-c')).toMatchObject({ deletable: false, deleteBlockReason: 'owner_unverified' })
      await expect(manager.deleteAgentSession('mock', 'native-c')).rejects.toMatchObject({ code: 'session_owner_unverified' })
      expect(await manager.deleteAgentSession('mock', 'native-b')).toEqual({ deleted: true, cleanedOrphan: false })
      expect(invalidated).toEqual(['mock:native-b'])
    } finally {
      await close()
    }
  }, 30_000)

  it('serializes concurrent deletes and passes the agent error through as session_delete_failed', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      await manager.listAgentSessions('mock', { cwd: dir })
      const results = await Promise.allSettled([
        manager.deleteAgentSession('mock', 'native-a'),
        manager.deleteAgentSession('mock', 'native-a'),
      ])
      expect(results[0]?.status).toBe('fulfilled')
      expect(results[1]?.status).toBe('rejected')
      if (results[1]?.status === 'rejected') {
        expect(results[1].reason).toMatchObject({ code: 'session_delete_failed' })
        expect(String((results[1].reason as Error).message)).toContain('unknown session native-a')
      }
    } finally {
      await close()
    }
  }, 30_000)
})
