// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AssistantSettingsTab } from '../src/client/assistant-settings-tab.tsx'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage, closeAcpSettingsDialog } from '../src/client/acp-ui.tsx'
import { advisorAcpChoices } from '../src/client/advisor-summary-view.ts'
import { choiceLabel, resolvedAxisDefaultLabel } from '../src/client/panel/subagent-defaults.tsx'
import type { AcpStore, UiState } from '../src/client/store.ts'
import { makeFakeStore } from './assistant-ui-harness.ts'

afterEach(() => {
  cleanup()
  closeAcpSettingsDialog()
  vi.restoreAllMocks()
})

function stubPopupGeometry(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    x: 20,
    y: 40,
    top: 40,
    left: 20,
    right: 240,
    bottom: 74,
    width: 220,
    height: 34,
    toJSON: () => ({}),
  }))
}

describe('Assistant settings shared selector reuse', () => {
  it('marks the NTR assistant settings section with the shared BETA badge', () => {
    const { acp, ui } = makeFakeStore({})
    render(<AssistantSettingsTab acp={acp} ui={ui} />)
    const heading = screen.getByRole('heading', { level: 3, name: /^NTR 助理/ })
    expect(within(heading).getByText('BETA').className).toContain('ntr-beta-badge')
    expect(within(heading).getByText('该功能处于测试阶段，无法保证稳定性')).toBeTruthy()
  })

  it('distinguishes same-name ACP variants via SearchableSelect, uses currentModel effort fallback, and localizes presets', async () => {
    stubPopupGeometry()
    const { acp, ui, mocks } = makeFakeStore(
      {
        agents: [
          { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
        advisorPresets: [
          { id: 'standard', isDefault: true },
        ],
        seatCatalogs: {
          cb: {
            agentId: 'cb',
            probed: true,
            currentModel: { id: 'cb@hy4flash-free', value: 'hy4flash-free', name: 'Hy4.1 flash' },
            variants: [
              { id: 'cb@hy4flash', name: 'Hy4.1 flash', description: 'x0.03 credits' },
              { id: 'cb@hy4flash-free', name: 'Hy4.1 flash', description: 'x0.00 credits' },
              { id: 'cb@hy4flash-free', name: 'Hy4.1 flash', description: 'duplicate id' },
            ],
            // Intentionally omit reasoningByModel so reasoningForModel must fall back to currentModel -> reasoning.
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High' },
              ],
            },
          },
        },
      },
      {
        settings: {
          sidebarPanelEnabled: true,
          floatingOrbEnabled: false,
          channel: 'acp',
          overrideAgentId: 'cb',
          overrideModel: 'hy4flash-free',
        },
      },
    )
    const storeWithLoad = {
      ...mocks,
      loadAgentCatalog: vi.fn(async () => undefined),
      probeModels: vi.fn(async () => undefined),
      assistant: {
        ...mocks.assistant,
        memoryList: vi.fn(async () => ({ global: { exists: false, bytes: 0, hasBackup: false }, projects: [] })),
        memoryRead: vi.fn(async () => ({ scope: 'global', exists: false, content: '', bytes: 0, hasBackup: false })),
      },
    } as unknown as AcpStore

    render(<AssistantSettingsTab acp={storeWithLoad} ui={ui} />)

    // Closed trigger keeps description so same-name variant is identifiable immediately.
    const modelTrigger = screen.getByRole('button', { name: '模型覆盖: Hy4.1 flash · x0.00 credits' })
    await act(async () => { fireEvent.click(modelTrigger) })

    const rows = screen.getAllByRole('menuitemradio', { name: /Hy4\.1 flash/ })
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('x0.03 credits')).toBeTruthy()
    expect(within(rows[1]).getByText('x0.00 credits')).toBeTruthy()
    await act(async () => { fireEvent.click(rows[0]) })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ overrideModel: 'hy4flash' })

    // Reasoning effort uses currentModel fallback and CodeBuddy localized wording.
    const effortSelect = screen.getByRole('combobox', { name: '推理等级' }) as HTMLSelectElement
    expect(within(effortSelect).getByRole('option', { name: '低' })).toBeTruthy()
    expect(within(effortSelect).getByRole('option', { name: '高' })).toBeTruthy()

    // Standalone DSH native defaults card is retired; the role-based roster owns both ACP and native.
    expect(screen.queryByRole('group', { name: '默认派发通道' })).toBeNull()
    expect(screen.queryByText('DSH 原生派发默认值')).toBeNull()
    expect(screen.queryByRole('combobox', { name: '默认派发预设' })).toBeNull()
    expect(screen.getByText('项目负责人角色清单')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: '默认派发角色' })).toBeTruthy()
  })

  it('reuses SearchableSelect and reasoningForModel fallback in memory extraction ACP settings', async () => {
    stubPopupGeometry()
    const { ui, mocks } = makeFakeStore(
      {
        agents: [
          { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
        seatCatalogs: {
          cb: {
            agentId: 'cb',
            probed: true,
            currentModel: { id: 'cb@hy4flash-free', value: 'hy4flash-free', name: 'Hy4.1 flash' },
            variants: [
              { id: 'cb@hy4flash', name: 'Hy4.1 flash', description: 'x0.03 credits' },
              { id: 'cb@hy4flash-free', name: 'Hy4.1 flash', description: 'x0.00 credits' },
            ],
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High' },
              ],
            },
          },
        },
      } as Partial<UiState>,
      {
        settings: {
          sidebarPanelEnabled: true,
          floatingOrbEnabled: false,
          memory: {
            enabled: true,
            autoExtract: true,
            extractMode: 'acp',
            extractAcpAgentId: 'cb',
            extractAcpModel: 'hy4flash-free',
          },
        },
      },
    )
    const storeWithMemory = {
      ...mocks,
      loadAgentCatalog: vi.fn(async () => undefined),
      probeModels: vi.fn(async () => undefined),
      assistant: {
        ...mocks.assistant,
        memoryList: vi.fn(async () => ({ global: { exists: false, bytes: 0, hasBackup: false }, projects: [] })),
        memoryRead: vi.fn(async () => ({ scope: 'global', exists: false, content: '', bytes: 0, hasBackup: false })),
      },
    } as unknown as AcpStore

    render(<AssistantSettingsTab acp={storeWithMemory} ui={ui} />)

    const modelTrigger = screen.getByRole('button', { name: '提炼模型: Hy4.1 flash · x0.00 credits' })
    await act(async () => { fireEvent.click(modelTrigger) })
    const rows = screen.getAllByRole('menuitemradio', { name: /Hy4\.1 flash/ })
    expect(rows).toHaveLength(2)
    expect(within(rows[1]).getByText('x0.00 credits')).toBeTruthy()
    await act(async () => { fireEvent.click(rows[1]) })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({
      memory: { extractAcpModel: 'hy4flash-free', extractAcpEffort: 'low' },
    })

    const effortSelect = screen.getByRole('combobox', { name: '提炼思考等级' }) as HTMLSelectElement
    expect(within(effortSelect).getByRole('option', { name: '低' })).toBeTruthy()
    expect(within(effortSelect).getByRole('option', { name: '高' })).toBeTruthy()
  })

  it('splits qoder-agent-acp multiplier metadata inside advisorAcpChoices and avoids duplicate description', () => {
    const choices = advisorAcpChoices(
      {
        agentId: 'qoder',
        probed: true,
        variants: [
          { id: 'qoder@auto', name: 'Auto · system · 0.3×' },
          { id: 'qoder@dup', name: 'Fast · system · 0.6×', description: '0.6×' },
          { id: 'qoder@ultimate', name: 'Ultimate · system · 2×', description: 'Best quality' },
        ],
      },
      'qoder-agent-acp',
    )
    expect(choices).toEqual([
      { model: 'auto', label: 'Auto', trailing: '0.3×' },
      { model: 'dup', label: 'Fast', trailing: '0.6×' },
      { model: 'ultimate', label: 'Ultimate · 2×', detail: 'Best quality' },
    ])
  })

  it('clears overrideModel/overrideEffort when switching dedicated agent and supports probing and stale states', async () => {
    const { ui, mocks } = makeFakeStore(
      {
        agents: [
          { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
          { id: 'pi', title: 'Pi', command: 'pi-acp', args: [], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
        seatCatalogs: {
          cb: {
            agentId: 'cb',
            probed: true,
            variants: [{ id: 'cb@live-model', name: 'Live Model' }],
            reasoningByModel: {
              'live-model': { efforts: [{ id: 'high', name: 'High' }] },
            },
          },
        },
        probeErrors: { cb: 'probe failed' },
      },
      {
        settings: {
          sidebarPanelEnabled: true,
          floatingOrbEnabled: false,
          channel: 'acp',
          overrideAgentId: 'cb',
          overrideModel: 'live-model',
          overrideEffort: 'max',
        },
      },
    )
    const probeModels = vi.fn(async () => undefined)
    const store = {
      ...mocks,
      loadAgentCatalog: vi.fn(async () => undefined),
      probeModels,
      assistant: {
        ...mocks.assistant,
        memoryList: vi.fn(async () => ({ global: { exists: false, bytes: 0, hasBackup: false }, projects: [] })),
        memoryRead: vi.fn(async () => ({ scope: 'global', exists: false, content: '', bytes: 0, hasBackup: false })),
      },
    } as unknown as AcpStore

    const { rerender } = render(<AssistantSettingsTab acp={store} ui={ui} />)

    expect(screen.getByText(/probe failed/)).toBeTruthy()
    const effortSelect = screen.getByRole('combobox', { name: '推理等级' }) as HTMLSelectElement
    expect(within(effortSelect).getByRole('option', { name: 'max（已失效）' })).toBeTruthy()

    rerender(
      <AssistantSettingsTab
        acp={store}
        ui={{
          ...ui,
          assistant: {
            ...ui.assistant!,
            settings: { ...ui.assistant!.settings, overrideModel: 'gone-model' },
          },
        }}
      />,
    )
    expect(screen.getByText(/所选模型已失效/)).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新目录' })) })
    expect(probeModels).toHaveBeenCalledWith('cb')

    const agentSelect = screen.getByRole('combobox', { name: '专用智能体' })
    await act(async () => { fireEvent.change(agentSelect, { target: { value: 'pi' } }) })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({
      overrideAgentId: 'pi',
      overrideModel: null,
      overrideEffort: null,
    })
  })

  it('uses plain empty-catalog stale wording without asking to pick when probed catalog has no models', () => {
    const { ui, mocks } = makeFakeStore(
      {
        agents: [
          { id: 'cb', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: [], state: 'ready', liveSessions: [] },
        ],
        seatCatalogs: {
          cb: { agentId: 'cb', probed: true, variants: [] },
        },
      },
      {
        settings: {
          sidebarPanelEnabled: true,
          floatingOrbEnabled: false,
          channel: 'acp',
          overrideAgentId: 'cb',
          overrideModel: 'legacy-model',
        },
      },
    )
    const store = {
      ...mocks,
      loadAgentCatalog: vi.fn(async () => undefined),
      probeModels: vi.fn(async () => undefined),
      assistant: {
        ...mocks.assistant,
        memoryList: vi.fn(async () => ({ global: { exists: false, bytes: 0, hasBackup: false }, projects: [] })),
        memoryRead: vi.fn(async () => ({ scope: 'global', exists: false, content: '', bytes: 0, hasBackup: false })),
      },
    } as unknown as AcpStore

    render(<AssistantSettingsTab acp={store} ui={ui} />)
    expect(screen.getByLabelText('模型覆盖')).toBeTruthy()
    expect(screen.getByText(/可清空或填写其他模型 ID/)).toBeTruthy()
  })

  it('defaults the channel to native and reminds users when switching to ACP', async () => {
    const { acp, ui, mocks } = makeFakeStore({ agents: [] }, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
    })
    render(<AssistantSettingsTab acp={acp} ui={ui} />)
    const channelGroup = screen.getByRole('group', { name: '助理通道' })
    expect(within(channelGroup).getAllByRole('button').map(button => button.textContent)).toEqual(['DSH 原生模型', 'ACP 智能体'])
    expect(within(channelGroup).getByRole('button', { name: 'DSH 原生模型' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(channelGroup).getByRole('button', { name: 'ACP 智能体' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByText(/原生模型通道的体验更完整/)).toBeNull()
    await act(async () => { fireEvent.click(within(channelGroup).getByRole('button', { name: 'ACP 智能体' })) })
    expect(mocks.assistant.updateSettings).toHaveBeenCalledWith({ channel: 'acp' })
  })

  it('shows the native-channel reminder and empty-roster hint when ACP is selected', () => {
    const { acp, ui } = makeFakeStore({ agents: [] }, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' },
    })
    render(<AssistantSettingsTab acp={acp} ui={ui} />)
    const channelGroup = screen.getByRole('group', { name: '助理通道' })
    expect(within(channelGroup).getByRole('button', { name: 'ACP 智能体' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/原生模型通道的体验更完整/).closest('.dwa-tip')).not.toBeNull()
    expect(screen.getByText('还没有可用的 ACP 智能体')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '去添加智能体' }))
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('agents')
    closeAcpSettingsDialog()
  })

  it('folds the advanced groups on first run and opens them once the assistant has run', () => {
    const { acp, ui } = makeFakeStore({}, {
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      messages: [],
    })
    const { rerender } = render(<AssistantSettingsTab acp={acp} ui={ui} />)
    const details = screen.getByText('高级设置：任务派发 · 上下文与成本控制 · 长期记忆').closest('details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    rerender(
      <AssistantSettingsTab
        acp={acp}
        ui={{
          ...ui,
          assistant: {
            ...ui.assistant!,
            messages: [{ id: 'm-1', role: 'assistant', text: 'hi', createdAt: 1, status: 'done' }],
          },
        }}
      />,
    )
    expect(details.open).toBe(true)
  })

  it('keeps qoder-agent-acp subagent default and choice labels consistent without system marker or duplicate trailing', () => {
    expect(choiceLabel({ value: 'auto', name: 'Auto · system · 0.3×', description: '0.3×' }, 'qoder-agent-acp')).toBe('Auto · 0.3×')
    expect(
      resolvedAxisDefaultLabel(
        {
          model: {
            configId: 'model',
            name: 'Model',
            currentValue: 'auto',
            choices: [{ value: 'auto', name: 'Auto · system · 0.3×', description: '0.3×' }],
          },
        },
        'model',
        undefined,
        'qoder-agent-acp',
      ),
    ).toEqual({ text: 'Auto · 0.3×', listed: true })
  })
})
