/**
 * CodeBuddy's `AskUserQuestion` — a question that travels through the APPROVAL
 * method (`session/request_permission`) but keeps its answers somewhere else.
 *
 * WHY this module exists at all: on the wire the ask carries ordinary
 * permission options (`allow_always` / `allow` / `reject`), and NONE of them is
 * an answer. The real choices sit in `toolCall.rawInput`, and the chosen labels
 * go back over the private `_codebuddy.ai/resolveInterruption` extension. An
 * `optionId` therefore cannot carry an answer, which is why the pipeline needs
 * a structured outcome at all (docs/plan/archive/codebuddy-question-asks.md §2.3).
 *
 * TWO WRAPPER SHAPES were measured on CodeBuddy 2.189.0 and both are accepted
 * here (evidence 1):
 *
 *   A (no capability declared): `rawInput.toolName === 'AskUserQuestion'`,
 *     questions at `rawInput.params.questions`, `_meta` names `DeferExecuteTool`.
 *   B (capability declared): `_meta['codebuddy.ai/toolName'] === 'AskUserQuestion'`,
 *     questions at `rawInput.questions`.
 *
 * FAIL-OPEN is the rule everywhere below: anything unreadable or structurally
 * incomplete returns `undefined`, and the caller keeps the plain approval
 * pipeline. Drawing an empty question card would be worse than an approval
 * card, because it would look answerable and silently drop the answer.
 *
 * Pure logic only — no Node APIs, no ACP SDK runtime values.
 */

import type {
  PermissionAnswerCustom, PermissionAnswers, PermissionAnswersInput,
  PermissionAskKind, PermissionQuestionOptionView, PermissionQuestionView,
} from '../protocol.ts'

/** The tool name CodeBuddy uses for its own question tool. */
export const CODEBUDDY_QUESTION_TOOL = 'AskUserQuestion'

/** `_meta` key CodeBuddy reads its per-agent capability flags from. */
export const CODEBUDDY_META_NAMESPACE = 'codebuddy.ai'

/** `_meta` key naming the tool that actually ran (may be the `DeferExecuteTool` wrapper). */
export const CODEBUDDY_TOOL_NAME_META_KEY = 'codebuddy.ai/toolName'

/** The private extension method that delivers the answers. */
export const CODEBUDDY_RESOLVE_METHOD = '_codebuddy.ai/resolveInterruption'

/**
 * Bounds on everything a question can carry into an SSE frame and a card.
 *
 * Constraint 29: over-limit data is TRUNCATED WITH A MARKER, never dropped —
 * but a question is rendered as prose, so a pathological payload must not be
 * able to fill the conversation.
 */
export const CODEBUDDY_QUESTION_LIMITS = {
  /** Questions accepted from one ask; the rest are dropped (the agent asked too many). */
  questions: 10,
  /** Options accepted per question. */
  options: 20,
  question: 500,
  header: 64,
  label: 200,
  description: 500,
  /** Free text the USER typed for one question. */
  custom: 500,
} as const

/** Clip to `max` code units, marking the cut with an ellipsis. */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Structural object read; `undefined` for arrays, null and primitives. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * The `rawInput` object of a tool call.
 *
 * Some agents send the arguments as a JSON STRING; parse one object out of it
 * instead of treating the blob as unreadable (same rule `permissionAskReason`
 * follows).
 */
function rawInputOf(toolCall: unknown): Record<string, unknown> | undefined {
  const raw = objectOf(toolCall)?.rawInput
  const direct = objectOf(raw)
  if (direct !== undefined) return direct
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 20_000) return undefined
  try {
    return objectOf(JSON.parse(raw))
  } catch {
    return undefined
  }
}

/**
 * Whether this tool call is CodeBuddy's question tool, in either wrapper shape.
 *
 * Both signals are checked independently of the agent: the caller has already
 * decided this bridge is CodeBuddy (`questionAskKindOf`), so this only has to
 * recognise the payload.
 */
function isQuestionToolCall(toolCall: unknown): boolean {
  const row = objectOf(toolCall)
  if (row === undefined) return false
  const meta = objectOf(row._meta)
  if (meta?.[CODEBUDDY_TOOL_NAME_META_KEY] === CODEBUDDY_QUESTION_TOOL) return true
  return rawInputOf(toolCall)?.toolName === CODEBUDDY_QUESTION_TOOL
}

/** The questions array of a question tool call, wherever the wrapper put it. */
function questionsArrayOf(toolCall: unknown): unknown {
  const input = rawInputOf(toolCall)
  if (input === undefined) return undefined
  const direct = input.questions
  if (direct !== undefined) return direct
  return objectOf(input.params)?.questions
}

/** One option, or `undefined` when it carries no usable label. */
function optionViewOf(value: unknown): PermissionQuestionOptionView | undefined {
  const row = objectOf(value)
  const rawLabel = row?.label
  if (typeof rawLabel !== 'string') return undefined
  const label = clip(rawLabel.trim(), CODEBUDDY_QUESTION_LIMITS.label)
  if (label === '') return undefined
  const description = typeof row?.description === 'string' ? row.description.trim() : ''
  return {
    label,
    ...(description === ''
      ? {}
      : { description: clip(description, CODEBUDDY_QUESTION_LIMITS.description) }),
  }
}

/** One question, or `undefined` when it is structurally incomplete. */
function questionViewOf(value: unknown): PermissionQuestionView | undefined {
  const row = objectOf(value)
  if (row === undefined) return undefined
  const rawQuestion = row.question
  if (typeof rawQuestion !== 'string') return undefined
  const question = clip(rawQuestion.trim(), CODEBUDDY_QUESTION_LIMITS.question)
  if (question === '') return undefined
  if (!Array.isArray(row.options)) return undefined
  const options: PermissionQuestionOptionView[] = []
  for (const candidate of row.options.slice(0, CODEBUDDY_QUESTION_LIMITS.options)) {
    const option = optionViewOf(candidate)
    if (option !== undefined) options.push(option)
  }
  // A question with no readable option cannot be answered, so it is not a
  // question we can show — the approval card is the honest fallback.
  if (options.length === 0) return undefined
  const header = typeof row.header === 'string' ? clip(row.header.trim(), CODEBUDDY_QUESTION_LIMITS.header) : ''
  return {
    question,
    ...(header === '' ? {} : { header }),
    ...(row.multiSelect === true ? { multiSelect: true } : {}),
    options,
  }
}

/**
 * The structured questions of one CodeBuddy ask, or `undefined` when this is
 * not a question / the payload cannot be read well enough to render.
 */
export function codebuddyQuestionsOf(toolCall: unknown): PermissionQuestionView[] | undefined {
  if (!isQuestionToolCall(toolCall)) return undefined
  const raw = questionsArrayOf(toolCall)
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const questions: PermissionQuestionView[] = []
  for (const candidate of raw.slice(0, CODEBUDDY_QUESTION_LIMITS.questions)) {
    const question = questionViewOf(candidate)
    // ALL questions must be readable: a form that silently drops one question
    // would let the user submit an incomplete answer.
    if (question === undefined) return undefined
    questions.push(question)
  }
  return questions
}

/**
 * `question` only when a renderable form was parsed — so `askKind` and the
 * form can never disagree, and an unreadable ask keeps the approval pipeline.
 */
export function codebuddyAskKindOf(toolCall: unknown): PermissionAskKind {
  return codebuddyQuestionsOf(toolCall) === undefined ? 'approval' : 'question'
}

/**
 * The label an expired deadline may answer with, or `undefined` when the ask
 * is not unambiguous enough to answer for the user.
 *
 * Only ONE question with ONE single-select choice list qualifies: with several
 * questions, "the first option" would answer question 1 and leave the rest
 * blank, which is not the answer the agent waits for. The caller then cancels
 * instead — see `docs/plan/archive/codebuddy-question-asks.md` §4.5.
 *
 * WHY the first option and not `pickAutoOption`: that one ranks by permission
 * KIND (`allow_always` first) and would send the broadest GRANT as if it were
 * the user's choice. The order here is the agent's own option order.
 */
export function pickCodebuddyDefault(
  questions: readonly PermissionQuestionView[],
): { question: string; label: string } | undefined {
  if (questions.length !== 1) return undefined
  const only = questions[0]
  if (only === undefined || only.multiSelect === true) return undefined
  const first = only.options[0]
  return first === undefined ? undefined : { question: only.question, label: first.label }
}

/**
 * The `answers` payload for the chosen values.
 *
 * `picks[i]` are the values chosen for question `i` — an offered label, or the
 * user's own typed text (which CodeBuddy's agent forwards verbatim); an empty
 * entry means the question was left unanswered and is omitted from the payload.
 *
 * Each answered question is keyed TWICE — `q_<i>` and its own text — because
 * that is exactly what was measured to be accepted (evidence 4); the
 * redundancy costs nothing at these sizes and removes a guess about which key
 * CodeBuddy actually reads.
 *
 * A multi-select question always carries an ARRAY (evidence 7: the array form
 * was accepted, and it cannot be confused with a label that contains a comma).
 */
export function codebuddyAnswersFor(
  questions: readonly PermissionQuestionView[],
  picks: readonly (readonly string[])[],
): PermissionAnswers {
  const answers: PermissionAnswers = {}
  for (const [index, question] of questions.entries()) {
    const labels = picks[index]
    if (labels === undefined || labels.length === 0) continue
    const value = question.multiSelect === true ? [...labels] : (labels[0] as string)
    answers[`q_${String(index)}`] = value
    // The question's own text is a second accepted spelling, but it comes from
    // the AGENT, so it needs the same key guard as a client-supplied one: a
    // question literally titled `__proto__` would otherwise write to the
    // prototype and vanish from `JSON.stringify`.
    if (isSafeKey(question.question)) answers[question.question] = value
  }
  return answers
}

/** Whether a key is safe to write into a plain object. */
function isSafeKey(key: string): boolean {
  // `answers['__proto__'] = value` mutates the PROTOTYPE instead of creating an
  // own property, so the key would silently vanish from `Object.keys` and the
  // payload would pass validation with a value nobody can inspect.
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

/**
 * Validate and canonicalise an `answers` payload arriving from the browser.
 *
 * WHY this is a security boundary and not a nicety: these values travel over a
 * PRIVATE extension channel straight into the agent, so without this check any
 * text at all could be injected there under the guise of an answer. Every key
 * must name a question of THIS ask, and every UNMARKED value must be one of
 * that question's offered labels.
 *
 * The one exception is the user's OWN typed answer, which must arrive explicitly
 * marked (`{ custom: "<text>" }`): CodeBuddy's own clients offer a free-text box
 * per question and its agent forwards answer values verbatim, so this path is
 * what makes that box work — while keeping "an unmarked string the agent never
 * offered" rejected as an injection attempt.
 *
 * EVERY question must be answered. The card already refuses to submit a partial
 * form, but this is the boundary that actually goes on the wire: a request built
 * by hand with one of two questions answered would otherwise send the agent an
 * incomplete set and settle the ledger, leaving it waiting on the rest.
 *
 * Returns `undefined` for anything invalid; the caller answers `bad_payload`
 * and sends nothing to the agent.
 */
export function normalizeCodebuddyAnswers(
  questions: readonly PermissionQuestionView[],
  raw: unknown,
): PermissionAnswers | undefined {
  const row = objectOf(raw)
  if (row === undefined) return undefined
  const keys = Object.keys(row)
  if (keys.length === 0) return undefined
  // Canonical index per question, resolved from either accepted key spelling.
  const chosen = new Map<number, string[]>()
  for (const key of keys) {
    const index = questions.findIndex((question, i) => key === `q_${String(i)}` || key === question.question)
    if (index < 0) return undefined
    const question = questions[index] as PermissionQuestionView
    // The same question named twice is ambiguous, not additive.
    if (chosen.has(index)) return undefined
    const values = answerValuesOf(question, row[key])
    if (values === undefined) return undefined
    chosen.set(index, values)
  }
  const picks: string[][] = questions.map(() => [])
  for (const [index, labels] of chosen) picks[index] = labels
  // Every question must be answered: the form is all-or-nothing.
  if (chosen.size !== questions.length) return undefined
  return codebuddyAnswersFor(questions, picks)
}

/**
 * One question's answer as canonical strings (labels and/or typed text), or
 * `undefined` when the value is not a usable answer for THIS question.
 */
function answerValuesOf(question: PermissionQuestionView, value: unknown): string[] | undefined {
  const items = Array.isArray(value) ? value : [value]
  // A single-select question has ONE answer; several values is not a smaller
  // answer, it is a wrong one.
  if (items.length === 0 || (question.multiSelect !== true && items.length > 1)) return undefined
  // Options plus at most one typed answer (see `customAnswers` below).
  if (items.length > CODEBUDDY_QUESTION_LIMITS.options + 1) return undefined
  const values: string[] = []
  let typed = 0
  for (const item of items) {
    const custom = objectOf(item)
    if (custom !== undefined) {
      const text = typeof custom.custom === 'string' ? custom.custom.trim() : ''
      if (text === '' || text.length > CODEBUDDY_QUESTION_LIMITS.custom) return undefined
      // ONE typed answer per question: a second box would be a second answer
      // the agent never asked for.
      if (++typed > 1) return undefined
      if (!values.includes(text)) values.push(text)
      continue
    }
    if (typeof item !== 'string') return undefined
    if (!question.options.some(option => option.label === item)) return undefined
    if (!values.includes(item)) values.push(item)
  }
  return values.length === 0 ? undefined : values
}

/**
 * Shape-only read of an `answers` payload, for the RPC boundary.
 *
 * The RPC layer does not know which ask a `requestId` belongs to (that lives in
 * the bridge's ledger), so it can only bound the payload: an object of a sane
 * size, with string keys and label / `{ custom }` values. WHICH keys and WHICH
 * labels are legal is checked later, against the ask itself
 * ({@link normalizeCodebuddyAnswers}) — a check that must happen before the
 * first byte reaches the agent, not after.
 *
 * `undefined` means "not a payload"; the caller answers `bad_payload`.
 */
export function parseCodebuddyAnswers(raw: unknown): PermissionAnswersInput | undefined {
  const row = objectOf(raw)
  if (row === undefined) return undefined
  const keys = Object.keys(row)
  if (keys.length === 0 || keys.length > CODEBUDDY_QUESTION_LIMITS.questions) return undefined
  const answers: PermissionAnswersInput = {}
  for (const key of keys) {
    // A key is either `q_<i>` or the question's own text, which is capped at
    // the question limit; anything longer cannot name a question of this ask.
    if (key === '' || key.length > CODEBUDDY_QUESTION_LIMITS.question) return undefined
    if (!isSafeKey(key)) return undefined
    const value = row[key]
    const single = parseAnswerInput(value)
    if (single !== undefined) { answers[key] = single; continue }
    if (!Array.isArray(value) || value.length === 0) return undefined
    if (value.length > CODEBUDDY_QUESTION_LIMITS.options + 1) return undefined
    const list: (string | PermissionAnswerCustom)[] = []
    for (const item of value) {
      const parsed = parseAnswerInput(item)
      if (parsed === undefined) return undefined
      list.push(parsed)
    }
    answers[key] = list
  }
  return answers
}

/** One bounded answer value: a label, or the user's own text marked as such. */
function parseAnswerInput(value: unknown): string | PermissionAnswerCustom | undefined {
  if (typeof value === 'string') {
    return value === '' || value.length > CODEBUDDY_QUESTION_LIMITS.label ? undefined : value
  }
  const row = objectOf(value)
  // Exactly `{ custom }`: any other shape is a payload we do not understand.
  if (row === undefined || Object.keys(row).length !== 1) return undefined
  const text = typeof row.custom === 'string' ? row.custom.trim() : ''
  if (text === '' || text.length > CODEBUDDY_QUESTION_LIMITS.custom) return undefined
  return { custom: text }
}
