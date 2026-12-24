/**
 * The portable-branch handoff banner (`conversation.input.dock`, order 29):
 * one calm info row above the composer telling the user that this branched
 * conversation will inject truncated prior history on its first message
 * (rather than inheriting the parent's agent session state or cache).
 *
 * The banner shows ONLY while the handoff is still pending and no ACP session
 * row or lock exists. Sending the first message fires `chat/agent-locked`
 * (hides it immediately) and `turn/end` refreshes `session/chat-list` (which
 * clears `pendingHandoff` once a non-rolled-back turn commits). If that first
 * turn produces nothing and rolls back (`chat/agent-unlocked`), the store
 * clears `chatLockedAgent` and `chatSessions` while keeping `pendingHandoff` —
 * so the banner reappears on its own with no extra SSE event.
 */

import { useEffect } from 'react'
import type { ForkHandoffReason } from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import type { AcpStore, UiState } from './store.ts'

export interface HandoffBannerProps {
  acp: AcpStore
  sessionId: string
}

/** Pure visibility gate for the portable handoff banner. */
export function handoffBannerVisible(
  ui: Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor' | 'chatChoice' | 'chatLockedAgent'>,
  dshSessionId: string,
): boolean {
  if (ui.acpMode[dshSessionId] !== true) return false
  if (ui.chatSessionsFor !== dshSessionId) return false
  if (ui.chatChoice[dshSessionId]?.pendingHandoff === undefined) return false
  if (ui.chatLockedAgent[dshSessionId] !== undefined) return false
  return ui.chatSessions.length === 0
}

const HANDOFF_REASON_COPY: Record<ForkHandoffReason, { zh: string; en: string }> = {
  history: { zh: '从历史回复分支', en: 'From earlier turn' },
  unsupported: { zh: '非原生分叉', en: 'Portable handoff' },
  released: { zh: '源自休眠会话', en: 'From parked session' },
  fallback: { zh: '原生分叉降级', en: 'Fallback from native fork' },
}

/** Localized badge text for one handoff reason. */
export function handoffBadgeLabel(
  reason: ForkHandoffReason,
  label: (zh: string, en: string) => string,
): string {
  const pair = HANDOFF_REASON_COPY[reason] ?? HANDOFF_REASON_COPY.history
  return label(pair.zh, pair.en)
}

export function HandoffBanner({ acp, sessionId }: HandoffBannerProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const dshSessionId = String(sessionId)
  // The binding has no announcing frame on load, and the portable fork writes
  // no ACP session row yet — read `choice` once ourselves (deduped in flight).
  useEffect(() => {
    void acp.loadChatSessions(dshSessionId)
  }, [acp, dshSessionId])
  const handoff = ui.chatChoice[dshSessionId]?.pendingHandoff
  if (handoff === undefined || !handoffBannerVisible(ui, dshSessionId)) return null
  return (
    <div
      className="ntr-handoff-banner"
      role="region"
      aria-label={acp.label('分支会话 · 历史上下文交接', 'Branched session · History handoff')}
    >
      <div className="ntr-handoff-banner-head">
        <span className="ntr-handoff-banner-title">{acp.label('分支会话 · 历史上下文交接', 'Branched session · History handoff')}</span>
        <span className="ntr-acp-badge is-busy">{handoffBadgeLabel(handoff.reason, acp.label)}</span>
      </div>
      <span className="ntr-handoff-banner-body">
        {acp.label(
          '发送首条消息时将自动注入截断后的历史对话作为上下文（不继承原会话缓存与隐藏状态），发送前可切换 Agent。',
          'Your first message will include truncated prior history as context in a fresh session (original cache and hidden state are not carried over). You can switch agents before sending.',
        )}
      </span>
    </div>
  )
}
