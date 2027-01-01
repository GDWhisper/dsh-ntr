import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ChatChoiceService, type ChatChoiceHost } from '../src/bridge/chat-choice-service.ts'
import { PersistenceService, type PersistenceHost } from '../src/bridge/persistence-service.ts'
import { routeBindingRegistry } from '../src/bridge/registries.ts'
import { EventHub } from '../src/impl.ts'
import type { AcpConversationChoice } from '../src/protocol.ts'

const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-choice-handoff-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

function makeChoices(initial?: Record<string, AcpConversationChoice>) {
  const picks = new Map<string, AcpConversationChoice>(Object.entries(initial ?? {}))
  const persisted: Array<Map<string, AcpConversationChoice>> = []
  const defs = new Map([
    ['alpha', { id: 'alpha' }],
    ['beta', { id: 'beta' }],
  ] as never)
  const host: ChatChoiceHost = {
    hub: new EventHub(),
    defOf: agentId => defs.get(agentId) as never,
    catalogFor: () => undefined,
    reasoningMeta: () => undefined,
    modelReasoning: () => undefined,
    sessions: () => [],
    bridgeForSession: () => { throw new Error('no bridge in unit test') },
    chatAgentFor: dshSessionId => picks.get(dshSessionId)?.agentId,
    lockedAgentFor: dshSessionId => picks.get(dshSessionId)?.locked === true ? picks.get(dshSessionId)?.agentId : undefined,
    autoDefault: () => undefined,
    persistAgents: () => { persisted.push(new Map(picks)) },
  }
  return { picks, persisted, service: new ChatChoiceService(host, picks) }
}

describe('ChatChoiceService pendingHandoff', () => {
  it('preserves pendingHandoff across an agent switch while resetting agent-specific fields', () => {
    const { picks, service } = makeChoices({
      child: {
        agentId: 'alpha',
        modelId: 'alpha@m1',
        effort: 'high',
        mode: 'plan',
        extraConfigs: { flag: true },
        pendingHandoff: { reason: 'released', fromAgentId: 'alpha' },
      },
    })
    service.patchChatChoice('child', { agentId: 'beta' })
    expect(picks.get('child')).toEqual({
      agentId: 'beta',
      pendingHandoff: { reason: 'released', fromAgentId: 'alpha' },
    })
    expect(routeBindingRegistry().conversations.get('child')).toBe('beta')
    routeBindingRegistry().conversations.delete('child')
  })

  it('honors explicit overwrite and explicit clear of pendingHandoff on an agent switch', () => {
    const { picks, service } = makeChoices({
      child: { agentId: 'alpha', pendingHandoff: { reason: 'history', fromAgentId: 'alpha' } },
    })
    service.patchChatChoice('child', { agentId: 'beta', pendingHandoff: { reason: 'unsupported' } })
    expect(picks.get('child')?.pendingHandoff).toEqual({ reason: 'unsupported' })

    service.patchChatChoice('child', { agentId: 'alpha', pendingHandoff: undefined })
    expect(picks.get('child')).toEqual({ agentId: 'alpha' })
    expect('pendingHandoff' in picks.get('child')!).toBe(false)
  })

  it('clears pendingHandoff through clearPendingHandoff and persists once, no-op when absent', () => {
    const { picks, persisted, service } = makeChoices({
      child: { agentId: 'alpha', modelId: 'alpha@m1', pendingHandoff: { reason: 'fallback', fromAgentId: 'alpha' } },
      plain: { agentId: 'alpha' },
    })
    service.clearPendingHandoff('child')
    expect(picks.get('child')).toEqual({ agentId: 'alpha', modelId: 'alpha@m1' })
    expect(persisted).toHaveLength(1)

    service.clearPendingHandoff('plain')
    service.clearPendingHandoff('missing')
    expect(persisted).toHaveLength(1)
  })
})

describe('ChatChoiceService effort pre-flight model resolution', () => {
  const wide = { efforts: [{ id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] }
  const narrow = { efforts: [{ id: 'high', name: 'High' }] }

  function makeGate(id: string, options: {
    pick?: AcpConversationChoice
    rows?: Array<{ agentId: string; modelId?: string; lifecycle: 'live' | 'parked' }>
    auto?: { agentId?: string; modelId?: string }
  }) {
    const picks = new Map<string, AcpConversationChoice>()
    if (options.pick !== undefined) picks.set(id, options.pick)
    const host: ChatChoiceHost = {
      hub: new EventHub(),
      defOf: agentId => ({ id: agentId }) as never,
      catalogFor: () => undefined,
      reasoningMeta: () => undefined,
      modelReasoning: (_agentId, modelValue) => modelValue === 'wide' ? wide : narrow,
      sessions: () => (options.rows ?? []).map(row => ({
        dshSessionId: id,
        agentId: row.agentId,
        modelId: row.modelId,
        lifecycle: row.lifecycle,
      }) as never),
      bridgeForSession: () => { throw new Error('parked only') },
      chatAgentFor: () => picks.get(id)?.agentId ?? 'alpha',
      lockedAgentFor: () => undefined,
      autoDefault: () => options.auto,
      persistAgents: () => {},
    }
    return { picks, service: new ChatChoiceService(host, picks) }
  }

  it('resolves the displayed model as pick, then parked row, then auto-default only with no row', async () => {
    const pickWins = makeGate('gate-pick', {
      pick: { agentId: 'alpha', modelId: 'alpha@wide' },
      rows: [{ agentId: 'alpha', modelId: 'alpha@narrow', lifecycle: 'parked' }],
      auto: { agentId: 'alpha', modelId: 'alpha@narrow' },
    })
    await pickWins.service.setChatSessionEffort('gate-pick', 'max')
    expect(pickWins.picks.get('gate-pick')).toMatchObject({ effort: 'max' })

    const parkedWide = makeGate('gate-parked-wide', {
      pick: { agentId: 'alpha' },
      rows: [{ agentId: 'alpha', modelId: 'alpha@wide', lifecycle: 'parked' }],
      auto: { agentId: 'alpha', modelId: 'alpha@narrow' },
    })
    await parkedWide.service.setChatSessionEffort('gate-parked-wide', 'max')
    expect(parkedWide.picks.get('gate-parked-wide')).toMatchObject({ effort: 'max' })

    // A row exists, so the composer stops overlaying auto-default: the parked
    // row's narrow model still refuses, even though auto-default names a wide one.
    const parkedNarrow = makeGate('gate-parked-narrow', {
      pick: { agentId: 'alpha' },
      rows: [{ agentId: 'alpha', modelId: 'alpha@narrow', lifecycle: 'parked' }],
      auto: { agentId: 'alpha', modelId: 'alpha@wide' },
    })
    await expect(parkedNarrow.service.setChatSessionEffort('gate-parked-narrow', 'max'))
      .rejects.toMatchObject({ code: 'effort_unavailable' })

    // No row at all: the derived auto-default model is the displayed one.
    const derived = makeGate('gate-derived', {
      pick: { agentId: 'alpha' },
      auto: { agentId: 'alpha', modelId: 'alpha@wide' },
    })
    await derived.service.setChatSessionEffort('gate-derived', 'max')
    expect(derived.picks.get('gate-derived')).toMatchObject({ effort: 'max' })

    // Another agent's auto-default answer does not apply to this route.
    const foreign = makeGate('gate-foreign', {
      pick: { agentId: 'alpha' },
      auto: { agentId: 'beta', modelId: 'beta@wide' },
    })
    await expect(foreign.service.setChatSessionEffort('gate-foreign', 'max'))
      .rejects.toMatchObject({ code: 'effort_unavailable' })

    // A pick left by ANOTHER agent suppresses the overlay too, even when the
    // auto-default names this bound agent's wide model (the browser discards
    // the foreign record and does not derive either).
    const foreignPick = makeGate('gate-foreign-pick', {
      pick: { agentId: 'beta' },
      auto: { agentId: 'alpha', modelId: 'alpha@wide' },
    })
    await expect(foreignPick.service.setChatSessionEffort('gate-foreign-pick', 'max', 'alpha'))
      .rejects.toMatchObject({ code: 'effort_unavailable' })

    for (const id of ['gate-pick', 'gate-parked-wide', 'gate-parked-narrow', 'gate-derived', 'gate-foreign', 'gate-foreign-pick']) {
      routeBindingRegistry().conversations.delete(id)
    }
  })
})

describe('PersistenceService pendingHandoff restore', () => {
  it('restores valid handoffs and tolerates invalid or partial fields per row', () => {
    const file = join(root, 'agents.json')
    writeFileSync(file, JSON.stringify({
      agents: [],
      conversations: {
        c1: { agentId: 'alpha', pendingHandoff: { reason: 'history', fromAgentId: 'alpha' } },
        c2: { agentId: 'alpha', modelId: 'alpha@m1', pendingHandoff: { reason: 'released' } },
        c3: { agentId: 'alpha', pendingHandoff: { reason: 'fallback', fromAgentId: '' } },
        c4: { agentId: 'alpha', pendingHandoff: { reason: 'fallback', fromAgentId: 42 } },
        c5: { agentId: 'alpha', modelId: 'alpha@m1', pendingHandoff: { reason: 'timeout' } },
        c6: { agentId: 'alpha', pendingHandoff: 'portable' },
        c7: { agentId: 'alpha', pendingHandoff: { reason: null } },
      },
    }))

    let loaded: ReadonlyMap<string, AcpConversationChoice> = new Map()
    const host = {
      hub: new EventHub(),
      defs: () => new Map(),
      settingsPersisted: () => ({}),
      applyPersistedSettings: () => {},
      conversationsPersisted: () => undefined,
      applyPersistedConversations: (choices: ReadonlyMap<string, AcpConversationChoice>) => { loaded = choices },
      chatSessionsPersisted: () => [],
      applyPersistedChatSessions: () => {},
      subagentsPersisted: () => ({}),
      applyPersistedSubagents: () => {},
      lastUsedPersisted: () => undefined,
      applyPersistedLastUsed: () => {},
    } as unknown as PersistenceHost

    new PersistenceService(host, file, 100).loadPersistedAgents()

    expect(loaded.get('c1')).toEqual({ agentId: 'alpha', pendingHandoff: { reason: 'history', fromAgentId: 'alpha' } })
    expect(loaded.get('c2')).toEqual({ agentId: 'alpha', modelId: 'alpha@m1', pendingHandoff: { reason: 'released' } })
    expect(loaded.get('c3')).toEqual({ agentId: 'alpha', pendingHandoff: { reason: 'fallback' } })
    expect(loaded.get('c4')).toEqual({ agentId: 'alpha', pendingHandoff: { reason: 'fallback' } })
    expect(loaded.get('c5')).toEqual({ agentId: 'alpha', modelId: 'alpha@m1' })
    expect(loaded.get('c6')).toEqual({ agentId: 'alpha' })
    expect(loaded.get('c7')).toEqual({ agentId: 'alpha' })
  })
})
