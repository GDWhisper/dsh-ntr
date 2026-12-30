// @vitest-environment jsdom
/**
 * Pi (`pi-subagents`) subagent detail overlay (`PiStepStream` + `SubagentDetailDialog`)
 * routing and rendering tests.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeSubagentDetail, openSubagentDetail } from '../src/client/acp-ui.tsx'
import { SubagentDetailDialog } from '../src/client/subagent-detail.tsx'
import { PiStepStream } from '../src/client/subagent-detail-pi.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { SubagentDetailEntry, SubagentRecord } from '../src/protocol.ts'

afterEach(() => {
  closeSubagentDetail()
  cleanup()
})

const t = (zh: string): string => zh

function piRecord(patch: Partial<SubagentRecord> = {}): SubagentRecord {
  return {
    childId: 'acp:call_pi_1',
    dshSessionId: 'chat-pi-1',
    toolCallId: 'call_pi_1',
    label: 'reviewer · review delta',
    type: 'reviewer',
    childConversationId: 'pi:53020dfe-6604-4008-90f6-4875e3ab3f93',
    status: 'running',
    startedAt: 1_000,
    lastActivityAt: 2_000,
    counts: { updates: 3, toolCalls: 2, textChars: 0 },
    ...patch,
  }
}

describe('PiStepStream & SubagentDetailDialog', () => {
  it('renders user task, meta, reasoning, tool steps, responses, errors, and notices', () => {
    const entries: SubagentDetailEntry[] = [
      { seq: 0, source: 'pi-transcript', update: { kind: 'meta', title: 'model', text: 'magpie/kimi' } },
      { seq: 1, source: 'pi-transcript', update: { kind: 'user', text: 'Inspect working tree' } },
      { seq: 2, source: 'pi-transcript', update: { kind: 'reasoning', text: 'Reading git diff' } },
      { seq: 3, source: 'pi-transcript', update: { kind: 'tool', title: 'read', status: 'completed', input: { path: 'a.ts' }, output: 'export {}' } },
      { seq: 4, source: 'pi-transcript', update: { kind: 'text', text: 'No issues found' } },
      { seq: 5, source: 'pi-transcript', update: { kind: 'error', error: '429 limit' } },
      { seq: Number.MAX_SAFE_INTEGER, source: 'pi-transcript', update: { notice: 'bad_lines', detail: '2' } },
    ]
    render(<PiStepStream entries={entries} t={t} />)
    expect(screen.getByText('magpie/kimi')).toBeDefined()
    expect(screen.getByText('Inspect working tree')).toBeDefined()
    expect(screen.getByText('Reading git diff')).toBeDefined()
    expect(screen.getByText('read')).toBeDefined()
    expect(screen.getByText('No issues found')).toBeDefined()
    expect(screen.getByText('429 limit')).toBeDefined()
    expect(screen.getByText(/跳过了 2 行无法解析的记录/)).toBeDefined()
  })

  it('routes SubagentDetailDialog to PiStepStream for pi: records and pi-transcript entries', async () => {
    const callSpy = vi.fn(async (_channel: string, endpoint: string) => {
      if (endpoint === 'subagents/detail') {
        return {
          ok: true,
          value: {
            refreshable: true,
            entries: [{ seq: 1, source: 'pi-transcript', update: { kind: 'text', text: 'Pi review OK' } }],
          },
        }
      }
      return { ok: true, value: {} }
    })
    const store = new AcpStore(callSpy as never, t)
    store.applyEvent({
      type: 'subagents/record',
      dshSessionId: 'chat-pi-1',
      record: piRecord({ status: 'completed', endedAt: 3_000 }),
    })
    openSubagentDetail('chat-pi-1', 'acp:call_pi_1')
    render(<SubagentDetailDialog acp={store} />)
    await waitFor(() => {
      expect(screen.getByText('Pi review OK')).toBeDefined()
    })
    expect(screen.getByText('步骤流')).toBeDefined()
    expect(screen.queryByRole('button', { name: '原始事件' })).toBeNull()
  })
})
