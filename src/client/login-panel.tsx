/**
 * The shared login panel: one component, two homes — the settings-page
 * agent row's 登录 strip, and the conversation card that appears after an
 * auth-classified refusal. Both read the same store facts
 * (`authMethods` / `loadingAuthMethods` / `authErrors`) and fire the same
 * two gestures (`loadAuthMethods` behind the Login click only,
 * `authenticate` with the confirmed command line).
 *
 * What the user sees, per method kind:
 * - `terminal` — the exact command the host composed from the configured
 *   invocation + method args, a copy button, and the "在终端中运行" button
 *   that opens the visible window. Nothing runs before that click, and the
 *   host re-verifies the line on `agent/authenticate`.
 * - `agent` (interactive, e.g. OAuth) — one button; the agent handles the
 *   flow itself. Only the method id crosses the wire.
 * - api-key-class — NO button, ever. One row naming the env var the agent
 *   expects, with a copy button for the NAME. The key itself never passes
 *   through this plugin; it lives where the agent reads it.
 *
 * The strip's state line shows only what the host OBSERVED (`authStates`):
 * 已登录 (with the last-login date when one exists) after a completed login
 * or a prompt that answered, 未登录 after an auth refusal or a failed
 * login — and NOTHING when there is no evidence either way. The protocol
 * has no login-state query, so an unobserved agent gets no claim at all
 * rather than a guessed one.
 */

import { useState } from 'react'
import { ensureAcpStyle, quoteCommandToken, useUi } from './acp-ui.tsx'
import type { AcpStore, UiState } from './store.ts'
import type { AgentAuthMethodView } from '../protocol.ts'

export interface LoginPanelProps {
  acp: AcpStore
  agentId: string
  agentName?: string
  /** Compact strip (settings row) vs full card (conversation dock). */
  variant?: 'strip' | 'card'
  /** Shown above the methods on the conversation card (the agent's refusal). */
  refusalMessage?: string
  /**
   * Settings-row placement: the closed-state entry (登录 button + observed
   * state) renders INLINE in the row header next to 管理 instead of owning
   * a strip row of its own. Only the open (methods) branch keeps the strip
   * below the header. The conversation card never takes this flag.
   */
  inlineHeader?: boolean
  /** Open-state reporter for the inline-header host: when the settings row
   *  renders the collapsed entry inline, it needs to know whether the
   *  methods branch is showing below so it can drop the strip row entirely
   *  while closed. */
  onOpenChange?: (open: boolean) => void
}

function formatLoginDate(at: number, zh: boolean): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return zh
    ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The display line for a terminal method. Quoting MUST match the host's
 * `displayLoginCommand` (impl `quoteCommandToken`, re-exported by acp-ui)
 * exactly: the host refuses any line other than the one it composed, so two
 * quoters drifting apart turns into a bad_payload loop on the confirmed line.
 */
export function loginCommandLine(method: AgentAuthMethodView, defCommand: string, defArgs: readonly string[]): string {
  return [defCommand, ...defArgs, ...(method.args ?? [])].map(token => quoteCommandToken(token)).join(' ')
}

/**
 * The conversation-side gate, mirroring `quotaRefusalMessage`: the live
 * session of THIS conversation carries an `authRefusal`. Returns the
 * `{ agentId, message }` the card needs, or `undefined` to render nothing —
 * an ordinary conversation never receives the field, so it fails closed.
 */
export function authRefusalOf(
  ui: Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor' | 'sessions'>,
  dshSessionId: string,
): { agentId: string; message: string } | undefined {
  if (ui.acpMode[dshSessionId] === false) return undefined
  if (ui.chatSessionsFor !== dshSessionId) return undefined
  for (const row of ui.chatSessions) {
    if (row.released === true) continue
    const session = ui.sessions.find(s => s.sessionId === row.sessionId && !s.released && !s.closed)
    if (session === undefined) continue
    const message = session.authRefusal?.message
    if (message !== undefined) return { agentId: session.agentId, message }
  }
  return undefined
}

function copyText(text: string): void {
  try {
    void navigator.clipboard?.writeText(text)
  } catch { /* clipboard unavailable: the text is on screen to copy by hand */ }
}

export function LoginPanel({ acp, agentId, agentName, variant = 'strip', refusalMessage, inlineHeader = false, onOpenChange }: LoginPanelProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const [open, setOpen] = useState(false)
  const setLoginOpen = (value: boolean): void => {
    setOpen(value)
    onOpenChange?.(value)
  }
  const [busyMethod, setBusyMethod] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState<string | undefined>(undefined)
  const methods = ui.authMethods[agentId]
  const loading = ui.loadingAuthMethods[agentId] === true
  const error = ui.authErrors[agentId]
  const def = ui.detectedAgents.find(info => info.id === agentId)
  const activeDef = def?.currentConfig
  const defCommand = activeDef?.command ?? def?.defaultCommand ?? agentId
  const defArgs = activeDef?.args ?? def?.defaultArgs ?? []
  const name = agentName ?? def?.name ?? agentId
  const lastAuthAt = activeDef?.lastAuthAt
  const authState = ui.authStates[agentId]

  const run = async (method: AgentAuthMethodView): Promise<void> => {
    if (busyMethod !== undefined) return
    setBusyMethod(method.id)
    try {
      const expected = method.kind === 'terminal' ? loginCommandLine(method, defCommand, defArgs) : undefined
      await acp.authenticateAgent(agentId, method.id, expected)
    } finally {
      setBusyMethod(undefined)
    }
  }

  const copy = (key: string, text: string): void => {
    copyText(text)
    setCopied(key)
  }

  const loginButton = (
    <button
      type="button"
      className="dwa-btn"
      aria-expanded={false}
      aria-label={acp.label(`登录 ${name}`, `Log in to ${name}`)}
      disabled={loading}
      onClick={() => { setLoginOpen(true); void acp.loadAuthMethods(agentId) }}
    >
      {loading ? acp.label('正在读取登录方式…', 'Reading login methods…') : acp.label('登录', 'Log in')}
    </button>
  )
  const stateHint = authState === 'authenticated' ? (
    <span className="dwa-hint">
      {lastAuthAt !== undefined
        ? acp.label(`上次登录：${formatLoginDate(lastAuthAt, acp.label('zh', 'en') === 'zh')}`, `Last login: ${formatLoginDate(lastAuthAt, false)}`)
        : acp.label('已登录', 'Logged in')}
    </span>
  ) : authState === 'unauthenticated' ? (
    <span className="dwa-hint">{acp.label('未登录', 'Not logged in')}</span>
  ) : null

  if (!open) {
    // Inline-header placement (settings row): the entry lives in the header
    // actions next to 管理， so no strip row is spent on it. The strip's own
    // error line still renders below the header when a probe already failed.
    if (inlineHeader) {
      return (
        <span className="dwa-login-inline">
          {loginButton}
          {stateHint}
          {error !== undefined && methods === undefined && (
            <span className="dwa-error" role="alert" style={{ flexBasis: '100%' }}>{error}</span>
          )}
        </span>
      )
    }
    return (
      <div className={`dwa-login-strip dwa-login-strip-${variant}`} role="region" aria-label={acp.label(`${name} 登录`, `${name} login`)}>
        {refusalMessage !== undefined && <div className="dwa-error" style={{ marginBottom: 6 }}>{refusalMessage}</div>}
        <div className="dwa-row-actions">
          {loginButton}
          {stateHint}
        </div>
        {error !== undefined && methods === undefined && <div className="dwa-error" style={{ marginTop: 6 }}>{error}</div>}
      </div>
    )
  }

  return (
    <div className={`dwa-login-strip dwa-login-strip-${variant}`} role="region" aria-label={acp.label(`${name} 登录`, `${name} login`)}>
      {refusalMessage !== undefined && <div className="dwa-error" style={{ marginBottom: 6 }}>{refusalMessage}</div>}
      <div className="dwa-row-actions" style={{ marginBottom: 6 }}>
        <button type="button" className="dwa-btn dwa-btn-quiet" aria-expanded={true} onClick={() => setLoginOpen(false)}>
          {acp.label('收起', 'Collapse')}
        </button>
        <span className="dwa-hint">{acp.label('登录凭据只保存在 agent 自己的配置中', 'Credentials stay in the agent’s own config')}</span>
        {authState === 'authenticated' && (
          <span className="dwa-hint">
            {acp.label('已登录', 'Logged in')}
          </span>
        )}
        {authState === 'unauthenticated' && (
          <span className="dwa-hint">{acp.label('未登录', 'Not logged in')}</span>
        )}
      </div>
      {loading && <div className="dwa-hint">{acp.label('正在读取登录方式…', 'Reading login methods…')}</div>}
      {error !== undefined && <div className="dwa-error" style={{ marginBottom: 6 }}>{error}</div>}
      {!loading && methods !== undefined && methods.length === 0 && (
        <div className="dwa-hint">{acp.label('该 agent 未提供登录方式；如需登录请查阅其官方文档。', 'This agent offers no login method; see its official docs to sign in.')}</div>
      )}
      {methods?.map(method => (
        <div key={method.id} className="dwa-login-method" style={{ marginBottom: 8 }}>
          <div className="dwa-row-actions">
            <span>{method.name}</span>
            {method.description !== undefined && <span className="dwa-hint">{method.description}</span>}
          </div>
          {method.kind === 'terminal' && (
            <>
              <pre className="dwa-mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: '6px 0' }}>
                {loginCommandLine(method, defCommand, defArgs)}
              </pre>
              {method.envKeys !== undefined && method.envKeys.length > 0 && (
                <div className="dwa-hint" style={{ marginBottom: 6 }}>
                  {acp.label(`登录过程使用环境变量：${method.envKeys.join(', ')}`, `The login process uses: ${method.envKeys.join(', ')}`)}
                </div>
              )}
              <div className="dwa-row-actions">
                <button type="button" className="dwa-btn" onClick={() => copy(`cmd:${method.id}`, loginCommandLine(method, defCommand, defArgs))}>
                  {copied === `cmd:${method.id}` ? acp.label('已复制', 'Copied') : acp.label('复制命令', 'Copy command')}
                </button>
                <button
                  type="button"
                  className="dwa-btn dwa-btn-primary"
                  disabled={busyMethod !== undefined}
                  onClick={() => { void run(method) }}
                >
                  {busyMethod === method.id ? acp.label('登录中…', 'Logging in…') : acp.label('在终端中运行登录', 'Run login in terminal')}
                </button>
                <span className="dwa-hint">{acp.label('登录在你自己的终端窗口中完成', 'Login finishes in your own terminal window')}</span>
              </div>
            </>
          )}
          {method.kind === 'agent' && method.apiKeyClass !== true && (
            <div className="dwa-row-actions" style={{ marginTop: 6 }}>
              <button
                type="button"
                className="dwa-btn dwa-btn-primary"
                disabled={busyMethod !== undefined}
                onClick={() => { void run(method) }}
              >
                {busyMethod === method.id ? acp.label('登录中…', 'Logging in…') : acp.label(`使用${method.name}登录`, `Log in with ${method.name}`)}
              </button>
            </div>
          )}
          {method.kind === 'agent' && method.apiKeyClass === true && (
            <div className="dwa-row-actions" style={{ marginTop: 6 }}>
              <span className="dwa-hint">
                {method.envVar !== undefined
                  ? acp.label(`使用 API 密钥：请将密钥放入环境变量 ${method.envVar}（在本插件之外设置）`, `API key: put the key in the ${method.envVar} environment variable (set outside this plugin)`)
                  : acp.label('使用 API 密钥：请按该 agent 的官方说明在其自身配置中设置', 'API key: set it in the agent’s own config per its official docs')}
              </span>
              {method.envVar !== undefined && (
                <button type="button" className="dwa-btn" onClick={() => copy(`env:${method.id}`, method.envVar ?? '')}>
                  {copied === `env:${method.id}` ? acp.label('已复制', 'Copied') : acp.label('复制变量名', 'Copy name')}
                </button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
