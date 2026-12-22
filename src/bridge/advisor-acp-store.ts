/**
 * Durable metadata for the ACP advisor channel's reused hidden sessions.
 *
* Only the connection-independent part of a binding is persisted: which agent
* and model owned it, which hidden host/ACP session ids to resume, the
* settings fingerprint it was created under, and the delta cursor. The live
* port, owner object and busy flags are process-local and never written.
 * The cursor is not a transcript archive: it keeps only SHA-256 digests of the
 * anchor signature, the last uncommitted tail signatures and the last diff
 * actually sent — the minimum needed to prove the next delta is still valid.
 *
 * The file lives under `pluginStateDir()` (constraint 28) and is a cache: a
 * missing or malformed file reads as empty and every failure falls back to a
 * fresh full snapshot, never to a broken restore.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pluginStateDir } from './state-paths.ts'
import type { StoredAdvisorDeltaCursor } from './advisor-acp-cursor.ts'

export const ADVISOR_ACP_BINDINGS_FILE = 'advisor-bindings.json'
const ADVISOR_ACP_BINDINGS_VERSION = 1

/** One binding as stored on disk. All fields are re-validated on read. */
export interface StoredAdvisorAcpBinding {
  reviewedSessionId: string
  /** Host-minted session id of the hidden ACP session (stable across agent restarts). */
  sessionId: string
  /** Agent-side ACP session id handed to `session/load`. */
  acpSessionId: string
  agentId: string
  model: string
  /** Effort actually used by the last clean answer; null = model default. */
  effort: string | null
  /** Resolved cwd of the hidden session, used to rebuild it before load. */
  cwd: string
  /** Parsed settings/definition fingerprint the cursor belongs to. */
  fingerprint: string
  cursor: StoredAdvisorDeltaCursor
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function parseCursor(raw: unknown): StoredAdvisorDeltaCursor | undefined {
  if (!isRecord(raw)) return undefined
  const { anchorId, anchorHash, tailHashes, diffHash, spentTokens } = raw
  if (!nonEmptyString(anchorId) || !isDigest(anchorHash)) return undefined
  if (!Array.isArray(tailHashes) || !tailHashes.every(isDigest)) return undefined
  if (diffHash !== null && !isDigest(diffHash)) return undefined
  if (typeof spentTokens !== 'number' || !Number.isFinite(spentTokens) || spentTokens < 0) return undefined
  return {
    anchorId,
    anchorHash,
    tailHashes: [...tailHashes] as string[],
    diffHash,
    spentTokens,
  }
}

function parseStored(raw: unknown, reviewedSessionId: string): StoredAdvisorAcpBinding | undefined {
  if (!isRecord(raw)) return undefined
  const { sessionId, acpSessionId, agentId, model, effort, cwd, fingerprint, cursor } = raw
  if (!nonEmptyString(sessionId) || !nonEmptyString(acpSessionId)) return undefined
  if (!nonEmptyString(agentId) || !nonEmptyString(model) || !nonEmptyString(cwd)) return undefined
  if (effort !== null && !nonEmptyString(effort)) return undefined
  if (!nonEmptyString(fingerprint)) return undefined
  const parsedCursor = parseCursor(cursor)
  if (parsedCursor === undefined) return undefined
  return { reviewedSessionId, sessionId, acpSessionId, agentId, model, effort, cwd, fingerprint, cursor: parsedCursor }
}

/**
 * Local file-backed binding cache. Reads fresh on every operation (so a
 * second instance cannot resurrect an entry the file already dropped); writes
 * are synchronous (small JSON, once per finished review), read-merge-write and
 * atomic through a sibling temp file so a crash cannot leave half a cursor.
 * One host process writes a given state dir at a time (the same assumption as
 * `agents.json`); there is no cross-process lock.
 */
export class AcpAdvisorBindingStore {
  constructor(private readonly filePath: string = join(pluginStateDir(), ADVISOR_ACP_BINDINGS_FILE)) {}

  private load(): Record<string, StoredAdvisorAcpBinding> {
    const out: Record<string, StoredAdvisorAcpBinding> = {}
    try {
      if (existsSync(this.filePath)) {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as unknown
        if (isRecord(parsed) && parsed.version === ADVISOR_ACP_BINDINGS_VERSION && isRecord(parsed.bindings)) {
          for (const [reviewedSessionId, value] of Object.entries(parsed.bindings)) {
            if (!nonEmptyString(reviewedSessionId)) continue
            const entry = parseStored(value, reviewedSessionId)
            if (entry !== undefined) out[reviewedSessionId] = entry
          }
        }
      }
    } catch { /* missing / unreadable cache = no resumable bindings */ }
    return out
  }

  private write(bindings: Record<string, StoredAdvisorAcpBinding>): boolean {
    const temp = `${this.filePath}.${String(process.pid)}.tmp`
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      writeFileSync(temp, JSON.stringify({ version: ADVISOR_ACP_BINDINGS_VERSION, bindings }, null, 2), { encoding: 'utf-8', mode: 0o600 })
      renameSync(temp, this.filePath)
      return true
    } catch {
      try { rmSync(temp, { force: true }) } catch { /* best effort */ }
      return false
    }
  }

  get(reviewedSessionId: string): StoredAdvisorAcpBinding | undefined {
    const entry = this.load()[reviewedSessionId]
    if (entry === undefined) return undefined
    return { ...entry, cursor: { ...entry.cursor, tailHashes: [...entry.cursor.tailHashes] } }
  }

  /** All entries currently on disk (fresh read; used to tombstone failed bulk deletes). */
  list(): StoredAdvisorAcpBinding[] {
    return Object.values(this.load())
  }

  /** Persist one entry; false leaves the previous on-disk checkpoint untouched. */
  save(entry: StoredAdvisorAcpBinding): boolean {
    const next = { ...this.load(), [entry.reviewedSessionId]: entry }
    return this.write(next)
  }

  /** Drop one entry; false means the previous checkpoint could not be invalidated. */
  delete(reviewedSessionId: string): boolean {
    const current = this.load()
    if (!Object.prototype.hasOwnProperty.call(current, reviewedSessionId)) return true
    const next = { ...current }
    delete next[reviewedSessionId]
    return this.write(next)
  }

  deleteBySessionId(sessionId: string): boolean {
    const current = this.load()
    const next: Record<string, StoredAdvisorAcpBinding> = {}
    let changed = false
    for (const [id, entry] of Object.entries(current)) {
      if (entry.sessionId === sessionId) changed = true
      else next[id] = entry
    }
    return changed ? this.write(next) : true
  }

  deleteByAcpSessionId(agentId: string, acpSessionId: string): boolean {
    const current = this.load()
    const next: Record<string, StoredAdvisorAcpBinding> = {}
    let changed = false
    for (const [id, entry] of Object.entries(current)) {
      if (entry.agentId === agentId && entry.acpSessionId === acpSessionId) changed = true
      else next[id] = entry
    }
    return changed ? this.write(next) : true
  }

  /**
   * Whether a durable checkpoint names this agent-side session, WITHOUT the
   * tolerant `load()` fallback: a missing file is `'none'`, while an existing
   * file that cannot be read / parsed (or whose top-level shape is not ours)
   * is `'unverified'` — fail-closed, because a corrupt cache must not read as
   * "no advisor holds this session" and let a delete through.
   */
  inspectByAcpSessionId(agentId: string, acpSessionId: string): 'owned' | 'none' | 'unverified' {
    if (!existsSync(this.filePath)) return 'none'
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as unknown
    } catch {
      return 'unverified'
    }
    if (!isRecord(parsed) || parsed.version !== ADVISOR_ACP_BINDINGS_VERSION || !isRecord(parsed.bindings)) {
      return 'unverified'
    }
    for (const [reviewedSessionId, value] of Object.entries(parsed.bindings)) {
      if (!nonEmptyString(reviewedSessionId)) continue
      const entry = parseStored(value, reviewedSessionId)
      if (entry !== undefined) {
        if (entry.agentId === agentId && entry.acpSessionId === acpSessionId) return 'owned'
        continue
      }
      // A malformed row that still names this agent-side session must not be
      // discarded as "not mine": ownership is the conservative answer.
      if (isRecord(value) && value.agentId === agentId && value.acpSessionId === acpSessionId) return 'owned'
    }
    return 'none'
  }

  deleteByAgentId(agentId: string): boolean {
    const current = this.load()
    const next: Record<string, StoredAdvisorAcpBinding> = {}
    let changed = false
    for (const [id, entry] of Object.entries(current)) {
      if (entry.agentId === agentId) changed = true
      else next[id] = entry
    }
    return changed ? this.write(next) : true
  }

  clear(): boolean {
    if (Object.keys(this.load()).length === 0) return true
    return this.write({})
  }

  get size(): number {
    return Object.keys(this.load()).length
  }
}
