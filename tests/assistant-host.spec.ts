import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantHost } from '../src/assistant-host.ts'
import type { BridgeManager } from '../src/bridge.ts'
import { assistantGeneralWorkspaceDir } from '../src/bridge/assistant-store.ts'
import { prepareRootInteropMcp } from '../src/bridge/mcp.ts'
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
      agentViews: () => [{ id: 'a1', title: 'Agent One' }],
      delegateSettings: () => ({ globalDefaultAgent: 'a1', toolAvailable: true, restrictAvailable: true }),
      bindChatAgent: vi.fn(),
      patchChatChoice: vi.fn(),
    } as unknown as BridgeManager

    const host = createAssistantHost({
      ctx,
      hub,
      manager,
      isHiddenByOthers: id => id === 'advisor-hidden',
      coalesceMs: 50,
    })
    host.rpcSurface.updateSettings({ channel: 'acp' })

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

    // Multiple events coalesce: structural over assistant/changed; turn/end flushes assistant/messages immediately.
    const streamSeen: string[] = []
    hub.subscribe(ev => { if (ev.type === 'assistant/messages') streamSeen.push(ev.type) })
    vi.advanceTimersByTime(60)
    expect(seenEvents).toEqual(['assistant/changed'])
    expect(streamSeen).toEqual([])
    hub.broadcast({ type: 'session/reset', sessionId: 'asst-1' } as never)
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
    const dispatched = await host.rpcSurface.dispatch?.({ task: 'run check', workspaceId: 'ws-a', channel: 'acp', agentId: 'a1' })
    expect(dispatched).toMatchObject({ ok: true, task: { sessionId: 'dsh-task-1', status: 'running' } })
    const dispatchedTask = dispatched !== undefined && dispatched.ok ? dispatched.task : undefined
    const snapDispatched = await host.rpcSurface.snapshot()
    expect(snapDispatched.activityEvents?.some(
      event => event.kind === 'task-dispatched' && event.taskId === dispatchedTask?.id,
    )).toBe(true)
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
    hub.broadcast({
      type: 'permission/request',
      requestId: 'req-task',
      sessionId: 'acp-task-1',
      dshSessionId: 'dsh-task-1',
      toolCall: {},
      toolName: 'bash',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      timeoutMode: 'wait',
    })
    const snapTaskAsk = await host.rpcSurface.snapshot()
    expect(snapTaskAsk.badge).toMatchObject({ attention: 1, tone: 'attention', count: 1 })
    expect(snapTaskAsk.activityEvents?.some(
      event => event.id === 'ask-req-task' && event.kind === 'task-attention',
    )).toBe(true)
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
    expect(snap4.activityEvents?.some(
      event => event.kind === 'task-settled' && event.status === 'finished' && event.taskId === dispatchedTask?.id,
    )).toBe(true)
    expect(snap4.activityEvents?.some(
      event => event.kind === 'task-notice' && event.taskId === dispatchedTask?.id,
    )).toBe(true)
    host.rpcSurface.dismiss('dsh-task-1', taskItem4!.updatedAt)
    const snap5 = await host.rpcSurface.snapshot()
    expect(snap5.badge.tone).toBe('none')

    // Memory writes surface both as snapshot status metadata and as activity events.
    const savedMemory = await host.rpcSurface.memorySave?.({
      scope: 'global',
      content: 'Remember: tests use vitest',
      allowSensitiveWarning: true,
    })
    expect(savedMemory).toMatchObject({ ok: true })
    const snapMemory = await host.rpcSurface.snapshot()
    expect(snapMemory.memoryStatus).toMatchObject({ enabled: true })
    expect(snapMemory.memoryStatus?.globalUpdatedAt).toBeTypeOf('number')
    expect(snapMemory.activityEvents?.some(
      event => event.kind === 'memory-updated' && event.scope === 'global',
    )).toBe(true)
    await host.rpcSurface.memoryDelete?.('global')
    const snapMemoryDeleted = await host.rpcSurface.snapshot()
    expect(snapMemoryDeleted.activityEvents?.filter(
      event => event.kind === 'memory-updated',
    ).length).toBeGreaterThanOrEqual(2)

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

  it('wires follow-up/stop task actions, notice queue counts, and native agent cancellation', async () => {
    vi.useRealTimers()
    const hub = new EventHub()
    const cancel = vi.fn(async () => {})
    const agentCancel = vi.fn()
    const controllerPrompt = vi.fn(async () => {})
    const createdSessions = ['dsh-task-acp', 'dsh-task-native']
    const ctx = {
      get: (key: string) => {
        if (key === 'workspaceRegistry') {
          return {
            archivedSessionIds: [],
            list: () => [{ id: 'ws-a', path: '/repo/a', title: 'Repo A', sessionIds: [] }],
          }
        }
        if (key === 'sessionController') {
          return {
            create: async () => ({ sessionId: createdSessions.shift() ?? 'dsh-extra', agentPreset: 'acp' }),
            prompt: controllerPrompt,
          }
        }
        if (key === 'agents') {
          return { get: (id: string) => (id === 'dsh-task-native' ? { cancel: agentCancel } : undefined) }
        }
        return undefined
      },
      on: () => () => {},
    } as unknown as Context
    const sessions: SessionView[] = [
      {
        sessionId: 'acp-task-1',
        dshSessionId: 'dsh-task-acp',
        agentId: 'a1',
        acpSessionId: 'wire-task-1',
        cwd: '/repo/a',
        title: 'Task Chat',
        running: true,
        closed: false,
        seq: 1,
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
      cancel,
      closeSession: vi.fn(async () => {}),
      sessions: () => sessions,
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
      lockedAgentFor: () => undefined,
      agentViews: () => [{ id: 'a1', title: 'Agent One' }],
      delegateSettings: () => ({ globalDefaultAgent: 'a1', toolAvailable: true, restrictAvailable: true }),
      bindChatAgent: vi.fn(),
      patchChatChoice: vi.fn(),
    } as unknown as BridgeManager
    const host = createAssistantHost({ ctx, hub, manager, isHiddenByOthers: () => false, coalesceMs: 10 })
    host.rpcSurface.updateSettings({ channel: 'acp' })
    try {
      // Keep the assistant busy so settled-task notices stay queued.
      expect((await host.rpcSurface.prompt('working')).ok).toBe(true)

      expect(await host.rpcSurface.dispatch?.({
        task: 'acp work',
        workspaceId: 'ws-a',
        channel: 'acp',
        agentId: 'a1',
      })).toMatchObject({ ok: true, task: { sessionId: 'dsh-task-acp', status: 'running' } })
      expect(await host.rpcSurface.dispatch?.({
        task: 'native work',
        workspaceId: 'ws-a',
        channel: 'native',
      })).toMatchObject({ ok: true, task: { sessionId: 'dsh-task-native', status: 'running' } })

      // Follow-up forwards through sessionController.prompt and records an event.
      const followUp = await host.rpcSurface.followUpTask?.({
        sessionId: 'dsh-task-acp',
        message: 'more detail',
        mode: 'steer',
      })
      expect(followUp).toMatchObject({ ok: true, task: { sessionId: 'dsh-task-acp' } })
      expect(controllerPrompt).toHaveBeenLastCalledWith(
        expect.objectContaining({
          sessionId: 'dsh-task-acp',
          mode: 'steer',
          content: [{ type: 'text', text: 'more detail' }],
        }),
        expect.anything(),
      )
      expect(await host.rpcSurface.followUpTask?.({ sessionId: 'other-session', message: 'x' })).toMatchObject({
        ok: false,
        error: 'not_a_task',
      })

      // ACP stop cancels through the bridge with the internal session id.
      expect(await host.rpcSurface.stopTask?.('dsh-task-acp')).toEqual({ ok: true })
      expect(cancel).toHaveBeenCalledWith('acp-task-1')
      // Native stop uses the host agent cancel seam.
      expect(await host.rpcSurface.stopTask?.('dsh-task-native')).toEqual({ ok: true })
      expect(agentCancel).toHaveBeenCalledWith({ kind: 'user' })

      // Settling a task queues a notice while the assistant turn is busy.
      hub.broadcast({ type: 'turn/end', sessionId: 'acp-task-1', turnId: 't-acp', stopReason: 'end_turn' })
      await Promise.resolve()
      const snapBusy = await host.rpcSurface.snapshot()
      expect(snapBusy.pendingNoticeCount).toBe(1)
      expect(snapBusy.activityEvents?.some(
        event => event.kind === 'task-followup' && event.sessionId === 'dsh-task-acp',
      )).toBe(true)
      expect(snapBusy.activityEvents?.some(
        event => event.kind === 'task-settled' && event.sessionId === 'dsh-task-acp',
      )).toBe(true)

      // Ending the assistant turn flushes the queued notice.
      hub.broadcast({ type: 'turn/end', sessionId: 'asst-1', turnId: 'turn-asst-1' })
      await new Promise(resolve => setTimeout(resolve, 0))
      const snapFlushed = await host.rpcSurface.snapshot()
      expect(snapFlushed.pendingNoticeCount).toBe(0)
    } finally {
      host.dispose()
    }
  })

  it('tracks send approvals in badge, keeps them when reset fails mid-turn, and clears them on assistant session release', async () => {
    vi.useRealTimers()
    const hub = new EventHub()
    const promptFn = vi.fn(async () => {})
    const ctx = {
      get: (key: string) => {
        if (key === 'sessions') {
          return {
            list: () => [{ id: 'native-ext', header: { id: 'native-ext', createdAt: 100, cwd: '/repo/a' } }],
          }
        }
        if (key === 'workspaceRegistry') {
          return {
            archivedSessionIds: [],
            list: () => [{ id: 'ws-a', path: '/repo/a', title: 'Repo A', sessionIds: ['native-ext'] }],
          }
        }
        if (key === 'sessionController') {
          return {
            create: async () => ({ sessionId: 'dsh-new', agentPreset: 'acp' }),
            prompt: promptFn,
          }
        }
        return undefined
      },
      on: () => () => {},
    } as unknown as Context

    const manager = {
      defOf: (id: string) => (id === 'a1' ? { id, command: 'a1-cli' } : undefined),
      defaultAgent: () => 'a1',
      autoDefaultAgent: () => ({ agentId: 'a1', source: 'first' }),
      startSession: vi.fn(async (_agentId: string, cwd: string) => ({ sessionId: 'asst-1', cwd })),
      ensureSessionLive: vi.fn(async () => {}),
      acpSessionIdOf: () => 'wire-asst-1',
      sessionOptions: () => ({}),
      setConfigOption: vi.fn(async () => {}),
      prompt: vi.fn(async () => ({ turnId: 'turn-1' })),
      cancel: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      sessions: () => [],
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
      lockedAgentFor: () => undefined,
      agentViews: () => [{ id: 'a1', title: 'Agent One' }],
      delegateSettings: () => ({ globalDefaultAgent: 'a1', toolAvailable: true, restrictAvailable: true }),
      bindChatAgent: vi.fn(),
      patchChatChoice: vi.fn(),
    } as unknown as BridgeManager

    const host = createAssistantHost({
      ctx,
      hub,
      manager,
      isHiddenByOthers: () => false,
      coalesceMs: 10,
    })
    host.rpcSurface.updateSettings({ channel: 'acp' })

    try {
      expect((await host.rpcSurface.prompt('hi')).ok).toBe(true)
      const prepared = await prepareRootInteropMcp(
        { id: 'a1', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      expect(prepared.target).toBeDefined()

      const mcpCallPromise = fetch(prepared.target!.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${prepared.target!.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'assistant_send_to_session',
            arguments: { sessionId: 'native-ext', message: 'commit please' },
          },
        }),
      }).then(res => res.json() as Promise<{ result?: { isError?: boolean; content?: { text: string }[] } }>)

      // Wait until the pending approval appears in snapshot.
      let snap = await host.rpcSurface.snapshot()
      for (let i = 0; i < 40 && (snap.assistantSendApprovals?.length ?? 0) === 0; i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        snap = await host.rpcSurface.snapshot()
      }
      expect(snap.assistantSendApprovals).toHaveLength(1)
      expect(snap.badge).toMatchObject({ attention: 1, tone: 'attention', count: 1 })

      // Reset while turn is active fails with turn_in_flight and preserves the pending approval.
      const resetRes = await host.rpcSurface.reset()
      expect(resetRes.ok).toBe(false)
      expect((await host.rpcSurface.snapshot()).assistantSendApprovals).toHaveLength(1)

      // Releasing the active hidden assistant session cancels the pending approval.
      hub.broadcast({
        type: 'session/released',
        sessionId: 'asst-1',
        reason: 'idle',
        session: {
          sessionId: 'asst-1',
          agentId: 'a1',
          acpSessionId: 'wire-asst-1',
          cwd: '/repo/a',
          running: false,
          closed: false,
          seq: 1,
        },
      })
      const mcpResult = await mcpCallPromise
      expect(mcpResult.result?.isError).toBe(true)
      expect(JSON.parse(mcpResult.result!.content![0]!.text).error).toBe('approval_cancelled')
      expect(promptFn).not.toHaveBeenCalled()
      const afterSnap = await host.rpcSurface.snapshot()
      expect(afterSnap.assistantSendApprovals).toBeUndefined()
      expect(afterSnap.badge.attention).toBe(0)
    } finally {
      host.dispose()
    }
  })

  it('exposes workspace options resolved from 0.4.0 environments and drops unresolvable ones', async () => {
    vi.useRealTimers()
    const hub = new EventHub()
    const environments = {
      mainDirectory: (id: string) => {
        if (id !== 'env-a') throw new Error(`unknown env ${id}`)
        return '/repo/a'
      },
    }
    const ctx = {
      get: (key: string) => {
        if (key === 'workspaceRegistry') {
          return {
            archivedSessionIds: [],
            environments,
            list: () => [
              { id: 'ws-a', defaultEnvironmentId: 'env-a', title: 'Repo A', sessionIds: [] },
              { id: 'ws-missing', defaultEnvironmentId: 'env-gone', title: 'Gone', sessionIds: [] },
            ],
          }
        }
        return undefined
      },
      on: () => () => {},
    } as unknown as Context
    const manager = {
      defOf: () => undefined,
      defaultAgent: () => 'a1',
      autoDefaultAgent: () => ({ agentId: 'a1', source: 'first' }),
      sessions: () => [],
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
    } as unknown as BridgeManager

    const host = createAssistantHost({ ctx, hub, manager, isHiddenByOthers: () => false })
    try {
      const snap = await host.rpcSurface.snapshot()
      expect(snap.workspaces).toEqual([{ id: 'ws-a', title: 'Repo A', path: '/repo/a' }])
    } finally {
      host.dispose()
    }
  })

  it('flushes assistant/messages immediately on send, session/reset, and turn/end without waiting for snapshot coalescing', async () => {
    let releaseResume!: () => void
    const hub = new EventHub()
    const streamFrames: Array<{ binding: string; messages: Array<{ role: string; text: string; status?: string; activity?: string }> }> = []
    hub.subscribe(event => {
      if (event.type === 'assistant/messages') {
        streamFrames.push({
          binding: event.binding.state,
          messages: event.messages.map(m => ({
            role: m.role,
            text: m.text,
            ...(m.status === undefined ? {} : { status: m.status }),
            ...(m.activity === undefined ? {} : { activity: m.activity }),
          })),
        })
      }
    })
    const ctx = {
      get: () => undefined,
      on: () => () => {},
    } as unknown as Context
    const manager = {
      defOf: (id: string) => (id === 'a1' ? { id, command: 'a1-cli' } : undefined),
      defaultAgent: () => 'a1',
      autoDefaultAgent: () => ({ agentId: 'a1', source: 'first' }),
      startSession: vi.fn(async (_agentId: string, cwd: string) => ({ sessionId: 'asst-1', cwd })),
      ensureSessionLive: vi.fn(async () => {
        await new Promise<void>(resolve => { releaseResume = resolve })
      }),
      acpSessionIdOf: () => 'wire-asst-1',
      sessionOptions: () => ({}),
      setConfigOption: vi.fn(async () => {}),
      prompt: vi.fn(async () => ({ turnId: 'turn-1' })),
      cancel: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      sessions: () => [],
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
      lockedAgentFor: () => undefined,
      agentViews: () => [{ id: 'a1', title: 'Agent One' }],
      delegateSettings: () => ({ globalDefaultAgent: 'a1', toolAvailable: true, restrictAvailable: true }),
      bindChatAgent: vi.fn(),
      patchChatChoice: vi.fn(),
    } as unknown as BridgeManager

    const host = createAssistantHost({ ctx, hub, manager, isHiddenByOthers: () => false, coalesceMs: 500 })
    host.rpcSurface.updateSettings({ channel: 'acp' })
    try {
      // First turn creates binding; release parks it back to released.
      expect(await host.rpcSurface.prompt('seed')).toMatchObject({ ok: true })
      hub.broadcast({ type: 'turn/end', sessionId: 'asst-1', turnId: 'turn-1', stopReason: 'end_turn' } as never)
      hub.broadcast({
        type: 'session/released',
        sessionId: 'asst-1',
        reason: 'idle',
        session: { sessionId: 'asst-1', agentId: 'a1', acpSessionId: 'wire-asst-1', cwd: '/tmp', running: false, closed: false, released: true, seq: 1 },
      } as never)
      streamFrames.length = 0

      // Sending on a released assistant immediately emits assistant/messages with waking state before timers fire.
      const wakePromise = host.rpcSurface.prompt('hello again')
      expect(streamFrames.length).toBeGreaterThanOrEqual(1)
      expect(streamFrames[0]).toMatchObject({
        binding: 'waking',
        messages: [
          expect.objectContaining({ role: 'user', text: 'seed' }),
          expect.objectContaining({ role: 'assistant', status: 'done' }),
          expect.objectContaining({ role: 'user', text: 'hello again' }),
          expect.objectContaining({ role: 'assistant', status: 'streaming', activity: 'waking' }),
        ],
      })

      // session/reset during resume also flushes immediately.
      await vi.waitFor(() => { expect(releaseResume).toBeTypeOf('function') })
      streamFrames.length = 0
      hub.broadcast({ type: 'session/reset', sessionId: 'asst-1' } as never)
      expect(streamFrames).toHaveLength(1)
      expect(streamFrames[0]?.binding).toBe('waking')

      releaseResume()
      expect(await wakePromise).toMatchObject({ ok: true })
      expect(streamFrames.at(-1)).toMatchObject({
        binding: 'ready',
        messages: expect.arrayContaining([
          expect.objectContaining({ role: 'assistant', status: 'streaming', activity: 'thinking' }),
        ]),
      })

      // turn/end immediately broadcasts the finalized bubble without waiting for debounce.
      streamFrames.length = 0
      hub.broadcast({ type: 'turn/end', sessionId: 'asst-1', turnId: 'turn-1', stopReason: 'end_turn' } as never)
      expect(streamFrames).toHaveLength(1)
      expect(streamFrames[0]?.messages.at(-1)).toMatchObject({ role: 'assistant', status: 'done' })
    } finally {
      host.dispose()
    }
  })

  it('lazily registers the built-in general workspace on fallback dispatch and skips its project memory', async () => {
    vi.useRealTimers()
    const hub = new EventHub()
    const workspaces: Array<{ id: string; path: string; title: string; sessionIds: string[] }> = [
      { id: 'ws-a', path: '/repo/a', title: 'Repo A', sessionIds: [] },
    ]
    const createWs = vi.fn(async (wsPath: string, title?: string) => {
      const created = { id: 'ws-general', path: wsPath, title: title ?? 'General', sessionIds: [] }
      workspaces.push(created)
      return created
    })
    const promptFn = vi.fn(async () => ({ accepted: true }))
    const ctx = {
      get: (key: string) => {
        if (key === 'workspaceRegistry') {
          return {
            archivedSessionIds: [],
            list: () => workspaces,
            create: createWs,
          }
        }
        if (key === 'sessionController') {
          return {
            create: vi.fn(async (req: { workspaceId?: string }) => ({ sessionId: `s-${String(req.workspaceId)}` })),
            prompt: promptFn,
          }
        }
        return undefined
      },
      on: () => () => {},
    } as unknown as Context
    const manager = {
      defOf: (id: string) => (id === 'a1' ? { id, command: 'a1-cli' } : undefined),
      defaultAgent: () => 'a1',
      autoDefaultAgent: () => ({ agentId: 'a1', source: 'first' }),
      bindChatAgent: vi.fn(),
      patchChatChoice: vi.fn(),
      sessions: () => [],
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
    } as unknown as BridgeManager

    const host = createAssistantHost({ ctx, hub, manager, isHiddenByOthers: () => false })
    try {
      const generalDir = assistantGeneralWorkspaceDir()
      expect(existsSync(generalDir)).toBe(false)
      expect(createWs).not.toHaveBeenCalled()

      // Calling dispatch via the loopback MCP route lazily creates & registers general workspace.
      const saved = await host.rpcSurface.updateSettings({
        dispatch: { defaultRoleId: 'default', roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'a1' } }] },
      })
      expect(saved.ok).toBe(true)

      const prepared = await prepareRootInteropMcp(
        { id: 'a1', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      expect(prepared.target).toBeDefined()
      const callTool = async (name: string, args: Record<string, unknown>) => {
        const res = await fetch(prepared.target!.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prepared.target!.token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        })
        return res.json() as Promise<{ result?: { isError?: boolean; content?: Array<{ text: string }> } }>
      }

      const dispatchRes = await callTool('assistant_dispatch_task', { task: 'organize downloads' })
      expect(dispatchRes.result?.isError).toBeUndefined()
      expect(createWs).toHaveBeenCalledTimes(1)
      expect(createWs).toHaveBeenCalledWith(generalDir, 'NTR 通用')
      expect(existsSync(generalDir)).toBe(true)

      const snap = await host.rpcSurface.snapshot()
      expect(snap.workspaces?.find(ws => ws.id === 'ws-general')?.isGeneral).toBe(true)

      const memWriteRes = await callTool('assistant_memory_write', {
        scope: 'project',
        workspaceId: 'ws-general',
        content: 'should be blocked',
      })
      expect(memWriteRes.result?.isError).toBe(true)

      const rpcMemRes = await host.rpcSurface.memorySave({
        scope: 'project',
        workspaceId: '  ws-general  ',
        content: 'should also be blocked',
      })
      expect(rpcMemRes).toMatchObject({ ok: false, error: 'invalid_params' })
    } finally {
      host.dispose()
    }
  })

  it('returns the snapshot before cold session titles load and broadcasts again when they land', async () => {
    vi.useRealTimers()
    const hub = new EventHub()
    const broadcasts: string[] = []
    hub.subscribe(event => {
      if (event.type === 'assistant/changed') broadcasts.push(event.type)
    })
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const ctx = {
      get: (key: string) => {
        if (key === 'sessionQuery') {
          return {
            listSessions: async () => [{ header: { id: 'native-1', createdAt: 100 }, live: false, persisted: true }],
            readTitleSnapshots: async (ids: readonly string[]) => {
              await gate
              return ids.map(id => ({
                sessionId: id,
                status: 'fulfilled',
                value: { session: { id }, title: { title: 'Host Title' } },
              }))
            },
          }
        }
        return undefined
      },
      on: () => () => {},
    } as unknown as Context
    const manager = {
      defOf: () => undefined,
      defaultAgent: () => undefined,
      autoDefaultAgent: () => ({ agentId: undefined, source: 'first' }),
      sessions: () => [],
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
      lockedAgentFor: () => undefined,
      agentViews: () => [],
      delegateSettings: () => ({ globalDefaultAgent: undefined, toolAvailable: false, restrictAvailable: false }),
      startSession: vi.fn(),
      ensureSessionLive: vi.fn(),
      acpSessionIdOf: () => undefined,
      sessionOptions: () => undefined,
      setConfigOption: vi.fn(),
      prompt: vi.fn(),
      cancel: vi.fn(),
      closeSession: vi.fn(),
      bindChatAgent: vi.fn(),
      patchChatChoice: vi.fn(),
    } as unknown as BridgeManager
    const host = createAssistantHost({
      ctx,
      hub,
      manager,
      isHiddenByOthers: () => false,
      coalesceMs: 20,
    })
    try {
      const first = await host.rpcSurface.snapshot()
      expect(first.items.find(item => item.sessionId === 'native-1')?.title).toBe('native-1')
      expect(broadcasts).toHaveLength(0)

      // Assistant tools wait briefly for the background title pump, so a tool
      // called while the cold read is in flight still sees real titles.
      const prepared = await prepareRootInteropMcp(
        { id: 'a1', allowChatDelegate: false },
        { kind: 'assistant' },
        { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } as never,
        undefined,
        undefined,
        false,
      )
      expect(prepared.target).toBeDefined()
      const toolCall = fetch(prepared.target!.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prepared.target!.token}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'assistant_list_sessions', arguments: {} },
        }),
      }).then(res => res.json() as Promise<{ result?: { content?: Array<{ text: string }> } }>)
      setTimeout(release, 20)
      const toolRes = await toolCall
      expect(toolRes.result?.content?.[0]?.text).toContain('Host Title')

      await vi.waitFor(() => { expect(broadcasts.length).toBeGreaterThan(0) })
      const second = await host.rpcSurface.snapshot()
      expect(second.items.find(item => item.sessionId === 'native-1')?.title).toBe('Host Title')
    } finally {
      host.dispose()
    }
  })
})
