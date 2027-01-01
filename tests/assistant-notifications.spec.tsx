// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantNavTrailing, AssistantPanel } from '../src/client/assistant-panel.tsx'
import { makeFakeStore } from './assistant-ui-harness.ts'

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('Personal assistant notifications', () => {
  it('renders non-interactive trailing badge variants for wide and collapsed sidebar', () => {
    const { acp } = makeFakeStore({}, {
      badge: { attention: 2, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'attention', count: 2 },
    })
    const { container, rerender } = render(<AssistantNavTrailing acp={acp} wide={true} active={false} />)
    expect(container.textContent).toBe('2')
    expect(container.querySelector('button, a, input')).toBeNull()

    rerender(<AssistantNavTrailing acp={acp} wide={false} active={false} />)
    expect(container.textContent).toBe('')
    expect(container.querySelector('.ntr-asst-nav-dot.is-attention')).not.toBeNull()

    const emptyStore = makeFakeStore({}, {
      badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
    })
    rerender(<AssistantNavTrailing acp={emptyStore.acp} wide={true} active={false} />)
    expect(container.firstChild).toBeNull()
  })

  it('opens on conversation-first view without manual dispatch form, relays approvals inline, and sends prompts', async () => {
    const onOpenSession = vi.fn()
    const { acp, mocks } = makeFakeStore(
      {
        permissions: [
          {
            requestId: 'req-task',
            sessionId: 'acp-task-1',
            dshSessionId: 'dsh-task-1',
            toolName: 'write_file',
            options: [{ optionId: 'allow-task', name: '允许任务操作', kind: 'allow_once' }],
            timeoutMode: 'wait',
          },
        ],
      },
      {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' },
      binding: { state: 'ready', agentId: 'a1' },
      assistantPermissions: [
        {
          requestId: 'req-self',
          sessionId: 'asst-1',
          toolCall: {},
          toolName: 'run_cmd',
          options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }],
          timeoutMode: 'wait',
        },
      ],
      tasks: [
        {
          id: 't-1',
          sessionId: 'dsh-task-1',
          title: 'Fix retry loop',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'fix retry',
          status: 'running',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      items: [
        {
          sessionId: 'dsh-task-1',
          source: 'acp',
          kind: 'chat',
          title: 'Assistant task chat',
          status: 'attention',
          statusDetail: 'write_file',
          updatedAt: Date.now() - 10_000,
          unread: true,
          canDecideInline: true,
          pendingRequestIds: ['req-task'],
          assistantTracked: true,
          openable: true,
          archived: false,
        },
      ],
      },
    )

    render(<AssistantPanel acp={acp} onOpenSession={onOpenSession} />)

    expect(screen.queryByText('尚未配置可用的 ACP 智能体')).toBeNull()
    expect(screen.queryByText('派发新任务')).toBeNull()
    expect(screen.queryByRole('dialog', { name: '动态' })).toBeNull()

    // Inline task receipt card is visible for reassurance with a quiet jump action.
    expect(screen.getByText('Fix retry loop')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '查看会话' }))
    expect(onOpenSession).toHaveBeenCalledWith('dsh-task-1')

    // The assistant-tracked task's ask is relayed inline with a jump back to that chat;
    // asks from ordinary project sessions never appear here.
    expect(screen.getByText('「Assistant task chat」需要你确认一次')).toBeTruthy()
    fireEvent.click(screen.getByText('跳转原会话'))
    expect(onOpenSession).toHaveBeenLastCalledWith('dsh-task-1')

    await act(async () => {
      fireEvent.click(screen.getByText('允许任务操作'))
    })
    expect(mocks.respondPermission).toHaveBeenCalledWith('req-task', 'allow-task')

    await act(async () => {
      fireEvent.click(screen.getByText('允许'))
    })
    expect(mocks.respondPermission).toHaveBeenCalledWith('req-self', 'allow')

    // Submitting a prompt calls sendPrompt and clears draft on success.
    const input = screen.getByPlaceholderText('直接吩咐我做事，Shift+Enter 换行') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '帮我汇总状态' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
    })
    expect(mocks.assistant.sendPrompt).toHaveBeenCalledWith('帮我汇总状态')
    expect(input.value).toBe('')
  })

  it('does not count or relay approval asks from ordinary project sessions', () => {
    const { acp } = makeFakeStore(
      {
        permissions: [
          {
            requestId: 'req-plain',
            sessionId: 'acp-plain',
            dshSessionId: 'dsh-plain',
            toolName: 'write_file',
            options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }],
            timeoutMode: 'wait',
          },
        ],
        elicitations: [
          {
            requestId: 'elicit-plain',
            sessionId: 'acp-plain',
            dshSessionId: 'dsh-plain',
            message: 'Pick a branch',
            title: 'Branch',
            fields: [],
          },
        ],
      },
      {
        items: [
          {
            sessionId: 'dsh-plain',
            source: 'acp',
            kind: 'chat',
            title: 'Plain project chat',
            status: 'attention',
            statusDetail: 'write_file',
            updatedAt: 2000,
            unread: true,
            canDecideInline: true,
            pendingRequestIds: ['req-plain'],
            openable: true,
            archived: false,
          },
          {
            sessionId: 'native-plain',
            source: 'native',
            kind: 'native',
            title: 'Native project chat',
            status: 'attention',
            statusDetail: 'bash',
            updatedAt: 2001,
            unread: true,
            canDecideInline: false,
            openable: true,
            archived: false,
          },
        ],
      },
    )
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    expect(screen.queryByText(/待确认/)).toBeNull()
    expect(screen.queryByText('「Plain project chat」需要你确认一次')).toBeNull()
    expect(screen.queryByText('Pick a branch')).toBeNull()
    expect(screen.queryByRole('button', { name: '允许' })).toBeNull()
    expect(screen.getByRole('button', { name: '动态' })).toBeTruthy()
  })

  it('does not relay a manual ask while the cached snapshot still marks a settled task as tracked', () => {
    const { acp } = makeFakeStore(
      {
        permissions: [
          {
            requestId: 'req-manual',
            sessionId: 'acp-task-1',
            dshSessionId: 'dsh-task-1',
            toolName: 'write_file',
            options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }],
            timeoutMode: 'wait',
          },
        ],
      },
      {
        tasks: [
          {
            id: 't-done',
            sessionId: 'dsh-task-1',
            title: 'Settled task',
            workspaceId: 'ws-1',
            workspaceTitle: 'Main Repo',
            cwd: '/repo/main',
            agentId: 'a1',
            task: 'done',
            status: 'finished',
            createdAt: 1000,
            updatedAt: 2000,
            finishedAt: 2000,
          },
        ],
        items: [
          {
            sessionId: 'dsh-task-1',
            source: 'acp',
            kind: 'chat',
            title: 'Settled task chat',
            status: 'finished',
            updatedAt: 2000,
            unread: false,
            canDecideInline: false,
            assistantTracked: true,
            openable: true,
            archived: false,
          },
        ],
      },
    )
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    expect(screen.queryByText(/待确认/)).toBeNull()
    expect(screen.queryByText('「Settled task chat」需要你确认一次')).toBeNull()
    expect(screen.queryByRole('button', { name: '允许' })).toBeNull()
  })

  it('marks settled assistant task results read automatically when the assistant surface is viewed', async () => {
    const { acp, mocks } = makeFakeStore({}, {
      badge: { attention: 0, failedUnread: 0, finishedUnread: 1, running: 0, tone: 'finished', count: 1 },
      items: [
        {
          sessionId: 'dsh-task-done',
          source: 'acp',
          kind: 'chat',
          title: 'Settled task chat',
          status: 'finished',
          updatedAt: 4321,
          unread: true,
          canDecideInline: false,
          assistantTracked: true,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'ordinary-unread',
          source: 'acp',
          kind: 'chat',
          title: 'Ordinary chat',
          status: 'finished',
          updatedAt: 5000,
          unread: true,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    await vi.waitFor(() => {
      expect(mocks.assistant.clearResults).toHaveBeenCalledWith([
        { sessionId: 'dsh-task-done', cursorAt: 4321 },
      ])
    })
    expect(mocks.assistant.clearResults).toHaveBeenCalledTimes(1)
  })

  it('relays a tracked native assistant task ask read-only with a jump link', () => {
    const onOpenSession = vi.fn()
    const { acp } = makeFakeStore({}, {
      items: [
        {
          sessionId: 'native-task',
          source: 'native',
          kind: 'native',
          title: 'Native task chat',
          status: 'attention',
          statusDetail: 'write_file',
          updatedAt: 2000,
          unread: true,
          canDecideInline: false,
          assistantTracked: true,
          openable: true,
          archived: false,
        },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={onOpenSession} />)
    expect(screen.getByText('等待原生审批')).toBeTruthy()
    expect(screen.getByText('1 待确认')).toBeTruthy()
    fireEvent.click(screen.getByText('跳转原会话'))
    expect(onOpenSession).toHaveBeenCalledWith('native-task')
  })
})
