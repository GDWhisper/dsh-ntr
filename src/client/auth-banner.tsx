/**
 * The conversation's unauthenticated card: one row above the composer
 * (`conversation.input.dock`) shown after an auth-classified refusal, carrying
 * the agent's OWN words plus the shared {@link LoginPanel} — the same panel
 * the settings row uses, so the fix is one click away from the failure.
 *
 * The gate is the pure {@link authRefusalOf} (same seam as the quota banner):
 * an explicit `acpMode === false` outranks a lingering row, the rows must be
 * loaded for THIS conversation, and the refusal lives on the host's
 * `SessionView`, which carries no DSH session id — the live
 * `ChatSessionView` row is the only bridge.
 *
 * There is deliberately NO auto-resend: the failed message stays where the
 * user wrote it, and re-sending after a successful login is the user's own
 * gesture. The card disappears with the refusal record (the next prompt that
 * is not refused clears it host-side).
 */

import { useEffect } from 'react'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { LoginPanel, authRefusalOf } from './login-panel.tsx'
import type { AcpStore } from './store.ts'

export interface AuthBannerProps {
  /** Injected face: the store plus the chat session id this banner belongs to. */
  acp: AcpStore
  sessionId: string
}

export function AuthBanner({ acp, sessionId }: AuthBannerProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const dshSessionId = String(sessionId)
  // Same self-read as the quota banner: this entry must not depend on another
  // composer entry being mounted to learn the conversation's rows.
  useEffect(() => {
    void acp.loadChatSessions(dshSessionId)
  }, [acp, dshSessionId])
  const refusal = authRefusalOf(ui, dshSessionId)
  if (refusal === undefined) return null
  const title = acp.label('agent 未登录', 'Agent not signed in')
  return (
    <div className="ntr-auth-banner" role="region" aria-label={title}>
      <div className="ntr-auth-banner-row">
        <div className="ntr-auth-banner-text">
          <span className="ntr-auth-banner-title">{title}</span>
        </div>
      </div>
      <LoginPanel acp={acp} agentId={refusal.agentId} variant="card" refusalMessage={refusal.message} />
    </div>
  )
}
