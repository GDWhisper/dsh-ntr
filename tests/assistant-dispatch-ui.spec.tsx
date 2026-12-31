// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

  it('keeps unprobed ACP effort a select, tells the user to fetch, and probes the chosen model', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const probeModels = vi.fn(async () => undefined)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      modelCatalogs: {
        cb: {
          agentId: 'cb',
          updatedAt: 1,
          catalog: {
            model: {
              configId: 'model', name: 'Model', currentValue: 'm1',
              choices: [
                { value: 'm1', name: 'DeepSeek-V4.1-Flash', description: 'x0.11 credits' },
                { value: 'm2', name: 'Deepseek-V4.1-Flash', description: 'x0.11' },
              ],
            },
            mode: { configId: 'mode', name: 'Mode', currentValue: 'bypass', choices: [{ value: 'bypass', name: 'Bypass Permissions' }] },
            thoughtByModel: {
              m1: { configId: 'thought_level', name: 'Thinking', currentValue: 'max', choices: [{ value: 'max', name: 'Max' }] },
            },
          },
        },
      },
    })
    const store = { ...mocks, probeModels } as unknown as AcpStore
    const settings: AssistantSettings = {
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      dispatch: {
        roles: [{
          id: 'r1',
          name: '开发',
          primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'max' },
          backup: { channel: 'acp', agentId: 'cb', model: 'm2' },
        }],
      },
    }
    const { rerender } = render(
      <AssistantDispatchSettings acp={store} ui={ui} settings={settings} saving={false} patch={patch} />,
    )
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /开发/ })) })

    // Primary model was observed with levels: its level is a plain select.
    const primaryEffort = screen.getByRole('combobox', { name: '主力 · r1 思考等级' }) as HTMLSelectElement
    expect(primaryEffort.value).toBe('max')
    expect(Array.from(primaryEffort.options).map(option => option.value)).toEqual(['', 'max'])
    const primaryField = primaryEffort.closest('.dwa-field') as HTMLElement
    expect(within(primaryField).queryByRole('button', { name: '获取等级' })).toBeNull()

    // Backup model never observed thought levels: still a select (not a free-text
    // box) with the default option, plus a local fetch gesture for THAT model.
    expect(screen.queryByRole('textbox', { name: '替补 · r1 思考等级' })).toBeNull()
    const backupEffort = screen.getByRole('combobox', { name: '替补 · r1 思考等级' }) as HTMLSelectElement
    expect(Array.from(backupEffort.options).map(option => option.value)).toEqual([''])
    const backupField = backupEffort.closest('.dwa-field') as HTMLElement
    expect(within(backupField).getByText('尚未获取该模型的思考等级。')).toBeTruthy()
    const fetchButton = within(backupField).getByRole('button', { name: '获取等级' })
    await act(async () => { fireEvent.click(fetchButton) })
    expect(probeModels).toHaveBeenCalledWith('cb', 'm2')

    // Once the probe records m2's levels, the select populates and writes a pick
    // through the same whole-role patch path.
    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={{
          ...ui,
          modelCatalogs: {
            cb: {
              agentId: 'cb',
              updatedAt: 2,
              catalog: {
                ...ui.modelCatalogs.cb.catalog,
                thoughtByModel: {
                  m1: { configId: 'thought_level', name: 'Thinking', currentValue: 'max', choices: [{ value: 'max', name: 'Max' }] },
                  m2: { configId: 'thought_level', name: 'Thinking', currentValue: 'high', choices: [{ value: 'high', name: 'High' }, { value: 'max', name: 'Max' }] },
                },
              },
            },
          },
        }}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )
    const loadedEffort = screen.getByRole('combobox', { name: '替补 · r1 思考等级' }) as HTMLSelectElement
    expect(Array.from(loadedEffort.options).map(option => option.value)).toEqual(['', 'high', 'max'])
    expect(within(loadedEffort.closest('.dwa-field') as HTMLElement).queryByRole('button', { name: '获取等级' })).toBeNull()
    await act(async () => { fireEvent.change(loadedEffort, { target: { value: 'max' } }) })
    expect(patch).toHaveBeenLastCalledWith({
      dispatch: {
        roles: [{
          id: 'r1',
          name: '开发',
          primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'max' },
          backup: { channel: 'acp', agentId: 'cb', model: 'm2', effort: 'max' },
        }],
      },
    })
  })

  it('keeps effort and mode selects with detect hints when the catalog is unread, and flags observed-empty axes', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const probeModels = vi.fn(async () => undefined)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
    })
    const store = { ...mocks, probeModels } as unknown as AcpStore
    const settings: AssistantSettings = {
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      dispatch: {
        roles: [{
          id: 'r1',
          name: '开发',
          primary: { channel: 'acp', agentId: 'cb', model: 'm1', effort: 'high', mode: 'legacy' },
        }],
      },
    }
    const { rerender } = render(
      <AssistantDispatchSettings acp={store} ui={ui} settings={settings} saving={false} patch={patch} />,
    )
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /开发/ })) })
    expect(screen.queryByRole('textbox', { name: '主力 · r1 思考等级' })).toBeNull()
    const select = screen.getByRole('combobox', { name: '主力 · r1 思考等级' }) as HTMLSelectElement
    // A kept value has no staleness evidence while the catalog is unread.
    expect(Array.from(select.options).map(option => option.textContent)).toEqual(['跟随进程默认', 'high'])
    const field = select.closest('.dwa-field') as HTMLElement
    expect(within(field).getByText('尚未读取模型目录，先点上方「检测模型」获取可选等级。')).toBeTruthy()
    expect(within(field).queryByRole('button', { name: '获取等级' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: '主力 · r1 模式' })).toBeNull()
    const modeSelect = screen.getByRole('combobox', { name: '主力 · r1 模式' }) as HTMLSelectElement
    expect(Array.from(modeSelect.options).map(option => option.textContent)).toEqual(['跟随进程默认', 'legacy'])
    const modeField = modeSelect.closest('.dwa-field') as HTMLElement
    expect(within(modeField).getByText('尚未读取模型目录，先点上方「检测模型」获取可选模式。')).toBeTruthy()
    const modelField = screen.getByRole('textbox', { name: '主力 · r1 模型' }).closest('.dwa-field') as HTMLElement
    await act(async () => { fireEvent.click(within(modelField).getByRole('button', { name: '检测模型' })) })
    expect(probeModels).toHaveBeenCalledWith('cb')

    // Read catalog, but the selected model was observed WITHOUT a thought axis:
    // the kept effort is marked stale and no fetch gesture is offered.
    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={{
          ...ui,
          modelCatalogs: {
            cb: {
              agentId: 'cb',
              updatedAt: 1,
              catalog: {
                model: { configId: 'model', name: 'Model', currentValue: 'm1', choices: [{ value: 'm1', name: 'M1' }] },
                thoughtByModel: { m1: null },
              },
            },
          },
        }}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )
    const staleSelect = screen.getByRole('combobox', { name: '主力 · r1 思考等级' }) as HTMLSelectElement
    expect(Array.from(staleSelect.options).map(option => option.textContent)).toEqual(['跟随进程默认', 'high（已失效）'])
    const staleField = staleSelect.closest('.dwa-field') as HTMLElement
    expect(within(staleField).getByText('等级已失效')).toBeTruthy()
    expect(within(staleField).queryByRole('button', { name: '获取等级' })).toBeNull()
    const staleModeSelect = screen.getByRole('combobox', { name: '主力 · r1 模式' }) as HTMLSelectElement
    expect(Array.from(staleModeSelect.options).map(option => option.textContent)).toEqual(['跟随进程默认', 'legacy（已失效）'])
    const staleModeField = staleModeSelect.closest('.dwa-field') as HTMLElement
    expect(within(staleModeField).getByText('模式已失效')).toBeTruthy()
    expect(within(staleModeField).queryByText('该智能体未提供可选模式。')).toBeNull()
  })

  it('keeps mode a select, explains an agent with no modes, and writes a picked mode', async () => {
    const patch = vi.fn(async (_next: AssistantSettingsPatch) => true)
    const { ui, mocks } = makeFakeStore({
      agents: [
        { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
      ],
      modelCatalogs: {
        cb: {
          agentId: 'cb',
          updatedAt: 1,
          catalog: {
            model: { configId: 'model', name: 'Model', currentValue: 'm1', choices: [{ value: 'm1', name: 'M1' }] },
          },
        },
      },
    })
    const store = { ...mocks, probeModels: vi.fn(async () => undefined) } as unknown as AcpStore
    const settings: AssistantSettings = {
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      dispatch: {
        roles: [{
          id: 'r1',
          name: '开发',
          primary: { channel: 'acp', agentId: 'cb', model: 'm1' },
        }],
      },
    }
    const { rerender } = render(
      <AssistantDispatchSettings acp={store} ui={ui} settings={settings} saving={false} patch={patch} />,
    )
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /开发/ })) })
    expect(screen.queryByRole('textbox', { name: '主力 · r1 模式' })).toBeNull()
    const select = screen.getByRole('combobox', { name: '主力 · r1 模式' }) as HTMLSelectElement
    expect(Array.from(select.options).map(option => option.value)).toEqual([''])
    const field = select.closest('.dwa-field') as HTMLElement
    expect(within(field).getByText('该智能体未提供可选模式。')).toBeTruthy()

    rerender(
      <AssistantDispatchSettings
        acp={store}
        ui={{
          ...ui,
          modelCatalogs: {
            cb: {
              agentId: 'cb',
              updatedAt: 2,
              catalog: {
                ...ui.modelCatalogs.cb.catalog,
                mode: {
                  configId: 'mode', name: 'Mode', currentValue: 'plan',
                  choices: [{ value: 'plan', name: 'Plan' }, { value: 'bypass', name: 'Bypass Permissions' }],
                },
              },
            },
          },
        }}
        settings={settings}
        saving={false}
        patch={patch}
      />,
    )
    const loaded = screen.getByRole('combobox', { name: '主力 · r1 模式' }) as HTMLSelectElement
    expect(Array.from(loaded.options).map(option => option.value)).toEqual(['', 'plan', 'bypass'])
    expect(within(loaded.closest('.dwa-field') as HTMLElement).queryByText('该智能体未提供可选模式。')).toBeNull()
    await act(async () => { fireEvent.change(loaded, { target: { value: 'bypass' } }) })
    expect(patch).toHaveBeenLastCalledWith({
      dispatch: {
        roles: [{
          id: 'r1',
          name: '开发',
          primary: { channel: 'acp', agentId: 'cb', model: 'm1', mode: 'bypass' },
        }],
      },
    })
  })
})
