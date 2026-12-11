/**
 * The login surface: `agent/auth-methods` (on-demand method probe) and
 * `agent/authenticate` (agent-kind login / terminal window).
 *
 * Design invariants (the discussion that produced this service):
 * - Methods come ONLY from `initialize.authMethods`. A live bridge's answer
 *   is cached in memory (the fork-capability pattern); a cold agent is
 *   probed only behind the user's Login click, through the `{kind:'probe'}`
 *   scope — never at boot, never at panel open.
 * - CREDENTIALS NEVER PASS THROUGH HERE. API-key-class methods get no
 *   button; the panel shows the env-var name. `authenticate` is called with
 *   a method id and NOTHING else — no `_meta` key material, ever.
 * - The terminal login runs the EXACT command the panel showed, composed
 *   here from the def + method args. `expectedCommand` is verified the same
 *   way the install pipeline verifies its line; a mismatch refuses.
 * - A successful login records ONLY `lastAuthAt` + method id on the def
 *   (strictly persisted, rolled back on failure). It never claims the agent
 *   is logged in — the protocol cannot prove that — and an auth-classified
 *   prompt failure clears the record again.
 * - The panel's login STATE is a separate, memory-only observation
 *   (`authState`, announced on `agent/exposure`): `authenticated` after a
 *   completed login or a prompt that answered without an auth refusal,
 *   `unauthenticated` after an auth refusal or a failed login attempt.
 *   The protocol has no login-state query (`initialize.authMethods` is
 *   byte-identical logged-in vs clean-home — measured), so the state is
 *   exactly as strong as the observation behind it and resets on restart;
 *   only `lastAuthAt` persists.
 * - A login completed OUTSIDE the panel (the user's own terminal) leaves
 *   no trace in either observation above, so opening the panel also asks
 *   the agent's own program (`login-probe.ts`): `authMethods` carries the
 *   verdict and folds it into the same state map. Agents without a
 *   verified status command keep the old behavior — nothing is claimed.
 */

import { AcpError } from '../impl.ts'
import type { AgentAuthenticateResult, AgentAuthMethodView, AgentAuthMethodsResult } from '../protocol.ts'
import type { AgentBridge } from './agent-bridge.ts'
import {
  authMethodViewsOf,
  displayLoginCommand,
  loginCommandParts,
  type RawAuthMethod,
} from './auth-facts.ts'
import { describeError } from './errors.ts'
import { bridgeKey } from './identity.ts'
import { probeExternalLoginState } from './login-probe.ts'
import { runLoginInWindow } from './login-terminal.ts'

/** One bridge's login entry point, as the service consumes it. */
export interface AuthBridgeFace {
  /** The agent's advertised methods from its live `initialize`, if any. */
  authMethods(): AgentAuthMethodView[] | undefined
  /** Call the agent's `authenticate` (agent-kind methods only). */
  authenticate(methodId: string): Promise<void>
}

export interface AuthServiceHost {
  defOf(agentId: string): { id: string; command: string; args?: string[]; env?: Record<string, string>; lastAuthAt?: number; lastAuthMethodId?: string } | undefined
  /** Every live bridge for the agent (any scope) — the cache read order. */
  bridgesOf(agentId: string): AuthBridgeFace[]
  /** Resolve (or create) the probe-scope bridge for a cold probe. */
  bridgeForProbe(agentId: string): AuthBridgeFace & { ensureReady(): Promise<void>; stop(): Promise<void> }
  /** Release the probe bridge after a cold probe (the catalog pattern). */
  releaseProbe(agentId: string): void
  /** Strictly persist `agents.json`; rollback is the caller's job. */
  persistAgents(strict?: boolean): void
  /** Announce the def change (`agent/exposure` + status). */
  publishCatalog(agentId: string, withStatus: boolean): void
}

/**
 * The manager-side capabilities the host assembly needs. Kept structural so
 * this module never imports `manager.ts`; the manager passes one-liner
 * closures and this factory owns the probe-bridge adaptation (live answer,
 * else last-seen cache) in ONE place.
 */
export interface AuthHostDeps {
  defOf(agentId: string): { id: string; command: string; args?: string[]; env?: Record<string, string>; lastAuthAt?: number; lastAuthMethodId?: string } | undefined
  /** Every live bridge (real instances) for one agent, any scope. */
  bridges(agentId: string): AgentBridge[]
  /** Resolve (or create) the probe-scope bridge. */
  probeBridge(agentId: string): AgentBridge
  /** Release the probe bridge after a cold probe. */
  releaseProbe(agentId: string): void
  /** Strictly persist `agents.json`. */
  persistAgents(strict?: boolean): void
  /** Announce the def change (`agent/exposure`). */
  publishCatalog(agentId: string): void
}

/**
 * Build the {@link AuthService} host from the manager's narrow deps. The
 * last-seen method cache lives INSIDE the service (it is login state, like
 * the fork-capability cache is catalog state): a bridge's live answer wins,
 * the cached copy answers after the process is released.
 */
export function createAuthService(deps: AuthHostDeps): AuthService {
  const cache = new Map<string, AgentAuthMethodView[]>()
  const service = new AuthService({
    defOf: deps.defOf,
    bridgesOf: agentId => deps.bridges(agentId).map(bridge => ({
      authMethods: () => bridge.authMethods() ?? cache.get(agentId),
      authenticate: methodId => bridge.authenticate(methodId),
    })),
    bridgeForProbe: agentId => {
      const bridge = deps.probeBridge(agentId)
      return {
        authMethods: () => bridge.authMethods() ?? cache.get(agentId),
        authenticate: methodId => bridge.authenticate(methodId),
        ensureReady: () => bridge.ensureReady(),
        stop: async () => { bridge.releaseAll('login probe done', 'idle') },
      }
    },
    releaseProbe: deps.releaseProbe,
    persistAgents: deps.persistAgents,
    publishCatalog: agentId => deps.publishCatalog(agentId),
  })
  service.noteMethods = (agentId, methods) => { cache.set(agentId, authMethodViewsOf(methods)) }
  return service
}

export class AuthService {
  /**
   * Absorb one agent's advertised methods (from any live `initialize`) into
   * the last-seen cache. Wired by {@link createAuthService} to the cache it
   * owns; a bare-constructed service (tests) keeps the no-op default.
   */
  noteMethods: (agentId: string, methods: unknown[]) => void = () => { /* cache-less service */ }

  /** Observed login states, memory-only (see the module header). Owned here
   *  for the same reason the method cache is: `broadcastExposure` reads it
   *  through the host seam, and a bare service (tests) starts empty. */
  private readonly authStates = new Map<string, 'authenticated' | 'unauthenticated'>()

  constructor(private readonly host: AuthServiceHost) {}

  /** The observed login state (`undefined` = no evidence in this run yet).
   *  Read by the catalog's exposure broadcast through the manager seam. */
  authStateOf(agentId: string): 'authenticated' | 'unauthenticated' | undefined {
    return this.authStates.get(agentId)
  }

  /** Every observed state, for the `agents/list` snapshot a fresh page (or a
   *  reconnect) restores from: change-only broadcasts never reach a client
   *  that connects after the flip, so the roster read must carry the map. */
  authStatesSnapshot(): Record<string, 'authenticated' | 'unauthenticated'> {
    return Object.fromEntries(this.authStates)
  }

  /**
   * Record one observation and announce it when it CHANGES the state. A
   * repeat of the current state is silent — a chatting agent answers a
   * prompt every turn, and an exposure frame per turn would spam the
   * settings card (and reset its seat catalog) for nothing.
   */
  noteAuthState(agentId: string, state: 'authenticated' | 'unauthenticated'): void {
    if (this.authStates.get(agentId) === state) return
    this.authStates.set(agentId, state)
    this.host.publishCatalog(agentId, false)
  }

  /** The cached methods from any live bridge, or `undefined` when none answered yet. */
  private liveMethods(agentId: string): AgentAuthMethodView[] | undefined {
    for (const bridge of this.host.bridgesOf(agentId)) {
      const methods = bridge.authMethods()
      if (methods !== undefined) return methods
    }
    return undefined
  }

  /**
   * `agent/auth-methods`: cached when a live process already answered
   * `initialize`; otherwise probe behind this click (the settings card's
   * Login gesture IS the gesture that may spawn). The probe bridge is
   * released after the read, exactly like a catalog probe.
   */
  async authMethods(agentId: string): Promise<AgentAuthMethodsResult> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    // The agent's own status probe runs first and folds into the state map:
    // a terminal login completed outside this panel must read the same as
    // one completed through it. It spawns the agent's status command —
    // bounded, read-only, and only ever behind this click.
    const external = await probeExternalLoginState(def)
    if (external !== undefined) this.noteAuthState(agentId, external)
    const cached = this.liveMethods(agentId)
    if (cached !== undefined) return { methods: cached.map(toWireMethod), ...(external === undefined ? {} : { authState: external }) }
    const probe = this.host.bridgeForProbe(agentId)
    try {
      await probe.ensureReady()
      const methods = probe.authMethods() ?? []
      return { methods: methods.map(toWireMethod), ...(external === undefined ? {} : { authState: external }) }
    } finally {
      this.host.releaseProbe(agentId)
    }
  }

  /** The methods for branching, host-side (env values intact). */
  methodsFor(agentId: string): AgentAuthMethodView[] | undefined {
    return this.liveMethods(agentId)
  }

  /**
   * `agent/authenticate`: agent-kind login through the agent's own
   * `authenticate` (ONE call, method id only — no credentials), or a terminal
   * login in a visible window running the confirmed command.
   *
   * Refusals (never a guess):
   * - a terminal method NEVER goes to `authenticate` (the contract forbids
   *   it), and an api-key-class method never gets a button at all;
   * - `expectedCommand` must equal the line composed HERE from the current
   *   def + method — a def edited since the panel rendered refuses, exactly
   *   like the install pipeline.
   */
  async authenticate(
    agentId: string,
    methodId: string,
    expectedCommand?: string,
  ): Promise<AgentAuthenticateResult> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    const resolved = await this.resolveMethods(agentId)
    const methods = resolved.methods
    const resolvedBridge = resolved.bridge
    const resolvedFromProbe = resolved.probed
    // A cold probe stays held until this round is done (S4); every exit path
    // below releases it exactly once — success, refusal, and throw alike.
    const releaseResolved = (): void => { if (resolvedFromProbe) this.host.releaseProbe(agentId) }
    const method = methods.find(candidate => candidate.id === methodId)
    if (method === undefined) {
      releaseResolved()
      throw new AcpError('unknown_auth_method', `acp: agent "${agentId}" does not offer auth method "${methodId}"`)
    }
    if (method.kind === 'agent' && method.apiKeyClass === true) {
      // No button ever reaches this call for api-key-class methods; refuse
      // anyway so a stale caller cannot push a key through `authenticate`.
      releaseResolved()
      throw new AcpError('unsupported', `acp: auth method "${methodId}" is configured with an API key in the agent's own environment; this plugin never handles keys`)
    }

    if (method.kind === 'terminal') {
      const parts = loginCommandParts(def, method, process.env)
      const command = displayLoginCommand(parts)
      // REQUIRED, not optional: a terminal login runs a command, and the one
      // rule this surface shares with the install pipeline is that nothing
      // runs that the user did not confirm verbatim. Omitting the line is a
      // refusal, never a pass.
      if (expectedCommand === undefined || expectedCommand !== command) {
        releaseResolved()
        throw new AcpError('bad_payload', 'acp: the login command changed since it was shown; review it again')
      }
      try {
        const result = await runLoginInWindow({ program: parts.program, args: parts.args, env: parts.env })
        if (result.exitCode === 0) {
          this.recordLogin(agentId, methodId)
          this.noteAuthState(agentId, 'authenticated')
          return { ok: true, methodId, command }
        }
        this.noteAuthState(agentId, 'unauthenticated')
        return { ok: false, methodId, command, error: `acp: the login command exited with code ${String(result.exitCode)}` }
      } finally {
        releaseResolved()
      }
    }

    // Agent-kind: the agent handles authentication itself. One call, method
    // id only. Its answer is an empty body — success here means "the agent
    // accepted the method", recorded as `lastAuthAt`, never as proof of a
    // live credential (an auth failure later clears it again).
    //
    // The bridge is the one `resolveMethods` just used (cold probe included):
    // releasing the probe and re-deriving a bridge here would race
    // `pruneBridge` — correctness must not depend on whether the probe holder
    // happens to be discardable yet.
    const bridge = resolvedBridge ?? this.agentBridgeFor(agentId)
    if (bridge === undefined) {
      releaseResolved()
      throw new AcpError('agent_unreachable', `acp: agent "${agentId}" is not running; start it (send a message or open its settings) before logging in`)
    }
    try {
      await bridge.authenticate(methodId)
    } catch (error) {
      this.noteAuthState(agentId, 'unauthenticated')
      return { ok: false, methodId, error: describeError(error) }
    } finally {
      releaseResolved()
    }
    this.recordLogin(agentId, methodId)
    this.noteAuthState(agentId, 'authenticated')
    return { ok: true, methodId }
  }

  /**
   * Clear the last-login record after an auth-classified prompt failure.
   * In-place + strict persist with rollback, then the exposure frame — the
   * lightweight-RPC pattern. A persistence failure restores the record
   * (memory and disk stay in agreement); the next auth failure — or the next
   * successful login/persist — retries the clear.
   */
  clearLastAuth(agentId: string): void {
    // The state observation and the persisted record are twins: an auth
    // refusal clears BOTH, so the panel cannot keep showing 已登录 on the
    // strength of an earlier login the agent has just disowned. The state
    // flip announces even when there is no record to clear (a refusal after
    // a prompt-earned `authenticated`); a persist failure below restores
    // BOTH halves, and the next refusal re-clears both.
    const previousState = this.authStates.get(agentId)
    this.noteAuthState(agentId, 'unauthenticated')
    const def = this.host.defOf(agentId)
    if (def === undefined || def.lastAuthAt === undefined) return
    const previousAt = def.lastAuthAt
    const previousMethod = def.lastAuthMethodId
    delete def.lastAuthAt
    delete def.lastAuthMethodId
    try {
      this.host.persistAgents(true)
    } catch {
      // The write did not land: disk still carries the old fact. Restore it
      // AND the state half — otherwise the next broadcast would pair the
      // restored (disowned) date back with `authenticated` and resurrect
      // 已登录 for a login the agent just refused. Memory and disk agree;
      // the next auth failure (or login) retries the clear.
      def.lastAuthAt = previousAt
      if (previousMethod !== undefined) def.lastAuthMethodId = previousMethod
      if (previousState !== undefined) this.noteAuthState(agentId, previousState)
      else this.authStates.delete(agentId)
      this.host.publishCatalog(agentId, false)
      return
    }
    this.host.publishCatalog(agentId, false)
  }

  private recordLogin(agentId: string, methodId: string): void {
    const def = this.host.defOf(agentId)
    if (def === undefined) return
    const previousAt = def.lastAuthAt
    const previousMethod = def.lastAuthMethodId
    def.lastAuthAt = Date.now()
    def.lastAuthMethodId = methodId
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previousAt === undefined) delete def.lastAuthAt
      else def.lastAuthAt = previousAt
      if (previousMethod === undefined) delete def.lastAuthMethodId
      else def.lastAuthMethodId = previousMethod
      // The login itself SUCCEEDED — only the bookkeeping write failed.
      // Reporting the login as failed would tell the user to retry a login
      // that already worked; the next prompt's evidence (or refusal) will
      // re-derive the state anyway, and the next successful persist retries
      // the date. Log it and keep going: the caller still notes the state.
      console.error(`[dsh-ntr] acp: login for "${agentId}" succeeded but recording lastAuthAt failed: ${describeError(error)}`)
      return
    }
    this.host.publishCatalog(agentId, false)
  }

  private agentBridgeFor(agentId: string): AuthBridgeFace | undefined {
    return this.host.bridgesOf(agentId).find(bridge => bridge.authMethods() !== undefined)
      ?? this.host.bridgesOf(agentId)[0]
  }

  /**
   * Resolve the method list AND the bridge that answered it. A cold probe's
   * bridge stays alive for the caller (`probed: true` — the caller releases
   * it once the login round is done); releasing it here and re-deriving a
   * bridge later races `pruneBridge` (S4).
   */
  private async resolveMethods(agentId: string): Promise<{
    methods: AgentAuthMethodView[]
    bridge: AuthBridgeFace | undefined
    probed: boolean
  }> {
    const cached = this.liveMethods(agentId)
    if (cached !== undefined) {
      return { methods: cached, bridge: this.agentBridgeFor(agentId), probed: false }
    }
    const probe = this.host.bridgeForProbe(agentId)
    try {
      await probe.ensureReady()
    } catch (error) {
      // A failed start owns nothing past the handshake: release the holder now
      // instead of leaving it for the idle reap to find (review nit).
      this.host.releaseProbe(agentId)
      throw error
    }
    return { methods: probe.authMethods() ?? [], bridge: probe, probed: true }
  }
}

/**
 * The wire half of a method view: `envValues` stripped (names only). Built
 * field-by-field so a future host-only field cannot leak by accident.
 */
export function toWireMethod(method: AgentAuthMethodView): AgentAuthMethodView {
  return {
    id: method.id,
    name: method.name,
    ...(method.description !== undefined ? { description: method.description } : {}),
    kind: method.kind,
    ...(method.args !== undefined ? { args: [...method.args] } : {}),
    ...(method.envKeys !== undefined ? { envKeys: [...method.envKeys] } : {}),
    ...(method.envVar !== undefined ? { envVar: method.envVar } : {}),
    ...(method.apiKeyClass === true ? { apiKeyClass: true } : {}),
  }
}

/** Re-export for the bridge's initialize handling (raw wire → views). */
export { authMethodViewsOf }
export type { RawAuthMethod }
