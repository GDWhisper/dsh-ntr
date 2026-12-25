/**
 * Timing and IO bounds for one agent process (see `AgentBridge`). Moved
 * verbatim out of `agent-bridge.ts` — which re-exports the two public
 * constants — to keep that file inside the size ratchet.
 */

import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { RequestError } from '@agentclientprotocol/sdk'
import { isAbsolutePath, resolveFsPath } from '../impl.ts'
import type { AcpAgentDef } from '../protocol.ts'
import type { LiveSession } from './turn-stream.ts'
import type { SessionWorkspaceResolver } from './types.ts'

export const STDERR_TAIL_LINES = 40
/** Single fs/read_text_file answer cap — agents reading huge files must page via `line`/`limit`. */
export const FS_MAX_READ_BYTES = 2 * 1024 * 1024
/** Single fs/write_text_file payload cap. */
export const FS_MAX_WRITE_BYTES = 2 * 1024 * 1024

/**
 * How long a stop waits for the agent to answer `session/close` before killing
 * the child anyway. The capability is optional and the LOCAL teardown is what
 * actually frees the session, so a wedged agent must not be able to hang a
 * stop — and with it the stall reclaim that calls it — forever.
 */
export const SESSION_CLOSE_TIMEOUT_MS = 5_000

/**
 * How long a native session management request (`session/list` /
 * `session/delete`) may stay unanswered before the host gives up WAITING.
 *
 * Kept separate from the startup budget and, crucially, expiry does NOT kill
 * the child: a non-isolated agent serves these calls on the shared chat
 * connection, where a slow answer must not take a running conversation down.
 */
export const SESSION_ADMIN_TIMEOUT_MS = 30_000

/**
 * Fire-and-forget kill: the whole disposal budget for the non-teardown paths
 * (see `KILL_ESCALATION_GRACE_MS` for how it splits). Same 3s the old inline
 * SIGKILL timer used before escalating.
 */
export const KILL_ESCALATION_DELAY_MS = 3_000

/**
 * Budget for disposing a child whose start was invalidated by a teardown (see
 * `AgentBridge.spawnAndConnect`). Short: that child was spawned moments ago and
 * never served anything, so there is nothing to drain.
 */
export const STALE_START_KILL_BUDGET_MS = 2_000

/**
 * How long `BridgeManager.testAgent` waits for a failed start's child to report
 * its `exit` before writing the verdict (see `AgentBridge.awaitStartChildExit`).
 * A process that is already gone reports in microseconds; this only bounds the
 * pathological case, and it delays a user-visible answer, so it stays small.
 */
export const TEST_EXIT_GRACE_MS = 250

/**
 * How long an expiring ask waits before trying its deadline again, when a click
 * happened to be delivering an answer at the exact moment it fired.
 *
 * WHY a retry exists at all: the deadline timer is one-shot, and the exchange it
 * collided with can fail — leaving the entry pending with no timer left to
 * settle it, which shows up as a card frozen on its countdown. Short, because
 * the collision window is one network round-trip.
 */
export const APPROVAL_ANSWER_RETRY_MS = 1_000

/**
 * The WHOLE host-shutdown budget for killing children, shared by every bridge
 * (bridges run concurrently, so this is the worst case for all of them, not
 * per bridge). One number, one deadline: `AgentBridge.shutdown` hands what is
 * LEFT of it to `killChildAndWait`, and `disposeChild` reserves the escalation
 * grace inside that — so the graceful wait gets at most 4s − 500ms and the
 * whole disposal, escalation included, never exceeds 4s.
 */
export const SHUTDOWN_BUDGET_MS = 4_000

/**
 * A JSON-RPC internal error for `fs/read_text_file` / `fs/write_text_file`
 * answers: actionable text in `message`, mirrored into `data` so an agent that
 * only logs `error.data` still sees WHY the request was refused (AGENTS.md rule
 * 5). Moved here with the other `agent-bridge.ts` extras.
 */
export function fsRequestError(message: string): RequestError {
  return new RequestError(-32603, message, { message })
}

function guardBridgeFsPath(
  def: Pick<AcpAgentDef, 'allowedCwdRoots'>,
  session: LiveSession,
  requested: string,
  sessionWorkspace?: SessionWorkspaceResolver,
): string {
  let additionalRoots: string[] = []
  if (session.dshSessionId !== undefined && sessionWorkspace !== undefined) {
    try {
      additionalRoots = (sessionWorkspace(session.dshSessionId)?.additionalRoots ?? [])
        .filter(root => typeof root === 'string' && root !== '' && isAbsolutePath(root))
    } catch {
      // Only the extra-root lookup failed: the base fence still applies.
    }
  }
  try {
    return resolveFsPath(session.cwd, [...(def.allowedCwdRoots ?? []), session.cwd, ...additionalRoots], requested, p => realpathSync(p))
  } catch (error) {
    throw fsRequestError(`acp: fs access denied: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** `fs/read_text_file` handler with workspace boundary & byte limit enforcement. */
export function handleBridgeFsRead(
  def: Pick<AcpAgentDef, 'allowedCwdRoots'>,
  acpIndex: ReadonlyMap<string, LiveSession>,
  params: { sessionId: string; path: string; line?: number | null; limit?: number | null },
  sessionWorkspace?: SessionWorkspaceResolver,
): { content: string } {
  const session = acpIndex.get(params.sessionId)
  if (session === undefined) {
    throw fsRequestError(`acp: fs request for unknown session ${params.sessionId}`)
  }
  const path = guardBridgeFsPath(def, session, params.path, sessionWorkspace)
  if (statSync(path).size > FS_MAX_READ_BYTES) {
    throw fsRequestError(`acp: fs read refused: ${path} exceeds ${String(FS_MAX_READ_BYTES)} bytes; page with line/limit or read smaller files`)
  }
  let content = readFileSync(path, 'utf8')
  if (params.line != null || params.limit != null) {
    const lines = content.split('\n')
    const start = Math.max(0, (params.line ?? 1) - 1)
    const end = params.limit != null ? start + params.limit : lines.length
    content = lines.slice(start, end).join('\n')
  }
  return { content }
}

/** `fs/write_text_file` handler with workspace boundary & payload cap enforcement. */
export function handleBridgeFsWrite(
  def: Pick<AcpAgentDef, 'allowedCwdRoots'>,
  acpIndex: ReadonlyMap<string, LiveSession>,
  params: { sessionId: string; path: string; content: string },
  sessionWorkspace?: SessionWorkspaceResolver,
): { } {
  const session = acpIndex.get(params.sessionId)
  if (session === undefined) {
    throw fsRequestError(`acp: fs request for unknown session ${params.sessionId}`)
  }
  if (session.permissionPolicy?.allowReadOnlyOnly === true) {
    throw fsRequestError('acp: fs write refused: session is restricted to read-only operations')
  }
  if (params.content.length > FS_MAX_WRITE_BYTES) {
    throw fsRequestError(`acp: fs write refused: payload exceeds ${String(FS_MAX_WRITE_BYTES)} bytes`)
  }
  const path = guardBridgeFsPath(def, session, params.path, sessionWorkspace)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, params.content, 'utf8')
  return { }
}
