/**
 * Host → browser events: the folded `AcpEvent` frames carried by `/api/acp/stream` (SSE).
 *
 * Part of the protocol contract; the barrel is `src/protocol.ts` and every
 * existing `../protocol.ts` import keeps resolving through it. Pure types,
 * constants and pure helpers only — no side effects, no Node APIs, no ACP SDK
 * runtime values (type-only SDK imports are erased at build time).
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { SubagentRecord } from '../protocol-subagent.ts'
import type { ElicitationFieldView } from './elicitation.ts'
import type { PermissionTimeoutMode, QuestionTimeoutMode } from './ui.ts'
import type { AcpAdvisorCallLog, AcpAdvisorReviewPhase, AcpAdvisorTrigger } from './advisor.ts'
import type { AssistantBindingView, AssistantChatMessage } from './assistant.ts'
import type { SaveGateStatus } from './save-gate.ts'
import type { AcpReleaseCause, AgentProcessState, AgentView, SessionView } from './views.ts'
import type { AgentUsageResult } from './usage.ts'

// ---- Host → browser events (`/api/acp/stream`, SSE) ----

/**
 * What one `session/request_permission` ask actually IS.
 *
 * `approval` (default) is the protocol's own meaning: may this operation run.
 * `question` is Antigravity's use of the same method for its own fixed-choice
 * questions (`toolCallId` prefix `interaction_`). The distinction is the
 * plugin's reading of the wire, not a protocol field — see
 * docs/plan/agy-question-asks.md.
 */
export type PermissionAskKind = 'approval' | 'question'

export type AcpEvent =
  | { type: 'agent/status'; agentId: string; state: AgentProcessState; error?: string; agent?: AgentView }
  | {
    type: 'agent/notice'
    agentId: string
    level: 'info' | 'error'
    text: string
    /** Quiet lines land in the runtime log without bumping the unread dot (D17/R5). */
    quiet?: boolean
    /** Structured advisor review facts, rendered by the log section (D17). */
    advisor?: AcpAdvisorCallLog
  }
  /** Transient "advisor reviewing" indicator state for the global overlay (D13). */
  | { type: 'advisor/reviewing'; active: boolean; startedAt?: number; reviewId?: string; dshSessionId?: string; phase?: AcpAdvisorReviewPhase; trigger?: AcpAdvisorTrigger }
  /** Transient full-chain-failure notice for the global overlay (D18). */
  | { type: 'advisor/notice'; kind: 'chain_failed'; at: number }
  | { type: 'advisor/session-updated'; dshSessionId: string }
  /** Coalesced refresh signal for the hosted personal assistant surface. */
  | { type: 'assistant/changed'; binding: AssistantBindingView; generatedAt: number }
  /** Lightweight streaming update for the assistant's own conversation (avoids full corpus refresh). */
  | { type: 'assistant/messages'; messages: AssistantChatMessage[]; binding: AssistantBindingView }
  | { type: 'session/created'; sessionId: string; session: SessionView }
  | { type: 'session/meta'; sessionId: string; session: SessionView }
  | {
    type: 'session/closed'
    sessionId: string
    reason: 'closed' | 'agent-stopped' | 'agent-died'
    /** The DSH conversation this ACP session serves; absent for hidden/standalone sessions. */
    dshSessionId?: string
  }
  | {
    /** The agent process died: the session is kept resumable, not destroyed. */
    type: 'session/released'
    sessionId: string
    session: SessionView
    reason: string
    /** Host's release-cause classification; absent on an older host half. */
    cause?: AcpReleaseCause
    /** Epoch ms when the host parked the session; absent on an older host half. */
    releasedAt?: number
  }
  | {
    /**
     * The session was resumed through `session/load` on a fresh agent
     * process; the agent replays its history as fresh `session/update`s, so
     * the browser must drop local blocks and the seq watermark first.
     */
    type: 'session/reset'
    sessionId: string
    session: SessionView
  }
  | { type: 'session/update'; sessionId: string; seq: number; update: SessionUpdate }
  /**
   * One agent's learned surface changed on the host because a real session
   * published new `configOptions` or `availableCommands` (its `session/new` /
   * `session/load`, a `config_option_update`, or an
   * `available_commands_update`). The browser must drop its cached seat
   * catalog for that agent and re-read `agent/catalog`; without this, a
   * conversation opened before the agent's first real session keeps rendering
   * yesterday's model list (user report, 2026-10-19) — and a conversation
   * opened after it would miss the agent's slash commands until a reload.
   */
  | { type: 'catalog/updated'; agentId: string; updatedAt: number }
  /**
   * One agent's definition changed outside `agent/save`: the settings panel
   * edited `exposedModels`, the auto-discovery switch was flipped, the
   * per-agent `dsh-skills` opt-out was toggled, or an observed catalog
   * contributed newly published models. The browser patches its copy of the
   * agent definition (the settings card) and re-reads `agent/catalog` (the
   * composer's seat list). An ABSENT `exposedModels` means the filter is unset
   * (default-open: every published model is offered); `[]` means the user
   * explicitly narrowed it to nothing (base row only). `skillsMcpEnabled` is
   * the RESOLVED per-agent answer (`!== false`), not the raw optional field.
   */
  | {
    type: 'agent/exposure'
    agentId: string
    /** Unset = default-open (never narrowed); `[]` = explicitly nothing listed. */
    exposedModels?: string[]
    autoDiscoverModels: boolean
    skillsMcpEnabled: boolean
    /** Resolved per-agent opt-in to unified shared/host MCP servers (`!== false`). */
    sharedMcpEnabled?: boolean
    /**
     * Whether this agent's models are advertised in DSH's own model catalog
     * (`AcpAgentDef.nativeVisible`). Absent on an older host half, and a
     * missing field means "not advertised" — the default.
     */
    nativeVisible?: boolean
    /**
     * Whether root NTR chats on this agent may delegate work to other ACP agents
     * (`AcpAgentDef.allowChatDelegate`). Only carried when explicitly `true`.
     */
    allowChatDelegate?: boolean
    /** New-chat default mode; absent = follow the agent's own initial mode. */
    defaultMode?: string
    /**
     * The login panel's release preference (`AcpAgentDef.region`), carried on
     * this same frame because it is written by the LIGHTWEIGHT
     * `agent/set-region` RPC: an already-open card patches its definition copy
     * from `agent/exposure`, so without the field the selector would keep
     * showing the old release (and a later full save would write it back).
     * Only an explicit value rides here — absent = follow (no grouping).
     */
    region?: 'cn' | 'intl'
    /**
     * The agent's own idle-release window (`AcpAgentDef.idleTimeoutMs`); `null`
     * = none, so the settings page's global window governs it. Carried because
     * `agent/clear-idle-timeout` edits it in place: an open card patches its
     * definition copy from this frame, and a stale copy would write the cleared
     * window back on the next full save.
     *
     * Unlike `region`, an ABSENT field means "older host, leave the copy
     * alone", never "cleared": a full save drops a window the payload omits, so
     * reading absence as a clear would erase a window the user really set.
     */
    idleTimeoutMs?: number | null
    /**
     * Epoch ms of the last login completed through the panel (`lastAuthAt`).
     * Absent = never logged in via this plugin, or the record was cleared by
     * an auth-classified failure. Carried so an open settings card shows the
     * fact immediately instead of after a reload.
     */
    lastAuthAt?: number
    /** The auth method id the last login used; absent when `lastAuthAt` is. */
    lastAuthMethodId?: string
    /**
     * What the host has actually OBSERVED about this agent's login state in
     * THIS run: `'authenticated'` once a login completed through the panel, a
     * prompt answered without an auth refusal, or the agent's own status
     * probe said signed in; `'unauthenticated'` when the agent refused a
     * prompt for lack of login, an agent-kind login refused, or a terminal
     * login failed and the status probe confirms the credential is gone (a
     * probe that cannot answer keeps a prior `'authenticated'`).
     * Absent = no evidence either way (the ACP protocol has no login-state
     * query — `initialize.authMethods` is identical logged-in or not, measured
     * against five real agents with a clean home). Memory-only: resets on
     * host restart, never persisted; `lastAuthAt` is the durable half.
     */
    authState?: 'authenticated' | 'unauthenticated'
  }
  /**
   * One outstanding ask, broadcast ONCE when it is created and replayed as-is
   * to every freshly connected client (see `permission/synced`).
   *
   * Every ACP permission ask carries everything the conversation card needs:
   * who owns it (`dshSessionId`), what it is about (`toolCall` + the derived
   * `toolName` / `reason`), the options to render verbatim, and the deadline in
   * force. The host never answers on its own outside an expired `abort` /
   * `auto` deadline, so this frame (and its replay) is the answer entry.
   */
  | {
      type: 'permission/request'
      requestId: string
      /** ACP session id the ask belongs to. */
      sessionId: string
      /** DSH chat session id; absent for `/acp` RPC-only sessions. */
      dshSessionId?: string
      /** Configured program key (`configuredProgramKey(def.command)`); absent on older hosts. */
      program?: string
      /** Raw ACP `ToolCallUpdate` the agent sent — never summarized away. */
      toolCall: unknown
      /** Host-derived human name (`permissionToolName`, `_meta` fallback included). */
      toolName: string
      /** One-line detail from the agent's declared input, when it has any. */
      reason?: string
      options: PermissionOptionView[]
      /** What an unanswered ask does when its deadline fires. */
      timeoutMode: PermissionTimeoutMode
      /** Epoch ms of the deadline; absent in `wait` mode (no deadline). */
      deadlineAt?: number
      /** Absent = `approval`: an older host never says the word. */
      askKind?: PermissionAskKind
      /** Only on a question ask: what an expired deadline does. */
      questionTimeoutMode?: QuestionTimeoutMode
      /** Only on a question ask that WILL be answered on expiry: the option the host will send. */
      autoOptionName?: string
      /**
       * Only on a question ask whose choices are NOT its approval options
       * (CodeBuddy). Absent = read the answers off `options` as before.
       */
      questions?: PermissionQuestionView[]
    }
  | { type: 'permission/resolved'; requestId: string; sessionId: string; outcome: PermissionOutcome }
  /**
   * An ask whose deadline fired and was settled by the plugin itself — refused
   * (`abort`), or answered with the option the agent's own kinds imply
   * (`auto`).
   *
   * This is the conversation's record of the expiry: the card it was answering
   * is gone, so without this frame the user would see it vanish with nothing
   * said about it.
   */
  | {
      type: 'permission/expired'
      sessionId: string
      /** Absent = `approval`; a question's expiry reads differently in the chat. */
      askKind?: PermissionAskKind
      toolCall: unknown
      /**
       * What the ask was about, when `toolCall` alone cannot say it — a
       * CodeBuddy question's text lives in `rawInput.questions`, and
       * `permissionToolName` would name the wrapper (`DeferExecuteTool`).
       */
      reason?: string
      /** How long the ask waited before the deadline fired. */
      timeoutMs: number
      /** What the plugin answered with. */
      outcome: PermissionOutcome
      /** The picked option's label, when one was picked (`auto` mode). */
      optionName?: string
    }
  /**
   * Terminator of the pending-permission REPLAY a freshly connected client
   * receives (see the `/api/acp/stream` route). A `permission/request` frame is
   * broadcast once, when the ask is created — a client that connects later (page
   * reload, a second tab, a stream outage) would otherwise never learn the ask
   * exists, and the settings-panel ledger card is the only answer entry for it.
   * The replay re-sends every outstanding ask and then this frame, whose
   * `requestIds` is the authoritative live set: the client drops any pending ask
   * of its own that is not in it (one resolved while it was disconnected).
   */
  | { type: 'permission/synced'; requestIds: string[] }
  /**
   * One outstanding ACP form elicitation (`elicitation/create`), broadcast once
   * on creation and replayed as-is on SSE reconnect (terminated by
   * `elicitation/synced`).
   */
  | {
      type: 'elicitation/request'
      requestId: string
      sessionId: string
      dshSessionId?: string
      toolCallId?: string
      message: string
      title?: string
      description?: string
      /** Ordered form fields derived from requestedSchema. */
      fields: ElicitationFieldView[]
      /** Count of schema properties omitted for exceeding the field or name caps. */
      omittedFields?: number
      /** Count of selectable options omitted for exceeding caps or malformed shape. */
      omittedOptions?: number
      /** Epoch ms when the elicitation expires and auto-cancels; absent when unbounded. */
      deadlineAt?: number
    }
  | { type: 'elicitation/resolved'; requestId: string; sessionId: string; action: 'accept' | 'decline' | 'cancel' }
  | { type: 'elicitation/synced'; requestIds: string[] }
  | { type: 'turn/start'; sessionId: string; dshSessionId?: string; turnId: string; text: string }
  | {
      type: 'turn/metrics'
      /** ACP session id (the store keys live burst state by it). */
      sessionId: string
      /** DSH chat session id (routing/context only). */
      dshSessionId: string
      turnId: string
      /** Session aggregate INCLUDING the current turn when measurable. */
      outputTokens: number
      burstMs: number
      final: boolean
    }
  | {
      type: 'turn/credits'
      /** ACP session id (the store keys pending credits by owning chat session). */
      sessionId: string
      /** DSH chat session id the completed host turn belongs to. */
      dshSessionId: string
      turnId: string
      /** Credits billed by the agent for this turn, rounded to 2 decimals. */
      credits: number
      /** Equivalent credits consumed by free models this turn, rounded to 2 decimals. */
      freeCredits?: number
      /** Epoch ms when the turn closed, for correlating with the host's turn-tail. */
      at: number
    }
  | { type: 'turn/end'; sessionId: string; turnId: string; stopReason?: string; error?: string; errorKind?: 'quota' | 'auth' }
  /**
   * The save gate's state changed: an ACP turn started/ended, a profile write
   * was queued, flushed, expired or failed. The browser renders the pending
   * toast from this frame; the settings page's own save promise is the host
   * half's business.
   */
  /**
   * A deferred profile HMR reconciliation settled (succeeded or superseded at
   * idle). Clears any lingering `hmr-delay` banner in the browser.
   */
  | { type: 'hmr/settled' }
  /**
   * Authoritative host plugin instance token for the `/api/acp/stream` session.
   * Compared against `/acp` `pending/list` so an unrefreshed client can still
   * detect a zombie SSE connection left behind by a hot-reloaded host instance.
   */
  | { type: 'stream/epoch'; epoch: string }
  | { type: 'save/status'; status: SaveGateStatus }
  /**
   * One external worker's plugin-owned lifecycle record changed state.
   *
   * Broadcast on CREATION and on every status transition — never per worker
   * update, and deliberately NOT gated on the host catalog accepting the row:
   * an unreported dispatch ("目录待同步") must still reach the browser. The
   * terminal frame is the browser's proof the row will not stay running.
   */
  | { type: 'subagents/record'; dshSessionId: string; record: SubagentRecord }
  /**
   * A DSH chat conversation was locked to its agent at the start of its first
   * ACP turn. Addressed by the CHAT session id (the browser may not know the
   * ACP session yet). The composer plays its base→tag hand-off on this frame;
   * a `session/chat-list` read is only the fallback (it can arrive a turn late).
   */
  | { type: 'chat/agent-locked'; dshSessionId: string; agentId: string }
  /**
   * The provisional lock of a first turn that delivered no visible output was
   * rolled back: the conversation may switch agents again, and its base must
   * return. The failed ACP session is closed with it.
   */
  | { type: 'agent/usage'; usage: AgentUsageResult }
  | { type: 'chat/agent-unlocked'; dshSessionId: string }

export interface PermissionOptionView {
  optionId: string
  name: string
  kind: string
  /** Optional security notice propagated from `_meta['agy.security.warning']`. */
  warning?: string
}

/** One choice inside a {@link PermissionQuestionView}. */
export interface PermissionQuestionOptionView {
  label: string
  description?: string
}

/**
 * One question an agent asked THROUGH the approval method.
 *
 * Antigravity's questions arrive as approval OPTIONS (their `optionId` is the
 * answer). CodeBuddy's arrive as a structured form with none of the answers in
 * `options` — the approval options are just Allow / Always Allow / Reject — so
 * the real choices have to travel beside them, and the answer goes back over a
 * private extension method instead of an `optionId`
 * (docs/plan/archive/codebuddy-question-asks.md §2.3).
 */
export interface PermissionQuestionView {
  question: string
  /** Short heading the agent offered for this question. */
  header?: string
  /** The agent accepts more than one answer. */
  multiSelect?: boolean
  options: PermissionQuestionOptionView[]
}

/**
 * A structured answer to {@link PermissionQuestionView}: question key → chosen
 * label(s). Keys are the agent's own (`q_0`, `q_1`, …) or the question text;
 * CodeBuddy accepts either (measured, see the plan's evidence 4).
 */
export type PermissionAnswers = Record<string, string | string[]>

/**
 * Free text the USER typed for one question, marked so the host can tell it
 * apart from a label the agent offered.
 *
 * WHY the marker: an unmarked value must still be one of that question's own
 * labels, or any text at all could reach the agent's private answer channel
 * under the guise of an answer. CodeBuddy's own clients send typed text as a
 * plain value (`answers = { q_0: "<typed>" }`) and its agent forwards values
 * verbatim, so the marker exists only on OUR browser → host hop and is dropped
 * before anything reaches the agent.
 */
export interface PermissionAnswerCustom {
  custom: string
}

/** One answer as it arrives from the browser: a label, typed text, or a list of either. */
export type PermissionAnswerInput = string | PermissionAnswerCustom | (string | PermissionAnswerCustom)[]

/**
 * The browser → host `answers` payload. Canonicalised into
 * {@link PermissionAnswers} (plain strings) before the first byte leaves for
 * the agent.
 */
export type PermissionAnswersInput = Record<string, PermissionAnswerInput>

/**
 * How one ask was settled.
 *
 * `selected` is the approval vocabulary (and Antigravity's question answers —
 * its answer IS an option). `answered` exists because a CodeBuddy question has
 * NO answer among its approval options: the choice is a separate payload, and
 * modelling it as "no answer" (`cancelled`) would make the one thing that
 * happened inexpressible.
 */
export type PermissionOutcome =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'answered'; answers: PermissionAnswers }
  | { outcome: 'cancelled' }
