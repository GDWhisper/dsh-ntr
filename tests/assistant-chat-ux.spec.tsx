// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { useDrawerFocusTrap } from '../src/client/assistant-chat-hooks.ts'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import { AssistantTaskReceipts } from '../src/client/assistant-inbox.tsx'
import { makeFakeStore } from './assistant-ui-harness.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Phase 2 assistant chat UX enhancements', () => {
  it('renders copy/retry actions, cancelled partial badge, empty fallback, notice row, and header binding meta', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const now = Date.now()
    const { acp, mocks } = makeFakeStore({}, {
      binding: { state: 'ready', channel: 'acp', agentId: 'claude', model: 'sonnet-4' },
      messages: [
        { id: 'u-1', role: 'user', text: '旧报错问题', createdAt: now - 160_000, status: 'done' },
        { id: 'a-0', role: 'assistant', text: '旧失败', createdAt: now - 150_000, status: 'error' },
        { id: 'u-2', role: 'user', text: '帮我查报错', createdAt: now - 120_000, status: 'done' },
        { id: 'a-1', role: 'assistant', text: '请求失败了', createdAt: now - 110_000, status: 'error' },
        { id: 'a-2', role: 'assistant', text: '部分回复', createdAt: now - 60_000, status: 'cancelled' },
        { id: 'a-3', role: 'assistant', text: '', createdAt: now - 30_000, status: 'done' },
        { id: 'n-1', role: 'assistant', text: '任务已完成', createdAt: now - 5_000, status: 'done', kind: 'notice' } as never,
      ],
    })

    render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('claude · sonnet-4')).toBeTruthy()
    expect(screen.getByRole('note', { name: '任务进展通知' }).textContent).toContain('任务已完成')
    expect(screen.getByText('部分回复')).toBeTruthy()
    expect(screen.getByText('已取消')).toBeTruthy()
    expect(screen.getByText('（无内容）')).toBeTruthy()

    // Only the latest error turn shows Retry (older error row followed by newer user turn does not).
    const retryBtns = screen.getAllByRole('button', { name: '重试' })
    expect(retryBtns).toHaveLength(1)
    await act(async () => {
      fireEvent.click(retryBtns[0]!)
    })
    expect(mocks.assistant.sendPrompt).toHaveBeenCalledWith('帮我查报错')

    const copyButtons = screen.getAllByRole('button', { name: '复制消息' })
    expect(copyButtons.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      fireEvent.click(copyButtons[0]!)
    })
    expect(writeText).toHaveBeenCalledWith('旧报错问题')

    // Clipboard denial must NOT falsely report "已复制".
    writeText.mockRejectedValueOnce(new Error('denied'))
    await act(async () => {
      fireEvent.click(copyButtons[1]!)
    })
    expect(screen.queryByRole('button', { name: '复制失败' })).toBeTruthy()
  })

  it('shows sticky-scroll jump-to-bottom pill when user scrolls up', () => {
    const { acp } = makeFakeStore({}, {
      messages: [
        { id: 'u-1', role: 'user', text: 'hi', createdAt: 1, status: 'done' },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    const scroller = screen.getByLabelText('助理对话')
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 100 })

    fireEvent.scroll(scroller)
    const jumpBtn = screen.getByRole('button', { name: '回到底部' })
    expect(jumpBtn).toBeTruthy()

    fireEvent.click(jumpBtn)
    expect(scroller.scrollTop).toBe(1000)
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull()
  })

  it('shows /compact slash menu on native channel, allows Escape dismiss, and keeps textarea editable while busy', async () => {
    const { acp, mocks } = makeFakeStore(
      { assistantBusy: false },
      {
        contextStatus: {
          channel: 'native',
          estimatedTokens: 90_000,
          compactionThresholdTokens: 100_000,
          compacting: false,
          hasRollingSummary: false,
          hasShadowSummary: false,
          coldWakePending: false,
          coldWakePolicy: 'auto',
          lastTurnAt: 1000,
        },
      },
    )
    const compactMock = vi.fn(async () => ({ ok: true as const, compacted: true, coveredTurns: 4, estimatedTokens: 12_000 }))
    ;(mocks.assistant as Record<string, unknown>).compact = compactMock

    const { rerender } = render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    const input = screen.getByLabelText('向助理发送消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '/co' } })
    const option = screen.getByRole('option', { name: /\/compact/ })
    expect(option).toBeTruthy()

    // Pressing Enter on partial `/co` accepts `/compact` rather than sending literal `/co`.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('/compact')
    expect(mocks.assistant.sendPrompt).not.toHaveBeenCalled()

    // Pressing Escape on the slash option button dismisses the slash menu and returns focus to textarea.
    option.focus()
    fireEvent.keyDown(option, { key: 'Escape' })
    expect(screen.queryByRole('option', { name: /\/compact/ })).toBeNull()
    expect(document.activeElement).toBe(input)

    // Case-insensitive `/Compact` + Enter runs compact instead of sending chat text.
    fireEvent.change(input, { target: { value: '/Compact' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(compactMock).toHaveBeenCalledTimes(1)
    expect(mocks.assistant.sendPrompt).not.toHaveBeenCalled()

    // While busy, user can still draft text, Enter does not submit, and pasting files gives clear feedback.
    const busyStore = makeFakeStore({ assistantBusy: true })
    rerender(<AssistantPanel acp={busyStore.acp} onOpenSession={vi.fn()} />)
    expect(input.disabled).toBe(false)
    fireEvent.change(input, { target: { value: '预写下一条' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(busyStore.mocks.assistant.sendPrompt).not.toHaveBeenCalled()
    const file = new File([new Uint8Array([1])], 'a.txt', { type: 'text/plain' })
    fireEvent.paste(input, {
      clipboardData: {
        items: [],
        files: [file],
      },
    })
    expect(screen.getByRole('alert').textContent).toContain('回复中')
  })

  it('shows overflow indicator on task receipts and lets user expand or open activity drawer', () => {
    const { acp } = makeFakeStore({})
    const tasks = [1, 2, 3, 4].map(n => ({
      id: `t-${String(n)}`,
      sessionId: `s-${String(n)}`,
      title: `Task ${String(n)}`,
      workspaceId: 'ws-1',
      workspaceTitle: 'Repo',
      cwd: '/repo',
      agentId: 'a1',
      task: 'work',
      status: 'running' as const,
      createdAt: n * 1000,
      updatedAt: n * 1000,
    }))

    const { rerender } = render(
      <AssistantTaskReceipts acp={acp} tasks={tasks} onOpenSession={vi.fn()} limit={2} />,
    )
    expect(screen.getByText('Task 4')).toBeTruthy()
    expect(screen.queryByText('Task 1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 2 项任务' }))
    expect(screen.getByText('Task 1')).toBeTruthy()

    const onViewAll = vi.fn()
    rerender(
      <AssistantTaskReceipts acp={acp} tasks={tasks} onOpenSession={vi.fn()} limit={2} onViewAll={onViewAll} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '还有 2 项任务 · 查看全部' }))
    expect(onViewAll).toHaveBeenCalledTimes(1)
  })

  it('shows only in-flight task receipts in an empty conversation and keeps settled ones for non-empty chats', () => {
    const baseTask = {
      workspaceId: 'ws-1',
      workspaceTitle: 'Repo',
      cwd: '/repo',
      agentId: 'a1',
      task: 'work',
      createdAt: 1000,
      updatedAt: 2000,
    }
    const settled = {
      ...baseTask,
      id: 't-done',
      sessionId: 's-done',
      title: 'Last session task',
      status: 'finished' as const,
      finishedAt: 2000,
    }
    const running = {
      ...baseTask,
      id: 't-run',
      sessionId: 's-run',
      title: 'Running task',
      status: 'running' as const,
    }

    const emptyStore = makeFakeStore({}, { tasks: [settled] })
    const { rerender } = render(<AssistantPanel acp={emptyStore.acp} onOpenSession={vi.fn()} />)
    expect(screen.queryByText('Last session task')).toBeNull()
    expect(screen.queryByRole('button', { name: '查看会话' })).toBeNull()

    // In-flight work stays visible in the hero for reassurance.
    const runningStore = makeFakeStore({}, { tasks: [settled, running] })
    rerender(<AssistantPanel acp={runningStore.acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('Running task')).toBeTruthy()
    expect(screen.queryByText('Last session task')).toBeNull()

    // A non-empty conversation keeps the settled receipt as a record of the dispatched task.
    const chatStore = makeFakeStore({}, {
      tasks: [settled],
      messages: [{ id: 'u-1', role: 'user', text: 'hi', createdAt: 1, status: 'done' }],
    })
    rerender(<AssistantPanel acp={chatStore.acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('Last session task')).toBeTruthy()
    expect(screen.getByRole('button', { name: '查看会话' })).toBeTruthy()
  })

  it('traps Tab inside drawer while skipping hidden/display:none descendants', () => {
    function DrawerFixture() {
      const ref = useRef<HTMLDivElement | null>(null)
      useDrawerFocusTrap(ref, true)
      return (
        <div ref={ref}>
          <button type="button" data-testid="first">First</button>
          <button type="button" hidden data-testid="hidden">Hidden</button>
          <button type="button" style={{ display: 'none' }} data-testid="none">None</button>
          <button type="button" data-testid="last">Last</button>
        </div>
      )
    }
    render(<DrawerFixture />)
    const first = screen.getByTestId('first')
    const last = screen.getByTestId('last')
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })
})
