import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent, GenerateMessage } from '../../src/protocol.ts'
import { def, hostLoopTurn, isolateStateDir, until } from './harness.ts'

const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-fork-handoff-'))
afterAll(isolateStateDir())
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

let seq = 0
const unique = (prefix: string): string => `${prefix}-${String(++seq)}-${Date.now()}`

function forkDef(env: Record<string, string>, id: string): AcpAgentDef {
  return { ...def, id, env: { ...def.env, ...env } }
}

function makeEvents(hub: EventHub): AcpEvent[] {
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  return events
}

function waitForEvent<T extends AcpEvent['type']>(
  hub: EventHub,
  events: readonly AcpEvent[],
  type: T,
  predicate: (event: Extract<AcpEvent, { type: T }>) => boolean,
  timeoutMs = 15_000,
): Promise<Extract<AcpEvent, { type: T }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs)
    const unsub = hub.subscribe(event => {
      if (event.type === type && predicate(event as Extract<AcpEvent, { type: T }>)) {
        clearTimeout(timer)
        unsub()
        resolve(event as Extract<AcpEvent, { type: T }>)
      }
    })
    const existing = events.find(event => event.type === type && predicate(event as Extract<AcpEvent, { type: T }>))
    if (existing !== undefined) {
      clearTimeout(timer)
      unsub()
      resolve(existing as Extract<AcpEvent, { type: T }>)
    }
  })
}

async function runTurn(
  gm: BridgeManager,
  adapter: AcpLlmAdapter,
  hub: EventHub,
  events: AcpEvent[],
  dshSessionId: string,
  model: string,
  messages: GenerateMessage[],
): Promise<Extract<AcpEvent, { type: 'turn/start' }> | undefined> {
  const since = events.length
  await hostLoopTurn(adapter, { provider: 'acp', model, sessionId: dshSessionId, messages })
  const started = events.slice(since).find(
    (event): event is Extract<AcpEvent, { type: 'turn/start' }> => event.type === 'turn/start' && event.dshSessionId === dshSessionId,
  )
  if (started !== undefined) {
    await waitForEvent(hub, events.slice(since), 'turn/end', event => event.turnId === started.turnId)
  }
  return started
}

function textMessage(role: 'user' | 'assistant', text: string, kind?: string): GenerateMessage {
  return { role, content: [{ type: 'text', text }], ...(kind === undefined ? {} : { source: { kind } }) }
}

function readPromptLines(path: string): string[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split(/\r?\n/u).filter(line => line !== '')
}

function diskConversations(storagePath: string): Record<string, Record<string, unknown>> {
  const raw = JSON.parse(readFileSync(storagePath, 'utf8')) as { conversations?: Record<string, Record<string, unknown>> }
  return raw.conversations ?? {}
}

describe('portable fork adoption (real bridge)', () => {
  it('binds a portable child from a released parent without spawning, copies choice unlocked, exposes handoff via chat-list and persists it across restart', async () => {
    const storage = join(root, unique('portable-agents') + '.json')
    const catalog = join(root, unique('portable-catalog') + '.json')
    const forkLog = join(root, unique('portable-fork') + '.log')
    const hub = new EventHub()
    const events = makeEvents(hub)
    const defs = [
      forkDef({ MOCK_FORK: '1', MOCK_FORK_LOG: forkLog }, 'pfork'),
      forkDef({ MOCK_FORK: '1' }, 'pother'),
    ]
    const gm = new BridgeManager(defs, hub, 500, storage, catalog)
    try {
      gm.bindChatAgent('p-parent', 'pfork')
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'p-parent', 'pfork', [textMessage('user', 'parent baseline question')])
      gm.patchChatChoice('p-parent', { modelId: 'pfork@mock-model-b', effort: 'high', mode: 'plan', extraConfigs: { flag: 'yes' } })

      expect(gm.releaseChatSession('p-parent').status).toBe('released')
      await expect(gm.adoptForkedSession('p-child', 'p-parent')).rejects.toMatchObject({ code: 'parent_not_live' })

      const adopted = await gm.adoptForkedSession('p-child', 'p-parent', { mode: 'portable' })
      expect(adopted).toEqual({ mode: 'portable', reason: 'history' })
      expect(gm.chatSessions('p-child')).toEqual([])
      expect(gm.lockedAgentFor('p-child')).toBeUndefined()
      expect(gm.chatChoice('p-child')).toEqual({
        agentId: 'pfork',
        modelId: 'pfork@mock-model-b',
        effort: 'high',
        mode: 'plan',
        extraConfigs: { flag: 'yes' },
        pendingHandoff: { reason: 'history', fromAgentId: 'pfork' },
      })

      const listed = await dispatchRpc(gm, 'session/chat-list', { dshSessionId: 'p-child' })
      expect(listed.ok).toBe(true)
      if (listed.ok) {
        const value = listed.value as { choice?: { pendingHandoff?: unknown }; lockedAgentId?: string }
        expect(value.choice?.pendingHandoff).toEqual({ reason: 'history', fromAgentId: 'pfork' })
        expect(value.lockedAgentId).toBeUndefined()
      }

      await expect(gm.adoptForkedSession('p-parent', 'p-parent', { mode: 'portable' }))
        .rejects.toMatchObject({ code: 'id_conflict' })

      const second = await gm.adoptForkedSession('p-child-2', 'p-parent', { mode: 'portable', reason: 'released' })
      expect(second).toEqual({ mode: 'portable', reason: 'released' })
      gm.bindChatAgent('p-child-2', 'pother')
      expect(gm.chatChoice('p-child-2')).toEqual({
        agentId: 'pother',
        pendingHandoff: { reason: 'released', fromAgentId: 'pfork' },
      })

      gm.bindChatAgent('p-child', 'pother')
      expect(gm.chatChoice('p-child')).toEqual({
        agentId: 'pother',
        pendingHandoff: { reason: 'history', fromAgentId: 'pfork' },
      })
      expect(existsSync(forkLog)).toBe(false)
    } finally {
      await gm.shutdownAll()
    }

    const reopened = new BridgeManager(defs, new EventHub(), 500, storage, catalog)
    try {
      expect(reopened.chatChoice('p-child')).toEqual({
        agentId: 'pother',
        pendingHandoff: { reason: 'history', fromAgentId: 'pfork' },
      })
      expect(reopened.chatChoice('p-child-2')?.pendingHandoff).toEqual({ reason: 'released', fromAgentId: 'pfork' })
    } finally {
      await reopened.shutdownAll()
    }
  }, 30_000)

  it('portable-adopts from an unsupported-fork live parent without calling session/fork', async () => {
    const forkLog = join(root, unique('unsupported-portable-fork') + '.log')
    const hub = new EventHub()
    const events = makeEvents(hub)
    const gm = new BridgeManager(
      [forkDef({ MOCK_FORK_LOG: forkLog }, 'nofork')],
      hub, 500, join(root, unique('unsupported-agents') + '.json'),
    )
    try {
      gm.bindChatAgent('u-parent', 'nofork')
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'u-parent', 'nofork', [textMessage('user', 'unsupported parent turn')])
      await expect(gm.adoptForkedSession('u-child-native', 'u-parent')).rejects.toMatchObject({ code: 'fork_unsupported' })

      const adopted = await gm.adoptForkedSession('u-child', 'u-parent', { mode: 'portable', reason: 'unsupported' })
      expect(adopted).toEqual({ mode: 'portable', reason: 'unsupported' })
      expect(gm.chatChoice('u-child')?.pendingHandoff).toEqual({ reason: 'unsupported', fromAgentId: 'nofork' })
      expect(gm.chatSessions('u-child')).toEqual([])
      expect(existsSync(forkLog)).toBe(false)
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)
  it('keeps pendingHandoff when the first turn is cancelled before output and the delayed prompt settles', async () => {
    const promptLog = join(root, unique('cancel-handoff-prompt') + '.log')
    const storage = join(root, unique('cancel-handoff-agents') + '.json')
    const hub = new EventHub()
    const events = makeEvents(hub)
    const gm = new BridgeManager(
      [forkDef({ MOCK_FORK: '1', MOCK_PROMPT_LOG: promptLog, MOCK_CANCEL_ANSWER_DELAY_MS: '400' }, 'hcancel')],
      hub, 500, storage, join(root, unique('cancel-handoff-catalog') + '.json'),
    )
    try {
      gm.bindChatAgent('cancel-parent', 'hcancel')
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'cancel-parent', 'hcancel', [textMessage('user', 'cancel parent seed')])
      await gm.adoptForkedSession('cancel-child', 'cancel-parent', { mode: 'portable', reason: 'released' })

      const controller = new AbortController()
      const turn = hostLoopTurn(new AcpLlmAdapter(gm), {
        provider: 'acp',
        model: 'hcancel',
        sessionId: 'cancel-child',
        messages: [
          textMessage('user', 'CANCEL_HISTORY_MARKER prior question'),
          textMessage('assistant', 'prior answer'),
          textMessage('user', 'SILENTSLOW first child turn'),
        ],
      }, 8, controller.signal)
      await until(() => existsSync(promptLog) && readFileSync(promptLog, 'utf8').includes('SILENTSLOW'), 15_000)
      const since = events.length
      controller.abort()
      await turn
      // The delayed prompt response arrives AFTER the abort already rolled the
      // lock back. Its close of that same turn must not report a commit.
      await waitForEvent(hub, events.slice(since), 'turn/end', () => true, 15_000)

      expect(gm.chatChoice('cancel-child')).toMatchObject({
        agentId: 'hcancel',
        pendingHandoff: { reason: 'released', fromAgentId: 'hcancel' },
      })
      expect(gm.lockedAgentFor('cancel-child')).toBeUndefined()
      expect(gm.chatSessions('cancel-child')).toEqual([])
      expect(diskConversations(storage)['cancel-child']?.pendingHandoff).toEqual({ reason: 'released', fromAgentId: 'hcancel' })
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)
})

describe('native fork fallback (real bridge)', () => {
  it('degrades a runtime fork failure to portable handoff only when fallbackOnError is set, never on fork_id_conflict', async () => {
    const forkLog = join(root, unique('fallback-fork') + '.log')
    const storage = join(root, unique('fallback-agents') + '.json')
    const hub = new EventHub()
    const events = makeEvents(hub)
    const gm = new BridgeManager(
      [forkDef({ MOCK_FORK: '1', MOCK_FORK_MODE: 'error', MOCK_FORK_LOG: forkLog }, 'fbagent')],
      hub, 500, storage,
    )
    try {
      gm.bindChatAgent('fb-parent', 'fbagent')
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'fb-parent', 'fbagent', [textMessage('user', 'fallback parent history')])

      await expect(gm.adoptForkedSession('fb-bare', 'fb-parent')).rejects.toBeTruthy()
      expect(gm.chatChoice('fb-bare')).toBeUndefined()
      expect(gm.chatSessions('fb-bare')).toEqual([])

      const noticeSince = events.length
      const degraded = await gm.adoptForkedSession('fb-child', 'fb-parent', { mode: 'native', fallbackOnError: true })
      expect(degraded).toEqual({ mode: 'portable', reason: 'fallback' })
      expect(gm.chatChoice('fb-child')).toEqual({
        agentId: 'fbagent',
        pendingHandoff: { reason: 'fallback', fromAgentId: 'fbagent' },
      })
      expect(gm.chatSessions('fb-child')).toEqual([])
      expect(gm.lockedAgentFor('fb-child')).toBeUndefined()
      const fallbackNotices = events.slice(noticeSince).filter(event =>
        event.type === 'agent/notice' && event.agentId === 'fbagent' && event.level === 'info' && event.text.includes('native session/fork failed'))
      expect(fallbackNotices).toHaveLength(1)
      expect(diskConversations(storage)['fb-child']?.pendingHandoff).toEqual({ reason: 'fallback', fromAgentId: 'fbagent' })
    } finally {
      await gm.shutdownAll()
    }

    const conflictHub = new EventHub()
    const conflictEvents = makeEvents(conflictHub)
    const conflictGm = new BridgeManager(
      [forkDef({ MOCK_FORK: '1', MOCK_FORK_MODE: 'conflict' }, 'conflictagent')],
      conflictHub, 500, join(root, unique('conflict-agents') + '.json'),
    )
    try {
      conflictGm.bindChatAgent('c-parent', 'conflictagent')
      await runTurn(conflictGm, new AcpLlmAdapter(conflictGm), conflictHub, conflictEvents, 'c-parent', 'conflictagent', [textMessage('user', 'conflict parent')])
      const before = conflictEvents.length
      await expect(conflictGm.adoptForkedSession('c-child', 'c-parent', { mode: 'native', fallbackOnError: true }))
        .rejects.toMatchObject({ code: 'fork_id_conflict' })
      expect(conflictGm.chatChoice('c-child')).toBeUndefined()
      expect(conflictGm.chatSessions('c-child')).toEqual([])
      expect(conflictEvents.slice(before).some(event => event.type === 'agent/notice' && event.level === 'info')).toBe(false)
    } finally {
      await conflictGm.shutdownAll()
    }
  }, 60_000)
})

describe('first-turn portable handoff injection (real bridge)', () => {
  it('prepends history and keeps images on turn 1, keeps turn/start text clean, clears handoff on commit and persists clearing', async () => {
    const promptLog = join(root, unique('handoff-prompt') + '.log')
    const storage = join(root, unique('handoff-agents') + '.json')
    const hub = new EventHub()
    const events = makeEvents(hub)
    const gm = new BridgeManager(
      [forkDef({ MOCK_FORK: '1', MOCK_IMAGE: '1', MOCK_PROMPT_LOG: promptLog }, 'handoff')],
      hub, 500, storage, join(root, unique('handoff-catalog') + '.json'),
    )
    try {
      gm.bindChatAgent('h-parent', 'handoff')
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'h-parent', 'handoff', [textMessage('user', 'parent session seed')])
      await gm.adoptForkedSession('h-child', 'h-parent', { mode: 'portable' })

      const beforeLines = readPromptLines(promptLog).length
      const messages: GenerateMessage[] = [
        textMessage('user', 'OMEGA_HISTORY_MARKER_7 prior question'),
        textMessage('assistant', 'OMEGA_HISTORY_ANSWER_7 prior answer'),
        textMessage('user', 'INJECTED_SKILL_CATALOG_SKIP', 'skill-catalog'),
        {
          role: 'user',
          source: { kind: 'user' },
          content: [
            { type: 'text', text: 'new child image prompt' },
            { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
          ],
        },
      ]
      const since = events.length
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'h-child', 'handoff', messages)

      const started = events.slice(since).find(event => event.type === 'turn/start')
      expect(started?.type).toBe('turn/start')
      if (started?.type === 'turn/start') expect(started.text).toBe('new child image prompt')

      const newPrompts = readPromptLines(promptLog).slice(beforeLines)
      expect(newPrompts).toHaveLength(1)
      expect(newPrompts[0]).toContain('<branched-conversation-history>')
      expect(newPrompts[0]).toContain('OMEGA_HISTORY_MARKER_7')
      expect(newPrompts[0]).toContain('OMEGA_HISTORY_ANSWER_7')
      expect(newPrompts[0]).toContain('new child image prompt')
      expect(newPrompts[0]).not.toContain('INJECTED_SKILL_CATALOG_SKIP')

      const transcripts = gm.chatTranscripts('h-child')
      const echoed = transcripts.flatMap(view => view.entries)
        .map(entry => JSON.stringify(entry.update))
        .join(' ')
      expect(echoed).toContain('images=1')

      expect(gm.lockedAgentFor('h-child')).toBe('handoff')
      expect(gm.chatChoice('h-child')?.pendingHandoff).toBeUndefined()
      expect(diskConversations(storage)['h-child']?.pendingHandoff).toBeUndefined()
      expect(diskConversations(storage)['h-child']?.locked).toBe(true)
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('keeps pendingHandoff persisted and unlocked on zero-output rollback so retry or agent switch can reuse it', async () => {
    const storage = join(root, unique('rollback-handoff-agents') + '.json')
    const hub = new EventHub()
    const events = makeEvents(hub)
    const gm = new BridgeManager(
      [forkDef({ MOCK_FORK: '1' }, 'hroll'), forkDef({}, 'halt')],
      hub, 500, storage, join(root, unique('rollback-handoff-catalog') + '.json'),
    )
    try {
      gm.bindChatAgent('r-parent', 'hroll')
      await runTurn(gm, new AcpLlmAdapter(gm), hub, events, 'r-parent', 'hroll', [textMessage('user', 'rollback parent seed')])
      await gm.adoptForkedSession('r-child', 'r-parent', { mode: 'portable', reason: 'released' })

      const unlockedPromise = waitForEvent(hub, events, 'chat/agent-unlocked', event => event.dshSessionId === 'r-child')
      const failingMessages: GenerateMessage[] = [
        textMessage('user', 'OMEGA_HISTORY_MARKER_7 prior question'),
        textMessage('assistant', 'prior answer'),
        textMessage('user', 'trigger FAIL on first child turn'),
      ]
      await Promise.all([
        hostLoopTurn(new AcpLlmAdapter(gm), { provider: 'acp', model: 'hroll', sessionId: 'r-child', messages: failingMessages }),
        unlockedPromise,
      ])

      expect(gm.chatChoice('r-child')).toMatchObject({
        agentId: 'hroll',
        pendingHandoff: { reason: 'released', fromAgentId: 'hroll' },
      })
      expect(gm.lockedAgentFor('r-child')).toBeUndefined()
      expect(gm.chatSessions('r-child')).toEqual([])
      expect(diskConversations(storage)['r-child']?.pendingHandoff).toEqual({ reason: 'released', fromAgentId: 'hroll' })

      gm.bindChatAgent('r-child', 'halt')
      expect(gm.chatChoice('r-child')).toEqual({
        agentId: 'halt',
        pendingHandoff: { reason: 'released', fromAgentId: 'hroll' },
      })
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)
})
