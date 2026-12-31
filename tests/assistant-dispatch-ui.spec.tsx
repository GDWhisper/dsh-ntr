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
  it('adds roles, imports once from delegation roster, and configures primary/backup equal citizens', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        { id: 'codex', title: 'Codex', command: 'codex-acp', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      advisorPresets: [
        { id: 'standard', name: '标准模式' },
        { id: 'ptc', name: 'PTC 模式' },
      ],
      advisorModels: [
        { provider: 'openai', model: 'gpt-5', name: 'GPT-5' },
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

    expect(screen.getByText('暂无角色')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '从委派名册导入' }))
    })
    expect(patch).toHaveBeenCalledWith({
      dispatch: {
        roles: [
          {
            id: 'cb',
            name: 'general-purpose',
            description: 'Main coder',
            primary: { channel: 'acp', agentId: 'cb', model: 'm1' },
          },
        ],
      },
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '新增角色' }))
    })
    expect(patch).toHaveBeenLastCalledWith({
      dispatch: {
        roles: [
          {
            id: 'role',
            name: '新角色',
            primary: { channel: 'acp', agentId: 'cb' },
          },
        ],
      },
    })
  })

  it('edits role defaults, switches primary/backup channels, deletes roles, and warns on stale default/model', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const loadCachedModels = vi.fn(async () => undefined)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        { id: 'codex', title: 'Codex', command: 'codex-acp', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      advisorPresets: [
        { id: 'standard', name: '标准模式' },
        { id: 'ptc', name: 'PTC 模式' },
      ],
      advisorModels: [
        { provider: 'openai', model: 'gpt-5', name: 'GPT-5' },
      ],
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
        defaultRoleId: 'coder',
        roles: [
          {
            id: 'coder',
            name: '全栈开发',
            description: 'Initial note',
            primary: { channel: 'acp', agentId: 'cb', model: 'm-old' },
          },
          {
            id: 'arch',
            name: '架构规划',
            enabled: false,
            primary: { channel: 'native', agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' } },
          },
        ],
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
    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={{ ...ui, agents: [...ui.agents] }}
        settings={{ ...settings, dispatch: { ...settings.dispatch, defaultRoleId: 'arch' } }}
        saving={false}
        patch={patch}
      />,
    )
    expect(loadCachedModels).toHaveBeenCalledTimes(1)
    expect(screen.getByText('默认角色已关闭')).toBeTruthy()

    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={ui}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )

    // Toggle disabled role back on -> drops enabled:false.
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: '启用角色 架构规划' }))
    })
    expect(patch).toHaveBeenCalledWith({
      dispatch: {
        roles: [
          settings.dispatch!.roles![0],
          {
            id: 'arch',
            name: '架构规划',
            primary: { channel: 'native', agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' } },
          },
        ],
      },
    })

    // Expand coder role to inspect stale model notice, edit description, and set a native backup.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /全栈开发/ }))
    })
    expect(screen.getByText('模型已失效')).toBeTruthy()
    const descInput = screen.getByRole('textbox', { name: '职责描述 · coder' })
    await act(async () => {
      fireEvent.change(descInput, { target: { value: 'Deep refactoring' } })
      fireEvent.blur(descInput)
    })
    const archEnabled = {
      id: 'arch',
      name: '架构规划',
      primary: { channel: 'native' as const, agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' } },
    }
    expect(patch).toHaveBeenCalledWith({
      dispatch: {
        roles: [
          {
            ...settings.dispatch!.roles![0],
            description: 'Deep refactoring',
          },
          archEnabled,
        ],
      },
    })

    const backupGroup = screen.getByRole('group', { name: '替补 · coder 通道' })
    const nativeBtn = backupGroup.querySelectorAll('button')[2]
    await act(async () => {
      fireEvent.click(nativeBtn)
    })
    expect(patch).toHaveBeenCalledWith({
      dispatch: {
        roles: [
          {
            ...settings.dispatch!.roles![0],
            description: 'Deep refactoring',
            backup: { channel: 'native', agentPreset: 'standard' },
          },
          archEnabled,
        ],
      },
    })

    // Deleting the default role also clears defaultRoleId.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '删除角色' }))
    })
    expect(patch).toHaveBeenLastCalledWith({
      dispatch: {
        roles: [archEnabled],
        defaultRoleId: null,
      },
    })
  })

  it('does not show false import success on failed patch and composes rapid blur + toggle edits', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => false)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      delegate: {
        toolAvailable: true,
        restrictAvailable: true,
        agentDefaults: { cb: { identity: 'builder' } },
      },
    })
    const { rerender } = render(
      <AssistantDispatchSettings
        acp={mocks as unknown as AcpStore}
        ui={ui}
        settings={{ sidebarPanelEnabled: true, floatingOrbEnabled: false }}
        saving={false}
        patch={patch}
      />,
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '从委派名册导入' }))
    })
    expect(screen.queryByText(/已导入/)).toBeNull()

    // Composing rapid blur + toggle in one tick preserves both edits.
    patch.mockResolvedValue(true)
    const roleSettings: AssistantSettings = {
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      dispatch: {
        roles: [{ id: 'r1', name: 'Old', primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'high' } }],
      },
    }
    rerender(
      <AssistantDispatchSettings
        acp={mocks as unknown as AcpStore}
        ui={ui}
        settings={roleSettings}
        saving={false}
        patch={patch}
      />,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Old/ }))
    })
    const descInput = screen.getByRole('textbox', { name: '职责描述 · r1' })
    const toggle = screen.getByRole('checkbox', { name: '启用角色 Old' })
    await act(async () => {
      fireEvent.change(descInput, { target: { value: 'New desc' } })
      fireEvent.blur(descInput)
      fireEvent.click(toggle)
    })
    expect(patch).toHaveBeenLastCalledWith({
      dispatch: {
        roles: [{
          id: 'r1',
          name: 'Old',
          description: 'New desc',
          enabled: false,
          primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'high' },
        }],
      },
    })

    // Changing ACP model via free-text Enter commit clears stale effort.
    const modelInput = screen.getByRole('textbox', { name: '主力 · r1 模型' })
    await act(async () => {
      fireEvent.change(modelInput, { target: { value: 'm2' } })
      fireEvent.keyDown(modelInput, { key: 'Enter' })
    })
    expect(patch).toHaveBeenLastCalledWith({
      dispatch: {
        roles: [{
          id: 'r1',
          name: 'Old',
          description: 'New desc',
          enabled: false,
          primary: { channel: 'acp', agentId: 'cb', model: 'm2' },
        }],
      },
    })
  })
})
