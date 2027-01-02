// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AdvisorPanel,
  advisorAdviceExcerpt,
  advisorDeliveryLabel,
  advisorDurationText,
  advisorFailureLabel,
  advisorInterventionCount,
  advisorOutcomeLabel,
  advisorPanelSummary,
  advisorPositionText,
  advisorTriggerLabel,
} from '../src/client/advisor-panel.tsx'
import type {
  AcpAdvisorActivity,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTrigger,
} from '../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function defaultBox(element: HTMLElement): DOMRect {
  if (element.classList.contains('ntr-advisor-panel-menu')) return rect(0, 120, 360, 420)
  if (element.classList.contains('ntr-advisor-panel-trigger')) return rect(20, 10, 260, 24)
  if (element.classList.contains('ntr-nselect-menu')) return rect(0, 0, 300, 300)
  return rect(0, 0, 0, 0)
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return defaultBox(this)
  })
})

const BASE_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  model: { provider: 'p', model: 'm' },
  showNativeControl: true,
  nativeDefaultEnabled: true,
}

const OFF_DEFAULT: AcpAdvisorSettings = { ...BASE_SETTINGS, nativeDefaultEnabled: false }
const NO_MODEL_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  showNativeControl: true,
  nativeDefaultEnabled: true,
}

function session(overrides: Partial<AcpAdvisorSessionState> = {}): AcpAdvisorSessionState {
  return { eligible: true, visible: true, enabled: true, configured: true, ...overrides }
}

function activity(overrides: Partial<AcpAdvisorActivity> = {}): AcpAdvisorActivity {
  return {
    id: 'a1',
    reviewId: 'r1',
    sessionId: 'chat-1',
    at: Date.UTC(2026, 0, 1, 12, 0, 0),
    phase: 'final',
    trigger: 'step-cadence',
    sessionKind: 'native',
    delivery: 'returned',
    outcome: 'no_concerns',
    durationMs: 42,
    ...overrides,
  }
}

type HostAnswer = { ok: boolean; value?: unknown; error?: { code: string; message: string } }
type HostCall = { endpoint: string; payload: unknown }
type Interceptor = (
  endpoint: string,
  payload: Record<string, unknown>,
  next: () => HostAnswer,
) => HostAnswer | Promise<HostAnswer>

interface PanelHostOptions {
  sessions: Record<string, AcpAdvisorSessionState>
  settings?: AcpAdvisorSettings | null
  intercept?: Interceptor
}

function createPanelHost(options: PanelHostOptions) {
  const calls: HostCall[] = []
  let settings: AcpAdvisorSettings | undefined = options.settings === null
    ? undefined
    : structuredClone(options.settings ?? BASE_SETTINGS)
  const sessions = new Map<string, AcpAdvisorSessionState>(
    Object.entries(options.sessions).map(([id, state]) => [id, structuredClone(state)]),
  )

  const applySettings = (patch: Record<string, unknown>): HostAnswer => {
    if (settings === undefined) return { ok: false, error: { code: 'not_supported', message: 'no settings' } }
    const next = structuredClone(settings) as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      if (value === null) delete next[key]
      else next[key] = structuredClone(value)
    }
    settings = next as unknown as AcpAdvisorSettings
    return { ok: true, value: { advisor: structuredClone(settings) } }
  }

  const answer = (endpoint: string, payload: Record<string, unknown>): HostAnswer => {
    switch (endpoint) {
      case 'ui/advisor':
        return settings === undefined ? { ok: true, value: {} } : { ok: true, value: { advisor: structuredClone(settings) } }
      case 'ui/advisor-set':
        return applySettings(payload)
      case 'session/advisor': {
        const sid = String(payload.dshSessionId ?? '')
        const state = sessions.get(sid)
        return state === undefined
          ? { ok: false, error: { code: 'not_found', message: `no session ${sid}` } }
          : { ok: true, value: { advisor: structuredClone(state) } }
      }
      case 'session/advisor-set': {
        const sid = String(payload.dshSessionId ?? '')
        const state = sessions.get(sid)
        if (state === undefined) return { ok: false, error: { code: 'not_found', message: `no session ${sid}` } }
        const next = structuredClone(state)
        if (payload.enabled === null) {
          delete next.recorded
          delete next.sessionEnabled
          next.enabled = settings?.nativeDefaultEnabled ?? false
        } else if (typeof payload.enabled === 'boolean') {
          next.recorded = true
          next.sessionEnabled = payload.enabled
          next.enabled = payload.enabled
        }
        sessions.set(sid, next)
        return { ok: true, value: { advisor: structuredClone(next) } }
      }
      case 'session/advisor-stop': {
        const sid = String(payload.dshSessionId ?? '')
        const state = sessions.get(sid)
        if (state === undefined) return { ok: false, error: { code: 'not_found', message: `no session ${sid}` } }
        const next = structuredClone(state)
        delete next.review
        sessions.set(sid, next)
        return { ok: true, value: { advisor: structuredClone(next) } }
      }
      case 'session/advisor-settle': {
        const sid = String(payload.dshSessionId ?? '')
        const state = sessions.get(sid)
        if (state === undefined) return { ok: false, error: { code: 'not_found', message: `no session ${sid}` } }
        const next = structuredClone(state)
        next.activity = (next.activity ?? []).map(item => item.reviewId === payload.reviewId
          ? { ...item, delivery: payload.accept === true ? 'injected' : 'dropped' }
          : item)
        sessions.set(sid, next)
        return { ok: true, value: { advisor: structuredClone(next) } }
      }
      case 'agents/list':
        return { ok: true, value: { agents: [] } }
      case 'sessions/list':
        return { ok: true, value: { sessions: [] } }
      default:
        return { ok: true, value: {} }
    }
  }

  const rpc = async (endpoint: string, rawPayload: unknown): Promise<HostAnswer> => {
    const payload = rawPayload !== null && typeof rawPayload === 'object'
      ? structuredClone(rawPayload) as Record<string, unknown>
      : {}
    calls.push({ endpoint, payload: structuredClone(payload) })
    const next = (): HostAnswer => answer(endpoint, payload)
    return options.intercept === undefined ? next() : await options.intercept(endpoint, payload, next)
  }

  return { calls, rpc, sessions, getSettings: () => settings }
}

async function mountPanel(options: PanelHostOptions & { sessionId?: string }) {
  const host = createPanelHost(options)
  const sid = options.sessionId ?? 'chat-1'
  const { store } = makeStore(host.rpc)
  await act(async () => {
    await store.advisor.refresh()
    await store.advisor.loadSession(sid)
  })
  const rendered = render(
    <div data-testid="panel-host">
      <AdvisorPanel acp={store} sessionId={sid} />
    </div>,
  )
  await act(async () => {})
  const root = rendered.getByTestId('panel-host')
  return { ...host, store, root, ...rendered }
}

function triggerIn(root: HTMLElement): HTMLElement {
  const trigger = root.querySelector<HTMLElement>('.ntr-advisor-panel-trigger')
  if (trigger === null) throw new Error('advisor panel trigger not rendered')
  return trigger
}

async function openPanel(trigger: HTMLElement): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(trigger)
    await Promise.resolve()
  })
  await act(async () => {})
  return screen.getByRole('dialog', { name: '顾问审阅详情' })
}

function callsTo(calls: HostCall[], endpoint: string): unknown[] {
  return calls.filter(call => call.endpoint === endpoint).map(call => call.payload)
}

describe('AdvisorPanel visibility and summary', () => {
  it('stays hidden when ineligible or globally hidden', async () => {
    for (const state of [
      session({ eligible: false, activity: [] }),
      session({ activity: [] }),
    ]) {
      const settings = state.eligible ? { ...BASE_SETTINGS, showNativeControl: false } : BASE_SETTINGS
      const { root, unmount } = await mountPanel({ sessions: { 'chat-1': state }, settings })
      expect(root.textContent).toBe('')
      unmount()
    }
    for (const settings of [
      { ...BASE_SETTINGS, enabled: false },
      { ...BASE_SETTINGS, showNativeControl: false },
      null,
    ]) {
      const state = settings === null
        ? session({ activity: [], masterEnabled: false })
        : session({ activity: [] })
      const { root, unmount } = await mountPanel({ sessions: { 'chat-1': state }, settings })
      expect(root.textContent).toBe('')
      unmount()
    }
  })

  it('hides a default-off conversation that never enabled the advisor', async () => {
    for (const state of [
      session({ enabled: false }),
      session({ enabled: false, activity: [] }),
    ]) {
      const { root, unmount } = await mountPanel({ sessions: { 'chat-1': state }, settings: OFF_DEFAULT })
      expect(root.textContent).toBe('')
      unmount()
    }
  })

  it('keeps the panel available when an off conversation has review history or an active review', async () => {
    const history = await mountPanel({
      sessions: { 'chat-1': session({ enabled: false, activity: [activity({ outcome: 'no_concerns' })] }) },
      settings: OFF_DEFAULT,
    })
    const historyTrigger = triggerIn(history.root)
    expect(historyTrigger.getAttribute('data-advisor-status')).toBe('disabled')
    expect(historyTrigger.textContent).toContain('已关闭')
    expect(historyTrigger.textContent).toContain('审阅 1 次')
    history.unmount()

    const active = await mountPanel({
      sessions: {
        'chat-1': session({
          enabled: false,
          review: { reviewId: 'r1', startedAt: 1, phase: 'final', trigger: 'step-cadence', step: 3 },
        }),
      },
      settings: OFF_DEFAULT,
    })
    const activeTrigger = triggerIn(active.root)
    expect(activeTrigger.getAttribute('data-advisor-status')).toBe('reviewing')
    expect(activeTrigger.textContent).toContain('正在审阅')
    const activeDialog = await openPanel(activeTrigger)
    expect(activeDialog.textContent).toContain('第 3 步')
    active.unmount()

    const restored = await mountPanel({
      sessions: {
        'chat-1': session({
          enabled: true,
          recorded: true,
          sessionEnabled: true,
          activity: [activity({ outcome: 'no_concerns' })],
        }),
      },
      settings: OFF_DEFAULT,
    })
    await act(async () => { await restored.store.advisor.setSession('chat-1', null) })
    const restoredTrigger = triggerIn(restored.root)
    expect(restoredTrigger.getAttribute('data-advisor-status')).toBe('disabled')
    expect(restoredTrigger.textContent).toContain('审阅 1 次')
    restored.unmount()
  })

  it('follows the live global default for a conversation that never set its own switch', async () => {
    const { root, store } = await mountPanel({
      sessions: { 'chat-1': session({ enabled: false, activity: [] }) },
      settings: OFF_DEFAULT,
    })
    expect(root.textContent).toBe('')

    await act(async () => { await store.advisor.setSettings({ nativeDefaultEnabled: true }) })
    const onTrigger = triggerIn(root)
    expect(onTrigger.getAttribute('data-advisor-status')).toBe('unreviewed')
    expect(onTrigger.textContent).toContain('审阅 0 次')

    await act(async () => { await store.advisor.setSettings({ nativeDefaultEnabled: false }) })
    expect(root.textContent).toBe('')
  })

  it('hides a default-off session when switching to it from a visible one', async () => {
    const { root, store, rerender } = await mountPanel({
      sessions: {
        'chat-1': session({ sessionId: 'chat-1', enabled: true, recorded: true, sessionEnabled: true, activity: [] }),
        'chat-2': session({ sessionId: 'chat-2', enabled: false, activity: [] }),
      },
      settings: OFF_DEFAULT,
      sessionId: 'chat-1',
    })
    expect(triggerIn(root).getAttribute('data-advisor-status')).toBe('unreviewed')
    rerender(
      <div data-testid="panel-host">
        <AdvisorPanel acp={store} sessionId="chat-2" />
      </div>,
    )
    await act(async () => {})
    expect(root.textContent).toBe('')
  })

  it('reveals the panel when the conversation enables the advisor and keeps it after switching off', async () => {
    const { root, store, calls } = await mountPanel({
      sessions: { 'chat-1': session({ enabled: false, activity: [] }) },
      settings: OFF_DEFAULT,
    })
    expect(root.textContent).toBe('')

    await act(async () => { await store.advisor.setSession('chat-1', true) })
    const onTrigger = triggerIn(root)
    expect(onTrigger.getAttribute('data-advisor-status')).toBe('unreviewed')
    expect(onTrigger.textContent).toContain('未审阅')
    expect(callsTo(calls, 'session/advisor-set')).toEqual([{ dshSessionId: 'chat-1', enabled: true }])

    await act(async () => { await store.advisor.setSession('chat-1', false) })
    const offTrigger = triggerIn(root)
    expect(offTrigger.getAttribute('data-advisor-status')).toBe('disabled')
    expect(offTrigger.textContent).toContain('已关闭')
    expect(offTrigger.textContent).toContain('审阅 0 次')
    expect(callsTo(calls, 'session/advisor-set')).toEqual([
      { dshSessionId: 'chat-1', enabled: true },
      { dshSessionId: 'chat-1', enabled: false },
    ])

    await act(async () => { await store.advisor.setSession('chat-1', null) })
    expect(root.textContent).toBe('')
    expect(callsTo(calls, 'session/advisor-set')).toEqual([
      { dshSessionId: 'chat-1', enabled: true },
      { dshSessionId: 'chat-1', enabled: false },
      { dshSessionId: 'chat-1', enabled: null },
    ])
  })

  it('still shows a conversation switched off after being enabled, with its off status and review count', async () => {
    const { root } = await mountPanel({
      sessions: {
        'chat-1': session({ visible: false, enabled: false, recorded: true, sessionEnabled: false, activity: [] }),
      },
      settings: OFF_DEFAULT,
    })
    const trigger = triggerIn(root)
    expect(trigger.getAttribute('data-advisor-status')).toBe('disabled')
    expect(trigger.textContent).toContain('顾问')
    expect(trigger.textContent).toContain('已关闭')
    expect(trigger.textContent).toContain('审阅 0 次')
    expect(trigger.getAttribute('title')).toBe('顾问 · 已关闭 · 审阅 0 次 · 介入 0 次')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-controls')).toBeNull()
    const live = root.querySelector('.ntr-advisor-sr')
    expect(live?.getAttribute('role')).toBe('status')
    expect(live?.getAttribute('aria-live')).toBe('polite')
    expect(live?.textContent).toBe('顾问审阅：已关闭 · 审阅 0 次 · 介入 0 次')
  })

  it('shows unconfigured and unreviewed states, using the session route for configuration', async () => {
    const unconfigured = await mountPanel({
      sessions: { 'chat-1': session({ enabled: true, recorded: true, sessionEnabled: true, configured: false, activity: [] }) },
      settings: NO_MODEL_SETTINGS,
    })
    const unconfiguredTrigger = triggerIn(unconfigured.root)
    expect(unconfiguredTrigger.getAttribute('data-advisor-status')).toBe('unconfigured')
    expect(unconfiguredTrigger.textContent).toContain('未配置')
    expect(unconfiguredTrigger.textContent).toContain('审阅 0 次')
    unconfigured.unmount()

    // A session route configures the panel even while the global default has no model.
    const routed = await mountPanel({
      sessions: {
        'chat-1': session({
          enabled: true,
          recorded: true,
          sessionEnabled: true,
          configured: false,
          sessionRoute: { channel: 'native', model: { provider: 'a', model: 'b' } },
          activity: [],
        }),
      },
      settings: NO_MODEL_SETTINGS,
    })
    const routedTrigger = triggerIn(routed.root)
    expect(routedTrigger.getAttribute('data-advisor-status')).toBe('unreviewed')
    expect(routedTrigger.textContent).toContain('未审阅')
    expect(routedTrigger.textContent).toContain('审阅 0 次')
    expect(routedTrigger.getAttribute('title')).toBe('顾问 · 未审阅 · 审阅 0 次 · 介入 0 次')
    const dialog = await openPanel(routedTrigger)
    expect(within(dialog).getByText('尚无审阅记录。')).toBeTruthy()
    expect(dialog.textContent).toContain('审阅 0 次 · 介入 0 次')
  })

  it('keeps outcome details in the record list until a record is opened', async () => {
    const latest = activity({
      id: 'a1', reviewId: 'r1', at: Date.UTC(2026, 0, 1, 12, 34, 56),
      outcome: 'no_concerns', phase: 'final', trigger: 'step-cadence',
      turn: 4, step: 12, durationMs: 42, delivery: 'returned',
      provider: 'p', model: 'm1', effort: 'high',
      input: { included: 8, omitted: 3, imagesIncluded: 1, imagesOmitted: 2, diffIncluded: true },
    })
    const older = activity({ id: 'a0', reviewId: 'r0', outcome: 'advice', advice: 'Older advice', step: 9 })
    const { root } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [latest, older] }) },
    })
    const trigger = triggerIn(root)
    expect(trigger.getAttribute('data-advisor-status')).toBe('passed')
    expect(trigger.textContent).toContain('审阅 2 次')
    expect(trigger.textContent).toContain('介入 1 次')
    expect(trigger.textContent).not.toContain('已通过')
    expect(trigger.textContent).not.toContain('第 12 步')
    expect(trigger.getAttribute('title')).toBe('顾问 · 审阅 2 次 · 介入 1 次')

    const dialog = await openPanel(trigger)
    expect(document.body.contains(dialog)).toBe(true)
    expect(root.contains(dialog)).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id)
    expect(dialog.textContent).toContain('审阅 2 次 · 介入 1 次')
    expect(dialog.querySelector('.ntr-advisor-detail')).toBeNull()
    const items = dialog.querySelectorAll<HTMLLIElement>('.ntr-advisor-record')
    expect(items).toHaveLength(2)
    const first = items[0]
    expect(first.getAttribute('data-outcome')).toBe('no_concerns')
    expect(first.getAttribute('data-delivery')).toBe('returned')
    expect(first.textContent).toContain('已通过')
    expect(first.textContent).toContain('第 4 回合')
    expect(first.textContent).toContain('第 12 步')
    expect(first.textContent).not.toContain('耗时')

    await act(async () => { fireEvent.click(first.querySelector('button') as HTMLButtonElement) })
    const detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(detail.textContent).toContain('耗时 42 毫秒')
    expect(detail.textContent).toContain('第 4 回合')
    expect(detail.textContent).toContain('第 12 步')
    expect(detail.textContent).toContain('交付前')
    expect(detail.textContent).toContain('按模型步数')
    expect(detail.textContent).toContain('p / m1')
    expect(detail.textContent).toContain('思考 high')
    expect(detail.textContent).toContain('未介入')
    expect(detail.textContent).toContain('顾问看到 8 条消息，省略 3 条')
    expect(detail.textContent).toContain('图片：1 张已传入，2 张省略')
    expect(detail.textContent).toContain('含工作区改动对照')
    const time = detail.querySelector('time')
    expect(time?.getAttribute('dateTime')).toBe(new Date(latest.at).toISOString())
    expect(time?.textContent).toMatch(/^\d{2}:\d{2}:\d{2}$/)
    expect(items[1].textContent).toContain('有建议')
    expect(items[1].textContent).toContain('Older advice')
  })

  it('shows failed outcome details on demand and never guesses a missing position', async () => {
    const failed = activity({
      id: 'a2', reviewId: 'r2', outcome: 'provider_error', failureReason: 'provider down',
      detail: 'retry exhausted', phase: 'mid', trigger: 'compaction', delivery: 'failed',
      durationMs: 80,
    })
    const consult = activity({
      id: 'a3', reviewId: 'r3', outcome: 'advice', advice: 'Check this', phase: 'consult',
      trigger: 'tool-request', delivery: 'returned', durationMs: 10,
    })
    const { root } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [failed, consult] }) },
    })
    const trigger = triggerIn(root)
    expect(trigger.getAttribute('data-advisor-status')).toBe('failed')
    expect(trigger.textContent).toContain('审阅 2 次')
    expect(trigger.textContent).toContain('介入 1 次')
    expect(trigger.textContent).not.toContain('审阅失败')
    const dialog = await openPanel(trigger)
    const items = dialog.querySelectorAll<HTMLLIElement>('.ntr-advisor-record')
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toContain('模型服务失败')
    expect(items[0].textContent).toContain('位置未知')
    await act(async () => { fireEvent.click(items[0].querySelector('button') as HTMLButtonElement) })
    let detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(detail.textContent).toContain('provider down')
    expect(detail.textContent).toContain('回合中')
    expect(detail.textContent).toContain('上下文压缩后')
    expect(detail.textContent).toContain('未介入')
    expect(detail.textContent).not.toContain('retry exhausted')

    await act(async () => { fireEvent.click(items[1].querySelector('button') as HTMLButtonElement) })
    detail = within(dialog).getByRole('region', { name: '审阅详情' })
    // The older consult entry uses the on-demand position rather than a guessed step.
    expect(detail.textContent).toContain('按需')
    expect(detail.textContent).toContain('按需咨询')
    expect(detail.textContent).toContain('按需询问')
  })

  it('renders a successful review note as a neutral note rather than an error', async () => {
    const noted = activity({
      id: 'a4', reviewId: 'r4', outcome: 'no_concerns', step: 4,
      detail: 'retried without images after provider error: [PROVIDER] 内容过长',
      durationMs: 30,
    })
    const { root } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [noted] }) },
    })
    const dialog = await openPanel(triggerIn(root))
    const item = dialog.querySelector<HTMLLIElement>('.ntr-advisor-record')
    await act(async () => { fireEvent.click(item?.querySelector('button') as HTMLButtonElement) })
    const detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(detail.querySelector('.ntr-advisor-error')).toBeNull()
    const notes = Array.from(detail.querySelectorAll('.ntr-advisor-detail-note')).map(node => node.textContent ?? '')
    expect(notes.some(text => text.includes('retried without images'))).toBe(true)
  })

  it('shows the active review on demand, stops only that review, and keeps the review on failure', async () => {
    let releaseStop: (() => void) | undefined
    let failStop = true
    const previous = activity({ id: 'prev', reviewId: 'r-prev', outcome: 'no_concerns', step: 6 })
    const state = session({
      sessionId: 'chat-1',
      activity: [previous],
      review: {
        reviewId: 'r-active',
        startedAt: Date.UTC(2026, 0, 1, 13, 0, 0),
        phase: 'mid',
        trigger: 'step-cadence',
        turn: 2,
        step: 7,
      },
    })
    const { root, calls } = await mountPanel({
      sessions: { 'chat-1': state },
      intercept: async (endpoint, _payload, next) => {
        if (endpoint !== 'session/advisor-stop') return next()
        if (failStop) {
          failStop = false
          await new Promise<void>(resolve => { releaseStop = resolve })
          return { ok: false, error: { code: 'stop_failed', message: 'stop failed' } }
        }
        return next()
      },
    })
    const trigger = triggerIn(root)
    expect(trigger.getAttribute('data-advisor-status')).toBe('reviewing')
    expect(trigger.textContent).toContain('正在审阅')
    expect(trigger.textContent).toContain('审阅 1 次')
    expect(trigger.textContent).toContain('介入 0 次')
    expect(trigger.textContent).not.toContain('第 7 步')
    expect(trigger.getAttribute('title')).toBe('顾问 · 正在审阅 · 审阅 1 次 · 介入 0 次')
    const dialog = await openPanel(trigger)
    expect(within(dialog).queryByRole('region', { name: '当前审阅' })).toBeNull()
    const liveButton = dialog.querySelector<HTMLButtonElement>('.ntr-advisor-record-live .ntr-advisor-record-btn')
    expect(liveButton?.textContent).toContain('正在审阅')
    expect(liveButton?.textContent).toContain('第 7 步')
    await act(async () => { fireEvent.click(liveButton as HTMLButtonElement) })
    const active = within(dialog).getByRole('region', { name: '当前审阅' })
    expect(active.textContent).toContain('正在审阅')
    expect(active.textContent).toContain('开始')
    expect(active.textContent).toContain('回合中')
    expect(active.textContent).toContain('按模型步数')
    expect(active.textContent).toContain('第 2 回合')
    expect(active.textContent).toContain('第 7 步')
    expect(active.textContent).toContain('仅停止本次审阅，不会取消主任务。')
    const stopButton = within(active).getByRole('button', { name: '仅停止本次审阅' }) as HTMLButtonElement

    await act(async () => { fireEvent.click(stopButton) })
    expect(stopButton.disabled).toBe(true)
    expect(callsTo(calls, 'session/advisor-stop')).toEqual([{ dshSessionId: 'chat-1' }])
    await act(async () => { releaseStop?.() })
    await waitFor(() => {
      expect(within(screen.getByRole('dialog', { name: '顾问审阅详情' })).getByRole('alert').textContent).toContain('stop failed')
    })
    expect(within(screen.getByRole('dialog', { name: '顾问审阅详情' })).getByRole('region', { name: '当前审阅' })).toBeTruthy()
    expect(trigger.getAttribute('data-advisor-status')).toBe('reviewing')
    expect((within(screen.getByRole('dialog', { name: '顾问审阅详情' })).getByRole('button', { name: '仅停止本次审阅' }) as HTMLButtonElement).disabled).toBe(false)

    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: '顾问审阅详情' })).getByRole('button', { name: '仅停止本次审阅' }))
    })
    await waitFor(() => {
      expect(trigger.getAttribute('data-advisor-status')).toBe('passed')
    })
    expect(within(screen.getByRole('dialog', { name: '顾问审阅详情' })).queryByRole('region', { name: '当前审阅' })).toBeNull()
    expect(callsTo(calls, 'session/advisor-stop')).toHaveLength(2)
    expect(calls.some(call => call.endpoint === 'session/cancel')).toBe(false)
  })

  it('confirms and ignores pending suggestions through state.sessionId + reviewId, keeps details on failure', async () => {
    const pendingOne = activity({
      id: 'p1', reviewId: 'r1', advice: 'Fix one', delivery: 'pending_confirmation',
      outcome: 'advice', step: 3, turn: 1, provider: 'p', model: 'm1',
    })
    const pendingTwo = activity({
      id: 'p2', reviewId: 'r2', advice: 'Fix two', delivery: 'pending_confirmation',
      outcome: 'advice', toolCalls: 5,
    })
    const failFirstSettle = { pending: true }
    const { root, calls, sessions } = await mountPanel({
      sessions: {
        'chat-1': session({
          sessionId: 'chat-1',
          activity: [pendingOne, pendingTwo],
        }),
      },
      intercept: async (endpoint, payload, next) => {
        if (endpoint === 'session/advisor-settle' && payload.reviewId === 'r1' && payload.accept === true && failFirstSettle.pending) {
          failFirstSettle.pending = false
          return { ok: false, error: { code: 'settle_failed', message: 'settle failed' } }
        }
        return next()
      },
    })
    const trigger = triggerIn(root)
    expect(trigger.textContent).toContain('审阅 2 次')
    expect(trigger.textContent).toContain('介入 0 次')
    expect(trigger.textContent).toContain('待确认 2')
    expect(trigger.textContent).not.toContain('有建议')
    const live = root.querySelector('.ntr-advisor-sr')
    expect(live?.textContent).toContain('待确认 2')
    const dialog = await openPanel(trigger)
    const records = (): HTMLLIElement[] => Array.from(dialog.querySelectorAll<HTMLLIElement>('.ntr-advisor-record'))
    expect(records()).toHaveLength(2)
    expect(records()[0].textContent).toContain('待确认')
    expect(records()[1].textContent).toContain('待确认')
    expect(dialog.querySelector('.ntr-advisor-detail')).toBeNull()

    await act(async () => { fireEvent.click(records()[0].querySelector('button') as HTMLButtonElement) })
    let detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(detail.textContent).toContain('Fix one')
    expect(detail.textContent).toContain('第 1 回合')
    expect(detail.textContent).toContain('第 3 步')
    expect(detail.textContent).toContain('p / m1')

    // A failed confirm keyed by reviewId keeps the advice and its actions visible.
    await act(async () => {
      fireEvent.click(within(detail).getByRole('button', { name: '确认后续修正' }))
    })
    await waitFor(() => {
      expect(within(detail).getByRole('alert').textContent).toContain('settle failed')
    })
    expect(callsTo(calls, 'session/advisor-settle')).toEqual([
      { dshSessionId: 'chat-1', reviewId: 'r1', accept: true },
    ])
    expect(within(detail).getByText('Fix one')).toBeTruthy()
    expect(dialog.querySelector('[data-review-id="r1"].ntr-advisor-detail')).toBeTruthy()

    // Switching records shows the sibling's own pending advice and actions.
    await act(async () => { fireEvent.click(records()[1].querySelector('button') as HTMLButtonElement) })
    detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(detail.textContent).toContain('Fix two')
    expect(detail.textContent).toContain('第 5 次工具调用')
    expect(within(detail).queryByRole('alert')).toBeNull()
    expect(within(detail).getByRole('button', { name: '忽略此建议' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(within(detail).getByRole('button', { name: '忽略此建议' }))
    })
    expect(callsTo(calls, 'session/advisor-settle')).toEqual([
      { dshSessionId: 'chat-1', reviewId: 'r1', accept: true },
      { dshSessionId: 'chat-1', reviewId: 'r2', accept: false },
    ])
    await waitFor(() => {
      expect(sessions.get('chat-1')?.activity?.find(item => item.reviewId === 'r2')?.delivery).toBe('dropped')
    })
    detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(within(detail).queryByRole('button', { name: '确认后续修正' })).toBeNull()
    expect(detail.textContent).toContain('已丢弃')

    // Retrying confirm succeeds: the pending flag disappears and the delivery receipt is injected.
    await act(async () => { fireEvent.click(records()[0].querySelector('button') as HTMLButtonElement) })
    detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(within(detail).getByText('Fix one')).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(detail).getByRole('button', { name: '确认后续修正' }))
    })
    await waitFor(() => {
      expect(sessions.get('chat-1')?.activity?.find(item => item.reviewId === 'r1')?.delivery).toBe('injected')
    })
    expect(trigger.textContent).not.toContain('待确认')
    expect(trigger.textContent).toContain('介入 1 次')
    detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(detail.textContent).toContain('已加入对话')
  })

  it('disables pending confirmation when the host answer carries no session identity', async () => {
    const pending = activity({
      id: 'p1', reviewId: 'r1', advice: 'Needs identity', delivery: 'pending_confirmation', outcome: 'advice',
    })
    const { root, calls } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: undefined, activity: [pending] }) },
    })
    const dialog = await openPanel(triggerIn(root))
    await act(async () => { fireEvent.click(dialog.querySelector('.ntr-advisor-record-btn') as HTMLButtonElement) })
    const detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(within(detail).getByText('当前宿主未提供会话身份，无法提交确认。')).toBeTruthy()
    const confirm = within(detail).getByRole('button', { name: '确认后续修正' }) as HTMLButtonElement
    const ignore = within(detail).getByRole('button', { name: '忽略此建议' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    expect(ignore.disabled).toBe(true)
    expect(within(detail).getByText('Needs identity')).toBeTruthy()
    await act(async () => { fireEvent.click(confirm) })
    expect(callsTo(calls, 'session/advisor-settle')).toEqual([])
  })

  it('starts as a list-only dialog, expands the picked record, and collapses on demand', async () => {
    const advice = activity({
      id: 'a1', reviewId: 'r1', outcome: 'advice', delivery: 'returned', advice: 'Look at this', step: 5,
    })
    const passed = activity({ id: 'a2', reviewId: 'r2', outcome: 'no_concerns', step: 4 })
    const { root } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [advice, passed] }) },
    })
    const dialog = await openPanel(triggerIn(root))
    expect(dialog.classList.contains('has-detail')).toBe(false)
    expect(dialog.classList.contains('is-solo')).toBe(false)
    expect(dialog.querySelector('.ntr-advisor-detail')).toBeNull()
    const buttons = (): HTMLButtonElement[] => Array.from(dialog.querySelectorAll<HTMLButtonElement>('.ntr-advisor-record-btn'))
    expect(buttons()).toHaveLength(2)
    expect(buttons()[0].getAttribute('aria-expanded')).toBe('false')

    await act(async () => { fireEvent.click(buttons()[0]) })
    expect(dialog.classList.contains('has-detail')).toBe(true)
    expect(buttons()[0].getAttribute('aria-expanded')).toBe('true')
    const detail = within(dialog).getByRole('region', { name: '审阅详情' })
    expect(buttons()[0].getAttribute('aria-controls')).toBe(detail.id)
    expect(detail.textContent).toContain('Look at this')
    expect(document.activeElement).toBe(detail)

    // The same record toggles back to the list, and a collapse button returns focus to the row.
    await act(async () => { fireEvent.click(buttons()[0]) })
    expect(dialog.querySelector('.ntr-advisor-detail')).toBeNull()
    expect(document.activeElement).toBe(buttons()[0])
    await act(async () => { fireEvent.click(buttons()[1]) })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '收起详情' })) })
    expect(dialog.querySelector('.ntr-advisor-detail')).toBeNull()
    expect(document.activeElement).toBe(buttons()[1])

    // A single surviving record collapses the two-pane dialog into a solo detail pane.
    cleanup()
    const single = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [advice] }) },
    })
    const oneDialog = await openPanel(triggerIn(single.root))
    expect(oneDialog.classList.contains('is-solo')).toBe(false)
    await act(async () => { fireEvent.click(oneDialog.querySelector('.ntr-advisor-record-btn') as HTMLButtonElement) })
    expect(oneDialog.classList.contains('has-detail')).toBe(true)
    expect(oneDialog.classList.contains('is-solo')).toBe(true)
    expect(document.activeElement).toBe(oneDialog.querySelector('.ntr-advisor-detail'))
    await act(async () => { fireEvent.click(within(oneDialog).getByRole('button', { name: '收起详情' })) })
    expect(oneDialog.classList.contains('is-solo')).toBe(false)
    expect(oneDialog.querySelector('.ntr-advisor-detail')).toBeNull()
  })

  it('shows the session\'s bounded activity history', async () => {
    const items = Array.from({ length: 20 }, (_, index) => activity({
      id: `a${String(index)}`,
      reviewId: `r${String(index)}`,
      at: Date.UTC(2026, 0, 1, 12, 0, 0) - index * 60_000,
      step: 1000 + index,
      outcome: 'no_concerns',
    }))
    const { root } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: items }) },
    })
    const trigger = triggerIn(root)
    expect(trigger.textContent).toContain('审阅 20 次')
    expect(trigger.textContent).toContain('介入 0 次')
    expect(trigger.textContent).not.toContain('第 1000 步')
    const dialog = await openPanel(trigger)
    const rows = dialog.querySelectorAll<HTMLLIElement>('.ntr-advisor-record')
    expect(rows).toHaveLength(20)
    expect(rows[0].textContent).toContain('第 1000 步')
    expect(rows[19].textContent).toContain('第 1019 步')
    expect(dialog.textContent).not.toContain('第 1020 步')
    expect(dialog.querySelector('.ntr-advisor-detail')).toBeNull()
  })
})

describe('AdvisorPanel lifecycle, isolation and keyboard', () => {
  it('force-loads on mount and reopen, closes on session switch, and closes when hidden', async () => {
    const stateOne = session({ sessionId: 'chat-1', activity: [activity({ outcome: 'no_concerns', step: 2 })] })
    const stateTwo = session({ sessionId: 'chat-2', activity: [activity({ reviewId: 'r2', outcome: 'no_concerns', step: 9 })] })
    const { root, store, calls, rerender, unmount } = await mountPanel({
      sessions: { 'chat-1': stateOne, 'chat-2': stateTwo },
    })
    const loads = (sid?: string): number => calls.filter(call => call.endpoint === 'session/advisor'
      && (sid === undefined || (call.payload as { dshSessionId?: string }).dshSessionId === sid)).length
    const mountedLoads = loads('chat-1')
    expect(mountedLoads).toBeGreaterThanOrEqual(1)
    const trigger = triggerIn(root)
    const dialog = await openPanel(trigger)
    expect(loads('chat-1')).toBe(mountedLoads + 1)
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    const reopened = await openPanel(trigger)
    expect(reopened).toBeTruthy()
    expect(loads('chat-1')).toBe(mountedLoads + 2)

    // Switching sessions closes the popover and force-loads the new session.
    rerender(
      <div data-testid="panel-host">
        <AdvisorPanel acp={store} sessionId="chat-2" />
      </div>,
    )
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(loads('chat-2')).toBeGreaterThan(0)
    const switchedTrigger = triggerIn(root)
    expect(switchedTrigger.getAttribute('data-advisor-status')).toBe('passed')
    expect(switchedTrigger.textContent).toContain('审阅 1 次')
    const switchedDialog = await openPanel(switchedTrigger)
    expect(switchedDialog.textContent).toContain('第 9 步')

    // Globally hiding the advisor closes the open popover and removes the trigger.
    await act(async () => { await store.advisor.setSettings({ showNativeControl: false }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(root.textContent).toBe('')
    await act(async () => { await store.advisor.setSettings({ showNativeControl: true }) })
    expect(triggerIn(root)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    unmount()
  })

  it('keeps two concurrent panels isolated by session', async () => {
    const one = session({
      sessionId: 'chat-1',
      activity: [
        activity({
          id: 'one-pending', reviewId: 'review-one', sessionId: 'chat-1',
          advice: 'One advice', delivery: 'pending_confirmation', outcome: 'advice', step: 1,
        }),
      ],
    })
    const two = session({
      sessionId: 'chat-2',
      activity: [activity({ id: 'two-log', reviewId: 'review-two', sessionId: 'chat-2', outcome: 'no_concerns', step: 4 })],
      review: {
        reviewId: 'review-two-active', startedAt: Date.UTC(2026, 0, 1, 13, 0, 0),
        phase: 'final', trigger: 'compaction', turn: 3, step: 4,
      },
    })
    const host = createPanelHost({ sessions: { 'chat-1': one, 'chat-2': two } })
    const { store } = makeStore(host.rpc)
    await act(async () => {
      await store.advisor.refresh()
      await store.advisor.loadSession('chat-1')
      await store.advisor.loadSession('chat-2')
    })
    const rendered = render(
      <div>
        <div data-testid="one"><AdvisorPanel acp={store} sessionId="chat-1" /></div>
        <div data-testid="two"><AdvisorPanel acp={store} sessionId="chat-2" /></div>
      </div>,
    )
    await act(async () => {})
    const rootOne = rendered.getByTestId('one')
    const rootTwo = rendered.getByTestId('two')
    const triggerOne = triggerIn(rootOne)
    const triggerTwo = triggerIn(rootTwo)
    expect(triggerOne.getAttribute('data-advisor-status')).toBe('advice')
    expect(triggerOne.textContent).toContain('审阅 1 次')
    expect(triggerOne.textContent).toContain('待确认 1')
    expect(triggerTwo.getAttribute('data-advisor-status')).toBe('reviewing')
    expect(triggerTwo.textContent).toContain('正在审阅')
    expect(triggerTwo.textContent).toContain('审阅 1 次')

    const dialogOne = await openPanel(triggerOne)
    expect(dialogOne.textContent).toContain('One advice')
    expect(dialogOne.textContent).not.toContain('review-two')
    expect(triggerOne.getAttribute('aria-expanded')).toBe('true')
    expect(triggerTwo.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(dialogOne.querySelector('.ntr-advisor-record-btn') as HTMLButtonElement) })
    await act(async () => {
      fireEvent.click(within(dialogOne).getByRole('button', { name: '确认后续修正' }))
    })
    expect(callsTo(host.calls, 'session/advisor-settle')).toEqual([
      { dshSessionId: 'chat-1', reviewId: 'review-one', accept: true },
    ])
    expect(host.sessions.get('chat-2')).toEqual(two)
    expect(host.sessions.get('chat-1')?.activity?.[0].delivery).toBe('injected')

    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(triggerOne)

    const dialogTwo = await openPanel(triggerTwo)
    expect(dialogTwo.querySelector('[aria-label="当前审阅"]')).toBeNull()
    await act(async () => {
      fireEvent.click(dialogTwo.querySelector('.ntr-advisor-record-live .ntr-advisor-record-btn') as HTMLButtonElement)
    })
    expect(dialogTwo.querySelector('[aria-label="当前审阅"]')).toBeTruthy()
    expect(within(dialogTwo).getByRole('region', { name: '当前审阅' }).textContent).toContain('交付前')
    expect(within(dialogTwo).getByRole('region', { name: '当前审阅' }).textContent).toContain('上下文压缩后')
    expect(within(dialogTwo).getByRole('region', { name: '当前审阅' }).textContent).toContain('第 4 步')
    await act(async () => {
      fireEvent.click(within(dialogTwo).getByRole('button', { name: '仅停止本次审阅' }))
    })
    await waitFor(() => {
      expect(host.sessions.get('chat-2')?.review).toBeUndefined()
    })
    expect(callsTo(host.calls, 'session/advisor-stop')).toEqual([{ dshSessionId: 'chat-2' }])
    expect(host.sessions.get('chat-1')?.activity?.[0].delivery).toBe('injected')
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => {})
    expect(document.activeElement).toBe(triggerTwo)
  })

  it('manages focus, aria wiring, nested pointer isolation and Escape dismissal', async () => {
    const passed = activity({ outcome: 'no_concerns', step: 2 })
    const { root } = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [passed] }) },
    })
    const trigger = triggerIn(root)
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-controls')).toBeNull()
    const dialog = await openPanel(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id)
    expect(dialog.getAttribute('role')).toBe('dialog')
    expect(dialog.getAttribute('tabIndex')).toBe('-1')
    // The list is the first visible control; focus lands on its first record.
    expect(document.activeElement).toBe(dialog.querySelector('.ntr-advisor-record-btn'))
    fireEvent.pointerDown(dialog)
    expect(screen.getByRole('dialog', { name: '顾问审阅详情' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('dialog', { name: '顾问审阅详情' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-controls')).toBeNull()

    await openPanel(trigger)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('AdvisorPanel cadence copy', () => {
  it('omits the cadence suffix in on-demand mode and names it in automatic review', async () => {
    const onDemand = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [] }) },
      settings: { ...BASE_SETTINGS, mode: 'tool' },
    })
    const onDemandDialog = await openPanel(triggerIn(onDemand.root))
    expect(onDemandDialog.querySelector('.ntr-advisor-panel-sub')?.textContent).toBe('按需模式')
    onDemand.unmount()

    const automatic = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', activity: [] }) },
      settings: { ...BASE_SETTINGS, mode: 'proactive' },
    })
    const automaticDialog = await openPanel(triggerIn(automatic.root))
    expect(automaticDialog.querySelector('.ntr-advisor-panel-sub')?.textContent)
      .toBe('自动审查模式 · 按模型步数审阅')
  })

  it('hides when visiblePresets excludes the session preset and restores recorded on state when re-allowed', async () => {
    const mounted = await mountPanel({
      sessions: { 'chat-1': session({ sessionId: 'chat-1', preset: 'chat', visible: true, recorded: true, sessionEnabled: true, enabled: false, activity: [] }) },
      settings: { ...BASE_SETTINGS, visiblePresets: ['standard'] },
    })
    expect(mounted.root.querySelector('.ntr-advisor-panel-trigger')).toBeNull()
    await act(async () => { await mounted.store.advisor.setSettings({ visiblePresets: ['chat'] }) })
    const trigger = triggerIn(mounted.root)
    expect(trigger.getAttribute('data-advisor-status')).toBe('unreviewed')
  })
})
