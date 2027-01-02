/**
 * Pointer + keyboard reordering for the delegation cards.
 *
 * The card head already holds a fold button, a switch and a caret, so dragging
 * starts from a dedicated grip (never the whole card). Pointer drags capture
 * the pointer, keep the source card in place and show a drop line in the gap;
 * the order is committed once on release. ArrowUp / ArrowDown on the focused
 * grip move one slot at a time. Every committed change goes through
 * `onReorder` with the full visible id order, which the settings page writes as
 * `delegate.agentOrder` — the same list the host renders into the model-facing
 * roster.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

export interface DelegateReorderConfig {
  ids: readonly string[]
  titleOf: (id: string) => string
  label: (zh: string, en: string) => string
  onReorder: (ids: readonly string[]) => void
  enabled: boolean
}

export interface DelegateGripHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
}

export interface DelegateReorderState {
  listRef: RefObject<HTMLDivElement | null>
  status: string
  gripProps: (agentId: string) => DelegateGripHandlers
  cardClass: (agentId: string, index: number) => string
}

interface DragSession {
  agentId: string
  pointerId: number
  handle: HTMLButtonElement
  ids: readonly string[]
  dropIndex: number | null
  cleanup: () => void
}

function cardElements(list: HTMLElement): HTMLElement[] {
  return Array.from(list.children).filter((child): child is HTMLElement =>
    child instanceof HTMLElement && child.hasAttribute('data-delegate-card'))
}

export function useDelegateReorder(config: DelegateReorderConfig): DelegateReorderState {
  const latest = useRef(config)
  latest.current = config
  const listRef = useRef<HTMLDivElement | null>(null)
  const sessionRef = useRef<DragSession | null>(null)
  const pendingFocusRef = useRef<{ id: string; before: readonly string[] } | null>(null)
  const [draggingId, setDraggingId] = useState<string | undefined>(undefined)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const [status, setStatus] = useState('')

  const announceMoved = (agentId: string, index: number, count: number): void => {
    const current = latest.current
    const title = current.titleOf(agentId)
    setStatus(current.label(
      `已将「${title}」移到第 ${String(index + 1)} 位，共 ${String(count)} 个`,
      `Moved "${title}" to position ${String(index + 1)} of ${String(count)}`,
    ))
  }

  const endSession = (commit: boolean): void => {
    const session = sessionRef.current
    if (session === null) return
    const edge = session.dropIndex
    session.cleanup()
    sessionRef.current = null
    setDraggingId(undefined)
    setDropIndex(null)
    const current = latest.current
    if (!commit) {
      setStatus(current.label('已取消排序', 'Reorder cancelled'))
      return
    }
    const ids = [...current.ids]
    const fromIndex = ids.indexOf(session.agentId)
    if (fromIndex < 0 || edge === null) return
    const targetIndex = edge > fromIndex ? edge - 1 : edge
    if (targetIndex === fromIndex || targetIndex < 0 || targetIndex >= ids.length) return
    const before = [...current.ids]
    const [moved] = ids.splice(fromIndex, 1)
    ids.splice(targetIndex, 0, moved)
    pendingFocusRef.current = { id: session.agentId, before }
    current.onReorder(ids)
    announceMoved(session.agentId, targetIndex, ids.length)
  }

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, agentId: string): void => {
    if (sessionRef.current !== null) return
    const current = latest.current
    if (!current.enabled || current.ids.length < 2 || event.button !== 0) return
    if (!current.ids.includes(agentId)) return
    const handle = event.currentTarget
    const pointerId = event.pointerId
    try { handle.setPointerCapture(pointerId) } catch { /* synthetic or unsupported pointer capture */ }
    const updateDrop = (clientY: number): void => {
      const session = sessionRef.current
      const list = listRef.current
      if (session === null || list === null) return
      const cards = cardElements(list)
      const ids = latest.current.ids
      // A remote resync that changes the roster mid-drag invalidates the drop
      // coordinates: cancel instead of committing against the wrong order.
      if (ids.length !== session.ids.length || ids.some((id, index) => id !== session.ids[index])) {
        endSession(false)
        return
      }
      if (cards.length !== ids.length) {
        if (session.dropIndex !== null) { session.dropIndex = null; setDropIndex(null) }
        return
      }
      let edge = cards.length
      for (let index = 0; index < cards.length; index += 1) {
        const rect = cards[index].getBoundingClientRect()
        if (clientY < rect.top + rect.height / 2) { edge = index; break }
      }
      const from = ids.indexOf(session.agentId)
      if (edge === from || edge === from + 1) edge = -1
      const next = edge < 0 ? null : edge
      if (session.dropIndex !== next) {
        session.dropIndex = next
        setDropIndex(next)
      }
    }
    const onPointerMove = (native: PointerEvent): void => {
      if (native.pointerId === pointerId) updateDrop(native.clientY)
    }
    const onPointerUp = (native: PointerEvent): void => {
      if (native.pointerId !== pointerId) return
      updateDrop(native.clientY)
      endSession(true)
    }
    const onPointerCancel = (native: PointerEvent): void => {
      if (native.pointerId === pointerId) endSession(false)
    }
    const onKeyDown = (native: KeyboardEvent): void => {
      if (native.key !== 'Escape') return
      native.preventDefault()
      native.stopPropagation()
      endSession(false)
    }
    const onLostPointerCapture = (native: PointerEvent): void => {
      if (native.pointerId === pointerId && sessionRef.current !== null) endSession(false)
    }
    const onWindowBlur = (): void => { endSession(false) }
    handle.addEventListener('lostpointercapture', onLostPointerCapture)
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointercancel', onPointerCancel)
    document.addEventListener('keydown', onKeyDown, true)
    sessionRef.current = {
      agentId, pointerId, handle, ids: [...current.ids], dropIndex: null,
      cleanup: () => {
        window.removeEventListener('blur', onWindowBlur)
        document.removeEventListener('pointermove', onPointerMove)
        document.removeEventListener('pointerup', onPointerUp)
        document.removeEventListener('pointercancel', onPointerCancel)
        document.removeEventListener('keydown', onKeyDown, true)
        handle.removeEventListener('lostpointercapture', onLostPointerCapture)
        try {
          if (handle.hasPointerCapture?.(pointerId) === true) handle.releasePointerCapture(pointerId)
        } catch { /* capture already gone */ }
      },
    }
    setStatus('')
    setDraggingId(agentId)
    setDropIndex(null)
  }

  const onGripKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, agentId: string): void => {
    if (sessionRef.current !== null) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const current = latest.current
    if (!current.enabled || current.ids.length < 2) return
    event.preventDefault()
    const ids = [...current.ids]
    const from = ids.indexOf(agentId)
    const to = from + (event.key === 'ArrowUp' ? -1 : 1)
    if (from < 0 || to < 0 || to >= ids.length) return
    const before = [...current.ids]
    const [moved] = ids.splice(from, 1)
    ids.splice(to, 0, moved)
    pendingFocusRef.current = { id: agentId, before }
    current.onReorder(ids)
    announceMoved(agentId, to, ids.length)
  }

  // Moving a focused grip with insertBefore can blur it in real browsers. Put
  // focus back on that card's grip after the reordered commit (never steal it
  // when the pointer/focus moved elsewhere on purpose during the drag).
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current
    if (pending === null) return
    const ids = latest.current.ids
    // Wait until the reordered ids have actually rendered; an unrelated render
    // between the write and its commit must not consume the restore request.
    if (ids.length === pending.before.length && ids.every((id, index) => id === pending.before[index])) return
    pendingFocusRef.current = null
    const list = listRef.current
    if (list === null) return
    const card = Array.from(list.children).find((child): child is HTMLElement =>
      child instanceof HTMLElement && child.getAttribute('data-delegate-card') === pending.id)
    const grip = card?.querySelector<HTMLElement>('.dwa-acc-grip')
    if (grip === null || grip === undefined) return
    const active = document.activeElement
    // A pointer drag from a button focuses the grip itself; only a browser
    // blur caused by moving the DOM node (activeElement falls back to body)
    // needs focus put back. Another focused control is never taken over.
    if (active === grip || (active !== null && active !== document.body)) return
    grip.focus({ preventScroll: true })
  })

  useEffect(() => () => {
    const session = sessionRef.current
    if (session === null) return
    session.cleanup()
    sessionRef.current = null
  }, [])

  return {
    listRef,
    status,
    gripProps: agentId => ({
      onPointerDown: event => { startDrag(event, agentId) },
      onKeyDown: event => { onGripKeyDown(event, agentId) },
    }),
    cardClass: (agentId, index) => {
      const classes = ['dwa-preference-block']
      if (draggingId === agentId) classes.push('is-dragging')
      if (dropIndex !== null) {
        if (dropIndex === index) classes.push('is-drop-before')
        else if (dropIndex >= config.ids.length && index === config.ids.length - 1) classes.push('is-drop-after')
      }
      return classes.join(' ')
    },
  }
}

/** The dedicated drag grip; a real button so keyboard and screen readers reach it. */
export function DelegateDragHandle(props: {
  title: string
  label: (zh: string, en: string) => string
  handlers: DelegateGripHandlers
}) {
  const { title, label, handlers } = props
  return (
    <button
      type="button"
      className="dwa-acc-grip"
      aria-label={label(`拖动排序 · ${title}`, `Reorder · ${title}`)}
      title={label('拖动排序；聚焦后按 ↑ / ↓ 键移动', 'Drag to reorder; press ↑ / ↓ when focused')}
      draggable={false}
      {...handlers}
    >
      <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true" focusable="false">
        <circle cx="3" cy="3" r="1.3" />
        <circle cx="9" cy="3" r="1.3" />
        <circle cx="3" cy="8" r="1.3" />
        <circle cx="9" cy="8" r="1.3" />
        <circle cx="3" cy="13" r="1.3" />
        <circle cx="9" cy="13" r="1.3" />
      </svg>
    </button>
  )
}
