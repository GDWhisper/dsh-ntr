import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantSendApprovalLedger } from '../src/bridge/assistant-send-approval.ts'
import { AssistantStateStore } from '../src/bridge/assistant-store.ts'
import { AssistantTaskTracker, type HostSessionControllerLike } from '../src/bridge/assistant-tasks.ts'
import { executeAssistantTool, type AssistantToolDeps } from '../src/bridge/assistant-tools.ts'
import { dispatchAssistantRpc, type AssistantRpcSurface } from '../src/impl/assistant-rpc.ts'
import {
  buildSendMessagePreview,
  validateAssistantSendApprovalDecision,
  validateAssistantSendRequest,
} from '../src/protocol/assistant-send.ts'
import {
  ASSISTANT_MAX_ACTIVE_TASKS,
  ASSISTANT_STATE_VERSION,
  type AssistantSessionItem,
  type AssistantSnapshot,
  type AssistantTaskView,
} from '../src/protocol/assistant.ts'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-asst-send-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSnapshot(items: AssistantSessionItem[], tasks: AssistantTaskView[] = []): AssistantSnapshot {
  return {
    settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, defaultDispatchWorkspaceId: 'ws-1' },
    binding: { state: 'ready', agentId: 'a1' },
    items,
    badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
    generatedAt: 1000,
    tasks,
  }
}

function makeItem(overrides: Partial<AssistantSessionItem> & { sessionId: string }): AssistantSessionItem {
  return {
    source: 'acp',
    kind: 'chat',
    title: overrides.sessionId,
    workspaceId: 'ws-1',
    workspaceTitle: 'dsh-ntr',
    cwd: '/repo/dsh-ntr',
    status: 'finished',
    updatedAt: 500,
    unread: false,
    canDecideInline: false,
    openable: true,
    archived: false,
    ...overrides,
  }
}

describe('assistant-send protocol validators', () => {
  it('validates send requests and approval decisions strictly', () => {
    expect(validateAssistantSendRequest({ sessionId: '  s1  ', message: '  commit it  ', mode: 'steer' })).toEqual({
      ok: true,
      request: { sessionId: 's1', message: 'commit it', mode: 'steer' },
    })
    expect(validateAssistantSendRequest({ sessionId: '', message: 'hi' }).ok).toBe(false)
    expect(validateAssistantSendRequest({ sessionId: 's1', message: '   ' }).ok).toBe(false)
    expect(validateAssistantSendRequest({ sessionId: 's1', message: 'hi', mode: 'invalid' }).ok).toBe(false)
    expect(validateAssistantSendRequest({ sessionId: 's1', message: 'x'.repeat(10_001) }).ok).toBe(false)

    expect(validateAssistantSendApprovalDecision({ approvalId: 'send-1', decision: 'allow_always' })).toEqual({
      ok: true,
      approvalId: 'send-1',
      decision: 'allow_always',
    })
    expect(validateAssistantSendApprovalDecision({ approvalId: 'send-1', decision: 'allow_once' }).ok).toBe(true)
    expect(validateAssistantSendApprovalDecision({ approvalId: 'send-1', decision: 'reject' }).ok).toBe(true)
    expect(validateAssistantSendApprovalDecision({ approvalId: 'send-1', decision: 'yes' }).ok).toBe(false)
    expect(validateAssistantSendApprovalDecision({ approvalId: '', decision: 'reject' }).ok).toBe(false)

    expect(buildSendMessagePreview('hello', 10)).toEqual({ preview: 'hello', truncated: false })
    expect(buildSendMessagePreview('abcdefghij', 5)).toEqual({ preview: 'abcd…', truncated: true })
  })
})

describe('AssistantSendApprovalLedger', () => {
  it('supports first-decision-wins, timeout, abort, cancelAll, and dispose', async () => {
    vi.useFakeTimers()
    const onChanged = vi.fn()
    const ledger = new AssistantSendApprovalLedger({ timeoutMs: 1000, now: () => 10_000, onChanged })

    const p1 = ledger.request({
      sessionId: 's-ext',
      sessionTitle: 'Manual chat',
      workspaceTitle: 'Repo',
      source: 'native',
      mode: 'queue',
      message: 'Please run git status',
    })
    expect(ledger.size).toBe(1)
    const id1 = ledger.list()[0]!.approvalId
    expect(ledger.list()[0]!.deadlineAt).toBe(11_000)

    expect(ledger.decide(id1, 'allow_once')).toEqual({ ok: true })
    expect(await p1).toBe('allow_once')
    expect(ledger.decide(id1, 'reject').ok).toBe(false)

    const p2 = ledger.request({
      sessionId: 's-ext',
      sessionTitle: 'Manual chat',
      source: 'acp',
      mode: 'steer',
      message: 'Timeout test',
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await p2).toBe('timeout')

    const ac = new AbortController()
    const p3 = ledger.request({
      sessionId: 's-ext',
      sessionTitle: 'Manual chat',
      source: 'acp',
      mode: 'queue',
      message: 'Abort test',
    }, ac.signal)
    ac.abort()
    expect(await p3).toBe('cancelled')

    const p4 = ledger.request({
      sessionId: 's-ext',
      sessionTitle: 'Manual chat',
      source: 'acp',
      mode: 'queue',
      message: 'CancelAll test',
    })
    ledger.cancelAll()
    expect(await p4).toBe('cancelled')

    ledger.dispose()
    const p5 = await ledger.request({
      sessionId: 's-ext',
      sessionTitle: 'Manual chat',
      source: 'acp',
      mode: 'queue',
      message: 'After dispose',
    })
    expect(p5).toBe('cancelled')
    expect(ledger.size).toBe(0)
    expect(onChanged).toHaveBeenCalled()
  })
})

describe('AssistantStateStore approved sessions persistence', () => {
  it('loads legacy files without approvedSessions and persists approvals atomically', () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'assistant-state.json')
    writeFileSync(filePath, JSON.stringify({
      version: ASSISTANT_STATE_VERSION,
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      terminals: {},
      dismissals: {},
    }), 'utf8')

    const store = new AssistantStateStore(filePath)
    expect(store.isSessionSendApproved('s-ext')).toBe(false)
    expect(store.approveSessionSend('s-ext', 12345)).toEqual({ ok: true })
    expect(store.isSessionSendApproved('s-ext')).toBe(true)

    const reloaded = new AssistantStateStore(filePath)
    expect(reloaded.isSessionSendApproved('s-ext')).toBe(true)
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { approvedSessions?: Record<string, number> }
    expect(raw.approvedSessions).toEqual({ 's-ext': 12345 })
  })
})

describe('AssistantTaskTracker.followUp', () => {
  it('reopens settled dispatched tasks, settles again on turn/end, and rolls back on prompt error', async () => {
    const dir = makeTempDir()
    let t = 100
    let promptShouldThrow = false
    const prompt = vi.fn(async () => {
      if (promptShouldThrow) throw new Error('prompt boom')
    })
    const controller: HostSessionControllerLike = {
      create: vi.fn(async () => ({ sessionId: 's-dispatched' })),
      prompt,
    }
    const onTaskSettled = vi.fn()
    const tracker = new AssistantTaskTracker({
      filePath: join(dir, 'assistant-tasks.json'),
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'dsh-ntr', path: '/repo/dsh-ntr' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'a1',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'a1' } }],
      }),
      hasAgent: id => id === 'a1',
      bindChatAgent: () => {},
      onTaskSettled,
      now: () => ++t,
    })

    const dispatched = await tracker.dispatch({ task: 'Fix icon' })
    expect(dispatched.ok).toBe(true)
    expect(tracker.isDispatchedByAssistant('s-dispatched')).toBe(true)
    expect(tracker.noteTurnEnd('s-dispatched', 'finished', 'icon fixed')).toBe(true)
    expect(tracker.findBySessionId('s-dispatched')?.status).toBe('finished')

    // Follow-up reopens the settled task and clears finishedAt/summary.
    const follow = await tracker.followUp({ sessionId: 's-dispatched', message: 'commit it', mode: 'queue' })
    expect(follow.ok).toBe(true)
    expect(prompt).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: 's-dispatched', mode: 'queue', content: [{ type: 'text', text: 'commit it' }] }),
      expect.any(AbortSignal),
    )
    const reopened = tracker.findBySessionId('s-dispatched')!
    expect(reopened.status).toBe('running')
    expect(reopened.origin).toBe('dispatch')
    expect(reopened.finishedAt).toBeUndefined()
    expect(reopened.summary).toBeUndefined()

    // Queueing onto an already-running task does not fail even if activeCount === cap.
    const followWhileRunning = await tracker.followUp({ sessionId: 's-dispatched', message: 'also check diff', mode: 'steer' })
    expect(followWhileRunning.ok).toBe(true)
    expect(tracker.activeCount()).toBe(1)

    // Next turn/end settles the reopened task and triggers notice.
    expect(tracker.noteTurnEnd('s-dispatched', 'finished', 'committed')).toBe(true)
    expect(onTaskSettled).toHaveBeenCalledTimes(2)

    // Failed prompt rolls back settled dispatched task to its previous finished snapshot.
    promptShouldThrow = true
    const failedFollow = await tracker.followUp({ sessionId: 's-dispatched', message: 'will fail' })
    expect(failedFollow.ok).toBe(false)
    const restored = tracker.findBySessionId('s-dispatched')!
    expect(restored.status).toBe('finished')
    expect(restored.summary).toBe('committed')
    expect(restored.finishedAt).toBeDefined()

    // Failed prompt on a newly adopted external session removes the temporary row.
    const failedExt = await tracker.followUp({ sessionId: 's-ext-fail', message: 'hi', origin: 'external' })
    expect(failedExt.ok).toBe(false)
    expect(tracker.findBySessionId('s-ext-fail')).toBeUndefined()

    // Successful external follow-up records origin: 'external' so isDispatchedByAssistant stays false.
    promptShouldThrow = false
    const okExt = await tracker.followUp({ sessionId: 's-ext', message: 'hi', origin: 'external', sessionTitle: 'Manual' })
    expect(okExt.ok).toBe(true)
    expect(tracker.isDispatchedByAssistant('s-ext')).toBe(false)
    expect(tracker.findBySessionId('s-ext')?.origin).toBe('external')
    tracker.dispose()
  })

  it('enforces ASSISTANT_MAX_ACTIVE_TASKS when reopening settled tasks', async () => {
    const dir = makeTempDir()
    let seq = 0
    const controller: HostSessionControllerLike = {
      create: vi.fn(async () => ({ sessionId: `s-${String(++seq)}` })),
      prompt: vi.fn(async () => {}),
    }
    const tracker = new AssistantTaskTracker({
      filePath: join(dir, 'assistant-tasks.json'),
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'dsh-ntr', path: '/repo/dsh-ntr' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'a1',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'a1' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })
    for (let i = 0; i < ASSISTANT_MAX_ACTIVE_TASKS; i++) {
      expect((await tracker.dispatch({ task: `t${String(i)}` })).ok).toBe(true)
    }
    const res = await tracker.followUp({ sessionId: 's-ext-new', message: 'overflow', origin: 'external' })
    expect(res).toMatchObject({ ok: false, error: 'capacity_exceeded' })
    tracker.dispose()
  })

  it('does not roll back an adopted or reopened row when a concurrent followUp fails', async () => {
    const dir = makeTempDir()
    const resolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
    const controller: HostSessionControllerLike = {
      create: vi.fn(async () => ({ sessionId: 's-race' })),
      prompt: vi.fn(() => new Promise<void>((resolve, reject) => {
        resolvers.push({ resolve, reject })
      })),
    }
    const tracker = new AssistantTaskTracker({
      filePath: join(dir, 'assistant-tasks.json'),
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'dsh-ntr', path: '/repo/dsh-ntr' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => 'a1',
      getDispatchSettings: () => ({
        defaultRoleId: 'default',
        roles: [{ id: 'default', name: 'Default', primary: { channel: 'acp', agentId: 'a1' } }],
      }),
      hasAgent: () => true,
      bindChatAgent: () => {},
    })

    // Case 1: Call A creates an external row, Call B joins concurrently and resolves,
    // then Call A rejects. The active row must stay tracked.
    const extA = tracker.followUp({ sessionId: 's-ext-race', message: 'first', origin: 'external' })
    const extB = tracker.followUp({ sessionId: 's-ext-race', message: 'second', origin: 'external' })
    resolvers[1]!.resolve()
    expect((await extB).ok).toBe(true)
    resolvers[0]!.reject(new Error('first failed late'))
    expect((await extA).ok).toBe(false)
    expect(tracker.findBySessionId('s-ext-race')?.status).toBe('running')

    // Case 2: Reopening a settled dispatched task while Call D is still in flight;
    // Call C rejecting must not roll the row back to finished.
    const dispPromise = tracker.dispatch({ task: 'init' })
    await Promise.resolve()
    resolvers[2]!.resolve()
    expect((await dispPromise).ok).toBe(true)
    tracker.noteTurnEnd('s-race', 'finished', 'done')
    const reC = tracker.followUp({ sessionId: 's-race', message: 'retry 1' })
    const reD = tracker.followUp({ sessionId: 's-race', message: 'retry 2' })
    resolvers[3]!.reject(new Error('c failed'))
    expect((await reC).ok).toBe(false)
    expect(tracker.findBySessionId('s-race')?.status).toBe('running')
    resolvers[4]!.resolve()
    expect((await reD).ok).toBe(true)
    expect(tracker.findBySessionId('s-race')?.status).toBe('running')
    tracker.dispose()
  })
})

describe('executeAssistantTool assistant_send_to_session gate', () => {
  function setup(overrides: Partial<AssistantToolDeps> = {}) {
    const items = [
      makeItem({ sessionId: 's-dispatched', title: 'Icon task' }),
      makeItem({ sessionId: 's-ext', title: 'Manual chat' }),
      makeItem({ sessionId: 's-arch', title: 'Archived chat', archived: true }),
      makeItem({ sessionId: 's-no-open', title: 'RPC only', openable: false }),
      makeItem({ sessionId: 's-child', title: 'Child task', kind: 'delegated-child' }),
    ]
    const approved = new Set<string>()
    const dispatched = new Set<string>(['s-dispatched'])
    const followUpSession = vi.fn(async (req) => ({
      ok: true as const,
      task: {
        id: 'task-1',
        sessionId: req.sessionId,
        title: req.sessionTitle ?? req.sessionId,
        workspaceId: 'ws-1',
        workspaceTitle: 'dsh-ntr',
        cwd: '/repo/dsh-ntr',
        agentId: 'a1',
        task: req.message,
        origin: req.origin ?? 'external',
        status: 'running' as const,
        createdAt: 1,
        updatedAt: 1,
      },
    }))
    const requestSendApproval = vi.fn(async () => 'allow_once' as const)
    const approveSessionSend = vi.fn((sid: string) => {
      approved.add(sid)
      return { ok: true as const }
    })
    let currentItems = items
    const deps: AssistantToolDeps = {
      listWorkspaces: () => [{ id: 'ws-1', title: 'dsh-ntr', path: '/repo/dsh-ntr' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getSnapshot: async () => makeSnapshot(currentItems),
      isSessionHidden: sid => sid === 's-hidden',
      isDispatchedByAssistant: sid => dispatched.has(sid),
      isSessionSendApproved: sid => approved.has(sid),
      approveSessionSend,
      requestSendApproval,
      followUpSession,
      dispatchTask: async () => ({ ok: false, error: 'dispatch_unavailable', message: 'unused' }),
      dismissNotification: () => ({ ok: true }),
      ...overrides,
    }
    return {
      deps,
      followUpSession,
      requestSendApproval,
      approveSessionSend,
      setItems: (next: AssistantSessionItem[]) => { currentItems = next },
    }
  }

  it('allows assistant-dispatched sessions without approval and blocks hidden/archived/unknown/non-openable', async () => {
    const h = setup()
    const ok = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-dispatched', message: 'commit' })
    expect(ok.isError).toBe(false)
    expect(JSON.parse(ok.text)).toMatchObject({ ok: true, continued: true, origin: 'dispatch', approval: 'not_required' })
    expect(h.requestSendApproval).not.toHaveBeenCalled()
    expect(h.followUpSession).toHaveBeenCalledTimes(1)

    for (const [sid, code] of [
      ['s-hidden', 'session_forbidden'],
      ['s-missing', 'session_not_found'],
      ['s-arch', 'session_archived'],
      ['s-no-open', 'session_not_openable'],
      ['s-child', 'session_forbidden'],
    ] as const) {
      const res = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: sid, message: 'hi' })
      expect(res.isError).toBe(true)
      expect(JSON.parse(res.text).error).toBe(code)
    }
    expect(h.followUpSession).toHaveBeenCalledTimes(1)
  })

  it('requires approval for external sessions and honors allow_once, allow_always, reject, timeout, cancelled', async () => {
    const h = setup()

    // reject -> blocked
    h.requestSendApproval.mockResolvedValueOnce('reject')
    const denied = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'm1' })
    expect(denied.isError).toBe(true)
    expect(JSON.parse(denied.text).error).toBe('approval_denied')
    expect(h.followUpSession).not.toHaveBeenCalled()

    // timeout -> blocked
    h.requestSendApproval.mockResolvedValueOnce('timeout')
    const timedOut = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'm2' })
    expect(timedOut.isError).toBe(true)
    expect(JSON.parse(timedOut.text).error).toBe('approval_timeout')

    // cancelled -> blocked
    h.requestSendApproval.mockResolvedValueOnce('cancelled')
    const cancelled = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'm3' })
    expect(cancelled.isError).toBe(true)
    expect(JSON.parse(cancelled.text).error).toBe('approval_cancelled')
    expect(h.followUpSession).not.toHaveBeenCalled()

    // allow_once -> sends once without persisting permanent approval
    h.requestSendApproval.mockResolvedValueOnce('allow_once')
    const once = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'm4' })
    expect(once.isError).toBe(false)
    expect(JSON.parse(once.text)).toMatchObject({ ok: true, origin: 'external', approval: 'allow_once' })
    expect(h.approveSessionSend).not.toHaveBeenCalled()
    expect(h.followUpSession).toHaveBeenCalledTimes(1)

    // Next attempt asks again because allow_once did not persist; allow_always persists it.
    h.requestSendApproval.mockResolvedValueOnce('allow_always')
    const always = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'm5' })
    expect(always.isError).toBe(false)
    expect(JSON.parse(always.text)).toMatchObject({ ok: true, origin: 'external', approval: 'allow_always', approvalPersisted: true })
    expect(h.approveSessionSend).toHaveBeenCalledWith('s-ext')
    expect(h.requestSendApproval).toHaveBeenCalledTimes(5)

    // Subsequent call skips approval because session is now permanently approved.
    const repeat = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'm6' })
    expect(repeat.isError).toBe(false)
    expect(JSON.parse(repeat.text)).toMatchObject({ ok: true, origin: 'external', approval: 'not_required' })
    expect(h.requestSendApproval).toHaveBeenCalledTimes(5)
    expect(h.followUpSession).toHaveBeenCalledTimes(3)
  })

  it('re-checks session state before persisting allow_always and reports persistence failure', async () => {
    const h = setup()
    // Archived during wait -> must NOT call approveSessionSend even on allow_always.
    h.requestSendApproval.mockImplementationOnce(async () => {
      h.setItems([makeItem({ sessionId: 's-ext', title: 'Manual chat', archived: true })])
      return 'allow_always'
    })
    const archRes = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'late' })
    expect(archRes.isError).toBe(true)
    expect(JSON.parse(archRes.text).error).toBe('session_archived')
    expect(h.approveSessionSend).not.toHaveBeenCalled()
    expect(h.followUpSession).not.toHaveBeenCalled()

    // Disappeared during wait -> session_not_found and must NOT persist.
    h.setItems([makeItem({ sessionId: 's-ext', title: 'Manual chat' })])
    h.requestSendApproval.mockImplementationOnce(async () => {
      h.setItems([])
      return 'allow_always'
    })
    const goneRes = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'gone' })
    expect(goneRes.isError).toBe(true)
    expect(JSON.parse(goneRes.text).error).toBe('session_not_found')
    expect(h.approveSessionSend).not.toHaveBeenCalled()
    expect(h.followUpSession).not.toHaveBeenCalled()

    // Persistence failure still honors this click once and reports approvalPersisted: false.
    h.setItems([makeItem({ sessionId: 's-ext', title: 'Manual chat' })])
    h.approveSessionSend.mockReturnValueOnce({ ok: false as const, message: 'disk full' } as never)
    h.requestSendApproval.mockResolvedValueOnce('allow_always')
    const failPersist = await executeAssistantTool(h.deps, 'assistant_send_to_session', { sessionId: 's-ext', message: 'once' })
    expect(failPersist.isError).toBe(false)
    expect(JSON.parse(failPersist.text)).toMatchObject({ ok: true, approval: 'allow_always', approvalPersisted: false })
    expect(h.followUpSession).toHaveBeenCalledTimes(1)
  })
})

describe('assistant/send-approval-decide RPC', () => {
  it('validates payload, calls decideSendApproval, and notifies onChanged', async () => {
    const decideSendApproval = vi.fn(() => ({ ok: true as const }))
    const onChanged = vi.fn()
    const surface: AssistantRpcSurface = {
      snapshot: async () => makeSnapshot([]),
      updateSettings: () => ({ ok: true, settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false } }),
      prompt: async () => ({ ok: true, sessionId: 's', turnId: 't' }),
      cancel: async () => ({ ok: true }),
      reset: async () => ({ ok: true }),
      dismiss: () => ({ ok: true }),
      dismissMany: () => ({ ok: true }),
      decideSendApproval,
      onChanged,
    }
    const bad = await dispatchAssistantRpc(surface, 'assistant/send-approval-decide', { approvalId: '', decision: 'reject' })
    expect(bad?.ok).toBe(false)
    expect(decideSendApproval).not.toHaveBeenCalled()

    const good = await dispatchAssistantRpc(surface, 'assistant/send-approval-decide', { approvalId: 'send-1', decision: 'allow_always' })
    expect(good).toEqual({ ok: true, value: {} })
    expect(decideSendApproval).toHaveBeenCalledWith('send-1', 'allow_always')
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})
