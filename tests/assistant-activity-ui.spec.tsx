// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import type { AssistantActivityEvent } from '../src/protocol/assistant-activity.ts'
import type { AssistantContextStatusView } from '../src/protocol/assistant-context.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'

const NOW = Date.now()
const YESTERDAY = NOW - 86_400_000

beforeEach(() => {
  window.localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function scopeGroup(): HTMLElement {
  return screen.getByRole('group', { name: '显示范围' })
}

describe('Assistant activity sidebar', () => {
  it('shows the timeline by default with day groups, kind filters, search, and open actions', () => {
    const events: AssistantActivityEvent[] = [
      {
        id: 'e1',
        kind: 'task-settled',
        at: NOW - 10_000,
        taskId: 't1',
        sessionId: 'dsh-task-1',
        title: 'Build feature',
        workspaceTitle: 'Main Repo',
        agentId: 'a1',
        status: 'finished',
        detail: 'done well',
      },
      {
        id: 'e2',
        kind: 'task-dispatched',
        at: NOW - 20_000,
        taskId: 't1',
        sessionId: 'dsh-task-1',
        title: 'Build feature',
        workspaceTitle: 'Main Repo',
        agentId: 'a1',
        detail: 'do work',
      },
      { id: 'e3', kind: 'summary-updated', at: NOW - 30_000, turns: 6 },
      { id: 'e4', kind: 'memory-updated', at: NOW - 40_000, scope: 'global' },
      {
        id: 'e5',
        kind: 'task-notice',
        at: YESTERDAY,
        taskId: 't-old',
        sessionId: 'dsh-old',
        title: 'Old task',
        workspaceTitle: 'Other',
        agentId: 'a2',
        detail: 'notice text',
      },
    ]
    const onOpenSession = vi.fn()
    const { acp } = makeFakeStore({}, { activityEvents: events })
    render(<AssistantPanel acp={acp} onOpenSession={onOpenSession} />)

    fireEvent.click(screen.getByRole('button', { name: '动态' }))
    expect(within(scopeGroup()).getByRole('button', { name: /动态/ }).getAttribute('aria-pressed')).toBe('true')

    const timeline = screen.getByRole('region', { name: '动态时间线' })
    expect(within(timeline).getByText('最近动态')).toBeTruthy()
    expect(within(timeline).getByText('派出任务')).toBeTruthy()
    expect(within(timeline).getByText('已完成')).toBeTruthy()
    expect(within(timeline).getByText('已通知助理')).toBeTruthy()
    expect(within(timeline).getByText('自动摘要已更新')).toBeTruthy()
    expect(within(timeline).getByText('已摘要 6 轮')).toBeTruthy()
    expect(within(timeline).getByText('记忆已更新')).toBeTruthy()
    expect(within(timeline).getByText('全局记忆')).toBeTruthy()
    expect(within(timeline).getByText('今天')).toBeTruthy()
    expect(within(timeline).getByText('昨天')).toBeTruthy()

    // Kind filters narrow the timeline.
    const filters = within(timeline).getByRole('group', { name: '动态类型' })
    fireEvent.click(within(filters).getByRole('button', { name: '任务' }))
    expect(within(timeline).getByText('派出任务')).toBeTruthy()
    expect(within(timeline).queryByText('自动摘要已更新')).toBeNull()
    expect(within(timeline).queryByText('记忆已更新')).toBeNull()

    fireEvent.click(within(filters).getByRole('button', { name: '摘要' }))
    expect(within(timeline).getByText('自动摘要已更新')).toBeTruthy()
    expect(within(timeline).queryByText('派出任务')).toBeNull()

    fireEvent.click(within(filters).getByRole('button', { name: '记忆' }))
    expect(within(timeline).getByText('记忆已更新')).toBeTruthy()
    expect(within(timeline).queryByText('已摘要 6 轮')).toBeNull()

    // Search filters by title/detail across kinds.
    fireEvent.click(within(filters).getByRole('button', { name: '全部' }))
    const search = within(timeline).getByRole('searchbox', { name: '搜索动态' })
    fireEvent.change(search, { target: { value: 'old task' } })
    expect(within(timeline).getByText('Old task')).toBeTruthy()
    expect(within(timeline).queryAllByText('Build feature')).toHaveLength(0)

    fireEvent.change(search, { target: { value: 'no-such-activity' } })
    expect(within(timeline).getByText('没有匹配的动态')).toBeTruthy()

    // Opening an event's session hands off to the host and closes the drawer.
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(within(timeline).getAllByRole('button', { name: '打开' })[0]!)
    expect(onOpenSession).toHaveBeenCalledWith('dsh-task-1')
    expect(screen.queryByRole('dialog', { name: '动态' })).toBeNull()
  })

  it('shows an empty timeline message when no activity events exist', () => {
    const { acp } = makeFakeStore({}, { activityEvents: [] })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '动态' }))
    const timeline = screen.getByRole('region', { name: '动态时间线' })
    expect(within(timeline).getByText(/还没有动态/)).toBeTruthy()
  })

  it('shows live assistant state, pending notices, and context occupancy flags', () => {
    const contextStatus: AssistantContextStatusView = {
      channel: 'native',
      estimatedTokens: 40_000,
      contextWindow: 64_000,
      availableBudgetTokens: 56_000,
      compactionThresholdTokens: 50_000,
      hasRollingSummary: false,
      hasShadowSummary: false,
      compacting: true,
      lastTurnAt: NOW - 5_000,
      coldWakePending: true,
      coldWakePolicy: 'ask',
    }
    const { acp } = makeFakeStore({}, {
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          text: '',
          createdAt: NOW,
          status: 'streaming',
          activity: 'tool',
          activityLabel: 'Bash',
        },
      ],
      pendingNoticeCount: 2,
      memoryStatus: {
        enabled: true,
        globalUpdatedAt: NOW - 10_000,
        projects: [{ workspaceId: 'ws-1', workspaceTitle: 'Main Repo', updatedAt: NOW - 20_000 }],
      },
      contextStatus,
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '动态' }))

    const strip = screen.getByLabelText('助理当前状态')
    expect(within(strip).getByText('正在调用工具：Bash')).toBeTruthy()
    expect(within(strip).getByText('2 条通知待送达')).toBeTruthy()

    const context = screen.getByLabelText('上下文状态')
    expect(within(context).getByText('40k / 50k tokens')).toBeTruthy()
    expect(within(context).getByRole('progressbar', { name: '上下文占用' }).getAttribute('aria-valuenow')).toBe('80')
    expect(within(context).getByText('正在压缩…')).toBeTruthy()
    expect(within(context).getByText('冷唤醒待处理')).toBeTruthy()

    const memory = screen.getByRole('group', { name: '记忆状态' })
    expect(within(memory).getByText('全局 刚刚')).toBeTruthy()
    expect(within(memory).getByText('项目 Main Repo 刚刚')).toBeTruthy()
  })

  it('shows idle state with last activity time and hides the context meter when no threshold exists', () => {
    const { acp } = makeFakeStore({}, {
      messages: [],
      contextStatus: {
        channel: 'acp',
        estimatedTokens: 1_200,
        contextWindow: 0,
        availableBudgetTokens: 0,
        compactionThresholdTokens: 0,
        hasRollingSummary: false,
        hasShadowSummary: false,
        compacting: false,
        lastTurnAt: NOW - 5 * 60_000,
        coldWakePending: false,
        coldWakePolicy: 'ask',
      },
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '动态' }))
    const strip = screen.getByLabelText('助理当前状态')
    expect(within(strip).getByText('空闲 · 上次活动 5 分钟前')).toBeTruthy()
    expect(screen.queryByLabelText('上下文状态')).toBeNull()
  })

  it('sorts task cards, shows ask metadata and notice state, and wires stop/message/nudge actions', async () => {
    const runningTask = {
      id: 't-run',
      sessionId: 'dsh-run',
      title: 'Running task',
      workspaceId: 'ws-1',
      workspaceTitle: 'Main Repo',
      cwd: '/repo',
      agentId: 'a1',
      roleId: 'lead',
      channel: 'acp' as const,
      provider: 'p',
      model: 'm1',
      task: 'investigate the bug',
      status: 'running' as const,
      createdAt: NOW - 120_000,
      updatedAt: NOW - 1_000,
    }
    const doneTask = {
      id: 't-done',
      sessionId: 'dsh-done',
      title: 'Done task',
      workspaceId: 'ws-1',
      workspaceTitle: 'Main Repo',
      cwd: '/repo',
      agentId: 'a1',
      task: 'finish the report',
      status: 'finished' as const,
      createdAt: NOW - 600_000,
      updatedAt: NOW - 300_000,
      finishedAt: NOW - 300_000,
      summary: 'all green',
    }
    const { acp, mocks } = makeFakeStore({}, {
      tasks: [doneTask, runningTask],
      items: [
        {
          sessionId: 'dsh-done',
          source: 'acp',
          kind: 'chat',
          title: 'Done task',
          status: 'finished',
          updatedAt: NOW - 300_000,
          unread: true,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
      ],
      messages: [
        {
          id: 'n1',
          role: 'assistant',
          kind: 'notice',
          text: '项目任务「Done task」（Main Repo）已完成：all green',
          createdAt: NOW - 300_000,
          status: 'done',
        },
        { id: 'a-reply', role: 'assistant', text: '已收到结果', createdAt: NOW - 299_000, status: 'done' },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '1 个任务进行中' }))
    fireEvent.click(within(scopeGroup()).getByRole('button', { name: /助理任务/ }))

    const list = screen.getByRole('region', { name: '助理跟进中的任务' })
    const rowLinks = within(list).getAllByRole('button').filter(button => button.classList.contains('ntr-asst-row-link'))
    expect(rowLinks.map(button => button.textContent)).toEqual(['Running task', 'Done task'])

    const runningCard = rowLinks[0]!.closest('article') as HTMLElement
    expect(within(runningCard).getByText('investigate the bug')).toBeTruthy()
    expect(within(runningCard).getByText('lead')).toBeTruthy()
    expect(within(runningCard).getByText('ACP')).toBeTruthy()
    expect(within(runningCard).getByText('p/m1')).toBeTruthy()
    expect(within(runningCard).getByText(/已运行 2 分钟/)).toBeTruthy()
    expect(within(runningCard).getByRole('button', { name: '停止' })).toBeTruthy()
    expect(within(runningCard).getByRole('button', { name: '让助理跟进' }).hasAttribute('disabled')).toBe(true)

    const doneCard = rowLinks[1]!.closest('article') as HTMLElement
    expect(within(doneCard).getByText('all green')).toBeTruthy()
    expect(within(doneCard).getByText('助理已回复')).toBeTruthy()
    expect(within(doneCard).getByRole('img', { name: '有新结果' })).toBeTruthy()
    expect(within(doneCard).getByRole('button', { name: '已读' })).toBeTruthy()
    expect(within(doneCard).queryByRole('button', { name: '停止' })).toBeNull()

    // Stop sends the stop RPC for the running task.
    await act(async () => {
      fireEvent.click(within(runningCard).getByRole('button', { name: '停止' }))
      await Promise.resolve()
    })
    expect(mocks.assistant.stopTask).toHaveBeenCalledWith('dsh-run')

    // Message opens the inline composer and sends the follow-up.
    fireEvent.click(within(runningCard).getByRole('button', { name: '留言' }))
    const input = within(runningCard).getByLabelText('给任务「Running task」留言')
    fireEvent.change(input, { target: { value: 'please hurry' } })
    await act(async () => {
      fireEvent.click(within(runningCard).getByRole('button', { name: '发送留言' }))
      await Promise.resolve()
    })
    expect(mocks.assistant.followUpTask).toHaveBeenCalledWith('dsh-run', 'please hurry')

    // Nudge asks the assistant to follow up on a settled task.
    await act(async () => {
      fireEvent.click(within(doneCard).getByRole('button', { name: '让助理跟进' }))
      await Promise.resolve()
    })
    expect(mocks.assistant.sendPrompt).toHaveBeenCalledWith(expect.stringContaining('Done task'))

    // Action failures surface inline on the card.
    mocks.assistant.stopTask = vi.fn(async () => ({ ok: false as const, message: 'not running' }))
    await act(async () => {
      fireEvent.click(within(runningCard).getByRole('button', { name: '停止' }))
      await Promise.resolve()
    })
    expect(within(runningCard).getByRole('alert').textContent).toBe('not running')
  })

  it('groups delegated child sessions under their parent in the all-sessions list', () => {
    const { acp } = makeFakeStore({}, {
      items: [
        {
          sessionId: 'parent',
          source: 'acp',
          kind: 'chat',
          title: 'Parent chat',
          status: 'running',
          updatedAt: NOW - 1_000,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'child',
          source: 'acp',
          kind: 'delegated-child',
          parentSessionId: 'parent',
          title: 'Child chat',
          status: 'running',
          updatedAt: NOW - 500,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'orphan',
          source: 'acp',
          kind: 'delegated-child',
          parentSessionId: 'missing',
          title: 'Orphan child',
          status: 'finished',
          updatedAt: NOW - 200,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'grandchild',
          source: 'acp',
          kind: 'delegated-child',
          parentSessionId: 'child',
          title: 'Grandchild chat',
          status: 'running',
          updatedAt: NOW - 100,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'cycle-a',
          source: 'acp',
          kind: 'delegated-child',
          parentSessionId: 'cycle-b',
          title: 'Cycle A',
          status: 'finished',
          updatedAt: NOW - 50,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'cycle-b',
          source: 'acp',
          kind: 'delegated-child',
          parentSessionId: 'cycle-a',
          title: 'Cycle B',
          status: 'finished',
          updatedAt: NOW - 40,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '动态' }))
    fireEvent.click(within(scopeGroup()).getByRole('button', { name: /全部会话/ }))

    const section = screen.getByRole('region', { name: '全部会话' })
    const childList = within(section).getByLabelText('委派子会话')
    expect(within(childList).getByText('Child chat')).toBeTruthy()
    expect(within(childList).getAllByText('子任务').length).toBeGreaterThanOrEqual(2)
    expect(within(childList).getByText('Grandchild chat')).toBeTruthy()
    expect(within(childList).queryByText('Parent chat')).toBeNull()
    expect(within(section).getByText('Parent chat')).toBeTruthy()
    // Orphans whose parent is not visible stay top-level.
    expect(within(section).getByText('Orphan child')).toBeTruthy()
    // Parent cycles stay visible instead of nesting or vanishing.
    expect(within(section).getByText('Cycle A')).toBeTruthy()
    expect(within(section).getByText('Cycle B')).toBeTruthy()
  })
})
