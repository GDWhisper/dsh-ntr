// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantRelayAsks, collectAssistantRelayAsks } from '../src/client/assistant-inbox.tsx'
import { makeFakeStore } from './assistant-ui-harness.ts'

afterEach(() => {
  cleanup()
})

function makeApproval(overrides: Partial<{
  approvalId: string
  sessionId: string
  sessionTitle: string
  source: 'acp' | 'native'
  mode: 'queue' | 'steer'
  truncated: boolean
}> = {}) {
  return {
    approvalId: overrides.approvalId ?? 'send-1',
    sessionId: overrides.sessionId ?? 's-manual',
    sessionTitle: overrides.sessionTitle ?? 'Refactor auth',
    workspaceTitle: 'dsh-ntr',
    source: overrides.source ?? 'acp',
    mode: overrides.mode ?? 'queue',
    messagePreview: 'git status && git commit',
    ...(overrides.truncated === undefined ? {} : { truncated: overrides.truncated }),
    createdAt: Date.now() - 1_000,
    deadlineAt: Date.now() + 120_000,
  }
}

describe('Assistant send approval card UI', () => {
  it('counts pending send approvals in relay scope, opens chat, and dispatches allow_always / allow_once / reject', async () => {
    const onOpenSession = vi.fn()
    const { acp, ui, mocks } = makeFakeStore({}, {
      assistantSendApprovals: [
        makeApproval({ approvalId: 'send-always', truncated: true }),
        makeApproval({ approvalId: 'send-once', sessionTitle: 'Second chat' }),
        makeApproval({ approvalId: 'send-reject', sessionId: 's-native-id', sessionTitle: 's-native-id', source: 'native', mode: 'steer' }),
      ],
    })

    const relay = collectAssistantRelayAsks(ui, ui.assistant)
    expect(relay.assistantSendApprovals).toHaveLength(3)
    expect(relay.total).toBe(3)

    render(
      <AssistantRelayAsks
        acp={acp}
        ui={ui}
        snapshot={ui.assistant}
        onOpenSession={onOpenSession}
      />,
    )

    expect(screen.getByText(/Refactor auth/)).toBeTruthy()
    expect(screen.getByText(/未命名会话/)).toBeTruthy()
    expect(screen.getByText('插话')).toBeTruthy()
    expect(screen.getByText(/仅展示前段预览/)).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: '跳转原会话' })[0]!)
    expect(onOpenSession).toHaveBeenCalledWith('s-manual')

    fireEvent.click(screen.getAllByRole('button', { name: '允许并记住' })[0]!)
    expect(mocks.assistant.decideSendApproval).toHaveBeenCalledWith('send-always', 'allow_always')

    fireEvent.click(screen.getAllByRole('button', { name: '仅允许本次' })[1]!)
    expect(mocks.assistant.decideSendApproval).toHaveBeenCalledWith('send-once', 'allow_once')

    fireEvent.click(screen.getAllByRole('button', { name: '拒绝' })[2]!)
    expect(mocks.assistant.decideSendApproval).toHaveBeenCalledWith('send-reject', 'reject')
  })

  it('guards against double-click while submitting and recovers cleanly on RPC error', async () => {
    let resolveRpc!: (value: { ok: true } | { ok: false; message: string }) => void
    const { acp, ui, mocks } = makeFakeStore({}, {
      assistantSendApprovals: [makeApproval({ approvalId: 'send-err' })],
    })
    mocks.assistant.decideSendApproval.mockImplementationOnce(
      () => new Promise(resolve => { resolveRpc = resolve }),
    )

    render(
      <AssistantRelayAsks
        acp={acp}
        ui={ui}
        snapshot={ui.assistant}
        onOpenSession={vi.fn()}
      />,
    )

    const allowBtn = screen.getByRole('button', { name: '允许并记住' }) as HTMLButtonElement
    fireEvent.click(allowBtn)
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(allowBtn.disabled).toBe(true)
    expect(mocks.assistant.decideSendApproval).toHaveBeenCalledTimes(1)

    resolveRpc({ ok: false, message: 'Approval expired' })
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('Approval expired')
    })
    expect((screen.getByRole('button', { name: '允许并记住' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
