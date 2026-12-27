/**
 * Shared single-column conversation surface for both the full `AssistantPanel`
 * and the compact `AssistantOverlay` quick-chat popover.
 *
 * Keeps the user talking solely to the assistant:
 * - Empty state shows a calm welcome hero + starter prompt chips (full mode).
 * - Tasks dispatched by the assistant appear as quiet read-only receipt cards.
 * - Pending approvals appear inline as relayed confirmation cards unless
 *   suppressed while the slide-over activity drawer renders them.
 */
import { useEffect, useRef, useState } from 'react'
import { AssistantRelayAsks, AssistantTaskReceipts, summarizeAssistantActivity } from './assistant-inbox.tsx'
import { AssistantLogo } from './assistant-logo.tsx'
import type { AcpStore, UiState } from './store.ts'
import { assistantLogoStyle, type AssistantSnapshot } from '../protocol/assistant.ts'

export interface AssistantChatProps {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
  compact?: boolean
  autoFocusInput?: boolean
  showRelayAsks?: boolean
  footerHint?: string
  onOpenActivity?: () => void
  activityLabel?: string
  activityTone?: 'none' | 'running' | 'attention'
  onExpandPanel?: () => void
}

function SendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 12.5v-9M4.2 7.2 8 3.5l3.8 3.7" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="3.5" y="3.5" width="9" height="9" rx="2" />
    </svg>
  )
}

export function AssistantChat({
  acp,
  ui,
  snapshot,
  onOpenSession,
  compact = false,
  autoFocusInput = false,
  showRelayAsks = true,
  footerHint,
  onOpenActivity,
  activityLabel,
  activityTone = 'none',
  onExpandPanel,
}: AssistantChatProps) {
  const messages = snapshot?.messages ?? []
  const tasks = snapshot?.tasks ?? []
  const [draft, setDraft] = useState('')
  const [submitError, setSubmitError] = useState<string>()
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const mountedRef = useRef(true)
  const wasFocusedOnSendRef = useRef(false)
  const prevBusyRef = useRef(false)

  const streaming = messages.some(msg => msg.status === 'streaming')
  const busy = ui.assistantBusy === true || streaming
  const lastMsgTextLen = messages.length > 0 ? messages[messages.length - 1].text.length : 0
  const attentionCount = summarizeAssistantActivity(ui, snapshot).attentionCount

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messages.length, lastMsgTextLen, tasks.length, attentionCount])

  useEffect(() => {
    if (!autoFocusInput) return
    const isFine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches !== false
    if (isFine) inputRef.current?.focus()
  }, [autoFocusInput])

  // Auto-grow multiline composer height up to the CSS max-height ceiling.
  useEffect(() => {
    const el = inputRef.current
    if (el === null) return
    const ceiling = compact ? 96 : 150
    el.style.height = 'auto'
    el.style.height = `${String(Math.min(ceiling, Math.max(24, el.scrollHeight)))}px`
  }, [draft, compact])

  // Restore focus to the composer on fine pointers after a turn finishes if the user sent from it.
  useEffect(() => {
    if (prevBusyRef.current && !busy && wasFocusedOnSendRef.current) {
      wasFocusedOnSendRef.current = false
      const isFine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches !== false
      if (isFine) inputRef.current?.focus()
    }
    prevBusyRef.current = busy
  }, [busy])

  const sendText = async (text: string, clearIfMatches: boolean): Promise<void> => {
    const trimmed = text.trim()
    if (trimmed === '' || busy) return
    if (clearIfMatches && document.activeElement === inputRef.current) {
      wasFocusedOnSendRef.current = true
    }
    setSubmitError(undefined)
    const result = await acp.assistant.sendPrompt(trimmed)
    if (!mountedRef.current) return
    if (result.ok) {
      if (clearIfMatches) {
        setDraft(current => (current.trim() === trimmed ? '' : current))
      }
    } else {
      setSubmitError(result.message)
    }
  }

  const starters = [
    acp.label('帮我看看现在有哪些任务在跑', 'Check what tasks are running right now'),
    acp.label('总结最近完成的会话进展', 'Summarize recent completed sessions'),
    acp.label('帮我向当前项目派发一个排查任务', 'Dispatch an investigation task to a workspace'),
  ]

  const receiptLimit = compact ? 2 : 3
  const showEmptyHero = messages.length === 0
  const logoStyle = assistantLogoStyle(snapshot?.settings)

  return (
    <div className={`ntr-asst-chat-surface${compact ? ' is-compact' : ''}`}>
      <div className="ntr-asst-chat-scroll" aria-label={acp.label('助理对话', 'Assistant conversation')}>
        <div className="ntr-asst-chat-col">
          {showEmptyHero ? (
            <div className={`ntr-asst-hero${compact ? ' is-compact' : ''}`}>
              <div className={`ntr-asst-avatar${compact ? '' : ' is-hero'}`} aria-hidden="true">
                <AssistantLogo style={logoStyle} />
              </div>
              <h2 className="ntr-asst-hero-title">
                {acp.label('有什么我可以帮你统筹的？', 'How can I help coordinate today?')}
              </h2>
              <p className="ntr-asst-hero-sub">
                {acp.label(
                  '直接告诉我你想做什么，需要改代码或查项目时我会派给对应工作区处理，有进展再告诉你',
                  'Tell me what you need — I will dispatch project work to the right workspace and report back here',
                )}
              </p>
              {!compact && (
                <div className="ntr-asst-starters">
                  {starters.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      className="ntr-asst-starter-chip"
                      disabled={busy}
                      onClick={() => { void sendText(prompt, false) }}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="ntr-asst-messages">
              {messages.map(msg => (
                msg.role === 'user' ? (
                  <div
                    key={msg.id}
                    className={`ntr-asst-msg-user${msg.status === 'error' ? ' is-error' : ''}`}
                  >
                    {msg.text}
                  </div>
                ) : (
                  <div key={msg.id} className="ntr-asst-msg-row">
                    <span className="ntr-asst-avatar" aria-hidden="true">
                      <AssistantLogo style={logoStyle} />
                    </span>
                    <div className={`ntr-asst-msg-assistant${msg.status === 'error' ? ' is-error' : ''}`}>
                      {msg.text !== ''
                        ? msg.text
                        : msg.status === 'streaming'
                          ? acp.label('正在思考…', 'Thinking…')
                          : msg.status === 'cancelled'
                            ? acp.label('已取消', 'Cancelled')
                            : ''}
                    </div>
                  </div>
                )
              ))}
            </div>
          )}

          {tasks.length > 0 && (
            <div className={showEmptyHero ? 'ntr-asst-hero-receipts' : undefined}>
              <AssistantTaskReceipts
                acp={acp}
                tasks={tasks}
                onOpenSession={onOpenSession}
                limit={receiptLimit}
              />
            </div>
          )}

          {showRelayAsks && (
            <AssistantRelayAsks
              acp={acp}
              ui={ui}
              snapshot={snapshot}
              onOpenSession={onOpenSession}
            />
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      <div className="ntr-asst-composer-wrap">
        <div className="ntr-asst-composer-col">
          {compact && (activityLabel !== undefined || onExpandPanel !== undefined) && (
            <div className="ntr-asst-orb-meta-row">
              {activityLabel !== undefined && onOpenActivity !== undefined ? (
                <button type="button" className="ntr-asst-orb-meta-btn" onClick={onOpenActivity}>
                  <span
                    className={`ntr-asst-dot${activityTone === 'attention' ? ' is-attention' : activityTone === 'running' ? ' is-running' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{activityLabel}</span>
                </button>
              ) : (
                <span />
              )}
              {onExpandPanel !== undefined && (
                <button type="button" className="ntr-asst-receipt-link" onClick={onExpandPanel}>
                  {acp.label('展开完整面板', 'Open full panel')}
                </button>
              )}
            </div>
          )}

          {submitError !== undefined && (
            <div className="ntr-asst-detail ntr-asst-error-text" role="alert">
              {submitError}
            </div>
          )}

          <div className={`ntr-asst-composer-box${compact ? ' is-compact' : ''}`}>
            <textarea
              ref={inputRef}
              className="ntr-asst-textarea"
              rows={1}
              value={draft}
              placeholder={compact
                ? acp.label('跟助理说一声…', 'Message assistant…')
                : acp.label('直接吩咐我做事，Shift+Enter 换行', 'Tell the assistant what to do (Shift+Enter for newline)')}
              disabled={busy}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void sendText(draft, true)
                }
              }}
            />
            <div className="ntr-asst-composer-foot">
              {!compact ? (
                <span className="ntr-asst-composer-hint">
                  {footerHint ?? acp.label('独立隐藏对话 · Enter 发送', 'Isolated hidden chat · Enter to send')}
                </span>
              ) : null}
              <div className="ntr-asst-composer-actions">
                {busy ? (
                  <button
                    type="button"
                    className="ntr-asst-send-btn is-stop"
                    aria-label={acp.label('停止', 'Stop')}
                    title={acp.label('停止', 'Stop')}
                    onClick={() => { void acp.assistant.cancel() }}
                  >
                    <StopIcon />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ntr-asst-send-btn"
                    disabled={draft.trim() === ''}
                    aria-label={acp.label('发送', 'Send')}
                    title={acp.label('发送', 'Send')}
                    onClick={() => { void sendText(draft, true) }}
                  >
                    <SendIcon />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
