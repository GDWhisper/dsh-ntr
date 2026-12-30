/**
 * Doubao web-session authorization flow.
 *
 * Opens a THROWAWAY Chromium-family browser profile at the Doubao website,
 * waits for the user to sign in, reads the `.doubao.com` cookies over the
 * DevTools protocol (loopback only, `--remote-debugging-port=0`) and hands the
 * cookie header to the injected verifier, which also persists it. The user's
 * own browser profile is never read or written; the browser is closed and the
 * temporary profile removed as soon as the flow settles (verified, failed,
 * cancelled or timed out).
 *
 * The flow is single-flight per host: `start()` while pending returns the
 * current snapshot, `cancel()` closes the browser, `submitCookie()` is the
 * paste fallback for a machine without a usable browser.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import {
  DOUBAO_BROWSER_COMMANDS,
  DOUBAO_WEB_LOGIN_URL,
  doubaoBrowserCandidates,
  doubaoCookieHeader,
  doubaoCookiesFromHeader,
  hasDoubaoLoginCookie,
  isDoubaoDomain,
} from '../impl.ts'
import type { DoubaoQuotaAuthState, DoubaoQuotaAuthStatus } from '../protocol.ts'
import { findExecutable, killProcessTree, trackAgentChild } from './process.ts'
import { pluginStateDir } from './state-paths.ts'

export const DOUBAO_WEB_AUTH_TIMEOUT_MS = 300_000
export const DOUBAO_WEB_AUTH_POLL_MS = 1_500
export const DOUBAO_WEB_AUTH_CDP_TIMEOUT_MS = 20_000
const STALE_PROFILE_AGE_MS = 30 * 60_000
const PROFILE_PREFIX = 'doubao-web-auth-'
const STDERR_BUFFER_MAX = 8_192

/** Minimal DevTools socket surface the flow needs (a browser `WebSocket` satisfies it). */
export interface DoubaoCdpSocket {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: (() => void) | null
  send(data: string): void
  close(): void
}

export type DoubaoCdpSocketFactory = (url: string) => DoubaoCdpSocket

export interface DoubaoWebAuthDeps {
  /**
   * Verify one captured cookie header and persist it on success; resolves to a
   * user-readable error message, or `undefined` when the cookie was accepted.
   */
  commit(cookieHeader: string): Promise<string | undefined>
  /** Override the browser lookup (tests). */
  browserPath?: () => string | undefined
  spawner?: typeof spawn
  socketFactory?: DoubaoCdpSocketFactory
  stateDir?: () => string
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  exists?: (path: string) => boolean
  pollMs?: number
  timeoutMs?: number
  cdpTimeoutMs?: number
  now?: () => number
}

function defaultSocketFactory(url: string): DoubaoCdpSocket {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket
  if (typeof Ctor !== 'function') throw new Error('当前 Node 版本没有内置 WebSocket')
  return new Ctor(url) as DoubaoCdpSocket
}

/** Find a Chromium-family browser for the throwaway web-login profile. */
export function findDoubaoBrowser(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  const override = env.DSH_NTR_DOUBAO_BROWSER?.trim()
  if (override !== undefined && override !== '' && exists(override)) return override
  for (const candidate of doubaoBrowserCandidates(platform, env)) {
    if (exists(candidate)) return candidate
  }
  if (platform !== 'win32') {
    for (const name of DOUBAO_BROWSER_COMMANDS) {
      const found = findExecutable(name)
      if (found !== undefined) return found
    }
  }
  return undefined
}

interface CdpCookie {
  name?: unknown
  value?: unknown
  domain?: unknown
}

function isCdpCookie(value: unknown): value is CdpCookie & { name: string; value: string; domain: string } {
  if (typeof value !== 'object' || value === null) return false
  const row = value as CdpCookie
  return typeof row.name === 'string' && typeof row.value === 'string' && typeof row.domain === 'string'
}

export class DoubaoWebAuthFlow {
  private phase: DoubaoQuotaAuthState = 'idle'
  private message?: string
  /** Bumped whenever a pending flow is superseded (cancel / new start / dispose). */
  private generation = 0
  private child?: ChildProcess
  private profileDir?: string
  private socket?: DoubaoCdpSocket
  private pollTimer?: ReturnType<typeof setTimeout>
  private timeoutTimer?: ReturnType<typeof setTimeout>
  private cdpTimer?: ReturnType<typeof setTimeout>
  private stderrBuffer = ''
  private nextCdpId = 1
  private cdpConnected = false
  private committing = false

  constructor(private readonly deps: DoubaoWebAuthDeps) {}

  status(): DoubaoQuotaAuthStatus {
    return { state: this.phase, ...(this.message === undefined ? {} : { message: this.message }) }
  }

  async start(): Promise<DoubaoQuotaAuthStatus> {
    if (this.phase === 'pending') return this.status()
    this.cleanup()
    const generation = (this.generation += 1)
    const browser = this.deps.browserPath?.()
      ?? findDoubaoBrowser(this.deps.env, this.deps.platform, this.deps.exists)
    if (browser === undefined) {
      this.phase = 'browser-missing'
      this.message = '没有找到可用的浏览器（Chrome / Edge / Chromium / Brave），可以改为粘贴网页 Cookie。'
      return this.status()
    }
    const root = (this.deps.stateDir ?? pluginStateDir)()
    try {
      mkdirSync(root, { recursive: true })
      this.sweepStaleProfiles(root)
      this.profileDir = mkdtempSync(join(root, PROFILE_PREFIX))
    } catch (error) {
      this.phase = 'failed'
      this.message = `无法创建临时浏览器目录：${String(error)}`.slice(0, 300)
      return this.status()
    }
    this.phase = 'pending'
    this.message = undefined
    const spawner = this.deps.spawner ?? spawn
    let child: ChildProcess
    try {
      child = spawner(browser, [
        `--user-data-dir=${this.profileDir}`,
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        DOUBAO_WEB_LOGIN_URL,
      ], { stdio: ['ignore', 'ignore', 'pipe'], shell: false, windowsHide: false })
    } catch (error) {
      this.fail(`无法启动浏览器：${String(error)}`)
      return this.status()
    }
    this.child = child
    trackAgentChild(child)
    child.stderr?.on('data', (chunk: Buffer | string) => { this.onStderr(String(chunk), generation) })
    child.once('error', error => {
      if (this.isCurrent(generation)) this.fail(`无法启动浏览器：${String(error)}`)
    })
    child.once('exit', () => {
      if (this.isCurrent(generation)) this.fail('浏览器已关闭，未完成授权。')
    })
    const timeoutMs = this.deps.timeoutMs ?? DOUBAO_WEB_AUTH_TIMEOUT_MS
    this.timeoutTimer = setTimeout(() => {
      if (this.isCurrent(generation)) this.fail('授权超时，请重试。')
    }, timeoutMs)
    this.timeoutTimer.unref?.()
    const cdpTimeoutMs = this.deps.cdpTimeoutMs ?? DOUBAO_WEB_AUTH_CDP_TIMEOUT_MS
    this.cdpTimer = setTimeout(() => {
      if (!this.isCurrent(generation) || this.cdpConnected) return
      this.fail('浏览器没有开启调试端口，无法读取登录 Cookie。')
    }, cdpTimeoutMs)
    this.cdpTimer.unref?.()
    return this.status()
  }

  cancel(): DoubaoQuotaAuthStatus {
    if (this.phase === 'pending') {
      this.generation += 1
      this.phase = 'idle'
      this.message = undefined
      this.cleanup()
    }
    return this.status()
  }

  /** Paste fallback: validate a hand-copied cookie header, verify and persist it. */
  async submitCookie(text: string): Promise<DoubaoQuotaAuthStatus> {
    if (this.phase === 'pending') return this.status()
    const cookies = doubaoCookiesFromHeader(text)
    if (!hasDoubaoLoginCookie(cookies)) {
      this.phase = 'failed'
      this.message = 'Cookie 里没有 sessionid，请复制完整的豆包网页 Cookie。'
      return this.status()
    }
    const generation = (this.generation += 1)
    const error = await this.deps.commit(doubaoCookieHeader(cookies)).catch((reason: unknown) => String(reason))
    if (this.generation !== generation) return this.status()
    if (error === undefined) {
      this.phase = 'verified'
      this.message = undefined
    } else {
      this.phase = 'failed'
      this.message = error.slice(0, 300)
    }
    return this.status()
  }

  /** Host teardown: close the browser and remove its temporary profile. */
  dispose(): void {
    this.generation += 1
    this.cleanup()
  }

  /**
   * Drop a previous success marker when the credential is gone or expired, so
   * the next status probe offers authorization again instead of stranding the
   * card on the terminal `verified` state.
   */
  clearVerified(): void {
    if (this.phase !== 'verified') return
    this.phase = 'idle'
    this.message = undefined
  }

  private isCurrent(generation: number): boolean {
    return this.generation === generation && this.phase === 'pending'
  }

  private onStderr(chunk: string, generation: number): void {
    this.stderrBuffer = (this.stderrBuffer + chunk).slice(-STDERR_BUFFER_MAX)
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(this.stderrBuffer)
    if (match === null) return
    this.stderrBuffer = ''
    if (!this.isCurrent(generation) || this.cdpConnected) return
    this.connectCdp(match[1], generation)
  }

  private connectCdp(url: string, generation: number): void {
    this.cdpConnected = true
    if (this.cdpTimer !== undefined) {
      clearTimeout(this.cdpTimer)
      this.cdpTimer = undefined
    }
    const factory = this.deps.socketFactory ?? defaultSocketFactory
    let socket: DoubaoCdpSocket
    try {
      socket = factory(url)
    } catch (error) {
      this.fail(`无法连接浏览器调试端口：${String(error)}`)
      return
    }
    this.socket = socket
    socket.onopen = () => {
      if (!this.isCurrent(generation)) return
      this.requestCookies()
      this.armPoll(generation)
    }
    socket.onmessage = event => {
      if (this.isCurrent(generation)) void this.onCdpMessage(event.data, generation)
    }
    socket.onerror = () => {
      if (this.isCurrent(generation)) this.fail('无法读取浏览器 Cookie。')
    }
    socket.onclose = () => {
      if (this.isCurrent(generation)) this.fail('浏览器调试连接已关闭。')
    }
  }

  private armPoll(generation: number): void {
    if (!this.isCurrent(generation)) return
    const pollMs = this.deps.pollMs ?? DOUBAO_WEB_AUTH_POLL_MS
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined
      if (!this.isCurrent(generation)) return
      this.requestCookies()
      this.armPoll(generation)
    }, pollMs)
    this.pollTimer.unref?.()
  }

  private requestCookies(): void {
    try {
      this.socket?.send(JSON.stringify({ id: this.nextCdpId++, method: 'Storage.getCookies' }))
    } catch {
      this.fail('无法读取浏览器 Cookie。')
    }
  }

  private async onCdpMessage(data: unknown, generation: number): Promise<void> {
    if (this.committing) return
    let parsed: unknown
    try {
      parsed = JSON.parse(String(data))
    } catch {
      return
    }
    if (typeof parsed !== 'object' || parsed === null) return
    const result = (parsed as { result?: { cookies?: unknown } }).result
    if (result === undefined || !Array.isArray(result.cookies)) return
    const doubao = result.cookies
      .filter(isCdpCookie)
      .filter(cookie => isDoubaoDomain(cookie.domain))
    if (!hasDoubaoLoginCookie(doubao)) return
    const header = doubaoCookieHeader(doubao)
    if (header === '') return
    this.committing = true
    const error = await this.deps.commit(header).catch((reason: unknown) => String(reason))
    if (!this.isCurrent(generation)) return
    if (error === undefined) {
      this.phase = 'verified'
      this.message = undefined
      this.cleanup()
      return
    }
    this.fail(error)
  }

  private fail(message: string): void {
    this.phase = 'failed'
    this.message = message.slice(0, 300)
    this.cleanup()
  }

  private cleanup(): void {
    if (this.pollTimer !== undefined) { clearTimeout(this.pollTimer); this.pollTimer = undefined }
    if (this.timeoutTimer !== undefined) { clearTimeout(this.timeoutTimer); this.timeoutTimer = undefined }
    if (this.cdpTimer !== undefined) { clearTimeout(this.cdpTimer); this.cdpTimer = undefined }
    this.committing = false
    this.cdpConnected = false
    this.stderrBuffer = ''
    const socket = this.socket
    this.socket = undefined
    if (socket !== undefined) {
      try { socket.close() } catch { /* best effort */ }
    }
    const child = this.child
    this.child = undefined
    if (child !== undefined) {
      const pid = child.pid
      if (pid !== undefined && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') killProcessTree(pid)
        else {
          try { child.kill('SIGTERM') } catch { /* already gone */ }
        }
      }
    }
    const dir = this.profileDir
    this.profileDir = undefined
    if (dir !== undefined) this.removeProfile(dir, child)
  }

  /**
   * Remove the throwaway profile once the browser has let go of it. A Windows
   * browser killed with `taskkill /T /F` keeps its file handles for a moment
   * after the kill is issued, so a single immediate `rmSync` can miss files
   * and leave the profile behind; retry until the browser exits, then back
   * off until the directory is gone (the stale sweep covers the rest).
   */
  private removeProfile(dir: string, child?: ChildProcess): void {
    let attempts = 0
    const attempt = (): void => {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        return
      } catch { /* still held by the exiting browser */ }
      attempts += 1
      if (attempts > 20) return
      const timer = setTimeout(attempt, 500)
      timer.unref?.()
    }
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      attempt()
      child.once('exit', attempt)
      const fallback = setTimeout(attempt, 2_000)
      fallback.unref?.()
      return
    }
    attempt()
  }

  /** Remove temporary profiles a killed host left behind (older than 30 minutes). */
  private sweepStaleProfiles(root: string): void {
    const now = (this.deps.now ?? Date.now)()
    let entries: string[]
    try {
      entries = readdirSync(root)
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.startsWith(PROFILE_PREFIX)) continue
      const path = join(root, entry)
      try {
        if (now - statSync(path).mtimeMs < STALE_PROFILE_AGE_MS) continue
        rmSync(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
      } catch { /* best effort */ }
    }
  }
}
