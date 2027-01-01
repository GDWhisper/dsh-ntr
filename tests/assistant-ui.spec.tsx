// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantNavIcon, AssistantNavTrailing, AssistantPanel } from '../src/client/assistant-panel.tsx'
import { AssistantSettingsTab } from '../src/client/assistant-settings-tab.tsx'
import { type AcpStore, type UiState } from '../src/client/store.ts'
import { createInitialUiState } from '../src/client/store/state.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('Personal assistant UI', () => {

  it('defaults activity drawer to the activity timeline, lets user switch scopes, and closes on Escape', async () => {
    const onOpenSession = vi.fn()
    const { acp } = makeFakeStore({}, {
      tasks: [
        {
          id: 't-1',
          sessionId: 'dsh-task-1',
          title: 'Assistant Dispatched Task',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'do work',
          status: 'running',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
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

    const pill = screen.getByRole('button', { name: '1 个任务进行中' })
    fireEvent.click(pill)
    const drawer = screen.getByRole('dialog', { name: '动态' })
    expect(drawer).toBeTruthy()
    // Default scope is the activity timeline; switching to assistant tasks shows only dispatched tasks.
    expect(screen.getByRole('button', { name: '动态' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /助理任务/ }))
    expect(screen.getByRole('button', { name: /助理任务/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByText('Assistant Dispatched Task')).toHaveLength(2)
    expect(screen.queryByText('RPC Only')).toBeNull()

    // Focus moved inside the drawer close button and background chat layer is inert.
    const closeBtn = screen.getByRole('button', { name: '收起动态' })
    expect(document.activeElement).toBe(closeBtn)
    expect((document.querySelector('.ntr-asst-main-layer') as HTMLElement).inert).toBe(true)

    // Switch to all host sessions: non-openable ACP row stays non-interactive, untitled native row is labeled cleanly.
    fireEvent.click(screen.getByRole('button', { name: /全部会话/ }))
    expect(window.localStorage.getItem('dsh-ntr:assistant-drawer-scope')).toBe('all')
    expect(screen.getByText('RPC Only').tagName).toBe('SPAN')
    expect(screen.getByText('未命名会话')).toBeTruthy()

    // Escape closes the drawer and restores focus to the trigger pill.
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    expect(screen.queryByRole('dialog', { name: '动态' })).toBeNull()
    expect(document.activeElement).toBe(pill)

    // Clicking scrim also closes drawer and restores focus.
    fireEvent.click(pill)
    const scrim = document.querySelector('.ntr-asst-drawer-scrim') as HTMLElement
    fireEvent.click(scrim)
    expect(screen.queryByRole('dialog', { name: '动态' })).toBeNull()
    expect(document.activeElement).toBe(pill)
  })

  it('never duplicates pending approval cards when the activity drawer opens', () => {
    const { acp } = makeFakeStore({}, {
      assistantPermissions: [
        {
          requestId: 'req-once',
          sessionId: 'asst-1',
          toolCall: {},
          toolName: 'run_cmd',
          options: [{ optionId: 'allow', name: '允许一次', kind: 'allow_once' }],
          timeoutMode: 'wait',
        },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    expect(screen.getAllByRole('button', { name: '允许一次' })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '1 待确认' }))
    expect(screen.getByRole('dialog', { name: '动态' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '允许一次' })).toHaveLength(1)
  })

  it('preserves draft on starter chip click, shows prompt errors, and cancels when busy', async () => {
    const { acp, mocks } = makeFakeStore({})
    mocks.assistant.sendPrompt = vi.fn(async () => ({ ok: false as const, message: 'Agent offline' }))
    const { rerender } = render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

    const input = screen.getByPlaceholderText('直接吩咐我做事，Shift+Enter 换行') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '未发送草稿' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '帮我看看现在有哪些任务在跑' }))
    })
    expect(input.value).toBe('未发送草稿')
    expect(screen.getByRole('alert').textContent).toBe('Agent offline')

    // Shift+Enter and IME composition do not submit.
    mocks.assistant.sendPrompt.mockClear()
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(mocks.assistant.sendPrompt).not.toHaveBeenCalled()

    // While busy, Stop button calls cancel.
    const busyStore = makeFakeStore({ assistantBusy: true })
    rerender(<AssistantPanel acp={busyStore.acp} onOpenSession={() => {}} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '停止' }))
    })
    expect(busyStore.mocks.assistant.cancel).toHaveBeenCalledTimes(1)
  })

  it('persists assistant settings toggles and workspace selection', async () => {
    const { acp, ui, mocks } = makeFakeStore({
      agents: [{ id: 'a1', title: 'Agent One', command: 'a1', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] }],
    })
    render(<AssistantSettingsTab acp={acp} ui={ui} />)

    await act(async () => {
      fireEvent.change(screen.getByLabelText('通用 / 兜底工作区'), { target: { value: 'ws-1' } })
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({
      defaultDispatchWorkspaceId: 'ws-1',
      dispatchFallbackAskOnly: null,
    })

    await act(async () => {
      fireEvent.change(screen.getByLabelText('通用 / 兜底工作区'), { target: { value: '__ask__' } })
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({
      defaultDispatchWorkspaceId: null,
      dispatchFallbackAskOnly: true,
    })

    await act(async () => {
      fireEvent.change(screen.getByLabelText('通用 / 兜底工作区'), { target: { value: '' } })
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({
      defaultDispatchWorkspaceId: null,
      dispatchFallbackAskOnly: null,
    })

    const offButtons = screen.getAllByText('关闭')
    await act(async () => {
      fireEvent.click(offButtons[0])
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ sidebarPanelEnabled: false })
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
          channel: 'acp',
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

    const nextUi: UiState = {
      ...ui,
      assistant: {
        ...ui.assistant!,
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp', overrideAgentId: 'a2' },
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

  it('lets users dismiss unread assistant-task results directly inside the default tasks drawer tab without touching unrelated items', async () => {
    const { acp, mocks } = makeFakeStore({}, {
      badge: { attention: 0, failedUnread: 0, finishedUnread: 1, running: 0, tone: 'finished', count: 1 },
      tasks: [
        {
          id: 't-1',
          sessionId: 'dsh-task-1',
          title: 'Finished Task',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'run checks',
          status: 'finished',
          createdAt: 1000,
          updatedAt: 2500,
          finishedAt: 2500,
        },
        {
          id: 't-dup',
          sessionId: 'dsh-task-1',
          title: 'Finished Task Duplicate',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'run checks again',
          status: 'finished',
          createdAt: 1000,
          updatedAt: 2400,
          finishedAt: 2400,
        },
        {
          id: 't-run',
          sessionId: 'dsh-task-run',
          title: 'Running Task',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'still working',
          status: 'running',
          createdAt: 1000,
          updatedAt: 2600,
        },
        {
          id: 't-read',
          sessionId: 'dsh-task-read',
          title: 'Already Read Task',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'done earlier',
          status: 'finished',
          createdAt: 1000,
          updatedAt: 1500,
          finishedAt: 1500,
        },
        {
          id: 't-arch',
          sessionId: 'dsh-task-arch',
          title: 'Archived Task',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'archived work',
          status: 'finished',
          createdAt: 1000,
          updatedAt: 1600,
          finishedAt: 1600,
        },
        {
          id: 't-diverged',
          sessionId: 'dsh-task-diverged',
          title: 'Diverged Task',
          workspaceId: 'ws-1',
          workspaceTitle: 'Main Repo',
          cwd: '/repo/main',
          agentId: 'a1',
          task: 'original run succeeded',
          status: 'finished',
          createdAt: 1000,
          updatedAt: 1700,
          finishedAt: 1700,
        },
      ],
      items: [
        {
          sessionId: 'dsh-task-1',
          source: 'acp',
          kind: 'chat',
          title: 'Finished Task',
          status: 'finished',
          updatedAt: 2500,
          unread: true,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'dsh-task-run',
          source: 'acp',
          kind: 'chat',
          title: 'Running Task',
          status: 'running',
          updatedAt: 2600,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'dsh-task-read',
          source: 'acp',
          kind: 'chat',
          title: 'Already Read Task',
          status: 'finished',
          updatedAt: 1500,
          unread: false,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'dsh-task-arch',
          source: 'acp',
          kind: 'chat',
          title: 'Archived Task',
          status: 'finished',
          updatedAt: 1600,
          unread: true,
          canDecideInline: false,
          openable: true,
          archived: true,
        },
        {
          sessionId: 'dsh-task-diverged',
          source: 'acp',
          kind: 'chat',
          title: 'Diverged Task',
          status: 'failed',
          updatedAt: 2800,
          unread: true,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
        {
          sessionId: 'ordinary-chat',
          source: 'acp',
          kind: 'chat',
          title: 'Ordinary Chat',
          status: 'finished',
          updatedAt: 2900,
          unread: true,
          canDecideInline: false,
          openable: true,
          archived: false,
        },
      ],
    })

    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '1 个任务进行中' }))
    fireEvent.click(screen.getByRole('button', { name: /助理任务/ }))
    expect(screen.getByRole('button', { name: /助理任务/ }).getAttribute('aria-pressed')).toBe('true')

    // Only the matching unread non-archived task cards (`t-1` and `t-dup` on `dsh-task-1`) show 已读;
    // `全部已读` deduplicates by sessionId and excludes unrelated, running, read, archived, and diverged items.
    expect(screen.getAllByRole('button', { name: '已读' })).toHaveLength(2)
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '已读' })[0])
    })
    expect(mocks.assistant.dismiss).toHaveBeenCalledWith('dsh-task-1', 2500)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '全部已读' }))
    })
    expect(mocks.assistant.clearResults).toHaveBeenCalledWith([{ sessionId: 'dsh-task-1', cursorAt: 2500 }])
  })

  it('renders the fixed 3-color NTR brand mark in the sidebar launcher and replaces stale styles without clobbering newer reloads', async () => {
    const saved = Array.from(document.head.querySelectorAll('style[data-dsh-ntr-style="assistant"], style[data-dsh-ntr-style="assistant-overlay"]'))
    for (const node of saved) node.remove()
    try {
      const staleMain = document.createElement('style')
      staleMain.setAttribute('data-dsh-ntr-style', 'assistant')
      staleMain.textContent = '/* stale main css */'
      document.head.appendChild(staleMain)
      const staleOverlay = document.createElement('style')
      staleOverlay.setAttribute('data-dsh-ntr-style', 'assistant-overlay')
      staleOverlay.textContent = '/* stale overlay css */'
      document.head.appendChild(staleOverlay)

      vi.resetModules()
      const v1Style = await import('../src/client/assistant-style.ts')
      v1Style.ensureAssistantStyle()
      expect(document.head.querySelector('style[data-dsh-ntr-style="assistant"]')?.textContent).toContain('.ntr-asst-title')
      expect(document.head.querySelector('style[data-dsh-ntr-style="assistant-overlay"]')?.textContent).toContain('.ntr-asst-nav-icon > .dwa-brand-mark')

      // Simulate a newer reloaded bundle replacing the sheets; V1 must NOT roll them back.
      vi.resetModules()
      const v2Style = await import('../src/client/assistant-style.ts')
      v2Style.ensureAssistantStyle()
      const v2Main = document.head.querySelector('style[data-dsh-ntr-style="assistant"]')
      const v2Overlay = document.head.querySelector('style[data-dsh-ntr-style="assistant-overlay"]')
      expect(v2Main).not.toBeNull()
      expect(v2Overlay).not.toBeNull()
      v1Style.ensureAssistantStyle()
      expect(document.head.querySelector('style[data-dsh-ntr-style="assistant"]')).toBe(v2Main)
      expect(document.head.querySelector('style[data-dsh-ntr-style="assistant-overlay"]')).toBe(v2Overlay)
      expect(document.head.querySelectorAll('style[data-dsh-ntr-style="assistant"]').length).toBe(1)
      expect(document.head.querySelectorAll('style[data-dsh-ntr-style="assistant-overlay"]').length).toBe(1)

      const { container, rerender } = render(<AssistantNavIcon size={18} active={false} />)
      const wrapper = container.querySelector('.ntr-asst-nav-icon') as HTMLElement | null
      const svg = wrapper?.querySelector('svg.dwa-brand-mark') as SVGElement | null
      expect(wrapper).not.toBeNull()
      expect(wrapper?.getAttribute('aria-hidden')).toBe('true')
      expect(wrapper?.style.width).toBe('18px')
      expect(wrapper?.style.height).toBe('18px')
      expect(svg).not.toBeNull()
      expect(svg?.getAttribute('width')).toBe('18')
      expect(svg?.getAttribute('height')).toBe('18')
      expect(svg?.style.width).toBe('18px')
      expect(svg?.style.height).toBe('18px')

      rerender(<AssistantNavIcon size={undefined as unknown as number} active={true} />)
      const defaultWrapper = container.querySelector('.ntr-asst-nav-icon') as HTMLElement | null
      const defaultSvg = defaultWrapper?.querySelector('svg.dwa-brand-mark') as SVGElement | null
      expect(defaultWrapper?.style.width).toBe('16px')
      expect(defaultWrapper?.style.height).toBe('16px')
      expect(defaultSvg?.getAttribute('width')).toBe('16')
      expect(defaultSvg?.getAttribute('height')).toBe('16')
      expect(defaultSvg?.style.width).toBe('16px')
      expect(defaultSvg?.style.height).toBe('16px')
    } finally {
      for (const node of document.head.querySelectorAll('style[data-dsh-ntr-style="assistant"], style[data-dsh-ntr-style="assistant-overlay"]')) {
        node.remove()
      }
      for (const node of saved) document.head.appendChild(node)
    }
  })

  it('shows default NTR 助理 title and supports custom display name in panel and settings', async () => {
    const defaultStore = makeFakeStore({})
    const { unmount } = render(<AssistantPanel acp={defaultStore.acp} onOpenSession={() => {}} />)
    expect(screen.getByRole('heading', { name: 'NTR 助理' })).toBeTruthy()
    expect(screen.getByLabelText('NTR 助理')).toBeTruthy()
    unmount()

    const customStore = makeFakeStore({}, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, customName: '值班管家' },
    })
    const { unmount: unmountPanel } = render(<AssistantPanel acp={customStore.acp} onOpenSession={() => {}} />)
    expect(screen.getByRole('heading', { name: '值班管家' })).toBeTruthy()
    expect(screen.getByLabelText('值班管家')).toBeTruthy()
    unmountPanel()

    render(<AssistantSettingsTab acp={customStore.acp} ui={customStore.ui} />)
    const nameInput = screen.getByLabelText('助理名称') as HTMLInputElement
    expect(nameInput.value).toBe('值班管家')

    // Enter saves trimmed value.
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: '  值班助手  ' } })
      fireEvent.keyDown(nameInput, { key: 'Enter' })
    })
    expect(customStore.mocks.assistant.updateSettings).toHaveBeenCalledWith({ customName: '值班助手' })

    // Blur saves whitespace-only clear as null.
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: '   ' } })
      fireEvent.blur(nameInput)
    })
    expect(customStore.mocks.assistant.updateSettings).toHaveBeenCalledWith({ customName: null })

    // Failed reset keeps the current draft visible instead of silently clearing it.
    customStore.mocks.assistant.updateSettings.mockResolvedValueOnce(false)
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: '未保存草稿' } })
    })
    const resetBtn = screen.getByRole('button', { name: '恢复默认' })
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      resetBtn.dispatchEvent(mouseDownEvent)
      fireEvent.click(resetBtn)
    })
    expect(mouseDownEvent.defaultPrevented).toBe(true)
    expect(customStore.mocks.assistant.updateSettings).toHaveBeenLastCalledWith({ customName: null })
    expect(nameInput.value).toBe('未保存草稿')

    // Successful reset clears draft back to placeholder.
    customStore.mocks.assistant.updateSettings.mockResolvedValueOnce(true)
    await act(async () => {
      fireEvent.click(resetBtn)
    })
    expect(nameInput.value).toBe('')
  })

  it('switches between animated and minimal NTR logo across nav icon, panel, chat rows, and settings', async () => {
    const listeners = new Set<() => void>()
    let liveUi: UiState = {
      ...createInitialUiState(),
      assistant: {
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
        binding: { state: 'ready', agentId: 'a1', cwd: '/tmp/assistant' },
        items: [],
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
        generatedAt: 1000,
        messages: [{ id: 'm1', role: 'assistant', text: 'hi', createdAt: 1000, status: 'done' }],
        assistantPermissions: [],
        workspaces: [],
        tasks: [],
      },
    }
    const updateSettings = vi.fn(async () => true)
    const liveStore = {
      label: (zh: string) => zh,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => { listeners.delete(fn) }
      },
      getSnapshot: () => liveUi,
      assistant: {
        refresh: vi.fn(async () => {}),
        updateSettings,
      },
    } as unknown as AcpStore

    // Default without acp store falls back to animated brand mark.
    const { container: navContainer, rerender: rerenderNav, unmount: unmountNav } = render(
      <AssistantNavIcon size={16} active={false} />,
    )
    expect(navContainer.querySelector('svg.dwa-brand-mark')).not.toBeNull()
    expect(navContainer.querySelector('svg.ntr-asst-logo-minimal')).toBeNull()

    // Mounted live nav icon swaps reactively when logoStyle updates via store subscription.
    rerenderNav(<AssistantNavIcon acp={liveStore} size={16} active={false} />)
    expect(navContainer.querySelector('svg.dwa-brand-mark')).not.toBeNull()
    await act(async () => {
      liveUi = {
        ...liveUi,
        assistant: {
          ...liveUi.assistant!,
          settings: { ...liveUi.assistant!.settings, logoStyle: 'minimal' },
        },
      }
      for (const listener of listeners) listener()
    })
    const minSvg = navContainer.querySelector('svg.ntr-asst-logo-minimal') as SVGElement | null
    expect(minSvg).not.toBeNull()
    expect(minSvg?.getAttribute('data-ntr-logo')).toBe('1')
    expect(minSvg?.getAttribute('width')).toBe('16')
    expect(minSvg?.style.width).toBe('16px')
    expect(navContainer.querySelector('svg.dwa-brand-mark')).toBeNull()
    unmountNav()

    // Panel header AND assistant chat message-row avatar both render minimal logo.
    const { container: panelContainer, unmount: unmountPanel } = render(
      <AssistantPanel acp={liveStore} onOpenSession={() => {}} />,
    )
    expect(panelContainer.querySelectorAll('.ntr-asst-avatar svg.ntr-asst-logo-minimal').length).toBe(2)
    expect(panelContainer.querySelector('svg.dwa-brand-mark')).toBeNull()
    unmountPanel()

    const { rerender: rerenderSettings } = render(<AssistantSettingsTab acp={liveStore} ui={liveUi} />)
    const animatedBtn = screen.getByRole('button', { name: '动态' })
    const minimalBtn = screen.getByRole('button', { name: '简约' })
    expect(minimalBtn.getAttribute('aria-pressed')).toBe('true')
    expect(animatedBtn.getAttribute('aria-pressed')).toBe('false')

    await act(async () => {
      fireEvent.click(animatedBtn)
    })
    expect(updateSettings).toHaveBeenCalledWith({ logoStyle: 'animated' })

    const animatedUi: UiState = {
      ...liveUi,
      assistant: {
        ...liveUi.assistant!,
        settings: { ...liveUi.assistant!.settings, logoStyle: undefined },
      },
    }
    rerenderSettings(<AssistantSettingsTab acp={liveStore} ui={animatedUi} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '简约' }))
    })
    expect(updateSettings).toHaveBeenLastCalledWith({ logoStyle: 'minimal' })
  })

  it('renders and answers pending elicitations from the assistant hidden session', async () => {
    const { acp, mocks } = makeFakeStore(
      {},
      {
        assistantElicitations: [
          {
            requestId: 'elicit-asst-1',
            sessionId: 'asst-hidden',
            title: '选择目标分支',
            message: '请选择要操作的分支',
            fields: [
              {
                name: 'branch',
                title: '分支名',
                kind: 'string',
                required: true,
              },
            ],
          },
        ],
        badge: { attention: 1, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'attention', count: 1 },
      },
    )

    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    expect(screen.getByText('助理向你提问')).toBeTruthy()
    expect(screen.getByText('1 待确认')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: /分支名/ }), { target: { value: 'main' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }))
    })
    expect(mocks.respondElicitation).toHaveBeenCalledWith('elicit-asst-1', {
      action: 'accept',
      content: { branch: 'main' },
    })
  })

  it('pauses animated logo and running dots when document.hidden is true', async () => {
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    let hiddenValue = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenValue })
    try {
      const { acp } = makeFakeStore(
        {},
        {
          badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 1, tone: 'running', count: 0 },
        },
      )
      const { container } = render(
        <>
          <AssistantNavTrailing acp={acp} wide={false} active={false} />
          <AssistantPanel acp={acp} onOpenSession={() => {}} />
        </>,
      )
      expect(container.querySelector('.ntr-asst-root.is-hidden')).toBeNull()
      expect(container.querySelector('.ntr-asst-nav-dot.is-hidden')).toBeNull()
      expect(container.querySelector('.dwa-brand-mark.is-paused')).toBeNull()

      await act(async () => {
        hiddenValue = true
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(container.querySelector('.ntr-asst-root.is-hidden')).not.toBeNull()
      expect(container.querySelector('.ntr-asst-nav-dot.is-hidden')).not.toBeNull()
      expect(container.querySelector('.dwa-brand-mark.is-paused')).not.toBeNull()

      await act(async () => {
        hiddenValue = false
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(container.querySelector('.ntr-asst-root.is-hidden')).toBeNull()
      expect(container.querySelector('.ntr-asst-nav-dot.is-hidden')).toBeNull()
      expect(container.querySelector('.dwa-brand-mark.is-paused')).toBeNull()
    } finally {
      if (originalHidden !== undefined) Object.defineProperty(document, 'hidden', originalHidden)
      else delete (document as unknown as { hidden?: boolean }).hidden
    }
  })

  it('replaces the footer hint with a bottom-left plus button and supports attach, paste, drop, and failed-send retention', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-preview')
    const revokeObjectURL = vi.fn()
    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    try {
      const { acp, mocks } = makeFakeStore(
        {},
        {
          messages: [
            {
              id: 'u-prev',
              role: 'user',
              text: '已发送',
              createdAt: 1000,
              status: 'done',
              attachments: [{ kind: 'file', name: 'spec.md', mimeType: 'text/markdown', bytes: 120 }],
            },
          ],
        },
      )
      const { container } = render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

      // Footer hint removed; bottom-left plus button present; sent chip visible.
      expect(screen.queryByText(/独立隐藏对话/)).toBeNull()
      expect(screen.getByRole('button', { name: '添加附件' })).toBeTruthy()
      expect(screen.getByText('spec.md')).toBeTruthy()

      const makeFile = (name: string, content: string, type: string): File => {
        const file = new File([content], name, { type })
        Object.defineProperty(file, 'arrayBuffer', {
          value: async () => new TextEncoder().encode(content).buffer,
        })
        return file
      }

      // 1) Pick file via hidden input.
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
      const docFile = makeFile('readme.txt', 'hello', 'text/plain')
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [docFile] } })
      })
      expect(screen.getByText('readme.txt')).toBeTruthy()

      // 2) Paste image via textarea.
      const textarea = screen.getByRole('textbox')
      const imgFile = makeFile('clip.png', 'png', 'image/png')
      await act(async () => {
        fireEvent.paste(textarea, {
          clipboardData: {
            items: [{ kind: 'file', getAsFile: () => imgFile }],
            files: [imgFile],
          },
        })
      })
      expect(screen.getByText('clip.png')).toBeTruthy()
      expect(createObjectURL).toHaveBeenCalledTimes(1)

      // 3) Drop file onto chat surface.
      const surface = container.querySelector('.ntr-asst-chat-surface')!
      const dropFile = makeFile('drop.log', 'log', 'text/plain')
      await act(async () => {
        fireEvent.dragEnter(surface, { dataTransfer: { types: ['Files'] } })
      })
      expect(screen.getByText('松开以添加图片或文件')).toBeTruthy()
      await act(async () => {
        fireEvent.drop(surface, { dataTransfer: { types: ['Files'], files: [dropFile] } })
      })
      expect(screen.getByText('drop.log')).toBeTruthy()

      // Remove one attachment and verify preview URL stays until image is cleared.
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '移除 drop.log' }))
      })
      expect(screen.queryByText('drop.log')).toBeNull()

      // Failed send keeps pending attachments.
      mocks.assistant.sendPrompt.mockResolvedValueOnce({ ok: false, message: 'upload failed' } as never)
      const sendBtn = screen.getByRole('button', { name: '发送' })
      expect((sendBtn as HTMLButtonElement).disabled).toBe(false)
      await act(async () => {
        fireEvent.click(sendBtn)
      })
      expect(screen.getByRole('alert').textContent).toContain('upload failed')
      expect(screen.getByText('readme.txt')).toBeTruthy()
      expect(screen.getByText('clip.png')).toBeTruthy()

      // Successful attachment-only send clears pending attachments and revokes blob preview URL.
      mocks.assistant.sendPrompt.mockResolvedValueOnce({ ok: true })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '发送' }))
      })
      expect(mocks.assistant.sendPrompt).toHaveBeenLastCalledWith('', [
        expect.objectContaining({ kind: 'file', name: 'readme.txt', bytes: 5 }),
        expect.objectContaining({ kind: 'image', name: 'clip.png', mimeType: 'image/png', bytes: 3 }),
      ])
      expect(screen.queryByText('readme.txt')).toBeNull()
      expect(screen.queryByText('clip.png')).toBeNull()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-preview')
    } finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })

  it('serializes concurrent attachment reads so count caps hold and treats SVG files as text attachments', async () => {
    const { acp, mocks } = makeFakeStore({}, {})
    const { container } = render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement

    const resolvers: Array<() => void> = []
    const makeSlowFile = (name: string, type: string): File => {
      const file = new File(['ok'], name, { type })
      Object.defineProperty(file, 'arrayBuffer', {
        value: () =>
          new Promise<ArrayBuffer>(resolve => {
            resolvers.push(() => resolve(new TextEncoder().encode('ok').buffer))
          }),
      })
      return file
    }

    const batchA = Array.from({ length: 6 }, (_, i) => makeSlowFile(`a-${String(i)}.txt`, 'text/plain'))
    const batchB = Array.from({ length: 5 }, (_, i) => makeSlowFile(i === 0 ? 'logo.svg' : `b-${String(i)}.txt`, i === 0 ? 'image/svg+xml' : 'text/plain'))

    act(() => {
      fireEvent.change(fileInput, { target: { files: batchA } })
      fireEvent.change(fileInput, { target: { files: batchB } })
    })

    // Drain every queued read in order.
    while (resolvers.length > 0) {
      await act(async () => {
        const next = resolvers.shift()
        next?.()
        await Promise.resolve()
      })
    }
    // Wait for the microtask queue to settle any newly started batchB reads.
    for (let i = 0; i < 6; i++) {
      while (resolvers.length > 0) {
        await act(async () => {
          const next = resolvers.shift()
          next?.()
          await Promise.resolve()
        })
      }
      await act(async () => { await Promise.resolve() })
    }

    expect(screen.getByRole('alert').textContent).toContain('最多添加 10 个附件')
    mocks.assistant.sendPrompt.mockResolvedValueOnce({ ok: true })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
    })
    const sent = (mocks.assistant.sendPrompt.mock.calls[0] as unknown as [string, Array<{ kind: string; name: string }>])[1]
    expect(sent).toHaveLength(10)
    expect(sent.find(item => item.name === 'logo.svg')?.kind).toBe('file')
  })

  it('defaults session soft cap to 128k, applies preset buttons, and preserves custom input', async () => {
    const { acp, ui, mocks } = makeFakeStore()
    mocks.assistant.updateSettings.mockResolvedValue(true)
    const { rerender } = render(<AssistantSettingsTab acp={acp} ui={ui} />)

    expect(screen.getByText(/默认 128000/)).toBeTruthy()
    const input = screen.getByLabelText('单会话成本软上限') as HTMLInputElement
    expect(input.value).toBe('128000')

    const presets = ['64k', '128k', '160k', '200k', '256k', '300k', '400k', '512k', '600k', '1m']
    for (const label of presets) {
      const btn = screen.getByRole('button', { name: label })
      expect(btn.getAttribute('aria-pressed')).toBe(label === '128k' ? 'true' : 'false')
    }

    // Dirty draft + clicking the already-active preset resets without saving.
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '99999' } })
    await act(async () => {
      const btn128 = screen.getByRole('button', { name: '128k' })
      expect(fireEvent.mouseDown(btn128)).toBe(false)
      fireEvent.click(btn128)
    })
    expect(mocks.assistant.updateSettings).not.toHaveBeenCalled()
    expect(input.value).toBe('128000')

    // Dirty draft in the input must not override clicking a preset button.
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '99999' } })
    await act(async () => {
      const btn256 = screen.getByRole('button', { name: '256k' })
      expect(fireEvent.mouseDown(btn256)).toBe(false)
      fireEvent.click(btn256)
    })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledTimes(1)
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ context: { softCapTokens: 256_000 } })
    expect(input.value).toBe('256000')

    // Re-render with saved custom value: no preset should remain active.
    const customUi: UiState = {
      ...ui,
      assistant: {
        ...ui.assistant!,
        settings: { ...ui.assistant!.settings, context: { softCapTokens: 150_000 } },
      },
    }
    rerender(<AssistantSettingsTab acp={acp} ui={customUi} />)
    expect((screen.getByLabelText('单会话成本软上限') as HTMLInputElement).value).toBe('150000')
    for (const label of presets) {
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-pressed')).toBe('false')
    }

    // Custom entry still commits via Enter.
    await act(async () => {
      fireEvent.change(input, { target: { value: '180000' } })
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(mocks.assistant.updateSettings).toHaveBeenLastCalledWith({ context: { softCapTokens: 180_000 } })
  })

  it('reverts soft cap draft and allows retry when saving a preset fails', async () => {
    const { acp, ui, mocks } = makeFakeStore()
    mocks.assistant.updateSettings.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<AssistantSettingsTab acp={acp} ui={ui} />)

    const input = screen.getByLabelText('单会话成本软上限') as HTMLInputElement
    const btn512 = screen.getByRole('button', { name: '512k' })
    await act(async () => {
      fireEvent.click(btn512)
    })
    expect(mocks.assistant.updateSettings).toHaveBeenNthCalledWith(1, { context: { softCapTokens: 512_000 } })
    expect(input.value).toBe('128000')

    // Retrying the same preset still submits a save (lastCommittedRef rolled back).
    await act(async () => {
      fireEvent.click(btn512)
    })
    expect(mocks.assistant.updateSettings).toHaveBeenNthCalledWith(2, { context: { softCapTokens: 512_000 } })
  })

  it('hides duplicate built-in general workspace option when unset and excludes it from project memory list even with legacy entry', async () => {
    const { acp, ui, mocks } = makeFakeStore(
      { agents: [] },
      {
        workspaces: [
          { id: 'ws-proj', title: 'Project A', path: '/repo/a' },
          { id: 'ws-gen', title: 'NTR 通用', path: '/state/workspaces/general', isGeneral: true },
        ],
        settings: {
          sidebarPanelEnabled: true,
          floatingOrbEnabled: false,
        },
      },
    )
    mocks.assistant.memoryList = vi.fn(async () => ({
      projects: [
        { scope: 'project' as const, workspaceId: 'ws-gen', bytes: 120, updatedAt: 10 },
        { scope: 'project' as const, workspaceId: 'ws-proj', bytes: 80, updatedAt: 20 },
      ],
    }))
    const { rerender } = render(<AssistantSettingsTab acp={acp} ui={ui} />)
    await act(async () => { await Promise.resolve() })
    const fallbackSelect = screen.getByLabelText('通用 / 兜底工作区') as HTMLSelectElement
    const optionValues = Array.from(fallbackSelect.options).map(opt => opt.value)
    expect(optionValues).toEqual(['', '__ask__', 'ws-proj'])

    // Explicit legacy selection of the built-in general workspace remains selectable/visible.
    rerender(
      <AssistantSettingsTab
        acp={acp}
        ui={{
          ...ui,
          assistant: {
            ...ui.assistant!,
            settings: { ...ui.assistant!.settings, defaultDispatchWorkspaceId: 'ws-gen' },
          },
        }}
      />,
    )
    const explicitSelect = screen.getByLabelText('通用 / 兜底工作区') as HTMLSelectElement
    expect(Array.from(explicitSelect.options).map(opt => opt.value)).toEqual(['', '__ask__', 'ws-proj', 'ws-gen'])

    // Project memory scope excludes built-in general workspace even when a legacy entry exists.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '项目 (project_memory.md)' }))
    })
    const memoryWsSelect = screen.getByLabelText('选择工作区记忆') as HTMLSelectElement
    expect(Array.from(memoryWsSelect.options).map(opt => opt.value)).toEqual(['ws-proj'])
  })
})
