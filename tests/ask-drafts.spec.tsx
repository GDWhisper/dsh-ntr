// @vitest-environment jsdom
/**
 * Ask-form cache (`src/client/ask-drafts.ts`) against the REAL `AcpStore`: the
 * draft survives a chat switch (the ask is still pending), is shared by every
 * surface rendering the same request, and is dropped when the ask leaves the
 * pending lists (resolved / synced / session closed or released).
 */

import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PermissionQuestionCard } from '../src/client/permission-question-card.tsx'
import { PermissionMirrorCard } from '../src/client/panel/permission-mirror.tsx'
import { PermissionDock } from '../src/client/permission-dock.tsx'
import { ElicitationAskCard } from '../src/client/elicitation-dock.tsx'
import { makeStore } from './store/harness.ts'
import { permission } from './panel/harness.ts'
import type { PendingElicitation } from '../src/client/store.ts'

afterEach(cleanup)

function questionAsk(requestId: string, dshSessionId: string, tag: string) {
  return permission({
    requestId,
    dshSessionId,
    askKind: 'question',
    toolName: 'AskUserQuestion',
    reason: `${tag} first?`,
    questions: [
      { question: `${tag} first?`, options: [{ label: `${tag}-A` }, { label: `${tag}-B` }] },
      { question: `${tag} second?`, options: [{ label: `${tag}-C` }, { label: `${tag}-D` }] },
    ],
  })
}

describe('ask-form cache with a real AcpStore', () => {
  it('retains a structured question draft across unmount/remount while pending, and drops it on resolved', async () => {
    const { store, apply } = makeStore()
    await apply(questionAsk('ask-q1', 'chat-1', 'One'))
    await apply(questionAsk('ask-q2', 'chat-2', 'Two'))

    // Mount only the chat-1 ask, page to its second question and type an answer.
    const first = render(createElement(PermissionQuestionCard, {
      acp: store,
      permission: store.getSnapshot().permissions.find(p => p.requestId === 'ask-q1')!,
      now: Date.now(),
    }))
    expect(screen.getByText('第 1 / 2 题')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'One-A' })) })
    expect(screen.getByText('第 2 / 2 题')).toBeTruthy()
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('可在此输入自定义回答…'), { target: { value: 'remember me' } })
    })
    first.unmount()

    // While the ask is STILL pending (user only switched chats), the draft is kept.
    await apply({ type: 'permission/synced', requestIds: ['ask-q1', 'ask-q2'] })
    render(createElement(PermissionQuestionCard, {
      acp: store,
      permission: store.getSnapshot().permissions.find(p => p.requestId === 'ask-q1')!,
      now: Date.now(),
    }))
    expect(screen.getByText('第 2 / 2 题')).toBeTruthy()
    expect((screen.getByPlaceholderText('可在此输入自定义回答…') as HTMLInputElement).value).toBe('remember me')

    // Once it is resolved the entry is dropped; a later card for the same id starts clean.
    cleanup()
    await apply({ type: 'permission/resolved', requestId: 'ask-q1' })
    expect(store.getSnapshot().permissions.map(p => p.requestId)).toEqual(['ask-q2'])
    await apply(questionAsk('ask-q1', 'chat-1', 'One'))
    render(createElement(PermissionQuestionCard, {
      acp: store,
      permission: store.getSnapshot().permissions.find(p => p.requestId === 'ask-q1')!,
      now: Date.now(),
    }))
    expect(screen.getByText('第 1 / 2 题')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'One-A' }).className).not.toContain('is-picked')
  })

  it('retains elicitation drafts across unmount/remount and drops them on session release', async () => {
    const { store, apply } = makeStore()
    const fields = [
      { name: 'target', kind: 'single-select' as const, title: 'Target', required: true, options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] },
      { name: 'note', kind: 'string' as const, title: 'Note', required: true },
    ]
    await apply({
      type: 'elicitation/request', requestId: 'el-1', sessionId: 'acp-1', dshSessionId: 'chat-1',
      message: 'Pick', fields,
    })
    await apply({
      type: 'elicitation/request', requestId: 'el-2', sessionId: 'acp-2', dshSessionId: 'chat-2',
      message: 'Pick other', fields,
    })

    const cardFor = (requestId: string): PendingElicitation =>
      store.getSnapshot().elicitations.find(item => item.requestId === requestId)!
    const view = render(createElement(ElicitationAskCard, { acp: store, elicitation: cardFor('el-1') }))
    fireEvent.click(screen.getByRole('radio', { name: 'Beta' }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: 'carry over' } })

    // Simulate the host remounting the dock on a chat switch.
    view.unmount()
    await act(async () => {
      await apply({
        type: 'session/released', sessionId: 'acp-2',
        session: { sessionId: 'acp-2', acpSessionId: 'acp-2', agentId: 'mock', cwd: '/work', running: false, lifecycle: 'released' },
        reason: 'idle', cause: 'idle',
      })
    })
    render(createElement(ElicitationAskCard, { acp: store, elicitation: cardFor('el-1') }))
    expect(screen.getByText('问题 2 / 2')).toBeTruthy()
    expect((screen.getByLabelText(/^Note/) as HTMLInputElement).value).toBe('carry over')

    // Releasing chat-1's agent drops the ask, and with it the cached form.
    cleanup()
    await act(async () => {
      await apply({
        type: 'session/released', sessionId: 'acp-1',
        session: { sessionId: 'acp-1', acpSessionId: 'acp-1', agentId: 'mock', cwd: '/work', running: false, lifecycle: 'released' },
        reason: 'idle', cause: 'idle',
      })
    })
    await apply({
      type: 'elicitation/request', requestId: 'el-1', sessionId: 'acp-1', dshSessionId: 'chat-1',
      message: 'Pick', fields,
    })
    render(createElement(ElicitationAskCard, { acp: store, elicitation: cardFor('el-1') }))
    expect(screen.getByText('问题 1 / 2')).toBeTruthy()
    // Clean slate: no stale page, no stale pick, no stale text.
    expect(screen.getByRole('radio', { name: 'Alpha' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('radio', { name: 'Beta' }).getAttribute('aria-checked')).toBe('false')
  })

  it('keeps hidden assistant-session asks alive across drawer close/reopen and drops them once the snapshot drops them', async () => {
    const { store, apply } = makeStore()
    const askFrame = questionAsk('asst-q1', undefined as unknown as string, 'Asst')
    // Hidden assistant asks carry no DSH chat identity and never enter ui.permissions.
    delete (askFrame as { dshSessionId?: string }).dshSessionId
    // Seed the assistant slice's snapshot on the store state (mirrors `assistant/snapshot`).
    const seed = (): void => {
      ;(store.getSnapshot() as unknown as { assistant: { assistantPermissions: unknown[] } }).assistant = {
        assistantPermissions: [askFrame],
      }
    }
    seed()
    const permissionFor = () => ({
      requestId: 'asst-q1',
      sessionId: 'asst-session',
      toolCall: { toolCallId: 't1' },
      toolName: 'AskUserQuestion',
      options: [],
      timeoutMode: 'wait' as const,
      askKind: 'question' as const,
      questions: askFrame.questions,
    })

    const drawer1 = render(createElement(PermissionQuestionCard, { acp: store, permission: permissionFor(), now: Date.now() }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Asst-B' })) })
    expect(screen.getByText('第 2 / 2 题')).toBeTruthy()
    // User closes the assistant drawer: card unmounts, ask is still in snapshot.assistantPermissions.
    drawer1.unmount()
    expect(store.getSnapshot().permissions).toEqual([])

    // Reopen: page and pick survive because the snapshot still lists the ask.
    render(createElement(PermissionQuestionCard, { acp: store, permission: permissionFor(), now: Date.now() }))
    expect(screen.getByText('第 2 / 2 题')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '上一题' })) })
    expect(screen.getByRole('button', { name: 'Asst-B' }).className).toContain('is-picked')
    cleanup()

    // Snapshot refresh reports the ask is gone: now unmounting/mounting must start clean.
    await act(async () => {
      await apply({ type: 'assistant/changed', binding: { status: 'active' }, generatedAt: Date.now() })
      store.getSnapshot() as unknown
      ;(store.getSnapshot() as unknown as { assistant: { assistantPermissions: unknown[] } }).assistant = {
        assistantPermissions: [],
      }
      // Trigger store listeners through a real event so ask-drafts observes the new snapshot.
      await apply({ type: 'permission/synced', requestIds: [] })
    })
    render(createElement(PermissionQuestionCard, { acp: store, permission: permissionFor(), now: Date.now() }))
    expect(screen.getByText('第 1 / 2 题')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Asst-B' }).className).not.toContain('is-picked')
  })

  it('shares one draft between the conversation dock and settings mirror, without premature cleanup', async () => {
    const { store, apply } = makeStore()
    await apply(questionAsk('shared-q', 'chat-1', 'Shared'))
    const permission = {
      ...store.getSnapshot().permissions[0]!,
      questions: [
        { question: 'Q1?', options: [{ label: 'A1' }, { label: 'B1' }] },
        { question: 'Q2?', options: [{ label: 'A2' }, { label: 'B2' }] },
        { question: 'Q3?', multiSelect: true, options: [{ label: 'A3' }, { label: 'B3' }] },
      ],
    }
    ;(store.getSnapshot() as unknown as { permissions: unknown[] }).permissions = [permission]

    const both = render(createElement('div', null,
      createElement('div', { 'data-testid': 'dock' }, createElement(PermissionDock, { acp: store, sessionId: 'chat-1' })),
      createElement('div', { 'data-testid': 'mirror' }, createElement(PermissionMirrorCard, { acp: store, ui: store.getSnapshot() })),
    ))
    const dockEl = document.querySelector('[data-testid="dock"]') as HTMLElement
    const mirrorEl = document.querySelector('[data-testid="mirror"]') as HTMLElement
    expect(dockEl.querySelectorAll('.ntr-permission-card').length).toBe(1)

    // Pick B1 in the mirror: both surfaces advance to Q2 (shared page + draft).
    const mirrorB1 = Array.from(mirrorEl.querySelectorAll('button')).find(b => b.textContent?.startsWith('B1')) as HTMLButtonElement
    await act(async () => { fireEvent.click(mirrorB1) })
    expect(dockEl.textContent).toContain('第 2 / 3 题')
    expect(mirrorEl.textContent).toContain('第 2 / 3 题')

    // Pick B2 in the dock: both advance to Q3, mirror shows the multi-select page.
    const dockB2 = Array.from(dockEl.querySelectorAll('button')).find(b => b.textContent?.startsWith('B2')) as HTMLButtonElement
    await act(async () => { fireEvent.click(dockB2) })
    expect(dockEl.textContent).toContain('第 3 / 3 题')
    expect(mirrorEl.textContent).toContain('第 3 / 3 题')

    // Unmount the whole tree (chat switch) and remount only the dock: picks survive.
    both.unmount()
    render(createElement(PermissionDock, { acp: store, sessionId: 'chat-1' }))
    expect(screen.getByText('第 3 / 3 题')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '上一题' })) })
    expect(screen.getByRole('button', { name: 'B2' }).className).toContain('is-picked')
  })
})
