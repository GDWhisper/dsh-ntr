/**
 * Building the VIEW of one permission-family ask: what the card shows, what the
 * chat line promises, and what an expired deadline will do.
 *
 * Moved out of `AgentBridge` because it is the only part of the ask pipeline
 * that is pure — no ledger, no connection, no timers — and because the file it
 * came from is at a hard line-count ratchet. Keeping it pure also makes the
 * frame testable without spawning an agent: the deadline comes from an injected
 * clock, so "what does the card say" has an answer that does not depend on
 * wall time.
 *
 * The three modes it must not confuse (docs/plan/archive/codebuddy-question-asks.md §4.2):
 * - an APPROVAL waits under the approval window and its expiry follows `mode`;
 * - a question with no structured form (Antigravity) waits under the
 *   form-question window and its expiry follows `questionTimeoutMode`;
 * - a question WITH a form (CodeBuddy) does the same, but its auto answer is one
 *   of its own labels — never `pickQuestionDefault`, which ranks the approval
 *   options and would promise `Always Allow` as the answer to a question.
 */

import type { PermissionOption } from '@agentclientprotocol/sdk'
import type { PendingPermissionFields } from '../impl.ts'
import { permissionOptionWarning, pickCodebuddyDefault, pickQuestionDefault } from '../impl.ts'
import { configuredProgramKey } from '../protocol.ts'
import type {
  AcpAgentDef, PermissionOptionView, PermissionQuestionView, PermissionTimeoutMode, QuestionTimeoutMode,
} from '../protocol.ts'
import type { ExpiredAskInput } from './expired-ask.ts'
import { permissionToolName } from './turn-facts.ts'
import { permissionAskReason } from './shape.ts'
import { questionAskKindOf, questionFormOf } from './question-ask.ts'

/** Everything one ask's view is derived from — all read ONCE, at ask creation. */
export interface PermissionAskBuildInput {
  def: AcpAgentDef
  toolCall: unknown
  options: readonly PermissionOption[]
  /** Approval policy mode; already resolved from the session policy. */
  mode: PermissionTimeoutMode
  /** Approval window in ms; already resolved from the session policy. */
  timeoutMs: number
  /** The form-question window (`elicitationTimeoutMs`). */
  elicitationTimeoutMs: number
  questionTimeoutMode: QuestionTimeoutMode
  /** DSH chat session id, when the ask belongs to a conversation. */
  dshSessionId?: string
  /** Injected clock: the deadline must be testable without waiting for it. */
  now: number
}

export interface PermissionAskBuild {
  view: PendingPermissionFields
  /** The window this ask actually waits under. */
  windowMs: number
  /** Epoch ms of the deadline; absent when the ask has none. */
  deadlineAt?: number
  /** The expiry-input fields that depend on the ASK, not on the bridge that owns it. */
  expiry: Pick<ExpiredAskInput, 'askKind' | 'questionTimeoutMode' | 'questions' | 'reason'>
}

/** Build one ask's view. PURE: same input, same frame, always. */
export function buildPermissionAsk(input: PermissionAskBuildInput): PermissionAskBuild {
  const { def, toolCall, options, mode, timeoutMs, questionTimeoutMode, dshSessionId, now } = input
  const program = configuredProgramKey(def.command)
  const askKind = questionAskKindOf(def, toolCall)
  const question = askKind === 'question'
  // A CodeBuddy question keeps its choices OUTSIDE the approval options, so the
  // card needs them and the answer needs a different channel. `undefined` means
  // "read the answers off `options`" — Antigravity and every approval.
  const questions: PermissionQuestionView[] | undefined = question ? questionFormOf(def, toolCall) : undefined
  // A structured question names itself; `permissionAskReason` reads the agent's
  // declared scalars and knows nothing about `questions`, so it would hand the
  // card the WRAPPER's name (`DeferExecuteTool`) instead.
  const reason = questions?.[0]?.question ?? permissionAskReason(toolCall)
  // A question is not an approval: it waits under the form-question window.
  const windowMs = question ? input.elicitationTimeoutMs : timeoutMs
  const optionViews = options.map((option): PermissionOptionView => {
    const warning = permissionOptionWarning(option)
    return {
      optionId: option.optionId,
      name: option.name,
      kind: option.kind,
      ...(warning === undefined ? {} : { warning }),
    }
  })
  // Computed once, at ask creation: the frame, the chat line and the timer all
  // describe the same instant, and a slow reader cannot stretch it.
  const deadlineAt = windowMs > 0 && (question || mode !== 'wait') ? now + windowMs : undefined
  // The label an expiry WILL send. A structured question reads it off its own
  // options — never the approval ranking, which would promise a GRANT.
  const autoName = question && deadlineAt !== undefined && questionTimeoutMode === 'first'
    ? (questions === undefined ? pickQuestionDefault(optionViews)?.name : pickCodebuddyDefault(questions)?.label)
    : undefined
  return {
    windowMs,
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
    view: {
      ...(dshSessionId === undefined ? {} : { dshSessionId }),
      ...(program === '' ? {} : { program }),
      // Kept whole for the reconnect replay: a client that connects after the
      // ask was broadcast must be re-shown the very card it has to answer.
      toolCall,
      toolName: permissionToolName(toolCall),
      ...(reason === '' ? {} : { reason }),
      options: optionViews,
      timeoutMode: mode,
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
      ...(question ? { askKind } : {}),
      ...(question && deadlineAt !== undefined ? { questionTimeoutMode } : {}),
      ...(autoName === undefined ? {} : { autoOptionName: autoName }),
      ...(questions === undefined ? {} : { questions }),
    },
    expiry: {
      askKind,
      questionTimeoutMode,
      ...(questions === undefined ? {} : { questions }),
      ...(reason === '' ? {} : { reason }),
    },
  }
}
