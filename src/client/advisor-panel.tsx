import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  AcpAdvisorDeliveryStatus,
  AcpAdvisorOutcome,
  AcpAdvisorReviewPhase,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AcpAdvisorTrigger,
} from '../protocol.ts'
import {
  advisorChannelConfigured,
  advisorMasterEnabled,
  advisorSessionEnabled,
  advisorSessionSettings,
} from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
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
  position?: string
  reviewCount: number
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
    case 'step-cadence': return label('步节奏', 'Step cadence')
    case 'tool-cadence': return label('工具节奏', 'Tool cadence')
    case 'compaction': return label('压缩后', 'After compaction')
    case 'tool-request': return label('按需询问', 'On-demand request')
    default: return label('触发未知', 'Trigger unknown')
  }
}

export function advisorDeliveryLabel(label: (zh: string, en: string) => string, delivery: AcpAdvisorDeliveryStatus | undefined): string {
  switch (delivery) {
    case 'produced': return label('已产出', 'Produced')
    case 'pending_confirmation': return label('待确认', 'Pending confirmation')
    case 'injected': return label('已注入', 'Injected')
    case 'returned': return label('已返回', 'Returned')
    case 'failed': return label('投递失败', 'Delivery failed')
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
    case 'protocol_error': return label('协议失败', 'Protocol error')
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
  if (!advisorMasterEnabled(state, live)) return undefined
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
  const parts: string[] = [statusText]
  if (position !== undefined) parts.push(position)
  parts.push(label(`审阅 ${String(activity.length)} 次`, `${String(activity.length)} review(s)`))
  if (pendingCount > 0) parts.push(label(`待确认 ${String(pendingCount)}`, `${String(pendingCount)} pending`))
  const detailText = parts.join(' · ')
  return {
    status,
    statusText,
    ...(position === undefined ? {} : { position }),
    reviewCount: activity.length,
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

export interface AdvisorPanelProps {
  acp: AcpStore
  sessionId: string
}

export function AdvisorPanel({ acp, sessionId }: AdvisorPanelProps): ReactNode {
  ensureAcpStyle()
  const ui = useUi(acp)
  const baseId = `ntr-advisor-panel-${useId().replaceAll(':', '')}`
  const menuId = `${baseId}-popover`
  const [openFor, setOpenFor] = useState<string>()
  const [anchor, setAnchor] = useState<HTMLElement>()
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string>()
  const [settling, setSettling] = useState<{ sessionId: string; reviewId: string }>()
  const [settleErrors, setSettleErrors] = useState<ReadonlyMap<string, string>>(() => new Map())
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const focusedFor = useRef<string | undefined>(undefined)
  const open = openFor === sessionId

  const state = ui.advisorSessions[sessionId]
  const live = ui.advisor
  const summary = state === undefined ? undefined : advisorPanelSummary(acp.label, state, live)
  const visible = state !== undefined
    && state.eligible
    && summary !== undefined
    && advisorMasterEnabled(state, live)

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
  }, [sessionId])

  // Hidden/global-hidden or ineligible while open closes the popover.
  useEffect(() => {
    if (!visible) setOpenFor(undefined)
  }, [visible])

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

  const activity = state.activity ?? []
  const pending = activity.filter(item => item.delivery === 'pending_confirmation' && item.advice !== undefined)
  const mode = live?.mode ?? state.mode ?? 'proactive'
  const review = state.review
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
    if (open) {
      setOpenFor(undefined)
    } else {
      setStopError(undefined)
      setOpenFor(sessionId)
    }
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
        <span className="ntr-advisor-panel-dot" aria-hidden="true" />
        <span className="ntr-advisor-panel-name">{acp.label('顾问', 'Advisor')}</span>
        <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
        <span className="ntr-advisor-panel-status">{summary.statusText}</span>
        <span className="ntr-advisor-panel-extra">
          {summary.position !== undefined && (
            <>
              <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
              <span className="ntr-advisor-panel-position">{summary.position}</span>
            </>
          )}
          <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
          <span className="ntr-advisor-panel-count">{acp.label(`审阅 ${String(summary.reviewCount)} 次`, `${String(summary.reviewCount)} review(s)`)}</span>
          {summary.pendingCount > 0 && (
            <>
              <span className="ntr-advisor-panel-sep" aria-hidden="true">·</span>
              <span className="ntr-advisor-panel-pending-count">{acp.label(`待确认 ${String(summary.pendingCount)}`, `${String(summary.pendingCount)} pending`)}</span>
            </>
          )}
        </span>
        <span className="ntr-advisor-panel-chevron" aria-hidden="true" />
      </button>
      <span className="ntr-advisor-sr" role="status" aria-live="polite" aria-atomic="true">
        {`${acp.label('顾问状态', 'Advisor status')}：${summary.statusText}`}
        {summary.pendingCount > 0 ? `，${acp.label(`待确认 ${String(summary.pendingCount)} 条`, `${String(summary.pendingCount)} pending`)}` : ''}
      </span>
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="ntr-nselect-menu ntr-advisor-panel-menu"
          style={popupStyle(position)}
          role="dialog"
          aria-label={acp.label('顾问审阅详情', 'Advisor review details')}
          data-dsh-adapt="off"
          tabIndex={-1}
        >
          <div className="ntr-advisor-panel-head">
            <span className="ntr-advisor-panel-title">{acp.label('顾问审阅', 'Advisor review')}</span>
            <span className={`ntr-advisor-panel-badge is-${summary.status}`}>{summary.statusText}</span>
            <span className="ntr-advisor-panel-sub">
              {mode === 'tool'
                ? acp.label('按需模式', 'On-demand mode')
                : acp.label('自动审查模式', 'Automatic review mode')}
              {state.ntr === true ? acp.label(' · 工具节奏', ' · tool cadence') : acp.label(' · 步节奏', ' · step cadence')}
            </span>
          </div>

          {review !== undefined && (
            <section className="ntr-advisor-review-active" aria-label={acp.label('当前审阅', 'Current review')}>
              <div className="ntr-advisor-section-title">
                {acp.label('正在审阅', 'Reviewing')}
                <span className="ntr-advisor-review-elapsed">
                  {' '}· {formatTime(review.startedAt)} {acp.label('开始', 'started')}
                </span>
              </div>
              <div className="ntr-advisor-meta">
                <span>{acp.label('阶段', 'Phase')}：{advisorPhaseLabel(acp.label, review.phase)}</span>
                <span>{acp.label('触发', 'Trigger')}：{advisorTriggerLabel(acp.label, review.trigger)}</span>
                {advisorTurnText(acp.label, review.turn) !== undefined && <span>{advisorTurnText(acp.label, review.turn)}</span>}
                <span>{acp.label('位置', 'Position')}：{advisorPositionText(acp.label, review)}</span>
                {reviewingLog !== undefined && (
                  <span>{acp.label('模型', 'Model')}：{advisorModelText(acp.label, reviewingLog)}</span>
                )}
              </div>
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
            </section>
          )}

          {pending.length > 0 && (
            <section className="ntr-advisor-pending-list" aria-label={acp.label('待确认建议', 'Pending suggestions')}>
              {pending.map(item => {
                const failure = settleErrors.get(item.reviewId)
                return (
                  <div key={`pending-${item.id}`} className="ntr-advisor-pending" data-review-id={item.reviewId}>
                    <div className="ntr-advisor-section-title">
                      {acp.label('待确认建议', 'Suggestion awaiting confirmation')}
                      <span className="ntr-advisor-review-elapsed"> · {formatTime(item.at)}</span>
                    </div>
                    <div className="ntr-advisor-meta">
                      {advisorTurnText(acp.label, item.turn) !== undefined && (
                        <span>{advisorTurnText(acp.label, item.turn)}</span>
                      )}
                      <span>{advisorPositionText(acp.label, item)}</span>
                      <span>{acp.label('模型', 'Model')}：{advisorModelText(acp.label, item)}</span>
                    </div>
                    <div className="ntr-advisor-advice">{item.advice}</div>
                    <div className="ntr-advisor-pending-actions">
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
                    </div>
                    {state.sessionId === undefined && (
                      <div className="ntr-advisor-pop-hint">
                        {acp.label('当前宿主未提供会话身份，无法提交确认。', 'This host answer carries no session identity, so confirmation is unavailable.')}
                      </div>
                    )}
                    {failure !== undefined && (
                      <div className="ntr-advisor-error" role="alert">{failure}</div>
                    )}
                  </div>
                )
              })}
            </section>
          )}

          <section className="ntr-advisor-history" aria-label={acp.label('审阅记录', 'Review history')}>
            <div className="ntr-advisor-section-title">
              {acp.label('审阅记录', 'Review history')}
              <span className="ntr-advisor-review-elapsed"> · {acp.label(`共 ${String(activity.length)} 条`, `${String(activity.length)} total`)}</span>
            </div>
            {activity.length === 0 ? (
              <div className="ntr-advisor-empty">{acp.label('尚无审阅记录。', 'No reviews yet.')}</div>
            ) : (
              <ol className="ntr-advisor-activity-list">
                {activity.map(item => {
                  const failure = item.failureReason ?? item.detail
                  return (
                    <li
                      key={item.id}
                      className="ntr-advisor-activity"
                      data-outcome={item.outcome}
                      data-delivery={item.delivery}
                    >
                      <div className="ntr-advisor-activity-head">
                        <span className={`ntr-advisor-activity-outcome is-${item.outcome}`}>
                          {advisorOutcomeLabel(acp.label, item.outcome)}
                        </span>
                        <time dateTime={new Date(item.at).toISOString()}>{formatTime(item.at)}</time>
                        <span className="ntr-advisor-duration">
                          {acp.label('耗时', 'Duration')} {String(item.durationMs)}ms
                        </span>
                      </div>
                      <div className="ntr-advisor-meta">
                        {advisorTurnText(acp.label, item.turn) !== undefined && (
                          <span>{advisorTurnText(acp.label, item.turn)}</span>
                        )}
                        <span>{advisorPositionText(acp.label, item)}</span>
                        <span>{advisorPhaseLabel(acp.label, item.phase)}</span>
                        <span>{advisorTriggerLabel(acp.label, item.trigger)}</span>
                      </div>
                      <div className="ntr-advisor-meta">
                        <span>{acp.label('模型', 'Model')}：{advisorModelText(acp.label, item)}</span>
                        {item.effort !== undefined && (
                          <span>{acp.label('思考', 'Effort')}：{item.effort}</span>
                        )}
                        <span>{acp.label('投递', 'Delivery')}：{item.outcome === 'advice' ? advisorDeliveryLabel(acp.label, item.delivery) : acp.label('未介入', 'No intervention')}</span>
                      </div>
                      {item.input !== undefined && (
                        <div className="ntr-advisor-meta">
                          <span>{acp.label(`输入：保留 ${String(item.input.included)} 条，省略 ${String(item.input.omitted)} 条`, `Input: ${String(item.input.included)} kept, ${String(item.input.omitted)} omitted`)}</span>
                          <span>{acp.label(`图片：${String(item.input.imagesIncluded)} 张已传入，${String(item.input.imagesOmitted)} 张省略`, `Images: ${String(item.input.imagesIncluded)} included, ${String(item.input.imagesOmitted)} omitted`)}</span>
                          <span>{item.input.diffIncluded ? acp.label('含工作区 diff', 'Workspace diff included') : acp.label('不含工作区 diff', 'No workspace diff')}</span>
                        </div>
                      )}
                      {item.advice !== undefined && item.advice !== '' && (
                        <div className="ntr-advisor-advice">{item.advice}</div>
                      )}
                      {failure !== undefined && failure !== '' && (
                        <div className="ntr-advisor-error">{failure}</div>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </section>
        </div>,
        document.body,
      )}
    </div>
  )
}
