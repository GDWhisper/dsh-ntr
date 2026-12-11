/**
 * Which asks are QUESTIONS, and — for CodeBuddy — where the choices live.
 *
 * Both questions below travel through the APPROVAL method
 * (`session/request_permission`), not through `elicitation/create`, but they
 * answer it differently:
 *
 *   Antigravity: the answer IS one of the approval options (`optionId`).
 *   CodeBuddy:   the approval options are just Allow / Always Allow / Reject;
 *                the real choices ride in `toolCall.rawInput` and the answer
 *                goes back over `_codebuddy.ai/resolveInterruption`.
 *
 * This module is the ONLY place that decides whether one ask is a question and
 * whether it carries a structured form, so the per-agent gates live in one spot
 * (docs/plan/agy-question-asks.md §2.3, docs/plan/archive/codebuddy-question-asks.md §4.1).
 *
 * The gates are deliberately narrow and independent: another agent that happens
 * to use the `interaction_` prefix, or to name a tool `AskUserQuestion`, keeps
 * the approval pipeline verbatim. Widening either one would route a foreign
 * tool into a private RPC it never implemented.
 */

import { codebuddyAskKindOf, codebuddyQuestionsOf, permissionAskKind } from '../impl.ts'
import type { AcpAgentDef, PermissionAskKind, PermissionQuestionView } from '../protocol.ts'
import { isCodeBuddyCommand } from '../protocol.ts'
import { isAntigravityAgent } from './agy-transcript.ts'

export function questionAskKindOf(def: AcpAgentDef, toolCall: unknown): PermissionAskKind {
  if (isAntigravityAgent(def)) return permissionAskKind(toolCall)
  if (isCodeBuddyCommand(def)) return codebuddyAskKindOf(toolCall)
  return 'approval'
}

/**
 * The structured questions of one ask, when its answers are NOT its approval
 * options.
 *
 * `undefined` means "read the answers off `options` as before" — the Antigravity
 * shape, every approval, and any CodeBuddy payload too incomplete to render.
 */
export function questionFormOf(def: AcpAgentDef, toolCall: unknown): PermissionQuestionView[] | undefined {
  return isCodeBuddyCommand(def) ? codebuddyQuestionsOf(toolCall) : undefined
}
