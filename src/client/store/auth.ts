/**
 * The login surface's read/write path, lifted out of `AcpStore`: probe an
 * agent's advertised auth methods (`agent/auth-methods`) and run one login
 * (`agent/authenticate`). Every one of them is a settings-page or
 * conversation-card gesture — a probe can start the agent process, so it
 * only ever runs behind the user's Login click, never on panel open or boot.
 *
 * Failure wording lands in `authErrors` (rendered beside the login entry):
 * `notice` alone is not enough, because it lives at the top of the settings
 * panel while the conversation card sits in another surface entirely.
 */

import type { AgentAuthenticateResult, AgentAuthMethodView, AgentAuthMethodsResult } from '../../protocol.ts'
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
    const current = this.host.state()
    this.host.mutate({
      loadingAuthMethods: { ...current.loadingAuthMethods, [agentId]: true },
      authErrors: this.clearAuthError(agentId),
    })
    try {
      const result = await this.host.call<AgentAuthMethodsResult>('agent/auth-methods', { agentId })
      const now = this.host.state()
      this.host.mutate({
        authMethods: { ...now.authMethods, [agentId]: result.methods },
        loadingAuthMethods: { ...now.loadingAuthMethods, [agentId]: false },
        // The host's own status probe verdict (a login completed in the
        // user's own terminal): fold it in like an exposure flip. Absent
        // (no probe recipe, or it failed) leaves the existing state alone.
        ...(result.authState === undefined ? {} : { authStates: { ...now.authStates, [agentId]: result.authState } }),
      })
      return result.methods
    } catch (error) {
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
          authErrors: { ...now.authErrors, [agentId]: result.error ?? 'acp: login failed' },
        })
      }
      return result
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const notice = msg.includes('unknown endpoint agent/authenticate')
        ? this.host.label('宿主服务运行着旧版本代码，请在终端重启 dsh web 服务以启用登录功能。', 'Host running older version. Please restart dsh web to enable login.')
        : msg
      const now = this.host.state()
      this.host.mutate({
        authErrors: { ...now.authErrors, [agentId]: notice },
      })
      return { ok: false, methodId, error: notice }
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
