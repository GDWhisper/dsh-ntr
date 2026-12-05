// @vitest-environment jsdom
/**
 * OpenCode subagent detail overlay (`OpenCodeStepStream` + `SubagentDetailDialog`)
 * and `SubagentDetailService` live `<ses_...>:<callId>` + refreshable reads.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSubagentDetail, closeSubagentDetail } from '../src/client/acp-ui.tsx'
import { SubagentDetailDialog } from '../src/client/subagent-detail.tsx'
import { OpenCodeStepStream } from '../src/client/subagent-detail-opencode.tsx'
import { AcpStore, subagentKey } from '../src/client/store.ts'
import type { SubagentDetailEntry, SubagentRecord } from '../src/protocol.ts'

afterEach(() => {
  closeSubagentDetail()
  cleanup()
})

const t = (zh: string): string => zh

function opencodeRecord(patch: Partial<SubagentRecord> = {}): SubagentRecord {
  return {
    childId: 'acp:call_sub_1',
    dshSessionId: 'chat-1',
    toolCallId: 'call_sub_1',
    label: 'general · Review rename diff',
    type: 'general',
    childConversationId: 'ses_child_100',
    status: 'running',
    startedAt: 1_000,
    lastActivityAt: 2_000,
    counts: { updates: 2, toolCalls: 1, textChars: 10 },
    ...patch,
  }
}

describe('OpenCodeStepStream & SubagentDetailDialog', () => {
  it('renders reasoning, tool steps, responses, errors, and unreadable notices', () => {
    const entries: SubagentDetailEntry[] = [
      { seq: 1, source: 'opencode-db', update: { kind: 'reasoning', text: 'Checking files' } },
      { seq: 2, source: 'opencode-db', update: { kind: 'tool', title: 'shell', status: 'completed', input: { command: 'git status' }, output: 'clean' } },
      { seq: 3, source: 'opencode-db', update: { kind: 'text', text: 'PASS' } },
      { seq: 4, source: 'opencode-db', update: { kind: 'error', status: 'failed', error: 'API key expired' } },
      { seq: Number.MAX_SAFE_INTEGER, source: 'opencode-db', update: { notice: 'unreadable' } },
    ]
    render(<OpenCodeStepStream entries={entries} t={t} />)
    expect(screen.getByText('Checking files')).toBeDefined()
    expect(screen.getByText('shell')).toBeDefined()
    expect(screen.getByText('PASS')).toBeDefined()
    expect(screen.getByText('API key expired')).toBeDefined()
    expect(screen.getByText(/读不到这个 OpenCode 子智能体的会话记录/)).toBeDefined()
  })

  it('re-queries subagents/detail on reopen for refreshable OpenCode records and folds <ses_id>:<callId> live frames', async () => {
    let calls = 0
    const store = new AcpStore(async (_channel, endpoint) => {
      if (endpoint === 'subagents/detail') {
        calls += 1
        return {
          ok: true,
          value: {
            refreshable: true,
            omitted: 5,
            entries: [
              { seq: calls, source: 'opencode-db', update: { kind: 'text', text: `step-${String(calls)}` } },
            ],
          },
        }
      }
      return { ok: true, value: {} }
    }, t)

    store.applyEvent({
      type: 'subagents/record',
      dshSessionId: 'chat-1',
      record: opencodeRecord(),
    })

    // First open loads step-1 from subagents/detail.
    await store.loadSubagentDetail('chat-1', 'acp:call_sub_1')
    expect(calls).toBe(1)
    expect(store.getSnapshot().subagentDetails[subagentKey('chat-1', 'acp:call_sub_1')]?.entries).toHaveLength(1)
    expect(store.getSnapshot().subagentDetails[subagentKey('chat-1', 'acp:call_sub_1')]?.omitted).toBe(5)

    // Reopen re-queries because refreshable is true, without accumulating omitted.
    await store.loadSubagentDetail('chat-1', 'acp:call_sub_1')
    expect(calls).toBe(2)
    expect(store.getSnapshot().subagentDetails[subagentKey('chat-1', 'acp:call_sub_1')]?.omitted).toBe(5)

    // Live <ses_id>:<callId> wire update also folds into an open detail index.
    store.applyEvent({ type: 'session/created', session: { sessionId: 'ses-acp-1', agentId: 'opencode', acpSessionId: 'ses_parent', cwd: 'M:/repo', running: true, closed: false, seq: 1 } })
    await store.applyEvent({
      type: 'turn/start',
      dshSessionId: 'chat-1',
      sessionId: 'ses-acp-1',
      turnId: 'turn-1',
    })
    store.applyEvent({
      type: 'session/update',
      sessionId: 'ses-acp-1',
      seq: 10,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'ses_child_100:call_live_1',
        title: 'grep',
        kind: 'search',
      } as never,
    })
    store.flushUpdates()
    const afterLive = store.getSnapshot().subagentDetails[subagentKey('chat-1', 'acp:call_sub_1')]
    expect(afterLive?.entries.some(e => (e.update as Record<string, unknown>).toolCallId === 'ses_child_100:call_live_1')).toBe(true)
  })

  it('routes SubagentDetailDialog to OpenCodeStepStream for opencode-db entries', async () => {
    const callSpy = vi.fn(async (_channel: string, endpoint: string) => {
      if (endpoint === 'subagents/detail') {
        return {
          ok: true,
          value: {
            refreshable: true,
            entries: [{ seq: 1, source: 'opencode-db', update: { kind: 'text', text: 'Reviewed OK' } }],
          },
        }
      }
      return { ok: true, value: {} }
    })
    const store = new AcpStore(callSpy as never, t)
    store.applyEvent({
      type: 'subagents/record',
      dshSessionId: 'chat-1',
      record: opencodeRecord({ status: 'completed', endedAt: 3_000 }),
    })
    openSubagentDetail('chat-1', 'acp:call_sub_1')
    render(<SubagentDetailDialog acp={store} />)
    await waitFor(() => {
      expect(screen.getByText('Reviewed OK')).toBeDefined()
    })
    expect(screen.getByText('步骤流')).toBeDefined()
    expect(screen.queryByRole('button', { name: '原始事件' })).toBeNull()
  })
})
