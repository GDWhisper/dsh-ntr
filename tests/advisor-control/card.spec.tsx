// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AdvisorControl } from '../../src/client/advisor-control.tsx'
import { ADVISOR_STYLE } from '../../src/client/advisor-style.ts'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage } from '../../src/client/acp-ui.tsx'
import type { AcpAdvisorSessionState, AcpAdvisorSettings, AgentView } from '../../src/protocol.ts'
import { makeStore } from '../store/harness.ts'
import {
  OFF_DEFAULT,
  ON_DEFAULT,
  mount,
  openCard,
  session,
  setPayloads,
  setupAdvisorHarness,
  switchOf,
  triggerOf,
} from '../advisor-control-harness.tsx'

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

  it('hides on visiblePresets exclusion (including unknown preset null) and restores recorded sessionEnabled', async () => {
    const { store, container, unmount } = await mount({
      session: session({ preset: 'chat', visible: false, recorded: true, sessionEnabled: true, enabled: false }),
      settings: { ...ON_DEFAULT, visiblePresets: ['standard'] },
    })
    expect(container.textContent).toBe('')
    await act(async () => { await store.advisor.setSettings({ visiblePresets: ['chat'] }) })
    expect(triggerOf(container).getAttribute('data-advisor')).toBe('on')
    unmount()

    const unknown = await mount({
      session: session({ preset: null, visible: true, enabled: true }),
      settings: { ...ON_DEFAULT, visiblePresets: ['standard'] },
    })
    expect(unknown.container.textContent).toBe('')
    unknown.unmount()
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

  it('keeps an icon slot, explicit accessible state label, and compact container rules for narrow composers', async () => {
    const { container, calls, unmount } = await mount({ session: session(), settings: ON_DEFAULT })
    const trigger = triggerOf(container)
    expect(trigger.getAttribute('data-dsh-adapt')).toBe('off')
    expect(trigger.getAttribute('aria-label')).toBe('顾问 开')
    expect(trigger.querySelector('.ntr-advisor-control-icon svg')).toBeTruthy()
    expect(trigger.querySelector('.ntr-advisor-control-dot')).toBeTruthy()
    expect(trigger.querySelector('.ntr-advisor-control-label')?.textContent).toBe('顾问')
    expect(trigger.querySelector('.ntr-advisor-control-state')?.textContent).toBe('开')

    const card = await openCard(trigger)
    await act(async () => { fireEvent.click(switchOf(card)) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: false }])
    expect(trigger.getAttribute('data-advisor')).toBe('off')
    expect(trigger.getAttribute('aria-label')).toBe('顾问 关')
    expect(trigger.querySelector('.ntr-advisor-control-state')?.textContent).toBe('关')
    unmount()

    // Unconfigured keeps the warning status class and omits the on/off suffix.
    const { container: uncfgContainer } = await mount({
      session: session({ configured: false, enabled: true }),
      settings: { ...ON_DEFAULT, model: undefined },
    })
    const uncfg = triggerOf(uncfgContainer)
    expect(uncfg.classList.contains('is-unconfigured')).toBe(true)
    expect(uncfg.getAttribute('aria-label')).toBe('顾问（未配置）')
    expect(uncfg.querySelector('.ntr-advisor-control-state')).toBeNull()

    // Compact mode uses the composer row's 560px container query, gates hover,
    // and keeps on/off/unconfigured visually distinct without remounting.
    expect(ADVISOR_STYLE).toContain('@container (max-width: 560px)')
    expect(ADVISOR_STYLE).toContain('@media (hover: hover)')
    expect(ADVISOR_STYLE).toContain('@media (pointer: coarse)')
    expect(ADVISOR_STYLE).toMatch(/\.ntr-advisor-control-label,\s*\.ntr-advisor-control-state\s*\{\s*display:\s*none;\s*\}/)
    expect(ADVISOR_STYLE).toMatch(/\.ntr-advisor-control:not\(\.is-on\):not\(\.is-unconfigured\)\s+\.ntr-advisor-control-icon\s*\{\s*opacity:\s*0\.72;\s*\}/)
    expect(ADVISOR_STYLE).toMatch(/\.ntr-advisor-control-dot\s*\{[^}]*border:\s*1\.5px solid[^}]*box-shadow:\s*0 0 0 1px/s)
    expect(ADVISOR_STYLE).toMatch(/\.ntr-advisor-control\.is-on\s+\.ntr-advisor-control-dot\s*\{\s*border:\s*0;/)
    expect(ADVISOR_STYLE).toMatch(/\.ntr-advisor-control\.is-unconfigured\s+\.ntr-advisor-control-dot\s*\{\s*border:\s*0;/)
  })
})
