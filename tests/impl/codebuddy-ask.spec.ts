/**
 * `src/impl/codebuddy-ask.ts` — reading CodeBuddy's `AskUserQuestion` payload and
 * answering it.
 *
 * Two things make this worth its own suite rather than a case inside the bridge
 * tests: the payload arrives in TWO wrapper shapes and must fail open in both,
 * and the answers travel over a private extension channel, so what the module
 * accepts is a security boundary and not a convenience.
 */

import { describe, expect, it } from 'vitest'
import {
  CODEBUDDY_QUESTION_LIMITS,
  codebuddyAnswersFor,
  codebuddyAskKindOf,
  codebuddyQuestionsOf,
  normalizeCodebuddyAnswers,
  parseCodebuddyAnswers,
  pickCodebuddyDefault,
} from '../../src/impl/codebuddy-ask.ts'
import { isCodeBuddyCommand } from '../../src/protocol.ts'
import type { PermissionQuestionView } from '../../src/protocol.ts'

const ONE: PermissionQuestionView = {
  question: 'Which bug should I fix first?',
  header: 'Priority',
  options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
}

/** Shape B: the capability was declared, so the tool name is the question tool. */
function bare(questions: unknown): unknown {
  return {
    toolCallId: 'call_1',
    _meta: { 'codebuddy.ai/toolName': 'AskUserQuestion' },
    rawInput: { questions },
  }
}

/** Shape A: no capability declared — the call is wrapped in `DeferExecuteTool`. */
function wrapped(questions: unknown): unknown {
  return {
    toolCallId: 'call_2',
    _meta: { 'codebuddy.ai/toolName': 'DeferExecuteTool' },
    rawInput: { toolName: 'AskUserQuestion', params: { questions } },
  }
}

describe('codebuddyQuestionsOf', () => {
  it('reads both wrapper shapes identically', () => {
    const expected = [{ question: ONE.question, header: 'Priority', options: ONE.options }]
    expect(codebuddyQuestionsOf(bare([ONE]))).toEqual(expected)
    expect(codebuddyQuestionsOf(wrapped([ONE]))).toEqual(expected)
  })

  it('parses `rawInput` delivered as a JSON string', () => {
    const toolCall = {
      toolCallId: 'call_3',
      _meta: { 'codebuddy.ai/toolName': 'AskUserQuestion' },
      rawInput: JSON.stringify({ questions: [ONE] }),
    }
    expect(codebuddyQuestionsOf(toolCall)).toHaveLength(1)
  })

  it('keeps `multiSelect` only when the agent said true', () => {
    expect(codebuddyQuestionsOf(bare([{ ...ONE, multiSelect: true }]))?.[0]?.multiSelect).toBe(true)
    expect(codebuddyQuestionsOf(bare([{ ...ONE, multiSelect: false }]))?.[0]).not.toHaveProperty('multiSelect')
  })

  it('fails open on every payload it cannot render', () => {
    // Not a question tool at all.
    expect(codebuddyQuestionsOf({ toolCallId: 'c', rawInput: { command: 'ls' } })).toBeUndefined()
    expect(codebuddyQuestionsOf(undefined)).toBeUndefined()
    expect(codebuddyQuestionsOf('nope')).toBeUndefined()
    // The marker is present but the payload is unusable.
    expect(codebuddyQuestionsOf(bare([]))).toBeUndefined()
    expect(codebuddyQuestionsOf(bare(undefined))).toBeUndefined()
    expect(codebuddyQuestionsOf(bare([{ question: 'Which?' }]))).toBeUndefined()
    expect(codebuddyQuestionsOf(bare([{ question: 'Which?', options: [] }]))).toBeUndefined()
    expect(codebuddyQuestionsOf(bare([{ question: '', options: ONE.options }]))).toBeUndefined()
    expect(codebuddyQuestionsOf(bare([{ question: 'Which?', options: [{ label: '' }] }]))).toBeUndefined()
  })

  it('rejects the WHOLE form when one question is unreadable', () => {
    // Submitting a form that silently dropped a question would answer the agent
    // with an incomplete set while looking complete to the user.
    expect(codebuddyQuestionsOf(bare([ONE, { question: 'Broken?' }]))).toBeUndefined()
  })

  it('truncates with a marker instead of dropping the text', () => {
    const long = 'x'.repeat(CODEBUDDY_QUESTION_LIMITS.question + 50)
    const questions = codebuddyQuestionsOf(bare([{ question: long, options: [{ label: 'A' }] }]))
    const text = questions?.[0]?.question ?? ''
    expect(text).toHaveLength(CODEBUDDY_QUESTION_LIMITS.question)
    expect(text.endsWith('…')).toBe(true)
  })

  it('caps how many questions and options one ask may carry', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ question: `Q${String(index)}?`, options: [{ label: 'A' }] }))
    expect(codebuddyQuestionsOf(bare(many))).toHaveLength(CODEBUDDY_QUESTION_LIMITS.questions)
    const options = Array.from({ length: 25 }, (_, index) => ({ label: `L${String(index)}` }))
    expect(codebuddyQuestionsOf(bare([{ question: 'Which?', options }]))?.[0]?.options)
      .toHaveLength(CODEBUDDY_QUESTION_LIMITS.options)
  })
})

describe('codebuddyAskKindOf', () => {
  it('says `question` only when a renderable form was parsed', () => {
    expect(codebuddyAskKindOf(bare([ONE]))).toBe('question')
    expect(codebuddyAskKindOf(bare([]))).toBe('approval')
    expect(codebuddyAskKindOf({ toolCallId: 'c' })).toBe('approval')
  })
})

describe('pickCodebuddyDefault', () => {
  it('picks the agent`s own first label for one single-select question', () => {
    expect(pickCodebuddyDefault([ONE])).toEqual({ question: ONE.question, label: 'Crash on save' })
  })

  it('refuses to answer when the ask is ambiguous', () => {
    // A multi-select needs a set; the first label is not one.
    expect(pickCodebuddyDefault([{ ...ONE, multiSelect: true }])).toBeUndefined()
    // Answering question 1 of 2 would leave the agent waiting for question 2.
    expect(pickCodebuddyDefault([ONE, { ...ONE, question: 'And then?' }])).toBeUndefined()
    expect(pickCodebuddyDefault([])).toBeUndefined()
  })
})

describe('codebuddyAnswersFor', () => {
  it('keys each answer by `q_<i>` AND by the question text', () => {
    expect(codebuddyAnswersFor([ONE], [['Slow list']])).toEqual({
      q_0: 'Slow list',
      [ONE.question]: 'Slow list',
    })
  })

  it('sends an array for multi-select and a bare label otherwise', () => {
    const multi: PermissionQuestionView = { ...ONE, multiSelect: true }
    expect(codebuddyAnswersFor([multi], [['Crash on save', 'Slow list']])).toEqual({
      q_0: ['Crash on save', 'Slow list'],
      [multi.question]: ['Crash on save', 'Slow list'],
    })
  })

  it('omits an unanswered question instead of sending an empty one', () => {
    expect(codebuddyAnswersFor([ONE, { ...ONE, question: 'And then?' }], [['Slow list'], []])).toEqual({
      q_0: 'Slow list',
      [ONE.question]: 'Slow list',
    })
  })
})

describe('normalizeCodebuddyAnswers', () => {
  it('accepts either key spelling and canonicalises to both', () => {
    expect(normalizeCodebuddyAnswers([ONE], { q_0: 'Slow list' })).toEqual({
      q_0: 'Slow list',
      [ONE.question]: 'Slow list',
    })
    expect(normalizeCodebuddyAnswers([ONE], { [ONE.question]: 'Slow list' })).toEqual({
      q_0: 'Slow list',
      [ONE.question]: 'Slow list',
    })
  })

  it('accepts an array for a multi-select question only', () => {
    const multi: PermissionQuestionView = { ...ONE, multiSelect: true }
    expect(normalizeCodebuddyAnswers([multi], { q_0: ['Crash on save', 'Slow list'] })).toEqual({
      q_0: ['Crash on save', 'Slow list'],
      [multi.question]: ['Crash on save', 'Slow list'],
    })
    // Several labels on a single-select is not a smaller answer, it is a wrong one.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: ['Crash on save', 'Slow list'] })).toBeUndefined()
  })

  it('rejects a form that answers only some of the questions', () => {
    // The card refuses a partial submit, but this is the boundary that actually
    // reaches the agent: a hand-built request with one of two answered would
    // settle the ledger and leave the agent waiting on the rest.
    const two: PermissionQuestionView[] = [ONE, { ...ONE, question: 'And then?' }]
    expect(normalizeCodebuddyAnswers(two, { q_0: 'Slow list' })).toBeUndefined()
    expect(normalizeCodebuddyAnswers(two, { q_0: 'Slow list', q_1: 'Crash on save' })).toEqual({
      q_0: 'Slow list',
      [ONE.question]: 'Slow list',
      q_1: 'Crash on save',
      'And then?': 'Crash on save',
    })
  })

  it('rejects anything the agent never offered', () => {
    // This value goes straight into a private agent channel, so an UNMARKED
    // unknown label is an injection attempt, not a typo to forgive.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: 'format C:' })).toBeUndefined()
    expect(normalizeCodebuddyAnswers([ONE], { q_9: 'Slow list' })).toBeUndefined()
    expect(normalizeCodebuddyAnswers([ONE], {})).toBeUndefined()
    expect(normalizeCodebuddyAnswers([ONE], { q_0: 42 })).toBeUndefined()
    expect(normalizeCodebuddyAnswers([ONE], 'nope')).toBeUndefined()
    // The same question named twice is ambiguous, not additive.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: 'Slow list', [ONE.question]: 'Crash on save' })).toBeUndefined()
  })

  it('accepts the user`s own typed answer only when it is marked as such', () => {
    // CodeBuddy's own clients offer a free-text box per question and its agent
    // forwards answer values verbatim, so typed text must reach it — marked, so
    // it can never be confused with a label the agent offered.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: { custom: '  my own answer  ' } })).toEqual({
      q_0: 'my own answer',
      [ONE.question]: 'my own answer',
    })
    // The marker is not a licence to send anything: the text is still bounded.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: { custom: '' } })).toBeUndefined()
    expect(normalizeCodebuddyAnswers([ONE], { q_0: { custom: '   ' } })).toBeUndefined()
    expect(normalizeCodebuddyAnswers([ONE], { q_0: { custom: 'x'.repeat(CODEBUDDY_QUESTION_LIMITS.custom + 1) } })).toBeUndefined()
    // One typed answer per question; a second box would be a second answer the
    // agent never asked for.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: [{ custom: 'a' }, { custom: 'b' }] })).toBeUndefined()
    // A single-select question still has ONE answer.
    expect(normalizeCodebuddyAnswers([ONE], { q_0: ['Slow list', { custom: 'a' }] })).toBeUndefined()
  })

  it('keeps typed text beside the picked labels of a multi-select question', () => {
    const multi: PermissionQuestionView = { ...ONE, multiSelect: true }
    expect(normalizeCodebuddyAnswers([multi], { q_0: ['Slow list', { custom: 'and something else' }] })).toEqual({
      q_0: ['Slow list', 'and something else'],
      [multi.question]: ['Slow list', 'and something else'],
    })
    expect(normalizeCodebuddyAnswers([multi], { q_0: { custom: 'only mine' } })).toEqual({
      q_0: ['only mine'],
      [multi.question]: ['only mine'],
    })
    // Still ONE typed answer per question.
    expect(normalizeCodebuddyAnswers([multi], { q_0: [{ custom: 'a' }, { custom: 'b' }] })).toBeUndefined()
  })

  it('drops duplicate labels rather than sending the same choice twice', () => {
    const multi: PermissionQuestionView = { ...ONE, multiSelect: true }
    expect(normalizeCodebuddyAnswers([multi], { q_0: ['Slow list', 'Slow list'] })).toEqual({
      q_0: ['Slow list'],
      [multi.question]: ['Slow list'],
    })
  })
})

describe('parseCodebuddyAnswers (RPC boundary)', () => {
  it('accepts strings, marked custom text and arrays of either', () => {
    expect(parseCodebuddyAnswers({ q_0: 'A' })).toEqual({ q_0: 'A' })
    expect(parseCodebuddyAnswers({ q_0: ['A', 'B'] })).toEqual({ q_0: ['A', 'B'] })
    expect(parseCodebuddyAnswers({ q_0: { custom: ' mine ' } })).toEqual({ q_0: { custom: 'mine' } })
    expect(parseCodebuddyAnswers({ q_0: ['A', { custom: 'mine' }] })).toEqual({ q_0: ['A', { custom: 'mine' }] })
  })

  it('rejects a payload it cannot bound', () => {
    expect(parseCodebuddyAnswers(undefined)).toBeUndefined()
    expect(parseCodebuddyAnswers([])).toBeUndefined()
    expect(parseCodebuddyAnswers({})).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: '' })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: [] })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: 1 })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: [1] })).toBeUndefined()
    expect(parseCodebuddyAnswers({ '': 'A' })).toBeUndefined()
    expect(parseCodebuddyAnswers({ ['k'.repeat(CODEBUDDY_QUESTION_LIMITS.question + 1)]: 'A' })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: 'x'.repeat(CODEBUDDY_QUESTION_LIMITS.label + 1) })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: { custom: '' } })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: { custom: 'x'.repeat(CODEBUDDY_QUESTION_LIMITS.custom + 1) } })).toBeUndefined()
    // Anything that is not exactly `{ custom }` is a payload we do not read.
    expect(parseCodebuddyAnswers({ q_0: { custom: 'mine', extra: 1 } })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: { text: 'mine' } })).toBeUndefined()
    expect(parseCodebuddyAnswers({ q_0: [{ custom: 'mine' }, 1] })).toBeUndefined()
  })

  it('refuses prototype-polluting keys', () => {
    // Assigning to `answers['__proto__']` would mutate the object's prototype
    // instead of creating an own property, so the key would vanish from
    // `Object.keys` and the payload would sail past validation.
    expect(parseCodebuddyAnswers({ __proto__: ['evil'] })).toBeUndefined()
    expect(parseCodebuddyAnswers({ constructor: ['evil'] })).toBeUndefined()
    expect(parseCodebuddyAnswers({ prototype: ['evil'] })).toBeUndefined()
  })
})

describe('isCodeBuddyCommand', () => {
  it('matches the `--acp` flag under both preset executables', () => {
    expect(isCodeBuddyCommand({ command: 'codebuddy', args: ['--acp'] })).toBe(true)
    expect(isCodeBuddyCommand({ command: 'C:\\tools\\cbc.cmd', args: ['--acp'] })).toBe(true)
  })

  it('does not match the OTHER agents` bare `acp` subcommand', () => {
    // `agy acp` / `opencode acp` use a subcommand; copying that test here would
    // silently keep CodeBuddy on the approval pipeline forever.
    expect(isCodeBuddyCommand({ command: 'codebuddy', args: ['acp'] })).toBe(false)
    expect(isCodeBuddyCommand({ command: 'agy', args: ['acp'] })).toBe(false)
    expect(isCodeBuddyCommand({ command: 'codebuddy', args: [] })).toBe(false)
  })
})