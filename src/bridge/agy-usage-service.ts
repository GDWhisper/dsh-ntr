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

import { agyUsageArgs, childEnv, parseAgyUsageOutput } from '../impl.ts'
import type { AcpAgentDef, AgentUsageResult } from '../protocol.ts'
import { isAntigravityCommand } from '../protocol.ts'
import { findExecutable, killProcessTree, trackAgentChild, windowsShimLaunch } from './process.ts'
import { pluginStateDir } from './state-paths.ts'

export const AGY_USAGE_TIMEOUT_MS = 30_000
export const AGY_USAGE_MAX_BYTES = 1 << 20
export const AGY_USAGE_MAX_STDERR_BYTES = 64 << 10
export const AGY_USAGE_CACHE_MS = 60_000

export interface AgyUsageHost {
  defOf(agentId: string): AcpAgentDef | undefined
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

  constructor(private readonly host: AgyUsageHost, private readonly runner: AgyUsageRunner = runAgyUsageProcess) {}

  async get(agentId: string, refresh = false): Promise<AgentUsageResult> {
    const def = this.host.defOf(agentId)
    if (def === undefined) return errorResult(agentId, '智能体不存在或已被删除。')
    if (!isAntigravityCommand(def)) return unsupportedResult(agentId, '该智能体不是 agy，不提供账号用量。')
    const cached = this.cache.get(agentId)
    if (!refresh && cached !== undefined && Date.now() - cached.at < AGY_USAGE_CACHE_MS) return cached.result
    const running = this.inflight.get(agentId)
    if (running !== undefined) return running
    const task = this.read(def)
      .then(result => {
        if (result.status === 'ok') this.lastGood.set(agentId, result)
        const previous = this.lastGood.get(agentId)
        const visible = result.status !== 'ok' && previous !== undefined
          ? { ...result, groups: previous.groups, fetchedAt: previous.fetchedAt }
          : result
        this.cache.set(agentId, { at: Date.now(), result: visible })
        return visible
      })
      .finally(() => { this.inflight.delete(agentId) })
    this.inflight.set(agentId, task)
    return task
  }

  private async read(def: AcpAgentDef): Promise<AgentUsageResult> {
    const out = await this.runner(def)
    if (out.error !== undefined) return errorResult(def.id, '无法启动 agy 用量查询，请检查智能体命令与代理配置。')
    if (out.timedOut) return errorResult(def.id, 'agy 用量查询超时，请稍后重试。')
    if (out.code !== 0) {
      if (/unknown command|invalid command|flag provided but not defined|unrecognized command/i.test(out.stderr)) {
        return unsupportedResult(def.id, '当前 agy 版本过旧，请升级到 1.5.22 或更高版本。')
      }
      return errorResult(def.id, '无法读取用量，请检查 agy 登录态、代理与网络。')
    }
    const groups = parseAgyUsageOutput(out.stdout)
    if (groups === undefined) return errorResult(def.id, 'agy 返回了无法识别的用量数据。')
    return { agentId: def.id, status: 'ok', fetchedAt: Date.now(), groups }
  }
}
