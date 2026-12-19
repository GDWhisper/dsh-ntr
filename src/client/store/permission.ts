/**
 * The pending-ask shape and its pure readers: which asks belong to one
 * conversation, and the countdown label one ask renders. Split out of
 * `src/client/store.ts` (split plan P3a), which re-exports it unchanged.
 */

import type {
  AcpEvent, PermissionAskKind, PermissionOptionView, PermissionQuestionView, PermissionTimeoutMode,
  QuestionTimeoutMode,
} from "../../protocol.ts"
import { pendingForSession } from "./pending.ts"

/**
 * One permission ask waiting for a human. Every field is copied VERBATIM from
 * the host's `permission/request` frame: the host owns what the ask is called
 * (`toolName` / `reason`), which options the agent offered (order included),
 * and whether the ask carries a deadline. The browser does not derive a title
 * from `toolCall` and does not second-guess the agent's option labels.
 */
export interface PendingPermission {
  requestId: string
  /** ACP session id. */
  sessionId: string
  /** DSH chat session id; absent for `/acp` RPC-only sessions (settings-only ask). */
  dshSessionId?: string
  /** Configured program key (`configuredProgramKey(def.command)`); absent on older hosts. */
  program?: string
  toolName: string
  reason?: string
  options: PermissionOptionView[]
  timeoutMode: PermissionTimeoutMode
  /** Epoch ms; absent in `wait` mode. */
  deadlineAt?: number
  /** Absent = `approval`: an older host never says the word. */
  askKind?: PermissionAskKind
  /** Only on a question ask: what an expired deadline does. */
  questionTimeoutMode?: QuestionTimeoutMode
  /** Only on a question ask that WILL be answered on expiry: the option the host will send. */
  autoOptionName?: string
  /**
   * Only on a question ask whose choices are NOT its approval options
   * (CodeBuddy): the real choices, and the questions the answer must name.
   * Absent = answer by `optionId`, as every approval and Antigravity question does.
   */
  questions?: PermissionQuestionView[]
}

/** Returned by {@link deadlineRemainingLabel} once the deadline has passed. */
export const PERMISSION_DEADLINE_EXPIRED = 'expired'

/**
 * One `permission/request` frame as the card's state.
 *
 * A VERBATIM copy, deliberately: the host decides what the ask is called
 * (`toolName` / `reason`), which options exist (order included), whether it
 * carries a deadline, and — for a CodeBuddy question — which choices the answer
 * really has. Deriving any of that here used to make the card say something the
 * host never said.
 *
 * Lives beside the shape it builds rather than inline in the store's event
 * switch: the store is under a hard line-count ratchet, and every field added
 * to this frame would otherwise have to grow it.
 */
export function pendingPermissionFrom(
  event: Omit<Extract<AcpEvent, { type: 'permission/request' }>, 'type'>,
): PendingPermission {
  return {
    requestId: event.requestId,
    sessionId: event.sessionId,
    ...(event.dshSessionId === undefined ? {} : { dshSessionId: event.dshSessionId }),
    ...(event.program === undefined ? {} : { program: event.program }),
    toolName: event.toolName,
    ...(event.reason === undefined ? {} : { reason: event.reason }),
    options: event.options,
    timeoutMode: event.timeoutMode,
    ...(event.deadlineAt === undefined ? {} : { deadlineAt: event.deadlineAt }),
    ...(event.askKind === undefined ? {} : { askKind: event.askKind }),
    ...(event.questionTimeoutMode === undefined ? {} : { questionTimeoutMode: event.questionTimeoutMode }),
    ...(event.autoOptionName === undefined ? {} : { autoOptionName: event.autoOptionName }),
    ...(event.questions === undefined ? {} : { questions: event.questions }),
  }
}

/**
 * The asks that belong to one DSH chat conversation. An ask without a
 * `dshSessionId` belongs to no conversation (an `/acp` RPC-only session), so it
 * is deliberately absent from every conversation's dock and stays in the
 * settings-panel ledger.
 */
export function permissionsForSession(
  permissions: readonly PendingPermission[],
  dshSessionId: string,
): PendingPermission[] {
  return pendingForSession(permissions, dshSessionId)
}

/**
 * Compact countdown for one ask, or `undefined` when there is nothing to count
 * down (`wait` mode, or a frame without a deadline). Pure so the formatting is
 * testable without a clock: the dock passes `Date.now()` on its tick.
 *
 * Past the deadline the answer is {@link PERMISSION_DEADLINE_EXPIRED} rather
 * than a negative number — the host has already armed the expiry, and a card
 * counting backwards would claim a deadline that no longer exists.
 */
export function deadlineRemainingLabel(
  deadlineAt: number | undefined,
  now: number,
  mode: PermissionTimeoutMode,
): string | undefined {
  if (mode === 'wait' || deadlineAt === undefined) return undefined
  const remainingMs = deadlineAt - now
  if (remainingMs <= 0) return PERMISSION_DEADLINE_EXPIRED
  const seconds = Math.ceil(remainingMs / 1000)
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0 ? `${String(minutes)}m` : `${String(minutes)}m ${String(rest)}s`
}
