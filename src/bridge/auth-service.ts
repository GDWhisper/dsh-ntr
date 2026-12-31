/**
 * The login surface: `agent/auth-methods` (on-demand method probe),
 * `agent/authenticate` (agent-kind login / terminal window) and
 * `agent/auth-logout` (ACP `logout` / a verified CLI logout command).
 *
 * Design invariants (the discussion that produced this service):
 * - Methods come ONLY from `initialize.authMethods`. A live bridge's answer
 *   is cached in memory (the fork-capability pattern); a cold agent is
 *   probed only behind the user's entry into the login surface (the settings
 *   row's「登录」tab, the conversation card's 登录 click), through the
 *   `{kind:'probe'}` scope — never at boot, never at panel open.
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
 * - Logout only ever runs a VERIFIED path: the agent's own ACP `logout`
 *   capability, or a CLI command measured end to end (`logout-recipe.ts`).
 *   The terminal path verifies with the agent's own status probe before
 *   clearing anything, so a still-stored credential never costs the record.
 * - The panel's login STATE is a separate, memory-only observation
 *   (`authState`, announced on `agent/exposure`): `authenticated` after a
 *   completed login or a prompt that answered without an auth refusal,
 *   `unauthenticated` after an auth refusal, an agent-kind login refusal,
 *   or a terminal login failure the agent's own status probe confirms is
 *   signed out (a probe that cannot answer keeps a prior `authenticated`).
 *   The standard ACP handshake has no login-state query
 *   (`initialize.authMethods` is byte-identical logged-in vs clean-home —
 *   measured), so the state is exactly as strong as the observation behind it
 *   and resets on restart; only `lastAuthAt` persists. CodeBuddy's private
 *   read-only `_codebuddy.ai/getUserInfo` extension is the one exception: it
 *   answers whether an account is present, and the host parses only that
 *   presence.
 * - A login completed OUTSIDE the panel (the user's own terminal) leaves
 *   no trace in either observation above, so opening the panel also asks
 *   the agent's own program (`login-probe.ts`) or, for CodeBuddy, the private
 *   ACP extension (`impl/codebuddy-auth.ts`): `authMethods` carries the
 *   verdict and folds it into the same state map. Agents without either
 *   verified probe keep the old behavior — nothing is claimed.
 */

import { AcpError } from '../impl.ts'
import { configuredProgramKey, type AcpAuthRegion, type AgentAuthenticateReason, type AgentAuthenticateResult, type AgentAuthLogoutResult, type AgentAuthMethodView, type AgentAuthMethodsResult, type AgentLogoutView } from '../protocol.ts'
import type { AgentBridge } from './agent-bridge.ts'
import {
  authMethodRegionsVersioned,
  authMethodViewsOf,
  displayLoginCommand,
  loginCommandParts,
  type RawAuthMethod,
} from './auth-facts.ts'
import { describeError } from './errors.ts'
import { bridgeKey } from './identity.ts'
import { codebuddyAuthStateFrom } from './codebuddy-auth.ts'
import type { AgentRequest } from './codebuddy-ask.ts'
import { probeExternalLoginState, loginProbeSpecOf, type LoginProbeDef } from './login-probe.ts'
import { runLoginInWindow, type LoginWindowOptions, type LoginWindowResult } from './login-terminal.ts'
import { displayLogoutCommand, logoutCommandParts, logoutRecipeOf } from './logout-recipe.ts'
import { detectCodebuddyRegion } from './region-probe.ts'

/** One bridge's login entry point, as the service consumes it. */
export interface AuthBridgeFace {
  /** The agent's advertised methods from its live `initialize`, if any. */
  authMethods(): AgentAuthMethodView[] | undefined
  /** Call the agent's `authenticate` (agent-kind methods only). */
  authenticate(methodId: string): Promise<void>
  /** Whether the live `initialize` declared ACP `logout` (`undefined` = not answered yet). */
  logoutSupported(): boolean | undefined
  /** Call the agent's ACP `logout`. */
  logout(): Promise<void>
  /**
   * The bridge's narrow extension channel. The auth service uses it for
   * CodeBuddy's private read-only login-state probe; absent / `undefined`
   * means no evidence (another program, an older build, or a closed bridge).
   */
  agentRequest?(): AgentRequest | undefined
}

export interface AuthServiceHost {
  defOf(agentId: string): { id: string; command: string; args?: string[]; env?: Record<string, string>; region?: AcpAuthRegion; lastAuthAt?: number; lastAuthMethodId?: string } | undefined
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
  /** Open the terminal window (injected by tests; the real console otherwise). */
  runInWindow?(options: LoginWindowOptions): Promise<LoginWindowResult>
  /** Ask the agent's own program whether the user is signed in (injected by tests). */
  probeLoginState?(def: LoginProbeDef): Promise<'authenticated' | 'unauthenticated' | undefined>
}

/**
 * The manager-side capabilities the host assembly needs. Kept structural so
 * this module never imports `manager.ts`; the manager passes one-liner
 * closures and this factory owns the probe-bridge adaptation (live answer,
 * else last-seen cache) in ONE place.
 */
export interface AuthHostDeps {
  defOf(agentId: string): { id: string; command: string; args?: string[]; env?: Record<string, string>; region?: AcpAuthRegion; lastAuthAt?: number; lastAuthMethodId?: string } | undefined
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
      logoutSupported: () => bridge.logoutSupported(),
      logout: () => bridge.logout(),
      agentRequest: () => bridge.agentRequest(),
    })),
    bridgeForProbe: agentId => {
      const bridge = deps.probeBridge(agentId)
      return {
        authMethods: () => bridge.authMethods() ?? cache.get(agentId),
        authenticate: methodId => bridge.authenticate(methodId),
        logoutSupported: () => bridge.logoutSupported(),
        logout: () => bridge.logout(),
        agentRequest: () => bridge.agentRequest(),
        ensureReady: () => bridge.ensureReady(),
        stop: async () => { bridge.releaseAll('login probe done', 'idle') },
      }
    },
    releaseProbe: deps.releaseProbe,
    persistAgents: deps.persistAgents,
    publishCatalog: agentId => deps.publishCatalog(agentId),
  })
  // The cached copy is built with the def too, so a released agent's methods
  // keep their release classification (and the panel's version selector stays
  // usable) after the process that advertised them is gone.
  service.noteMethods = (agentId, methods) => { cache.set(agentId, authMethodViewsOf(methods, deps.defOf(agentId))) }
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

  /**
   * Last known ACP logout capability per agent, memory-only (the fork-
   * capability pattern): a live `initialize` answers it, the cached answer
   * keeps the panel's entry alive after the process is released, and it
   * resets on restart.
   */
  private readonly logoutCapabilities = new Map<string, boolean>()

  /**
   * In-flight `authMethods` reads per agent. The settings row and the
   * conversation card can probe the same agent at once; they share one cold
   * probe bridge, and the first caller's `releaseProbe` must not tear it down
   * while the second is still asking it.
   */
  private readonly authMethodsReads = new Map<string, Promise<AgentAuthMethodsResult>>()

  constructor(private readonly host: AuthServiceHost) {}

  /** Open the terminal window: the injected one, else the real console. */
  private runWindow(options: LoginWindowOptions): Promise<LoginWindowResult> {
    return (this.host.runInWindow ?? runLoginInWindow)(options)
  }

  /** The agent's own status probe: the injected one, else the real spawn. */
  private probeLoginState(def: LoginProbeDef): Promise<'authenticated' | 'unauthenticated' | undefined> {
    return (this.host.probeLoginState ?? probeExternalLoginState)(def)
  }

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
   * `initialize`; otherwise probe behind this request (entering the settings
   * row's「登录」tab or clicking 登录 on the conversation card IS the gesture
   * that may spawn). The probe bridge is released after the read, exactly
   * like a catalog probe. Concurrent reads for one agent share the first one.
   */
  async authMethods(agentId: string): Promise<AgentAuthMethodsResult> {
    const inFlight = this.authMethodsReads.get(agentId)
    if (inFlight !== undefined) return inFlight
    const read = this.readAuthMethods(agentId)
    this.authMethodsReads.set(agentId, read)
    try {
      return await read
    } finally {
      if (this.authMethodsReads.get(agentId) === read) this.authMethodsReads.delete(agentId)
    }
  }

  /** The body of one coalesced `authMethods` read. */
  private async readAuthMethods(agentId: string): Promise<AgentAuthMethodsResult> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    // The agent's own status probe runs first and folds into the state map:
    // a terminal login completed outside this panel must read the same as
    // one completed through it. It spawns the agent's status command —
    // bounded, read-only, and only ever behind this request.
    const external = await this.probeLoginState(def)
    if (external !== undefined) this.noteAuthState(agentId, external)
    // CodeBuddy is the one agent with a read-only ACP login-state extension
    // (`_codebuddy.ai/getUserInfo`). Ask a live bridge first; a cold read asks
    // the probe bridge below, after it has initialized. The bridge returns a
    // verdict only — account fields and tokens never reach this service.
    let authState = external
    let liveVerdict = false
    const codebuddy = this.isCodebuddy(def)
    if (codebuddy) {
      // One read per live bridge, concurrently: an unresponsive first bridge
      // must not add its whole timeout before the next idle one answers.
      const verdicts = await Promise.all(
        this.host.bridgesOf(agentId).map(bridge => codebuddyAuthStateFrom(bridge.agentRequest?.())),
      )
      const verdict = verdicts.find(value => value !== undefined)
      if (verdict !== undefined) {
        liveVerdict = true
        authState = verdict
        this.noteAuthState(agentId, verdict)
      }
    }
    // 「跟随」 means the release the agent is actually on, so the host reads it
    // from the agent's own settings / environment cache. This is sent even
    // when an explicit `def.region` exists: the panel prefers that preference,
    // but switching back to 「跟随」 in the same tab must have the evidence
    // already in hand instead of waiting for the next tab entry.
    const detectedRegion = await detectCodebuddyRegion(def)
    const answer = (methods: AgentAuthMethodView[]): AgentAuthMethodsResult => ({
      methods: methods.map(toWireMethod),
      ...(authState === undefined ? {} : { authState }),
      // A fact about THIS host process, not about the agent: `login-terminal.ts`
      // opens a visible console on Windows only. Stamped here so the panel can
      // withhold a button that could only fail.
      terminalWindow: process.platform === 'win32',
      // Whether these methods carry a release classification: the panel shows
      // its version selector only when the host really knows this program
      // (`authMethodRegionsVersioned`), never on a guess.
      versioned: authMethodRegionsVersioned(def),
      ...(detectedRegion === undefined ? {} : { detectedRegion }),
    })
    const cached = this.liveMethods(agentId)
    // A parked/stopped bridge can still serve the cached method list, but the
    // cache is not evidence that a live process answered the state probe.
    // Only a live verdict lets CodeBuddy skip the probe.
    if (cached !== undefined && (!codebuddy || liveVerdict)) return answer(cached)
    const probe = this.host.bridgeForProbe(agentId)
    try {
      await probe.ensureReady()
      if (codebuddy) {
        const verdict = await codebuddyAuthStateFrom(probe.agentRequest?.())
        if (verdict !== undefined) {
          authState = verdict
          this.noteAuthState(agentId, verdict)
        }
      }
      return answer(probe.authMethods() ?? cached ?? [])
    } finally {
      this.host.releaseProbe(agentId)
    }
  }

  /** CodeBuddy (either binary name) is the only program with the ACP state extension. */
  private isCodebuddy(def: { command: string }): boolean {
    const program = configuredProgramKey(def.command)
    return program === 'codebuddy' || program === 'cbc'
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
   *
   * A refusal THROWS (nothing ran, and the caller must not read it as a
   * failed login); an attempt that ran and failed returns `ok: false` with a
   * `reason` the panel turns into its own sentence.
   */
  async authenticateAgent(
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
        // Its own code, not `bad_payload`: the dispatch layer answers
        // `bad_payload` for a malformed payload too, and the panel has to
        // tell "the command you confirmed is no longer the one I would run"
        // apart from "your request was not well-formed".
        throw new AcpError('command_changed', 'acp: the login command changed since it was shown; review it again')
      }
      // The window itself is the ONLY thing this try covers: a login that ran
      // and failed is a result, while a window that never opened is a cause
      // with nothing behind it — so no login state is noted for it. The
      // bookkeeping below stays OUTSIDE it, or a broadcast that throws after
      // a successful login would be reported as a window that never opened.
      let result: Awaited<ReturnType<typeof runLoginInWindow>>
      try {
        result = await this.runWindow({ program: parts.program, args: parts.args, env: parts.env })
      } catch (error) {
        releaseResolved()
        return { ok: false, methodId, command, error: describeError(error), reason: 'window-unsupported' }
      }
      try {
        if (result.exitCode === 0) {
          this.recordLogin(agentId, methodId)
          this.noteAuthState(agentId, 'authenticated')
          return { ok: true, methodId, command }
        }
        // A failed attempt proves the attempt did not succeed — NOT that a
        // previously stored credential is gone. The user may have closed the
        // window on an agent that was already signed in (the reported case),
        // or cancelled an account switch; closing a Windows console can also
        // report a non-zero code without the agent ever saying no. Ask the
        // agent's own status command (the evidence `authMethods` reads and
        // `auth-logout` verifies with) and let its verdict own the state.
        // When it cannot answer, the old fallback applies — except that a
        // known `authenticated` stands: a failed attempt does not disprove
        // the earlier observation.
        const verdict = await this.probeLoginState(def)
        if (verdict !== undefined) this.noteAuthState(agentId, verdict)
        else if (this.authStateOf(agentId) !== 'authenticated') this.noteAuthState(agentId, 'unauthenticated')
        return {
          ok: false,
          methodId,
          command,
          error: `acp: the login command exited with code ${String(result.exitCode)}`,
          reason: terminalFailureReason(result),
        }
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
      return { ok: false, methodId, error: describeError(error), reason: 'agent-refused' }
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

  /**
   * The logout entry one agent offers, or `undefined` when it has no VERIFIED
   * path (the panel then renders none). An ACP capability learned from a live
   * `initialize` wins; the CLI recipe needs the window mechanism, which is
   * Windows-only by design.
   */
  logoutViewOf(def: { id: string; command: string }): AgentLogoutView | undefined {
    if (this.absorbLogoutCapability(def.id)) return { kind: 'acp' }
    if (process.platform !== 'win32' || logoutRecipeOf(def) === undefined) return undefined
    return { kind: 'terminal', command: displayLogoutCommand(logoutCommandParts(def, process.env)) }
  }

  /**
   * Record a login the host observed OUTSIDE `authenticateAgent` (Doubao's
   * panel-driven QR flow, `src/bridge/doubao-login-service.ts`, completes via
   * its own child process). Identical bookkeeping to a panel login: the
   * durable `lastAuthAt` + method id and the observed `authenticated` state.
   */
  noteLoginCompleted(agentId: string, methodId: string): void {
    if (this.host.defOf(agentId) === undefined) return
    this.recordLogin(agentId, methodId)
    this.noteAuthState(agentId, 'authenticated')
  }

  /**
   * `agent/auth-logout`: log the agent out through the path `logoutViewOf`
   * advertised. Like the login surface, a REFUSAL throws (nothing ran) and an
   * attempt that ran and failed returns `ok: false` with a `reason`.
   *
   * The terminal path runs exactly the line the panel showed (`expectedCommand`
   * is REQUIRED — nothing runs that the user did not confirm verbatim) and is
   * verified afterwards by the agent's own status probe: a command that
   * exited 0 while a credential is still stored (the user picked another
   * account, or cancelled the picker) clears NOTHING here, and neither does a
   * probe that did not answer at all (`verify-unavailable`).
   *
   * The path itself must still be the one that was confirmed: a confirmed
   * terminal line against an agent that now declares ACP logout is refused
   * (`command_changed`) rather than silently taking the other route.
   */
  async logoutAgent(agentId: string, expectedCommand?: string): Promise<AgentAuthLogoutResult> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (this.absorbLogoutCapability(agentId)) {
      // The panel confirmed a TERMINAL line, but this agent now logs out over
      // ACP: the line the user approved would never run. Refuse instead of
      // silently taking a different action than the one that was confirmed.
      if (expectedCommand !== undefined) {
        throw new AcpError('command_changed', 'acp: this agent now logs out through its own ACP logout; the confirmed terminal command will not run')
      }
      return await this.logoutViaAgent(agentId)
    }
    if (logoutRecipeOf(def) === undefined) {
      throw new AcpError('unsupported', `acp: agent "${agentId}" has no verified logout: it declares no ACP logout capability and its program has no measured logout command`)
    }
    if (process.platform !== 'win32') {
      throw new AcpError('unsupported', 'acp: running a logout command in a terminal window is only supported on Windows')
    }
    const parts = logoutCommandParts(def, process.env)
    const command = displayLogoutCommand(parts)
    if (expectedCommand === undefined || expectedCommand !== command) {
      throw new AcpError('command_changed', 'acp: the logout command changed since it was shown; review it again')
    }
    let result: LoginWindowResult
    try {
      result = await this.runWindow({ program: parts.program, args: parts.args, env: parts.env })
    } catch (error) {
      return { ok: false, kind: 'terminal', command, error: describeError(error), reason: 'window-unsupported' }
    }
    if (result.exitCode !== 0) {
      // Nothing was cleared: a logout that failed leaves the login as it was,
      // so neither the record nor the observed state may move.
      return { ok: false, kind: 'terminal', command, error: `acp: the logout command exited with code ${String(result.exitCode)}`, reason: terminalFailureReason(result) }
    }
    // Verification, when this agent HAS a status probe: an answer is the only
    // thing that may clear the record. `undefined` (binary missing, non-zero
    // exit, timeout, unreadable output) is absence of evidence, NOT evidence
    // of absence — trusting the exit code there would clear a record for a
    // login that may still be stored. An agent with NO probe recipe at all is
    // taken at its word (the exit code is all there is).
    if (loginProbeSpecOf(def) !== undefined) {
      const verdict = await this.probeLoginState(def)
      if (verdict === 'authenticated') {
        return { ok: false, kind: 'terminal', command, error: 'acp: the logout command finished, but the agent still reports a stored login', reason: 'still-authenticated' }
      }
      if (verdict === undefined) {
        return { ok: false, kind: 'terminal', command, error: 'acp: the logout command finished, but the agent\'s own status check did not answer; nothing was cleared', reason: 'verify-unavailable' }
      }
    }
    this.clearAfterLogout(agentId)
    return { ok: true, kind: 'terminal', command }
  }

  /** Learn (and remember) the ACP logout capability from every live bridge. */
  private absorbLogoutCapability(agentId: string): boolean {
    // Any live bridge that DECLARES the capability wins; a bridge that has not
    // answered (`undefined`) says nothing, and an all-false set is what
    // withdraws the cached entry. Order of `bridgesOf` must not decide it.
    let answered = false
    for (const bridge of this.host.bridgesOf(agentId)) {
      const supported = bridge.logoutSupported()
      if (supported === undefined) continue
      answered = true
      if (supported === true) {
        this.logoutCapabilities.set(agentId, true)
        return true
      }
    }
    if (answered) this.logoutCapabilities.set(agentId, false)
    return this.logoutCapabilities.get(agentId) === true
  }

  /**
   * The ACP `logout` path. A live bridge that declares the capability is used
   * as is; otherwise the cached capability (which outlives the process) is
   * re-checked on a probe bridge — this click IS the gesture that may spawn —
   * and a probe that no longer declares it is refused rather than trusted.
   */
  private async logoutViaAgent(agentId: string): Promise<AgentAuthLogoutResult> {
    const live = this.host.bridgesOf(agentId).find(bridge => bridge.logoutSupported() === true)
    if (live !== undefined) {
      try {
        await live.logout()
      } catch (error) {
        return { ok: false, kind: 'acp', error: describeError(error), reason: 'agent-refused' }
      }
      this.clearAfterLogout(agentId)
      return { ok: true, kind: 'acp' }
    }
    const probe = this.host.bridgeForProbe(agentId)
    try {
      await probe.ensureReady()
      if (probe.logoutSupported() !== true) {
        this.logoutCapabilities.set(agentId, false)
        throw new AcpError('unsupported', `acp: agent "${agentId}" no longer declares the ACP logout capability`)
      }
      try {
        await probe.logout()
      } catch (error) {
        return { ok: false, kind: 'acp', error: describeError(error), reason: 'agent-refused' }
      }
    } finally {
      this.host.releaseProbe(agentId)
    }
    this.clearAfterLogout(agentId)
    return { ok: true, kind: 'acp' }
  }

  /**
   * Clear the plugin's own record after the agent logged out. Unlike
   * `clearLastAuth` (an auth refusal, where a disowned date must not come
   * back) the state half is NOT rolled back when the write fails: the agent
   * really did log out, so restoring `authenticated` would be the lie. Only
   * the persisted date returns, and the next login rewrites it.
   */
  private clearAfterLogout(agentId: string): void {
    this.noteAuthState(agentId, 'unauthenticated')
    const def = this.host.defOf(agentId)
    if (def === undefined || def.lastAuthAt === undefined) {
      this.host.publishCatalog(agentId, false)
      return
    }
    const previousAt = def.lastAuthAt
    const previousMethod = def.lastAuthMethodId
    delete def.lastAuthAt
    delete def.lastAuthMethodId
    try {
      this.host.persistAgents(true)
    } catch (error) {
      def.lastAuthAt = previousAt
      if (previousMethod !== undefined) def.lastAuthMethodId = previousMethod
      console.error(`[dsh-ntr] acp: logout for "${agentId}" succeeded but clearing lastAuthAt failed: ${describeError(error)}`)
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
 * Why a terminal login that RAN did not succeed. Pure, so the three outcomes
 * stay pinned without opening a real window: the host's own wait budget
 * elapsed, the window ended without ever reporting a status (the user closed
 * it — the panel tells them closing it ends the wait), and the login's own
 * non-zero verdict.
 */
export function terminalFailureReason(result: LoginWindowResult): AgentAuthenticateReason {
  if (result.timedOut) return 'timeout'
  return result.exitCode === -1 ? 'window-closed' : 'exit-code'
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
    // Which release this method signs into — the panel's grouping input.
    ...(method.region !== undefined ? { region: method.region } : {}),
  }
}

/** Re-export for the bridge's initialize handling (raw wire → views). */
export { authMethodViewsOf }
export type { RawAuthMethod }
