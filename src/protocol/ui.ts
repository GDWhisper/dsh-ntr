/**
 * Settings-page preferences: the display and lifecycle knobs the panel edits and the host enforces.
 *
 * Part of the protocol contract; the barrel is `src/protocol.ts` and every
 * existing `../protocol.ts` import keeps resolving through it. Pure types,
 * constants and pure helpers only — no side effects, no Node APIs, no ACP SDK
 * runtime values (type-only SDK imports are erased at build time).
 */

/**
 * How the composer-edge agent tag shows liveness (the blue halo). `breath`
 * pulses the halo at the speed below; `steady` shows a constant glow.
 * Plugin-private display preference, persisted with the agent registry.
 */
export interface AcpTagHalo {
  mode: 'breath' | 'steady'
  speed: 'slow' | 'normal' | 'fast'
}
/**
 * `default/agent-auto`: what a conversation with NO explicit default runs on.
 *
 * `agentId` is absent only for an empty roster. `source` says WHY, so the panel
 * can present it as「自动选择」instead of implying the user chose that agent —
 * `last-used` carries the model / effort the conversation will start on,
 * `first-available` is the fresh-install floor (roster order) and carries
 * neither (that agent has no history to continue from).
 */
export interface AcpAutoDefaultAnswer {
  agentId?: string
  source: 'last-used' | 'first-available' | 'none'
  /**
   * The adapter model id (`agentId` or `agentId@choice`), `last-used` only.
   *
   * This is the SEEDED value, not the raw remembered field: it has already been
   * validated against the agent's live catalog by `autoDisplayedDefaults`, so it
   * is exactly what the first turn runs. A reader must display it as-is and must
   * NOT re-derive a route of its own — a second computation of the same truth is
   * how the composer chip and the turn came to disagree.
   */
  modelId?: string
  /** The thought level, `last-used` only, seeded for `modelId` just like above. */
  effort?: string
}
/** `default/agent-auto`: the derived fallback route (absent on an older host half). */
export type AutoDefaultResult = { auto?: AcpAutoDefaultAnswer }
/** Default when nothing was ever saved: the breathing halo at normal speed. */
export const DEFAULT_TAG_HALO: AcpTagHalo = { mode: 'breath', speed: 'normal' }
/** `ui/tag-halo`: read the halo preference. */
export type TagHaloResult = { halo: AcpTagHalo }
/** `ui/tag-halo-set`: write the halo preference. */
export interface TagHaloSetPayload { halo: AcpTagHalo }

/** Visual style rendered behind the NTR blank welcome screen. */
export type AcpHeroBackdropStyle = 'particles' | 'aurora' | 'constellation'
/** Display scale preset for the NTR blank welcome screen backdrop. */
export type AcpHeroBackdropSize = 'compact' | 'large' | 'huge'
/** Particle / star count preset for particle and constellation backdrops. */
export type AcpHeroBackdropDensity = 'sparse' | 'normal' | 'dense'
/** Animation intensity preset for all backdrop styles. */
export type AcpHeroBackdropMotion = 'calm' | 'normal' | 'lively'

/**
 * How the NTR blank welcome screen paints the selected agent's icon behind
 * the hero title and composer card. Plugin-private display preference,
 * persisted with the agent registry.
 */
export interface AcpHeroBackdrop {
  enabled: boolean
  style: AcpHeroBackdropStyle
  size: AcpHeroBackdropSize
  density: AcpHeroBackdropDensity
  motion: AcpHeroBackdropMotion
}

/** Default when nothing was ever saved: huge lively particle icon backdrop. */
export const DEFAULT_HERO_BACKDROP: AcpHeroBackdrop = {
  enabled: true,
  style: 'particles',
  size: 'huge',
  density: 'normal',
  motion: 'lively',
}

/**
 * Browser-safe normalizer for persisted or RPC-returned welcome backdrop settings.
 * Falls back field-by-field to {@link DEFAULT_HERO_BACKDROP} so partial or future
 * enum values can never crash the canvas renderer.
 */
export function normalizeHeroBackdrop(value: unknown): AcpHeroBackdrop {
  if (value === null || typeof value !== 'object') return { ...DEFAULT_HERO_BACKDROP }
  const raw = value as Record<string, unknown>
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_HERO_BACKDROP.enabled,
    style: raw.style === 'particles' || raw.style === 'aurora' || raw.style === 'constellation'
      ? raw.style
      : DEFAULT_HERO_BACKDROP.style,
    size: raw.size === 'compact' || raw.size === 'large' || raw.size === 'huge'
      ? raw.size
      : DEFAULT_HERO_BACKDROP.size,
    density: raw.density === 'sparse' || raw.density === 'normal' || raw.density === 'dense'
      ? raw.density
      : DEFAULT_HERO_BACKDROP.density,
    motion: raw.motion === 'calm' || raw.motion === 'normal' || raw.motion === 'lively'
      ? raw.motion
      : DEFAULT_HERO_BACKDROP.motion,
  }
}
/** `ui/hero-backdrop`: read the welcome backdrop preference. */
export type HeroBackdropResult = { backdrop: AcpHeroBackdrop }
/** `ui/hero-backdrop-set`: write the welcome backdrop preference. */
export interface HeroBackdropSetPayload { backdrop: AcpHeroBackdrop }

/**
 * The badge prepended to an NTR session's generated title when the settings
 * toggle is on. The title is host-owned session data (the `session/title`
 * log event), so the prefix shows everywhere the title shows: the sidebar
 * row, the conversation header, and search results. Kept ASCII-short so the
 * placeholder's own budget stays intact.
 */
export const SESSION_TITLE_PREFIX = '[NTR] '
/** Default when nothing was ever saved: on, so titles carry the [NTR] prefix. */
export const DEFAULT_SESSION_TITLE_PREFIX = true
/** How generated NTR session titles are prefixed. */
export type SessionTitlePrefixMode = 'off' | 'ntr' | 'agent'
export const SESSION_TITLE_PREFIX_MODES: readonly SessionTitlePrefixMode[] = ['off', 'ntr', 'agent']
/** Default prefix mode when nothing was ever saved: use the agent short name (`[NTR] ` is the fallback and an option). */
export const DEFAULT_SESSION_TITLE_PREFIX_MODE: SessionTitlePrefixMode = 'agent'
/** Longest accepted custom agent short name in Unicode code points. */
export const SESSION_TITLE_SHORT_NAME_MAX = 24
/**
 * Built-in short display names for preset agents when `SessionTitlePrefixMode`
 * is `'agent'`. Short-word-first: drops redundant `Code` / `CLI` / `Agent`
 * suffixes and abbreviates multi-word names (`CodeBuddy Code` → `CB`,
 * `Antigravity CLI` → `AGY`, `Oh My Pi` → `OMP`).
 */
export const AGENT_TITLE_SHORT_NAMES: Readonly<Record<string, string>> = {
  pi: 'Pi',
  omp: 'OMP',
  codebuddy: 'CB',
  doubao: 'Doubao',
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  qwen: 'Qwen',
  kiro: 'Kiro',
  qoder: 'Qoder',
  'qoder-cn': 'QoderCN',
  'qoder-acp': 'QoderACP',
  'qoder-cn-acp': 'QoderCNACP',
  agy: 'AGY',
  grok: 'Grok',
  gemini: 'Gemini',
  copilot: 'Copilot',
  cline: 'Cline',
  kilo: 'Kilo',
  kimi: 'Kimi',
  auggie: 'Auggie',
  goose: 'Goose',
  junie: 'Junie',
  devin: 'Devin',
  vibe: 'Vibe',
  glm: 'GLM',
  phanthy: 'Phanthy',
}

const RESERVED_SHORT_NAME_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
])

/** True when `agentId` is safe to store as a short-name map key (non-blank, non-prototype). */
export function isValidTitleShortNameKey(agentId: string): boolean {
  return agentId !== '' && agentId.trim() === agentId && !RESERVED_SHORT_NAME_KEYS.has(agentId)
}

/** True when `agentId` ships a built-in title short-name preset. */
export function hasPresetTitleShortName(agentId: string): boolean {
  return Object.hasOwn(AGENT_TITLE_SHORT_NAMES, agentId)
}

/** Sanitize a single short name: strip control/zero-width/bidi chars, collapse spaces, and trim. */
export function normalizeTitleShortName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Resolve the built-in short name for `agentId`, falling back to `fallbackName`
 * (typically the agent's display title, capped to {@link SESSION_TITLE_SHORT_NAME_MAX}
 * code points) or the raw `agentId`.
 */
export function presetTitleShortName(agentId: string, fallbackName?: string): string {
  if (hasPresetTitleShortName(agentId)) return AGENT_TITLE_SHORT_NAMES[agentId]
  const cleanFallback = typeof fallbackName === 'string' ? normalizeTitleShortName(fallbackName) : ''
  const base = cleanFallback !== '' ? cleanFallback : agentId
  const chars = Array.from(base)
  return chars.length > SESSION_TITLE_SHORT_NAME_MAX
    ? chars.slice(0, SESSION_TITLE_SHORT_NAME_MAX).join('').trim()
    : base
}

/**
 * Coerce a persisted or RPC title-prefix mode (including legacy booleans).
 * Missing or unreadable values fall back to {@link DEFAULT_SESSION_TITLE_PREFIX_MODE}.
 */
export function normalizeSessionTitlePrefixMode(raw: unknown): SessionTitlePrefixMode {
  if (raw === 'off' || raw === 'ntr' || raw === 'agent') return raw
  if (raw === true) return DEFAULT_SESSION_TITLE_PREFIX_MODE
  if (raw === false) return 'off'
  return DEFAULT_SESSION_TITLE_PREFIX_MODE
}

/**
 * Resolve the effective mode from a pair of `(mode, legacyBoolean)` fields:
 * a valid 3-way `mode` wins; otherwise fall back to `legacyBoolean` (and then
 * {@link DEFAULT_SESSION_TITLE_PREFIX_MODE}).
 */
export function resolveTitlePrefixMode(mode: unknown, legacyBoolean: unknown): SessionTitlePrefixMode {
  if (mode === 'off' || mode === 'ntr' || mode === 'agent') return mode
  return normalizeSessionTitlePrefixMode(legacyBoolean)
}

/**
 * Browser-safe normalizer for persisted or RPC-returned custom short-name maps.
 * Drops blank, reserved prototype, non-string, or overlong entries instead of throwing.
 */
export function normalizeTitleShortNames(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidTitleShortNameKey(id) || typeof value !== 'string') continue
    const clean = normalizeTitleShortName(value)
    if (clean === '' || Array.from(clean).length > SESSION_TITLE_SHORT_NAME_MAX) continue
    out[id] = clean
  }
  return out
}

/**
 * Resolve the actual prefix string prepended to a generated session title
 * (including its trailing space), given the active mode and agent identity.
 */
export function resolveSessionTitlePrefix(
  mode: SessionTitlePrefixMode,
  agentId: string,
  agentTitle?: string,
  shortNameOverrides?: Readonly<Record<string, string>>,
): string {
  if (mode === 'off') return ''
  if (mode === 'ntr') return SESSION_TITLE_PREFIX
  const override = shortNameOverrides !== undefined && Object.hasOwn(shortNameOverrides, agentId)
    ? normalizeTitleShortName(shortNameOverrides[agentId])
    : ''
  const label = override !== '' ? override : presetTitleShortName(agentId, agentTitle)
  return label === '' ? SESSION_TITLE_PREFIX : `[${label}] `
}

/** Maximum length of an agent-defined mode id (the default-mode field and `session/set_mode`). */
export const DEFAULT_MODE_MAX = 128
/** `ui/session-title-prefix`: read the title-prefix setting in force. */
export interface SessionTitlePrefixResult {
  /** Legacy boolean view: `true` whenever a prefix is active (`mode !== 'off'`). */
  titlePrefix: boolean
  /** Exact 3-way mode; absent on older hosts. */
  mode?: SessionTitlePrefixMode
  /** Custom per-agent short-name overrides (only entries differing from preset/default). */
  shortNames?: Record<string, string>
}
/** `ui/session-title-prefix-set`: update the prefix mode and/or per-agent short names. */
export interface SessionTitlePrefixSetPayload {
  /** Legacy boolean write (`true` → default `'agent'`, `false` → `'off'`). */
  titlePrefix?: boolean
  /** Explicit 3-way mode write (takes precedence over `titlePrefix` if both are sent). */
  mode?: SessionTitlePrefixMode
  /** Patch map: string sets override; `null` or blank restores preset/default. */
  shortNames?: Record<string, string | null>
}

/**
 * `ui/skills-mcp`: whether the built-in read-only `dsh-skills` MCP server is
 * offered to agents. Default off; the answer is the value the host would use
 * for the NEXT session it creates (the switch never touches a live process).
 */
import type { AcpMcpServerDef, AcpMcpTransport } from './agent-def.ts'

export type SkillsMcpResult = { skillsMcpEnabled: boolean }
/** `ui/skills-mcp-set`: write the switch. Strictly a boolean, strict persist. */
export interface SkillsMcpSetPayload { skillsMcpEnabled: boolean }

/** Read-only summary of one host MCP server (manager entry, `dsh-mcp-client` row, or `dsh-mcp-manager/server` row) shown on the MCP settings page. */
export interface AcpHostMcpServerSummary {
  name: string
  transport: AcpMcpTransport
  enabled: boolean
  /** True when the host entry contains `${credential:...}` (or other `${...}`) templates and is skipped. */
  hasCredentialTemplate?: boolean
  /** True when the host entry requires host-managed OAuth credentials and is skipped. */
  hasOAuth?: boolean
  /** True when a stdio entry declares `cwd` (ACP wire format does not carry per-server cwd). */
  hasCwd?: boolean
  /** Whether this host entry is eligible to be synced when host sync is enabled. */
  syncable: boolean
}

/**
 * Unified MCP configuration managed on the settings page's「MCP」tab.
 * - `servers`: plugin-wide shared MCP servers offered to every non-opted-out agent.
 * - `hostSyncEnabled`: whether syncable host MCP entries are merged at session creation.
 * - `disabledSharedServers`: names of plugin-wide shared servers toggled off (omitted when empty).
 * - `disabledHostServers`: names of host-synced servers excluded from NTR sync (omitted when empty).
 * - `hostAvailable`: whether a host MCP source (`ctx.mcpManager` or the loader's `dsh-mcp-client` / `dsh-mcp-manager/server` rows) is readable.
 * - `hostServers`: read-only summary of host entries when `hostAvailable` is true.
 */
export interface AcpSharedMcpSettings {
  servers: AcpMcpServerDef[]
  hostSyncEnabled: boolean
  disabledSharedServers?: string[]
  disabledHostServers?: string[]
  hostAvailable: boolean
  hostServers?: AcpHostMcpServerSummary[]
}
/** `ui/shared-mcp`: read the unified MCP settings in force. */
export type SharedMcpResult = { sharedMcp?: AcpSharedMcpSettings }
/** `ui/shared-mcp-set`: update shared servers, host sync toggle, and/or per-server disabled lists (strict persist). */
export interface SharedMcpSetPayload {
  servers?: AcpMcpServerDef[]
  hostSyncEnabled?: boolean
  disabledSharedServers?: string[]
  disabledHostServers?: string[]
}

/** The approval deadline the settings page can edit, by field name. ONE window. */
export type ApprovalDeadlineKey = 'permissionTimeoutMs' | 'elicitationTimeoutMs'

/**
 * The idle-release windows the settings page offers, in MILLISECONDS.
 *
 * ONE ladder, shared by both halves: the browser snaps its slider to these
 * values and the host accepts only these values, so a window the slider can
 * produce is always a window the host runs. The first rung is 1 minute (an
 * aggressive release), the rest are 5-minute steps up to an hour.
 */
export const IDLE_RELEASE_MS: readonly number[] = [
  60_000, 300_000, 600_000, 900_000, 1_200_000, 1_500_000, 1_800_000, 2_100_000, 2_400_000, 2_700_000, 3_000_000, 3_300_000, 3_600_000,
]

/**
 * The built-in idle-release window for chat processes: 30 minutes.
 *
 * Lives beside the ladder it is a rung of, so the two cannot drift: a
 * deployment that names no window of its own runs this, and the settings
 * page's reset returns to it.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 1_800_000

/**
 * The idle-release window for chat processes, as the settings page edits it.
 *
 * The window is the HOST default: an agent that names its own
 * {@link AcpAgentDef.idleTimeoutMs} keeps it, and a probe-only process (one
 * that never hosted a session) still honors the short probe window — see
 * `AGENTS/protocol.md` §5.
 */
export interface AcpIdleRelease {
  /** The window in force, in ms. */
  idleTimeoutMs: number
  /**
   * The window a RESET returns to: the deployment baseline when the config
   * file names one, else the built-in default (30 minutes).
   */
  defaultIdleTimeoutMs: number
  /**
   * The window `cordis.patch.yml` names, when it names one. Reported only
   * when the file actually names one: the settings card must not say "the
   * file asks for 30 minutes" about a file that says nothing.
   */
  configuredIdleTimeoutMs?: number
}
/** `ui/idle-release`: read the idle-release window in force. */
export type IdleReleaseResult = { idleRelease?: AcpIdleRelease }
/**
 * `ui/idle-release-set`: write the idle-release window, or drop the persisted
 * override with `reset` so the built-in default applies again.
 */
export interface IdleReleaseSetPayload {
  /** The window to run, in ms; omitted when `reset` is true. */
  idleTimeoutMs?: number
  /** Drop the persisted override so the built-in default applies again. */
  reset?: boolean
}

/**
 * What an EXPIRED approval deadline does. Three modes, and only three — an
 * unanswered ask either gets answered for you, keeps waiting, or is refused.
 *
 * - `abort`: answer `cancelled`. The operation is refused and the agent
 *   continues with that answer.
 * - `auto`: answer the ask with the option the AGENT's own kinds imply
 *   (`allow_always` → `allow_once` → `reject_once` → `reject_always` → the
 *   first option), and the agent CONTINUES executing. This is unattended
 *   operation: the plugin may end up approving something nobody looked at,
 *   which is why it is opt-in and why the outcome is announced.
 * - `wait` (default): never expire. The ask stays pending, visibly, until a
 *   human answers it or the session is cancelled.
 *
 * Same three modes as OmniTerm dev's `acp_perm_timeout_mode`, under the same
 * names. The plugin's own default is `wait`, not `abort` and not `auto`: a
 * permission ask is a question for a human, so the safe default is to keep
 * waiting rather than to refuse (or worse, approve) on their behalf.
 */
export type PermissionTimeoutMode = 'abort' | 'auto' | 'wait'

/**
 * What an expired QUESTION ask does (`askKind: 'question'`).
 *
 * A question is not an approval: the agent is asking which answer the user
 * wants, not whether an operation may run. There is therefore no
 * `abort` / `auto` / `wait` axis here — the only choice is whether the plugin
 * may answer on the user's behalf at all.
 *
 * - `cancel` (default): the ask expires unanswered. Nothing is guessed.
 * - `first`: the first usable option is sent, and the notice names it.
 *
 * ACP declares no "recommended option" (an option is `optionId` / `name` /
 * `kind`, where `kind` is approval vocabulary), so `first` is an approximation
 * the user opts into — never the agent's own recommendation. See
 * docs/plan/agy-question-asks.md.
 */
export type QuestionTimeoutMode = 'cancel' | 'first'

/**
 * What the settings page's approval-deadline card shows: the values in force,
 * plus the facts that explain why a value the user did not pick is winning.
 *
 * `configured` is present only when `cordis.patch.yml` names a key — a settings
 * override outranks it, and the card must say so rather than silently showing
 * the override. `configuredMode` is the same fact about the mode.
 */
export interface AcpApprovalDeadlines {
  /**
   * The one wait window, in ms. `0` means 不等待 — the ask is settled on
   * arrival, without asking anyone, and only the `auto` mode runs it.
   * Never expiring is the `mode`'s business.
   *
   * It covers BOTH places an ask can live (the conversation's approval card
   * and the settings panel's ledger): one question, one answer, one number.
   */
  permissionTimeoutMs: number
  /** Independent form-question window; `0` means no deadline. Absent on older hosts. */
  elicitationTimeoutMs?: number
  /** What an expired QUESTION ask does; absent = `cancel` (older hosts). */
  questionTimeoutMode?: QuestionTimeoutMode
  /** What an expired deadline does. Always present: `wait` is the default. */
  mode: PermissionTimeoutMode
  /** The config-file value for the window, when the file names one. */
  configured?: Partial<Record<ApprovalDeadlineKey, number>>
  /** The config-file baseline for `mode`, when the file names one. */
  configuredMode?: PermissionTimeoutMode
}
/**
 * `ui/approval-deadlines`: read the deadlines in force. `deadlines` is absent
 * on a host half from before the card existed, which hides the card rather than
 * showing a number the browser invented.
 */
export type ApprovalDeadlinesResult = { deadlines?: AcpApprovalDeadlines }
/**
 * One write to the approval-deadline settings: the window, and the mode.
 * Omitted keys keep their current value — a card that only moved the mode
 * must not reset the number.
 */
export interface ApprovalDeadlinePatch {
  permissionTimeoutMs?: number
  elicitationTimeoutMs?: number
  mode?: PermissionTimeoutMode
  /** Only for question asks; `cancel` is the default and is not persisted. */
  questionTimeoutMode?: QuestionTimeoutMode
}
/**
 * `ui/approval-deadlines-set`: write the deadline, or the mode.
 * `reset: true` drops the persisted override so the `cordis.patch.yml`
 * baseline (or the built-in default) applies again.
 */
export interface ApprovalDeadlinesSetPayload extends ApprovalDeadlinePatch {
  reset?: boolean
}

/**
 * The delegation guidance rungs the settings page offers, in order of how
 * strongly the `acp_delegate` tool's description steers the model toward it.
 *
 * ONE ladder, shared by both halves (the same discipline as
 * {@link IDLE_RELEASE_MS}): the browser offers only these four rungs and the
 * host accepts only these four. The guidance rung doubles as the REGISTRATION
 * switch — `off` means the tool is not registered at all (a clean request
 * header: the native model never sees the capability), `on` registers the base
 * description, `enhanced` appends a MUST sentence (a soft constraint), and
 * `force` additionally masks the host's native delegation tools per agent.
 * There is no separate `enabled` key: one truth, one knob.
 */
export const DELEGATE_GUIDANCE = ['off', 'on', 'enhanced', 'force'] as const
export type DelegateGuidance = (typeof DELEGATE_GUIDANCE)[number]

/**
 * The session-level policy shape a delegation runs under — the ONE
 * authoritative definition, shared by the delegate service, `LiveSession`, the
 * RPC seam and the manager. A delegation ALWAYS runs `{auto, 0}` (answer on
 * arrival, the agent continues); there is no permission-mode knob. It is set
 * on the delegated `sessionId` BEFORE the prompt and never writes a
 * bridge-level field, so the main conversation's approval settings stay
 * byte-for-byte. `preferOnce` asks the auto answer to prefer `allow_once` over
 * `allow_always` on a shared (non-A1) process, where an `allow_always` memory
 * could leak into the main session's later asks.
 */
export interface AcpDelegatePolicy {
  mode: PermissionTimeoutMode
  windowMs: number
  preferOnce?: boolean
  /**
   * When true (paired with `mode: 'auto', windowMs: 0`), approve only tool
   * calls whose declared ACP `ToolCall.kind` is strictly read-only
   * (`read` / `search` / `think` / `fetch`); refuse every other kind (write,
   * execute, unknown, or `switch_mode`) immediately with `cancelled`.
   */
  allowReadOnlyOnly?: boolean
}

/**
 * The delegate-only `startSession` options — the ONE authoritative shape shared
 * by the delegate service's host seam, the manager and the RPC service. The
 * `/acp` RPC face never passes them: without opts the legacy path runs verbatim
 * (roots-only fence, no spawn alignment). With opts the cwd is validated BEFORE
 * any process starts, so a refused cwd never spawns a throwaway child.
 *
 * `extraRoots` are roots trusted for THIS session only, on top of the agent's
 * `allowedCwdRoots` — the same authorization the chat path uses: the calling
 * DSH session's workspace is a directory the USER picked, never a root the
 * model invented. `alignSpawnCwd` additionally runs the agent PROCESS in the
 * validated session cwd (agents like codebuddy fix their workspace at spawn).
 */
export interface AcpStartSessionOpts {
  extraRoots?: readonly string[]
  alignSpawnCwd?: boolean
  /**
   * Host-internal: a temporary advisor session. It never appears in browser
   * frames or `sessions/list` (D17 / R13); the advisor reads it over the
   * manager port only.
   */
  hidden?: boolean
  /**
   * Host-internal: route this session onto the dedicated `{ kind: 'assistant' }`
   * isolated process scope so assistant-only loopback MCP tools never touch
   * shared `{ kind: 'agent' }` processes.
   */
  assistantScope?: true
}

/** Built-in default: off — no deployment's request header changes by default. */
export const DEFAULT_DELEGATE_GUIDANCE: DelegateGuidance = 'off'

/**
 * RETIRED — there is no delegation-mode preference any more, and nothing reads
 * this constant. Whether a delegation gets a real child Session is a HOST
 * capability fact (`continuableAvailable`: session persistence + query), never
 * a user or model choice: the two forms rendered as two different UI shapes
 * (an inspectable child row vs. an inert "external task" row), which read as
 * flakiness rather than as a setting. Kept one release as a tombstone so an
 * older browser half importing it still links; delete with the next breaking
 * change. AGENTS.md constraint 40 carries the ruling.
 */
export const DEFAULT_DELEGATE_CONTINUABLE = true

/**
 * The single-delegation silence-window bounds, in MILLISECONDS — the ONE source shared
 * by the host validator (`validateDelegateMs`), the persisted-read filter
 * (`SettingsService.loadPersistedSettings`) and the browser's minute-input
 * guard. 1 second … 24 hours. The built-in DEFAULT is deliberately NOT a
 * constant here: it follows the global background-task long window (see
 * `SettingsService.delegateSettings` / {@link AcpDelegateSettings.defaultTimeoutMs}).
 */
export const DELEGATE_TIMEOUT_MIN_MS = 1_000
export const DELEGATE_TIMEOUT_MAX_MS = 86_400_000

/**
 * Upper bound of one agent's free-text delegation description, in UTF-16 code
 * units. It rides in the tool schema (the caller reads it before choosing an
 * agent), so a paragraph would cost every request's header: 300 characters is
 * enough for "what this agent is good at" without crowding out the roster.
 */
export const DELEGATE_DESCRIPTION_MAX = 300

/**
 * Upper bound of one agent's delegation IDENTITY tag, in UTF-16 code units.
 * The tag is a short classification ("Code review"), not a sentence — the
 * description carries the detail. It rides the same roster row as the
 * description, so it must stay short enough not to dominate the line.
 */
export const DELEGATE_IDENTITY_MAX = 40

/**
 * Per-agent delegation profile: the three choice-axis defaults, an optional
 * identity tag and an optional free-text description of what that agent is
 * good at.
 *
 * Axis values are NON-EMPTY strings; an absent key means "follow the agent
 * process's own default" (the axis is simply not written). These are persisted
 * preferences: a value the agent no longer offers stays stored and is marked
 * stale at runtime — validation checks shape only, never the catalog.
 *
 * The `description` is written by the USER for the CALLER's benefit: it is
 * rendered into `acp_delegate`'s `agent` parameter description so the main
 * agent can pick the right delegate without probing every agent. It never
 * reaches the delegated agent itself (that sees only the task text).
 *
 * The `identity` is the same kind of fact, one level coarser: a controlled tag
 * the caller can compare ACROSS rows without parsing prose. It is descriptive
 * ONLY — it never joins the axis value chain (explicit arg > persisted default
 * > the agent process's own default) and the runtime never reads it, so
 * renaming a tag cannot change how a run executes.
 */
export interface AcpDelegateAgentDefaults {
  /** Whether this agent participates in `acp_delegate`; omitted means enabled (only `false` is persisted). */
  enabled?: boolean
  model?: string
  effort?: string
  mode?: string
  /** What this agent is good at; trimmed, at most {@link DELEGATE_DESCRIPTION_MAX}. */
  description?: string
  /** A short classification tag the caller can compare across rows; trimmed, at most {@link DELEGATE_IDENTITY_MAX}. */
  identity?: string
}

/** The delegate setting a write may name, by field name. */
export type DelegateSettingKey = 'guidance' | 'timeoutMs' | 'defaultAgent' | 'agentDefaults' | 'agentOrder'

/**
 * What the settings page's delegation card shows: the values in force, plus
 * the facts that explain why a value the user did not pick is winning.
 *
 * `configured` is present only for keys `cordis.patch.yml` actually names — a
 * settings override outranks the baseline, and the card must say so rather
 * than silently showing the override. `toolAvailable` / `restrictAvailable`
 * report whether the host offers tool registration / per-agent masking: when
 * false, the card says the switch cannot take effect instead of pretending
 * the request header changed.
 */
export interface AcpDelegateSettings {
  guidance: DelegateGuidance
  timeoutMs: number
  /**
   * The delegation default-agent override in force; `undefined` = follow the
   * global default agent. Optional so pre-existing fakes keep validating.
   */
  defaultAgent?: string
  /** The current global default agent — a display fact, never an override. */
  globalDefaultAgent?: string
  /** `defaultAgent ?? globalDefaultAgent`: what the card's「当前：X」shows. */
  resolvedDefaultAgent?: string
  /**
   * The agent order in force for the delegation roster and the settings cards:
   * the settings-page override when present, else the deployment baseline.
   * Absent = live registry order. Unknown ids are ignored by the consumer.
   */
  agentOrder?: string[]
  /**
   * The per-agent choice defaults in force (override merged over baseline);
   * `undefined` reads as `{}`. Stale entries stay listed — the runtime marks
   * them, it never silently deletes a persisted preference.
   */
  agentDefaults?: Record<string, AcpDelegateAgentDefaults>
  /**
   * The window a RESET returns to: the deployment baseline when the config
   * file names one, else the global background-task long window (the built-in
   * default — the same split {@link AcpIdleRelease.defaultIdleTimeoutMs} keeps).
   * ABSENT on an older host half: the card then offers no reset rather than
   * inventing a baseline (mixed-version guard — never fabricate the old half).
   */
  defaultTimeoutMs?: number
  /**
   * Deployment baseline facts: only keys cordis.patch.yml actually names —
   * including `defaultAgent` / `agentDefaults` once the file names them (the
   * Pick follows {@link DelegateSettingKey}, so the new keys ride along).
   */
  configured?: Partial<Pick<AcpDelegateSettings, DelegateSettingKey>>
  toolAvailable: boolean
  restrictAvailable: boolean
  /**
   * Whether THIS host can back a delegation with a real child Session
   * (`sessionPersistence` + `sessionQuery` present). It selects the provider —
   * `true` → `acp-local` (the catalog row carries live state, an elapsed clock
   * and an openable detail view), `false` → the external leaf (no child
   * Session, so the row is inert). A capability fact, never a switch.
   *
   * ABSENT means the host half never reported it (older runtime), which is NOT
   * the same as `false`: the card renders no related line at all rather than
   * claiming a degradation it cannot prove. Only an explicit `false` shows the
   * external-only warning.
   */
  continuableAvailable?: boolean
}
/**
 * `ui/delegate`: read the delegation settings in force. `delegate` is absent
 * on a host half from before the card existed, which hides the card rather
 * than showing a number the browser invented.
 */
export type DelegateResult = { delegate?: AcpDelegateSettings }
/**
 * `ui/delegate-set`: write delegation settings. Omitted keys keep their
 * current value — a card that only moved the guidance must not reset the
 * window. `timeoutMs` accepts any integer in [1000, 86400000]; the guidance
 * rungs are the whole vocabulary. `defaultAgent` sets an explicit override;
 * `agentDefaults` merges per-agent entries (a `null` entry DELETES that
 * agent's override, an `{}` entry is a valid all-default override that masks
 * the baseline). `reset` accepts every {@link DelegateSettingKey}.
 */
export interface DelegateSetPayload {
  guidance?: DelegateGuidance
  timeoutMs?: number
  /** Set the explicit delegation default-agent override (a legal agent id). */
  defaultAgent?: string
  /**
   * Replace the delegation roster order with this list of legal agent ids.
   * Unknown ids are allowed at the shape door and ignored when rendering;
   * unlisted configured agents follow in the live registry order.
   */
  agentOrder?: readonly string[]
  /**
   * Per-agent choice overrides to merge into the persisted map: `null`
   * deletes the entry (baseline decides again), `{}` stores an explicit
   * all-default override that SHADOWS the baseline for that agent.
   */
  agentDefaults?: Record<string, AcpDelegateAgentDefaults | null>
  /** Drop the persisted overrides for these keys; baseline/default decides again. */
  reset?: readonly DelegateSettingKey[]
}
