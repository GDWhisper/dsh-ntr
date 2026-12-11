/**
 * The login terminal window: open a VISIBLE console running the exact login
 * command the user confirmed, and report how it ended.
 *
 * Why a window and not a captured pipe: a terminal-auth login is an
 * interactive TUI (device codes, browser hand-offs, prompts). Capturing its
 * stdio into the host would hide the interaction and, measured on this
 * machine, a piped stdin is an immediate EOF for a node TUI — the login
 * cannot even start. The window IS the interface; the host's only job is to
 * open it with the confirmed argv and learn the exit status afterwards
 * (the ACP contract: "A zero exit status signals success").
 *
 * Exit-code plumbing on Windows: `cmd /k` always exits 0, so the login
 * command's own code is captured into an env var and echoed to a result file
 * (stdout of a windowed console is not ours to read) at a random temp path
 * the caller reads once, after the window closed:
 *   cmd /v:on /d /c "set DNTR_LOG= & <login> & set DNTR_LOG=!ERRORLEVEL! &
 *     echo __DNTR_LOGIN_EXIT__:!DNTR_LOG!>>"<file>" & exit /b !DNTR_LOG!"
 *
 * Two cmd.exe facts, both MEASURED (2026-12-11 probe over this machine):
 * - `%VAR%` expands at PARSE time for the whole `/c` line, so `%DNTR_LOG%`
 *   in the echo segment writes the literal text `%DNTR_LOG%` — only delayed
 *   expansion (`!DNTR_LOG!` under `/v:on`) reads the value set moments
 *   earlier. Both the marker echo and the `exit /b` must use it.
 * - A `.cmd` shim launched through a nested `cmd /d /s /c "<line>"` must NOT
 *   be re-quoted token by token: the already-quoted line gains a second
 *   quote layer and cmd.exe does not honor `\"` escapes, so the login never
 *   starts (measured: exit 1, no marker). The shim line is embedded RAW —
 *   each token quoted with the same `quoteForCmd` rule `windowsShimLaunch`
 *   uses — and the OUTER spawn passes `windowsVerbatimArguments: true`,
 *   exactly like every other agent spawn.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { findExecutable, killProcessTree } from './process.ts'

/** How long the host waits for the user to finish in the window before giving up. */
export const LOGIN_WINDOW_TIMEOUT_MS = 300_000

export interface LoginWindowOptions {
  program: string
  args: string[]
  env: Record<string, string>
  /** Injected spawn for tests; defaults to `node:child_process` spawn. */
  spawner?: typeof spawn
  /** Override the platform branch (tests pin the Windows line shape). */
  platform?: NodeJS.Platform
  /** Stable title for the window tab. */
  title?: string
}

export interface LoginWindowResult {
  /** 0 = the login reported success; any other value = failed/cancelled. */
  exitCode: number
  /** Absolute path of the result file the wrapper appended to (already read). */
  resultFile: string
  /**
   * True only when the host's own wait budget elapsed and it killed the tree.
   * Without it `-1` would mean two different things: the timeout, and a
   * window that ended without ever reporting a status (the user closed it).
   */
  timedOut: boolean
}

/** cmd.exe metacharacters that force quoting (same rule as `process.ts`). */
const CMD_QUOTE_TRIGGER = /[\s"&|<>^()]/
function quoteForCmd(token: string): string {
  if (token !== '' && !CMD_QUOTE_TRIGGER.test(token)) return token
  return `"${token.replaceAll('"', '\\"')}"`
}

/**
 * The result-file content lines the wrapper produced, exactly as appended:
 * the login command's stdout is the user's, but the wrapper's own echo lines
 * (`__DNTR_LOGIN_EXIT__:<code>`) are the host's bookkeeping.
 */
export function parseLoginResultFile(content: string): number | undefined {
  let code: number | undefined
  for (const line of content.split(/\r?\n/)) {
    const match = line.trim().match(/^__DNTR_LOGIN_EXIT__:(-?\d+)$/)
    if (match !== null) code = Number(match[1])
  }
  return code
}

/**
 * Compose the Windows wrapper line for one login invocation. Pure and
 * exported so a test can pin the exact spawned line for shim and non-shim
 * programs without opening a real console.
 *
 * A `.cmd`/`.bat` program is embedded as the raw shim line
 * (`<shim> <args…>`, each token cmd-quoted); any other program is embedded
 * the same way — cmd.exe resolves it on PATH inside the window. Either way
 * the line is one `/c` program: no nested `cmd /s /c` quoting layers.
 */
export function windowsLoginLine(input: {
  program: string
  args: readonly string[]
  resultFile: string
}): string {
  const loginLine = [input.program, ...input.args].map(quoteForCmd).join(' ')
  return `set DNTR_LOG= & ${loginLine} & set DNTR_LOG=!ERRORLEVEL! & echo __DNTR_LOGIN_EXIT__:!DNTR_LOG!>>"${input.resultFile}" & exit /b !DNTR_LOG!`
}

/**
 * Open the login window and resolve when it closes.
 *
 * Rejects only when the window itself could not be opened (spawn failure);
 * a non-zero login exit resolves with that code — the panel tells the user
 * the agent said no, which is a different fact from "could not run".
 *
 * POSIX has no reliable "open a new terminal window" primitive from a
 * detached host process: `sh -c exec` with ignored stdio would run the TUI
 * blind (stdin is EOF the moment it starts — measured). The honest POSIX
 * shapes are showing the command for the user to run in their own terminal
 * (the panel's copy button) or failing loudly here; THIS branch fails loudly
 * rather than pretending a login happened.
 */
export async function runLoginInWindow(options: LoginWindowOptions): Promise<LoginWindowResult> {
  const spawner = options.spawner ?? spawn
  const platform = options.platform ?? process.platform
  const resultFile = join(tmpdir(), `dsh-ntr-login-${randomUUID()}.txt`)

  if (platform === 'win32') {
    const comspec = process.env.ComSpec ?? process.env.COMSPEC ?? 'cmd.exe'
    const resolved = findExecutable(options.program) ?? options.program
    // No nested `windowsShimLaunch` here (see header: re-quoting its line is
    // what broke shim logins) — the wrapper embeds the raw invocation.
    const inner = windowsLoginLine({ program: resolved, args: options.args, resultFile })
    const child = spawner(comspec, ['/v:on', '/d', '/c', inner], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      windowsVerbatimArguments: true,
      env: { ...process.env, ...options.env },
    })
    return await awaitLoginWindow(child, resultFile)
  }

  throw new Error('acp: opening a login terminal window is only supported on Windows; copy the login command above and run it in your own terminal')
}

function awaitLoginWindow(child: ChildProcess, resultFile: string): Promise<LoginWindowResult> {
  return new Promise<LoginWindowResult>((resolvePromise, rejectPromise) => {
    let settled = false
    const cleanup = (): void => {
      try {
        rmSync(resultFile, { force: true })
      } catch { /* temp dir reaps leftovers */ }
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      // Kill the whole tree, not just the wrapper: the login TUI is a
      // descendant of the detached cmd, and killing only the wrapper would
      // orphan it in its window (the same rule `killInstaller` follows).
      const pid = child.pid
      if (pid !== undefined && process.platform === 'win32') killProcessTree(pid)
      try {
        child.kill('SIGKILL')
      } catch { /* already gone */ }
      cleanup()
      resolvePromise({ exitCode: -1, resultFile, timedOut: true })
    }, LOGIN_WINDOW_TIMEOUT_MS)
    timer.unref?.()
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      rejectPromise(new Error(`could not open the login window: ${error.message}`))
    })
    child.on('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      let parsed: number | undefined
      try {
        parsed = parseLoginResultFile(readFileSync(resultFile, 'utf8'))
      } catch { /* no marker: fall back to the wrapper's own code */ }
      cleanup()
      resolvePromise({ exitCode: parsed ?? code ?? -1, resultFile, timedOut: false })
    })
  })
}
