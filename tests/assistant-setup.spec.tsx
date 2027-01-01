// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage, closeAcpSettingsDialog } from '../src/client/acp-ui.tsx'
import { makeFakeStore } from './assistant-ui-harness.ts'

afterEach(() => {
  cleanup()
  closeAcpSettingsDialog()
})

const NATIVE_MODELS = [
  { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4', name: 'DeepSeek V4' },
  { provider: 'openai', providerName: 'OpenAI', model: 'gpt-5', name: 'GPT-5' },
]

describe('Assistant first-run setup', () => {
  it('offers one-click native model choices on the default channel and saves the pick', async () => {
    const { acp, mocks } = makeFakeStore(
      { advisorModels: NATIVE_MODELS },
      { binding: { state: 'unconfigured', channel: 'native' } },
    )
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

    expect(screen.getByRole('heading', { name: '先为助理选一个模型' })).toBeTruthy()
    expect(screen.getByText('尚未选择助理使用的原生模型')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'GPT-5' })) })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({
      nativeModel: { provider: 'openai', model: 'gpt-5' },
    })
  })

  it('explains when no host native model is available yet', () => {
    const { acp } = makeFakeStore(
      { advisorModels: [] },
      { binding: { state: 'unconfigured', channel: 'native' } },
    )
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    expect(screen.getByText(/宿主还没有可用的原生模型/)).toBeTruthy()
  })

  it('guides ACP-unconfigured users to add an agent or switch back to native', async () => {
    const { acp, mocks } = makeFakeStore({}, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' },
      binding: { state: 'unconfigured', channel: 'acp' },
    })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

    expect(screen.getByRole('heading', { name: '先添加一个 ACP 智能体' })).toBeTruthy()
    expect(screen.getByText('尚未配置可用的 ACP 智能体')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '改用 DSH 原生模型' })) })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ channel: 'native' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加 ACP 智能体' })) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('agents')
  })

  it('blocks sending while unconfigured and keeps the draft', async () => {
    const { acp, mocks } = makeFakeStore({}, { binding: { state: 'unconfigured', channel: 'native' } })
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)

    const input = screen.getByPlaceholderText('直接吩咐我做事，Shift+Enter 换行') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '你好' } })
    const send = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(mocks.assistant.sendPrompt).not.toHaveBeenCalled()
    expect(input.value).toBe('你好')
  })

  it('localizes known binding failure codes and falls back to raw detail otherwise', () => {
    const known = makeFakeStore({}, {
      binding: { state: 'error', channel: 'native', code: 'model_unavailable', message: 'Model "openai/gpt-5" unavailable: nope' },
    })
    const first = render(<AssistantPanel acp={known.acp} onOpenSession={() => {}} />)
    expect(screen.getByText('助理配置的模型不可用')).toBeTruthy()
    expect(screen.queryByText(/unavailable: nope/)).toBeNull()
    first.unmount()

    const unknown = makeFakeStore({}, {
      binding: { state: 'error', channel: 'native', message: 'spawn ENOENT' },
    })
    render(<AssistantPanel acp={unknown.acp} onOpenSession={() => {}} />)
    expect(screen.getByText('spawn ENOENT')).toBeTruthy()
  })

  it('shows the agent title instead of its raw id in the panel header', () => {
    const { acp } = makeFakeStore(
      {
        agents: [
          { id: 'codex-1', title: 'Codex CLI', command: 'codex', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
      },
      {
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' },
        binding: { state: 'ready', channel: 'acp', agentId: 'codex-1', model: 'gpt-5' },
      },
    )
    render(<AssistantPanel acp={acp} onOpenSession={() => {}} />)
    expect(screen.getByText('Codex CLI · gpt-5')).toBeTruthy()
    expect(screen.queryByText('codex-1 · gpt-5')).toBeNull()
  })
})
