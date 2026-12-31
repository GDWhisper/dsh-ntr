// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import { makeFakeStore } from './assistant-ui-harness.ts'

describe('Assistant waking & live activity feedback', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders waking header state and activity hints before and during assistant prose', () => {
    const { acp } = makeFakeStore(
      { assistantBusy: true },
      {
        binding: { state: 'waking', agentId: 'a1' },
        messages: [
          { id: 'u-1', role: 'user', text: '唤醒一下', createdAt: 1, status: 'done' },
          { id: 'a-1', role: 'assistant', text: '', createdAt: 1, status: 'streaming', activity: 'waking' },
        ],
      },
    )
    const { rerender } = render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('唤醒中')).toBeTruthy()
    expect(screen.getByText('正在唤醒助理…')).toBeTruthy()

    const toolBeforeText = makeFakeStore(
      { assistantBusy: false },
      {
        binding: { state: 'ready', agentId: 'a1' },
        messages: [
          { id: 'u-1', role: 'user', text: '查一下配置', createdAt: 1, status: 'done' },
          { id: 'a-1', role: 'assistant', text: '', createdAt: 1, status: 'streaming', activity: 'tool', activityLabel: 'Read config' },
        ],
      },
    )
    rerender(<AssistantPanel acp={toolBeforeText.acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('已就绪')).toBeTruthy()
    expect(screen.getByText('正在调用 Read config…')).toBeTruthy()

    const toolAfterText = makeFakeStore(
      { assistantBusy: false },
      {
        binding: { state: 'ready', agentId: 'a1' },
        messages: [
          { id: 'u-1', role: 'user', text: '查一下配置', createdAt: 1, status: 'done' },
          { id: 'a-1', role: 'assistant', text: '我先查一下', createdAt: 1, status: 'streaming', activity: 'tool', activityLabel: 'Bash' },
        ],
      },
    )
    rerender(<AssistantPanel acp={toolAfterText.acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('我先查一下')).toBeTruthy()
    expect(screen.getByText('正在调用 Bash…')).toBeTruthy()
  })

  it('asks for confirmation before resetting the conversation from the header', async () => {
    const { acp, mocks } = makeFakeStore(
      {},
      {
        messages: [
          { id: 'u-1', role: 'user', text: '保留的记录', createdAt: 1, status: 'done' },
        ],
      },
    )
    render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '重置对话' }))
    expect(mocks.assistant.reset).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '确认重置当前对话？' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认重置' }))
    })
    expect(mocks.assistant.reset).toHaveBeenCalledTimes(1)
  })

  it('clears draft immediately while sendPrompt is in flight and restores it if the send fails', async () => {
    let resolveSend!: (val: { ok: true } | { ok: false; message: string }) => void
    const { acp, mocks } = makeFakeStore({}, { binding: { state: 'released', agentId: 'a1' } })
    mocks.assistant.sendPrompt = vi.fn(() => new Promise(resolve => { resolveSend = resolve }))

    render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    const input = screen.getByLabelText('向助理发送消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '帮我查日志' } })
    expect(input.value).toBe('帮我查日志')

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
    })
    // Draft clears immediately on submit instead of sitting frozen while waking.
    expect(input.value).toBe('')

    await act(async () => {
      resolveSend({ ok: false, message: 'wake failed' })
    })
    expect(screen.getByRole('alert').textContent).toContain('wake failed')
    expect(input.value).toBe('帮我查日志')
  })

  it('clears pending attachment immediately on send, restores without revoking on error, revokes on success, and cleans up on unmount', async () => {
    const origCreate = URL.createObjectURL
    const origRevoke = URL.revokeObjectURL
    const createObjectURL = vi.fn(() => 'blob:att-preview')
    const revokeObjectURL = vi.fn()
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    try {
      let resolveFirst!: (val: { ok: true } | { ok: false; message: string }) => void
      let resolveSecond!: (val: { ok: true } | { ok: false; message: string }) => void
      let resolveThird!: (val: { ok: true } | { ok: false; message: string }) => void
      let calls = 0
      const { acp, mocks } = makeFakeStore({}, { binding: { state: 'released', agentId: 'a1' } })
      mocks.assistant.sendPrompt = vi.fn(() => new Promise(resolve => {
        calls++
        if (calls === 1) resolveFirst = resolve
        else if (calls === 2) resolveSecond = resolve
        else resolveThird = resolve
      }))

      const { unmount } = render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
      const fileInput = screen.getByLabelText('选择附件文件') as HTMLInputElement
      const img = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
      Object.defineProperty(img, 'arrayBuffer', {
        value: async () => new Uint8Array([1, 2, 3]).buffer,
      })

      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [img] } })
      })
      expect(screen.getByText('shot.png')).toBeTruthy()

      // First send clears attachment immediately without revoking blob preview URL yet.
      act(() => { fireEvent.click(screen.getByRole('button', { name: '发送' })) })
      expect(screen.queryByText('shot.png')).toBeNull()
      expect(revokeObjectURL).not.toHaveBeenCalled()

      // Failure restores attachment intact.
      await act(async () => { resolveFirst({ ok: false, message: 'boom' }) })
      expect(screen.getByText('shot.png')).toBeTruthy()
      expect(revokeObjectURL).not.toHaveBeenCalled()

      // Second send succeeds and revokes preview URL.
      act(() => { fireEvent.click(screen.getByRole('button', { name: '发送' })) })
      expect(screen.queryByText('shot.png')).toBeNull()
      await act(async () => { resolveSecond({ ok: true }) })
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:att-preview')

      // Unmounting while a send is in flight still revokes its pending preview URL.
      revokeObjectURL.mockClear()
      const img2 = new File([new Uint8Array([4, 5])], 'shot2.png', { type: 'image/png' })
      Object.defineProperty(img2, 'arrayBuffer', {
        value: async () => new Uint8Array([4, 5]).buffer,
      })
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [img2] } })
      })
      act(() => { fireEvent.click(screen.getByRole('button', { name: '发送' })) })
      expect(revokeObjectURL).not.toHaveBeenCalled()
      unmount()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:att-preview')
      resolveThird({ ok: true })
    } finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })
})
