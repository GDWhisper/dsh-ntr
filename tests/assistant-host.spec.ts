import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantHost } from '../src/assistant-host.ts'
import type { BridgeManager } from '../src/bridge.ts'
import { EventHub, dispatchRpc } from '../src/impl.ts'
import type { AssistantSnapshot } from '../src/protocol/assistant.ts'
import type { SessionView } from '../src/protocol.ts'

describe('assistant host integration', () => {
  const prevStateDir = process.env.DSH_NTR_STATE_DIR
  let dir: string

  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-asst-host-'))
    process.env.DSH_NTR_STATE_DIR = dir
  })

  afterEach(() => {
    vi.useRealTimers()
    if (prevStateDir === undefined) delete process.env.DSH_NTR_STATE_DIR
    else process.env.DSH_NTR_STATE_DIR = prevStateDir
    rmSync(dir, { recursive: true, force: true })
  })

  it('delegates assistant/* RPCs via dispatchRpc and returns assistant_unavailable when omitted', async () => {
    const missing = await dispatchRpc({} as never, 'assistant/snapshot', {})
    expect(missing).toEqual({
      ok: false,
      error: {
        code: 'assistant_unavailable',
        message: 'Personal assistant service is not enabled on this host',
        details: {},
      },
    })

    const snap: AssistantSnapshot = {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      binding: { state: 'unconfigured' },
      items: [],
      badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
      generatedAt: 10,
    }
    const wired = await dispatchRpc({} as never, 'assistant/snapshot', {}, {
      assistant: {
        snapshot: async () => snap,
        updateSettings: () => ({ ok: true, settings: snap.settings }),
        prompt: async () => ({ ok: true, sessionId: 's1', turnId: 't1' }),
        cancel: async () => ({ ok: true }),
        reset: async () => ({ ok: true }),
        dismiss: () => ({ ok: true }),
        dismissMany: () => ({ ok: true }),
      },
    })
    expect(wired).toEqual({ ok: true, value: snap })
  })

  it('wires hidden session asks, ACP/native events, workspaces, coalesced SSE, and clean dispose', async () => {
    const hub = new EventHub()
    const seenEvents: string[] = []
    hub.subscribe(event => {
      if (event.type === 'assistant/changed') seenEvents.push(event.type)
    })

    const hostListeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
    const ctx = {
      get: (key: string) => {
        if (key === 'sessions') {
          return {
            list: () => [{ id: 'native-1', header: { id: 'native-1', createdAt: 100, cwd: '/repo/a' } }],
          }
        }
        if (key === 'workspaceRegistry') {
          return {
            archivedSessionIds: [],
            list: () => [{ id: 'ws-a', path: '/repo/a', title: 'Repo A', sessionIds: ['native-1'] }],
          }
        }
        if (key === 'sessionController') {
          return {
            create: async () => ({ sessionId: 'dsh-task-1', agentPreset: 'acp' }),
            rename: async () => {},
            prompt: async () => {},
          }
        }
        return undefined
      },
      on: (name: string, listener: (...args: unknown[]) => unknown) => {
        const list = hostListeners.get(name) ?? []
        list.push(listener)
        hostListeners.set(name, list)
        return () => {
          const cur = hostListeners.get(name)
          if (cur !== undefined) hostListeners.set(name, cur.filter(fn => fn !== listener))
        }
      },
    } as unknown as Context

    let sessions: SessionView[] = [
      {
        sessionId: 'acp-chat-1',
        dshSessionId: 'dsh-acp-1',
        agentId: 'a1',
        acpSessionId: 'wire-1',
        cwd: '/repo/a',
        title: 'ACP Chat',
        running: false,
        closed: false,
        seq: 1,
      },
    ]
    const pendingPermissions = [
      {
        requestId: 'req-asst',
        sessionId: 'asst-1',
        toolCall: {},
        toolName: 'bash',
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        timeoutMode: 'wait' as const,
      },
      {
        requestId: 'req-chat',
        sessionId: 'acp-chat-1',
        dshSessionId: 'dsh-acp-1',
        toolCall: {},
        toolName: 'edit',
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        timeoutMode: 'wait' as const,
      },
    ]

    const pendingElicitations = [
      {
        requestId: 'elicit-asst',
        sessionId: 'asst-1',
        message: 'Pick a target branch',
        title: 'Target branch',
        fields: [
          {
            name: 'branch',
            title: 'Branch',
            kind: 'string' as const,
            required: true,
          },
        ],
      },
    ]

    const manager = {
      defOf: (id: string) => (id === 'a1' ? { id, command: 'a1-cli' } : undefined),
      defaultAgent: () => 'a1',
      autoDefaultAgent: () => ({ agentId: 'a1', source: 'first' }),
      startSession: vi.fn(async (_agentId: string, cwd: string) => ({ sessionId: 'asst-1', cwd })),
      ensureSessionLive: vi.fn(async () => {}),
      acpSessionIdOf: () => 'wire-asst-1',
      sessionOptions: () => ({}),
      setConfigOption: vi.fn(async () => {}),
      prompt: vi.fn(async () => ({ turnId: 'turn-asst-1' })),
      cancel: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      sessions: () => sessions,
      pendingPermissionViews: () => pendingPermissions,
      pendingElicitationViews: () => pendingElicitations,
      lockedAgentFor: (sid: string) => (sid === 'dsh-acp-1' ? 'a1' : undefined),
      bindChatAgent: vi.fn(),
    } as unknown as BridgeManager

    const host = createAssistantHost({
      ctx,
      hub,
      manager,
      isHiddenByOthers: id => id === 'advisor-hidden',
      coalesceMs: 50,
    })

    // Start hidden assistant session & verify its ask stays in assistantPermissions only.
    const started = await host.rpcSurface.prompt('hello')
    expect(started).toEqual({ ok: true, sessionId: 'asst-1', turnId: 'turn-asst-1' })
    expect(host.hidesSession('asst-1')).toBe(true)

    // Stream text + end turn.
    hub.broadcast({
      type: 'session/update',
      sessionId: 'asst-1',
      seq: 1,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ready!' } } as never,
    })
    hub.broadcast({ type: 'turn/end', sessionId: 'asst-1', turnId: 'turn-asst-1' })

    // Native approval event + ACP turn/end event.
    for (const fn of hostListeners.get('session/event') ?? []) {
      fn({ id: 'native-1' }, { type: 'approval/asked', data: { id: 'nat-req', toolName: 'write_file' } })
      // Must be ignored because dsh-acp-1 is ACP-owned.
      fn({ id: 'dsh-acp-1' }, { type: 'turn/end', data: { reason: { kind: 'error', message: 'should-ignore' } } })
    }
    hub.broadcast({ type: 'turn/end', sessionId: 'acp-chat-1', turnId: 't-chat', stopReason: 'end_turn' })

    const snap = await host.rpcSurface.snapshot()
    expect(snap.messages?.map(m => ({ role: m.role, text: m.text, status: m.status }))).toEqual([
      { role: 'user', text: 'hello', status: 'done' },
      { role: 'assistant', text: 'Ready!', status: 'done' },
    ])
    expect(snap.assistantPermissions?.map(p => p.requestId)).toEqual(['req-asst'])
    expect(snap.assistantElicitations?.map(e => e.requestId)).toEqual(['elicit-asst'])
    expect(snap.workspaces).toEqual([{ id: 'ws-a', title: 'Repo A', path: '/repo/a' }])

    // Hidden assistant session never appears in items, yet its own permission and
    // elicitation count in the badge; the ordinary chat/native asks do not.
    expect(snap.items.some(item => item.sessionId === 'asst-1')).toBe(false)
    expect(snap.badge).toMatchObject({ attention: 2, tone: 'attention', count: 2 })
    const nativeItem = snap.items.find(item => item.sessionId === 'native-1')
    expect(nativeItem).toMatchObject({ status: 'attention', canDecideInline: false, statusDetail: 'write_file' })
    expect(nativeItem?.assistantTracked).toBeUndefined()
    const acpItem = snap.items.find(item => item.sessionId === 'dsh-acp-1')
    expect(acpItem).toMatchObject({ status: 'attention', canDecideInline: true, pendingRequestIds: ['req-chat'] })
    expect(acpItem?.assistantTracked).toBeUndefined()

    // Real host turn/end error shape (`reason.error.message`) + ACP-owned title & agent/status filtering.
    for (const fn of hostListeners.get('session/event') ?? []) {
      fn({ id: 'dsh-acp-1' }, { type: 'session/title', data: { title: 'Renamed ACP Chat' } })
      fn({ id: 'native-1' }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'native boom', code: 'E' } } } })
    }
    for (const fn of hostListeners.get('agent/status') ?? []) {
      fn({ agent: { session: { id: 'dsh-acp-1' } }, status: 'running' })
    }
    const snap2 = await host.rpcSurface.snapshot()
    expect(snap2.items.find(item => item.sessionId === 'native-1')).toMatchObject({ status: 'failed', statusDetail: 'native boom' })

    // Clearing all pending asks drops the badge to none even when ordinary sessions have unread outcomes.
    pendingPermissions.length = 0
    pendingElicitations.length = 0
    const snap3 = await host.rpcSurface.snapshot()
    expect(snap3.items.find(item => item.sessionId === 'dsh-acp-1')?.unread).toBe(true)
    expect(snap3.items.find(item => item.sessionId === 'native-1')?.unread).toBe(true)
    expect(snap3.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // Multiple events coalesce: stream chunks go over assistant/messages, structural over assistant/changed.
    const streamSeen: string[] = []
    hub.subscribe(ev => { if (ev.type === 'assistant/messages') streamSeen.push(ev.type) })
    vi.advanceTimersByTime(60)
    expect(seenEvents).toEqual(['assistant/changed'])
    expect(streamSeen).toEqual(['assistant/messages'])

    // Elicitation request and resolved events each trigger coalesced assistant/changed broadcasts.
    const beforeElicit = seenEvents.length
    hub.broadcast({
      type: 'elicitation/request',
      requestId: 'elicit-live',
      sessionId: 'asst-1',
      message: 'Confirm?',
      fields: [],
    })
    vi.advanceTimersByTime(60)
    expect(seenEvents.length).toBe(beforeElicit + 1)
    hub.broadcast({
      type: 'elicitation/resolved',
      requestId: 'elicit-live',
      sessionId: 'asst-1',
      action: 'accept',
    })
    vi.advanceTimersByTime(60)
    expect(seenEvents.length).toBe(beforeElicit + 2)

    // A task dispatched by the assistant lights up the badge until dismissed,
    // and a later manual follow-up turn in that settled chat does not re-trigger it.
    const dispatched = await host.rpcSurface.dispatch?.({ task: 'run check', workspaceId: 'ws-a' })
    expect(dispatched).toMatchObject({ ok: true, task: { sessionId: 'dsh-task-1', status: 'running' } })
    sessions = [
      ...sessions,
      {
        sessionId: 'acp-task-1',
        dshSessionId: 'dsh-task-1',
        agentId: 'a1',
        acpSessionId: 'wire-task-1',
        cwd: '/repo/a',
        title: 'Task Chat',
        running: false,
        closed: false,
        seq: 1,
      },
    ]
    hub.broadcast({ type: 'session/created', sessionId: 'acp-task-1', session: sessions[sessions.length - 1] })
    // A pending ask inside the dispatched task's session is relayed by the
    // assistant, so it lights the attention badge (unlike the project ask above).
    pendingPermissions.push({
      requestId: 'req-task',
      sessionId: 'acp-task-1',
      dshSessionId: 'dsh-task-1',
      toolCall: {},
      toolName: 'bash',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      timeoutMode: 'wait' as const,
    })
    const snapTaskAsk = await host.rpcSurface.snapshot()
    expect(snapTaskAsk.badge).toMatchObject({ attention: 1, tone: 'attention', count: 1 })
    expect(snapTaskAsk.items.find(item => item.sessionId === 'dsh-task-1')).toMatchObject({
      status: 'attention',
      assistantTracked: true,
      pendingRequestIds: ['req-task'],
    })
    pendingPermissions.length = 0
    hub.broadcast({ type: 'turn/end', sessionId: 'acp-task-1', turnId: 't-task-1', stopReason: 'end_turn' })
    const snap4 = await host.rpcSurface.snapshot()
    expect(snap4.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 1,
      running: 0,
      tone: 'finished',
      count: 1,
    })
    const taskItem4 = snap4.items.find(item => item.sessionId === 'dsh-task-1')
    expect(taskItem4?.unread).toBe(true)
    host.rpcSurface.dismiss('dsh-task-1', taskItem4!.updatedAt)
    const snap5 = await host.rpcSurface.snapshot()
    expect(snap5.badge.tone).toBe('none')

    vi.advanceTimersByTime(100)
    hub.broadcast({ type: 'turn/end', sessionId: 'acp-task-1', turnId: 't-task-2', stopReason: 'error', error: 'manual fail' })
    const snap6 = await host.rpcSurface.snapshot()
    expect(snap6.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })
    vi.advanceTimersByTime(100)
    const seenBeforeDispose = seenEvents.length

    // Dispose removes listeners and suppresses future broadcasts.
    host.dispose()
    expect((hostListeners.get('session/event') ?? []).length).toBe(0)
    sessions = []
    hub.broadcast({ type: 'turn/start', sessionId: 'acp-chat-1', turnId: 't2', text: 'x' })
    vi.advanceTimersByTime(200)
    expect(seenEvents.length).toBe(seenBeforeDispose)
  })
})
