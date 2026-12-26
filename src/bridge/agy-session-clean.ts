/**
 * Delete one Antigravity native session via agy's OFFICIAL CLI subcommand
 * `agy conversations clean` (fallback when `sessionCapabilities.delete` is
 * absent from `agy acp`).
 *
 * Why official CLI instead of manual SQL / rm: agy spreads one conversation
 * across `conversations/<id>.db` (+ `-wal` / `-shm`), `brain/<id>/`,
 * `annotations/<id>.pbtxt` and the shared `conversation_summaries.db` (with a
 * manually maintained FTS5 index and subagent rows). The official `clean`
 * subcommand removes all of that, cascades to subagent conversations, filters
 * to its own `app_data_dir`, and skips conversations open in another process.
 *
 * Store-root pinning: `conversations` resolves `<userHome>/.gemini/antigravity-cli`
 * and accepts neither `--gemini-dir`/`--app-data-dir` nor `ANTIGRAVITY_*` env
 * vars (all measured). When the ACP config's store root (`agyStoreRoot`) has
 * that exact `<X>/.gemini/antigravity-cli` layout, we set BOTH the child's
 * `USERPROFILE` and `HOME` to `X` so the CLI operates on that exact store. Any other layout is refused with `session_delete_unsupported`
 * rather than risking deletion in the default store.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { agyCleanRedirectHome, agyConversationsCleanArgs, agyDryRunConfirmsSession, cleanCliDetail, childEnv, hasAgyCleanSkip, isAbsolutePath, nativeSessionFileIdOk } from '../impl.ts'
import { AGY_CLEAN_MAX_OUTPUT_BYTES, AGY_CLEAN_TIMEOUT_MS } from '../impl.ts'
import { AcpError } from '../impl.ts'
import type { AcpAgentDef } from '../protocol.ts'
import { agyStoreRoot } from './agy-transcript.ts'
import { findExecutable, killProcessTree, trackAgentChild, windowsShimLaunch } from './process.ts'
import { pluginStateDir } from './state-paths.ts'

export interface AgyCleanProcessResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
  error?: string
}

export type AgyCleanRunner = (def: AcpAgentDef, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<AgyCleanProcessResult>

/** One short-lived official agy CLI process; bounded output, tree killed on timeout. */
export function runAgyCleanProcess(def: AcpAgentDef, args: readonly string[], env: NodeJS.ProcessEnv): Promise<AgyCleanProcessResult> {
  return new Promise(resolve => {
    const command = findExecutable(def.command)
    if (command === undefined) {
      resolve({ stdout: '', stderr: '', code: null, timedOut: false, error: 'not-found' })
      return
    }
    const launch = windowsShimLaunch(command, args)
    let scratch: string
    try {
      const root = pluginStateDir()
      mkdirSync(root, { recursive: true })
      scratch = mkdtempSync(join(root, 'agy-clean-'))
    } catch (error) {
      resolve({ stdout: '', stderr: '', code: null, timedOut: false, error: String(error) })
      return
    }

    const chunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let size = 0
    let stderrSize = 0
    const stdoutText = (): string => Buffer.concat(chunks).toString('utf8')
    const stderrText = (): string => Buffer.concat(stderrChunks).toString('utf8')
    let timedOut = false
    let settled = false
    let child: ChildProcess
    const finish = (result: AgyCleanProcessResult): void => {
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
      finish({ stdout: stdoutText(), stderr: stderrText(), code: null, timedOut: true })
    }, AGY_CLEAN_TIMEOUT_MS)
    timer.unref?.()

    try {
      child = spawn(launch.command, launch.args, {
        cwd: scratch,
        env: {
          ...env,
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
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
      if (size + chunk.length > AGY_CLEAN_MAX_OUTPUT_BYTES) {
        chunks.push(chunk.subarray(0, Math.max(0, AGY_CLEAN_MAX_OUTPUT_BYTES - size)))
        size = AGY_CLEAN_MAX_OUTPUT_BYTES
        kill()
        finish({ stdout: stdoutText(), stderr: stderrText(), code: null, timedOut: false, error: 'output-limit' })
        return
      }
      chunks.push(chunk)
      size += chunk.length
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled || stderrSize >= AGY_CLEAN_MAX_OUTPUT_BYTES) return
      const kept = chunk.subarray(0, AGY_CLEAN_MAX_OUTPUT_BYTES - stderrSize)
      stderrChunks.push(kept)
      stderrSize += kept.length
    })
    child.on('error', error => {
      finish({ stdout: stdoutText(), stderr: stderrText(), code: null, timedOut: false, error: String(error) })
    })
    child.on('close', code => {
      finish({ stdout: stdoutText(), stderr: stderrText(), code, timedOut })
    })
  })
}

function failureMessage(out: AgyCleanProcessResult, action: string, sessionId: string): string {
  const detail = cleanCliDetail(out.stdout, out.stderr)
  const base = `acp: agy conversations clean ${action} failed for native session "${sessionId}"`
  if (out.error !== undefined) return `${base} (${out.error})${detail === '' ? '' : `: ${detail}`}`
  if (out.timedOut) return `${base} (timed out after ${String(AGY_CLEAN_TIMEOUT_MS / 1000)}s)`
  return `${base} (exit ${String(out.code)})${detail === '' ? '' : `: ${detail}`}`
}

/**
 * Delete one agy native session through `conversations clean --dry-run` then
 * `conversations clean --yes`, never trusting exit code 0 alone:
 * - dry-run must match and print the requested session id;
 * - real run must exit 0, report no active-session skip, and leave no
 *   `conversations/<id>.db` behind, otherwise `session_in_use` is raised.
 */
export async function deleteAgySessionViaClean(
  def: AcpAgentDef,
  sessionId: string,
  runner: AgyCleanRunner = runAgyCleanProcess,
  fsHooks?: { realpath: (p: string) => string; exists: (p: string) => boolean },
): Promise<void> {
  if (!nativeSessionFileIdOk(sessionId)) {
    throw new AcpError('bad_payload', 'acp: sessionId is not safe for agy CLI deletion')
  }
  const baseEnv = childEnv(process.env, def.env ?? {})
  const storeRoot = agyStoreRoot(def, baseEnv)
  if (storeRoot === null) {
    throw new AcpError('session_delete_failed', 'acp: cannot resolve agy store root from this agent definition')
  }
  const realpathFn = fsHooks?.realpath ?? (p => realpathSync(p))
  const existsFn = fsHooks?.exists ?? (p => existsSync(p))
  let rootReal: string
  try {
    rootReal = realpathFn(storeRoot)
  } catch {
    throw new AcpError('session_delete_failed', `acp: agy store root does not exist: ${storeRoot}`)
  }
  const isWindows = process.platform === 'win32'
  const redirectHome = agyCleanRedirectHome(rootReal, isWindows)
  if (redirectHome === undefined || !isAbsolutePath(redirectHome)) {
    throw new AcpError(
      'session_delete_unsupported',
      `acp: agy CLI clean fallback requires a standard <home>/.gemini/antigravity-cli store layout; refusing non-standard store root ${rootReal}`,
    )
  }
  // Pin BOTH variables to the same home: `agyStoreRoot` and `os.UserHomeDir()`
  // read different subsets depending on platform/library, and leaving the
  // other one from `def.env` could aim the child at a different store.
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    USERPROFILE: redirectHome,
    HOME: redirectHome,
  }

  const dry = await runner(def, agyConversationsCleanArgs(sessionId, true), env)
  if (dry.error !== undefined || dry.timedOut || dry.code !== 0) {
    const detail = cleanCliDetail(dry.stdout, dry.stderr)
    if (dry.code !== 0 && /unknown conversation subcommand|flag provided but not defined|unknown command/i.test(detail)) {
      throw new AcpError('session_delete_unsupported', 'acp: this agy version does not support `conversations clean`; upgrade agy to enable fallback deletion')
    }
    throw new AcpError('session_delete_failed', failureMessage(dry, 'dry-run', sessionId))
  }
  if (!agyDryRunConfirmsSession(dry.stdout, sessionId)) {
    throw new AcpError('session_delete_failed', `acp: agy clean dry-run did not confirm session "${sessionId}" in its match list; refusing to delete`)
  }

  const real = await runner(def, agyConversationsCleanArgs(sessionId, false), env)
  if (real.error !== undefined || real.timedOut || real.code !== 0) {
    throw new AcpError('session_delete_failed', failureMessage(real, '', sessionId))
  }
  const output = `${real.stdout}\n${real.stderr}`
  const skipped = hasAgyCleanSkip(output)
  const leftoverDb = existsFn(join(rootReal, 'conversations', `${sessionId}.db`))
  if (skipped || leftoverDb) {
    const facts: string[] = []
    if (skipped) facts.push('agy reported skipped conversations (they may be open in another process or became active)')
    if (leftoverDb) facts.push('its session database is still on disk')
    throw new AcpError(
      'session_in_use',
      `acp: native session "${sessionId}" was not fully deleted by agy (${facts.join('; ')})`,
    )
  }
}
