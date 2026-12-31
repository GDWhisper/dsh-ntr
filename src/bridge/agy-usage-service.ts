/**
 * Read-only Antigravity account quota.
 *
 * The plugin never reads agy's OAuth/keyring entry. It invokes the official
 * `agy usage --json` subcommand with the SAME environment assembly as the ACP
 * child (`childEnv(process.env, def.env)`), so proxy and other per-agent
 * settings apply unchanged. No login fallback is used: `agy -p /usage` can open
 * an interactive OAuth wait, while the dedicated subcommand fails fast.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { agyUsageArgs, childEnv, parseAcpV2QuotaPools, parseAgyUsageOutput } from '../impl.ts'
import type { AcpAgentDef, AgentUsageResult } from '../protocol.ts'
import { isAntigravityCommand, isDoubaoCommand } from '../protocol.ts'
import { isAcpV2Agent } from './acp-v2-identity.ts'
import { findExecutable, killProcessTree, trackAgentChild, windowsShimLaunch } from './process.ts'
import { pluginStateDir } from './state-paths.ts'

export const AGY_USAGE_TIMEOUT_MS = 30_000
export const AGY_USAGE_MAX_BYTES = 1 << 20
export const AGY_USAGE_MAX_STDERR_BYTES = 64 << 10
export const AGY_USAGE_CACHE_MS = 60_000
export const ACP_V2_QUOTA_TIMEOUT_MS = 10_000

export interface AgyUsageHost {
  defOf(agentId: string): AcpAgentDef | undefined
  /** Read raw ACP v2 `quota/status` from a live bridge. */
  acpV2Quota?: (agentId: string) => Promise<{ status: 'ok'; raw: unknown } | { status: 'not-ready' } | { status: 'unsupported' }>
  /** Broadcast a pushed quota snapshot (`quota/status_update`) to connected browsers. */
  onUsageUpdate?: (result: AgentUsageResult) => void
  /**
   * Doubao web-session quota (no CLI/ACP quota API; separate web credential).
   * Absent in hosts/tests without the web quota service.
   */
  doubaoQuota?: {
    read(
      agentId: string,
      options?: { refresh?: boolean; command?: string; env?: Record<string, string> },
    ): Promise<{ result: AgentUsageResult; cacheable: boolean }>
  }
}

export interface AgyUsageProcessResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
  error?: string
}

export type AgyUsageRunner = (def: AcpAgentDef) => Promise<AgyUsageProcessResult>

function errorResult(agentId: string, message: string): AgentUsageResult {
  return { agentId, status: 'error', groups: [], message }
}

function unsupportedResult(agentId: string, message: string): AgentUsageResult {
  return { agentId, status: 'unsupported', groups: [], message }
}

/** One short-lived official agy process; stdout is capped and the tree is killed on timeout. */
export function runAgyUsageProcess(def: AcpAgentDef): Promise<AgyUsageProcessResult> {
  return new Promise(resolve => {
    const command = findExecutable(def.command)
    if (command === undefined) {
      resolve({ stdout: '', stderr: '', code: null, timedOut: false, error: 'not-found' })
      return
    }
    const launch = windowsShimLaunch(command, agyUsageArgs(def))
    let scratch: string
    try {
      const root = pluginStateDir()
      mkdirSync(root, { recursive: true })
      scratch = mkdtempSync(join(root, 'agy-usage-'))
    } catch (error) {
      resolve({ stdout: '', stderr: '', code: null, timedOut: false, error: String(error) })
      return
    }

    const chunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let size = 0
    let stderrSize = 0
    const stderrText = (): string => Buffer.concat(stderrChunks).toString('utf8')
    let timedOut = false
    let settled = false
    let child: ChildProcess
    const finish = (result: AgyUsageProcessResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child?.stdout?.destroy()
      child?.stderr?.destroy()
      try { rmSync(scratch, { recursive: true, force: true }) } catch { /* best effort */ }
      resolve(result)
    }
    const kill = (): void => {
      if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
      if (process.platform === 'win32') {
        killProcessTree(child.pid)
        return
      }
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
      finish({ stdout: Buffer.concat(chunks).toString('utf8'), stderr: stderrText(), code: null, timedOut: true })
    }, AGY_USAGE_TIMEOUT_MS)
    timer.unref?.()

    try {
      child = spawn(launch.command, launch.args, {
        cwd: scratch,
        env: {
          ...childEnv(process.env, def.env ?? {}),
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
          // If agy-hud is installed, keep an old CLI's status-line hook inert.
          AGY_HUD_NESTED: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        shell: false,
        windowsHide: true,
        ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
      })
    } catch (error) {
      finish({ stdout: '', stderr: '', code: null, timedOut: false, error: String(error) })
      return
    }

    trackAgentChild(child)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return
      if (size + chunk.length > AGY_USAGE_MAX_BYTES) {
        chunks.push(chunk.subarray(0, Math.max(0, AGY_USAGE_MAX_BYTES - size)))
        size = AGY_USAGE_MAX_BYTES
        kill()
        finish({ stdout: Buffer.concat(chunks).toString('utf8'), stderr: stderrText(), code: null, timedOut: false, error: 'output-limit' })
        return
      }
      chunks.push(chunk)
      size += chunk.length
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled || stderrSize >= AGY_USAGE_MAX_STDERR_BYTES) return
      const kept = chunk.subarray(0, AGY_USAGE_MAX_STDERR_BYTES - stderrSize)
      stderrChunks.push(kept)
      stderrSize += kept.length
    })
    child.on('error', error => {
      finish({ stdout: Buffer.concat(chunks).toString('utf8'), stderr: stderrText(), code: null, timedOut: false, error: String(error) })
    })
    child.on('close', code => {
      finish({ stdout: Buffer.concat(chunks).toString('utf8'), stderr: stderrText(), code, timedOut })
    })
  })
}

/** Per-agent cache + single-flight; the explicit refresh gesture bypasses only the TTL. */
export class AgyUsageService {
  private readonly cache = new Map<string, { at: number; result: AgentUsageResult }>()
  private readonly lastGood = new Map<string, AgentUsageResult>()
  private readonly inflight = new Map<string, Promise<AgentUsageResult>>()
  /** Monotonic push counter per agent: an in-flight pull must not overwrite a newer push. */
  private readonly pushRevision = new Map<string, number>()

  constructor(private readonly host: AgyUsageHost, private readonly runner: AgyUsageRunner = runAgyUsageProcess) {}

  /** Fold a live ACP v2 `quota/status_update` push into the cache and broadcast it. */
  notePush(agentId: string, raw: unknown): void {
    const def = this.host.defOf(agentId)
    if (def === undefined || !isAcpV2Agent(def)) return
    const groups = parseAcpV2QuotaPools(raw)
    if (groups === undefined) return
    const result: AgentUsageResult = { agentId, status: 'ok', fetchedAt: Date.now(), groups }
    this.pushRevision.set(agentId, (this.pushRevision.get(agentId) ?? 0) + 1)
    this.lastGood.set(agentId, result)
    this.cache.set(agentId, { at: Date.now(), result })
    this.host.onUsageUpdate?.(result)
  }

  async get(agentId: string, refresh = false): Promise<AgentUsageResult> {
    const def = this.host.defOf(agentId)
    if (def === undefined) return errorResult(agentId, '智能体不存在或已被删除。')
    const agy = isAntigravityCommand(def)
    const v2 = !agy && isAcpV2Agent(def)
    const doubao = !agy && !v2 && isDoubaoCommand(def)
    if (!agy && !v2 && !doubao) return unsupportedResult(agentId, '该智能体不提供账号用量查询。')
    const cached = this.cache.get(agentId)
    if (!refresh && cached !== undefined && Date.now() - cached.at < AGY_USAGE_CACHE_MS) return cached.result
    const running = this.inflight.get(agentId)
    if (running !== undefined) return refresh ? running.then(() => this.get(agentId, true)) : running
    const startRev = this.pushRevision.get(agentId) ?? 0
    const task = (agy ? this.read(def) : v2 ? this.readAcpV2(def) : this.readDoubao(def, refresh))
      .then(({ result, cacheable }) => {
        if ((this.pushRevision.get(agentId) ?? 0) !== startRev) {
          return this.cache.get(agentId)?.result ?? this.lastGood.get(agentId) ?? result
        }
        if (result.status === 'ok') this.lastGood.set(agentId, result)
        const previous = this.lastGood.get(agentId)
        const visible = result.status !== 'ok' && previous !== undefined
          ? { ...result, groups: previous.groups, fetchedAt: previous.fetchedAt }
          : result
        if (cacheable) this.cache.set(agentId, { at: Date.now(), result: visible })
        return visible
      })
      .finally(() => { this.inflight.delete(agentId) })
    this.inflight.set(agentId, task)
    return task
  }

  private async readDoubao(def: AcpAgentDef, refresh: boolean): Promise<{ result: AgentUsageResult; cacheable: boolean }> {
    const quota = this.host.doubaoQuota
    if (quota === undefined) return { result: unsupportedResult(def.id, '当前宿主不支持豆包额度查询。'), cacheable: true }
    return refresh
      ? quota.read(def.id, { refresh: true, command: def.command, ...(def.env === undefined ? {} : { env: def.env }) })
      : quota.read(def.id)
  }

  private async readAcpV2(def: AcpAgentDef): Promise<{ result: AgentUsageResult; cacheable: boolean }> {
    const fetcher = this.host.acpV2Quota
    if (fetcher === undefined) return { result: unsupportedResult(def.id, '当前宿主不支持 ACP v2 额度查询。'), cacheable: true }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const outcome = await Promise.race([
        fetcher(def.id),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => { reject(new Error('quota-timeout')) }, ACP_V2_QUOTA_TIMEOUT_MS)
          timer.unref?.()
        }),
      ])
      if (outcome.status === 'not-ready') {
        // Transient pre-start state: never pin in host cache or client throttle
        // so the first live session can fetch immediately.
        return { result: { ...errorResult(def.id, '智能体尚未启动，发送消息后可查看额度。'), notReady: true }, cacheable: false }
      }
      if (outcome.status === 'unsupported') {
        return { result: unsupportedResult(def.id, '该智能体未提供额度查询能力。'), cacheable: true }
      }
      const groups = parseAcpV2QuotaPools(outcome.raw)
      if (groups === undefined) return { result: errorResult(def.id, '智能体返回了无法识别的额度数据。'), cacheable: true }
      return { result: { agentId: def.id, status: 'ok', fetchedAt: Date.now(), groups }, cacheable: true }
    } catch (error) {
      const timedOut = error instanceof Error && error.message === 'quota-timeout'
      return { result: errorResult(def.id, timedOut ? '额度查询超时，请稍后重试。' : '无法读取额度，请检查智能体状态与登录态。'), cacheable: true }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private async read(def: AcpAgentDef): Promise<{ result: AgentUsageResult; cacheable: boolean }> {
    const out = await this.runner(def)
    if (out.error !== undefined) return { result: errorResult(def.id, '无法启动 agy 用量查询，请检查智能体命令与代理配置。'), cacheable: true }
    if (out.timedOut) return { result: errorResult(def.id, 'agy 用量查询超时，请稍后重试。'), cacheable: true }
    if (out.code !== 0) {
      if (/unknown command|invalid command|flag provided but not defined|unrecognized command/i.test(out.stderr)) {
        return { result: unsupportedResult(def.id, '当前 agy 版本过旧，请升级到 1.5.22 或更高版本。'), cacheable: true }
      }
      return { result: errorResult(def.id, '无法读取用量，请检查 agy 登录态、代理与网络。'), cacheable: true }
    }
    const groups = parseAgyUsageOutput(out.stdout)
    if (groups === undefined) return { result: errorResult(def.id, 'agy 返回了无法识别的用量数据。'), cacheable: true }
    return { result: { agentId: def.id, status: 'ok', fetchedAt: Date.now(), groups }, cacheable: true }
  }
}
