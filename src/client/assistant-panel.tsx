/**
 * Personal assistant navigation icon, non-interactive trailing badge, and main
 * panel registered under `sidebar.panellist`, `sidebar.panellist.trailing`,
 * and `main` (keyed by `ASSISTANT_PANEL_ID`).
 *
 * Layout (Plan A, conversation-first):
 * - First glance shows only the centered single-column conversation with the
 *   assistant (no manual dispatch form, no side-by-side ops console).
 * - A quiet pill in the slim header shows live task/confirmation status and
 *   opens an on-demand read-only slide-over drawer defaulting to tasks
 *   dispatched by the assistant, with an optional toggle to all host sessions.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { openAcpSettingsDialog, useUi } from './acp-ui.tsx'
import { AssistantChat } from './assistant-chat.tsx'
import { useDrawerFocusTrap } from './assistant-chat-hooks.ts'
import {
  AssistantInbox,
  loadAssistantDrawerScope,
  saveAssistantDrawerScope,
  subscribeAssistantDrawerScope,
  summarizeAssistantActivity,
  type AssistantDrawerScope,
} from './assistant-inbox.tsx'
import { AssistantLogo, usePageHidden } from './assistant-logo.tsx'
import { AssistantIcon, AssistantResetConfirmModal, AssistantTooltip } from './assistant-primitives.tsx'
import { ensureAssistantStyle } from './assistant-style.ts'
import type { AcpStore } from './store.ts'
import {
  ASSISTANT_PANEL_ID,
  assistantDisplayName,
  assistantLogoStyle,
  resolveAssistantChannel,
  type AssistantBadgeSummary,
  type AssistantBindingView,
} from '../protocol/assistant.ts'
import { assistantErrorText } from './assistant-error-text.ts'

export { ASSISTANT_PANEL_ID }

function AssistantNavIconLive({ acp, size }: { acp: AcpStore; size: number }) {
  const ui = useUi(acp)
  return <AssistantLogo style={assistantLogoStyle(ui.assistant?.settings)} size={size} />
}

/** NTR logo for the sidebar launcher; switches live between animated and minimal styles. */
export function AssistantNavIcon({ acp, size = 16 }: { acp?: AcpStore; size: number; active: boolean }) {
  ensureAssistantStyle()
  return (
    <span
      className="ntr-asst-nav-icon"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {acp === undefined ? <AssistantLogo size={size} /> : <AssistantNavIconLive acp={acp} size={size} />}
    </span>
  )
}

function ResetIcon() {
  return (
    <AssistantIcon
      name="IconRefreshOutlineRegular"
      size={15}
      fallback={(
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.2 8a4.8 4.8 0 1 1 1.4 3.4" />
          <path d="M3.2 4.5v3.5h3.5" />
        </svg>
      )}
    />
  )
}

function SettingsIcon() {
  return (
    <AssistantIcon
      name="IconSettingsOutlineRegular"
      size={15}
      fallback={(
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )}
    />
  )
}

function CloseIcon() {
  return (
    <AssistantIcon
      name="IconCloseOutlineRegular"
      size={14}
      fallback={(
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      )}
    />
  )
}

function badgeToneClass(tone: AssistantBadgeSummary['tone']): string {
  if (tone === 'attention') return 'is-attention'
  if (tone === 'failed') return 'is-failed'
  if (tone === 'finished') return 'is-finished'
  if (tone === 'running') return 'is-running'
  return ''
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/**
 * Rendered INSIDE the host sidebar row's `<button>`.
 * Strictly non-interactive (`span` only, decorative parts `aria-hidden`).
 */
export function AssistantNavTrailing({ acp, wide }: { acp: AcpStore; wide: boolean; active: boolean }) {
  ensureAssistantStyle()
  const ui = useUi(acp)
  const pageHidden = usePageHidden()
  const badge = ui.assistant?.badge
  if (badge === undefined || badge.tone === 'none') return null
  const toneClass = badgeToneClass(badge.tone)
  if (!wide || badge.count <= 0) {
    return <span className={`ntr-asst-nav-dot ${toneClass}${pageHidden ? ' is-hidden' : ''}`} aria-hidden="true" />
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
    case 'waking': return acp.label('唤醒中', 'Waking')
    case 'released': return acp.label('待唤醒', 'Hibernated')
    case 'unconfigured': return acp.label('未配置', 'Not configured')
    case 'error': return acp.label('异常', 'Error')
  }
}

function bindingDotClass(binding: AssistantBindingView | undefined): string {
  if (binding === undefined) return ''
  if (binding.state === 'error') return 'is-failed'
  if (binding.state === 'unconfigured') return 'is-attention'
  if (binding.state === 'waking') return 'is-running'
  if (binding.state === 'ready') return 'is-finished'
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
  const drawerId = useId()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const scope = useSyncExternalStore(subscribeAssistantDrawerScope, loadAssistantDrawerScope)
  const pillRef = useRef<HTMLButtonElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const drawerRef = useRef<HTMLElement | null>(null)
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  useDrawerFocusTrap(drawerRef, drawerOpen)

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
    const el = surfaceRef.current
    if (el !== null) el.inert = drawerOpen
    if (!drawerOpen) return
    closeBtnRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isEditableTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      setDrawerOpen(false)
      pillRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [drawerOpen])

  const streaming = messages.some(msg => msg.status === 'streaming')
  const busy = ui.assistantBusy === true || streaming

  useEffect(() => {
    if (resetConfirmOpen && messages.length === 0) setResetConfirmOpen(false)
  }, [resetConfirmOpen, messages.length])
  const unavailable = binding?.state === 'unconfigured' || binding?.state === 'error'
  const channel = binding?.channel ?? resolveAssistantChannel(snapshot?.settings)
  const bannerMessage = binding?.state === 'unconfigured'
    ? acp.label(
        channel === 'acp' ? '尚未配置可用的 ACP 智能体' : '尚未选择助理使用的原生模型',
        channel === 'acp' ? 'No ACP agent is configured yet' : 'No native model is selected for the assistant',
      )
    : binding?.state === 'error'
      ? (assistantErrorText(acp.label, {
          ...(binding.code === undefined ? {} : { code: binding.code }),
          channel,
          ...(binding.message === undefined ? {} : { message: binding.message }),
        }) ?? acp.label('助理会话暂不可用，请检查设置', 'Assistant session is unavailable; check settings'))
      : ui.assistantError

  const activity = summarizeAssistantActivity(ui, snapshot)
  const pillToneClass = activity.attentionCount > 0
    ? 'is-attention'
    : activity.runningTaskCount > 0
      ? 'is-running'
      : ''
  const pillDotClass = activity.attentionCount > 0
    ? 'is-attention'
    : activity.runningTaskCount > 0
      ? 'is-running'
      : ''
  const pillLabel = activity.attentionCount > 0
    ? activity.runningTaskCount > 0
      ? acp.label(
          `${String(activity.attentionCount)} 待确认 · ${String(activity.runningTaskCount)} 进行中`,
          `${String(activity.attentionCount)} pending · ${String(activity.runningTaskCount)} running`,
        )
      : acp.label(`${String(activity.attentionCount)} 待确认`, `${String(activity.attentionCount)} pending`)
    : activity.runningTaskCount > 0
      ? acp.label(`${String(activity.runningTaskCount)} 个任务进行中`, `${String(activity.runningTaskCount)} running`)
      : acp.label('动态', 'Activity')

  const handleScopeChange = (next: AssistantDrawerScope): void => {
    saveAssistantDrawerScope(next)
  }

  const displayName = assistantDisplayName(snapshot?.settings, acp.label)
  const logoStyle = assistantLogoStyle(snapshot?.settings)
  const pageHidden = usePageHidden()
  const bindingAgentTitle = binding?.agentId === undefined
    ? undefined
    : (ui.agents.find(agent => agent.id === binding.agentId)?.title ?? binding.agentId)
  const bindingMetaParts = [
    binding?.channel === 'native' ? (binding.provider ?? acp.label('原生', 'Native')) : bindingAgentTitle,
    binding?.model,
  ].filter((part): part is string => part !== undefined && part !== '')
  const bindingMeta = bindingMetaParts.length > 0 ? bindingMetaParts.join(' · ') : undefined

  return (
    <div className={`ntr-asst-root${pageHidden ? ' is-hidden' : ''}`} aria-label={displayName}>
      <div
        ref={surfaceRef}
        className="ntr-asst-main-layer"
        aria-hidden={drawerOpen || undefined}
      >
        <header className={`ntr-asst-header${messages.length > 0 ? ' has-line' : ''}`}>
          <div className="ntr-asst-heading">
            <span className="ntr-asst-avatar" aria-hidden="true">
              <AssistantLogo style={logoStyle} />
            </span>
            <h2 className="ntr-asst-title">{displayName}</h2>
            <span className="ntr-asst-state">
              <span className={`ntr-asst-dot ${bindingDotClass(binding)}`} aria-hidden="true" />
              {bindingLabel(acp, binding)}
            </span>
            {bindingMeta !== undefined && (
              <span className="ntr-asst-header-meta" title={bindingMeta}>
                {bindingMeta}
              </span>
            )}
          </div>

          <div className="ntr-asst-header-actions">
            <button
              ref={pillRef}
              type="button"
              className={`ntr-asst-pill-btn ${pillToneClass}${drawerOpen ? ' is-open' : ''}`}
              aria-expanded={drawerOpen}
              aria-controls={drawerId}
              onClick={() => {
                setDrawerOpen(prev => {
                  const next = !prev
                  if (next) void acp.assistant.refresh()
                  return next
                })
              }}
            >
              {(activity.attentionCount > 0 || activity.runningTaskCount > 0) && (
                <span className={`ntr-asst-dot ${pillDotClass}`} aria-hidden="true" />
              )}
              <span>{pillLabel}</span>
            </button>

            <AssistantTooltip label={acp.label('重置对话', 'Reset chat')} side="bottom" disabled={busy || messages.length === 0}>
              <button
                type="button"
                className="ntr-asst-icon-btn"
                disabled={busy || messages.length === 0}
                aria-label={acp.label('重置对话', 'Reset chat')}
                onClick={() => setResetConfirmOpen(true)}
              >
                <ResetIcon />
              </button>
            </AssistantTooltip>

            <AssistantTooltip label={acp.label('助理设置', 'Assistant settings')} side="bottom">
              <button
                type="button"
                className="ntr-asst-icon-btn"
                aria-label={acp.label('助理设置', 'Assistant settings')}
                onClick={() => openAcpSettingsDialog('assistant')}
              >
                <SettingsIcon />
              </button>
            </AssistantTooltip>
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

        <AssistantChat
          acp={acp}
          ui={ui}
          snapshot={snapshot}
          showRelayAsks={!drawerOpen}
          onOpenActivity={() => {
            setDrawerOpen(true)
            void acp.assistant.refresh()
          }}
          onOpenSession={onOpenSession}
        />
      </div>

      {drawerOpen && (
        <>
          <div
            className="ntr-asst-drawer-scrim"
            aria-hidden="true"
            onClick={() => {
              setDrawerOpen(false)
              pillRef.current?.focus()
            }}
          />
          <aside
            ref={drawerRef}
            id={drawerId}
            className="ntr-asst-side-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={acp.label('动态', 'Activity')}
          >
            <div className="ntr-asst-side-drawer-head">
              <span className="ntr-asst-section-title">{acp.label('动态', 'Activity')}</span>
              <button
                ref={closeBtnRef}
                type="button"
                className="ntr-asst-icon-btn"
                aria-label={acp.label('收起动态', 'Close activity drawer')}
                onClick={() => {
                  setDrawerOpen(false)
                  pillRef.current?.focus()
                }}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="ntr-asst-side-drawer-body">
              <AssistantInbox
                acp={acp}
                ui={ui}
                snapshot={snapshot}
                scope={scope}
                onScopeChange={handleScopeChange}
                onOpenSession={sessionId => {
                  setDrawerOpen(false)
                  onOpenSession(sessionId)
                }}
              />
            </div>
          </aside>
        </>
      )}
      <AssistantResetConfirmModal
        open={resetConfirmOpen}
        title={acp.label('确认重置当前对话？', 'Reset current conversation?')}
        description={acp.label(
          '将清空当前助理对话记录，但已保存的长期记忆与后台任务记录会保留',
          'This clears the current assistant conversation. Saved long-term memory and background task receipts remain.',
        )}
        confirmLabel={acp.label('确认重置', 'Reset chat')}
        cancelLabel={acp.label('取消', 'Cancel')}
        closeLabel={acp.label('关闭', 'Close')}
        busy={busy}
        onCancel={() => setResetConfirmOpen(false)}
        onConfirm={() => {
          setResetConfirmOpen(false)
          void acp.assistant.reset()
        }}
      />
    </div>
  )
}
