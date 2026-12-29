/**
 * Safety rails for ACP v2 auto-negotiation (pure orchestration; no subprocess).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  claimAcpV2Agent, isAcpV2Agent, markAcpV2Agent, resetAcpProtocolHints, unmarkAcpV2Agent,
} from '../../src/bridge/acp-v2-identity.ts'
import {
  runWithAcpV2Retry, runWithAcpV2SpawnNegotiation, type AcpNegotiationContext,
} from '../../src/bridge/acp-protocol-negotiation.ts'

function negotiationCtx(overrides: Partial<AcpNegotiationContext> = {}): AcpNegotiationContext {
  return {
    owner: {},
    isV2: () => false,
    declaredV2: () => false,
    mark: vi.fn(),
    claim: vi.fn(),
    unmark: vi.fn(() => true),
    canSwitch: () => true,
    reset: vi.fn(),
    restart: vi.fn(async () => {}),
    ...overrides,
  }
}

describe('ACP v2 auto-negotiation safety', () => {
  it('refuses to switch a bridge that still has live sessions', async () => {
    const ctx = negotiationCtx({ canSwitch: () => false })
    await expect(runWithAcpV2Retry(ctx, async () => { throw { code: -32601, message: 'Method not found' } }))
      .rejects.toMatchObject({ code: -32601 })
    expect(ctx.mark).not.toHaveBeenCalled()
    expect(ctx.reset).not.toHaveBeenCalled()
    expect(ctx.restart).not.toHaveBeenCalled()
  })

  it('never treats bare -32601 from a probe as a v2-only signal', async () => {
    const ctx = negotiationCtx({ phase: 'probe' })
    await expect(runWithAcpV2Retry(ctx, async () => { throw { code: -32601, message: 'Method not found' } }))
      .rejects.toMatchObject({ code: -32601 })
    expect(ctx.mark).not.toHaveBeenCalled()
    let calls = 0
    const explicit = negotiationCtx({ phase: 'probe' })
    await expect(runWithAcpV2Retry(explicit, async () => {
      calls += 1
      if (calls === 1) throw { code: -32601, message: 'agent serves ACP v2 only' }
      return 'ok'
    })).resolves.toBe('ok')
    expect(explicit.mark).toHaveBeenCalledTimes(1)
    expect(explicit.restart).toHaveBeenCalledTimes(1)
  })

  it('lets a concurrent first caller join the in-flight upgrade after a connection-close error', async () => {
    let upgraded = false
    let releaseRestart: (() => void) | undefined
    let restartStarted: (() => void) | undefined
    const started = new Promise<void>(resolve => { restartStarted = resolve })
    const restartGate = new Promise<void>(resolve => { releaseRestart = resolve })
    const shared = {
      owner: {},
      isV2: () => upgraded,
      declaredV2: () => false,
      mark: vi.fn(() => { upgraded = true }),
      claim: vi.fn(),
      unmark: vi.fn(() => { upgraded = false; return true }),
      canSwitch: () => true,
      reset: vi.fn(),
      restart: vi.fn(() => { restartStarted?.(); return restartGate }),
    }
    let rejectA: ((error: unknown) => void) | undefined
    let rejectB: ((error: unknown) => void) | undefined
    const workA = vi.fn(async () => {
      if (workA.mock.calls.length === 1) return await new Promise<string>((_, reject) => { rejectA = reject })
      return 'A'
    })
    const workB = vi.fn(async () => {
      if (workB.mock.calls.length === 1) return await new Promise<string>((_, reject) => { rejectB = reject })
      return 'B'
    })
    const first = runWithAcpV2Retry(shared, workA)
    const second = runWithAcpV2Retry({ ...shared }, workB)
    rejectA?.({ code: -32601, message: 'Method not found' })
    await started
    rejectB?.(new Error('ACP connection closed'))
    await Promise.resolve()
    releaseRestart?.()
    await expect(Promise.all([first, second])).resolves.toEqual(['A', 'B'])
    expect(shared.restart).toHaveBeenCalledTimes(1)
    expect(shared.mark).toHaveBeenCalledTimes(1)
  })

  it('falls back to v1 once when a hint-derived v2 initialize fails', async () => {
    let upgraded = true
    const spawns: string[] = []
    const ctx = {
      owner: {},
      isV2: () => upgraded,
      declaredV2: () => false,
      mark: vi.fn(),
      claim: vi.fn(),
      unmark: vi.fn(() => { upgraded = false; return true }),
      canSwitch: () => true,
      reset: vi.fn(),
      restart: vi.fn(),
      setStarting: vi.fn(),
      initProtocolVersion: () => 1,
    }
    await runWithAcpV2SpawnNegotiation(ctx, 7, async () => {
      spawns.push(upgraded ? 'v2' : 'v1')
      if (upgraded) throw new Error('agent answered ACP protocol version 1, expected ACP v2')
    })
    expect(spawns).toEqual(['v2', 'v1'])
    expect(ctx.unmark).toHaveBeenCalledTimes(1)
    expect(ctx.reset).toHaveBeenCalledTimes(1)
  })

  it('keeps a shared hint when another bridge already owns it', async () => {
    const ctx = {
      owner: {},
      isV2: () => true,
      declaredV2: () => false,
      mark: vi.fn(),
      claim: vi.fn(),
      unmark: vi.fn(() => false),
      canSwitch: () => true,
      reset: vi.fn(),
      restart: vi.fn(),
      setStarting: vi.fn(),
      initProtocolVersion: () => 1,
    }
    await expect(runWithAcpV2SpawnNegotiation(ctx, 7, async () => { throw new Error('v2 init failed') }))
      .rejects.toThrow('v2 init failed')
    expect(ctx.reset).not.toHaveBeenCalled()
  })

  it('only clears a negotiated hint when its last owning bridge releases it', () => {
    resetAcpProtocolHints()
    const first = {}
    const second = {}
    const def = { id: 'owned-hint', command: 'adapter', args: ['--acp'] }
    markAcpV2Agent(def, first)
    claimAcpV2Agent(def, second)
    expect(unmarkAcpV2Agent(def, second)).toBe(false)
    expect(isAcpV2Agent(def)).toBe(true)
    expect(unmarkAcpV2Agent(def, first)).toBe(true)
    expect(isAcpV2Agent(def)).toBe(false)
    resetAcpProtocolHints()
  })
})
