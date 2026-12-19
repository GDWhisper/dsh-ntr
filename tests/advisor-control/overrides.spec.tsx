// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { AcpAdvisorSessionRoute, AgentView } from '../../src/protocol.ts'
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
} from '../advisor-control-harness.tsx'

setupAdvisorHarness()

describe('AdvisorControl session settings card', () => {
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
})
