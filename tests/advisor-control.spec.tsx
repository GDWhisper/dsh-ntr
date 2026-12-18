// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AdvisorControl } from '../src/client/advisor-control.tsx'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage } from '../src/client/acp-ui.tsx'
import type {
  AcpAdvisorSessionRoute,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AgentCatalogResult,
  AgentView,
} from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'
import {
  NO_MODEL_SETTINGS,
  OFF_DEFAULT,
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
  triggerOf,
} from './advisor-control-harness.tsx'

setupAdvisorHarness()

describe('AdvisorControl visibility', () => {
  it('stays hidden when the host marks the session ineligible', async () => {
    const { container } = await mount({ session: session({ eligible: false, configured: false }) })
    expect(container.textContent).toBe('')
  })

  it('hides both native and NTR conversations when the global advisor is hidden', async () => {
    for (const ntr of [false, true]) {
      const { container, unmount } = await mount({
        session: session({ visible: true, ...(ntr ? { ntr: true as const } : {}) }),
        settings: { ...ON_DEFAULT, showNativeControl: false },
      })
      expect(container.textContent).toBe('')
      unmount()
    }
    for (const ntr of [false, true]) {
      const { container, unmount } = await mount({
        session: session({ visible: true, ...(ntr ? { ntr: true as const } : {}) }),
        settings: { ...ON_DEFAULT, enabled: false },
      })
      expect(container.textContent).toBe('')
      unmount()
    }
  })

  it('hides NTR conversations when the host answer says the master switch is off (older host)', async () => {
    for (const ntr of [false, true]) {
      const { container, unmount } = await mount({
        session: session({ visible: true, masterEnabled: false, ...(ntr ? { ntr: true as const } : {}) }),
        settings: null,
      })
      expect(container.textContent).toBe('')
      unmount()
    }
  })

  it('shows default-off conversations as visible off, and lets the card switch them on', async () => {
    const { container, calls } = await mount({
      session: session({ visible: false, enabled: false, configured: true }),
      settings: OFF_DEFAULT,
    })
    const trigger = triggerOf(container)
    expect(trigger.getAttribute('data-advisor')).toBe('off')
    expect(trigger.textContent).toContain('关')
    const card = await openCard(trigger)
    expect(within(card).queryByText('使用全局开关')).toBeNull()
    expect(within(card).queryByText(/跟随默认/)).toBeNull()
    const sw = switchOf(card)
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(sw.getAttribute('title')).toBe('使用全局开关')

    await act(async () => { fireEvent.click(sw) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: true }])
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    const current = screen.getByRole('dialog', { name: '顾问' })
    expect(switchOf(current).getAttribute('aria-checked')).toBe('true')
    expect(switchOf(current).getAttribute('title')).toBe('本会话开关')
  })

  it('keeps visibility unified across live ACP-mode switches (no native/NTR split)', async () => {
    const { store, container } = await mount({
      session: session({ visible: false, ntr: true }),
      settings: ON_DEFAULT,
    })
    expect(triggerOf(container)).toBeTruthy()
    await act(async () => { store.noteAcpMode('chat-1', false) })
    expect(triggerOf(container)).toBeTruthy()
    await act(async () => { store.noteAcpMode('chat-1', true) })
    expect(triggerOf(container)).toBeTruthy()
  })
})

describe('AdvisorControl session settings card', () => {
  it('opens the compact root with a sliding switch and a drill-in model summary', async () => {
    const { calls } = await mount({ session: session(), settings: ON_DEFAULT })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    expect(trigger.textContent).toContain('开')
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()

    const card = await openCard(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(card.id)
    expect(setPayloads(calls)).toEqual([])
    const modelButton = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(modelButton).getByText('原生模型', { selector: '.ntr-advisor-pop-summary-channel' })).toBeTruthy()
    expect(within(modelButton).getByText('Model M', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(modelButton).queryByText('本会话选择')).toBeNull()
    expect(within(modelButton).getByText('跟随全局默认')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()
    expect(within(card).queryByText('使用全局开关')).toBeNull()
    const sw = switchOf(card)
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(card.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(sw)

    await act(async () => { fireEvent.click(sw) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: false }])
    expect(trigger.getAttribute('data-advisor')).toBe('off')
    expect(trigger.textContent).toContain('关')
    const current = screen.getByRole('dialog', { name: '顾问' })
    expect(switchOf(current).getAttribute('aria-checked')).toBe('false')
    expect(switchOf(current).getAttribute('title')).toBe('本会话开关')
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()

    await act(async () => { fireEvent.click(switchOf(current)) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', enabled: false },
      { dshSessionId: 'chat-1', enabled: true },
    ])
    expect(trigger.getAttribute('data-advisor')).toBe('on')
  })

  it('shows the effective thinking level badge and picks a session effort from the hover cascade', async () => {
    const { calls, sessions, store } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, reasoningEffort: 'medium' },
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
      modelInfo: { 'p/m': { efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('思考 · medium', { selector: '.ntr-advisor-pop-summary-effort' })).toBeTruthy()
    await waitFor(() => {
      expect(store.getSnapshot().advisorModelInfo?.['p\u0000m']?.efforts).toEqual(['low', 'medium', 'high'])
    })
    await act(async () => { fireEvent.mouseEnter(summary) })
    await waitFor(() => {
      const menu = screen.getByRole('menu', { name: '顾问思考等级' })
      expect(within(menu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([
        '跟随全局默认（medium）', 'low', 'medium', 'high',
      ])
      expect(within(menu).getByRole('menuitemradio', { name: '跟随全局默认（medium）' }).getAttribute('aria-checked')).toBe('true')
    })
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'high' })) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', reasoningEffort: 'high' }])
    expect(sessions.get('chat-1')?.sessionEffort).toBe('high')
    expect(sessions.get('chat-1')?.reasoningEffort).toBe('high')
    expect(screen.queryByRole('menu', { name: '顾问思考等级' })).toBeNull()
    const updatedSummary = within(screen.getByRole('dialog', { name: '顾问' }))
      .getByRole('button', { name: '本会话顾问模型' })
    expect(within(updatedSummary).getByText('思考 · high', { selector: '.ntr-advisor-pop-summary-effort' })).toBeTruthy()
    // Hover again and clear the session override back to the global level.
    await act(async () => { fireEvent.mouseEnter(updatedSummary) })
    const menu2 = screen.getByRole('menu', { name: '顾问思考等级' })
    expect(within(menu2).getByRole('menuitemradio', { name: 'high' }).getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(within(menu2).getByRole('menuitemradio', { name: '跟随全局默认（medium）' })) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', reasoningEffort: 'high' },
      { dshSessionId: 'chat-1', reasoningEffort: null },
    ])
    expect(sessions.get('chat-1')?.sessionEffort).toBeUndefined()
    expect(sessions.get('chat-1')?.reasoningEffort).toBe('medium')
    // Keyboard: ArrowRight opens the cascade, Escape closes it without closing the card.
    const afterClear = within(screen.getByRole('dialog', { name: '顾问' }))
      .getByRole('button', { name: '本会话顾问模型' })
    await act(async () => { fireEvent.keyDown(afterClear, { key: 'ArrowRight' }) })
    const keyboardMenu = screen.getByRole('menu', { name: '顾问思考等级' })
    await waitFor(() => { expect(keyboardMenu.contains(document.activeElement)).toBe(true) })
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('menu', { name: '顾问思考等级' })).toBeNull()
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()
    expect(document.activeElement).toBe(afterClear)
  })

  it('resolves ACP advisor thinking levels from the cached agent catalog', async () => {
    const { calls, store } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, channel: 'acp', acp: { agentId: 'cb', model: 'm1' } },
      agents: [{ id: 'cb', title: 'CodeBuddy' } as AgentView],
      catalogs: {
        cb: {
          agentId: 'cb', base: { id: 'cb', name: 'CodeBuddy' }, probed: true,
          variants: [{ id: 'cb@m1', name: 'First Model' }],
          reasoningByModel: {
            m1: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
          },
        },
      },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('思考 · 默认', { selector: '.ntr-advisor-pop-summary-effort' })).toBeTruthy()
    await waitFor(() => { expect(store.getSnapshot().seatCatalogs['cb']?.probed).toBe(true) })
    await act(async () => { fireEvent.mouseEnter(summary) })
    await waitFor(() => {
      const menu = screen.getByRole('menu', { name: '顾问思考等级' })
      expect(within(menu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([
        '跟随全局默认（默认）', 'Low', 'High',
      ])
    })
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'High' })) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', reasoningEffort: 'high' }])
    const updated = within(screen.getByRole('dialog', { name: '顾问' }))
      .getByRole('button', { name: '本会话顾问模型' })
    expect(within(updated).getByText('思考 · High', { selector: '.ntr-advisor-pop-summary-effort' })).toBeTruthy()
  })

  it('opens the effort cascade on a touch long press without drilling into the model pane', async () => {
    const { calls, store } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, reasoningEffort: 'medium' },
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
      modelInfo: { 'p/m': { efforts: ['low', 'high'], defaultEffort: 'low' } },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    await waitFor(() => {
      expect(store.getSnapshot().advisorModelInfo?.['p\u0000m']?.efforts).toEqual(['low', 'high'])
    })
    await act(async () => {
      fireEvent.pointerDown(summary, { pointerType: 'touch', clientX: 20, clientY: 30 })
    })
    // Touch long-press must suppress the context menu on the row.
    expect(fireEvent.contextMenu(summary)).toBe(false)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 540)) })
    expect(screen.getByRole('menu', { name: '顾问思考等级' })).toBeTruthy()
    await act(async () => {
      fireEvent.pointerUp(summary, { pointerType: 'touch' })
      fireEvent.click(summary)
    })
    // The release click must not drill into the model pane or close the cascade.
    const current = screen.getByRole('dialog', { name: '顾问' })
    expect(within(current).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()
    expect(within(current).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'high' })) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', reasoningEffort: 'high' }])
    // Moving the finger cancels the pending long press (scroll gesture).
    const row = within(screen.getByRole('dialog', { name: '顾问' }))
      .getByRole('button', { name: '本会话顾问模型' })
    await act(async () => {
      fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 20, clientY: 30 })
      fireEvent.pointerMove(row, { pointerType: 'touch', clientX: 44, clientY: 30 })
      await new Promise(resolve => setTimeout(resolve, 540))
    })
    expect(screen.queryByRole('menu', { name: '顾问思考等级' })).toBeNull()
  })

  it('leaves review activity and pending confirmations out of the settings card', async () => {
    const activity = {
      id: 'event-1', reviewId: '7', sessionId: 'chat-1', at: 1, phase: 'final' as const,
      trigger: 'tool-cadence' as const, sessionKind: 'ntr' as const, outcome: 'advice' as const,
      durationMs: 12, delivery: 'pending_confirmation' as const, advice: 'Restore the range.',
      step: 4, toolCalls: 9,
    }
    const { calls } = await mount({
      session: session({
        sessionId: 'chat-1',
        ntr: true,
        activity: [activity],
        review: { reviewId: '8', startedAt: 1, phase: 'mid', trigger: 'step-cadence', step: 5 },
      }),
      settings: ON_DEFAULT,
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    expect(within(card).queryByText('Restore the range.')).toBeNull()
    expect(within(card).queryByRole('button', { name: '确认后续修正' })).toBeNull()
    expect(within(card).queryByRole('button', { name: '忽略此建议' })).toBeNull()
    expect(within(card).queryByRole('button', { name: '仅停止本次审阅' })).toBeNull()
    expect(within(card).queryByText('审阅记录')).toBeNull()
    expect(within(card).queryByText('待确认建议')).toBeNull()
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '顾问设置' })) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(setPayloads(calls)).toEqual([])
  })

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

  it('restores the switch default and the route override independently through their own panes', async () => {
    const sessionRoute: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p2', model: 'm2' } }
    const { calls, sessions } = await mount({
      session: session({
        enabled: false,
        recorded: true,
        sessionEnabled: false,
        sessionRoute,
        route: sessionRoute,
      }),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('off')
    let card = await openCard(trigger)
    let summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('Model 2', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(switchOf(card).getAttribute('title')).toBe('本会话开关')
    expect(within(card).queryByText('本会话选择不使用全局兜底模型。')).toBeNull()
    expect(within(card).queryByRole('button', { name: '恢复默认开关' })).toBeNull()
    expect(switchOf(card).getAttribute('aria-checked')).toBe('false')

    // Restore the default switch from the mode explanation pane; the route stays explicit.
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' })) })
    let pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).queryAllByText(/本会话开关/).length).toBeGreaterThan(0)
    const restoreDefault = within(pane).getByRole('button', { name: '恢复默认开关' })
    expect(within(pane).queryByRole('menuitem', { name: '恢复默认开关' })).toBeNull()
    await act(async () => { fireEvent.click(restoreDefault) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: null }])
    expect(Object.keys(setPayloads(calls)[0] as Record<string, unknown>)).not.toContain('route')
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(sessionRoute)
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('Model 2', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(switchOf(card).getAttribute('title')).toBe('使用全局开关')
    expect(switchOf(card).getAttribute('aria-checked')).toBe('true')
    expect(trigger.getAttribute('data-advisor')).toBe('on')

    // Restore follow-global from the model pane; the switch default stays untouched.
    pane = await drillModel(card)
    expect(within(pane).getByText('本会话选择不使用全局兜底模型。')).toBeTruthy()
    const restoreRoute = within(pane).getByRole('button', { name: '恢复跟随全局' })
    expect(within(pane).queryByRole('menuitem', { name: '恢复跟随全局' })).toBeNull()
    await act(async () => { fireEvent.click(restoreRoute) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', enabled: null },
      { dshSessionId: 'chat-1', route: null },
    ])
    expect(Object.keys(setPayloads(calls)[1] as Record<string, unknown>)).not.toContain('enabled')
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('跟随全局默认')).toBeTruthy()
    expect(within(summary).getByText('Model M', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()
    expect(switchOf(card).getAttribute('title')).toBe('使用全局开关')
    expect(switchOf(card).getAttribute('aria-checked')).toBe('true')
    expect(sessions.get('chat-1')?.sessionRoute).toBeUndefined()

    // With the switch override gone the explanation pane no longer offers a restore.
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' })) })
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).queryByRole('button', { name: '恢复默认开关' })).toBeNull()
    expect(within(pane).queryAllByText(/使用全局开关/).length).toBeGreaterThan(0)
  })

  it('keeps an explicit session model when global settings change, then restores follow-global', async () => {
    const sessionRoute: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p2', model: 'm2' } }
    const { calls, store, sessions } = await mount({
      session: session({
        enabled: true,
        recorded: true,
        sessionEnabled: true,
        sessionRoute,
        route: sessionRoute,
      }),
      settings: {
        ...ON_DEFAULT,
        model: { provider: 'p1', model: 'm1' },
        fallbacks: [{ provider: 'p1', model: 'm1' }],
      },
      models: [
        { provider: 'p1', model: 'm1', name: 'Global One' },
        { provider: 'p2', model: 'm2', name: 'Session Two' },
        { provider: 'p3', model: 'm3', name: 'Global Three' },
      ],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    let summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('Session Two', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(card).queryByText(/另有/)).toBeNull()

    await act(async () => {
      await store.advisor.setSettings({
        model: { provider: 'p3', model: 'm3' },
        fallbacks: [{ provider: 'p3', model: 'm3' }],
      })
    })
    card = screen.getByRole('dialog', { name: '顾问' })
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('Session Two', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(card).queryByText(/另有/)).toBeNull()
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(sessionRoute)
    expect(setPayloads(calls)).toEqual([])
    expect(calls.some(call => call.endpoint === 'ui/advisor-set')).toBe(true)

    let pane = await drillModel(card)
    await act(async () => { fireEvent.click(within(pane).getByRole('button', { name: '恢复跟随全局' })) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', route: null }])
    card = screen.getByRole('dialog', { name: '顾问' })
    summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('跟随全局默认')).toBeTruthy()
    expect(within(summary).getByText('Global Three', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    // Fallback detail lives in the model pane, not on the root.
    expect(within(card).queryByText(/另有/)).toBeNull()
    pane = await drillModel(card)
    expect(within(pane).getByText('另有 1 个兜底')).toBeTruthy()
    expect(within(pane).queryByText('本会话选择不使用全局兜底模型。')).toBeNull()
  })

  it('serializes a switch and a route pick per session and keeps the card open while both are in flight', async () => {
    let release: (() => void) | undefined
    let firstSet = true
    const { calls, store } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
      intercept: async (endpoint, _payload, next) => {
        if (endpoint === 'session/advisor-set' && firstSet) {
          firstSet = false
          await new Promise<void>(resolve => { release = resolve })
        }
        return next()
      },
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    const card = await openCard(trigger)
    await act(async () => { fireEvent.click(switchOf(card)) })
    expect(setPayloads(calls)).toHaveLength(1)
    let current = screen.getByRole('dialog', { name: '顾问' })
    expect(switchOf(current).getAttribute('aria-disabled')).toBe('true')

    // A route pick while the switch write is pending queues behind it instead of racing it.
    const pane = await drillModel(current)
    const menu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model 2' })) })
    expect(setPayloads(calls)).toHaveLength(1)
    current = screen.getByRole('dialog', { name: '顾问' })
    expect(within(current).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()
    expect(within(current).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()

    await act(async () => { release?.() })
    await waitFor(() => { expect(setPayloads(calls)).toHaveLength(2) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', enabled: false },
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'p2', model: 'm2' } } },
    ])
    const state = store.getSnapshot().advisorSessions['chat-1']
    expect(state?.enabled).toBe(false)
    expect(state?.sessionRoute).toEqual({ channel: 'native', model: { provider: 'p2', model: 'm2' } })
    current = screen.getByRole('dialog', { name: '顾问' })
    const summary = within(current).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('本会话选择')).toBeTruthy()
    expect(within(summary).getByText('Model 2', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(switchOf(current).getAttribute('aria-disabled')).toBeNull()
    expect(trigger.getAttribute('data-advisor')).toBe('off')
  })

  it('pins a picked native model even when it matches the inherited global model', async () => {
    const { calls, store, sessions } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const pane = await drillModel(await openCard(screen.getByRole('button', { name: /^顾问/ })))
    await act(async () => { fireEvent.click(within(pane).getByRole('menuitemradio', { name: 'Model M' })) })
    const route: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p', model: 'm' } }
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', route }])
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(route)
    await act(async () => { await store.advisor.setSettings({ model: { provider: 'p2', model: 'm2' } }) })
    expect(within(pane).getByText('Model M', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(pane).getByText('本会话选择')).toBeTruthy()
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(route)
  })

  it('pins a picked ACP model even when it matches the inherited global model', async () => {
    const { calls, store, sessions } = await mount({
      session: session(),
      settings: { ...ON_DEFAULT, channel: 'acp', acp: { agentId: 'cb', model: 'm1' } },
      agents: [{ id: 'cb', title: 'CodeBuddy' } as AgentView],
      catalogs: {
        cb: {
          agentId: 'cb', base: { id: 'cb', name: 'CodeBuddy' }, probed: true,
          variants: [{ id: 'cb@m1', name: 'First Model' }, { id: 'cb@m2', name: 'Second Model' }],
        },
      },
    })
    const pane = await drillModel(await openCard(screen.getByRole('button', { name: /^顾问/ })))
    await act(async () => { fireEvent.click(within(pane).getByRole('menuitemradio', { name: 'First Model' })) })
    const route: AcpAdvisorSessionRoute = { channel: 'acp', acp: { agentId: 'cb', model: 'm1' } }
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', route }])
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(route)
    await act(async () => { await store.advisor.setSettings({ acp: { agentId: 'cb', model: 'm2' } }) })
    expect(within(pane).getByText('First Model', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(route)
  })

  it('does not leave an older failed pick error after the newest queued pick succeeds', async () => {
    let releaseFirst: (() => void) | undefined
    let writes = 0
    const { calls, sessions } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
        { provider: 'p3', model: 'm3', name: 'Model 3' },
      ],
      intercept: async (endpoint, _payload, next) => {
        if (endpoint !== 'session/advisor-set' || ++writes !== 1) return next()
        await new Promise<void>(resolve => { releaseFirst = resolve })
        return { ok: false, error: { code: 'persist_failed', message: 'older pick failed' } }
      },
    })
    let card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    let pane = await drillModel(card)
    await act(async () => { fireEvent.click(within(pane).getByRole('menuitemradio', { name: 'Model 2' })) })
    card = screen.getByRole('dialog', { name: '顾问' })
    pane = await drillModel(card)
    await act(async () => { fireEvent.click(within(pane).getByRole('menuitemradio', { name: 'Model 3' })) })
    expect(setPayloads(calls)).toHaveLength(1)
    await act(async () => { releaseFirst?.() })
    await waitFor(() => {
      expect(sessions.get('chat-1')?.sessionRoute).toEqual({ channel: 'native', model: { provider: 'p3', model: 'm3' } })
    })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).queryByRole('alert')).toBeNull()
    expect(within(card).getByText('Model 3', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(switchOf(card).getAttribute('aria-disabled')).toBeNull()
  })

  it('keeps the in-flight switch locked across close/reopen and pane changes, and preserves the failed write error', async () => {
    let release: (() => void) | undefined
    const { calls } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      intercept: async (endpoint, _payload, next) => {
        if (endpoint !== 'session/advisor-set') return next()
        await new Promise<void>(resolve => { release = resolve })
        return { ok: false, error: { code: 'persist_failed', message: 'switch failed' } }
      },
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    let card = await openCard(trigger)
    await act(async () => { fireEvent.click(switchOf(card)) })
    expect(setPayloads(calls)).toHaveLength(1)
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(switchOf(card).getAttribute('aria-disabled')).toBe('true')

    // Visiting the model pane and returning does not reset the lock.
    let pane = await drillModel(card)
    card = await backToRoot(pane)
    expect(switchOf(card).getAttribute('aria-disabled')).toBe('true')

    // Closing and reopening the card must not reset the lock while the RPC is pending.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await act(async () => { fireEvent.click(trigger) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(switchOf(card).getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(switchOf(card)) })
    expect(setPayloads(calls)).toHaveLength(1)

    await act(async () => { release?.() })
    await waitFor(() => {
      expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('alert').textContent).toContain('switch failed')
    })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(switchOf(card).getAttribute('aria-disabled')).toBeNull()

    // The failed-write error survives closing and reopening the card.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    await act(async () => { fireEvent.click(trigger) })
    expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('alert').textContent).toContain('switch failed')
  })

  it('shows a failed session-route write in-card, rolls back, and succeeds on retry', async () => {
    let failNextRoute = true
    const { calls, sessions } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
      intercept: async (endpoint, payload, next) => {
        if (endpoint === 'session/advisor-set' && payload.route !== undefined && failNextRoute) {
          failNextRoute = false
          return { ok: false, error: { code: 'persist_failed', message: 'route failed' } }
        }
        return next()
      },
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    await openCard(trigger)
    const pick = async (): Promise<void> => {
      const current = screen.getByRole('dialog', { name: '顾问' })
      const pane = await drillModel(current)
      const menu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
      await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Model 2' })) })
    }
    await pick()
    await waitFor(() => {
      expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('alert').textContent).toContain('route failed')
    })
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    expect(sessions.get('chat-1')?.sessionRoute).toBeUndefined()
    let summary = within(screen.getByRole('dialog', { name: '顾问' })).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('跟随全局默认')).toBeTruthy()
    expect(within(summary).getByText('Model M', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()

    await pick()
    await waitFor(() => {
      const root = screen.getByRole('dialog', { name: '顾问' })
      expect(within(root).queryByRole('alert')).toBeNull()
      summary = within(root).getByRole('button', { name: '本会话顾问模型' })
      expect(within(summary).getByText('Model 2', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    })
    expect(sessions.get('chat-1')?.sessionRoute).toEqual({ channel: 'native', model: { provider: 'p2', model: 'm2' } })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'p2', model: 'm2' } } },
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'p2', model: 'm2' } } },
    ])
  })

  it('opens the advisor settings tab from the card and closes the card', async () => {
    await mount({ session: session(), settings: ON_DEFAULT })
    await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const card = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '顾问设置' })) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('derives visibility, configured and default state from live settings changes', async () => {
    let settings: AcpAdvisorSettings = { ...OFF_DEFAULT, nativeDefaultEnabled: false }
    const sessionState: AcpAdvisorSessionState = session({ visible: true, enabled: false, configured: true })
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: settings } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as Record<string, unknown>
        const next = structuredClone(settings) as unknown as Record<string, unknown>
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) continue
          if (value === null) delete next[key]
          else next[key] = structuredClone(value)
        }
        settings = next as unknown as AcpAdvisorSettings
        return { ok: true, value: { advisor: settings } }
      }
      if (endpoint === 'ui/advisor-models') return { ok: true, value: { models: [] } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: sessionState } }
      return { ok: true, value: {} }
    })
    await act(async () => {
      await store.advisor.refresh()
      await store.advisor.loadSession('chat-1')
    })
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => {})
    expect(screen.getByRole('button', { name: /^顾问/ }).getAttribute('data-advisor')).toBe('off')
    await act(async () => { await store.advisor.setSettings({ nativeDefaultEnabled: true }) })
    expect(screen.getByRole('button', { name: /^顾问/ }).getAttribute('data-advisor')).toBe('on')
    await act(async () => { await store.advisor.setSettings({ model: null }) })
    expect(screen.getByRole('button', { name: '顾问（未配置）' })).toBeTruthy()
    await act(async () => { await store.advisor.setSettings({ model: { provider: 'p', model: 'm' } }) })
    expect(screen.getByRole('button', { name: /^顾问/ }).getAttribute('data-advisor')).toBe('on')
    await act(async () => { await store.advisor.setSettings({ channel: 'acp' }) })
    expect(screen.getByRole('button', { name: '顾问（未配置）' })).toBeTruthy()
    await act(async () => { await store.advisor.setSettings({ acp: { agentId: 'cb', model: 'm1' } }) })
    expect(screen.getByRole('button', { name: /^顾问/ }).getAttribute('data-advisor')).toBe('on')
    await act(async () => { await store.advisor.setSettings({ showNativeControl: false }) })
    expect(screen.queryByRole('button', { name: /^顾问/ })).toBeNull()
  })
})
