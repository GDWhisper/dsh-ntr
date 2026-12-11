/**
 * The observed login state, as the badge at the end of an agent row's info
 * line (`AgentRow`).
 *
 * It states only what the host OBSERVED (`authStates`): 已登录 once a login
 * completed, a prompt answered, or the agent's own probe said so; 未登录
 * after an auth refusal or an agent-kind login refusal, or after a terminal
 * login failure the probe confirms is signed out (a probe that cannot answer
 * keeps a prior 已登录) — and nothing at all without evidence either way,
 * because the protocol has no login-state query and a guessed state is worse
 * than none.
 *
 * 已登录 additionally becomes the LOGOUT control when the host advertises a
 * verified path for this agent (`AgentView.logout`): at rest it reads
 * 已登录, on hover/focus the same cell reads 退出登录 (two stacked labels, so
 * the info line never shifts), and a click opens a confirm popover — the
 * action logs the agent out, it is never a single stray click. Without a
 * verified path it stays a plain badge: no control that could only fail.
 *
 * The `·` separator is rendered together with the badge on purpose: it
 * exists only for the badge, and a separator left behind by a badge that
 * rendered nothing would read as a missing fact.
 */

import { useEffect, useRef, useState } from 'react'

import type { AgentLogoutView } from '../../protocol.ts'
import { formatLoginDate } from '../login-panel.tsx'
import type { AcpStore } from '../store.ts'

export interface LoginStateBadgeProps {
  acp: AcpStore
  /** The agent this badge belongs to (the logout RPC's subject). */
  agentId: string
  authState: 'authenticated' | 'unauthenticated' | undefined
  /** The persisted last-login fact; only the badge's tooltip uses it. */
  lastAuthAt?: number
  /** The host's VERIFIED logout entry for this agent; absent = no control. */
  logout?: AgentLogoutView
}

export function LoginStateBadge({ acp, agentId, authState, lastAuthAt, logout }: LoginStateBadgeProps) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const wrap = useRef<HTMLSpanElement | null>(null)
  const close = (): void => { setOpen(false); setError(undefined) }
  // The popover closes on an outside click or Escape like every other menu in
  // the panel — but NEVER while the logout is in flight: the failure sentence
  // belongs to this popover, and a popover closed mid-run would swallow it.
  useEffect(() => {
    if (!open || busy) return
    const onPointer = (event: MouseEvent): void => {
      if (wrap.current?.contains(event.target as Node) === true) return
      close()
    }
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') close() }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `close` only calls stable setters.
  }, [open, busy])
  if (authState === undefined) return null
  const separator = <span className="dwa-agent-meta-separator">·</span>
  if (authState !== 'authenticated') {
    return (
      <>
        {separator}
        <span className="dwa-badge dwa-badge-warn">{acp.label('未登录', 'Not logged in')}</span>
      </>
    )
  }
  const title = lastAuthAt === undefined
    ? undefined
    : acp.label(`上次登录：${formatLoginDate(lastAuthAt)}`, `Last login: ${formatLoginDate(lastAuthAt)}`)
  if (logout === undefined) {
    return (
      <>
        {separator}
        <span className="dwa-badge dwa-badge-success" title={title}>{acp.label('已登录', 'Logged in')}</span>
      </>
    )
  }
  const run = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const result = await acp.logoutAgent(agentId, logout.command)
    setBusy(false)
    if (result.ok) {
      // The host announces the flip on `agent/exposure`; the popover goes with
      // the badge it hangs from, which re-renders as 未登录.
      close()
      return
    }
    setError(result.error ?? acp.label('退出登录失败。', 'Logout failed.'))
  }
  return (
    <>
      {separator}
      <span className="dwa-menu-wrap" ref={wrap}>
        <button
          type="button"
          className="dwa-badge dwa-badge-success dwa-login-badge"
          title={title}
          aria-haspopup="dialog"
          aria-expanded={open}
          // Only the rest label is visible, so the accessible name would read
          // as a bare state; name the action it actually performs.
          aria-label={acp.label('已登录，点击退出登录', 'Logged in — click to log out')}
          {...(busy ? { 'aria-busy': true } : {})}
          // A click while the logout is in flight must not close the popover:
          // the failure sentence has nowhere else to go.
          onClick={() => { if (busy) return; if (open) close(); else { setOpen(true); setError(undefined) } }}
        >
          <span className="dwa-login-badge-rest">{acp.label('已登录', 'Logged in')}</span>
          <span className="dwa-login-badge-hover">{acp.label('退出登录', 'Log out')}</span>
        </button>
        {open && (
          <div className="dwa-menu dwa-logout-menu" role="dialog" aria-label={acp.label('退出登录', 'Log out')}>
            <p className="dwa-logout-text">
              {logout.kind === 'terminal'
                ? acp.label('将在终端窗口里运行下面这条命令，退出这个 agent 的登录：', 'A terminal window will run the command below to log this agent out:')
                : acp.label('将通知这个 agent 退出当前登录。', 'This agent will be told to log out of its current sign-in.')}
            </p>
            {logout.kind === 'terminal' && logout.command !== undefined && (
              <code className="dwa-login-command-text dwa-logout-command">{logout.command}</code>
            )}
            {error !== undefined && <p className="dwa-logout-error">{error}</p>}
            <div className="dwa-logout-actions">
              <button type="button" className="dwa-btn" disabled={busy} onClick={close}>
                {acp.label('取消', 'Cancel')}
              </button>
              <button type="button" className="dwa-btn dwa-btn-danger" disabled={busy} onClick={() => { void run() }}>
                {busy ? acp.label('正在退出…', 'Logging out…') : acp.label('退出登录', 'Log out')}
              </button>
            </div>
          </div>
        )}
      </span>
    </>
  )
}
