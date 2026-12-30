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

import type { AgentUsageResult, DoubaoQuotaAuthStatus, DoubaoQuotaAuthSurface } from '../protocol.ts'
import { readDoubaoWebQuota, type DoubaoQuotaReadResult } from './doubao-quota-client.ts'
import { DoubaoWebAuthFlow, type DoubaoWebAuthDeps } from './doubao-web-auth.ts'
import { pluginStateDir } from './state-paths.ts'

export const DOUBAO_WEBCOOKIE_FILE = 'doubao-webcookie.json'
const DOUBAO_WEBCOOKIE_VERSION = 1
/** Distinguishes overlapping saves in one host process (temp file names). */
let saveSequence = 0

export interface DoubaoQuotaServiceDeps {
  /** Override the credential file path (tests). Defaults under `pluginStateDir()`. */
  cookiePath?: string
  /** Injected fetch for the web quota read (tests). */
  fetcher?: typeof fetch
  /** Test seams forwarded to the browser authorization flow. */
  auth?: Partial<Pick<DoubaoWebAuthDeps, 'browserPath' | 'spawner' | 'socketFactory' | 'stateDir' | 'platform' | 'env' | 'exists' | 'pollMs' | 'timeoutMs' | 'cdpTimeoutMs' | 'now'>>
}

export class DoubaoQuotaService implements DoubaoQuotaAuthSurface {
  private readonly cookiePath: string
  private readonly fetcher: typeof fetch
  private readonly auth: DoubaoWebAuthFlow

  constructor(deps: DoubaoQuotaServiceDeps = {}) {
    this.cookiePath = deps.cookiePath ?? join(pluginStateDir(), DOUBAO_WEBCOOKIE_FILE)
    this.fetcher = deps.fetcher ?? fetch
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
  async read(agentId: string): Promise<{ result: AgentUsageResult; cacheable: boolean }> {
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
    return {
      result: {
        agentId,
        status: 'ok',
        fetchedAt: Date.now(),
        groups: outcome.groups,
        ...(outcome.note === undefined ? {} : { message: outcome.note }),
        ...(outcome.detailUrl === undefined ? {} : { detailUrl: outcome.detailUrl }),
        ...(outcome.details === undefined ? {} : { details: outcome.details }),
      },
      cacheable: true,
    }
  }

  start(): Promise<DoubaoQuotaAuthStatus> { return this.auth.start() }
  status(): DoubaoQuotaAuthStatus { return this.auth.status() }
  cancel(): DoubaoQuotaAuthStatus { return this.auth.cancel() }
  paste(cookie: string): Promise<DoubaoQuotaAuthStatus> { return this.auth.submitCookie(cookie) }
  dispose(): void { this.auth.dispose() }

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
