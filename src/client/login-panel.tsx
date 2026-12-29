/**
 * The shared login panel: one set of facts, two homes — the settings-page
 * agent row's「登录」tab and the conversation card that appears after an
 * auth-classified refusal. Both homes read the same store facts
 * (`authMethods` / `loadingAuthMethods` / `authErrors` / `authStates` /
 * `authTerminalWindow`) and fire the same two gestures (`loadAuthMethods`
 * behind the user's entry, `authenticate` with the confirmed command line).
 *
 * Placement:
 * - {@link LoginMethods} — the settings row's「登录」tab (method list,
 *   terminal command, run buttons). The row mounts it display-toggled with
 *   its other tabs, so an in-flight login survives a tab switch or a
 *   collapsed row. ENTERING THE TAB is the gesture that probes: the row calls
 *   `loadAuthMethods` on every entry, and nothing probes at panel open or
 *   boot. The observed login state is NOT here: it is the badge in the row's
 *   info line (`LoginStateBadge`).
 * - {@link LoginPanel} — the conversation-card wrapper (card variant), built
 *   from the same parts with the open state lifted to its caller: the card
 *   puts 收起 in the BANNER's title row, so the two halves share one owner.
 *
 * WHERE THE WORDS COME FROM: `initialize.authMethods` carries the VENDOR's own
 * English prose while this panel's chrome is localized. A measured program gets
 * our wording (`login-method-text.ts`); every other agent keeps exactly what it
 * advertised, its name standing in as the button — no Chinese sentence of ours
 * ever wraps the agent's text.
 *
 * What the user sees, per method kind:
 * - `terminal` — the exact command the host composed from the configured
 *   invocation + method args, a copy button, and the "在终端中运行" button
 *   that opens the visible window. Nothing runs before that click, and the
 *   host re-verifies the line on `agent/authenticate`. A host that cannot
 *   open a window at all (`terminalWindow: false`) gets the copy instruction
 *   instead of a button that could only fail.
 * - `agent` (interactive, e.g. OAuth) — one button; the agent handles the
 *   flow itself. Only the method id crosses the wire.
 * - api-key-class — NO button, ever. One row naming the env var the agent
 *   expects, with a copy button for the NAME. The key itself never passes
 *   through this plugin; it lives where the agent reads it.
 *
 * The panel states only what the host OBSERVED: the last-login date on the
 * settings strip's head, and the badge in the row's info line. The standard
 * protocol has no login-state query; CodeBuddy's private read-only extension
 * is the one exception. An unobserved agent gets no claim at all rather than a
 * guessed one.
 */

import { useEffect, useRef, useState } from 'react'
import { ensureAcpStyle, quoteCommandToken, useUi } from './acp-ui.tsx'
import { copyTextToClipboard } from './clipboard.ts'
import { loginMethodText } from './login-method-text.ts'
import { LoginOtherVersions, LoginVersionSelect } from './login-other-versions.tsx'
import { ensureStyle } from './panel/styles.ts'
import type { AcpStore, UiState } from './store.ts'
import { configuredProgramKey, DOUBAO_CAPABILITY_COPY, type AcpAuthRegion, type AgentAuthMethodView } from '../protocol.ts'

export interface LoginPanelProps {
  acp: AcpStore
  agentId: string
  agentName?: string
  /**
   * The conversation card's own variant, `card` by default. The strip variant
   * is the settings row's tab content, which has no 收起 of its own (the tab is
   * the open/close), so a card that fell back to it could never be closed from
   * inside the panel.
   */
  variant?: 'strip' | 'card'
  /**
   * Open state, owned by the caller: the conversation card renders 收起 in
   * its banner's title row, so the banner and this panel must read ONE
   * state rather than each keeping their own.
   */
  open: boolean
  onOpenChange: (open: boolean) => void
}

export interface LoginMethodsProps {
  acp: AcpStore
  agentId: string
  agentName?: string
  /** Settings tab (strip) vs full card (conversation dock). */
  variant?: 'strip' | 'card'
}

export function formatLoginDate(at: number): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The one wording for "the login methods are being read", shared by every
 * surface that says it (the conversation card's button and hint, the settings
 * row's tab-row spinner) so the three can never drift apart.
 */
export function readingLoginMethodsLabel(acp: AcpStore): string {
  return acp.label('正在读取登录方式…', 'Reading login methods…')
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
    // The CONFIGURED program, the one key the wording table shares with the
    // host's own per-program tables (`configuredProgramKey`). Deliberately NOT
    // `defCommand`'s last-resort fallback: the agent ID is user-editable and
    // must never decide which words a method row gets, so an agent whose
    // command nobody could resolve is simply unmeasured.
    program: configuredProgramKey(activeDef?.command ?? def?.defaultCommand ?? ''),
    name: agentName ?? def?.name ?? agentId,
    lastAuthAt: activeDef?.lastAuthAt,
    authState: ui.authStates[agentId],
    // Absent (an older host half never answered) keeps the button.
    terminalWindow: ui.authTerminalWindow[agentId],
    // Whether the host can tell this agent's releases apart (`versioned`) and
    // which one the user picked. An absent preference means "follow": the
    // release the host detected from the agent's own configuration, or a flat
    // list when there is no evidence.
    versioned: ui.authVersioned[agentId] === true,
    region: activeDef?.region,
    detectedRegion: ui.authDetectedRegions[agentId],
  }
}

function LoginButton({ acp, name, loading, primary, onOpen }: {
  acp: AcpStore
  name: string
  loading: boolean
  /** The conversation card's entry is the one action on it, so it is the primary one. */
  primary?: boolean
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      className={primary ? 'dwa-btn dwa-btn-primary' : 'dwa-btn'}
      aria-expanded={false}
      aria-label={acp.label(`登录 ${name}`, `Log in to ${name}`)}
      disabled={loading}
      onClick={onOpen}
    >
      {loading ? readingLoginMethodsLabel(acp) : acp.label('登录', 'Log in')}
    </button>
  )
}

/**
 * The method list: one block per advertised method, then the credential note.
 * Mounted by the settings row as its「登录」tab (strip variant, a last-login
 * line of its own) or by {@link LoginPanel} inside the conversation card
 * (card variant, where the banner owns the title row and the refusal text).
 */
export function LoginMethods({ acp, agentId, agentName, variant = 'strip' }: LoginMethodsProps) {
  ensureAcpStyle()
  ensureStyle()
  const facts = useLoginFacts(acp, agentId, agentName)
  const { methods, loading, error, defCommand, defArgs, program, name, lastAuthAt, terminalWindow, region } = facts
  // Release grouping (see `auth-facts.ts` for why the host classifies these):
  // the release in force and the UNCLASSIFIED ones (`selfhosted`, every agent
  // nobody measured) stay flat; the other release folds away. 「跟随」 (no
  // stored preference) uses the release the host detected from the agent's own
  // configuration; with no evidence either, nothing is grouped, which is
  // exactly the pre-existing flat list.
  const release = region ?? facts.detectedRegion
  const grouped = facts.versioned && release !== undefined
  const otherRegion: AcpAuthRegion | undefined = release === 'cn' ? 'intl' : release === 'intl' ? 'cn' : undefined
  const listed = methods ?? []
  const mainMethods = grouped ? listed.filter(method => method.region === undefined || method.region === release) : listed
  const otherMethods = grouped ? listed.filter(method => method.region !== undefined && method.region !== release) : []
  const methodTitle = (method: AgentAuthMethodView) => {
    const text = loginMethodText(acp, method, program)
    return (
      <div className="dwa-login-method-title">
        <span>{text.name}</span>
        {text.description !== undefined && (
          <>
            <span className="dwa-agent-meta-separator">·</span>
            <span className="dwa-hint">{text.description}</span>
          </>
        )}
      </div>
    )
  }
  const [busyMethod, setBusyMethod] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState<Record<string, 'copied' | 'denied'>>({})
  const copyTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  useEffect(() => () => {
    for (const timer of copyTimers.current.values()) clearTimeout(timer)
    copyTimers.current.clear()
  }, [])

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

  /**
   * A copy that failed says so, and a copy that worked says so for 1.5
   * seconds — the old panel claimed 已复制 whatever happened, so a user who
   * pasted nothing had no way to find out why.
   */
  const copy = async (key: string, text: string): Promise<void> => {
    const outcome = await copyTextToClipboard(text)
    if (outcome !== 'copied') {
      setCopied(prev => ({ ...prev, [key]: 'denied' }))
      return
    }
    setCopied(prev => ({ ...prev, [key]: 'copied' }))
    const pending = copyTimers.current.get(key)
    if (pending !== undefined) clearTimeout(pending)
    copyTimers.current.set(key, setTimeout(() => {
      copyTimers.current.delete(key)
      setCopied(prev => {
        const next = { ...prev }
        delete next[key]
        return next
      })
    }, 1500))
  }

  const copyFailed = (key: string) => copied[key] === 'denied' && (
    <div className="dwa-error">{acp.label('复制失败：浏览器拒绝了剪贴板访问。', 'Copy failed: the browser denied clipboard access.')}</div>
  )

  return (
    <div
      className={`dwa-login-strip dwa-login-strip-${variant}${variant === 'card' ? ' is-divided' : ''}`}
      role="region"
      aria-label={acp.label(`${name} 登录`, `${name} login`)}
    >
      {/* The tab names itself and the row header names the agent, so the only
          line of its own is the last-login fact. The readout's progress is NOT
          here: it lives at the right end of the tab row (`AgentRow`), because
          a line appearing above the list pushed every method down and back up
          again on each entry. */}
      {variant === 'strip' && lastAuthAt !== undefined && (
        <div className="dwa-hint">{acp.label(`上次登录：${formatLoginDate(lastAuthAt)}`, `Last login: ${formatLoginDate(lastAuthAt)}`)}</div>
      )}
      {variant === 'card' && loading && <div className="dwa-hint">{readingLoginMethodsLabel(acp)}</div>}
      {error !== undefined && <div className="dwa-error">{error}</div>}
      {!loading && methods !== undefined && methods.length === 0 && (
        program === 'doubao'
          ? <div className="dwa-hint" role="note">{acp.label(DOUBAO_CAPABILITY_COPY.loginCli.zh, DOUBAO_CAPABILITY_COPY.loginCli.en)}</div>
          : <div className="dwa-hint">{acp.label('该 agent 未提供登录方式；如需登录请查阅其官方文档。', 'This agent offers no login method; see its official docs to sign in.')}</div>
      )}
      {facts.versioned && variant === 'strip' && (
        <LoginVersionSelect
          acp={acp}
          region={region}
          detectedRegion={facts.detectedRegion}
          disabled={busyMethod !== undefined}
          onChange={next => { void acp.setAgentRegion(agentId, next) }}
        />
      )}
      {mainMethods.map(method => (
        <div key={method.id} className="dwa-login-method">
          {methodTitle(method)}
          {method.kind === 'terminal' && (
            <>
              <div className="dwa-login-command">
                <pre className="dwa-login-command-text">{loginCommandLine(method, defCommand, defArgs)}</pre>
                <button
                  type="button"
                  className="dwa-btn"
                  aria-label={acp.label('复制命令', 'Copy command')}
                  onClick={() => { void copy(`cmd:${method.id}`, loginCommandLine(method, defCommand, defArgs)) }}
                >
                  {copied[`cmd:${method.id}`] === 'copied' ? acp.label('已复制', 'Copied') : acp.label('复制', 'Copy')}
                </button>
              </div>
              {copyFailed(`cmd:${method.id}`)}
              {method.envKeys !== undefined && method.envKeys.length > 0 && (
                <div className="dwa-hint">
                  {acp.label(`登录过程使用环境变量：${method.envKeys.join(', ')}`, `The login process uses: ${method.envKeys.join(', ')}`)}
                </div>
              )}
              {terminalWindow === false ? (
                <div className="dwa-hint">
                  {acp.label('这台机器不能自动打开终端窗口：请复制上面的命令，在自己的终端里运行。', 'This machine cannot open a terminal window for you: copy the command above and run it in your own terminal.')}
                </div>
              ) : (
                <div className="dwa-login-actions">
                  <button
                    type="button"
                    className="dwa-btn dwa-btn-primary"
                    disabled={busyMethod !== undefined}
                    onClick={() => { void run(method) }}
                  >
                    {busyMethod === method.id ? acp.label('正在等待终端窗口…', 'Waiting for the terminal window…') : acp.label('在终端中运行登录', 'Run login in terminal')}
                  </button>
                  <span className="dwa-hint">
                    {busyMethod === method.id
                      ? acp.label('已打开终端窗口，请在该窗口里完成登录；关掉窗口即结束等待。', 'A terminal window is open — finish the login there; closing it ends the wait.')
                      : acp.label('会在你自己的终端窗口里完成', 'It finishes in your own terminal window')}
                  </span>
                </div>
              )}
            </>
          )}
          {method.kind === 'agent' && method.apiKeyClass !== true && (
            <div className="dwa-login-actions">
              <button
                type="button"
                className="dwa-btn dwa-btn-primary"
                disabled={busyMethod !== undefined}
                onClick={() => { void run(method) }}
              >
                {busyMethod === method.id ? acp.label('登录中…', 'Logging in…') : loginMethodText(acp, method, program).action}
              </button>
            </div>
          )}
          {method.kind === 'agent' && method.apiKeyClass === true && (
            <>
              <div className="dwa-login-note">
                <span className="dwa-hint">
                  {method.envVar === undefined
                    ? acp.label('使用 API 密钥：请按该 agent 的官方说明在其自身配置中设置', 'API key: set it in the agent’s own config per its official docs')
                    : <ApiKeyNote acp={acp} envVar={method.envVar} />}
                </span>
                {method.envVar !== undefined && (
                  <button type="button" className="dwa-btn" onClick={() => { void copy(`env:${method.id}`, method.envVar ?? '') }}>
                    {copied[`env:${method.id}`] === 'copied' ? acp.label('已复制', 'Copied') : acp.label('复制变量名', 'Copy name')}
                  </button>
                )}
              </div>
              {copyFailed(`env:${method.id}`)}
            </>
          )}
        </div>
      ))}
      {grouped && otherRegion !== undefined && otherMethods.length > 0 && (
        <LoginOtherVersions acp={acp} region={otherRegion}>
          {otherMethods.map(method => (
            <div key={method.id} className="dwa-login-method">
              {methodTitle(method)}
              {method.kind === 'agent' && method.apiKeyClass !== true && (
                <div className="dwa-login-actions">
                  <button
                    type="button"
                    className="dwa-btn"
                    disabled={busyMethod !== undefined}
                    onClick={() => { void run(method) }}
                  >
                    {busyMethod === method.id ? acp.label('登录中…', 'Logging in…') : loginMethodText(acp, method, program).action}
                  </button>
                </div>
              )}
              {method.kind === 'terminal' && (
                <>
                  <div className="dwa-login-command">
                    <pre className="dwa-login-command-text">{loginCommandLine(method, defCommand, defArgs)}</pre>
                    <button
                      type="button"
                      className="dwa-btn"
                      aria-label={acp.label('复制命令', 'Copy command')}
                      onClick={() => { void copy(`cmd:${method.id}`, loginCommandLine(method, defCommand, defArgs)) }}
                    >
                      {copied[`cmd:${method.id}`] === 'copied' ? acp.label('已复制', 'Copied') : acp.label('复制', 'Copy')}
                    </button>
                  </div>
                  {terminalWindow !== false && (
                    <div className="dwa-login-actions">
                      <button
                        type="button"
                        className="dwa-btn"
                        disabled={busyMethod !== undefined}
                        onClick={() => { void run(method) }}
                      >
                        {busyMethod === method.id ? acp.label('正在等待终端窗口…', 'Waiting for the terminal window…') : acp.label('在终端中运行登录', 'Run login in terminal')}
                      </button>
                    </div>
                  )}
                </>
              )}
              {method.kind === 'agent' && method.apiKeyClass === true && (
                <div className="dwa-hint">
                  {method.envVar === undefined
                    ? acp.label('使用 API 密钥：请按该 agent 的官方说明在其自身配置中设置', 'API key: set it in the agent’s own config per its official docs')
                    : <ApiKeyNote acp={acp} envVar={method.envVar} />}
                </div>
              )}
            </div>
          ))}
        </LoginOtherVersions>
      )}
      {variant === 'strip' && (
        <div className="dwa-hint">{acp.label('登录凭据只保存在 agent 自己的配置中。', 'Credentials stay in the agent’s own config.')}</div>
      )}
    </div>
  )
}

/**
 * The api-key sentence with the variable NAME in inline code. One
 * translatable sentence, split on the name it already contains — the two
 * halves never drift apart the way separately translated fragments would.
 */
function ApiKeyNote({ acp, envVar }: { acp: AcpStore; envVar: string }) {
  const text = acp.label(
    `使用 API 密钥：请将密钥放入环境变量 ${envVar}（在本插件之外设置）`,
    `API key: put the key in the ${envVar} environment variable (set outside this plugin)`,
  )
  const at = text.indexOf(envVar)
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <code className="dwa-login-env">{envVar}</code>
      {text.slice(at + envVar.length)}
    </>
  )
}

/**
 * The conversation-card login panel: the card variant of the same entry +
 * methods parts, with the open state lifted to the caller so the banner can
 * own the 收起 that sits in its own title row. `card` is the default for that
 * reason — see {@link LoginPanelProps.variant}.
 */
export function LoginPanel({ acp, agentId, agentName, variant = 'card', open, onOpenChange }: LoginPanelProps) {
  ensureAcpStyle()
  ensureStyle()
  const facts = useLoginFacts(acp, agentId, agentName)
  if (open) {
    return (
      <LoginMethods
        acp={acp}
        agentId={agentId}
        agentName={agentName}
        variant={variant}
      />
    )
  }
  return (
    <div className={`dwa-login-strip dwa-login-strip-${variant}`} role="region" aria-label={acp.label(`${facts.name} 登录`, `${facts.name} login`)}>
      <div className="dwa-login-actions">
        <LoginButton
          acp={acp}
          name={facts.name}
          loading={facts.loading}
          primary
          onOpen={() => { onOpenChange(true); void acp.loadAuthMethods(agentId) }}
        />
      </div>
      {facts.error !== undefined && facts.methods === undefined && <div className="dwa-error">{facts.error}</div>}
    </div>
  )
}
