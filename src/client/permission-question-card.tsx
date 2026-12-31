/**
 * The question form for a CodeBuddy `AskUserQuestion` ask.
 *
 * WHY it is not just "options as buttons": on this wire the approval options are
 * Allow / Always Allow / Reject and NONE of them is an answer — the choices live
 * in `permission.questions`, and the answer leaves over a private extension
 * method (`docs/plan/archive/codebuddy-question-asks.md` §2.3). Rendering the approval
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
 * - Several questions are PAGED, one question per page: a three-question ask
 *   used to fill the whole dock and push the Submit button out of reach, and a
 *   page-per-question keeps each decision the size of the card.
 * - Every question also accepts the user's OWN text, exactly like CodeBuddy's
 *   own clients do (`answers = { q_0: "<typed>" }`, forwarded verbatim by its
 *   agent). It travels marked as `{ custom }` so the host can still refuse an
 *   unmarked string the agent never offered.
 * - No Enter / Escape handlers: the composer owns its keyboard.
 */

import { useId, useState } from 'react'
import type { PermissionAnswerCustom, PermissionAnswersInput } from '../protocol.ts'
import { useAskForm } from './ask-drafts.ts'
import { DeadlineBadge } from './pending-dock.tsx'
import type { AcpStore, PendingPermission } from './store.ts'
import { questionExpiryLabel } from './permission-dock.tsx'

/** One question's draft: the labels picked plus the text the user typed. */
export interface QuestionDraft {
  labels: string[]
  custom: string
}

/** Every question's draft, keyed by the question's index. */
export type QuestionDrafts = Record<number, QuestionDraft>

const EMPTY_DRAFT: QuestionDraft = { labels: [], custom: '' }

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

/** One question's draft, or the empty one when nothing was chosen yet. */
export function draftOf(drafts: QuestionDrafts, index: number): QuestionDraft {
  return drafts[index] ?? EMPTY_DRAFT
}

/** Whether this question has an answer at all (a picked label or typed text). */
export function draftAnswered(draft: QuestionDraft): boolean {
  return draft.labels.length > 0 || draft.custom.trim() !== ''
}

/**
 * Whether this draft must be SENT rather than answered on click.
 *
 * Typed text never leaves on a click: the user has to see what they wrote and
 * press Submit, or a half-typed answer would be delivered as the answer.
 */
export function questionNeedsExplicitSubmit(
  questions: NonNullable<PendingPermission['questions']>,
  drafts: QuestionDrafts,
): boolean {
  if (questionNeedsSubmit(questions)) return true
  return questions.some((_, index) => draftOf(drafts, index).custom.trim() !== '')
}

/** Pick (or toggle) one offered label. */
export function pickDraftLabel(draft: QuestionDraft, label: string, multi: boolean): QuestionDraft {
  const labels = multi
    ? (draft.labels.includes(label) ? draft.labels.filter(one => one !== label) : [...draft.labels, label])
    : [label]
  // A single-select answer is ONE thing: picking a label drops typed text, so
  // the card can never hold two competing answers for one question.
  return { labels, custom: multi ? draft.custom : '' }
}

/** Type the user's own answer. */
export function typeDraftCustom(draft: QuestionDraft, text: string, multi: boolean): QuestionDraft {
  return { labels: multi ? draft.labels : [], custom: text }
}

/**
 * The `answers` payload for the current drafts.
 *
 * Labels travel as plain strings (the host checks them against the question's
 * own options); typed text travels as `{ custom }` so it is never mistaken for
 * a label the agent offered. Unanswered questions are omitted.
 */
export function questionAnswersOf(
  questions: NonNullable<PendingPermission['questions']>,
  drafts: QuestionDrafts,
): PermissionAnswersInput {
  const answers: PermissionAnswersInput = {}
  for (const [index, question] of questions.entries()) {
    const draft = drafts[index]
    if (draft === undefined) continue
    const custom = draft.custom.trim()
    if (question.multiSelect === true) {
      // A set keeps every picked label AND the typed one, like CodeBuddy's own
      // client does: the typed text is one more answer, not a replacement.
      const list: (string | PermissionAnswerCustom)[] = [...draft.labels]
      if (custom !== '') list.push({ custom })
      if (list.length === 0) continue
      answers[`q_${String(index)}`] = list
      continue
    }
    if (custom !== '') { answers[`q_${String(index)}`] = { custom }; continue }
    const label = draft.labels[0]
    if (label === undefined) continue
    answers[`q_${String(index)}`] = label
  }
  return answers
}

export function PermissionQuestionCard({ acp, permission, now }: PermissionQuestionCardProps) {
  const questions = permission.questions ?? []
  // Draft and page live in the store-scoped cache (`ask-drafts.ts`): the dock
  // remounts when the staged conversation changes, and coming back to a waiting
  // question must not reset the options already picked or the text already typed.
  const { draft: drafts, step, setDraft: setDrafts, setStep } = useAskForm<QuestionDrafts>(
    acp,
    permission.requestId,
    () => ({}),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // Same gesture as the elicitation form card (`ElicitationAskCard`): the toggle
  // rides in the head row, so folding the card costs the dock no extra row. The
  // body stays mounted (`hidden`, never unmounted), so the page position and the
  // typed drafts survive the round trip. Collapsing is view-only and lives in
  // this mount: a refresh, or a newly arrived ask (its own card), starts open.
  const [collapsed, setCollapsed] = useState(false)
  const bodyId = useId()
  const expiry = questionExpiryLabel(acp, permission)
  const paged = questions.length > 1
  const lastStep = Math.max(0, questions.length - 1)
  const safeStep = Math.min(step, lastStep)
  const mustSubmit = questionNeedsExplicitSubmit(questions, drafts)
  // Glanceable count only. The question TEXT lives in the body in full, and
  // repeating it here (which is what `permission.reason` holds) would print the
  // same sentence twice inside one small card.
  const headLabel = questions.length === 1
    ? acp.label('提问', 'Question')
    : acp.label(`${String(questions.length)} 个问题`, `${String(questions.length)} questions`)
  const complete = questions.every((_, index) => draftAnswered(draftOf(drafts, index)))
  const submit = (answers: PermissionAnswersInput): void => {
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
    // Compute from the latest cached draft (shared with the settings mirror /
    // inbox when the same request is shown there too), not this render's copy.
    const updated = setDrafts(previous => ({ ...previous, [index]: pickDraftLabel(draftOf(previous, index), label, multi) }))
    // Answer-on-click only when this ask has nothing left to decide.
    if (!questionNeedsExplicitSubmit(questions, updated)) {
      submit(questionAnswersOf(questions, updated))
      return
    }
    // A decided single-select page moves on by itself: three questions are
    // three clicks, not three clicks and two "next" presses. Multi-select and
    // typed answers stay put, because those are not decided by one click.
    if (paged && !multi && safeStep < lastStep) setStep(safeStep + 1)
  }
  const type = (index: number, text: string, multi: boolean): void => {
    if (busy) return
    setDrafts(previous => ({ ...previous, [index]: typeDraftCustom(draftOf(previous, index), text, multi) }))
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
        <button
          type="button"
          className="ntr-question-collapse"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          title={collapsed
            ? acp.label('展开提问卡继续作答', 'Expand the question card to answer')
            : acp.label('收起提问卡，避免遮挡聊天内容', 'Collapse the question card so it stops covering the chat')}
          onClick={() => { setCollapsed(value => !value) }}
        >
          {collapsed ? acp.label('展开', 'Expand') : acp.label('收起', 'Collapse')}
        </button>
      </div>
      <div className="ntr-question-body" id={bodyId} hidden={collapsed}>
        {questions.map((question, index) => {
          if (paged && index !== safeStep) return null
          const draft = draftOf(drafts, index)
          return (
            <div key={`${String(index)}:${question.question}`} className="ntr-question-block">
              {paged && (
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
                  const picked = draft.labels.includes(option.label)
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
              <label className="ntr-question-custom">
                <span className="ntr-question-custom-label">
                  {acp.label('其他（自定义输入）', 'Other (custom answer)')}
                </span>
                <input
                  type="text"
                  className="ntr-question-input"
                  value={draft.custom}
                  disabled={busy}
                  placeholder={acp.label('可在此输入自定义回答…', 'Type your own answer…')}
                  onChange={event => { type(index, event.target.value, question.multiSelect === true) }}
                />
              </label>
            </div>
          )
        })}
        <div className="ntr-permission-actions is-question-form">
          {paged && (
            <div className="ntr-question-nav">
              <button
                type="button"
                className="ntr-question-nav-btn"
                disabled={busy || safeStep === 0}
                onClick={() => { setStep(safeStep - 1) }}
              >
                {acp.label('上一题', 'Previous')}
              </button>
              <button
                type="button"
                className="ntr-question-nav-btn"
                disabled={busy || safeStep >= lastStep}
                onClick={() => { setStep(safeStep + 1) }}
              >
                {acp.label('下一题', 'Next')}
              </button>
            </div>
          )}
          <div className="ntr-question-submit-group">
            {mustSubmit && (
              <button
                type="button"
                className="ntr-question-submit"
                disabled={busy || !complete}
                onClick={() => { submit(questionAnswersOf(questions, drafts)) }}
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
        </div>
        {expiry !== undefined && <div className="ntr-permission-expiry">{expiry}</div>}
        {error !== undefined && <div className="ntr-permission-error" role="alert">{error}</div>}
      </div>
    </div>
  )
}
