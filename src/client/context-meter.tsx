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
 * When the conversation's serving model publishes a discrete context-window
 * config option (CodeBuddy `context_window`, Qoder `contextWindow`), the card
 * adds a divider and stop slider below the bar, writing through the same
 * `setChatSessionConfig` path as the Advanced options menu. The axis is
 * judged against the live row's OWN `configOptions` first (per-model truth:
 * CodeBuddy drops it on its DeepSeek models), the agent-level catalog only
 * as the fallback before a row has reported anything.
 *
 * Registered for every conversation and gating itself: it renders only for an
 * ACP conversation whose session row carries usage. The row comes from
 * `session/chat-list`; the store live-patches it from the coalesced
 * `usage_update` frames (see `AcpStore.flushUpdates`).
 */

import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
// Type-only: pulls the ui-conversation SlotMap merge into this program.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import type { AcpSessionHook } from './acp-ui.tsx'
import { popupStyle, useAnchoredPopup } from './native-select.tsx'
import { configOptionLabel, programKeyForAgent } from './agent-label-text.ts'
import { displayedChoice, effectiveDefault } from './route-reasoning.ts'
import { advancedOptions, boundSession, lockedAgentOf, routeAgentId } from './session-controls.tsx'
import type { AdvancedOption } from './session-controls.tsx'
import type { AcpStore, UiState } from './store.ts'
import type { SessionView } from '../protocol.ts'

/** Config option ids recognized as discrete context-window budgets across agents. */
const CONTEXT_WINDOW_CONFIG_IDS: ReadonlySet<string> = new Set([
  'context_window', // CodeBuddy
  'contextWindow', // Qoder
])

/** Resolved context-window slider model for the current conversation. */
export interface ContextWindowControl {
  agentId: string
  option: AdvancedOption
  choices: readonly { id: string; name: string; description?: string }[]
  selectedIndex: number
}

/** Pick the discrete context-window option from an agent's extra config options. */
export function findContextWindowOption(
  extras: readonly AdvancedOption[],
): AdvancedOption | undefined {
  const found = extras.find(option =>
    CONTEXT_WINDOW_CONFIG_IDS.has(option.configId)
    && option.kind !== 'boolean'
    && option.choices.length >= 2)
  if (found === undefined) return undefined
  const numeric = found.choices.every(choice => {
    const parsed = Number(choice.id)
    return Number.isFinite(parsed) && parsed > 0
  })
  if (!numeric) return found
  return {
    ...found,
    choices: [...found.choices].sort((a, b) => Number(a.id) - Number(b.id)),
  }
}

/** Resolve the serving listed agent id for this conversation (same precedence as composer controls). */
function resolveMeterAgentId(
  ui: Pick<UiState, 'agents' | 'chatBoundAgent' | 'chatLockedAgent' | 'chatPendingLock' | 'chatSessions' | 'chatSessionsFor' | 'defaultAgent' | 'autoDefault'>,
  dshSessionId: string,
): string | undefined {
  const bound = boundSession(ui, dshSessionId)
  const lockedTo = lockedAgentOf(ui.chatLockedAgent[dshSessionId], bound, ui.chatPendingLock?.[dshSessionId])
  const agentId = lockedTo ?? routeAgentId(ui.chatBoundAgent[dshSessionId], bound, ui.agents, effectiveDefault(ui))
  if (agentId === undefined || !ui.agents.some(agent => agent.id === agentId)) return undefined
  return agentId
}

/** Resolve the context-window slider control for one conversation, if its serving model publishes one. */
export function resolveContextWindowControl(
  ui: Pick<UiState, 'agents' | 'chatBoundAgent' | 'chatChoice' | 'chatLockedAgent' | 'chatPendingLock' | 'chatSessions' | 'chatSessionsFor' | 'defaultAgent' | 'autoDefault' | 'seatCatalogs'>,
  dshSessionId: string,
): ContextWindowControl | undefined {
  const agentId = resolveMeterAgentId(ui, dshSessionId)
  if (agentId === undefined) return undefined
  const catalog = ui.seatCatalogs[agentId]
  const choice = displayedChoice(ui, dshSessionId, agentId)
  const option = findContextWindowOption(advancedOptions(catalog, choice, boundSession(ui, dshSessionId)))
  if (option === undefined) return undefined
  const selectedIndex = option.value === undefined
    ? -1
    : option.choices.findIndex(item => item.id === option.value)
  return { agentId, option, choices: option.choices, selectedIndex }
}

/** Format an unrecognised raw context-window value for the slider readout. */
function rawWindowText(value: string): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? compactTokenCount(parsed) : value
}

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
  const [draftIndex, setDraftIndex] = useState<number>()
  const [pendingIndex, setPendingIndex] = useState<number>()
  const [dragging, setDragging] = useState(false)
  const [configBusy, setConfigBusy] = useState(false)
  const [configError, setConfigError] = useState<string>()
  const rootRef = useRef<HTMLSpanElement>(null)
  const rangeRef = useRef<HTMLInputElement>(null)
  const draggingRef = useRef(false)
  const draftRef = useRef<number | undefined>(undefined)
  const dragCleanupRef = useRef<(() => void) | undefined>(undefined)
  const commitSeqRef = useRef(0)
  const selectedIndexRef = useRef(-1)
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
  const routeAgentIdValue = resolveMeterAgentId(ui, dshSessionId)
  const windowControl = available ? resolveContextWindowControl(ui, dshSessionId) : undefined
  selectedIndexRef.current = windowControl?.selectedIndex ?? -1

  const clearDrag = (): void => {
    dragCleanupRef.current?.()
    dragCleanupRef.current = undefined
    draggingRef.current = false
    draftRef.current = undefined
    setDragging(false)
    setDraftIndex(undefined)
  }

  // Memory-only read (never spawns); ensures the card shows the slider even if
  // the selector did not prime this agent's catalog first.
  useEffect(() => {
    if (open && available && routeAgentIdValue !== undefined) {
      void acp.loadAgentCatalog(routeAgentIdValue)
    }
  }, [acp, available, open, routeAgentIdValue])

  useEffect(() => {
    if (!available) setOpen(false)
  }, [available])
  useEffect(() => { setOpen(false) }, [dshSessionId])

  useEffect(() => {
    if (open && available) return
    commitSeqRef.current += 1
    clearDrag()
    setPendingIndex(undefined)
    setConfigBusy(false)
    setConfigError(undefined)
  }, [available, open])

  useEffect(() => {
    commitSeqRef.current += 1
    clearDrag()
    setPendingIndex(undefined)
    setConfigBusy(false)
    setConfigError(undefined)
  }, [dshSessionId])

  useEffect(() => () => {
    commitSeqRef.current += 1
    dragCleanupRef.current?.()
    dragCleanupRef.current = undefined
  }, [])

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

  const commitWindowIndex = (index: number): void => {
    if (windowControl === undefined || configBusy) return
    setConfigError(undefined)
    const target = windowControl.choices[index]
    if (target === undefined || index === windowControl.selectedIndex) return
    const seq = ++commitSeqRef.current
    setPendingIndex(index)
    setConfigBusy(true)
    void acp.setChatSessionConfig(dshSessionId, windowControl.option.configId, target.id, windowControl.agentId)
      .then(() => acp.loadChatSessions(dshSessionId, { force: true }))
      .catch(error => {
        if (commitSeqRef.current === seq) {
          setConfigError(error instanceof Error ? error.message : String(error))
        }
      })
      .finally(() => {
        if (commitSeqRef.current === seq) {
          setPendingIndex(undefined)
          setConfigBusy(false)
        }
      })
  }

  const onSliderPointerDown = (event: ReactPointerEvent<HTMLInputElement>): void => {
    if (event.button !== 0 || configBusy || windowControl === undefined) return
    clearDrag()
    const pointerId = event.pointerId
    const choiceCount = windowControl.choices.length
    draggingRef.current = true
    setDragging(true)
    const onPointerUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return
      const picked = draftRef.current
        ?? (selectedIndexRef.current < 0 && rangeRef.current !== null
          ? Math.max(0, Math.min(choiceCount - 1, Math.round(Number(rangeRef.current.value))))
          : undefined)
      clearDrag()
      if (picked !== undefined && Number.isFinite(picked)) {
        commitWindowIndex(picked)
      }
    }
    const onPointerCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) return
      clearDrag()
    }
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    dragCleanupRef.current = () => {
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
    }
  }

  const onSliderChange = (event: ChangeEvent<HTMLInputElement>): void => {
    if (windowControl === undefined || configBusy) return
    const next = Math.max(0, Math.min(windowControl.choices.length - 1, Math.round(Number(event.target.value))))
    if (!Number.isFinite(next)) return
    if (draggingRef.current) {
      draftRef.current = next
      setDraftIndex(next)
      return
    }
    commitWindowIndex(next)
  }

  const windowChoices = windowControl?.choices ?? []
  const sliderIndex = draftIndex ?? pendingIndex ?? windowControl?.selectedIndex ?? -1
  const hasSliderValue = sliderIndex >= 0 && sliderIndex < windowChoices.length
  const fraction = hasSliderValue && windowChoices.length > 1 ? sliderIndex / (windowChoices.length - 1) : 0
  const activeChoiceName = hasSliderValue
    ? windowChoices[sliderIndex]!.name
    : windowControl?.option.value === undefined
      ? '—'
      : rawWindowText(windowControl.option.value)
  const budgetLabel = acp.label(`${activeChoiceName} 上下文`, `${activeChoiceName} context`)
  const optionLabel = windowControl === undefined
    ? ''
    : configOptionLabel(
        acp,
        programKeyForAgent(ui.agents, windowControl.agentId),
        windowControl.option.configId,
        windowControl.option.name,
      )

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
          {windowControl !== undefined && (
            <div
              className="ntr-acp-meter-budget"
              title={acp.label('只作用于这条会话，下一条消息生效', 'Applies to this conversation from the next message')}
            >
              <div className="ntr-acp-meter-budget-label">{budgetLabel}</div>
              <div className={`ntr-acp-meter-slider${dragging ? ' is-dragging' : ''}${configBusy ? ' is-busy' : ''}`}>
                <input
                  ref={rangeRef}
                  type="range"
                  className="ntr-acp-meter-range"
                  min={0}
                  max={windowChoices.length - 1}
                  step={1}
                  value={hasSliderValue ? sliderIndex : 0}
                  aria-disabled={configBusy || undefined}
                  aria-label={optionLabel}
                  aria-valuetext={budgetLabel}
                  onPointerDown={onSliderPointerDown}
                  onBlur={clearDrag}
                  onChange={onSliderChange}
                />
                <div className="ntr-acp-meter-slider-track" aria-hidden="true">
                  {hasSliderValue && (
                    <div
                      className="ntr-acp-meter-slider-fill"
                      style={{ width: `calc(28px + (100% - 28px) * ${String(fraction)})` }}
                    />
                  )}
                  {windowChoices.map((item, index) => {
                    const dotFraction = windowChoices.length > 1 ? index / (windowChoices.length - 1) : 0
                    const filled = hasSliderValue && index <= sliderIndex
                    return (
                      <span
                        key={item.id}
                        className={`ntr-acp-meter-slider-dot${filled ? ' is-filled' : ''}`}
                        style={{ left: `calc(14px + (100% - 28px) * ${String(dotFraction)})` }}
                      />
                    )
                  })}
                  {hasSliderValue && (
                    <span
                      className="ntr-acp-meter-slider-thumb"
                      style={{ left: `calc(14px + (100% - 28px) * ${String(fraction)})` }}
                    />
                  )}
                </div>
              </div>
              <div className="ntr-acp-meter-budget-ticks" aria-hidden="true">
                {windowChoices.map((item, index) => {
                  const tickFraction = windowChoices.length > 1 ? index / (windowChoices.length - 1) : 0
                  const isStart = index === 0
                  const isEnd = index === windowChoices.length - 1
                  const active = hasSliderValue && index === sliderIndex
                  const cls = [
                    isStart ? 'is-start' : isEnd ? 'is-end' : '',
                    active ? 'is-active' : '',
                  ].filter(Boolean).join(' ')
                  return (
                    <span
                      key={item.id}
                      className={cls || undefined}
                      style={isStart || isEnd ? undefined : { left: `calc(14px + (100% - 28px) * ${String(tickFraction)})` }}
                    >
                      {item.name}
                    </span>
                  )
                })}
              </div>
            </div>
          )}
          {/* Card-level, not inside the budget block: a refusal must stay
              readable even when a frame that arrived with it retires the
              control (the axis vanished) — an error that self-deletes with
              its own cause would leave the user with no answer. */}
          {configError !== undefined && (
            <div className="ntr-acp-meter-error" role="alert">{configError}</div>
          )}
        </div>,
        document.body,
    )}
    </span>
  )
}
