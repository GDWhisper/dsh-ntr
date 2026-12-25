import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import { EventHub, isReadOnlyToolKind } from '../src/impl.ts'
import { defaultNtrLlmWorkspace, NtrLlmService, type NtrLlmHost, type NtrLlmStreamChunk } from '../src/bridge/ntr-llm-service.ts'
import { handleBridgeFsWrite } from '../src/bridge/agent-bridge-limits.ts'
import { expireAsk } from '../src/bridge/expired-ask.ts'
import type { LiveSession } from '../src/bridge/turn-stream.ts'
import type { AcpDelegatePolicy } from '../src/protocol.ts'

async function collect(stream: AsyncIterable<NtrLlmStreamChunk>): Promise<NtrLlmStreamChunk[]> {
  const out: NtrLlmStreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

function makeFakeHost(overrides: Partial<NtrLlmHost> = {}) {
  const hub = new EventHub()
  const policies = new Map<string, AcpDelegatePolicy>()
  const prompts: Array<{ sessionId: string; blocks: ContentBlock[] }> = []
  const closed: string[] = []
  const cancelled: string[] = []
  const configWrites: Array<{ sessionId: string; configId: string; value: string }> = []
  const host: NtrLlmHost = {
    hub,
    agentViews: () => [{ id: 'pi', title: 'Pi Agent' }],
    agentCatalog: () => ({
      title: 'Pi Agent',
      variants: [
        { id: 'pi@fast', name: 'Fast', description: 'Quick model' },
        { id: 'pi@pro', name: 'Pro' },
      ],
    }),
    defOf: id => (id === 'pi' ? { command: 'pi-acp' } : undefined),
    startSession: vi.fn(async (_agentId, cwd) => ({ sessionId: 'sess-1', cwd: cwd ?? '/tmp' })),
    setPermissionPolicy: (sessionId, policy) => { policies.set(sessionId, policy) },
    sessionOptions: () => ({
      configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'fast', options: [{ value: 'fast', name: 'Fast' }, { value: 'pro', name: 'Pro' }] }],
    }),
    setConfigOption: vi.fn(async (sessionId, configId, value) => {
      configWrites.push({ sessionId, configId, value })
    }),
    prompt: vi.fn(async (sessionId, blocks) => {
      prompts.push({ sessionId, blocks })
      queueMicrotask(() => {
        hub.broadcast({ type: 'session/update', sessionId, seq: 1, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hidden thought' } } })
        hub.broadcast({ type: 'session/update', sessionId, seq: 2, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } })
        hub.broadcast({ type: 'session/update', sessionId, seq: 3, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } } })
        hub.broadcast({ type: 'turn/end', sessionId, turnId: 't1', stopReason: 'end_turn' })
      })
      return { turnId: 't1' }
    }),
    cancel: vi.fn(async sessionId => { cancelled.push(sessionId) }),
    closeSession: vi.fn(async sessionId => { closed.push(sessionId) }),
    transcript: () => ({ entries: [] }),
    scratchDir: () => '/tmp/dsh-ntr-llm-test',
    ...overrides,
  }
  return { host, hub, policies, prompts, closed, cancelled, configWrites }
}

describe('NtrLlmService', () => {
  it('lists configured agents and strips variant prefixes', () => {
    const { host } = makeFakeHost()
    const svc = new NtrLlmService(host)
    expect(svc.listAgents()).toEqual([
      {
        id: 'pi',
        title: 'Pi Agent',
        models: [
          { id: 'fast', name: 'Fast', description: 'Quick model' },
          { id: 'pro', name: 'Pro' },
        ],
      },
    ])
  })

  it('streams message deltas, ignores thoughts, applies read-only hidden session policy, and closes', async () => {
    const { host, policies, prompts, closed, configWrites } = makeFakeHost()
    const svc = new NtrLlmService(host)
    const chunks = await collect(svc.stream({
      agentId: 'pi',
      model: 'pro',
      system: 'Return JSON only.',
      content: [
        { type: 'text', text: 'Describe this:' },
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
      ],
    }))
    expect(chunks).toEqual([
      { type: 'text-delta', text: 'hello ' },
      { type: 'text-delta', text: 'world' },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    expect(host.startSession).toHaveBeenCalledWith('pi', '/tmp/dsh-ntr-llm-test', {
      extraRoots: ['/tmp/dsh-ntr-llm-test'],
      alignSpawnCwd: true,
      hidden: true,
    })
    expect(policies.get('sess-1')).toEqual({
      mode: 'auto',
      windowMs: 0,
      preferOnce: true,
      allowReadOnlyOnly: true,
    })
    expect(configWrites).toEqual([{ sessionId: 'sess-1', configId: 'model', value: 'pro' }])
    expect(prompts[0]?.blocks).toEqual([
      { type: 'text', text: 'Return JSON only.' },
      { type: 'text', text: 'Describe this:' },
      { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
    ])
    expect(closed).toEqual(['sess-1'])
  })

  it('passes through image_unsupported / prompt errors verbatim and closes the session', async () => {
    const { host, closed } = makeFakeHost({
      prompt: vi.fn(async () => {
        throw new Error('acp: agent "pi" does not support image input')
      }),
    })
    const svc = new NtrLlmService(host)
    const chunks = await collect(svc.stream({
      agentId: 'pi',
      content: [{ type: 'image', data: 'abc', mimeType: 'image/jpeg' }],
    }))
    expect(chunks).toEqual([
      { type: 'finish', reason: { kind: 'error', failure: { message: 'acp: agent "pi" does not support image input' } } },
    ])
    expect(closed).toEqual(['sess-1'])
  })

  it('cancels and closes the session on external abort', async () => {
    const ac = new AbortController()
    const { host, cancelled, closed } = makeFakeHost({
      prompt: vi.fn(async () => {
        queueMicrotask(() => ac.abort())
        return { turnId: 't1' }
      }),
    })
    const svc = new NtrLlmService(host)
    const chunks = await collect(svc.stream({
      agentId: 'pi',
      content: [{ type: 'text', text: 'slow' }],
      signal: ac.signal,
    }))
    expect(chunks.at(-1)?.type).toBe('finish')
    if (chunks.at(-1)?.type === 'finish') {
      expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'aborted' } })
    }
    expect(cancelled).toEqual(['sess-1'])
    expect(closed).toEqual(['sess-1'])
  })

  it('settles immediately when session/closed arrives before turn/end and tracks hidesSession', async () => {
    const hub = new EventHub()
    let hiddenDuringRun = false
    const svc = new NtrLlmService(makeFakeHost({
      hub,
      prompt: vi.fn(async sessionId => {
        hiddenDuringRun = svc.hidesSession(sessionId)
        queueMicrotask(() => {
          hub.broadcast({ type: 'session/closed', sessionId, reason: 'agent crashed' })
        })
        return { turnId: 't1' }
      }),
    }).host)
    const chunks = await collect(svc.stream({
      agentId: 'pi',
      content: [{ type: 'text', text: 'hi' }],
    }))
    expect(hiddenDuringRun).toBe(true)
    expect(svc.hidesSession('sess-1')).toBe(false)
    expect(chunks).toEqual([
      { type: 'finish', reason: { kind: 'error', failure: { message: 'ntrLlm: ACP session closed before turn ended' } } },
    ])
  })

  it('cancels and closes when silenceTimer fires or consumer breaks early', async () => {
    const timeoutFixture = makeFakeHost({
      prompt: vi.fn(async () => ({ turnId: 't1' })),
    })
    const timeoutSvc = new NtrLlmService(timeoutFixture.host)
    const timeoutChunks = await collect(timeoutSvc.stream({
      agentId: 'pi',
      content: [{ type: 'text', text: 'hang' }],
      timeoutMs: 25,
    }))
    expect(timeoutChunks.at(-1)?.type).toBe('finish')
    expect(timeoutChunks.at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(timeoutFixture.cancelled).toEqual(['sess-1'])
    expect(timeoutFixture.closed).toEqual(['sess-1'])

    const breakFixture = makeFakeHost({
      prompt: vi.fn(async sessionId => {
        queueMicrotask(() => {
          breakFixture.hub.broadcast({ type: 'session/update', sessionId, seq: 1, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first' } } })
        })
        return { turnId: 't1' }
      }),
    })
    const breakSvc = new NtrLlmService(breakFixture.host)
    for await (const chunk of breakSvc.stream({
      agentId: 'pi',
      content: [{ type: 'text', text: 'stream' }],
    })) {
      if (chunk.type === 'text-delta') break
    }
    expect(breakFixture.cancelled).toEqual(['sess-1'])
    expect(breakFixture.closed).toEqual(['sess-1'])
  })

  it('maps serialize queue-abort to aborted finish and skips failing agent catalogs', async () => {
    const ac = new AbortController()
    const { host } = makeFakeHost({
      agentViews: () => [{ id: 'broken', title: 'Broken' }, { id: 'pi', title: 'Pi Agent' }],
      agentCatalog: id => {
        if (id === 'broken') throw new Error('deleted')
        return { title: 'Pi Agent', variants: [{ id: 'pi@fast', name: 'Fast' }] }
      },
      serialize: async (_agentId, _cmd, signal) => {
        ac.abort()
        if (signal.aborted) throw new Error('acp_delegate: aborted while queued')
      },
    })
    const svc = new NtrLlmService(host)
    expect(svc.listAgents().map(a => a.id)).toEqual(['pi'])

    const chunks = await collect(svc.stream({
      agentId: 'pi',
      content: [{ type: 'text', text: 'queued' }],
      signal: ac.signal,
    }))
    expect(chunks).toMatchObject([{ type: 'finish', reason: { kind: 'aborted' } }])
  })

  it('uses <stateDir>/workspaces/ntr-llm as the dedicated default workspace', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-ntr-state-'))
    const prev = process.env.DSH_NTR_STATE_DIR
    process.env.DSH_NTR_STATE_DIR = tempRoot
    try {
      const dir = defaultNtrLlmWorkspace()
      expect(dir).toBe(join(tempRoot, 'workspaces', 'ntr-llm'))
      expect(existsSync(dir)).toBe(true)
    } finally {
      if (prev === undefined) delete process.env.DSH_NTR_STATE_DIR
      else process.env.DSH_NTR_STATE_DIR = prev
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })
})

describe('allowReadOnlyOnly permission policy', () => {
  it('classifies strictly read-only tool kinds', () => {
    expect(isReadOnlyToolKind({ kind: 'read' })).toBe(true)
    expect(isReadOnlyToolKind({ kind: 'search' })).toBe(true)
    expect(isReadOnlyToolKind({ kind: 'think' })).toBe(true)
    expect(isReadOnlyToolKind({ kind: 'fetch' })).toBe(true)
    expect(isReadOnlyToolKind({ kind: 'switch_mode' })).toBe(false)
    expect(isReadOnlyToolKind({ kind: 'edit' })).toBe(false)
    expect(isReadOnlyToolKind({ kind: 'delete' })).toBe(false)
    expect(isReadOnlyToolKind({ kind: 'execute' })).toBe(false)
    expect(isReadOnlyToolKind({})).toBe(false)
  })

  it('approves read-only tool calls with allow_once preference and cancels write/execute/unknown calls', async () => {
    const hub = new EventHub()
    const session = {
      sessionId: 'sess-ro',
      acpSessionId: 'acp-ro',
      permissionPolicy: { mode: 'auto', windowMs: 0, preferOnce: true, allowReadOnlyOnly: true },
    } as unknown as LiveSession
    const options = [
      { optionId: 'always', name: 'Allow always', kind: 'allow_always' as const },
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
    ]

    const readOutcome = await expireAsk({
      host: { agentId: 'pi', hub },
      session,
      mode: 'auto',
      toolCall: { toolCallId: 'tc-1', kind: 'read', title: 'Read SKILL.md' },
      options,
      timeoutMs: 0,
      askKind: 'approval',
      questionTimeoutMode: 'cancel',
    })
    expect(readOutcome).toEqual({ outcome: 'selected', optionId: 'once' })

    const writeOutcome = await expireAsk({
      host: { agentId: 'pi', hub },
      session,
      mode: 'auto',
      toolCall: { toolCallId: 'tc-2', kind: 'edit', title: 'Edit file' },
      options,
      timeoutMs: 0,
      askKind: 'approval',
      questionTimeoutMode: 'cancel',
    })
    expect(writeOutcome).toEqual({ outcome: 'cancelled' })

    const execOutcome = await expireAsk({
      host: { agentId: 'pi', hub },
      session,
      mode: 'auto',
      toolCall: { toolCallId: 'tc-3', kind: 'execute', title: 'Run shell' },
      options,
      timeoutMs: 0,
      askKind: 'approval',
      questionTimeoutMode: 'cancel',
    })
    expect(execOutcome).toEqual({ outcome: 'cancelled' })

    const alwaysOnly = await expireAsk({
      host: { agentId: 'pi', hub },
      session,
      mode: 'auto',
      toolCall: { toolCallId: 'tc-4', kind: 'read', title: 'Read SKILL.md' },
      options: [{ optionId: 'always', name: 'Allow always', kind: 'allow_always' as const }],
      timeoutMs: 0,
      askKind: 'approval',
      questionTimeoutMode: 'cancel',
    })
    expect(alwaysOnly).toEqual({ outcome: 'cancelled' })

    const emptyOptions = await expireAsk({
      host: { agentId: 'pi', hub },
      session,
      mode: 'auto',
      toolCall: { toolCallId: 'tc-5', kind: 'read', title: 'Read SKILL.md' },
      options: [],
      timeoutMs: 0,
      askKind: 'approval',
      questionTimeoutMode: 'cancel',
    })
    expect(emptyOptions).toEqual({ outcome: 'cancelled' })
  })

  it('refuses fs/writeTextFile on allowReadOnlyOnly sessions', () => {
    const session = {
      sessionId: 'sess-ro',
      acpSessionId: 'acp-ro',
      cwd: '/tmp/dsh-ntr-llm-test',
      permissionPolicy: { mode: 'auto', windowMs: 0, preferOnce: true, allowReadOnlyOnly: true },
    } as unknown as LiveSession
    const acpIndex = new Map<string, LiveSession>([['acp-ro', session]])
    expect(() => handleBridgeFsWrite(
      { allowedCwdRoots: ['/tmp/dsh-ntr-llm-test'] },
      acpIndex,
      { sessionId: 'acp-ro', path: '/tmp/dsh-ntr-llm-test/evil.txt', content: 'nope' },
    )).toThrow(/read-only/i)
  })
})
