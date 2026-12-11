/**
 * The shared login panel: one set of facts, two homes — the settings-page
 * agent row and the conversation card that appears after an auth-classified
 * refusal. Both homes read the same store facts (`authMethods` /
 * `loadingAuthMethods` / `authErrors` / `authStates`) and fire the same two
 * gestures (`loadAuthMethods` behind the Login click only, `authenticate`
 * with the confirmed command line).
 *
 * Placement is split so the settings row spends no line on the RESTING
 * entry:
 * - {@link LoginHeaderEntry} — the closed state (登录 button + observed
 *   state hint), rendered inline in the row header next to 管理. It renders
 *   NOTHING while the methods branch below the header is open.
 * - {@link LoginMethods} — the open branch (method list, terminal command,
 *   run buttons), mounted by the settings row below the header, still
 *   OUTSIDE the collapsible body (a login is a first-run gesture, not an
 *   edit). The row owns the open state and hands it down, so the entry and
 *   the branch can never disagree about which one is showing — mounting
 *   two stateful copies of this panel (one in the header, one below it)
 *   let each open independently and stuffed the open branch into the
 *   header row.
 * - {@link LoginPanel} — the conversation-card wrapper (its own open
 *   state, card variant), built from the same two parts.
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
 * The state hint shows only what the host OBSERVED (`authStates`):
 * 上次登录 date (or bare 已登录） after a completed login or a prompt that
 * answered, 未登录 after an auth refusal or a failed login — and NOTHING
 * when there is no evidence either way. The protocol has no login-state
 * query, so an unobserved agent gets no claim at all rather than a
 * guessed one.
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
}

export interface LoginHeaderEntryProps {
  acp: AcpStore
  agentId: string
  agentName?: string
  /** True while the methods branch below the header is showing. */
  open: boolean
  /** The 登录 gesture: the host row opens the branch and probes methods. */
  onOpen: () => void
}

export interface LoginMethodsProps {
  acp: AcpStore
  agentId: string
  agentName?: string
  /** Compact strip (settings row) vs full card (conversation dock). */
  variant?: 'strip' | 'card'
  /** Shown above the methods on the conversation card (the agent's refusal). */
  refusalMessage?: string
  onClose: () => void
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

/** The facts every login surface reads from the one store snapshot. */
function useLoginFacts(acp: AcpStore, agentId: string, agentName?: string) {
  const ui = useUi(acp)
  const def = ui.detectedAgents.find(info => info.id === agentId)
  const activeDef = def?.currentConfig
  return {
    methods: ui.authMethods[agentId],
    loading: ui.loadingAuthMethods[agentId] === true,
    error: ui.authErrors[agentId],
    defCommand: activeDef?.command ?? def?.defaultCommand ?? agentId,
    defArgs: activeDef?.args ?? def?.defaultArgs ?? [],
    name: agentName ?? def?.name ?? agentId,
    lastAuthAt: activeDef?.lastAuthAt,
    authState: ui.authStates[agentId],
  }
}

function LoginButton({ acp, name, loading, onOpen }: {
  acp: AcpStore
  name: string
  loading: boolean
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      className="dwa-btn"
      aria-expanded={false}
      aria-label={acp.label(`登录 ${name}`, `Log in to ${name}`)}
      disabled={loading}
      onClick={onOpen}
    >
      {loading ? acp.label('正在读取登录方式…', 'Reading login methods…') : acp.label('登录', 'Log in')}
    </button>
  )
}

/** The observed-state hint: a date when a panel login is on record, the
 *  bare state otherwise, and nothing at all without evidence. */
function LoginStateHint({ acp, lastAuthAt, authState }: {
  acp: AcpStore
  lastAuthAt: number | undefined
  authState: 'authenticated' | 'unauthenticated' | undefined
}) {
  if (authState === 'authenticated') {
    return (
      <span className="dwa-hint">
        {lastAuthAt !== undefined
          ? acp.label(`上次登录：${formatLoginDate(lastAuthAt, acp.label('zh', 'en') === 'zh')}`, `Last login: ${formatLoginDate(lastAuthAt, false)}`)
          : acp.label('已登录', 'Logged in')}
      </span>
    )
  }
  if (authState === 'unauthenticated') {
    return <span className="dwa-hint">{acp.label('未登录', 'Not logged in')}</span>
  }
  return null
}

/**
 * The settings-row header entry: 登录 button + observed-state hint, inline
 * in the header actions next to 管理. Renders nothing while the methods
 * branch below the header is open — the row owns that state, so the two
 * halves can never both show (or both hide) at once.
 */
export function LoginHeaderEntry({ acp, agentId, agentName, open, onOpen }: LoginHeaderEntryProps) {
  ensureAcpStyle()
  const facts = useLoginFacts(acp, agentId, agentName)
  if (open) return null
  return (
    <>
      <LoginButton acp={acp} name={facts.name} loading={facts.loading} onOpen={onOpen} />
      <LoginStateHint acp={acp} lastAuthAt={facts.lastAuthAt} authState={facts.authState} />
    </>
  )
}

/**
 * The open branch: credential note, then one block per advertised method.
 * Mounted by the settings row below the header (strip variant) or by
 * {@link LoginPanel} inside the conversation card (card variant).
 */
export function LoginMethods({ acp, agentId, agentName, variant = 'strip', refusalMessage, onClose }: LoginMethodsProps) {
  ensureAcpStyle()
  const facts = useLoginFacts(acp, agentId, agentName)
  const { methods, loading, error, defCommand, defArgs, name, lastAuthAt, authState } = facts
  const [busyMethod, setBusyMethod] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState<string | undefined>(undefined)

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

  return (
    <div className={`dwa-login-strip dwa-login-strip-${variant}`} role="region" aria-label={acp.label(`${name} 登录`, `${name} login`)}>
      {refusalMessage !== undefined && <div className="dwa-error" style={{ marginBottom: 6 }}>{refusalMessage}</div>}
      <div className="dwa-row-actions" style={{ marginBottom: 6 }}>
        <button type="button" className="dwa-btn dwa-btn-quiet" aria-expanded={true} onClick={onClose}>
          {acp.label('收起', 'Collapse')}
        </button>
        <span className="dwa-hint">{acp.label('登录凭据只保存在 agent 自己的配置中', 'Credentials stay in the agent’s own config')}</span>
        <LoginStateHint acp={acp} lastAuthAt={lastAuthAt} authState={authState} />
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

/**
 * The conversation-card login panel: its own open state, built from the
 * same entry + methods parts the settings row composes with lifted state.
 */
export function LoginPanel({ acp, agentId, agentName, variant = 'strip', refusalMessage }: LoginPanelProps) {
  ensureAcpStyle()
  const facts = useLoginFacts(acp, agentId, agentName)
  const [open, setOpen] = useState(false)
  if (open) {
    return (
      <LoginMethods
        acp={acp}
        agentId={agentId}
        agentName={agentName}
        variant={variant}
        refusalMessage={refusalMessage}
        onClose={() => setOpen(false)}
      />
    )
  }
  return (
    <div className={`dwa-login-strip dwa-login-strip-${variant}`} role="region" aria-label={acp.label(`${facts.name} 登录`, `${facts.name} login`)}>
      {refusalMessage !== undefined && <div className="dwa-error" style={{ marginBottom: 6 }}>{refusalMessage}</div>}
      <div className="dwa-row-actions">
        <LoginButton
          acp={acp}
          name={facts.name}
          loading={facts.loading}
          onOpen={() => { setOpen(true); void acp.loadAuthMethods(agentId) }}
        />
        <LoginStateHint acp={acp} lastAuthAt={facts.lastAuthAt} authState={facts.authState} />
      </div>
      {facts.error !== undefined && facts.methods === undefined && <div className="dwa-error" style={{ marginTop: 6 }}>{facts.error}</div>}
    </div>
  )
}
