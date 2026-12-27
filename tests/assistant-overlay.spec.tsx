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
      dispatchTask: vi.fn(async () => ({ ok: true as const, task: snapshot.tasks![0] })),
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

  it('keeps outer root pointer-events:none, opens drawer on click, dispatches tasks, and closes on Escape', async () => {
    const onOpenSession = vi.fn()
    const onExpandPanel = vi.fn()
    const { acp, mocks } = makeOverlayStore(true)
    render(<AssistantOverlay acp={acp} onOpenSession={onOpenSession} onExpandPanel={onExpandPanel} />)

    const root = document.querySelector('.ntr-asst-overlay-root') as HTMLElement
    expect(root.style.pointerEvents).toBe('none')
    const orb = screen.getByLabelText('个人助理浮球（1 项待处理）')
    expect(orb.textContent).toContain('1')

    await act(async () => {
      fireEvent.click(orb)
    })
    expect(screen.getByLabelText('个人助理快捷抽屉')).toBeTruthy()
    expect(screen.getByText('Build feature')).toBeTruthy()

    // Direct task dispatch inside the drawer calls assistant.dispatchTask.
    fireEvent.click(screen.getByText('派发新任务'))
    const textarea = screen.getByLabelText('任务内容')
    fireEvent.change(textarea, { target: { value: 'Add unit tests' } })
    // Escape inside editable field must NOT close the drawer.
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(screen.getByLabelText('个人助理快捷抽屉')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '派发任务' }))
    })
    expect(mocks.assistant.dispatchTask).toHaveBeenCalledWith({
      task: 'Add unit tests',
      workspaceId: 'ws-1',
    })

    // Clicking task jumps to the real conversation and closes the drawer.
    fireEvent.click(screen.getByText('Build feature'))
    expect(onOpenSession).toHaveBeenCalledWith('dsh-task-1')
    expect(screen.queryByLabelText('个人助理快捷抽屉')).toBeNull()

    // Reopen via keyboard-equivalent click and close via Escape (restores focus to orb).
    await act(async () => {
      fireEvent.click(orb)
    })
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    expect(screen.queryByLabelText('个人助理快捷抽屉')).toBeNull()
    expect(document.activeElement).toBe(orb)

    // Reopen and expand full panel.
    await act(async () => {
      fireEvent.click(orb)
    })
    fireEvent.click(screen.getByText('展开完整面板'))
    expect(onExpandPanel).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('个人助理快捷抽屉')).toBeNull()
  })

  it('drags without toggling drawer, persists clamped position, and hides when full AssistantPanel mounts', async () => {
    const { acp } = makeOverlayStore(true)
    const { unmount } = render(
      <>
        <AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />
      </>,
    )

    const orb = screen.getByLabelText('个人助理浮球（1 项待处理）')
    await act(async () => {
      fireEvent.pointerDown(orb, { button: 0, clientX: 200, clientY: 200, pointerId: 1 })
      fireEvent.pointerMove(orb, { clientX: 100, clientY: 80, pointerId: 1 })
      fireEvent.pointerUp(orb, { clientX: 100, clientY: 80, pointerId: 1 })
      fireEvent.click(orb)
    })
    expect(screen.queryByLabelText('个人助理快捷抽屉')).toBeNull()
    const saved = window.localStorage.getItem('dsh-ntr:assistant-orb-pos')
    expect(saved).not.toBeNull()
    unmount()

    render(
      <>
        <AssistantPanel acp={acp} onOpenSession={() => {}} />
        <AssistantOverlay acp={acp} onOpenSession={() => {}} onExpandPanel={() => {}} />
      </>,
    )
    expect(screen.queryByLabelText(/个人助理浮球/)).toBeNull()
  })
})
