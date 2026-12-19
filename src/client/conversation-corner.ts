/**
 * Top-right corner anchoring for overlay stacks that belong to the conversation
 * on screen (the `[data-conversation-scroll]` scrollport).
 *
 * `shell.overlay` is a frame-level layer, so the anchor is measured rather than
 * declared by the slot: the corner follows the scrollport's top-right inset and
 * falls back to a viewport inset until the scrollport mounts or when the host
 * has no scrollport to measure. The HMR delay notice and the advisor review
 * card share this measurement.
 */

import { useLayoutEffect, useState } from 'react'

export interface ConversationCorner {
  top: number
  right: number
}

const DEFAULT_CORNER: ConversationCorner = { top: 16, right: 20 }

/**
 * The scrollport of the staged conversation. Hosts label it through its
 * `data-conversation-content` ancestor's `data-conversation-session`; the
 * first scrollport in the document is the fallback for older hosts and for
 * tests that mount only the scrollport. A zero-sized (hidden) occurrence is
 * skipped when a measurable one exists.
 */
function conversationScrollport(sessionId: string | undefined): Element | null {
  const all = Array.from(document.querySelectorAll('[data-conversation-scroll]'))
  const owned = sessionId === undefined
    ? []
    : all.filter(el => el.closest('[data-conversation-content]')?.getAttribute('data-conversation-session') === sessionId)
  const pool = owned.length > 0 ? owned : all
  const measured = pool.find(el => {
    const rect = el.getBoundingClientRect()
    return rect.width > 0 || rect.height > 0
  })
  return measured ?? pool[0] ?? null
}

export function useConversationCorner(active: boolean, sessionId: string | undefined): ConversationCorner {
  const [corner, setCorner] = useState<ConversationCorner>(DEFAULT_CORNER)

  useLayoutEffect(() => {
    if (!active || typeof document === 'undefined') return
    let raf: number | undefined
    let attempts = 0
    let observedEl: Element | null = null
    let observer: ResizeObserver | undefined
    const scheduleAttach = (): void => {
      if (raf !== undefined || attempts >= 20 || typeof requestAnimationFrame !== 'function') return
      attempts += 1
      raf = requestAnimationFrame(() => {
        raf = undefined
        measure()
      })
    }
    const measure = (): void => {
      const scrollEl = conversationScrollport(sessionId)
      if (scrollEl !== observedEl) {
        if (observedEl !== null) observer?.unobserve(observedEl)
        observedEl = scrollEl
        if (observedEl !== null) observer?.observe(observedEl)
      }
      if (scrollEl === null) {
        setCorner(prev => (prev.top === 16 && prev.right === 20 ? prev : { top: 16, right: 20 }))
        scheduleAttach()
        return
      }
      const rect = scrollEl.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setCorner(prev => (prev.top === 16 && prev.right === 20 ? prev : { top: 16, right: 20 }))
        return
      }
      const top = Math.max(12, Math.round(rect.top) + 12)
      const right = Math.max(16, Math.round(window.innerWidth - rect.right) + 16)
      setCorner(prev => (prev.top === top && prev.right === right ? prev : { top, right }))
    }
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(measure)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      if (raf !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [active, sessionId])

  return corner
}