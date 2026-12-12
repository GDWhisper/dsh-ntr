/**
 * The login surface's read/write path, lifted out of `AcpStore`: probe an
 * agent's advertised auth methods (`agent/auth-methods`), run one login
 * (`agent/authenticate`) and log the agent out (`agent/auth-logout`). Every
 * one of them is a settings-page or conversation-card gesture — a probe can
 * start the agent process, so it only ever runs behind the user's entry into
 * the login surface (the settings row's「登录」tab, the conversation card's
 * 登录 click), never on panel open or boot.
 *
 * Failure wording lands in `authErrors` (rendered beside the login entry):
 * `notice` alone is not enough, because it lives at the top of the settings
 * panel while the conversation card sits in another surface entirely. A
 * logout failure is the exception: it is returned to the confirm popover that
 * started it, so it never shows up next to a login entry the user did not
 * touch.
 */

import type { AgentAuthenticateReason, AgentAuthenticateResult, AgentAuthLogoutReason, AgentAuthLogoutResult, AgentAuthMethodView, AgentAuthMethodsResult } from '../../protocol.ts'
import type { UiState } from './state.ts'

/** What the auth service needs from the store, injected. */
export interface AuthHost {
  /** The `/acp` RPC face (the store's own `call`, code-preserving errors included). */
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  /** Commit one snapshot patch and notify listeners — the store's single writer. */
  mutate(patch: Partial<UiState>): void
  /** The current snapshot (reads only). */
  state(): UiState
  /** The store's locale-bound label resolver (a stable reference across renders). */
  label(zh: string, en: string): string
  /** Re-read the roster after a write landed (the login date rides `agent/exposure`). */
  resync(): Promise<void>
}

export class AuthService {
  /**
   * Monotonic read generation per agent. The settings row and the
   * conversation card can both ask for the same agent's methods; without
   * this, an older answer landing last would overwrite the newer methods /
   * detected release and clear `loadingAuthMethods` while the newer read is
   * still in flight. Only the newest generation may write the snapshot.
   */
  private readonly readGeneration = new Map<string, number>()

  constructor(private readonly host: AuthHost) {}

  /**
   * Probe one agent's login methods. The host ALWAYS re-runs this readout
   * (methods from its live cache, plus the agent's own status probe — a
   * login completed in the user's own terminal since the last open must be
   * seen, which a cached answer would hide forever). An older host half
   * answers `unsupported`, which lands in `authErrors` and hides nothing
   * else — the panel simply has no login entry to offer.
   */
  async loadAuthMethods(agentId: string): Promise<AgentAuthMethodView[]> {
    const generation = (this.readGeneration.get(agentId) ?? 0) + 1
    this.readGeneration.set(agentId, generation)
    const current = this.host.state()
    this.host.mutate({
      loadingAuthMethods: { ...current.loadingAuthMethods, [agentId]: true },
      authErrors: this.clearAuthError(agentId),
    })
    try {
      const result = await this.host.call<AgentAuthMethodsResult>('agent/auth-methods', { agentId })
      // A newer read for the same agent owns the snapshot now; the caller
      // still gets its own answer, but nothing here may write state.
      if (this.readGeneration.get(agentId) !== generation) return result.methods
      const now = this.host.state()
      // The follow-release evidence is fully replaced on every read: a host
      // that now answers "no detection" must not keep grouping by a stale
      // release the user has since reconfigured.
      const detected = { ...now.authDetectedRegions }
      if (result.detectedRegion === undefined) delete detected[agentId]
      else detected[agentId] = result.detectedRegion
      this.host.mutate({
        authMethods: { ...now.authMethods, [agentId]: result.methods },
        loadingAuthMethods: { ...now.loadingAuthMethods, [agentId]: false },
        authDetectedRegions: detected,
        // The host's own status probe verdict (a login completed in the
        // user's own terminal): fold it in like an exposure flip. Absent
        // (no probe recipe, or it failed) leaves the existing state alone.
        ...(result.authState === undefined ? {} : { authStates: { ...now.authStates, [agentId]: result.authState } }),
        // Same rule for the terminal-window capability: only an explicit
        // answer moves it, so an older host half keeps the button.
        ...(result.terminalWindow === undefined ? {} : { authTerminalWindow: { ...now.authTerminalWindow, [agentId]: result.terminalWindow } }),
        // And for the release classification: only an explicit `true` turns the
        // version selector on, so an older host half (which never sends the
        // field) shows the flat list it has always shown.
        ...(result.versioned === undefined ? {} : { authVersioned: { ...now.authVersioned, [agentId]: result.versioned } }),
      })
      return result.methods
    } catch (error) {
      // A stale failure says nothing about the newest request: do not write
      // its error or clear the loading flag the newer read still owns.
      if (this.readGeneration.get(agentId) !== generation) return []
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/auth-methods')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用登录功能。', 'Host running older version. Please restart dsh web to enable login.')
        : msg
      const now = this.host.state()
      this.host.mutate({
        loadingAuthMethods: { ...now.loadingAuthMethods, [agentId]: false },
        authErrors: { ...now.authErrors, [agentId]: notice },
      })
      return []
    }
  }

  /**
   * Run one login method. `expectedCommand` is the exact line the panel
   * showed for terminal methods — the host re-resolves and refuses a
   * different one, so a stale card cannot run a changed command silently.
   * A successful login lands `lastAuthAt` on the definition host-side; the
   * resync pulls the fresh roster (with the date) into the panel.
   */
  async authenticate(agentId: string, methodId: string, expectedCommand?: string): Promise<AgentAuthenticateResult> {
    try {
      const result = await this.host.call<AgentAuthenticateResult>('agent/authenticate', {
        agentId,
        methodId,
        ...(expectedCommand === undefined ? {} : { command: expectedCommand }),
      })
      if (result.ok) {
        const now = this.host.state()
        this.host.mutate({ authErrors: this.clearAuthError(agentId, now) })
        void this.host.resync()
      } else {
        const now = this.host.state()
        this.host.mutate({
          authErrors: { ...now.authErrors, [agentId]: this.failureText(result.reason, result.error) },
        })
      }
      return result
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/authenticate')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用登录功能。', 'Host running older version. Please restart dsh web to enable login.')
        : this.refusalText((error as { code?: string }).code) ?? msg
      const now = this.host.state()
      this.host.mutate({
        authErrors: { ...now.authErrors, [agentId]: notice },
      })
      return { ok: false, methodId, error: notice }
    }
  }

  /**
   * Log the agent out (`agent/auth-logout`). `expectedCommand` is the exact
   * line the confirm step showed for the terminal path — the host refuses a
   * different one, and refuses outright when the agent has no verified
   * logout. Only a successful logout moves anything host-side (the observed
   * state flips through `agent/exposure`, the record is cleared); a failure
   * comes back as one sentence for the confirm popover, and `authErrors` stay
   * untouched — that row belongs to the login entry.
   */
  async logoutAgent(agentId: string, expectedCommand?: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const result = await this.host.call<AgentAuthLogoutResult>('agent/auth-logout', {
        agentId,
        ...(expectedCommand === undefined ? {} : { command: expectedCommand }),
      })
      if (result.ok) {
        void this.host.resync()
        return { ok: true }
      }
      // A refusal or a failed attempt can also change WHAT this agent offers
      // (the host re-checks the capability on a probe bridge), so the roster
      // is re-read either way — otherwise a withdrawn entry would stay on
      // screen as a button that can only fail.
      void this.host.resync()
      return { ok: false, error: this.logoutFailureText(result.reason, result.error) }
    } catch (error) {
      void this.host.resync()
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/auth-logout')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用退出登录。', 'Host running older version. Please restart dsh web to enable logout.')
        : this.logoutRefusalText((error as { code?: string }).code) ?? msg
      return { ok: false, error: notice }
    }
  }

  /**
   * The panel's sentence for a logout attempt that RAN and failed. Same
   * division as the login surface: the host owns the cause (`reason`), this
   * surface owns the wording.
   */
  private logoutFailureText(reason: AgentAuthLogoutReason | undefined, error: string | undefined): string {
    const label = this.host.label
    switch (reason) {
      case 'exit-code':
        return label('退出没有完成：退出命令返回了失败，终端窗口已关闭。', 'The logout did not finish: the command reported a failure and the terminal window is closed.')
      case 'timeout':
        return label('等待退出窗口超时，已关闭该窗口。请重试。', 'Timed out waiting for the logout window, which was closed. Please try again.')
      case 'window-closed':
        return label('退出窗口已关闭，退出登录没有完成。', 'The logout window was closed before the logout finished.')
      case 'window-unsupported':
        return label('没能打开终端窗口，退出登录没有执行。', 'Could not open a terminal window, so the logout did not run.')
      case 'agent-refused':
        return error === undefined || error === ''
          ? label('agent 拒绝了这次退出登录。', 'The agent refused this logout.')
          : label(`agent 拒绝了这次退出登录：${error}`, `The agent refused this logout: ${error}`)
      case 'still-authenticated':
        return label('退出命令已执行，但 agent 仍报告有已保存的登录；本次没有清除任何登录记录。', 'The logout command ran, but the agent still reports a stored login; nothing was cleared.')
      case 'verify-unavailable':
        return label('退出命令已执行，但这次没能向 agent 核实登录状态；本次没有清除任何登录记录。', 'The logout command ran, but the agent\'s login state could not be verified this time; nothing was cleared.')
      default:
        return error ?? label('退出登录失败。', 'Logout failed.')
    }
  }

  /** The panel's sentence for a logout REFUSAL (an RPC error: nothing ran). */
  private logoutRefusalText(code: string | undefined): string | undefined {
    const label = this.host.label
    switch (code) {
      case 'command_changed':
        return label('退出命令已变化，请重新确认命令后再试。', 'The logout command changed. Review it again before retrying.')
      case 'unsupported':
        return label('这个 agent 没有可用的退出登录方式。', 'This agent has no verified logout.')
      case 'unknown_agent':
        return label('这个 agent 的配置已经不存在。', 'This agent is no longer configured.')
      default:
        return undefined
    }
  }

  /**
   * The panel's sentence for an attempt that RAN and failed. The host owns
   * the cause (`reason`), this surface owns the wording; the host's own
   * `error` is shown only where the agent's words are the fact (an agent-kind
   * refusal) or when the host half is too old to classify anything.
   */
  private failureText(reason: AgentAuthenticateReason | undefined, error: string | undefined): string {
    const label = this.host.label
    switch (reason) {
      case 'exit-code':
        return label('登录没有完成：登录命令返回了失败，终端窗口已关闭。', 'The login did not finish: the command reported a failure and the terminal window is closed.')
      case 'timeout':
        return label('等待登录窗口超时，已关闭该窗口。请重新登录。', 'Timed out waiting for the login window, which was closed. Please log in again.')
      case 'window-closed':
        return label('登录窗口已关闭，登录没有完成。请重新登录。', 'The login window was closed before the login finished. Please log in again.')
      case 'window-unsupported':
        return label('没能打开终端窗口。请复制上面的命令，在自己的终端里运行。', 'Could not open a terminal window. Copy the command above and run it in your own terminal.')
      case 'agent-refused':
        return error === undefined || error === ''
          ? label('agent 拒绝了这次登录。', 'The agent refused this login.')
          : label(`agent 拒绝了这次登录：${error}`, `The agent refused this login: ${error}`)
      default:
        return error ?? label('登录失败。', 'Login failed.')
    }
  }

  /**
   * The panel's sentence for a REFUSAL (an RPC error: nothing ran). Returns
   * `undefined` for anything it does not recognise, so the host's own
   * message reaches the user instead of a guess.
   */
  private refusalText(code: string | undefined): string | undefined {
    const label = this.host.label
    switch (code) {
      case 'command_changed':
        return label('登录命令已变化，请重新打开登录面板，确认命令后再试。', 'The login command changed. Reopen the login panel and review it again.')
      case 'unknown_auth_method':
        return label('这个 agent 已不再提供这种登录方式，请重新打开登录面板。', 'This agent no longer offers that login method. Reopen the login panel.')
      case 'agent_unreachable':
        return label('这个 agent 没有在运行：先发一条消息或打开它的设置，再登录。', 'This agent is not running: send it a message or open its settings first.')
      case 'unknown_agent':
        return label('这个 agent 的配置已经不存在。', 'This agent is no longer configured.')
      default:
        return undefined
    }
  }

  private clearAuthError(agentId: string, from?: UiState): Record<string, string> {
    const source = (from ?? this.host.state()).authErrors
    if (source[agentId] === undefined) return source
    const next = { ...source }
    delete next[agentId]
    return next
  }
}
