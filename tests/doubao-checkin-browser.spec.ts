import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { runDoubaoCheckinInBrowser } from '../src/bridge/doubao-checkin-browser.ts'
import type { DoubaoCdpSocket } from '../src/bridge/doubao-web-auth.ts'
import { DOUBAO_CHECKIN_GROUP } from '../src/impl.ts'

const ORIGIN = 'https://www.doubao.com'
const DETAIL_URL = `${ORIGIN}/alice/ug/campaign/v3/detail/`
const CLAIM_URL = `${ORIGIN}/alice/ug/campaign/landing/checkin`
const COOKIE = 'sessionid=s'

const activityBody = (checkedToday: boolean, streak = 42) => ({
  code: 0,
  data: {
    campaign_code: DOUBAO_CHECKIN_GROUP,
    tasks: [{
      campaign_code: 'daily_signin',
      campaign_group_code: DOUBAO_CHECKIN_GROUP,
      task_status: checkedToday ? 3 : 2,
      daily_checkin: {
        checked_in_today: checkedToday,
        continuous_days: streak,
        last_checkin_date: '2026-12-30',
        reward: { reward_amount: 200 },
        reward_status: 3,
      },
    }],
  },
})

interface Scenario {
  userId?: string
  initialChecked?: boolean
  buttonCount?: number
  probeBlocked?: boolean
  claimBody?: unknown
  confirmActivity?: boolean
  emitActivity?: boolean
  secondClaim?: boolean
  autoPaused?: boolean
}

class FakeSocket implements DoubaoCdpSocket {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: (() => void) | null = null
  readonly methods: string[] = []
  readonly bodies = new Map<string, unknown>()
  readonly continueRequests: string[] = []
  readonly failedRequests: string[] = []
  readonly mouseEvents: string[] = []
  readonly uaOverrides: Array<Record<string, unknown>> = []
  private seq = 0
  private activitySeq = 0
  private navigations = 0
  private claimForwarded = false
  private pausedNetworkId = 'net-1'
  private closed = false

  constructor(private readonly scenario: Scenario) {}

  open(): void {
    queueMicrotask(() => this.onopen?.())
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    queueMicrotask(() => this.onclose?.())
  }

  private respond(id: number, result: Record<string, unknown>): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id, result }) }))
  }

  private event(method: string, params: Record<string, unknown>): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ method, params, sessionId: 'S1' }) }))
  }

  private emitActivity(checkedToday: boolean): void {
    this.activitySeq += 1
    const requestId = `act-${String(this.activitySeq)}`
    this.bodies.set(requestId, activityBody(checkedToday))
    this.event('Network.requestWillBeSent', {
      requestId,
      request: { url: DETAIL_URL, method: 'POST', postData: JSON.stringify({ campaign_group_code: DOUBAO_CHECKIN_GROUP }) },
    })
    this.event('Network.responseReceived', { requestId, response: { status: 200 } })
    this.event('Network.loadingFinished', { requestId })
  }

  private emitClaim(networkId: string): void {
    this.claimForwarded = true
    const requestId = networkId
    this.bodies.set(requestId, this.scenario.claimBody ?? { code: 0, data: { checked_in: true, idempotent: false, reward_status: 3, reward_amount: 200 } })
    this.event('Network.requestWillBeSent', {
      requestId,
      request: { url: CLAIM_URL, method: 'POST', postData: JSON.stringify({ scene: DOUBAO_CHECKIN_GROUP }) },
    })
    this.event('Network.responseReceived', { requestId, response: { status: 200 } })
    this.event('Network.loadingFinished', { requestId })
    if (this.scenario.confirmActivity !== false) this.emitActivity(true)
  }

  send(data: string): void {
    const frame = JSON.parse(data) as { id: number; method: string; params?: Record<string, unknown>; sessionId?: string }
    this.methods.push(frame.method)
    const params = frame.params ?? {}
    switch (frame.method) {
      case 'Target.getTargets':
        this.respond(frame.id, { targetInfos: [{ type: 'page', targetId: 'T1', url: 'about:blank' }] })
        return
      case 'Target.attachToTarget':
        this.respond(frame.id, { sessionId: 'S1' })
        return
      case 'Browser.getVersion':
        this.respond(frame.id, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/147.0.0.0 Safari/537.36' })
        return
      case 'Network.getResponseBody': {
        const requestId = String(params.requestId ?? '')
        const body = this.bodies.get(requestId)
        this.respond(frame.id, { body: JSON.stringify(body ?? {}), base64Encoded: false })
        return
      }
      case 'Page.navigate': {
        this.respond(frame.id, {})
        this.navigations += 1
        if (this.scenario.emitActivity !== false) this.emitActivity(this.scenario.initialChecked === true)
        return
      }
      case 'Runtime.evaluate': {
        const expression = String(params.expression ?? '')
        if (expression.includes('getHighEntropyValues')) {
          this.respond(frame.id, {
            result: {
              value: {
                brands: [{ brand: 'Chromium', version: '147' }],
                fullVersionList: [{ brand: 'Chromium', version: '147.0.0.0' }],
                platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false,
              },
            },
          })
          return
        }
        if (expression.includes('document.readyState')) {
          this.respond(frame.id, { result: { value: { ready: true, activityPage: true, wrongOrigin: false } } })
          return
        }
        if (expression.includes('/passport/account/info/v2/')) {
          this.respond(frame.id, { result: { value: { httpStatus: 200, code: 0, userId: this.scenario.userId ?? '100' } } })
          return
        }
        if (expression.includes('立即签到')) {
          if (expression.includes('scrollIntoView')) {
            this.respond(frame.id, { result: { value: this.scenario.probeBlocked === true ? { blocked: true } : { count: 1, x: 120, y: 340 } } })
          } else {
            this.respond(frame.id, { result: { value: { count: this.scenario.buttonCount ?? 1 } } })
          }
          return
        }
        this.respond(frame.id, { result: { value: {} } })
        return
      }
      case 'Emulation.setUserAgentOverride':
        this.uaOverrides.push(params)
        this.respond(frame.id, {})
        return
      case 'Input.dispatchMouseEvent': {
        const type = String(params.type ?? '')
        this.mouseEvents.push(type)
        this.respond(frame.id, {})
        if (type === 'mouseReleased') {
          if (this.scenario.autoPaused !== false) {
            this.seq += 1
            this.pausedNetworkId = 'net-1'
            this.event('Fetch.requestPaused', {
              requestId: 'fetch-1',
              networkId: this.pausedNetworkId,
              request: { url: CLAIM_URL, method: 'POST', postData: JSON.stringify({ scene: DOUBAO_CHECKIN_GROUP }) },
            })
            if (this.scenario.secondClaim === true) {
              this.event('Fetch.requestPaused', {
                requestId: 'fetch-2',
                networkId: 'net-2',
                request: { url: CLAIM_URL, method: 'POST', postData: JSON.stringify({ scene: DOUBAO_CHECKIN_GROUP }) },
              })
            }
          }
        }
        return
      }
      case 'Fetch.continueRequest':
        this.continueRequests.push(String(params.requestId ?? ''))
        this.respond(frame.id, {})
        if (params.requestId === 'fetch-1' && !this.claimForwarded) this.emitClaim(this.pausedNetworkId)
        return
      case 'Fetch.failRequest':
        this.failedRequests.push(String(params.requestId ?? ''))
        this.respond(frame.id, {})
        return
      case 'Browser.close':
        this.respond(frame.id, {})
        this.close()
        return
      default:
        this.respond(frame.id, {})
    }
  }
}

class FakeChild extends EventEmitter {
  // Never a real OS pid range: this fake must never trip a real kill path.
  pid = 2_147_483_647
  exitCode: number | null = 0
  signalCode: NodeJS.Signals | null = null
  killCalls = 0
  kill(): boolean {
    this.killCalls += 1
    this.exitCode = 0
    return true
  }
}

function harness(scenario: Scenario) {
  const stateDir = mkdtempSync(join(tmpdir(), 'doubao-checkin-test-'))
  const socket = new FakeSocket(scenario)
  const child = new FakeChild()
  const spawner = vi.fn((_command: string, args: readonly string[]) => {
    const dirArg = args.find(arg => arg.startsWith('--user-data-dir='))
    const dir = dirArg?.slice('--user-data-dir='.length) ?? ''
    writeFileSync(join(dir, 'DevToolsActivePort'), '9222\n/devtools/browser/abc-123\n')
    queueMicrotask(() => socket.open())
    return child
  })
  const run = (overrides: Partial<{ timeoutMs: number; signal: AbortSignal }> = {}) => runDoubaoCheckinInBrowser(
    { cookie: COOKIE, expectedUserId: '3270421414161499', group: DOUBAO_CHECKIN_GROUP },
    {
      browserPath: () => 'C:/fake/chrome.exe',
      spawner: spawner as unknown as typeof import('node:child_process').spawn,
      socketFactory: () => socket,
      stateDir: () => stateDir,
      pollMs: 2,
      timeoutMs: overrides.timeoutMs ?? 5_000,
      ...(overrides.signal === undefined ? {} : { signal: overrides.signal }),
    },
  )
  return { stateDir, socket, child, spawner, run }
}

const cleanup: string[] = []
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('runDoubaoCheckinInBrowser', () => {
  it('clicks once with native mouse events, forwards exactly one claim, confirms and cleans up', async () => {
    const h = harness({ userId: '3270421414161499' })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result).toEqual({ state: 'claimed', rewardAmount: 200, message: '签到成功。' })
    expect(h.socket.continueRequests).toEqual(['fetch-1'])
    expect(h.socket.failedRequests).toEqual([])
    expect(h.socket.mouseEvents).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
    expect(h.socket.uaOverrides).toHaveLength(1)
    const ua = String(h.socket.uaOverrides[0]?.userAgent ?? '')
    expect(ua).toContain('SamanthaDoubao/2.38.18')
    expect(ua).not.toContain('HeadlessChrome')
    expect(readdirSync(h.stateDir).filter(name => name.startsWith('doubao-checkin-'))).toEqual([])
    expect(h.child.killCalls).toBe(0)
  })

  it('never clicks when today is already checked in', async () => {
    const h = harness({ userId: '3270421414161499', initialChecked: true })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result.state).toBe('already')
    expect(result.rewardAmount).toBe(200)
    expect(h.socket.mouseEvents).toEqual([])
    expect(h.socket.continueRequests).toEqual([])
  })

  it('stops before clicking when the browser account differs from the bound account', async () => {
    const h = harness({ userId: '999' })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result.state).toBe('failed')
    expect(result.message).toContain('账号')
    expect(h.socket.mouseEvents).toEqual([])
    expect(h.socket.continueRequests).toEqual([])
  })

  it('blocks a second claim request while the first verified claim still succeeds', async () => {
    const h = harness({ userId: '3270421414161499', secondClaim: true })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result.state).toBe('claimed')
    expect(h.socket.continueRequests).toEqual(['fetch-1'])
    expect(h.socket.failedRequests).toEqual(['fetch-2'])
  })

  it('fails safely when several 立即签到 buttons are visible (no click)', async () => {
    const h = harness({ userId: '3270421414161499', buttonCount: 2 })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result.state).toBe('failed')
    expect(result.message).toContain('2')
    expect(h.socket.mouseEvents).toEqual([])
  })

  it('fails safely when the button hit test is blocked', async () => {
    const h = harness({ userId: '3270421414161499', probeBlocked: true })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result.state).toBe('failed')
    expect(h.socket.mouseEvents).toEqual([])
  })

  it('reports unconfirmed advice when a forwarded claim gets no confirmation', async () => {
    const h = harness({ userId: '3270421414161499', confirmActivity: false })
    cleanup.push(h.stateDir)
    const result = await h.run({ timeoutMs: 150 })
    expect(result.state).toBe('failed')
    expect(h.socket.continueRequests).toEqual(['fetch-1'])
    expect(result.message).toContain('请求已发出')
    expect(result.message).toContain('核对')
  })

  it('times out before any claim without sending a request', async () => {
    const h = harness({ userId: '3270421414161499', emitActivity: false })
    cleanup.push(h.stateDir)
    const result = await h.run({ timeoutMs: 80 })
    expect(result.state).toBe('failed')
    expect(result.message).toContain('尚未提交领取请求')
    expect(h.socket.continueRequests).toEqual([])
    expect(h.socket.mouseEvents).toEqual([])
  })

  it('reports a rejected upstream claim without retrying', async () => {
    const h = harness({ userId: '3270421414161499', claimBody: { code: 710010702, data: {} } })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result.state).toBe('failed')
    expect(h.socket.continueRequests).toEqual(['fetch-1'])
    expect(result.message).toContain('请求已发出')
  })

  it('handles idempotent replay as already checked in', async () => {
    const h = harness({
      userId: '3270421414161499',
      claimBody: { code: 0, data: { checked_in: true, idempotent: true, reward_status: 3, reward_amount: 200 } },
    })
    cleanup.push(h.stateDir)
    const result = await h.run()
    expect(result).toMatchObject({ state: 'already', rewardAmount: 200 })
  })

  it('honours an external abort signal without waiting for the timeout', async () => {
    const h = harness({ userId: '3270421414161499', emitActivity: false })
    cleanup.push(h.stateDir)
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 30)
    const started = Date.now()
    const result = await h.run({ timeoutMs: 5_000, signal: abort.signal })
    expect(result.state).toBe('failed')
    expect(Date.now() - started).toBeLessThan(3_000)
    expect(h.socket.continueRequests).toEqual([])
  })

  it('fails without launching anything when the cookie has no login session', async () => {
    const h = harness({})
    cleanup.push(h.stateDir)
    const result = await runDoubaoCheckinInBrowser(
      { cookie: 'other=1', expectedUserId: '1', group: DOUBAO_CHECKIN_GROUP },
      { browserPath: () => 'C:/fake/chrome.exe', spawner: h.spawner as unknown as typeof import('node:child_process').spawn, socketFactory: () => h.socket, stateDir: () => h.stateDir, pollMs: 2 },
    )
    expect(result.state).toBe('failed')
    expect(h.spawner).not.toHaveBeenCalled()
  })
})
