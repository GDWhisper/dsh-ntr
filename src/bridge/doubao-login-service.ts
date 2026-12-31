/**
 * Doubao CLI's QR sign-in, run by the host and shown INSIDE the login panel.
 *
 * WHY NOT A TERMINAL WINDOW (`doubao login` in a visible console), the same
 * mechanism every other terminal-auth agent uses:
 * - Doubao CLI renders its QR with block characters (`▀`/`▄`/`█`). Measured on
 *   Windows: a raster console font draws those as hollow boxes and thin bars
 *   (a real user screenshot), so the QR is unscannable; and the default
 *   console is ~30 rows tall, which clips the 33-row QR (`若二维码显示不全，
 *   请增大终端高度`).
 * - `doubao login --qr=png` writes a real PNG and prints its path
 *   (`QR_IMAGE=<abs path>`) — a normal raster image that every display renders
 *   correctly. So the host runs THAT, reads the PNG, and hands it to the panel
 *   as a `data:` URL; the user scans it with the Doubao mobile app.
 *
 * Measured on Doubao CLI 2.39.1 (Windows, isolated USERPROFILE):
 * - not logged in → `login --qr=png` prints `QR_IMAGE=<path>` + a hint line,
 *   creates the PNG (~9 KB, decodes as a normal QR), then WAITS for the scan;
 *   the process exits 0 once the user confirms on the phone (and prints
 *   `登录成功，账号已通过验证`).
 * - already logged in → `login --qr=png` prints `登录成功…` and exits 0
 *   immediately, with NO `QR_IMAGE=` line.
 * - `auth status` → exit 0 + `登录成功…` when signed in; exit 4 +
 *   `login_required:` when signed out; exit 7 + `conflict:` while a login
 *   flow is in flight (so a non-zero exit is NOT "logged out").
 *
 * SECURITY: the QR PNG is a credential-bearing image (scanning it signs an
 * account in). It is returned only over the authenticated `/acp` RPC channel
 * and never written to disk or logged by this module. Failure text is a short
 * line of the CLI's own output (a user-chosen binary), with no credential
 * parsing added here.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

import { childEnv } from '../impl.ts'
import type { DoubaoLoginState, DoubaoLoginStatus, DoubaoLoginSurface } from '../protocol.ts'
import { findExecutable, killProcessTree, trackAgentChild, windowsShimLaunch } from './process.ts'

/** The slice of an agent definition the QR login needs. */
export interface DoubaoLoginDef {
  id: string
  command: string
  env?: Record<string, string>
}

/** How long an un-scanned QR stays valid before the flow is stopped. */
export const DOUBAO_LOGIN_TIMEOUT_MS = 180_000

/** Cap on the QR PNG read back from disk (a normal one is ~9 KB). */
const QR_PNG_MAX_BYTES = 512 * 1024

/** Cap on retained CLI stderr so a noisy binary cannot grow memory without bound. */
const STDERR_CAP_BYTES = 8192

export interface DoubaoLoginDeps {
  /** Resolve one agent definition (the manager's own roster). */
  defOf: (agentId: string) => DoubaoLoginDef | undefined
  /** Called once the CLI reports a successful sign-in (the caller records + broadcasts). */
  onAuthenticated?: (agentId: string) => void
  resolveExecutable?: (command: string) => string | undefined
  spawner?: typeof spawn
  platform?: NodeJS.Platform
  timeoutMs?: number
  readFile?: (path: string) => Buffer
}

interface ActiveFlow {
  child: ChildProcess
  timer: ReturnType<typeof setTimeout>
  killedByHost: boolean
}

/** First non-empty line, used as the CLI's own failure message (no paths filtered — CLI-chosen binary). */
function firstMeaningful(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line !== '') return line.slice(0, 300)
  }
  return undefined
}

/**
 * Read a complete `QR_IMAGE=<abs path>` line from `buffer`. A trailing line
 * WITHOUT a newline is deliberately ignored: stdout chunks can split a path
 * mid-way, and treating half a path as complete would make the PNG read fail
 * spuriously. Only text before the last `\n` is examined.
 */
export function takeQrImagePath(buffer: string): string | undefined {
  const lastNewline = buffer.lastIndexOf('\n')
  if (lastNewline < 0) return undefined
  const complete = buffer.slice(0, lastNewline)
  for (const raw of complete.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('QR_IMAGE=')) continue
    const path = line.slice('QR_IMAGE='.length).trim()
    if (path !== '') return path
  }
  return undefined
}

/**
 * One host's Doubao QR sign-in flow: single-flight, one pending QR at a time.
 * Every callback carries an identity guard (`this.active === flow`, enforced
 * via `isLive(flow)` / `flow.killedByHost`) so a cancelled process's late
 * output or late `close` can NEVER resurrect a cancelled QR or disturb a
 * newer flow that started right after it.
 */
export class DoubaoLoginService implements DoubaoLoginSurface {
  private state: DoubaoLoginState = 'idle'
  private qrDataUrl?: string
  private error?: string
  private agentId?: string
  private active?: ActiveFlow
  private disposed = false

  constructor(private readonly deps: DoubaoLoginDeps) {}

  status(): DoubaoLoginStatus {
    return {
      state: this.state,
      ...(this.agentId === undefined ? {} : { agentId: this.agentId }),
      ...(this.qrDataUrl === undefined ? {} : { qrDataUrl: this.qrDataUrl }),
      ...(this.error === undefined ? {} : { error: this.error }),
    }
  }

  /**
   * Begin a QR sign-in for one agent. While THIS agent's flow is pending the
   * same snapshot is returned (single-flight). While ANOTHER agent's flow is
   * pending, refuses cleanly (`failed` for THIS caller, current flow left
   * untouched) rather than handing the caller another account's QR. Resolves
   * once the first complete `QR_IMAGE=` line arrived, the process ended
   * early, or an existing flow for this agent is still pending.
   */
  async start(agentId: string): Promise<DoubaoLoginStatus> {
    if (this.disposed) return this.fail(agentId, '宿主正在停止，无法开始登录。')
    if (this.active !== undefined) {
      if (this.agentId === agentId) return this.status()
      return {
        state: 'failed',
        agentId,
        error: '另一个豆包智能体正在登录中，请先在它的面板完成或取消后再试。',
      }
    }
    const def = this.deps.defOf(agentId)
    if (def === undefined) return this.fail(agentId, '这个 agent 的配置已经不存在。')
    this.agentId = agentId
    this.qrDataUrl = undefined
    this.error = undefined
    const command = (this.deps.resolveExecutable ?? findExecutable)(def.command)
    if (command === undefined) return this.fail(agentId, `找不到程序 ${def.command}，请先在「添加」里安装或修复它。`)
    const launch = windowsShimLaunch(command, ['login', '--qr=png'], this.deps.platform ?? process.platform)
    let child: ChildProcess
    try {
      child = (this.deps.spawner ?? spawn)(launch.command, launch.args, {
        env: childEnv(process.env, def.env ?? {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        // POSIX: own process group so group kill reaches wrapper's children and
        // trackAgentChild's reapLiveChildren (`kill(-pid)`) can reach it.
        detached: (this.deps.platform ?? process.platform) !== 'win32',
        windowsHide: true,
        ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
      })
    } catch (error) {
      return this.fail(agentId, error instanceof Error ? error.message : String(error))
    }
    trackAgentChild(child)
    this.state = 'pending'
    const flow: ActiveFlow = {
      child,
      killedByHost: false,
      timer: setTimeout(() => {
        // Identity guard: never let an old timer fire after cancel/restart.
        if (this.active !== flow) return
        flow.killedByHost = true
        this.stopFlow(flow)
        this.fail(agentId, '登录二维码已过期，请重新获取。')
      }, this.deps.timeoutMs ?? DOUBAO_LOGIN_TIMEOUT_MS),
    }
    flow.timer.unref?.()
    this.active = flow
    return await new Promise<DoubaoLoginStatus>(resolve => {
      let settled = false
      let detachedByUs = false
      let buffer = ''
      let errBuffer = ''
      const settle = (): void => { if (!settled) { settled = true; resolve(this.status()) } }
      // `active !== flow` also catches cancel() (which clears this.active BEFORE
      // killing): any output arriving after cancel is dead to us.
      const isLive = (): boolean => this.active === flow && !flow.killedByHost
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        if (settled || !isLive()) return
        buffer += chunk
        const found = takeQrImagePath(buffer)
        if (found === undefined) return
        if (!this.attachQr(found, agentId)) {
          // attachQr already set state='failed' with its specific reason and
          // cleared qrDataUrl; release the flow slot and kill the CLI so a
          // fresh `start` can spawn a new QR immediately.
          detachedByUs = true
          this.stopFlow(flow)
          settle()
          return
        }
        // The QR is now shown; the wait for the phone continues in the background.
        settle()
      })
      child.stderr?.on('data', (chunk: string) => {
        if (!isLive()) return
        if (errBuffer.length < STDERR_CAP_BYTES) errBuffer += chunk
      })
      child.on('error', (error) => {
        if (settled || !isLive()) return
        detachedByUs = true
        this.stopFlow(flow)
        this.fail(agentId, `无法启动登录：${error.message}`)
        settle()
      })
      // `close`, not `exit`: stdio is drained by then, so a short run's output cannot race the verdict.
      child.on('close', (code) => {
        const wasActive = this.active === flow
        if (wasActive) this.active = undefined
        clearTimeout(flow.timer)
        if (flow.killedByHost || !wasActive) {
          // Cancelled, timed out, replaced, or already disposed — never flip a newer state.
          settle()
          return
        }
        if (detachedByUs) {
          // We already failed this flow and detached it (attachQr / error):
          // its late `close` must not rewrite the verdict (even close(0)).
          settle()
          return
        }
        if (code === 0) {
          this.state = 'done'
          this.qrDataUrl = undefined
          this.error = undefined
          this.deps.onAuthenticated?.(agentId)
        } else if (!settled) {
          // Ended before any QR: the CLI's own words if it wrote them, else the exit code.
          this.fail(agentId, firstMeaningful(errBuffer) ?? firstMeaningful(buffer) ?? `豆包登录失败（退出码 ${String(code)}）。`)
        } else if (this.state === 'pending') {
          // Died after the QR appeared but before success (Ctrl+C / expiry / refusal).
          this.fail(agentId, firstMeaningful(errBuffer) ?? '扫码登录未完成，请重新获取二维码。')
        }
        settle()
      })
    })
  }

  /** Stop a pending flow; its QR must never work again. */
  cancel(): DoubaoLoginStatus {
    const flow = this.active
    if (flow !== undefined) {
      flow.killedByHost = true
      this.stopFlow(flow)
    }
    if (this.state === 'pending') {
      this.state = 'idle'
      this.agentId = undefined
      this.qrDataUrl = undefined
      this.error = undefined
    }
    return this.status()
  }

  /** Host shutdown: stop the child, drop the QR. */
  dispose(): void {
    this.disposed = true
    this.cancel()
  }

  /** Release the single-flight slot and kill `flow.child` if this service still owns it. */
  private stopFlow(flow: ActiveFlow): void {
    flow.killedByHost = true
    if (this.active === flow) this.active = undefined
    clearTimeout(flow.timer)
    this.kill(flow.child)
  }

  /**
   * Read the PNG the CLI just wrote. A missing/unreadable file is a failure of
   * THIS attempt (the CLI printed a path it no longer serves).
   */
  private attachQr(path: string, agentId: string): boolean {
    try {
      const read = this.deps.readFile ?? ((p: string) => existsSync(p) ? readFileSync(p) : Buffer.alloc(0))
      const bytes = read(path)
      if (bytes.length === 0 || bytes.length > QR_PNG_MAX_BYTES) {
        this.fail(agentId, '豆包登录二维码写入失败，请重试。')
        return false
      }
      this.qrDataUrl = `data:image/png;base64,${bytes.toString('base64')}`
      this.state = 'pending'
      return true
    } catch (error) {
      this.fail(agentId, `读不到登录二维码：${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  private fail(agentId: string, message: string): DoubaoLoginStatus {
    this.state = 'failed'
    this.agentId = agentId
    this.error = message
    this.qrDataUrl = undefined
    return this.status()
  }

  private kill(child: ChildProcess): void {
    const pid = child.pid
    if (pid !== undefined && (this.deps.platform ?? process.platform) === 'win32') {
      killProcessTree(pid)
      return
    }
    // Spawned `detached` on POSIX: kill the whole group so a shell wrapper's
    // children die with it (same convention as `disposeChild` / `killInstaller`).
    try {
      if (pid !== undefined) process.kill(-pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }
  }
}
