// @vitest-environment jsdom
/**
 * The structured question card (`permission-question-card.tsx`).
 *
 * The card exists because a CodeBuddy question puts its real choices in
 * `questions` while its approval options are just Allow / Always Allow / Reject.
 * Rendering those options would offer a GRANT as the answer to a question, so
 * these cases pin both the shape and the payload that leaves.
 */

import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionDock } from '../src/client/permission-dock.tsx'
import {
  PermissionQuestionCard,
  questionAnswersOf,
  questionNeedsSubmit,
  type QuestionDrafts,
} from '../src/client/permission-question-card.tsx'
import type { AcpStore, PendingPermission, UiState } from '../src/client/store.ts'

afterEach(() => { cleanup() })

function fakeStore(respond: (...args: unknown[]) => Promise<void> = async () => undefined) {
  const acp = {
    label: (_zh: string, en: string) => en,
    respondPermission: vi.fn(respond),
  } as unknown as AcpStore
  return acp
}

const APPROVALS = [
  { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
]

function ask(over: Partial<PendingPermission> = {}): PendingPermission {
  return {
    requestId: 'req-q',
    sessionId: 's1',
    dshSessionId: 'chat-1',
    toolCall: { toolCallId: 'call_q1' },
    toolName: 'AskUserQuestion',
    reason: 'Which bug should I fix first?',
    options: APPROVALS,
    timeoutMode: 'wait',
    askKind: 'question',
    questions: [{
      question: 'Which bug should I fix first?',
      header: 'Priority',
      options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
    }],
    ...over,
  }
}

describe('PermissionQuestionCard', () => {
  it('renders the real choices instead of the approval options', () => {
    const acp = fakeStore()
    const { container } = render(createElement(PermissionQuestionCard, { acp, permission: ask(), now: Date.now() }))
    // The question is in the BODY; the head carries only a glanceable label, so
    // the same sentence is never printed twice inside one card.
    expect(container.querySelector('.ntr-question-title')?.textContent).toContain('Which bug should I fix first?')
    expect(screen.getByText('Priority')).toBeTruthy()
    expect(screen.getByText('List loads in 4s')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Crash on save/ })).toBeTruthy()
    // The approval vocabulary must not be on screen at all.
    expect(screen.queryByText('Always Allow')).toBeNull()
    expect(screen.queryByText('Allow')).toBeNull()
    expect(screen.queryByText('Reject')).toBeNull()
    expect(container.querySelector('.ntr-permission-card.is-question')).toBeTruthy()
  })

  it('answers a lone single-select question on click, like an approval card', async () => {
    const acp = fakeStore()
    render(createElement(PermissionQuestionCard, { acp, permission: ask(), now: Date.now() }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Slow list/ })) })
    expect(acp.respondPermission).toHaveBeenCalledWith('req-q', undefined, { q_0: 'Slow list' })
  })

  it('makes several questions collect a draft and submit explicitly', async () => {
    const acp = fakeStore()
    const permission = ask({
      questions: [
        { question: 'First?', options: [{ label: 'A' }, { label: 'B' }] },
        { question: 'Second?', options: [{ label: 'C' }, { label: 'D' }] },
      ],
    })
    render(createElement(PermissionQuestionCard, { acp, permission, now: Date.now() }))
    const submit = screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'B' })) })
    // A click answers nothing while a question is still open.
    expect(acp.respondPermission).not.toHaveBeenCalled()
    expect(submit.disabled).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'C' })) })
    expect(submit.disabled).toBe(false)
    await act(async () => { fireEvent.click(submit) })
    expect(acp.respondPermission).toHaveBeenCalledWith('req-q', undefined, { q_0: 'B', q_1: 'C' })
  })

  it('toggles a multi-select and sends the labels as an array', async () => {
    const acp = fakeStore()
    const permission = ask({
      questions: [{
        question: 'Which ones?',
        multiSelect: true,
        options: [{ label: 'Crash on save' }, { label: 'Slow list' }],
      }],
    })
    render(createElement(PermissionQuestionCard, { acp, permission, now: Date.now() }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Crash on save/ })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Slow list/ })) })
    // Still nothing sent: a set is not decided by one click.
    expect(acp.respondPermission).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })) })
    expect(acp.respondPermission).toHaveBeenCalledWith('req-q', undefined, { q_0: ['Crash on save', 'Slow list'] })
  })

  it('pins a failed delivery on the card instead of losing the answer silently', async () => {
    const acp = fakeStore(async () => { throw new Error('acp: the agent did not accept the answer') })
    render(createElement(PermissionQuestionCard, { acp, permission: ask(), now: Date.now() }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Slow list/ })) })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('did not accept the answer') })
  })

  it('pages a multi-question ask, one question per page', async () => {
    const acp = fakeStore()
    const permission = ask({
      questions: [
        { question: 'First?', options: [{ label: 'A' }, { label: 'B' }] },
        { question: 'Second?', options: [{ label: 'C' }, { label: 'D' }] },
        { question: 'Third?', options: [{ label: 'E' }] },
      ],
    })
    render(createElement(PermissionQuestionCard, { acp, permission, now: Date.now() }))
    // Three questions used to fill the whole dock; one page is one decision.
    expect(screen.getByText('Question 1 of 3')).toBeTruthy()
    expect(screen.getByText('First?')).toBeTruthy()
    expect(screen.queryByText('Second?')).toBeNull()
    expect(screen.queryByText('Third?')).toBeNull()
    // Paging is explicit both ways, and a decided single-select page moves on.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    expect(screen.getByText('Question 2 of 3')).toBeTruthy()
    expect(screen.queryByText('First?')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Previous' })) })
    expect(screen.getByText('Question 1 of 3')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'B' })) })
    expect(screen.getByText('Question 2 of 3')).toBeTruthy()
    expect(acp.respondPermission).not.toHaveBeenCalled()
  })

  it('sends the user`s own typed answer, and never on a click', async () => {
    const acp = fakeStore()
    render(createElement(PermissionQuestionCard, { acp, permission: ask(), now: Date.now() }))
    const input = screen.getByPlaceholderText('Type your own answer…') as HTMLInputElement
    // Nothing is sent while typing: a half-typed answer must not reach the agent.
    await act(async () => { fireEvent.change(input, { target: { value: 'neither — fix the crash first' } }) })
    expect(acp.respondPermission).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })) })
    expect(acp.respondPermission).toHaveBeenCalledWith('req-q', undefined, { q_0: { custom: 'neither — fix the crash first' } })
  })

  it('drops typed text when a label is picked for a single-select question', async () => {
    const acp = fakeStore()
    render(createElement(PermissionQuestionCard, { acp, permission: ask(), now: Date.now() }))
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Type your own answer…'), { target: { value: 'mine' } })
    })
    // One question, one answer: picking a label replaces the typed text, and a
    // lone single-select question answers on click again.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Slow list/ })) })
    expect(acp.respondPermission).toHaveBeenCalledWith('req-q', undefined, { q_0: 'Slow list' })
  })

  it('cancels with no answers at all', async () => {
    const acp = fakeStore()
    render(createElement(PermissionQuestionCard, { acp, permission: ask(), now: Date.now() }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(acp.respondPermission).toHaveBeenCalledWith('req-q')
  })

  it('folds to its head row on request and comes back with page and drafts intact', async () => {
    const acp = fakeStore()
    const permission = ask({
      deadlineAt: Date.now() + 60_000,
      questions: [
        { question: 'First?', options: [{ label: 'A' }, { label: 'B' }] },
        { question: 'Second?', options: [{ label: 'C' }, { label: 'D' }] },
      ],
    })
    const { container } = render(createElement(PermissionQuestionCard, { acp, permission, now: Date.now() }))
    // A tall question card covers the transcript; the same quiet gesture agy's
    // form card offers must fold it to one line.
    const body = (): HTMLElement => document.querySelector('.ntr-question-body') as HTMLElement
    const toggle = screen.getByRole('button', { name: 'Collapse' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-controls')).toBe(body().id)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'B' })) })
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Type your own answer…'), { target: { value: 'my own' } })
    })
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    await act(async () => { fireEvent.click(toggle) })
    // Hidden, never unmounted: folding submits nothing and throws nothing away.
    expect(body().hidden).toBe(true)
    expect(acp.respondPermission).not.toHaveBeenCalled()
    // The countdown sits in the head, outside the folded body: the fact the user
    // would lose by staying collapsed must stay visible.
    const deadline = container.querySelector('.ntr-permission-deadline')
    expect(deadline).toBeTruthy()
    expect(deadline?.closest('.ntr-question-body')).toBeNull()
    const expand = screen.getByRole('button', { name: 'Expand' })
    expect(expand.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { fireEvent.click(expand) })
    expect(body().hidden).toBe(false)
    expect(screen.getByRole('button', { name: 'Collapse' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    expect((screen.getByPlaceholderText('Type your own answer…') as HTMLInputElement).value).toBe('my own')
    // The pick on page one survived too, not just the typed draft.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Previous' })) })
    expect(screen.getByRole('button', { name: 'B' }).className).toContain('is-picked')
  })
})

describe('PermissionDock routes a structured question to the form card', () => {
  it('uses the form card when `questions` is present and the option card otherwise', () => {
    const snapshot = { permissions: [ask()] } as unknown as UiState
    const acp = {
      // ONE stable snapshot: `useUi` re-renders on identity change, so a fresh
      // object per read would loop.
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      label: (_zh: string, en: string) => en,
      respondPermission: vi.fn(async () => undefined),
    } as unknown as AcpStore
    const { container } = render(createElement(PermissionDock, { acp, sessionId: 'chat-1' }))
    expect(container.querySelector('.ntr-question-options')).toBeTruthy()
    expect(screen.queryByText('Always Allow')).toBeNull()
    // The fold gesture belongs to the structured question card, not the dock.
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy()
  })
})

describe('questionNeedsSubmit / questionAnswersOf', () => {
  it('needs an explicit submit only when the ask decides more than one thing', () => {
    expect(questionNeedsSubmit(undefined)).toBe(false)
    expect(questionNeedsSubmit([{ question: 'One?', options: [{ label: 'A' }] }])).toBe(false)
    expect(questionNeedsSubmit([{ question: 'One?', multiSelect: true, options: [{ label: 'A' }] }])).toBe(true)
    expect(questionNeedsSubmit([
      { question: 'One?', options: [{ label: 'A' }] },
      { question: 'Two?', options: [{ label: 'B' }] },
    ])).toBe(true)
  })

  it('keys answers by index and omits unanswered questions', () => {
    const questions = [
      { question: 'One?', options: [{ label: 'A' }, { label: 'B' }] },
      { question: 'Two?', multiSelect: true, options: [{ label: 'C' }, { label: 'D' }] },
    ]
    const drafts: QuestionDrafts = {
      0: { labels: ['B'], custom: '' },
      1: { labels: ['C', 'D'], custom: '' },
    }
    expect(questionAnswersOf(questions, drafts)).toEqual({ q_0: 'B', q_1: ['C', 'D'] })
    expect(questionAnswersOf(questions, { 0: { labels: ['B'], custom: '' } })).toEqual({ q_0: 'B' })
  })

  it('marks typed text as the user`s own answer and keeps it beside multi-select labels', () => {
    const questions = [
      { question: 'One?', options: [{ label: 'A' }] },
      { question: 'Two?', multiSelect: true, options: [{ label: 'C' }] },
    ]
    expect(questionAnswersOf(questions, { 0: { labels: [], custom: '  mine  ' } })).toEqual({ q_0: { custom: 'mine' } })
    expect(questionAnswersOf(questions, { 1: { labels: ['C'], custom: 'mine' } })).toEqual({ q_1: ['C', { custom: 'mine' }] })
    // Typed text alone answers nothing when it is only whitespace.
    expect(questionAnswersOf(questions, { 0: { labels: [], custom: '   ' } })).toEqual({})
  })
})