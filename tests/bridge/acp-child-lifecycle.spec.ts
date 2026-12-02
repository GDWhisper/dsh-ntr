import { afterEach, describe, expect, it } from 'vitest'
import { AcpChildLifecycle, AcpLocalSubagentProvider, AcpLlmAdapter, acpLocalDelegateLabel, localChildRegistry, rememberLocalChild } from '../../src/bridge.ts'
import { createBridgeHarness, hostLoopTurn, until } from './harness.ts'
import { createContinuableHarness } from './continuable-harness.ts'

function lifecycleCtx() {
  const listeners = new Map<string, Set<(payload: unknown) => unknown>>()
  return {
    on: (event: string, listener: (payload: unknown) => unknown) => {
      const rows = listeners.get(event) ?? new Set<(payload: unknown) => unknown>()
      rows.add(listener)
      listeners.set(event, rows)
      return () => rows.delete(listener)
    },
    emit: async (event: string, payload: unknown) => {
      for (const listener of listeners.get(event) ?? []) await listener(payload)
    },
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  localChildRegistry().clear()
})

describe('AcpChildLifecycle (real stdio mock)', () => {
  it('DSH disposal retains the ACP session and a later turn reuses its identity', async () => {
    const harness = createBridgeHarness()
    const ctx = lifecycleCtx()
    const lifecycle = new AcpChildLifecycle({ ctx })
    cleanups.push(() => lifecycle.dispose(), () => harness.manager.shutdownAll())
    const agent = { id: 'lifecycle-child', session: { id: 'lifecycle-child' }, status: 'idle' }
    rememberLocalChild({ childId: 'lifecycle-child', targetAgentId: 'mock', generation: 1, agent, residency: 'live', autoAnswered: 0, refused: 0 })
    const adapter = new AcpLlmAdapter(harness.manager)
    await hostLoopTurn(adapter, {
      provider: 'acp', model: 'mock', sessionId: 'lifecycle-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'lifecycle first' }] }],
    })
    const before = harness.manager.chatSessions('lifecycle-child')[0]
    expect(before).toBeDefined()
    await ctx.emit('agent/disposed', { agent })
    expect(localChildRegistry().get('lifecycle-child')?.residency).toBe('disposed')
    expect(harness.manager.chatSessions('lifecycle-child')[0]?.sessionId).toBe(before?.sessionId)
    expect(harness.events.some(event => event.type === 'session/closed')).toBe(false)
    await hostLoopTurn(adapter, {
      provider: 'acp', model: 'mock', sessionId: 'lifecycle-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'lifecycle follow-up' }] }],
    })
    expect(harness.manager.chatSessions('lifecycle-child')[0]?.sessionId).toBe(before?.sessionId)
  }, 30_000)

  it('ignores a late disposed event from an older Agent generation', async () => {
    const ctx = lifecycleCtx()
    const lifecycle = new AcpChildLifecycle({ ctx })
    cleanups.push(() => lifecycle.dispose())
    const oldAgent = { id: 'child', session: { id: 'child' } }
    const currentAgent = { id: 'child', session: { id: 'child' } }
    rememberLocalChild({ childId: 'child', targetAgentId: 'mock', generation: 1, agent: oldAgent, residency: 'live', autoAnswered: 0, refused: 0 })
    await ctx.emit('agent/disposed', { agent: oldAgent })
    const child = localChildRegistry().get('child')
    if (child === undefined) throw new Error('missing child')
    child.agent = currentAgent
    child.residency = 'live'
    await ctx.emit('agent/disposed', { agent: oldAgent })
    expect(child.residency).toBe('live')
    expect(child.agent).toBe(currentAgent)
  })

  it('ignores a late end event from an older residency run', async () => {
    const ctx = lifecycleCtx()
    const lifecycle = new AcpChildLifecycle({ ctx })
    cleanups.push(() => lifecycle.dispose())
    rememberLocalChild({ childId: 'child', targetAgentId: 'mock', generation: 2, runId: 'new-run', agent: {}, residency: 'live', autoAnswered: 0, refused: 0 })
    await ctx.emit('subagent/end', { id: 'child', runId: 'old-run' })
    expect(localChildRegistry().get('child')?.residency).toBe('live')
    await ctx.emit('subagent/end', { id: 'child', runId: 'new-run' })
    expect(localChildRegistry().get('child')?.residency).toBe('disposed')
  })

  it('bounds a silent local child prompt and releases its activation capacity', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider(), maxActiveSubagents: 1 })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    harness.manager.setConfiguredDelegate({ timeoutMs: 1_000 })
    const activation = await harness.activate({
      prompt: 'HANG local timeout',
      label: acpLocalDelegateLabel('mock', 'HANG local timeout', {}),
      agentPreset: 'acp',
    })
    const result = await harness.resultOf(activation)
    expect(result.stopReason).toBe('error')
    expect(JSON.stringify(await harness.readSession(activation.childId))).toContain('timed out after 1000ms of silence')
    const next = await harness.activate({
      prompt: 'after local timeout',
      label: acpLocalDelegateLabel('mock', 'after local timeout', {}),
      agentPreset: 'acp',
    })
    expect((await harness.resultOf(next)).stopReason).toBe('completed')
  }, 60_000)

  it('only an explicit close destroys the retained ACP session', async () => {
    const harness = createBridgeHarness()
    cleanups.push(() => harness.manager.shutdownAll())
    await hostLoopTurn(new AcpLlmAdapter(harness.manager), {
      provider: 'acp', model: 'mock', sessionId: 'close-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'close me' }] }],
    })
    const sessionId = harness.manager.chatSessions('close-child')[0]?.sessionId
    expect(sessionId).toBeDefined()
    await harness.manager.closeSession(sessionId as string)
    await until(() => harness.events.some(event => event.type === 'session/closed' && event.sessionId === sessionId))
    expect(harness.manager.chatSessions('close-child')).toEqual([])
  }, 30_000)
})
