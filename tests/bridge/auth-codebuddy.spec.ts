import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { describe, expect, it } from 'vitest'

import { AuthService, createAuthService, type AuthBridgeFace, type AuthServiceHost } from '../../src/bridge/auth-service.ts'
import type { AgentBridge } from '../../src/bridge/agent-bridge.ts'
import type { AgentAuthMethodView } from '../../src/protocol.ts'

const METHOD: AgentAuthMethodView = {
  id: 'internal',
  name: 'Login with WeChat',
  kind: 'agent',
  region: 'cn',
}

// Never touch the developer's real ~/.codebuddy: the release probe reads this
// directory and treats a missing settings/cache file as no evidence.
const DEF = {
  id: 'codebuddy',
  command: 'codebuddy',
  args: ['--acp'],
  env: { CODEBUDDY_CONFIG_DIR: join(tmpdir(), `dsh-ntr-codebuddy-auth-${process.pid}`) },
}

function bridgeOf(verdict: 'authenticated' | 'unauthenticated' | undefined): AuthBridgeFace {
  return {
    authMethods: () => [METHOD],
    authenticate: async () => { /* not used */ },
    logoutSupported: () => false,
    logout: async () => { /* not used */ },
    agentRequest: () => async () => {
      if (verdict === undefined) throw new Error('extension unsupported')
      return verdict === 'authenticated' ? { userInfo: { userId: 'u', userName: 'U' } } : {}
    },
  }
}

function makeService(options: {
  def?: typeof DEF
  bridges?: AuthBridgeFace[]
  probe?: AuthBridgeFace & { ensureReady(): Promise<void>; stop(): Promise<void> }
} = {}) {
  const released: string[] = []
  const published: string[] = []
  const host: AuthServiceHost = {
    defOf: () => options.def ?? DEF,
    bridgesOf: () => options.bridges ?? [],
    bridgeForProbe: () => {
      if (options.probe === undefined) throw new Error('this test did not expect a cold probe')
      return options.probe
    },
    releaseProbe: agentId => { released.push(agentId) },
    persistAgents: () => { /* not used */ },
    publishCatalog: agentId => { published.push(agentId) },
    probeLoginState: async () => undefined,
  }
  return { service: new AuthService(host), released, published }
}

describe('CodeBuddy login-state probe', () => {
  it('folds a live bridge verdict into authMethods and the state map', async () => {
    const live = bridgeOf('authenticated')
    const seam = makeService({ bridges: [live] })

    const result = await seam.service.authMethods('codebuddy')

    expect(result.authState).toBe('authenticated')
    expect(seam.service.authStateOf('codebuddy')).toBe('authenticated')
    expect(seam.published).toContain('codebuddy')
    expect(seam.released).toEqual([])
  })

  it('reports a signed-out extension answer as unauthenticated', async () => {
    const seam = makeService({ bridges: [bridgeOf('unauthenticated')] })

    const result = await seam.service.authMethods('codebuddy')

    expect(result.authState).toBe('unauthenticated')
    expect(seam.service.authStateOf('codebuddy')).toBe('unauthenticated')
  })

  it('probes a cold bridge and releases it after the read', async () => {
    let ensured = 0
    const probe = {
      ...bridgeOf('authenticated'),
      ensureReady: async () => { ensured += 1 },
      stop: async () => { /* not used */ },
    }
    const seam = makeService({ probe })

    const result = await seam.service.authMethods('codebuddy')

    expect(result.authState).toBe('authenticated')
    expect(ensured).toBe(1)
    expect(seam.released).toContain('codebuddy')
  })

  it('does not ask a non-CodeBuddy agent for the private extension', async () => {
    let called = 0
    const live: AuthBridgeFace = {
      ...bridgeOf('authenticated'),
      agentRequest: () => {
        called += 1
        return async () => ({ userInfo: { userId: 'u' } })
      },
    }
    const seam = makeService({
      def: { ...DEF, command: 'opencode' },
      bridges: [live],
    })

    const result = await seam.service.authMethods('codebuddy')

    expect(called).toBe(0)
    expect(result.authState).toBeUndefined()
  })

  it('treats a missing extension answer as no evidence, not signed out', async () => {
    const probe = {
      ...bridgeOf(undefined),
      ensureReady: async () => { /* no-op */ },
      stop: async () => { /* not used */ },
    }
    const seam = makeService({ bridges: [bridgeOf(undefined)], probe })

    const result = await seam.service.authMethods('codebuddy')

    expect(result.authState).toBeUndefined()
    expect(seam.service.authStateOf('codebuddy')).toBeUndefined()
    expect(seam.released).toContain('codebuddy')
  })

  it('treats the cbc alias as CodeBuddy', async () => {
    const seam = makeService({
      def: { ...DEF, command: 'cbc' },
      bridges: [bridgeOf('authenticated')],
    })

    const result = await seam.service.authMethods('codebuddy')

    expect(result.authState).toBe('authenticated')
  })

  it('falls through to a later live bridge when the first one cannot answer', async () => {
    const seam = makeService({
      bridges: [bridgeOf(undefined), bridgeOf('authenticated')],
    })

    const result = await seam.service.authMethods('codebuddy')

    expect(result.authState).toBe('authenticated')
  })

  it('coalesces concurrent reads so the shared probe is released once', async () => {
    let ensured = 0
    let requests = 0
    const probe = {
      ...bridgeOf('authenticated'),
      agentRequest: () => async () => {
        requests += 1
        await new Promise(resolve => setTimeout(resolve, 10))
        return { userInfo: { userId: 'u' } }
      },
      ensureReady: async () => { ensured += 1 },
      stop: async () => { /* not used */ },
    }
    const seam = makeService({ probe })

    const [first, second] = await Promise.all([
      seam.service.authMethods('codebuddy'),
      seam.service.authMethods('codebuddy'),
    ])

    expect(first.authState).toBe('authenticated')
    expect(second.authState).toBe('authenticated')
    expect(ensured).toBe(1)
    expect(requests).toBe(1)
    expect(seam.released).toEqual(['codebuddy'])
  })

  it('probes even when only a cached method list survives a stopped bridge', async () => {
    const parked = {
      authMethods: () => undefined,
      agentRequest: () => undefined,
      authenticate: async () => { /* not used */ },
      logoutSupported: () => false,
      logout: async () => { /* not used */ },
      releaseAll: () => { /* not used */ },
    } as unknown as AgentBridge
    let released = 0
    const probe = {
      authMethods: () => undefined,
      agentRequest: () => async () => ({ userInfo: { userId: 'u' } }),
      authenticate: async () => { /* not used */ },
      logoutSupported: () => false,
      logout: async () => { /* not used */ },
      ensureReady: async () => { /* already ready */ },
      releaseAll: () => { /* not used */ },
    } as unknown as AgentBridge
    const service = createAuthService({
      defOf: () => DEF,
      bridges: () => [parked],
      probeBridge: () => probe,
      releaseProbe: () => { released += 1 },
      persistAgents: () => { /* not used */ },
      publishCatalog: () => { /* not used */ },
    })
    service.noteMethods('codebuddy', [{ id: 'internal', name: 'Login with WeChat', type: 'agent' }])

    const result = await service.authMethods('codebuddy')

    expect(result.authState).toBe('authenticated')
    expect(result.methods.map(method => method.id)).toEqual(['internal'])
    expect(released).toBe(1)
  })
})
