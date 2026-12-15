/**
 * Advisor switch in the composer tool row (`conversation.input.left`).
 *
 * One control serves both conversation kinds: the host answers eligibility per
 * session, and NTR sessions show it whenever the advisor is eligible (the
 * `showNativeControl` setting is explicitly native-only). Clicking the control
 * opens the anchored advisor card instead of writing the switch: the card
 * carries the per-session On/Off, the channel/model summary and the settings
 * lead. An unconfigured or master-off state still opens the card, which then
 * explains the gap and leads to the advisor tab.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { AdvisorPopover, advisorControlState } from './advisor-popover.tsx'
import type { AcpStore } from './store.ts'

export interface AdvisorControlProps {
  acp: AcpStore
  sessionId: string
}

export function AdvisorControl({ acp, sessionId }: AdvisorControlProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const [openFor, setOpenFor] = useState<string>()
  const [anchor, setAnchor] = useState<HTMLElement>()
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<{ sessionId: string; message: string }>()
  const savingRef = useRef(new Set<string>())
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const panelId = `ntr-advisor-${useId().replaceAll(':', '')}`
  useEffect(() => {
    if (sessionId !== '') void acp.advisor.loadSession(sessionId, openFor === sessionId)
  }, [acp, sessionId, openFor, ui.advisorReview])
  useEffect(() => { setOpenFor(undefined) }, [sessionId])
  const state = ui.advisorSessions[sessionId]
  const live = ui.advisor
  // The cached session answer carries the preset at load time, but a fresh
  // conversation can switch presets in place. The live ACP-mode verdict wins;
  // the host's `ntr` answer is only the fallback while no verdict has arrived.
  const isNtr = ui.acpMode[sessionId] ?? (state?.ntr === true)
  const visible = state !== undefined && state.eligible && (isNtr
    ? true
    : (live !== undefined ? live.showNativeControl : state.visible))
  // Visibility can drop while the card is open (settings changed elsewhere or
  // the session stopped being eligible); close it so it cannot pop back up
  // when the trigger returns.
  useEffect(() => {
    if (!visible) setOpenFor(undefined)
  }, [visible])
  if (state === undefined || !state.eligible || !visible) return null
  const open = openFor === sessionId
  const saving = savingIds.has(sessionId)
  const view = advisorControlState(state, live)
  const status = view.status === 'unconfigured'
    ? acp.label('顾问（未配置）', 'Advisor (not configured)')
    : acp.label('顾问', 'Advisor')
  const stateText = view.status === 'unconfigured'
    ? undefined
    : view.status === 'disabled'
      ? acp.label('未启用', 'Off')
      : view.status === 'on'
        ? acp.label('开', 'On')
        : acp.label('关', 'Off')
  const title = view.status === 'unconfigured'
    ? acp.label('未配置顾问，点击查看', 'Advisor not configured — click for details')
    : view.status === 'disabled'
      ? acp.label('顾问总开关已关闭，点击查看', 'Advisor is switched off globally — click for details')
      : view.status === 'on'
        ? acp.label('本会话已启用顾问，点击查看开关', 'Advisor on for this conversation — click to see the switch')
        : acp.label('本会话未启用顾问，点击查看开关', 'Advisor off for this conversation — click to see the switch')

  const setSession = (next: boolean | null): void => {
    if (savingRef.current.has(sessionId)) return
    savingRef.current.add(sessionId)
    setSavingIds(previous => {
      if (previous.has(sessionId)) return previous
      const nextIds = new Set(previous)
      nextIds.add(sessionId)
      return nextIds
    })
    setError(undefined)
    void acp.advisor.setSession(sessionId, next)
      .catch((caught: unknown) => {
        if (sessionRef.current === sessionId) {
          setError({ sessionId, message: caught instanceof Error ? caught.message : String(caught) })
        }
      })
      .finally(() => {
        savingRef.current.delete(sessionId)
        setSavingIds(previous => {
          if (!previous.has(sessionId)) return previous
          const nextIds = new Set(previous)
          nextIds.delete(sessionId)
          return nextIds
        })
      })
  }
  const errorMessage = error?.sessionId === sessionId ? error.message : undefined

  return (
    <>
      <button
        type="button"
        className={`ntr-advisor-control${view.status === 'on' ? ' is-on' : ''}${view.status === 'unconfigured' ? ' is-unconfigured' : ''}`}
        data-advisor={view.status}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={title}
        onClick={(event) => {
          setAnchor(event.currentTarget)
          if (open) {
            setOpenFor(undefined)
          } else {
            setOpenFor(sessionId)
          }
        }}
      >
        <span className="ntr-advisor-control-dot" aria-hidden="true" />
        {status}
        {stateText !== undefined && <span className="ntr-advisor-control-state">{stateText}</span>}
      </button>
      {open && (
        <AdvisorPopover
          acp={acp}
          ui={ui}
          state={state}
          panelId={panelId}
          anchor={anchor}
          saving={saving}
          error={errorMessage}
          onSetEnabled={setSession}
          onClose={() => { setOpenFor(undefined) }}
        />
      )}
    </>
  )
}
