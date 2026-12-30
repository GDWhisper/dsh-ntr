/**
 * Host-side snapshot views: agent process facts, session snapshots and per-turn views the browser renders.
 *
 * Part of the protocol contract; the barrel is `src/protocol.ts` and every
 * existing `../protocol.ts` import keeps resolving through it. Pure types,
 * constants and pure helpers only — no side effects, no Node APIs, no ACP SDK
 * runtime values (type-only SDK imports are erased at build time).
 */

import type { AcpPlanEntry } from './plan.ts'

export type AgentProcessState = 'stopped' | 'starting' | 'ready' | 'error'

/** Agent facts the browser may render (never includes env/argv secrets beyond argv itself, which is config-visible). */
/**
 * State of the ACP-mode agent preset in the HARNESS's own preset roster.
 *
 * Nothing is installed any more: the preset ships as this package's bundle
 * patch (`presets/acp/acp.patch.yml`), which the harness composes when it
 * builds the profile, so the only question left is whether the roster carries
 * the declaration and can compose a session from it — which is exactly what a
 * `preset-<id>` row that failed to activate reports as `problem`.
 */
export interface AcpPresetStatus {
  /** Preset id (a session's `agentPreset` value; matched by the browser half). */
  id: string
  /** The declaration inside this package, for copy and debugging. */
  source: string
  /** Whether the roster carries the preset and it can compose a session. */
  installed: boolean
  /** The harness's own diagnostic when the declaration exists but is unusable. */
  problem?: string
}

export interface AgentView {
  id: string
  title: string
  /** Configured icon URL/data URL, when the agent has one (see `AcpAgentDef.icon`). */
  icon?: string
  command: string
  args: string[]
  cwd?: string
  allowedCwdRoots: string[]
  state: AgentProcessState
  /** Last stderr lines when state is `error` (diagnostics). */
  stderrTail?: string[]
  /** `initialize` result, once the process is ready. */
  agentInfo?: { name?: string; title?: string; version?: string }
  agentCapabilities?: unknown
  liveSessions: string[]
  /**
   * The window the host actually honors for this agent (its own
   * `idleTimeoutMs`, else the host default). Resolved, not raw, so the panel
   * can show a concrete number instead of guessing at a default; `0` = never
   * released. Absent on an older host half.
   */
  idleTimeoutMs?: number
  /**
   * The host's OBSERVED login state this run (see
   * `AuthService.noteAuthState`): `'authenticated'` after a completed login,
   * an answered prompt, or the agent's own status probe; `'unauthenticated'`
   * after an auth refusal or an agent-kind login refusal, or after a terminal
   * login failure the probe confirms is signed out (a probe that cannot
   * answer keeps a prior `'authenticated'`).
   * Rides `agents/list` so a fresh page (or a reconnect) restores the
   * strip's state from the snapshot instead of waiting for the next state
   * CHANGE broadcast. Absent = no evidence yet,
   * or an older host half that does not carry it — never read absence as
   * `unauthenticated`.
   */
  authState?: 'authenticated' | 'unauthenticated'
  /**
   * How this agent can be logged out, or absent when it offers no VERIFIED
   * path (the panel then renders no logout entry at all). `acp` = the agent
   * declared `agentCapabilities.auth.logout` on a live `initialize`;
   * `terminal` = its own CLI logout command, run in a visible terminal window
   * (Windows only, hence absent on other platforms), with `command` being the
   * exact line the confirm step shows and the host refuses to run anything
   * but.
   */
  logout?: AgentLogoutView
  /**
   * Whether this agent supports account-level quota display from the locked
   * composer tag (`agy usage --json`, ACP v2 `capabilities.quota`, or Doubao's
   * web-session quota). Absent on older hosts; browsers fall back to
   * `isAntigravityCommand(agent)` / `isDoubaoCommand(agent)`.
   */
  usageAvailable?: boolean
}

/** The logout entry one agent offers (see {@link AgentView.logout}). */
export interface AgentLogoutView {
  kind: 'acp' | 'terminal'
  /** The exact command line the user confirms (terminal kind only). */
  command?: string
}

/**
 * Why the host released a session's agent process. The browser turns this into
 * one runtime-log line per cause; `idle`, `manual`, `shutdown` and `archived`
 * stay silent (expected lifecycle transitions or a user gesture, not faults).
 */
export type AcpReleaseCause = 'idle' | 'manual' | 'workspace' | 'resume-failed' | 'stalled' | 'died' | 'shutdown' | 'archived'

/** One ACP turn currently owed by an agent; the save gate reports these while deciding a profile write. */
export interface ActiveTurnView {
  /** ACP session id (the plugin's own identity). */
  sessionId: string
  /** DSH chat session id; absent for `/acp` RPC-only turns. */
  dshSessionId?: string
  agentId: string
}

/** Plugin-side measurable burst aggregate for one ACP session (not host turn timings). */
export interface SessionBurst {
  /** Sum of estimated output tokens over measurable turns. */
  outputTokens: number
  /** Sum of within-burst chunk gaps over those turns; tool/approval/long pauses excluded. */
  burstMs: number
}

/**
 * Why an agent REFUSED a `session/prompt` it answered (not rejected).
 *
 * CodeBuddy answers a rate-limited prompt with a resolved response:
 * `stopReason: 'refusal'`, and the reason in the response `_meta` as a JSON
 * string (`{ code, message, data: { statusCode, code, category } }`). The SDK's
 * prompt-response schema strips a top-level `errorMessage` field but passes
 * `_meta` through untouched, so the host half reads it there
 * (`agentRefusalDetail` in `src/bridge.ts`) — the only place the reason still
 * arrives.
 */
export interface AgentRefusalDetail {
  /**
   * `quota` for a rate limit the user can wait out or switch models for;
   * `refusal` for any other agent-side refusal.
   */
  kind: 'quota' | 'refusal'
  /** The agent's own words, unedited — they carry the reset time. */
  message: string
}

/** Derived session snapshot for replay/reconnect (source of truth stays in the transcript). */
export interface SessionView {
  sessionId: string
  agentId: string
  acpSessionId: string
  /**
   * The DSH chat conversation this ACP session serves, when it has one. Absent
   * for an `/acp`-RPC session (no conversation) — the browser's only link from
   * a session row back to the sidebar conversation, which is what lets the
   * session menu offer "release this conversation's agent process" without a
   * per-row host read.
   */
  dshSessionId?: string
  /**
   * Host-internal: a temporary advisor session. Such frames are suppressed
   * from the browser stream and hidden sessions are omitted from `sessions/list`.
   */
  hidden?: true
  cwd: string
  title?: string
  modes?: { currentModeId?: string; availableModes?: Array<{ id: string; name?: string; description?: string }> }
  configOptions?: unknown[]
  /** The agent's slash commands, every field it declared — not just the two the picker draws. */
  availableCommands?: Array<{ name: string; description?: string; [key: string]: unknown }>
  plan?: AcpPlanEntry[]
  usage?: { used: number; size: number; cost?: { amount: number; currency: string } }
  /** Measurable burst aggregate over this session's turns; absent until measured. */
  burst?: SessionBurst
  running: boolean
  closed: boolean
  /**
   * The agent has not yet settled its `session/prompt` after the visible turn
   * ended. The save gate treats this as busy; an older host half never sends
   * the field, so a browser-side fallback under-reports this window.
   */
  settled?: boolean
  /**
   * The owning agent process died and the session awaits a `session/load`
   * resume. Resuming happens implicitly on the next prompt ("send to
   * recover") when the agent declares the `loadSession` capability.
   */
  released?: boolean
  /** Host classification of the last release, when parked. */
  releaseCause?: AcpReleaseCause
  /** Host diagnostic reason for the last release, when parked. */
  releaseReason?: string
  /** Epoch ms when the session was last released, when parked. */
  releasedAt?: number
  /**
   * The agent-side session has history while the local buffer is empty: the
   * record was restored from disk after a host restart (the `session/load`
   * replay has not landed), or a resume cleared the buffer ahead of the
   * replay. The ACP view then says history replays on restore instead of
   * claiming "nothing yet".
   */
  hasHistory?: boolean
  /**
   * The agent's last rate-limit refusal on this session, as the agent worded
   * it (the reset time included). Set when a `session/prompt` answered
   * `stopReason: 'refusal'` with a quota detail in its `_meta`, cleared by the
   * next non-limited response and at every lifecycle boundary (close / release
   * / resume / force reset). Deliberately TRANSIENT: it never rides along in
   * the persisted chat-session record, and the record's timestamp stays on the
   * host side. Absent for every session that was never refused.
   */
  quotaRefusal?: { message: string }
  /**
   * The agent's last authentication refusal on this session, as the agent
   * worded it. Set when a `session/prompt` was rejected with the ACP
   * auth-required code (`-32000`) or answered `stopReason: 'refusal'` with an
   * auth detail, cleared by the next prompt that is not refused and at every
   * lifecycle boundary. TRANSIENT like {@link quotaRefusal}: it never rides
   * along in the persisted chat-session record. Absent for every session that
   * was never refused for auth reasons.
   */
  authRefusal?: { message: string }
  /** Highest transcript seq included in this snapshot (for gap detection). */
  seq: number
}
