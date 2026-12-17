import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { AdvisorControl } from '../src/client/advisor-control.tsx'
import { closeAcpSettingsDialog } from '../src/client/acp-ui.tsx'
import type {
  AcpAdvisorModelInfo,
  AcpAdvisorModelOption,
  AcpAdvisorSessionRoute,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AgentCatalogResult,
  AgentView,
} from '../src/protocol.ts'
import {
  DEFAULT_ADVISOR_SETTINGS,
  advisorChannelConfigured,
  advisorSessionSettings,
} from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect
}

// jsdom needs nonzero boxes before the popup can enter the accessibility tree.
function defaultBox(element: HTMLElement): DOMRect {
  if (element.classList.contains('ntr-advisor-popover')) return rect(0, 0, 320, 200)
  if (element.classList.contains('ntr-nselect-menu')) return rect(0, 0, 240, 320)
  if (element.classList.contains('ntr-advisor-control')) return rect(40, 600, 90, 28)
  return rect(0, 0, 0, 0)
}

/** Install the layout mock and per-test cleanup; call once at each spec's top level. */
export function setupAdvisorHarness(): void {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return defaultBox(this)
    })
  })

  afterEach(() => {
    cleanup()
    closeAcpSettingsDialog()
    vi.restoreAllMocks()
  })
}

export const BASE_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  model: { provider: 'p', model: 'm' },
  showNativeControl: true,
}

export const ON_DEFAULT: AcpAdvisorSettings = { ...BASE_SETTINGS, nativeDefaultEnabled: true }
export const OFF_DEFAULT: AcpAdvisorSettings = { ...BASE_SETTINGS, nativeDefaultEnabled: false }
export const NO_MODEL_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  showNativeControl: true,
}

export function session(overrides: Partial<AcpAdvisorSessionState> = {}): AcpAdvisorSessionState {
  return { eligible: true, visible: true, enabled: true, configured: true, ...overrides }
}

export type HostAnswer = { ok: boolean; value?: unknown; error?: { code: string; message: string } }
export type HostCall = { endpoint: string; payload: unknown }
export type SetInterceptor = (
  endpoint: string,
  payload: Record<string, unknown>,
  next: () => HostAnswer,
) => HostAnswer | Promise<HostAnswer>

export interface HostOptions {
  session?: AcpAdvisorSessionState
  sessions?: Record<string, AcpAdvisorSessionState>
  settings?: AcpAdvisorSettings | null
  models?: AcpAdvisorModelOption[] | null
  /** Per-model reasoning metadata keyed `${provider}/${model}` (ui/advisor-model-info). */
  modelInfo?: Record<string, AcpAdvisorModelInfo>
  complete?: boolean
  agents?: AgentView[]
  catalogs?: Record<string, AgentCatalogResult | undefined>
  intercept?: SetInterceptor
}

export function createHost(options: HostOptions) {
  const calls: HostCall[] = []
  let settings: AcpAdvisorSettings | undefined = options.settings === null
    ? undefined
    : structuredClone(options.settings ?? ON_DEFAULT)
  const sessions = new Map<string, AcpAdvisorSessionState>()
  if (options.session !== undefined) sessions.set('chat-1', structuredClone(options.session))
  for (const [id, state] of Object.entries(options.sessions ?? {})) sessions.set(id, structuredClone(state))

  const applySessionSet = (payload: Record<string, unknown>): HostAnswer => {
    const sid = String(payload.dshSessionId ?? '')
    const current = sessions.get(sid)
    if (current === undefined) return { ok: false, error: { code: 'not_found', message: `no session ${sid}` } }
    const next = structuredClone(current)
    if (payload.enabled !== undefined) {
      if (payload.enabled === null) {
        delete next.recorded
        delete next.sessionEnabled
        next.enabled = settings?.nativeDefaultEnabled ?? false
      } else {
        const enabled = payload.enabled === true
        next.recorded = true
        next.sessionEnabled = enabled
        next.enabled = enabled
      }
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'reasoningEffort')) {
      if (payload.reasoningEffort === null) {
        delete next.sessionEffort
        if (settings?.reasoningEffort === undefined) delete next.reasoningEffort
        else next.reasoningEffort = settings.reasoningEffort
      } else {
        next.sessionEffort = String(payload.reasoningEffort)
        next.reasoningEffort = next.sessionEffort
      }
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'route')) {
      const route = payload.route as AcpAdvisorSessionRoute | null | undefined
      if (route === null || route === undefined) delete next.sessionRoute
      else next.sessionRoute = structuredClone(route)
      const effective = settings === undefined
        ? next.sessionRoute
        : advisorSessionSettings(settings, next.sessionRoute, next.sessionEffort)
      if (effective === undefined) {
        next.configured = false
        delete next.route
      } else {
        next.configured = advisorChannelConfigured(effective)
        next.route = {
          channel: effective.channel,
          ...(effective.model === undefined ? {} : { model: structuredClone(effective.model) }),
          ...(effective.acp === undefined ? {} : { acp: structuredClone(effective.acp) }),
        }
      }
    }
    sessions.set(sid, next)
    return { ok: true, value: { advisor: structuredClone(next) } }
  }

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
      case 'ui/advisor-models': {
        if (options.models === null) return { ok: true, value: {} }
        if (options.models !== undefined) {
          return { ok: true, value: { models: structuredClone(options.models), complete: options.complete !== false } }
        }
        const auto: AcpAdvisorModelOption[] = settings?.model === undefined
          ? []
          : [{ ...structuredClone(settings.model), name: 'Model M' }]
        return { ok: true, value: { models: auto, complete: true } }
      }
      case 'ui/advisor-model-info': {
        const key = `${String(payload.provider ?? '')}/${String(payload.model ?? '')}`
        const info = options.modelInfo?.[key]
        return { ok: true, value: info === undefined ? {} : { info: structuredClone(info) } }
      }
      case 'session/advisor': {
        const sid = String(payload.dshSessionId ?? '')
        const state = sessions.get(sid)
        return state === undefined
          ? { ok: false, error: { code: 'not_found', message: `no session ${sid}` } }
          : { ok: true, value: { advisor: structuredClone(state) } }
      }
      case 'session/advisor-set':
        return applySessionSet(payload)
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
      case 'agent/catalog': {
        const agentId = String(payload.agentId ?? '')
        const catalog = options.catalogs?.[agentId]
        return catalog === undefined
          ? { ok: false, error: { code: 'not_cached', message: 'no cached catalog' } }
          : { ok: true, value: structuredClone(catalog) }
      }
      case 'agents/detect':
        return { ok: true, value: { agents: [] } }
      case 'agents/list':
        return { ok: true, value: { agents: structuredClone(options.agents ?? []) } }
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

export async function mount(options: HostOptions & { sessionId?: string } = {}) {
  const host = createHost(options)
  const sid = options.sessionId ?? 'chat-1'
  const { store } = makeStore(host.rpc)
  await act(async () => {
    await store.resync()
    await store.advisor.refresh()
    await store.advisor.loadSession(sid)
  })
  const rendered = render(<AdvisorControl acp={store} sessionId={sid} />)
  await act(async () => {})
  return { ...host, store, ...rendered }
}

export async function openCard(trigger: HTMLElement): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(trigger)
    await Promise.resolve()
  })
  await act(async () => {})
  return screen.getByRole('dialog', { name: '顾问' })
}

export function setPayloads(calls: HostCall[]): unknown[] {
  return calls.filter(call => call.endpoint === 'session/advisor-set').map(call => call.payload)
}

export function triggerOf(container: HTMLElement): HTMLElement {
  return within(container).getByRole('button', { name: /^顾问/ })
}

export async function drillModel(card: HTMLElement): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(within(card).getByRole('button', { name: '本会话顾问模型' }))
  })
  return screen.getByRole('dialog', { name: '顾问' })
}

export async function backToRoot(pane: HTMLElement): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(within(pane).getByRole('button', { name: '返回顾问菜单' }))
  })
  return screen.getByRole('dialog', { name: '顾问' })
}

/** The root card's sliding switch for this conversation. */
export function switchOf(card: HTMLElement): HTMLElement {
  return within(card).getByRole('switch', { name: '本会话顾问开关' })
}

/** Whether the card's switch is in the named position. */
export function switchPressed(card: HTMLElement, state: '开' | '关'): boolean {
  const sw = switchOf(card)
  return (sw.getAttribute('aria-checked') === 'true') === (state === '开')
}
