/**
 * The question form for a CodeBuddy `AskUserQuestion` ask.
 *
 * WHY it is not just "options as buttons": on this wire the approval options are
 * Allow / Always Allow / Reject and NONE of them is an answer — the choices live
 * in `permission.questions`, and the answer leaves over a private extension
 * method (`docs/plan/codebuddy-question-asks.md` §2.3). Rendering the approval
 * options here is exactly the bug this card exists to fix.
 *
 * Interaction rules, and why:
 * - ONE single-select question answers on click, like every approval card: the
 *   common case must not cost an extra confirmation.
 * - Several questions, or a multi-select question, collect a draft and require
 *   an explicit Submit: a single click must never decide a set the agent will
 *   read as "all of these".
 * - Every question must be answered before Submit turns on. A partial answer is
 *   not a smaller answer — the agent asked all of them.
 * - No Enter / Escape handlers: the composer owns its keyboard.
 */

import { useState } from 'react'
import { DeadlineBadge } from './pending-dock.tsx'
import type { AcpStore, PendingPermission } from './store.ts'
import { questionExpiryLabel } from './permission-dock.tsx'

/** One question's chosen labels, keyed by the question's index. */
type Picks = Record<number, string[]>

export interface PermissionQuestionCardProps {
  acp: AcpStore
  permission: PendingPermission
  now: number
}

/** Whether this ask needs an explicit Submit instead of answering on click. */
export function questionNeedsSubmit(questions: PendingPermission['questions']): boolean {
  if (questions === undefined) return false
  return questions.length > 1 || questions.some(question => question.multiSelect === true)
}

/**
 * The `answers` payload for the current picks.
 *
 * Single-select sends the label, multi-select sends the array: the host accepts
 * either (both were measured), and this keeps "one choice" and "a set of
 * choices" distinguishable on the wire.
 */
export function questionAnswersOf(
  questions: NonNullable<PendingPermission['questions']>,
  picks: Picks,
): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = {}
  for (const [index, question] of questions.entries()) {
    const labels = picks[index]
    if (labels === undefined || labels.length === 0) continue
    answers[`q_${String(index)}`] = question.multiSelect === true ? [...labels] : (labels[0] as string)
  }
  return answers
}

export function PermissionQuestionCard({ acp, permission, now }: PermissionQuestionCardProps) {
  const questions = permission.questions ?? []
  const [picks, setPicks] = useState<Picks>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const expiry = questionExpiryLabel(acp, permission)
  const needsSubmit = questionNeedsSubmit(questions)
  // Glanceable count only. The question TEXT lives in the body in full, and
  // repeating it here (which is what `permission.reason` holds) would print the
  // same sentence twice inside one small card.
  const headLabel = questions.length === 1
    ? acp.label('提问', 'Question')
    : acp.label(`${String(questions.length)} 个问题`, `${String(questions.length)} questions`)
  const complete = questions.every((_, index) => (picks[index]?.length ?? 0) > 0)
  const submit = (answers: Record<string, string | string[]>): void => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    void acp.respondPermission(permission.requestId, undefined, answers)
      // The store's own notice lives on the settings page; this card pins the
      // failure where the user is looking, because a silent failure here means
      // the agent waits forever on an answer that never arrived.
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => { setBusy(false) })
  }
  const choose = (index: number, label: string, multi: boolean): void => {
    if (busy) return
    const current = picks[index] ?? []
    const next = multi
      ? (current.includes(label) ? current.filter(one => one !== label) : [...current, label])
      : [label]
    const updated = { ...picks, [index]: next }
    setPicks(updated)
    // Answer-on-click only when this ask has nothing left to decide.
    if (!needsSubmit && next.length > 0) submit(questionAnswersOf(questions, updated))
  }
  const cancel = (): void => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    void acp.respondPermission(permission.requestId)
      .catch((failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)) })
      .finally(() => { setBusy(false) })
  }
  return (
    <div className="ntr-permission-card is-question">
      <div className="ntr-permission-head">
        {/* The question text is in the BODY, in full. Repeating it here — which
            is what `permission.reason` holds — would say the same sentence
            twice inside one small card, so the head carries only a glanceable
            tag (the agent's own `header`, or the question count). */}
        <span className="ntr-permission-tool" title={permission.reason}>
          {headLabel}
        </span>
        <DeadlineBadge acp={acp} deadlineAt={permission.deadlineAt} now={now} mode="auto" />
      </div>
      {questions.map((question, index) => (
        <div key={`${String(index)}:${question.question}`} className="ntr-question-block">
          {questions.length > 1 && (
            <div className="ntr-question-index">
              {acp.label(`第 ${String(index + 1)} / ${String(questions.length)} 题`, `Question ${String(index + 1)} of ${String(questions.length)}`)}
            </div>
          )}
          <div className="ntr-question-title">
            {question.header !== undefined && <span className="ntr-question-header">{question.header}</span>}
            {question.question}
          </div>
          <div className="ntr-question-options">
            {question.options.map((option, optionIndex) => {
              const picked = (picks[index] ?? []).includes(option.label)
              return (
                <button
                  // Index in the key: two options may legitimately share a
                  // label (or be truncated to one), and a duplicate key would
                  // make React reuse the wrong button's state.
                  key={`${String(optionIndex)}:${option.label}`}
                  type="button"
                  className={`ntr-question-option${picked ? ' is-picked' : ''}`}
                  disabled={busy}
                  aria-pressed={question.multiSelect === true ? picked : undefined}
                  onClick={() => { choose(index, option.label, question.multiSelect === true) }}
                >
                  <span className="ntr-question-option-label">{option.label}</span>
                  {option.description !== undefined && (
                    <span className="ntr-question-option-desc">{option.description}</span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <div className="ntr-permission-actions is-question">
        {needsSubmit && (
          <button
            type="button"
            className="ntr-question-submit"
            disabled={busy || !complete}
            onClick={() => { submit(questionAnswersOf(questions, picks)) }}
          >
            {busy ? acp.label('提交中…', 'Submitting…') : acp.label('提交', 'Submit')}
          </button>
        )}
        <button
          type="button"
          className="ntr-permission-cancel"
          disabled={busy}
          title={acp.label('取消这次提问（不选择任何选项）', 'Cancel this question without choosing an option')}
          onClick={cancel}
        >
          {acp.label('取消', 'Cancel')}
        </button>
      </div>
      {expiry !== undefined && <div className="ntr-permission-expiry">{expiry}</div>}
      {error !== undefined && <div className="ntr-permission-error" role="alert">{error}</div>}
    </div>
  )
}
