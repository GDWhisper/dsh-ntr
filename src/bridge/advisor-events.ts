/**
 * Pure formatting helpers for advisor runtime log lines and the transient
 * reviewing overlay frame. Kept out of the service so both stay readable.
 */

import type { AcpAdvisorCallLog, AcpAdvisorReviewPhase, AcpAdvisorTrigger, AcpEvent } from '../protocol.ts'

export function formatAdvisorLogText(log: AcpAdvisorCallLog): string {
  const model = log.model === undefined ? '' : (log.provider === undefined ? log.model : `${log.provider}/${log.model}`)
  const detail = log.detail === undefined ? '' : ` — ${log.detail}`
  const tokenParts: string[] = []
  if (log.inputTokens !== undefined || log.outputTokens !== undefined) {
    tokenParts.push(`${String(log.inputTokens ?? '?')}→${String(log.outputTokens ?? '?')} tokens`)
  }
  if (log.cacheReadTokens !== undefined) tokenParts.push(`cache read ${String(log.cacheReadTokens)}`)
  if (log.cacheWriteTokens !== undefined) tokenParts.push(`cache write ${String(log.cacheWriteTokens)}`)
  const tokenPart = tokenParts.length === 0 ? '' : ` (${tokenParts.join(', ')})`
  return `advisor: ${log.outcome}${detail}${model === '' ? '' : ` [${model}]`}${tokenPart} (${String(log.durationMs)}ms)`
}

export function isAdvisorErrorLog(log: AcpAdvisorCallLog): boolean {
  return log.outcome === 'timed_out'
    || log.outcome === 'provider_error'
    || log.outcome === 'model_unavailable'
    || log.outcome === 'protocol_error'
    || log.deliveryStatus === 'failed'
}

export function advisorNoticeEvent(log: AcpAdvisorCallLog, quiet: boolean): Extract<AcpEvent, { type: 'agent/notice' }> {
  return {
    type: 'agent/notice',
    agentId: 'advisor',
    level: isAdvisorErrorLog(log) ? 'error' : 'info',
    text: formatAdvisorLogText(log),
    ...(quiet ? { quiet: true } : {}),
    advisor: log,
  }
}

export function advisorSessionUpdatedEvent(
  dshSessionId: string,
): Extract<AcpEvent, { type: 'advisor/session-updated' }> {
  return { type: 'advisor/session-updated', dshSessionId }
}

export function advisorReviewingActiveEvent(
  entry: { reviewId: string | number; startedAt: number; phase: AcpAdvisorReviewPhase; trigger: AcpAdvisorTrigger; sessionId?: string } | undefined,
  now: number,
): Extract<AcpEvent, { type: 'advisor/reviewing' }> {
  return {
    type: 'advisor/reviewing',
    active: true,
    startedAt: entry === undefined ? now : entry.startedAt,
    ...(entry === undefined ? {} : {
      reviewId: String(entry.reviewId),
      phase: entry.phase,
      trigger: entry.trigger,
      ...(entry.sessionId === undefined ? {} : { dshSessionId: entry.sessionId }),
    }),
  }
}
