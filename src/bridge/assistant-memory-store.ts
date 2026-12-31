/**
 * Durable two-layer Markdown memory store for the personal assistant under
 * `pluginStateDir()` (`~/.dsh/dsh-ntr/memory/`, constraint 28):
 *
 * - `user_profile.md` (global, <= 8 KiB) + `user_profile.md.bak`
 * - `projects/<slug>-<hash8>/project_memory.md` (per-workspace, <= 8 KiB) + `.bak`
 * - `memory-meta.json` (workspaceId -> key map, timestamps, and extraction cursor)
 *
 * Invariants:
 * - Writes are serialized per logical target so concurrent tool/extractor/UI
 *   writes never interleave `.bak` copies or temp renames.
 * - Every write writes `mode: 0o600` temp file + atomic `renameSync`.
 * - Optimistic concurrency check (`expectedHash`) prevents silently clobbering
 *   newer edits from another writer.
 * - Cache-friendly context rendering omits dynamic `updatedAt` timestamps so
 *   prompt prefixes stay stable across unrelated metadata touches.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ASSISTANT_MEMORY_DIR,
  ASSISTANT_MEMORY_GLOBAL_FILE,
  ASSISTANT_MEMORY_MAX_BYTES,
  ASSISTANT_MEMORY_META_FILE,
  ASSISTANT_MEMORY_META_VERSION,
  ASSISTANT_MEMORY_PROJECTS_DIR,
  ASSISTANT_MEMORY_PROJECT_FILE,
  findSensitiveMemoryMatch,
  formatAssistantMemoryContext,
  utf8ByteLength,
  validateMemoryWorkspaceId,
  workspaceSlugOf,
  type AssistantMemoryDocument,
  type AssistantMemoryEntryMeta,
  type AssistantMemoryListResult,
  type AssistantMemoryScope,
  type AssistantMemoryWriteRequest,
  type AssistantMemoryWriteResult,
} from '../protocol/assistant-memory.ts'
import { pluginStateDir } from './state-paths.ts'

export interface MemoryProjectMetaRecord {
  workspaceId: string
  workspaceKey: string
  updatedAt?: number
}

export interface MemoryMetaState {
  version: number
  globalUpdatedAt?: number
  projects: Record<string, MemoryProjectMetaRecord>
  /** Monotonic turn count already consumed by automatic extraction. */
  lastExtractedTurnSeq?: number
  lastExtractedAt?: number
}

export interface MemoryContextBundle {
  text: string
  hash: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errnoCode(err: unknown): string | undefined {
  return err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
    ? err.code
    : undefined
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

function writeFileAtomic(filePath: string, content: string): void {
  const temp = `${filePath}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(temp, content, { encoding: 'utf-8', mode: 0o600 })
    renameSync(temp, filePath)
  } catch (err) {
    try { rmSync(temp, { force: true }) } catch { /* best effort */ }
    throw err
  }
}

function emptyMeta(): MemoryMetaState {
  return { version: ASSISTANT_MEMORY_META_VERSION, projects: {} }
}

/** Compute deterministic filesystem key for one workspace id. */
export function workspaceMemoryKey(workspaceId: string): string {
  const slug = workspaceSlugOf(workspaceId)
  const shortHash = sha256Hex(workspaceId).slice(0, 8)
  return `${slug}-${shortHash}`
}

export class AssistantMemoryStore {
  private readonly locks = new Map<string, Promise<unknown>>()
  private lastWarnedReason: string | undefined

  constructor(
    private readonly baseDir: string = join(pluginStateDir(), ASSISTANT_MEMORY_DIR),
    private readonly onWarning: (message: string) => void = message => { console.warn(message) },
    private readonly now: () => number = () => Date.now(),
  ) {}

  private warnOnce(reason: string): void {
    if (this.lastWarnedReason === reason) return
    this.lastWarnedReason = reason
    this.onWarning(`dsh-ntr assistant-memory: ${reason} (${this.baseDir})`)
  }

  private metaPath(): string {
    return join(this.baseDir, ASSISTANT_MEMORY_META_FILE)
  }

  private filePathOf(scope: AssistantMemoryScope, workspaceId?: string): { path: string; workspaceKey?: string } {
    if (scope === 'global') {
      return { path: join(this.baseDir, ASSISTANT_MEMORY_GLOBAL_FILE) }
    }
    if (workspaceId === undefined) throw new Error('workspaceId is required for project memory')
    const key = workspaceMemoryKey(workspaceId)
    return {
      path: join(this.baseDir, ASSISTANT_MEMORY_PROJECTS_DIR, key, ASSISTANT_MEMORY_PROJECT_FILE),
      workspaceKey: key,
    }
  }

  private lockKeyOf(scope: AssistantMemoryScope, workspaceId?: string): string {
    return scope === 'global' ? 'global' : `project:${workspaceMemoryKey(workspaceId ?? '')}`
  }

  private async runLocked<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const tail = prev.then(() => gate, () => gate)
    this.locks.set(key, tail)
    await prev.catch(() => {})
    try {
      return await fn()
    } finally {
      release()
      if (this.locks.get(key) === tail) this.locks.delete(key)
    }
  }

  private loadMetaWithStatus(): { state: MemoryMetaState; corrupt: boolean; reason?: string } {
    let raw: string
    try {
      raw = readFileSync(this.metaPath(), 'utf-8')
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        this.lastWarnedReason = undefined
        return { state: emptyMeta(), corrupt: false }
      }
      const reason = `unable to read meta file: ${err instanceof Error ? err.message : String(err)}`
      this.warnOnce(reason)
      return { state: emptyMeta(), corrupt: true, reason }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch (err) {
      const reason = `meta file is corrupt: ${err instanceof Error ? err.message : String(err)}`
      this.warnOnce(reason)
      return { state: emptyMeta(), corrupt: true, reason }
    }
    if (!isRecord(parsed) || parsed.version !== ASSISTANT_MEMORY_META_VERSION) {
      const reason = 'meta file version is unsupported'
      this.warnOnce(reason)
      return { state: emptyMeta(), corrupt: true, reason }
    }
    this.lastWarnedReason = undefined
    const projects: Record<string, MemoryProjectMetaRecord> = {}
    if (isRecord(parsed.projects)) {
      for (const [key, value] of Object.entries(parsed.projects)) {
        if (!isRecord(value) || typeof value.workspaceId !== 'string' || typeof value.workspaceKey !== 'string') continue
        projects[key] = {
          workspaceId: value.workspaceId,
          workspaceKey: value.workspaceKey,
          ...(typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? { updatedAt: value.updatedAt } : {}),
        }
      }
    }
    return {
      corrupt: false,
      state: {
        version: ASSISTANT_MEMORY_META_VERSION,
        ...(typeof parsed.globalUpdatedAt === 'number' && Number.isFinite(parsed.globalUpdatedAt) ? { globalUpdatedAt: parsed.globalUpdatedAt } : {}),
        projects,
        ...(typeof parsed.lastExtractedTurnSeq === 'number' && Number.isFinite(parsed.lastExtractedTurnSeq) ? { lastExtractedTurnSeq: parsed.lastExtractedTurnSeq } : {}),
        ...(typeof parsed.lastExtractedAt === 'number' && Number.isFinite(parsed.lastExtractedAt) ? { lastExtractedAt: parsed.lastExtractedAt } : {}),
      },
    }
  }

  loadMeta(): MemoryMetaState {
    return this.loadMetaWithStatus().state
  }

  private saveMeta(meta: MemoryMetaState): void {
    writeFileAtomic(this.metaPath(), JSON.stringify(meta, null, 2))
  }

  private readDocumentSync(scope: AssistantMemoryScope, workspaceId?: string, preloadedMeta?: MemoryMetaState): AssistantMemoryDocument {
    const { path: filePath, workspaceKey } = this.filePathOf(scope, workspaceId)
    const meta = preloadedMeta ?? this.loadMeta()
    const hasBackup = existsSync(`${filePath}.bak`)
    let content = ''
    let fileExists = false
    try {
      content = readFileSync(filePath, 'utf-8')
      fileExists = true
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') {
        this.warnOnce(`unable to read ${scope} memory: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const updatedAt = scope === 'global'
      ? meta.globalUpdatedAt
      : (workspaceKey === undefined ? undefined : meta.projects[workspaceKey]?.updatedAt)
    const bytes = utf8ByteLength(content)
    const hash = content === '' ? '' : sha256Hex(content)
    return {
      scope,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(workspaceKey === undefined ? {} : { workspaceKey }),
      content,
      bytes,
      maxBytes: ASSISTANT_MEMORY_MAX_BYTES,
      ...(updatedAt === undefined ? {} : { updatedAt }),
      hash,
      hasBackup,
      exists: fileExists,
    }
  }

  read(scope: AssistantMemoryScope, workspaceId?: string): { ok: true; document: AssistantMemoryDocument } | { ok: false; error: 'invalid_params'; message: string } {
    if (scope === 'project') {
      const checked = validateMemoryWorkspaceId(workspaceId)
      if (!checked.ok) return { ok: false, error: 'invalid_params', message: checked.message }
      return { ok: true, document: this.readDocumentSync('project', checked.workspaceId) }
    }
    return { ok: true, document: this.readDocumentSync('global') }
  }

  list(): AssistantMemoryListResult {
    const meta = this.loadMeta()
    const globalDoc = this.readDocumentSync('global', undefined, meta)
    const { content: _globalContent, ...global } = globalDoc
    const projects: AssistantMemoryEntryMeta[] = []
    for (const record of Object.values(meta.projects)) {
      const doc = this.readDocumentSync('project', record.workspaceId, meta)
      if (!doc.exists && !doc.hasBackup) continue
      const { content: _projContent, ...entryMeta } = doc
      projects.push(entryMeta)
    }
    projects.sort((a, b) => (a.workspaceId ?? '').localeCompare(b.workspaceId ?? ''))
    return { global, projects }
  }

  async write(req: AssistantMemoryWriteRequest): Promise<AssistantMemoryWriteResult> {
    let workspaceId: string | undefined
    if (req.scope === 'project') {
      const checked = validateMemoryWorkspaceId(req.workspaceId)
      if (!checked.ok) return { ok: false, error: 'invalid_params', message: checked.message }
      workspaceId = checked.workspaceId
    }
    const normalized = req.content.replace(/\r\n/g, '\n')
    const bytes = utf8ByteLength(normalized)
    if (bytes > ASSISTANT_MEMORY_MAX_BYTES) {
      return {
        ok: false,
        error: 'size_exceeded',
        message: `Memory exceeds ${String(ASSISTANT_MEMORY_MAX_BYTES)} bytes (got ${String(bytes)} bytes). Merge and trim before saving.`,
      }
    }
    const sensitive = findSensitiveMemoryMatch(normalized)
    let warning: string | undefined
    if (sensitive !== undefined) {
      if (req.allowSensitiveWarning === true) {
        warning = `Possible sensitive data detected (${sensitive}). Avoid storing credentials in memory files.`
      } else {
        this.warnOnce(`blocked write containing suspected ${sensitive}`)
        return {
          ok: false,
          error: 'sensitive_content',
          message: `Refused to store suspected credential/secret (${sensitive}) in memory.`,
        }
      }
    }

    return this.runLocked(this.lockKeyOf(req.scope, workspaceId), () => {
      const metaLoaded = this.loadMetaWithStatus()
      if (metaLoaded.corrupt) {
        return {
          ok: false,
          error: 'persist_failed',
          message: `Refused to overwrite corrupt memory metadata: ${metaLoaded.reason ?? 'unknown error'}`,
        }
      }
      const current = this.readDocumentSync(req.scope, workspaceId, metaLoaded.state)
      if (req.expectedHash !== undefined && req.expectedHash !== current.hash) {
        return {
          ok: false,
          error: 'conflict',
          message: 'Memory file changed since it was last read. Refresh and merge your edits.',
          current,
        }
      }
      // Skip no-op rewrites so `.bak` and `updatedAt` are never churned unnecessarily.
      if (current.exists && current.content === normalized) {
        return { ok: true, document: current, ...(warning === undefined ? {} : { warning }) }
      }
      const { path: filePath, workspaceKey } = this.filePathOf(req.scope, workspaceId)
      try {
        mkdirSync(dirname(filePath), { recursive: true })
        if (current.exists) {
          writeFileAtomic(`${filePath}.bak`, current.content)
        }
        writeFileAtomic(filePath, normalized)
        const updatedAt = this.now()
        const meta = metaLoaded.state
        if (req.scope === 'global') {
          meta.globalUpdatedAt = updatedAt
        } else if (workspaceKey !== undefined && workspaceId !== undefined) {
          meta.projects[workspaceKey] = { workspaceId, workspaceKey, updatedAt }
        }
        this.saveMeta(meta)
      } catch (err) {
        return {
          ok: false,
          error: 'persist_failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
      const document = this.readDocumentSync(req.scope, workspaceId)
      return { ok: true, document, ...(warning === undefined ? {} : { warning }) }
    })
  }

  async delete(scope: AssistantMemoryScope, workspaceId?: string, expectedHash?: string): Promise<AssistantMemoryWriteResult> {
    let validWorkspaceId: string | undefined
    if (scope === 'project') {
      const checked = validateMemoryWorkspaceId(workspaceId)
      if (!checked.ok) return { ok: false, error: 'invalid_params', message: checked.message }
      validWorkspaceId = checked.workspaceId
    }
    return this.runLocked(this.lockKeyOf(scope, validWorkspaceId), () => {
      const metaLoaded = this.loadMetaWithStatus()
      if (metaLoaded.corrupt) {
        return {
          ok: false,
          error: 'persist_failed',
          message: `Refused to overwrite corrupt memory metadata: ${metaLoaded.reason ?? 'unknown error'}`,
        }
      }
      const current = this.readDocumentSync(scope, validWorkspaceId, metaLoaded.state)
      if (expectedHash !== undefined && expectedHash !== current.hash) {
        return {
          ok: false,
          error: 'conflict',
          message: 'Memory file changed since it was last read.',
          current,
        }
      }
      const { path: filePath, workspaceKey } = this.filePathOf(scope, validWorkspaceId)
      try {
        if (current.exists && current.content !== '') {
          mkdirSync(dirname(filePath), { recursive: true })
          writeFileAtomic(`${filePath}.bak`, current.content)
          writeFileAtomic(filePath, '')
          const updatedAt = this.now()
          const meta = metaLoaded.state
          if (scope === 'global') {
            meta.globalUpdatedAt = updatedAt
          } else if (workspaceKey !== undefined && validWorkspaceId !== undefined) {
            meta.projects[workspaceKey] = { workspaceId: validWorkspaceId, workspaceKey, updatedAt }
          }
          this.saveMeta(meta)
        }
      } catch (err) {
        return {
          ok: false,
          error: 'persist_failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
      return { ok: true, document: this.readDocumentSync(scope, validWorkspaceId) }
    })
  }

  async restoreBackup(scope: AssistantMemoryScope, workspaceId?: string, expectedHash?: string): Promise<AssistantMemoryWriteResult> {
    let validWorkspaceId: string | undefined
    if (scope === 'project') {
      const checked = validateMemoryWorkspaceId(workspaceId)
      if (!checked.ok) return { ok: false, error: 'invalid_params', message: checked.message }
      validWorkspaceId = checked.workspaceId
    }
    return this.runLocked(this.lockKeyOf(scope, validWorkspaceId), () => {
      const metaLoaded = this.loadMetaWithStatus()
      if (metaLoaded.corrupt) {
        return {
          ok: false,
          error: 'persist_failed',
          message: `Refused to overwrite corrupt memory metadata: ${metaLoaded.reason ?? 'unknown error'}`,
        }
      }
      const current = this.readDocumentSync(scope, validWorkspaceId, metaLoaded.state)
      if (expectedHash !== undefined && expectedHash !== current.hash) {
        return {
          ok: false,
          error: 'conflict',
          message: 'Memory file changed since it was last read.',
          current,
        }
      }
      const { path: filePath, workspaceKey } = this.filePathOf(scope, validWorkspaceId)
      const backupPath = `${filePath}.bak`
      if (!existsSync(backupPath)) {
        return { ok: false, error: 'not_found', message: 'No previous backup (.bak) exists for this memory file.' }
      }
      try {
        const backupContent = readFileSync(backupPath, 'utf-8')
        if (utf8ByteLength(backupContent) > ASSISTANT_MEMORY_MAX_BYTES) {
          return {
            ok: false,
            error: 'size_exceeded',
            message: `Backup exceeds ${String(ASSISTANT_MEMORY_MAX_BYTES)} bytes.`,
          }
        }
        // Write the restored primary file first so a write failure never destroys the `.bak` source.
        const prevContent = current.exists ? current.content : undefined
        writeFileAtomic(filePath, backupContent)
        if (prevContent !== undefined) {
          writeFileAtomic(backupPath, prevContent)
        }
        const updatedAt = this.now()
        const meta = metaLoaded.state
        if (scope === 'global') {
          meta.globalUpdatedAt = updatedAt
        } else if (workspaceKey !== undefined && validWorkspaceId !== undefined) {
          meta.projects[workspaceKey] = { workspaceId: validWorkspaceId, workspaceKey, updatedAt }
        }
        this.saveMeta(meta)
      } catch (err) {
        return {
          ok: false,
          error: 'persist_failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
      return { ok: true, document: this.readDocumentSync(scope, validWorkspaceId) }
    })
  }

  /** Record extraction cursor without altering memory files or prompt hashes. */
  async noteExtracted(turnSeq: number): Promise<void> {
    await this.runLocked('meta', () => {
      try {
        const metaLoaded = this.loadMetaWithStatus()
        if (metaLoaded.corrupt) return
        const meta = metaLoaded.state
        meta.lastExtractedTurnSeq = Math.max(meta.lastExtractedTurnSeq ?? 0, turnSeq)
        meta.lastExtractedAt = this.now()
        this.saveMeta(meta)
      } catch (err) {
        this.warnOnce(`unable to save meta cursor: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  /**
   * Build the cache-friendly memory bundle injected into the assistant:
   * global `user_profile.md` body + timestamp-free project memory index.
   * Hash ignores volatile `bytes` and unrelated workspace title renames.
   */
  buildContextBundle(
    workspaceTitles: ReadonlyMap<string, string>,
    tag: 'assistant-memory' | 'memory-update' = 'assistant-memory',
    excludeWorkspaceIds?: ReadonlySet<string>,
  ): MemoryContextBundle {
    const meta = this.loadMeta()
    const globalDoc = this.readDocumentSync('global', undefined, meta)
    const projects: Array<{ workspaceId: string; title?: string; bytes: number; hash: string }> = []
    for (const record of Object.values(meta.projects)) {
      if (excludeWorkspaceIds?.has(record.workspaceId) === true) continue
      const doc = this.readDocumentSync('project', record.workspaceId, meta)
      if (!doc.exists || doc.bytes === 0) continue
      const title = workspaceTitles.get(record.workspaceId)
      projects.push({
        workspaceId: record.workspaceId,
        ...(title === undefined ? {} : { title }),
        bytes: doc.bytes,
        hash: doc.hash ?? '',
      })
    }
    projects.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
    const text = formatAssistantMemoryContext({
      globalContent: globalDoc.content,
      projects,
      tag,
    })
    const hash = text === '' ? '' : sha256Hex(JSON.stringify({
      global: globalDoc.hash ?? '',
      projects: projects.map(p => [p.workspaceId, p.hash]),
    }))
    return { text, hash }
  }
}
