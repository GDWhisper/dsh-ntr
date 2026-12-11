/**
 * The terminal login's outcome handling, at the service seam where no
 * console ever opens.
 *
 * The invariant: a failed/aborted window is evidence about the ATTEMPT, not
 * about the credential. The reported bug: the login click's status probe
 * found a stored credential (已登录), then the user opened the login window
 * and closed it, and the badge flipped to 未登录 even though the credential
 * was still there. The agent's own status command is the strongest evidence
 * available and must own the state; the window's exit code never overrides
 * it, and a failed attempt never demotes a state the probe has not
 * contradicted.
 */

import { describe, expect, it } from 'vitest'
import { AuthService, type AuthServiceHost } from '../../src/bridge/auth-service.ts'
import type { LoginWindowOptions, LoginWindowResult } from '../../src/bridge/login-terminal.ts'
import type { AgentAuthMethodView } from '../../src/protocol.ts'

const TERMINAL: AgentAuthMethodView = { id: 'terminal-login', name: 'Terminal', kind: 'terminal', args: ['--login'] }
const COMMAND = 'opencode acp --login'

type Verdict = 'authenticated' | 'unauthenticated' | undefined

interface Seam {
  service: AuthService
  def: { id: string; command: string; args?: string[]; env?: Record<string, string>; lastAuthAt?: number; lastAuthMethodId?: string }
  windows: LoginWindowOptions[]
  published: string[]
  persists: number
  probes: number
}

function windowResult(partial: Partial<LoginWindowResult>): LoginWindowResult {
  return { exitCode: 0, resultFile: 'unused', timedOut: false, ...partial }
}

function makeSeam(options: {
  window?: (options: LoginWindowOptions) => Promise<LoginWindowResult>
  probe?: () => Verdict | Promise<Verdict>
} = {}): Seam {
  const def: Seam['def'] = { id: 'oc', command: 'opencode', args: ['acp'], env: {} }
  const seam: Seam = {
    service: undefined as unknown as AuthService,
    def,
    windows: [],
    published: [],
    persists: 0,
    probes: 0,
  }
  // A live bridge answers the methods, so the terminal path never needs to
  // spawn a probe-scope bridge.
  const bridge = {
    authMethods: () => [TERMINAL],
    authenticate: async () => { /* not used by the terminal path */ },
    logoutSupported: () => false,
    logout: async () => { /* not used */ },
  }
  const host: AuthServiceHost = {
    defOf: () => def,
    bridgesOf: () => [bridge],
    bridgeForProbe: () => { throw new Error('the terminal login path must not probe a bridge') },
    releaseProbe: () => { /* never used here */ },
    persistAgents: () => { seam.persists += 1 },
    publishCatalog: agentId => { seam.published.push(agentId) },
    runInWindow: async input => {
      seam.windows.push(input)
      return options.window ? await options.window(input) : windowResult({ exitCode: 0 })
    },
    probeLoginState: async () => {
      seam.probes += 1
      return options.probe ? await options.probe() : undefined
    },
  }
  seam.service = new AuthService(host)
  return seam
}

describe('a terminal login that ran and did not succeed', () => {
  it('does not demote an agent its own status probe still calls signed in', async () => {
    // The reported sequence: the Login click's probe already observed a
    // stored credential, then the user opened the window and closed it.
    const verdicts: Verdict[] = ['authenticated', 'authenticated']
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: 1, timedOut: false }),
      probe: async () => verdicts.shift(),
    })
    await seam.service.authMethods('oc')
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
    const publishedBefore = seam.published.length

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'exit-code', command: COMMAND })
    // The probe's verdict owns the state; the window's failure does not.
    expect(seam.probes).toBe(2)
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
    // A repeat of the same state is silent (no exposure frame).
    expect(seam.published.length).toBe(publishedBefore)
    // Nothing was recorded as a login either.
    expect(seam.persists).toBe(0)
    expect(seam.def.lastAuthAt).toBeUndefined()
  })

  it('flips the state when the probe says the credential is gone', async () => {
    const verdicts: Verdict[] = ['authenticated', 'unauthenticated']
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: 7 }),
      probe: async () => verdicts.shift(),
    })
    await seam.service.authMethods('oc')
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
    const publishedBefore = seam.published.length

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'exit-code' })
    expect(seam.service.authStateOf('oc')).toBe('unauthenticated')
    // The flip is announced, not just stored.
    expect(seam.published.length).toBe(publishedBefore + 1)
  })

  it('keeps a known authenticated state when the probe cannot answer', async () => {
    // Absence of evidence is not evidence of absence: no recipe answered
    // after the window closed, but the earlier observation still stands.
    const verdicts: Verdict[] = ['authenticated', undefined]
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: 1 }),
      probe: async () => verdicts.shift(),
    })
    await seam.service.authMethods('oc')
    expect(seam.service.authStateOf('oc')).toBe('authenticated')

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'exit-code' })
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
  })

  it('still says 未登录 when a never-observed agent has no probe answer', async () => {
    const seam = makeSeam({ window: async () => windowResult({ exitCode: 1 }), probe: async () => undefined })

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'exit-code' })
    expect(seam.service.authStateOf('oc')).toBe('unauthenticated')
  })

  it('records authenticated from the probe even with no prior observation', async () => {
    // A caller that never ran the panel-open probe (or an older page) must
    // still learn the truth from the post-failure check.
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: 1 }),
      probe: async () => 'authenticated',
    })

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'exit-code' })
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
  })

  it('leaves an existing login record untouched when the attempt fails', async () => {
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: 1 }),
      probe: async () => 'authenticated',
    })
    seam.def.lastAuthAt = 1_700_000_000_000
    seam.def.lastAuthMethodId = 'oauth'

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result.ok).toBe(false)
    expect(seam.persists).toBe(0)
    expect(seam.def.lastAuthAt).toBe(1_700_000_000_000)
    expect(seam.def.lastAuthMethodId).toBe('oauth')
  })

  it('treats a user-closed window (-1) the same way: the probe decides', async () => {
    const verdicts: Verdict[] = ['authenticated', 'authenticated']
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: -1, timedOut: false }),
      probe: async () => verdicts.shift(),
    })
    await seam.service.authMethods('oc')

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'window-closed' })
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
  })

  it('uses the probe after a host timeout too', async () => {
    const verdicts: Verdict[] = ['authenticated', 'authenticated']
    const seam = makeSeam({
      window: async () => windowResult({ exitCode: -1, timedOut: true }),
      probe: async () => verdicts.shift(),
    })
    await seam.service.authMethods('oc')

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'timeout' })
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
  })
})

describe('terminal login outcomes that are not failures', () => {
  it('a successful login records the date and needs no status probe', async () => {
    const seam = makeSeam({ window: async () => windowResult({ exitCode: 0 }) })

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toEqual({ ok: true, methodId: 'terminal-login', command: COMMAND })
    expect(seam.probes).toBe(0)
    expect(seam.persists).toBe(1)
    expect(seam.def.lastAuthAt).toBeTypeOf('number')
    expect(seam.def.lastAuthMethodId).toBe('terminal-login')
    expect(seam.service.authStateOf('oc')).toBe('authenticated')
  })

  it('a window that never opened moves nothing (nothing ran)', async () => {
    const seam = makeSeam({ window: async () => { throw new Error('no console available') } })

    const result = await seam.service.authenticateAgent('oc', 'terminal-login', COMMAND)

    expect(result).toMatchObject({ ok: false, reason: 'window-unsupported' })
    expect(seam.probes).toBe(0)
    expect(seam.persists).toBe(0)
    expect(seam.published).toHaveLength(0)
    expect(seam.service.authStateOf('oc')).toBeUndefined()
  })
})