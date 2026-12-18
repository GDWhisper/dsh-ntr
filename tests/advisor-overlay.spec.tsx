// @vitest-environment jsdom
/**
 * Advisor global overlay: threshold-gated elapsed/detail copy (D13) and the
 * transient reviewing / chain-failure rendering (D18).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ADVISOR_CEILING_HINT_MS,
  ADVISOR_ELAPSED_VISIBLE_MS,
  AdvisorReviewOverlay,
  advisorOverlayCopy,
} from '../src/client/advisor-overlay.tsx'
import { makeStore } from './store/harness.ts'

afterEach(cleanup)

const label = (zh: string, _en: string): string => zh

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

  it('shows the reviewing indicator with elapsed and ceiling copy while active', async () => {
    const { store, apply } = makeStore()
    render(<AdvisorReviewOverlay acp={store} />)
    await act(async () => {
      await apply({ type: 'advisor/reviewing', active: true, startedAt: Date.now() - 40_000 })
    })
    expect(screen.getByRole('status').textContent).toContain('顾问审阅中…')
    expect(screen.getByRole('status').textContent).toContain('40s')
    expect(screen.getByRole('status').textContent).toContain('仅停止本次审阅')
    await act(async () => {
      await apply({ type: 'advisor/reviewing', active: false })
    })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('stops only the addressed review without stopping the main turn', async () => {
    const { store, apply } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor-stop') {
        expect(payload).toEqual({ dshSessionId: 'chat-1' })
        return { ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true, sessionId: 'chat-1' } } }
      }
      return { ok: true, value: {} }
    })
    render(<AdvisorReviewOverlay acp={store} />)
    await act(async () => {
      await apply({ type: 'advisor/reviewing', active: true, dshSessionId: 'chat-1', reviewId: '7', phase: 'mid', trigger: 'tool-cadence' })
    })
    expect(screen.getByRole('status').textContent).toContain('主任务可继续')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '仅停止本次审阅' })) })
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionId).toBe('chat-1')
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
})
