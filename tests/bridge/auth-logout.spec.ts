/**
 * The logout surface, end to end where a real child can answer, and at the
 * service seam where a terminal window would otherwise have to open.
 *
 * Two halves, because the two paths have different evidence:
 * - the ACP path needs a REAL `initialize` that declares
 *   `agentCapabilities.auth.logout` (the mock child opts in under
 *   `MOCK_AUTH_LOGOUT=1`), so it runs over stdio through `dispatchRpc`;
 * - the terminal path needs a visible console, which a test must never open —
 *   it is pinned at the service seam with the injected window + status probe
 *   (`AuthServiceHost.runInWindow` / `probeLoginState`).
 *
 * The invariant under test throughout: nothing is cleared unless the agent
 * really logged out. A refusal, a non-zero exit, a window that never reported,
 * and a command that exited 0 while a credential is still stored all leave
 * the record and the observed state exactly as they were.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { AuthService, type AuthServiceHost } from '../../src/bridge/auth-service.ts'
import type { LoginWindowOptions, LoginWindowResult } from '../../src/bridge/login-terminal.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent, AgentView } from '../../src/protocol.ts'
import { def as mockDef } from './harness.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeBoot(label: string, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-logout-'))
  roots.push(root)
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const agentDef: AcpAgentDef = { ...mockDef, id: label, env: { MOCK_AUTH: '1', ...env } }
  const manager = new BridgeManager([agentDef], hub, 500, join(root, 'agents.json'), join(root, 'catalog.json'))
  return { manager, events, root }
}

async function rpc<T>(manager: BridgeManager, endpoint: string, payload: unknown): Promise<T> {
  const result = await dispatchRpc(manager, endpoint, payload)
  if (!result.ok) throw new Error(`rpc ${endpoint} failed: ${result.error.code} ${result.error.message}`)
  return result.value as T
}

async function viewOf(manager: BridgeManager, agentId: string): Promise<AgentView | undefined> {
  const list = await rpc<{ agents: AgentView[] }>(manager, 'agents/list', {})
  return list.agents.find(agent => agent.id === agentId)
}

/** Log in through the agent-kind path so there is a record to clear. */
async function login(manager: BridgeManager, agentId: string): Promise<void> {
  await rpc(manager, 'agent/authenticate', { agentId, methodId: 'oauth' })
}

function persistedRecord(root: string, agentId: string): { lastAuthAt?: number; lastAuthMethodId?: string } | undefined {
  const parsed = JSON.parse(readFileSync(join(root, 'agents.json'), 'utf8')) as { agents?: Array<{ id: string; lastAuthAt?: number; lastAuthMethodId?: string }> }
  return parsed.agents?.find(agent => agent.id === agentId)
}

describe('agent/auth-logout over the ACP capability', () => {
  it('stamps the roster entry from a live initialize and keeps it after the process is released', async () => {
    const { manager } = makeBoot('logout-acp-view', { MOCK_AUTH_LOGOUT: '1' })
    try {
      // Before any initialize there is no evidence, so the panel gets no
      // entry: a guessed logout button is worse than none.
      expect((await viewOf(manager, 'logout-acp-view'))?.logout).toBeUndefined()
      await rpc(manager, 'session/start', { agentId: 'logout-acp-view' })
      expect((await viewOf(manager, 'logout-acp-view'))?.logout).toEqual({ kind: 'acp' })
      // The capability is memory-only but outlives the process: the entry
      // must not blink off when the idle bridge is released.
      await rpc(manager, 'agent/stop', { agentId: 'logout-acp-view' })
      expect((await viewOf(manager, 'logout-acp-view'))?.logout).toEqual({ kind: 'acp' })
    } finally {
      await manager.shutdownAll()
    }
  })

  it('logs out, clears the record and announces unauthenticated', async () => {
    const { manager, events, root } = makeBoot('logout-acp-ok', { MOCK_AUTH_LOGOUT: '1' })
    try {
      await login(manager, 'logout-acp-ok')
      const before = events.length
      const result = await rpc<{ ok: boolean; kind: string; command?: string }>(manager, 'agent/auth-logout', { agentId: 'logout-acp-ok' })
      expect(result).toEqual({ ok: true, kind: 'acp' })
      const stated = events.slice(before).find(e => e.type === 'agent/exposure' && e.agentId === 'logout-acp-ok' && e.authState === 'unauthenticated')
      expect(stated).toBeTruthy()
      expect(persistedRecord(root, 'logout-acp-ok')?.lastAuthAt).toBeUndefined()
      const view = await viewOf(manager, 'logout-acp-ok')
      expect(view?.authState).toBe('unauthenticated')
      // The entry itself survives: the agent still offers a verified path.
      expect(view?.logout).toEqual({ kind: 'acp' })
    } finally {
      await manager.shutdownAll()
    }
  })

  it('surfaces an agent refusal without clearing anything', async () => {
    const { manager, root } = makeBoot('logout-acp-refused', { MOCK_AUTH_LOGOUT: '1', MOCK_AUTH_LOGOUT_FAIL: '1' })
    try {
      await login(manager, 'logout-acp-refused')
      const result = await rpc<{ ok: boolean; reason?: string; error?: string }>(manager, 'agent/auth-logout', { agentId: 'logout-acp-refused' })
      expect(result.ok).toBe(false)
      expect(result.reason).toBe('agent-refused')
      expect(result.error).toBeTruthy()
      // A refused logout is not a logout: the record and the state stay.
      expect(persistedRecord(root, 'logout-acp-refused')?.lastAuthMethodId).toBe('oauth')
      expect((await viewOf(manager, 'logout-acp-refused'))?.authState).toBe('authenticated')
    } finally {
      await manager.shutdownAll()
    }
  })

  it('refuses an agent that declares neither path, and offers it no entry', async () => {
    const { manager, root } = makeBoot('logout-none')
    try {
      await login(manager, 'logout-none')
      expect((await viewOf(manager, 'logout-none'))?.logout).toBeUndefined()
      const result = await dispatchRpc(manager, 'agent/auth-logout', { agentId: 'logout-none' })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('unsupported')
      // Nothing ran, nothing moved.
      expect(persistedRecord(root, 'logout-none')?.lastAuthMethodId).toBe('oauth')
    } finally {
      await manager.shutdownAll()
    }
  })

  it('refuses an unknown agent id', async () => {
    const { manager } = makeBoot('logout-unknown')
    try {
      const result = await dispatchRpc(manager, 'agent/auth-logout', { agentId: 'not-configured' })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('unknown_agent')
    } finally {
      await manager.shutdownAll()
    }
  })
})

// ---- the terminal path, at the service seam (no window is ever opened) ----

interface Seam {
  service: AuthService
  def: { id: string; command: string; args?: string[]; env?: Record<string, string>; lastAuthAt?: number; lastAuthMethodId?: string }
  windows: LoginWindowOptions[]
  persists: number
  published: Array<{ agentId: string; withStatus: boolean }>
  probes: number
}

function makeSeam(overrides: {
  command?: string
  window?: (options: LoginWindowOptions) => Promise<LoginWindowResult>
  probe?: () => Promise<'authenticated' | 'unauthenticated' | undefined>
  persist?: () => void
  bridges?: AuthServiceHost['bridgesOf']
  platform?: NodeJS.Platform
} = {}): Seam {
  const def = { id: 'oc', command: overrides.command ?? 'opencode', args: ['acp'], env: {}, lastAuthAt: 1_700_000_000_000, lastAuthMethodId: 'oauth' }
  const windows: LoginWindowOptions[] = []
  const published: Array<{ agentId: string; withStatus: boolean }> = []
  const seam: Seam = { service: undefined as unknown as AuthService, def, windows, persists: 0, published, probes: 0 }
  const host: AuthServiceHost = {
    defOf: () => def,
    bridgesOf: overrides.bridges ?? (() => []),
    bridgeForProbe: () => { throw new Error('the terminal path must not probe a bridge') },
    releaseProbe: () => { /* never used here */ },
    persistAgents: () => { seam.persists += 1; overrides.persist?.() },
    publishCatalog: (agentId, withStatus) => { published.push({ agentId, withStatus }) },
    runInWindow: async options => {
      windows.push(options)
      return overrides.window ? await overrides.window(options) : { exitCode: 0, resultFile: 'unused', timedOut: false }
    },
    probeLoginState: async () => { seam.probes += 1; return overrides.probe ? await overrides.probe() : 'unauthenticated' },
  }
  seam.service = new AuthService(host)
  if (overrides.platform !== undefined) stubPlatform(overrides.platform)
  return seam
}

const realPlatform = process.platform
function stubPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}
afterAll(() => { stubPlatform(realPlatform) })

function windowResult(partial: Partial<LoginWindowResult>): LoginWindowResult {
  return { exitCode: 0, resultFile: 'unused', timedOut: false, ...partial }
}

describe('agent/auth-logout over a verified CLI command', () => {
  it('runs exactly the shown line, verifies afterwards, then clears the record', async () => {
    const seam = makeSeam({ platform: 'win32' })
    try {
      const result = await seam.service.logoutAgent('oc', 'opencode auth logout')
      expect(result).toEqual({ ok: true, kind: 'terminal', command: 'opencode auth logout' })
      // The def's own ACP args are not part of a CLI logout command.
      expect(seam.windows).toHaveLength(1)
      expect(seam.windows[0]?.program).toBe('opencode')
      expect(seam.windows[0]?.args).toEqual(['auth', 'logout'])
      // Verified by the agent's own status probe BEFORE anything was cleared.
      expect(seam.probes).toBe(1)
      expect(seam.def.lastAuthAt).toBeUndefined()
      expect(seam.def.lastAuthMethodId).toBeUndefined()
      expect(seam.persists).toBe(1)
      expect(seam.service.authStateOf('oc')).toBe('unauthenticated')
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('clears NOTHING when the command exits 0 but a credential is still stored', async () => {
    // The user picked another account, or cancelled the picker: the process
    // reported success while the agent still has a stored login. Trusting the
    // exit code here would show 未登录 for a signed-in agent.
    const seam = makeSeam({ platform: 'win32', probe: async () => 'authenticated' })
    try {
      const result = await seam.service.logoutAgent('oc', 'opencode auth logout')
      expect(result.ok).toBe(false)
      expect(result.reason).toBe('still-authenticated')
      expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
      expect(seam.def.lastAuthMethodId).toBe('oauth')
      expect(seam.persists).toBe(0)
      expect(seam.service.authStateOf('oc')).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('clears NOTHING when the status probe does not answer at all', async () => {
    // The probe's own contract: a failed probe is ABSENCE of evidence (binary
    // missing, non-zero exit, timeout, unreadable output). Trusting the exit
    // code here would clear a record for a login that may still be stored.
    const seam = makeSeam({ platform: 'win32', probe: async () => undefined })
    try {
      const result = await seam.service.logoutAgent('oc', 'opencode auth logout')
      expect(result.ok).toBe(false)
      expect(result.reason).toBe('verify-unavailable')
      expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
      expect(seam.def.lastAuthMethodId).toBe('oauth')
      expect(seam.persists).toBe(0)
      expect(seam.service.authStateOf('oc')).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('keeps everything when the command exits non-zero', async () => {
    const seam = makeSeam({ platform: 'win32', window: async () => windowResult({ exitCode: 7 }) })
    try {
      const result = await seam.service.logoutAgent('oc', 'opencode auth logout')
      expect(result).toMatchObject({ ok: false, kind: 'terminal', reason: 'exit-code' })
      expect(result.error).toContain('7')
      expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
      expect(seam.persists).toBe(0)
      expect(seam.service.authStateOf('oc')).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('distinguishes a timeout from a window the user closed', async () => {
    const timedOut = makeSeam({ platform: 'win32', window: async () => windowResult({ exitCode: -1, timedOut: true }) })
    const closed = makeSeam({ platform: 'win32', window: async () => windowResult({ exitCode: -1 }) })
    try {
      expect((await timedOut.service.logoutAgent('oc', 'opencode auth logout')).reason).toBe('timeout')
      expect((await closed.service.logoutAgent('oc', 'opencode auth logout')).reason).toBe('window-closed')
      expect(timedOut.def.lastAuthAt).toBe(1_700_000_000_000)
      expect(closed.def.lastAuthAt).toBe(1_700_000_000_000)
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('reports a window that could not be opened at all', async () => {
    const seam = makeSeam({ platform: 'win32', window: async () => { throw new Error('no console host') } })
    try {
      const result = await seam.service.logoutAgent('oc', 'opencode auth logout')
      expect(result).toMatchObject({ ok: false, kind: 'terminal', reason: 'window-unsupported' })
      expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('refuses a drifted or unconfirmed line before anything runs', async () => {
    for (const command of [undefined, 'opencode auth logout --all', 'opencode auth login']) {
      const seam = makeSeam({ platform: 'win32' })
      try {
        await expect(seam.service.logoutAgent('oc', command)).rejects.toMatchObject({ code: 'command_changed' })
        expect(seam.windows).toHaveLength(0)
        expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
      } finally {
        stubPlatform(realPlatform)
      }
    }
  })

  it('refuses a confirmed terminal line when the agent now logs out over ACP', async () => {
    // The panel showed a terminal command and the user approved THAT line;
    // taking the ACP route instead would run something the user never saw.
    const seam = makeSeam({ platform: 'win32', bridges: () => [face(true)] })
    try {
      await expect(seam.service.logoutAgent('oc', 'opencode auth logout')).rejects.toMatchObject({ code: 'command_changed' })
      expect(seam.windows).toHaveLength(0)
      expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('refuses a program with no measured logout command', async () => {
    const seam = makeSeam({ platform: 'win32', command: 'codebuddy' })
    try {
      await expect(seam.service.logoutAgent('oc', 'codebuddy auth logout')).rejects.toMatchObject({ code: 'unsupported' })
      expect(seam.windows).toHaveLength(0)
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('refuses the terminal path off Windows (the window mechanism is Windows-only)', async () => {
    const seam = makeSeam({ platform: 'linux' })
    try {
      await expect(seam.service.logoutAgent('oc', 'opencode auth logout')).rejects.toMatchObject({ code: 'unsupported' })
      expect(seam.windows).toHaveLength(0)
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('keeps the state flipped when the record write fails after a real logout', async () => {
    // The agent really did log out, so restoring `authenticated` would be the
    // lie: only the persisted date comes back, and the next login rewrites it.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { /* captured */ })
    const seam = makeSeam({ platform: 'win32', persist: () => { throw new Error('disk full') } })
    try {
      const result = await seam.service.logoutAgent('oc', 'opencode auth logout')
      expect(result.ok).toBe(true)
      expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
      expect(seam.service.authStateOf('oc')).toBe('unauthenticated')
      expect(consoleError).toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
      stubPlatform(realPlatform)
    }
  })
})

describe('logoutViewOf (what the panel renders)', () => {
  it('advertises the terminal line on Windows and nothing off it', () => {
    const seam = makeSeam({ platform: 'win32' })
    try {
      expect(seam.service.logoutViewOf(seam.def)).toEqual({ kind: 'terminal', command: 'opencode auth logout' })
    } finally {
      stubPlatform(realPlatform)
    }
    const posix = makeSeam({ platform: 'linux' })
    try {
      expect(posix.service.logoutViewOf(posix.def)).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('advertises nothing for a program with no measured command', () => {
    const seam = makeSeam({ platform: 'win32', command: 'qodercli' })
    try {
      expect(seam.service.logoutViewOf(seam.def)).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('prefers the ACP capability a live bridge declares', () => {
    const face = {
      authMethods: () => undefined,
      authenticate: async () => { /* unused */ },
      logoutSupported: () => true,
      logout: async () => { /* unused */ },
    }
    const seam = makeSeam({ platform: 'win32', bridges: () => [face] })
    try {
      expect(seam.service.logoutViewOf(seam.def)).toEqual({ kind: 'acp' })
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('a bridge that has not answered yet claims nothing', () => {
    const face = {
      authMethods: () => undefined,
      authenticate: async () => { /* unused */ },
      logoutSupported: () => undefined,
      logout: async () => { /* unused */ },
    }
    const seam = makeSeam({ platform: 'win32', command: 'qodercli', bridges: () => [face] })
    try {
      expect(seam.service.logoutViewOf(seam.def)).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })
})

describe('the ACP path when the process is gone', () => {
  /** A seam whose bridges can come and go, with a real probe bridge. */
  function makeProbeSeam(supported: () => boolean) {
    let live: ReturnType<typeof face>[] = []
    const calls = { ensureReady: 0, logout: 0, released: 0, persists: 0 }
    const def = { id: 'oc', command: 'qodercli', lastAuthAt: 1_700_000_000_000, lastAuthMethodId: 'oauth' }
    const service = new AuthService({
      defOf: () => def,
      bridgesOf: () => live,
      bridgeForProbe: () => ({
        authMethods: () => undefined,
        authenticate: async () => { /* unused */ },
        logoutSupported: () => supported(),
        logout: async () => { calls.logout += 1 },
        ensureReady: async () => { calls.ensureReady += 1 },
        stop: async () => { /* unused */ },
      }),
      releaseProbe: () => { calls.released += 1 },
      persistAgents: () => { calls.persists += 1 },
      publishCatalog: () => { /* unused */ },
    })
    return { service, def, calls, setLive: (next: ReturnType<typeof face>[]) => { live = next } }
  }

  it('re-checks the capability on a fresh probe bridge instead of trusting memory', async () => {
    // The cached entry outlives the process, so the click re-asks a fresh
    // `initialize`; a probe that no longer declares the capability is refused
    // rather than guessed at, and the panel's entry goes away with it.
    let declares = true
    const seam = makeProbeSeam(() => declares)
    seam.setLive([face(true)])
    expect(seam.service.logoutViewOf(seam.def)).toEqual({ kind: 'acp' })
    seam.setLive([])
    declares = false
    await expect(seam.service.logoutAgent('oc')).rejects.toMatchObject({ code: 'unsupported' })
    expect(seam.calls.ensureReady).toBe(1)
    expect(seam.calls.logout).toBe(0)
    expect(seam.calls.released).toBe(1)
    expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
    expect(seam.service.logoutViewOf(seam.def)).toBeUndefined()
  })

  it('logs out through the probe bridge when it still declares the capability', async () => {
    const seam = makeProbeSeam(() => true)
    seam.setLive([face(true)])
    expect(seam.service.logoutViewOf(seam.def)).toEqual({ kind: 'acp' })
    seam.setLive([])
    await expect(seam.service.logoutAgent('oc')).resolves.toEqual({ ok: true, kind: 'acp' })
    expect(seam.calls.logout).toBe(1)
    expect(seam.calls.released).toBe(1)
    expect(seam.def.lastAuthAt).toBeUndefined()
    expect(seam.service.authStateOf('oc')).toBe('unauthenticated')
  })
})

describe('the capability read across several bridges and platforms', () => {
  it('lets any declaring bridge win over one that does not (order must not decide)', () => {
    const mixed = makeSeam({ platform: 'win32', bridges: () => [face(false), face(true)] })
    try {
      expect(mixed.service.logoutViewOf(mixed.def)).toEqual({ kind: 'acp' })
    } finally {
      stubPlatform(realPlatform)
    }
    // Only bridges that actually answered may withdraw the entry; a silent
    // one says nothing either way.
    const silent = makeSeam({ platform: 'win32', command: 'qodercli', bridges: () => [face(false), face(undefined)] })
    try {
      expect(silent.service.logoutViewOf(silent.def)).toBeUndefined()
    } finally {
      stubPlatform(realPlatform)
    }
  })

  it('logs out over ACP off Windows too (only the terminal window is Windows-only)', async () => {
    const seam = makeSeam({ platform: 'linux', bridges: () => [face(true)] })
    try {
      await expect(seam.service.logoutAgent('oc')).resolves.toEqual({ ok: true, kind: 'acp' })
      expect(seam.windows).toHaveLength(0)
      expect(seam.def.lastAuthAt).toBeUndefined()
      expect(seam.service.authStateOf('oc')).toBe('unauthenticated')
    } finally {
      stubPlatform(realPlatform)
    }
  })
})

function face(supported: boolean | undefined) {
  return {
    authMethods: () => undefined,
    authenticate: async () => { /* unused */ },
    logoutSupported: () => supported,
    logout: async () => { /* unused */ },
  }
}
