/**
 * Native session management contracts (ACP `session/list` / `session/delete`).
 *
 * Browser-safe: pure types and bound constants only. The host cleans agent
 * answers through `sanitizeSessionListResult` (`src/bridge/session-admin-ops.ts`)
 * and hands the browser one already-computed `deletable` verdict per row, so
 * the settings page never re-derives ownership.
 */

/** Longest cwd accepted for a `session/list` query (and in a listed row). */
export const SESSION_ADMIN_CWD_MAX = 4096
/** Longest accepted agent-side session id. */
export const SESSION_ADMIN_ID_MAX = 256
/** Listed titles are truncated, never dropped, past this length. */
export const SESSION_ADMIN_TITLE_MAX = 1024
/** Longest accepted `updatedAt` string. */
export const SESSION_ADMIN_UPDATED_MAX = 128
/** Longest accepted pagination cursor. */
export const SESSION_ADMIN_CURSOR_MAX = 4096
/** Per-row cap on `additionalDirectories` (extra items are dropped). */
export const SESSION_ADMIN_DIRS_MAX = 32
/** Rows kept from one list answer (the rest are dropped, not an error). */
export const SESSION_ADMIN_LIST_MAX = 500
/** `agent/session-caps` candidate cwds cap. */
export const SESSION_ADMIN_CWDS_MAX = 20

/** Which backend answers `agent/session-list` (`acp` wire call or local disk scan). */
export type NativeSessionListSource = 'acp' | 'disk'
/** Which backend answers `agent/session-delete` (ACP wire, official CLI, or direct disk files). */
export type NativeSessionDeleteSource = 'acp' | 'cli' | 'disk'

export interface AgentSessionCapsResult {
  agentId: string
  known: boolean
  /** Effective capability: ACP capability OR a supported local fallback. */
  canList: boolean
  /** Effective capability: ACP capability OR a supported local fallback. */
  canDelete: boolean
  /**
   * Whether the host can also delete the archived DSH conversations that own
   * such a native session (session persistence deletion + archive cleanup).
   */
  canDeleteArchivedDsh?: boolean
  /** Absent on an older host half (= `acp`). */
  listSource?: NativeSessionListSource
  /** Absent on an older host half (= `acp`). */
  deleteSource?: NativeSessionDeleteSource
  defaultCwd?: string
  /** cwds seen in the agent's local records / config, deduped and bounded. */
  cwds: string[]
}

export interface AgentSessionListPayload {
  agentId: string
  cwd?: string
  cursor?: string
}

export interface NativeSessionOwnerView {
  kind: 'chat' | 'child' | 'advisor' | 'ephemeral'
  state: 'live' | 'parked'
  /** Only for chat/child rows in the parked state. */
  hostSession?: 'present' | 'archived' | 'absent' | 'unknown'
}

export interface NativeSessionItemView {
  sessionId: string
  cwd: string
  title?: string
  updatedAt?: string
  additionalDirectories?: string[]
  owner?: NativeSessionOwnerView
  /** Host-computed verdict; the browser never derives it. */
  deletable: boolean
  deleteBlockReason?: 'session_in_use' | 'owner_present' | 'owner_archived' | 'owner_unverified'
}

export interface AgentSessionListResult {
  agentId: string
  cwd: string
  sessions: NativeSessionItemView[]
  nextCursor?: string
  canList: boolean
  canDelete: boolean
  canDeleteArchivedDsh?: boolean
  listSource?: NativeSessionListSource
  deleteSource?: NativeSessionDeleteSource
}

export interface AgentSessionDeletePayload {
  agentId: string
  sessionId: string
  /** Explicitly opt in to unlinking parked references owned by archived DSH conversations. */
  allowArchived?: boolean
  /** With `allowArchived`, also delete those archived DSH conversations themselves. */
  deleteArchivedDsh?: boolean
}

export interface AgentSessionDeleteResult {
  deleted: true
  cleanedOrphan: boolean
  /** True when parked bindings for archived DSH conversations were unlinked. */
  unlinkedArchived?: boolean
  /** Archived DSH conversation ids the host deleted when `deleteArchivedDsh` was requested. */
  deletedArchivedDsh?: string[]
  /** Non-fatal host cleanup problems left after the requested deletes succeeded. */
  archivedDshCleanupError?: string
}

/**
 * One sanitized row of an agent's `session/list` answer, before the host adds
 * ownership annotations. Shared with the sanitizer's tests.
 */
export interface NativeSessionRow {
  sessionId: string
  cwd: string
  title?: string
  updatedAt?: string
  additionalDirectories?: string[]
}

/** A bounded page of sanitized rows plus the agent's opaque continuation cursor. */
export interface NativeSessionListPage {
  sessions: NativeSessionRow[]
  nextCursor?: string
}
