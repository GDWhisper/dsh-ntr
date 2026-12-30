import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgyUsageService } from '../src/bridge/agy-usage-service.ts'
import { buildAgentView } from '../src/bridge/bridge-session-ops.ts'
import { readDoubaoWebQuota } from '../src/bridge/doubao-quota-client.ts'
import { DOUBAO_WEBCOOKIE_FILE, DoubaoQuotaService } from '../src/bridge/doubao-quota-service.ts'
import { DoubaoWebAuthFlow } from '../src/bridge/doubao-web-auth.ts'
import type { AcpAgentDef, AgentUsageResult } from '../src/protocol.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ }
  }
  dirs.length = 0
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-quota-test-'))
  dirs.push(dir)
  return dir
}

const summary = {
  window_limit_section: {
    window_limit_groups: [{
      feature_group_name: '豆包',
      window_limits: [{ window_type: 'daily', used_amount: 20, total_amount: 100, used_percent: 20, end_time: 1767225600 }],
    }],
  },
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

interface QuotaFetchOptions {
  summary?: unknown
  overview?: unknown
  cards?: unknown
  checkin?: unknown
  expire?: boolean
  failSummaryTimes?: number
}

const checkinDetail = {
  campaign_code: 'pc_incentive_task_mvp_v3',
  tasks: [{
    campaign_code: 'daily_signin',
    campaign_group_code: 'pc_incentive_task_mvp_v3',
    task_status: 2,
    daily_checkin: {
      checked_in_today: false,
      continuous_days: 41,
      last_checkin_date: '2026-12-29',
      reward: { reward_amount: 200 },
      reward_status: 3,
    },
  }],
}

function quotaFetch(options: QuotaFetchOptions = {}): { fetcher: typeof fetch; paths: string[]; cookies: string[] } {
  const paths: string[] = []
  const cookies: string[] = []
  let summaryFailures = 0
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    paths.push(url.pathname)
    cookies.push(new Headers(init?.headers).get('cookie') ?? '')
    if (url.pathname === '/passport/account/info/v2/') {
      return options.expire === true
        ? jsonResponse({ code: 13, data: { error_code: 13, description: '会话过期' } })
        : jsonResponse({ code: 0, data: { user_id_str: '123', is_visitor_account: false } })
    }
    if (url.pathname === '/alice/user/launch') {
      return jsonResponse({ code: 0, data: { assistant_bot_id: '1', country: 'CN', config: { web_id: '42', ttwid: 'tw' }, ug_campaign_info: { campaign_group_code: '' } } })
    }
    if (url.pathname === '/alice/commerce/sale/subscription/quota/summary/') {
      if (summaryFailures < (options.failSummaryTimes ?? 0)) {
        summaryFailures += 1
        return jsonResponse({ code: 500, data: { message: 'temporary' } }, 500)
      }
      return jsonResponse({ code: 0, data: options.summary ?? summary })
    }
    if (url.pathname === '/alice/commerce/sale/subscription/overview/') {
      return jsonResponse({ code: 0, data: options.overview ?? {} })
    }
    if (url.pathname === '/alice/commerce/marketing/card/list/') {
      return jsonResponse({ code: 0, data: options.cards ?? { cards: [] } })
    }
    if (url.pathname === '/alice/ug/campaign/v3/detail/') {
      return jsonResponse({ code: 0, data: options.checkin ?? checkinDetail })
    }
    return jsonResponse({ code: 404, data: { message: 'unexpected path' } }, 404)
  }) as typeof fetch
  return { fetcher, paths, cookies }
}

describe('readDoubaoWebQuota', () => {
  it('reads the summary, overview and cards with the bound web cookie', async () => {
    const { fetcher, paths, cookies } = quotaFetch({
      overview: { current_subscription: { display: { short_name: '豆包工作' } } },
    })
    const result = await readDoubaoWebQuota('sessionid=s; other=1', { fetcher, retryDelayMs: 0 })
    expect(result.error).toBeUndefined()
    expect(result.groups).toEqual([{
      name: '订阅额度',
      description: '豆包工作',
      buckets: [{
        id: 'doubao-plan-0-0',
        name: '豆包',
        window: 'daily',
        remainingFraction: 0.8,
        remainingAmount: 80,
        usedAmount: 20,
        limitAmount: 100,
        resetTime: '2026-01-01T00:00:00.000Z',
      }],
    }])
    expect(paths).toEqual([
      '/passport/account/info/v2/',
      '/alice/user/launch',
      '/alice/commerce/sale/subscription/quota/summary/',
      '/alice/commerce/sale/subscription/overview/',
      '/alice/commerce/marketing/card/list/',
      '/alice/ug/campaign/v3/detail/',
    ])
    expect(cookies.every(cookie => cookie.includes('sessionid=s'))).toBe(true)
  })

  it('reports a cookie without sessionid before any network call', async () => {
    const { fetcher, paths } = quotaFetch()
    const result = await readDoubaoWebQuota('other=1', { fetcher })
    expect(result.error).toContain('sessionid')
    expect(result.groups).toEqual([])
    expect(paths).toEqual([])
  })

  it('marks an expired web session so the card offers re-authorization', async () => {
    const { fetcher } = quotaFetch({ expire: true })
    const result = await readDoubaoWebQuota('sessionid=s', { fetcher, retryDelayMs: 0 })
    expect(result.signIn).toBe('expired')
    expect(result.groups).toEqual([])
  })

  it('returns soonest-expiring grant detail rows from the overview', async () => {
    const { fetcher } = quotaFetch({
      overview: {
        incentive_quota_entitlements: [
          { display: { title: '每日签到赠送' }, end_time: 1799337960533, total_amount: '200', used_amount: '0' },
          { display: { title: '活动赠送额度' }, end_time: 1798646325413, total_amount: '400', used_amount: '10' },
        ],
      },
    })
    const result = await readDoubaoWebQuota('sessionid=s', { fetcher, retryDelayMs: 0 })
    expect(result.details?.map(entry => entry.name)).toEqual(['活动赠送额度', '每日签到赠送'])
    expect(result.details?.[0]).toMatchObject({
      remainingAmount: 390,
      usedAmount: 10,
      limitAmount: 400,
      expiresAt: '2026-12-30T15:58:45.413Z',
    })
  })

  it('retries a failing endpoint once and explains a summary that never arrives', async () => {
    const flaky = quotaFetch({ failSummaryTimes: 1 })
    const recovered = await readDoubaoWebQuota('sessionid=s', { fetcher: flaky.fetcher, retryDelayMs: 0 })
    expect(recovered.error).toBeUndefined()
    expect(recovered.groups).toHaveLength(1)

    const broken = quotaFetch({ failSummaryTimes: 2 })
    const failed = await readDoubaoWebQuota('sessionid=s', { fetcher: broken.fetcher, retryDelayMs: 0 })
    expect(failed.error).toContain('额度汇总暂时取不到')
    expect(failed.groups).toEqual([])
  })
})

describe('DoubaoQuotaService', () => {
  function serviceWith(dir: string, fetcher: typeof fetch): DoubaoQuotaService {
    return new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher })
  }

  it('answers unsupported + webAuth without a bound cookie and never touches the network', async () => {
    const dir = tempDir()
    const { fetcher, paths } = quotaFetch()
    const service = serviceWith(dir, fetcher)
    const { result } = await service.read('doubao')
    expect(result).toEqual({ agentId: 'doubao', status: 'unsupported', groups: [], webAuth: 'doubao' })
    expect(paths).toEqual([])
  })

  it('verifies a pasted cookie, persists it and then parses quota from it', async () => {
    const dir = tempDir()
    const { fetcher } = quotaFetch()
    const service = serviceWith(dir, fetcher)
    const status = await service.paste('sessionid=s; other=1')
    expect(status).toEqual({ state: 'verified' })
    const stored = JSON.parse(readFileSync(join(dir, DOUBAO_WEBCOOKIE_FILE), 'utf-8')) as Record<string, unknown>
    expect(stored.version).toBe(1)
    expect(stored.cookie).toContain('sessionid=s')
    const { result } = await service.read('doubao')
    expect(result.status).toBe('ok')
    expect(result.groups).toHaveLength(1)
    expect(result.webAuth).toBeUndefined()
  })

  it('refuses a pasted cookie without sessionid and does not write the credential file', async () => {
    const dir = tempDir()
    const { fetcher, paths } = quotaFetch()
    const service = serviceWith(dir, fetcher)
    const status = await service.paste('other=1')
    expect(status.state).toBe('failed')
    expect(status.message).toContain('sessionid')
    expect(existsSync(join(dir, DOUBAO_WEBCOOKIE_FILE))).toBe(false)
    expect(paths).toEqual([])
  })

  it('refuses to save a cookie whose verification fails', async () => {
    const dir = tempDir()
    const { fetcher } = quotaFetch({ expire: true })
    const service = serviceWith(dir, fetcher)
    const status = await service.paste('sessionid=old')
    expect(status.state).toBe('failed')
    expect(status.message).toContain('失效')
    expect(existsSync(join(dir, DOUBAO_WEBCOOKIE_FILE))).toBe(false)
  })

  it('reports an expired saved cookie as error + webAuth', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, DOUBAO_WEBCOOKIE_FILE), JSON.stringify({ version: 1, cookie: 'sessionid=old', savedAt: '2026-01-01T00:00:00Z' }))
    const { fetcher } = quotaFetch({ expire: true })
    const service = serviceWith(dir, fetcher)
    const { result } = await service.read('doubao')
    expect(result.status).toBe('error')
    expect(result.webAuth).toBe('doubao')
    expect(result.groups).toEqual([])
  })

  it('reports a failed credential write instead of pretending the paste succeeded', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'blocked'), 'not a directory')
    const { fetcher } = quotaFetch()
    const service = new DoubaoQuotaService({ cookiePath: join(dir, 'blocked', DOUBAO_WEBCOOKIE_FILE), fetcher })
    const status = await service.paste('sessionid=s')
    expect(status.state).toBe('failed')
    expect(status.message).toContain('无法保存')
  })

  it('clears a previous verified marker once the saved cookie is gone or expired', async () => {
    const dir = tempDir()
    let expire = false
    const base = quotaFetch()
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (expire && String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/passport/')) {
        return jsonResponse({ code: 13, data: { error_code: 13, description: '会话过期' } })
      }
      return base.fetcher(input, init)
    }) as typeof fetch
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher })
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    expire = true
    const { result } = await service.read('doubao')
    expect(result.status).toBe('error')
    expect(result.webAuth).toBe('doubao')
    expect(service.status()).toEqual({ state: 'idle' })
    rmSync(join(dir, DOUBAO_WEBCOOKIE_FILE))
    expect((await service.read('doubao')).result.webAuth).toBe('doubao')
    expect(service.status()).toEqual({ state: 'idle' })
  })

  it('passes the extra-package note and safe detail URL through to the usage result', async () => {
    const dir = tempDir()
    const { fetcher } = quotaFetch({
      summary: {
        ...summary,
        package_entitlement_groups: [{ id: 'pkg' }],
        quota_detail_url: 'https://www.doubao.com/member/quota-balance-detail?x=1',
      },
      overview: {
        incentive_quota_entitlements: [
          { display: { title: '活动赠送额度' }, end_time: 1798646325413, total_amount: '400', used_amount: '10' },
        ],
      },
    })
    const service = serviceWith(dir, fetcher)
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const { result } = await service.read('doubao')
    expect(result.status).toBe('ok')
    expect(result.message).toContain('额外额度包')
    expect(result.detailUrl).toBe('https://www.doubao.com/member/quota-balance-detail?x=1')
    expect(result.details?.map(entry => entry.name)).toEqual(['活动赠送额度'])
  })

  it('includes today\'s check-in summary in the quota read', async () => {
    const dir = tempDir()
    const { fetcher } = quotaFetch({
      overview: {}, checkin: {
        campaign_code: 'pc_incentive_task_mvp_v3',
        tasks: [{
          campaign_code: 'daily_signin',
          campaign_group_code: 'pc_incentive_task_mvp_v3',
          task_status: 3,
          daily_checkin: { checked_in_today: true, continuous_days: 42, last_checkin_date: '2026-12-30', reward: { reward_amount: 200 }, reward_status: 3 },
        }],
      },
    })
    const service = serviceWith(dir, fetcher)
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const { result } = await service.read('doubao')
    expect(result.status).toBe('ok')
    expect(result.checkin).toEqual({ state: 'checked', rewardAmount: 200, streak: 42, lastDate: '2026-12-30' })
  })

  it('omits the check-in field without failing the quota read when the detail endpoint breaks', async () => {
    const dir = tempDir()
    const base = quotaFetch()
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const href = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (href.includes('/alice/ug/campaign/v3/detail/')) return jsonResponse({ code: 500, data: { message: 'boom' } }, 500)
      return base.fetcher(input, init)
    }) as typeof fetch
    const service = serviceWith(dir, fetcher)
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const { result } = await service.read('doubao')
    expect(result.status).toBe('ok')
    expect(result.checkin).toBeUndefined()
    expect(result.groups).toHaveLength(1)
  })

  it('refuses to check in without a bound web cookie', async () => {
    const dir = tempDir()
    const runner = vi.fn()
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher: quotaFetch().fetcher, checkinRunner: runner })
    const result = await service.checkin()
    expect(result.state).toBe('failed')
    expect(result.message).toContain('网页授权')
    expect(runner).not.toHaveBeenCalled()
  })

  it('answers already when today is checked in, without opening a browser', async () => {
    const dir = tempDir()
    const runner = vi.fn()
    const { fetcher } = quotaFetch({
      checkin: {
        campaign_code: 'pc_incentive_task_mvp_v3',
        tasks: [{
          campaign_code: 'daily_signin',
          campaign_group_code: 'pc_incentive_task_mvp_v3',
          task_status: 3,
          daily_checkin: { checked_in_today: true, continuous_days: 42, reward: { reward_amount: 200 }, reward_status: 3 },
        }],
      },
    })
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher, checkinRunner: runner })
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    expect(await service.checkin()).toEqual({ state: 'already', rewardAmount: 200, message: '今天已经签到过了。' })
    expect(runner).not.toHaveBeenCalled()
  })

  it('reports inactive accounts as ineligible without opening a browser', async () => {
    const dir = tempDir()
    const runner = vi.fn()
    const { fetcher } = quotaFetch({ checkin: { campaign_code: 'pc_incentive_task_mvp_v3', tasks: [] } })
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher, checkinRunner: runner })
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const result = await service.checkin()
    expect(result.state).toBe('ineligible')
    expect(runner).not.toHaveBeenCalled()
  })

  it('treats reward failure as a stop even when the account reads as claimable', async () => {
    const dir = tempDir()
    const runner = vi.fn()
    const { fetcher } = quotaFetch({
      checkin: {
        campaign_code: 'pc_incentive_task_mvp_v3',
        tasks: [{
          campaign_code: 'daily_signin',
          campaign_group_code: 'pc_incentive_task_mvp_v3',
          task_status: 2,
          daily_checkin: { checked_in_today: false, reward: { reward_amount: 200 }, reward_status: 4 },
        }],
      },
    })
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher, checkinRunner: runner })
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const result = await service.checkin()
    expect(result.state).toBe('failed')
    expect(result.message).toContain('奖励发放异常')
    expect(runner).not.toHaveBeenCalled()
  })

  it('aborts an in-flight browser check-in on dispose and refuses new ones', async () => {
    const dir = tempDir()
    let seenSignal: AbortSignal | undefined
    const runner = vi.fn((_input: unknown, deps?: { signal?: AbortSignal }) => {
      seenSignal = deps?.signal
      return new Promise<{ state: 'failed'; message: string }>(resolve => {
        deps?.signal?.addEventListener('abort', () => { resolve({ state: 'failed', message: '签到已取消' }) }, { once: true })
      })
    })
    const { fetcher } = quotaFetch()
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher, checkinRunner: runner as never })
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const pending = service.checkin()
    await vi.waitFor(() => { expect(runner).toHaveBeenCalledTimes(1) })
    expect(seenSignal?.aborted).toBe(false)
    service.dispose()
    expect(seenSignal?.aborted).toBe(true)
    await expect(pending).resolves.toEqual({ state: 'failed', message: '签到已取消' })
    expect(await service.checkin()).toEqual({ state: 'failed', message: '插件已停止，无法签到。' })
  })

  it('runs one browser check-in for concurrent clicks only when the account is claimable', async () => {
    const dir = tempDir()
    let release: ((value: { state: 'claimed'; rewardAmount: number; message: string }) => void) | undefined
    const runner = vi.fn(() => new Promise<{ state: 'claimed'; rewardAmount: number; message: string }>(resolve => { release = resolve }))
    const { fetcher } = quotaFetch()
    const service = new DoubaoQuotaService({ cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE), fetcher, checkinRunner: runner })
    expect(await service.paste('sessionid=s')).toEqual({ state: 'verified' })
    const first = service.checkin()
    const second = service.checkin()
    await vi.waitFor(() => { expect(runner).toHaveBeenCalledTimes(1) })
    expect(runner.mock.calls[0]?.[0]).toMatchObject({ expectedUserId: '123', group: 'pc_incentive_task_mvp_v3' })
    expect(String(runner.mock.calls[0]?.[0]?.cookie ?? '')).toContain('sessionid')
    release?.({ state: 'claimed', rewardAmount: 200, message: '签到成功。' })
    expect(await first).toEqual({ state: 'claimed', rewardAmount: 200, message: '签到成功。' })
    expect(await second).toEqual({ state: 'claimed', rewardAmount: 200, message: '签到成功。' })
    expect(runner).toHaveBeenCalledTimes(1)
  })
})

class FakeChild extends EventEmitter {
  pid: number | undefined = undefined
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  stderr = new PassThrough()
  kill(): boolean {
    this.exitCode = 0
    return true
  }
}

class FakeSocket {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []
  closed = false
  send(data: string): void { this.sent.push(data) }
  close(): void { this.closed = true }
}

function flowHarness(options: { commitError?: string; timeoutMs?: number } = {}) {
  const dir = tempDir()
  const child = new FakeChild()
  const socket = new FakeSocket()
  const commits: string[] = []
  let spawns = 0
  const flow = new DoubaoWebAuthFlow({
    commit: async header => {
      commits.push(header)
      return options.commitError
    },
    browserPath: () => '/opt/chrome',
    spawner: (() => { spawns += 1; return child }) as unknown as typeof import('node:child_process').spawn,
    socketFactory: () => socket,
    stateDir: () => dir,
    pollMs: 5,
    timeoutMs: options.timeoutMs ?? 5_000,
    cdpTimeoutMs: 1_000,
  })
  return { dir, child, socket, commits, flow, spawns: () => spawns }
}

describe('DoubaoWebAuthFlow', () => {
  it('opens the browser, waits for the login cookie, commits it and cleans up', async () => {
    const { dir, child, socket, commits, flow } = flowHarness()
    expect((await flow.start()).state).toBe('pending')
    expect(readdirSync(dir).some(name => name.startsWith('doubao-web-auth-'))).toBe(true)
    child.stderr.write('DevTools listening on ws://127.0.0.1:9333/devtools/browser/abc\n')
    await vi.waitFor(() => { expect(socket.onopen).not.toBeNull() })
    socket.onopen?.()
    expect(socket.sent.length).toBeGreaterThan(0)
    socket.onmessage?.({ data: JSON.stringify({ id: 1, result: { cookies: [{ name: 'other', value: '1', domain: '.doubao.com' }] } }) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(commits).toEqual([])
    expect(flow.status().state).toBe('pending')
    socket.onmessage?.({
      data: JSON.stringify({
        id: 2,
        result: {
          cookies: [
            { name: 'sessionid', value: 's1', domain: '.doubao.com' },
            { name: 'x', value: 'y', domain: '.doubao.com' },
            { name: 'foreign', value: 'z', domain: '.example.com' },
          ],
        },
      }),
    })
    await vi.waitFor(() => { expect(flow.status().state).toBe('verified') })
    expect(commits).toEqual(['sessionid=s1; x=y'])
    expect(socket.closed).toBe(true)
    expect(readdirSync(dir)).toEqual([])
  })

  it('fails a cookie the verifier rejects', async () => {
    const { child, socket, flow } = flowHarness({ commitError: '豆包网页登录已失效，请重新授权。' })
    await flow.start()
    child.stderr.write('DevTools listening on ws://127.0.0.1:9333/devtools/browser/abc\n')
    await vi.waitFor(() => { expect(socket.onopen).not.toBeNull() })
    socket.onmessage?.({ data: JSON.stringify({ id: 1, result: { cookies: [{ name: 'sessionid', value: 's1', domain: '.doubao.com' }] } }) })
    await vi.waitFor(() => { expect(flow.status().state).toBe('failed') })
    expect(flow.status().message).toContain('失效')
  })

  it('reports browser-missing when no Chromium-family browser exists', async () => {
    const flow = new DoubaoWebAuthFlow({
      commit: async () => undefined,
      browserPath: () => undefined,
      env: {},
      platform: 'win32',
      exists: () => false,
      stateDir: () => tempDir(),
    })
    const status = await flow.start()
    expect(status.state).toBe('browser-missing')
    expect(status.message).toContain('浏览器')
  })

  it('cancels a pending flow, closes the socket and removes the temporary profile', async () => {
    const { dir, child, socket, flow } = flowHarness()
    await flow.start()
    child.stderr.write('DevTools listening on ws://127.0.0.1:9333/devtools/browser/abc\n')
    await vi.waitFor(() => { expect(socket.onopen).not.toBeNull() })
    expect(flow.cancel()).toEqual({ state: 'idle' })
    expect(socket.closed).toBe(true)
    expect(readdirSync(dir)).toEqual([])
  })

  it('fails when the browser exits before login and on timeout', async () => {
    const closed = flowHarness()
    await closed.flow.start()
    closed.child.emit('exit', 1, null)
    expect(closed.flow.status().state).toBe('failed')
    expect(closed.flow.status().message).toContain('浏览器已关闭')

    const timedOut = flowHarness({ timeoutMs: 25 })
    await timedOut.flow.start()
    await vi.waitFor(() => { expect(timedOut.flow.status().state).toBe('failed') })
    expect(timedOut.flow.status().message).toContain('超时')
    timedOut.flow.dispose()
  })

  it('keeps a single pending flow when start is called twice', async () => {
    const { flow, spawns } = flowHarness()
    expect((await flow.start()).state).toBe('pending')
    expect((await flow.start()).state).toBe('pending')
    expect(spawns()).toBe(1)
    flow.cancel()
  })

  it('sweeps stale temporary profiles and leaves fresh ones alone', async () => {
    const dir = tempDir()
    const stale = join(dir, 'doubao-web-auth-stale')
    const fresh = join(dir, 'doubao-web-auth-fresh')
    mkdirSync(stale)
    mkdirSync(fresh)
    const old = new Date(Date.now() - 31 * 60_000)
    utimesSync(stale, old, old)
    const child = new FakeChild()
    const flow = new DoubaoWebAuthFlow({
      commit: async () => undefined,
      browserPath: () => '/opt/chrome',
      spawner: (() => child) as unknown as typeof import('node:child_process').spawn,
      socketFactory: () => new FakeSocket(),
      stateDir: () => dir,
      pollMs: 5,
    })
    await flow.start()
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
    flow.cancel()
  })
})

describe('AgyUsageService doubao branch', () => {
  const doubao: AcpAgentDef = {
    id: 'doubao',
    title: 'Doubao',
    command: 'doubao',
    args: ['acp', 'serve'],
    env: {},
    cwd: '/w',
    allowedCwdRoots: ['/w'],
  }
  const okResult: AgentUsageResult = {
    agentId: 'doubao',
    status: 'ok',
    fetchedAt: 1,
    groups: [{ name: '订阅额度', buckets: [{ id: 'b', name: '豆包', window: 'daily', remainingFraction: 0.5 }] }],
  }

  it('routes doubao quota reads through the web quota seam', async () => {
    const service = new AgyUsageService({
      defOf: () => doubao,
      doubaoQuota: { read: async () => ({ result: okResult, cacheable: true }) },
    })
    await expect(service.get('doubao')).resolves.toEqual(okResult)
  })

  it('answers unsupported when the host has no doubao quota seam', async () => {
    const service = new AgyUsageService({ defOf: () => doubao })
    await expect(service.get('doubao')).resolves.toMatchObject({ status: 'unsupported', groups: [] })
  })

  it('keeps the last good doubao groups when a later read expires', async () => {
    let expired = false
    const service = new AgyUsageService({
      defOf: () => doubao,
      doubaoQuota: {
        read: async () => expired
          ? { result: { agentId: 'doubao', status: 'error', groups: [], message: 'expired', webAuth: 'doubao' }, cacheable: true }
          : { result: okResult, cacheable: true },
      },
    })
    await expect(service.get('doubao')).resolves.toEqual(okResult)
    expired = true
    const next = await service.get('doubao', true)
    expect(next.status).toBe('error')
    expect(next.webAuth).toBe('doubao')
    expect(next.groups).toEqual(okResult.groups)
    expect(next.fetchedAt).toBe(1)
  })
})

describe('buildAgentView doubao usage availability', () => {
  it('marks doubao agents usage-available so the nameplate opens the card', () => {
    const doubao: AcpAgentDef = { id: 'doubao', title: 'Doubao', command: 'doubao', args: ['acp', 'serve'], env: {}, cwd: '/w', allowedCwdRoots: ['/w'] }
    expect(buildAgentView(doubao, 'stopped', [], undefined, [], 60_000).usageAvailable).toBe(true)
    const pi: AcpAgentDef = { ...doubao, id: 'pi', command: 'pi-acp', args: [] }
    expect(buildAgentView(pi, 'stopped', [], undefined, [], 60_000).usageAvailable).toBeUndefined()
  })
})
