/**
 * Reusable UI interaction hooks for `AssistantChat` and `AssistantPanel`:
 * - `useStickyScroll`: keeps the transcript pinned to bottom while streaming
 *   unless the user scrolled up, and exposes a jump-to-bottom trigger.
 * - `useDrawerFocusTrap`: keeps Tab / Shift+Tab cycling inside an open
 *   `aria-modal="true"` slide-over drawer.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const STICKY_BOTTOM_THRESHOLD_PX = 64

export function isNearScrollBottom(el: HTMLElement, threshold: number = STICKY_BOTTOM_THRESHOLD_PX): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold
}

export function useStickyScroll(depsKey: string) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)

  const pinToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el !== null && el.scrollHeight > el.clientHeight) {
      el.scrollTop = el.scrollHeight
    } else if (el === null) {
      bottomRef.current?.scrollIntoView?.({ block: 'end' })
    }
  }, [])

  const syncFromScroll = useCallback(() => {
    const el = scrollRef.current
    if (el === null) return
    const near = isNearScrollBottom(el)
    pinnedRef.current = near
    setShowJumpToBottom(prev => (prev === !near ? prev : !near))
  }, [])

  const scrollToBottom = useCallback(() => {
    pinnedRef.current = true
    setShowJumpToBottom(false)
    pinToBottom()
  }, [pinToBottom])

  useEffect(() => {
    if (!pinnedRef.current) return
    pinToBottom()
  }, [depsKey, pinToBottom])

  useEffect(() => {
    const el = scrollRef.current
    if (el === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) {
        pinToBottom()
      } else {
        syncFromScroll()
      }
    })
    observer.observe(el)
    if (el.firstElementChild instanceof HTMLElement) {
      observer.observe(el.firstElementChild)
    }
    return () => { observer.disconnect() }
  }, [pinToBottom, syncFromScroll])

  return {
    scrollRef,
    bottomRef,
    onScroll: syncFromScroll,
    showJumpToBottom,
    scrollToBottom,
  }
}

function isFocusableVisible(el: HTMLElement): boolean {
  if (el.hidden) return false
  if (el.closest('[hidden], [inert]') !== null) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

export function useDrawerFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.defaultPrevented) return
      const container = containerRef.current
      if (container === null) return
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(isFocusableVisible)
      if (focusables.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      const current = document.activeElement
      if (event.shiftKey && (current === first || !container.contains(current))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (current === last || !container.contains(current))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [containerRef, active])
}
