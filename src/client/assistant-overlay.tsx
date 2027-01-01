/**
 * Optional viewport-level floating orb and chat-first quick popover mounted on
 * `shell.overlay` (`order: 48`, below dialogs/toasts/plugin-reload).
 *
 * The outer root explicitly keeps `pointer-events: none` via inline style so
 * it overrides the host `.overlayLayer > * { pointer-events: auto }` rule.
 * Position is draggable within the viewport and persisted in `localStorage`.
 * Automatically hides while the full `AssistantPanel` is mounted so it never
 * covers the assistant composer.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { openAcpSettingsDialog, useUi } from './acp-ui.tsx'
import { AssistantChat } from './assistant-chat.tsx'
import {
  AssistantInbox,
  loadAssistantDrawerScope,
  saveAssistantDrawerScope,
  subscribeAssistantDrawerScope,
  summarizeAssistantActivity,
  type AssistantDrawerScope,
} from './assistant-inbox.tsx'
import { AssistantLogo, usePageHidden } from './assistant-logo.tsx'
import { isAssistantPanelActive, subscribeAssistantPanelActive } from './assistant-panel.tsx'
import { AssistantIcon, AssistantTooltip } from './assistant-primitives.tsx'
import { ensureAssistantStyle } from './assistant-style.ts'
import type { AcpStore } from './store.ts'
import {
  assistantDisplayName,
  assistantLogoStyle,
  resolveAssistantChannel,
  type AssistantBadgeSummary,
} from '../protocol/assistant.ts'
import { assistantErrorText } from './assistant-error-text.ts'

const ORB_SIZE = 48
const EDGE_MARGIN = 12
const DEFAULT_BOTTOM = 84
const DEFAULT_RIGHT = 20
const DRAG_THRESHOLD_PX = 5
const DRAWER_MAX_WIDTH = 372
const DRAWER_MAX_HEIGHT = 540
const DRAWER_MIN_HEIGHT = 240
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

function ExpandIcon() {
  return (
    <AssistantIcon
      name="IconFullscreenOutlineRegular"
      size={14}
      fallback={(
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 2.5h4v4M13.5 2.5 8.8 7.2M6.5 13.5h-4v-4M2.5 13.5l4.7-4.7" />
        </svg>
      )}
    />
  )
}

function CloseIcon() {
  return (
    <AssistantIcon
      name="IconCloseOutlineRegular"
      size={14}
      fallback={(
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      )}
    />
  )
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
  const scope = useSyncExternalStore(subscribeAssistantDrawerScope, loadAssistantDrawerScope)
  const snapshot = ui.assistant
  const binding = snapshot?.binding
  const enabled = ui.assistantSupported === true && snapshot?.settings.floatingOrbEnabled === true && !panelActive

  const [open, setOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<'chat' | 'activity'>('chat')
  const [pos, setPos] = useState<OrbPos>(() => loadSavedPos())
  const pageHidden = usePageHidden()
  const orbRef = useRef<HTMLButtonElement | null>(null)
  const suppressClickRef = useRef(false)
  const dragRef = useRef<{ startX: number; startY: number; originLeft: number; originTop: number; moved: boolean } | undefined>(undefined)

  useEffect(() => {
    const onResize = (): void => { setPos(current => clampPos(current)) }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      setOpen(false)
      setDrawerTab('chat')
    }
  }, [enabled])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isEditableTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setDrawerTab('chat')
      orbRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open])

  if (!enabled) return null

  const displayName = assistantDisplayName(snapshot?.settings, acp.label)
  const logoStyle = assistantLogoStyle(snapshot?.settings)
  const badge = snapshot?.badge
  const hasBadge = badge !== undefined && badge.tone !== 'none'
  const badgeText = badge !== undefined && badge.count > 0
    ? (badge.count > 99 ? '99+' : String(badge.count))
    : undefined
  const orbAriaLabel = badgeText !== undefined
    ? acp.label(`${displayName}浮球（${badgeText} 项待处理）`, `${displayName} floating orb (${badgeText} pending)`)
    : badge?.tone === 'running'
      ? acp.label(`${displayName}浮球（有运行中任务）`, `${displayName} floating orb (tasks running)`)
      : acp.label(`${displayName}浮球`, `${displayName} floating orb`)

  const activity = summarizeAssistantActivity(ui, snapshot)
  const activityTone: 'none' | 'running' | 'attention' =
    activity.attentionCount > 0 ? 'attention' : activity.runningTaskCount > 0 ? 'running' : 'none'
  const activityLabel = activity.attentionCount > 0
    ? activity.runningTaskCount > 0
      ? acp.label(
          `${String(activity.attentionCount)} 待确认 · ${String(activity.runningTaskCount)} 进行中`,
          `${String(activity.attentionCount)} pending · ${String(activity.runningTaskCount)} running`,
        )
      : acp.label(`${String(activity.attentionCount)} 项待确认`, `${String(activity.attentionCount)} pending`)
    : activity.runningTaskCount > 0
      ? acp.label(`${String(activity.runningTaskCount)} 个任务后台运行中`, `${String(activity.runningTaskCount)} running in background`)
      : acp.label('动态', 'Activity')

  const unavailable = binding?.state === 'unconfigured' || binding?.state === 'error'
  const channel = binding?.channel ?? resolveAssistantChannel(snapshot?.settings)
  const bannerMessage = binding?.state === 'unconfigured'
    ? acp.label(
        channel === 'acp' ? '尚未配置可用的 ACP 智能体' : '尚未选择助理使用的原生模型',
        channel === 'acp' ? 'No ACP agent is configured yet' : 'No native model is selected for the assistant',
      )
    : binding?.state === 'error'
      ? (assistantErrorText(acp.label, {
          ...(binding.code === undefined ? {} : { code: binding.code }),
          channel,
          ...(binding.message === undefined ? {} : { message: binding.message }),
        }) ?? acp.label('助理会话暂不可用，请检查设置', 'Assistant session unavailable; check settings'))
      : ui.assistantError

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

  const onClick = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    // Only swallow a synthesized pointer click right after a drag; keyboard
    // Enter/Space activation (`detail === 0`) always toggles cleanly.
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      if (event.detail !== 0) return
    }
    setOpen(prev => {
      const next = !prev
      if (next) {
        setDrawerTab('chat')
        void acp.assistant.refresh()
      }
      return next
    })
  }

  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  const popoverWidth = Math.max(240, Math.min(DRAWER_MAX_WIDTH, vw - EDGE_MARGIN * 2))
  const desiredLeft = pos.left > vw / 2 ? pos.left + ORB_SIZE - popoverWidth : pos.left
  const clampedLeft = Math.min(Math.max(EDGE_MARGIN, vw - popoverWidth - EDGE_MARGIN), Math.max(EDGE_MARGIN, Math.round(desiredLeft)))
  const spaceAbove = pos.top - EDGE_MARGIN - 10
  const spaceBelow = vh - (pos.top + ORB_SIZE) - EDGE_MARGIN - 10
  const placeAbove = spaceAbove >= spaceBelow
  const maxHeight = Math.max(DRAWER_MIN_HEIGHT, Math.min(DRAWER_MAX_HEIGHT, placeAbove ? spaceAbove : spaceBelow))
  const drawerStyle = {
    left: clampedLeft,
    width: popoverWidth,
    ...(placeAbove
      ? { bottom: Math.max(EDGE_MARGIN, vh - pos.top + 10) }
      : { top: Math.max(EDGE_MARGIN, pos.top + ORB_SIZE + 10) }),
    height: maxHeight,
    maxHeight,
  }

  const handleScopeChange = (next: AssistantDrawerScope): void => {
    saveAssistantDrawerScope(next)
  }

  return (
    <div className={`ntr-asst-overlay-root${pageHidden ? ' is-hidden' : ''}`} style={{ pointerEvents: 'none' }}>
      {open && (
        <section
          className="ntr-asst-drawer"
          role="dialog"
          aria-modal="false"
          style={drawerStyle}
          aria-label={acp.label(`${displayName}快捷对话窗`, `${displayName} quick chat`)}
        >
          <div className="ntr-asst-drawer-head">
            <div className="ntr-asst-heading">
              <span className="ntr-asst-avatar is-sm" aria-hidden="true">
                <AssistantLogo style={logoStyle} />
              </span>
              <span className="ntr-asst-section-title">
                {drawerTab === 'chat'
                  ? displayName
                  : acp.label('动态', 'Activity')}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              {drawerTab === 'activity' && (
                <button
                  type="button"
                  className="ntr-asst-receipt-link"
                  onClick={() => setDrawerTab('chat')}
                >
                  {acp.label('返回对话', 'Back to chat')}
                </button>
              )}
              <AssistantTooltip label={acp.label('展开完整面板', 'Open full panel')} side="bottom">
                <button
                  type="button"
                  className="ntr-asst-icon-btn"
                  aria-label={acp.label('展开完整面板', 'Open full panel')}
                  onClick={() => {
                    setOpen(false)
                    setDrawerTab('chat')
                    onExpandPanel()
                  }}
                >
                  <ExpandIcon />
                </button>
              </AssistantTooltip>
              <AssistantTooltip label={acp.label('收起', 'Close')} side="bottom">
                <button
                  type="button"
                  className="ntr-asst-icon-btn"
                  aria-label={acp.label('收起抽屉', 'Close drawer')}
                  onClick={() => {
                    setOpen(false)
                    setDrawerTab('chat')
                    orbRef.current?.focus()
                  }}
                >
                  <CloseIcon />
                </button>
              </AssistantTooltip>
            </div>
          </div>

          {bannerMessage !== undefined && (
            <div className={`ntr-asst-banner is-compact${binding?.state === 'error' || ui.assistantError !== undefined ? ' is-error' : ''}`} role="status">
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{bannerMessage}</span>
              {unavailable && (
                <button
                  type="button"
                  className="ntr-asst-btn"
                  onClick={() => {
                    setOpen(false)
                    setDrawerTab('chat')
                    openAcpSettingsDialog('assistant')
                  }}
                >
                  {acp.label('前往设置', 'Open settings')}
                </button>
              )}
            </div>
          )}

          {drawerTab === 'chat' ? (
            <AssistantChat
              acp={acp}
              ui={ui}
              snapshot={snapshot}
              compact={true}
              autoFocusInput={true}
              activityLabel={activityLabel}
              activityTone={activityTone}
              onOpenActivity={() => setDrawerTab('activity')}
              onExpandPanel={() => {
                setOpen(false)
                setDrawerTab('chat')
                onExpandPanel()
              }}
              onOpenSession={sessionId => {
                setOpen(false)
                setDrawerTab('chat')
                onOpenSession(sessionId)
              }}
            />
          ) : (
            <div className="ntr-asst-drawer-body">
              <AssistantInbox
                acp={acp}
                ui={ui}
                snapshot={snapshot}
                scope={scope}
                onScopeChange={handleScopeChange}
                onOpenSession={sessionId => {
                  setOpen(false)
                  setDrawerTab('chat')
                  onOpenSession(sessionId)
                }}
              />
            </div>
          )}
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
        <AssistantLogo style={logoStyle} />
        {hasBadge && (
          badgeText !== undefined
            ? <span className={`ntr-asst-orb-badge ${badgeToneClass(badge.tone)}`} aria-hidden="true">{badgeText}</span>
            : <span className={`ntr-asst-orb-dot ${badgeToneClass(badge.tone)}`} aria-hidden="true" />
        )}
      </button>
    </div>
  )
}
