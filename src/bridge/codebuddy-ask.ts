/**
 * The one place that talks to CodeBuddy's private question extension.
 *
 * WHY a module and not a few lines inside `AgentBridge`: the method name, the
 * parameter shape and the "what counts as delivered" rule are the ONLY parts of
 * this feature that depend on an undocumented API. Keeping them together means a
 * rename lands in one file, and the answer path has exactly one sender — the
 * user's answer and an expired deadline's answer must never grow two
 * implementations that can drift (docs/plan/archive/codebuddy-question-asks.md §4.4).
 *
 * Measured on CodeBuddy 2.189.0: `{ sessionId, toolCallId, decision, answers }`
 * returns `{ resolved: true, queued: false }`, and the agent echoes the chosen
 * label back to the user. Answering the permission request instead of calling
 * this is what made the agent say "the user chose not to answer".
 */

import { AcpError, CODEBUDDY_META_NAMESPACE, CODEBUDDY_RESOLVE_METHOD, normalizeCodebuddyAnswers } from '../impl.ts'
import type { PermissionAnswers, PermissionOutcome, PermissionQuestionView } from '../protocol.ts'

/** Sends one ACP agent request; supplied by the bridge that owns the connection. */
export type AgentRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>

/**
 * The `_meta` a CodeBuddy-only `initialize` advertises.
 *
 * CodeBuddy reads `capabilities._meta['codebuddy.ai'].question` to decide
 * whether to call its question tool directly or wrap it in `DeferExecuteTool`
 * (`isSupportAskUserQuestion`). Both shapes are handled, so this is not
 * required for correctness — it makes the tool call, the card and the
 * conversation trace name the real tool instead of the wrapper.
 *
 * Sent ONLY to CodeBuddy: the other agents were measured to accept the extra
 * `_meta` (`agy` / `opencode` / `qoder` / `pi`, plan evidence 8), but a
 * capability is a claim about the client, and no other agent reads it.
 */
export function codebuddyClientCapabilities(): Record<string, unknown> {
  return { [CODEBUDDY_META_NAMESPACE]: { question: true } }
}

/** The ACP tool call id, or `undefined` when the frame carries none. */
export function toolCallIdOf(toolCall: unknown): string | undefined {
  const id = (toolCall as { toolCallId?: unknown } | null | undefined)?.toolCallId
  return typeof id === 'string' && id !== '' ? id : undefined
}

/**
 * Deliver structured answers to the agent. Returns whether they were ACCEPTED.
 *
 * `false` covers every way this can fail — the agent does not implement the
 * method (`-32601`, an older build), the connection is gone, or the agent
 * answers `resolved: false`. All of them mean the same thing to the caller: the
 * answer did NOT reach the agent, so it must not be reported as delivered, and
 * the ledger entry must stay pending.
 *
 * `decision: 'allow'` is the value that was measured to work; it releases THIS
 * interruption only. It is never used as the permission response (that one is
 * always `cancelled`), so it cannot grant anything on its own.
 */
export async function sendResolveInterruption(
  request: AgentRequest,
  input: { sessionId: string; toolCallId: string; answers: PermissionAnswers },
): Promise<boolean> {
  try {
    const result = await request(CODEBUDDY_RESOLVE_METHOD, {
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      decision: 'allow',
      answers: input.answers,
    })
    const resolved = (typeof result === 'object' && result !== null
      ? (result as { resolved?: unknown }).resolved
      : undefined)
    return resolved !== false
  } catch {
    return false
  }
}

/** One structured answer, addressed to the agent's private extension. */
export interface StructuredAnswer {
  /**
   * The ledger entry this answer belongs to — the key of the in-flight mutex.
   * Absent when there is no ledger entry (the arrival path that settles a
   * delegated session's question before any card exists): those calls have no
   * click to race, and MUST NOT share a key, or two concurrent delegated
   * questions would lock each other out.
   */
  requestId?: string
  /** The ACP session id, never the host-minted one. */
  sessionId: string
  toolCallId: string
  answers: PermissionAnswers
  /** The mutex shared by the user's click and an expired deadline. */
  inflight: Set<string>
}

/** The bridge's connection face, or `undefined` with no live connection. */
export type AnswerSender = ((method: string, params: Record<string, unknown>) => Promise<unknown>) | undefined

/**
 * Deliver one structured answer over the private extension, claiming the ask so
 * two senders can never overlap.
 *
 * `inflight` is the ONE mutex for a structured answer, shared by the user's
 * click and an expired deadline. `isPending` alone is not enough: the ledger
 * entry survives the whole `await`, so a click during a delivery (or a delivery
 * during a click) would pass that check and put TWO answers on the wire for one
 * ask — the agent then keeps whichever arrives first, which may not be the one
 * the user sees on screen.
 *
 * Returns `undefined` when another sender holds the ask; `false` when the
 * delivery itself failed. Both mean "do not settle".
 */
export async function deliverStructuredAnswer(
  request: AgentRequest | undefined,
  input: StructuredAnswer,
): Promise<boolean | undefined> {
  const key = input.requestId
  if (key !== undefined && input.inflight.has(key)) return undefined
  if (key !== undefined) input.inflight.add(key)
  try {
    if (request === undefined) return false
    return await sendResolveInterruption(request, {
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      answers: input.answers,
    })
  } finally {
    if (key !== undefined) input.inflight.delete(key)
  }
}

/** The slice of a pending ask a structured answer needs. */
export interface PendingQuestionAsk {
  /**
   * The ACP session id — **not** the host-minted `LiveSession.sessionId`.
   *
   * The two are different on purpose (`live-session.ts`): the host mints its own
   * UUID to keep an identity across an agent restart, while the agent only knows
   * the id it returned from `session/new` / `session/load`. Every agent-facing
   * call — `session/prompt`, `session/cancel`, this extension — must carry the
   * ACP one, or the agent sees a session it has never heard of.
   */
  acpSessionId: string
  toolCall: unknown
  questions: readonly PermissionQuestionView[]
}

/** Everything one structured answer needs, supplied by the bridge that owns the ask. */
export interface AnswerQuestionInput {
  requestId: string
  rawAnswers: unknown
  /** The ask, or `undefined` when the entry is gone or carries no structured form. */
  ask: PendingQuestionAsk | undefined
  /** The bridge's connection face; absent when it has no live connection. */
  request: AgentRequest | undefined
  /** Request ids whose answer is already in flight — shared with, not copied from, the bridge. */
  inflight: Set<string>
  /** Settle the ledger entry once the answer has REACHED the agent. */
  settle: (outcome: PermissionOutcome) => void
}

/**
 * Answer one pending structured question, from the browser.
 *
 * Lives here rather than in `AgentBridge` because every rule it enforces is a
 * rule about the PRIVATE extension: which labels are legal, what counts as
 * delivered, and that an undelivered answer must leave the ask pending. The
 * bridge only supplies its connection and its ledger.
 *
 * The in-flight claim is SYNCHRONOUS and taken before the first byte leaves:
 * the ledger entry survives the whole `await`, so `has()` cannot stop a second
 * click, and two sends would deliver two answers for one ask.
 */
export async function answerCodebuddyQuestion(input: AnswerQuestionInput): Promise<void> {
  const { ask, requestId } = input
  if (ask === undefined) throw new AcpError('unknown_request', `acp: no pending question ${requestId}`)
  const answers = normalizeCodebuddyAnswers(ask.questions, input.rawAnswers)
  if (answers === undefined) {
    throw new AcpError('bad_payload', "acp: answers must name this question's own options")
  }
  const toolCallId = toolCallIdOf(ask.toolCall)
  if (toolCallId === undefined) throw new AcpError('bad_payload', 'acp: question has no toolCallId to answer with')
  if (input.inflight.has(requestId)) {
    throw new AcpError('unknown_request', `acp: ${requestId} is already being answered`)
  }
  input.inflight.add(requestId)
  try {
    const delivered = input.request === undefined
      ? false
      : await sendResolveInterruption(input.request, { sessionId: ask.acpSessionId, toolCallId, answers })
    // A failed delivery must NOT settle the ask: the entry staying pending is
    // what lets the card show the error and let the user try again.
    if (!delivered) throw new AcpError('send_failed', 'acp: the agent did not accept the answer')
    input.settle({ outcome: 'answered', answers })
  } finally {
    input.inflight.delete(requestId)
  }
}
