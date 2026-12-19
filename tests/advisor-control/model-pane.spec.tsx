// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AcpAdvisorSettings, AgentCatalogResult, AgentView } from '../../src/protocol.ts'
import {
  NO_MODEL_SETTINGS,
  ON_DEFAULT,
  backToRoot,
  drillModel,
  mount,
  openCard,
  session,
  setPayloads,
  setupAdvisorHarness,
  switchOf,
  switchPressed,
} from '../advisor-control-harness.tsx'

setupAdvisorHarness()

describe('AdvisorControl session settings card', () => {
  it('keeps stale hints on the root and moves fallback detail into the model pane', async () => {
    const settings: AcpAdvisorSettings = {
      ...ON_DEFAULT,
      model: { provider: 'gone', model: 'lost' },
      fallbacks: [
        { provider: 'p', model: 'm' },
        { provider: 'gone2', model: 'lost2' },
      ],
    }
    const { calls } = await mount({
      session: session(),
      settings,
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    const card = await openCard(trigger)
    expect(within(card).getByText(/gone \/ lost（已失效）/)).toBeTruthy()
    expect(within(card).getByText(/所选模型已失效/)).toBeTruthy()
    expect(within(card).queryByText(/另有 2 个兜底/)).toBeNull()
    expect(within(card).queryByText('宿主已不再提供该模型，请重新选择。')).toBeNull()
    expect(within(card).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()

    // The raw stale primary, its detail and the fallback summary live in the model pane.
    const pane = await drillModel(card)
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    const menu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).getByRole('menuitemradio', { name: /gone\/lost（已失效）/ })).toBeTruthy()
    expect(within(pane).getByText('宿主已不再提供该模型，请重新选择。')).toBeTruthy()
    expect(within(pane).getByText('另有 2 个兜底（1 个已失效）')).toBeTruthy()
    expect(calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
  })

  it('keeps the uncached-catalog hint in the model pane without marking the model stale', async () => {
    const { calls } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: null,
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    expect(within(card).getByText('p / m')).toBeTruthy()
    expect(within(card).queryByText(/（已失效）/)).toBeNull()
    expect(within(card).queryByRole('status')).toBeNull()
    expect(within(card).queryByText(/模型目录尚未读取或读取失败/)).toBeNull()
    const pane = await drillModel(card)
    expect(within(pane).getByText(/模型目录尚未读取或读取失败/)).toBeTruthy()
    expect(within(pane).queryByText(/（已失效）/)).toBeNull()
    expect(setPayloads(calls)).toEqual([])
  })

  it('lets an unconfigured conversation enable the advisor and pick a native session model without a global model', async () => {
    const { calls } = await mount({
      session: session({ configured: false, enabled: false, recorded: true, sessionEnabled: false }),
      settings: NO_MODEL_SETTINGS,
      models: [{ provider: 'a', providerName: 'Alpha', model: 'a1', name: 'Alpha One' }],
    })
    const trigger = screen.getByRole('button', { name: '顾问（未配置）' })
    expect(trigger.getAttribute('data-advisor')).toBe('unconfigured')
    const card = await openCard(trigger)
    expect(within(card).getByText(/尚未配置顾问/)).toBeTruthy()
    expect(switchOf(card).getAttribute('title')).toBe('本会话开关')
    const modelButton = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(modelButton).getByText('跟随全局默认')).toBeTruthy()
    expect(within(modelButton).getByText('模型未配置', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(switchOf(card).getAttribute('aria-checked')).toBe('false')

    await act(async () => { fireEvent.click(switchOf(card)) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: true }])
    expect(trigger.getAttribute('data-advisor')).toBe('unconfigured')

    const pane = await drillModel(screen.getByRole('dialog', { name: '顾问' }))
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    const menu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).getByRole('group', { name: 'Alpha' })).toBeTruthy()
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Alpha One' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', enabled: true },
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'a', model: 'a1' } } },
    ])
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    const root = screen.getByRole('dialog', { name: '顾问' })
    expect(within(root).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    const updated = within(root).getByRole('button', { name: '本会话顾问模型' })
    expect(within(updated).getByText('本会话选择')).toBeTruthy()
    expect(within(updated).getByText('Alpha One', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(calls.some(call => call.endpoint === 'ui/advisor-set')).toBe(false)
    expect(calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
  })

  it('selects, clears and restores a native session model without closing the card or calling setSettings', async () => {
    const { calls, sessions } = await mount({
      session: session({ configured: false, enabled: true, recorded: true, sessionEnabled: true }),
      settings: NO_MODEL_SETTINGS,
      models: [
        { provider: 'a', providerName: 'Alpha', model: 'a1', name: 'Alpha One' },
        { provider: 'b', providerName: 'Beta', model: 'b1', name: 'Beta One' },
      ],
    })
    const trigger = screen.getByRole('button', { name: '顾问（未配置）' })
    let card = await openCard(trigger)
    let pane = await drillModel(card)
    const menu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Alpha', 'Beta'])
    expect(within(pane).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Alpha One' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'a', model: 'a1' } } },
    ])
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    let summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('Alpha One', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()

    // Closing and reopening keeps the selected model and lands back on the root.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    card = await openCard(trigger)
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('Alpha One', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()

    // Model-pane-only details: restore-follow-global is a plain button plus the no-fallback note.
    pane = await drillModel(card)
    expect(within(pane).getByText('本会话选择不使用全局兜底模型。')).toBeTruthy()
    expect(within(pane).getByRole('button', { name: '恢复跟随全局' })).toBeTruthy()
    expect(within(pane).queryByRole('menuitem', { name: '恢复跟随全局' })).toBeNull()

    // Clearing the session model leaves the session route explicit but unconfigured.
    await act(async () => { fireEvent.click(within(pane).getByRole('menuitem', { name: '未选择（本会话未配置）' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'a', model: 'a1' } } },
      { dshSessionId: 'chat-1', route: { channel: 'native' } },
    ])
    expect(trigger.getAttribute('data-advisor')).toBe('unconfigured')
    card = screen.getByRole('dialog', { name: '顾问' })
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('模型未配置', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(sessions.get('chat-1')?.sessionRoute).toEqual({ channel: 'native' })
    expect(sessions.get('chat-1')?.configured).toBe(false)

    // Restoring follow-global clears only the route axis.
    pane = await drillModel(card)
    expect(within(pane).getByRole('button', { name: '恢复跟随全局' })).toBeTruthy()
    await act(async () => { fireEvent.click(within(pane).getByRole('button', { name: '恢复跟随全局' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'a', model: 'a1' } } },
      { dshSessionId: 'chat-1', route: { channel: 'native' } },
      { dshSessionId: 'chat-1', route: null },
    ])
    expect(Object.keys(setPayloads(calls)[2] as Record<string, unknown>)).not.toContain('enabled')
    card = screen.getByRole('dialog', { name: '顾问' })
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('跟随全局默认')).toBeTruthy()
    expect(within(summary).getByText('模型未配置', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()
    expect(switchPressed(card, '开')).toBe(true)
    expect(calls.some(call => call.endpoint === 'ui/advisor-set')).toBe(false)
    expect(calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
  })

  it('switches channel to ACP in the model pane, loads only the cached catalog, and picks an ACP agent and model', async () => {
    const cbCatalog: AgentCatalogResult = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [
        { id: 'cb@deepseek-v3', name: 'DeepSeek V3' },
        { id: 'cb@claude-sonnet-4', name: 'Claude Sonnet 4' },
      ],
      currentModel: { value: 'deepseek-v3', name: 'DeepSeek V3' },
      probed: true,
      updatedAt: 1,
    }
    const { calls, store } = await mount({
      session: session({ configured: false, enabled: true, recorded: true, sessionEnabled: true }),
      settings: NO_MODEL_SETTINGS,
      agents: [
        { id: 'cb', title: 'CodeBuddy' } as AgentView,
        { id: 'pi', title: 'pi' } as AgentView,
      ],
      catalogs: { cb: cbCatalog },
    })
    expect(store.getSnapshot().agents.map(agent => agent.id)).toEqual(['cb', 'pi'])
    const trigger = screen.getByRole('button', { name: '顾问（未配置）' })
    const card = await openCard(trigger)
    let pane = await drillModel(card)
    const channelGroup = within(pane).getByRole('group', { name: '本会话顾问通道' })
    expect(within(channelGroup).getByRole('button', { name: '原生模型' }).getAttribute('aria-pressed')).toBe('true')
    await act(async () => { fireEvent.click(within(channelGroup).getByRole('button', { name: 'ACP agent' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'acp' } },
    ])
    // Switching channel stays in the model pane with the old selection cleared.
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    expect(within(pane).getByRole('group', { name: '本会话顾问通道' })).toBeTruthy()
    expect(within(pane).getByRole('combobox', { name: '本会话 ACP 顾问 agent' })).toBeTruthy()

    // The ACP-specific unconfigured note stays on the root.
    const unconfiguredRoot = await backToRoot(pane)
    expect(unconfiguredRoot.textContent).toContain('尚未配置顾问：请选择 ACP agent 与模型')
    pane = await drillModel(unconfiguredRoot)
    const agentSelect = within(pane).getByRole('combobox', { name: '本会话 ACP 顾问 agent' }) as HTMLSelectElement
    expect(within(agentSelect).getByRole('option', { name: 'CodeBuddy (cb)' })).toBeTruthy()
    await act(async () => { fireEvent.change(agentSelect, { target: { value: 'cb' } }) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'acp' } },
      { dshSessionId: 'chat-1', route: { channel: 'acp', acp: { agentId: 'cb' } } },
    ])
    expect(calls).toContainEqual({ endpoint: 'agent/catalog', payload: { agentId: 'cb' } })
    expect(calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
    // Changing the agent stays in the model pane.
    expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()

    await waitFor(() => {
      expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '本会话 ACP 顾问模型' })).toBeTruthy()
    })
    const acpMenu = within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '本会话 ACP 顾问模型' })
    expect(within(acpMenu).getByRole('group', { name: 'CodeBuddy' })).toBeTruthy()
    expect(within(acpMenu).getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['DeepSeek V3', 'Claude Sonnet 4'])
    await act(async () => { fireEvent.click(within(acpMenu).getByRole('menuitemradio', { name: 'DeepSeek V3' })) })
    // The model value is the variant choice, not the composite `agent@choice` id.
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'acp' } },
      { dshSessionId: 'chat-1', route: { channel: 'acp', acp: { agentId: 'cb' } } },
      { dshSessionId: 'chat-1', route: { channel: 'acp', acp: { agentId: 'cb', model: 'deepseek-v3' } } },
    ])
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    let root = screen.getByRole('dialog', { name: '顾问' })
    expect(within(root).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    let summary = within(root).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('ACP · CodeBuddy', { selector: '.ntr-advisor-pop-summary-channel' })).toBeTruthy()
    expect(within(summary).getByText('DeepSeek V3', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()

    // Clearing the model keeps the explicit ACP route and turns the session unconfigured again.
    pane = await drillModel(root)
    await act(async () => { fireEvent.click(within(pane).getByRole('menuitem', { name: '未选择（本会话未配置）' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'acp' } },
      { dshSessionId: 'chat-1', route: { channel: 'acp', acp: { agentId: 'cb' } } },
      { dshSessionId: 'chat-1', route: { channel: 'acp', acp: { agentId: 'cb', model: 'deepseek-v3' } } },
      { dshSessionId: 'chat-1', route: { channel: 'acp', acp: { agentId: 'cb' } } },
    ])
    expect(trigger.getAttribute('data-advisor')).toBe('unconfigured')
    root = screen.getByRole('dialog', { name: '顾问' })
    summary = within(root).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('模型未配置', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(calls.some(call => call.endpoint === 'ui/advisor-set')).toBe(false)
  })

  it('shows the ACP catalog description (credit multiplier) on model rows and matches it in the search', async () => {
    const catalog: AgentCatalogResult = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [
        { id: 'cb@hy4flash-free', name: 'Hy4 flash', description: 'x0.00 credits' },
        { id: 'cb@hy4flash', name: 'Hy4 flash', description: 'x0.03 credits' },
      ],
      currentModel: { value: 'hy4flash-free', name: 'Hy4 flash', description: 'x0.00 credits' },
      probed: true,
      updatedAt: 1,
    }
    const route = { channel: 'acp' as const, acp: { agentId: 'cb', model: 'hy4flash' } }
    await mount({
      session: session({ sessionRoute: route, route, configured: true }),
      settings: NO_MODEL_SETTINGS,
      agents: [{ id: 'cb', title: 'CodeBuddy' } as AgentView],
      catalogs: { cb: catalog },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    // The root summary names the model in force with the agent's description,
    // so two same-name variants stay distinguishable before drilling in.
    const summaryRow = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summaryRow).getByText('Hy4 flash · x0.03 credits', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    const pane = await drillModel(card)
    let menu = within(pane).getByRole('menu', { name: '本会话 ACP 顾问模型' })
    // Same-name variants differ only by the agent's own description; it must be
    // readable on the row itself, not hover-only, or the advisor cannot be priced.
    const rows = within(menu).getAllByRole('menuitemradio')
    expect(rows).toHaveLength(2)
    expect(rows.map(row => within(row).getByText(/credits$/).textContent)).toEqual(['x0.00 credits', 'x0.03 credits'])
    const search = within(pane).getByRole('searchbox', { name: '搜索菜单项' })
    await act(async () => { fireEvent.change(search, { target: { value: '0.03' } }) })
    menu = within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '本会话 ACP 顾问模型' })
    const narrowed = within(menu).getAllByRole('menuitemradio')
    expect(narrowed).toHaveLength(1)
    expect(within(narrowed[0]).getByText('x0.03 credits')).toBeTruthy()
  })

  it('shows ACP stale hints on the root and missing-catalog hints in the model pane without probing or spawning', async () => {
    const staleCatalog: AgentCatalogResult = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [{ id: 'cb@new-model', name: 'New Model' }],
      currentModel: { value: 'new-model', name: 'New Model' },
      probed: true,
      updatedAt: 1,
    }
    const stale = await mount({
      session: session({
        sessionRoute: { channel: 'acp', acp: { agentId: 'cb', model: 'old-model' } },
        route: { channel: 'acp', acp: { agentId: 'cb', model: 'old-model' } },
        configured: true,
      }),
      settings: { ...NO_MODEL_SETTINGS, nativeDefaultEnabled: true },
      agents: [{ id: 'cb', title: 'CodeBuddy' } as AgentView],
      catalogs: { cb: staleCatalog },
    })
    const staleTrigger = screen.getByRole('button', { name: /^顾问/ })
    expect(staleTrigger.getAttribute('data-advisor')).toBe('on')
    const staleCard = await openCard(staleTrigger)
    expect(within(staleCard).getByText('ACP · CodeBuddy')).toBeTruthy()
    expect(within(staleCard).getByText(/old-model（已失效）/)).toBeTruthy()
    expect(within(staleCard).getByText(/所选 ACP 模型已失效/)).toBeTruthy()
    const stalePane = await drillModel(staleCard)
    const staleMenu = within(stalePane).getByRole('menu', { name: '本会话 ACP 顾问模型' })
    expect(within(staleMenu).getByRole('menuitemradio', { name: /old-model（已失效）/ })).toBeTruthy()
    expect(stale.calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
    expect(stale.calls.some(call => call.endpoint === 'agent/catalog')).toBe(true)
    cleanup()

    const missingCatalog: AgentCatalogResult = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [],
      probed: false,
    }
    const missing = await mount({
      session: session({
        sessionRoute: { channel: 'acp', acp: { agentId: 'ghost' } },
        route: { channel: 'acp', acp: { agentId: 'ghost' } },
        configured: false,
      }),
      settings: { ...NO_MODEL_SETTINGS, nativeDefaultEnabled: true },
      agents: [{ id: 'cb', title: 'CodeBuddy' } as AgentView],
      catalogs: { cb: missingCatalog },
    })
    const missingTrigger = screen.getByRole('button', { name: /^顾问/ })
    const missingCard = await openCard(missingTrigger)
    expect(within(missingCard).getByText(/尚未配置顾问/)).toBeTruthy()
    expect(within(missingCard).queryByRole('combobox', { name: '本会话 ACP 顾问 agent' })).toBeNull()
    let pane = await drillModel(missingCard)
    expect(within(pane).getByText('所选 ACP 顾问 agent 未在已配置列表中。')).toBeTruthy()
    const missingAgentSelect = within(pane).getByRole('combobox', { name: '本会话 ACP 顾问 agent' }) as HTMLSelectElement
    await act(async () => { fireEvent.change(missingAgentSelect, { target: { value: 'cb' } }) })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '顾问' }).textContent).toContain('宿主尚未缓存该 agent 的模型目录')
    })
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.textContent).toContain('只读取缓存，不会启动 agent')
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    expect(missing.calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
    expect(missing.calls).toContainEqual({ endpoint: 'agent/catalog', payload: { agentId: 'cb' } })
  })
})
