/**
 * Individual message row rendering for `AssistantChat`:
 * - User bubble (`AssistantUserBubble`) with attachment chips, subtle copy
 *   action, and relative timestamp.
 * - Distinct notice card when a message carries `kind === 'notice'`.
 * - Assistant row with avatar, `AssistantMarkdown`, streaming activity shimmer,
 *   cancelled/empty markers, copy action, retry button, and relative timestamp.
 */
import { memo, useEffect, useRef, useState } from 'react'
import { formatAttachmentBytes } from './assistant-attachment-utils.ts'
import { AssistantLogo } from './assistant-logo.tsx'
import {
  AssistantIcon,
  AssistantMarkdown,
  AssistantTextShimmer,
  AssistantTooltip,
  AssistantUserBubble,
  formatAssistantRelativeTime,
  type AssistantMarkdownLabels,
} from './assistant-primitives.tsx'
import { copyTextToClipboard } from './clipboard.ts'
import type { AcpStore } from './store.ts'
import type { AssistantChatMessage, AssistantLogoStyle } from '../protocol/assistant.ts'

function ImageIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
      <circle cx="5.5" cy="6" r="1.1" />
      <path d="M2.5 11.5 6 8l2.5 2.5 2-2 3 3" />
    </svg>
  )
}

function FileIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z" />
      <path d="M9.5 2v3.5H13" />
    </svg>
  )
}

function CopyIcon({ copied }: { copied: boolean }) {
  if (copied) {
    return (
      <AssistantIcon
        name="IconCheckOutlineRegular"
        size={12}
        fallback={(
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
          </svg>
        )}
      />
    )
  }
  return (
    <AssistantIcon
      name="IconCopyOutlineRegular"
      size={12}
      fallback={(
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
          <path d="M3 10.5V4a1.5 1.5 0 0 1 1.5-1.5H11" />
        </svg>
      )}
    />
  )
}

function RetryIcon() {
  return (
    <AssistantIcon
      name="IconRefreshOutlineRegular"
      size={12}
      fallback={(
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.2 8a4.8 4.8 0 1 1 1.4 3.4" />
          <path d="M3.2 4.5v3.5h3.5" />
        </svg>
      )}
    />
  )
}

function NoticeIcon() {
  return (
    <AssistantIcon
      name="IconInfoOutlineRegular"
      size={14}
      fallback={(
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <path d="M8 7.5v3.5M8 5h.01" />
        </svg>
      )}
    />
  )
}

function formatAssistantActivity(
  acp: AcpStore,
  activity: AssistantChatMessage['activity'],
  activityLabel?: string,
): string {
  switch (activity) {
    case 'waking':
      return acp.label('正在唤醒助理…', 'Waking up assistant…')
    case 'tool':
      return activityLabel !== undefined && activityLabel !== ''
        ? acp.label(`正在调用 ${activityLabel}…`, `Calling ${activityLabel}…`)
        : acp.label('正在调用工具…', 'Calling tool…')
    case 'thinking':
    default:
      return acp.label('正在思考…', 'Thinking…')
  }
}

function CopyMessageButton({ acp, text }: { acp: AcpStore; text: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
    }
  }, [])

  const onCopy = (): void => {
    void copyTextToClipboard(text).then(outcome => {
      if (!mountedRef.current) return
      setStatus(outcome === 'copied' ? 'copied' : 'failed')
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        if (!mountedRef.current) return
        setStatus('idle')
        timerRef.current = undefined
      }, 1500)
    })
  }

  const label = status === 'copied'
    ? acp.label('已复制', 'Copied')
    : status === 'failed'
      ? acp.label('复制失败', 'Copy failed')
      : acp.label('复制消息', 'Copy message')
  return (
    <AssistantTooltip label={label} side="top">
      <button
        type="button"
        className="ntr-asst-msg-action"
        aria-label={label}
        onClick={onCopy}
      >
        <CopyIcon copied={status === 'copied'} />
      </button>
    </AssistantTooltip>
  )
}

export interface AssistantMessageItemProps {
  acp: AcpStore
  msg: AssistantChatMessage
  compact: boolean
  logoStyle: AssistantLogoStyle
  markdownLabels: AssistantMarkdownLabels
  actionDisabled: boolean
  retryPrompt?: string
  onRetry?: (prompt: string) => void
}

function isNoticeMessage(msg: AssistantChatMessage): boolean {
  return (msg as { kind?: string }).kind === 'notice'
}

export const AssistantMessageItem = memo(function AssistantMessageItem({
  acp,
  msg,
  compact,
  logoStyle,
  markdownLabels,
  actionDisabled,
  retryPrompt,
  onRetry,
}: AssistantMessageItemProps) {
  const relTime = formatAssistantRelativeTime(msg.createdAt, acp.label)
  const exactTime = Number.isFinite(msg.createdAt) && msg.createdAt > 0
    ? new Date(msg.createdAt).toLocaleString()
    : undefined

  if (msg.role === 'user') {
    return (
      <div className="ntr-asst-msg-user-wrap">
        <AssistantUserBubble className="ntr-asst-msg-user" isError={msg.status === 'error'}>
          {msg.attachments !== undefined && msg.attachments.length > 0 && (
            <div className="ntr-asst-msg-attachments">
              {msg.attachments.map((att, idx) => (
                <span key={`${msg.id}-att-${String(idx)}`} className="ntr-asst-msg-att-chip" title={att.name}>
                  {att.kind === 'image' ? <ImageIcon /> : <FileIcon />}
                  <span className="ntr-asst-att-name">{att.name}</span>
                  <span className="ntr-asst-att-size">{formatAttachmentBytes(att.bytes)}</span>
                </span>
              ))}
            </div>
          )}
          {msg.text !== '' && <div>{msg.text}</div>}
        </AssistantUserBubble>
        {(msg.text !== '' || relTime !== '') && (
          <div className="ntr-asst-msg-meta-row is-subtle">
            {relTime !== '' && (
              <span className="ntr-asst-msg-time" title={exactTime}>{relTime}</span>
            )}
            {msg.text !== '' && <CopyMessageButton acp={acp} text={msg.text} />}
          </div>
        )}
      </div>
    )
  }

  if (isNoticeMessage(msg)) {
    return (
      <div className="ntr-asst-notice-row" role="note" aria-label={acp.label('任务进展通知', 'Task update notice')}>
        <span className="ntr-asst-notice-icon" aria-hidden="true">
          <NoticeIcon />
        </span>
        <div className="ntr-asst-msg-body-wrap">
          <AssistantMarkdown
            text={msg.text}
            streaming={false}
            compact={true}
            labels={markdownLabels}
          />
          {relTime !== '' && (
            <span className="ntr-asst-msg-time" title={exactTime}>{relTime}</span>
          )}
        </div>
      </div>
    )
  }

  const showRetry = msg.status === 'error' && retryPrompt !== undefined && retryPrompt !== '' && onRetry !== undefined
  const showActions = msg.status !== 'streaming' && (msg.text !== '' || showRetry || relTime !== '' || msg.status === 'cancelled')

  return (
    <div className="ntr-asst-msg-row">
      <span className="ntr-asst-avatar" aria-hidden="true">
        <AssistantLogo style={logoStyle} />
      </span>
      <div className="ntr-asst-msg-body-wrap">
        <div className={`ntr-asst-msg-assistant${msg.status === 'error' ? ' is-error' : ''}`}>
          {msg.text !== '' ? (
            <>
              <AssistantMarkdown
                text={msg.text}
                streaming={msg.status === 'streaming'}
                compact={compact}
                labels={markdownLabels}
              />
              {msg.status === 'streaming' && msg.activity === 'tool' && (
                <div className="ntr-asst-msg-activity" role="status">
                  <span className="ntr-asst-dot is-running" aria-hidden="true" />
                  <AssistantTextShimmer active={true}>
                    {formatAssistantActivity(acp, msg.activity, msg.activityLabel)}
                  </AssistantTextShimmer>
                </div>
              )}
            </>
          ) : msg.status === 'streaming' ? (
            <span className="ntr-asst-msg-activity is-inline" role="status">
              <span className="ntr-asst-dot is-running" aria-hidden="true" />
              <AssistantTextShimmer active={true}>
                {formatAssistantActivity(acp, msg.activity, msg.activityLabel)}
              </AssistantTextShimmer>
            </span>
          ) : msg.status === 'cancelled' ? (
            acp.label('已取消', 'Cancelled')
          ) : (
            <span className="ntr-asst-msg-empty">{acp.label('（无内容）', '(Empty response)')}</span>
          )}
        </div>

        {showActions && (
          <div className={`ntr-asst-msg-meta-row${showRetry ? '' : ' is-subtle'}`}>
            {msg.status === 'cancelled' && msg.text !== '' && (
              <span className="ntr-asst-msg-status-tag">{acp.label('已取消', 'Cancelled')}</span>
            )}
            {msg.text !== '' && <CopyMessageButton acp={acp} text={msg.text} />}
            {showRetry && (
              <button
                type="button"
                className="ntr-asst-msg-action"
                disabled={actionDisabled}
                aria-label={acp.label('重试', 'Retry')}
                onClick={() => onRetry(retryPrompt)}
              >
                <RetryIcon />
                <span>{acp.label('重试', 'Retry')}</span>
              </button>
            )}
            {relTime !== '' && (
              <span className="ntr-asst-msg-time" title={exactTime}>{relTime}</span>
            )}
          </div>
        )}
      </div>
    </div>
  )
})
