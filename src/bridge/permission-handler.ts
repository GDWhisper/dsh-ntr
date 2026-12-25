/**
 * The approval pipeline's own half of `AgentBridge` (constraint 13): the ONE
 * route every `session/request_permission` takes — register a ledger entry,
 * build the answerable view, broadcast the live frame, arm the deadline, and
 * settle exactly once (user click, deadline, or the agent's own withdrawal).
 *
 * It owns the approval windows and the structured-answer in-flight guard. The
 * ledgers, the hub and the connection belong to the bridge and arrive through
 * {@link PermissionHandlerHost}; the bridge keeps the thin public delegates
 * (`applyApprovalDeadlines`, `isAnswering`, `respondCodebuddyQuestion`).
 *
 * Extracted from `agent-bridge.ts` (P5 split) with the bodies moved verbatim —
 * the click-versus-deadline arbitration (`isPending` / `inflight`) and the
 * "never answer a question with an approval option" rule are unchanged.
 */
import type { PermissionOption, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import { normalizeApprovalWindow, permissionRequestFrame } from '../impl.ts'
import type { EventHub, PermissionLedger } from '../impl.ts'
import type {
  AcpAgentDef, PermissionOutcome, PermissionTimeoutMode, QuestionTimeoutMode,
} from '../protocol.ts'
import { armExpiry, settleExpiredAsk, type ExpiredAskHost, type ExpiryTimer } from './expired-ask.ts'
import { answerCodebuddyQuestion, type AgentRequest } from './codebuddy-ask.ts'
import { buildPermissionAsk } from './permission-ask.ts'
import { codebuddyMetaOf, permissionToolName } from './turn-facts.ts'
import type { LiveSession } from './live-session.ts'
import { lifecycleOf } from './session-lifecycle.ts'

export interface PermissionHandlerHost {
  /** The live session an ACP session id still names, if the bridge indexes it. */
  sessionForAcp(acpSessionId: string): LiveSession | undefined
  /** The live session for a HOST-minted session id (the ledger keys by that one). */
  sessionById(sessionId: string): LiveSession | undefined
  /** Observable activity: restart the idle clock (an answer releases the agent). */
  touch(): void
  /** The bridge's private extension channel, or `undefined` with no connection. */
  agentRequest(): AgentRequest | undefined
}

/** The approval windows and modes; the settings page rewrites them on a live bridge. */
export interface PermissionKnobs {
  permissionTimeoutMs: number
  elicitationTimeoutMs: number
  questionTimeoutMode: QuestionTimeoutMode
  permissionTimeoutMode: PermissionTimeoutMode
}

export class PermissionHandler {
  private permissionTimeoutMs: number
  private elicitationTimeoutMs: number
  private questionTimeoutMode: QuestionTimeoutMode
  private permissionTimeoutMode: PermissionTimeoutMode
  /**
   * Question asks whose answers are IN FLIGHT to the agent (private RPC).
   *
   * `ledger.has` is not a guard for this: the entry stays in the ledger for the
   * whole `await`, so two clicks would both pass it and both send. Claimed
   * synchronously before the first byte leaves, released when the send settles.
   */
  private readonly answersInflight = new Set<string>()

  constructor(
    private readonly host: PermissionHandlerHost,
    private readonly def: AcpAgentDef,
    private readonly hub: EventHub,
    private readonly ledger: PermissionLedger,
    knobs: PermissionKnobs,
  ) {
    this.permissionTimeoutMode = knobs.permissionTimeoutMode
    // 不等待 (0) is the `auto` mode's business; under `abort` it would refuse
    // every ask on arrival, so the window is floored to the shortest real wait.
    this.permissionTimeoutMs = normalizeApprovalWindow(this.permissionTimeoutMode, knobs.permissionTimeoutMs)
    this.elicitationTimeoutMs = knobs.elicitationTimeoutMs
    this.questionTimeoutMode = knobs.questionTimeoutMode
  }

  /** The form-question window in force (read per ask; a hot write affects the next one). */
  get elicitationWindowMs(): number {
    return this.elicitationTimeoutMs
  }

  /** Whether a structured answer for this ask is on its way to the agent. */
  isAnswering(requestId: string): boolean {
    return this.answersInflight.has(requestId)
  }

  /**
   * Adopt a rewritten approval deadline or mode (the settings page's write).
   * Only the window and the mode live here; every other tuning value is fixed
   * at construction, because a live bridge cannot meaningfully adopt a new
   * startup or cancel window mid-flight.
   *
   * Deliberately does NOT re-arm anything: an ask that already holds a timer
   * keeps the window it was started with, and the next ask reads the new value.
   * Re-arming would move the goalposts under a human who is already deciding.
   */
  applyDeadlines(patch: {
    permissionTimeoutMs?: number
    elicitationTimeoutMs?: number
    mode?: PermissionTimeoutMode
    questionTimeoutMode?: QuestionTimeoutMode
  }): void {
    if (patch.permissionTimeoutMs !== undefined) this.permissionTimeoutMs = patch.permissionTimeoutMs
    if (patch.elicitationTimeoutMs !== undefined) this.elicitationTimeoutMs = patch.elicitationTimeoutMs
    if (patch.mode !== undefined) this.permissionTimeoutMode = patch.mode
    if (patch.questionTimeoutMode !== undefined) this.questionTimeoutMode = patch.questionTimeoutMode
    // A mode switch can leave a window behind that the new mode cannot run
    // (不等待 under `abort`): floor it, so the ask waits instead of refusing
    // on arrival.
    this.permissionTimeoutMs = normalizeApprovalWindow(this.permissionTimeoutMode, this.permissionTimeoutMs)
  }

  /**
   * Handle one `session/request_permission` (see the class doc).
   *
   * The host answers on its own only when a deadline expires: `abort` refuses,
   * `auto` picks the option the agent's own kinds imply, `wait` never expires.
   * The ACP request's own `signal` (the agent withdrawing the ask, or the
   * connection dying) settles the same entry cancelled, so a withdrawn ask can
   * never leave a stale card behind.
   */
  async handle(acpSessionId: string, toolCall: unknown, options: PermissionOption[], signal?: AbortSignal): Promise<RequestPermissionResponse> {
    const session = this.host.sessionForAcp(acpSessionId)
    if (session === undefined || lifecycleOf(session) === 'closed') {
      // No live session behind this ask (it was released, or the agent
      // re-pointed the id at another process): the agent is told "cancelled"
      // either way, but a silent cancel leaves the human with nothing to find.
      // Say so once, naming the tool — the reply still unblocks the agent.
      this.hub.broadcast({
        type: 'agent/notice',
        agentId: this.def.id,
        level: 'error',
        text: `acp: permission request for "${permissionToolName(toolCall)}" cancelled; session ${acpSessionId} is no longer live`,
      })
      return { outcome: { outcome: 'cancelled' } }
    }
    // An ask is the agent speaking, not silence: the stall watchdog measures
    // from here, and the pending ask exempts the session anyway.
    session.lastAgentActivityAt = Date.now()
    // Read ONCE at ask start: a delegation policy on THIS session outranks the
    // bridge knobs; the pair then sticks even if settings rewrite mid-flight.
    const mode = session.permissionPolicy?.mode ?? this.permissionTimeoutMode
    const timeoutMs = session.permissionPolicy?.windowMs ?? this.permissionTimeoutMs
    // The view — kind gate, questions, reason, options, deadline — is built in
    // one pure step (`permission-ask.ts`), from values read ONCE here.
    const ask = buildPermissionAsk({
      def: this.def,
      toolCall,
      options,
      mode,
      timeoutMs,
      elicitationTimeoutMs: this.elicitationTimeoutMs,
      questionTimeoutMode: session.permissionPolicy?.allowReadOnlyOnly === true ? 'cancel' : this.questionTimeoutMode,
      ...(session.dshSessionId === undefined ? {} : { dshSessionId: session.dshSessionId }),
      now: Date.now(),
    })
    const question = ask.expiry.askKind === 'question'
    // One snapshot for every expiry path below: a hot settings write must never
    // change what an already-armed deadline does.
    const expiry = {
      host: this.expiredAskHost(), session, mode, toolCall, options,
      timeoutMs: ask.windowMs,
      ...ask.expiry,
    }
    // A delegated session has nobody to ask: settle at once under both
    // `cancel` and `first` rather than waiting for a human who does not exist.
    if (question && session.permissionPolicy !== undefined) {
      return settleExpiredAsk({ ...expiry, timeoutMs: 0 })
    }
    // A permission ask raised from INSIDE a dispatched worker has no human
    // answer surface of its own: in a team run the coordinator dispatched the
    // worker and keeps going, so waiting for a card nobody can see hangs the
    // team, and showing one card per worker tool blows up the conversation.
    // CodeBuddy marks the worker's OWN frames with `parentToolCallId` — the
    // same signal `isChildSessionUpdate` uses everywhere else. (`isSubagent`
    // and `memberName` also ride the coordinator's OWN `Agent` dispatch call,
    // so they must never qualify an ask on their own: that would auto-approve
    // the dispatch the human DID mean to gate.) Settle on arrival by the
    // agent's own option kinds (`auto`), leaving the one `agent/notice` +
    // `permission/expired` trace `settleExpiredAsk` already broadcasts —
    // auto-approve, never silent. A question is never auto-approved this way
    // (its options are not answers); it keeps the ordinary ledger path below.
    const workerMeta = codebuddyMetaOf(toolCall)
    if (!question && workerMeta?.parentToolCallId !== undefined) {
      return settleExpiredAsk({ ...expiry, mode: 'auto', timeoutMs: 0 })
    }
    // 不等待（0）只属自动推进：请求到达即按那一档收场，不建 ledger 条目、不发卡
    // ——问都来不及问。超时中止没有这一档（它会立刻拒绝每一问，agent 在每个门口
    // 都停住），它的窗口最短是真实等待。
    if (!question && mode === 'auto' && timeoutMs === 0) {
      return settleExpiredAsk({ ...expiry, timeoutMs: 0 })
    }
    const { view, deadlineAt } = ask
    return new Promise<RequestPermissionResponse>(resolve => {
      let timer: ExpiryTimer | undefined
      let detachSignal: (() => void) | undefined
      const requestId = this.ledger.create(session.sessionId, (outcome: PermissionOutcome) => {
        timer?.clear()
        detachSignal?.()
        this.host.touch()
        // The answer releases the agent to continue; the turn's clock restarts
        // here, not at the ask that may have waited on a human for minutes.
        session.lastAgentActivityAt = Date.now()
        this.hub.broadcast({
          type: 'permission/resolved',
          requestId,
          sessionId: session.sessionId,
          outcome,
        })
        // A structured answer already travelled over the private extension, so
        // this response only unblocks the inbound request. It must never look
        // like a grant: `allow` here is what made the agent say "the user chose
        // not to answer" (plan evidence 2).
        resolve(outcome.outcome === 'selected'
          ? { outcome: { outcome: 'selected', optionId: outcome.optionId } }
          : { outcome: { outcome: 'cancelled' } })
      }, view)
      // The live frame and the replay frame come from ONE builder, so a
      // reconnecting client receives exactly what a live one did.
      this.hub.broadcast(permissionRequestFrame({ requestId, sessionId: session.sessionId, ...view }))
      if (deadlineAt !== undefined) {
        // The ledger entry exists by now, so the expiry can be bound to it: that
        // binding is what makes `isPending` / `inflight` (and therefore the
        // click-versus-deadline arbitration) real. Without it the host face has
        // no `requestId`, and every one of those checks silently passes.
        timer = armExpiry({ ...expiry, host: this.expiredAskHost(requestId), deadlineAt }, outcome => {
          if (this.ledger.has(requestId)) this.ledger.respond(requestId, outcome)
        })
      }      // The agent's own withdrawal settles the entry cancelled; the ledger's
      // resolve callback broadcasts `permission/resolved`, and drops this
      // listener, so nothing outlives the ask.
      if (signal !== undefined) {
        const onAbort = (): void => {
          if (!this.ledger.has(requestId)) return
          this.ledger.respond(requestId, { outcome: 'cancelled' })
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
        detachSignal = () => { signal.removeEventListener('abort', onAbort) }
      }
    })
  }

  /**
   * The expiry path's host face (see `expired-ask.ts`).
   *
   * A `requestId` (the ledger entry, when there is one) makes the expiry consult
   * the LIVE ledger, so a user click during a delivery `await` wins instead of
   * being overwritten by a timeout. The sender and the in-flight mutex are
   * shared with that click: it is the same private extension either way, and two
   * conflicting answers would leave the agent holding whichever landed first.
   */
  private expiredAskHost(requestId?: string): ExpiredAskHost {
    return {
      agentId: this.def.id,
      hub: this.hub,
      sendAnswer: this.host.agentRequest(),
      inflight: this.answersInflight,
      ...(requestId === undefined ? {} : { requestId, isPending: () => this.ledger.has(requestId) }),
    }
  }

  /**
   * Answer one pending structured question from the browser.
   *
   * A thin adapter: the send, the validation and the in-flight guard all live in
   * `codebuddy-ask.ts`, next to the private extension they are about.
   */
  async respondQuestion(requestId: string, rawAnswers: unknown): Promise<void> {
    const view = this.ledger.pendingOf(requestId)
    // The ledger keys asks by the HOST-minted id; the agent only knows the ACP
    // id (`session.acpSessionId`). Sending the former reaches nothing.
    const session = view === undefined ? undefined : this.host.sessionById(view.sessionId)
    return answerCodebuddyQuestion({
      requestId,
      rawAnswers,
      ask: view?.questions === undefined || session === undefined
        ? undefined
        : { acpSessionId: session.acpSessionId, toolCall: view.toolCall, questions: view.questions },
      request: this.host.agentRequest(),
      inflight: this.answersInflight,
      // The deadline may have settled the ask while this send was in flight.
      settle: outcome => {
        if (this.ledger.has(requestId)) this.ledger.respond(requestId, outcome)
      },
    })
  }
}
