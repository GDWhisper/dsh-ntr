import { describe, expect, it, vi } from 'vitest'
import {
  ASSISTANT_ACTIVITY_EVENTS_MAX,
  appendAssistantActivityEvent,
  assistantTaskNoticeState,
  buildAssistantMemoryStatus,
  normalizeAssistantActivityEvent,
  normalizeAssistantActivityEvents,
  sortAssistantTasks,
  type AssistantActivityEvent,
} from '../src/protocol/assistant-activity.ts'
import {
  AssistantActivityRecorder,
  assistantMemoryStatusFromMeta,
} from '../src/bridge/assistant-activity.ts'
import { AssistantTaskNoticeQueue } from '../src/bridge/assistant-task-notice-queue.ts'
import type { AssistantTaskView } from '../src/protocol/assistant.ts'
import type { AssistantStateStore } from '../src/bridge/assistant-store.ts'

function makeTask(overrides: Partial<AssistantTaskView> = {}): AssistantTaskView {
  return {
    id: 't1',
    sessionId: 's1',
    title: 'Build',
    workspaceId: 'ws',
    workspaceTitle: 'Repo',
    cwd: '/repo',
    agentId: 'a1',
    task: 'do the thing',
    status: 'running',
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  }
}

describe('assistant activity contract', () => {
  it('normalizes and bounds persisted activity events', () => {
    expect(normalizeAssistantActivityEvent(null)).toBeUndefined()
    expect(normalizeAssistantActivityEvent({ id: 'e1', kind: 'nope', at: 1 })).toBeUndefined()
    expect(normalizeAssistantActivityEvent({ id: '', kind: 'summary-updated', at: 1 })).toBeUndefined()
    expect(normalizeAssistantActivityEvent({ id: 'e1', kind: 'summary-updated', at: -1 })).toBeUndefined()
    expect(normalizeAssistantActivityEvent({ id: 'e1', kind: 'summary-updated', at: 9e15 })).toBeUndefined()

    const long = 'x'.repeat(400)
    const parsed = normalizeAssistantActivityEvent({
      id: ' e1 ',
      kind: 'task-settled',
      at: 10,
      title: long,
      detail: long,
      status: 'finished',
      turns: 3.9,
      scope: 'project',
      extra: 'drop',
    })
    expect(parsed).toMatchObject({
      id: 'e1',
      kind: 'task-settled',
      at: 10,
      status: 'finished',
      turns: 3,
      scope: 'project',
    })
    expect(parsed?.title?.length).toBeLessThanOrEqual(200)
    expect(parsed?.detail?.length).toBeLessThanOrEqual(240)
    expect(parsed?.title?.endsWith('…')).toBe(true)
    expect(parsed).not.toHaveProperty('extra')

    expect(normalizeAssistantActivityEvent({
      id: 'e2',
      kind: 'memory-updated',
      at: 5,
      status: 'bogus',
      turns: -1,
      scope: 'other',
    })).toEqual({ id: 'e2', kind: 'memory-updated', at: 5 })
  })

  it('appends newest-first with id dedupe and a bounded log', () => {
    let events: AssistantActivityEvent[] = []
    events = appendAssistantActivityEvent(events, { id: 'a', kind: 'task-dispatched', at: 10, title: 'A' })
    events = appendAssistantActivityEvent(events, { kind: 'summary-updated', at: 20, turns: 2 })
    expect(events.map(event => event.kind)).toEqual(['summary-updated', 'task-dispatched'])
    expect(events[0]?.id).toMatch(/^evt-summary-updated-20-/)

    // A duplicate id replaces the existing row instead of duplicating it.
    events = appendAssistantActivityEvent(events, { id: 'a', kind: 'task-settled', at: 30, status: 'finished' })
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ id: 'a', kind: 'task-settled', at: 30, status: 'finished' })

    let bounded: AssistantActivityEvent[] = []
    for (let i = 0; i < ASSISTANT_ACTIVITY_EVENTS_MAX + 5; i++) {
      bounded = appendAssistantActivityEvent(bounded, { id: `e${String(i)}`, kind: 'memory-updated', at: i, scope: 'global' })
    }
    expect(bounded).toHaveLength(ASSISTANT_ACTIVITY_EVENTS_MAX)
    expect(bounded[0]?.id).toBe(`e${String(ASSISTANT_ACTIVITY_EVENTS_MAX + 4)}`)
    expect(bounded.some(event => event.id === 'e0')).toBe(false)

    // Invalid input leaves the log unchanged.
    expect(appendAssistantActivityEvent(events, { id: 'x', kind: 'bogus' as never, at: 1 })).toEqual(events)

    // Fallback ids stay unique for same-millisecond events of the same kind.
    let sameMs: AssistantActivityEvent[] = []
    sameMs = appendAssistantActivityEvent(sameMs, { kind: 'memory-updated', at: 5, scope: 'global' })
    sameMs = appendAssistantActivityEvent(sameMs, { kind: 'memory-updated', at: 5, scope: 'global' })
    expect(sameMs).toHaveLength(2)
    expect(new Set(sameMs.map(event => event.id)).size).toBe(2)
  })

  it('normalizes persisted logs with dedupe, newest-first ordering, and cap', () => {
    const events = normalizeAssistantActivityEvents([
      { id: 'a', kind: 'task-dispatched', at: 5 },
      { id: 'a', kind: 'task-dispatched', at: 9 },
      { id: 'b', kind: 'summary-updated', at: 20, turns: 1 },
      { id: 'c', kind: 'bad-kind', at: 30 },
      'nope',
    ], 10)
    expect(events.map(event => event.id)).toEqual(['b', 'a'])
    expect(events[0]?.at).toBe(20)
    expect(normalizeAssistantActivityEvents('not-an-array')).toEqual([])
  })

  it('sorts tasks running-first then by recency', () => {
    const tasks = [
      makeTask({ id: 'done-old', status: 'finished', updatedAt: 100 }),
      makeTask({ id: 'run-old', status: 'running', updatedAt: 50 }),
      makeTask({ id: 'done-new', status: 'failed', updatedAt: 300 }),
      makeTask({ id: 'run-new', status: 'running', updatedAt: 80 }),
    ]
    expect(sortAssistantTasks(tasks).map(task => task.id)).toEqual([
      'run-new',
      'run-old',
      'done-new',
      'done-old',
    ])
  })

  it('derives task notice state from assistant conversation messages', () => {
    const task = makeTask({ status: 'finished', finishedAt: 500, updatedAt: 500, title: 'Build' })
    expect(assistantTaskNoticeState(task, [])).toBe('none')
    expect(assistantTaskNoticeState(makeTask({ status: 'running' }), [])).toBe('none')

    const notice = {
      id: 'n1',
      role: 'assistant' as const,
      kind: 'notice' as const,
      text: '项目任务「Build」（Repo）已完成',
      createdAt: 500,
      status: 'done' as const,
    }
    expect(assistantTaskNoticeState(task, [notice])).toBe('notified')
    expect(assistantTaskNoticeState(task, [
      { id: 'u1', role: 'user', text: 'hi', createdAt: 100 },
      { id: 'a0', role: 'assistant', text: 'earlier reply', createdAt: 200 },
    ])).toBe('none')
    expect(assistantTaskNoticeState(task, [
      notice,
      { id: 'a1', role: 'assistant', text: 'Task done', createdAt: 600 },
    ])).toBe('replied')
    // A notice for a different task does not match by title.
    expect(assistantTaskNoticeState(task, [
      { ...notice, text: '项目任务「Other」（Repo）已完成' },
    ])).toBe('none')
    // Same title in a different workspace does not match either.
    expect(assistantTaskNoticeState(task, [
      { ...notice, text: '项目任务「Build」（Other Repo）已完成' },
    ])).toBe('none')
    // A notice recorded long after the task settled is not attributed to it.
    expect(assistantTaskNoticeState(task, [
      { ...notice, createdAt: 500 + 120_000 },
    ])).toBe('none')
  })

  it('projects memory metadata into the snapshot status view', () => {
    const titles = new Map([['ws-b', 'Beta']])
    expect(buildAssistantMemoryStatus({
      projects: [
        { workspaceId: 'ws-a', updatedAt: 10 },
        { workspaceId: 'ws-b', updatedAt: 30 },
      ],
    }, true, titles)).toEqual({
      enabled: true,
      projects: [
        { workspaceId: 'ws-b', workspaceTitle: 'Beta', updatedAt: 30 },
        { workspaceId: 'ws-a', updatedAt: 10 },
      ],
    })
    expect(buildAssistantMemoryStatus({ globalUpdatedAt: 5, projects: [] }, false)).toEqual({
      enabled: false,
      globalUpdatedAt: 5,
    })
    expect(assistantMemoryStatusFromMeta(
      { globalUpdatedAt: 7, projects: { k: { workspaceId: 'ws-a', updatedAt: 9 } } },
      true,
      titles,
    )).toEqual({
      enabled: true,
      globalUpdatedAt: 7,
      projects: [{ workspaceId: 'ws-a', updatedAt: 9 }],
    })
  })
})

describe('AssistantActivityRecorder', () => {
  it('records task, summary, memory, and attention events with bounded details', () => {
    const appended: unknown[] = []
    const store = {
      appendActivityEvent: vi.fn((input: unknown) => {
        appended.push(input)
        return undefined
      }),
    } as unknown as AssistantStateStore
    const recorder = new AssistantActivityRecorder({ stateStore: store, now: () => 1000 })
    recorder.task('dispatched', makeTask({ task: 'x'.repeat(500) }))
    recorder.task('followup', makeTask())
    recorder.task('settled', makeTask({ status: 'failed', summary: 'boom', finishedAt: 1000 }))
    recorder.taskAttention(makeTask(), 'bash', 'ask-r1')
    recorder.taskAttention(makeTask(), undefined)
    recorder.taskNotice(makeTask(), 'notice text')
    recorder.summaryUpdated(7)
    recorder.memoryUpdated('project', 'Repo')
    recorder.memoryUpdatedFromMeta({
      globalUpdatedAt: 10,
      projects: {
        a: { workspaceId: 'ws-a', updatedAt: 20 },
        b: { workspaceId: 'ws-b', updatedAt: 5 },
      },
    }, id => `title:${id}`)

    expect(appended).toMatchObject([
      { kind: 'task-dispatched', at: 1000, taskId: 't1', detail: expect.stringMatching(/…$/) },
      { kind: 'task-followup', at: 1000, taskId: 't1' },
      { kind: 'task-settled', status: 'failed', detail: 'boom' },
      { kind: 'task-attention', id: 'ask-r1', detail: 'bash' },
      { kind: 'task-attention' },
      { kind: 'task-notice', detail: 'notice text' },
      { kind: 'summary-updated', turns: 7 },
      { kind: 'memory-updated', scope: 'project', title: 'Repo' },
      { kind: 'memory-updated', scope: 'project', title: 'title:ws-a' },
    ])
  })

  it('swallows state-store failures', () => {
    const store = {
      appendActivityEvent: vi.fn(() => { throw new Error('disk full') }),
    } as unknown as AssistantStateStore
    const recorder = new AssistantActivityRecorder({ stateStore: store })
    expect(() => { recorder.summaryUpdated(1) }).not.toThrow()
  })

  it('records summary updates only after the rolling summary timestamp advances past its baseline', () => {
    const appended: unknown[] = []
    const store = {
      appendActivityEvent: vi.fn((input: unknown) => {
        appended.push(input)
        return undefined
      }),
    } as unknown as AssistantStateStore
    const recorder = new AssistantActivityRecorder({ stateStore: store, now: () => 5000 })
    recorder.observeContextStatus({ rollingSummaryUpdatedAt: 1000, rollingSummaryTurns: 2 })
    expect(appended).toHaveLength(0)
    recorder.observeContextStatus({ rollingSummaryUpdatedAt: 1000, rollingSummaryTurns: 2 })
    expect(appended).toHaveLength(0)
    recorder.observeContextStatus({ rollingSummaryUpdatedAt: 3000, rollingSummaryTurns: 5 })
    expect(appended).toEqual([{ kind: 'summary-updated', at: 3000, turns: 5 }])
    recorder.observeContextStatus({ rollingSummaryUpdatedAt: 2000, rollingSummaryTurns: 4 })
    expect(appended).toHaveLength(1)
    recorder.observeContextStatus({ rollingSummaryTurns: 6 })
    expect(appended).toHaveLength(1)
  })
})

describe('AssistantTaskNoticeQueue', () => {
  it('counts queued and in-flight task notices until delivery settles', async () => {
    let resolveDeliver!: (value: { ok: boolean }) => void
    const deliver = vi.fn(() => new Promise<{ ok: boolean }>(resolve => { resolveDeliver = resolve }))
    const queue = new AssistantTaskNoticeQueue({
      isNative: () => false,
      isBusy: () => false,
      deliver,
    })
    queue.enqueue('one')
    queue.enqueue('two')
    await Promise.resolve()
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(queue.pendingCount()).toBe(2)
    resolveDeliver({ ok: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(queue.pendingCount()).toBe(0)
  })
})
