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
