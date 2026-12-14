/**
 * Bounded workspace diff capture for the advisor (D22 / R8).
 *
 * Runs three git commands in the session's cwd — `diff HEAD --stat`,
 * `diff HEAD`, and the untracked file list — with the review signal and a
 * short timeout, then formats them through the pure bounded formatter. A
 * missing git, a non-git directory, or any failure simply yields `undefined`:
 * the diff is a best-effort extra, never a reason to fail a review.
 */

import { execFile } from 'node:child_process'
import { formatAdvisorWorkspaceDiff } from '../impl.ts'

const GIT_TIMEOUT_MS = 5_000
const GIT_MAX_BUFFER = 4 * 1024 * 1024

function runGit(args: readonly string[], cwd: string, signal: AbortSignal): Promise<{ ok: boolean; stdout: string }> {
  return new Promise(resolve => {
    try {
      execFile(
        'git',
        [...args],
        { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, signal, windowsHide: true },
        (error, stdout) => {
          if (error) resolve({ ok: false, stdout: '' })
          else resolve({ ok: true, stdout: typeof stdout === 'string' ? stdout : String(stdout) })
        },
      )
    } catch {
      resolve({ ok: false, stdout: '' })
    }
  })
}

/** Capture the bounded workspace diff for one review; `undefined` when unavailable. */
export async function readAdvisorWorkspaceDiff(cwd: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
  if (typeof cwd !== 'string' || cwd === '' || signal?.aborted === true) return undefined
  const controller = new AbortController()
  const onAbort = (): void => { controller.abort() }
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { controller.abort() }, GIT_TIMEOUT_MS)
  try {
    const stat = await runGit(['diff', 'HEAD', '--stat', '--no-color'], cwd, controller.signal)
    if (!stat.ok) return undefined
    const patch = await runGit(['diff', 'HEAD', '--no-color'], cwd, controller.signal)
    const untracked = await runGit(['ls-files', '--others', '--exclude-standard'], cwd, controller.signal)
    const diff = formatAdvisorWorkspaceDiff({
      stat: stat.stdout,
      ...(patch.ok ? { patch: patch.stdout } : {}),
      ...(untracked.ok ? { untracked: untracked.stdout.split(/\r?\n/).filter(line => line.trim() !== '') } : {}),
    })
    return diff
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Capture `git status --porcelain` for the ACP advisor's before/after
 * visibility check (R13). `undefined` for non-git workspaces, missing cwd or
 * any failure — visibility is best-effort and never blocks a review.
 */
export async function readAdvisorWorkspaceStatus(cwd: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
  if (typeof cwd !== 'string' || cwd === '' || signal?.aborted === true) return undefined
  const controller = new AbortController()
  const onAbort = (): void => { controller.abort() }
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { controller.abort() }, GIT_TIMEOUT_MS)
  try {
    const status = await runGit(['status', '--porcelain'], cwd, controller.signal)
    return status.ok ? status.stdout : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
