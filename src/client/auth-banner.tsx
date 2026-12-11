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
 * The card has two faces. Before a login it is the failure card: the agent's
 * own sentence in the banner, the panel below it. Once the host has OBSERVED
 * this agent as authenticated (`authStates`) while the refusal record is
 * still on screen — the login worked, the refused message did not — it
 * becomes the green 已登录 card. It never resends anything: the failed
 * message stays where the user wrote it, and re-sending after a successful
 * login is the user's own gesture. The card disappears with the refusal
 * record (the next prompt that is not refused clears it host-side).
 */

import { useEffect, useState } from 'react'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { LoginPanel, authRefusalOf } from './login-panel.tsx'
import { ensureStyle } from './panel/styles.ts'
import type { AcpStore } from './store.ts'

export interface AuthBannerProps {
  /** Injected face: the store plus the chat session id this banner belongs to. */
  acp: AcpStore
  sessionId: string
}

export function AuthBanner({ acp, sessionId }: AuthBannerProps) {
  ensureAcpStyle()
  ensureStyle()
  const ui = useUi(acp)
  const dshSessionId = String(sessionId)
  // Same self-read as the quota banner: this entry must not depend on another
  // composer entry being mounted to learn the conversation's rows.
  useEffect(() => {
    void acp.loadChatSessions(dshSessionId)
  }, [acp, dshSessionId])
  const refusal = authRefusalOf(ui, dshSessionId)
  if (refusal === undefined) return null

  if (ui.authStates[refusal.agentId] === 'authenticated') {
    const title = acp.label('已登录', 'Logged in')
    return (
      <div className="ntr-auth-banner is-authenticated" role="region" aria-label={title}>
        <div className="ntr-auth-banner-row">
          <div className="ntr-auth-banner-text">
            <span className="ntr-auth-banner-title">{title}</span>
          </div>
        </div>
        <div className="ntr-auth-banner-body">
          {acp.label('上一条消息没有发出，重新发送即可。', 'Your last message was not sent — send it again.')}
        </div>
      </div>
    )
  }

  // Keyed by the refusal it shows: this entry is registered unconditionally
  // and gates itself, so a later refusal (another agent, or this one refusing
  // again after the record was cleared) must start CLOSED rather than inherit
  // an expanded panel — and the stale method list behind it — from a card the
  // user never opened.
  return <RefusalCard key={`${refusal.agentId}\u0000${refusal.message}`} acp={acp} agentId={refusal.agentId} message={refusal.message} />
}

/** The failure face, owning the open state its own title row's 收起 reads. */
function RefusalCard({ acp, agentId, message }: { acp: AcpStore; agentId: string; message: string }) {
  const [open, setOpen] = useState(false)
  const title = acp.label('agent 未登录', 'Agent not signed in')
  return (
    <div className="ntr-auth-banner" role="region" aria-label={title}>
      <div className="ntr-auth-banner-row">
        <div className="ntr-auth-banner-text">
          <span className="ntr-auth-banner-title">{title}</span>
        </div>
        {open && (
          <button type="button" className="dwa-btn dwa-btn-quiet" aria-expanded={true} onClick={() => setOpen(false)}>
            {acp.label('收起', 'Collapse')}
          </button>
        )}
      </div>
      {/* The agent's own words, verbatim: they carry the device code / URL the
          user needs, so they stay in the banner and never move into the panel. */}
      <div className="ntr-auth-banner-body">{message}</div>
      <LoginPanel acp={acp} agentId={agentId} variant="card" open={open} onOpenChange={setOpen} />
    </div>
  )
}
