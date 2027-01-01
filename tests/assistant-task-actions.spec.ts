import { describe, expect, it, vi } from 'vitest'
import { createAssistantTaskActions, type AssistantTaskActionDeps } from '../src/bridge/assistant-task-actions.ts'
import type { AssistantTaskView } from '../src/protocol/assistant.ts'
import type { AssistantTaskTracker } from '../src/bridge/assistant-tasks.ts'

function makeTask(overrides: Partial<AssistantTaskView> = {}): AssistantTaskView {
  return {
    id: 't1',
    sessionId: 'dsh-task-1',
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

function makeActions(input: {
  task?: AssistantTaskView
  followUp?: AssistantTaskTracker['followUp']
  sessions?: readonly { sessionId: string; dshSessionId?: string; running: boolean }[]
  cancelSession?: (sessionId: string) => Promise<void>
  getAgentCancel?: (sessionId: string) => ((cause: { kind: string }) => void) | undefined
} = {}) {
  const followUp = input.followUp ?? vi.fn(async () => ({ ok: true as const, task: input.task ?? makeTask() }))
  const cancelSession = input.cancelSession ?? vi.fn(async () => {})
  const tracker = {
    findBySessionId: vi.fn(() => input.task),
    followUp,
  } as unknown as Pick<AssistantTaskTracker, 'findBySessionId' | 'followUp'>
  const deps: AssistantTaskActionDeps = {
    taskTracker: tracker,
    listSessions: () => input.sessions ?? [],
    cancelSession,
    ...(input.getAgentCancel === undefined ? {} : { getAgentCancel: input.getAgentCancel }),
  }
  return { actions: createAssistantTaskActions(deps), tracker, followUp, cancelSession }
}

describe('assistant task actions', () => {
  it('follows up on a tracked task and forwards channel/agent/mode to the tracker', async () => {
    const task = makeTask({ channel: 'acp', agentId: 'a1' })
    const { actions, followUp } = makeActions({ task })
    const result = await actions.followUpTask({ sessionId: 'dsh-task-1', message: ' add tests ', mode: 'steer' })
    expect(result).toEqual({ ok: true, task })
    expect(followUp).toHaveBeenCalledWith({
      sessionId: 'dsh-task-1',
      message: ' add tests ',
      mode: 'steer',
      channel: 'acp',
      agentId: 'a1',
    })
  })

  it('rejects follow-up for unknown sessions and propagates tracker failures', async () => {
    const missing = makeActions({ task: undefined })
    expect(await missing.actions.followUpTask({ sessionId: 'other', message: 'hi' })).toMatchObject({
      ok: false,
      error: 'not_a_task',
    })
    expect(missing.followUp).not.toHaveBeenCalled()

    const failing = makeActions({
      task: makeTask(),
      followUp: vi.fn(async () => ({ ok: false as const, error: 'capacity_exceeded' as const, message: 'full' })),
    })
    expect(await failing.actions.followUpTask({ sessionId: 'dsh-task-1', message: 'hi' })).toEqual({
      ok: false,
      error: 'capacity_exceeded',
      message: 'full',
    })
  })

  it('stops a running ACP task session through the bridge cancel path', async () => {
    const { actions, cancelSession } = makeActions({
      task: makeTask(),
      sessions: [{ sessionId: 'acp-1', dshSessionId: 'dsh-task-1', running: true }],
    })
    expect(await actions.stopTask('dsh-task-1')).toEqual({ ok: true })
    expect(cancelSession).toHaveBeenCalledWith('acp-1')
  })

  it('refuses to stop settled tasks, idle sessions, unknown sessions, and unsupported hosts', async () => {
    expect(await makeActions({ task: makeTask({ status: 'finished' }) }).actions.stopTask('dsh-task-1')).toMatchObject({
      ok: false,
      error: 'not_running',
    })
    expect(await makeActions({ task: undefined }).actions.stopTask('other')).toMatchObject({
      ok: false,
      error: 'not_a_task',
    })
    const idle = makeActions({
      task: makeTask(),
      sessions: [{ sessionId: 'acp-1', dshSessionId: 'dsh-task-1', running: false }],
    })
    expect(await idle.actions.stopTask('dsh-task-1')).toMatchObject({ ok: false, error: 'not_running' })
    expect(idle.cancelSession).not.toHaveBeenCalled()
    expect(await makeActions({ task: makeTask() }).actions.stopTask('dsh-task-1')).toMatchObject({
      ok: false,
      error: 'unsupported',
    })
  })

  it('stops a native task session through the host agent cancel seam', async () => {
    const cancel = vi.fn()
    const { actions } = makeActions({
      task: makeTask({ channel: 'native' }),
      getAgentCancel: () => cancel,
    })
    expect(await actions.stopTask('dsh-task-1')).toEqual({ ok: true })
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' })
  })
})
