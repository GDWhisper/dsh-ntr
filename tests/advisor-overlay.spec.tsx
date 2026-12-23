// @vitest-environment jsdom
/**
 * Advisor review overlay: threshold-gated elapsed/detail copy (D13), the
 * transient reviewing card scoped to the conversation that is running the
 * advisor, and the transient chain-failure notice (D18).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ADVISOR_CEILING_HINT_MS,
  ADVISOR_ELAPSED_VISIBLE_MS,
  AdvisorReviewOverlay,
  advisorOverlayCopy,
} from '../src/client/advisor-overlay.tsx'
import type { AcpAdvisorSessionState } from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

afterEach(() => {
  cleanup()
  document.querySelectorAll('[data-conversation-scroll]').forEach(element => { element.remove() })
})

const label = (zh: string, _en: string): string => zh

function sessionWithReview(
  review: NonNullable<AcpAdvisorSessionState['review']>,
): AcpAdvisorSessionState {
  return { eligible: true, visible: true, enabled: true, configured: true, review }
}

function scrollPort(top = 76, right = 1000): HTMLElement {
  const element = document.createElement('div')
  element.setAttribute('data-conversation-scroll', '')
  element.getBoundingClientRect = () => ({
    top, left: 260, right, bottom: 700, width: right - 260, height: 624, x: 260, y: top, toJSON: () => ({}),
  })
  document.body.append(element)
  return element
}

/** Store whose `session/advisor` answers come from the passed per-session states. */
function makeAdvisorStore(states: Record<string, AcpAdvisorSessionState>) {
  const harness = makeStore(async (endpoint, payload) => {
    if (endpoint === 'session/advisor') {
      const id = (payload as { dshSessionId?: string } | undefined)?.dshSessionId ?? ''
      return { ok: true, value: { advisor: states[id] } }
    }
    return { ok: true, value: {} }
  })
  return harness
}

describe('advisor overlay copy', () => {
  it('names a compaction-triggered review in plain language', () => {
    const copy = advisorOverlayCopy(0, 300_000, label, 'mid', 'compaction')
    expect(copy.title).toBe('上下文压缩后，顾问复审中…')
  })

  it('hides the elapsed timer before 15s and adds the ceiling hint only after 35s', () => {
    const early = advisorOverlayCopy(5_000, 300_000, label)
    expect(early.title).toBe('顾问审阅中…')
    expect(early.elapsed).toBeUndefined()
    expect(early.detail).toBeUndefined()
    const mid = advisorOverlayCopy(ADVISOR_ELAPSED_VISIBLE_MS, 300_000, label)
    expect(mid.elapsed).toBe('15s')
    expect(mid.detail).toBeUndefined()
    const late = advisorOverlayCopy(ADVISOR_CEILING_HINT_MS, 300_000, label)
    expect(late.elapsed).toBe('35s')
    expect(late.detail).toContain('300s')
    expect(late.detail).toContain('仅停止本次审阅')
  })
})

describe('AdvisorReviewOverlay', () => {
  it('renders nothing while idle', () => {
    const { store } = makeStore()
    const { container } = render(<AdvisorReviewOverlay acp={store} />)
    expect(container.textContent).toBe('')
  })

  it('shows the reviewing card only in the conversation running the review, anchored top-right', async () => {
    const startedAt = Date.now() - 40_000
    const states = {
      'chat-1': sessionWithReview({ reviewId: 'r1', startedAt, phase: 'mid', trigger: 'step-cadence' }),
      'chat-2': { eligible: true, visible: true, enabled: true, configured: true } satisfies AcpAdvisorSessionState,
    }
    const { store } = makeAdvisorStore(states)
    await store.advisor.loadSession('chat-1')
    await store.advisor.loadSession('chat-2')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    scrollPort()
    render(<AdvisorReviewOverlay acp={store} />)

    const status = screen.getByRole('status')
    expect(status.textContent).toContain('顾问审阅中…')
    expect(status.textContent).toContain('40s')
    expect(status.textContent).toContain('仅停止本次审阅')
    const stack = status.parentElement
    expect(stack?.className).toBe('ntr-advisor-corner-stack')
    expect(stack?.style.top).toBe('88px')
    expect(stack?.style.right).toBe(`${String(Math.round(window.innerWidth - 1000) + 16)}px`)

    await act(async () => {
      store.noteStagedSession({ sessionId: 'chat-2', isAcp: false })
    })
    expect(screen.queryByRole('status')).toBeNull()

    await act(async () => {
      store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    })
    expect(screen.getByRole('status').textContent).toContain('顾问审阅中…')
  })

  it('shows the card for the viewed session even when another session started its review earlier', async () => {
    const states: Record<string, AcpAdvisorSessionState> = {
      'chat-1': sessionWithReview({ reviewId: 'r1', startedAt: 100, phase: 'final', trigger: 'step-cadence' }),
      'chat-2': sessionWithReview({ reviewId: 'r2', startedAt: 200, phase: 'consult', trigger: 'tool-request' }),
    }
    const { store } = makeAdvisorStore(states)
    await store.advisor.loadSession('chat-1')
    await store.advisor.loadSession('chat-2')
    render(<AdvisorReviewOverlay acp={store} />)

    await act(async () => { store.noteStagedSession({ sessionId: 'chat-1', isAcp: false }) })
    expect(screen.getByRole('status').textContent).toContain('顾问交付前审阅中…（回复暂待）')
    expect(screen.getByRole('status').textContent).not.toContain('顾问思考中…')

    await act(async () => { store.noteStagedSession({ sessionId: 'chat-2', isAcp: false }) })
    expect(screen.getByRole('status').textContent).toContain('顾问思考中…')
    expect(screen.getByRole('status').textContent).not.toContain('顾问交付前审阅中')
  })

  it('picks up a review that starts after the card was mounted from the session-updated refresh', async () => {
    const states: Record<string, AcpAdvisorSessionState> = {
      'chat-1': { eligible: true, visible: true, enabled: true, configured: true },
    }
    const { store, apply } = makeAdvisorStore(states)
    await store.advisor.loadSession('chat-1')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    render(<AdvisorReviewOverlay acp={store} />)
    expect(screen.queryByRole('status')).toBeNull()

    states['chat-1'] = sessionWithReview({ reviewId: 'r1', startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' })
    await act(async () => {
      await apply({ type: 'advisor/session-updated', dshSessionId: 'chat-1' })
    })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status').textContent).toContain('顾问审阅中…')
  })

  it('hides the card outside a conversation (another main panel is active)', async () => {
    const states = {
      'chat-1': sessionWithReview({ reviewId: 'r1', startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' }),
    }
    const { store } = makeAdvisorStore(states)
    await store.advisor.loadSession('chat-1')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    let activePanelId: string | null = 'settings'
    const usePanelInfo = <T,>(selector: (info: { activePanelId: string | null }) => T): T => selector({ activePanelId })
    const view = render(<AdvisorReviewOverlay acp={store} usePanelInfo={usePanelInfo} />)
    expect(screen.queryByRole('status')).toBeNull()

    activePanelId = null
    view.rerender(<AdvisorReviewOverlay acp={store} usePanelInfo={usePanelInfo} />)
    expect(screen.getByRole('status').textContent).toContain('顾问审阅中…')
  })

  it('stops only the addressed review without stopping the main turn', async () => {
    const { store, calls } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor-stop') {
        expect(payload).toEqual({ dshSessionId: 'chat-1' })
        return { ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true } } }
      }
      if (endpoint === 'session/advisor') {
        return {
          ok: true,
          value: {
            advisor: sessionWithReview({ reviewId: '7', startedAt: Date.now(), phase: 'mid', trigger: 'tool-cadence' }),
          },
        }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    render(<AdvisorReviewOverlay acp={store} />)
    expect(screen.getByRole('status').textContent).toContain('主任务可继续')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '仅停止本次审阅' })) })
    expect(calls.some(call => call.endpoint === 'session/advisor-stop')).toBe(true)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('anchors to the scrollport marked for the staged session, not another occurrence', async () => {
    const { store } = makeAdvisorStore({
      'chat-1': sessionWithReview({ reviewId: 'r1', startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' }),
    })
    await store.advisor.loadSession('chat-1')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })

    const appendScrollport = (sessionId: string, top: number, right: number): void => {
      const wrap = document.createElement('div')
      wrap.setAttribute('data-conversation-content', '')
      wrap.setAttribute('data-conversation-session', sessionId)
      const scroll = document.createElement('div')
      scroll.setAttribute('data-conversation-scroll', '')
      scroll.getBoundingClientRect = () => ({
        top, left: 0, right, bottom: 700, width: right, height: 700 - top, x: 0, y: top, toJSON: () => ({}),
      })
      wrap.append(scroll)
      document.body.append(wrap)
    }
    appendScrollport('chat-2', 300, 500)
    appendScrollport('chat-1', 50, 900)
    document.querySelectorAll('[data-conversation-content]').forEach(el => { el.setAttribute('data-owner-scrollport-test', '') })

    render(<AdvisorReviewOverlay acp={store} />)
    const stack = screen.getByRole('status').parentElement
    expect(stack?.style.top).toBe('62px')
    expect(stack?.style.right).toBe(`${String(Math.round(window.innerWidth - 900) + 16)}px`)
    document.querySelectorAll('[data-owner-scrollport-test]').forEach(el => { el.remove() })
  })

  it('hides the card when session-updated reports the review ended, but ignores another session', async () => {
    const states: Record<string, AcpAdvisorSessionState> = {
      'chat-1': sessionWithReview({ reviewId: 'r1', startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' }),
      'chat-2': sessionWithReview({ reviewId: 'r2', startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' }),
    }
    const { store, apply } = makeAdvisorStore(states)
    await store.advisor.loadSession('chat-1')
    await store.advisor.loadSession('chat-2')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    render(<AdvisorReviewOverlay acp={store} />)
    expect(screen.getByRole('status')).toBeDefined()

    states['chat-2'] = { eligible: true, visible: true, enabled: true, configured: true }
    await act(async () => { await apply({ type: 'advisor/session-updated', dshSessionId: 'chat-2' }) })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status')).toBeDefined()

    states['chat-1'] = { eligible: true, visible: true, enabled: true, configured: true }
    await act(async () => { await apply({ type: 'advisor/session-updated', dshSessionId: 'chat-1' }) })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps stop errors per review and lets another session stop while one stop failed', async () => {
    const { store, calls } = makeStore(async (endpoint, payload) => {
      const id = (payload as { dshSessionId?: string } | undefined)?.dshSessionId ?? ''
      if (endpoint === 'session/advisor') {
        return {
          ok: true,
          value: {
            advisor: sessionWithReview({ reviewId: `r-${id}`, startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' }),
          },
        }
      }
      if (endpoint === 'session/advisor-stop') {
        if (id === 'chat-1') return { ok: false, error: { code: 'boom', message: 'stop refused' } }
        return { ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true } } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    await store.advisor.loadSession('chat-2')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    render(<AdvisorReviewOverlay acp={store} />)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '仅停止本次审阅' })) })
    expect(screen.getByRole('alert').textContent).toContain('stop refused')

    await act(async () => { store.noteStagedSession({ sessionId: 'chat-2', isAcp: false }) })
    expect(screen.queryByRole('alert')).toBeNull()
    const stopTwo = screen.getByRole('button', { name: '仅停止本次审阅' }) as HTMLButtonElement
    expect(stopTwo.disabled).toBe(false)

    await act(async () => { fireEvent.click(stopTwo) })
    expect(calls.some(call => call.endpoint === 'session/advisor-stop' && (call.payload as { dshSessionId: string }).dshSessionId === 'chat-2')).toBe(true)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('does not carry an in-flight stop into another session', async () => {
    let release: ((value: unknown) => void) | undefined
    const pending = new Promise<unknown>(resolve => { release = resolve })
    const { store } = makeStore(async (endpoint, payload) => {
      const id = (payload as { dshSessionId?: string } | undefined)?.dshSessionId ?? ''
      if (endpoint === 'session/advisor') {
        return {
          ok: true,
          value: {
            advisor: sessionWithReview({ reviewId: `r-${id}`, startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' }),
          },
        }
      }
      if (endpoint === 'session/advisor-stop' && id === 'chat-1') {
        return await pending as { ok: boolean; value?: unknown }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    await store.advisor.loadSession('chat-2')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    render(<AdvisorReviewOverlay acp={store} />)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '仅停止本次审阅' })) })
    expect(screen.getByRole('button', { name: '正在停止…' })).toBeDefined()

    await act(async () => { store.noteStagedSession({ sessionId: 'chat-2', isAcp: false }) })
    const stopTwo = screen.getByRole('button', { name: '仅停止本次审阅' }) as HTMLButtonElement
    expect(stopTwo.disabled).toBe(false)

    await act(async () => {
      release?.({ ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true } } })
      await pending
    })
  })

  it('shows the full-chain failure notice transiently', async () => {
    const { store, apply } = makeStore()
    render(<AdvisorReviewOverlay acp={store} />)
    await act(async () => {
      await apply({ type: 'advisor/notice', kind: 'chain_failed', at: Date.now() })
    })
    expect(screen.getByRole('alert').textContent).toContain('顾问审阅失败')
    expect(screen.getByRole('alert').textContent).toContain('本轮未审阅')
  })

  it('hides the reviewing card when visiblePresets excludes the viewed session preset', async () => {
    const states: Record<string, AcpAdvisorSessionState> = {
      'chat-1': { eligible: true, visible: true, enabled: true, configured: true, preset: 'chat', review: { reviewId: 'r1', startedAt: Date.now(), phase: 'mid', trigger: 'step-cadence' } },
    }
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') {
        return { ok: true, value: { advisor: { enabled: true, showNativeControl: true, mode: 'proactive', channel: 'native', fallbacks: [], acpFallbacks: [], nativeDefaultEnabled: true, reviewEverySteps: 15, reviewEveryToolCalls: 20, interventionMode: 'strict', deliveryReview: true, timeoutMs: 300_000, maxInterventions: 5 } } }
      }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as { visiblePresets?: string[] | null }
        return { ok: true, value: { advisor: { enabled: true, showNativeControl: true, mode: 'proactive', channel: 'native', fallbacks: [], acpFallbacks: [], nativeDefaultEnabled: true, reviewEverySteps: 15, reviewEveryToolCalls: 20, interventionMode: 'strict', deliveryReview: true, timeoutMs: 300_000, maxInterventions: 5, ...(patch.visiblePresets === null || patch.visiblePresets === undefined ? {} : { visiblePresets: patch.visiblePresets }) } } }
      }
      if (endpoint === 'session/advisor') {
        return { ok: true, value: { advisor: states['chat-1'] } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    render(<AdvisorReviewOverlay acp={store} />)
    expect(screen.getByRole('status').textContent).toContain('顾问审阅中…')
    await act(async () => { await store.advisor.setSettings({ visiblePresets: ['standard'] }) })
    expect(screen.queryByRole('status')).toBeNull()
  })
})
