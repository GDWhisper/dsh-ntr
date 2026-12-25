/**
 * Expiry of one permission-family ask — an approval or a question.
 *
 * Moved out of `agent-bridge.ts` for the file-size ratchet, and because the
 * question branch needs the exact discipline the approval branch already had:
 * ONE notice and ONE `permission/expired` frame per expiry, never a second.
 * Once the card is gone that frame is the conversation's only trace of what
 * happened to the ask.
 *
 * Approval answers stay byte-identical to the pre-question behaviour:
 * `abort` / `wait` refuse, `auto` picks by the agent's own option KINDS.
 * A question never uses that ranking: `first` sends the first usable option in
 * the agent's order, and `cancel` (the default) sends nothing.
 *
 * WHY this is async: a CodeBuddy question's answer is NOT an `optionId` — it
 * goes back over the private `_codebuddy.ai/resolveInterruption` extension, so
 * the delivery has to finish before anything is announced. Announcing first and
 * sending second would let the conversation claim "answered X" while the agent
 * received nothing (docs/plan/archive/codebuddy-question-asks.md §4.5).
 */

import type { PermissionOption, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { EventHub } from '../impl.ts'
import { codebuddyAnswersFor, isReadOnlyToolKind, pickAutoOption, pickCodebuddyDefault, pickQuestionDefault } from '../impl.ts'
import type {
  AcpEvent, PermissionAnswers, PermissionAskKind, PermissionOutcome, PermissionQuestionView,
  PermissionTimeoutMode, QuestionTimeoutMode,
} from '../protocol.ts'
import { APPROVAL_ANSWER_RETRY_MS } from './agent-bridge-limits.ts'
import type { AgentRequest } from './codebuddy-ask.ts'
import { deliverStructuredAnswer, toolCallIdOf } from './codebuddy-ask.ts'
import { permissionToolName } from './turn-facts.ts'
import type { LiveSession } from './turn-stream.ts'

/** What an expiry announcement needs from the bridge that owns the ask. */
export interface ExpiredAskHost {
  readonly agentId: string
  readonly hub: EventHub
  /**
   * Whether the ask is STILL open. Consulted after an `await`, because the ask
   * can be settled while a structured answer is in flight — the user clicking
   * the card, an abort, a cancel, `closeSession`.
   *
   * WHY it matters: without this the conversation would announce "no answer
   * within Ns; answered X" for an ask the user had actually answered, and the
   * `permission/expired` frame would claim a timeout that never decided
   * anything. The caller's own re-check keeps the ledger safe either way; this
   * keeps the CONVERSATION honest.
   *
   * Absent = no ledger, so nothing can settle it mid-flight (the arrival path,
   * `settleExpiredAsk`, which runs before any card exists).
   */
  readonly isPending?: () => boolean
  /**
   * The private-extension sender (or `undefined` with no live connection).
   *
   * The expiry and the user's click call the SAME extension, so both need the
   * same sender plus the same in-flight mutex — see
   * {@link deliverStructuredAnswer}.
   */
  readonly sendAnswer?: AgentRequest
  /** Request ids whose answer is already in flight — the mutex shared with a click. */
  readonly inflight?: Set<string>
  /** The ledger entry this expiry belongs to; the key into `inflight`. */
  readonly requestId?: string
}

/**
 * Everything one expiry needs. An object because the positional form had grown
 * to eight arguments and the question branch adds two more — the order was
 * already impossible to read at the call sites.
 */
export interface ExpiredAskInput {
  readonly host: ExpiredAskHost
  readonly session: LiveSession
  readonly mode: PermissionTimeoutMode
  readonly toolCall: unknown
  readonly options: readonly PermissionOption[]
  readonly timeoutMs: number
  /** When the ask expires; absent = no deadline was armed. */
  readonly deadlineAt?: number
  readonly askKind: PermissionAskKind
  readonly questionTimeoutMode: QuestionTimeoutMode
  /** CodeBuddy questions: the choices that are NOT the approval options. */
  readonly questions?: readonly PermissionQuestionView[]
  /** What the ask was about, when `toolCall` alone cannot say it. */
  readonly reason?: string
}

/** What an expiry decided, before anything is broadcast or delivered. */
interface ExpiryDecision {
  readonly outcome: PermissionOutcome
  /** The label that was sent, when something was — the only thing worth naming. */
  readonly label?: string
}

/**
 * Decide one expiry. PURE: no broadcast, no delivery, so the same decision can
 * be inspected by a test and re-used by the delivery step.
 *
 * A CodeBuddy question is answered ONLY when exactly one single-select question
 * with a readable first option exists ({@link pickCodebuddyDefault}). Anything
 * else cancels: answering question 1 of 3 would leave the agent waiting on an
 * incomplete answer, and the first APPROVAL option is `allow_always` — a grant,
 * never an answer.
 */
function planExpiredAsk(input: ExpiredAskInput): ExpiryDecision {
  const { askKind, questions, questionTimeoutMode, mode } = input
  const question = askKind === 'question'
  if (question && questions !== undefined) {
    if (questionTimeoutMode !== 'first') return { outcome: { outcome: 'cancelled' } }
    const picked = pickCodebuddyDefault(questions)
    if (picked === undefined) return { outcome: { outcome: 'cancelled' } }
    return {
      outcome: { outcome: 'answered', answers: codebuddyAnswersFor(questions, [[picked.label]]) },
      label: picked.label,
    }
  }
  const views = input.options.map(option => ({ optionId: option.optionId, name: option.name, kind: option.kind }))
  if (!question && input.session.permissionPolicy?.allowReadOnlyOnly === true) {
    if (!isReadOnlyToolKind(input.toolCall)) return { outcome: { outcome: 'cancelled' } }
    // Strict `allow_once` only: never grant `allow_always` (which can persist
    // into a shared non-A1 process) and never fall back to an unknown option.
    const picked = views.find(option => option.kind === 'allow_once' && option.optionId !== '')
    if (picked === undefined) return { outcome: { outcome: 'cancelled' } }
    return { outcome: { outcome: 'selected', optionId: picked.optionId }, label: picked.name }
  }
  const picked = question
    ? (questionTimeoutMode === 'first' ? pickQuestionDefault(views) : undefined)
    : (mode === 'auto' ? pickAutoOption(views, input.session.permissionPolicy?.preferOnce === true) : undefined)
  if (picked === undefined) return { outcome: { outcome: 'cancelled' } }
  return { outcome: { outcome: 'selected', optionId: picked.optionId }, label: picked.name }
}

/** Broadcast the one notice and the one `permission/expired` frame for an expiry. */
function announceExpiredAsk(input: ExpiredAskInput, decision: ExpiryDecision): void {
  const { host, session, toolCall, timeoutMs, askKind, reason } = input
  const question = askKind === 'question'
  const tool = reason ?? permissionToolName(toolCall)
  // 不等待（0）不是「等了 0 秒」，是没等：两种说法的区别就在这里。
  const waited = timeoutMs > 0
    ? `timed out after ${String(Math.round(timeoutMs / 1000))}s`
    : 'was not waited for'
  // Name what was missed and what was done about it — the way a human needs it:
  // which ask sat unanswered, and what the plugin answered instead. A question
  // says so in its own words: it is not a permission that was refused.
  const subject = question ? 'question' : 'permission request'
  const verdict = decision.label !== undefined
    ? `answered "${decision.label}"`
    : (question ? 'cancelled, not answered for you' : 'refused')
  host.hub.broadcast({
    type: 'agent/notice',
    agentId: host.agentId,
    level: 'info',
    text: `acp: ${subject} for "${tool}" ${waited}; ${verdict}`,
  })
  host.hub.broadcast({
    type: 'permission/expired',
    sessionId: session.sessionId,
    toolCall,
    ...(reason === undefined ? {} : { reason }),
    timeoutMs,
    outcome: decision.outcome,
    ...(question ? { askKind } : {}),
    ...(decision.label === undefined ? {} : { optionName: decision.label }),
  })
}

/** A live expiry timer that may have re-armed itself; `clear` cancels whichever is current. */
export interface ExpiryTimer {
  clear: () => void
}

/**
 * Run one ask's deadline, settling it in place when it fires.
 *
 * The timer RE-ARMS itself for as long as the ask is still open after a pass
 * that decided nothing. WHY: the pass is spent, so if the collision it lost was
 * a delivery that then FAILED, nothing would ever settle the entry — the card
 * would sit on its countdown forever. Re-arming on "still pending" (rather than
 * on "still in flight") is the conservative test: a release that lands between
 * the pass and the re-check must not be able to strand the ask.
 *
 * This cannot live-lock: `expireAsk` answers `undefined` only while something
 * else holds the ask, and the re-check stops re-arming the moment it is settled.
 * The rung never changes, so neither does the policy.
 */
export function armExpiry(
  input: ExpiredAskInput,
  settle: (outcome: PermissionOutcome) => void,
): ExpiryTimer {
  let current: ReturnType<typeof setTimeout> | undefined
  const fire = (): void => {
    if (input.host.isPending?.() === false) return
    void expireAsk(input).then(outcome => {
      if (outcome !== undefined) {
        settle(outcome)
        return
      }
      // Re-read the ledger AFTER the pass: it is the only truth about whether
      // this ask still needs a deadline.
      if (input.host.isPending?.() === false) return
      current = setTimeout(fire, APPROVAL_ANSWER_RETRY_MS)
      current.unref?.()
    })
  }
  current = setTimeout(fire, Math.max(0, (input.deadlineAt ?? 0) - Date.now()))
  current.unref?.()
  return { clear: () => { clearTimeout(current) } }
}

/**
 * Settle one ask on its deadline and return what it was settled with, or
 * `undefined` when the ask was settled by something else while this was in
 * flight — the caller must then NOT settle it again.
 *
 * The delivery of structured answers happens FIRST; a failed delivery degrades
 * to `cancelled` so the notice never promises an answer the agent did not get.
 * Nothing is announced for an ask that is no longer pending: it has its own
 * trace (a `permission/resolved` from the click, an abort, a cancel), and a
 * second `permission/expired` would invent a timeout that decided nothing.
 */
export async function expireAsk(input: ExpiredAskInput): Promise<PermissionOutcome | undefined> {
  const decision = planExpiredAsk(input)
  // A click can be mid-delivery at this very instant, on EVERY rung — not just
  // the `first` one. Cancelling here while the user's `resolveInterruption` is
  // in flight would tell the conversation "timed out, cancelled" for an ask the
  // agent is about to answer, and the human would watch the card vanish while
  // their choice took effect. The `first` rung additionally takes the mutex for
  // its own send below; this check covers the rungs that send nothing.
  if (input.host.requestId !== undefined && input.host.inflight?.has(input.host.requestId) === true) {
    return undefined
  }
  if (decision.outcome.outcome !== 'answered') {
    announceExpiredAsk(input, decision)
    return decision.outcome
  }
  const answers = decision.outcome.answers
  const toolCallId = toolCallIdOf(input.toolCall)
  if (toolCallId === undefined) {
    const cancelled: ExpiryDecision = { outcome: { outcome: 'cancelled' } }
    announceExpiredAsk(input, cancelled)
    return cancelled.outcome
  }
  // `acpSessionId`, NOT `sessionId`: the agent never saw the host-minted identity
  // (`LiveSession.sessionId`), only the id it returned from `session/new`.
  const delivered = await deliverStructuredAnswer(input.host.sendAnswer, {
    // No ledger entry = the arrival path, where there is no click to race; it
    // deliberately takes no mutex key so two concurrent delegated questions
    // cannot lock each other out.
    ...(input.host.requestId === undefined ? {} : { requestId: input.host.requestId }),
    sessionId: input.session.acpSessionId,
    toolCallId,
    answers,
    inflight: input.host.inflight ?? new Set(),
  })
  // `undefined` = a click is already sending for this ask. It owns the answer
  // and will settle the ledger itself, so this expiry must do NOTHING: not send
  // a second conflicting answer, not announce a timeout the user beat.
  if (delivered === undefined) return undefined
  // The window this await opened is the window a human can answer in. If they
  // did, they won: announcing an expiry now would overwrite their choice.
  if (input.host.isPending?.() === false) return undefined
  if (!delivered) {
    const cancelled: ExpiryDecision = { outcome: { outcome: 'cancelled' } }
    announceExpiredAsk(input, cancelled)
    return cancelled.outcome
  }
  announceExpiredAsk(input, decision)
  return decision.outcome
}

/**
 * Settle an ask on arrival: no ledger entry and no card — nothing asks a
 * human, so there is nothing to show. Used by 不等待 (`auto` + zero window) and
 * by a delegated session's question under `cancel`.
 */
export async function settleExpiredAsk(input: ExpiredAskInput): Promise<RequestPermissionResponse> {
  // No ledger entry behind this path, so nothing can settle it mid-flight:
  // `expireAsk` always answers here, and the `undefined` arm is unreachable.
  const outcome = await expireAsk(input) ?? { outcome: 'cancelled' }
  // Stamped AFTER the delivery, not before: this is the agent's own turn clock,
  // and a structured answer can take a round-trip — recording the start would
  // make the stall watchdog measure from a moment that is already stale.
  input.session.lastAgentActivityAt = Date.now()
  if (outcome.outcome === 'selected') return { outcome: { outcome: 'selected', optionId: outcome.optionId } }
  // `answered` also releases the agent as `cancelled`: the answers already
  // travelled over the extension method, and this response only unblocks the
  // inbound request. It must never look like a grant.
  return { outcome: { outcome: 'cancelled' } }
}

/** Conversation prose line emitted when a permission-family ask is posted. */
export function permissionChatLine(event: Extract<AcpEvent, { type: 'permission/request' }>): string {
  if (event.askKind === 'question') {
    const title = event.reason ?? event.toolName
    const lead = event.dshSessionId !== undefined
      ? 'please answer the question card above the composer'
      : 'please answer in Settings'
    if (event.deadlineAt === undefined) return `\n> ❓ [Question: ${title}] - ${lead}\n`
    const remainingMs = Math.max(0, event.deadlineAt - Date.now())
    const remainingS = Math.max(1, Math.floor((remainingMs + 1) / 1000))
    const otherwise = event.questionTimeoutMode === 'first' && event.autoOptionName !== undefined
      ? `"${event.autoOptionName}" is sent automatically`
      : 'this question is cancelled'
    return `\n> ❓ [Question: ${title}] - ${lead} within ${String(remainingS)}s or ${otherwise}\n`
  }
  // `toolName` is host-derived (`permissionToolName`) so agents that omit
  // `title` and declare it in `_meta` still name the operation here.
  const title = event.toolName
  // The line must point at the place the answer entry actually is: a
  // chat-bound ask renders its card in the conversation; an `/acp`-RPC ask
  // has no conversation, so its card lives on the settings page.
  const lead = event.dshSessionId !== undefined
    ? 'please answer the permission card above the composer'
    : 'please approve in Settings'
  // The last clause says what happens if nobody answers, and it follows the
  // MODE: refused, answered automatically, or (in `wait`) nothing at all.
  if (event.timeoutMode === 'wait' || event.deadlineAt === undefined) {
    return `\n> 🔐 [Permission Required: ${title}] - ${lead}\n`
  }
  const remainingMs = Math.max(0, event.deadlineAt - Date.now())
  // Floor (+1 ms for the Date.now tick), min 1: rounding up would promise time already spent.
  const remainingS = Math.max(1, Math.floor((remainingMs + 1) / 1000))
  const otherwise = event.timeoutMode === 'auto'
    ? 'this request is answered automatically'
    : 'this request is cancelled'
  return `\n> 🔐 [Permission Required: ${title}] - ${lead} within ${String(remainingS)}s or ${otherwise}\n`
}

/** Conversation prose line emitted when a permission-family ask expires or settles itself. */
export function expiredChatLine(event: {
  toolCall: unknown
  reason?: string
  timeoutMs: number
  outcome: PermissionOutcome
  optionName?: string
  askKind?: PermissionAskKind
}): string {
  // A CodeBuddy question names itself; `permissionToolName` would say
  // "DeferExecuteTool" and tell the human nothing.
  const title = event.reason ?? permissionToolName(event.toolCall)
  const waited = event.timeoutMs > 0
    ? `no answer within ${String(Math.round(event.timeoutMs / 1000))}s`
    : 'not waited for'
  // What was sent, from whichever vocabulary the ask used: an `optionId` (an
  // approval, or an Antigravity question whose answer IS an option) or a
  // structured answer (a CodeBuddy question).
  const answered = event.outcome.outcome === 'selected' || event.outcome.outcome === 'answered'
  const picked = event.outcome.outcome === 'selected'
    ? (event.optionName ?? event.outcome.optionId)
    : (event.optionName ?? 'your answer')
  if (event.askKind === 'question') {
    if (answered) return `\n> ❓ [Question: ${title}] - ${waited}; answered "${picked}" automatically, continuing\n`
    return `\n> ❓ [Question: ${title}] - ${waited}; cancelled, not answered for you\n`
  }
  if (answered) return `\n> 🔐 [Permission Required: ${title}] - ${waited}; answered "${picked}" automatically, continuing\n`
  return `\n> 🔐 [Permission Required: ${title}] - ${waited}; refused\n`
}
