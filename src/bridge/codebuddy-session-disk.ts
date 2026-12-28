/**
 * CodeBuddy native sessions on disk — list fallback (`session/list` absent)
 * and delete fallback (`session/delete` absent).
 *
 * Storage layout (measured against CodeBuddy 2.191.6 and its own
 * `SessionManager.removeAcrossProjects` delete plan):
 * - root: `<configDir>/projects/<projectKey>/`, where `configDir` is
 *   `CODEBUDDY_CONFIG_DIR` from the agent's child env or `~/.codebuddy`.
 * - per session id `S` (found by scanning project dirs, never by guessing the
 *   slug formula): `<S>.jsonl` (renamed to `<S>.delete-tombstone` first, then
 *   removed last), `<S>/` directory (`subagents/`, `tool-results/`), plus
 *   optional `<S>.meta.json` and `<S>.file-rollback.ndjson`.
 * - `file-history/`, global `history.jsonl` and `sessions/<pid>.json` heartbeat
 *   files belong to the app, not one conversation: never touched here.
 *
 * Safety rules (mirroring CodeBuddy's own `executeDurableSessionDeletePlan`):
 * session id segment gate, non-symlink `lstat` preflight on every file and a
 * full walk of `<S>/` BEFORE deleting anything, direct-child realpath check on
 * project dirs, file identity (dev/ino) re-checks right before unlink, and a
 * running-process heartbeat guard via `<configDir>/sessions/*.json`.
 */

import { lstatSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { open, readdir, readFile, lstat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join, relative } from 'node:path'
import { childEnv, isAbsolutePath, nativeSessionFileIdOk, sameCwdForList } from '../impl.ts'
import {
  CODEBUDDY_DISK_PROJECTS_MAX,
  CODEBUDDY_DISK_SCAN_CANDIDATES_MAX,
  CODEBUDDY_DISK_SCAN_FILES_MAX,
  CODEBUDDY_HEADER_BYTES_MAX,
  CODEBUDDY_HEADER_LINES_MAX,
  CODEBUDDY_HEARTBEAT_FILES_MAX,
  CODEBUDDY_OWNED_ENTRIES_MAX,
  codeBuddyConfigDir,
  parseCodeBuddyTranscriptLine,
} from '../impl.ts'
import { AcpError } from '../impl.ts'
import { SESSION_ADMIN_LIST_MAX, type AcpAgentDef, type NativeSessionListPage, type NativeSessionRow } from '../protocol.ts'

const MAX_HEARTBEAT_BYTES = 64 * 1024
const MAX_TREE_DEPTH = 64

export interface CodeBuddyDiskPaths {
  configDir: string
  projectsDir: string
  processesDir: string
}

export function codeBuddyDiskPaths(def: AcpAgentDef, env?: NodeJS.ProcessEnv): CodeBuddyDiskPaths {
  const merged = env ?? childEnv(process.env, def.env ?? {})
  const isWindows = process.platform === 'win32'
  const home = isWindows ? (merged.USERPROFILE || homedir()) : (merged.HOME || homedir())
  const configDir = codeBuddyConfigDir(merged, home, isWindows)
  if (!isAbsolutePath(configDir)) {
    throw new AcpError('bad_payload', `acp: CODEBUDDY_CONFIG_DIR must resolve to an absolute path (got "${configDir}")`)
  }
  return { configDir, projectsDir: join(configDir, 'projects'), processesDir: join(configDir, 'sessions') }
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
}

function lstatSyncIfPresent(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }
}

/** Read at most `CODEBUDDY_HEADER_BYTES_MAX` bytes of one transcript for metadata. */
async function readHeaderText(path: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(CODEBUDDY_HEADER_BYTES_MAX)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function headerInfoOf(text: string): { cwd?: string; sessionId?: string; title?: string; preview?: string } {
  let cwd: string | undefined
  let title: string | undefined
  let sessionId: string | undefined
  let preview: string | undefined
  const lines = text.split(/\r?\n/)
  const limit = Math.min(lines.length, CODEBUDDY_HEADER_LINES_MAX)
  for (let index = 0; index < limit; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '') continue
    const info = parseCodeBuddyTranscriptLine(line)
    cwd ??= info.cwd
    title ??= info.title
    sessionId ??= info.sessionId
    preview ??= info.preview
    if (cwd !== undefined && title !== undefined && sessionId !== undefined && preview !== undefined) break
  }
  return {
    ...(cwd === undefined ? {} : { cwd }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(title === undefined ? {} : { title }),
    ...(preview === undefined ? {} : { preview }),
  }
}

/**
 * List native sessions from CodeBuddy's `projects/` tree, filtered by `cwd`
 * or across every directory when `queryCwd` is omitted.
 * Newest transcripts first, bounded per query, read-only and fail-open on
 * unreadable individual directories or rows. No pagination cursor: up to
 * `SESSION_ADMIN_LIST_MAX` rows per call.
 */
export async function listCodeBuddySessionsOnDisk(
  def: AcpAgentDef,
  queryCwd?: string,
  env?: NodeJS.ProcessEnv,
): Promise<NativeSessionListPage> {
  const { projectsDir } = codeBuddyDiskPaths(def, env)
  let entries
  try {
    entries = await readdir(projectsDir, { withFileTypes: true })
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { sessions: [] }
    throw error
  }
  const projectNames = entries
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, CODEBUDDY_DISK_PROJECTS_MAX)

  const candidates: Array<{ sessionId: string; path: string; mtimeMs: number; sizeBytes: number }> = []
  for (const name of projectNames) {
    if (candidates.length >= CODEBUDDY_DISK_SCAN_CANDIDATES_MAX) break
    const dir = join(projectsDir, name)
    let files
    try {
      files = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (candidates.length >= CODEBUDDY_DISK_SCAN_CANDIDATES_MAX) break
      if (!file.isFile() || file.isSymbolicLink() || !file.name.endsWith('.jsonl')) continue
      const sessionId = file.name.slice(0, -'.jsonl'.length)
      if (!nativeSessionFileIdOk(sessionId)) continue
      const full = join(dir, file.name)
      const st = await lstatIfPresent(full).catch(() => undefined)
      if (st === undefined || !st.isFile() || st.isSymbolicLink()) continue
      candidates.push({ sessionId, path: full, mtimeMs: st.mtimeMs, sizeBytes: st.size })
    }
  }
  candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.sessionId.localeCompare(b.sessionId))

  const sessions: NativeSessionRow[] = []
  const limit = Math.min(candidates.length, CODEBUDDY_DISK_SCAN_FILES_MAX)
  for (let index = 0; index < limit && sessions.length < SESSION_ADMIN_LIST_MAX; index += 1) {
    const candidate = candidates[index]!
    const text = await readHeaderText(candidate.path).catch(() => undefined)
    if (text === undefined) continue
    const info = headerInfoOf(text)
    if (info.cwd === undefined) continue
    if (info.sessionId !== undefined && info.sessionId !== candidate.sessionId) continue
    if (queryCwd !== undefined && queryCwd !== '' && !sameCwdForList(info.cwd, queryCwd)) continue
    sessions.push({
      sessionId: candidate.sessionId,
      cwd: info.cwd,
      ...(info.title === undefined ? {} : { title: info.title }),
      updatedAt: new Date(candidate.mtimeMs).toISOString(),
      sizeBytes: candidate.sizeBytes,
      ...(info.preview === undefined ? {} : { preview: info.preview }),
    })
  }
  return { sessions }
}

/** Whether a live OS process still owns this pid (`process.kill(pid, 0)`). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === 'EPERM'
  }
}

/**
 * CodeBuddy's own `removeAcrossProjects` cleans its in-memory SessionManager
 * caches; on disk, a running CLI/serve process keeps `<configDir>/sessions/<pid>.json`
 * heartbeats pointing at its `sessionId`. Refuse when a live pid claims it.
 *
 * A safety gate before a destructive write must FAIL CLOSED, never silently
 * skip: a missing directory (`ENOENT`) means no heartbeats, but any other
 * readdir error or more than `CODEBUDDY_HEARTBEAT_FILES_MAX` files refuses the
 * delete (never slice-off the tail after a lexical sort, which could drop the
 * active session's `<pid>.json` behind stale files). Only vanished files and
 * malformed JSON records are ignored per file.
 */
async function assertNoLiveHeartbeat(processesDir: string, sessionId: string): Promise<void> {
  let all: string[]
  try {
    all = await readdir(processesDir)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return
    throw new AcpError('session_delete_failed', `acp: cannot read CodeBuddy session registry directory to check active owners: ${String(error)}`)
  }
  const names = all.filter(name => name.endsWith('.json'))
  if (names.length > CODEBUDDY_HEARTBEAT_FILES_MAX) {
    throw new AcpError('session_delete_failed', `acp: CodeBuddy session registry has ${String(names.length)} files (limit ${String(CODEBUDDY_HEARTBEAT_FILES_MAX)}); refusing to delete without a complete liveness check`)
  }
  const localHostname = hostname()
  for (const name of names) {
    const full = join(processesDir, name)
    let text: string
    try {
      const st = await lstat(full)
      if (st.isSymbolicLink()) continue
      if (!st.isFile()) {
        throw new AcpError('session_delete_failed', `acp: unexpected non-file entry in CodeBuddy session registry: ${full}`)
      }
      if (st.size > MAX_HEARTBEAT_BYTES) continue
      text = await readFile(full, 'utf8')
    } catch (error) {
      if (error instanceof AcpError) throw error
      if ((error as { code?: string }).code === 'ENOENT') continue
      throw new AcpError('session_delete_failed', `acp: cannot read CodeBuddy session heartbeat ${full}: ${String(error)}`)
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      continue // Malformed JSON is not evidence of a live owner.
    }
    if (typeof raw !== 'object' || raw === null) continue
    const row = raw as { sessionId?: unknown; pid?: unknown; hostname?: unknown }
    if (typeof row.hostname === 'string' && row.hostname !== '' && row.hostname !== localHostname) continue
    if (row.sessionId !== sessionId || typeof row.pid !== 'number' || !Number.isInteger(row.pid) || row.pid <= 0) continue
    if (/^\d+\.json$/.test(name) && Number(name.slice(0, -5)) !== row.pid) continue
    if (pidAlive(row.pid)) {
      throw new AcpError('session_in_use', `acp: native session "${sessionId}" is open in a running CodeBuddy process (pid ${String(row.pid)}); close it before deleting`)
    }
  }
}

interface FileSnapshot {
  dev: number
  ino: number
  size: number
  mtimeMs: number
}

interface DeletePlan {
  projectDir: string
  history?: string
  tombstone: string
  meta?: string
  rollback?: string
  ownedDir?: string
  historySnap?: FileSnapshot
  tombstoneSnap?: FileSnapshot
  metaSnap?: FileSnapshot
  rollbackSnap?: FileSnapshot
}

function snapshotOf(path: string, label: string): FileSnapshot {
  const st = lstatSync(path)
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new AcpError('session_delete_failed', `acp: refusing to delete non-regular or symlink ${label} (${path})`)
  }
  return { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs }
}

function assertUnchanged(path: string, snap: FileSnapshot, label: string): void {
  const st = lstatSync(path)
  if (!st.isFile() || st.isSymbolicLink() || st.dev !== snap.dev || st.ino !== snap.ino || st.size !== snap.size || st.mtimeMs !== snap.mtimeMs) {
    throw new AcpError('session_delete_failed', `acp: ${label} changed after delete preflight; refusing to continue`)
  }
}

function assertSafeTree(root: string): void {
  let visited = 0
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_TREE_DEPTH) {
      throw new AcpError('session_delete_failed', `acp: directory depth exceeds limit under ${root}`)
    }
    for (const name of readdirSync(dir)) {
      visited += 1
      if (visited > CODEBUDDY_OWNED_ENTRIES_MAX) {
        throw new AcpError('session_delete_failed', `acp: too many entries under ${root} (limit ${String(CODEBUDDY_OWNED_ENTRIES_MAX)})`)
      }
      const full = join(dir, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
        throw new AcpError('session_delete_failed', `acp: refusing to delete symbolic link or special entry in session data: ${full}`)
      }
      if (st.isDirectory()) walk(full, depth + 1)
    }
  }
  walk(root, 0)
}

/** Verify projectDir is a real (non-symlink) direct child of real projectsDir. */
function assertProjectDirSafe(projectsDir: string, projectDir: string): void {
  const realProjects = realpathSync(projectsDir)
  const realProject = realpathSync(projectDir)
  const rel = relative(realProjects, realProject)
  if (rel === '' || rel === '.' || rel === '..' || isAbsolutePath(rel) || rel.includes('/') || rel.includes('\\')) {
    throw new AcpError('session_delete_failed', `acp: project directory failed containment check: ${projectDir}`)
  }
}

function buildDeletePlan(projectsDir: string, projectDir: string, sessionId: string): DeletePlan | undefined {
  const lstatDir = lstatSync(projectDir)
  if (!lstatDir.isDirectory() || lstatDir.isSymbolicLink()) return undefined
  assertProjectDirSafe(projectsDir, projectDir)
  const historyPath = join(projectDir, `${sessionId}.jsonl`)
  const tombstonePath = join(projectDir, `${sessionId}.delete-tombstone`)
  const metaPath = join(projectDir, `${sessionId}.meta.json`)
  const rollbackPath = join(projectDir, `${sessionId}.file-rollback.ndjson`)
  const ownedDirPath = join(projectDir, sessionId)

  const historyPresent = lstatSyncIfPresent(historyPath) !== undefined
  const tombstonePresent = lstatSyncIfPresent(tombstonePath) !== undefined
  if (historyPresent && tombstonePresent) {
    throw new AcpError('session_delete_failed', `acp: session "${sessionId}" has both a transcript and a delete tombstone in ${projectDir}; refusing`)
  }
  const metaSt = lstatSyncIfPresent(metaPath)
  const rollbackSt = lstatSyncIfPresent(rollbackPath)
  const metaSnap = metaSt === undefined ? undefined : snapshotOf(metaPath, 'session metadata')
  const rollbackSnap = rollbackSt === undefined ? undefined : snapshotOf(rollbackPath, 'file rollback')
  const ownedSt = lstatSyncIfPresent(ownedDirPath)
  if (ownedSt !== undefined && (!ownedSt.isDirectory() || ownedSt.isSymbolicLink())) {
    throw new AcpError('session_delete_failed', `acp: session owned path is not a regular directory: ${ownedDirPath}`)
  }
  if (!historyPresent && !tombstonePresent && metaSnap === undefined && rollbackSnap === undefined && ownedSt === undefined) return undefined

  const historySnap = historyPresent ? snapshotOf(historyPath, 'session transcript') : undefined
  const tombstoneSnap = tombstonePresent ? snapshotOf(tombstonePath, 'delete tombstone') : undefined
  if (ownedSt !== undefined) assertSafeTree(ownedDirPath)
  return {
    projectDir,
    ...(historyPresent ? { history: historyPath } : {}),
    tombstone: tombstonePath,
    ...(metaSnap === undefined ? {} : { meta: metaPath }),
    ...(rollbackSnap === undefined ? {} : { rollback: rollbackPath }),
    ...(ownedSt === undefined ? {} : { ownedDir: ownedDirPath }),
    ...(historySnap === undefined ? {} : { historySnap }),
    ...(tombstoneSnap === undefined ? {} : { tombstoneSnap }),
    ...(metaSnap === undefined ? {} : { metaSnap }),
    ...(rollbackSnap === undefined ? {} : { rollbackSnap }),
  }
}

function executeDeletePlan(plan: DeletePlan): void {
  if (plan.history !== undefined && plan.historySnap !== undefined) {
    assertUnchanged(plan.history, plan.historySnap, 'session transcript')
    renameSync(plan.history, plan.tombstone)
  }
  if (plan.ownedDir !== undefined) {
    const st = lstatSync(plan.ownedDir)
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new AcpError('session_delete_failed', `acp: session directory changed after preflight: ${plan.ownedDir}`)
    }
    rmSync(plan.ownedDir, { recursive: true, maxRetries: 3, retryDelay: 100 })
  }
  if (plan.meta !== undefined && plan.metaSnap !== undefined) {
    assertUnchanged(plan.meta, plan.metaSnap, 'session metadata')
    unlinkSync(plan.meta)
  }
  if (plan.rollback !== undefined && plan.rollbackSnap !== undefined) {
    assertUnchanged(plan.rollback, plan.rollbackSnap, 'file rollback')
    unlinkSync(plan.rollback)
  }
  const snap = plan.tombstoneSnap ?? plan.historySnap
  if (snap !== undefined) {
    assertUnchanged(plan.tombstone, snap, 'delete tombstone')
    unlinkSync(plan.tombstone)
  }
}

/**
 * Delete one CodeBuddy native session's files on disk, mirroring
 * `SessionManager.removeAcrossProjects` minus its in-memory bookkeeping.
 * All matching project directories are preflighted (safety + containment)
 * before any file is touched; execution tombstones the transcript first.
 */
export async function deleteCodeBuddySessionOnDisk(
  def: AcpAgentDef,
  sessionId: string,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  if (!nativeSessionFileIdOk(sessionId)) {
    throw new AcpError('bad_payload', 'acp: sessionId is not safe for CodeBuddy disk deletion')
  }
  const { projectsDir, processesDir } = codeBuddyDiskPaths(def, env)
  await assertNoLiveHeartbeat(processesDir, sessionId)

  let names: string[]
  try {
    names = readdirSync(projectsDir).sort()
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      throw new AcpError('session_delete_failed', `acp: CodeBuddy projects directory not found (${projectsDir})`)
    }
    throw error
  }
  const plans: DeletePlan[] = []
  for (const name of names) {
    const dir = join(projectsDir, name)
    const st = lstatSyncIfPresent(dir)
    if (st === undefined || !st.isDirectory() || st.isSymbolicLink()) continue
    const plan = buildDeletePlan(projectsDir, dir, sessionId)
    if (plan !== undefined) plans.push(plan)
  }
  if (plans.length === 0) {
    throw new AcpError('session_delete_failed', `acp: native session "${sessionId}" was not found in CodeBuddy's local store`)
  }
  for (const plan of plans) executeDeletePlan(plan)
}
