/**
 * Doubao account quota service: the credential file, the web quota read and
 * the authorization flow behind the composer nameplate card.
 *
 * Credentials live ONLY in `~/.dsh/dsh-ntr/doubao-webcookie.json` (mode 0600,
 * atomic temp-file rename, strict write — a failed write never reports
 * success). Doubao's CLI login is a device session and cannot read quota, so
 * this web cookie is a separate, explicitly authorized credential.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { AgentUsageResult, DoubaoCheckinActionResult, DoubaoQuotaAuthStatus, DoubaoQuotaAuthSurface } from '../protocol.ts'
import { readDoubaoCheckinStatus, readDoubaoWebQuota, type DoubaoQuotaReadResult } from './doubao-quota-client.ts'
import { runDoubaoCheckinInBrowser, type DoubaoCheckinBrowserDeps, type DoubaoCheckinBrowserInput } from './doubao-checkin-browser.ts'
import { DoubaoWebAuthFlow, type DoubaoWebAuthDeps } from './doubao-web-auth.ts'
import { pluginStateDir } from './state-paths.ts'

export const DOUBAO_WEBCOOKIE_FILE = 'doubao-webcookie.json'
const DOUBAO_WEBCOOKIE_VERSION = 1
/** Distinguishes overlapping saves in one host process (temp file names). */
let saveSequence = 0

/**
 * The Doubao per-model rate cache (倍率 tags), as far as this service needs
 * it: refresh on an explicit gesture. Absent in hosts/tests without the cache.
 */
export interface DoubaoModelRatesPort {
  refresh(input: { cookie: string; command?: string; env?: Record<string, string> }): Promise<void>
  /** Optional: tell the cache the host is going away. */
  dispose?(): void
}

export interface DoubaoQuotaServiceDeps {
  /** Override the credential file path (tests). Defaults under `pluginStateDir()`. */
  cookiePath?: string
  /** Injected fetch for the web quota read (tests). */
  fetcher?: typeof fetch
  /** Test seams forwarded to the browser authorization flow. */
  auth?: Partial<Pick<DoubaoWebAuthDeps, 'browserPath' | 'spawner' | 'socketFactory' | 'stateDir' | 'platform' | 'env' | 'exists' | 'pollMs' | 'timeoutMs' | 'cdpTimeoutMs' | 'now'>>
  /** Test seams for the browser check-in runner. */
  checkin?: Partial<DoubaoCheckinBrowserDeps>
  /** Injected runner override (tests); defaults to `runDoubaoCheckinInBrowser`. */
  checkinRunner?: (input: DoubaoCheckinBrowserInput, deps?: DoubaoCheckinBrowserDeps) => Promise<DoubaoCheckinActionResult>
  /** Doubao model-rate cache refreshed after a successful authorization / manual refresh. */
  modelRates?: DoubaoModelRatesPort
  /** The Doubao CLI program + env (roster lookup) for the cookie-commit rate refresh. */
  doubaoProgram?: () => { command?: string; env?: Record<string, string> } | undefined
}

export class DoubaoQuotaService implements DoubaoQuotaAuthSurface {
  private readonly cookiePath: string
  private readonly fetcher: typeof fetch
  private readonly auth: DoubaoWebAuthFlow
  private readonly checkinDeps: Partial<DoubaoCheckinBrowserDeps> | undefined
  private readonly checkinRunner: (input: DoubaoCheckinBrowserInput, deps?: DoubaoCheckinBrowserDeps) => Promise<DoubaoCheckinActionResult>
  private readonly modelRates: DoubaoModelRatesPort | undefined
  private readonly doubaoProgram: (() => { command?: string; env?: Record<string, string> } | undefined) | undefined
  private inflightCheckin?: Promise<DoubaoCheckinActionResult>
  private checkinAbort?: AbortController
  private disposed = false

  constructor(deps: DoubaoQuotaServiceDeps = {}) {
    this.cookiePath = deps.cookiePath ?? join(pluginStateDir(), DOUBAO_WEBCOOKIE_FILE)
    this.fetcher = deps.fetcher ?? fetch
    this.checkinDeps = deps.checkin
    this.checkinRunner = deps.checkinRunner ?? runDoubaoCheckinInBrowser
    this.modelRates = deps.modelRates
    this.doubaoProgram = deps.doubaoProgram
    this.auth = new DoubaoWebAuthFlow({
      commit: cookieHeader => this.commitCookie(cookieHeader),
      stateDir: () => dirname(this.cookiePath),
      ...deps.auth,
    })
  }

  /**
   * One quota read for an agent. Without a bound web cookie the answer is
   * `unsupported` + `webAuth: 'doubao'` so the card offers the authorization
   * gesture; an expired web session is `error` + the same marker.
   */
  async read(
    agentId: string,
    options: { refresh?: boolean; command?: string; env?: Record<string, string> } = {},
  ): Promise<{ result: AgentUsageResult; cacheable: boolean }> {
    const cookie = this.loadCookie()
    if (cookie === undefined) {
      this.auth.clearVerified()
      return {
        result: { agentId, status: 'unsupported', groups: [], webAuth: 'doubao' },
        cacheable: true,
      }
    }
    const outcome = await this.readCookie(cookie)
    if (outcome.error !== undefined) {
      if (outcome.signIn === 'expired') {
        this.auth.clearVerified()
        return {
          result: { agentId, status: 'error', groups: [], message: '豆包网页登录已失效，请重新授权。', webAuth: 'doubao' },
          cacheable: true,
        }
      }
      return { result: { agentId, status: 'error', groups: [], message: outcome.error }, cacheable: true }
    }
    // The explicit refresh gesture (usage card 刷新, model-list probe) also
    // re-reads the per-model 倍率 tags; a plain cached read never does.
    if (options.refresh === true) {
      this.refreshModelRates(
        options.command === undefined
          ? this.doubaoProgram?.()
          : { command: options.command, ...(options.env === undefined ? {} : { env: options.env }) },
      )
    }
    return {
      result: {
        agentId,
        status: 'ok',
        fetchedAt: Date.now(),
        groups: outcome.groups,
        ...(outcome.note === undefined ? {} : { message: outcome.note }),
        ...(outcome.detailUrl === undefined ? {} : { detailUrl: outcome.detailUrl }),
        ...(outcome.details === undefined ? {} : { details: outcome.details }),
        ...(outcome.checkin === undefined ? {} : { checkin: outcome.checkin }),
      },
      cacheable: true,
    }
  }

  start(): Promise<DoubaoQuotaAuthStatus> { return this.auth.start() }
  status(): DoubaoQuotaAuthStatus { return this.auth.status() }
  cancel(): DoubaoQuotaAuthStatus { return this.auth.cancel() }
  paste(cookie: string): Promise<DoubaoQuotaAuthStatus> { return this.auth.submitCookie(cookie) }

  /**
   * One explicit user-gesture check-in. Re-verifies via the read-only API that
   * the account is `claimable` before opening any browser, runs single-flight,
   * and delegates the actual click to the guarded browser runner.
   */
  checkin(): Promise<DoubaoCheckinActionResult> {
    if (this.disposed) return Promise.resolve({ state: 'failed', message: '插件已停止，无法签到。' })
    this.inflightCheckin ??= this.runCheckin().finally(() => { this.inflightCheckin = undefined })
    return this.inflightCheckin
  }

  private async runCheckin(): Promise<DoubaoCheckinActionResult> {
    const cookie = this.loadCookie()
    if (cookie === undefined) return { state: 'failed', message: '请先完成豆包网页授权，再进行签到。' }
    const abort = new AbortController()
    this.checkinAbort = abort
    try {
      const pre = await readDoubaoCheckinStatus(cookie, { fetcher: this.fetcher, signal: abort.signal })
      if (pre.error !== undefined || pre.info === undefined) {
        return { state: 'failed', message: `${pre.error ?? '暂时读不到签到状态'}（未执行签到）` }
      }
      if (pre.info.rewardFailed === true) {
        return { state: 'failed', message: '豆包记录签到奖励发放异常，请在官方页面查看。' }
      }
      if (pre.info.state === 'checked') {
        return {
          state: 'already',
          ...(pre.info.rewardAmount === undefined ? {} : { rewardAmount: pre.info.rewardAmount }),
          message: '今天已经签到过了。',
        }
      }
      if (pre.info.state !== 'claimable') {
        return {
          state: 'ineligible',
          message: pre.info.state === 'inactive'
            ? '当前账号没有投放每日签到活动。'
            : '今日签到暂不可领取（按账号投放或未满足条件），未执行签到。',
        }
      }
      const browserDeps: DoubaoCheckinBrowserDeps = {
        stateDir: () => dirname(this.cookiePath),
        ...this.checkinDeps,
        signal: abort.signal,
      }
      try {
        return await this.checkinRunner({ cookie, expectedUserId: pre.uid, group: pre.group }, browserDeps)
      } catch (error) {
        return { state: 'failed', message: String(error instanceof Error ? error.message : error).slice(0, 240) || '签到失败。' }
      }
    } finally {
      if (this.checkinAbort === abort) this.checkinAbort = undefined
    }
  }

  dispose(): void {
    this.disposed = true
    this.checkinAbort?.abort()
    this.auth.dispose()
    this.modelRates?.dispose?.()
  }

  /**
   * Re-read the Doubao model-rate table in the background (best effort; never
   * throws and never delays the caller). Needs the saved web cookie; the CLI
   * program supplies the device id the model-menu read requires.
   */
  refreshModelRates(target?: { command?: string; env?: Record<string, string> }): void {
    if (this.modelRates === undefined || this.disposed) return
    const cookie = this.loadCookie()
    if (cookie === undefined) return
    void this.modelRates.refresh({
      cookie,
      ...(target?.command === undefined ? {} : { command: target.command }),
      ...(target?.env === undefined ? {} : { env: target.env }),
    }).catch(() => {})
  }

  private async readCookie(cookie: string): Promise<DoubaoQuotaReadResult> {
    try {
      return await readDoubaoWebQuota(cookie, { fetcher: this.fetcher })
    } catch (error) {
      return { groups: [], error: String(error instanceof Error ? error.message : error).slice(0, 300) }
    }
  }

  /** Verify a freshly captured cookie and persist it only when the quota read succeeds. */
  private async commitCookie(cookieHeader: string): Promise<string | undefined> {
    const outcome = await this.readCookie(cookieHeader)
    if (outcome.error !== undefined) {
      return outcome.signIn === 'expired' ? '豆包网页登录已失效，请重新授权。' : outcome.error
    }
    if (!this.saveCookie(cookieHeader)) return '无法保存豆包网页凭据，请检查状态目录写入权限。'
    // A freshly authorized web cookie also unlocks the model-menu 倍率 read.
    this.refreshModelRates(this.doubaoProgram?.())
    return undefined
  }

  private loadCookie(): string | undefined {
    try {
      if (!existsSync(this.cookiePath)) return undefined
      const parsed = JSON.parse(readFileSync(this.cookiePath, 'utf-8')) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
      const record = parsed as Record<string, unknown>
      if (record.version !== DOUBAO_WEBCOOKIE_VERSION) return undefined
      const cookie = typeof record.cookie === 'string' ? record.cookie.trim() : ''
      return cookie === '' ? undefined : cookie
    } catch {
      return undefined
    }
  }

  private saveCookie(cookieHeader: string): boolean {
    saveSequence += 1
    const temp = `${this.cookiePath}.${String(process.pid)}.${String(saveSequence)}.tmp`
    try {
      mkdirSync(dirname(this.cookiePath), { recursive: true })
      writeFileSync(
        temp,
        JSON.stringify({ version: DOUBAO_WEBCOOKIE_VERSION, cookie: cookieHeader, savedAt: new Date().toISOString() }, null, 2),
        { encoding: 'utf-8', mode: 0o600 },
      )
      renameSync(temp, this.cookiePath)
      return true
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* best effort */ }
      return false
    }
  }
}
