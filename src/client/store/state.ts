/**
 * The store state shapes: the `UiState` snapshot React reads, the records it
 * carries, and {@link createInitialUiState}. Split out of `src/client/store.ts`
 * (split plan P3a), which re-exports the types and constants unchanged.
 */

import type { AcpAutoDefaultAnswer, AcpAdvisorCallLog, AcpAdvisorModelInfo, AcpAdvisorModelOption, AcpAdvisorPresetOption, AcpAdvisorReviewPhase, AcpAdvisorSessionState, AcpAdvisorSettings, AcpAdvisorTrigger, AcpApprovalDeadlines, AcpConversationChoice, AcpDelegateSettings, AcpHeroBackdrop, AcpIdleRelease, AcpPresetStatus, AcpReleaseCause, AcpSharedMcpSettings, AcpTagHalo, AgentAuthMethodView, AgentCatalogResult, AgentProbeModelsResult, AgentSessionCapsResult, AgentSkillEntry, AgentUsageResult, AgentView, ChatSessionView, DetectedAgentInfo, NativeSessionItemView, PluginUpdateState, SaveGateStatus, SessionTitlePrefixMode, SessionView, SubagentRecord } from "../../protocol.ts"
import type { AssistantSnapshot } from "../../protocol/assistant.ts"
import { DEFAULT_HERO_BACKDROP, DEFAULT_SAVE_GATE_TIMEOUT_MS, DEFAULT_SESSION_TITLE_PREFIX, DEFAULT_SESSION_TITLE_PREFIX_MODE, DEFAULT_TAG_HALO } from "../../protocol.ts"
import type { Block } from "./blocks.ts"
import type { PendingElicitation } from "./elicitation.ts"
import type { PendingPermission } from "./permission.ts"
import { DEFAULT_KNOWN_PRESETS } from "./presets.ts"
import type { SaveBanner } from "./save-gate.ts"
import type { SubagentDetailState } from "./subagent.ts"
import type { PluginReloadState } from "./reload.ts"
import type { PendingTurnCredit, TurnCreditsReading } from "./turn-credits.ts"

/** Cap on retained runtime-log lines; older entries fall off the front. */
export const LOG_MAX_ENTRIES = 200

/**
 * One chat-row lifecycle frame the browser applied. A `session/chat-list`
 * answer describes the host as of BEFORE frames that landed while its read was
 * in flight, so the answer replays them over the row list. Only rows the
 * answer already carries are patched: a `session/created` row the answer
 * never saw belongs to the next read, and appending it here would put another
 * conversation's row into this one's list.
 */
export interface ChatRowFrame {
  seq: number
  sessionId: string
  kind: 'released' | 'reset' | 'created' | 'closed'
  cause?: AcpReleaseCause
  reason?: string
  releasedAt?: number
}

/** The unary RPC face (narrowed `ctx.connection.rpc.call`). */
export type RpcCall = (channel: string, endpoint: string, payload: unknown) => Promise<
  | { ok: true; value: unknown }
  | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } }
>

/**
 * One observed ACP transcript, keyed by ACP session id. This is the ACP view
 * tab's data source: the native chat plane can only render text/reasoning
 * (that is the LLM adapter's entire chunk vocabulary), so the real tool calls,
 * plans and diffs live here and nowhere else.
 */
export interface ChatTranscript {
  /** The DSH chat session this ACP session belongs to (its refetch address). */
  owner: string
  session: SessionView
  blocks: Block[]
  /** Highest folded transcript seq (gap detection for the live stream). */
  seq: number
}

/**
 * One line of the settings page's ACP runtime log. Agent-side notices and
 * session-release reasons land here (bounded, append order oldest→newest);
 * failures of the settings page's OWN actions stay in {@link UiState.notice}.
 */
export interface AcpLogEntry {
  id: number
  at: number
  level: 'info' | 'error'
  text: string
  agentId?: string
  /** Quiet entries land in the log without bumping the unread dot (R5). */
  quiet?: boolean
  /** Structured advisor review facts, rendered field by field (D17/R5). */
  advisor?: AcpAdvisorCallLog
}

/**
 * One agent's 「原生会话」 settings tab state (memory-only, never persisted):
 * the capability read, the cwd query and the last listed page. The list is
 * owned by `NativeSessionsService`; the panel only renders it.
 */
export interface AgentSessionsUiState {
  /** Old host without the endpoints / explicit `unsupported` → false; absent = newer host, page not read yet. */
  supported?: boolean
  caps?: AgentSessionCapsResult
  cwd: string
  /** True when the current list covers all directories instead of filtering to one `cwd`. */
  allDirectories?: boolean
  items: NativeSessionItemView[]
  nextCursor?: string
  loaded: boolean
  loading: boolean
  loadingMore: boolean
  /** True while `loadAll` is auto-paging remaining cursor pages. */
  loadingAll?: boolean
  error?: string
  deletingSessionId?: string
  /** Active or recently completed batch-delete progress snapshot. */
  batchDelete?: {
    total: number
    completed: number
    deleted: number
    failed: number
    stopping?: boolean
  }
  /** Session id whose linked DSH conversations are currently being archived. */
  archivingSessionId?: string
  deleteError?: string
  notice?: string
}

export interface UiState {
  open: boolean
  /**
   * Bumped by {@link AcpStore.refreshLocale}. Labels resolve while rendering,
   * but memoized transcript rows compare props — this counter is what tells
   * them the language switched.
   */
  localeRev: number
  stream: 'init' | 'live' | 'down'
  agents: AgentView[]
  /**
   * Whether the host has answered `agents/list` at least once in this page.
   * `agents: []` alone cannot tell "no agent configured" from "not read yet";
   * a surface that offers a setup entry on an empty roster must wait for this.
   */
  agentsLoaded: boolean
  /**
   * Agent ids deleted during THIS page's lifetime. The host keeps a tombstone
   * for the same run, but a client-side copy lets the creation form warn before
   * a doomed save. Cleared only by a host restart, never by `resync`.
   */
  deletedAgentIds: string[]
  sessions: SessionView[]
  activeSessionId?: string
  blocks: Block[]
  permissions: PendingPermission[]
  elicitations: PendingElicitation[]
  busy: boolean
  /**
   * The settings page's one-line banner for its OWN action failures. Agent-side
   * runtime messages do not land here; they append to {@link logs} instead.
   */
  notice?: string
  /** Page-top save banners; failures stay until dismissed, success auto-hides. */
  saveBanners: SaveBanner[]
  /** Currently staged main-view conversation and whether it runs ACP mode. */
  stagedSession?: { sessionId: string; isAcp: boolean }
  /** Agent-side runtime log, append order oldest→newest, capped at {@link LOG_MAX_ENTRIES}. */
  logs: AcpLogEntry[]
  /** Lines appended since the user last opened the log; reset by {@link AcpStore.markLogsRead}. */
  logUnread: number
  /**
   * The plugin's OWN default ACP agent (the panel's ★ gesture) — which agent a
   * new ACP-mode conversation starts on. NOT the deployment default model: that
   * one is global to every mode, and nothing in this bundle writes it.
   */
  defaultAgent?: string
  /**
   * What a conversation runs on when {@link defaultAgent} is UNSET, plus where
   * that answer came from (last-used agent, else the first configured one).
   *
   * Kept separate from `defaultAgent` on purpose: the panel's「默认」badge means
   * "the user picked this", so a derived fallback must never be folded into it.
   * `undefined` means an older host half that answers no such endpoint.
   */
  autoDefault?: AcpAutoDefaultAnswer
  detectedAgents: DetectedAgentInfo[]
  detecting: boolean
  /**
   * Outcome of the last explicit re-detect (`重新检测与刷新`). Detection
   * usually finds exactly what the panel already renders — without this line
   * the button reads as dead. Set only by an explicit click, not the ambient
   * resync, and cleared again when that click's detection fails (a stale success
   * line next to the failure notice reads as if nothing happened).
   */
  detectSummary?: string
  /** Probed model catalogs per agent id (from `agent/probe-models`). */
  modelCatalogs: Record<string, AgentProbeModelsResult>
  /**
   * Per-agent ACP model surfaces (from `agent/catalog`) — the data source for
   * the conversation-side chips and the ACP-mode model seat. Kept apart from
   * {@link modelCatalogs} on purpose: that one is the panel's full probe
   * result (every choice an agent published), while this is the filtered,
   * ready-to-render list the seats offer.
   */
  seatCatalogs: Record<string, AgentCatalogResult>
  probingModels: Record<string, boolean>
  /**
   * Last probe failure per agent id, rendered next to the button that
   * triggered it. `notice` alone is not enough: it lives at the top of the
   * settings panel, so a probe failing below the fold (missing cwd, an agent
   * that never answers, …) reads as a dead button.
   */
  probeErrors: Record<string, string>
  /** Official agy account-quota snapshots, keyed by agent id. */
  agentUsage: Record<string, AgentUsageResult>
  /** Per-agent in-flight `agent/usage` reads, for the card's loading state. */
  loadingAgentUsage: Record<string, boolean>
  /**
   * The last probed login methods per agent id (from `agent/auth-methods`).
   * Absent means "not probed yet" — the panel shows no login entry until the
   * user's Login click probes, because a probe can start the agent process.
   */
  authMethods: Record<string, AgentAuthMethodView[]>
  /**
   * Whether the host can open a visible terminal window for a terminal-kind
   * login, as answered by `agent/auth-methods`. Only an explicit `false`
   * withholds the button — absent (an older host half) keeps it.
   */
  authTerminalWindow: Record<string, boolean>
  /**
   * Whether an agent's login methods carry release classifications
   * (`AgentAuthMethodsResult.versioned`): the panel renders its version
   * selector and folds the other release away only for these agents. Absent /
   * `false` = no selector and every method flat — an older host half, or an
   * agent whose two releases nobody measured (grouping those would be a guess).
   */
  authVersioned: Record<string, boolean>
  /**
   * The release the host detected from the agent's own configuration
   * (`AgentAuthMethodsResult.detectedRegion`, see `src/bridge/region-probe.ts`).
   * It is what the 「跟随」 choice actually follows: the panel groups by this
   * when no explicit `currentConfig.region` is stored. Absent = no evidence,
   * so every method stays flat; a stale value is cleared by the next readout.
   */
  authDetectedRegions: Record<string, 'cn' | 'intl'>
  /** Per-agent in-flight `agent/auth-methods` reads (the login strip's spinner). */
  loadingAuthMethods: Record<string, boolean>
  /** Last login-panel failure per agent id, rendered beside the login entry. */
  authErrors: Record<string, string>
  /**
   * Host-observed login state per agent id (the `agent/exposure` frame's
   * `authState`): `authenticated` once a login completed, a prompt answered,
   * or the agent's own probe said signed in; `unauthenticated` after an auth
   * refusal or an agent-kind login refusal, or after a terminal login failure
   * the probe confirms is signed out (a probe that cannot answer keeps a
   * prior `authenticated`).
   * Absent = no evidence yet (the protocol has no login-state query), so
   * the strip shows nothing. Memory-only — a page reload drops it, and the
   * persisted `lastAuthAt` on the definition is the durable half.
   */
  authStates: Record<string, 'authenticated' | 'unauthenticated'>
  /**
   * ACP agent sessions backing the chat session the composer control sits in.
   * Only meaningful together with {@link chatSessionsFor}: the control reads it
   * by chat session id, so a stale list from another conversation never renders.
   */
  chatSessions: ChatSessionView[]
  /** The DSH chat session id {@link chatSessions} was loaded for. */
  chatSessionsFor?: string
  /**
   * Live burst aggregate per ACP session id, from `turn/metrics`. Absent means
   * no measured burst yet; a row's persisted `burst` is the reload seed.
   */
  burstStats: Record<string, { outputTokens: number; burstMs: number; turnId: string; final: boolean }>
  /**
   * Agent-reported credits per completed turn, keyed by `turnCreditKey`
   * (chat session + host `turn-tail.seq`). Memory-only: a page reload drops
   * figures the bridge no longer replays.
   */
  turnCredits: Record<string, TurnCreditsReading>
  /** Unpaired `turn/credits` facts awaiting the host's `turn-tail` node. */
  pendingTurnCredits: PendingTurnCredit[]
  /**
   * The agent tag's halo preference (settings-editable display choice). The
   * tag reads it per render; the host answer in `resync` is the authority and
   * a write lands optimistically first.
   */
  tagHalo: AcpTagHalo
  /** Welcome-screen agent-icon backdrop preference (plugin-private). */
  heroBackdrop: AcpHeroBackdrop
  /**
   * Whether generated NTR session titles carry the `[NTR] ` badge (settings
   * toggle, default on). Writes land optimistically first; the host answer
   * is the authority. Only future title generations change — titles the host
   * already accepted are durable and stay as they are.
   */
  titlePrefix: boolean
  /** Exact 3-way prefix mode (`'off' | 'ntr' | 'agent'`). */
  titlePrefixMode: SessionTitlePrefixMode
  /** Custom per-agent title short-name overrides keyed by agent id. */
  titleShortNames: Record<string, string>
  /**
   * Whether the built-in read-only `dsh-skills` MCP server is offered to
   * agents (settings toggle, default off). Absent until the host answered —
   * an UNREAD value is never treated as on, and the toggle renders off with
   * no promise it can keep. Writes land optimistically first; the host answer
   * is the authority.
   */
  skillsMcpEnabled?: boolean
  /** Unified MCP settings (global servers + optional host sync). Absent on older hosts. */
  sharedMcp?: AcpSharedMcpSettings
  /**
   * The approval deadlines in force, as the settings card edits them. Absent on
   * a host half from before the card existed, which hides the card rather than
   * showing a number this browser invented. Writes land optimistically and the
   * host answer (returned by the same route) is the authority.
   */
  approvalDeadlines?: AcpApprovalDeadlines
  /**
   * The idle-release window in force, as the settings page edits it.
   * Absent on a host half from before the tab existed, which hides the
   * tab rather than showing a number this browser invented.
   */
  idleRelease?: AcpIdleRelease
  /**
   * The `acp_delegate` settings in force, as the subagent card edits them.
   * Absent on a host half from before the card existed, which hides the page
   * rather than showing a number this browser invented. Writes land
   * optimistically and the host answer (same route) is the authority.
   */
  delegate?: AcpDelegateSettings
  /**
   * The host's ACP-turn save gate. A pending entry means a profile write is
   * held until the turn finishes; the toast renders it and offers the explicit
   * force gesture. Absent from older hosts: the local default reads "idle".
   */
  saveGate: SaveGateStatus
  /** Advisor settings in force; absent on an older host half (hides the tab/control). */
  advisor?: AcpAdvisorSettings
  /**
   * Native models the advisor settings card can pick from; `undefined` = never
   * read (no staleness evidence), `[]` = read with none available.
   */
  advisorModels?: AcpAdvisorModelOption[]
  /** Whether the last `ui/advisor-models` read covered every provider (only then can a saved model be stale). */
  advisorModelsComplete?: boolean
  /** Discoverable host agent presets (conversation modes) for advisor visibility; `undefined` = never read. */
  advisorPresets?: AcpAdvisorPresetOption[]
  /** Whether the last `ui/advisor-presets` read succeeded (only then can a saved preset id be stale). */
  advisorPresetsReadable?: boolean
  /** Resolved per-model effort metadata, keyed by `advisorModelKey`. */
  advisorModelInfo?: Record<string, AcpAdvisorModelInfo>
  /** Transient global "advisor reviewing" state (D13). */
  advisorReview?: { active: boolean; startedAt?: number; reviewId?: string; dshSessionId?: string; phase?: AcpAdvisorReviewPhase; trigger?: AcpAdvisorTrigger }
  /** Transient full-chain-failure notice for the global overlay (D18). */
  advisorNotice?: { kind: 'chain_failed'; at: number }
  /** Personal assistant snapshot (`assistant/snapshot`). */
  assistant?: AssistantSnapshot
  /** Host support verdict: undefined = unknown yet, true = supported, false = older/disabled host. */
  assistantSupported?: boolean
  /** True while an `assistant/prompt` dispatch RPC is in flight. */
  assistantBusy?: boolean
  /** Last surface-owned assistant read/write/prompt error message. */
  assistantError?: string
  /** Effective advisor state per conversation, cached by the composer control. */
  advisorSessions: Record<string, AcpAdvisorSessionState>
  /**
   * Per-chat-session "does this conversation run the ACP preset" verdicts, as
   * reported by `session/chat-list` (host-read from the session log). The
   * composer surfaces fall back to this when the client runtime's session rows
   * carry no `agentPreset` (older hosts); a session never asked about is simply
   * absent.
   */
  acpMode: Record<string, boolean>
  /**
   * The plugin's OWN lifecycle records for external workers, keyed by
   * {@link subagentKey} (`dshSessionId + childId`). Live transitions arrive as
   * `subagents/record` frames; a `session/chat-list` answer carries the
   * terminal ones, so a reload or a host restart still answers them. The
   * panel LIST is still joined from the host's own catalog projection — a
   * catalog row with no record reads `unknown`, never succeeded.
   */
  subagents: Record<string, SubagentRecord>
  /**
   * Raw per-worker detail indexes (bounded, LRU-capped at
   * {@link MAX_SUBAGENT_DETAIL_WORKERS}), keyed like {@link subagents}. An
   * entry exists only once its detail was opened in this page; from then on
   * live frames append to it, and the first open reads history from
   * `subagents/detail`.
   */
  subagentDetails: Record<string, SubagentDetailState>
  /**
   * Agent skill rows for the `/` menu (from `agent/skills`), keyed by
   * {@link skillRowsKey}. The serving agent is part of the key, so switching
   * the binding invalidates by mismatch — no invalidation hook needed, the old
   * agent's rows just stop being looked up. `at` is the fetch time; past
   * {@link SKILL_MENU_TTL_MS} the rows read as "not asked yet" again. An EMPTY
   * rows array is a real answer ("this agent has no skills here"), never a
   * placeholder for "not asked yet" — that case is `undefined` from the reader.
   */
  agentSkills: Record<string, { at: number; rows: readonly AgentSkillEntry[] }>
  /**
   * Per-chat-session ACP agent binding, as reported by `session/chat-list`'s
   * `boundAgentId` (the host's intent map plus its live-session fallback): who
   * serves this conversation's NEXT message. `session/chat-bind` writes the
   * optimistic entry here the moment the click succeeds — the live session
   * list cannot reflect a switch until a turn materializes a session for the
   * new agent, and the chip would otherwise keep naming the previous agent.
   */
  chatBoundAgent: Record<string, string>
  /**
   * Per-chat-session agent lock, as reported by `chat/agent-locked` (the live
   * path) or `session/chat-list`'s `lockedAgentId` (the fallback): the first
   * ACP turn has STARTED, so this conversation belongs to that agent and
   * cannot be switched. The lock is provisional until that turn shows
   * something; `chat/agent-unlocked` removes it when it delivers nothing. The
   * composer hides its agent base and shows a read-only tag for this agent.
   * The id is kept even when the agent has been deleted from the roster — the
   * conversation is still locked to it.
   */
  chatLockedAgent: Record<string, string>
  /**
   * Optimistic per-chat-session agent lock recorded the moment the user sends
   * a message in an unlocked NTR conversation, before the host finishes
   * spawning/initializing the ACP session and emits `chat/agent-locked`.
   * Cleared when `chat/agent-locked` / `session/chat-list` confirms the lock,
   * when `chat/agent-unlocked` rolls it back, or when the send finishes without
   * locking.
   */
  chatPendingLock?: Record<string, string>
  /**
   * Per-chat-session serial for a lock THIS page saw arrive — bumped by the
   * `chat/agent-locked` frame (the live path, sent when the first turn starts)
   * or by a later `session/chat-list` answer that first reports `lockedAgentId`
   * (the fallback when the frame was missed). A rolled-back first turn followed
   * by a retry therefore gets a fresh serial, and its ceremony plays again.
   *
   * This is the animation's trigger, and the reason it cannot replay on a page
   * load: a conversation that is already locked when its list is first read
   * has no entry here. The composer's base and its edge tag
   * (`agent-lock-anim.ts`) play the shatter/condense hand-off only for a serial
   * they have not consumed.
   */
  agentLockReveal: Record<string, number>
  /**
   * The conversation's persisted pick — model and thought level — as reported by
   * `session/chat-list`'s `choice`, and written optimistically the moment a
   * picker commits one.
   *
   * This is the record that makes a conversation usable BEFORE it has ever run
   * a turn: without it the model / thought-level chips can only reflect a live
   * ACP session, which does not exist until the first message has already gone
   * out on whatever the agent's defaults were.
   */
  chatChoice: Record<string, AcpConversationChoice>
  /**
   * The model-seat shadow gate's own account of what it last decided, and why
   * (`src/client/index.tsx`'s `syncAcpMode`). Read-only, human-facing, and
   * rendered by the ACP view: every branch of that gate ends with the native
   * model seat either shadowed or not, and without this line the four ways it
   * can end "not shadowed" are indistinguishable from the outside — which is
   * exactly how "the ACP base still has not been replaced" became unreadable.
   */
  seatDiag: string
  /**
   * Diagnostic summary from the permission-seat blanking gate (`conversation.input.permission`).
   */
  permissionSeatDiag: string
  /**
   * Why slash isolation is not in force, when it is not (`idle` while it is).
   * Isolation degrades OPEN — an unrecognized source shape leaves the host's
   * commands in charge — so without this line the only symptom would be a menu
   * that quietly lists the wrong commands.
   */
  slashDiag: string
  /**
   * Observed ACP transcripts keyed by ACP session id. Only sessions the
   * conversation's ACP view asked for are watched (live `session/update`
   * frames fold straight into them), and the map is capped so a long browsing
   * session cannot accumulate every transcript it ever looked at.
   */
  chatTranscripts: Record<string, ChatTranscript>
  /**
   * State of the host's ACP-mode agent preset IN THE HARNESS ROSTER (the entry
   * the new-session picker shows). `undefined` when the host serves no roster
   * (`preset/status` answering `null`), in which case the panel hides the block.
   */
  preset?: AcpPresetStatus
  /**
   * The installed host package's version (`plugin/version`), rendered as the
   * settings page badge. Absent on a host half without the endpoint, which
   * hides the badge rather than naming a version this browser invented.
   */
  pluginVersion?: string
  /**
   * The running version and its update status (`plugin/update-check`). Absent
   * on a host half without the endpoint, which hides the update entry instead
   * of offering an install this browser cannot perform.
   */
  pluginUpdate?: PluginUpdateState
  pluginReload?: PluginReloadState
  /** Per-agent 「原生会话」 tab state (memory-only; never persisted). */
  agentSessions: Record<string, AgentSessionsUiState>
}

/** Build a fresh initial {@link UiState} snapshot for a new `AcpStore`. */
export function createInitialUiState(): UiState {
  return {
    open: false,
    localeRev: 0,
    stream: 'init',
    agents: [],
    agentsLoaded: false,
    deletedAgentIds: [],
    sessions: [],
    blocks: [],
    permissions: [],
    elicitations: [],
    busy: false,
    saveBanners: [],
    logs: [],
    logUnread: 0,
    detectedAgents: [...DEFAULT_KNOWN_PRESETS],
    detecting: false,
    modelCatalogs: {},
    seatCatalogs: {},
    probingModels: {},
    probeErrors: {},
    agentUsage: {},
    loadingAgentUsage: {},
    authMethods: {},
    loadingAuthMethods: {},
    authErrors: {},
    authStates: {},
    authTerminalWindow: {},
    authVersioned: {},
    authDetectedRegions: {},
    chatSessions: [],
    burstStats: {},
    turnCredits: {},
    pendingTurnCredits: [],
    tagHalo: { ...DEFAULT_TAG_HALO },
    heroBackdrop: { ...DEFAULT_HERO_BACKDROP },
    titlePrefix: DEFAULT_SESSION_TITLE_PREFIX,
    titlePrefixMode: DEFAULT_SESSION_TITLE_PREFIX_MODE,
    titleShortNames: {},
    approvalDeadlines: undefined,
    idleRelease: undefined,
    saveGate: {
      canSave: true,
      gateAvailable: false,
      activeTurns: 0,
      activeSessions: [],
      pending: [],
      timeoutMs: DEFAULT_SAVE_GATE_TIMEOUT_MS,
    },
    chatTranscripts: {},
    acpMode: {},
    advisorSessions: {},
    subagents: {},
    subagentDetails: {},
    agentSkills: {},
    chatBoundAgent: {},
    chatLockedAgent: {},
    chatPendingLock: {},
    agentLockReveal: {},
    chatChoice: {},
    seatDiag: 'idle',
    permissionSeatDiag: 'idle',
    slashDiag: 'idle',
    agentSessions: {},
  }
}
