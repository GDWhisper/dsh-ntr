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
 * This module finds the sidecar proxy (Windows only: async `tasklist` +
 * `netstat`), and when the desktop app is not running starts it silently in
 * the tray (`PhanthyWork.exe --autostart`) and waits for the proxy to come up.
 * The launch command and args of the agent are left untouched, so a
 * user-installed `phanthy-codeo` (or a custom wrapper) keeps working exactly
 * as configured.
 */
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

import { configuredProgramKey, type AcpAgentDef } from '../protocol.ts'

/** How long to wait for the desktop sidecar proxy after starting PhanthyWork. */
export const PHANTHY_SIDECAR_WAIT_MS = 30_000
/** Poll interval while waiting for the sidecar proxy. */
export const PHANTHY_SIDECAR_POLL_MS = 500
/** Concurrent cold starts of the same executable within this window share one spawn. */
export const PHANTHY_START_DEDUPE_MS = 10_000
/** Timeout for one `/v1/messages` probe against a candidate listener. */
const PROBE_TIMEOUT_MS = 800
/** Timeout for one `tasklist` / `netstat` / `reg` helper invocation. */
const EXEC_TIMEOUT_MS = 5_000
/** Cancellation check granularity while sleeping between proxy polls. */
const CANCEL_SLICE_MS = 50
const SIDECAR_IMAGE = 'claude-sidecar.exe'
const DESKTOP_EXE = 'PhanthyWork.exe'
const CONFIG_ENV = 'PHANTHY_CODEO_CONFIG_CONTENT'
/** Set to `0` to disable the whole sidecar discovery/injection path. */
const SIDECAR_ENV = 'DSH_NTR_PHANTHY_SIDECAR'
/** Set to `0` to never start the desktop app automatically. */
const AUTOSTART_ENV = 'DSH_NTR_PHANTHY_AUTOSTART'

/** Run a helper command asynchronously and resolve with its stdout text. */
export type ExecFileAsync = (file: string, args: readonly string[], signal?: AbortSignal) => Promise<string>

export interface PhanthySidecarDeps {
  platform?: NodeJS.Platform
  /** Overrides the control env (tests); production reads the child env, which already includes `def.env`. */
  env?: NodeJS.ProcessEnv
  /** Discover the proxy port right now, or `undefined` when no sidecar is up. */
  findProxyPort?: () => Promise<number | undefined>
  /** Locate the PhanthyWork executable; `undefined` when it is not installed. */
  findDesktop?: () => string | undefined | Promise<string | undefined>
  /** Start the desktop silently in the tray; returns whether spawn was attempted. */
  startDesktop?: (executable: string) => boolean | Promise<boolean>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
  pollMs?: number
  log?: (line: string) => void
  /** Returns true once the caller tore down the launch and no longer needs the proxy. */
  isCancelled?: () => boolean
}

/**
 * Run a helper command asynchronously. The bridge never uses synchronous
 * child-process calls: `tasklist` / `netstat` / `reg` can take hundreds of
 * milliseconds on a busy Windows host and would stall SSE, RPC and every
 * other session in the Node process.
 */
export function execFileText(file: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    execFile(file, [...args], { encoding: 'utf8', windowsHide: true, timeout: EXEC_TIMEOUT_MS, signal }, (error, stdout) => {
      if (error !== null) reject(error)
      else resolve(String(stdout))
    })
  })
}

/**
 * Whether this agent definition should be routed through the PhanthyWork
 * sidecar. Keyed on the CONFIGURED program name (`configuredProgramKey`), the
 * same key every other per-program table in `src/bridge/` uses: the agent id
 * is user-editable, and a custom agent merely named `phanthy` may launch an
 * unrelated binary.
 */
export function isPhanthyAgent(def: Pick<AcpAgentDef, 'command'>): boolean {
  return configuredProgramKey(def.command) === 'phanthy-codeo'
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
  signal?: AbortSignal,
): Promise<number | undefined> {
  for (const port of ports) {
    if (signal?.aborted) return undefined
    const controller = new AbortController()
    const onAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: controller.signal,
      })
      await response.body?.cancel?.().catch(() => undefined)
      if (signal?.aborted) return undefined
      if (response.status === 401) return port
    } catch {
      // Unreachable, aborted, or not the proxy; try the next listener unless cancelled.
      if (signal?.aborted) return undefined
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  return undefined
}

/** Find the PhanthyWork sidecar proxy port, or `undefined` when none is listening. */
export async function findPhanthyProxyPort(
  exec: ExecFileAsync = execFileText,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<number | undefined> {
  if (signal?.aborted) return undefined
  let pids: string[]
  try {
    pids = parseSidecarPids(await exec('tasklist', ['/FI', `IMAGENAME eq ${SIDECAR_IMAGE}`, '/FO', 'CSV', '/NH'], signal))
  } catch {
    return undefined
  }
  if (pids.length === 0 || signal?.aborted) return undefined
  let netstat = ''
  try {
    netstat = await exec('netstat', ['-ano', '-p', 'TCP'], signal)
  } catch {
    return undefined
  }
  if (signal?.aborted) return undefined
  return probeSidecarProxyPort(parseSidecarListenPorts(netstat, pids), fetchImpl, signal)
}

/** Case-insensitive env lookup; plain objects from `childEnv` lose Windows' case-insensitivity. */
function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const target = name.toUpperCase()
  let found: string | undefined
  // Keep the last match so later overrides (e.g. `def.env` over host env) win.
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === target) found = value
  }
  return found
}

/** Merge two env records case-insensitively so `override` always beats duplicate keys in `base`. */
function mergeControlEnv(
  base: Record<string, string | undefined>,
  override: Record<string, string | undefined> | undefined,
): Record<string, string | undefined> {
  if (override === undefined) return base
  const merged: Record<string, string | undefined> = {}
  const overrideKeys = new Set(Object.keys(override).map(key => key.toUpperCase()))
  for (const [key, value] of Object.entries(base)) {
    if (!overrideKeys.has(key.toUpperCase())) merged[key] = value
  }
  for (const [key, value] of Object.entries(override)) {
    merged[key] = value
  }
  return merged
}

/** Split `reg query /s` output into per-key sections so fields never mix across subkeys. */
function parseRegSections(output: string): string[] {
  const sections: string[] = []
  let current: string[] = []
  for (const line of output.split(/\r?\n/)) {
    // Key headers start at column 0 in `reg query` output; value lines are indented.
    if (/^HKEY_/i.test(line)) {
      if (current.length > 0) sections.push(current.join('\n'))
      current = [line]
    } else if (current.length > 0 || line.trim() !== '') {
      current.push(line)
    }
  }
  if (current.length > 0) sections.push(current.join('\n'))
  return sections
}

/** Read one `REG_SZ` / `REG_EXPAND_SZ` value by field name from a `reg query` section. */
function regStringField(output: string, field: string, stripIconIndex = false): string | undefined {
  const match = new RegExp(`^\\s*${field}\\s+REG_(?:EXPAND_)?SZ\\s+(.*?)\\s*$`, 'im').exec(output)
  const raw = match?.[1]?.trim()
  if (raw === undefined || raw === '') return undefined
  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1)
    return end === -1 ? undefined : raw.slice(1, end)
  }
  // Only an unquoted DisplayIcon may carry an icon index suffix: `path.exe,0`.
  return stripIconIndex ? raw.replace(/,\s*-?\d+$/, '').trim() : raw
}

/**
 * Locate `PhanthyWork.exe`. PhanthyWork's installer allows a custom drive
 * (`D:\Program Files\PhanthyWork`), so common paths alone are not enough: fall
 * back to the Windows uninstall entry's `DisplayIcon` / `InstallLocation`
 * values only (`UninstallString` and other fields are ignored).
 */
export async function findPhanthyDesktopExecutable(
  env: NodeJS.ProcessEnv = process.env,
  exec: ExecFileAsync = execFileText,
  exists: (path: string) => boolean = existsSync,
  platform: NodeJS.Platform = process.platform,
  log: (line: string) => void = () => undefined,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const override = envValue(env, 'PHANTHY_WORK_EXE')
  if (override !== undefined && override !== '') {
    if (exists(override)) return override
    log(`phanthy: PHANTHY_WORK_EXE does not exist: ${override}`)
  }

  const localAppData = envValue(env, 'LOCALAPPDATA')
  const roots = [
    envValue(env, 'ProgramFiles'),
    envValue(env, 'ProgramFiles(x86)'),
    localAppData === undefined ? undefined : win32.join(localAppData, 'Programs'),
  ]
  for (const root of roots) {
    if (root === undefined || root === '') continue
    const candidate = win32.join(root, 'PhanthyWork', DESKTOP_EXE)
    if (exists(candidate)) return candidate
  }

  if (platform !== 'win32') return undefined
  const uninstallRoots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ]
  for (const root of uninstallRoots) {
    if (signal?.aborted) return undefined
    let output = ''
    try {
      output = await exec('reg', ['query', root, '/s', '/f', 'PhanthyWork', '/d'], signal)
    } catch {
      if (signal?.aborted) return undefined
      continue
    }
    if (signal?.aborted) return undefined
    for (const section of parseRegSections(output)) {
      // DisplayIcon is the executable itself; InstallLocation is its folder.
      const icon = regStringField(section, 'DisplayIcon', true)
      if (icon !== undefined && /[\\/]PhanthyWork\.exe$/i.test(icon) && exists(icon)) return icon
      const dir = regStringField(section, 'InstallLocation')
      if (dir !== undefined && dir !== '') {
        const candidate = win32.join(dir, DESKTOP_EXE)
        if (exists(candidate)) return candidate
      }
    }
  }
  return undefined
}

/** Start PhanthyWork silently in the tray (`--autostart`). Never throws. */
export function startPhanthyDesktop(
  executable: string,
  onError?: (error: Error) => void,
): boolean {
  try {
    const child = spawn(executable, ['--autostart'], { detached: true, stdio: 'ignore', windowsHide: true })
    // A spawn failure is emitted asynchronously; without a listener it would
    // crash the host process. Forward it so callers can clear dedupe state and log it.
    child.on('error', (error) => { onError?.(error) })
    child.unref()
    return true
  } catch {
    return false
  }
}

const recentStarts = new Map<string, { at: number; pending: Promise<boolean> }>()

/**
 * Start the desktop at most once per executable within `dedupeMs`. Two
 * Phanthy sessions cold-starting together then share one `--autostart` launch
 * instead of each spawning PhanthyWork. A failed spawn (sync or async) is not
 * cached.
 */
export function startPhanthyDesktopOnce(
  executable: string,
  start: (exe: string, onAsyncError?: (error: Error) => void) => boolean = startPhanthyDesktop,
  now: () => number = Date.now,
  dedupeMs: number = PHANTHY_START_DEDUPE_MS,
  log: (line: string) => void = () => undefined,
): Promise<boolean> {
  const key = executable.toLowerCase()
  const current = now()
  const existing = recentStarts.get(key)
  if (existing !== undefined && current - existing.at < dedupeMs) return existing.pending
  let pending: Promise<boolean>
  const onAsyncError = (error: Error): void => {
    if (recentStarts.get(key)?.pending === pending) recentStarts.delete(key)
    log(`phanthy: failed to start ${executable}: ${error.message}`)
  }
  pending = Promise.resolve()
    .then(() => start(executable, onAsyncError))
    .catch(() => false)
    .then((ok) => {
      if (!ok && recentStarts.get(key)?.pending === pending) recentStarts.delete(key)
      return ok
    })
  recentStarts.set(key, { at: current, pending })
  return pending
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readConfigObject(env: Record<string, string | undefined>): Record<string, unknown> | undefined {
  const raw = envValue(env, CONFIG_ENV)
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Whether `def.env` explicitly sets `provider.phanthy.options.baseURL`. */
export function hasExplicitPhanthyBaseUrl(defEnv: Record<string, string> | undefined): boolean {
  if (defEnv === undefined) return false
  const config = readConfigObject(defEnv)
  const provider = isRecord(config?.provider) ? config.provider : undefined
  const phanthy = isRecord(provider?.phanthy) ? provider.phanthy : undefined
  const options = isRecord(phanthy?.options) ? phanthy.options : undefined
  return typeof options?.baseURL === 'string' && options.baseURL.trim() !== ''
}

/**
 * Return a copy of `env` whose `PHANTHY_CODEO_CONFIG_CONTENT` points the
 * `phanthy` provider at the sidecar proxy, preserving every other config key
 * the user (or the wrapper) put there. Malformed config is replaced and
 * reported through `log` so the dropped settings are not silently lost.
 */
export function withPhanthySidecarBaseUrl(
  env: Record<string, string>,
  port: number,
  log: (line: string) => void = () => undefined,
): Record<string, string> {
  let config: Record<string, unknown> = {}
  const raw = envValue(env, CONFIG_ENV)
  if (raw !== undefined && raw.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed)) config = parsed
      else log(`phanthy: ${CONFIG_ENV} is not a JSON object; replacing it with the sidecar config`)
    } catch {
      log(`phanthy: ${CONFIG_ENV} is not valid JSON; replacing it with the sidecar config`)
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
    if (key.toUpperCase() === CONFIG_ENV) continue
    result[key] = value
  }
  result[CONFIG_ENV] = JSON.stringify(next)
  return result
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Create an AbortController that aborts promptly when `isCancelled` turns true. */
function createCancelController(isCancelled?: () => boolean): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  if (isCancelled === undefined) return { signal: controller.signal, dispose: () => undefined }
  if (isCancelled()) {
    controller.abort()
    return { signal: controller.signal, dispose: () => undefined }
  }
  const timer = setInterval(() => {
    if (!isCancelled()) return
    controller.abort()
    clearInterval(timer)
  }, CANCEL_SLICE_MS)
  timer.unref?.()
  return { signal: controller.signal, dispose: () => clearInterval(timer) }
}

/** Sleep in short slices so a teardown during the 30s wait returns promptly. */
async function sleepCancellable(
  ms: number,
  sleep: (ms: number) => Promise<void>,
  cancelled: () => boolean,
): Promise<boolean> {
  let remaining = ms
  while (remaining > 0) {
    if (cancelled()) return false
    const slice = Math.min(CANCEL_SLICE_MS, remaining)
    await sleep(slice)
    remaining -= slice
  }
  return !cancelled()
}

/**
 * Prepare the child environment for a Phanthy Code agent. For every other
 * agent — and on non-Windows platforms, where the sidecar discovery is not
 * implemented — the input env is returned unchanged.
 *
 * Precedence:
 * - `DSH_NTR_PHANTHY_SIDECAR=0` (host env or `def.env`) disables discovery and
 *   injection entirely;
 * - an explicit `provider.phanthy.options.baseURL` in `def.env`'s
 *   `PHANTHY_CODEO_CONFIG_CONTENT` is kept as-is (e.g. a paid plan using the
 *   direct endpoint);
 * - otherwise the proxy baseURL is injected when the sidecar answers, or the
 *   env is returned unchanged with a log line explaining the fallback.
 */
export async function preparePhanthyLaunchEnv(
  def: Pick<AcpAgentDef, 'command' | 'env'>,
  env: Record<string, string>,
  deps: PhanthySidecarDeps = {},
): Promise<Record<string, string>> {
  const platform = deps.platform ?? process.platform
  if (!isPhanthyAgent(def)) return env
  if (platform !== 'win32') return env

  // `env` is already the child env (host env + `def.env`), so control vars set
  // in the settings panel's agent env are honoured; `deps.env` lets tests
  // inject them without touching the process environment.
  const controlEnv = mergeControlEnv(env, deps.env)
  if (envValue(controlEnv, SIDECAR_ENV) === '0') return env
  if (hasExplicitPhanthyBaseUrl(def.env)) return env

  const log = deps.log ?? (() => undefined)
  const cancel = createCancelController(deps.isCancelled)
  const cancelled = (): boolean => cancel.signal.aborted || deps.isCancelled?.() === true
  const findProxyPort = deps.findProxyPort ?? (() => findPhanthyProxyPort(execFileText, fetch, cancel.signal))
  try {
    if (cancelled()) return env
    let port = await findProxyPort()
    if (cancelled()) return env

    if (port === undefined) {
      const autostart = envValue(controlEnv, AUTOSTART_ENV) !== '0'
      if (autostart) {
        const findDesktop = deps.findDesktop
          ?? (() => findPhanthyDesktopExecutable(controlEnv, execFileText, existsSync, platform, log, cancel.signal))
        const executable = await findDesktop()
        if (cancelled()) return env
        if (executable !== undefined) {
          const now = deps.now ?? Date.now
          let spawnFailed = false
          const startDesktop = deps.startDesktop
            ?? ((exe: string) => startPhanthyDesktopOnce(
              exe,
              (target, onAsyncError) => startPhanthyDesktop(target, (error) => {
                spawnFailed = true
                onAsyncError?.(error)
              }),
              now,
              PHANTHY_START_DEDUPE_MS,
              log,
            ))
          const started = await startDesktop(executable)
          if (cancelled()) return env
          if (started && !spawnFailed) {
            const sleep = deps.sleep ?? defaultSleep
            const timeoutMs = deps.timeoutMs ?? PHANTHY_SIDECAR_WAIT_MS
            const pollMs = deps.pollMs ?? PHANTHY_SIDECAR_POLL_MS
            const deadline = now() + timeoutMs
            while (now() < deadline && !spawnFailed) {
              if (!await sleepCancellable(pollMs, sleep, () => cancelled() || spawnFailed)) {
                return env
              }
              if (spawnFailed) return env
              port = await findProxyPort()
              if (cancelled() || spawnFailed) return env
              if (port !== undefined) break
            }
            if (port === undefined && !spawnFailed) {
              log('phanthy: PhanthyWork was started but its sidecar proxy did not appear; using the direct endpoint')
            }
          }
        } else {
          log('phanthy: PhanthyWork desktop not found; using the direct endpoint')
        }
      }
    }

    if (port === undefined) return env
    return withPhanthySidecarBaseUrl(env, port, log)
  } finally {
    cancel.dispose()
  }
}
