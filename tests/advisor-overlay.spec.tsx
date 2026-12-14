// @vitest-environment jsdom
/**
 * Advisor global overlay: threshold-gated elapsed/detail copy (D13) and the
 * transient reviewing / chain-failure rendering (D18).
 */
import { act, cleanup, render, screen } from '@testing-library/react'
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
    expect(late.detail).toContain('停止本轮对话')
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
    expect(screen.getByRole('status').textContent).toContain('停止本轮对话')
    await act(async () => {
      await apply({ type: 'advisor/reviewing', active: false })
    })
    expect(screen.queryByRole('status')).toBeNull()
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
