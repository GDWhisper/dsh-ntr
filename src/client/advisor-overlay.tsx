/**
 * Conversation-scoped advisor overlay (`shell.overlay`): the "advisor reviewing"
 * card and the full-chain-failure notice.
 *
 * The reviewing card belongs to the conversation actually running the advisor:
 * it shows only while that conversation is the staged main view and anchors to
 * the top-right of the conversation scrollport (the same corner as the HMR
 * delay notice). Switching away hides it; switching back shows it again while
 * the review is still active. The per-session review state is the source
 * because concurrent conversations each have their own active review (the
 * global `advisorReview` frame only names the earliest one).
 *
 * Purely transient (D3 / D4 / D13): nothing here writes a persistent message.
 * The elapsed second appears only after 15 s and the ceiling hint after 35 s so
 * short reviews never flash a timer (D13).
 */

import { useEffect, useState } from 'react'
import { advisorSessionVisible, type AcpAdvisorReviewPhase, type AcpAdvisorTrigger } from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { useConversationCorner } from './conversation-corner.ts'
import type { PanelInfoHook } from './save-guard-toast.tsx'
import type { AcpStore } from './store.ts'

export const ADVISOR_ELAPSED_VISIBLE_MS = 15_000
export const ADVISOR_CEILING_HINT_MS = 35_000
export const ADVISOR_NOTICE_VISIBLE_MS = 8_000

export interface AdvisorOverlayCopy {
  title: string
  elapsed?: string
  detail?: string
  stop?: string
}

/** Pure copy builder for the reviewing indicator (exported for tests). */
export function advisorOverlayCopy(
  elapsedMs: number,
  timeoutMs: number,
  label: (zh: string, en: string) => string,
  phase?: AcpAdvisorReviewPhase,
  trigger?: AcpAdvisorTrigger,
): AdvisorOverlayCopy {
  const title = trigger === 'tool-request' || phase === 'consult'
    ? label('顾问思考中…', 'Advisor thinking…')
    : trigger === 'tool-cadence'
    ? label('NTR 顾问后台审阅中…（主任务可继续）', 'NTR advisor reviewing in background… (main task may continue)')
    : phase === 'final'
      ? label('顾问交付前审阅中…（回复暂待）', 'Advisor delivery review… (reply on hold)')
      : trigger === 'compaction'
        ? label('上下文压缩后，顾问复审中…', 'Advisor reviewing after context compaction…')
        : label('顾问审阅中…', 'Advisor reviewing…')
  const stop = label('仅停止本次审阅', 'Stop this review only')
  if (!Number.isFinite(elapsedMs) || elapsedMs < ADVISOR_ELAPSED_VISIBLE_MS) return { title, stop }
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const elapsed = label(`${String(seconds)}s`, `${String(seconds)}s`)
  if (elapsedMs < ADVISOR_CEILING_HINT_MS) return { title, elapsed, stop }
  const limit = Math.max(1, Math.round(timeoutMs / 1000))
  return {
    title,
    elapsed,
    stop,
    detail: label(
      `已等待 ${String(seconds)}s（上限 ${String(limit)}s）。可仅停止本次审阅，不影响主任务。`,
      `Waiting ${String(seconds)}s (limit ${String(limit)}s). Stop only this review without stopping the main task.`,
    ),
  }
}

export interface AdvisorReviewOverlayProps {
  acp: AcpStore
  /** Host root standard prop: active main panel (`null` while a conversation is on screen). */
  usePanelInfo?: PanelInfoHook
}

export function AdvisorReviewOverlay({ acp, usePanelInfo }: AdvisorReviewOverlayProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const activePanelId = usePanelInfo ? usePanelInfo(info => info?.activePanelId ?? null) : null
  const viewedSessionId = activePanelId === null ? ui.stagedSession?.sessionId : undefined
  const viewedState = viewedSessionId === undefined ? undefined : ui.advisorSessions[viewedSessionId]
  const review = viewedState !== undefined && advisorSessionVisible(viewedState, ui.advisor)
    ? viewedState.review
    : undefined
  const notice = ui.advisorNotice
  const active = review !== undefined
  const startedAt = review?.startedAt
  const corner = useConversationCorner(active, viewedSessionId)
  const [now, setNow] = useState(() => Date.now())
  const reviewKey = viewedSessionId !== undefined && review !== undefined
    ? `${viewedSessionId}:${review.reviewId}`
    : undefined
  const [stoppingKeys, setStoppingKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [stopErrors, setStopErrors] = useState<Readonly<Record<string, string>>>({})
  const stopping = reviewKey !== undefined && stoppingKeys.has(reviewKey)
  const stopError = reviewKey === undefined ? undefined : stopErrors[reviewKey]

  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [active, startedAt])

  const noticeAt = notice?.at
  useEffect(() => {
    if (noticeAt === undefined) return
    const timer = setTimeout(() => { acp.advisor.dismissNotice(noticeAt) }, ADVISOR_NOTICE_VISIBLE_MS)
    return () => { clearTimeout(timer) }
  }, [noticeAt, acp])

  // The header panel and composer control usually warm this cache first; the
  // overlay reads the same per-session state, so ask once when a cold view has
  // not been loaded by either (for example when a host swaps the main view).
  useEffect(() => {
    if (viewedSessionId === undefined) return
    if (ui.advisorSessions[viewedSessionId] !== undefined) return
    void acp.advisor.loadSession(viewedSessionId)
  }, [acp, viewedSessionId, ui.advisorSessions])

  if (!active && notice === undefined) return null
  const elapsedMs = active && startedAt !== undefined ? Math.max(0, now - startedAt) : 0
  const copy = advisorOverlayCopy(elapsedMs, ui.advisor?.timeoutMs ?? 300_000, (zh, en) => acp.label(zh, en), review?.phase, review?.trigger)
  const stop = async (): Promise<void> => {
    const target = viewedSessionId
    const key = reviewKey
    if (target === undefined || key === undefined || stoppingKeys.has(key)) return
    setStoppingKeys(prev => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
    setStopErrors(prev => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
    try {
      await acp.advisor.stopReview(target)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStopErrors(prev => ({ ...prev, [key]: message }))
    } finally {
      setStoppingKeys(prev => {
        if (!prev.has(key)) return prev
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }

  return (
    <>
      {active && (
        <div
          className="ntr-advisor-corner-stack"
          style={{
            position: 'fixed',
            top: corner.top,
            right: corner.right,
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            pointerEvents: 'none',
            maxWidth: `min(340px, calc(100vw - ${String(corner.right + 20)}px))`,
            maxHeight: 'calc(100vh - 32px)',
            overflowY: 'auto',
          }}
        >
          <div
            className="ntr-save-guard-toast ntr-advisor-toast"
            role="status"
            aria-live="polite"
            aria-label={acp.label('顾问审阅状态', 'Advisor review status')}
          >
            <div className="ntr-save-guard-title">
              {copy.title}
              {copy.elapsed !== undefined && <span className="ntr-advisor-elapsed">{` ${copy.elapsed}`}</span>}
            </div>
            {copy.detail !== undefined && <div className="ntr-save-guard-body">{copy.detail}</div>}
            {viewedSessionId !== undefined && (
              <button type="button" className="dwa-btn dwa-btn-quiet ntr-advisor-stop" disabled={stopping} onClick={() => { void stop() }}>
                {stopping ? acp.label('正在停止…', 'Stopping…') : copy.stop}
              </button>
            )}
            {stopError !== undefined && <div role="alert" className="ntr-advisor-pop-error">{stopError}</div>}
          </div>
        </div>
      )}
      {notice !== undefined && (
        <div
          className="ntr-save-guard-stack"
          style={{
            position: 'fixed',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            pointerEvents: 'auto',
            maxWidth: 'min(420px, calc(100vw - 40px))',
          }}
        >
          <div
            className="ntr-save-guard-toast is-error ntr-advisor-toast"
            role="alert"
            aria-live="assertive"
            aria-label={acp.label('顾问审阅失败', 'Advisor review failed')}
          >
            <div className="ntr-save-guard-title">{acp.label('顾问审阅失败', 'Advisor review failed')}</div>
            <div className="ntr-save-guard-body">
              {acp.label('候选顾问模型都不可用，本轮未审阅。', 'No candidate advisor model was available; this turn was not reviewed.')}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
