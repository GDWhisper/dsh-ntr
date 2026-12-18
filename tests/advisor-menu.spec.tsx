// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AdvisorControl } from '../src/client/advisor-control.tsx'
import type { AcpAdvisorSessionRoute, AcpAdvisorSettings } from '../src/protocol.ts'
import {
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
  type HostCall,
} from './advisor-control-harness.tsx'

setupAdvisorHarness()

function setSettingsPayloads(calls: HostCall[]): unknown[] {
  return calls.filter(call => call.endpoint === 'ui/advisor-set').map(call => call.payload)
}

function modeMenu(): HTMLElement {
  return within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '顾问模式' })
}

function modeChoice(name: '按需询问' | '自动审查'): HTMLElement {
  return within(modeMenu()).getByRole('menuitemradio', { name })
}

describe('AdvisorControl menu panes', () => {
  it('keeps the root compact without duplicating secondary pane content', async () => {
    const { calls } = await mount({
      session: session({ ntr: true, cadenceCompleted: 4, cadenceTarget: 10 }),
      settings: {
        ...ON_DEFAULT,
        mode: 'proactive',
        fallbacks: [{ provider: 'p', model: 'm' }, { provider: 'q', model: 'n' }],
      },
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const modelButton = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(modelButton).getByText('原生模型', { selector: '.ntr-advisor-pop-summary-channel' })).toBeTruthy()
    expect(within(modelButton).getByText('Model M', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(within(modelButton).getByText('跟随全局默认')).toBeTruthy()
    expect(within(card).getByRole('button', { name: '自动审查 · 顾问模式' })).toBeTruthy()
    expect(switchOf(card).getAttribute('title')).toBe('使用全局开关')
    expect(switchOf(card).getAttribute('aria-checked')).toBe('true')
    expect(within(card).getByRole('button', { name: '顾问设置' })).toBeTruthy()

    expect(within(card).queryByRole('group', { name: '本会话顾问通道' })).toBeNull()
    expect(within(card).queryByRole('combobox')).toBeNull()
    expect(within(card).queryByRole('searchbox')).toBeNull()
    expect(within(card).queryByRole('menu')).toBeNull()
    expect(within(card).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()
    expect(within(card).queryByRole('button', { name: '恢复默认开关' })).toBeNull()
    expect(within(card).queryByRole('button', { name: '跟随默认' })).toBeNull()
    expect(within(card).queryByText(/另有/)).toBeNull()
    expect(within(card).queryByText(/按节奏审阅/)).toBeNull()
    expect(within(card).queryByText(/按需询问：主模型/)).toBeNull()
    expect(within(card).queryByText(/距下次审阅/)).toBeNull()
    expect(within(card).queryByText(/回合进行中收到建议时/)).toBeNull()
    expect(within(card).queryByText(/模型目录尚未读取/)).toBeNull()
    expect(within(card).queryByText('本会话选择不使用全局兜底模型。')).toBeNull()

    const pane = await drillModel(card)
    expect(within(pane).getByText(/另有 2 个兜底/)).toBeTruthy()
    expect(within(pane).queryByRole('button', { name: '恢复跟随全局' })).toBeNull()
    expect(setPayloads(calls)).toEqual([])
  })

  it('filters model rows by label and provider group without issuing RPCs', async () => {
    const { calls } = await mount({
      session: session({ configured: true }),
      settings: { ...ON_DEFAULT, model: { provider: 'a', model: 'a1' } },
      models: [
        { provider: 'a', providerName: 'Zenith', model: 'a1', name: 'Northern Light' },
        { provider: 'a', providerName: 'Zenith', model: 'a2', name: 'Southern Cross' },
        { provider: 'b', providerName: 'Orchid', model: 'b1', name: 'Tulip' },
      ],
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const pane = await drillModel(card)
    let menu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Zenith', 'Orchid'])
    const search = within(pane).getByRole('searchbox', { name: '搜索菜单项' })
    const callsBefore = calls.length

    // Provider group match keeps only that group's rows.
    await act(async () => { fireEvent.change(search, { target: { value: 'Zenith' } }) })
    menu = within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Zenith'])
    expect(within(menu).getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Northern Light', 'Southern Cross'])

    // Label match narrows to the matching model.
    await act(async () => { fireEvent.change(search, { target: { value: 'Southern' } }) })
    menu = within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Zenith'])
    expect(within(menu).getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Southern Cross'])

    // No match surfaces the status and leaves no model rows.
    await act(async () => { fireEvent.change(search, { target: { value: 'no-such-model' } }) })
    const root = screen.getByRole('dialog', { name: '顾问' })
    menu = within(root).getByRole('menu', { name: '本会话顾问模型' })
    expect(within(menu).queryAllByRole('menuitemradio')).toHaveLength(0)
    expect(within(root).getByRole('status').textContent).toBe('没有匹配项')
    expect(calls.length).toBe(callsBefore)
    expect(calls.some(call => call.endpoint === 'agent/probe-models')).toBe(false)
  })

  it('returns from each secondary pane to the root, focuses its drill, and ignores composing Escape', async () => {
    await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [{ provider: 'p', model: 'm', name: 'Model M' }],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)

    // Composing Escape is ignored on the root.
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    await act(async () => {})
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()

    // Model pane: back button returns root and focuses the model drill.
    let pane = await drillModel(card)
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    await act(async () => {})
    expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    card = await backToRoot(screen.getByRole('dialog', { name: '顾问' }))
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '本会话顾问模型' }))

    // Model pane: Escape returns root and focuses the model drill.
    pane = await drillModel(card)
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '本会话顾问模型' }))

    // Explanation pane: back button returns root and focuses the mode drill.
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    })
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    card = await backToRoot(pane)
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))

    // Explanation pane: Escape returns root and focuses the mode drill.
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    })
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))

    // Root Escape closes the dialog and focuses the chip.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('keeps keyboard selection local to the model pane and respects composition', async () => {
    const { calls } = await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const pane = await drillModel(card)
    const search = within(pane).getByRole('searchbox', { name: '搜索菜单项' })
    expect(document.activeElement).toBe(search)
    expect(fireEvent.keyDown(search, { key: 'ArrowLeft' })).toBe(true)
    expect(pane.getAttribute('data-advisor-pane')).toBe('model')
    await act(async () => { fireEvent.keyDown(search, { key: 'ArrowDown' }) })
    const first = within(pane).getByRole('menuitemradio', { name: 'Model M' })
    expect(document.activeElement).toBe(first)
    await act(async () => { fireEvent.keyDown(first, { key: 'End' }) })
    const clear = within(pane).getByRole('menuitem', { name: '未选择（本会话未配置）' })
    expect(document.activeElement).toBe(clear)
    await act(async () => { fireEvent.keyDown(clear, { key: 'Home' }) })
    expect(document.activeElement).toBe(first)
    await act(async () => { fireEvent.change(search, { target: { value: 'Model 2' } }) })
    await act(async () => { fireEvent.keyDown(search, { key: 'Enter', isComposing: true }) })
    expect(setPayloads(calls)).toEqual([])
    expect(pane.getAttribute('data-advisor-pane')).toBe('model')
    await act(async () => { fireEvent.keyDown(search, { key: 'Enter', isComposing: false }) })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'p2', model: 'm2' } } },
    ])
    expect(pane.getAttribute('data-advisor-pane')).toBe('root')
    expect(document.activeElement).toBe(within(pane).getByRole('button', { name: '本会话顾问模型' }))
  })

  it('returns focus to search when its clear button disappears', async () => {
    await mount({ session: session(), settings: ON_DEFAULT })
    const pane = await drillModel(await openCard(screen.getByRole('button', { name: /^顾问/ })))
    const search = within(pane).getByRole('searchbox', { name: '搜索菜单项' })
    await act(async () => { fireEvent.change(search, { target: { value: 'Model' } }) })
    const clear = within(pane).getByRole('button', { name: '搜索菜单项' })
    clear.focus()
    await act(async () => { fireEvent.click(clear) })
    expect(within(pane).queryByRole('button', { name: '搜索菜单项' })).toBeNull()
    expect(document.activeElement).toBe(search)
    expect((search as HTMLInputElement).value).toBe('')
  })

  it('does not consume left-arrow navigation outside the popup or inside an ACP select', async () => {
    await mount({ session: session(), settings: ON_DEFAULT })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    const pane = await drillModel(await openCard(trigger))
    expect(fireEvent.keyDown(trigger, { key: 'ArrowLeft' })).toBe(true)
    expect(pane.getAttribute('data-advisor-pane')).toBe('model')
    await act(async () => {
      fireEvent.click(within(pane).getByRole('button', { name: 'ACP agent' }))
    })
    const select = within(pane).getByRole('combobox', { name: '本会话 ACP 顾问 agent' })
    expect(fireEvent.keyDown(select, { key: 'ArrowLeft' })).toBe(true)
    expect(fireEvent.keyDown(select, { key: 'ArrowDown' })).toBe(true)
    expect(pane.getAttribute('data-advisor-pane')).toBe('model')
  })

  it('keeps clicks inside the dialog, closes either pane on an outside pointer, and reopens at the root', async () => {
    await mount({
      session: session(),
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    fireEvent.pointerDown(card)
    fireEvent.pointerDown(trigger)
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()

    // Interactions inside the model pane stay inside the dialog.
    let pane = await drillModel(card)
    const search = within(pane).getByRole('searchbox', { name: '搜索菜单项' })
    fireEvent.pointerDown(search)
    await act(async () => { fireEvent.change(search, { target: { value: 'Model' } }) })
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: '搜索菜单项' })).toBeTruthy()
    fireEvent.pointerDown(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('menu', { name: '本会话顾问模型' }))
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()

    // Outside pointer closes from the secondary pane and restores chip focus.
    fireEvent.pointerDown(document.body)
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Reopening returns to the root, not the model pane.
    card = await openCard(trigger)
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(within(card).queryByRole('searchbox', { name: '搜索菜单项' })).toBeNull()
    expect(within(card).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()

    // Outside pointer closes the root too.
    fireEvent.pointerDown(document.body)
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('resets to the root pane when the conversation changes', async () => {
    const chat1Route: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p2', model: 'm2' } }
    const { store, rerender } = await mount({
      sessions: {
        'chat-1': session({
          enabled: true,
          recorded: true,
          sessionEnabled: true,
          sessionRoute: chat1Route,
          route: chat1Route,
        }),
        'chat-2': session({ enabled: false, recorded: true, sessionEnabled: false }),
      },
      sessionId: 'chat-1',
      settings: ON_DEFAULT,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    const card = await openCard(trigger)
    const pane = await drillModel(card)
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()

    await act(async () => { rerender(<AdvisorControl acp={store} sessionId="chat-2" />) })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^顾问/ })).toBeTruthy()
    })
    if (screen.queryByRole('dialog', { name: '顾问' }) === null) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^顾问/ })) })
    }
    const chat2Card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(chat2Card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(within(chat2Card).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()
    const chat2Summary = within(chat2Card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(chat2Summary).getByText('跟随全局默认')).toBeTruthy()
    expect(within(chat2Summary).getByText('Model M', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()
    expect(switchOf(chat2Card).getAttribute('aria-checked')).toBe('false')
    expect(switchOf(chat2Card).getAttribute('title')).toBe('本会话开关')

    // Reopening after a close still lands on the root.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    const reopened = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    expect(within(reopened).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(within(reopened).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()
  })

  it('explains the proactive mode, notes and default-switch source in a sibling pane with a route-independent restore', async () => {
    const sessionRoute: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p2', model: 'm2' } }
    const { calls, sessions } = await mount({
      session: session({
        enabled: true,
        recorded: true,
        sessionEnabled: true,
        ntr: true,
        sessionRoute,
        route: sessionRoute,
        cadenceCompleted: 4,
        cadenceTarget: 10,
      }),
      settings: { ...ON_DEFAULT, mode: 'proactive' },
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    expect(within(card).queryByText(/按节奏审阅/)).toBeNull()
    expect(within(card).queryByText(/距下次审阅/)).toBeNull()
    expect(within(card).queryByText(/回合进行中收到建议时/)).toBeNull()
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    let pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    expect(within(pane).getByText('自动审查：按节奏审阅，通过时静默。')).toBeTruthy()
    expect(within(pane).getByText('距下次审阅：已完成 4 / 10 次工具调用。')).toBeTruthy()
    expect(within(pane).getByText(/回合进行中收到建议时，可能取消当前回合并带着建议重新发起/)).toBeTruthy()
    expect(within(pane).queryAllByText(/本会话开关/).length).toBeGreaterThan(0)
    const restore = within(pane).getByRole('button', { name: '恢复默认开关' })
    expect(within(pane).queryByRole('menuitem', { name: '恢复默认开关' })).toBeNull()
    await act(async () => { fireEvent.click(restore) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: null }])
    expect(Object.keys(setPayloads(calls)[0] as Record<string, unknown>)).not.toContain('route')
    expect(sessions.get('chat-1')?.sessionRoute).toEqual(sessionRoute)
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByRole('button', { name: '本会话顾问模型' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    expect(switchOf(card).getAttribute('title')).toBe('使用全局开关')
    expect(switchOf(card).getAttribute('aria-checked')).toBe('true')
    expect(trigger.getAttribute('data-advisor')).toBe('on')

    // Once the override is gone the explanation pane offers no restore button.
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).queryByRole('button', { name: '恢复默认开关' })).toBeNull()
    expect(within(pane).queryAllByText(/使用全局开关/).length).toBeGreaterThan(0)
  })

  it('describes native cadence as observed steps, not as progress toward the next review', async () => {
    await mount({
      session: session({ cadenceCompleted: 12, cadenceTarget: 10 }),
      settings: { ...ON_DEFAULT, mode: 'proactive' },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    const pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByText(/已观察到 12 个模型步，每 10 步审阅一次/)).toBeTruthy()
    expect(within(pane).queryByText(/距下次审阅/)).toBeNull()
  })

  it('labels tool mode as on-demand and shows its note and inherited default source without a restore button', async () => {
    await mount({
      session: session({ ntr: true }),
      settings: ON_DEFAULT,
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    expect(within(card).queryByText(/按需询问：主模型需要时调用顾问/)).toBeNull()
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    })
    const pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).getByText(/切换到按需模式后，已经打开的 NTR 对话不会获得顾问工具/)).toBeTruthy()
    expect(within(pane).queryAllByText(/使用全局开关/).length).toBeGreaterThan(0)
    expect(within(pane).queryByRole('button', { name: '恢复默认开关' })).toBeNull()
  })
})

describe('AdvisorControl global mode pane', () => {
  it('switches the global mode both ways without touching session or other global settings', async () => {
    const sessionRoute: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p2', model: 'm2' } }
    const initialState = session({
      enabled: true,
      recorded: true,
      sessionEnabled: true,
      ntr: true,
      sessionRoute,
      route: sessionRoute,
      cadenceCompleted: 4,
      cadenceTarget: 10,
    })
    const globalSettings: AcpAdvisorSettings = {
      ...ON_DEFAULT,
      mode: 'tool',
      fallbacks: [{ provider: 'q', model: 'n' }],
      reviewEveryToolCalls: 12,
    }
    const { calls, sessions, getSettings, store } = await mount({
      session: initialState,
      settings: globalSettings,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
      ],
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    const modeButton = within(card).getByRole('button', { name: '按需询问 · 顾问模式' })
    expect(modeButton.getAttribute('data-advisor-drill')).toBe('details')
    await act(async () => { fireEvent.click(modeButton) })

    let pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByText('顾问模式')).toBeTruthy()
    let menu = within(pane).getByRole('menu', { name: '顾问模式' })
    expect(within(menu).getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['按需询问', '自动审查'])
    expect(within(menu).getByRole('menuitemradio', { name: '按需询问' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemradio', { name: '自动审查' }).getAttribute('aria-checked')).toBe('false')
    expect(document.activeElement).toBe(within(menu).getByRole('menuitemradio', { name: '按需询问' }))
    expect(within(pane).getByText('全局设置，影响所有会话。')).toBeTruthy()
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).getByText(/切换到按需模式后，已经打开的 NTR 对话不会获得顾问工具/)).toBeTruthy()
    expect(within(pane).queryByText(/距下次审阅/)).toBeNull()

    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: '自动审查' }))
    })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'proactive' }])
    expect(setPayloads(calls)).toEqual([])
    expect(calls.some(call => call.endpoint === 'session/advisor-set')).toBe(false)
    expect(sessions.get('chat-1')).toEqual(initialState)
    expect(getSettings()).toEqual({ ...globalSettings, mode: 'proactive' })
    expect(store.getSnapshot().advisor?.mode).toBe('proactive')
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.getAttribute('data-advisor-pane')).toBe('details')
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    menu = within(pane).getByRole('menu', { name: '顾问模式' })
    expect(within(menu).getByRole('menuitemradio', { name: '自动审查' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemradio', { name: '按需询问' }).getAttribute('aria-checked')).toBe('false')
    expect(within(pane).getByText('自动审查：按节奏审阅，通过时静默。')).toBeTruthy()
    expect(within(pane).getByText('距下次审阅：已完成 4 / 10 次工具调用。')).toBeTruthy()
    expect(within(pane).getByText(/回合进行中收到建议时，可能取消当前回合并带着建议重新发起/)).toBeTruthy()
    expect(within(pane).queryByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeNull()
    expect(within(pane).queryByText(/切换到按需模式后，已经打开的 NTR 对话不会获得顾问工具/)).toBeNull()

    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: '按需询问' }))
    })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'proactive' }, { mode: 'tool' }])
    expect(setPayloads(calls)).toEqual([])
    expect(sessions.get('chat-1')).toEqual(initialState)
    expect(getSettings()).toEqual(globalSettings)
    pane = screen.getByRole('dialog', { name: '顾问' })
    menu = within(pane).getByRole('menu', { name: '顾问模式' })
    expect(within(menu).getByRole('menuitemradio', { name: '按需询问' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemradio', { name: '自动审查' }).getAttribute('aria-checked')).toBe('false')
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).queryByText(/按节奏审阅/)).toBeNull()

    await act(async () => {
      fireEvent.click(within(pane).getByRole('button', { name: '返回顾问菜单' }))
    })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    expect(switchPressed(card, '开')).toBe(true)
  })

  it('treats choosing the mode already in force as a no-op', async () => {
    const { calls, getSettings } = await mount({
      session: session({ ntr: true }),
      settings: { ...ON_DEFAULT, mode: 'proactive' },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(modeChoice('自动审查')) })
    expect(calls.some(call => call.endpoint === 'ui/advisor-set')).toBe(false)
    expect(setPayloads(calls)).toEqual([])
    expect(getSettings()?.mode).toBe('proactive')
    expect(screen.getByRole('dialog', { name: '顾问' }).getAttribute('data-advisor-pane')).toBe('details')

    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(screen.getByRole('dialog', { name: '顾问' }).getAttribute('data-advisor-pane')).toBe('details')
  })

  it('locks both mode choices while saving, stays in the mode pane, and keeps the lock across reopen and conversation switches', async () => {
    let release: (() => void) | undefined
    let writes = 0
    const { calls, store, getSettings, rerender } = await mount({
      sessions: {
        'chat-1': session({ ntr: true, cadenceTarget: 10, cadenceCompleted: 4 }),
        'chat-2': session({ ntr: true, cadenceTarget: 20, cadenceCompleted: 2 }),
      },
      sessionId: 'chat-1',
      settings: { ...ON_DEFAULT, mode: 'proactive' },
      intercept: async (endpoint, _payload, next) => {
        if (endpoint === 'ui/advisor-set') {
          const index = writes
          writes += 1
          if (index === 0) await new Promise<void>(resolve => { release = resolve })
        }
        return next()
      },
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(writes).toBe(1)

    let pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.getAttribute('data-advisor-pane')).toBe('details')
    expect(within(pane).getByRole('button', { name: '返回顾问菜单' })).toBeTruthy()
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('false')
    expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBe('true')
    expect(store.getSnapshot().advisor?.mode).toBe('tool')
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).getByText(/切换到按需模式后，已经打开的 NTR 对话不会获得顾问工具/)).toBeTruthy()

    // A second pick before the host answers is ignored.
    await act(async () => { fireEvent.click(modeChoice('自动审查')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(writes).toBe(1)
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('false')

    // Closing and reopening the card keeps the optimistic value and the lock.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await act(async () => { fireEvent.click(trigger) })
    card = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    })
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(modeChoice('自动审查')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(writes).toBe(1)

    // The global mode write stays locked after switching conversations.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).queryByRole('button', { name: '返回顾问菜单' })).toBeNull()
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { rerender(<AdvisorControl acp={store} sessionId="chat-2" />) })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^顾问/ })).toBeTruthy()
    })
    const chat2Trigger = screen.getByRole('button', { name: /^顾问/ })
    await act(async () => { fireEvent.click(chat2Trigger) })
    card = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    })
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(writes).toBe(1)

    await act(async () => { release?.() })
    await waitFor(() => {
      expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBeNull()
    })
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('false')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBeNull()
    expect(getSettings()?.mode).toBe('tool')
    expect(store.getSnapshot().advisor?.mode).toBe('tool')
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.getAttribute('data-advisor-pane')).toBe('details')
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).queryByRole('alert')).toBeNull()
  })

  it('rolls back a failed mode write, keeps the original error across reopen and conversation switches, and retries', async () => {
    let failFirst = true
    const { calls, store, getSettings, rerender } = await mount({
      sessions: {
        'chat-1': session({ ntr: true }),
        'chat-2': session({ ntr: true }),
      },
      sessionId: 'chat-1',
      settings: { ...ON_DEFAULT, mode: 'proactive' },
      intercept: async (endpoint, _payload, next) => {
        if (endpoint === 'ui/advisor-set' && failFirst) {
          failFirst = false
          return { ok: false, error: { code: 'persist_failed', message: 'mode write failed' } }
        }
        return next()
      },
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    await waitFor(() => {
      expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('alert').textContent)
        .toContain('mode write failed')
    })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(getSettings()?.mode).toBe('proactive')
    expect(store.getSnapshot().advisor?.mode).toBe('proactive')
    let pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.getAttribute('data-advisor-pane')).toBe('details')
    expect(within(pane).getByText('自动审查：按节奏审阅，通过时静默。')).toBeTruthy()
    expect(within(pane).queryByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeNull()
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('false')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBeNull()
    expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBeNull()

    // The failed-write error survives closing and reopening the card.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    card = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { fireEvent.click(trigger) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByRole('alert').textContent).toContain('mode write failed')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    expect(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('alert').textContent)
      .toContain('mode write failed')
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('false')

    // ... and switching conversations.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { rerender(<AdvisorControl acp={store} sessionId="chat-2" />) })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^顾问/ })).toBeTruthy()
    })
    const chat2Trigger = screen.getByRole('button', { name: /^顾问/ })
    await act(async () => { fireEvent.click(chat2Trigger) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByRole('alert').textContent).toContain('mode write failed')
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('true')

    // Retrying the pick succeeds and clears the error.
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    await waitFor(() => {
      expect(within(screen.getByRole('dialog', { name: '顾问' })).queryByRole('alert')).toBeNull()
    })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }, { mode: 'tool' }])
    expect(getSettings()?.mode).toBe('tool')
    expect(store.getSnapshot().advisor?.mode).toBe('tool')
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.getAttribute('data-advisor-pane')).toBe('details')
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('false')
    expect(within(pane).getByText('按需询问：主模型需要时调用顾问，不自动介入。')).toBeTruthy()
    expect(within(pane).queryByText('自动审查：按节奏审阅，通过时静默。')).toBeNull()
  })

  it('keeps global mode writes independent from the session switch and route writes', async () => {
    let release: (() => void) | undefined
    let writes = 0
    const sessionRoute: AcpAdvisorSessionRoute = { channel: 'native', model: { provider: 'p2', model: 'm2' } }
    const globalSettings: AcpAdvisorSettings = {
      ...ON_DEFAULT,
      mode: 'proactive',
      fallbacks: [{ provider: 'q', model: 'n' }],
    }
    const { calls, sessions, getSettings, store } = await mount({
      session: session({
        enabled: true,
        recorded: true,
        sessionEnabled: true,
        ntr: true,
        sessionRoute,
        route: sessionRoute,
      }),
      settings: globalSettings,
      models: [
        { provider: 'p', model: 'm', name: 'Model M' },
        { provider: 'p2', model: 'm2', name: 'Model 2' },
        { provider: 'p3', model: 'm3', name: 'Model 3' },
      ],
      intercept: async (endpoint, _payload, next) => {
        if (endpoint === 'ui/advisor-set') {
          const index = writes
          writes += 1
          if (index === 0) await new Promise<void>(resolve => { release = resolve })
        }
        return next()
      },
    })
    const trigger = screen.getByRole('button', { name: /^顾问/ })
    let card = await openCard(trigger)
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(writes).toBe(1)

    // Returning to the root leaves the session switch usable while the mode write is pending.
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(document.activeElement).toBe(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    const sw = switchOf(card)
    expect(sw.getAttribute('aria-disabled')).toBeNull()
    await act(async () => { fireEvent.click(sw) })
    expect(setPayloads(calls)).toEqual([{ dshSessionId: 'chat-1', enabled: false }])
    expect(trigger.getAttribute('data-advisor')).toBe('off')
    expect(getSettings()?.mode).toBe('proactive')
    expect(store.getSnapshot().advisor?.mode).toBe('tool')

    // The model route pick also proceeds while the mode write is still pending.
    let pane = await drillModel(screen.getByRole('dialog', { name: '顾问' }))
    const modelMenu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    await act(async () => {
      fireEvent.click(within(modelMenu).getByRole('menuitemradio', { name: 'Model 3' }))
    })
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', enabled: false },
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'p3', model: 'm3' } } },
    ])
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(writes).toBe(1)
    card = screen.getByRole('dialog', { name: '顾问' })
    const summary = within(card).getByRole('button', { name: '本会话顾问模型' })
    expect(within(summary).getByText('Model 3', { selector: '.ntr-advisor-pop-summary-model' })).toBeTruthy()

    // The mode pane is still locked until the global write answers.
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '按需询问 · 顾问模式' }))
    })
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBe('true')
    await act(async () => { fireEvent.click(modeChoice('自动审查')) })
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])

    await act(async () => { release?.() })
    await waitFor(() => {
      expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBeNull()
    })
    expect(getSettings()).toEqual({ ...globalSettings, mode: 'tool' })
    expect(store.getSnapshot().advisor?.mode).toBe('tool')
    const state = sessions.get('chat-1')
    expect(state?.enabled).toBe(false)
    expect(state?.sessionEnabled).toBe(false)
    expect(state?.recorded).toBe(true)
    expect(state?.sessionRoute).toEqual({ channel: 'native', model: { provider: 'p3', model: 'm3' } })
    expect(state?.route).toEqual({ channel: 'native', model: { provider: 'p3', model: 'm3' } })
    expect(state?.configured).toBe(true)
    expect(setPayloads(calls)).toEqual([
      { dshSessionId: 'chat-1', enabled: false },
      { dshSessionId: 'chat-1', route: { channel: 'native', model: { provider: 'p3', model: 'm3' } } },
    ])
    expect(setSettingsPayloads(calls)).toEqual([{ mode: 'tool' }])
    expect(Object.keys(setSettingsPayloads(calls)[0] as Record<string, unknown>)).toEqual(['mode'])
    expect(Object.keys(setPayloads(calls)[0] as Record<string, unknown>)).not.toContain('mode')

    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: '顾问' })).getByRole('button', { name: '返回顾问菜单' }))
    })
    card = screen.getByRole('dialog', { name: '顾问' })
    expect(switchPressed(card, '关')).toBe(true)
    expect(within(card).getByRole('button', { name: '按需询问 · 顾问模式' })).toBeTruthy()
  })

  it('blocks mode writes on a host without ui.advisor and explains why', async () => {
    const { calls } = await mount({
      session: session({ ntr: true }),
      settings: null,
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '自动审查 · 顾问模式' }))
    })
    let pane = screen.getByRole('dialog', { name: '顾问' })
    expect(within(pane).getByText('宿主暂不支持切换顾问模式。')).toBeTruthy()
    expect(modeChoice('按需询问').getAttribute('aria-disabled')).toBe('true')
    expect(modeChoice('自动审查').getAttribute('aria-disabled')).toBe('true')
    expect(within(pane).getByText('自动审查：按节奏审阅，通过时静默。')).toBeTruthy()
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('false')
    await act(async () => { fireEvent.click(modeChoice('按需询问')) })
    expect(calls.some(call => call.endpoint === 'ui/advisor-set')).toBe(false)
    expect(setPayloads(calls)).toEqual([])
    pane = screen.getByRole('dialog', { name: '顾问' })
    expect(pane.getAttribute('data-advisor-pane')).toBe('details')
    expect(modeChoice('自动审查').getAttribute('aria-checked')).toBe('true')
    expect(modeChoice('按需询问').getAttribute('aria-checked')).toBe('false')
    expect(within(pane).getByText('自动审查：按节奏审阅，通过时静默。')).toBeTruthy()
  })

  it('clears the selected session effort in the card when the host clears an unsupported level on model switch', async () => {
    const { store } = await mount({
      session: session({
        sessionRoute: { channel: 'native', model: { provider: 'p', model: 'm-max' } },
        route: { channel: 'native', model: { provider: 'p', model: 'm-max' } },
        sessionEffort: 'max',
        reasoningEffort: 'max',
      }),
      settings: { ...ON_DEFAULT, reasoningEffort: 'xhigh' },
      models: [
        { provider: 'p', model: 'm-max', name: 'Model Max' },
        { provider: 'p', model: 'm-no-max', name: 'Model No Max' },
      ],
      modelInfo: {
        'p/m-max': { efforts: ['low', 'medium', 'high', 'max'] },
        'p/m-no-max': { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'xhigh' },
      },
      intercept: (endpoint, payload, next) => {
        const answer = next()
        if (endpoint === 'session/advisor-set' && payload.route !== undefined && answer.ok) {
          const val = answer.value as { advisor?: Record<string, unknown> }
          if (val.advisor !== undefined) {
            delete val.advisor.sessionEffort
            val.advisor.reasoningEffort = 'xhigh'
          }
        }
        return answer
      },
    })
    const card = await openCard(screen.getByRole('button', { name: /^顾问/ }))
    const pane = await drillModel(card)
    const modelMenu = within(pane).getByRole('menu', { name: '本会话顾问模型' })
    await act(async () => { fireEvent.click(within(modelMenu).getByRole('menuitemradio', { name: 'Model No Max' })) })
    const summary = within(screen.getByRole('dialog', { name: '顾问' })).getByRole('button', { name: '本会话顾问模型' })
    await waitFor(() => {
      expect(store.getSnapshot().advisorModelInfo?.['p\u0000m-no-max']?.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    })
    expect(within(summary).getByText('思考 · xhigh', { selector: '.ntr-advisor-pop-summary-effort' })).toBeTruthy()
    await act(async () => { fireEvent.mouseEnter(summary) })
    const menu = screen.getByRole('menu', { name: '顾问思考等级' })
    expect(within(menu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([
      '跟随全局默认（xhigh）', 'low', 'medium', 'high', 'xhigh',
    ])
    expect(within(menu).getByRole('menuitemradio', { name: '跟随全局默认（xhigh）' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).queryByRole('menuitemradio', { name: 'max' })).toBeNull()
  })
})
