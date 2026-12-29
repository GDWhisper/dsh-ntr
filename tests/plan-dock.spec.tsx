// @vitest-environment jsdom
/**
 * Normalization of Antigravity `update_steps` (and standard ACP `plan`)
 * into `session.plan` / `ChatSessionView.plan` and the collapsible
 * `AcpPlanDock` in `conversation.input.dock`.
 */

import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { Transcript } from '../src/impl.ts'
import { applyDerivedSessionUpdate } from '../src/bridge/shape.ts'
import type { LiveSession } from '../src/bridge/live-session.ts'
import { AcpPlanDock, acpPlanEntries } from '../src/client/plan-dock.tsx'
import { LiveToolCallIndex } from '../src/client/store/live-tools.ts'
import { planOfBatch, withLiveSessionPlan, withSessionPlan } from '../src/client/store/plan.ts'
import { AcpStore, type UiState } from '../src/client/store.ts'
import {
  extractPlanFromToolUpdate,
  isPlanToolName,
  normalizePlanEntries,
  normalizePlanStatus,
  type ChatSessionView,
  type SessionView,
} from '../src/protocol.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type PlanFacts = Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor' | 'sessions'>

function makeLiveSession(): LiveSession {
  return {
    sessionId: 'acp-1',
    agentId: 'agy',
    acpSessionId: 'native-1',
    cwd: '/w',
    running: true,
    turnSeq: 1,
    lifecycle: 'live',
    lastAgentActivityAt: 0,
    activeToolCalls: new Set(),
    transcript: new Transcript(100),
  }
}

function row(overrides: Partial<ChatSessionView> = {}): ChatSessionView {
  return { agentId: 'agy', sessionId: 'acp-1', ...overrides }
}

function sessionView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    sessionId: 'acp-1',
    agentId: 'agy',
    acpSessionId: 'native-1',
    cwd: '/w',
    running: true,
    closed: false,
    seq: 0,
    ...overrides,
  }
}

function facts(overrides: Partial<PlanFacts> = {}): PlanFacts {
  return {
    acpMode: {},
    chatSessions: [],
    chatSessionsFor: undefined,
    sessions: [],
    ...overrides,
  }
}

describe('plan normalization (protocol/plan)', () => {
  it('maps Antigravity and ACP statuses cleanly', () => {
    expect(normalizePlanStatus('pending')).toEqual({ status: 'pending' })
    expect(normalizePlanStatus('in_progress')).toEqual({ status: 'in_progress' })
    expect(normalizePlanStatus('inProgress')).toEqual({ status: 'in_progress' })
    expect(normalizePlanStatus('completed')).toEqual({ status: 'completed' })
    expect(normalizePlanStatus('done')).toEqual({ status: 'completed' })
    expect(normalizePlanStatus('skipped')).toEqual({ status: 'completed', rawStatus: 'skipped' })
    expect(normalizePlanStatus('failed')).toEqual({ status: 'pending', rawStatus: 'failed' })
    expect(normalizePlanStatus('unknown-state')).toEqual({ status: 'pending' })
  })

  it('normalizes both ACP entries and Antigravity update_steps inputs', () => {
    expect(normalizePlanEntries([
      { title: 'Inspect repository', status: 'done' },
      { title: 'Build dock component', status: 'in_progress' },
      { title: 'Skip optional step', status: 'skipped' },
      { title: 'Failing check', status: 'failed' },
      { title: '   ', status: 'pending' },
    ])).toEqual([
      { content: 'Inspect repository', status: 'completed' },
      { content: 'Build dock component', status: 'in_progress' },
      { content: 'Skip optional step', status: 'completed', rawStatus: 'skipped' },
      { content: 'Failing check', status: 'pending', rawStatus: 'failed' },
    ])

    expect(isPlanToolName('update_steps')).toBe(true)
    expect(isPlanToolName('Run update_steps')).toBe(true)
    expect(isPlanToolName('TodoWrite')).toBe(true)
    expect(isPlanToolName('update_plan')).toBe(true)
    expect(isPlanToolName('bash')).toBe(false)
  })

  it('extracts steps from update_steps tool_call and subsequent title-less tool_call_update', () => {
    const initial = extractPlanFromToolUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Run update_steps',
      kind: 'other',
      status: 'pending',
    })
    expect(initial).toEqual({ recognized: true })

    const followUp = extractPlanFromToolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      rawInput: JSON.stringify({
        steps: [
          { title: 'Step A', status: 'done' },
          { title: 'Step B', status: 'in_progress' },
        ],
      }),
    }, true)
    expect(followUp).toEqual({
      recognized: true,
      entries: [
        { content: 'Step A', status: 'completed' },
        { content: 'Step B', status: 'in_progress' },
      ],
    })

    // Status-only completion update does not overwrite with empty entries.
    expect(extractPlanFromToolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'completed',
    }, true)).toEqual({ recognized: true })

    // A non-plan tool whose title happens to mention update_steps is ignored when explicit name says bash.
    expect(extractPlanFromToolUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-bash',
      name: 'bash',
      title: 'Run update_steps',
      rawInput: { steps: [{ title: 'Fake', status: 'pending' }] },
    })).toBeUndefined()
  })
})

describe('bridge applyDerivedSessionUpdate for plan and update_steps', () => {
  it('updates session.plan across streaming update_steps tool_call -> tool_call_update without overwriting on completion', () => {
    const session = makeLiveSession()
    applyDerivedSessionUpdate(session, 'agy', {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'Run update_steps',
      kind: 'other',
      status: 'pending',
      _meta: { toolName: 'update_steps' },
    } as unknown as SessionUpdate)
    expect(session.plan).toBeUndefined()

    applyDerivedSessionUpdate(session, 'agy', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      rawInput: {
        steps: [
          { title: 'Read files', status: 'done' },
          { title: 'Edit dock', status: 'in_progress' },
          { title: 'Verify', status: 'pending' },
        ],
      },
    } as unknown as SessionUpdate)
    expect(session.plan).toEqual([
      { content: 'Read files', status: 'completed' },
      { content: 'Edit dock', status: 'in_progress' },
      { content: 'Verify', status: 'pending' },
    ])

    applyDerivedSessionUpdate(session, 'agy', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
    } as unknown as SessionUpdate)
    expect(session.plan).toHaveLength(3)
  })

  it('ignores detached subagent updates so worker plans never overwrite the parent conversation dock', () => {
    const session = makeLiveSession()
    applyDerivedSessionUpdate(session, 'codebuddy', {
      sessionUpdate: 'plan',
      entries: [{ content: 'Parent step', status: 'in_progress' }],
    } as unknown as SessionUpdate)

    applyDerivedSessionUpdate(session, 'codebuddy', {
      sessionUpdate: 'tool_call',
      toolCallId: 'worker-plan',
      title: 'update_steps',
      _meta: { 'codebuddy.ai/parentToolCallId': 'dispatch-1' },
      rawInput: { steps: [{ title: 'Worker step', status: 'pending' }] },
    } as unknown as SessionUpdate)

    expect(session.plan).toEqual([{ content: 'Parent step', status: 'in_progress' }])
  })
})

describe('client store plan folding & AcpPlanDock gate', () => {
  it('folds update_steps batches via LiveToolCallIndex and patches chat/live session rows', () => {
    const liveTools = new LiveToolCallIndex()
    const batch1 = [{
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: 'Run update_steps',
        _meta: { toolName: 'update_steps' },
      },
    }]
    liveTools.foldBatch('acp-1', batch1)
    expect(planOfBatch(batch1, 'acp-1', liveTools)).toBeUndefined()

    const batch2 = [{
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        rawInput: {
          steps: [
            { title: 'First', status: 'completed' },
            { title: 'Second', status: 'in_progress' },
          ],
        },
      },
    }]
    liveTools.foldBatch('acp-1', batch2)
    const plan = planOfBatch(batch2, 'acp-1', liveTools)
    expect(plan).toEqual([
      { content: 'First', status: 'completed' },
      { content: 'Second', status: 'in_progress' },
    ])

    const chatRows = withSessionPlan([row()], 'acp-1', plan)
    expect(chatRows[0]?.plan).toEqual(plan)
    expect(withSessionPlan(chatRows, 'acp-1', plan)).toBe(chatRows)

    const liveRows = withLiveSessionPlan([sessionView()], 'acp-1', plan)
    expect(liveRows[0]?.plan).toEqual(plan)
  })

  it('excludes ACP v2 projected child plan frames from the parent plan in both host and client folds', () => {
    const session = makeLiveSession()
    applyDerivedSessionUpdate(session, 'qoder-acp', {
      sessionUpdate: 'plan',
      entries: [{ content: 'Parent step', status: 'in_progress' }],
    } as unknown as SessionUpdate)
    applyDerivedSessionUpdate(session, 'qoder-acp', {
      sessionUpdate: 'tool_call',
      toolCallId: 'child-plan',
      title: 'update_steps',
      _meta: { 'dsh-ntr/parentToolCallId': 'launch-1', 'dsh-ntr/childSessionId': 'child-1' },
      rawInput: { steps: [{ title: 'Child step', status: 'pending' }] },
    } as unknown as SessionUpdate)
    expect(session.plan).toEqual([{ content: 'Parent step', status: 'in_progress' }])

    const liveTools = new LiveToolCallIndex()
    const childBatch = [{
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'child-plan',
        title: 'update_steps',
        _meta: { 'dsh-ntr/parentToolCallId': 'launch-1', 'dsh-ntr/childSessionId': 'child-1' },
        rawInput: { steps: [{ title: 'Child step', status: 'pending' }] },
      },
    }]
    expect(liveTools.foldBatch('acp-v2', childBatch)).toBe(false)
    expect(planOfBatch(childBatch, 'acp-v2', liveTools)).toBeUndefined()
  })

  it('gates AcpPlanDock strictly on NTR mode, loaded chat id, and non-empty entries', () => {
    const samplePlan = [{ content: 'Step 1', status: 'in_progress' as const }]
    expect(acpPlanEntries(facts({
      acpMode: { 'chat-1': false },
      chatSessionsFor: 'chat-1',
      chatSessions: [row({ plan: samplePlan })],
    }), 'chat-1')).toBeUndefined()

    expect(acpPlanEntries(facts({
      chatSessionsFor: 'chat-2',
      chatSessions: [row({ plan: samplePlan })],
    }), 'chat-1')).toBeUndefined()

    expect(acpPlanEntries(facts({
      chatSessionsFor: 'chat-1',
      chatSessions: [row({ plan: [] })],
    }), 'chat-1')).toBeUndefined()

    expect(acpPlanEntries(facts({
      chatSessionsFor: 'chat-1',
      chatSessions: [
        row({ sessionId: 'acp-old', released: true, plan: [{ content: 'Old', status: 'pending' }] }),
        row({ sessionId: 'acp-live', released: false, plan: samplePlan }),
      ],
    }), 'chat-1')).toEqual(samplePlan)
  })
})

describe('AcpPlanDock component', () => {
  it('renders a collapsible TodoPanel-style dock, toggles open on click, and updates on SSE update_steps', async () => {
    const plan = [
      { title: 'Inspect files', status: 'done' },
      { title: 'Implement dock', status: 'in_progress' },
      { title: 'Verify screenshot', status: 'pending' },
      { title: 'Skipped optional', status: 'skipped' },
      { title: 'Failed step', status: 'failed' },
    ]
    const call = vi.fn(async (channel: string, endpoint: string) => {
      if (channel === '/acp' && endpoint === 'session/chat-list') {
        return {
          ok: true as const,
          value: {
            acpMode: true,
            sessions: [row({ sessionId: 'acp-1', plan: [] })],
          },
        }
      }
      return { ok: true as const, value: {} }
    })
    const store = new AcpStore(call, (zh, en) => `${zh}|${en}`)
    render(createElement(AcpPlanDock, { acp: store, sessionId: 'chat-1' }))

    await act(async () => {
      await Promise.resolve()
    })

    // Empty plan stays hidden.
    expect(screen.queryByTestId('acp-plan-dock')).toBeNull()

    // Simulate Antigravity update_steps arriving over SSE.
    await act(async () => {
      await store.applyEvent({
        type: 'session/update',
        sessionId: 'acp-1',
        seq: 1,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-steps',
          title: 'Run update_steps',
          _meta: { toolName: 'update_steps' },
          rawInput: { steps: plan },
        },
      })
      await new Promise(resolve => setTimeout(resolve, 25))
    })

    const dock = screen.getByTestId('acp-plan-dock')
    const toggle = dock.querySelector('button.ntr-plan-header') as HTMLButtonElement
    expect(toggle).toBeDefined()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('任务|To-dos')
    expect(toggle.textContent).toContain('2 已完成|2 completed')
    expect(toggle.textContent).toContain('1 进行中|1 in progress')
    expect(toggle.textContent).toContain('1 待处理|1 pending')
    expect(toggle.textContent).toContain('1 失败|1 failed')
    expect(dock.querySelector('.ntr-plan-list')).toBeNull()

    // Expand the dock and check all items + fallback dot states.
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const items = dock.querySelectorAll('.ntr-plan-item')
    expect(items).toHaveLength(5)
    expect(items[0]?.getAttribute('data-status')).toBe('completed')
    expect(items[1]?.getAttribute('data-status')).toBe('in_progress')
    expect(items[2]?.getAttribute('data-status')).toBe('pending')
    expect(items[3]?.getAttribute('data-status')).toBe('skipped')
    expect(items[4]?.getAttribute('data-status')).toBe('failed')
    expect(items[4]?.querySelector('.ntr-plan-dot.is-error')).not.toBeNull()
  })
})
