import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  advisorSessionVisible,
  type AcpAdvisorMode,
  type AcpAdvisorSessionRoute,
} from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { AdvisorPopover } from './advisor-popover.tsx'
import { advisorControlState } from './advisor-summary-view.ts'
import type { AcpStore } from './store.ts'

export interface AdvisorControlProps {
  acp: AcpStore
  sessionId: string
}

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function resolveInspectIcon(): ComponentType<IconProps> | undefined {
  let candidate: unknown
  try {
    candidate = (primitives as unknown as Record<string, unknown>).IconInspectOutlineRegular
  } catch {
    return undefined
  }
  if (typeof candidate === 'function') return candidate as ComponentType<IconProps>
  if (typeof candidate === 'object' && candidate !== null && '$$typeof' in candidate) {
    return candidate as ComponentType<IconProps>
  }
  return undefined
}

function AdvisorControlIcon(): ReactNode {
  const HostIcon = resolveInspectIcon()
  if (HostIcon !== undefined) return <HostIcon size={15} />
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7.2" cy="7.2" r="4.4" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  )
}

export function AdvisorControl({ acp, sessionId }: AdvisorControlProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const [openFor, setOpenFor] = useState<string>()
  const [anchor, setAnchor] = useState<HTMLElement>()
  const [pendingCounts, setPendingCounts] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  const pendingRef = useRef(new Map<string, number>())
  const queuesRef = useRef(new Map<string, Promise<void>>())
  const writeSeqRef = useRef(new Map<string, number>())
  const [modeSaving, setModeSaving] = useState(false)
  const [modeError, setModeError] = useState<string>()
  const modePendingRef = useRef(false)
  const panelId = `ntr-advisor-${useId().replaceAll(':', '')}`

  const changePending = (sid: string, delta: number): void => {
    const next = new Map(pendingRef.current)
    const count = Math.max(0, (next.get(sid) ?? 0) + delta)
    if (count === 0) next.delete(sid)
    else next.set(sid, count)
    pendingRef.current = next
    setPendingCounts(next)
  }

  // Serialize writes per session (switch + route share one queue) so two quick
  // picks cannot overtake each other on the wire; each op is started only when
  // its turn comes, so it observes the previous op's rollback/confirmation.
  const enqueue = (sid: string, op: () => Promise<void>): void => {
    const writeSeq = (writeSeqRef.current.get(sid) ?? 0) + 1
    writeSeqRef.current.set(sid, writeSeq)
    changePending(sid, 1)
    setErrors(prev => {
      if (!prev.has(sid)) return prev
      const next = new Map(prev)
      next.delete(sid)
      return next
    })
    const previous = queuesRef.current.get(sid) ?? Promise.resolve()
    let tail: Promise<void>
    tail = previous
      .catch(() => {})
      .then(op)
      .catch((caught: unknown) => {
        if (writeSeqRef.current.get(sid) !== writeSeq) return
        setErrors(prev => {
          const next = new Map(prev)
          next.set(sid, errorMessage(caught))
          return next
        })
      })
      .finally(() => {
        changePending(sid, -1)
        if (queuesRef.current.get(sid) === tail) queuesRef.current.delete(sid)
      })
    queuesRef.current.set(sid, tail)
  }

  useEffect(() => {
    if (sessionId !== '') void acp.advisor.loadSession(sessionId, openFor === sessionId)
  }, [acp, sessionId, openFor, ui.advisorReview])
  useEffect(() => { setOpenFor(undefined) }, [sessionId])

  const state = ui.advisorSessions[sessionId]
  const live = ui.advisor
  const visiblePresetsKey = live?.visiblePresets === undefined ? 'all' : JSON.stringify(live.visiblePresets)
  const lastPresetsKeyRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (lastPresetsKeyRef.current === undefined) {
      lastPresetsKeyRef.current = visiblePresetsKey
      return
    }
    if (lastPresetsKeyRef.current === visiblePresetsKey) return
    lastPresetsKeyRef.current = visiblePresetsKey
    if (sessionId !== '') void acp.advisor.loadSession(sessionId, true)
  }, [acp, sessionId, visiblePresetsKey])
  // Visibility is unified on the advisor's own "hidden" state plus the optional
  // mode (agent preset) allow-list. When live settings carry `visiblePresets`
  // and the host reported `state.preset`, the browser updates immediately; an
  // older host without `state.preset` falls back to `state.visible`.
  const visible = state !== undefined && advisorSessionVisible(state, live)
  // Visibility can drop while the card is open (hidden from settings, or the
  // session stopped being eligible); close it so it cannot pop back up when the
  // trigger returns.
  useEffect(() => {
    if (!visible) setOpenFor(undefined)
  }, [visible])
  if (state === undefined || !state.eligible || !visible) return null

  const open = openFor === sessionId
  const pendingCount = pendingCounts.get(sessionId) ?? 0
  const saving = pendingCount > 0
  const error = errors.get(sessionId)
  const view = advisorControlState(state, live)
  const status = view.status === 'unconfigured'
    ? acp.label('顾问（未配置）', 'Advisor (not configured)')
    : acp.label('顾问', 'Advisor')
  const stateText = view.status === 'unconfigured'
    ? undefined
    : view.status === 'on'
      ? acp.label('开', 'On')
      : acp.label('关', 'Off')
  const ariaLabel = stateText === undefined ? status : `${status} ${stateText}`
  const title = view.status === 'unconfigured'
    ? acp.label('未配置顾问，点击查看', 'Advisor not configured — click for details')
    : view.status === 'on'
      ? acp.label('本会话已启用顾问，点击查看会话设置', 'Advisor on for this conversation — click for session settings')
      : acp.label('本会话未启用顾问，点击查看会话设置', 'Advisor off for this conversation — click for session settings')

  const setSession = (next: boolean | null): void => {
    // The switch stays locked while any write for this session is pending;
    // reopening the card does not reset the lock.
    if ((pendingRef.current.get(sessionId) ?? 0) > 0) return
    enqueue(sessionId, () => acp.advisor.setSession(sessionId, next))
  }
  const setRoute = (route: AcpAdvisorSessionRoute | null): void => {
    enqueue(sessionId, () => acp.advisor.setSession(sessionId, undefined, route))
  }
  const setEffort = (effort: string | null): void => {
    enqueue(sessionId, () => acp.advisor.setSession(sessionId, undefined, undefined, effort))
  }
  const setMode = (next: AcpAdvisorMode): void => {
    if (modePendingRef.current || acp.getSnapshot().advisor === undefined) return
    modePendingRef.current = true
    setModeSaving(true)
    setModeError(undefined)
    void acp.advisor.setMode(next)
      .catch((caught: unknown) => { setModeError(errorMessage(caught)) })
      .finally(() => {
        modePendingRef.current = false
        setModeSaving(false)
      })
  }

  return (
    <>
      <button
        type="button"
        className={`ntr-advisor-control${view.status === 'on' ? ' is-on' : ''}${view.status === 'unconfigured' ? ' is-unconfigured' : ''}`}
        data-advisor={view.status}
        data-dsh-adapt="off"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={title}
        onClick={(event) => {
          setAnchor(event.currentTarget)
          if (open) setOpenFor(undefined)
          else setOpenFor(sessionId)
        }}
      >
        <span className="ntr-advisor-control-icon" aria-hidden="true">
          <AdvisorControlIcon />
        </span>
        <span className="ntr-advisor-control-dot" aria-hidden="true" />
        <span className="ntr-advisor-control-label">{status}</span>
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
          modeSaving={modeSaving}
          modeError={modeError}
          error={error}
          onSetMode={setMode}
          onSetEnabled={setSession}
          onSetRoute={setRoute}
          onSetEffort={setEffort}
          onClose={() => { setOpenFor(undefined) }}
        />
      )}
    </>
  )
}
