/**
 * Doubao per-model billing-rate tags (倍率) — the read plus its on-disk cache.
 *
 * The Doubao model menu is the only place a per-model "quota" figure exists:
 * each work-task model row carries `tag_list` text (`0.47x`, `限时优惠 0.01x`,
 * `小额免费`, …) — a billing multiplier, NOT a per-model remaining balance
 * (account quota is a shared pool, see `doubao-quota-client.ts`).
 *
 * The menu is NOT in the web quota endpoints, and a plain web-session
 * `action_bar_v3/brief_list` call returns only the skill-bar `entry_list`
 * (the 3 chat models, no tags). The work-task menu is returned only for the
 * CLI-shaped request (aid 1072024, `pkg_type=inhouse_version`, DoubaoCli UA)
 * carrying the CLI device id printed by `doubao auth status` — measured
 * 2026-12-31 on Doubao CLI 2.39.1 (Windows) with a web-authorized cookie. The
 * request envelope below mirrors the CLI 2.41.1 shape (query versions are
 * cosmetic on a healthy account; the device id + session cookie are what the
 * menu actually requires).
 *
 * The table is therefore refreshed ONLY on explicit gestures (web-cookie
 * authorization, usage-card refresh, model-list probe) and cached in
 * `~/.dsh/dsh-ntr/doubao-model-rates.json` across host restarts.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { arch, release } from 'node:os'
import { dirname, join } from 'node:path'

import {
  childEnv,
  DOUBAO_QUOTA_BASE,
  doubaoCookiesFromHeader,
  hasDoubaoLoginCookie,
  parseDoubaoDeviceId,
  parseDoubaoModelRates,
} from '../impl.ts'
import { findExecutable, killProcessTree, trackAgentChild, windowsShimLaunch } from './process.ts'
import { pluginStateDir } from './state-paths.ts'

export const DOUBAO_MODEL_RATES_FILE = 'doubao-model-rates.json'
const DOUBAO_MODEL_RATES_VERSION = 1
/** Distinguishes overlapping saves in one host process (temp file names). */
let saveSequence = 0

/** Cap on `doubao auth status` output read for the device id. */
const DEVICE_PROBE_MAX_OUTPUT = 8192
/** Timeout for the read-only `doubao auth status` device-id probe. */
export const DOUBAO_DEVICE_PROBE_TIMEOUT_MS = 10_000
/** Timeout for one brief_list read. */
const RATE_READ_TIMEOUT_MS = 20_000

/**
 * CLI-shaped request envelope for the model menu (same shape the CLI-aligned
 * community plugins measured: the CLI's own aid / version / UA). Query
 * versions are cosmetic on a healthy account — the device id + session cookie
 * are what the model menu requires.
 */
const CLI_AID = '1072024'
const CLI_PC_VERSION = '2.41.1'
const CLI_RUNTIME_VERSION = '3.50.3'
const CLI_CHROMIUM_VERSION = '147.0.7727.149'
const CLI_BOT_ID = '7338286299411103781'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function osName(): string {
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
}

function rateUserAgent(): string {
  const platformToken = process.platform === 'win32'
    ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 DoubaoCli/${CLI_PC_VERSION}`
}

export interface DoubaoModelRatesReadResult {
  /** `model_item_key → tag text` (only models whose menu row carries a tag). */
  rates?: Record<string, string>
  /** Credential-free failure explanation. */
  error?: string
}

export interface DoubaoModelRatesReadOptions {
  /** CLI device id from `doubao auth status` (NOT the web launch id). */
  deviceId: string
  /** Injected for tests; defaults to the global `fetch`. */
  fetcher?: typeof fetch
  signal?: AbortSignal
}

/**
 * Read the Doubao work-task model menu once and extract its rate tags. Never
 * throws: failures come back as `{ error }` with no partial table.
 */
export async function readDoubaoModelRates(
  cookie: string,
  options: DoubaoModelRatesReadOptions,
): Promise<DoubaoModelRatesReadResult> {
  const cookies = doubaoCookiesFromHeader(cookie)
  if (!hasDoubaoLoginCookie(cookies)) {
    return { error: '网页 Cookie 里没有 sessionid，请重新授权。' }
  }
  const url = new URL('/alice/slot/action_bar_v3/brief_list', DOUBAO_QUOTA_BASE)
  url.search = new URLSearchParams({
    version_code: '20800',
    language: 'zh',
    device_platform: 'web',
    os: osName(),
    os_version: release(),
    os_arch: arch() === 'x64' ? 'x64' : 'x86',
    doubao_device_platform: 'desktop',
    aid: CLI_AID,
    real_aid: CLI_AID,
    pkg_type: 'inhouse_version',
    device_id: options.deviceId,
    pc_version: CLI_PC_VERSION,
    doubao_pc_version: CLI_PC_VERSION,
    region: 'CN',
    sys_region: 'CN',
    samantha_web: '1',
    web_platform: 'desktop',
    'use-olympus-account': '1',
    runtime: 'web',
    runtime_version: CLI_RUNTIME_VERSION,
    client_platform: 'pc_client',
    chromium_version: CLI_CHROMIUM_VERSION,
  }).toString()
  const timeout = AbortSignal.timeout(RATE_READ_TIMEOUT_MS)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  try {
    const response = await (options.fetcher ?? fetch)(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9',
        'content-type': 'application/json; encoding=utf-8',
        'agw-js-conv': 'str',
        'user-agent': rateUserAgent(),
        cookie,
      },
      body: JSON.stringify({ bot_id: CLI_BOT_ID, language_code: 'zh' }),
    })
    if (!response.ok) return { error: `豆包模型倍率读取失败：HTTP ${String(response.status)}` }
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      return { error: '豆包模型倍率读取失败：返回的不是 JSON。' }
    }
    const envelope = record(parsed)
    const code = envelope?.code
    if (typeof code === 'number' && code !== 0) {
      const said = typeof envelope?.message === 'string' ? envelope.message.trim()
        : typeof envelope?.msg === 'string' ? envelope.msg.trim() : ''
      return { error: `豆包模型倍率读取失败：${said === '' ? `错误码 ${String(code)}` : said.slice(0, 120)}` }
    }
    const rates = parseDoubaoModelRates(parsed)
    if (Object.keys(rates).length === 0) return { error: '豆包模型菜单没有返回计费倍率。' }
    return { rates }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { error: `豆包模型倍率读取失败：${message.slice(0, 200)}`.slice(0, 300) }
  }
}

export interface DoubaoDeviceProbeOptions {
  /** Injected spawn for tests; defaults to `node:child_process` spawn. */
  spawner?: typeof spawn
  /** Resolve the configured program (tests inject a resolvable stand-in). */
  resolveExecutable?: (command: string) => string | undefined
  /** The agent's own env (layered over the host env, like the ACP child). */
  env?: Record<string, string>
  timeoutMs?: number
}

/**
 * Ask the Doubao CLI who it is: `doubao auth status` prints the stable CLI
 * device id (`设备 ID：…`) on success. Never throws: a signed-out CLI, a
 * missing binary or a timeout all resolve to `undefined`.
 */
export function probeDoubaoDeviceId(
  command: string | undefined,
  options: DoubaoDeviceProbeOptions = {},
): Promise<string | undefined> {
  return new Promise(resolve => {
    if (typeof command !== 'string' || command.trim() === '') {
      resolve(undefined)
      return
    }
    const resolved = (options.resolveExecutable ?? findExecutable)(command)
    if (resolved === undefined) {
      resolve(undefined)
      return
    }
    const launch = windowsShimLaunch(resolved, ['auth', 'status'])
    let child: ChildProcess
    try {
      child = (options.spawner ?? spawn)(launch.command, launch.args, {
        env: childEnv(process.env, options.env ?? {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
        ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
      })
    } catch {
      resolve(undefined)
      return
    }
    trackAgentChild(child)
    let settled = false
    let output = ''
    const append = (chunk: string): void => {
      if (output.length < DEVICE_PROBE_MAX_OUTPUT) output += chunk.slice(0, DEVICE_PROBE_MAX_OUTPUT - output.length)
    }
    const finish = (value: string | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const kill = (): void => {
      const pid = child.pid
      if (pid === undefined) return
      if (process.platform === 'win32') {
        killProcessTree(pid)
        return
      }
      try { process.kill(-pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
    }
    const timer = setTimeout(() => {
      kill()
      finish(undefined)
    }, options.timeoutMs ?? DOUBAO_DEVICE_PROBE_TIMEOUT_MS)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => append(chunk))
    child.stderr?.on('data', (chunk: string) => append(chunk))
    child.on('error', () => finish(undefined))
    child.on('close', code => { finish(code === 0 ? parseDoubaoDeviceId(output) : undefined) })
  })
}

export interface DoubaoModelRatesSnapshot {
  rates: Record<string, string>
  /** Epoch ms of the read that produced this table. */
  fetchedAt: number
}

export interface DoubaoModelRatesDeps {
  /** Override the cache file path (tests). Defaults under `pluginStateDir()`. */
  filePath?: string
  /** Injected fetch for the brief_list read (tests). */
  fetcher?: typeof fetch
  /** Resolve the CLI device id (tests). Defaults to {@link probeDoubaoDeviceId}. */
  resolveDeviceId?: (command: string | undefined, env?: Record<string, string>) => Promise<string | undefined>
  /** Called when a refresh replaced the cached table with a different one. */
  onUpdated?: () => void
}

export interface DoubaoModelRatesRefreshInput {
  cookie: string
  /** The Doubao CLI program (agent definition's `command`); absent = no device probe. */
  command?: string
  /** The agent definition's env, so the CLI probe sees its login state. */
  env?: Record<string, string>
}

/**
 * The `model_item_key → 倍率 tag` cache. Reads the persisted table at
 * construction (so a restarted host keeps showing the last known tags), and
 * replaces it only when an explicit refresh succeeds.
 */
export class DoubaoModelRatesService {
  private rates: Record<string, string> = {}
  private fetchedAt = 0
  private inflight?: Promise<void>
  private disposed = false
  private readonly filePath: string

  constructor(private readonly deps: DoubaoModelRatesDeps = {}) {
    this.filePath = deps.filePath ?? join(pluginStateDir(), DOUBAO_MODEL_RATES_FILE)
    this.load()
  }

  /** The cached tag for one model value (`model_item_key`), when known. */
  rateOf(modelValue: string): string | undefined {
    if (!Object.hasOwn(this.rates, modelValue)) return undefined
    const rate = this.rates[modelValue]
    return rate === undefined || rate === '' ? undefined : rate
  }

  snapshot(): DoubaoModelRatesSnapshot | undefined {
    return Object.keys(this.rates).length === 0
      ? undefined
      : { rates: { ...this.rates }, fetchedAt: this.fetchedAt }
  }

  /**
   * Re-read the rate table. Single-flight and never throws: a missing CLI
   * device id, a failed request or an empty table leaves the previous cache
   * untouched.
   */
  refresh(input: DoubaoModelRatesRefreshInput): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.inflight ??= this.runRefresh(input).finally(() => { this.inflight = undefined })
    return this.inflight
  }

  /** The host is shutting down: an in-flight read must not write or broadcast. */
  dispose(): void {
    this.disposed = true
  }

  private async runRefresh(input: DoubaoModelRatesRefreshInput): Promise<void> {
    try {
      const resolveDeviceId = this.deps.resolveDeviceId
        ?? ((command: string | undefined, env: Record<string, string> | undefined) =>
          probeDoubaoDeviceId(command, env === undefined ? {} : { env }))
      const deviceId = await resolveDeviceId(input.command, input.env)
      if (deviceId === undefined || this.disposed) return
      const result = await readDoubaoModelRates(input.cookie, {
        deviceId,
        ...(this.deps.fetcher === undefined ? {} : { fetcher: this.deps.fetcher }),
      })
      if (result.error !== undefined || result.rates === undefined || this.disposed) return
      const changed = JSON.stringify(this.rates) !== JSON.stringify(result.rates)
      this.rates = result.rates
      this.fetchedAt = Date.now()
      this.save()
      if (changed) this.deps.onUpdated?.()
    } catch {
      // Best effort: the next explicit gesture tries again.
    }
  }

  private load(): void {
    try {
      if (!existsSync(this.filePath)) return
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as unknown
      const row = record(parsed)
      if (row === undefined || row.version !== DOUBAO_MODEL_RATES_VERSION) return
      const raw = record(row.rates)
      if (raw === undefined) return
      const rates: Record<string, string> = {}
      for (const [key, value] of Object.entries(raw)) {
        if (key !== '' && typeof value === 'string' && value !== '') rates[key] = value
      }
      if (Object.keys(rates).length === 0) return
      this.rates = rates
      this.fetchedAt = typeof row.fetchedAt === 'number' && Number.isFinite(row.fetchedAt) ? row.fetchedAt : 0
    } catch {
      // A broken cache file is just "no cached table yet".
    }
  }

  private save(): void {
    saveSequence += 1
    const temp = `${this.filePath}.${String(process.pid)}.${String(saveSequence)}.tmp`
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      writeFileSync(temp, JSON.stringify({
        version: DOUBAO_MODEL_RATES_VERSION,
        fetchedAt: this.fetchedAt,
        rates: this.rates,
      }, null, 2), 'utf-8')
      renameSync(temp, this.filePath)
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* best effort */ }
      // A failed cache write only costs the next host start a re-read.
    }
  }
}
