import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { handleBridgeFsRead, handleBridgeFsWrite } from '../src/bridge/agent-bridge-limits.ts'
import { AcpDelegateService, delegateCwdFence } from '../src/bridge.ts'
import { BridgeManager } from '../src/bridge/manager.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import type { SessionWorkspaceResolver } from '../src/bridge/types.ts'
import { EventHub } from '../src/impl.ts'
import type { AgentView } from '../src/protocol.ts'
import { happyPrompt, makeHost } from './delegate-harness.ts'

const base = mkdtempSync(join(tmpdir(), 'dsh-ntr-fsroots-'))
const cwdDir = join(base, 'main')
const allowedDir = join(base, 'allowed')
const extraDir = join(base, 'extra')
const extraSub = join(extraDir, 'sub')
const otherDir = join(base, 'other')
for (const dir of [cwdDir, allowedDir, extraDir, extraSub, otherDir]) mkdirSync(dir, { recursive: true })
writeFileSync(join(cwdDir, 'main.txt'), 'main-content')
writeFileSync(join(allowedDir, 'allowed.txt'), 'allowed-content')
writeFileSync(join(extraDir, 'note.txt'), 'extra-content')
writeFileSync(join(extraSub, 'inner.txt'), 'inner-content')
writeFileSync(join(otherDir, 'secret.txt'), 'secret-content')

const def = { id: 'mock', cwd: cwdDir, allowedCwdRoots: [allowedDir] }
const session = {
  sessionId: 's-1',
  agentId: 'mock',
  acpSessionId: 'acp-1',
  cwd: cwdDir,
  dshSessionId: 'chat-1',
} as unknown as LiveSession
const acpIndex = new Map<string, LiveSession>([[session.acpSessionId, session]])

afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('handleBridgeFsRead / handleBridgeFsWrite with additionalRoots', () => {
  it('allows reads and writes inside additionalRoots (absolute and relative paths) and keeps base roots', () => {
    const resolver: SessionWorkspaceResolver = () => ({ workspaceRoot: cwdDir, additionalRoots: [extraDir] })
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(extraDir, 'note.txt') }, resolver).content)
      .toBe('extra-content')
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(extraSub, 'inner.txt') }, resolver).content)
      .toBe('inner-content')
    // Relative resolution is anchored at session.cwd, and ../extra still sits inside an allowed root.
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: '../extra/note.txt' }, resolver).content)
      .toBe('extra-content')
    expect(handleBridgeFsWrite(def, acpIndex, { sessionId: 'acp-1', path: join(extraSub, 'written.txt'), content: 'written-1' }, resolver))
      .toEqual({})
    expect(readFileSync(join(extraSub, 'written.txt'), 'utf8')).toBe('written-1')

    // Base fence unchanged: session.cwd and allowedCwdRoots pass; outside every root is refused.
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: 'main.txt' }, resolver).content).toBe('main-content')
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(allowedDir, 'allowed.txt') }, resolver).content)
      .toBe('allowed-content')
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(otherDir, 'secret.txt') }, resolver))
      .toThrow(/acp: fs access denied: .*outside the session workspace/)
    expect(() => handleBridgeFsWrite(def, acpIndex, { sessionId: 'acp-1', path: join(otherDir, 'evil.txt'), content: 'x' }, resolver))
      .toThrow(/acp: fs access denied/)
    expect(existsSync(join(otherDir, 'evil.txt'))).toBe(false)
  })

  it('reflects dynamic additions and removals of additionalRoots on the very next request', () => {
    let currentRoots: readonly string[] = [extraDir]
    const resolver: SessionWorkspaceResolver = () => ({ additionalRoots: currentRoots })
    const target = join(extraDir, 'live.txt')

    handleBridgeFsWrite(def, acpIndex, { sessionId: 'acp-1', path: target, content: 'v1' }, resolver)
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: target }, resolver).content).toBe('v1')

    // Directory removed from the workspace environment: immediately denied again.
    currentRoots = []
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: target }, resolver)).toThrow(/fs access denied/)
    expect(() => handleBridgeFsWrite(def, acpIndex, { sessionId: 'acp-1', path: target, content: 'v2' }, resolver))
      .toThrow(/fs access denied/)
    expect(readFileSync(target, 'utf8')).toBe('v1')

    // Re-added next turn: allowed again without rebuilding bridge or session.
    currentRoots = [extraDir]
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: target }, resolver).content).toBe('v1')
  })

  it('tolerates nonexistent, relative, empty, and non-string roots without disturbing base roots or leaking escapes', () => {
    const missingDir = join(base, 'not-created-yet')
    const resolver: SessionWorkspaceResolver = () => ({
      additionalRoots: ['relative/dir', '', missingDir, 123 as unknown as string, null as unknown as string, extraDir],
    })
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(extraDir, 'note.txt') }, resolver).content)
      .toBe('extra-content')
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: 'main.txt' }, resolver).content).toBe('main-content')
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(allowedDir, 'allowed.txt') }, resolver).content)
      .toBe('allowed-content')
    // A nonexistent additional root authorizes nothing outside itself and never matches an existing sibling.
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(base, 'note.txt') }, resolver))
      .toThrow(/fs access denied/)
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(otherDir, 'secret.txt') }, resolver))
      .toThrow(/fs access denied/)
  })

  it('contains sessionWorkspace lookup failures to the additional roots only', () => {
    const boom = vi.fn((): never => { throw new Error('resolver exploded') })
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: 'main.txt' }, boom).content).toBe('main-content')
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(allowedDir, 'allowed.txt') }, boom).content)
      .toBe('allowed-content')
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(extraDir, 'note.txt') }, boom))
      .toThrow(/acp: fs access denied/)
    expect(() => handleBridgeFsWrite(def, acpIndex, { sessionId: 'acp-1', path: join(extraDir, 'boom.txt'), content: 'x' }, boom))
      .toThrow(/acp: fs access denied/)
  })

  it('preserves legacy behavior when sessionWorkspace or additionalRoots is absent, or dshSessionId is missing', () => {
    // 4th argument omitted entirely (pre-existing callers).
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: 'main.txt' }).content).toBe('main-content')
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(extraDir, 'note.txt') }))
      .toThrow(/fs access denied/)

    // Old host resolver shape: only workspaceRoot, or undefined return value.
    expect(handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: 'main.txt' }, () => ({ workspaceRoot: cwdDir })).content)
      .toBe('main-content')
    expect(() => handleBridgeFsRead(def, acpIndex, { sessionId: 'acp-1', path: join(extraDir, 'note.txt') }, () => undefined))
      .toThrow(/fs access denied/)

    // Session without a DSH session id never consults the resolver.
    const noDsh = new Map<string, LiveSession>([['acp-no-dsh', { ...session, acpSessionId: 'acp-no-dsh', dshSessionId: undefined } as LiveSession]])
    const spyResolver = vi.fn(() => ({ additionalRoots: [extraDir] }))
    expect(() => handleBridgeFsRead(def, noDsh, { sessionId: 'acp-no-dsh', path: join(extraDir, 'note.txt') }, spyResolver))
      .toThrow(/fs access denied/)
    expect(spyResolver).not.toHaveBeenCalled()
  })
})

describe('BridgeManager.resolveSessionWorkspace', () => {
  it('reads the latest registered resolver dynamically, tolerates absence and throws', async () => {
    const stateDir = join(base, 'manager-state')
    mkdirSync(stateDir, { recursive: true })
    const manager = new BridgeManager([], new EventHub(), 500, join(stateDir, 'agents.json'))
    try {
      expect(manager.resolveSessionWorkspace('chat-1')).toBeUndefined()
      manager.setSessionWorkspaceResolver(() => ({ workspaceRoot: cwdDir, additionalRoots: [extraDir] }))
      expect(manager.resolveSessionWorkspace('chat-1')).toEqual({ workspaceRoot: cwdDir, additionalRoots: [extraDir] })
      // Late re-wiring (`wireWorkspace` on `ctx.inject`) reaches the same reader immediately.
      manager.setSessionWorkspaceResolver(() => ({ additionalRoots: [] }))
      expect(manager.resolveSessionWorkspace('chat-1')).toEqual({ additionalRoots: [] })
      manager.setSessionWorkspaceResolver(() => { throw new Error('boom') })
      expect(manager.resolveSessionWorkspace('chat-1')).toBeUndefined()
      manager.setSessionWorkspaceResolver(undefined)
      expect(manager.resolveSessionWorkspace('chat-1')).toBeUndefined()
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('AcpDelegateService additionalRoots cwd fence', () => {
  const agentViews = [{ id: 'alpha', title: 'Alpha', cwd: cwdDir, allowedCwdRoots: [allowedDir] }] as unknown as AgentView[]
  const execWithId = { agent: { session: { id: 'chat-1', header: { cwd: cwdDir } } } }

  function makeService(sessionWorkspace?: SessionWorkspaceResolver) {
    const f = makeHost()
    happyPrompt(f)
    f.host.validateCwd = delegateCwdFence(() => agentViews)
    if (sessionWorkspace !== undefined) f.host.sessionWorkspace = sessionWorkspace
    return { f, service: new AcpDelegateService(f.host) }
  }

  it('omitted cwd still inherits only the primary session cwd while extraRoots carry additionalRoots', async () => {
    const { f, service } = makeService(() => ({ workspaceRoot: cwdDir, additionalRoots: [extraDir] }))
    const resolved = service.resolve({ task: 'x' }, execWithId)
    expect(resolved.cwd).toBe(cwdDir)
    expect(resolved.extraRoots).toEqual([cwdDir, extraDir])

    await service.execute({ task: 'x' }, execWithId)
    expect(f.calls.startSession[0]).toEqual({ agentId: 'alpha', cwd: cwdDir, opts: { extraRoots: [cwdDir, extraDir], alignSpawnCwd: true } })
  })

  it('explicit cwd inside an additional root (or subdirectory) clears validateLocalCwd and delegateCwdFence; outside paths refuse', async () => {
    const { service } = makeService(() => ({ additionalRoots: [extraDir] }))
    for (const cwd of [extraDir, extraSub]) {
      const resolved = service.resolve({ task: 'x', cwd }, execWithId)
      expect(resolved.cwd).toBe(cwd)
      expect(() => service.validateLocalCwd(resolved)).not.toThrow()
      expect(() => delegateCwdFence(() => agentViews)('alpha', cwd, resolved.extraRoots)).not.toThrow()
    }

    const outside = service.resolve({ task: 'x', cwd: otherDir }, execWithId)
    expect(() => service.validateLocalCwd(outside)).toThrow(/outside agent "alpha" allowed roots/)
    // Omitted header cwd (or no header cwd at all): additional roots still authorize an explicit cwd.
    const noHeader = service.resolve({ task: 'x', cwd: extraSub }, { agent: { session: { id: 'chat-1' } } })
    expect(noHeader.extraRoots).toEqual([extraDir])
    expect(() => service.validateLocalCwd(noHeader)).not.toThrow()
  })

  it('filters non-absolute, empty, and duplicate entries and survives throwing or missing sessionWorkspace', async () => {
    const { service } = makeService(() => ({
      additionalRoots: ['relative', '', cwdDir, extraDir, extraDir, 7 as unknown as string],
    }))
    const resolved = service.resolve({ task: 'x', cwd: extraDir }, execWithId)
    expect(resolved.extraRoots).toEqual([cwdDir, extraDir])
    expect(() => service.validateLocalCwd(resolved)).not.toThrow()

    const throwing = makeService(() => { throw new Error('policy failed') }).service
    const degraded = throwing.resolve({ task: 'x', cwd: extraDir }, execWithId)
    expect(degraded.cwd).toBe(extraDir)
    expect(degraded.extraRoots).toEqual([cwdDir])
    expect(() => throwing.validateLocalCwd(degraded)).toThrow(/outside agent "alpha" allowed roots/)
    // Omitted cwd with throwing lookup still inherits session cwd.
    expect(throwing.resolve({ task: 'x' }, execWithId).cwd).toBe(cwdDir)

    const missing = makeService(undefined).service
    expect(missing.resolve({ task: 'x' }, execWithId).extraRoots).toEqual([cwdDir])
    expect(() => missing.validateLocalCwd(missing.resolve({ task: 'x', cwd: extraDir }, execWithId)))
      .toThrow(/outside agent "alpha" allowed roots/)
  })

  it('never queries sessionWorkspace without a non-empty string session id and tolerates an old-host resolver without additionalRoots', () => {
    const spy = vi.fn(() => ({ additionalRoots: [extraDir] }))
    const { service } = makeService(spy)
    for (const { exec, extra } of [
      { exec: {}, extra: [] },
      { exec: { agent: {} }, extra: [] },
      { exec: { agent: { session: { header: { cwd: cwdDir } } } }, extra: [cwdDir] },
      { exec: { agent: { session: { id: '', header: { cwd: cwdDir } } } }, extra: [cwdDir] },
      { exec: { agent: { session: { id: 42 as unknown as string, header: { cwd: cwdDir } } } }, extra: [cwdDir] },
    ]) {
      expect(service.resolve({ task: 'x', cwd: cwdDir }, exec).extraRoots).toEqual(extra)
    }
    expect(spy).not.toHaveBeenCalled()

    // 0.2.2 / 0.3.0 host shape: resolver returns only workspaceRoot (or undefined).
    const legacy = makeService(() => ({ workspaceRoot: cwdDir })).service.resolve({ task: 'x' }, execWithId)
    expect(legacy.extraRoots).toEqual([cwdDir])
    const undefLegacy = makeService(() => undefined).service.resolve({ task: 'x' }, execWithId)
    expect(undefLegacy.extraRoots).toEqual([cwdDir])
  })

  it('feeds the same extraRoots into legacy execute / native begin startSession opts', async () => {
    const { f, service } = makeService(() => ({ additionalRoots: [extraDir] }))
    await service.execute({ task: 'x', cwd: extraSub }, execWithId)
    expect(f.calls.startSession[0]).toEqual({
      agentId: 'alpha',
      cwd: extraSub,
      opts: { extraRoots: [cwdDir, extraDir], alignSpawnCwd: true },
    })
  })
})
