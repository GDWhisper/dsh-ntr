// @vitest-environment jsdom
/**
 * Advisor header border glow: the reviewing trigger carries the host Session
 * panel toggle's travelling bead ring and stops it when the review ends.
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdvisorPanel } from '../src/client/advisor-panel.tsx'
import { buildGlowTrack, glowBeadSpecs } from '../src/client/advisor-glow.ts'
import { ADVISOR_PANEL_STYLE } from '../src/client/advisor-panel-style.ts'
import type { AcpAdvisorSessionState } from '../src/protocol.ts'
import { makeStore } from './store/harness.ts'

const originalAnimate = Element.prototype.animate

function fakeAnimation(): Animation {
  return {
    currentTime: 0,
    play() {},
    pause() {},
    cancel() {},
    effect: { setKeyframes() {}, updateTiming() {} } as unknown as KeyframeEffect,
  } as unknown as Animation
}

let animateSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  animateSpy = vi.fn(fakeAnimation)
  Object.defineProperty(Element.prototype, 'animate', {
    value: animateSpy,
    configurable: true,
    writable: true,
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    x: 0, y: 0, left: 0, top: 0, right: 220, bottom: 26, width: 220, height: 26,
    toJSON: () => ({}),
  } as DOMRect))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  if (originalAnimate === undefined) {
    delete (Element.prototype as { animate?: unknown }).animate
  } else {
    Object.defineProperty(Element.prototype, 'animate', { value: originalAnimate, configurable: true, writable: true })
  }
})

function reviewingState(): AcpAdvisorSessionState {
  return {
    eligible: true,
    visible: true,
    enabled: true,
    configured: true,
    masterEnabled: true,
    review: { reviewId: 'r1', startedAt: 1, phase: 'mid', trigger: 'step-cadence' },
  }
}

function makeReviewStore(getState: () => AcpAdvisorSessionState) {
  return makeStore(async (endpoint) => (
    endpoint === 'session/advisor' ? { ok: true, value: { advisor: getState() } } : { ok: true, value: {} }
  ))
}

describe('advisor header review glow', () => {
  it('builds a rounded-rectangle track and a bead tail that fits its perimeter', () => {
    const track = buildGlowTrack(200, 26, 13)
    expect(track).not.toBeNull()
    expect(track?.perimeter).toBeGreaterThan(400)
    expect(track?.keyframes.length).toBeGreaterThan(4)
    const beads = glowBeadSpecs(track?.perimeter ?? 0, 26)
    expect(beads.some(bead => bead.kind === 'head')).toBe(true)
    expect(beads.some(bead => bead.kind === 'tail' && bead.opacity < 1)).toBe(true)
  })

  it('covers the trigger border box with the glow and hides the static border while reviewing', () => {
    expect(ADVISOR_PANEL_STYLE).toMatch(/\.ntr-advisor-panel-trigger\.is-reviewing \{[^}]*border-color: transparent/)
    expect(ADVISOR_PANEL_STYLE).toMatch(/\.ntr-advisor-panel-glow \{[^}]*inset: -1px/)
  })

  it('drives the border glow on the trigger only while the review is active', async () => {
    let state = reviewingState()
    const { store } = makeReviewStore(() => state)
    await store.advisor.loadSession('chat-1')
    render(<AdvisorPanel acp={store} sessionId="chat-1" />)

    const trigger = document.querySelector<HTMLElement>('.ntr-advisor-panel-trigger')
    expect(trigger?.getAttribute('data-advisor-status')).toBe('reviewing')
    const track = trigger?.querySelector<HTMLElement>('.ntr-advisor-panel-glow-track')
    expect(track?.hasAttribute('data-active')).toBe(true)
    expect(trigger?.querySelectorAll('.ntr-advisor-glow-head').length).toBe(1)
    expect(trigger?.querySelectorAll('.ntr-advisor-glow-tail').length).toBeGreaterThan(0)
    expect(animateSpy).toHaveBeenCalled()

    state = { ...reviewingState(), review: undefined }
    await act(async () => { await store.advisor.loadSession('chat-1', true) })
    expect(trigger?.getAttribute('data-advisor-status')).not.toBe('reviewing')
    expect(track?.hasAttribute('data-active')).toBe(false)
    expect(trigger?.querySelectorAll('.ntr-advisor-glow-head').length).toBe(0)
  })

  it('leaves the border resting for a non-reviewing trigger', async () => {
    const state = { ...reviewingState(), review: undefined }
    const { store } = makeReviewStore(() => state)
    await store.advisor.loadSession('chat-1')
    render(<AdvisorPanel acp={store} sessionId="chat-1" />)
    expect(document.querySelector('.ntr-advisor-panel-glow-track')?.hasAttribute('data-active')).toBe(false)
    expect(animateSpy).not.toHaveBeenCalled()
  })

  it('does not start the motion under prefers-reduced-motion', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    Object.defineProperty(window, 'matchMedia', {
      value: vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })),
      configurable: true,
      writable: true,
    })
    try {
      const { store } = makeReviewStore(reviewingState)
      await store.advisor.loadSession('chat-1')
      render(<AdvisorPanel acp={store} sessionId="chat-1" />)
      expect(document.querySelector('.ntr-advisor-panel-glow-track')?.hasAttribute('data-active')).toBe(false)
      expect(animateSpy).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) delete (window as { matchMedia?: unknown }).matchMedia
      else Object.defineProperty(window, 'matchMedia', original)
    }
  })
})
