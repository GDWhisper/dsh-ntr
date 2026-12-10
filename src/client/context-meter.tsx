/**
 * Composer context-occupancy ring at `conversation.composer.dock` — the bottom
 * info row below the input card, where the host also renders its ContextMeter.
 *
 * WHY A PLUGIN-OWNED RING: the host's meter reads its `contextPressure`
 * projection, folded from DSH provider-usage samples plus a route capacity. An
 * ACP conversation produces neither — the agent owns the request and the host
 * never sees its prompt — so the native meter renders nothing there. This ring
 * reports the agent's OWN `usage_update` used/size instead. Its trigger and
 * click-open occupancy card mirror the native control, but ACP declares no
 * system/tools/messages split, so the card has no invented breakdown rows.
 *
 * Registered for every conversation and gating itself: it renders only for an
 * ACP conversation whose session row carries usage. The row comes from
 * `session/chat-list`; the store live-patches it from the coalesced
 * `usage_update` frames (see `AcpStore.flushUpdates`).
 */

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
// Type-only: pulls the ui-conversation SlotMap merge into this program.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import type { AcpSessionHook } from './acp-ui.tsx'
import { popupStyle, useAnchoredPopup } from './native-select.tsx'
import type { AcpStore, UiState } from './store.ts'
import type { SessionView } from '../protocol.ts'

/** Props of the composer entry (injected face + the frame's standard kit). */
export interface AcpContextMeterProps {
  /** Injected face: the chat session id this entry belongs to. */
  sessionId: string
  /** Framework-bound conversation snapshot hook (`SessionStandardProps.useSession`). */
  useSession: AcpSessionHook
  acp: AcpStore
}

export interface ContextOccupancy {
  /** Rounded occupancy percentage, clamped to 0..100. */
  percent: number
  used: number
  size: number
}

/**
 * The sample this conversation's ring should show, or `undefined` when the
 * entry must render nothing. An explicit `acpMode === false` outranks a stale
 * `chatSessions` row: the conversation's preset left NTR while its ACP session
 * was still alive, and the ring must leave with it (same precedence as the
 * agent tag's `agentTagVisible`). While the verdict is unknown, a LIVE row is
 * proof; a PARKED one is not — it can outlive the preset switch, and the ring
 * must not appear on an ordinary conversation during the answer window.
 */
export function acpMeterUsage(
  ui: Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor'>,
  dshSessionId: string,
): SessionView['usage'] | undefined {
  if (ui.acpMode[dshSessionId] === false) return undefined
  if (ui.chatSessionsFor !== dshSessionId) return undefined
  const live = ui.chatSessions.find(row => !row.released)
  // A PARKED row alone is not proof this conversation is still in NTR mode:
  // switching off the preset leaves the ACP session record alive, and while the
  // host has not answered (`undefined`) the ring must not appear on an
  // ordinary conversation. A live row is proof; a parked one needs the
  // affirmative verdict.
  if (live === undefined && ui.acpMode[dshSessionId] !== true) return undefined
  return (live ?? ui.chatSessions[0])?.usage
}

/**
 * Bounded display occupancy from one agent sample. `undefined` (no meter) for
 * an absent / malformed / zero-capacity sample rather than a made-up 0%.
 */
export function contextOccupancy(usage: SessionView['usage'] | undefined): ContextOccupancy | undefined {
  if (usage === undefined) return undefined
  const { used, size } = usage
  if (!Number.isFinite(used) || !Number.isFinite(size) || used < 0 || size <= 0) return undefined
  return { percent: Math.min(100, Math.round(used / size * 100)), used, size }
}

/** Compact token count for the tooltip, in the host meter's K/M shape. */
export function compactTokenCount(value: number): string {
  if (value < 1e3) return String(Math.round(value))
  const thousands = value / 1e3
  if (value < 1e6) {
    return `${thousands >= 100 ? String(Math.round(thousands)) : String(Math.round(thousands * 10) / 10)}K`
  }
  const millions = value / 1e6
  return `${millions >= 100 ? String(Math.round(millions)) : String(Math.round(millions * 10) / 10)}M`
}

/** Ring geometry matches the host ContextMeter: 14px viewBox, 2px stroke. */
const RADIUS = 5.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
/** Split marker for the localized panel headline, matching the native meter. */
const READING_SLOT = '\u0000'

export function AcpContextMeter({ acp, sessionId, useSession }: AcpContextMeterProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const dshSessionId = String(sessionId)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement>()
  const rootRef = useRef<HTMLSpanElement>(null)
  const panelId = `ntr-context-${useId().replaceAll(':', '')}`
  // The native meter's card hangs its LEFT edge off the ring (`left: anchor(left)`
  // in ContextMeter.module.css) and grows rightward, unlike the composer's
  // trailing pickers, which hang their right edge off the trigger.
  const { menuRef: panelRef, position } = useAnchoredPopup(open, anchor, 'start')
  // A fresh conversation gets its ACP session binding during its first turn,
  // and no SSE frame announces that; the running flip is the re-read trigger
  // every composer entry shares.
  const running = useSession(snapshot => snapshot.running)
  useEffect(() => {
    void acp.loadChatSessions(dshSessionId)
  }, [acp, dshSessionId, running])

  const context = contextOccupancy(acpMeterUsage(ui, dshSessionId))
  const available = context !== undefined
  useEffect(() => {
    if (!available) setOpen(false)
  }, [available])
  useEffect(() => { setOpen(false) }, [dshSessionId])

  useEffect(() => {
    if (!open || !available) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (rootRef.current?.contains(event.target) === true || panelRef.current?.contains(event.target) === true) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [available, open, panelRef])

  if (context === undefined) return null

  const reading = `${String(context.percent)}%`
  const figures = `${compactTokenCount(context.used)} / ${compactTokenCount(context.size)}`
  const title = acp.label(
    `上下文已用 ${reading} · ${figures}`,
    `${reading} of context used · ${figures}`,
  )
  const [headBefore = '', headAfter = ''] = acp.label(
    `上下文已用 ${READING_SLOT}`,
    `${READING_SLOT} of context used`,
  ).split(READING_SLOT).map(part => part.trim())
  return (
    <span ref={rootRef} className="ntr-acp-meter">
      <button
        type="button"
        className="ntr-acp-meter-trigger"
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={open ? undefined : title}
        data-dsh-adapt="off"
        onClick={() => {
          setAnchor(rootRef.current ?? undefined)
          setOpen(value => !value)
        }}
      >
        <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
          <circle className="ntr-acp-meter-track" cx="7" cy="7" r={RADIUS} />
          <circle
            className="ntr-acp-meter-fill"
            cx="7"
            cy="7"
            r={RADIUS}
            strokeDasharray={`${String(CIRCUMFERENCE * context.percent / 100)} ${String(CIRCUMFERENCE)}`}
            transform="rotate(-90 7 7)"
          />
        </svg>
        <span>{reading}</span>
      </button>
      {open && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          className="ntr-acp-meter-panel"
          style={popupStyle(position)}
          role="dialog"
          aria-label={acp.label('上下文占用', 'Context usage')}
          data-dsh-adapt="off"
        >
          <div className="ntr-acp-meter-header">
            <span className="ntr-acp-meter-headline">{headBefore}</span>
            <span className="ntr-acp-meter-reading">{reading}</span>
            <span className="ntr-acp-meter-headline">{headAfter}</span>
            <span className="ntr-acp-meter-figures">{figures}</span>
          </div>
          <div className="ntr-acp-meter-bar" aria-hidden="true">
            {context.percent > 0 && (
              <div className="ntr-acp-meter-segment" style={{ width: `${String(context.percent)}%` }} />
            )}
          </div>
        </div>,
        document.body,
      )}
    </span>
  )
}
