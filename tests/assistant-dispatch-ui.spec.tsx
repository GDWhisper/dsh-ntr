// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantDispatchSettings } from '../src/client/assistant-dispatch-settings.tsx'
import type { AcpStore } from '../src/client/store.ts'
import type { AssistantSettings, AssistantSettingsPatch } from '../src/protocol/assistant.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('AssistantDispatchSettings', () => {
  it('shows follow-delegate summary and copies delegation roster into custom mode', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        { id: 'codex', title: 'Codex', command: 'codex-acp', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      delegate: {
        toolAvailable: true,
        restrictAvailable: true,
        defaultAgent: 'cb',
        globalDefaultAgent: 'cb',
        agentDefaults: {
          cb: { identity: 'general-purpose', description: 'Main coder', model: 'm1' },
          codex: { enabled: false },
        },
      },
    })
    const settings: AssistantSettings = {
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      dispatch: {
        mode: 'follow-delegate',
        agentDefaults: {
          stale: { enabled: false },
          cb: { model: 'old-override' },
        },
      },
    }
    render(
      <AssistantDispatchSettings
        acp={mocks as unknown as AcpStore}
        ui={ui}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )

    expect(screen.getByText(/当前可用 1 个智能体，默认：cb/)).toBeTruthy()
    expect(screen.getByText(/CodeBuddy \(cb\)/)).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制为独立清单' }))
    })
    expect(patch).toHaveBeenCalledWith({
      dispatch: {
        mode: 'custom',
        defaultAgent: 'cb',
        agentDefaults: {
          stale: null,
          cb: { identity: 'general-purpose', description: 'Main coder', model: 'm1' },
          codex: { enabled: false },
        },
      },
    })
  })

  it('edits custom allowlist switches, default target, descriptions, and marks stale defaults', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const loadCachedModels = vi.fn(async () => undefined)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        { id: 'codex', title: 'Codex', command: 'codex-acp', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      delegate: {
        toolAvailable: true,
        restrictAvailable: true,
        globalDefaultAgent: 'codex',
      },
      modelCatalogs: {
        cb: {
          agentId: 'cb',
          updatedAt: Date.now(),
          catalog: {
            model: { configId: 'model', category: 'model', name: 'Model', currentValue: 'm-new', choices: [{ value: 'm-new', name: 'New Model' }] },
          },
        },
      },
    })
    const store = { ...mocks, loadCachedModels } as unknown as AcpStore
    const settings: AssistantSettings = {
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      dispatch: {
        mode: 'custom',
        defaultAgent: 'cb',
        agentDefaults: {
          cb: { model: 'm-old', description: 'Initial note' },
          codex: { enabled: false },
        },
      },
    }

    const { rerender } = render(
      <AssistantDispatchSettings
        acp={store}
        ui={ui}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )

    expect(loadCachedModels).toHaveBeenCalledWith('codex')
    expect(loadCachedModels).toHaveBeenCalledTimes(1)

    // Re-rendering with new agents reference should not re-request unprobed codex.
    const nextUi = { ...ui, agents: [...ui.agents] }
    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={nextUi}
        settings={{ ...settings, dispatch: { mode: 'custom', agentDefaults: { codex: { enabled: false } } } }}
        saving={false}
        patch={patch}
      />,
    )
    expect(loadCachedModels).toHaveBeenCalledTimes(1)
    expect(screen.getByText('全局默认智能体 codex 已在独立清单中关闭，未指定 agentId 时派活会失败。')).toBeTruthy()

    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={ui}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )

    // Toggle Codex back on -> removes enabled:false so entry cleans to null.
    const codexSwitch = screen.getByRole('checkbox', { name: '允许助理派活给 Codex' })
    await act(async () => {
      fireEvent.click(codexSwitch)
    })
    expect(patch).toHaveBeenCalledWith({ dispatch: { agentDefaults: { codex: null } } })

    // Change default dispatch agent.
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: '默认派活智能体' }), { target: { value: '' } })
    })
    expect(patch).toHaveBeenCalledWith({ dispatch: { defaultAgent: null } })

    // Expand CodeBuddy row to inspect stale model notice and edit description.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /CodeBuddy/ }))
    })
    expect(screen.getByText('当前默认模型已不在目录中。')).toBeTruthy()
    const descInput = screen.getByRole('textbox', { name: '派活描述 · CodeBuddy' })
    await act(async () => {
      fireEvent.change(descInput, { target: { value: 'Deep refactoring' } })
      fireEvent.blur(descInput)
    })
    expect(patch).toHaveBeenCalledWith({
      dispatch: {
        agentDefaults: {
          cb: { model: 'm-old', description: 'Deep refactoring' },
        },
      },
    })
  })
})
