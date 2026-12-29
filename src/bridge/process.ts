import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { accessSync, constants, existsSync, realpathSync } from 'node:fs'

import { AcpError, quoteCommandToken } from '../impl.ts'
import type { AcpAgentDef, AgentInstallPlan, DetectedAgentInfo } from '../protocol.ts'
import { AGENT_PRESETS, type AgentInstallRecipe, type AgentInstallStep, type AgentPreset } from './state-paths.ts'

function executableLaunchPath(candidate: string): string {
  if (process.platform === 'win32') return realpathSync(candidate)
  // Anchor the directory before spawn changes cwd. Multicall programs dispatch on the link name.
  return join(realpathSync.native(dirname(candidate)), basename(candidate))
}

export function findExecutable(command: string): string | undefined {
  if (command.includes('/') || command.includes('\\')) {
    if (existsSync(command)) {
      try {
        accessSync(command, constants.X_OK)
        return executableLaunchPath(command)
      } catch {
        return undefined
      }
    }
    return undefined
  }

  const envPath = process.env.PATH ?? ''
  const dirs = envPath.split(delimiter).filter(Boolean)
  const extraDirs = [
    join(homedir(), '.pi', 'agent', 'bin'),
    join(homedir(), '.bun', 'bin'),
    join(homedir(), '.local', 'bin'),
  ]
  const allDirs = [...new Set([...dirs, ...extraDirs])]

  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ? process.env.PATHEXT.split(';') : ['.exe', '.cmd', '.bat'])
    : ['']

  for (const dir of allDirs) {
    for (const ext of extensions) {
      const candidate = join(dir, `${command}${ext}`)
      if (existsSync(candidate)) {
        try {
          accessSync(candidate, constants.X_OK)
          return executableLaunchPath(candidate)
        } catch {
          // Continue searching
        }
      }
    }
  }
  return undefined
}

/**
 * Stop an installer AND everything it spawned.
 *
 * A vendored installer is a shell that starts `curl | sh` (or a PowerShell that
 * starts MSI-ish children); killing only the direct child leaves those holding
 * file locks and, on Windows, a wedged `npm`. Constraint 26 already requires a
 * tree kill for the same reason on the agent path.
 */
function killInstaller(child: ReturnType<typeof spawn>): void {
  const pid = child.pid
  if (pid !== undefined && process.platform === 'win32') {
    killProcessTree(pid)
    return
  }
  // POSIX: the installer runs in its own process group (`detached`), so a
  // negative pid reaches the pipeline children too.
  try {
    if (pid !== undefined && process.platform !== 'win32') process.kill(-pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch { /* already gone */ }
}

/** Budget for one `npm install -g` triggered by `npmPackage` (cold installs are slow). */
const NPM_INSTALL_TIMEOUT_MS = 180_000

/** A generated Windows shim: what every npm-installed agent resolves to (`codebuddy.CMD`). */
const WINDOWS_SHIM_PATTERN = /\.(?:cmd|bat)$/i

/** cmd.exe metacharacters that force quoting; inside a quoted run they are literal. */
const CMD_QUOTE_TRIGGER = /[\s"&|<>^()]/

/** Quote one command-line token for `cmd.exe`. */
function quoteForCmd(token: string): string {
  if (token !== '' && !CMD_QUOTE_TRIGGER.test(token)) return token
  return `"${token.replaceAll('"', '\\"')}"`
}

export interface ShimLaunch {
  command: string
  args: string[]
  /** The caller must pass `windowsVerbatimArguments: true` (see below). */
  verbatim: boolean
}

/**
 * Turn a resolved executable + argv into a spawnable launch.
 *
 * WHY: on Windows every npm-installed ACP agent is a generated `.cmd` shim
 * (`codebuddy`, `pi-acp`, `omp`, `npx` — `findExecutable` finds them through
 * PATHEXT), and Node ≥ 20.12 refuses to spawn a `.cmd`/`.bat` with `shell:false`
 * (the BatBadBut fix): it throws `EINVAL` before the process exists. The shim is
 * therefore handed to `cmd.exe`, which is what CreateProcess used to do for us.
 *
 * The two non-obvious details, both measured on Windows:
 *  - `windowsVerbatimArguments` — otherwise libuv re-quotes our argument with
 *    MSVCRT rules, turning the embedded quotes into `\"`, which cmd.exe does not
 *    treat as an escape; the whole line then fails as "not recognized".
 *  - the outer quote pair — `/s` strips the first and last quote of the `/c`
 *    string, so the line must be wrapped for the quoted program path to survive.
 *
 * `cmd` expands `%VAR%` even inside quotes; that is the one thing this cannot
 * neutralize (a literal `%` in a shim path or argument is not a real case).
 */
export function windowsShimLaunch(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  comspec: string = process.env.ComSpec ?? process.env.COMSPEC ?? 'cmd.exe',
): ShimLaunch {
  if (platform !== 'win32' || !WINDOWS_SHIM_PATTERN.test(command)) {
    return { command, args: [...args], verbatim: false }
  }
  const line = [command, ...args].map(quoteForCmd).join(' ')
  return { command: comspec, args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
}

/**
 * Kill a Windows process tree — the counterpart of the POSIX process-GROUP kill
 * the bridge does elsewhere (see `AgentBridge.killChild`).
 *
 * It must run while the tree is intact: a `.cmd` shim is launched through
 * `cmd.exe`, so killing the direct child first re-parents the agent and
 * `taskkill /T` can no longer reach it (measured: the agent survived `stop()`).
 * Best effort — `taskkill` is absent from no Windows this runs on, and a
 * failure here only means the OS reclaims the process later.
 */
export function killProcessTree(pid: number): ChildProcess | undefined {
  try {
    const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
    killer.on('error', () => { /* nothing else to try; the OS reaps it eventually */ })
    // Handed back so a caller that wants to wait can; the existing
    // fire-and-forget callers simply ignore it.
    return killer
  } catch {
    return undefined
  }
}

/** Every agent child this host started and has not seen exit yet, by pid. */
const liveChildPids = new Set<number>()
/** Whether the process-exit reaper is already installed (installed once). */
let exitReaperArmed = false

/** Remember a freshly spawned agent child for the last-resort reaper. */
export function trackAgentChild(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  liveChildPids.add(pid)
  // Both events: `exit` is the process fact, `close` is it plus its stdio being
  // closed. Whichever comes first forgets the pid.
  const forget = (): void => { liveChildPids.delete(pid) }
  child.once('exit', forget)
  child.once('close', forget)
  if (exitReaperArmed) return
  exitReaperArmed = true
  process.once('exit', reapLiveChildren)
}

/**
 * Last resort for a host that leaves without a graceful teardown: an unhandled
 * crash that still runs `exit`, an explicit `process.exit()`, or a disposer the
 * host never awaited. Only SYNC calls are legal here — the `exit` event cannot
 * wait for a promise — hence `spawnSync` and a bare `process.kill`.
 *
 * Deliberately NOT a `SIGINT` / `SIGTERM` handler: registering one flips the
 * host's own default disposition (killing the default "exit on Ctrl-C", or
 * double-handling the host's shutdown and hanging it). A host that handles the
 * signal itself still reaches `exit`; one that is SIGKILLed can run nothing at
 * all (see AGENTS/protocol.md §7 for that limit).
 */
function reapLiveChildren(): void {
  for (const pid of liveChildPids) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      } else {
        // The child was spawned `detached`, so it leads its own process group:
        // -pid reaches everything it started (same reasoning as the graceful
        // POSIX kill).
        process.kill(-pid, 'SIGKILL')
      }
    } catch { /* already gone, or no permission left to try */ }
  }
  liveChildPids.clear()
}

/**
 * The second — and last — slice after the escalation kill (`SIGKILL` on POSIX,
 * a second `taskkill /T /F` on Windows). Deliberately short: past this point
 * the child is the OS's problem (plus the exit reaper, see `reapLiveChildren`).
 *
 * `disposeChild` RESERVES this inside the budget it is handed, so every caller's
 * number means the WHOLE disposal — graceful wait plus escalation wait — and
 * never just the first one.
 */
const KILL_ESCALATION_GRACE_MS = 500

/**
 * Short Windows graceful-exit window after closing `stdin` before spawning
 * `taskkill /T /F`.
 *
 * Well-behaved stdio ACP agents exit within ~30 ms once `stdin` closes, while
 * spawning `taskkill.exe` costs ~1.1–2.2 s on Windows and adds process-table
 * pressure. Waiting briefly on the child handle first skips `taskkill`
 * completely for clean exits, while a hung agent or `.cmd` shim wrapper that
 * ignores EOF still gets the full tree kill inside the same `budgetMs`.
 */
const WINDOWS_GRACEFUL_STDIN_EXIT_MS = 200

/**
 * Minimum time reserved for the first `taskkill /T /F` attempt before
 * `disposeChild` is allowed to spend part of `budgetMs` on the graceful
 * stdin-EOF wait. Without this floor, a short remaining budget (e.g. 600 ms)
 * would spend `budgetMs - 500` on EOF, collapse `firstKillWait` to 0, and
 * immediately run `child.kill("SIGKILL")` before `taskkill /T` can enumerate
 * a `.cmd` shim's process tree.
 */
const WINDOWS_TREE_KILL_HEADROOM_MS = 1_000

/**
 * End the child's stdin, dispatch the platform kill, and wait until the process
 * is gone — bounded, and never rejecting.
 *
 * The escalation is deliberately platform-shaped: POSIX gets a process-GROUP
 * `SIGKILL` (an agent that ignores SIGTERM is exactly what a second signal is
 * for), Windows a second `taskkill /T /F` (the first may never have run at all:
 * a failed spawn of `taskkill` is swallowed by `killProcessTree`).
 */
export async function disposeChild(child: ChildProcess, budgetMs: number): Promise<void> {
  // ONE deadline for the whole disposal: the escalation wait comes out of the
  // same budget, so `budgetMs` can never turn into "grace period + grace
  // period" (see `KILL_ESCALATION_GRACE_MS`).
  const deadline = Date.now() + Math.max(0, budgetMs)
  const stdinWasWritable = child.stdin != null && !child.stdin.destroyed && !child.stdin.writableEnded
  try {
    child.stdin?.end()
  } catch { /* already gone */ }
  const pid = child.pid
  if (pid === undefined) return
  // A child that already exited may have had its pid reused: signalling it
  // would reach an unrelated process (group). Nothing left to kill.
  if (child.exitCode !== null || child.signalCode !== null) return
  const windows = process.platform === 'win32'
  if (windows) {
    // Graceful half first: `stdin.end()` above tells a compliant stdio agent to
    // leave on its own. Only spend time waiting when stdin was actually closed
    // by us AND the remaining budget still leaves room for both the initial
    // `taskkill /T` pass and the escalation slice.
    const spareForGraceful = deadline - Date.now() - KILL_ESCALATION_GRACE_MS - WINDOWS_TREE_KILL_HEADROOM_MS
    if (stdinWasWritable && spareForGraceful > 0) {
      const gracefulBudget = Math.min(WINDOWS_GRACEFUL_STDIN_EXIT_MS, spareForGraceful)
      if (await waitForChildExit(child, gracefulBudget)) return
      if (child.exitCode !== null || child.signalCode !== null) return
    }
    // Parity with the POSIX branch, which kills the whole process GROUP: on
    // Windows "the group" is the process tree, and it has to be killed while
    // the tree is intact — killing the direct child first (a `cmd.exe` shim
    // wrapper, see `windowsShimLaunch`) re-parents the agent out of
    // `taskkill /T`'s reach.
    killProcessTree(pid)
  } else {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  }
  // Everything except the escalation slice: the second wait is only there to
  // confirm a SIGKILL / taskkill landed, and it must fit inside the same budget.
  const firstKillWait = Math.max(0, deadline - Date.now() - KILL_ESCALATION_GRACE_MS)
  if (await waitForChildExit(child, firstKillWait)) return
  if (windows) {
    // Redundant tree attempt first, then the backstop that spawns nothing.
    //
    // `taskkill` is itself a process: measured on this machine it needs
    // ~1.1 s to land on an idle box and ~2.2 s under process-creation
    // pressure, while `child.kill` is TerminateProcess on a handle we already
    // hold — immediate, and it cannot fail for lack of process quota. Without
    // it, a budget spent waiting on the external killer runs out with the
    // child still alive even though the OS could have ended it at once.
    //
    // Order is load-bearing: the handle kill only takes the DIRECT child, so a
    // `cmd.exe` shim must still be alive when `/T` enumerates, or the agent it
    // spawned is re-parented out of reach (see `killProcessTree`). Hence the
    // tree attempt above runs first, and this runs only after it failed.
    killProcessTree(pid)
    try {
      child.kill('SIGKILL')
    } catch { /* already gone */ }
  } else {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch { /* already gone */ }
  }
  // Whatever is left of the deadline, never a fresh grace period.
  await waitForChildExit(child, Math.max(0, deadline - Date.now()))
}

/** Resolve true once the child is gone, false when the budget runs out first. */
export function waitForChildExit(child: ChildProcess, budgetMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (gone: boolean): void => {
      if (timer !== undefined) clearTimeout(timer)
      child.off('exit', onGone)
      child.off('close', onGone)
      resolve(gone)
    }
    const onGone = (): void => { settle(true) }
    timer = setTimeout(() => { settle(false) }, budgetMs)
    // The host may exit while this waits; an armed timer must not hold it open.
    timer.unref?.()
    child.once('exit', onGone)
    child.once('close', onGone)
  })
}

/**
 * Globally install an agent's npm package. The package name reaches the
 * installer as a spawn argv item; on Windows the installer needs a shell,
 * which is exactly why `validateAgentDef` restricts `npmPackage` to a
 * charset with no shell metacharacters.
 */
/** argv for one global npm install; exported so tests pin the flag wiring. */
export function npmInstallArgs(pkg: string, ignoreScripts = false): string[] {
  return ['install', '-g', '--no-fund', '--no-audit', ...(ignoreScripts ? ['--ignore-scripts'] : []), pkg]
}

export function npmInstallGlobal(pkg: string, onLog: (line: string) => void = () => {}, ignoreScripts = false): Promise<void> {
  return new Promise((resolveInstall, rejectInstall) => {
    let settled = false
    const flags = ignoreScripts ? ' --ignore-scripts' : ''
    const commandLine = `npm install -g${flags} ${pkg}`
    onLog(`[dsh-ntr] "${pkg}" not found on PATH — running: ${commandLine}`)
    const child = spawn('npm', npmInstallArgs(pkg, ignoreScripts), {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      // Never flash a console window in the desktop host, and own the process
      // group so a timeout can take the whole tree (`killInstaller`).
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    const output: string[] = []
    const collect = (chunk: unknown) => {
      for (const raw of String(chunk).split('\n')) {
        const line = raw.trim()
        if (line === '') continue
        output.push(line)
        if (output.length > 40) output.splice(0, output.length - 40)
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', collect)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', collect)
    const timer = setTimeout(() => {
      killInstaller(child)
      settle(new AcpError('agent_unreachable', `acp: ${commandLine} timed out after ${NPM_INSTALL_TIMEOUT_MS}ms; output: ${output.slice(-5).join(' | ')}`))
    }, NPM_INSTALL_TIMEOUT_MS)
    timer.unref?.()
    child.on('error', error => {
      settle(new AcpError('agent_unreachable', `acp: ${commandLine} failed to run: ${error.message}`))
    })
    child.on('exit', (code, signal) => {
      if (code === 0) {
        onLog(`[dsh-ntr] ${commandLine} finished`)
        settle(undefined)
        return
      }
      for (const line of output.slice(-5)) onLog(line)
      settle(new AcpError('agent_unreachable', `acp: ${commandLine} exited code=${String(code)} signal=${String(signal)}; output: ${output.slice(-5).join(' | ')}`))
    })

    function settle(error: AcpError | undefined): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error === undefined) resolveInstall()
      else rejectInstall(error)
    }
  })
}

export interface ExecutableResolution {
  command: string
  /** True when the npm auto-install ran during this resolution. */
  installed: boolean
}

/**
 * Resolve the spawn command for an agent def: PATH lookup first, then — when
 * the command is missing and the def carries `npmPackage` — a global install
 * and a second lookup. When nothing resolves the original command comes back
 * untouched so the spawn itself fails with the familiar ENOENT.
 */
export async function ensureAgentExecutable(
  def: Pick<AcpAgentDef, 'command' | 'npmPackage'>,
  install: (pkg: string, onLog: (line: string) => void) => Promise<void> = (pkg, onLog) => npmInstallGlobal(pkg, onLog),
  onLog: (line: string) => void = () => {},
  /**
   * Called when the auto-install is about to run — the only point that proves
   * an install was TRIED. A configured `npmPackage` alone does not (see
   * `StartAttempt.installTried`), and a throw below would otherwise leave no
   * trace of the attempt.
   */
  onInstallStart: () => void = () => {},
): Promise<ExecutableResolution> {
  const found = findExecutable(def.command)
  if (found !== undefined) return { command: found, installed: false }
  if (def.npmPackage === undefined || def.npmPackage === '') return { command: def.command, installed: false }
  onInstallStart()
  await install(def.npmPackage, onLog)
  const retry = findExecutable(def.command)
  if (retry === undefined) {
    onLog(`[dsh-ntr] ${def.npmPackage} installed but "${def.command}" is still not resolvable on PATH`)
  }
  return { command: retry ?? def.command, installed: true }
}

/** Budget for one vendor install script (it downloads a release archive). */
const SCRIPT_INSTALL_TIMEOUT_MS = 300_000

export interface ResolvedInstallStep {
  kind: 'npm' | 'script'
  command: string
  /** The npm package to hand to `npmInstallGlobal`; absent for scripts. */
  package?: string
  ignoreScripts?: boolean
}

export interface ResolvedInstallPlan {
  kind: AgentInstallPlan['kind']
  /** Display/confirmation text: the command, or every step's command joined by '\n'. */
  command: string
  steps: ResolvedInstallStep[]
}

function resolveInstallStep(
  step: AgentInstallStep,
  platform: NodeJS.Platform,
): ResolvedInstallStep | undefined {
  if (step.kind === 'npm') {
    const flags = step.ignoreScripts === true ? ' --ignore-scripts' : ''
    return {
      kind: 'npm',
      command: `npm install -g${flags} ${step.package}`,
      package: step.package,
      ...(step.ignoreScripts === true ? { ignoreScripts: true } : {}),
    }
  }
  // A vendor that documents only one platform (goose) offers no button on the
  // other; inventing a command there would install nothing we verified.
  const command = platform === 'win32' ? step.windows : step.posix
  if (command === undefined || command.trim() === '') return undefined
  return { kind: 'script', command }
}

/**
 * Resolve one preset's recipe for this platform.
 *
 * Detection calls this per row, so the settings page can show the EXACT line
 * that would run without a second round trip; `agent/install` resolves it again
 * from the same recipe, so what the user confirmed is what executes.
 */
export function resolveInstallPlan(
  recipe: AgentInstallRecipe | undefined,
  platform: NodeJS.Platform = process.platform,
): ResolvedInstallPlan | undefined {
  if (recipe === undefined) return undefined
  if (recipe.kind === 'steps') {
    const steps: ResolvedInstallStep[] = []
    for (const raw of recipe.steps) {
      const step = resolveInstallStep(raw, platform)
      if (step === undefined) return undefined
      steps.push(step)
    }
    if (steps.length === 0) return undefined
    if (steps.length === 1) return { kind: steps[0]!.kind, command: steps[0]!.command, steps }
    return { kind: 'steps', command: steps.map(step => step.command).join('\n'), steps }
  }
  const step = resolveInstallStep(recipe, platform)
  if (step === undefined) return undefined
  return { kind: step.kind, command: step.command, steps: [step] }
}

/** The preset row behind an agent id (a custom agent has none). */
export function presetOf(agentId: string): AgentPreset | undefined {
  return AGENT_PRESETS.find(preset => preset.id === agentId)
}

/**
 * The install a row may offer. A configured `npmPackage` wins over the preset —
 * the user said what their agent actually is — and a preset with no verified
 * recipe offers nothing at all rather than a guessed command.
 */
export function installPlanForAgent(
  agentId: string,
  def: Pick<AcpAgentDef, 'npmPackage'> | undefined,
  platform: NodeJS.Platform = process.platform,
): ResolvedInstallPlan | undefined {
  const explicit = def?.npmPackage?.trim()
  if (explicit !== undefined && explicit !== '') {
    return resolveInstallPlan({ kind: 'npm', package: explicit }, platform)
  }
  return resolveInstallPlan(presetOf(agentId)?.install, platform)
}

/** Runs one resolved step; injectable so multi-step ordering is testable. */
export type InstallStepRunner = (
  step: ResolvedInstallStep,
  onLog: (line: string) => void,
  timeoutMs: number,
) => Promise<void>

/** Run one vendor install script through the platform shell. */
function runInstallScript(
  command: string,
  onLog: (line: string) => void,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolveInstall, rejectInstall) => {
    let settled = false
    const output: string[] = []
    onLog(`[dsh-ntr] running: ${command}`)
    // The recipe is ours, never user input: no interpolation happens here, and
    // the whole line is one shell program string on purpose (the vendors ship
    // `curl … | sh` / `irm … | iex`).
    const child = process.platform === 'win32'
      ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      : spawn('/bin/sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const collect = (chunk: unknown) => {
      for (const raw of String(chunk).split('\n')) {
        const line = raw.trim()
        if (line === '') continue
        output.push(line)
        if (output.length > 40) output.splice(0, output.length - 40)
        onLog(line)
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', collect)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', collect)
    const timer = setTimeout(() => {
      killInstaller(child)
      settle(new AcpError('agent_unreachable', `acp: install script timed out after ${String(timeoutMs)}ms; output: ${output.slice(-5).join(' | ')}`))
    }, timeoutMs)
    timer.unref?.()
    child.on('error', error => {
      settle(new AcpError('agent_unreachable', `acp: install script failed to run: ${error.message}`))
    })
    child.on('exit', (code, signal) => {
      if (code === 0) {
        onLog('[dsh-ntr] install script finished')
        settle(undefined)
        return
      }
      settle(new AcpError('agent_unreachable', `acp: install script exited code=${String(code)} signal=${String(signal)}; output: ${output.slice(-5).join(' | ')}`))
    })

    function settle(error: AcpError | undefined): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error === undefined) resolveInstall()
      else rejectInstall(error)
    }
  })
}

function runInstallStep(
  step: ResolvedInstallStep,
  onLog: (line: string) => void,
  timeoutMs: number,
): Promise<void> {
  if (step.kind === 'npm') {
    if (step.package === undefined) {
      return Promise.reject(new AcpError('bad_payload', 'acp: npm install plan without a package'))
    }
    return npmInstallGlobal(step.package, onLog, step.ignoreScripts === true)
  }
  return runInstallScript(step.command, onLog, timeoutMs)
}

/**
 * Run one install plan.
 *
 * `npm` reuses {@link npmInstallGlobal} — the same bounded, logged global
 * install the first-spawn fallback already uses — while a vendor script runs
 * through the platform shell. Multi-step plans run their steps in order and
 * stop at the first failure. Every command streams output into `onLog`, and
 * all of them are invoked ONLY after the user confirmed `plan.command`
 * verbatim (nothing here executes silently).
 */
export async function runInstallSteps(
  steps: readonly ResolvedInstallStep[],
  runStep: InstallStepRunner,
  onLog: (line: string) => void,
  timeoutMs: number,
): Promise<void> {
  for (const [index, step] of steps.entries()) {
    if (steps.length > 1) {
      onLog(`[dsh-ntr] install step ${String(index + 1)}/${String(steps.length)}: ${step.command}`)
    }
    await runStep(step, onLog, timeoutMs)
  }
}

export async function runAgentInstall(
  plan: ResolvedInstallPlan,
  onLog: (line: string) => void = () => {},
  timeoutMs: number = SCRIPT_INSTALL_TIMEOUT_MS,
  runStep: InstallStepRunner = runInstallStep,
): Promise<void> {
  await runInstallSteps(plan.steps, runStep, onLog, timeoutMs)
}

export function detectHostAgents(configuredDefs: readonly AcpAgentDef[]): DetectedAgentInfo[] {
  /** The wire carries only the decided command line; packages stay host-side. */
  function installFieldFor(plan: ResolvedInstallPlan | undefined): { install?: AgentInstallPlan } {
    return plan === undefined ? {} : { install: { kind: plan.kind, command: plan.command } }
  }
  const presetEntries = AGENT_PRESETS.map(preset => {
    const current = configuredDefs.find(d => d.id === preset.id)
    let detectedPath: string | undefined
    if (current !== undefined) {
      // A configured agent launches its OWN command: probing the preset's
      // default executable names would report a working custom wrapper as
      // missing (and a missing custom command could hide behind a preset
      // binary that is on PATH).
      detectedPath = findExecutable(current.command)
    } else {
      for (const exe of preset.executables) {
        const found = findExecutable(exe)
        if (found !== undefined) {
          detectedPath = found
          break
        }
      }
    }
    return {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      detected: detectedPath !== undefined,
      executablePath: detectedPath,
      defaultCommand: preset.defaultCommand,
      defaultArgs: [...preset.defaultArgs],
      ...(preset.defaultEnv === undefined ? {} : { defaultEnv: { ...preset.defaultEnv } }),
      currentConfig: current,
      ...installFieldFor(installPlanForAgent(preset.id, current)),
    }
  })
  // Configured agents outside the preset table (custom ids created in the
  // panel) surface as their own detect entries so the browser can edit their
  // full connection form — env / npmPackage / title exist only on
  // `currentConfig`, which the synthesized client-side fallback lacks.
  const presetIds = new Set(presetEntries.map(entry => entry.id))
  const customEntries = configuredDefs
    .filter(def => !presetIds.has(def.id))
    .map(def => {
      const executablePath = findExecutable(def.command)
      return {
        id: def.id,
        name: def.title ?? def.id,
        description: `Custom ACP agent (command: ${def.command})`,
        detected: executablePath !== undefined,
        executablePath,
        defaultCommand: def.command,
        defaultArgs: [...(def.args ?? [])],
        currentConfig: def,
        ...installFieldFor(installPlanForAgent(def.id, def)),
      }
    })
  return [...presetEntries, ...customEntries]
}

/**
 * Rescue a def persisted before `command` became a command LINE (AGENTS.md
 * constraint 26): `command` used to be the whole program string, and an
 * absolute Windows path may legitimately contain spaces
 * (`C:\Program Files\nodejs\node.exe`). Re-validating would now split that on
 * the first space and silently point the agent at `C:\Program`, so the row is
 * quoted first — but ONLY when the untouched string really is a file on disk,
 * which is the one case where the split would be wrong.
 */
export function quoteLegacyCommand(item: unknown): unknown {
  if (typeof item !== 'object' || item === null) return item
  const row = item as Record<string, unknown>
  const command = row.command
  if (typeof command !== 'string') return item
  const trimmed = command.trim()
  if (!/\s/.test(trimmed) || !existsSync(trimmed)) return item
  return { ...row, command: quoteCommandToken(trimmed) }
}
