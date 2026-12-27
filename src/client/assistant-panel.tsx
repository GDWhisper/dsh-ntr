/**
 * Personal assistant navigation icon, non-interactive trailing badge, and main
 * panel registered under `sidebar.panellist`, `sidebar.panellist.trailing`,
 * and `main` (keyed by `ASSISTANT_PANEL_ID`).
 */
import { useEffect, useRef, useState } from 'react'
import { openAcpSettingsDialog, useUi } from './acp-ui.tsx'
import { AssistantInbox } from './assistant-inbox.tsx'
import { ensureAssistantStyle } from './assistant-style.ts'
import { NtrBrandMark } from './panel/brand-mark.tsx'
import type { AcpStore } from './store.ts'
import { ASSISTANT_PANEL_ID, type AssistantBadgeSummary, type AssistantBindingView } from '../protocol/assistant.ts'

export { ASSISTANT_PANEL_ID }

/** Minimal monochrome geometric icon matching peer sidebar navigation glyphs. */
export function AssistantNavIcon({ size = 16 }: { size: number; active: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 2.2 13 5v6l-5 2.8L3 11V5l5-2.8Z" />
      <path d="M5.75 7.5 8 8.8l2.25-1.3" />
      <path d="M8 8.8v2.6" />
    </svg>
  )
}

function badgeToneClass(tone: AssistantBadgeSummary['tone']): string {
  if (tone === 'attention') return 'is-attention'
  if (tone === 'failed') return 'is-failed'
  if (tone === 'finished') return 'is-finished'
  if (tone === 'running') return 'is-running'
  return ''
}

/**
 * Rendered INSIDE the host sidebar row's `<button>`.
 * Strictly non-interactive (`span` only, decorative parts `aria-hidden`).
 */
export function AssistantNavTrailing({ acp, wide }: { acp: AcpStore; wide: boolean; active: boolean }) {
  ensureAssistantStyle()
  const ui = useUi(acp)
  const badge = ui.assistant?.badge
  if (badge === undefined || badge.tone === 'none') return null
  const toneClass = badgeToneClass(badge.tone)
  if (!wide || badge.count <= 0) {
    return <span className={`ntr-asst-nav-dot ${toneClass}`} aria-hidden="true" />
  }
  const text = badge.count > 99 ? '99+' : String(badge.count)
  return (
    <span className={`ntr-asst-nav-badge ${toneClass}`} aria-hidden="true">
      {text}
    </span>
  )
}

function bindingLabel(acp: AcpStore, binding: AssistantBindingView | undefined): string {
  if (binding === undefined) return acp.label('连接中', 'Connecting')
  switch (binding.state) {
    case 'ready': return acp.label('已就绪', 'Ready')
    case 'released': return acp.label('待唤醒', 'Hibernated')
    case 'unconfigured': return acp.label('未配置', 'Not configured')
    case 'error': return acp.label('异常', 'Error')
  }
}

function bindingToneClass(binding: AssistantBindingView | undefined): string {
  if (binding === undefined) return ''
  if (binding.state === 'error') return 'is-error'
  if (binding.state === 'unconfigured') return 'is-attention'
  if (binding.state === 'ready') return 'is-ok'
  return ''
}

export interface AssistantPanelProps {
  acp: AcpStore
  onOpenSession: (sessionId: string) => void
}

let assistantPanelMounts = 0
const assistantPanelListeners = new Set<() => void>()

export function isAssistantPanelActive(): boolean {
  return assistantPanelMounts > 0
}

export function subscribeAssistantPanelActive(listener: () => void): () => void {
  assistantPanelListeners.add(listener)
  return () => { assistantPanelListeners.delete(listener) }
}

function emitAssistantPanelActive(): void {
  for (const listener of [...assistantPanelListeners]) listener()
}

export function AssistantPanel({ acp, onOpenSession }: AssistantPanelProps) {
  ensureAssistantStyle()
  const ui = useUi(acp)
  const snapshot = ui.assistant
  const binding = snapshot?.binding
  const messages = snapshot?.messages ?? []
  const [draft, setDraft] = useState('')
  const [submitError, setSubmitError] = useState<string>()
  const bottomRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    assistantPanelMounts++
    emitAssistantPanelActive()
    return () => {
      assistantPanelMounts = Math.max(0, assistantPanelMounts - 1)
      emitAssistantPanelActive()
    }
  }, [])

  useEffect(() => {
    void acp.assistant.refresh()
  }, [acp])

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messages.length])

  const streaming = messages.some(msg => msg.status === 'streaming')
  const busy = ui.assistantBusy === true || streaming
  const unavailable = binding?.state === 'unconfigured' || binding?.state === 'error'
  const bannerMessage = binding?.state === 'unconfigured'
    ? acp.label('尚未配置可用的 ACP 智能体，但会话聚合与审批收件箱仍可正常使用', 'No ACP agent is configured yet; session aggregation and approvals remain available')
    : binding?.state === 'error'
      ? (binding.message ?? acp.label('助理会话暂不可用，请检查设置', 'Assistant session is unavailable; check settings'))
      : ui.assistantError

  const handleSend = async (): Promise<void> => {
    const trimmed = draft.trim()
    if (trimmed === '' || busy) return
    setSubmitError(undefined)
    const result = await acp.assistant.sendPrompt(trimmed)
    if (result.ok) setDraft('')
    else setSubmitError(result.message)
  }

  return (
    <div className="ntr-asst-root" aria-label={acp.label('个人助理', 'Personal assistant')}>
      <header className="ntr-asst-header">
        <div className="ntr-asst-heading">
          <NtrBrandMark />
          <h2 className="ntr-asst-title">{acp.label('个人助理', 'Personal assistant')}</h2>
          <span className={`ntr-asst-pill ${bindingToneClass(binding)}`}>
            {bindingLabel(acp, binding)}
          </span>
          {binding?.agentId !== undefined && (
            <span className="ntr-asst-pill">{binding.agentId}</span>
          )}
        </div>
        <div className="ntr-asst-header-actions">
          <button
            type="button"
            className="ntr-asst-btn"
            onClick={() => { void acp.assistant.refresh() }}
          >
            {acp.label('刷新', 'Refresh')}
          </button>
          <button
            type="button"
            className="ntr-asst-btn"
            onClick={() => openAcpSettingsDialog('assistant')}
          >
            {acp.label('助理设置', 'Assistant settings')}
          </button>
        </div>
      </header>

      {bannerMessage !== undefined && (
        <div className={`ntr-asst-banner${binding?.state === 'error' || ui.assistantError !== undefined ? ' is-error' : ''}`} role="status">
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{bannerMessage}</span>
          {unavailable && (
            <button type="button" className="ntr-asst-btn" onClick={() => openAcpSettingsDialog('assistant')}>
              {acp.label('前往设置', 'Open settings')}
            </button>
          )}
        </div>
      )}

      <div className="ntr-asst-grid">
        <div className="ntr-asst-pane">
          <AssistantInbox
            acp={acp}
            ui={ui}
            snapshot={snapshot}
            onOpenSession={onOpenSession}
          />
        </div>

        <aside className="ntr-asst-chat" aria-label={acp.label('助理对话', 'Assistant conversation')}>
          <div className="ntr-asst-chat-head">
            <span className="ntr-asst-section-title">{acp.label('助理对话', 'Assistant chat')}</span>
            <button
              type="button"
              className="ntr-asst-btn is-quiet"
              disabled={busy || messages.length === 0}
              onClick={() => { void acp.assistant.reset() }}
            >
              {acp.label('重置对话', 'Reset chat')}
            </button>
          </div>

          <div className="ntr-asst-messages">
            {messages.length === 0 ? (
              <div className="ntr-asst-empty">
                {acp.label('在这里直接向个人助理发消息（运行在独立隐藏会话中，不混入普通侧栏）', 'Send a message to the assistant (runs in an isolated hidden session)')}
              </div>
            ) : (
              messages.map(msg => (
                <div
                  key={msg.id}
                  className={`ntr-asst-msg ${msg.role === 'user' ? 'is-user' : 'is-assistant'}${msg.status === 'error' ? ' is-error' : ''}`}
                >
                  {msg.text !== ''
                    ? msg.text
                    : msg.status === 'streaming'
                      ? acp.label('正在思考…', 'Thinking…')
                      : msg.status === 'cancelled'
                        ? acp.label('已取消', 'Cancelled')
                        : ''}
                </div>
              ))
            )}
            <div ref={bottomRef} />
          </div>

          <div className="ntr-asst-composer">
            {submitError !== undefined && (
              <div className="ntr-asst-detail" style={{ color: 'var(--dsw-alias-state-error-primary, #c93b37)' }} role="alert">
                {submitError}
              </div>
            )}
            <textarea
              className="ntr-asst-input"
              value={draft}
              placeholder={acp.label('输入指令或提问，Enter 发送，Shift+Enter 换行', 'Ask the assistant (Enter to send, Shift+Enter for newline)')}
              disabled={busy}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void handleSend()
                }
              }}
            />
            <div className="ntr-asst-composer-bar">
              <span className="ntr-asst-detail">
                {binding?.cwd !== undefined ? binding.cwd : acp.label('独立隐藏工作区', 'Isolated assistant workspace')}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                {busy && (
                  <button type="button" className="ntr-asst-btn" onClick={() => { void acp.assistant.cancel() }}>
                    {acp.label('停止', 'Stop')}
                  </button>
                )}
                <button
                  type="button"
                  className="ntr-asst-btn is-primary"
                  disabled={busy || draft.trim() === ''}
                  onClick={() => { void handleSend() }}
                >
                  {acp.label('发送', 'Send')}
                </button>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
