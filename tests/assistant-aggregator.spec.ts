import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantStateStore } from '../src/bridge/assistant-store.ts'
import { AssistantAggregator } from '../src/bridge/assistant-aggregator.ts'

describe('AssistantAggregator', () => {
  let dir: string
  let store: AssistantStateStore
  let clock = 1000

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-assistant-agg-'))
    store = new AssistantStateStore(join(dir, 'assistant-state.json'))
    clock = 1000
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('merges ACP and native sessions, skips hidden/self sessions, pairs passive native approvals, and respects dismissals', async () => {
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'unconfigured' }),
      getAssistantSessionId: () => 'assistant-self',
      isSessionHidden: id => id === 'advisor-hidden',
      listAcpSessions: () => [
        { sessionId: 'assistant-self', running: true, closed: false, title: 'self' },
        { sessionId: 'advisor-hidden', hidden: true, running: false, closed: false, title: 'hidden' },
        { sessionId: 'acp-ask', dshSessionId: 'dsh-acp-1', running: false, closed: false, cwd: 'M:/proj/a', title: 'ACP Ask', updatedAt: 500 },
        { sessionId: 'acp-child', delegatedChild: true, running: true, closed: false, cwd: 'M:/proj/a', title: 'Child Task', updatedAt: 700 },
      ],
      listAcpPendingAsks: () => [
        { requestId: 'req-1', dshSessionId: 'dsh-acp-1', label: 'Run shell command' },
      ],
      listLiveNativeSessions: () => [
        { id: 'dsh-acp-1', header: { id: 'dsh-acp-1', createdAt: 100, cwd: 'M:/proj/a' } },
        { id: 'native-live', header: { id: 'native-live', createdAt: 200, cwd: 'M:/proj/b' } },
      ],
      getSessionQuery: () => ({
        listSessions: async () => [
          { header: { id: 'native-cold', createdAt: 300, cwd: 'M:/proj/b' }, live: false, persisted: true },
          { header: { id: 'advisor-hidden', createdAt: 400 }, live: true, persisted: true },
        ],
        readTitleSnapshots: async ids => ids.map(id => ({
          sessionId: id,
          status: 'fulfilled',
          value: {
            session: { id },
            title: { title: `Title:${id}` },
          },
        })),
      }),
      getWorkspaceRegistry: () => ({
        archivedSessionIds: ['native-archived'],
        list: () => [
          { id: 'ws-a', path: 'M:\\proj\\a\\', title: 'Proj A', sessionIds: [] },
          { id: 'ws-b', path: 'M:/proj/b', title: 'Proj B', sessionIds: ['native-live'] },
        ],
      }),
      now: () => clock,
    })

    // Passive native approval on native-live should show read-only attention.
    agg.noteNativeApprovalAsked('native-live', 'ap-1', 'write_file')
    clock = 1500
    agg.noteNativeTurnEnd('native-cold', 'error', 'boom')

    let snap = await agg.buildSnapshot()
    expect(snap.items.map(i => i.sessionId)).toEqual(['native-live', 'dsh-acp-1', 'acp-child', 'native-cold'])

    const nativeLive = snap.items.find(i => i.sessionId === 'native-live')
    expect(nativeLive?.status).toBe('attention')
    expect(nativeLive?.canDecideInline).toBe(false)
    expect(nativeLive?.title).toBe('Title:native-live')
    expect(nativeLive?.workspaceId).toBe('ws-b')

    const acpAsk = snap.items.find(i => i.sessionId === 'dsh-acp-1')
    expect(acpAsk?.status).toBe('attention')
    expect(acpAsk?.canDecideInline).toBe(true)
    expect(acpAsk?.pendingRequestIds).toEqual(['req-1'])
    expect(acpAsk?.workspaceId).toBe('ws-a')

    const child = snap.items.find(i => i.sessionId === 'acp-child')
    expect(child?.kind).toBe('delegated-child')
    expect(child?.status).toBe('running')

    // Ordinary sessions keep their attention status for the all-sessions list,
    // but neither ask is assistant-tracked, so the compact badge stays quiet.
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // Paired decision clears the passive native attention.
    agg.noteNativeApprovalDecided('native-live', 'ap-1')
    store.dismiss('native-cold', 1500)
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'native-live')?.status).toBe('idle')
    expect(snap.items.find(i => i.sessionId === 'native-cold')?.unread).toBe(false)
    expect(snap.badge.tone).toBe('none')
    expect(snap.badge.count).toBe(0)
  })

  it('prevents hidden/self dsh sessions from leaking as native, merges dual-keyed asks/terminals, clears approvals on turn end, and respects POSIX case', async () => {
    store.recordTerminal({ sessionId: 'dsh-dual', source: 'acp', status: 'finished', updatedAt: 100, summary: 'older' })
    store.recordTerminal({ sessionId: 'acp-dual', source: 'acp', status: 'failed', updatedAt: 300, summary: 'newer' })

    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      getAssistantSessionId: () => 'assistant-acp',
      listAcpSessions: () => [
        { sessionId: 'assistant-acp', dshSessionId: 'assistant-dsh', hidden: true, running: false, closed: false },
        { sessionId: 'acp-dual', dshSessionId: 'dsh-dual', running: false, closed: false, cwd: '/Work/App', title: 'Dual' },
      ],
      listAcpPendingAsks: () => [
        { requestId: 'r-dsh', dshSessionId: 'dsh-dual', label: 'Ask 1' },
        { requestId: 'r-acp', sessionId: 'acp-dual', label: 'Ask 2' },
      ],
      listLiveNativeSessions: () => [
        { id: 'assistant-dsh', header: { id: 'assistant-dsh', createdAt: 10 } },
        { id: 'posix-lower', header: { id: 'posix-lower', createdAt: 20, cwd: '/work/app' } },
        { id: 'posix-root', header: { id: 'posix-root', createdAt: 30, cwd: '/' } },
      ],
      getWorkspaceRegistry: () => ({
        list: () => [
          { id: 'ws-upper', path: '/Work/App', title: 'Upper', sessionIds: [] },
          { id: 'ws-empty', path: '', title: 'Empty', sessionIds: [] },
        ],
      }),
      now: () => clock,
    })

    agg.noteNativeApprovalAsked('posix-lower', 'ap-x', 'bash')
    agg.noteNativeTurnEnd('posix-lower', 'aborted', 'stopped')
    // Duplicate/stale terminal check with no pending asks after clearing:
    let snap = await agg.buildSnapshot()
    expect(snap.items.some(i => i.sessionId === 'assistant-dsh')).toBe(false)
    expect(snap.items.find(i => i.sessionId === 'dsh-dual')?.pendingRequestIds).toEqual(['r-dsh', 'r-acp'])
    expect(snap.items.find(i => i.sessionId === 'dsh-dual')?.workspaceId).toBe('ws-upper')
    expect(snap.items.find(i => i.sessionId === 'posix-lower')?.workspaceId).toBeUndefined()
    expect(snap.items.find(i => i.sessionId === 'posix-root')?.workspaceId).toBeUndefined()
    // noteNativeTurnEnd cleared the paired pending approval so it shows aborted, not stuck on attention.
    expect(snap.items.find(i => i.sessionId === 'posix-lower')?.status).toBe('aborted')

    // With asks cleared on acp-dual, the newer acp-dual terminal record wins over dsh-dual.
    const aggNoAsk = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [
        { sessionId: 'acp-dual', dshSessionId: 'dsh-dual', running: false, closed: false, cwd: '/Work/App', title: 'Dual' },
      ],
      now: () => clock,
    })
    snap = await aggNoAsk.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'dsh-dual')?.status).toBe('failed')
    expect(snap.items.find(i => i.sessionId === 'dsh-dual')?.statusDetail).toBe('newer')
  })

  it('resolves 0.4.0 environment main directories alongside legacy ws.path without losing bySession on a broken entry', async () => {
    const environments = {
      dirs: { 'env-main': 'M:/work/main/' } as Record<string, string>,
      mainDirectory(id: string): string {
        if (!(id in this.dirs)) throw new Error(`unknown environment ${id}`)
        return this.dirs[id]!
      },
    }
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'unconfigured' }),
      listAcpSessions: () => [
        { sessionId: 'acp-1', dshSessionId: 'dsh-acp-1', cwd: 'M:\\work\\main', running: false, closed: false, title: 'ACP Main' },
      ],
      listLiveNativeSessions: () => [
        { id: 'native-owned', header: { id: 'native-owned', cwd: 'M:/elsewhere' } },
        { id: 'native-broken-env', header: { id: 'native-broken-env' } },
        { id: 'native-legacy', header: { id: 'native-legacy', cwd: 'M:/work/legacy' } },
      ],
      getWorkspaceRegistry: () => ({
        archivedSessionIds: [],
        environments,
        list: () => [
          { id: 'ws-main', defaultEnvironmentId: 'env-main', title: 'Main WS', sessionIds: ['native-owned'] },
          { id: 'ws-broken', defaultEnvironmentId: 'env-missing', title: 'Broken WS', sessionIds: ['native-broken-env'] },
          { id: 'ws-legacy', path: 'M:/work/legacy', title: 'Legacy WS', sessionIds: [] },
        ],
      }),
      now: () => clock,
    })

    const snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'dsh-acp-1')).toMatchObject({
      workspaceId: 'ws-main',
      workspaceTitle: 'Main WS',
    })
    expect(snap.items.find(i => i.sessionId === 'native-owned')).toMatchObject({
      workspaceId: 'ws-main',
      workspaceTitle: 'Main WS',
    })
    expect(snap.items.find(i => i.sessionId === 'native-broken-env')).toMatchObject({
      workspaceId: 'ws-broken',
      workspaceTitle: 'Broken WS',
    })
    expect(snap.items.find(i => i.sessionId === 'native-legacy')).toMatchObject({
      workspaceId: 'ws-legacy',
      workspaceTitle: 'Legacy WS',
    })
  })

  it('degrades cleanly when optional host services are absent or throw', async () => {
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'unconfigured' }),
      listAcpSessions: () => [],
      getSessionQuery: () => ({
        listSessions: async () => { throw new Error('query down') },
        readTitleSnapshots: async () => { throw new Error('title down') },
      }),
      getWorkspaceRegistry: () => { throw new Error('registry down') },
    })

    const snap = await agg.buildSnapshot()
    expect(snap.items).toEqual([])
    expect(snap.badge.tone).toBe('none')
    expect(snap.binding.state).toBe('unconfigured')
  })

  it('counts badge running and unread terminal states only for assistant-tracked task runs', async () => {
    store.recordTerminal({ sessionId: 'chat-done', source: 'acp', status: 'finished', updatedAt: 900 })
    store.recordTerminal({ sessionId: 'task-done', source: 'acp', status: 'finished', updatedAt: 950 })

    let taskStatus: 'running' | 'finished' = 'finished'
    let taskFinishedAt = 960
    let taskAcpRunning = false
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      getAssistantTasks: () => [
        { sessionId: 'task-done', status: taskStatus, finishedAt: taskFinishedAt, updatedAt: taskFinishedAt },
      ],
      listAcpSessions: () => [
        { sessionId: 'acp-chat', dshSessionId: 'chat-done', running: false, closed: false, title: 'Chat' },
        { sessionId: 'acp-task', dshSessionId: 'task-done', running: taskAcpRunning, closed: false, title: 'Task' },
      ],
      now: () => clock,
    })

    let snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'chat-done')?.unread).toBe(true)
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 1,
      running: 0,
      tone: 'finished',
      count: 1,
    })

    store.dismiss('task-done', 950)
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'chat-done')?.unread).toBe(true)
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // A later manual follow-up turn in the already-settled task session does not re-trigger the badge.
    taskAcpRunning = true
    snap = await agg.buildSnapshot()
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })
    taskAcpRunning = false
    clock = 2000
    agg.noteAcpTurnEnd('task-done', 'failed', 'manual follow-up failed')
    snap = await agg.buildSnapshot()
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // While a task is actively running, its session contributes to the running dot.
    taskStatus = 'running'
    taskFinishedAt = 2100
    taskAcpRunning = true
    snap = await agg.buildSnapshot()
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 1,
      tone: 'running',
      count: 0,
    })
  })

  it('counts attention only for assistant-tracked task sessions and drops manual follow-up asks', async () => {
    let taskStatus: 'running' | 'finished' = 'running'
    let taskFinishedAt: number | undefined
    let taskAcpRunning = true
    let pendingAsks: { requestId: string; dshSessionId: string; label: string }[] = [
      { requestId: 'ask-task', dshSessionId: 'task-chat', label: 'Confirm task step' },
      { requestId: 'ask-plain', dshSessionId: 'plain-chat', label: 'Confirm plain step' },
    ]
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      getAssistantTasks: () => [
        {
          sessionId: 'task-chat',
          status: taskStatus,
          updatedAt: 1100,
          ...(taskFinishedAt === undefined ? {} : { finishedAt: taskFinishedAt }),
        },
      ],
      listAcpSessions: () => [
        { sessionId: 'acp-task', dshSessionId: 'task-chat', running: taskAcpRunning, closed: false, title: 'Task' },
        { sessionId: 'acp-plain', dshSessionId: 'plain-chat', running: true, closed: false, title: 'Plain' },
      ],
      listAcpPendingAsks: () => pendingAsks,
      now: () => clock,
    })

    let snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'task-chat')).toMatchObject({
      status: 'attention',
      assistantTracked: true,
      pendingRequestIds: ['ask-task'],
    })
    expect(snap.items.find(i => i.sessionId === 'plain-chat')).toMatchObject({ status: 'attention' })
    expect(snap.items.find(i => i.sessionId === 'plain-chat')?.assistantTracked).toBeUndefined()
    expect(snap.badge).toEqual({
      attention: 1,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'attention',
      count: 1,
    })

    // The dispatched task settles; a later manual follow-up ask in the same
    // chat (still acp.running) must not bring the assistant badge back.
    taskStatus = 'finished'
    taskFinishedAt = 1200
    clock = 1200
    agg.noteAcpTurnEnd('task-chat', 'finished', 'task done')
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'task-chat')?.assistantTracked).toBeUndefined()
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // A settled task that is not running cannot own a pending ask: a late ask
    // on such a session stays informational and must not light the badge.
    taskAcpRunning = false
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'task-chat')?.status).toBe('attention')
    expect(snap.items.find(i => i.sessionId === 'task-chat')?.assistantTracked).toBeUndefined()
    expect(snap.badge).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // Once that ask clears, the settled task's matched terminal is tracked again
    // so its unread finished result can still notify.
    pendingAsks = pendingAsks.filter(ask => ask.dshSessionId !== 'task-chat')
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'task-chat')).toMatchObject({
      status: 'finished',
      unread: true,
      assistantTracked: true,
    })
    expect(snap.badge).toMatchObject({
      attention: 0,
      finishedUnread: 1,
      tone: 'finished',
      count: 1,
    })
  })

  it('tracks native assistant task sessions only while the task owns the run', async () => {
    let taskStatus: 'running' | 'finished' = 'running'
    let taskFinishedAt: number | undefined
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      getAssistantTasks: () => [{
        sessionId: 'native-task',
        status: taskStatus,
        updatedAt: 1100,
        ...(taskFinishedAt === undefined ? {} : { finishedAt: taskFinishedAt }),
      }],
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [
        { id: 'native-task', header: { id: 'native-task', createdAt: 100 } },
        { id: 'native-plain', header: { id: 'native-plain', createdAt: 200 } },
      ],
      now: () => clock,
    })
    agg.noteNativeApprovalAsked('native-task', 'ap-task', 'write_file')
    agg.noteNativeApprovalAsked('native-plain', 'ap-plain', 'bash')
    let snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'native-task')).toMatchObject({
      status: 'attention',
      assistantTracked: true,
    })
    expect(snap.items.find(i => i.sessionId === 'native-plain')?.assistantTracked).toBeUndefined()
    expect(snap.badge).toMatchObject({ attention: 1, tone: 'attention', count: 1 })

    taskStatus = 'finished'
    taskFinishedAt = 1200
    clock = 1200
    agg.noteNativeTurnEnd('native-task', 'finished', 'done')
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'native-task')).toMatchObject({
      status: 'finished',
      assistantTracked: true,
    })
    expect(snap.badge).toMatchObject({ finishedUnread: 1, tone: 'finished', count: 1 })

    // A late native approval on the settled, non-running task cannot belong to
    // it; it stays in the all-sessions list but must not light the badge again.
    agg.noteNativeApprovalAsked('native-task', 'ap-late', 'write_file')
    snap = await agg.buildSnapshot()
    expect(snap.items.find(i => i.sessionId === 'native-task')?.status).toBe('attention')
    expect(snap.items.find(i => i.sessionId === 'native-task')?.assistantTracked).toBeUndefined()
    expect(snap.badge).toMatchObject({ attention: 0, tone: 'none', count: 0 })
  })

  it('negatively caches untitled native sessions, loads DSH titles for ACP chats, and marks ACP-only rows non-openable', async () => {
    const readTitleSnapshots = vi.fn(async (ids: readonly string[]) =>
      ids.map(id =>
        id === 'dsh-acp-untitled'
          ? { sessionId: id, status: 'fulfilled', value: { session: { id }, title: { title: 'Host Title' } } }
          : { sessionId: id, status: 'fulfilled', value: { session: { id } } },
      ),
    )
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [
        { sessionId: 'acp-chat', dshSessionId: 'dsh-acp-untitled', running: false, closed: false },
        { sessionId: 'rpc-only', running: false, closed: false, title: 'RPC Session' },
      ],
      listLiveNativeSessions: () => [{ id: 'native-untitled', header: { id: 'native-untitled', createdAt: 50 } }],
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })

    const s1 = await agg.buildSnapshot()
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
    expect(s1.items.find(i => i.sessionId === 'dsh-acp-untitled')).toMatchObject({ title: 'Host Title', openable: true })
    expect(s1.items.find(i => i.sessionId === 'rpc-only')).toMatchObject({ openable: false })
    expect(s1.items.find(i => i.sessionId === 'native-untitled')).toMatchObject({ openable: true })

    // Repeating within TTL hits both positive and negative title caches.
    await agg.buildSnapshot()
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
  })

  it('batches cold title snapshot reads serially and isolates batch errors', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `native-${String(i)}`)
    let inFlight = 0
    let maxInFlight = 0
    const batchSizes: number[] = []
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      batchSizes.push(batch.length)
      await Promise.resolve()
      try {
        if (batchSizes.length === 2) throw new Error('batch 2 failed')
        return batch.map(id => ({
          sessionId: id,
          status: 'fulfilled',
          value: { session: { id }, title: { title: `Title ${id}` } },
        }))
      } finally {
        inFlight--
      }
    })
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => ids.map((id, i) => ({ id, header: { id, createdAt: i + 1 } })),
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })

    const snap = await agg.buildSnapshot()
    expect(batchSizes).toEqual([50, 50, 20])
    expect(maxInFlight).toBe(1)
    expect(snap.items.find(i => i.sessionId === 'native-0')?.title).toBe('Title native-0')
    expect(snap.items.find(i => i.sessionId === 'native-50')?.title).toBe('native-50')
    expect(snap.items.find(i => i.sessionId === 'native-119')?.title).toBe('Title native-119')

    // Failed batch entries are negatively cached within TTL.
    await agg.buildSnapshot()
    expect(readTitleSnapshots).toHaveBeenCalledTimes(3)
  })

  it('coalesces concurrent cold title loads across snapshots and announces new titles', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => {
      await gate
      return batch.map(id => ({
        sessionId: id,
        status: 'fulfilled',
        value: { session: { id }, title: { title: `Title ${id}` } },
      }))
    })
    const onTitlesLoaded = vi.fn()
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [{ id: 'native-1', header: { id: 'native-1', createdAt: 1 } }],
      getSessionQuery: () => ({ readTitleSnapshots }),
      onTitlesLoaded,
      now: () => clock,
    })

    const first = await agg.buildSnapshot()
    const second = await agg.buildSnapshot()
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
    expect(first.items[0]?.title).toBe('native-1')
    expect(second.items[0]?.title).toBe('native-1')
    release()
    await agg.waitForTitles(1000)
    expect(onTitlesLoaded).toHaveBeenCalledTimes(1)
    const third = await agg.buildSnapshot()
    expect(third.items[0]?.title).toBe('Title native-1')
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
  })

  it('keeps a title delivered by session/title while a cold read is in flight', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => {
      await gate
      return batch.map(id => (
        id === 'native-2'
          ? { sessionId: id, status: 'rejected', reason: new Error('read failed') }
          : { sessionId: id, status: 'fulfilled', value: { session: { id }, title: { title: `Stale ${id}` } } }
      ))
    })
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [
        { id: 'native-1', header: { id: 'native-1', createdAt: 1 } },
        { id: 'native-2', header: { id: 'native-2', createdAt: 2 } },
      ],
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })

    await agg.buildSnapshot()
    agg.noteNativeTitle('native-1', 'Fresh title one')
    agg.noteNativeTitle('native-2', 'Fresh title two')
    release()
    await agg.waitForTitles(1000)
    const snap = await agg.buildSnapshot()
    expect(snap.items.find(item => item.sessionId === 'native-1')?.title).toBe('Fresh title one')
    expect(snap.items.find(item => item.sessionId === 'native-2')?.title).toBe('Fresh title two')
  })

  it('retries a failed cold title batch after the short failure window', async () => {
    let fail = true
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => {
      if (fail) throw new Error('transient')
      return batch.map(id => ({
        sessionId: id,
        status: 'fulfilled',
        value: { session: { id }, title: { title: `Title ${id}` } },
      }))
    })
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [{ id: 'native-1', header: { id: 'native-1', createdAt: 1 } }],
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })

    await agg.buildSnapshot()
    await agg.waitForTitles(1000)
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
    // Within the failure TTL the id is not re-read on every snapshot.
    await agg.buildSnapshot()
    await agg.waitForTitles(1000)
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
    fail = false
    clock += 61_000
    await agg.buildSnapshot()
    await agg.waitForTitles(1000)
    expect(readTitleSnapshots).toHaveBeenCalledTimes(2)
    const snap = await agg.buildSnapshot()
    expect(snap.items[0]?.title).toBe('Title native-1')
  })

  it('stops background title loading after dispose', async () => {
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => batch.map(id => ({
      sessionId: id,
      status: 'fulfilled',
      value: { session: { id }, title: { title: `Title ${id}` } },
    })))
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [{ id: 'native-1', header: { id: 'native-1', createdAt: 1 } }],
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })
    agg.dispose()
    await agg.buildSnapshot()
    await agg.waitForTitles(1000)
    expect(readTitleSnapshots).not.toHaveBeenCalled()
  })

  it('times out waitForTitles while a cold read is pending and still applies titles later', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => {
      await gate
      return batch.map(id => ({
        sessionId: id,
        status: 'fulfilled',
        value: { session: { id }, title: { title: `Title ${id}` } },
      }))
    })
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [{ id: 'native-1', header: { id: 'native-1', createdAt: 1 } }],
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })

    await agg.buildSnapshot()
    const outcome = await Promise.race([
      agg.waitForTitles(20).then(() => 'timed-out'),
      new Promise<string>(resolve => { setTimeout(() => { resolve('still-waiting') }, 200) }),
    ])
    expect(outcome).toBe('timed-out')
    release()
    await agg.waitForTitles(1000)
    const snap = await agg.buildSnapshot()
    expect(snap.items[0]?.title).toBe('Title native-1')
  })

  it('waits for the background pump when buildSnapshot gets a waitForTitlesMs budget', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const readTitleSnapshots = vi.fn(async (batch: readonly string[]) => {
      await gate
      return batch.map(id => ({
        sessionId: id,
        status: 'fulfilled',
        value: { session: { id }, title: { title: `Title ${id}` } },
      }))
    })
    const agg = new AssistantAggregator({
      stateStore: store,
      getBindingView: () => ({ state: 'ready', agentId: 'a1' }),
      listAcpSessions: () => [],
      listLiveNativeSessions: () => [{ id: 'native-1', header: { id: 'native-1', createdAt: 1 } }],
      getSessionQuery: () => ({ readTitleSnapshots }),
      now: () => clock,
    })

    const pending = agg.buildSnapshot({ waitForTitlesMs: 1000 })
    setTimeout(release, 10)
    const snap = await pending
    expect(snap.items[0]?.title).toBe('Title native-1')
  })
})
