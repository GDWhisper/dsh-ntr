/**
 * Phanthy Code desktop bridge.
 *
 * `phanthy-codeo acp` speaks ACP on stdio, but standalone inference is not
 * authorized by the upstream API. PhanthyWork (the desktop app) runs a
 * `claude-sidecar` child that exposes a localhost `/v1/messages` proxy
 * authorized by the desktop session; the CLI only works when it is pointed at
 * that proxy through `provider.phanthy.options.baseURL` in
 * `PHANTHY_CODEO_CONFIG_CONTENT`.
 *
 * This module finds the sidecar proxy (Windows only: `tasklist` + `netstat`),
 * and when the desktop app is not running starts it silently in the tray
 * (`PhanthyWork.exe --autostart`) and waits for the proxy to come up. The
 * launch command and args of the agent are left untouched, so a user-installed
 * `phanthy-codeo` (or a custom wrapper) keeps working exactly as configured.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { AcpAgentDef } from '../protocol.ts'

/** How long to wait for the desktop sidecar proxy after starting PhanthyWork. */
export const PHANTHY_SIDECAR_WAIT_MS = 30_000
/** Poll interval while waiting for the sidecar proxy. */
export const PHANTHY_SIDECAR_POLL_MS = 500
/** Timeout for one `/v1/messages` probe against a candidate listener. */
const PROBE_TIMEOUT_MS = 800
const SIDECAR_IMAGE = 'claude-sidecar.exe'
const DESKTOP_EXE = 'PhanthyWork.exe'
const CONFIG_ENV = 'PHANTHY_CODEO_CONFIG_CONTENT'
/** Set to `0` to never start the desktop app automatically. */
const AUTOSTART_ENV = 'DSH_NTR_PHANTHY_AUTOSTART'

type ExecFile = typeof execFileSync

export interface PhanthySidecarDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Discover the proxy port right now, or `undefined` when no sidecar is up. */
  findProxyPort?: () => Promise<number | undefined>
  /** Locate the PhanthyWork executable; `undefined` when it is not installed. */
  findDesktop?: () => string | undefined
  /** Start the desktop silently in the tray; returns whether spawn was attempted. */
  startDesktop?: (executable: string) => boolean
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
  pollMs?: number
  log?: (line: string) => void
}

/**
 * Whether this agent definition should be routed through the PhanthyWork
 * sidecar. Matches the preset id and the CLI's own command name (including
 * `.cmd`/`.exe` shims and wrapper paths) so a hand-edited agent keeps working.
 */
export function isPhanthyAgent(def: Pick<AcpAgentDef, 'id' | 'command'>): boolean {
  if (def.id === 'phanthy') return true
  const base = basename(def.command.replaceAll('\\', '/')).replace(/\.(?:cmd|bat|exe|ps1)$/i, '').toLowerCase()
  return base === 'phanthy-codeo'
}

/** Parse the PIDs out of `tasklist /FI "IMAGENAME eq claude-sidecar.exe" /FO CSV /NH`. */
export function parseSidecarPids(tasklistOutput: string): string[] {
  const pids: string[] = []
  for (const line of tasklistOutput.split(/\r?\n/)) {
    const match = /^"claude-sidecar\.exe","(\d+)"/i.exec(line.trim())
    if (match?.[1] !== undefined) pids.push(match[1])
  }
  return pids
}

/** Parse localhost LISTENING ports owned by any of `pids` from `netstat -ano -p TCP`. */
export function parseSidecarListenPorts(netstatOutput: string, pids: readonly string[]): number[] {
  const ports = new Set<number>()
  for (const line of netstatOutput.split(/\r?\n/)) {
    const match = /^\s*TCP\s+127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
    if (match?.[1] !== undefined && match[2] !== undefined && pids.includes(match[2])) ports.add(Number(match[1]))
  }
  return [...ports]
}

/**
 * The sidecar listens on several localhost ports (web UI, MCP, ...); only the
 * inference proxy answers `/v1/messages` with 401 to an unauthenticated body.
 */
export async function probeSidecarProxyPort(
  ports: readonly number[],
  fetchImpl: typeof fetch = fetch,
): Promise<number | undefined> {
  for (const port of ports) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: controller.signal,
      })
      await response.body?.cancel?.().catch(() => undefined)
      if (response.status === 401) return port
    } catch {
      // Unreachable or not the proxy; try the next listener.
    } finally {
      clearTimeout(timer)
    }
  }
  return undefined
}

function readSidecarPids(exec: ExecFile): string[] {
  try {
    return parseSidecarPids(String(exec('tasklist', ['/FI', `IMAGENAME eq ${SIDECAR_IMAGE}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    })))
  } catch {
    return []
  }
}

/** Find the PhanthyWork sidecar proxy port, or `undefined` when none is listening. */
export async function findPhanthyProxyPort(
  exec: ExecFile = execFileSync,
  fetchImpl: typeof fetch = fetch,
): Promise<number | undefined> {
  const pids = readSidecarPids(exec)
  if (pids.length === 0) return undefined
  let netstat = ''
  try {
    netstat = String(exec('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }))
  } catch {
    return undefined
  }
  return probeSidecarProxyPort(parseSidecarListenPorts(netstat, pids), fetchImpl)
}

/**
 * Locate `PhanthyWork.exe`. PhanthyWork's installer allows a custom drive
 * (`D:\Program Files\PhanthyWork`), so common paths alone are not enough: fall
 * back to the Windows uninstall entry's `DisplayIcon` / `InstallLocation`.
 */
export function findPhanthyDesktopExecutable(
  env: NodeJS.ProcessEnv = process.env,
  exec: ExecFile = execFileSync,
  exists: (path: string) => boolean = existsSync,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const override = env.PHANTHY_WORK_EXE
  if (override !== undefined && override !== '' && exists(override)) return override

  const roots = [
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.LOCALAPPDATA === undefined ? undefined : join(env.LOCALAPPDATA, 'Programs'),
  ]
  for (const root of roots) {
    if (root === undefined || root === '') continue
    const candidate = join(root, 'PhanthyWork', DESKTOP_EXE)
    if (exists(candidate)) return candidate
  }

  if (platform !== 'win32') return undefined
  const uninstallRoots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ]
  for (const root of uninstallRoots) {
    let output = ''
    try {
      output = String(exec('reg', ['query', root, '/s', '/f', 'PhanthyWork', '/d'], { encoding: 'utf8', windowsHide: true }))
    } catch {
      continue
    }
    // DisplayIcon is the executable itself; InstallLocation is its folder.
    const exe = /"([^"]*PhanthyWork\.exe)"/i.exec(output)?.[1] ?? /\b([A-Za-z]:\\[^\r\n"]*PhanthyWork\.exe)\b/i.exec(output)?.[1]
    if (exe !== undefined && exists(exe)) return exe
    const dir = /InstallLocation\s+REG_(?:EXPAND_)?SZ\s+"?([^"\r\n]+)"?/i.exec(output)?.[1]?.trim()
    if (dir !== undefined) {
      const candidate = join(dir, DESKTOP_EXE)
      if (exists(candidate)) return candidate
    }
  }
  return undefined
}

/** Start PhanthyWork silently in the tray (`--autostart`). Never throws. */
export function startPhanthyDesktop(executable: string): boolean {
  try {
    const child = spawn(executable, ['--autostart'], { detached: true, stdio: 'ignore', windowsHide: true })
    // A spawn failure is emitted asynchronously; without a listener it would
    // crash the host process.
    child.on('error', () => undefined)
    child.unref()
    return true
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Return a copy of `env` whose `PHANTHY_CODEO_CONFIG_CONTENT` points the
 * `phanthy` provider at the sidecar proxy, preserving every other config key
 * the user (or the wrapper) put there.
 */
export function withPhanthySidecarBaseUrl(env: Record<string, string>, port: number): Record<string, string> {
  const existingKey = Object.keys(env).find(key => key.toUpperCase() === CONFIG_ENV)
  let config: Record<string, unknown> = {}
  const raw = existingKey === undefined ? undefined : env[existingKey]
  if (raw !== undefined && raw.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed)) config = parsed
    } catch {
      // Invalid JSON is replaced with a minimal valid config below.
    }
  }
  const provider = isRecord(config.provider) ? config.provider : {}
  const phanthy = isRecord(provider.phanthy) ? provider.phanthy : {}
  const options = isRecord(phanthy.options) ? phanthy.options : {}
  const next = {
    ...config,
    provider: {
      ...provider,
      phanthy: { ...phanthy, options: { ...options, baseURL: `http://127.0.0.1:${port}/v1` } },
    },
  }
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (key === existingKey) continue
    result[key] = value
  }
  result[CONFIG_ENV] = JSON.stringify(next)
  return result
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Prepare the child environment for a Phanthy Code agent. For every other
 * agent — and on non-Windows platforms, where the sidecar discovery is not
 * implemented — the input env is returned unchanged.
 */
export async function preparePhanthyLaunchEnv(
  def: Pick<AcpAgentDef, 'id' | 'command'>,
  env: Record<string, string>,
  deps: PhanthySidecarDeps = {},
): Promise<Record<string, string>> {
  const platform = deps.platform ?? process.platform
  if (!isPhanthyAgent(def)) return env
  if (platform !== 'win32') return env

  const processEnv = deps.env ?? process.env
  const log = deps.log ?? (() => undefined)
  const findProxyPort = deps.findProxyPort ?? (() => findPhanthyProxyPort())
  let port = await findProxyPort()

  if (port === undefined) {
    const autostart = processEnv[AUTOSTART_ENV] !== '0'
    const findDesktop = deps.findDesktop ?? (() => findPhanthyDesktopExecutable(processEnv, execFileSync, existsSync, platform))
    const executable = autostart ? findDesktop() : undefined
    if (executable !== undefined) {
      const startDesktop = deps.startDesktop ?? startPhanthyDesktop
      if (startDesktop(executable)) {
        const now = deps.now ?? Date.now
        const sleep = deps.sleep ?? defaultSleep
        const timeoutMs = deps.timeoutMs ?? PHANTHY_SIDECAR_WAIT_MS
        const pollMs = deps.pollMs ?? PHANTHY_SIDECAR_POLL_MS
        const deadline = now() + timeoutMs
        while (now() < deadline) {
          await sleep(pollMs)
          port = await findProxyPort()
          if (port !== undefined) break
        }
        if (port === undefined) {
          log('phanthy: PhanthyWork was started but its sidecar proxy did not appear; using the direct endpoint')
        }
      }
    } else if (autostart) {
      log('phanthy: PhanthyWork desktop not found; using the direct endpoint')
    }
  }

  return port === undefined ? env : withPhanthySidecarBaseUrl(env, port)
}
