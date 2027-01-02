import { describe, expect, it } from 'vitest'
import { SessionRegistryService, type SessionRegistryHost } from '../src/bridge/session-registry-service.ts'
import { EventHub } from '../src/impl.ts'
import type { AcpConversationChoice } from '../src/protocol.ts'

function makeRegistry(defaultId?: string) {
  let persistCount = 0
  const patches: Array<{ dshSessionId: string; patch: Partial<AcpConversationChoice> }> = []
  const host: SessionRegistryHost = {
    hub: new EventHub(),
    defOf: id => id === 'alpha' || id === 'beta' ? { id } as never : undefined,
    defaultAgentId: () => defaultId,
    subagents: { recordsFor: () => undefined, forget: () => {} },
    canForkNow: () => false,
    forkSession: async () => { throw new Error('fork must not run') },
    patchChatChoice: (dshSessionId, patch) => {
      patches.push({ dshSessionId, patch })
      const picks = registry.picks
      const current = picks.get(dshSessionId)
      const next = { ...current, ...patch }
      if (patch.agentId !== undefined && patch.agentId !== current?.agentId) {
        for (const key of ['modelId', 'effort', 'mode', 'extraConfigs'] as const) {
          if (!(key in patch)) delete (next as Record<string, unknown>)[key]
        }
      }
      if (next.modelId === undefined) delete next.modelId
      if (next.locked !== true) delete next.locked
      picks.set(dshSessionId, next)
    },
    applyChatChoice: async () => {},
    applyAgentDefaultMode: async () => {},
    syncConversationRoute: () => {},
    persistAgents: () => { persistCount++ },
    closeSessionHolder: () => {},
    dropReleasedHolder: () => {},
  }
  const registry = new SessionRegistryService(host)
  return { registry, patches, persistCount: () => persistCount }
}

describe('SessionRegistryService portable fork edges', () => {
  it('throws unknown_agent when parent has no session, no choice and no default agent', async () => {
    const { registry } = makeRegistry(undefined)
    await expect(registry.adoptForkedSession('child-x', 'ghost-parent', { mode: 'portable' }))
      .rejects.toMatchObject({ code: 'unknown_agent' })
    expect(registry.picks.get('child-x')).toBeUndefined()
  })

  it('falls back to defaultAgentId when parent has no choice or session, and preserves explicit reason', async () => {
    const { registry } = makeRegistry('alpha')
    await expect(registry.adoptForkedSession('child-y', 'unknown-parent', { mode: 'portable', reason: 'history' }))
      .resolves.toEqual({ mode: 'portable', reason: 'history' })
    expect(registry.picks.get('child-y')).toEqual({
      agentId: 'alpha',
      pendingHandoff: { reason: 'history', fromAgentId: 'alpha' },
    })
  })

  it('patches only the axes the portable parent actually picked (no undefined axis keys)', async () => {
    const { registry, patches } = makeRegistry('alpha')
    registry.picks.set('parent', { agentId: 'alpha', modelId: 'alpha@m1', pendingHandoff: { reason: 'history' } })
    await registry.adoptForkedSession('child', 'parent', { mode: 'portable' })
    const patch = patches.find(entry => entry.dshSessionId === 'child')?.patch
    expect(patch).toBeDefined()
    expect(patch).toMatchObject({ agentId: 'alpha', modelId: 'alpha@m1' })
    expect(Object.hasOwn(patch!, 'effort')).toBe(false)
    expect(Object.hasOwn(patch!, 'mode')).toBe(false)
    expect(Object.hasOwn(patch!, 'extraConfigs')).toBe(false)
  })

  it('rejects id_conflict for a locked child even with no session rows, and skips fork capability for single-session agents', async () => {
    const { registry } = makeRegistry(undefined)
    registry.picks.set('locked-child', { agentId: 'alpha', locked: true })
    await expect(registry.adoptForkedSession('locked-child', 'parent', { mode: 'portable' }))
      .rejects.toMatchObject({ code: 'id_conflict' })

    registry.picks.set('single-parent', { agentId: 'alpha' })
    await expect(registry.adoptForkedSession('single-child', 'single-parent', { mode: 'portable' }))
      .resolves.toEqual({ mode: 'portable', reason: 'history' })
  })

  it('throws unknown_agent when the parent names a removed agent and no default agent is configured', async () => {
    const { registry } = makeRegistry(undefined)
    registry.picks.set('deleted-only-parent', { agentId: 'removed-agent', locked: true })
    await expect(registry.adoptForkedSession('child-from-deleted', 'deleted-only-parent', { mode: 'portable' }))
      .rejects.toMatchObject({ code: 'unknown_agent' })
    expect(registry.picks.get('child-from-deleted')).toBeUndefined()
  })

  it('falls back to defaultAgentId without copying stale vocabulary when parent agent was removed', async () => {
    const { registry } = makeRegistry('beta')
    registry.picks.set('deleted-agent-parent', {
      agentId: 'removed-agent',
      locked: true,
      modelId: 'removed-agent@old',
      effort: 'high',
      mode: 'plan',
      extraConfigs: { foo: 'bar' },
    })
    await expect(registry.adoptForkedSession('child-from-deleted', 'deleted-agent-parent', { mode: 'portable', reason: 'released' }))
      .resolves.toEqual({ mode: 'portable', reason: 'released' })
    expect(registry.picks.get('child-from-deleted')).toEqual({
      agentId: 'beta',
      pendingHandoff: { reason: 'released', fromAgentId: 'removed-agent' },
    })
  })
})
