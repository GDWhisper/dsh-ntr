import { describe, expect, it } from 'vitest'
import { dispatchRpc } from '../../src/impl.ts'
import type { AgentUsageResult, DoubaoCheckinActionResult, DoubaoLoginStatus, DoubaoQuotaAuthStatus } from '../../src/protocol.ts'
import { fakeManager } from './harness.ts'

const result: AgentUsageResult = {
  agentId: 'agy',
  status: 'ok',
  fetchedAt: 1,
  groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', name: 'Five hour', window: '5h', remainingFraction: 0.5 }] }],
}

describe('agent/usage dispatch', () => {
  it('routes the agent id and refresh gesture', async () => {
    const manager = fakeManager()
    const calls: unknown[][] = []
    const withUsage = {
      ...manager,
      agentUsage: async (agentId: string, refresh?: boolean) => {
        calls.push([agentId, refresh])
        return result
      },
    }
    await expect(dispatchRpc(withUsage, 'agent/usage', { agentId: 'agy', refresh: true }))
      .resolves.toEqual({ ok: true, value: result })
    expect(calls).toEqual([['agy', true]])
  })

  it('validates payload before calling the manager', async () => {
    const manager = fakeManager()
    let calls = 0
    const withUsage = { ...manager, agentUsage: async () => { calls += 1; return result } }
    await expect(dispatchRpc(withUsage, 'agent/usage', { agentId: 'agy', refresh: 'yes' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(withUsage, 'agent/usage', {}))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    expect(calls).toBe(0)
  })

  it('reports unsupported on an older host half', async () => {
    await expect(dispatchRpc(fakeManager(), 'agent/usage', { agentId: 'agy' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
  })
})

describe('doubao/quota-auth dispatch', () => {
  function withAuth() {
    const calls: unknown[][] = []
    const surface = {
      start: async (): Promise<DoubaoQuotaAuthStatus> => { calls.push(['start']); return { state: 'pending' } },
      status: (): DoubaoQuotaAuthStatus => { calls.push(['status']); return { state: 'idle' } },
      cancel: (): DoubaoQuotaAuthStatus => { calls.push(['cancel']); return { state: 'idle' } },
      paste: async (cookie: string): Promise<DoubaoQuotaAuthStatus> => {
        calls.push(['paste', cookie])
        return { state: cookie.includes('sessionid') ? 'verified' : 'failed' }
      },
    }
    return { manager: { ...fakeManager(), doubaoQuotaAuth: surface }, calls }
  }

  it('routes start, status, cancel and paste', async () => {
    const { manager, calls } = withAuth()
    await expect(dispatchRpc(manager, 'doubao/quota-auth-start', {})).resolves.toEqual({ ok: true, value: { state: 'pending' } })
    await expect(dispatchRpc(manager, 'doubao/quota-auth-status', {})).resolves.toEqual({ ok: true, value: { state: 'idle' } })
    await expect(dispatchRpc(manager, 'doubao/quota-auth-cancel', {})).resolves.toEqual({ ok: true, value: { state: 'idle' } })
    await expect(dispatchRpc(manager, 'doubao/quota-auth-paste', { cookie: 'sessionid=s' })).resolves.toEqual({ ok: true, value: { state: 'verified' } })
    expect(calls).toEqual([['start'], ['status'], ['cancel'], ['paste', 'sessionid=s']])
  })

  it('validates the pasted cookie payload before calling the surface', async () => {
    const { manager, calls } = withAuth()
    await expect(dispatchRpc(manager, 'doubao/quota-auth-paste', {})).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'doubao/quota-auth-paste', { cookie: 42 })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    expect(calls).toEqual([])
  })

  it('reports unsupported on an older host half', async () => {
    await expect(dispatchRpc(fakeManager(), 'doubao/quota-auth-start', {})).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
    await expect(dispatchRpc(fakeManager(), 'doubao/quota-auth-status', {})).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
  })
})

describe('doubao/checkin dispatch', () => {
  it('routes to the surface checkin gesture and returns its result', async () => {
    let calls = 0
    const surface = {
      start: async (): Promise<DoubaoQuotaAuthStatus> => ({ state: 'idle' }),
      status: (): DoubaoQuotaAuthStatus => ({ state: 'idle' }),
      cancel: (): DoubaoQuotaAuthStatus => ({ state: 'idle' }),
      paste: async (): Promise<DoubaoQuotaAuthStatus> => ({ state: 'idle' }),
      checkin: async (): Promise<DoubaoCheckinActionResult> => {
        calls += 1
        return { state: 'claimed', rewardAmount: 200, message: '签到成功。' }
      },
    }
    const manager = { ...fakeManager(), doubaoQuotaAuth: surface }
    await expect(dispatchRpc(manager, 'doubao/checkin', {})).resolves.toEqual({ ok: true, value: { state: 'claimed', rewardAmount: 200, message: '签到成功。' } })
    expect(calls).toBe(1)
  })

  it('reports unsupported when the host half has no checkin method', async () => {
    const surface = {
      start: async (): Promise<DoubaoQuotaAuthStatus> => ({ state: 'idle' }),
      status: (): DoubaoQuotaAuthStatus => ({ state: 'idle' }),
      cancel: (): DoubaoQuotaAuthStatus => ({ state: 'idle' }),
      paste: async (): Promise<DoubaoQuotaAuthStatus> => ({ state: 'idle' }),
    }
    const manager = { ...fakeManager(), doubaoQuotaAuth: surface }
    await expect(dispatchRpc(manager, 'doubao/checkin', {})).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
    await expect(dispatchRpc(fakeManager(), 'doubao/checkin', {})).resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
  })
})

describe('doubao/login dispatch (in-panel QR sign-in)', () => {
  function withLogin() {
    const calls: unknown[][] = []
    const surface = {
      start: async (agentId: string): Promise<DoubaoLoginStatus> => {
        calls.push(['start', agentId])
        return { state: 'pending', agentId, qrDataUrl: 'data:image/png;base64,AAAA' }
      },
      status: (): DoubaoLoginStatus => { calls.push(['status']); return { state: 'pending', agentId: 'doubao' } },
      cancel: (): DoubaoLoginStatus => { calls.push(['cancel']); return { state: 'idle' } },
    }
    return { manager: { ...fakeManager(), doubaoLoginAuth: surface }, calls }
  }

  it('routes start, status and cancel with the agent id', async () => {
    const { manager, calls } = withLogin()
    await expect(dispatchRpc(manager, 'doubao/login-start', { agentId: 'doubao' }))
      .resolves.toMatchObject({ ok: true, value: { state: 'pending', agentId: 'doubao' } })
    await expect(dispatchRpc(manager, 'doubao/login-status', {})).resolves.toMatchObject({ ok: true, value: { state: 'pending' } })
    await expect(dispatchRpc(manager, 'doubao/login-cancel', {})).resolves.toEqual({ ok: true, value: { state: 'idle' } })
    expect(calls).toEqual([['start', 'doubao'], ['status'], ['cancel']])
  })

  it('start requires a non-empty agentId payload', async () => {
    const { manager, calls } = withLogin()
    await expect(dispatchRpc(manager, 'doubao/login-start', {})).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    await expect(dispatchRpc(manager, 'doubao/login-start', { agentId: 42 })).resolves.toMatchObject({ ok: false, error: { code: 'bad_payload' } })
    expect(calls).toEqual([])
  })

  it('reports unsupported on an older host half', async () => {
    await expect(dispatchRpc(fakeManager(), 'doubao/login-start', { agentId: 'doubao' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
    await expect(dispatchRpc(fakeManager(), 'doubao/login-status', {}))
      .resolves.toMatchObject({ ok: false, error: { code: 'unsupported' } })
  })
})
