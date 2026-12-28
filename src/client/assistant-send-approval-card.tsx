/**
 * Inline confirmation card for `assistant_send_to_session` when the personal
 * assistant tries to message an existing session it did not originally
 * dispatch (and that the user has not permanently approved).
 */
import { useState } from 'react'
import type { AssistantSendApprovalDecision, AssistantSendApprovalView } from '../protocol/assistant-send.ts'
import type { AcpStore } from './store.ts'

export interface AssistantSendApprovalCardProps {
  acp: AcpStore
  approval: AssistantSendApprovalView
  now: number
  onOpenSession: (sessionId: string) => void
}

function remainingLabel(acp: AcpStore, deadlineAt: number, now: number): string | undefined {
  const sec = Math.max(0, Math.ceil((deadlineAt - now) / 1000))
  if (sec <= 0) return acp.label('即将超时', 'Expiring')
  if (sec < 60) return acp.label(`${String(sec)} 秒`, `${String(sec)}s`)
  const min = Math.ceil(sec / 60)
  return acp.label(`${String(min)} 分钟`, `${String(min)}m`)
}

export function AssistantSendApprovalCard({
  acp,
  approval,
  now,
  onOpenSession,
}: AssistantSendApprovalCardProps) {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()

  const displayTitle =
    approval.source === 'native' && approval.sessionTitle === approval.sessionId
      ? acp.label('未命名会话', 'Untitled chat')
      : approval.sessionTitle
  const remaining = remainingLabel(acp, approval.deadlineAt, now)

  const handleDecide = async (decision: AssistantSendApprovalDecision): Promise<void> => {
    if (submitting) return
    setSubmitting(true)
    setError(undefined)
    const res = await acp.assistant.decideSendApproval(approval.approvalId, decision)
    if (!res.ok) {
      setError(res.message)
      setSubmitting(false)
    }
  }

  return (
    <div className="ntr-asst-inline-ask" role="region" aria-label={acp.label('外部会话发信审批', 'External session send approval')}>
      <div className="ntr-asst-row-top">
        <span className="ntr-asst-relay-label" title={displayTitle}>
          {acp.label(
            `助理请求向已有会话「${displayTitle}」发送消息`,
            `Assistant asks to message “${displayTitle}”`,
          )}
        </span>
        <button type="button" className="ntr-asst-receipt-link" onClick={() => onOpenSession(approval.sessionId)}>
          {acp.label('跳转原会话', 'Open chat')}
        </button>
      </div>

      <div className="ntr-asst-row-meta">
        <span className="ntr-asst-pill">
          {approval.source === 'native' ? acp.label('原生', 'Native') : 'ACP'}
        </span>
        {approval.workspaceTitle !== undefined && (
          <span className="ntr-asst-pill">{approval.workspaceTitle}</span>
        )}
        <span className="ntr-asst-pill">
          {approval.mode === 'steer' ? acp.label('插话', 'Steer') : acp.label('排队', 'Queue')}
        </span>
        {remaining !== undefined && <span>{remaining}</span>}
      </div>

      <div
        style={{
          maxHeight: 120,
          overflowY: 'auto',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
          lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
          padding: '6px 8px',
          borderRadius: 8,
          border: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.1))',
          background: 'var(--dsw-alias-bg-base, #fff)',
          color: 'var(--dsw-alias-label-primary, #1f2329)',
        }}
      >
        {approval.messagePreview}
      </div>

      {approval.truncated === true && (
        <div className="ntr-asst-detail">
          {acp.label('内容较长，仅展示前段预览', 'Message is long; showing preview only')}
        </div>
      )}

      {error !== undefined && (
        <div className="ntr-asst-detail" role="alert" style={{ color: 'var(--dsw-alias-state-error-primary, #cf222e)' }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="ntr-asst-btn"
          disabled={submitting}
          style={{
            borderColor: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #3f66e6) 45%, transparent)',
            color: 'var(--dsw-alias-state-business-primary, #3f66e6)',
            fontWeight: 500,
          }}
          onClick={() => { void handleDecide('allow_always') }}
        >
          {acp.label('允许并记住', 'Allow & remember')}
        </button>
        <button
          type="button"
          className="ntr-asst-btn"
          disabled={submitting}
          onClick={() => { void handleDecide('allow_once') }}
        >
          {acp.label('仅允许本次', 'Allow once')}
        </button>
        <button
          type="button"
          className="ntr-asst-btn is-quiet"
          disabled={submitting}
          onClick={() => { void handleDecide('reject') }}
        >
          {acp.label('拒绝', 'Deny')}
        </button>
      </div>
    </div>
  )
}
