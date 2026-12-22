import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpChildPolicyService, AcpLlmAdapter, AcpLocalSubagentProvider, AgentMessageForward, autoPolicyFor, localChildRegistry, rememberLocalChild, acpLocalDelegateLabel } from '../../src/bridge.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'
import { createContinuableHarness } from './continuable-harness.ts'
import { createBridgeHarness, hostLoopTurn } from './harness.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  localChildRegistry().clear()
})

function policyHarness() {
  const harness = createBridgeHarness()
  const policy = new AcpChildPolicyService({
    hub: harness.hub,
    setPermissionPolicy: (sessionId, value) => harness.manager.setPermissionPolicy(sessionId, value),
    autoPolicy: autoPolicyFor,
  })
  const forward = new AgentMessageForward({ isBusy: (id, agentId) => harness.manager.childTurnBusy(id, agentId) })
  harness.manager.setChildInterop(forward, policy)
  cleanups.push(() => policy.dispose(), () => harness.manager.shutdownAll())
  return { ...harness, policy, forward }
}

describe('AcpChildPolicyService (real stdio mock)', () => {
  it('initializes the original parent with auto policy and audits automatic answers', async () => {
    const harness = policyHarness()
    rememberLocalChild({
      childId: 'policy-child',
      targetAgentId: 'mock',
      generation: 1,
      agent: { status: 'idle' },
      parentSessionId: 'parent',
      residency: 'live',
      autoAnswered: 0,
      refused: 0,
    })
    const { chunks } = await hostLoopTurn(new AcpLlmAdapter(harness.manager), {
      provider: 'acp',
      model: 'mock',
      sessionId: 'policy-child',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'PERM parent policy' }] }],
    })
    expect(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')).toContain('perm=allow1')
    expect(harness.policy.auditFor('policy-child')).toMatchObject({
      senderSessionId: 'parent', autoAnswered: 1, refused: 0,
      senders: { parent: { autoAnswered: 1, refused: 0 } },
    })
  }, 30_000)

  it('does not inherit auto policy for another sender, including after a new live session', async () => {
    const harness = policyHarness()
    rememberLocalChild({
      childId: 'policy-child',
      targetAgentId: 'mock',
      generation: 1,
      agent: { status: 'idle' },
      parentSessionId: 'parent-a',
      residency: 'live',
      autoAnswered: 0,
      refused: 0,
    })
    const session = await harness.manager.getOrCreateDshSession('policy-child', 'mock')
    harness.policy.initialize(session, { kind: 'allow', childId: 'policy-child', senderSessionId: 'parent-b', sourceKind: 'agent-message' })
    expect(session.permissionPolicy).toEqual({ mode: 'wait', windowMs: 0, preferOnce: true })
  }, 30_000)

  it('reapplies parent policy when the same child is resumed', async () => {
    const harness = policyHarness()
    rememberLocalChild({
      childId: 'policy-child',
      targetAgentId: 'mock',
      generation: 2,
      agent: { status: 'idle' },
      parentSessionId: 'parent-a',
      residency: 'live',
      autoAnswered: 0,
      refused: 0,
    })
    const session = await harness.manager.getOrCreateDshSession('policy-child', 'mock')
    harness.policy.initialize(session, { kind: 'allow', childId: 'policy-child', senderSessionId: 'parent-a', sourceKind: 'user' })
    expect(session.permissionPolicy).toEqual(autoPolicyFor('mock'))
  }, 30_000)

  it('real child inherits parent auto and records the sender-specific audit', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const activation = await harness.activate({
      prompt: 'PERM runtime parent',
      label: acpLocalDelegateLabel('mock', 'PERM runtime parent', {}),
      agentPreset: 'acp',
    })
    expect((await harness.resultOf(activation)).stopReason).toBe('completed')
    expect(harness.childPolicy.auditFor(activation.childId)).toMatchObject({
      autoAnswered: 1,
      senders: { [harness.root.id]: { autoAnswered: 1, refused: 0 } },
    })
  }, 60_000)

  it('browser direct follow-up uses the browser sender and never inherits parent auto', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const first = await harness.activate({
      prompt: 'first browser-owned child',
      label: acpLocalDelegateLabel('mock', 'first browser-owned child', {}),
      agentPreset: 'acp',
    })
    await harness.resultOf(first)
    expect(harness.childPolicy.auditFor(first.childId)).toMatchObject({ autoAnswered: 0, refused: 0 })
    expect(localChildRegistry().get(first.childId)).toMatchObject({ residency: 'disposed', hasPrompted: true })
    const initialize = vi.spyOn(harness.childPolicy, 'initialize')
    await harness.promptChild(first.childId, 'browser direct follow-up')
    expect(initialize).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ senderSessionId: 'user', sourceKind: 'user' }))
    expect(localChildRegistry().get(first.childId)).toMatchObject({ residency: 'disposed', hasPrompted: true })
    const registry = (harness.manager as unknown as { registry: { sessionAt(id: string, agentId: string): LiveSession | undefined } }).registry
    expect(registry.sessionAt(first.childId, 'mock')?.permissionPolicy).toEqual({ mode: 'wait', windowMs: 0, preferOnce: true })
    expect(harness.childPolicy.auditFor(first.childId)).toMatchObject({ autoAnswered: 0, refused: 0 })
  }, 90_000)

  it('real follow-up from a different sender gets wait policy instead of inheriting auto', async () => {
    const harness = await createContinuableHarness({ provider: new AcpLocalSubagentProvider() })
    cleanups.push(async () => { await harness.dispose(); harness.removeWorkspace() })
    const first = await harness.activate({
      prompt: 'first child',
      label: acpLocalDelegateLabel('mock', 'first child', {}),
      agentPreset: 'acp',
    })
    await harness.resultOf(first)
    const sender = await harness.activate({
      prompt: 'SLOW sibling sender',
      label: acpLocalDelegateLabel('mock', 'SLOW sibling sender', {}),
      agentPreset: 'acp',
    })
    const senderAgent = harness.ctx.agents.get(sender.childId)
    expect(senderAgent).toBeDefined()
    await harness.sendMessage(first.childId, 'other sender follow-up', senderAgent)
    const registry = (harness.manager as unknown as { registry: { sessionAt(id: string, agentId: string): LiveSession | undefined } }).registry
    // Wait only for the follow-up admission to apply its sender policy: the
    // sibling's SLOW turn stays busy for 5s, and afterEach disposal cancels the
    // in-flight follow-up/sibling instead of waiting for natural settlement.
    await vi.waitFor(() => {
      expect(registry.sessionAt(first.childId, 'mock')?.permissionPolicy).toEqual({ mode: 'wait', windowMs: 0, preferOnce: true })
    }, { timeout: 30_000 })
  }, 90_000)
})
