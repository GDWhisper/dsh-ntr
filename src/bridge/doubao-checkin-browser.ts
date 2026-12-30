/**
 * Safe Doubao daily check-in via an owned throwaway headless browser.
 *
 * Why not HTTP: Doubao's claim is two-step (`landing/report` then
 * `landing/checkin`) with a page-SDK dynamic signature. Calling `landing/checkin`
 * directly fails (`710010702`) and has been observed to CONSUME the day's grant
 * anyway. So this module never calls a write endpoint itself: it opens the
 * official activity page in a throwaway profile, lets the official page SDK
 * build and sign requests, clicks the unique official 「立即签到」 button once
 * with CDP native mouse events, lets AT MOST ONE matching claim request through,
 * and verifies both the claim response and a subsequent activity read.
 *
 * Ported from `dsh-doubao-dock` (MIT, `Jensen0925/dsh-doubao-dock`), whose flow
 * was verified against two real accounts on 2026-12-02.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import {
  DOUBAO_CHECKIN_CLAIM_PATH,
  DOUBAO_CHECKIN_DETAIL_PATH,
  DOUBAO_CHECKIN_GROUP,
  DOUBAO_CHECKIN_PAGE_URL,
  DOUBAO_CHECKIN_UA_MARKER,
  doubaoCheckinButtonExpression,
  doubaoCheckinIdentityExpression,
  doubaoCookieHeader,
  doubaoCookiesFromHeader,
  hasDoubaoLoginCookie,
  parseDoubaoCheckinClaim,
  parseDoubaoCheckinDetail,
  type DoubaoDailyTaskSummary,
} from '../impl.ts'
import type { DoubaoCheckinActionResult } from '../protocol.ts'
import { killProcessTree, trackAgentChild } from './process.ts'
import { findDoubaoBrowser, type DoubaoCdpSocket, type DoubaoCdpSocketFactory } from './doubao-web-auth.ts'
import { pluginStateDir } from './state-paths.ts'

export const DOUBAO_CHECKIN_TIMEOUT_MS = 90_000
const ORIGIN = 'https://www.doubao.com'
const PAGE_PATH = '/pc/agent-explore'
const PROFILE_PREFIX = 'doubao-checkin-'
const STARTUP_TIMEOUT_MS = 20_000
const PAGE_READY_TIMEOUT_MS = 10_000
const MAX_RESPONSE_BODY = 2_000_000

export interface DoubaoCheckinBrowserDeps {
  browserPath?: () => string | undefined
  spawner?: typeof spawn
  socketFactory?: DoubaoCdpSocketFactory
  stateDir?: () => string
  timeoutMs?: number
  pollMs?: number
  /** External cancellation (host disposal); aborts the run and closes the browser. */
  signal?: AbortSignal
}

export interface DoubaoCheckinBrowserInput {
  cookie: string
  expectedUserId: string
  group?: string
}

class CheckinFailure extends Error {
  constructor(readonly kind: string, message: string) {
    super(message)
    this.name = 'CheckinFailure'
  }
}

const UNCONFIRMED_ADVICE = '请先在豆包官方页面核对签到和奖励结果，再决定是否重试，勿直接重复提交。'

function unconfirmed(): CheckinFailure {
  return new CheckinFailure('unconfirmed', `尚未确认签到及奖励结果。${UNCONFIRMED_ADVICE}`)
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function defaultSocketFactory(url: string): DoubaoCdpSocket {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket
  if (typeof Ctor !== 'function') throw new CheckinFailure('protocol', '当前 Node 版本没有内置 WebSocket。')
  return new Ctor(url) as DoubaoCdpSocket
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => { })
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      error => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
    if (signal.aborted) onAbort()
  })
}

/** Minimal CDP client over one WebSocket with flat target sessions. */
class CdpClient {
  onEvent: ((method: string, params: Record<string, unknown>, sessionId?: string) => void) | undefined
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (reason: unknown) => void }>()
  private closed = false

  constructor(private readonly socket: DoubaoCdpSocket) {
    socket.onmessage = event => {
      try {
        const frame = JSON.parse(String(event.data)) as {
          id?: number
          method?: string
          params?: Record<string, unknown>
          sessionId?: string
          result?: Record<string, unknown>
          error?: { message?: string }
        }
        if (typeof frame.id === 'number') {
          const entry = this.pending.get(frame.id)
          if (entry === undefined) return
          this.pending.delete(frame.id)
          if (frame.error !== undefined) entry.reject(new Error(frame.error.message ?? 'CDP error'))
          else entry.resolve(frame.result ?? {})
          return
        }
        if (typeof frame.method === 'string') this.onEvent?.(frame.method, frame.params ?? {}, frame.sessionId)
      } catch { /* ignore malformed frame */ }
    }
    socket.onclose = () => { this.markClosed(new Error('CDP socket closed')) }
    socket.onerror = () => { this.markClosed(new Error('CDP socket error')) }
  }

  private markClosed(error: Error): void {
    if (this.closed) return
    this.closed = true
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }

  get isOpen(): boolean {
    return !this.closed
  }

  open(signal: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(new Error('CDP socket already closed'))
    return new Promise<void>((resolve, reject) => {
      const previousOpen = this.socket.onopen
      const timer = setTimeout(() => reject(new Error('CDP socket open timed out')), 10_000)
      timer.unref?.()
      this.socket.onopen = () => {
        clearTimeout(timer)
        previousOpen?.()
        resolve()
      }
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true })
    })
  }

  call(method: string, params: Record<string, unknown> = {}, sessionId?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('CDP socket closed'))
    this.nextId += 1
    const id = this.nextId
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }))
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
    return signal === undefined ? promise : abortable(promise, signal)
  }

  close(): void {
    this.markClosed(new Error('CDP closed by caller'))
    try { this.socket.close() } catch { /* best effort */ }
  }
}

interface BrowserHandle {
  child: ChildProcess
  profileDir: string
  cdp: CdpClient
  sessionId: string
  targetId: string
  close(): Promise<void>
}

async function launchBrowser(input: { browserPath: string; profileRoot: string; spawner: typeof spawn; socketFactory: DoubaoCdpSocketFactory; signal: AbortSignal }): Promise<BrowserHandle> {
  mkdirSync(input.profileRoot, { recursive: true, mode: 0o700 })
  const profileDir = mkdtempSync(join(input.profileRoot, PROFILE_PREFIX))
  let child: ChildProcess | undefined
  let cdp: CdpClient | undefined
  let spawnFailed = false
  let closing: Promise<void> | undefined

  const removeProfile = async (): Promise<void> => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      try {
        rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        return
      } catch { /* Windows browser handles can lag behind exit */ }
      await delay(200, undefined, { ref: false })
    }
  }

  const close = (): Promise<void> => {
    closing ??= (async () => {
      if (cdp !== undefined) {
        await Promise.race([
          cdp.call('Browser.close').catch(() => { }),
          new Promise(resolve => { const t = setTimeout(resolve, 1_500); t.unref?.() }),
        ])
        cdp.close()
      }
      const current = child
      if (current !== undefined && current.exitCode === null && current.signalCode === null) {
        if (process.platform === 'win32' && current.pid !== undefined) {
          killProcessTree(current.pid)
        } else {
          try { process.kill(-current.pid!, 'SIGKILL') } catch { try { current.kill('SIGKILL') } catch { /* gone */ } }
        }
      }
      await removeProfile()
    })()
    return closing
  }

  try {
    chmodSync(profileDir, 0o700)
    const spawned = (input.spawner ?? spawn)(input.browserPath, [
      '--headless=new',
      '--window-size=1280,900',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      'about:blank',
    ], { stdio: 'ignore', windowsHide: true, shell: false, detached: process.platform !== 'win32' })
    child = spawned
    trackAgentChild(spawned)
    spawned.once('exit', () => { if (process.platform !== 'win32') spawnFailed = true })
    spawned.once('error', () => { spawnFailed = true })

    let wsUrl: string | undefined
    const deadline = Date.now() + STARTUP_TIMEOUT_MS
    while (!spawnFailed && Date.now() < deadline && wsUrl === undefined) {
      input.signal.throwIfAborted()
      try {
        const [port, path] = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/)
        const portNumber = Number(port)
        if (/^\d+$/.test(port ?? '') && portNumber > 0 && portNumber < 65536 && /^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(path ?? '')) {
          wsUrl = `ws://127.0.0.1:${String(portNumber)}${path}`
        }
      } catch { /* port file not written yet */ }
      if (wsUrl === undefined) await delay(100, undefined, { ref: false })
    }
    if (wsUrl === undefined) throw new CheckinFailure('browser-start', '独立签到浏览器未能启动，请检查浏览器后重试。')

    cdp = new CdpClient(input.socketFactory(wsUrl))
    await cdp.open(input.signal)
    const targets = await abortable(cdp.call('Target.getTargets', {}, undefined, input.signal), input.signal)
    const infos = Array.isArray(targets.targetInfos) ? targets.targetInfos.map(record) : []
    let page = infos.find(row => row?.type === 'page' && row.url === 'about:blank') ?? infos.find(row => row?.type === 'page')
    if (page?.targetId === undefined || typeof page.targetId !== 'string') {
      const created = await abortable(cdp.call('Target.createTarget', { url: 'about:blank' }, undefined, input.signal), input.signal)
      if (typeof created.targetId === 'string') page = { targetId: created.targetId }
    }
    if (page === undefined || typeof page.targetId !== 'string') {
      throw new CheckinFailure('browser-start', '无法定位独立签到页面。')
    }
    const targetId = page.targetId
    const attached = await abortable(cdp.call('Target.attachToTarget', { targetId, flatten: true }, undefined, input.signal), input.signal)
    if (typeof attached.sessionId !== 'string') throw new CheckinFailure('protocol', '无法连接独立签到页面。')
    return { child: spawned, profileDir, cdp, sessionId: attached.sessionId, targetId, close }
  } catch (error) {
    await close().catch(() => { })
    throw error
  }
}

function assertBusiness(httpStatus: number | undefined, envelope: Record<string, unknown>, phase: string): void {
  const code = num(envelope.code ?? envelope.error_code)
  if (httpStatus === 401 || httpStatus === 403 || code === 13 || code === 710012001) {
    throw new CheckinFailure('expired', '豆包网页登录已失效，请重新授权。')
  }
  if (code === 710022004) throw new CheckinFailure('risk', '豆包要求人机验证，请先在官方页完成验证后再试。')
  if (httpStatus === 429) throw new CheckinFailure('rate-limited', '豆包暂时限制了请求频率，请稍后再试。')
  if (httpStatus !== 200 || (code !== 0 && code !== 200)) {
    const codeText = code !== undefined ? `（上游码 ${String(code)}）` : ''
    throw new CheckinFailure('upstream', `${phase}失败${codeText}。`)
  }
}

/**
 * Run exactly one explicit check-in claim in a fresh headless browser profile.
 * Never retries a claim automatically; any uncertainty after a forwarded claim
 * returns a message telling the user to verify on the official page first.
 */
export async function runDoubaoCheckinInBrowser(
  input: DoubaoCheckinBrowserInput,
  deps: DoubaoCheckinBrowserDeps = {},
): Promise<DoubaoCheckinActionResult> {
  const expectedUserId = input.expectedUserId.trim()
  if (expectedUserId === '' || expectedUserId.length > 200 || /[\u0000-\u001f\u007f]/.test(expectedUserId)) {
    return { state: 'failed', message: '当前网页会话缺少稳定的账号身份，请重新授权后再试。' }
  }
  const cookies = doubaoCookiesFromHeader(input.cookie)
  if (!hasDoubaoLoginCookie(cookies)) {
    return { state: 'failed', message: '当前没有可用的豆包网页登录 Cookie，请先完成网页授权。' }
  }
  const browserPath = deps.browserPath?.() ?? findDoubaoBrowser()
  if (browserPath === undefined) {
    return { state: 'failed', message: '没有找到可用的浏览器（Chrome / Edge / Chromium / Brave），请去豆包官方页手动签到。' }
  }

  const group = input.group !== undefined && input.group !== '' ? input.group : DOUBAO_CHECKIN_GROUP
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new CheckinFailure('timeout', '等待豆包签到页面超时。')) }, deps.timeoutMs ?? DOUBAO_CHECKIN_TIMEOUT_MS)
  timer.unref?.()
  const externalSignal = deps.signal
  const onExternalAbort = (): void => { controller.abort(new CheckinFailure('aborted', '签到已取消')) }
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) onExternalAbort()
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const signal = controller.signal

  let handle: BrowserHandle | undefined
  let failure: CheckinFailure | undefined
  let finished = false
  let armed = false
  let forwarded = 0
  let sequence = 0
  let claimNetworkId: string | undefined
  let verified: DoubaoCheckinActionResult | undefined
  interface TrackedRequest {
    kind: 'activity' | 'claim'
    order: number
    httpStatus?: number
    responseOrder?: number
    parsed?: boolean
    task?: DoubaoDailyTaskSummary
    hasTask?: boolean
    payload?: Record<string, unknown>
  }
  const requests = new Map<string, TrackedRequest>()

  try {
    handle = await launchBrowser({
      browserPath,
      profileRoot: (deps.stateDir ?? pluginStateDir)(),
      spawner: deps.spawner ?? spawn,
      socketFactory: deps.socketFactory ?? defaultSocketFactory,
      signal,
    })
    const runtime = handle
    const cdp = runtime.cdp
    const call = (method: string, params: Record<string, unknown> = {}, page = true): Promise<Record<string, unknown>> =>
      abortable(cdp.call(method, params, page ? runtime.sessionId : undefined), signal)
    const check = (): void => {
      signal.throwIfAborted()
      if (failure !== undefined) throw failure
      if (!cdp.isOpen) throw new CheckinFailure('closed', '独立签到浏览器已退出，未能确认签到结果。')
    }
    const launchTask = (task: Promise<void>): void => {
      void task.catch(error => {
        if (finished) return
        if (error instanceof CheckinFailure) failure ??= error
        else failure ??= unconfirmed()
      })
    }

    cdp.onEvent = (method, params, sessionId) => {
      if (finished || signal.aborted) return
      sequence += 1
      if (
        (method === 'Target.targetDestroyed' && params.targetId === runtime.targetId)
        || (method === 'Target.detachedFromTarget' && params.sessionId === runtime.sessionId)
      ) {
        failure ??= new CheckinFailure('closed', '独立签到页面已关闭，未能确认签到结果。')
        return
      }
      if (sessionId !== runtime.sessionId) return

      if (method === 'Fetch.requestPaused' && typeof params.requestId === 'string') {
        const requestId = params.requestId
        const request = record(params.request)
        let valid = false
        try {
          const url = new URL(String(request?.url))
          const body = record(JSON.parse(String(request?.postData ?? '')))
          valid = url.origin === ORIGIN && url.pathname === DOUBAO_CHECKIN_CLAIM_PATH && request?.method === 'POST' && body?.scene === group
        } catch { /* malformed body: never forward */ }
        const networkId = typeof params.networkId === 'string' ? params.networkId : undefined
        if (valid && armed && forwarded === 0 && networkId !== undefined && !signal.aborted) {
          armed = false
          forwarded += 1
          claimNetworkId = networkId
          launchTask(call('Fetch.continueRequest', { requestId }).then(() => { }))
        } else {
          // Any second, unarmed or malformed claim is blocked at the browser boundary.
          if (forwarded === 0) failure ??= unconfirmed()
          launchTask(call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).then(() => { }).catch(() => { }))
        }
        return
      }

      const request = record(params.request)
      if (method === 'Network.requestWillBeSent' && typeof params.requestId === 'string' && request?.method === 'POST') {
        try {
          const url = new URL(String(request.url))
          if (url.origin !== ORIGIN) return
          const body = record(JSON.parse(String(request.postData ?? '')))
          if (url.pathname === DOUBAO_CHECKIN_DETAIL_PATH && body?.campaign_group_code === group) {
            requests.set(params.requestId, { kind: 'activity', order: sequence })
          } else if (url.pathname === DOUBAO_CHECKIN_CLAIM_PATH && body?.scene === group) {
            requests.set(params.requestId, { kind: 'claim', order: sequence })
          }
        } catch { /* ignore non-JSON or unrelated requests */ }
        return
      }
      if (typeof params.requestId !== 'string') return
      const entry = requests.get(params.requestId)
      if (entry === undefined) return

      if (method === 'Network.responseReceived') {
        entry.httpStatus = num(record(params.response)?.status)
        entry.responseOrder = sequence
        return
      }
      if (method === 'Network.loadingFailed') {
        if (entry.kind === 'claim' && params.requestId === claimNetworkId) failure ??= unconfirmed()
        return
      }
      if (method !== 'Network.loadingFinished') return
      if (entry.kind === 'claim' && params.requestId !== claimNetworkId) return

      launchTask((async () => {
        const bodyResult = await call('Network.getResponseBody', { requestId: params.requestId })
        if (finished) return
        const raw = typeof bodyResult.body === 'string' ? bodyResult.body : ''
        if (raw.length > MAX_RESPONSE_BODY) throw unconfirmed()
        let parsed: unknown
        try {
          parsed = JSON.parse(bodyResult.base64Encoded === true ? Buffer.from(raw, 'base64').toString('utf8') : raw)
        } catch {
          throw unconfirmed()
        }
        const envelope = record(parsed)
        if (envelope === undefined) throw unconfirmed()
        assertBusiness(entry.httpStatus, envelope, entry.kind === 'claim' ? '提交签到' : '读取签到活动')
        entry.payload = envelope
        if (entry.kind === 'activity') {
          const detail = parseDoubaoCheckinDetail(envelope.data)
          if (detail === undefined || detail.group !== group) throw unconfirmed()
          entry.task = detail.task
          entry.hasTask = detail.task !== undefined
        }
        entry.parsed = true
      })())
    }

    await call('Page.enable')
    await call('Runtime.enable')
    await call('Network.enable', { maxTotalBufferSize: 10_000_000, maxResourceBufferSize: 2_000_000, enableDurableMessages: true })
    await call('Fetch.enable', { patterns: [{ urlPattern: `${ORIGIN}${DOUBAO_CHECKIN_CLAIM_PATH}*`, requestStage: 'Request' }] })

    // Inject session cookies scoped to `.doubao.com` (host-only cookies bounce the page).
    const cdpCookies = cookies.map(item => ({
      name: item.name,
      value: item.value,
      domain: '.doubao.com',
      path: '/',
      secure: true,
      httpOnly: !/(?:csrf|xsrf)/i.test(item.name) && /^(?:session|sid|uid|passport)/i.test(item.name),
      sameSite: 'Lax',
    }))
    await call('Network.setCookies', { cookies: cdpCookies })

    const evaluate = async (expression: string): Promise<Record<string, unknown>> => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
      if (result.exceptionDetails !== undefined) throw new CheckinFailure('page', '无法读取豆包官方页面，请在浏览器中检查。')
      return record(record(result.result)?.value) ?? {}
    }

    const waitForPage = async (): Promise<boolean> => {
      const deadline = Date.now() + PAGE_READY_TIMEOUT_MS
      for (;;) {
        check()
        let wrongPage = false
        try {
          const state = await evaluate(`({ready:document.readyState!=='loading',activityPage:location.origin===${JSON.stringify(ORIGIN)}&&location.pathname===${JSON.stringify(PAGE_PATH)},wrongOrigin:location.href!=='about:blank'&&(location.origin!==${JSON.stringify(ORIGIN)}||location.pathname!==${JSON.stringify(PAGE_PATH)})})`)
          if (state.ready === true && state.activityPage === true) return true
          wrongPage = state.ready === true && state.wrongOrigin === true
        } catch (error) {
          if (Date.now() >= deadline || signal.aborted) throw error
        }
        if (Date.now() >= deadline) {
          if (wrongPage) return false
          throw new CheckinFailure('navigation', '豆包活动页面未能打开，请检查网络后重试。')
        }
        await delay(deps.pollMs ?? 100, undefined, { signal, ref: false })
      }
    }

    const navigate = async (): Promise<void> => {
      const result = await call('Page.navigate', { url: DOUBAO_CHECKIN_PAGE_URL })
      if (result.errorText !== undefined || !await waitForPage()) {
        throw new CheckinFailure('navigation', '豆包活动页面未能正常打开（发生跳转或加载失败），已停止签到。')
      }
    }

    const identity = async (): Promise<boolean> => {
      check()
      const result = await evaluate(doubaoCheckinIdentityExpression(10_000))
      if (result.timedOut === true || result.networkError === true) throw new CheckinFailure('network', '读取豆包账号信息超时或网络失败。')
      if (result.wrongOrigin === true) return false
      assertBusiness(num(result.httpStatus), result, '核验签到账号')
      const actual = String(result.userId ?? '').trim()
      if (actual === '' || actual === '0') throw new CheckinFailure('expired', '豆包未确认当前登录账号，请重新授权网页 Cookie。')
      if (actual !== expectedUserId) {
        throw new CheckinFailure('account-mismatch', '独立浏览器中的账号与当前绑定账号不一致，已停止签到。')
      }
      return true
    }

    const latestActivity = (afterOrder = 0): TrackedRequest | undefined =>
      [...requests.values()].filter(entry => entry.kind === 'activity' && entry.parsed === true && entry.order > afterOrder).at(-1)

    await navigate()
    // Match desktop UA while preserving the renderer's real Client Hints.
    const version = await call('Browser.getVersion', {}, false)
    const baseUa = typeof version.userAgent === 'string' ? version.userAgent : ''
    if (baseUa === '' || /[\r\n]/.test(baseUa)) throw new CheckinFailure('protocol', '无法读取独立浏览器版本信息。')
    const uaMetaResult = await evaluate(`(async()=>{const data=navigator.userAgentData;if(!data||typeof data.getHighEntropyValues!=='function')return null;const high=await data.getHighEntropyValues(['architecture','bitness','model','platformVersion','fullVersionList','wow64']);return{brands:data.brands,platform:data.platform,mobile:data.mobile,...high}})()`)
    const cleanUa = `${baseUa.replace(/\s*Samantha(?:Doubao|Cici|Dola)(?:Work)?\/[^\s]+/g, '').replace(/\bHeadlessChrome\//g, 'Chrome/')} ${DOUBAO_CHECKIN_UA_MARKER}`
    const brands = Array.isArray(uaMetaResult?.brands)
      ? uaMetaResult.brands.map(record).filter((row): row is { brand: string; version: string } => typeof row?.brand === 'string' && typeof row.version === 'string')
      : undefined
    const fullVersionList = Array.isArray(uaMetaResult?.fullVersionList)
      ? uaMetaResult.fullVersionList.map(record).filter((row): row is { brand: string; version: string } => typeof row?.brand === 'string' && typeof row.version === 'string')
      : undefined
    const uaMetadata = brands !== undefined && brands.length > 0 && fullVersionList !== undefined && fullVersionList.length > 0
      ? {
        brands,
        fullVersionList,
        platform: String(uaMetaResult?.platform ?? 'Windows'),
        platformVersion: String(uaMetaResult?.platformVersion ?? '15.0.0'),
        architecture: String(uaMetaResult?.architecture ?? 'x86'),
        model: '',
        mobile: false,
        bitness: String(uaMetaResult?.bitness ?? '64'),
        wow64: uaMetaResult?.wow64 === true,
      }
      : undefined
    await call('Emulation.setUserAgentOverride', {
      userAgent: cleanUa,
      acceptLanguage: 'zh-CN,zh;q=0.9',
      ...(uaMetadata === undefined ? {} : { userAgentMetadata: uaMetadata }),
    })
    for (const [id, entry] of requests) {
      if (entry.kind === 'activity') requests.delete(id)
    }
    await navigate()
    if (!await identity()) throw new CheckinFailure('page-changed', '豆包活动页面跳转到了其他页面，已停止签到。')

    const readTaskFromPage = async (afterOrder = 0): Promise<DoubaoDailyTaskSummary | undefined | 'inactive'> => {
      const deadline = Date.now() + 25_000
      for (;;) {
        check()
        const entry = latestActivity(afterOrder)
        if (entry !== undefined) return entry.hasTask === true ? entry.task : 'inactive'
        if (Date.now() >= deadline) throw new CheckinFailure('page-timeout', '豆包活动页没有及时返回签到活动状态。')
        await delay(deps.pollMs ?? 100, undefined, { signal, ref: false })
      }
    }

    const taskResult = (task: DoubaoDailyTaskSummary | undefined | 'inactive'): DoubaoCheckinActionResult | undefined => {
      if (task === 'inactive' || task === undefined) return { state: 'ineligible', message: '这个账号当前没有可领取的每日签到活动。' }
      if (task.info.rewardFailed === true) return { state: 'failed', message: '豆包记录签到奖励发放异常，请在官方页面查看。' }
      if (task.checkedInToday) return { state: 'already', ...(task.info.rewardAmount === undefined ? {} : { rewardAmount: task.info.rewardAmount }), message: '今天已经签到过了。' }
      return undefined
    }

    let task = await readTaskFromPage()
    const settledBefore = taskResult(task)
    if (settledBefore !== undefined) {
      verified = settledBefore
      return verified
    }

    let pageRecoveryUsed = false
    const recoverPage = async (): Promise<DoubaoCheckinActionResult | undefined> => {
      if (pageRecoveryUsed) throw new CheckinFailure('page-changed', '豆包活动页反复跳转，已停止签到。')
      pageRecoveryUsed = true
      const markerOrder = sequence
      await navigate()
      if (!await identity()) throw new CheckinFailure('page-changed', '豆包活动页身份核验未通过。')
      const refreshed = await readTaskFromPage(markerOrder)
      return taskResult(refreshed)
    }

    let clickPosition: { x: number; y: number } | undefined
    while (clickPosition === undefined) {
      check()
      const candidate = await evaluate(doubaoCheckinButtonExpression(false, PAGE_PATH))
      if (candidate.wrongOrigin === true) {
        const recovered = await recoverPage()
        if (recovered !== undefined) { verified = recovered; return verified }
        continue
      }
      if (typeof candidate.count === 'number' && candidate.count > 1) {
        throw new CheckinFailure('button', `页面上有 ${String(candidate.count)} 个「立即签到」按钮，无法唯一确认，已停止签到。`)
      }
      if (candidate.count !== 1) {
        await delay(deps.pollMs ?? 100, undefined, { signal, ref: false })
        continue
      }
      if (!await identity()) {
        const recovered = await recoverPage()
        if (recovered !== undefined) { verified = recovered; return verified }
        continue
      }
      const point = await evaluate(doubaoCheckinButtonExpression(true, PAGE_PATH))
      if (point.wrongOrigin === true) {
        const recovered = await recoverPage()
        if (recovered !== undefined) { verified = recovered; return verified }
        continue
      }
      if (point.blocked === true || point.count !== 1 || typeof point.x !== 'number' || typeof point.y !== 'number') {
        throw new CheckinFailure('button', '无法确认官方签到按钮的可点击位置，已停止签到。')
      }
      clickPosition = { x: point.x, y: point.y }
    }

    // Last gate before the only click: re-read latest activity state, skip if already done.
    const beforeClick = taskResult(await readTaskFromPage())
    if (beforeClick !== undefined) {
      verified = beforeClick
      return verified
    }

    armed = true
    const { x, y } = clickPosition
    check()
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    check()
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    check()
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })

    for (;;) {
      check()
      const claim = claimNetworkId === undefined ? undefined : requests.get(claimNetworkId)
      if (claim?.parsed === true && claim.payload !== undefined) {
        const outcome = parseDoubaoCheckinClaim(claim.payload)
        if (outcome.kind === 'reward-failed') {
          throw new CheckinFailure('reward-failed', '豆包已记录签到，但签到奖励发放失败，请在官方页面查看。')
        }
        if (outcome.kind !== 'claimed' && outcome.kind !== 'already') throw unconfirmed()
        const confirmed = latestActivity(claim.responseOrder ?? Number.MAX_SAFE_INTEGER)
        if (confirmed !== undefined) {
          if (confirmed.task === undefined || !confirmed.task.checkedInToday || confirmed.task.info.rewardFailed === true) throw unconfirmed()
          if (!await identity()) throw unconfirmed()
          verified = {
            state: outcome.kind === 'already' ? 'already' : 'claimed',
            ...(outcome.rewardAmount !== undefined ? { rewardAmount: outcome.rewardAmount } : {}),
            ...(outcome.kind === 'claimed' ? { message: '签到成功。' } : { message: '今天已经签到过了。' }),
          }
          return verified
        }
      }
      await delay(deps.pollMs ?? 100, undefined, { signal, ref: false })
    }
  } catch (error) {
    const failureKind = error instanceof CheckinFailure ? error.kind : undefined
    const baseMessage = error instanceof Error ? error.message : String(error)
    const reason = failureKind === 'aborted' ? '签到已取消' : failureKind === undefined ? '独立浏览器签到未完成。' : baseMessage.slice(0, 200)
    const message = forwarded > 0
      ? `${reason}（请求已发出）${UNCONFIRMED_ADVICE}`
      : `${reason}${forwarded === 0 && failureKind !== 'ineligible' ? '（尚未提交领取请求）' : ''}`
    return { state: 'failed', message }
  } finally {
    finished = true
    armed = false
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
    if (handle !== undefined) {
      handle.cdp.onEvent = undefined
      try {
        await handle.close()
      } catch { /* cleanup is best effort; verified result above is never downgraded */ }
    }
  }
}
