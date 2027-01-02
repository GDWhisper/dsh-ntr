/**
 * Configuration surface: the agent definitions and plugin config the host reads from the profile layer.
 *
 * Part of the protocol contract; the barrel is `src/protocol.ts` and every
 * existing `../protocol.ts` import keeps resolving through it. Pure types,
 * constants and pure helpers only — no side effects, no Node APIs, no ACP SDK
 * runtime values (type-only SDK imports are erased at build time).
 */

import type { AcpDelegateAgentDefaults, DelegateGuidance, PermissionTimeoutMode } from './ui.ts'

// ---- Configuration (host side, from the profile layer) ----

/**
 * Which release of an agent's OWN service a login method belongs to. `cn` is
 * the mainland build (`www.codebuddy.cn`, endpoint `copilot.tencent.com`),
 * `intl` the international one (`www.codebuddy.ai`). Only the login panel
 * reads it — it groups buttons, nothing else.
 */
export type AcpAuthRegion = 'cn' | 'intl'

/** Longest accepted agent icon value: a downscaled data URL or a remote link. */
export const AGENT_ICON_MAX_LENGTH = 200_000

const AGENT_ICON_DATA_URL_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif|bmp|avif|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/i

/**
 * Schema check for {@link AcpAgentDef.icon}, shared by the host validator and
 * the settings form. Undefined / blank means "no icon". Only an http(s) URL or
 * a base64 raster-image data URL is accepted — never `javascript:`, `file:` or
 * an SVG data URL: the value is persisted in `agents.json` and rendered inside
 * an `<img>`.
 */
export function findAgentIconError(raw: unknown, label = 'agent icon'): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') return `acp: ${label} must be a string`
  const value = raw.trim()
  if (value === '') return undefined
  if (value.length > AGENT_ICON_MAX_LENGTH) return `acp: ${label} exceeds ${String(AGENT_ICON_MAX_LENGTH)} chars`
  if (/^data:/i.test(value)) {
    return AGENT_ICON_DATA_URL_PATTERN.test(value)
      ? undefined
      : `acp: ${label} data URL must be a base64 png, jpeg, webp, gif, bmp, avif or x-icon image`
  }
  if (!/^https?:\/\//i.test(value) || /\s/.test(value)) {
    return `acp: ${label} must be an http(s) URL or a data:image URL`
  }
  try {
    const parsed = new URL(value)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname === '') {
      return `acp: ${label} must be an http(s) URL or a data:image URL`
    }
  } catch {
    return `acp: ${label} must be an http(s) URL or a data:image URL`
  }
  return undefined
}

/** One pre-configured ACP agent executable. */
export interface AcpAgentDef {
  /** Stable id the browser selects by. `^[a-z0-9][a-z0-9._-]*$`. */
  id: string
  /** Display name (defaults to the id). */
  title?: string
  /**
   * Optional icon for this agent: an http(s) URL or a downscaled
   * `data:image/...;base64,...` URL (see {@link findAgentIconError}). It is
   * shown in the locked composer nameplate and as the roster avatar. Unset
   * falls back to the built-in brand mark when the agent family is recognised;
   * a custom agent with neither falls back to the monochrome NTR logo.
   */
  icon?: string
  /**
   * Executable spawned over stdio, as a full command line (`codebuddy --acp`),
   * parsed by `validateAgentDef`. The browser MAY set it — that is exactly
   * what the settings panel's single command box does, through `agent/save`
   * (persist, then probe) and `agent/test` (spawn a throwaway handshake). A
   * SESSION never can: `session/start` and the conversation binding only
   * select a configured agent id (see the module header).
   */
  command: string
  /** Argument vector (no shell interpretation). */
  args?: string[]
  /**
   * npm package installed globally (`npm install -g`) when `command` cannot be
   * resolved on the host PATH, right before the spawn is attempted. Unset → a
   * missing command just fails with ENOENT. Name-only charset is enforced by
   * `validateAgentDef` (no shell metacharacters can ever reach the installer).
   */
  npmPackage?: string
  /** Child environment: the inherited host env, with these keys layered on top. */
  env?: Record<string, string>
  /** Default absolute workspace directory for new sessions. */
  cwd?: string
  /** Absolute roots a session cwd may resolve under. Defaults to `[cwd]`. */
  allowedCwdRoots?: string[]
  /**
   * Which probed `category: model` choices this agent offers as `agentId@choice`
   * variants in the plugin's own ACP seats (the chips/picker in the chat
   * composer and the ACP-mode model seat). Those menus have no search, so a
   * full catalog can be a list storm nobody can navigate: a real pi agent
   * publishes 500 choices, omp 581. The rule is DEFAULT-OPEN: unset means every
   * model the agent publishes is offered, so a freshly configured agent's chip
   * menu works on first use. An explicit array — including the empty one — is
   * the user's narrowing: `[]` leaves only the base / currently-in-force row,
   * and a non-empty list offers exactly those values. The bare `agentId`
   * entry (the agent's own default model) is always offered regardless, so an
   * agent is never unreachable. Filtering only affects listing — hidden
   * variants still resolve and stream (see `agent/catalog`).
   *
   * ACP models are deliberately absent from DSH's native model selector — see
   * {@link AgentCatalogResult} for why that is structural, not cosmetic — unless
   * the agent opts in with {@link AcpAgentDef.nativeVisible}.
   */
  exposedModels?: string[]
  /**
   * Auto-discovery for {@link exposedModels}, ON by default: every model the
   * agent NEWLY publishes (present in an observed catalog but absent from the
   * one known before it) is appended to `exposedModels` automatically. It never
   * touches models the user already had selected, and the very first catalog
   * observation is a baseline (nothing is "new" yet). When `exposedModels` is
   * unset (default-open), nothing is appended at all: every model is already
   * offered, and appending would freeze the whole catalog into the definition.
   * `false` is the explicit
   * opt-out and the only value persisted; unset means "on". Flipped from the
   * settings card's lightweight `agent/set-auto-discover-models` RPC — never by
   * `agent/save`, which restarts the process for connection changes.
   */
  autoDiscoverModels?: boolean
  /**
   * Whether this agent's {@link exposedModels}-filtered models are ADVERTISED in
   * DSH's own model catalog, so the host's native model selector (and every
   * other plugin reading `ctx.llm.listProviders()` / `listModels()`) can see
   * and select them. Unset / `false` is the default and changes nothing.
   *
   * WHY IT IS OPT-IN PER AGENT: `buildModelCatalog(ctx)` is global and takes no
   * session id, so one agent's rows appear in EVERY conversation's native
   * selector — including the ones with no ACP agent behind them. That is a
   * product decision with a visible cost, not a default.
   *
   * WHAT SELECTING ONE THERE DOES: it makes `provider: 'acp'` model ids pass the
   * host's catalog gate and resolve through {@link AcpLlmAdapter} — nothing
   * more. It does NOT put that conversation on the ACP preset: no tool
   * registry, no ACP system prompt, no ACP seats. The conversation's own agent
   * binding (`bindChatAgent`) still decides who serves the turn, and a
   * conversation locked to another agent refuses the pick (see
   * `BridgeManager.noteNativeModelConflict`).
   *
   * Flipped from the settings card's lightweight `agent/set-native-visible`
   * RPC — never by `agent/save`, which restarts the process for connection
   * changes. Only the explicit opt-in (`true`) is persisted.
   */
  nativeVisible?: boolean
  /**
   * How long this agent's process may sit READY with no live session and
   * nothing in flight before the host releases it (kills the child). Unset →
   * the host default (30 minutes). `0` = never release, and only agents with
   * no live session are ever candidates (see `AgentBridge.releaseIfIdle`):
   * probing / post-save spawns are what leak processes, since they hold no
   * session at all. Nothing is lost either way — a released session is
   * resumed with `session/load` on the next send.
   */
  idleTimeoutMs?: number
  /**
   * MCP servers this agent should connect to, in the plugin's NORMALIZED shape
   * (see {@link AcpMcpServerDef}) — not the ACP wire shape.
   *
   * WHY A NORMALIZED SHAPE: the ACP wire union is asymmetric — its stdio
   * variant carries NO `type` field while http/sse do, and `env`/`headers` are
   * `[{name,value}]` arrays. A hand-written config that guessed the wire
   * shape wrong is accepted by the agent and then SILENTLY DROPPED (measured:
   * a stdio entry carrying `type:'stdio'` never connects). The normalized
   * shape has one explicit discriminant, so the wire conversion happens in
   * exactly one place (bridge.ts) and TypeScript checks it against the SDK's
   * `McpServer` union.
   *
   * An agent's OWN MCP configuration (e.g. `~/.codebuddy/.mcp.json`) is read
   * by the agent itself and needs no declaration here — this field only adds
   * servers ON TOP of that.
   */
  mcpServers?: AcpMcpServerDef[]
  /**
   * The agent's own mode (`session/set_mode` id) that a NEW chat conversation
   * starts on when the conversation has no explicit pick. Unset = follow the
   * agent's own initial mode. This is a FALLBACK, never a written pick: the
   * conversation's recorded choice always outranks it, and `acp_delegate` has
   * its own per-agent defaults (`AcpDelegateAgentDefaults.mode`).
   *
   * Read at session creation / resume (`ChatChoiceService`), so the composer's
   * pre-first-message value and the first turn's actual mode agree. A value the
   * live session no longer offers is skipped with one notice and the field is
   * kept, never rewritten. Edited through the settings card's lightweight
   * `agent/set-default-mode` RPC; a full `agent/save` carries the field so it
   * cannot be cleared, but never edits it.
   */
  defaultMode?: string
  /**
   * Whether this agent is offered the built-in `dsh-skills` MCP server, ON by
   * default: unset means "on", so a definition written before the two-level
   * switch existed needs no migration and the master switch alone reproduces
   * the earlier behaviour. `false` is the explicit opt-out and the only value
   * ever stored — the effective condition is
   * `master switch && skillsMcpEnabled !== false`.
   *
   * Flipped from the agent card's lightweight `agent/set-skills-mcp` RPC,
   * NEVER by `agent/save` (which stops the process): the definition is mutated
   * in place, so a live bridge's `session/new` / `session/load` / probe / fork
   * sees the new value on its next request. Existing sessions keep the tools
   * they were created with.
   */
  skillsMcpEnabled?: boolean
  /**
   * Whether plugin-wide shared MCP servers and host-synced MCP servers are
   * offered to this agent. Omitted means enabled; only an explicit `false`
   * opt-out is persisted. Flipped via `agent/set-shared-mcp`, never `agent/save`.
   */
  sharedMcpEnabled?: boolean
  /**
   * Explicit override for advertising ACP `fs.writeTextFile` capability on
   * `initialize`. Omitted follows agent default (`false` for `agy acp` so
   * built-in unified diffs are preserved; `true` for generic ACP agents).
   */
  writeTextFileEnabled?: boolean
  /**
   * Allow root NTR chats on this agent to delegate work to other configured
   * ACP agents via built-in MCP. Opt-in; only `true` is persisted. When on,
   * chat and probe scopes run in isolated per-session processes and `fork` is
   * disabled.
   */
  allowChatDelegate?: boolean
  /**
   * Which RELEASE of this agent's own service the login panel treats as the
   * default one: `cn` (mainland) or `intl` (international).
   *
   * WHY IT IS A DEFINITION FIELD AND NOT SOMETHING THE HOST INFERS: the ACP
   * protocol carries no version marker whatsoever. Measured on
   * `codebuddy --acp` 2.190.0, `initialize.authMethods` is a HARD-CODED four
   * entries (`iOA` / `external` / `internal` / `selfhosted`) that are identical
   * on every build, while the build itself is chosen at runtime by the agent's
   * own env / domain (`x-domain: www.codebuddy.cn`, endpoint
   * `copilot.tencent.com` for the mainland one). Nothing in `initialize` says
   * which release a machine is on, so the only honest source is the user.
   *
   * Why it matters beyond tidiness: the agent's `authenticate` is
   * logout-then-login (`... 'acp_reauthenticate' ... => authManager.logout()`
   * in its dist), so clicking the WRONG release's method first SIGNS THE USER
   * OUT of the working one. Flattening all four entries makes that the default
   * outcome for the mainland build.
   *
   * WHAT IT DOES: groups the login panel's method list by release — the chosen
   * release's methods stay flat, the other release's fold into one collapsible
   * block (still clickable: picking the other release is the user's call, it
   * just must not be what they stumble into). It does NOT touch `spawn`,
   * sessions, models, MCP or any wire request.
   *
   * Unset = no grouping at all (the previous behaviour: every advertised
   * method flat). Written in place by the lightweight `agent/set-region` RPC —
   * never by `agent/save`, which kills every live session — and carried
   * through `agent/save` so a full save cannot clear it.
   */
  region?: AcpAuthRegion
  /**
   * The last login the user completed through this plugin's login panel
   * (`agent/authenticate` or the terminal command it shows), epoch ms.
   * Deliberately NOT a "logged in" claim: the ACP protocol has no login-state
   * query and `authenticate` answers an empty body, so nothing can prove the
   * agent's own credential store is still valid — the timestamp is the only
   * honest fact, and an auth-classified prompt failure clears it.
   */
  lastAuthAt?: number
  /** The auth method id the last login used (the agent's own identifier). */
  lastAuthMethodId?: string
}

/**
 * The CONFIGURED program's bare name — last path segment, lowercased, without
 * a Windows executable suffix.
 *
 * WHY IT IS THE KEY for everything per-vendor: which command line a definition
 * really launches is what decides the vendor's own behaviour, while the agent
 * ID is user-editable. Renaming a preset must not silently change what a table
 * claims about the binary, and an unrelated binary that happens to carry a
 * vendor name is exactly the case a program-name match is meant to catch.
 *
 * It lives here, in the shared pure bucket, because BOTH halves key on it: the
 * host's login-probe / logout / region / auth-method tables
 * (`src/bridge/`) and the browser's login-panel wording table
 * (`src/client/login-method-text.ts`). Hand-copying it into the browser would
 * let the two drift apart, which is the one thing a key must never do.
 */
export function configuredProgramKey(command: string): string {
  const program = command.split(/[\\/]/).at(-1) ?? command
  return program.toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
}

/** Whether a command+args tuple launches Antigravity's ACP server (`agy acp`). */
export function isAntigravityCommand(def: Pick<AcpAgentDef, 'command' | 'args'>): boolean {
  return configuredProgramKey(def.command) === 'agy' && (def.args ?? []).includes('acp')
}

/** Whether a command+args tuple launches OpenCode's ACP server (`opencode acp`). */
export function isOpenCodeCommand(def: Pick<AcpAgentDef, 'command' | 'args'>): boolean {
  return configuredProgramKey(def.command) === 'opencode' && (def.args ?? []).includes('acp')
}

/** Whether a command+args tuple launches Pi's ACP bridge (`pi-acp`). */
export function isPiCommand(def: Pick<AcpAgentDef, 'command' | 'args'>): boolean {
  return configuredProgramKey(def.command) === 'pi-acp'
}

/**
 * Whether a command+args tuple launches CodeBuddy's ACP server
 * (`codebuddy --acp`).
 *
 * WHY the argument differs from the two above: `agy` / `opencode` take a bare
 * `acp` SUBCOMMAND, CodeBuddy takes the `--acp` FLAG. Copying
 * `args.includes('acp')` here would never match, and the gate would silently
 * keep CodeBuddy on the approval pipeline forever.
 *
 * WHY two names: the CodeBuddy preset declares `executables: ['codebuddy',
 * 'cbc']` (`state-paths.ts` · `AGENT_PRESETS`), so a user who configured the
 * short alias would otherwise get the old behaviour back.
 */
export function isCodeBuddyCommand(def: Pick<AcpAgentDef, 'command' | 'args'>): boolean {
  const bare = configuredProgramKey(def.command)
  return (bare === 'codebuddy' || bare === 'cbc') && (def.args ?? []).includes('--acp')
}

/**
 * Effective `fs.writeTextFile` capability advertised in `initialize`:
 * explicit per-agent override wins; otherwise Antigravity defaults to `false`
 * (keeping native diff output) and generic agents default to `true`.
 */
export function effectiveWriteTextFileEnabled(
  def: Pick<AcpAgentDef, 'command' | 'args' | 'writeTextFileEnabled'>,
): boolean {
  if (typeof def.writeTextFileEnabled === 'boolean') return def.writeTextFileEnabled
  return !isAntigravityCommand(def)
}

/** How an MCP server is reached. `acp` (agent→client `mcp/message`) is NOT supported. */
export type AcpMcpTransport = 'stdio' | 'http' | 'sse'

/** Maximum number of MCP servers in a single server list. */
export const MCP_SERVERS_MAX = 32
/** Maximum length of one MCP server `name` (namespaces `mcp__<name>__<tool>`). */
export const MCP_SERVER_NAME_MAX = 64

function mcpStringMapError(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return `acp: ${label} must be an object`
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== 'string') return `acp: ${label}.${key} must be a string`
  }
  return undefined
}

/**
 * Validate a list of normalized `AcpMcpServerDef` entries, returning the first
 * violation message or `undefined` when valid. Pure helper shared by the host
 * validator (`validateMcpServers`) and browser forms (`parseMcpServers`).
 */
export function findMcpServersError(raw: unknown, label = 'mcpServers'): string | undefined {
  if (!Array.isArray(raw)) return `acp: ${label} must be an array of MCP servers`
  if (raw.length > MCP_SERVERS_MAX) {
    return `acp: ${label} may hold at most ${String(MCP_SERVERS_MAX)} MCP servers`
  }
  const seen = new Set<string>()
  for (const [index, entry] of raw.entries()) {
    const at = `${label}[${String(index)}]`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return `acp: ${at} must be an object`
    }
    const row = entry as Record<string, unknown>
    const name = row.name
    if (typeof name !== 'string' || name.trim() === '' || name.length > MCP_SERVER_NAME_MAX) {
      return `acp: ${at}.name must be a non-empty string of at most ${String(MCP_SERVER_NAME_MAX)} chars`
    }
    if (seen.has(name)) {
      return `acp: ${at}.name "${name}" is used by more than one MCP server`
    }
    seen.add(name)
    const transport = row.transport
    if (transport === 'acp') {
      return `acp: ${at}.transport "acp" is not supported (the agent would have to call back into this plugin over mcp/message)`
    }
    if (transport === 'stdio') {
      if (typeof row.command !== 'string' || row.command.trim() === '') {
        return `acp: ${at}.command must be a non-empty string for a stdio MCP server`
      }
      if (row.args !== undefined && (!Array.isArray(row.args) || row.args.some(a => typeof a !== 'string'))) {
        return `acp: ${at}.args must be an array of strings`
      }
      const envErr = mcpStringMapError(row.env, `${at}.env`)
      if (envErr !== undefined) return envErr
      continue
    }
    if (transport === 'http' || transport === 'sse') {
      if (typeof row.url !== 'string' || row.url.trim() === '') {
        return `acp: ${at}.url must be a non-empty string for a ${transport} MCP server`
      }
      const headersErr = mcpStringMapError(row.headers, `${at}.headers`)
      if (headersErr !== undefined) return headersErr
      continue
    }
    return `acp: ${at}.transport must be "stdio", "http" or "sse"`
  }
  return undefined
}

/**
 * One MCP server, in the plugin's normalized shape.
 *
 * The ACP-transport variant (agent calls back into the client over
 * `mcp/message`) is deliberately absent: the client side of that method is
 * not in the ACP SDK's stable surface, and no agent advertises the
 * capability. `validateAgentDef` rejects it with that reason.
 */
export type AcpMcpServerDef =
  | {
    /** Namespaces the agent's tools as `mcp__<name>__<tool>`; unique per agent. */
    name: string
    transport: 'stdio'
    /** Executable to spawn for this server. */
    command: string
    /** Arguments for the command. */
    args?: string[]
    /** Environment for the server process (layered over the agent's own env). */
    env?: Record<string, string>
  }
  | {
    /** Namespaces the agent's tools as `mcp__<name>__<tool>`; unique per agent. */
    name: string
    transport: 'http' | 'sse'
    /** The server's URL. */
    url: string
    /** Extra request headers (e.g. authorization). */
    headers?: Record<string, string>
  }

/**
 * The deployment baseline for `acp_delegate` (the `delegate` key of
 * `cordis.patch.yml`). Two layers, the same shape as the idle-release and
 * approval-deadline knobs: the value here is the baseline, and a settings-page
 * override persisted in `agents.json` (`delegate`) outranks it per key; a
 * reset returns to this baseline, or to the built-in default when the file
 * names no key. Both layers hot-apply — no host restart, no new session; the
 * change lands on the next step of existing conversations.
 *
 * `guidance` defaults to `off`: the tool is NOT registered, so every
 * deployment's request header is unchanged until someone opts in.
 */
export interface AcpDelegateConfig {
  /** The guidance rung; doubles as the registration switch (`off` = not registered). */
  guidance?: DelegateGuidance
  /** Single-delegation window: an integer in [1000, 86400000] ms. */
  timeoutMs?: number
  /**
   * RETIRED — accepted and dropped for compatibility. The delegation mode is a
   * host capability fact (`continuableAvailable`), not a deployment choice;
   * see AGENTS.md constraint 40.
   */
  defaultContinuable?: boolean
  /** Deployment-baseline delegation default agent (a legal agent id). */
  defaultAgent?: string
  /**
   * Preferred order of agents in the delegation roster, by agent id. Unknown
   * ids are ignored; agents not listed follow in the live registry order.
   * This orders the delegation list only — never the agent registry itself.
   */
  agentOrder?: string[]
  /**
   * Deployment-baseline per-agent choice defaults. Shape-validated only: a
   * value the agent no longer offers persists and is marked stale at runtime.
   */
  agentDefaults?: Record<string, AcpDelegateAgentDefaults>
}

export interface AcpPluginConfig {
  agents: AcpAgentDef[]
  /** Per-session transcript ring bound (default 600 entries). */
  transcriptMaxEntries?: number
  /**
   * DEAD CONFIG — nothing in this plugin reads it. `validateConfig` still
   * accepts it and the host entry still threads it into the `BridgeManager`
   * constructor, but boot no longer probes (`bootstrapCatalogs` is
   * intentionally empty) and `agent/catalog` is pure memory, so there is no
   * automatic spawn left for it to switch off. Catalogs fill only from a
   * gesture: the agent's own `session/new` / `session/load`, the settings
   * card's `agent/probe-models` button, or an on-disk cache. Kept only so
   * that removing it can be a separate cross-file change (impl.ts, bridge.ts
   * and the host entry all touch it today).
   */
  probeModelsOnBoot?: boolean
  /**
   * Budget for one agent startup step (`initialize`, `session/new`, and the
   * `session/load` of a resume). An agent that does not answer within this
   * window is killed and the request fails with `agent_timeout` instead of
   * hanging forever. Default 60000 ms.
   */
  startupTimeoutMs?: number
  /**
   * How long a permission ask may sit unanswered before the deadline fires.
   *
   * ONE window for both places an ask can live — the conversation's approval
   * card and the settings panel's ledger. They ask the same question ("is
   * anyone there?"), so they get the same answer; two windows only made the
   * settings card look like two unrelated knobs.
   *
   * `0` means 不等待 — the ask is settled the moment it arrives, without asking
   * anyone. That rung belongs to the `auto` MODE: it answers the ask, so the
   * agent continues. Under `abort` the same zero would refuse every ask on
   * arrival (the agent stops at every gate), so `abort` never runs it — the
   * host normalizes it to the shortest real wait. Never expiring is the `wait`
   * MODE's business, so the two never overlap. Anything else is the wait
   * before the deadline fires. Default 300000 ms (5 minutes).
   *
   * When it fires, {@link AcpPluginConfig.permissionTimeoutMode} decides what
   * happens.
   *
   * Editable from the settings page (`ui/approval-deadlines-set`), which
   * persists an override in the plugin's own state file and applies it to the
   * running bridges without restarting anything; the value here is the
   * deployment baseline that override falls back to. See {@link AcpApprovalDeadlines}.
   */
  permissionTimeoutMs?: number
  /**
   * How long an ACP form elicitation ask (`elicitation/create`) may sit
   * unanswered before timing out. On expiry the host settles the request as
   * `cancel`, broadcasts `elicitation/resolved` and one `agent/notice`, and
   * releases the waiting agent turn.
   *
   * Default `0` — no deadline; the ask waits until the user answers, declines
   * or cancels it. An INDEPENDENT window: it does not follow
   * {@link AcpPluginConfig.permissionTimeoutMs}; the settings page may outrank
   * this baseline through `ui/approval-deadlines`. A positive value bounds the
   * wait and settles as `cancel` on expiry.
   */
  elicitationTimeoutMs?: number
  /**
   * How long a chat process may sit idle before it is released (parked, then
   * resumed by the next message). In MILLISECONDS; default 1800000 (30 min).
   *
   * This is the HOST DEFAULT: an agent that names its own
   * {@link AcpAgentDef.idleTimeoutMs} keeps its own. Editable from the
   * settings page (「进程管理」 → `ui/idle-release-set`), which persists an
   * override in the plugin's own state file and applies it to the running
   * bridges without restarting anything; the value here is the deployment
   * baseline that override falls back to. See {@link AcpIdleRelease}.
   */
  idleTimeoutMs?: number
  /**
   * LEGACY: the old conversation-route window, kept so an existing
   * `cordis.patch.yml` still says what it meant. Folded into
   * {@link AcpPluginConfig.permissionTimeoutMs} when that key is absent, and
   * ignored when it is present.
   */
  nativeApprovalTimeoutMs?: number
  /**
   * LEGACY: the old ledger-route window, kept for the same reason as
   * {@link AcpPluginConfig.nativeApprovalTimeoutMs}.
   */
  permissionFallbackTimeoutMs?: number
  /**
   * What an expired approval deadline DOES. `wait` (default) never expires
   * at all; `abort` answers `cancelled`; `auto` answers with the option the
   * agent's own kinds imply and lets the agent continue.
   *
   * The default is `wait`: a permission ask is a question FOR A HUMAN, and
   * refusing it because the human looked away is worse than waiting — the
   * ask stays visible, so nobody is left wondering. `abort` and `auto` are
   * opt-in for deployments that would rather have a bounded turn.
   *
   * `auto` is unattended operation — the plugin may approve something no human
   * looked at — so it is opt-in and the outcome is announced. `wait` is the
   * "hang visibly until I come back" mode: the ask stays pending and the turn
   * stays open.
   *
   * Editable from the settings page, like {@link nativeApprovalTimeoutMs}.
   */
  permissionTimeoutMode?: PermissionTimeoutMode
  /**
   * After `session/cancel`, how long to wait for the agent to settle the turn
   * before the host force-finalizes it. An agent that ignores the cancel
   * notification must not wedge the session in `running` forever.
   * Default 15000 ms; `0` disables the fallback.
   */
  cancelFallbackMs?: number
  /**
   * How long to wait before resending a prompt the agent answered with
   * `cancelled` although no cancel was requested for that turn. Some agents
   * (observed on codebuddy 2.161.4) clean up cancel state asynchronously, and
   * a prompt landing inside that cleanup window is answered with `cancelled`
   * without generating a turn — the user's message is silently swallowed.
   * The delay must outlast the agent's cleanup window. Default 600 ms.
   */
  staleCancelRetryDelayMs?: number
  /**
   * How many times a stale-cancelled prompt is resent before the host gives
   * up and reports the `cancelled` stop as-is. Default 2.
   */
  staleCancelMaxRetries?: number
  /**
   * Inactivity watchdog for a turn the agent owes an answer: how long the turn
   * may stay SILENT before the host finalizes it as stalled.
   *
   * The clock is `LiveSession.lastAgentActivityAt`, refreshed by ANY
   * `session/update`, at every turn start, at each segment start (the host
   * handing the turn back after a card), and when a permission ask arrives or
   * is resolved. The watchdog only READS it while the turn is watched: an OPEN
   * agent segment (always true on the `/acp`-RPC path, which has no driver
   * stream) and no pending approval. The host-card execution phase and an
   * unanswered ask are exempt by that gate, not because the clock is frozen —
   * they legitimately move it too.
   *
   * Firing finalizes the TURN only (an `agent/notice` plus the usual turn
   * end); it does NOT kill the agent process. The wedged `session/prompt` is
   * abandoned, and the next message reclaims the session: parked with
   * `releaseAll` and resumed with `session/load`, or reset outright when the
   * agent declares no `loadSession` (the context is gone and the user is
   * told).
   *
   * Default 600000 ms (10 minutes); `0` disables the WHOLE watchdog, the tool
   * window included.
   */
  turnStallMs?: number
  /**
   * The longer silence window applied while ANY ACP tool call is still active
   * by `toolCallId` — parallel calls are tracked as a set, so the window lasts
   * until the LAST of them finishes. The agent is working on its own clock in
   * there, so the plain turn window would call a healthy long-running tool
   * stalled.
   *
   * Default 1800000 ms (30 minutes); `0` falls back to
   * {@link AcpPluginConfig.turnStallMs}. It matches
   * `TOOL_OUTPUT_WAIT_MS = 30 * 60 * 1000` in `presets/acp/acp-guard.mjs`, so
   * the two halves of one turn agree on how long a tool may take.
   */
  turnStallToolMs?: number
  /**
   * How often the watchdog scans for silent turns, in milliseconds. A tuning /
   * test knob only: NO settings-page control exists for it — and none for the
   * two windows above either; the whole watchdog is configured in the patch
   * file. Default 30000 ms.
   */
  turnStallTickMs?: number
  /**
   * Total switch for the Antigravity transcript late-output path (see
   * docs/plan/archive/antigravity-late-output.md).
   *
   * Default ON, and only an AUTOMATICALLY recognised `agy acp` session arms a
   * watch: the agent id is user-editable, so recognition reads the launch
   * command line. The transcript format is private to Antigravity, so a
   * deployment that does not trust it sets this to `false` and the whole path
   * is off. Not editable from the settings page: a deployment key.
   */
  agyLateOutput?: boolean
  /**
   * Idle window of the Antigravity transcript watch: how long it may see no new
   * transcript step before standing down. Every new step extends it, so a long
   * background run is not cut off mid-work. `0` disables the whole mechanism.
   * A deployment key (no settings-page control). Default 1800000 ms (30 min).
   */
  agyLateOutputMaxMs?: number
  /**
   * Absolute hard ceiling on the Antigravity transcript watch, from arm time;
   * activity never extends it. `0` = no ceiling. A deployment key. Default 0.
   */
  agyLateOutputCeilingMs?: number
  /**
   * The `acp_delegate` deployment baseline (see {@link AcpDelegateConfig}).
   * Two layers: this baseline plus the settings-page override persisted in
   * `agents.json`; both hot-apply without a restart. `guidance` defaults to
   * `off` — the tool is not registered until a deployment or the settings
   * page opts in.
   */
  delegate?: AcpDelegateConfig
}
