// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgyUsageCard, usageBucketTone, usageBucketValue } from '../src/client/agy-usage-card.tsx'
import type { AcpStore } from '../src/client/store.ts'
import type { AgentUsageResult } from '../src/protocol.ts'

afterEach(cleanup)

const label = (zh: string) => zh
const result: AgentUsageResult = {
  agentId: 'agy',
  status: 'ok',
  fetchedAt: 1,
  groups: [{
    name: 'Gemini Models',
    buckets: [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.974, resetTime: '2026-12-10T10:31:42Z' },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.05, resetTime: '2026-12-03T15:31:42Z' },
    ],
  }],
}

function fakeStore(snapshot: Record<string, unknown>, loadAgentUsage = vi.fn(async () => {})): AcpStore {
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgentUsage,
    label,
  } as unknown as AcpStore
}

function mount(snapshot: Record<string, unknown>, loadAgentUsage = vi.fn(async () => {}), onClose = vi.fn()) {
  const anchor = document.createElement('button')
  document.body.appendChild(anchor)
  render(<AgyUsageCard acp={fakeStore(snapshot, loadAgentUsage)} agentId="agy" agentTitle="Antigravity" anchor={anchor} onClose={onClose} />)
  return { anchor, loadAgentUsage, onClose }
}

describe('AgyUsageCard', () => {
  it('loads through the host cache when opened', () => {
    const { loadAgentUsage } = mount({ agentUsage: {}, loadingAgentUsage: {} })
    expect(loadAgentUsage).toHaveBeenCalledTimes(1)
    expect(loadAgentUsage).toHaveBeenCalledWith('agy')
  })

  it('renders quota buckets, reset times and the explicit refresh gesture', () => {
    const { loadAgentUsage } = mount({ agentUsage: { agy: result }, loadingAgentUsage: {} })
    expect(screen.getByText('Gemini Models')).toBeTruthy()
    expect(screen.getByText('97%')).toBeTruthy()
    expect(screen.getByText('5%')).toBeTruthy()
    expect(screen.getAllByText(/重置于/)).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(loadAgentUsage).toHaveBeenCalledWith('agy', true)
  })

  it('shows a credential-free error and closes on Escape', () => {
    const failed: AgentUsageResult = { agentId: 'agy', status: 'error', groups: [], message: '无法读取用量，请检查 agy 登录态、代理与网络。' }
    const { onClose } = mount({ agentUsage: { agy: failed }, loadingAgentUsage: {} })
    expect(screen.getByRole('alert').textContent).toContain('代理')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps stale quota visible when a refresh fails', () => {
    const failed: AgentUsageResult = { ...result, status: 'error', message: '网络不可用' }
    mount({ agentUsage: { agy: failed }, loadingAgentUsage: {} })
    expect(screen.getByRole('alert').textContent).toContain('网络不可用')
    expect(screen.getByText('97%')).toBeTruthy()
  })

  it('uses warn/danger tones only for low remaining shares', () => {
    expect(usageBucketTone({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.5 })).toBe('')
    expect(usageBucketTone({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.2 })).toBe('is-warn')
    expect(usageBucketTone({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.05 })).toBe('is-danger')
    expect(usageBucketValue({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.5 }, label)).toBe('50%')
    expect(usageBucketValue({ id: 'a', name: 'A', window: '5h', disabled: true }, label)).toBe('已禁用')
    expect(usageBucketValue({ id: 's', name: 'credits', window: 'session', usedAmount: 0 }, label)).toBe('已用 0')
    expect(usageBucketValue({ id: 's', name: 'credits', window: 'session', usedAmount: 12 }, (_zh, en) => en)).toBe('12 used')
  })

  it('renders usedAmount-only buckets in the popover DOM', () => {
    const qoder: AgentUsageResult = {
      agentId: 'qoder-cn-acp',
      status: 'ok',
      fetchedAt: Date.parse('2026-12-29T15:00:00Z'),
      groups: [{ name: 'This session', buckets: [{ id: 'session-credits', name: 'credits', window: 'session', usedAmount: 0 }] }],
    }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { 'qoder-cn-acp': qoder }, loadingAgentUsage: {} }, vi.fn(async () => {}))} agentId="qoder-cn-acp" agentTitle="Qoder CN (ACP v2)" anchor={anchor} onClose={vi.fn()} />)
    expect(screen.getByText('This session')).toBeTruthy()
    expect(screen.getByText('已用 0')).toBeTruthy()
  })
})
