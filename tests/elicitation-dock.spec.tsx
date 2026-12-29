// @vitest-environment jsdom
/**
 * Composer elicitation dock DOM tests: renders pending form questions only for
 * the matching DSH conversation, validates required fields inline, and submits
 * accept / decline / cancel responses through `AcpStore.respondElicitation`.
 */

import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ElicitationAskCard, ElicitationDock } from '../src/client/elicitation-dock.tsx'
import type { AcpStore, PendingElicitation, UiState } from '../src/client/store.ts'

afterEach(cleanup)

function fakeStore(elicitations: PendingElicitation[]): {
  acp: AcpStore
  respond: ReturnType<typeof vi.fn>
} {
  const respond = vi.fn(async () => undefined)
  const snapshot = { elicitations } as unknown as UiState
  const acp = {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    label: (_zh: string, en: string) => en,
    respondElicitation: respond,
  } as unknown as AcpStore
  return { acp, respond }
}

describe('ElicitationDock', () => {
  it('renders nothing when no elicitation matches the session', () => {
    const { acp } = fakeStore([
      { requestId: 'r1', sessionId: 's1', dshSessionId: 'other-chat', message: 'Q', fields: [] },
    ])
    const { container } = render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(container.firstChild).toBeNull()
  })

  it('pages through fields, validates each step, and preserves every answer', () => {
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-42',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'Confirm deployment options',
        fields: [
          {
            name: 'strategy',
            kind: 'single-select',
            title: 'Deploy Strategy',
            required: true,
            options: [
              { value: 'blue', label: 'Blue/Green', description: 'Zero downtime' },
              { value: 'rolling', label: 'Rolling' },
            ],
          },
          {
            name: 'checks',
            kind: 'multi-select',
            title: 'Checks',
            required: false,
            options: [
              { value: 'lint', label: 'Lint' },
              { value: 'test', label: 'Unit Tests' },
            ],
          },
          {
            name: 'notify',
            kind: 'boolean',
            title: 'Send Notification',
            required: false,
          },
          {
            name: 'tag',
            kind: 'string',
            title: 'Release Tag',
            required: false,
          },
        ],
      },
    ])

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Confirm deployment options')).toBeTruthy()
    expect(screen.getByText('Question 1 of 4')).toBeTruthy()
    expect(screen.queryByText('Release Tag')).toBeNull()

    // Each page validates its own required answer before advancing.
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(respond).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('radio', { name: /Blue\/Green/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lint' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Unit Tests' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByLabelText('Send Notification'))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.change(screen.getByLabelText('Release Tag'), { target: { value: 'v1.2.3' } })

    // Going back keeps earlier answers without resubmitting partial content.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByLabelText('Send Notification')).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByLabelText('Release Tag')).toHaveProperty('value', 'v1.2.3')
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-42', {
      action: 'accept',
      content: {
        strategy: 'blue',
        checks: ['lint', 'test'],
        notify: true,
        tag: 'v1.2.3',
      },
    })
  })

  it('keeps decline and cancel available on an intermediate page', async () => {
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-paged',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'Two questions',
        fields: [
          { name: 'first', kind: 'string', title: 'First', required: false },
          { name: 'second', kind: 'string', title: 'Second', required: false },
        ],
      },
    ])
    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Decline' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(respond).toHaveBeenNthCalledWith(1, 'req-paged', { action: 'decline' })
    expect(respond).toHaveBeenNthCalledWith(2, 'req-paged', { action: 'cancel' })
  })

  it('keeps two cards on independent pages and submits them separately', () => {
    const twoFields = (prefix: string) => [
      { name: `${prefix}-first`, kind: 'string' as const, title: `${prefix} first`, required: false },
      { name: `${prefix}-second`, kind: 'string' as const, title: `${prefix} second`, required: false },
    ]
    const { acp, respond } = fakeStore([
      { requestId: 'req-a', sessionId: 's1', dshSessionId: 'chat-1', message: 'Card A', fields: twoFields('a') },
      { requestId: 'req-b', sessionId: 's1', dshSessionId: 'chat-1', message: 'Card B', fields: twoFields('b') },
    ])
    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    fireEvent.change(screen.getByLabelText('a first'), { target: { value: 'answer a1' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!)
    fireEvent.change(screen.getByLabelText('a second'), { target: { value: 'answer a2' } })
    expect(screen.getByText('Question 1 of 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-a', { action: 'accept', content: { 'a-first': 'answer a1', 'a-second': 'answer a2' } })
    expect(screen.getByText('a second')).toBeTruthy()
    expect(screen.getByLabelText('b first')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Submit' })[1]!)
    expect(respond).toHaveBeenLastCalledWith('req-b', { action: 'accept', content: {} })
  })

  it('disables a card while submitting and preserves its page after failure', async () => {
    let settle!: (answer: unknown) => void
    let attempts = 0
    const respond = vi.fn(() => new Promise((_resolve, reject) => {
      attempts += 1
      settle = attempts === 1 ? () => { reject(new Error('network down')) } : () => { _resolve(undefined) }
    }))
    const request: PendingElicitation = {
      requestId: 'req-retry', sessionId: 's1', dshSessionId: 'chat-1', message: 'Retry',
      fields: [
        { name: 'first', kind: 'string', title: 'First', required: false },
        { name: 'second', kind: 'string', title: 'Second', required: false },
      ],
    }
    const snapshot = { elicitations: [request] } as unknown as UiState
    const acp = {
      getSnapshot: () => snapshot, subscribe: () => () => undefined,
      label: (_zh: string, en: string) => en, respondElicitation: respond,
    } as unknown as AcpStore
    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    fireEvent.change(screen.getByLabelText('First'), { target: { value: 'kept' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(screen.getByRole('button', { name: 'Submit' })).toHaveProperty('disabled', true)
    await act(async () => { settle(undefined) })
    expect(respond).toHaveBeenCalledTimes(1)
    expect(screen.getByText('network down')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByLabelText('First')).toHaveProperty('value', 'kept')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })) })
    expect(respond).toHaveBeenCalledTimes(2)
  })

  it('surfaces fields and options omitted at the schema caps', () => {
    const { acp } = fakeStore([
      {
        requestId: 'req-cap',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'Too much schema',
        fields: [],
        omittedFields: 3,
        omittedOptions: 5,
      },
    ])
    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Content over the cap was omitted: 3 field(s), 5 option(s)')).toBeTruthy()
  })

  it('renders deadline countdown and sends both decline and cancel actions', async () => {
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-7',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'Optional input',
        fields: [],
        deadlineAt: Date.now() + 65_000,
      },
    ])
    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText(/left/)).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(respond).toHaveBeenNthCalledWith(1, 'req-7', { action: 'decline' })
    expect(respond).toHaveBeenNthCalledWith(2, 'req-7', { action: 'cancel' })
  })

  it('keeps an OpenCode question and its <question>_custom box on one page', () => {
    // The exact schema OpenCode sends (`packages/cli/src/acp/elicitation.ts`):
    // the choice field, then `<key>_custom` titled "<question> (other)" with
    // "Type your own answer" as its description. The key is NOT `_other`.
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-oc-1',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'The agent has a question.',
        fields: [
          {
            name: 'q1',
            kind: 'single-select',
            title: '计数语义',
            required: false,
            options: [
              { value: 'a', label: '按字符' },
              { value: 'b', label: '按 token' },
            ],
          },
          {
            name: 'q1_custom',
            kind: 'string',
            title: '计数语义 (other)',
            description: 'Type your own answer',
            required: false,
          },
        ],
      },
    ])

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    // One logical question: no pager, no Next, the custom box rides along.
    expect(screen.queryByText(/问题 2 \/ 2|Question 2 of 2/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
    expect(screen.getByRole('radio', { name: '按字符' })).toBeTruthy()
    // Titles that only point back at the question are replaced by the card's
    // own label; the agent's "Type your own answer" echo is not repeated.
    expect(screen.getByLabelText(/Other/)).toBeTruthy()
    expect(screen.queryByText('计数语义 (other)')).toBeNull()
    expect(screen.queryByText('Type your own answer')).toBeNull()
    fireEvent.change(screen.getByLabelText(/Other/), { target: { value: '按行数' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-oc-1', { action: 'accept', content: { q1_custom: '按行数' } })
  })

  it('pages two OpenCode questions into 2 steps instead of 4', () => {
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-oc-2',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'The agent has questions.',
        fields: [
          {
            name: 'q1', kind: 'single-select', title: 'First question', required: false,
            options: [{ value: '1', label: 'First A' }],
          },
          { name: 'q1_custom', kind: 'string', title: 'First question (other)', required: false },
          {
            name: 'q2', kind: 'multi-select', title: 'Second question', required: false,
            options: [{ value: '2', label: 'Second B' }],
          },
          { name: 'q2_custom', kind: 'string', title: 'Second question (other)', required: false },
        ],
      },
    ])

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Question 1 of 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'First A' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Second B' }))
    fireEvent.change(screen.getByLabelText(/Other/), { target: { value: 'custom 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-oc-2', {
      action: 'accept',
      content: { q1: '1', q2: ['2'], q2_custom: 'custom 2' },
    })
  })

  it('keeps a select question and its trailing *_other custom field on one unpaged card', () => {
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-agy-1',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'The agent has a question.',
        fields: [
          {
            name: 'q1',
            kind: 'single-select',
            title: 'Which option?',
            required: false,
            options: [
              { value: '1', label: 'Option A' },
              { value: '2', label: 'Option B' },
            ],
          },
          {
            name: 'q1_other',
            kind: 'string',
            title: 'Other',
            description: 'Optional free-form answer to: Which option?',
            required: false,
          },
        ],
      },
    ])

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.queryByText(/Question 1 of/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
    expect(screen.getByRole('radio', { name: 'Option A' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Other/), { target: { value: 'custom reply' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-agy-1', { action: 'accept', content: { q1_other: 'custom reply' } })
  })

  it('pages two choice+other questions into 2 logical steps instead of 4', () => {
    const { acp, respond } = fakeStore([
      {
        requestId: 'req-agy-2',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        message: 'The agent has questions.',
        fields: [
          {
            name: 'q1',
            kind: 'single-select',
            title: 'First question',
            required: false,
            options: [{ value: '1', label: 'First A' }],
          },
          { name: 'q1_other', kind: 'string', title: 'Other', required: false },
          {
            name: 'q2',
            kind: 'single-select',
            title: 'Second question',
            required: false,
            options: [{ value: '1', label: 'Second A' }],
          },
          { name: 'q2_other', kind: 'string', title: 'Other', required: false },
        ],
      },
    ])

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Question 1 of 2')).toBeTruthy()
    expect(screen.getByLabelText('Other')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'First A' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Other'), { target: { value: 'custom 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-agy-2', {
      action: 'accept',
      content: { q1: '1', q2_other: 'custom 2' },
    })
  })

  it('localizes boilerplate agent header, suppresses redundant *_other echo, and turns (Recommended) into a badge', () => {
    const respond = vi.fn(async () => undefined)
    const snapshot = {
      elicitations: [
        {
          requestId: 'req-zh',
          sessionId: 's1',
          dshSessionId: 'chat-1',
          message: 'The agent has 3 questions.',
          fields: [
            {
              name: 'q1',
              kind: 'single-select',
              title: '是否同步更新参数说明？',
              required: false,
              options: [
                { value: '1', label: '(Recommended) 同步改写工具描述' },
                { value: '2', label: '只改后端默认解析' },
              ],
            },
            {
              name: 'q1_other',
              kind: 'string',
              title: 'Other',
              description: 'Optional free-form answer to: 是否同步更新参数说明？',
              required: false,
            },
            {
              name: 'q2',
              kind: 'string',
              title: 'Second',
              required: false,
            },
          ],
        },
      ],
    } as unknown as UiState
    const acp = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      label: (zh: string) => zh,
      respondElicitation: respond,
    } as unknown as AcpStore

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('智能体提问')).toBeTruthy()
    expect(screen.queryByText('The agent has 3 questions.')).toBeNull()
    expect(screen.getByText('问题 1 / 2')).toBeTruthy()
    expect(screen.getByText('同步改写工具描述')).toBeTruthy()
    expect(screen.getByText('推荐')).toBeTruthy()
    expect(screen.getByLabelText('其他补充（可选）')).toBeTruthy()
    expect(screen.queryByText(/Optional free-form answer to:/)).toBeNull()
  })

  it('preserves title, message, and description when distinct, handles trailing (Recommended), and keeps custom *_other copy', () => {
    const { acp } = fakeStore([
      {
        requestId: 'req-edge',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        title: '   ',
        message: 'The agent has 2 questions.',
        description: 'Review both items carefully.',
        fields: [
          {
            name: 'targets',
            kind: 'multi-select',
            title: 'Targets',
            required: false,
            options: [
              { value: 'a', label: 'Alpha (Recommended)' },
              { value: 'b', label: '(Recommended)   ' },
            ],
          },
          {
            name: 'targets_other',
            kind: 'string',
            title: 'Extra Target',
            description: 'Comma-separated hostnames.',
            required: false,
          },
        ],
      },
    ])

    render(createElement(ElicitationAskCard, { acp, elicitation: acp.getSnapshot().elicitations[0]! }))
    expect(screen.getByText('Agent questions')).toBeTruthy()
    expect(screen.getByText('Review both items carefully.')).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Alpha Recommended' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: '(Recommended)' })).toBeTruthy()
    expect(screen.getByText('Extra Target')).toBeTruthy()
    expect(screen.getByLabelText(/^Extra Target/)).toBeTruthy()
    expect(screen.getByText('Comma-separated hostnames.')).toBeTruthy()
    // The settings-panel mirror passes no `onCollapse`: collapsing there would
    // hide nothing that covers a transcript, so the control must be absent.
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull()
  })

  it('renders both non-boilerplate message and description when title is set', () => {
    const { acp } = fakeStore([
      {
        requestId: 'req-both',
        sessionId: 's1',
        dshSessionId: 'chat-1',
        title: 'Deploy Approval',
        message: 'Check rollout window',
        description: 'Applies to production cluster.',
        fields: [],
      },
    ])

    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Deploy Approval')).toBeTruthy()
    expect(screen.getByText('Check rollout window')).toBeTruthy()
    expect(screen.getByText('Applies to production cluster.')).toBeTruthy()
  })

  it('collapses into one row, keeps drafts, and stays collapsed when a new ask arrives', () => {
    const twoFields = (prefix: string) => [
      { name: `${prefix}-first`, kind: 'string' as const, title: `${prefix} first`, required: false },
      { name: `${prefix}-second`, kind: 'string' as const, title: `${prefix} second`, required: false },
    ]
    const first: PendingElicitation = {
      requestId: 'req-collapse', sessionId: 's1', dshSessionId: 'chat-1', message: 'Card one', fields: twoFields('a'),
      deadlineAt: Date.now() + 90_000,
    }
    const second: PendingElicitation = {
      requestId: 'req-later', sessionId: 's1', dshSessionId: 'chat-1', message: 'Card two', fields: twoFields('b'),
      deadlineAt: Date.now() + 30_000,
    }
    const snapshot = { elicitations: [first] } as unknown as UiState
    const acp = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      label: (_zh: string, en: string) => en,
      respondElicitation: vi.fn(async () => undefined),
    } as unknown as AcpStore

    const { rerender } = render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    // The gesture rides in the card's own head row — the dock spends no row of
    // its own on it.
    const collapse = screen.getByRole('button', { name: 'Collapse' })
    expect(collapse.closest('.ntr-elicit-head-meta')).not.toBeNull()
    expect(document.querySelector('.ntr-elicit-dock-bar')).toBeNull()
    fireEvent.change(screen.getByLabelText('a first'), { target: { value: 'draft kept' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))

    // One row remains: count + a countdown + the expand gesture. Scoped to the
    // row, because the hidden cards still carry their own badges. The cards are
    // hidden, not unmounted, so paging and drafts survive.
    const row = (): HTMLElement => document.querySelector('.ntr-elicit-collapsed') as HTMLElement
    expect(within(row()).getByText('1 pending question(s) collapsed')).toBeTruthy()
    expect(within(row()).getByText(/^1m (29|30)s left$/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull()
    const cards = screen.getByLabelText('a second').closest('.ntr-elicit-cards')
    expect(cards).not.toBeNull()
    expect(cards?.hasAttribute('hidden')).toBe(true)

    // A newly arrived ask must not pop the dock back open over the transcript,
    // and the row must count down the ask that expires FIRST (30s, not 90s).
    ;(snapshot as { elicitations: PendingElicitation[] }).elicitations = [first, second]
    rerender(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(within(row()).getByText('2 pending question(s) collapsed')).toBeTruthy()
    expect(within(row()).getByText(/^(29|30)s left$/)).toBeTruthy()
    expect(within(row()).queryByText(/^1m/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    // Paging position and the typed draft both survived the round trip.
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByLabelText('a first')).toHaveProperty('value', 'draft kept')
    expect(screen.getByText('Card two')).toBeTruthy()
  })

  it('keeps form drafts and page position per conversation across session switches', () => {
    const makeAsk = (requestId: string, dshSessionId: string, tag: string): PendingElicitation => ({
      requestId,
      sessionId: `acp-${dshSessionId}`,
      dshSessionId,
      message: `Choose for ${tag}`,
      fields: [
        {
          name: 'color',
          kind: 'single-select',
          title: `${tag} Color`,
          required: true,
          options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }],
          defaultValue: 'blue',
        },
        { name: 'note', kind: 'string', title: `${tag} Note`, required: true },
      ],
    })
    const a1 = makeAsk('req-e-1', 'chat-1', 'One')
    const b1 = makeAsk('req-e-2', 'chat-2', 'Two')
    let snapshot = { elicitations: [a1, b1] } as unknown as UiState
    const listeners = new Set<() => void>()
    const respond = vi.fn(async () => undefined)
    const acp = {
      getSnapshot: () => snapshot as { elicitations: PendingElicitation[] },
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      label: (_zh: string, en: string) => en,
      respondElicitation: respond,
    } as unknown as AcpStore
    const notify = (): void => { for (const fn of [...listeners]) fn() }

    const view = render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Red' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.change(screen.getByLabelText(/^One Note/), { target: { value: 'keep my draft' } })

    // Switch to chat 2: fresh page and schema defaults (blue), NOT chat 1's red/text.
    view.rerender(createElement(ElicitationDock, { acp, sessionId: 'chat-2' }))
    expect(screen.getByText('Question 1 of 2')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Blue' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.change(screen.getByLabelText(/^Two Note/), { target: { value: 'second draft' } })

    // Host session slots unmount/remount on a chat switch: simulate full remount back to chat 1.
    view.unmount()
    const back = render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    expect((screen.getByLabelText(/^One Note/) as HTMLInputElement).value).toBe('keep my draft')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('radio', { name: 'Red' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(respond).toHaveBeenCalledWith('req-e-1', {
      action: 'accept',
      content: { color: 'red', note: 'keep my draft' },
    })

    // Chat 2's own answers survived in its own cache entry.
    back.rerender(createElement(ElicitationDock, { acp, sessionId: 'chat-2' }))
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    expect((screen.getByLabelText(/^Two Note/) as HTMLInputElement).value).toBe('second draft')

    // Once chat 1's ask resolves (removed from ui.elicitations) and its card
    // unmounts, re-opening the same request id must start from schema defaults.
    act(() => {
      snapshot = { ...snapshot, elicitations: snapshot.elicitations.filter(item => item.requestId !== 'req-e-1') } as unknown as UiState
      notify()
    })
    back.rerender(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(back.container.firstChild).toBeNull()
    back.unmount()
    snapshot = { ...snapshot, elicitations: [...snapshot.elicitations, a1] } as unknown as UiState
    render(createElement(ElicitationDock, { acp, sessionId: 'chat-1' }))
    expect(screen.getByText('Question 1 of 2')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Blue' }).getAttribute('aria-checked')).toBe('true')
  })
})
