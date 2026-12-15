// @vitest-environment jsdom
/**
 * Advisor composer control (`conversation.input.left`): host-gated visibility,
 * the anchored advisor card (session switch, channel/model summary, settings
 * lead), and the per-session switch write.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdvisorControl } from '../src/client/advisor-control.tsx'
import { advisorChannelSummary } from '../src/client/advisor-popover.tsx'
import { acpSettingsDialogIsOpen, acpSettingsDialogPage, closeAcpSettingsDialog } from '../src/client/acp-ui.tsx'
import type {
  AcpAdvisorSessionState, AcpAdvisorSettings, AgentCatalogResult, AgentView,
} from '../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

afterEach(() => {
  cleanup()
  closeAcpSettingsDialog()
  vi.restoreAllMocks()
})

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect
}

/**
 * jsdom has no layout: every box measures 0×0, so the popup hook never places
 * the card and `popupStyle` keeps it visibility-hidden (out of the
 * accessibility tree). Give the trigger and the card real sizes so the
 * assertions exercise the card a browser would show.
 */
function defaultBox(element: HTMLElement): DOMRect {
  if (element.classList.contains('ntr-advisor-popover')) return rect(0, 0, 320, 200)
  if (element.classList.contains('ntr-advisor-control')) return rect(40, 600, 90, 28)
  return rect(0, 0, 0, 0)
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return defaultBox(this)
  })
})

function rpcWith(
  state: AcpAdvisorSessionState,
  calls: Array<{ endpoint: string; payload: unknown }>,
  settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    model: { provider: 'p', model: 'm' },
    showNativeControl: true,
  },
  models?: Array<{ provider: string; model: string; name: string }>,
) {
  return async (endpoint: string, payload: unknown) => {
    calls.push({ endpoint, payload })
    if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: settings } }
    if (endpoint === 'ui/advisor-models') {
      return { ok: true, value: models === undefined ? {} : { models, complete: true } }
    }
    if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
    if (endpoint === 'session/advisor-set') {
      const enabled = (payload as { enabled: boolean }).enabled
      return { ok: true, value: { advisor: { ...state, enabled, recorded: true } } }
    }
    return { ok: true, value: {} }
  }
}

async function mount(
  state: AcpAdvisorSessionState,
  settings?: AcpAdvisorSettings,
): Promise<{ calls: Array<{ endpoint: string; payload: unknown }>; container: HTMLElement; store: ReturnType<typeof makeStore>['store'] }> {
  const calls: Array<{ endpoint: string; payload: unknown }> = []
  const { store } = makeStore(rpcWith(state, calls, settings))
  await act(async () => {
    await store.advisor.refresh()
    await store.advisor.refreshModels()
    await store.advisor.loadSession('chat-1')
  })
  const { container } = render(<AdvisorControl acp={store} sessionId="chat-1" />)
  await act(async () => {})
  return { calls, container, store }
}

describe('AdvisorControl visibility', () => {
  it('stays hidden when the host marks the session ineligible', async () => {
    const { container } = await mount({ eligible: false, visible: false, enabled: false, configured: false })
    expect(container.textContent).toBe('')
  })

  it('stays hidden on a native conversation whose control is switched off', async () => {
    const { container } = await mount(
      { eligible: true, visible: false, enabled: true, configured: true },
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'p', model: 'm' }, showNativeControl: false },
    )
    expect(container.textContent).toBe('')
  })

  it('shows the control on eligible NTR conversations regardless of showNativeControl', async () => {
    const { container } = await mount(
      { eligible: true, visible: false, enabled: true, configured: true, ntr: true },
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'p', model: 'm' }, showNativeControl: false },
    )
    const trigger = within(container).getByRole('button', { name: /顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('follows a live preset switch on the same session id instead of the cached ntr flag', async () => {
    const { store, container } = await mount(
      { eligible: true, visible: false, enabled: true, configured: true, ntr: true },
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'p', model: 'm' }, showNativeControl: false },
    )
    expect(within(container).getByRole('button', { name: /顾问/ })).toBeTruthy()
    await act(async () => { store.noteAcpMode('chat-1', false) })
    expect(container.textContent).toBe('')
    await act(async () => { store.noteAcpMode('chat-1', true) })
    expect(within(container).getByRole('button', { name: /顾问/ })).toBeTruthy()
  })
})

describe('AdvisorControl card', () => {
  it('opens the card on click and writes the session switch from it', async () => {
    const { calls } = await mount({ eligible: true, visible: true, enabled: true, configured: true })
    const trigger = screen.getByRole('button', { name: /顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    expect(trigger.textContent).toContain('开')
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: '顾问' })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(card.id)
    expect(calls.filter(call => call.endpoint === 'session/advisor-set')).toEqual([])
    expect(within(card).getByText('原生模型')).toBeTruthy()
    expect(within(card).getByText('p / m')).toBeTruthy()
    const group = within(card).getByRole('group', { name: '本会话顾问开关' })
    const onButton = within(group).getByRole('button', { name: '开' })
    const offButton = within(group).getByRole('button', { name: '关' })
    expect(onButton.getAttribute('aria-pressed')).toBe('false')
    expect(within(group).getByRole('button', { name: '跟随默认' }).getAttribute('aria-pressed')).toBe('true')
    expect(offButton.getAttribute('aria-pressed')).toBe('false')
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: '跟随默认' }))

    await act(async () => { fireEvent.click(offButton) })
    expect(calls).toContainEqual({ endpoint: 'session/advisor-set', payload: { dshSessionId: 'chat-1', enabled: false } })
    expect(trigger.getAttribute('data-advisor')).toBe('off')
    expect(trigger.textContent).toContain('关')
    expect(within(card).getByRole('button', { name: '关' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('dialog', { name: '顾问' })).toBeTruthy()
  })

  it('opens the card and writes the switch on an eligible NTR conversation', async () => {
    const { calls } = await mount(
      { eligible: true, visible: false, enabled: false, configured: true, ntr: true },
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        model: { provider: 'p', model: 'm' },
        nativeDefaultEnabled: false,
        showNativeControl: false,
      },
    )
    const trigger = screen.getByRole('button', { name: /顾问/ })
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '开' })) })
    expect(calls).toContainEqual({ endpoint: 'session/advisor-set', payload: { dshSessionId: 'chat-1', enabled: true } })
    expect(trigger.getAttribute('data-advisor')).toBe('on')
  })

  it('confirms or dismisses a late suggestion once through its review id', async () => {
    const activity = {
      id: 'event-1', reviewId: '7', sessionId: 'chat-1', at: 1, phase: 'final' as const,
      trigger: 'tool-cadence' as const, sessionKind: 'ntr' as const, outcome: 'advice' as const,
      durationMs: 12, delivery: 'pending_confirmation' as const, advice: 'Restore the range.',
    }
    const state = { eligible: true, visible: true, enabled: true, configured: true, recorded: true, sessionEnabled: true, sessionId: 'chat-1', ntr: true as const, activity: [activity] }
    const { calls } = await mount(state)
    fireEvent.click(screen.getByRole('button', { name: /顾问/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认后续修正' })) })
    expect(calls).toContainEqual({ endpoint: 'session/advisor-settle', payload: { dshSessionId: 'chat-1', reviewId: '7', accept: true } })
  })

  it('opens the advisor settings tab from the card and closes the card', async () => {
    await mount({ eligible: true, visible: true, enabled: true, configured: true })
    fireEvent.click(screen.getByRole('button', { name: /顾问/ }))
    const card = screen.getByRole('dialog', { name: '顾问' })
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '顾问设置' })) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('marks a native advisor model missing from the host catalog as stale in the card', async () => {
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      model: { provider: 'gone', model: 'lost' },
      fallbacks: [
        { provider: 'p', model: 'm' },
        { provider: 'gone2', model: 'lost2' },
      ],
      showNativeControl: true,
    }
    const calls: Array<{ endpoint: string; payload: unknown }> = []
    const { store } = makeStore(rpcWith(
      { eligible: true, visible: true, enabled: true, configured: true },
      calls,
      settings,
      [{ provider: 'p', model: 'm', name: 'Model M' }],
    ))
    await act(async () => {
      await store.advisor.refresh()
      await store.advisor.loadSession('chat-1')
    })
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /顾问/ })) })
    const card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByText(/gone \/ lost（已失效）/)).toBeTruthy()
    expect(within(card).getByText(/所选模型已失效/)).toBeTruthy()
    expect(within(card).getByText('另有 2 个兜底（1 个已失效）')).toBeTruthy()
  })

  it('explains an unconfigured advisor and leads to settings without a switch', async () => {
    const { calls } = await mount(
      { eligible: true, visible: true, enabled: false, configured: false },
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, showNativeControl: true },
    )
    const trigger = screen.getByRole('button', { name: '顾问（未配置）' })
    expect(trigger.getAttribute('data-advisor')).toBe('unconfigured')
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByText(/尚未配置顾问/)).toBeTruthy()
    expect(within(card).queryByRole('group', { name: '本会话顾问开关' })).toBeNull()
    expect(within(card).getByText('模型未配置')).toBeTruthy()
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '配置顾问' })) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(calls.some(call => call.endpoint === 'session/advisor-set')).toBe(false)
  })

  it('reads 未启用 and leads to settings while the master switch is off', async () => {
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: false,
      model: { provider: 'p', model: 'm' },
      showNativeControl: true,
    }
    const { calls } = await mount(
      { eligible: true, visible: true, enabled: true, configured: true, masterEnabled: false },
      settings,
    )
    const trigger = screen.getByRole('button', { name: /顾问/ })
    expect(trigger.getAttribute('data-advisor')).toBe('disabled')
    expect(trigger.textContent).toContain('未启用')
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: '顾问' })
    expect(within(card).getByText(/顾问总开关已关闭/)).toBeTruthy()
    expect(within(card).queryByRole('group', { name: '本会话顾问开关' })).toBeNull()
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '顾问设置' })) })
    expect(acpSettingsDialogIsOpen()).toBe(true)
    expect(acpSettingsDialogPage()).toBe('advisor')
    expect(calls.some(call => call.endpoint === 'session/advisor-set')).toBe(false)
  })

  it('keeps the in-flight switch locked across close/reopen and shows a failed write in-card', async () => {
    let release: (() => void) | undefined
    const calls: Array<{ endpoint: string; payload: unknown }> = []
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, recorded: true, configured: true }
    const settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      model: { provider: 'p', model: 'm' },
      showNativeControl: true,
      nativeDefaultEnabled: true,
    }
    const { store } = makeStore(async (endpoint, payload) => {
      calls.push({ endpoint, payload })
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: settings } }
      if (endpoint === 'ui/advisor-models') return { ok: true, value: { models: [] } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') {
        await new Promise<void>(resolve => { release = resolve })
        return { ok: false, error: { code: 'persist_failed', message: 'switch failed' } }
      }
      return { ok: true, value: {} }
    })
    await act(async () => {
      await store.advisor.refresh()
      await store.advisor.refreshModels()
      await store.advisor.loadSession('chat-1')
    })
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => {})
    const trigger = screen.getByRole('button', { name: /顾问/ })
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog')
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '关' })) })
    expect(calls.filter(call => call.endpoint === 'session/advisor-set')).toHaveLength(1)
    expect(within(card).getByRole('button', { name: '关' }).getAttribute('aria-disabled')).toBe('true')
    // Closing and reopening the card must not reset the lock while the RPC is pending.
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    const reopened = screen.getByRole('dialog')
    expect(within(reopened).getByRole('button', { name: '关' }).getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      release?.()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(within(reopened).getByRole('alert').textContent).toContain('switch failed')
    expect(trigger.getAttribute('data-advisor')).toBe('on')
    expect(within(reopened).getByRole('button', { name: '关' }).getAttribute('aria-disabled')).toBeNull()
  })

  it('closes on Escape and outside pointers, and ignores composing Escape and inside pointers', async () => {
    await mount({ eligible: true, visible: true, enabled: true, configured: true })
    const trigger = screen.getByRole('button', { name: /顾问/ })
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog')
    fireEvent.pointerDown(card)
    fireEvent.pointerDown(trigger)
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('derives visibility, configured and default state from live settings changes', async () => {
    let settings: AcpAdvisorSettings = {
      ...DEFAULT_ADVISOR_SETTINGS,
      enabled: true,
      model: { provider: 'p', model: 'm' },
      showNativeControl: true,
      nativeDefaultEnabled: false,
    }
    const sessionState: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: false, configured: true }
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: settings } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as Record<string, unknown>
        settings = { ...settings }
        for (const key of ['showNativeControl', 'nativeDefaultEnabled', 'enabled', 'channel'] as const) {
          if (patch[key] !== undefined) settings[key] = patch[key] as boolean & string
        }
        if (patch.model === null) delete settings.model
        else if (patch.model !== undefined) settings.model = patch.model as { provider: string; model: string }
        if (patch.acp === null) delete settings.acp
        else if (patch.acp !== undefined) settings.acp = patch.acp as AcpAdvisorSettings['acp']
        return { ok: true, value: { advisor: settings } }
      }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: sessionState } }
      return { ok: true, value: {} }
    })
    await act(async () => {
      await store.advisor.refresh()
      await store.advisor.loadSession('chat-1')
    })
    render(<AdvisorControl acp={store} sessionId="chat-1" />)
    await act(async () => {})
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('data-advisor')).toBe('off')
    // The native default switch reaches the already-loaded conversation.
    await act(async () => { await store.advisor.setSettings({ nativeDefaultEnabled: true }) })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('data-advisor')).toBe('on')
    // Clearing the model turns the trigger into the unconfigured lead.
    await act(async () => { await store.advisor.setSettings({ model: null }) })
    expect(screen.getByRole('button', { name: '顾问（未配置）' })).toBeTruthy()
    // Re-configuring a model restores the state.
    await act(async () => { await store.advisor.setSettings({ model: { provider: 'p', model: 'm' } }) })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('data-advisor')).toBe('on')
    // Switching to the ACP channel with no ACP selection is unconfigured.
    await act(async () => { await store.advisor.setSettings({ channel: 'acp' }) })
    expect(screen.getByRole('button', { name: '顾问（未配置）' })).toBeTruthy()
    await act(async () => { await store.advisor.setSettings({ acp: { agentId: 'cb', model: 'm1' } }) })
    expect(screen.getByRole('button', { name: /顾问/ }).getAttribute('data-advisor')).toBe('on')
    // Hiding the native control removes it entirely (D14: 关 = 控件完全不出现).
    await act(async () => { await store.advisor.setSettings({ showNativeControl: false }) })
    expect(screen.queryByRole('button', { name: /顾问/ })).toBeNull()
  })
})

describe('advisorChannelSummary', () => {
  const label = (zh: string): string => zh

  it('summarizes the native channel with a loaded model name and fallback count', () => {
    const summary = advisorChannelSummary(
      label,
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        model: { provider: 'p', model: 'm' },
        fallbacks: [{ provider: 'p2', model: 'm2' }],
      },
      {
        agents: [],
        seatCatalogs: {},
        advisorModels: [
          { provider: 'p', model: 'm', name: 'Model M' },
          { provider: 'p2', model: 'm2', name: 'Model M2' },
        ],
      },
    )
    expect(summary).toEqual({ channel: '原生模型', model: 'Model M', fallback: '另有 1 个兜底' })
  })

  it('marks a native model and fallbacks missing from a loaded catalog as stale', () => {
    const summary = advisorChannelSummary(
      label,
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        model: { provider: 'gone', model: 'lost' },
        fallbacks: [
          { provider: 'p2', model: 'm2' },
          { provider: 'gone2', model: 'lost2' },
        ],
      },
      {
        agents: [],
        seatCatalogs: {},
        advisorModels: [{ provider: 'p2', model: 'm2', name: 'Model M2' }],
      },
    )
    expect(summary).toEqual({
      channel: '原生模型',
      model: 'gone / lost',
      fallback: '另有 2 个兜底',
      stale: true,
      staleFallbacks: 1,
    })
    // An unread or incomplete catalog is no staleness evidence: the saved ref stays plain.
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'gone', model: 'lost' } },
      { agents: [], seatCatalogs: {}, advisorModels: undefined },
    )).toEqual({ channel: '原生模型', model: 'gone / lost' })
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'gone', model: 'lost' } },
      {
        agents: [],
        seatCatalogs: {},
        advisorModels: [{ provider: 'p2', model: 'm2', name: 'Model M2' }],
        advisorModelsComplete: false,
      },
    )).toEqual({ channel: '原生模型', model: 'gone / lost' })
  })

  it('summarizes the ACP channel with the agent title and catalog variant name', () => {
    const agent = { id: 'cb', title: 'CodeBuddy' } as AgentView
    const catalog = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [{ id: 'cb@m1', name: 'DeepSeek V3' }],
      probed: true,
      updatedAt: 1,
    } as AgentCatalogResult
    const summary = advisorChannelSummary(
      label,
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        channel: 'acp',
        acp: { agentId: 'cb', model: 'm1' },
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      { agents: [agent], seatCatalogs: { cb: catalog }, advisorModels: [] },
    )
    expect(summary).toEqual({ channel: 'ACP · CodeBuddy', model: 'DeepSeek V3', fallback: '另有 1 个兜底' })
  })

  it('falls back to raw IDs when catalogs are not loaded and handles partial selections', () => {
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'p', model: 'm' } },
      { agents: [], seatCatalogs: {}, advisorModels: undefined },
    )).toEqual({ channel: '原生模型', model: 'p / m' })
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, channel: 'acp', acp: { agentId: 'cb', model: 'm1' } },
      { agents: [], seatCatalogs: {}, advisorModels: [] },
    )).toEqual({ channel: 'ACP · cb', model: 'm1' })
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, channel: 'acp', acp: { agentId: 'cb' } },
      { agents: [], seatCatalogs: {}, advisorModels: [] },
    )).toEqual({ channel: 'ACP · cb' })
  })
})
