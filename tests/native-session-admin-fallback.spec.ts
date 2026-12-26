/**
 * `SessionAdminService` routing and safety gates for the agy / CodeBuddy local
 * fallbacks: native ACP wins when declared, ownership matrix gates fallbacks
 * identically, disk/CLI paths never spawn a probe bridge, and successful
 * fallback deletes run the same orphan cleanup.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventHub } from '../src/impl.ts'
import { SessionAdminService, type SessionAdminFallbacks, type SessionAdminHost } from '../src/bridge/session-admin-service.ts'
import type { AgentBridge } from '../src/bridge/agent-bridge.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import type { AcpAgentDef, NativeSessionRow } from '../src/protocol.ts'

const tempDirs: string[] = []
const cwdDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ntr-sa-fb-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

const defOfKind = (kind: 'agy' | 'codebuddy' | 'other', cwd: string): AcpAgentDef => {
  if (kind === 'agy') return { id: 'a1', command: 'agy', args: ['acp'], cwd } as unknown as AcpAgentDef
  if (kind === 'codebuddy') return { id: 'a1', command: 'codebuddy', args: ['--acp'], cwd } as unknown as AcpAgentDef
  return { id: 'a1', command: 'pi', args: ['--acp'], cwd } as unknown as AcpAgentDef
}

interface FakeSetup {
  kind: 'agy' | 'codebuddy' | 'other'
  bits?: { list: boolean; delete: boolean }
  local?: Array<Record<string, unknown>>
  existence?: Record<string, 'present' | 'absent' | 'unknown'>
  advisor?: Record<string, 'owned' | 'none' | 'unverified'>
  wirePage?: NativeSessionRow[]
  fallbackFail?: Error
}

function makeService(setup: FakeSetup) {
  const cwd = cwdDir()
  const def = defOfKind(setup.kind, cwd)
  const existence = setup.existence ?? {}
  const advisor = setup.advisor ?? {}
  const local = (setup.local ?? []) as unknown as LiveSession[]
  const bridge = {
    initResult: {
      agentCapabilities: {
        // Raw ACP capability entries are objects (`{}`) when advertised, absent otherwise.
        sessionCapabilities: {
          ...(setup.bits?.list === true ? { list: {} } : {}),
          ...(setup.bits?.delete === true ? { delete: {} } : {}),
        },
      },
    },
    listAgentSessions: vi.fn(async () => ({ sessions: setup.wirePage ?? [] })),
    deleteAgentSession: vi.fn(async () => {}),
  }
  const host: SessionAdminHost = {
    defOf: id => id === def.id ? def : undefined,
    isAgentDeleted: () => false,
    liveBridgeCaps: () => undefined,
    cachedBridgeCaps: () => setup.bits,
    probeBridge: vi.fn(() => bridge as unknown as AgentBridge),
    releaseProbe: vi.fn(),
    localSessions: () => local,
    advisorOwnership: (_agentId, acpSessionId) => advisor[acpSessionId] ?? 'none',
    beginDshSessionExistenceCheck: () => async (id: string) => existence[id] ?? 'absent',
    canDeleteArchivedDsh: () => false,
    deleteArchivedDsh: async () => ({ deleted: [], failed: [], cleanupFailures: [] }),
    knownCwds: () => [cwd],
    pruneOrphanRecords: vi.fn(() => 1),
    invalidateAdvisorBinding: vi.fn(),
    hub: new EventHub(),
  }
  const fallbacks: SessionAdminFallbacks = {
    listCodeBuddyDisk: vi.fn(async (): Promise<{ sessions: NativeSessionRow[] }> => {
      if (setup.fallbackFail !== undefined) throw setup.fallbackFail
      return { sessions: setup.wirePage ?? [] }
    }),
    deleteCodeBuddyDisk: vi.fn(async () => {
      if (setup.fallbackFail !== undefined) throw setup.fallbackFail
    }),
    deleteAgyClean: vi.fn(async () => {
      if (setup.fallbackFail !== undefined) throw setup.fallbackFail
    }),
  }
  return { service: new SessionAdminService(host, fallbacks), host, bridge, fallbacks, cwd }
}

const parkedRef = (id: string, acpSessionId: string, dshSessionId: string) => ({
  sessionId: id,
  agentId: 'a1',
  acpSessionId,
  dshSessionId,
  lifecycle: 'parked',
})

describe('SessionAdminService effective caps & sources', () => {
  it('reports fallback sources without a handshake for codebuddy and agy, and native first when declared', () => {
    expect(makeService({ kind: 'codebuddy' }).service.caps('a1')).toMatchObject({
      known: false, canList: true, canDelete: true, listSource: 'disk', deleteSource: 'disk',
    })
    expect(makeService({ kind: 'agy', bits: { list: true, delete: false } }).service.caps('a1')).toMatchObject({
      known: true, canList: true, canDelete: true, listSource: 'acp', deleteSource: 'cli',
    })
    expect(makeService({ kind: 'agy', bits: { list: true, delete: true } }).service.caps('a1')).toMatchObject({
      deleteSource: 'acp',
    })
    expect(makeService({ kind: 'other', bits: { list: false, delete: false } }).service.caps('a1')).toMatchObject({
      canList: false, canDelete: false, listSource: 'acp', deleteSource: 'acp',
    })
  })
})

describe('SessionAdminService.list with local fallbacks', () => {
  it('codebuddy lists from disk without touching probeBridge and annotates ownership', async () => {
    const rows: NativeSessionRow[] = [
      { sessionId: 's-live', cwd: '/w' },
      { sessionId: 's-gone', cwd: '/w' },
      { sessionId: 's-free', cwd: '/w' },
    ]
    const s = makeService({
      kind: 'codebuddy',
      bits: { list: false, delete: false },
      wirePage: rows,
      local: [
        { sessionId: 'l1', agentId: 'a1', acpSessionId: 's-live', dshSessionId: 'dsh-live', lifecycle: 'live' },
        parkedRef('l2', 's-gone', 'dsh-gone'),
      ],
      existence: { 'dsh-gone': 'absent' },
    })
    const result = await s.service.list('a1', {})
    expect(s.fallbacks.listCodeBuddyDisk).toHaveBeenCalledTimes(1)
    expect(s.host.probeBridge).not.toHaveBeenCalled()
    expect(s.host.releaseProbe).not.toHaveBeenCalled()
    expect(result).toMatchObject({ canList: true, canDelete: true, listSource: 'disk', deleteSource: 'disk' })
    expect(result.sessions.map(r => [r.sessionId, r.deletable])).toEqual([['s-live', false], ['s-gone', true], ['s-free', true]])
    expect(result.sessions[0]?.deleteBlockReason).toBe('session_in_use')
    expect(result.sessions[1]?.owner).toMatchObject({ state: 'parked', hostSession: 'absent' })
  })

  it('agy keeps ACP session/list and reports cli deleteSource and effective canDelete', async () => {
    const s = makeService({
      kind: 'agy',
      bits: { list: true, delete: false },
      wirePage: [{ sessionId: 'g-1', cwd: '/w' }],
    })
    const result = await s.service.list('a1', {})
    expect(s.bridge.listAgentSessions).toHaveBeenCalledTimes(1)
    expect(s.fallbacks.listCodeBuddyDisk).not.toHaveBeenCalled()
    expect(s.host.releaseProbe).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ canList: true, canDelete: true, listSource: 'acp', deleteSource: 'cli' })
  })

  it('non-fallback agents with list:false still refuse session_list_unsupported', async () => {
    const s = makeService({ kind: 'other', bits: { list: false, delete: false } })
    await expect(s.service.list('a1', {})).rejects.toMatchObject({ code: 'session_list_unsupported' })
    expect(s.fallbacks.listCodeBuddyDisk).not.toHaveBeenCalled()
  })
})

describe('SessionAdminService.delete with local fallbacks', () => {
  it('agy CLI fallback obeys ownership matrix and cleans orphans after success, never spawning probe', async () => {
    const s = makeService({
      kind: 'agy',
      bits: { list: true, delete: false },
      local: [parkedRef('p1', 'g-gone', 'dsh-gone'), parkedRef('p2', 'g-present', 'dsh-present')],
      existence: { 'dsh-gone': 'absent', 'dsh-present': 'present' },
      advisor: { 'g-advisor': 'owned' },
    })
    await expect(s.service.delete('a1', 'g-present')).rejects.toMatchObject({ code: 'session_in_use' })
    await expect(s.service.delete('a1', 'g-advisor')).rejects.toMatchObject({ code: 'session_in_use' })
    expect(s.fallbacks.deleteAgyClean).not.toHaveBeenCalled()
    expect(s.host.pruneOrphanRecords).not.toHaveBeenCalled()

    const result = await s.service.delete('a1', 'g-gone')
    expect(result).toEqual({ deleted: true, cleanedOrphan: true })
    expect(s.fallbacks.deleteAgyClean).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }), 'g-gone')
    expect(s.host.pruneOrphanRecords).toHaveBeenCalledWith('a1', 'g-gone', new Set(['dsh-gone']))
    expect(s.host.invalidateAdvisorBinding).toHaveBeenCalledWith('a1', 'g-gone')
    expect(s.host.probeBridge).not.toHaveBeenCalled()
  })

  it('codebuddy disk fallback refuses unknown ownership, cleans orphans when confirmed absent, surfaces fs failures', async () => {
    const s = makeService({
      kind: 'codebuddy',
      bits: { list: false, delete: false },
      local: [parkedRef('p1', 's-unknown', 'dsh-unk')],
      existence: { 'dsh-unk': 'unknown' },
    })
    await expect(s.service.delete('a1', 's-unknown')).rejects.toMatchObject({ code: 'session_owner_unverified' })
    expect(s.fallbacks.deleteCodeBuddyDisk).not.toHaveBeenCalled()

    const free = makeService({ kind: 'codebuddy', bits: { list: false, delete: false } })
    await expect(free.service.delete('a1', 's-free')).resolves.toEqual({ deleted: true, cleanedOrphan: false })
    expect(free.fallbacks.deleteCodeBuddyDisk).toHaveBeenCalledTimes(1)

    const failing = makeService({ kind: 'codebuddy', bits: { list: false, delete: false }, fallbackFail: new Error('EPERM: locked file') })
    await expect(failing.service.delete('a1', 's-free')).rejects.toMatchObject({ code: 'session_delete_failed', message: expect.stringContaining('EPERM') })
    expect(failing.host.pruneOrphanRecords).not.toHaveBeenCalled()
  })

  it.each(['agy', 'codebuddy'] as const)('prefers native ACP session/delete on %s when advertised', async (kind) => {
    const s = makeService({ kind, bits: { list: true, delete: true } })
    await s.service.delete('a1', 'native-1')
    expect(s.bridge.deleteAgentSession).toHaveBeenCalledWith('native-1')
    expect(s.fallbacks.deleteAgyClean).not.toHaveBeenCalled()
    expect(s.fallbacks.deleteCodeBuddyDisk).not.toHaveBeenCalled()
  })

  it('prefers native ACP session/list on codebuddy when advertised instead of scanning disk', async () => {
    const s = makeService({ kind: 'codebuddy', bits: { list: true, delete: false }, wirePage: [{ sessionId: 'w-1', cwd: '/w' }] })
    const result = await s.service.list('a1', {})
    expect(s.bridge.listAgentSessions).toHaveBeenCalledTimes(1)
    expect(s.fallbacks.listCodeBuddyDisk).not.toHaveBeenCalled()
    expect(result).toMatchObject({ listSource: 'acp', deleteSource: 'disk', canList: true, canDelete: true })
    expect(result.sessions.map(r => r.sessionId)).toEqual(['w-1'])
  })

  it('releases the probe bridge exactly once even when ACP list or delete rejects', async () => {
    const failingList = makeService({ kind: 'codebuddy', bits: { list: true, delete: false } })
    failingList.bridge.listAgentSessions.mockRejectedValueOnce(new Error('wire list boom'))
    await expect(failingList.service.list('a1', {})).rejects.toMatchObject({ code: 'session_list_failed' })
    expect(failingList.host.releaseProbe).toHaveBeenCalledTimes(1)

    const failingDelete = makeService({ kind: 'agy', bits: { list: true, delete: true } })
    failingDelete.bridge.deleteAgentSession.mockRejectedValueOnce(new Error('wire delete boom'))
    await expect(failingDelete.service.delete('a1', 's-x')).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(failingDelete.host.releaseProbe).toHaveBeenCalledTimes(1)
  })
})
