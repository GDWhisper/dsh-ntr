/**
 * Doubao's QR sign-in block for the shared login panel.
 *
 * Doubao advertises no ACP auth methods, so the panel has no terminal method
 * for it. Without this block the panel could only show a sentence telling the
 * user to find a terminal and type `doubao login` — the exact confusion the
 * block exists to remove. The host runs `doubao login --qr=png` and returns
 * the PNG it wrote as a `data:` URL (`doubao/login-start` / `-status` /
 * `-cancel`), so the QR is a real raster image shown IN the panel: no console
 * window, no console-font block glyphs, no clipped 33-row QR.
 *
 * Flow: the「扫码登录」button starts the host flow (single-flight per agent);
 * while it is `pending` for THIS `agentId` the QR and a hint are shown and
 * the panel polls `status` every `DOUBAO_LOGIN_POLL_MS`; when the CLI reports
 * success (`done`) the host has recorded the login and broadcasts
 * `authState: 'authenticated'`. A failure shows the CLI's own message with a
 * retry button. A host half without `doubao/login-*` gets the localized
 * `loginCli` hint (telling the user to restart the host or use a terminal),
 * never a raw English `unknown endpoint` string.
 */

import { useEffect, useRef, useState } from 'react'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import { ensureStyle } from './panel/styles.ts'
import type { AcpStore } from './store.ts'
import type { DoubaoLoginClient } from './store/doubao-quota.ts'
import { DOUBAO_CAPABILITY_COPY, type DoubaoLoginStatus } from '../protocol.ts'

/** How often the panel asks the host whether the QR flow settled. */
export const DOUBAO_LOGIN_POLL_MS = 1_000

/** How many consecutive status-poll errors stop the poll (never poll forever on a dead host). */
const MAX_POLL_ERRORS = 5

export interface DoubaoLoginPanelProps {
  acp: AcpStore
  agentId: string
}

/** Is `error` the host saying it has no `doubao/login-*` endpoints (an older half)? */
export function isDoubaoLoginUnsupported(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'unsupported' || code === 'unknown_endpoint') return true
  const msg = error instanceof Error ? error.message : String(error)
  return msg.includes('unknown endpoint doubao/login') || msg.includes('doubao/login is not available')
}

/** This panel only adopts a snapshot that belongs to THIS agent's flow. */
function isForAgent(next: DoubaoLoginStatus, agentId: string): boolean {
  if (next.state === 'idle') return true
  return next.agentId === agentId
}

export function DoubaoLoginPanel({ acp, agentId }: DoubaoLoginPanelProps) {
  ensureAcpStyle()
  ensureStyle()
  const ui = useUi(acp)
  const [flow, setFlow] = useState<DoubaoLoginStatus>({ state: 'idle' })
  const [busy, setBusy] = useState(false)
  // True once a start/poll/status RPC answered with an unsupported code — hide
  // the button that can never work on this host half.
  const [unsupported, setUnsupported] = useState(false)
  // The poll must stop the moment the block unmounts (tab switch, collapse).
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const client = acp.doubaoLogin as DoubaoLoginClient | undefined
  const authenticated = ui.authStates[agentId] === 'authenticated'
  const pending = flow.state === 'pending' && flow.agentId === agentId

  // The host already runs a flow; a panel that remounts (tab switch) resumes
  // it from `status()` instead of losing the QR on screen. A flow for a
  // DIFFERENT agent id is ignored (never show another account's QR).
  useEffect(() => {
    if (client === undefined || authenticated) return
    let cancelled = false
    void client.status().then(next => {
      if (cancelled || !alive.current) return
      // Only a live flow is worth resuming. A host-side `done` is a stale
      // snapshot after a logout (the host keeps it until the next start), so
      // `已登录` is driven by the observed `authStates` or by THIS panel's own
      // poll, never by a remount's status read.
      if (next.state === 'pending' && next.agentId === agentId) setFlow(next)
    }).catch(error => {
      if (!cancelled && alive.current && isDoubaoLoginUnsupported(error)) setUnsupported(true)
    })
    return () => { cancelled = true }
  }, [agentId, client, authenticated])

  // A later logout (observed state flips to unauthenticated) retires the stale
  // host-side `done` snapshot so the start button comes back and the panel
  // never keeps claiming 已登录 after the agent reported it is signed out.
  useEffect(() => {
    if (ui.authStates[agentId] === 'unauthenticated') {
      setFlow(prev => (prev.state === 'done' ? { state: 'idle' } : prev))
    }
  }, [agentId, ui.authStates])

  useEffect(() => {
    if (!pending || client === undefined) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let errors = 0
    const poll = async (): Promise<void> => {
      let next: DoubaoLoginStatus | undefined
      try {
        next = await client.status()
        errors = 0
      } catch (error) {
        if (cancelled || !alive.current) return
        if (isDoubaoLoginUnsupported(error)) {
          setUnsupported(true)
          setFlow({ state: 'idle' })
          return
        }
      }
      if (cancelled || !alive.current) return
      if (next !== undefined) {
        if (isForAgent(next, agentId)) setFlow(next)
        if (next.state !== 'pending') return
        // Another agent's snapshot: stop polling here rather than attach to it.
        if (next.agentId !== agentId) return
      } else {
        errors += 1
        if (errors >= MAX_POLL_ERRORS) {
          setFlow({
            state: 'failed',
            agentId,
            error: acp.label('无法获取登录状态，请确认宿主运行正常后重试。', 'Could not read the login status; check the host and try again.'),
          })
          return
        }
      }
      timer = setTimeout(() => { void poll() }, DOUBAO_LOGIN_POLL_MS)
    }
    timer = setTimeout(() => { void poll() }, DOUBAO_LOGIN_POLL_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [pending, client, agentId, acp])

  const start = async (): Promise<void> => {
    if (client === undefined || busy) return
    setBusy(true)
    try {
      const next = await client.start(agentId)
      if (!alive.current) return
      // Never show another agent's pending QR (a cross-agent race on one host).
      setFlow(isForAgent(next, agentId) ? next : { state: 'idle' })
    } catch (error) {
      if (!alive.current) return
      if (isDoubaoLoginUnsupported(error)) {
        setUnsupported(true)
        setFlow({ state: 'idle' })
        return
      }
      setFlow({ state: 'failed', agentId, error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const cancel = async (): Promise<void> => {
    if (client === undefined) return
    try {
      await client.cancel()
      // Cancel returns `idle` (and drops the host's QR); clear locally either
      // way so this panel never keeps showing a cancelled QR.
      if (alive.current) setFlow({ state: 'idle' })
    } catch (error) {
      if (alive.current && isDoubaoLoginUnsupported(error)) {
        setUnsupported(true)
        setFlow({ state: 'idle' })
      }
    }
  }

  if (client === undefined || unsupported) {
    // A host half without `doubao/login-*` gets a real, actionable sentence
    // (restart the host, or run `doubao login` in a terminal) — not English wire text.
    return (
      <div className="dwa-hint" role="note">
        {acp.label(DOUBAO_CAPABILITY_COPY.loginCli.zh, DOUBAO_CAPABILITY_COPY.loginCli.en)}
      </div>
    )
  }

  if (authenticated || flow.state === 'done') {
    return <div className="dwa-hint" role="status">{acp.label('已登录。', 'Signed in.')}</div>
  }

  return (
    <div className="dwa-doubao-login" role="region" aria-label={acp.label('豆包扫码登录', 'Doubao sign-in')}>
      {pending && flow.qrDataUrl !== undefined ? (
        <>
          <div className="dwa-doubao-login-qr">
            {/* The host returns the CLI's own PNG (390x390 natural size) as a
                data URL: a real raster QR, unlike the console-drawn block
                characters that a raster console font mangles. */}
            <img
              className="dwa-doubao-login-img"
              src={flow.qrDataUrl}
              alt={acp.label('豆包登录二维码', 'Doubao sign-in QR code')}
            />
          </div>
          <div className="dwa-hint" role="status">
            {acp.label('请用手机豆包 App 扫描上方二维码，并在手机上确认登录。', 'Scan the QR code above with the Doubao mobile app and confirm on your phone.')}
          </div>
          <div className="dwa-login-actions">
            <button type="button" className="dwa-btn" onClick={() => { void cancel() }}>
              {acp.label('取消', 'Cancel')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="dwa-hint">
            {acp.label(
              '不弹终端窗口，直接在这里扫码登录：点下方按钮生成二维码，再用手机豆包 App 扫描并确认。',
              'No terminal window needed: press the button to show the QR code here, then scan it with the Doubao mobile app.',
            )}
          </div>
          {flow.state === 'failed' && flow.error !== undefined && (
            <div className="dwa-error" role="alert">{flow.error}</div>
          )}
          <div className="dwa-login-actions">
            <button
              type="button"
              className="dwa-btn dwa-btn-primary"
              disabled={busy}
              onClick={() => { void start() }}
            >
              {busy
                ? acp.label('正在获取二维码…', 'Getting the QR code…')
                : flow.state === 'failed'
                  ? acp.label('重新获取二维码', 'Get a new QR code')
                  : acp.label('扫码登录', 'Scan to sign in')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
