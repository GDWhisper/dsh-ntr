/**
 * Durable persistence for the hosted personal assistant under `pluginStateDir()`
 * (`~/.dsh/dsh-ntr/`, constraint 28).
 *
 * Two independent small JSON files keep responsibilities clean:
 * - `assistant-bindings.json`: the assistant's single hidden ACP session binding
 *   (mirrors `advisor-acp-store.ts`: versioned, `0o600`, atomic temp-rename).
 * - `assistant-state.json`: user settings overrides, bounded terminal status
 *   ledger, and bounded notification dismissal cursors. User-facing settings
 *   writes are strict and return `{ ok: false, error: 'persist_failed' }` on
 *   write failure instead of silently succeeding.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  ASSISTANT_BINDINGS_FILE,
  ASSISTANT_BINDINGS_VERSION,
  ASSISTANT_DISMISSALS_MAX,
  ASSISTANT_GENERAL_WORKSPACE_NAME,
  ASSISTANT_STATE_FILE,
  ASSISTANT_STATE_VERSION,
  ASSISTANT_TERMINALS_MAX,
  ASSISTANT_WORKSPACE_NAME,
  DEFAULT_ASSISTANT_SETTINGS,
  applyAssistantSettingsPatch,
  normalizeAssistantSettings,
  truncateAssistantDetail,
  type AssistantDismissCursor,
  type AssistantPersistError,
  type AssistantSessionSource,
  type AssistantSettings,
  type AssistantSettingsPatch,
  type AssistantTerminalRecord,
} from '../protocol/assistant.ts'
import { ASSISTANT_APPROVED_SESSIONS_MAX } from '../protocol/assistant-send.ts'
import {
  appendAssistantActivityEvent,
  normalizeAssistantActivityEvents,
  type AssistantActivityEvent,
  type AssistantActivityEventInput,
} from '../protocol/assistant-activity.ts'
import { defaultAgentWorkspace, pluginStateDir } from './state-paths.ts'

/** Persisted hidden ACP session binding for the personal assistant. */
export interface StoredAssistantBinding {
  /** Host-minted id of the hidden ACP session (stable across agent restarts). */
  sessionId: string
  /** Agent-side ACP session id passed to `session/load`. */
  acpSessionId: string
  agentId: string
  model: string | null
  effort: string | null
  /** Dedicated assistant workspace directory under `defaultAgentWorkspace()`. */
  cwd: string
  /** Fingerprint of the effective route/config this session was created under. */
  fingerprint: string
  updatedAt: number
}

/** In-memory view of `assistant-state.json`. */
export interface StoredAssistantState {
  settings: AssistantSettings
  terminals: Record<string, AssistantTerminalRecord>
  dismissals: Record<string, AssistantDismissCursor>
  /** Session ids permanently approved for `assistant_send_to_session` (`sessionId -> approvedAt`). */
  approvedSessions: Record<string, number>
  /** Bounded assistant activity timeline (newest first). */
  activityEvents: AssistantActivityEvent[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isFiniteNonNeg(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function writeJsonAtomic(filePath: string, payload: unknown): { ok: true } | AssistantPersistError {
  const temp = `${filePath}.${String(process.pid)}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(temp, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 })
    renameSync(temp, filePath)
    return { ok: true }
  } catch (err) {
    try { rmSync(temp, { force: true }) } catch { /* best effort */ }
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: 'persist_failed', message }
  }
}

function parseBinding(raw: unknown): StoredAssistantBinding | undefined {
  if (!isRecord(raw)) return undefined
  const { sessionId, acpSessionId, agentId, model, effort, cwd, fingerprint, updatedAt } = raw
  if (!nonEmptyString(sessionId) || !nonEmptyString(acpSessionId)) return undefined
  if (!nonEmptyString(agentId) || !nonEmptyString(cwd) || !nonEmptyString(fingerprint)) return undefined
  if (model !== null && !nonEmptyString(model)) return undefined
  if (effort !== null && !nonEmptyString(effort)) return undefined
  if (!isFiniteNonNeg(updatedAt)) return undefined
  return { sessionId, acpSessionId, agentId, model, effort, cwd, fingerprint, updatedAt }
}

function isSource(value: unknown): value is AssistantSessionSource {
  return value === 'acp' || value === 'native'
}

function isTerminalStatus(value: unknown): value is AssistantTerminalRecord['status'] {
  return value === 'finished' || value === 'failed' || value === 'aborted'
}

function pruneMapByTime<T>(
  map: Record<string, T>,
  max: number,
  timestampOf: (value: T) => number,
): Record<string, T> {
  const entries = Object.entries(map)
  if (entries.length <= max) return map
  entries.sort((a, b) => timestampOf(b[1]) - timestampOf(a[1]))
  const kept: Record<string, T> = {}
  for (let i = 0; i < max; i++) {
    const entry = entries[i]
    if (entry !== undefined) kept[entry[0]] = entry[1]
  }
  return kept
}

function pruneDismissals(
  dismissals: Record<string, AssistantDismissCursor>,
  survivingTerminals: Record<string, AssistantTerminalRecord>,
  max: number,
): Record<string, AssistantDismissCursor> {
  const entries = Object.entries(dismissals)
  if (entries.length <= max) return dismissals
  // Evict orphaned cursors before cursors protecting surviving terminal records
  // so dismissing unrelated sessions cannot resurrect old read items as unread.
  entries.sort((a, b) => {
    const aLive = Object.prototype.hasOwnProperty.call(survivingTerminals, a[0]) ? 1 : 0
    const bLive = Object.prototype.hasOwnProperty.call(survivingTerminals, b[0]) ? 1 : 0
    if (bLive !== aLive) return bLive - aLive
    return b[1].cursorAt - a[1].cursorAt
  })
  const kept: Record<string, AssistantDismissCursor> = {}
  for (let i = 0; i < max; i++) {
    const entry = entries[i]
    if (entry !== undefined) kept[entry[0]] = entry[1]
  }
  return kept
}

function errnoCode(err: unknown): string | undefined {
  return err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
    ? err.code
    : undefined
}

type StateReadResult =
  | { kind: 'missing'; state: StoredAssistantState }
  | { kind: 'ok'; state: StoredAssistantState }
  | { kind: 'unwritable'; reason: string; state: StoredAssistantState }

function emptyAssistantState(): StoredAssistantState {
  return { settings: { ...DEFAULT_ASSISTANT_SETTINGS }, terminals: {}, dismissals: {}, approvedSessions: {}, activityEvents: [] }
}

function parseApprovedSessions(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRecord(raw)) return out
  for (const [sessionId, value] of Object.entries(raw)) {
    if (!nonEmptyString(sessionId) || !isFiniteNonNeg(value)) continue
    out[sessionId] = value
  }
  return pruneMapByTime(out, ASSISTANT_APPROVED_SESSIONS_MAX, ts => ts)
}

function parseTerminals(raw: unknown): Record<string, AssistantTerminalRecord> {
  const out: Record<string, AssistantTerminalRecord> = {}
  if (!isRecord(raw)) return out
  for (const [sessionId, value] of Object.entries(raw)) {
    if (!nonEmptyString(sessionId) || !isRecord(value)) continue
    if (!isSource(value.source) || !isTerminalStatus(value.status) || !isFiniteNonNeg(value.updatedAt)) continue
    const summary = typeof value.summary === 'string' ? truncateAssistantDetail(value.summary) : undefined
    out[sessionId] = {
      sessionId,
      source: value.source,
      status: value.status,
      updatedAt: value.updatedAt,
      ...(summary === undefined ? {} : { summary }),
    }
  }
  return pruneMapByTime(out, ASSISTANT_TERMINALS_MAX, item => item.updatedAt)
}

function parseDismissals(
  raw: unknown,
  survivingTerminals: Record<string, AssistantTerminalRecord>,
): Record<string, AssistantDismissCursor> {
  const out: Record<string, AssistantDismissCursor> = {}
  if (!isRecord(raw)) return out
  for (const [sessionId, value] of Object.entries(raw)) {
    if (!nonEmptyString(sessionId) || !isRecord(value)) continue
    if (!isFiniteNonNeg(value.cursorAt)) continue
    out[sessionId] = { sessionId, cursorAt: value.cursorAt }
  }
  return pruneDismissals(out, survivingTerminals, ASSISTANT_DISMISSALS_MAX)
}

/** Dedicated working directory for the assistant's own hidden ACP session. */
export function assistantWorkspaceDir(home: string = homedir()): string {
  return join(defaultAgentWorkspace(home), ASSISTANT_WORKSPACE_NAME)
}

/** Plugin-managed fallback directory for non-project / general tasks dispatched by the assistant. */
export function assistantGeneralWorkspaceDir(home: string = homedir()): string {
  return join(defaultAgentWorkspace(home), ASSISTANT_GENERAL_WORKSPACE_NAME)
}

function canonicalDirForCompare(dir: string): string {
  const resolved = resolve(dir)
  let normalized = resolved
  try {
    normalized = realpathSync(resolved)
  } catch { /* compare lexical resolved path when directory does not exist yet */ }
  const trimmed = normalized.replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

/** Compare two directory paths across lexical/canonical spelling and Windows casing. */
export function isSameDirectoryPath(a: string, b: string): boolean {
  return canonicalDirForCompare(a) === canonicalDirForCompare(b)
}

/** Single-entry file store for `assistant-bindings.json`. */
export class AssistantBindingStore {
  private lastWarnedReason: string | undefined

  constructor(
    private readonly filePath: string = join(pluginStateDir(), ASSISTANT_BINDINGS_FILE),
    private readonly onWarning: (message: string) => void = message => { console.warn(message) },
  ) {}

  private warnOnce(reason: string): void {
    if (this.lastWarnedReason === reason) return
    this.lastWarnedReason = reason
    this.onWarning(`dsh-ntr assistant-bindings: ${reason} (${this.filePath})`)
  }

  get(): StoredAssistantBinding | undefined {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf-8')
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        this.lastWarnedReason = undefined
        return undefined
      }
      const message = err instanceof Error ? err.message : String(err)
      this.warnOnce(`unable to read bindings file: ${message}`)
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.warnOnce(`bindings file is corrupt: ${message}`)
      return undefined
    }
    if (!isRecord(parsed) || parsed.version !== ASSISTANT_BINDINGS_VERSION) {
      this.warnOnce('bindings file version is unsupported')
      return undefined
    }
    if (parsed.binding === null) {
      this.lastWarnedReason = undefined
      return undefined
    }
    const binding = parseBinding(parsed.binding)
    if (binding === undefined) {
      this.warnOnce('bindings file entry is invalid')
      return undefined
    }
    this.lastWarnedReason = undefined
    return binding
  }

  save(binding: StoredAssistantBinding): { ok: true } | AssistantPersistError {
    return writeJsonAtomic(this.filePath, { version: ASSISTANT_BINDINGS_VERSION, binding })
  }

  delete(): { ok: true } | AssistantPersistError {
    if (!existsSync(this.filePath)) return { ok: true }
    return writeJsonAtomic(this.filePath, { version: ASSISTANT_BINDINGS_VERSION, binding: null })
  }

  /**
   * Fail-closed ownership check for cleanup paths: missing file -> `'none'`,
   * unreadable/corrupt/missing-key file -> `'unverified'` so a damaged cache
   * never lets a delete sweep remove a session the assistant may still own.
   */
  inspectByAcpSessionId(agentId: string, acpSessionId: string): 'owned' | 'none' | 'unverified' {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf-8')
    } catch (err) {
      return errnoCode(err) === 'ENOENT' ? 'none' : 'unverified'
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      return 'unverified'
    }
    if (!isRecord(parsed) || parsed.version !== ASSISTANT_BINDINGS_VERSION) return 'unverified'
    if (parsed.binding === null) return 'none'
    if (!isRecord(parsed.binding)) return 'unverified'
    const entry = parseBinding(parsed.binding)
    if (entry !== undefined) {
      return entry.agentId === agentId && entry.acpSessionId === acpSessionId ? 'owned' : 'none'
    }
    if (parsed.binding.agentId === agentId && parsed.binding.acpSessionId === acpSessionId) {
      return 'owned'
    }
    return 'unverified'
  }
}

/** File-backed store for `assistant-state.json` (settings, terminal ledger, dismissals). */
export class AssistantStateStore {
  private lastWarnedReason: string | undefined

  constructor(
    private readonly filePath: string = join(pluginStateDir(), ASSISTANT_STATE_FILE),
    private readonly onWarning: (message: string) => void = message => { console.warn(message) },
  ) {}

  private warnOnce(reason: string): void {
    if (this.lastWarnedReason === reason) return
    this.lastWarnedReason = reason
    this.onWarning(`dsh-ntr assistant-state: ${reason}; persistence is paused until repaired (${this.filePath})`)
  }

  private readForUpdate(): StateReadResult {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf-8')
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        this.lastWarnedReason = undefined
        return { kind: 'missing', state: emptyAssistantState() }
      }
      const message = err instanceof Error ? err.message : String(err)
      const reason = `unable to read state file: ${message}`
      this.warnOnce(reason)
      return { kind: 'unwritable', reason, state: emptyAssistantState() }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const reason = `state file is corrupt: ${message}`
      this.warnOnce(reason)
      return { kind: 'unwritable', reason, state: emptyAssistantState() }
    }
    if (!isRecord(parsed) || parsed.version !== ASSISTANT_STATE_VERSION) {
      const reason = 'state file version is unsupported'
      this.warnOnce(reason)
      return { kind: 'unwritable', reason, state: emptyAssistantState() }
    }
    this.lastWarnedReason = undefined
    const terminals = parseTerminals(parsed.terminals)
    return {
      kind: 'ok',
      state: {
        settings: normalizeAssistantSettings(parsed.settings),
        terminals,
        dismissals: parseDismissals(parsed.dismissals, terminals),
        approvedSessions: parseApprovedSessions(parsed.approvedSessions),
        activityEvents: normalizeAssistantActivityEvents(parsed.activityEvents),
      },
    }
  }

  load(): StoredAssistantState {
    return this.readForUpdate().state
  }

  private write(state: StoredAssistantState): { ok: true } | AssistantPersistError {
    const terminals = pruneMapByTime(state.terminals, ASSISTANT_TERMINALS_MAX, item => item.updatedAt)
    const approvedSessions = pruneMapByTime(state.approvedSessions, ASSISTANT_APPROVED_SESSIONS_MAX, ts => ts)
    return writeJsonAtomic(this.filePath, {
      version: ASSISTANT_STATE_VERSION,
      settings: state.settings,
      terminals,
      dismissals: pruneDismissals(state.dismissals, terminals, ASSISTANT_DISMISSALS_MAX),
      ...(Object.keys(approvedSessions).length === 0 ? {} : { approvedSessions }),
      ...(state.activityEvents.length === 0 ? {} : { activityEvents: state.activityEvents }),
    })
  }

  getSettings(): AssistantSettings {
    return this.load().settings
  }

  updateSettings(patch: AssistantSettingsPatch): { ok: true; settings: AssistantSettings } | AssistantPersistError {
    const loaded = this.readForUpdate()
    if (loaded.kind === 'unwritable') return { ok: false, error: 'persist_failed', message: loaded.reason }
    const settings = applyAssistantSettingsPatch(loaded.state.settings, patch)
    const result = this.write({ ...loaded.state, settings })
    if (!result.ok) return result
    return { ok: true, settings }
  }

  recordTerminal(record: AssistantTerminalRecord): { ok: true } | AssistantPersistError {
    if (!nonEmptyString(record.sessionId) || !isFiniteNonNeg(record.updatedAt)) return { ok: true }
    if (!isSource(record.source) || !isTerminalStatus(record.status)) return { ok: true }
    const loaded = this.readForUpdate()
    if (loaded.kind === 'unwritable') return { ok: false, error: 'persist_failed', message: loaded.reason }
    const current = loaded.state
    const prev = current.terminals[record.sessionId]
    if (prev !== undefined && prev.updatedAt > record.updatedAt) return { ok: true }
    const summary = truncateAssistantDetail(record.summary)
    const nextRecord: AssistantTerminalRecord = {
      sessionId: record.sessionId,
      source: record.source,
      status: record.status,
      updatedAt: record.updatedAt,
      ...(summary === undefined ? {} : { summary }),
    }
    return this.write({
      ...current,
      terminals: { ...current.terminals, [record.sessionId]: nextRecord },
    })
  }

  dismiss(sessionId: string, cursorAt: number): { ok: true } | AssistantPersistError {
    if (!nonEmptyString(sessionId) || !isFiniteNonNeg(cursorAt)) return { ok: true }
    const loaded = this.readForUpdate()
    if (loaded.kind === 'unwritable') return { ok: false, error: 'persist_failed', message: loaded.reason }
    const current = loaded.state
    const prev = current.dismissals[sessionId]
    if (prev !== undefined && prev.cursorAt >= cursorAt) return { ok: true }
    return this.write({
      ...current,
      dismissals: { ...current.dismissals, [sessionId]: { sessionId, cursorAt } },
    })
  }

  dismissMany(entries: readonly AssistantDismissCursor[]): { ok: true } | AssistantPersistError {
    if (entries.length === 0) return { ok: true }
    const loaded = this.readForUpdate()
    if (loaded.kind === 'unwritable') return { ok: false, error: 'persist_failed', message: loaded.reason }
    const current = loaded.state
    let changed = false
    const dismissals = { ...current.dismissals }
    for (const entry of entries) {
      if (!nonEmptyString(entry.sessionId) || !isFiniteNonNeg(entry.cursorAt)) continue
      const prev = dismissals[entry.sessionId]
      if (prev === undefined || prev.cursorAt < entry.cursorAt) {
        dismissals[entry.sessionId] = { sessionId: entry.sessionId, cursorAt: entry.cursorAt }
        changed = true
      }
    }
    if (!changed) return { ok: true }
    return this.write({ ...current, dismissals })
  }

  isSessionSendApproved(sessionId: string): boolean {
    if (!nonEmptyString(sessionId)) return false
    return Object.prototype.hasOwnProperty.call(this.load().approvedSessions, sessionId)
  }

  approveSessionSend(sessionId: string, approvedAt: number = Date.now()): { ok: true } | AssistantPersistError {
    if (!nonEmptyString(sessionId) || !isFiniteNonNeg(approvedAt)) return { ok: true }
    const loaded = this.readForUpdate()
    if (loaded.kind === 'unwritable') return { ok: false, error: 'persist_failed', message: loaded.reason }
    const current = loaded.state
    return this.write({
      ...current,
      approvedSessions: { ...current.approvedSessions, [sessionId]: approvedAt },
    })
  }

  /** Best-effort bounded activity log append; returns the stored event or undefined when unwritable. */
  appendActivityEvent(input: AssistantActivityEventInput): AssistantActivityEvent | undefined {
    const loaded = this.readForUpdate()
    if (loaded.kind === 'unwritable') return undefined
    const current = loaded.state
    const id = input.id?.trim() || `evt-${String(input.at)}-${randomUUID().slice(0, 8)}`
    const next = appendAssistantActivityEvent(current.activityEvents, { ...input, id })
    const event = next.find(entry => entry.id === id)
    if (event === undefined) return undefined
    const existing = current.activityEvents.find(entry => entry.id === id)
    const unchanged = existing !== undefined && JSON.stringify(existing) === JSON.stringify(event)
    if (!unchanged) {
      const res = this.write({ ...current, activityEvents: next })
      if (!res.ok) return undefined
    }
    return { ...event }
  }

  /** Current bounded activity timeline (newest first, cloned). */
  listActivityEvents(): AssistantActivityEvent[] {
    return this.load().activityEvents.map(event => ({ ...event }))
  }
}
