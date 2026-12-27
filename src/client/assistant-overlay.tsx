/**
 * Optional viewport-level floating orb and quick drawer mounted on
 * `shell.overlay` (`order: 48`, below dialogs/toasts/plugin-reload).
 *
 * The outer root explicitly keeps `pointer-events: none` via inline style so
 * it overrides the host `.overlayLayer > * { pointer-events: auto }` rule.
 * Position is draggable within the viewport and persisted in `localStorage`.
 * Automatically hides while the full `AssistantPanel` is mounted so it never
 * covers the assistant composer.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { useUi } from './acp-ui.tsx'
import { AssistantInbox } from './assistant-inbox.tsx'
import { isAssistantPanelActive, subscribeAssistantPanelActive } from './assistant-panel.tsx'
import { ensureAssistantStyle } from './assistant-style.ts'
import { NtrBrandMark } from './panel/brand-mark.tsx'
import type { AcpStore } from './store.ts'
import type { AssistantBadgeSummary } from '../protocol/assistant.ts'

const ORB_SIZE = 48
const EDGE_MARGIN = 12
const DEFAULT_BOTTOM = 84
const DEFAULT_RIGHT = 20
const DRAG_THRESHOLD_PX = 5
const DRAWER_MAX_HEIGHT = 560
const DRAWER_MIN_HEIGHT = 180
const POS_STORAGE_KEY = 'dsh-ntr:assistant-orb-pos'

interface OrbPos {
  left: number
  top: number
}

function clampPos(pos: OrbPos): OrbPos {
  const maxLeft = Math.max(EDGE_MARGIN, window.innerWidth - ORB_SIZE - EDGE_MARGIN)
  const maxTop = Math.max(EDGE_MARGIN, window.innerHeight - ORB_SIZE - EDGE_MARGIN)
  return {
    left: Math.min(maxLeft, Math.max(EDGE_MARGIN, Math.round(pos.left))),
    top: Math.min(maxTop, Math.max(EDGE_MARGIN, Math.round(pos.top))),
  }
}

function defaultPos(): OrbPos {
  if (typeof window === 'undefined') return { left: 20, top: 20 }
  return clampPos({
    left: window.innerWidth - ORB_SIZE - DEFAULT_RIGHT,
    top: window.innerHeight - ORB_SIZE - DEFAULT_BOTTOM,
  })
}

function loadSavedPos(): OrbPos {
  try {
    const raw = window.localStorage.getItem(POS_STORAGE_KEY)
    if (raw === null) return defaultPos()
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return defaultPos()
    const row = parsed as { left?: unknown; top?: unknown }
    if (typeof row.left === 'number' && Number.isFinite(row.left) && typeof row.top === 'number' && Number.isFinite(row.top)) {
      return clampPos({ left: row.left, top: row.top })
    }
  } catch { /* ignore unavailable localStorage */ }
  return defaultPos()
}

function savePos(pos: OrbPos): void {
  try {
    window.localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos))
  } catch { /* ignore quota / private mode errors */ }
}

function badgeToneClass(tone: AssistantBadgeSummary['tone']): string {
  if (tone === 'attention') return 'is-attention'
  if (tone === 'failed') return 'is-failed'
  if (tone === 'finished') return 'is-finished'
  if (tone === 'running') return 'is-running'
  return ''
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export interface AssistantOverlayProps {
  acp: AcpStore
  onOpenSession: (sessionId: string) => void
  onExpandPanel: () => void
}

export function AssistantOverlay({ acp, onOpenSession, onExpandPanel }: AssistantOverlayProps) {
  ensureAssistantStyle()
  const ui = useUi(acp)
  const panelActive = useSyncExternalStore(subscribeAssistantPanelActive, isAssistantPanelActive)
  const snapshot = ui.assistant
  const enabled = ui.assistantSupported === true && snapshot?.settings.floatingOrbEnabled === true && !panelActive

  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<OrbPos>(() => loadSavedPos())
  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.hidden)
  const orbRef = useRef<HTMLButtonElement | null>(null)
  const suppressClickRef = useRef(false)
  const dragRef = useRef<{ startX: number; startY: number; originLeft: number; originTop: number; moved: boolean } | undefined>(undefined)

  useEffect(() => {
    const onResize = (): void => { setPos(current => clampPos(current)) }
    const onVisibility = (): void => { setPageHidden(document.hidden) }
    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  useEffect(() => {
    if (!enabled) setOpen(false)
  }, [enabled])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isEditableTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      orbRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open])

  if (!enabled) return null

  const badge = snapshot?.badge
  const hasBadge = badge !== undefined && badge.tone !== 'none'
  const badgeText = badge !== undefined && badge.count > 0
    ? (badge.count > 99 ? '99+' : String(badge.count))
    : undefined
  const orbAriaLabel = badgeText !== undefined
    ? acp.label(`个人助理浮球（${badgeText} 项待处理）`, `Personal assistant floating orb (${badgeText} pending)`)
    : badge?.tone === 'running'
      ? acp.label('个人助理浮球（有运行中任务）', 'Personal assistant floating orb (tasks running)')
      : acp.label('个人助理浮球', 'Personal assistant floating orb')

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return
    suppressClickRef.current = false
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originLeft: pos.left,
      originTop: pos.top,
      moved: false,
    }
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* capture may fail on synthetic events */ }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (drag === undefined) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
    drag.moved = true
    setPos(clampPos({ left: drag.originLeft + dx, top: drag.originTop + dy }))
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    dragRef.current = undefined
    if (drag === undefined) return
    try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch { /* already released */ }
    if (drag.moved) {
      suppressClickRef.current = true
      const finalPos = clampPos({
        left: drag.originLeft + (event.clientX - drag.startX),
        top: drag.originTop + (event.clientY - drag.startY),
      })
      setPos(finalPos)
      savePos(finalPos)
    }
  }

  const onClick = (): void => {
    // Ignore the synthetic click fired right after a completed drag gesture,
    // while keeping keyboard (Enter/Space) and regular click activation working.
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    setOpen(prev => {
      const next = !prev
      if (next) void acp.assistant.refresh()
      return next
    })
  }

  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  const placeLeft = pos.left > vw / 2
  const spaceAbove = pos.top - EDGE_MARGIN - 10
  const spaceBelow = vh - (pos.top + ORB_SIZE) - EDGE_MARGIN - 10
  const placeAbove = spaceAbove >= spaceBelow
  const maxHeight = Math.max(DRAWER_MIN_HEIGHT, Math.min(DRAWER_MAX_HEIGHT, placeAbove ? spaceAbove : spaceBelow))
  const drawerStyle = {
    ...(placeLeft
      ? { right: Math.max(EDGE_MARGIN, vw - pos.left - ORB_SIZE) }
      : { left: Math.max(EDGE_MARGIN, pos.left) }),
    ...(placeAbove
      ? { bottom: Math.max(EDGE_MARGIN, vh - pos.top + 10) }
      : { top: Math.max(EDGE_MARGIN, pos.top + ORB_SIZE + 10) }),
    maxHeight,
  }

  return (
    <div className="ntr-asst-overlay-root" style={{ pointerEvents: 'none' }}>
      {open && (
        <section
          className="ntr-asst-drawer"
          style={drawerStyle}
          aria-label={acp.label('个人助理快捷抽屉', 'Assistant quick drawer')}
        >
          <div className="ntr-asst-drawer-head">
            <span className="ntr-asst-section-title">{acp.label('个人助理', 'Personal assistant')}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="ntr-asst-btn"
                onClick={() => {
                  setOpen(false)
                  onExpandPanel()
                }}
              >
                {acp.label('展开完整面板', 'Open full panel')}
              </button>
              <button
                type="button"
                className="ntr-asst-btn is-quiet"
                aria-label={acp.label('收起抽屉', 'Close drawer')}
                onClick={() => {
                  setOpen(false)
                  orbRef.current?.focus()
                }}
              >
                ✕
              </button>
            </div>
          </div>
          <div className="ntr-asst-drawer-body">
            <AssistantInbox
              acp={acp}
              ui={ui}
              snapshot={snapshot}
              compact={true}
              onOpenSession={sessionId => {
                setOpen(false)
                onOpenSession(sessionId)
              }}
            />
          </div>
        </section>
      )}

      <button
        ref={orbRef}
        type="button"
        className={`ntr-asst-orb${pageHidden ? ' is-hidden' : ''}`}
        style={{ left: pos.left, top: pos.top }}
        aria-label={orbAriaLabel}
        aria-expanded={open}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { dragRef.current = undefined }}
        onClick={onClick}
      >
        <NtrBrandMark />
        {hasBadge && (
          badgeText !== undefined
            ? <span className={`ntr-asst-orb-badge ${badgeToneClass(badge.tone)}`} aria-hidden="true">{badgeText}</span>
            : <span className={`ntr-asst-orb-dot ${badgeToneClass(badge.tone)}`} aria-hidden="true" />
        )}
      </button>
    </div>
  )
}
