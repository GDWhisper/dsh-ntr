/**
 * What an agent's own program says about the user's sign-in — read with a
 * short, read-only status command when the user opens the login panel.
 *
 * Why this exists: the ACP protocol has no login-state query
 * (`initialize.authMethods` is byte-identical signed-in or not — measured
 * against five real agents), and the plugin's own observations only cover
 * logins completed THROUGH the panel and prompts answered through it. A
 * user who signed in by hand in their own terminal (the common case) was
 * indistinguishable from a never-logged-in one: the strip stayed blank
 * and read as "still needs login".
 *
 * The fix is one explicit, bounded, read-only probe, run only behind the
 * Login click (the same gesture that may already spawn the agent for
 * `authMethods`):
 * - qodercli / qoderclicn: `status -o json` → `logged_in` boolean (measured:
 *   true with a terminal login, false under a clean home; exits 0 either way).
 *   The CN binary is a SEPARATE program with its own home and answers the same
 *   shape, so it gets the same recipe.
 * - opencode: `auth list` exit 0 with a stored-credential row means a
 *   credential exists; exit 0 with no rows (or a non-zero exit) means
 *   none does. `auth export` is NEVER run — it prints secrets.
 * - doubao: `auth status` — exit 0 + `登录成功` when signed in; exit 4 +
 *   `login_required` when signed out; exit 7 (`conflict: 正在切换账号…`)
 *   while a QR login is in flight = no evidence (never read as signed out).
 *
 * Agents without a verified status command simply have no entry here:
 * no probe runs, no state is claimed, and the panel falls back to the
 * observations it already had. The probe output is parsed for the one
 * boolean and discarded — usernames/emails in it never leave this module.
 *
 * CodeBuddy is deliberately not here: its state comes over the agent's own
 * private `_codebuddy.ai/getUserInfo` ACP extension (`impl/codebuddy-auth.ts`),
 * because the CLI has no `status` command and reading a credentials file is
 * off limits.
 */

import { spawn, type ChildProcess } from 'node:child_process'

import { configuredProgramKey } from '../protocol.ts'
import { childEnv } from '../impl.ts'
import { findExecutable, killProcessTree, trackAgentChild, windowsShimLaunch } from './process.ts'

/** The slice of an agent definition the probe needs (structural). */
export interface LoginProbeDef {
  command: string
  args?: string[]
  env?: Record<string, string>
}

/** How long a status probe may run before it is killed and discarded. */
export const LOGIN_PROBE_TIMEOUT_MS = 15_000

/** Output ceiling: only the first bytes matter; a chatty binary is cut. */
const LOGIN_PROBE_MAX_OUTPUT = 64 * 1024

interface LoginProbeSpec {
  /** Extra argv appended to the CONFIGURED program (def args excluded). */
  args: string[]
  /** Read the verdict out of the captured stdout (exit code already 0 unless `readsExitCode`). */
  read: (stdout: string, stderr: string, code: number | null) => 'authenticated' | 'unauthenticated' | undefined
  /** Some CLIs signal "signed out" with a non-zero exit (doubao: 4). */
  readsExitCode?: boolean
}

const QODER_STATUS: LoginProbeSpec = {
  args: ['status', '-o', 'json'],
  read: stdout => {
    try {
      const parsed = JSON.parse(stdout) as { logged_in?: unknown }
      if (parsed.logged_in === true) return 'authenticated'
      if (parsed.logged_in === false) return 'unauthenticated'
      return undefined
    } catch {
      return undefined
    }
  },
}

const OPENCODE_AUTH_LIST: LoginProbeSpec = {
  args: ['auth', 'list'],
  read: stdout => {
    // One credential row per line: `<provider>  <label>  stored`. The
    // verdict is the LAST whitespace-separated token being exactly
    // `stored` — a bare substring match would read the empty case's
    // "No credentials stored." as a credential (the word is in the
    // sentence). The row text itself (provider names) is never shown.
    const hasStored = stdout
      .split(/\r?\n/)
      .some(line => line.trim().split(/\s+/).at(-1) === 'stored')
    return hasStored ? 'authenticated' : 'unauthenticated'
  },
}

/**
 * Doubao CLI (measured on 2.39.1, isolated USERPROFILE): `auth status` is a
 * read-only status command — exit 0 + `登录成功…` when signed in, exit 4 +
 * `login_required: …` when not, exit 7 + `conflict: 正在切换账号` while a QR
 * login is in flight. Only 0 + the success line and 4 + `login_required` are
 * verdicts; everything else is no evidence. The output carries a user id and
 * device id: read only the verdict, never forward the text.
 */
const DOUBAO_AUTH_STATUS: LoginProbeSpec = {
  args: ['auth', 'status'],
  readsExitCode: true,
  read: (stdout, stderr, code) => {
    if (code === 0 && stdout.includes('登录成功')) return 'authenticated'
    if (code === 4 && stderr.includes('login_required')) return 'unauthenticated'
    return undefined
  },
}

/**
 * The probe for one agent definition, matched on the CONFIGURED program
 * (qodercli / qoderclicn / opencode, with an optional `.exe`/`.cmd` suffix) —
 * never on the agent id, so a renamed preset still probes and an unrelated
 * binary never inherits a recipe.
 *
 * `qoderclicn` is a SEPARATE program (Qoder CN CLI, its own `~/.qoder-cn`
 * home), not another name for `qodercli`; it answers the same `status -o json`
 * shape (measured on 1.1.97: `logged_in` / `version` / `allow_byok`), so the
 * mainland instance gets the same evidence instead of a permanently blank
 * badge.
 */
export function loginProbeSpecOf(def: LoginProbeDef): LoginProbeSpec | undefined {
  const bare = configuredProgramKey(def.command)
  if (bare === 'qodercli' || bare === 'qoderclicn') return QODER_STATUS
  if (bare === 'opencode') return OPENCODE_AUTH_LIST
  if (bare === 'doubao') return DOUBAO_AUTH_STATUS
  return undefined
}

/**
 * What the agent's own program reports, or `undefined` when it has no
 * verified probe, the binary is missing, or anything about the run is
 * off (non-zero exit, timeout, unparseable output). Never throws:
 * a failed probe is absence of evidence, not evidence of absence.
 */
export async function probeExternalLoginState(
  def: LoginProbeDef,
  options: {
    /** Injected spawn for tests; defaults to `node:child_process` spawn. */
    spawner?: typeof spawn
    timeoutMs?: number
    /** Resolve the configured program (tests inject a resolvable stand-in
     *  so parser cases run on machines without the vendor binary). */
    resolveExecutable?: (command: string) => string | undefined
  } = {},
): Promise<'authenticated' | 'unauthenticated' | undefined> {
  const spec = loginProbeSpecOf(def)
  if (spec === undefined) return undefined
  const resolved = (options.resolveExecutable ?? findExecutable)(def.command)
  if (resolved === undefined) return undefined
  const launch = windowsShimLaunch(resolved, spec.args)
  const spawner = options.spawner ?? spawn
  // The same assembly the ACP child gets (childEnv): host env inherited,
  // the agent's own env wins per key — so a proxy configured on the def
  // applies to the probe exactly as it applies to the agent itself.
  const env = childEnv(process.env, def.env ?? {})
  let child: ChildProcess
  try {
    child = spawner(launch.command, launch.args, {
      env,
      // stderr is piped too: doubao's `auth status` writes its verdict words
      // there (`login_required:` on exit 4).
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // POSIX: own process group so the timeout kill reaches grandchildren
      // (the agy-usage path's shape); Windows kills by tree below.
      detached: process.platform !== 'win32',
      ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
    })
  } catch {
    return undefined
  }
  // Host-exit reaping reaches this child through the same registry the ACP
  // children use (a hung probe must not outlive a host restart).
  trackAgentChild(child)
  return await new Promise(resolve => {
    let settled = false
    let output = ''
    let errOutput = ''
    const finish = (value: 'authenticated' | 'unauthenticated' | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const killTree = (): void => {
      const pid = child.pid
      if (pid === undefined) return
      if (process.platform === 'win32') {
        killProcessTree(pid)
        return
      }
      try { process.kill(-pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
    }
    const timer = setTimeout(() => {
      killTree()
      finish(undefined)
    }, options.timeoutMs ?? LOGIN_PROBE_TIMEOUT_MS)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (output.length >= LOGIN_PROBE_MAX_OUTPUT) {
        // Over the ceiling the verdict bytes are already here or never
        // coming — stop the process instead of buffering unboundedly.
        killTree()
        finish(undefined)
        return
      }
      output += chunk.slice(0, LOGIN_PROBE_MAX_OUTPUT - output.length)
    })
    // doubao's `auth status` writes its verdict words to stderr; other
    // recipes keep reading stdout only and ignore this buffer.
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      if (errOutput.length < LOGIN_PROBE_MAX_OUTPUT) errOutput += chunk.slice(0, LOGIN_PROBE_MAX_OUTPUT - errOutput.length)
    })
    child.on('error', () => finish(undefined))
    // `close`, not `exit`: stdio is drained by then, so the last output
    // chunk cannot race the verdict read.
    child.on('close', code => {
      if (code !== 0) {
        // A recipe may read the exit code itself (doubao's `auth status`
        // answers 4 for "signed out"); every other recipe keeps exit 0 only.
        finish(spec.readsExitCode === true ? spec.read(output, errOutput, code) : undefined)
        return
      }
      finish(spec.read(output, errOutput, code))
    })
  })
}
