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
  /** Read the verdict out of the captured stdout (exit code already 0). */
  read: (stdout: string) => 'authenticated' | 'unauthenticated' | undefined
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
 * The CONFIGURED program's bare name — last path segment, lowercased, without
 * a Windows executable suffix. Both this module and `logout-recipe.ts` key
 * their tables on it, so a renamed preset still matches and an unrelated
 * binary never inherits a recipe.
 */
export function configuredProgramKey(command: string): string {
  const program = command.split(/[\\/]/).at(-1) ?? command
  return program.toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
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
      stdio: ['ignore', 'pipe', 'ignore'],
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
    child.on('error', () => finish(undefined))
    // `close`, not `exit`: stdio is drained by then, so the last output
    // chunk cannot race the verdict read.
    child.on('close', code => {
      if (code !== 0) {
        finish(undefined)
        return
      }
      finish(spec.read(output))
    })
  })
}
