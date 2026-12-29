/**
 * Browser → host RPC on the `/acp` channel: session, agent-admin and transcript payloads and results.
 *
 * Part of the protocol contract; the barrel is `src/protocol.ts` and every
 * existing `../protocol.ts` import keeps resolving through it. Pure types,
 * constants and pure helpers only — no side effects, no Node APIs, no ACP SDK
 * runtime values (type-only SDK imports are erased at build time).
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { AcpAgentDef, AcpAuthRegion, AcpMcpServerDef } from './agent-def.ts'
import type { ActiveTurnView, AgentView, SessionView } from './views.ts'

// ---- Browser → host RPC (`/acp` channel; payloads below) ----

export type RpcResult<T> = {
  ok: true
  value: T
} | {
  ok: false
  /** Mirrors the host `ConnectionRpcFailure` shape (details is transport-mandated). */
  error: { code: string; message: string; details: object }
}

export interface AgentsListResult {
  agents: AgentView[]
}
export type SessionPromptResult = { accepted: true; turnId: string }
export type TranscriptResult = { session: SessionView; entries: Array<{ seq: number; update: SessionUpdate }> }
export type SessionsListResult = { sessions: SessionView[] }

export interface SessionStartPayload { agentId: string; cwd?: string }
export interface SessionPromptPayload { sessionId: string; text: string }
export interface SessionIdPayload { sessionId: string }
export interface PermissionRespondPayload { requestId: string; optionId?: string }
export interface SessionModeSetPayload { sessionId: string; modeId: string }
export interface SessionConfigSetPayload { sessionId: string; configId: string; value: string | boolean }
export interface TranscriptGetPayload { sessionId: string; afterSeq?: number }
export interface AgentIdPayload { agentId: string }
/**
 * The plugin's OWN default ACP agent (the panel's ★ gesture): which agent an
 * ACP-mode conversation starts on. Plugin-private state — the host never sees a
 * model route here, and nothing in this plugin writes DSH's model selection
 * (see docs/acp-convergence.md §2.2).
 */
export interface DefaultAgentSetPayload { agentId?: string }
/** `default/agent`: the plugin's own default agent id, or `undefined` when unset. */
export type DefaultAgentResult = { agentId?: string }
/** `plugin/version`: the installed host package's version, for the settings badge. */
export type PluginVersionResult = { version?: string }

/** Host-detected agent presence and tested defaults. */
export interface DetectedAgentInfo {
  id: string
  name: string
  description?: string
  detected: boolean
  executablePath?: string
  defaultCommand: string
  defaultArgs: string[]
  /** Initial env entries seeded for an unconfigured preset (never re-applied once saved). */
  defaultEnv?: Record<string, string>
  currentConfig?: AcpAgentDef
  /**
   * The install command this host would run, already resolved for this
   * platform, or absent when no verified command is known. The browser renders
   * it verbatim and never composes one itself: a preset whose installer we have
   * not confirmed must not acquire a guessed one.
   */
  install?: AgentInstallPlan
}

/**
 * One install a host is willing to run: the npm package or the vendor script,
 * plus the EXACT command line that will execute. `command` is what the settings
 * row shows before anything runs (nothing executes silently). `kind: 'steps'`
 * runs several commands in order (e.g. the agent body plus its ACP adapter);
 * `command` then joins their command lines with `\n` so the whole plan can be
 * shown and confirmed as one string.
 */
export interface AgentInstallPlan {
  kind: 'npm' | 'script' | 'steps'
  command: string
}

/** Outcome of `agent/install`: the output tail is always worth showing, even on success. */
export interface AgentInstallResult {
  ok: boolean
  /** Echo of the command that ran, so the row can name what it did. */
  command?: string
  /** Captured output tail, oldest first (bounded). */
  log: string[]
  /** Human-readable failure reason, present only when `ok` is false. */
  error?: string
}

export type AgentDetectResult = { agents: DetectedAgentInfo[] }

/**
 * One login method the agent advertised in `initialize.authMethods`, normalized
 * for the panel. `terminal` methods carry the args/env to APPEND to the
 * configured invocation (the ACP terminal-auth contract — the client runs the
 * configured program plus these); `agent` methods are handed to `authenticate`.
 * `envVar` names the environment variable an API-key-class method expects —
 * extracted host-side from the agent's own description so the panel can tell
 * the user where to put the key WITHOUT the key ever passing through this
 * plugin (credentials live in the agent's own config dir / env, never here).
 */
export interface AgentAuthMethodView {
  id: string
  name: string
  description?: string
  kind: 'terminal' | 'agent'
  /** Terminal methods only: arguments appended to the configured invocation. */
  args?: string[]
  /** Terminal methods only: variable NAMES defined for the login process (never values). */
  envKeys?: string[]
  /**
   * Terminal methods only, HOST MEMORY ONLY: the env values the login process
   * spawns with. Never serialized to the browser (`agent/auth-methods`
   * answers carry `envKeys` instead) — the panel shows names, the host keeps
   * values. Present only on views built host-side from `initialize`.
   */
  envValues?: Record<string, string>
  /** API-key-class agent methods: the env var the agent expects the key in. */
  envVar?: string
  /** True when the method resolves to an API key the user supplies (no login button). */
  apiKeyClass?: boolean
  /**
   * Which RELEASE of the agent's own service this method signs into: `cn` or
   * `intl` (see {@link AcpAgentDef.region}). Stamped only when the host knows
   * this agent's program (a `codebuddy` / `cbc` table host-side); absent means
   * "not classified", and the panel then lists the method flat — an agent
   * whose releases nobody measured must never be grouped by a guess.
   */
  region?: 'cn' | 'intl'
}

/**
 * `agent/auth-methods`: the agent's login methods, probed on demand behind
 * the user's Login click. `authState` is the host's verdict on the agent's
 * OWN login status probe (see `login-probe.ts` · `probeExternalLoginState`): agents
 * whose program can report whether the user is signed in — in their own
 * terminal or through this panel — answer here so the strip can say
 * 已登录/未登录 instead of going blank for a login completed outside the
 * plugin. Absent = the agent offers no such probe (or it failed); absence
 * is never read as a state.
 */
export interface AgentAuthMethodsResult {
  methods: AgentAuthMethodView[]
  authState?: 'authenticated' | 'unauthenticated'
  /**
   * Whether this host can open a VISIBLE terminal window for a terminal-kind
   * login (`src/bridge/login-terminal.ts` is Windows-only by design). The
   * panel offers 「在终端中运行登录」 only when this is true; `false` replaces
   * that button with the copy-the-command instruction. Absent = an older host
   * half that never answered, which keeps the button (its attempt fails
   * loudly host-side rather than silently).
   */
  terminalWindow?: boolean
  /**
   * Whether ANY of this agent's advertised methods carries a `region` — i.e.
   * the host knows this agent's program well enough to tell its releases
   * apart (`authMethodRegionsVersioned`). The panel shows its version selector
   * only when this is `true`; absent (an older host half, or an agent whose
   * releases nobody measured) means no selector and no grouping.
   */
  versioned?: boolean
  /**
   * The release the host detected from the agent's own configuration, for the
   * panel's 「跟随」 choice: CodeBuddy's env (`CODEBUDDY_INTERNET_ENVIRONMENT`
   * in the agent settings / process environment) or its last environment
   * cache (`src/bridge/region-probe.ts`). Present whenever the probe found
   * real evidence, even if an explicit `AcpAgentDef.region` is stored (that
   * preference wins in the panel; the detected value is what 「跟随」 falls
   * back to immediately). Absent means "no evidence", and the panel then
   * lists every method flat.
   */
  detectedRegion?: 'cn' | 'intl'
}

/**
 * Why a login attempt failed, as a VALUE the panel writes a sentence for
 * (the host owns the cause, the browser owns the locale).
 *
 * Only the outcomes that come back as `ok: false` carry one. A REFUSAL — the
 * command drifted since it was shown, an unknown method, an api-key-class
 * method, a stopped agent — is a thrown RPC error with its protocol code
 * instead, because nothing ran and the caller must not read it as "the login
 * failed".
 */
export type AgentAuthenticateReason =
  /** The login command ran and exited non-zero (the agent said no, or the user cancelled inside it). */
  | 'exit-code'
  /** The window never closed inside the host's wait budget; the login tree was killed. */
  | 'timeout'
  /** The window ended without the login ever reporting a status (the user closed it). */
  | 'window-closed'
  /** The terminal window itself could not be opened (spawn failure, or a non-Windows host). */
  | 'window-unsupported'
  /** An agent-kind login: the agent's own `authenticate` rejected. */
  | 'agent-refused'

/**
 * Outcome of `agent/authenticate`. Both method kinds ride this RPC: an
 * agent-kind method goes through the agent's own `authenticate`, while a
 * terminal method opens a visible console (Windows only) running the exact
 * command the user confirmed. `ok` records `lastAuthAt` on the definition;
 * the agent may still turn out to be unauthenticated, which the next
 * auth-classified failure surfaces.
 */
export interface AgentAuthenticateResult {
  ok: boolean
  methodId: string
  /** The exact command line the user confirmed (echoed back for the panel). */
  command?: string
  /** Human-readable failure reason, present only when `ok` is false. */
  error?: string
  /** Machine-readable cause, present only when `ok` is false and the host classified it. */
  reason?: AgentAuthenticateReason
}

/**
 * Why a logout attempt that RAN did not succeed, as a VALUE the panel writes
 * a sentence for. The four window outcomes mirror the login surface (same
 * window mechanism); `agent-refused` is the agent's own ACP `logout` call
 * rejecting; `still-authenticated` is the post-run verification — the command
 * exited 0 but the agent's own status command still reports a login, so
 * nothing was cleared and the plugin's record stays.
 */
export type AgentAuthLogoutReason =
  /** The logout command ran and exited non-zero (the agent said no, or the user cancelled inside it). */
  | 'exit-code'
  /** The window never closed inside the host's wait budget; the logout tree was killed. */
  | 'timeout'
  /** The window ended without the logout ever reporting a status (the user closed it). */
  | 'window-closed'
  /** The terminal window itself could not be opened (spawn failure, or a non-Windows host). */
  | 'window-unsupported'
  /** The ACP `logout` call rejected. */
  | 'agent-refused'
  /** The command exited 0, but the agent's own status probe still reports a login. */
  | 'still-authenticated'
  /**
   * The command exited 0, and the agent HAS a status probe, but it did not
   * answer this time (binary missing, non-zero exit, timeout, unreadable
   * output). Absence of evidence is not evidence of absence: nothing is
   * cleared, and the record stays exactly as it was.
   */
  | 'verify-unavailable'

/**
 * Outcome of `agent/auth-logout`. `kind` names the path that ran: the agent's
 * ACP `logout` method, or its own CLI logout command in a visible terminal
 * window. A REFUSAL — no verified logout path for this agent, a command that
 * drifted since the panel showed it, an unknown agent — is a thrown RPC error
 * with its protocol code instead, because nothing ran.
 *
 * Only `ok: true` clears the plugin's own login record and flips the observed
 * state to `unauthenticated`; every other outcome leaves both untouched.
 */
export interface AgentAuthLogoutResult {
  ok: boolean
  kind: 'acp' | 'terminal'
  /** The exact command line the user confirmed (terminal kind only). */
  command?: string
  /** Human-readable failure reason, present only when `ok` is false. */
  error?: string
  /** Machine-readable cause, present only when `ok` is false and the host classified it. */
  reason?: AgentAuthLogoutReason
}

export interface AgentSavePayload {
  id: string
  title?: string
  /**
   * Optional agent icon (an http(s) URL, or a downscaled data:image URL).
   * Unlike the RPC-carried fields, `agent/save` is the edit path for it: an
   * omitted/blank value clears the icon.
   */
  icon?: string
  command: string
  args?: string[]
  npmPackage?: string
  cwd?: string
  allowedCwdRoots?: string[]
  env?: Record<string, string>
  exposedModels?: string[]
  /** Opt out of auto-discovery with `false`; absent keeps the default (on). See {@link AcpAgentDef.autoDiscoverModels}. */
  autoDiscoverModels?: boolean
  /**
   * Advertise this agent's models in DSH's own model catalog. Carried ONLY so a
   * full save cannot wipe it: the settings form never edits it
   * (`agent/set-native-visible` does), but `validateAgentDef` rebuilds the
   * definition from this payload, so an omitted field would silently hide the
   * agent's models again. Absent = not advertised (the default).
   */
  nativeVisible?: boolean
  /**
   * Allow root NTR chats on this agent to delegate work to other configured ACP
   * agents via built-in `dsh-acp-subagents`. Carried so full `agent/save` does not
   * wipe the toggle flipped by `agent/set-chat-delegate`. Absent = disabled.
   */
  allowChatDelegate?: boolean
  /** Absent → keep the host default (30 minutes); `0` = never release. */
  idleTimeoutMs?: number
  /** MCP servers to connect to, in the normalized shape. See {@link AcpAgentDef.mcpServers}. */
  mcpServers?: AcpMcpServerDef[]
  /**
   * The agent's default chat mode. Carried ONLY so a full save cannot wipe it:
   * the settings card edits it through `agent/set-default-mode`, but
   * `validateAgentDef` rebuilds the definition from this payload, so an
   * omitted field would silently clear it. Absent = follow the agent itself.
   */
  defaultMode?: string
  /**
   * The per-agent `dsh-skills` opt-out. Carried here ONLY so a full save cannot
   * wipe it: the settings form never edits it (`agent/set-skills-mcp` does),
   * but `validateAgentDef` rebuilds the definition from this payload, so an
   * omitted field would silently re-enable the built-in server. Absent = on.
   */
  skillsMcpEnabled?: boolean
  /** Per-agent opt-out from unified shared/host MCP servers. Carried by the form so `agent/save` does not wipe it. */
  sharedMcpEnabled?: boolean
  /** Explicit override for advertising `fs.writeTextFile`; omitted uses the agent default. */
  writeTextFileEnabled?: boolean
  /**
   * The last panel-driven login, carried ONLY so a full save cannot wipe it:
   * the settings form never edits it (`agent/authenticate` writes it), but
   * `validateAgentDef` rebuilds the definition from this payload.
   */
  lastAuthAt?: number
  /** The auth method id of the last login; carried with {@link lastAuthAt}. */
  lastAuthMethodId?: string
  /**
   * The login panel's release preference. Carried ONLY so a full save cannot
   * wipe it: the login strip edits it through `agent/set-region`, but
   * `validateAgentDef` rebuilds the definition from this payload, so an
   * omitted field would silently drop back to "no grouping".
   */
  region?: AcpAuthRegion
  /**
   * How `agent/save` treats live turns. The host is the authority: a caller
   * that omits this gets `confirmationRequired` when the target agent is busy,
   * never an implicit interruption.
   */
  saveMode?: AgentSaveMode
}

/** The three explicit save gestures the NTR settings form can send. */
export type AgentSaveMode = 'direct' | 'defer' | 'force'

/** What `agent/save` did; `confirmationRequired` means nothing was written. */
export interface AgentSaveResult {
  done: boolean
  /** `defer` queued the save behind active turns; the form shows the saved-later state. */
  deferred?: boolean
  /**
   * The save aborted because the agent was deleted or a NEWER save superseded
   * it while it ran. That competing gesture won: this is not a failure, and
   * the caller must not draw a failure banner.
   */
  cancelled?: boolean
  /** Live turns exist and no explicit mode was supplied; the caller must ask. */
  confirmationRequired?: boolean
  /** The live turns that would be interrupted (target agent only). */
  activeSessions?: ActiveTurnView[]
}

/**
 * Why a connection test failed, as a VALUE the settings page can name a fix
 * for.
 *
 * Every spawn failure used to reach the browser as one sentence — the SDK
 * rejects the pending `initialize` with "ACP connection closed" whatever went
 * wrong — so "the agent is not installed" and "the launch command is wrong"
 * (the two mistakes a user actually makes, with different fixes) looked
 * identical. The host reports the cause as a fact; the panel writes the
 * sentence (it owns the locale).
 */
export type AgentTestFailureKind =
  /** Nothing on PATH matches the program token: the agent is not installed. */
  | 'not-found'
  /** The `npmPackage` auto-install ran and failed; nothing was ever spawned. */
  | 'install-failed'
  /** The program was spawned and died before the ACP handshake finished. */
  | 'start-failed'
  /** The program ran but never answered `initialize` inside the startup budget. */
  | 'timeout'
  /** The connection dropped before `initialize` answered, with no exit fact to explain it. */
  | 'handshake-failed'

/** Result of `agent/test`: spawn + initialize a throwaway process from form values, then tear it down. */
export interface AgentTestResult {
  ok: boolean
  /** Failure reason when `ok` is false (spawn ENOENT, install failure, initialize timeout, …). */
  error?: string
  /** Machine-readable cause of a failed test; absent when `ok` is true. */
  failure?: AgentTestFailureKind
  /** The program token the test launched (the first token of the form's command line). */
  command?: string
  /** Absolute path that token resolved to; absent means the host never found it on PATH. */
  executablePath?: string
  /**
   * The spawn's own error, when the process could not be launched at all.
   *
   * `code` is the OS reason (`ENOENT` / `EACCES` / `EINVAL`…). It separates
   * "nothing to run" from "the OS refused to run it" — two fixes the settings
   * page must not blur into "check the arguments".
   */
  spawnError?: { code?: string; message: string }
  /**
   * How the child died, when it did.
   *
   * A launch command missing its argument (`codebuddy` without `--acp`) usually
   * shows up as a fast non-zero exit, which is what tells that mistake apart
   * from an agent that is simply not installed.
   */
  exit?: { code: number | null; signal: string | null }
  /** Whether the `npmPackage` auto-install actually STARTED during this attempt. */
  installTried?: boolean
  /** The agent's `initialize` identity, when the handshake completed. */
  agentInfo?: { name?: string; title?: string; version?: string }
  /** Wall-clock cost of the whole test, including a triggered npm install. */
  durationMs: number
  /** Tail of the child's stderr (and installer output), newest last. */
  stderr: string[]
}

export interface AgentExposedModelsPayload {
  agentId: string
  /** Absent → reset to the default-open state (every published model); array (even empty) → exactly these (empty = none listed). */
  exposedModels?: string[]
}
