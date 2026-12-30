// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AgyUsageCard,
  splitLocaleNumber,
  usageBucketName,
  usageBucketTone,
  usageBucketValue,
  usageCheckinState,
  usageCheckinSummary,
  usageGroupDesc,
  usageGroupName,
} from '../src/client/agy-usage-card.tsx'
import type { AcpStore } from '../src/client/store.ts'
import type { AgentUsageResult, DoubaoCheckinActionResult, DoubaoQuotaAuthStatus } from '../src/protocol.ts'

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
    expect(screen.getByText('Gemini 模型')).toBeTruthy()
    expect(screen.getByText('每周额度')).toBeTruthy()
    expect(screen.getByText('5 小时额度')).toBeTruthy()
    const values = Array.from(document.querySelectorAll<HTMLElement>('.ntr-acp-usage-value'))
    expect(values[0]?.textContent).toBe('剩余 97%')
    expect(values[0]?.querySelector('.ntr-acp-usage-value-prefix')?.textContent).toBe('剩余 ')
    expect(values[1]?.textContent).toBe('剩余 5%')
    expect(values[1]?.querySelector('.ntr-acp-usage-value-prefix')?.textContent).toBe('剩余 ')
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
    expect(document.querySelector('.ntr-acp-usage-value')?.textContent).toBe('剩余 97%')
  })

  it('uses warn/danger tones only for low remaining shares', () => {
    expect(usageBucketTone({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.5 })).toBe('')
    expect(usageBucketTone({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.2 })).toBe('is-warn')
    expect(usageBucketTone({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.05 })).toBe('is-danger')
    expect(usageBucketValue({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.5 }, label)).toBe('剩余 50%')
    expect(usageBucketValue({ id: 'a', name: 'A', window: '5h', remainingFraction: 0.5 }, (_zh, en) => en)).toBe('50% left')
    expect(usageBucketValue({ id: 'a', name: 'A', window: '5h', disabled: true }, label)).toBe('已禁用')
    expect(usageBucketValue({ id: 's', name: 'credits', window: 'session', usedAmount: 0 }, label)).toBe('已用 0')
    expect(usageBucketValue({ id: 's', name: 'credits', window: 'session', usedAmount: 12 }, (_zh, en) => en)).toBe('12 used')
  })

  it('renders usedAmount-only buckets with subdued prefix and fractional digits', () => {
    const qoder: AgentUsageResult = {
      agentId: 'qoder-cn-acp',
      status: 'ok',
      fetchedAt: Date.parse('2026-12-29T15:00:00Z'),
      groups: [{
        name: 'This session',
        buckets: [
          { id: 'session-credits-zero', name: 'credits', window: 'session', usedAmount: 0 },
          { id: 'session-credits', name: 'credits', window: 'session', usedAmount: 46.598 },
        ],
      }],
    }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { 'qoder-cn-acp': qoder }, loadingAgentUsage: {} }, vi.fn(async () => {}))} agentId="qoder-cn-acp" agentTitle="Qoder CN (ACP v2)" anchor={anchor} onClose={vi.fn()} />)
    expect(screen.getByText('当前会话')).toBeTruthy()
    expect(screen.getAllByText('积分')).toHaveLength(2)

    const values = Array.from(document.querySelectorAll<HTMLElement>('.ntr-acp-usage-value'))
    expect(values[0]?.textContent).toBe('已用 0')
    expect(values[0]?.querySelector('.ntr-acp-usage-value-prefix')?.textContent).toBe('已用 ')
    expect(values[0]?.querySelector('.ntr-acp-usage-value-frac')).toBeNull()

    expect(values[1]?.textContent).toBe(`已用 ${new Intl.NumberFormat().format(46.598)}`)
    expect(values[1]?.getAttribute('title')).toBe(`已用 ${new Intl.NumberFormat().format(46.598)}`)
    expect(values[1]?.querySelector('.ntr-acp-usage-value-prefix')?.textContent).toBe('已用 ')
    expect(values[1]?.querySelector('.ntr-acp-usage-value-frac')?.textContent).toBe('.598')
    expect(splitLocaleNumber(46.598, 'en-US')).toEqual({ whole: '46', fraction: '.598' })
    expect(splitLocaleNumber(1842, 'en-US')).toEqual({ whole: '1,842' })
    expect(splitLocaleNumber(46.598, 'de-DE')).toEqual({ whole: '46', fraction: ',598' })
    expect(splitLocaleNumber(1842, 'de-DE')).toEqual({ whole: '1.842' })
    expect(splitLocaleNumber(0, 'en-US')).toEqual({ whole: '0' })
  })

  it('subdues trailing suffixes and renders non-redundant English quota labels', () => {
    const qoder: AgentUsageResult = {
      agentId: 'qoder',
      status: 'ok',
      fetchedAt: Date.parse('2026-12-29T15:00:00Z'),
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.5 },
            { id: 'credits', name: 'AI Credits', window: 'cycle', remainingAmount: 12.5 },
          ],
        },
        { name: 'This session', buckets: [{ id: 'session-credits', name: 'credits', window: 'session', usedAmount: 46.598 }] },
      ],
    }
    const snapshot = { agentUsage: { qoder }, loadingAgentUsage: {} }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    const store = {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      loadAgentUsage: vi.fn(async () => {}),
      label: (_zh: string, en: string) => en,
    } as unknown as AcpStore
    render(<AgyUsageCard acp={store} agentId="qoder" agentTitle="Qoder" anchor={anchor} onClose={vi.fn()} />)
    expect(screen.getByText('Weekly Limit')).toBeTruthy()
    const values = Array.from(document.querySelectorAll<HTMLElement>('.ntr-acp-usage-value'))
    expect(values[0]?.textContent).toBe('50% left')
    expect(values[0]?.querySelector('.ntr-acp-usage-value-suffix')?.textContent).toBe(' left')
    expect(values[1]?.textContent).toBe(new Intl.NumberFormat().format(12.5))
    expect(values[1]?.querySelector('.ntr-acp-usage-value-frac')?.textContent).toBe('.5')
    expect(values[2]?.textContent).toBe(`${new Intl.NumberFormat().format(46.598)} used`)
    expect(values[2]?.querySelector('.ntr-acp-usage-value-prefix')).toBeNull()
    expect(values[2]?.querySelector('.ntr-acp-usage-value-frac')?.textContent).toBe('.598')
    expect(values[2]?.querySelector('.ntr-acp-usage-value-suffix')?.textContent).toBe(' used')
  })

  it('renders concrete used / limit counts instead of a rounded percentage', () => {
    const doubao: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [{
        name: '活动赠送',
        buckets: [{
          id: 'doubao-gift-0-0',
          name: '活动赠送额度',
          window: '3',
          remainingFraction: 0.9986,
          remainingAmount: 7190,
          usedAmount: 10,
          limitAmount: 7200,
          expiresAt: '2026-12-30T15:58:45.413Z',
        }],
      }],
    }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { doubao }, loadingAgentUsage: {} }, vi.fn(async () => {}))} agentId="doubao" agentTitle="Doubao CLI" anchor={anchor} onClose={vi.fn()} />)
    const value = document.querySelector('.ntr-acp-usage-value')
    expect(value?.textContent).toBe('已用 10 / 上限 7,200')
    expect(value?.getAttribute('title')).toBe('已用 10 / 上限 7,200')
    expect(value?.querySelector('.ntr-acp-usage-value-prefix')?.textContent).toBe('已用 ')
    expect(value?.querySelector('.ntr-acp-usage-value-frac')).toBeNull()
    expect(document.querySelector('.ntr-acp-usage-fill')).toBeTruthy()

    const en = { ...doubao, agentId: 'doubao-en' }
    const enSnapshot = { agentUsage: { 'doubao-en': en }, loadingAgentUsage: {} }
    const enStore = {
      subscribe: () => () => {},
      getSnapshot: () => enSnapshot,
      loadAgentUsage: vi.fn(async () => {}),
      label: (_zh: string, enText: string) => enText,
    } as unknown as AcpStore
    const enAnchor = document.createElement('button')
    document.body.appendChild(enAnchor)
    render(<AgyUsageCard acp={enStore} agentId="doubao-en" agentTitle="Doubao CLI" anchor={enAnchor} onClose={vi.fn()} />)
    const values = Array.from(document.querySelectorAll<HTMLElement>('.ntr-acp-usage-value'))
    expect(values[1]?.textContent).toBe('10 / 7,200 used')
    expect(values[1]?.querySelector('.ntr-acp-usage-value-suffix')?.textContent).toBe(' used')
    expect(usageBucketValue(doubao.groups[0]!.buckets[0]!, label)).toBe('已用 10 / 上限 7,200')
    expect(usageBucketValue(doubao.groups[0]!.buckets[0]!, (_zh, enText) => enText)).toBe('10 / 7,200 used')
  })

  it('labels gift expiry as earliest expiry and folds per-grant rows behind a toggle', () => {
    const doubao: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [{
        name: '活动赠送',
        buckets: [{
          id: 'doubao-gift-0-0',
          name: '活动赠送额度',
          window: '3',
          remainingFraction: 0.9986111111111111,
          usedAmount: 10,
          limitAmount: 7200,
          expiresAt: '2026-12-30T15:58:45.413Z',
        }],
      }],
      details: [
        {
          id: 'doubao-detail-1',
          name: '活动赠送额度',
          remainingFraction: 0.975,
          usedAmount: 10,
          limitAmount: 400,
          expiresAt: '2026-12-30T15:58:45.413Z',
        },
        {
          id: 'doubao-detail-0',
          name: '每日签到赠送',
          remainingFraction: 1,
          usedAmount: 0,
          limitAmount: 200,
          expiresAt: '2027-01-07T16:06:00.533Z',
        },
      ],
    }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { doubao }, loadingAgentUsage: {} })} agentId="doubao" agentTitle="Doubao CLI" anchor={anchor} onClose={vi.fn()} />)
    expect(screen.getByText(/最早到期/)).toBeTruthy()
    expect(screen.queryByText(/^重置于/)).toBeNull()
    expect(document.querySelectorAll('.ntr-acp-usage-detail-row')).toHaveLength(1)
    expect(screen.getByText('最近到期')).toBeTruthy()
    expect(document.querySelector('.ntr-acp-usage-detail-row .ntr-acp-usage-detail-name')?.textContent).toBe('活动赠送额度')
    const toggle = screen.getByRole('button', { name: /逐笔明细（2 笔）/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByText('最近到期')).toBeNull()
    const rows = document.querySelectorAll('.ntr-acp-usage-detail-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.querySelector('.ntr-acp-usage-detail-name')?.textContent).toBe('活动赠送额度')
    expect(rows[0]?.querySelector('.ntr-acp-usage-value')?.textContent).toBe('已用 10 / 上限 400')
    expect(rows[0]?.querySelector('.ntr-acp-usage-detail-expiry')?.textContent).toMatch(/^到期 /)
    expect(rows[1]?.querySelector('.ntr-acp-usage-detail-name')?.textContent).toBe('每日签到赠送')
    expect(rows[1]?.querySelector('.ntr-acp-usage-detail-expiry')?.textContent).toMatch(/^到期 /)
  })

  it('labels a single card bucket with plain expiry instead of earliest expiry', () => {
    const cardResult: AgentUsageResult = {
      agentId: 'doubao-card',
      status: 'ok',
      fetchedAt: 1,
      groups: [{
        name: '活动赠送',
        buckets: [{
          id: 'doubao-card-0',
          name: '新用户体验 · TRIAL',
          window: 'card',
          remainingAmount: 3,
          expiresAt: '2026-02-01T00:00:00.000Z',
        }],
      }],
    }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { 'doubao-card': cardResult }, loadingAgentUsage: {} })} agentId="doubao-card" agentTitle="Doubao CLI" anchor={anchor} onClose={vi.fn()} />)
    const expiry = document.querySelector('.ntr-acp-usage-reset')?.textContent ?? ''
    expect(expiry).toMatch(/^到期 /)
    expect(expiry).not.toContain('最早到期')
  })

  it('renders an ok-result advisory note and a safe detail link', () => {
    const noted: AgentUsageResult = {
      ...result,
      agentId: 'doubao',
      message: '账号含额外额度包，其字段尚未验证；这里只显示已识别的额度窗口。',
      detailUrl: 'https://www.doubao.com/member/quota-balance-detail?x=1',
    }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { doubao: noted }, loadingAgentUsage: {} })} agentId="doubao" agentTitle="Doubao CLI" anchor={anchor} onClose={vi.fn()} />)
    expect(screen.getByText(/额外额度包/)).toBeTruthy()
    const link = screen.getByRole('link', { name: '额度明细' })
    expect(link.getAttribute('href')).toBe('https://www.doubao.com/member/quota-balance-detail?x=1')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noreferrer')
  })

  it('drops a non-https detail URL instead of rendering a link', () => {
    const unsafe: AgentUsageResult = { ...result, agentId: 'doubao', detailUrl: 'javascript:alert(1)' }
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={fakeStore({ agentUsage: { doubao: unsafe }, loadingAgentUsage: {} })} agentId="doubao" agentTitle="Doubao CLI" anchor={anchor} onClose={vi.fn()} />)
    expect(screen.queryByRole('link', { name: '额度明细' })).toBeNull()
  })

  it('localizes known Qoder and Antigravity quota labels in zh and keeps en / unknown verbatim', () => {
    const en = (_zh: string, enText: string) => enText

    expect(usageGroupName('Plan quota', label)).toBe('套餐额度')
    expect(usageGroupName('Add-on quota', label)).toBe('加量包额度')
    expect(usageGroupName('Organization package', label)).toBe('组织资源包')
    expect(usageGroupName('This session', label)).toBe('当前会话')
    expect(usageGroupName('Gemini Models', label)).toBe('Gemini 模型')
    expect(usageGroupName('Credits', label)).toBe('积分')
    expect(usageGroupName('Plan quota', en)).toBe('Plan quota')
    expect(usageGroupName('Custom Pool', label)).toBe('Custom Pool')
    expect(usageGroupName('__proto__', label)).toBe('__proto__')

    expect(usageGroupDesc('Exhausted', label)).toBe('已耗尽')
    expect(usageGroupDesc('Shared quota', label)).toBe('共享额度')
    expect(usageGroupDesc('Models within this group: Gemini Helium, Gemini Hydrogen', label)).toBe('本组模型：Gemini Helium, Gemini Hydrogen')
    expect(usageGroupDesc('Models within this group: Gemini Helium, Gemini Hydrogen', en)).toBe('Models within this group: Gemini Helium, Gemini Hydrogen')
    expect(usageGroupDesc('Other note', label)).toBe('Other note')

    expect(usageBucketName('Weekly Limit Remaining', label)).toBe('每周额度')
    expect(usageBucketName('Weekly Limit Remaining', en)).toBe('Weekly Limit')
    expect(usageBucketName('Five Hour Limit Remaining', label)).toBe('5 小时额度')
    expect(usageBucketName('Five Hour Limit Remaining', en)).toBe('Five Hour Limit')
    expect(usageBucketName('AI Credits', label)).toBe('AI 积分')
    expect(usageBucketName('credits', label)).toBe('积分')
    expect(usageBucketName('1,842 / 2,000 credits', label)).toBe('1,842 / 2,000 积分')
    expect(usageBucketName('1,842 / 2,000 credits', en)).toBe('1,842 / 2,000 credits')
    expect(usageBucketName('12.5 credits', label)).toBe('12.5 积分')
    expect(usageBucketName('Bonus credits', label)).toBe('Bonus credits')
    expect(usageBucketName('quota', label)).toBe('额度')
  })
})

describe('AgyUsageCard doubao web authorization', () => {
  const webAuthResult: AgentUsageResult = {
    agentId: 'doubao',
    status: 'unsupported',
    groups: [],
    webAuth: 'doubao',
  }

  function doubaoStore(options: {
    result?: AgentUsageResult
    start?: () => Promise<DoubaoQuotaAuthStatus>
    status?: () => Promise<DoubaoQuotaAuthStatus>
    cancel?: () => Promise<DoubaoQuotaAuthStatus>
    paste?: (cookie: string) => Promise<DoubaoQuotaAuthStatus>
    checkin?: () => Promise<DoubaoCheckinActionResult>
  } = {}) {
    const loadAgentUsage = vi.fn(async () => {})
    const snapshot = {
      agentUsage: { doubao: options.result ?? webAuthResult },
      loadingAgentUsage: {},
    }
    const store = {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      loadAgentUsage,
      label,
      doubaoQuota: {
        start: options.start ?? vi.fn(async () => ({ state: 'idle' as const })),
        status: options.status ?? vi.fn(async () => ({ state: 'idle' as const })),
        cancel: options.cancel ?? vi.fn(async () => ({ state: 'idle' as const })),
        paste: options.paste ?? vi.fn(async () => ({ state: 'idle' as const })),
        ...(options.checkin === undefined ? {} : { checkin: options.checkin }),
      },
    } as unknown as AcpStore
    return { store, loadAgentUsage }
  }

  function mountDoubao(store: AcpStore) {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    render(<AgyUsageCard acp={store} agentId="doubao" agentTitle="豆包 CLI（ACP）" anchor={anchor} onClose={vi.fn()} />)
  }

  it('shows today\'s checked-in streak and the official activity link', () => {
    const checked: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [],
      checkin: { state: 'checked', rewardAmount: 200, streak: 42, lastDate: '2026-12-30' },
    }
    const { store } = doubaoStore({ result: checked })
    mountDoubao(store)
    expect(screen.getByText('每日签到')).toBeTruthy()
    expect(screen.getByText('已签到')).toBeTruthy()
    expect(screen.getByText(/连续 42 天/)).toBeTruthy()
    expect(screen.getByText(/\+200 额度/)).toBeTruthy()
    const link = screen.getByRole('link', { name: '官方页' })
    expect(link.getAttribute('href')).toBe('https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry')
    expect(screen.queryByRole('button', { name: '立即签到' })).toBeNull()
  })

  it('offers 立即签到 only when claimable and refreshes usage after clicking', async () => {
    const claimable: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [],
      checkin: { state: 'claimable', rewardAmount: 200 },
    }
    const checkin = vi.fn(async (): Promise<DoubaoCheckinActionResult> => ({ state: 'claimed', rewardAmount: 200, message: '签到成功，+200 额度' }))
    const { store, loadAgentUsage } = doubaoStore({ result: claimable, checkin })
    mountDoubao(store)
    const button = screen.getByRole('button', { name: '立即签到' })
    fireEvent.click(button)
    await vi.waitFor(() => { expect(screen.getByText('签到成功，+200 额度')).toBeTruthy() })
    expect(checkin).toHaveBeenCalledTimes(1)
    expect(loadAgentUsage).toHaveBeenCalledWith('doubao', true)
  })

  it('surfaces check-in failure text without pretending it succeeded', async () => {
    const claimable: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [],
      checkin: { state: 'claimable', rewardAmount: 200 },
    }
    const checkin = vi.fn(async (): Promise<DoubaoCheckinActionResult> => ({ state: 'failed', message: '独立浏览器签到未完成。（尚未提交领取请求）' }))
    const { store } = doubaoStore({ result: claimable, checkin })
    mountDoubao(store)
    fireEvent.click(screen.getByRole('button', { name: '立即签到' }))
    await vi.waitFor(() => { expect(screen.getByText(/尚未提交领取请求/)).toBeTruthy() })
  })

  it('shows reward failure warning in the checked state and never offers 立即签到 for it', () => {
    const failedChecked: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [],
      checkin: { state: 'checked', rewardAmount: 200, streak: 42, rewardFailed: true },
    }
    const { store } = doubaoStore({ result: failedChecked })
    mountDoubao(store)
    expect(screen.getByText('奖励异常')).toBeTruthy()
    expect(screen.getByText(/签到奖励发放异常/)).toBeTruthy()
    expect(screen.queryByText(/\+200 额度/)).toBeNull()
    expect(screen.queryByRole('button', { name: '立即签到' })).toBeNull()
  })

  it('hides the 立即签到 button when a claimable account reports reward failure', () => {
    const failedClaimable: AgentUsageResult = {
      agentId: 'doubao',
      status: 'ok',
      fetchedAt: 1,
      groups: [],
      checkin: { state: 'claimable', rewardAmount: 200, rewardFailed: true },
    }
    const { store } = doubaoStore({ result: failedClaimable })
    mountDoubao(store)
    expect(screen.getByText('奖励异常')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '立即签到' })).toBeNull()
  })

  it('localizes check-in states and reasons', () => {
    const en = (_zh: string, text: string): string => text
    expect(usageCheckinState({ state: 'checked' }, label)).toBe('已签到')
    expect(usageCheckinState({ state: 'claimable' }, label)).toBe('今日未签')
    expect(usageCheckinState({ state: 'unavailable' }, label)).toBe('暂不可领')
    expect(usageCheckinState({ state: 'inactive' }, label)).toBe('未开放')
    expect(usageCheckinState({ state: 'checked', rewardFailed: true }, label)).toBe('奖励异常')
    expect(usageCheckinState({ state: 'checked' }, en)).toBe('Checked in')
    expect(usageCheckinSummary({ state: 'checked', streak: 42, rewardAmount: 200 }, label)).toBe('连续 42 天 · +200 额度')
    expect(usageCheckinSummary({ state: 'checked', rewardAmount: 200, rewardFailed: true }, label)).toBe('签到奖励发放异常，请到官方页查看')
    expect(usageCheckinSummary({ state: 'unavailable', rewardFailed: true }, label)).toContain('签到奖励发放异常')
    expect(usageCheckinSummary({ state: 'inactive' }, label)).toContain('未投放每日签到活动')
    expect(usageCheckinSummary({ state: 'checked', streak: 42, rewardAmount: 200 }, en)).toBe('42-day streak · +200 credits')
  })

  it('explains the missing official quota API and offers web authorization', async () => {
    const { store } = doubaoStore()
    mountDoubao(store)
    await vi.waitFor(() => { expect(screen.getByText('豆包官方未提供额度接口，可通过网页授权查询。')).toBeTruthy() })
    expect(screen.getByRole('button', { name: '网页授权' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '粘贴 Cookie' })).toBeTruthy()
    expect(screen.queryByText(/不支持用量查询/)).toBeNull()
  })

  it('asks to re-authorize when the saved web session expired', async () => {
    const expired: AgentUsageResult = {
      agentId: 'doubao',
      status: 'error',
      groups: [],
      webAuth: 'doubao',
      message: '豆包网页登录已失效，请重新授权。',
    }
    const { store } = doubaoStore({ result: expired })
    mountDoubao(store)
    await vi.waitFor(() => { expect(screen.getByText('豆包网页授权已失效，请重新授权。')).toBeTruthy() })
    expect(screen.getByRole('button', { name: '网页授权' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not strand an expired cookie behind a stale verified marker', async () => {
    const expired: AgentUsageResult = {
      agentId: 'doubao',
      status: 'error',
      groups: [],
      webAuth: 'doubao',
      message: '豆包网页登录已失效，请重新授权。',
    }
    const status = vi.fn(async (): Promise<DoubaoQuotaAuthStatus> => ({ state: 'verified' }))
    const { store, loadAgentUsage } = doubaoStore({ result: expired, status })
    mountDoubao(store)
    await vi.waitFor(() => { expect(screen.getByRole('button', { name: '网页授权' })).toBeTruthy() })
    expect(loadAgentUsage).toHaveBeenCalledWith('doubao', true)
  })

  it('starts the browser flow, polls until verified and refreshes quota', async () => {
    vi.useFakeTimers()
    try {
      const start = vi.fn(async () => ({ state: 'pending' as const }))
      let statusCalls = 0
      const status = vi.fn(async (): Promise<DoubaoQuotaAuthStatus> => {
        statusCalls += 1
        if (statusCalls === 1) return { state: 'idle' }
        if (statusCalls === 2) return { state: 'pending' }
        return { state: 'verified' }
      })
      const { store, loadAgentUsage } = doubaoStore({ start, status })
      mountDoubao(store)
      await act(async () => { await Promise.resolve() })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '网页授权' })); await Promise.resolve() })
      expect(start).toHaveBeenCalledTimes(1)
      expect(screen.getByText('请在浏览器窗口中完成豆包登录，完成后会自动读取额度。')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(status).toHaveBeenCalledTimes(3)
      expect(loadAgentUsage).toHaveBeenLastCalledWith('doubao', true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('verifies a pasted cookie, surfaces failures and refreshes on success', async () => {
    const paste = vi.fn(async (cookie: string): Promise<DoubaoQuotaAuthStatus> => cookie.includes('sessionid')
      ? { state: 'verified' }
      : { state: 'failed', message: 'Cookie 里没有 sessionid，请复制完整的豆包网页 Cookie。' })
    const { store, loadAgentUsage } = doubaoStore({ paste })
    mountDoubao(store)
    await act(async () => { await Promise.resolve() })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '粘贴 Cookie' })); await Promise.resolve() })
    const input = screen.getByLabelText('豆包网页 Cookie')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'nope=1' } })
      fireEvent.click(screen.getByRole('button', { name: '验证并保存' }))
      await Promise.resolve()
    })
    expect(screen.getByRole('alert').textContent).toContain('sessionid')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'sessionid=s' } })
      fireEvent.click(screen.getByRole('button', { name: '验证并保存' }))
      await Promise.resolve()
    })
    expect(paste).toHaveBeenLastCalledWith('sessionid=s')
    expect(loadAgentUsage).toHaveBeenLastCalledWith('doubao', true)
  })
})
