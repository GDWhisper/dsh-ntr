import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  AcpAdvisorActivity,
  AcpAdvisorDeliveryStatus,
  AcpAdvisorOutcome,
  AcpAdvisorReviewPhase,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTrigger,
} from '../protocol.ts'
import {
  advisorChannelConfigured,
  advisorSessionEnabled,
  advisorSessionSettings,
  advisorSessionVisible,
} from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { AdvisorTriggerGlow } from './advisor-trigger-glow.tsx'
import { popupPlaced, popupStyle, useAnchoredPopup } from './native-select.tsx'
import type { AcpStore } from './store.ts'

export type AdvisorPanelStatus =
  | 'reviewing'
  | 'advice'
  | 'passed'
  | 'failed'
  | 'cancelled'
  | 'disabled'
  | 'unconfigured'
  | 'unreviewed'

/** A review snapshot (in-flight `state.review` or one finished activity entry). */
export interface AdvisorPositionSource {
  phase?: AcpAdvisorReviewPhase
  trigger?: AcpAdvisorTrigger
  turn?: number
  step?: number
  toolCalls?: number
}

/** Header trigger summary derived from the session answer + live settings. */
export interface AdvisorPanelSummary {
  status: AdvisorPanelStatus
  statusText: string
  /** Non-verdict state (reviewing / off / unconfigured / never reviewed) that stays at the top. */
  noticeText?: string
  position?: string
  reviewCount: number
  /** Reviews whose advice reached the main model (injected or returned). */
  interventionCount: number
  pendingCount: number
  detailText: string
  triggerText: string
}

/** Turn label, omitted when the agent did not report one. */
export function advisorTurnText(label: (zh: string, en: string) => string, turn: number | undefined): string | undefined {
  return turn === undefined ? undefined : label(`第 ${String(turn)} 回合`, `Turn ${String(turn)}`)
}

/** Real step / tool-call ordinal; never guessed when the host did not report one. */
export function advisorPositionText(label: (zh: string, en: string) => string, item: AdvisorPositionSource): string {
  const parts: string[] = []
  if (item.step !== undefined) parts.push(label(`第 ${String(item.step)} 步`, `Step ${String(item.step)}`))
  if (item.toolCalls !== undefined) {
    parts.push(label(`第 ${String(item.toolCalls)} 次工具调用`, `Tool call ${String(item.toolCalls)}`))
  }
  if (parts.length > 0) return parts.join(' / ')
  if (item.phase === 'consult' || item.trigger === 'tool-request') {
    return label('按需', 'On demand')
  }
  return label('位置未知', 'Position unknown')
}

export function advisorPhaseLabel(label: (zh: string, en: string) => string, phase: AcpAdvisorReviewPhase | undefined): string {
  switch (phase) {
    case 'mid': return label('回合中', 'Mid-turn')
    case 'final': return label('交付前', 'Before delivery')
    case 'consult': return label('按需咨询', 'On-demand consult')
    default: return label('阶段未知', 'Phase unknown')
  }
}

export function advisorTriggerLabel(label: (zh: string, en: string) => string, trigger: AcpAdvisorTrigger | undefined): string {
  switch (trigger) {
    case 'step-cadence': return label('按模型步数', 'Model step count')
    case 'tool-cadence': return label('按工具调用次数', 'Tool call count')
    case 'compaction': return label('上下文压缩后', 'After context compaction')
    case 'tool-request': return label('按需询问', 'On-demand request')
    default: return label('触发未知', 'Trigger unknown')
  }
}

export function advisorDeliveryLabel(label: (zh: string, en: string) => string, delivery: AcpAdvisorDeliveryStatus | undefined): string {
  switch (delivery) {
    case 'produced': return label('已生成', 'Generated')
    case 'pending_confirmation': return label('待你确认', 'Pending your confirmation')
    case 'injected': return label('已加入对话', 'Added to the conversation')
    case 'returned': return label('已返回给主模型', 'Returned to the main model')
    case 'failed': return label('发送失败', 'Send failed')
    case 'dropped': return label('已丢弃', 'Dropped')
    default: return label('未报告', 'Not reported')
  }
}

export function advisorOutcomeLabel(label: (zh: string, en: string) => string, outcome: AcpAdvisorOutcome): string {
  switch (outcome) {
    case 'advice': return label('有建议', 'Advice')
    case 'no_concerns': return label('已通过', 'Passed')
    case 'timed_out': return label('审阅超时', 'Timed out')
    case 'cancelled': return label('已取消', 'Cancelled')
    case 'model_unavailable': return label('模型不可用', 'Model unavailable')
    case 'provider_error': return label('模型服务失败', 'Provider error')
    case 'protocol_error': return label('回复不可用', 'Unusable reply')
  }
}

/** Actual model reported for one review, raw IDs kept when names are unavailable. */
export function advisorModelText(
  label: (zh: string, en: string) => string,
  item: { provider?: string; model?: string },
): string {
  if (item.provider !== undefined && item.provider !== '' && item.model !== undefined && item.model !== '') {
    return `${item.provider} / ${item.model}`
  }
  if (item.model !== undefined && item.model !== '') return item.model
  return label('模型未报告', 'Model not reported')
}

function statusLabel(label: (zh: string, en: string) => string, status: AdvisorPanelStatus): string {
  switch (status) {
    case 'reviewing': return label('正在审阅', 'Reviewing')
    case 'advice': return label('有建议', 'Advice')
    case 'passed': return label('已通过', 'Passed')
    case 'failed': return label('审阅失败', 'Review failed')
    case 'cancelled': return label('已取消', 'Cancelled')
    case 'disabled': return label('已关闭', 'Off')
    case 'unconfigured': return label('未配置', 'Not configured')
    case 'unreviewed': return label('未审阅', 'Not reviewed yet')
  }
}

/**
 * Header summary. Returns `undefined` when there is nothing to audit: the
 * advisor is globally hidden (older hosts with no live settings fall back to
 * `state.masterEnabled`), or this conversation's advisor is off and it has
 * never been on. A recorded session switch (even an explicit off), an active
 * review or finished review activity all prove the conversation went through
 * the on state, so the card stays available then while off.
 */
export function advisorPanelSummary(
  label: (zh: string, en: string) => string,
  state: AcpAdvisorSessionState,
  live: AcpAdvisorSettings | undefined,
): AdvisorPanelSummary | undefined {
  if (!advisorSessionVisible(state, live)) return undefined
  const enabled = advisorSessionEnabled(state, live)
  const activity = state.activity ?? []
  const wasEnabled = state.recorded === true || state.review !== undefined || activity.length > 0
  if (!enabled && !wasEnabled) return undefined
  const effective = live === undefined ? undefined : advisorSessionSettings(live, state.sessionRoute, state.sessionEffort)
  const configured = effective !== undefined ? advisorChannelConfigured(effective) : state.configured
  const review = state.review
  const pendingCount = activity.filter(item => item.delivery === 'pending_confirmation' && item.advice !== undefined).length
  let status: AdvisorPanelStatus
  if (review !== undefined) {
    status = 'reviewing'
  } else if (!enabled) {
    status = 'disabled'
  } else if (!configured) {
    status = 'unconfigured'
  } else if (activity.length === 0) {
    status = 'unreviewed'
  } else {
    const outcome = activity[0].outcome
    status = outcome === 'advice'
      ? 'advice'
      : outcome === 'no_concerns'
        ? 'passed'
        : outcome === 'cancelled'
          ? 'cancelled'
          : 'failed'
  }
  const latest = activity[0]
  const position = review !== undefined
    ? advisorPositionText(label, review)
    : latest !== undefined
      ? advisorPositionText(label, latest)
      : undefined
  const statusText = statusLabel(label, status)
  const noticeText = status === 'reviewing' || status === 'disabled' || status === 'unconfigured' || status === 'unreviewed'
    ? statusText
    : undefined
  const interventionCount = advisorInterventionCount(activity)
  const countParts = [
    label(`审阅 ${String(activity.length)} 次`, `${String(activity.length)} review(s)`),
    label(`介入 ${String(interventionCount)} 次`, `${String(interventionCount)} intervention(s)`),
  ]
  if (pendingCount > 0) countParts.push(label(`待确认 ${String(pendingCount)}`, `${String(pendingCount)} pending`))
  const detailText = (noticeText === undefined ? countParts : [noticeText, ...countParts]).join(' · ')
  return {
    status,
    statusText,
    ...(noticeText === undefined ? {} : { noticeText }),
    ...(position === undefined ? {} : { position }),
    reviewCount: activity.length,
    interventionCount,
    pendingCount,
    detailText,
    triggerText: `${label('顾问', 'Advisor')} · ${detailText}`,
  }
}

function formatTime(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

const ADVISOR_FAILURE_TEXT: Record<string, readonly [string, string]> = {
  'turn aborted': ['回合已中止', 'Turn aborted'],
  'advisor disabled': ['顾问已关闭', 'Advisor turned off'],
  'advisor route changed': ['顾问通道或模型已更改', 'Advisor channel or model changed'],
  'intervention cap reached': ['已达到本回合介入上限', 'Intervention cap reached'],
  'rejected by user': ['你已忽略这条建议', 'Suggestion dismissed by you'],
  'session closed': ['会话已关闭', 'Session closed'],
  'superseded by user input': ['你发送了新消息', 'Superseded by your new message'],
  'session id unavailable': ['宿主未提供会话身份', 'Session identity unavailable'],
  'agent unavailable': ['会话的 agent 不可用', 'Agent unavailable'],
  'agent has no steer or send method': ['当前 agent 无法接收这条建议', 'Agent cannot receive the suggestion'],
  'turn changed before delivery': ['建议送达前回合已变化', 'Turn changed before delivery'],
  'advisor mode changed': ['顾问模式已切换', 'Advisor mode changed'],
  'new turn started': ['已开始新回合', 'A new turn started'],
  'turn ended before delivery': ['回合在建议送达前结束', 'Turn ended before delivery'],
}

/** Translate the fixed delivery failures; arbitrary backend error text stays verbatim. */
export function advisorFailureLabel(label: (zh: string, en: string) => string, reason: string): string {
  const pair = ADVISOR_FAILURE_TEXT[reason]
  return pair === undefined ? reason : label(pair[0], pair[1])
}

/**
 * An intervention is advice that actually reached the main model: injected into
 * the conversation or returned to the caller. Generated advice still waiting for
 * confirmation, and failed / dropped deliveries, are not interventions.
 */
export function advisorInterventionCount(activity: readonly AcpAdvisorActivity[]): number {
  return activity.filter(item => item.outcome === 'advice'
    && (item.delivery === 'injected' || item.delivery === 'returned')).length
}

/** One-line excerpt for a collapsed record; the full advice stays in the detail pane. */
export function advisorAdviceExcerpt(advice: string | undefined): string {
  if (advice === undefined) return ''
  return advice.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180)
}

/** Compact duration text for a finished review; very large values fall back to minutes. */
export function advisorDurationText(label: (zh: string, en: string) => string, ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return label(`${String(ms)} 毫秒`, `${String(ms)} ms`)
  if (ms < 1000) return label(`${String(Math.round(ms))} 毫秒`, `${String(Math.round(ms))} ms`)
  if (ms < 60000 && ms / 1000 < 59.95) {
    return label(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)}s`)
  }
  // Round to whole seconds first, then carry 60s into the next minute.
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return label(
    `${String(minutes)} 分${seconds > 0 ? ` ${String(seconds)} 秒` : ''}`,
    `${String(minutes)} min${seconds > 0 ? ` ${String(seconds)}s` : ''}`,
  )
}

export interface AdvisorPanelProps {
  acp: AcpStore
  sessionId: string
}

type AdvisorPanelPick = { kind: 'live' } | { kind: 'activity'; id: string }
/** Stable dataset value for the in-flight review row; activity ids come from the host. */
const LIVE_PICK = 'live'

export function AdvisorPanel({ acp, sessionId }: AdvisorPanelProps): ReactNode {
  ensureAcpStyle()
  const ui = useUi(acp)
  const baseId = `ntr-advisor-panel-${useId().replaceAll(':', '')}`
  const menuId = `${baseId}-popover`
  const detailId = `${baseId}-detail`
  const [openFor, setOpenFor] = useState<string>()
  const [anchor, setAnchor] = useState<HTMLElement>()
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string>()
  const [settling, setSettling] = useState<{ sessionId: string; reviewId: string }>()
  const [settleErrors, setSettleErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [picked, setPicked] = useState<AdvisorPanelPick>()
  const refocusPick = useRef<string | undefined>(undefined)
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const focusedFor = useRef<string | undefined>(undefined)
  const open = openFor === sessionId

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
  const summary = state === undefined ? undefined : advisorPanelSummary(acp.label, state, live)
  const visible = state !== undefined
    && summary !== undefined
    && advisorSessionVisible(state, live)
  const activity = state?.activity ?? []
  const review = state?.review
  const pickedActivity = picked?.kind === 'activity'
    ? activity.find(item => item.id === picked.id)
    : undefined
  const pickedLive = picked?.kind === 'live' && review !== undefined
  const hasDetail = pickedLive || pickedActivity !== undefined
  const soloDetail = hasDetail && review === undefined && activity.length <= 1

  const { menuRef, position } = useAnchoredPopup(open, anchor, 'end')

  // First mount and every session change force one fresh read; reopening the
  // detail popover refreshes once more (event-driven updates cover the rest).
  useEffect(() => {
    if (sessionId === '') return
    void acp.advisor.loadSession(sessionId, true)
  }, [acp, sessionId])
  useEffect(() => {
    if (!open || sessionId === '') return
    void acp.advisor.loadSession(sessionId, true)
  }, [acp, sessionId, open])

  // Switching sessions closes the popover and drops per-session transient UI.
  useEffect(() => {
    setOpenFor(undefined)
    setStopping(false)
    setStopError(undefined)
    setSettling(undefined)
    setSettleErrors(new Map())
    setPicked(undefined)
    refocusPick.current = undefined
  }, [sessionId])

  // Hidden/global-hidden or ineligible while open closes the popover.
  useEffect(() => {
    if (!visible) setOpenFor(undefined)
  }, [visible])

  // Opening or closing always starts from the list; a record opens on demand.
  useEffect(() => {
    if (open) return
    setPicked(undefined)
    refocusPick.current = undefined
  }, [open])

  // A pick that no longer names a live review or an activity row falls back to the list.
  useEffect(() => {
    if (picked === undefined) return
    if (picked.kind === 'live') {
      if (review === undefined) setPicked(undefined)
    } else if (!activity.some(item => item.id === picked.id)) {
      setPicked(undefined)
    }
  }, [picked, review, activity])

  // Closing the detail puts keyboard focus back on the row that opened it.
  useEffect(() => {
    if (hasDetail) return
    const wanted = refocusPick.current
    if (wanted === undefined) return
    refocusPick.current = undefined
    const root = menuRef.current
    if (root === null) return
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-advisor-pick]'))
      .find(element => element.dataset.advisorPick === wanted)
    target?.focus()
  }, [hasDetail, menuRef])

  // Opening a detail moves focus into its region. This matters when the list
  // pane is hidden (single-record solo pane, or the ≤640px drill-in): the row
  // that was activated is no longer visible or tabbable.
  useEffect(() => {
    if (!hasDetail) return
    const detail = menuRef.current?.querySelector<HTMLElement>('.ntr-advisor-detail')
    detail?.focus({ preventScroll: true })
  }, [hasDetail, picked, menuRef])

  // Move focus into the popover once placement has made it visible.
  useEffect(() => {
    if (!open) {
      focusedFor.current = undefined
      return
    }
    if (focusedFor.current === sessionId || !popupPlaced(anchor, position)) return
    focusedFor.current = sessionId
    const root = menuRef.current
    if (root === null) return
    const target = root.querySelector<HTMLElement>('button:not(:disabled)')
    ;(target ?? root).focus()
  }, [open, sessionId, anchor, position, menuRef])

  const closeAndReturnFocus = useCallback((): void => {
    setOpenFor(undefined)
    setPicked(undefined)
    refocusPick.current = undefined
    anchor?.focus()
  }, [anchor])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeAndReturnFocus()
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (menuRef.current?.contains(event.target) === true) return
      if (anchor?.contains(event.target) === true) return
      closeAndReturnFocus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, anchor, menuRef, closeAndReturnFocus])

  if (state === undefined || !visible || summary === undefined) return null

  const mode = live?.mode ?? state.mode ?? 'proactive'
  const reviewingLog = review === undefined
    ? undefined
    : activity.find(item => item.reviewId === review.reviewId)

  const stop = (): void => {
    if (stopping || sessionId === '') return
    const target = sessionId
    setStopping(true)
    setStopError(undefined)
    void acp.advisor.stopReview(target)
      .catch((caught: unknown) => {
        if (sessionRef.current === target) setStopError(errorText(caught))
      })
      .finally(() => {
        if (sessionRef.current === target) setStopping(false)
      })
  }

  const settle = (reviewId: string, accept: boolean): void => {
    const targetSession = state.sessionId
    if (targetSession === undefined || targetSession === '' || settling !== undefined) return
    setSettling({ sessionId: targetSession, reviewId })
    setSettleErrors(prev => {
      if (!prev.has(reviewId)) return prev
      const next = new Map(prev)
      next.delete(reviewId)
      return next
    })
    const target = targetSession
    void acp.advisor.settleAdvice(target, reviewId, accept)
      .catch((caught: unknown) => {
        if (sessionRef.current === target) {
          setSettleErrors(prev => {
            const next = new Map(prev)
            next.set(reviewId, errorText(caught))
            return next
          })
        }
      })
      .finally(() => {
        setSettling(current => current !== undefined && current.sessionId === target && current.reviewId === reviewId
          ? undefined
          : current)
      })
  }

  const settleBusy = settling !== undefined
    && (settling.sessionId === sessionId || settling.sessionId === state.sessionId)
  const pendingDisabled = state.sessionId === undefined || state.sessionId === '' || settling !== undefined

  const toggle = (event: MouseEvent<HTMLButtonElement>): void => {
    const trigger = event.currentTarget
    setAnchor(trigger)
    setPicked(undefined)
    refocusPick.current = undefined
    if (open) {
      setOpenFor(undefined)
    } else {
      setStopError(undefined)
      setOpenFor(sessionId)
    }
  }

  const collapseDetail = (): void => {
    if (picked === undefined) return
    refocusPick.current = picked.kind === 'live' ? LIVE_PICK : picked.id
    setPicked(undefined)
  }

  const summaryCountsText = acp.label(
    `审阅 ${String(summary.reviewCount)} 次 · 介入 ${String(summary.interventionCount)} 次`,
    `${String(summary.reviewCount)} review(s) · ${String(summary.interventionCount)} intervention(s)`,
  )
  const pendingCountText = summary.pendingCount > 0
    ? acp.label(`待确认 ${String(summary.pendingCount)}`, `${String(summary.pendingCount)} pending`)
    : undefined
  const recordPosition = (item: AdvisorPositionSource): string => {
    const turnText = advisorTurnText(acp.label, item.turn)
    const positionText = advisorPositionText(acp.label, item)
    return turnText === undefined ? positionText : `${turnText} · ${positionText}`
  }

  const renderActivityDetail = (item: AcpAdvisorActivity): ReactNode => {
    const succeeded = item.outcome === 'advice' || item.outcome === 'no_concerns'
    const failure = item.failureReason !== undefined && item.failureReason !== ''
      ? advisorFailureLabel(acp.label, item.failureReason)
      : succeeded ? undefined : item.detail
    const failureText = failure !== undefined && failure !== '' ? failure : undefined
    const noteText = succeeded && item.detail !== undefined && item.detail !== '' ? item.detail : undefined
    const delivery = item.outcome === 'advice'
      ? advisorDeliveryLabel(acp.label, item.delivery)
      : acp.label('未介入', 'No intervention')
    const model = advisorModelText(acp.label, item)
    const effort = item.effort === undefined ? undefined : acp.label(`思考 ${item.effort}`, `effort ${item.effort}`)
    const factsBrief = [model, effort, delivery].filter(part => part !== undefined).join(' · ')
    const detailSub = [
      advisorTurnText(acp.label, item.turn),
      advisorPositionText(acp.label, item),
      advisorPhaseLabel(acp.label, item.phase),
      advisorTriggerLabel(acp.label, item.trigger),
    ].filter((part): part is string => part !== undefined).join(' · ')
    const input = item.input
    const inputText = input === undefined ? undefined : [
      acp.label(
        `顾问看到 ${String(input.included)} 条消息，省略 ${String(input.omitted)} 条`,
        `Advisor saw ${String(input.included)} messages; ${String(input.omitted)} omitted`,
      ),
      acp.label(
        `图片：${String(input.imagesIncluded)} 张已传入，${String(input.imagesOmitted)} 张省略`,
        `Images: ${String(input.imagesIncluded)} included, ${String(input.imagesOmitted)} omitted`,
      ),
      input.diffIncluded
        ? acp.label('含工作区改动对照', 'Workspace changes included')
        : acp.label('不含工作区改动对照', 'No workspace changes'),
    ].join(' · ')
    const isPending = item.delivery === 'pending_confirmation' && item.advice !== undefined
    const pendingFailure = settleErrors.get(item.reviewId)

    return (
      <section
        id={detailId}
        className="ntr-advisor-detail"
        aria-label={acp.label('审阅详情', 'Review details')}
        data-review-id={item.reviewId}
        tabIndex={-1}
      >
        <div className="ntr-advisor-detail-head">
          <span className={`ntr-advisor-record-outcome is-${item.outcome}`}>
            {advisorOutcomeLabel(acp.label, item.outcome)}
          </span>
          <time className="ntr-advisor-detail-time" dateTime={new Date(item.at).toISOString()}>{formatTime(item.at)}</time>
          <span className="ntr-advisor-detail-duration">
            {acp.label('耗时', 'Duration')} {advisorDurationText(acp.label, item.durationMs)}
          </span>
          <button
            type="button"
            className="ntr-advisor-detail-close"
            onClick={collapseDetail}
            aria-label={acp.label('收起详情', 'Collapse details')}
          >
            {acp.label('收起', 'Collapse')}
          </button>
        </div>
        <div className="ntr-advisor-detail-sub">{detailSub}</div>
        <div className="ntr-advisor-detail-scroll">
          {item.advice !== undefined && item.advice !== '' && (
            <div className="ntr-advisor-advice">{item.advice}</div>
          )}
          {item.outcome === 'no_concerns' && (
            <p className="ntr-advisor-detail-note">
              {acp.label('未发现问题，本次没有介入主对话。', 'No concerns found; nothing was sent to the main model.')}
            </p>
          )}
          {failureText !== undefined && item.outcome === 'cancelled' && (
            <p className="ntr-advisor-detail-note">
              {acp.label('已取消', 'Cancelled')} · {failureText}
            </p>
          )}
          {failureText !== undefined && item.outcome !== 'cancelled' && item.outcome !== 'no_concerns' && (
            <div className="ntr-advisor-error">{failureText}</div>
          )}
          {noteText !== undefined && (
            <p className="ntr-advisor-detail-note">{noteText}</p>
          )}
        </div>
        <div className="ntr-advisor-detail-foot">
          <details className="ntr-advisor-facts">
            <summary>
              <span className="ntr-advisor-facts-label">{acp.label('审阅信息', 'Review details')}</span>
              <span className="ntr-advisor-facts-brief">{factsBrief}</span>
              <span className="ntr-advisor-facts-chevron" aria-hidden="true" />
            </summary>
            <dl className="ntr-advisor-facts-grid">
              <div className="ntr-advisor-facts-row">
                <dt>{acp.label('模型', 'Model')}</dt>
                <dd>
                  {model}
                  {item.effort !== undefined ? acp.label(` · 思考 ${item.effort}`, ` · effort ${item.effort}`) : ''}
                </dd>
              </div>
              <div className="ntr-advisor-facts-row">
                <dt>{acp.label('去向', 'Delivery')}</dt>
                <dd>{delivery}</dd>
              </div>
              <div className="ntr-advisor-facts-row">
                <dt>{acp.label('触发', 'Trigger')}</dt>
                <dd>{advisorPhaseLabel(acp.label, item.phase)} · {advisorTriggerLabel(acp.label, item.trigger)}</dd>
              </div>
              {inputText !== undefined && (
                <div className="ntr-advisor-facts-row">
                  <dt>{acp.label('输入', 'Input')}</dt>
                  <dd>{inputText}</dd>
                </div>
              )}
            </dl>
          </details>
        </div>
        {isPending && (
          <div className="ntr-advisor-detail-actions">
            <button
              type="button"
              className="ntr-advisor-pending-confirm"
              disabled={pendingDisabled || settleBusy}
              onClick={() => { settle(item.reviewId, true) }}
            >
              {acp.label('确认后续修正', 'Confirm follow-up')}
            </button>
            <button
              type="button"
              className="ntr-advisor-pending-ignore"
              disabled={pendingDisabled || settleBusy}
              onClick={() => { settle(item.reviewId, false) }}
            >
              {acp.label('忽略此建议', 'Dismiss suggestion')}
            </button>
            {state.sessionId === undefined && (
              <div className="ntr-advisor-pop-hint">
                {acp.label('当前宿主未提供会话身份，无法提交确认。', 'This host answer carries no session identity, so confirmation is unavailable.')}
              </div>
            )}
            {pendingFailure !== undefined && (
              <div className="ntr-advisor-error" role="alert">{pendingFailure}</div>
            )}
          </div>
        )}
      </section>
    )
  }

  const renderLiveDetail = (): ReactNode => {
    if (review === undefined) return null
    const detailSub = [
      advisorTurnText(acp.label, review.turn),
      advisorPositionText(acp.label, review),
      advisorPhaseLabel(acp.label, review.phase),
      advisorTriggerLabel(acp.label, review.trigger),
    ].filter((part): part is string => part !== undefined).join(' · ')
    return (
      <section
        id={detailId}
        className="ntr-advisor-detail"
        aria-label={acp.label('当前审阅', 'Current review')}
        data-review-id={review.reviewId}
        tabIndex={-1}
      >
        <div className="ntr-advisor-detail-head">
          <span className="ntr-advisor-record-outcome is-reviewing">{acp.label('正在审阅', 'Reviewing')}</span>
          <span className="ntr-advisor-detail-time">
            {formatTime(review.startedAt)} {acp.label('开始', 'started')}
          </span>
          <span className="ntr-advisor-detail-duration">{acp.label('进行中', 'In progress')}</span>
          <button
            type="button"
            className="ntr-advisor-detail-close"
            onClick={collapseDetail}
            aria-label={acp.label('收起详情', 'Collapse details')}
          >
            {acp.label('收起', 'Collapse')}
          </button>
        </div>
        <div className="ntr-advisor-detail-sub">{detailSub}</div>
        <div className="ntr-advisor-detail-scroll">
          {reviewingLog !== undefined && (
            <div className="ntr-advisor-meta">
              <span>{acp.label('模型', 'Model')}：{advisorModelText(acp.label, reviewingLog)}</span>
            </div>
          )}
          <p className="ntr-advisor-detail-note">
            {acp.label(
              '审阅完成后，这次审阅会进入左侧记录。现在可以只停止这一次审阅。',
              'When the review ends it joins the review history on the left. Stop only this review for now.',
            )}
          </p>
          <div className="ntr-advisor-stop-row">
            <button
              type="button"
              className="ntr-advisor-stop"
              disabled={stopping}
              onClick={stop}
            >
              {acp.label('仅停止本次审阅', 'Stop this review only')}
            </button>
            <span className="ntr-advisor-pop-hint">
              {acp.label('仅停止本次审阅，不会取消主任务。', 'Stops only this review; the main task keeps running.')}
            </span>
          </div>
          {stopError !== undefined && (
            <div className="ntr-advisor-error" role="alert">{stopError}</div>
          )}
        </div>
      </section>
    )
  }

  return (
    <div className="ntr-advisor-panel">
      <button
        type="button"
        className={`ntr-advisor-panel-trigger is-${summary.status}`}
        data-advisor-status={summary.status}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={summary.triggerText}
        onClick={toggle}
      >
        <AdvisorTriggerGlow active={summary.status === 'reviewing'} />
        <span className="ntr-advisor-panel-dot" aria-hidden="true" />
        <span className="ntr-advisor-panel-name">{acp.label('顾问', 'Advisor')}</span>
        {summary.noticeText !== undefined && (
          <>
            <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
            <span className="ntr-advisor-panel-status">{summary.noticeText}</span>
          </>
        )}
        <span className="ntr-advisor-panel-extra">
          <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
          <span className="ntr-advisor-panel-count">{summaryCountsText}</span>
          {pendingCountText !== undefined && (
            <>
              <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
              <span className="ntr-advisor-panel-pending-count">{pendingCountText}</span>
            </>
          )}
        </span>
        <span className="ntr-advisor-panel-chevron" aria-hidden="true" />
      </button>
      <span className="ntr-advisor-sr" role="status" aria-live="polite" aria-atomic="true">
        {`${acp.label('顾问审阅', 'Advisor review')}：${summary.detailText}`}
      </span>
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className={`ntr-nselect-menu ntr-advisor-panel-menu${hasDetail ? ' has-detail' : ''}${soloDetail ? ' is-solo' : ''}`}
          style={popupStyle(position)}
          role="dialog"
          aria-label={acp.label('顾问审阅详情', 'Advisor review details')}
          data-dsh-adapt="off"
          tabIndex={-1}
        >
          <div className="ntr-advisor-panel-head">
            <span className="ntr-advisor-panel-title">{acp.label('顾问审阅', 'Advisor review')}</span>
            {summary.noticeText !== undefined && (
              <span className={`ntr-advisor-panel-badge is-${summary.status}`}>{summary.noticeText}</span>
            )}
            <span className="ntr-advisor-panel-counts">{summaryCountsText}</span>
            {pendingCountText !== undefined && (
              <span className="ntr-advisor-panel-pending-count">{pendingCountText}</span>
            )}
            <span className="ntr-advisor-panel-sub">
              {mode === 'tool'
                ? acp.label('按需模式', 'On-demand mode')
                : acp.label('自动审查模式', 'Automatic review mode')}
              {mode !== 'tool' && (state.ntr === true
                ? acp.label(' · 按工具调用次数审阅', ' · by tool call count')
                : acp.label(' · 按模型步数审阅', ' · by model step count'))}
            </span>
          </div>
          <div className="ntr-advisor-panel-body">
            <div className="ntr-advisor-list-pane">
              <div className="ntr-advisor-list-head">
                <span className="ntr-advisor-list-title">{acp.label('审阅记录', 'Review history')}</span>
                <span className="ntr-advisor-list-hint">
                  {hasDetail
                    ? acp.label('最新在前', 'Newest first')
                    : acp.label('点开看详情', 'Open for details')}
                </span>
              </div>
              {activity.length === 0 && review === undefined ? (
                <div className="ntr-advisor-empty">{acp.label('尚无审阅记录。', 'No reviews yet.')}</div>
              ) : (
                <ol className="ntr-advisor-list" aria-label={acp.label('审阅记录', 'Review history')}>
                  {review !== undefined && (
                    <li
                      className="ntr-advisor-record ntr-advisor-record-live"
                      data-review-id={review.reviewId}
                    >
                      <button
                        type="button"
                        className={`ntr-advisor-record-btn${pickedLive ? ' is-selected' : ''}`}
                        data-advisor-pick={LIVE_PICK}
                        aria-expanded={pickedLive}
                        aria-controls={pickedLive ? detailId : undefined}
                        onClick={() => {
                          if (pickedLive) collapseDetail()
                          else setPicked({ kind: 'live' })
                        }}
                      >
                        <span className="ntr-advisor-record-top">
                          <span className="ntr-advisor-record-outcome is-reviewing">{acp.label('正在审阅', 'Reviewing')}</span>
                          <time className="ntr-advisor-record-time" dateTime={new Date(review.startedAt).toISOString()}>
                            {formatTime(review.startedAt).slice(0, 5)}
                          </time>
                          <span className="ntr-advisor-record-chevron" aria-hidden="true" />
                        </span>
                        <span className="ntr-advisor-record-pos">
                          {recordPosition(review)} · {advisorPhaseLabel(acp.label, review.phase)}
                        </span>
                      </button>
                    </li>
                  )}
                  {activity.map(item => {
                    const selected = picked?.kind === 'activity' && picked.id === item.id
                    const flagText = item.delivery === 'pending_confirmation'
                      ? acp.label('待确认', 'Pending')
                      : item.outcome === 'advice' && item.delivery === 'failed'
                        ? acp.label('发送失败', 'Send failed')
                        : undefined
                    const flagTone = item.delivery === 'pending_confirmation' ? 'warn' : 'bad'
                    const excerpt = item.outcome === 'advice' ? advisorAdviceExcerpt(item.advice) : ''
                    return (
                      <li
                        key={item.id}
                        className="ntr-advisor-record"
                        data-review-id={item.reviewId}
                        data-outcome={item.outcome}
                        data-delivery={item.delivery}
                      >
                        <button
                          type="button"
                          className={`ntr-advisor-record-btn${selected ? ' is-selected' : ''}`}
                          data-advisor-pick={item.id}
                          aria-expanded={selected}
                          aria-controls={selected ? detailId : undefined}
                          onClick={() => {
                            if (selected) collapseDetail()
                            else setPicked({ kind: 'activity', id: item.id })
                          }}
                        >
                          <span className="ntr-advisor-record-top">
                            <span className={`ntr-advisor-record-outcome is-${item.outcome}`}>
                              {advisorOutcomeLabel(acp.label, item.outcome)}
                            </span>
                            {flagText !== undefined && (
                              <span className={`ntr-advisor-record-flag is-${flagTone}`}>{flagText}</span>
                            )}
                            <time className="ntr-advisor-record-time" dateTime={new Date(item.at).toISOString()}>
                              {formatTime(item.at).slice(0, 5)}
                            </time>
                            <span className="ntr-advisor-record-chevron" aria-hidden="true" />
                          </span>
                          <span className="ntr-advisor-record-pos">{recordPosition(item)}</span>
                          {excerpt !== '' && <span className="ntr-advisor-record-gist">{excerpt}</span>}
                        </button>
                      </li>
                    )
                  })}
                </ol>
              )}
            </div>
            {pickedLive && renderLiveDetail()}
            {pickedActivity !== undefined && renderActivityDetail(pickedActivity)}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
