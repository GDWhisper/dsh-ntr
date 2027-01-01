// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantOverlay } from '../src/client/assistant-overlay.tsx'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import type { AcpStore, UiState } from '../src/client/store.ts'
import { createInitialUiState } from '../src/client/store/state.ts'
import type { AssistantSnapshot } from '../src/protocol/assistant.ts'

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

function makeOverlayStore(supported: boolean | undefined, snapshotOverrides: Partial<AssistantSnapshot> = {}) {
  const snapshot: AssistantSnapshot = {
    settings: { sidebarPanelEnabled: true, floatingOrbEnabled: true, defaultDispatchWorkspaceId: 'ws-1' },
    binding: { state: 'ready', agentId: 'pi' },
    items: [],
    messages: [],
    badge: { attention: 1, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'attention', count: 1 },
    generatedAt: 100,
    workspaces: [{ id: 'ws-1', title: 'Repo One', path: '/repo/1' }],
    tasks: [
      {
        id: 't-1',
        sessionId: 'dsh-task-1',
        title: 'Build feature',
        workspaceId: 'ws-1',
        workspaceTitle: 'Repo One',
        cwd: '/repo/1',
        agentId: 'pi',
        task: 'build feature',
        status: 'running',
        createdAt: 100,
        updatedAt: 100,
      },
    ],
    ...snapshotOverrides,
  }
  const ui: UiState = {
    ...createInitialUiState(),
    assistantSupported: supported,
    assistant: supported === true ? snapshot : undefined,
    agents: [{ id: 'pi', title: 'Pi', command: 'pi', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] }],
  }
  const acp = {
    label: (zh: string) => zh,
    subscribe: () => () => {},
    getSnapshot: () => ui,
    respondPermission: vi.fn(async () => {}),
    respondElicitation: vi.fn(async () => {}),
    assistant: {
      refresh: vi.fn(async () => {}),
      sendPrompt: vi.fn(async () => ({ ok: true as const })),
      cancel: vi.fn(async () => {}),
      dismiss: vi.fn(async () => {}),
      clearResults: vi.fn(async () => {}),
    },
  }
  return { acp: acp as unknown as AcpStore, mocks: acp }
}

describe('AssistantOverlay', () => {
  it('stays unmounted when unsupported or disabled', () => {
    const unsupported = makeOverlayStore(false)
    const { container, rerender } = render(
      <AssistantOverlay acp={unsupported.acp} onOpenSession={() => {}} onExpandPanel={() => {}} />,
    )
    expect(container.firstChild).toBeNull()

    const disabled = makeOverlayStore(true, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
    })
    rerender(<AssistantOverlay acp={disabled.acp} onOpenSession={() => {}} onExpandPanel={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('opens a chat-first popover without manual dispatch form, supports inline activity view, and closes on Escape', async () => {
    const onOpenSession = vi.fn()
    const onExpandPanel = vi.fn()
    const { acp, mocks } = makeOverlayStore(true)
    render(<AssistantOverlay acp={acp} onOpenSession={onOpenSession} onExpandPanel={onExpandPanel} />)

    const root = document.querySelector('.ntr-asst-overlay-root') as HTMLElement
    expect(root.style.pointerEvents).toBe('none')
    const orb = screen.getByLabelText('NTR 助理浮球（1 项待处理）')
    expect(orb.textContent).toContain('1')

    await act(async () => {
      fireEvent.click(orb)
    })
    expect(screen.getByLabelText('NTR 助理快捷对话窗')).toBeTruthy()
    expect(screen.queryByText('派发新任务')).toBeNull()
    expect(screen.getByText('Build feature')).toBeTruthy()

    // Chat composer sends directly to the assistant.
    const input = screen.getByPlaceholderText('跟助理说一声…') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '帮我查一下进度' } })
    // Escape inside editable field must NOT close the popover.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.getByLabelText('NTR 助理快捷对话窗')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
    })
    expect(mocks.assistant.sendPrompt).toHaveBeenCalledWith('帮我查一下进度')
    expect(input.value).toBe('')

    // Clicking the quiet bottom activity indicator switches to the read-only activity view.
    fireEvent.click(screen.getByText('1 个任务后台运行中'))
    expect(screen.getByRole('group', { name: '显示范围' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /助理任务/ }))
    fireEvent.click(screen.getByText('Build feature'))
    expect(onOpenSession).toHaveBeenCalledWith('dsh-task-1')
    expect(screen.queryByLabelText('NTR 助理快捷对话窗')).toBeNull()

    // Reopen and close via Escape (restores focus to orb).
    await act(async () => {
      fireEvent.click(orb)
    })
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    expect(screen.queryByLabelText('NTR 助理快捷对话窗')).toBeNull()
    expect(document.activeElement).toBe(orb)

    // Reopen and expand full panel.
    await act(async () => {
      fireEvent.click(orb)
    })
    fireEvent.click(screen.getAllByRole('button', { name: '展开完整面板' })[0]!)
    expect(onExpandPanel).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('NTR 助理快捷对话窗')).toBeNull()
  })

  it('drags without toggling popover, persists clamped position, and hides when full AssistantPanel mounts', async () => {
    const { acp } = makeOverlayStore(true)
    const { unmount } = render(
      <AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />,
    )

    const orb = screen.getByLabelText('NTR 助理浮球（1 项待处理）')
    await act(async () => {
      fireEvent.pointerDown(orb, { button: 0, clientX: 200, clientY: 200, pointerId: 1 })
      fireEvent.pointerMove(orb, { clientX: 100, clientY: 80, pointerId: 1 })
      fireEvent.pointerUp(orb, { clientX: 100, clientY: 80, pointerId: 1 })
      fireEvent.click(orb, { detail: 1 })
    })
    expect(screen.queryByLabelText('NTR 助理快捷对话窗')).toBeNull()
    const saved = window.localStorage.getItem('dsh-ntr:assistant-orb-pos')
    expect(saved).not.toBeNull()
    unmount()

    render(
      <>
        <AssistantPanel acp={acp} onOpenSession={() => {}} />
        <AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />
      </>,
    )
    expect(screen.queryByLabelText(/NTR 助理浮球/)).toBeNull()
  })

  it('clamps popover horizontally on 390px viewports, stays reachable when idle, and surfaces binding errors', async () => {
    const origWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    window.localStorage.setItem('dsh-ntr:assistant-orb-pos', JSON.stringify({ left: 180, top: 600 }))
    try {
      const { acp } = makeOverlayStore(true, {
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: true, channel: 'acp' },
        binding: { state: 'unconfigured' },
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
        tasks: [],
      })
      render(<AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />)

      const orb = screen.getByLabelText('NTR 助理浮球')
      await act(async () => {
        fireEvent.click(orb)
      })
      const drawer = screen.getByLabelText('NTR 助理快捷对话窗') as HTMLElement
      const left = Number.parseFloat(drawer.style.left)
      const width = Number.parseFloat(drawer.style.width)
      expect(left).toBeGreaterThanOrEqual(12)
      expect(left + width).toBeLessThanOrEqual(378)

      // Surfaces unconfigured status banner inside quick chat popover.
      expect(screen.getByText('尚未配置可用的 ACP 智能体')).toBeTruthy()
      // Idle state still keeps the activity drawer button reachable.
      fireEvent.click(screen.getByRole('button', { name: '动态' }))
      expect(screen.getByRole('button', { name: /助理任务/ })).toBeTruthy()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
    }
  })

  it('allows keyboard activation even if a previous drag did not emit a synthesized click', async () => {
    const { acp } = makeOverlayStore(true)
    render(<AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />)

    const orb = screen.getByLabelText('NTR 助理浮球（1 项待处理）')
    await act(async () => {
      fireEvent.pointerDown(orb, { button: 0, clientX: 200, clientY: 200, pointerId: 1 })
      fireEvent.pointerMove(orb, { clientX: 150, clientY: 160, pointerId: 1 })
      fireEvent.pointerUp(orb, { clientX: 150, clientY: 160, pointerId: 1 })
      // Keyboard Enter/Space emits click with detail === 0.
      fireEvent.click(orb, { detail: 0 })
    })
    expect(screen.getByLabelText('NTR 助理快捷对话窗')).toBeTruthy()
  })

  it('applies custom assistant name to orb and quick chat popover', async () => {
    const { acp } = makeOverlayStore(true, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: true, customName: '小智' },
    })
    render(<AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />)

    const orb = screen.getByLabelText('小智浮球（1 项待处理）')
    await act(async () => {
      fireEvent.click(orb)
    })
    expect(screen.getByLabelText('小智快捷对话窗')).toBeTruthy()
    expect(screen.getByText('小智')).toBeTruthy()
  })

  it('renders minimal monochrome logo on orb and popover when logoStyle is minimal', async () => {
    const { acp } = makeOverlayStore(true, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: true, logoStyle: 'minimal' },
    })
    render(<AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />)

    const orb = screen.getByLabelText('NTR 助理浮球（1 项待处理）')
    expect(orb.querySelector('svg.ntr-asst-logo-minimal')).not.toBeNull()
    expect(orb.querySelector('svg.dwa-brand-mark')).toBeNull()
    await act(async () => {
      fireEvent.click(orb)
    })
    const drawer = screen.getByLabelText('NTR 助理快捷对话窗')
    expect(drawer.querySelector('.ntr-asst-avatar svg.ntr-asst-logo-minimal')).not.toBeNull()
    expect(drawer.querySelector('svg.dwa-brand-mark')).toBeNull()
  })

  it('marks overlay root and orb hidden when document.hidden is true so running dots pause', async () => {
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    let hiddenValue = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenValue })
    try {
      const { acp } = makeOverlayStore(true, {
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 1, tone: 'running', count: 0 },
      })
      const { container } = render(<AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />)
      expect(container.querySelector('.ntr-asst-overlay-root.is-hidden')).toBeNull()
      expect(container.querySelector('.ntr-asst-orb.is-hidden')).toBeNull()

      await act(async () => {
        hiddenValue = true
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(container.querySelector('.ntr-asst-overlay-root.is-hidden')).not.toBeNull()
      expect(container.querySelector('.ntr-asst-orb.is-hidden')).not.toBeNull()
    } finally {
      if (originalHidden !== undefined) Object.defineProperty(document, 'hidden', originalHidden)
      else delete (document as unknown as { hidden?: boolean }).hidden
    }
  })
})
