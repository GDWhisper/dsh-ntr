// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantNavTrailing, AssistantPanel } from '../src/client/assistant-panel.tsx'
import { AssistantSettingsTab } from '../src/client/assistant-settings-tab.tsx'
import { type AcpStore, type UiState } from '../src/client/store.ts'
import { createInitialUiState } from '../src/client/store/state.ts'
import type { AssistantSnapshot } from '../src/protocol/assistant.ts'

afterEach(() => {
  cleanup()
})

function makeFakeStore(uiOverrides: Partial<UiState>, assistantOverrides?: Partial<AssistantSnapshot>) {
  const snapshot: AssistantSnapshot = {
    settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
    binding: { state: 'ready', agentId: 'a1', cwd: '/tmp/assistant' },
    items: [],
    badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
    generatedAt: 1000,
    messages: [],
    assistantPermissions: [],
    workspaces: [{ id: 'ws-1', title: 'Main Repo', path: '/repo/main' }],
    ...assistantOverrides,
  }
  const ui: UiState = {
    ...createInitialUiState(),
    assistant: snapshot,
    ...uiOverrides,
  }
  const listeners = new Set<() => void>()
  const acp = {
    label: (zh: string) => zh,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    getSnapshot: () => ui,
    respondPermission: vi.fn(async () => {}),
    respondElicitation: vi.fn(async () => {}),
    assistant: {
      refresh: vi.fn(async () => {}),
      sendPrompt: vi.fn(async () => ({ ok: true as const })),
      cancel: vi.fn(async () => {}),
      reset: vi.fn(async () => true),
      dismiss: vi.fn(async () => {}),
      clearResults: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => true),
    },
  }
  return { acp: acp as unknown as AcpStore, ui, mocks: acp }
}

describe('Personal assistant UI', () => {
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

  it('keeps inbox usable when unconfigured, renders native approvals read-only, and answers assistant asks inline', async () => {
    const onOpenSession = vi.fn()
    const { acp, mocks } = makeFakeStore({}, {
      binding: { state: 'unconfigured' },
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
      items: [
        {
          sessionId: 'native-1',
          source: 'native',
          kind: 'native',
          title: 'Native Task',
          status: 'attention',
          statusDetail: 'write_file',
          updatedAt: Date.now() - 10_000,
          unread: true,
          canDecideInline: false,
          archived: false,
        },
      ],
    })

    render(<AssistantPanel acp={acp} onOpenSession={onOpenSession} />)

    expect(screen.getByText('尚未配置可用的 ACP 智能体，但会话聚合与审批收件箱仍可正常使用')).toBeTruthy()
    expect(screen.getByText('等待原生审批')).toBeTruthy()

    const jumpButtons = screen.getAllByText('跳转原会话')
    fireEvent.click(jumpButtons[0])
    expect(onOpenSession).toHaveBeenCalledWith('native-1')

    await act(async () => {
      fireEvent.click(screen.getByText('允许'))
    })
    expect(mocks.respondPermission).toHaveBeenCalledWith('req-self', 'allow')

    // Submitting a prompt calls sendPrompt and clears draft on success.
    const input = screen.getByPlaceholderText('输入指令或提问，Enter 发送，Shift+Enter 换行') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '帮我汇总状态' } })
    await act(async () => {
      fireEvent.click(screen.getByText('发送'))
    })
    expect(mocks.assistant.sendPrompt).toHaveBeenCalledWith('帮我汇总状态')
    expect(input.value).toBe('')
  })

  it('persists assistant settings toggles and workspace selection', async () => {
    const { acp, ui, mocks } = makeFakeStore({
      agents: [{ id: 'a1', title: 'Agent One', command: 'a1', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] }],
    })
    render(<AssistantSettingsTab acp={acp} ui={ui} />)

    await act(async () => {
      fireEvent.change(screen.getByLabelText('默认派活工作区'), { target: { value: 'ws-1' } })
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ defaultDispatchWorkspaceId: 'ws-1' })

    const offButtons = screen.getAllByText('关闭')
    await act(async () => {
      fireEvent.click(offButtons[0])
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ sidebarPanelEnabled: false })
  })

  it('hides jump buttons for non-openable ACP rows and labels untitled native rows cleanly', () => {
    const onOpenSession = vi.fn()
    const { acp } = makeFakeStore({}, {
      items: [
        {
          sessionId: 'rpc-1',
          source: 'acp',
          kind: 'chat',
          title: 'RPC Only',
          status: 'idle',
          updatedAt: 1000,
          unread: false,
          canDecideInline: false,
          openable: false,
          archived: false,
        },
        {
          sessionId: 'native-raw-id',
          source: 'native',
          kind: 'native',
          title: 'native-raw-id',
          status: 'idle',
          updatedAt: 1000,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={onOpenSession} />)
    expect(screen.getByText('RPC Only').tagName).toBe('SPAN')
    expect(screen.getByText('未命名会话')).toBeTruthy()
    expect(screen.getAllByText('打开')).toHaveLength(1)
  })

  it('syncs controlled fallback model draft across agent switches and renders stale option markers', async () => {
    const { acp, ui, mocks } = makeFakeStore(
      {
        agents: [
          { id: 'a1', title: 'A1', command: 'a1', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
          { id: 'a2', title: 'A2', command: 'a2', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
      },
      {
        settings: {
          sidebarPanelEnabled: true,
          floatingOrbEnabled: false,
          overrideAgentId: 'a1',
          overrideModel: 'foo',
          defaultDispatchWorkspaceId: 'gone-ws',
        },
      },
    )
    const { rerender } = render(<AssistantSettingsTab acp={acp} ui={ui} />)
    const input = screen.getByLabelText('模型覆盖') as HTMLInputElement
    expect(input.value).toBe('foo')
    expect(screen.getByText('gone-ws（不可用）')).toBeTruthy()

    // Switching agent clears the controlled input draft instead of leaking 'foo' onto a2.
    const nextUi: UiState = {
      ...ui,
      assistant: {
        ...ui.assistant!,
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, overrideAgentId: 'a2' },
      },
    }
    rerender(<AssistantSettingsTab acp={acp} ui={nextUi} />)
    const clearedInput = screen.getByLabelText('模型覆盖') as HTMLInputElement
    expect(clearedInput.value).toBe('')
    await act(async () => {
      fireEvent.change(clearedInput, { target: { value: 'bar' } })
      fireEvent.keyDown(clearedInput, { key: 'Enter' })
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ overrideModel: 'bar' })
  })
})
