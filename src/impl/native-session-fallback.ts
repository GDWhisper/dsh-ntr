/**
 * Pure half of the native-session local fallbacks (agy `conversations clean`
 * CLI and CodeBuddy on-disk store).
 *
 * Used ONLY when the agent's ACP `initialize` does not advertise the native
 * capability (`sessionCapabilities.list` / `.delete`); a declared ACP
 * capability always wins. No Node imports and no SDK values here — filesystem
 * and child-process execution live in `src/bridge/`.
 */

import {
  SESSION_ADMIN_ID_MAX,
  SESSION_ADMIN_PREVIEW_MAX,
  SESSION_ADMIN_TITLE_MAX,
  type AcpAgentDef,
  type NativeSessionDeleteSource,
  type NativeSessionListSource,
} from '../protocol.ts'
import { isAntigravityCommand, isCodeBuddyCommand } from '../protocol.ts'
import { AcpError } from './errors.ts'
import { isUnderPath } from './paths.ts'

/** Max project directories inspected in one CodeBuddy disk list. */
export const CODEBUDDY_DISK_PROJECTS_MAX = 1000
/** Max transcript files stat'ed across those directories before mtime sorting. */
export const CODEBUDDY_DISK_SCAN_CANDIDATES_MAX = 8000
/** Max transcript files whose headers are read for one cwd-filtered list. */
export const CODEBUDDY_DISK_SCAN_FILES_MAX = 2000
/** Bytes read from the start of one transcript to find cwd / title. */
export const CODEBUDDY_HEADER_BYTES_MAX = 65_536
/** Lines parsed from that header window. */
export const CODEBUDDY_HEADER_LINES_MAX = 200
/** Entries walked inside one `<sessionId>/` owned directory (safety preflight). */
export const CODEBUDDY_OWNED_ENTRIES_MAX = 50_000
/** Timeout for one `agy conversations clean` invocation (dry-run or real). */
export const AGY_CLEAN_TIMEOUT_MS = 60_000
/** Per-stream stdout / stderr byte cap for `agy conversations clean`. */
export const AGY_CLEAN_MAX_OUTPUT_BYTES = 256 * 1024

interface WireBits {
  list: boolean
  delete: boolean
}

/** Max heartbeat files in `<configDir>/sessions` we will scan before failing closed. */
export const CODEBUDDY_HEARTBEAT_FILES_MAX = 2000

/**
 * Session ids that name a single safe file/directory segment AND a non-flag
 * positional CLI argument. Both agy and CodeBuddy mint UUID-shaped hex/dash ids,
 * so use a tight alphabet rather than merely excluding `/` and `\`: leading
 * `[A-Za-z0-9_]`, then `[A-Za-z0-9_.-]`, no `..`, no trailing `.`. This blocks
 * `..` traversal, `/` `\` separators, NTFS `:` ADS streams, Win32 trailing-dot
 * aliasing (`<id>.` naming `<id>/`) and every shell/`cmd.exe` metacharacter
 * (`%`, `&`, `^`, `"`), plus Go flag injection via a leading `-`.
 */
export function nativeSessionFileIdOk(sessionId: unknown): sessionId is string {
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > SESSION_ADMIN_ID_MAX) return false
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(sessionId)) return false
  return !sessionId.includes('..') && !sessionId.endsWith('.')
}

/** Which backend `agent/session-list` uses for this definition + handshake bits. */
export function nativeSessionListSource(def: AcpAgentDef, bits: WireBits | undefined): NativeSessionListSource {
  if (bits?.list === true) return 'acp'
  return isCodeBuddyCommand(def) ? 'disk' : 'acp'
}

/** Which backend `agent/session-delete` uses (native ACP `session/delete` wins). */
export function nativeSessionDeleteSource(def: AcpAgentDef, bits: WireBits | undefined): NativeSessionDeleteSource {
  if (bits?.delete === true) return 'acp'
  if (isAntigravityCommand(def)) return 'cli'
  if (isCodeBuddyCommand(def)) return 'disk'
  return 'acp'
}

/** Effective list capability: native bit OR CodeBuddy disk-list fallback. */
export function nativeSessionCanList(def: AcpAgentDef, bits: WireBits | undefined): boolean {
  return bits?.list === true || isCodeBuddyCommand(def)
}

/** Effective delete capability: native bit OR agy CLI / CodeBuddy disk fallback. */
export function nativeSessionCanDelete(def: AcpAgentDef, bits: WireBits | undefined): boolean {
  return bits?.delete === true || isAntigravityCommand(def) || isCodeBuddyCommand(def)
}

/**
 * Argv for the official `agy conversations clean` subcommand. Flags MUST come
 * before `<sessionId>` because agy's flag parser stops at the first positional
 * argument (a trailing `--dry-run` would be read as another session id).
 */
export function agyConversationsCleanArgs(sessionId: string, dryRun: boolean): string[] {
  if (!nativeSessionFileIdOk(sessionId)) {
    throw new AcpError('bad_payload', 'acp: sessionId is not safe for agy conversations clean')
  }
  return ['conversations', 'clean', dryRun ? '--dry-run' : '--yes', sessionId]
}

/**
 * `conversations list|clean` resolves its store root as `<userHome>/.gemini/antigravity-cli`
 * and accepts neither `--gemini-dir`/`--app-data-dir` nor `ANTIGRAVITY_*` store env
 * vars (all measured). For a store root laid out as `<X>/.gemini/antigravity-cli`,
 * setting the child's `USERPROFILE` (Windows) / `HOME` (POSIX) to `X` redirects
 * the official command to that exact root. Any other layout returns `undefined`
 * so the caller refuses instead of touching the wrong store.
 */
export function agyCleanRedirectHome(storeRoot: string, isWindows: boolean): string | undefined {
  const normalized = isWindows ? storeRoot.replace(/\\/g, '/').replace(/\/+$/, '') : storeRoot.replace(/\/+$/, '')
  const suffix = '/.gemini/antigravity-cli'
  const tail = isWindows ? normalized.toLowerCase() : normalized
  if (!tail.endsWith(suffix)) return undefined
  const home = normalized.slice(0, normalized.length - suffix.length)
  if (home === '' || home === '/') return undefined
  return isWindows ? home.replace(/\//g, '\\') : home
}

/** Strip trailing separators without turning a root (`C:\`, `/`) into a relative token (`C:`, ``). */
function trimTrailingSeparators(p: string, sep: string): string {
  if (/^[A-Za-z]:[\\/]*$/.test(p)) return `${p.slice(0, 2)}\\`
  if (/^[\\/]+$/.test(p)) return sep
  return p.replace(/[\\/]+$/, '')
}

/** CodeBuddy's user config root (`CODEBUDDY_CONFIG_DIR` else `<home>/.codebuddy`). */
export function codeBuddyConfigDir(env: Readonly<Record<string, string | undefined>>, home: string, isWindows: boolean): string {
  const sep = isWindows ? '\\' : '/'
  const configured = env.CODEBUDDY_CONFIG_DIR?.trim()
  if (configured !== undefined && configured !== '') return trimTrailingSeparators(configured, sep)
  const cleanHome = trimTrailingSeparators(home, sep)
  return (cleanHome.endsWith(sep) || cleanHome.endsWith('/') ? cleanHome : cleanHome + sep) + '.codebuddy'
}

/** Path equality on `isUnderPath`'s compare rules (win32 folds case/slashes, POSIX byte-exact). */
export function sameCwdForList(left: string, right: string): boolean {
  return isUnderPath(left, right) && isUnderPath(right, left)
}

function extractTranscriptText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const part of value) {
      if (typeof part === 'string') { parts.push(part); continue }
      if (typeof part === 'object' && part !== null && !Array.isArray(part)) {
        const block = part as Record<string, unknown>
        if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      }
    }
    return parts.length === 0 ? undefined : parts.join(' ')
  }
  if (typeof value === 'object' && value !== null) {
    const obj = value as Record<string, unknown>
    if (typeof obj.content !== 'undefined') return extractTranscriptText(obj.content)
    if (typeof obj.text === 'string') return obj.text
  }
  return undefined
}

/**
 * One bounded transcript line's contribution to a disk-list row: `cwd` from
 * any line carrying a string `cwd`, `sessionId` from `session-meta`, and a title
 * from `ai-title` (`aiTitle`) or an explicit `title` field. Tool-call `name`
 * fields and `function_call` names are never used as titles. First human user
 * message text is also extracted as an optional bounded `preview`.
 */
export function parseCodeBuddyTranscriptLine(line: string): { cwd?: string; sessionId?: string; title?: string; preview?: string } {
  let row: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    row = parsed as Record<string, unknown>
  } catch {
    return {}
  }
  const cwd = typeof row.cwd === 'string' && row.cwd !== '' ? row.cwd : undefined
  const sessionId = row.type === 'session-meta' && typeof row.sessionId === 'string' && row.sessionId !== '' ? row.sessionId : undefined
  const rawTitle = row.type === 'ai-title'
    ? (typeof row.aiTitle === 'string' ? row.aiTitle : undefined)
    : (typeof row.title === 'string' ? row.title : undefined)
  const collapsed = rawTitle?.replace(/\s+/g, ' ').trim() ?? ''
  const title = collapsed === '' ? undefined : collapsed.slice(0, SESSION_ADMIN_TITLE_MAX)
  let preview: string | undefined
  const role = typeof row.role === 'string' ? row.role : (typeof row.message === 'object' && row.message !== null && !Array.isArray(row.message) && typeof (row.message as Record<string, unknown>).role === 'string' ? (row.message as Record<string, unknown>).role as string : undefined)
  const isUserRow = row.type === 'user' || role === 'user'
  if (isUserRow && row.isMeta !== true && row.isCompactSummary !== true && row.isSidechain !== true) {
    const rawPreview = extractTranscriptText(row.message ?? row.content ?? row.text)
    const cleanPreview = rawPreview?.replace(/\s+/g, ' ').trim() ?? ''
    const isSyntheticWrapper = /^<(?:command-name|command-message|local-command-stdout|system-reminder)\b/i.test(cleanPreview)
    if (cleanPreview !== '' && !isSyntheticWrapper) {
      preview = Array.from(cleanPreview).slice(0, SESSION_ADMIN_PREVIEW_MAX).join('')
    }
  }
  return {
    ...(cwd === undefined ? {} : { cwd }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(title === undefined ? {} : { title }),
    ...(preview === undefined ? {} : { preview }),
  }
}

/**
 * True when `agy conversations clean` reported skipping a non-zero number of
 * conversations. Measured agy templates: `Skipping %d conversation(s) open in
 * another process.`, `Skipped %d conversation(s) that became active before
 * deletion.`, `Skipped|Skipping %d active conversation(s) currently open in
 * another process.`, plus `Skipping %d conversation(s) ...` reasons. A count
 * of `0` never trips it.
 */
export function hasAgyCleanSkip(output: string): boolean {
  for (const match of output.matchAll(/\b(?:Skipped|Skipping)\s+(\d+)\s+(?:active\s+)?conversations?(?:\(s\))?/gi)) {
    if (Number(match[1]) > 0) return true
  }
  return false
}

/**
 * Dry-run confirmation: an INDENTED data row (`  <id>  <size>...` or the
 * subagent tree row `  └─ <id> ...`) starts with `<id>` as a whole column token.
 * Prose lines (`Matched 1...`, `Dry run only; no changes made.`) are never data
 * rows, so short ids cannot confirm themselves out of prose words.
 */
export function agyDryRunConfirmsSession(stdout: string, sessionId: string): boolean {
  if (sessionId === '') return false
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!/^[ \t]/.test(rawLine)) continue
    let line = rawLine.trimStart()
    if (line.startsWith('└─')) line = line.slice(2).trimStart()
    if (!line.startsWith(sessionId)) continue
    const next = line.charAt(sessionId.length)
    if (next === '' || next === ' ' || next === '\t') return true
  }
  return false
}

/** Strip ANSI escapes / control lines and cap one CLI failure text for an error message. */
export function cleanCliDetail(stdout: string, stderr: string, maxLength = 500): string {
  const pick = stderr.trim() !== '' ? stderr : stdout
  const cleaned = pick
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned
}
