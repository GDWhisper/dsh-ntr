/**
 * Host-side session aggregator for the hosted personal assistant.
 *
 * Unifies `dsh-ntr`-managed ACP sessions (including delegated children),
 * `PermissionLedger` / elicitation pending asks, and DSH native host sessions
 * into a single sorted snapshot plus compact badge summary.
 *
 * All host dependencies arrive through narrow structural interfaces so every
 * optional service (`sessionQuery`, `workspaceRegistry`, `agents`) may be
 * absent without blocking plugin startup, and unit tests stay purely
 * in-process. Never intercepts `approval/request` — native approvals are
 * observed passively via `approval/asked` and `approval/decided` events only.
 */
import {
  compareAssistantItems,
  computeAssistantBadge,
  truncateAssistantDetail,
  type AssistantBindingView,
  type AssistantSessionItem,
  type AssistantSessionStatus,
  type AssistantSnapshot,
  type AssistantTaskView,
} from '../protocol/assistant.ts'
import type { AssistantStateStore } from './assistant-store.ts'

const TITLE_CACHE_MAX = 512
const TITLE_CACHE_TTL_MS = 60_000
const TITLE_SNAPSHOT_BATCH_SIZE = 50
const WIN32_HEAD = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/

/** Minimal ACP session fact needed by the aggregator. */
export interface AggregatedAcpSessionInput {
  sessionId: string
  /** DSH chat session id when attached to a conversation. */
  dshSessionId?: string
  hidden?: true
  delegatedChild?: boolean
  /** Parent DSH session id for delegated child sessions. */
  parentSessionId?: string
  cwd?: string
  title?: string
  running: boolean
  closed: boolean
  released?: boolean
  updatedAt?: number
  errorDetail?: string
}

/** Pending ACP ask (permission or elicitation) belonging to one session. */
export interface AggregatedAcpAskInput {
  requestId: string
  /** Prefer DSH chat session id when present; otherwise the ACP session id. */
  dshSessionId?: string
  sessionId?: string
  label?: string
}

/** Narrow structural view of a native host `SessionHeader`. */
export interface NativeSessionHeaderLike {
  id: string
  createdAt?: number
  cwd?: string
  parentSession?: string
  origin?: string
}

/** Narrow structural view of a native `SessionRecord` from `ctx.sessionQuery.listSessions()`. */
export interface NativeSessionRecordLike {
  header: NativeSessionHeaderLike
  live?: boolean
  persisted?: boolean
}

/** Narrow structural view of a `Workspace` from `ctx.workspaceRegistry.list()`. */
export interface NativeWorkspaceLike {
  id: string
  /** Legacy main directory, removed from the entity on DSH 0.4.0. */
  path?: string
  /** Default environment whose main directory replaces `path` on DSH 0.4.0. */
  defaultEnvironmentId?: string
  title: string
  sessionIds?: readonly string[]
}

/** Narrow structural view of `ctx.sessionQuery`. */
export interface NativeSessionQueryLike {
  listSessions?: () => Promise<readonly NativeSessionRecordLike[]>
  readTitleSnapshots?: (sessionIds: readonly string[]) => Promise<readonly unknown[]>
}

/** Narrow structural view of `ctx.workspaceRegistry`. */
export interface NativeWorkspaceRegistryLike {
  list?: () => readonly NativeWorkspaceLike[]
  create?: (path: string, title?: string) => Promise<NativeWorkspaceLike>
  archivedSessionIds?: readonly string[]
  environments?: {
    mainDirectory?(id: string): string | undefined
  }
}

export interface AssistantAggregatorDeps {
  stateStore: AssistantStateStore
  /** Current public state of the assistant's own hidden session binding. */
  getBindingView: () => AssistantBindingView
  /** Internal host/ACP session id owned by the assistant itself (excluded from list). */
  getAssistantSessionId?: () => string | undefined
  /** Whether a session id is hidden by any plugin subsystem (advisor / ntrLlm / assistant). */
  isSessionHidden?: (sessionId: string) => boolean
  /** Current ACP session snapshots managed by `dsh-ntr`. */
  listAcpSessions: () => readonly AggregatedAcpSessionInput[]
  /** Active ACP permission + elicitation requests. */
  listAcpPendingAsks?: () => readonly AggregatedAcpAskInput[]
  /** Project tasks dispatched by the assistant itself (scopes badge counts to the assistant's own task runs). */
  getAssistantTasks?: () => readonly Pick<AssistantTaskView, 'sessionId' | 'status' | 'finishedAt' | 'updatedAt'>[]
  /** Live native sessions from `ctx.sessions.list()`. */
  listLiveNativeSessions?: () => readonly { id: string; header: NativeSessionHeaderLike }[]
  /** Optional `ctx.sessionQuery` for persisted native sessions and titles. */
  getSessionQuery?: () => NativeSessionQueryLike | undefined
  /** Optional `ctx.workspaceRegistry` for workspace mapping and archive filtering. */
  getWorkspaceRegistry?: () => NativeWorkspaceRegistryLike | undefined
  /** Clock hook for deterministic tests. */
  now?: () => number
}

interface TitleCacheEntry {
  title: string | undefined
  cachedAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function extractTitleFromSnapshotResult(result: unknown): { sessionId: string; title: string } | undefined {
  if (!isRecord(result) || result.status !== 'fulfilled' || !isRecord(result.value)) return undefined
  const value = result.value
  const session = isRecord(value.session) ? value.session : undefined
  const sessionId =
    typeof result.sessionId === 'string' && result.sessionId !== ''
      ? result.sessionId
      : session !== undefined && typeof session.id === 'string' && session.id !== ''
        ? session.id
        : undefined
  const titleObj = isRecord(value.title) ? value.title : undefined
  const rawTitle = titleObj !== undefined && typeof titleObj.title === 'string' ? titleObj.title.trim() : ''
  if (sessionId === undefined || rawTitle === '') return undefined
  return { sessionId, title: rawTitle }
}

/**
 * Main directory of one host workspace: `environments.mainDirectory` of its default
 * environment on 0.4.0+, legacy `ws.path` on older hosts. Never throws per entry.
 */
export function workspaceMainDirectory(
  registry: NativeWorkspaceRegistryLike | undefined,
  ws: NativeWorkspaceLike,
): string | undefined {
  if (ws === null || typeof ws !== 'object') return undefined
  try {
    const environments = registry?.environments
    const envId = ws.defaultEnvironmentId
    if (environments !== null && typeof environments === 'object' && typeof environments.mainDirectory === 'function'
      && typeof envId === 'string' && envId !== '') {
      const path = environments.mainDirectory(envId)
      if (typeof path === 'string' && path !== '') return path
    }
  } catch { /* unknown environment: fall back to legacy path */ }
  try {
    return typeof ws.path === 'string' && ws.path !== '' ? ws.path : undefined
  } catch {
    return undefined
  }
}

/**
 * Match `AGENTS/paths.md` style rules: judge by path head only; fold separators
 * and ASCII case only for win32 drive/UNC paths while keeping POSIX byte-exact
 * and preserving the `'/'` root form.
 */
function normalizePathKey(p: unknown): string | undefined {
  if (typeof p !== 'string' || p === '') return undefined
  if (WIN32_HEAD.test(p)) {
    const folded = p.replace(/\\/g, '/').toLowerCase()
    const trimmed = folded.replace(/\/+$/, '')
    return trimmed === '' ? '/' : trimmed
  }
  if (p === '/') return '/'
  const trimmed = p.replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

function mapTurnEndStatus(reasonKind: string | undefined): 'finished' | 'failed' | 'aborted' {
  if (reasonKind === 'error' || reasonKind === 'blocked') return 'failed'
  if (reasonKind === 'aborted' || reasonKind === 'interrupted') return 'aborted'
  return 'finished'
}

/**
 * In-memory live tracker + snapshot builder backed by `AssistantStateStore`
 * for durable terminal outcomes and dismissal cursors.
 */
export class AssistantAggregator {
  private readonly nativeRunning = new Set<string>()
  private readonly nativeUpdatedAt = new Map<string, number>()
  private readonly nativePendingApprovals = new Map<string, Map<string, string>>()
  private readonly titleCache = new Map<string, TitleCacheEntry>()
  private readonly now: () => number

  constructor(private readonly deps: AssistantAggregatorDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  /** Record a live native `agent/status` transition. */
  noteNativeAgentStatus(sessionId: string, status: 'idle' | 'running'): void {
    if (this.shouldSkipSession(sessionId)) return
    const ts = this.now()
    if (status === 'running') this.nativeRunning.add(sessionId)
    else this.nativeRunning.delete(sessionId)
    this.nativeUpdatedAt.set(sessionId, ts)
  }

  /** Record a native `turn/start` session event. */
  noteNativeTurnStart(sessionId: string): void {
    if (this.shouldSkipSession(sessionId)) return
    this.nativeRunning.add(sessionId)
    this.nativeUpdatedAt.set(sessionId, this.now())
  }

  /** Record a native `turn/end` session event and persist its terminal outcome. */
  noteNativeTurnEnd(sessionId: string, reasonKind?: string, summary?: string): void {
    const ts = this.now()
    this.nativeRunning.delete(sessionId)
    this.nativePendingApprovals.delete(sessionId)
    this.nativeUpdatedAt.set(sessionId, ts)
    if (this.shouldSkipSession(sessionId)) return
    this.deps.stateStore.recordTerminal({
      sessionId,
      source: 'native',
      status: mapTurnEndStatus(reasonKind),
      updatedAt: ts,
      ...(summary === undefined ? {} : { summary }),
    })
  }

  /** Record a passive native `approval/asked` event (never intercepts the waterfall). */
  noteNativeApprovalAsked(sessionId: string, approvalId: string, toolName?: string): void {
    if (this.shouldSkipSession(sessionId)) return
    let pending = this.nativePendingApprovals.get(sessionId)
    if (pending === undefined) {
      pending = new Map()
      this.nativePendingApprovals.set(sessionId, pending)
    }
    pending.set(approvalId, toolName?.trim() || 'approval')
    this.nativeUpdatedAt.set(sessionId, this.now())
  }

  /** Record a passive native `approval/decided` event to clear its paired ask. */
  noteNativeApprovalDecided(sessionId: string, approvalId: string): void {
    const pending = this.nativePendingApprovals.get(sessionId)
    if (pending === undefined) return
    pending.delete(approvalId)
    if (pending.size === 0) this.nativePendingApprovals.delete(sessionId)
    this.nativeUpdatedAt.set(sessionId, this.now())
  }

  /** Record a native `session/title` update into the bounded title cache. */
  noteNativeTitle(sessionId: string, title: string): void {
    if (this.shouldSkipSession(sessionId)) return
    const trimmed = title.trim()
    if (trimmed === '') return
    this.setCachedTitle(sessionId, trimmed)
  }

  /** Drop ephemeral live state when a native session is disposed. */
  noteNativeDisposed(sessionId: string): void {
    this.nativeRunning.delete(sessionId)
    this.nativePendingApprovals.delete(sessionId)
    this.nativeUpdatedAt.delete(sessionId)
  }

  /** Record an ACP `turn/end` terminal outcome for durable unread/history display. */
  noteAcpTurnEnd(sessionId: string, status: 'finished' | 'failed' | 'aborted', summary?: string): void {
    if (this.shouldSkipSession(sessionId)) return
    this.deps.stateStore.recordTerminal({
      sessionId,
      source: 'acp',
      status,
      updatedAt: this.now(),
      ...(summary === undefined ? {} : { summary }),
    })
  }

  private setCachedTitle(sessionId: string, title: string | undefined): void {
    this.titleCache.delete(sessionId)
    this.titleCache.set(sessionId, { title, cachedAt: this.now() })
    if (this.titleCache.size > TITLE_CACHE_MAX) {
      const oldest = this.titleCache.keys().next().value
      if (oldest !== undefined) this.titleCache.delete(oldest)
    }
  }

  private shouldSkipSession(sessionId: string, hidden?: true): boolean {
    if (hidden === true) return true
    const selfId = this.deps.getAssistantSessionId?.()
    if (selfId !== undefined && sessionId === selfId) return true
    try {
      return this.deps.isSessionHidden?.(sessionId) === true
    } catch {
      return false
    }
  }

  private buildWorkspaceLookup(): {
    bySession: Map<string, NativeWorkspaceLike>
    byPath: Map<string, NativeWorkspaceLike>
    archived: Set<string>
  } {
    const bySession = new Map<string, NativeWorkspaceLike>()
    const byPath = new Map<string, NativeWorkspaceLike>()
    const archived = new Set<string>()
    try {
      const registry = this.deps.getWorkspaceRegistry?.()
      if (registry === undefined) return { bySession, byPath, archived }
      for (const id of registry.archivedSessionIds ?? []) archived.add(id)
      for (const ws of registry.list?.() ?? []) {
        try {
          for (const sid of ws?.sessionIds ?? []) {
            if (typeof sid === 'string' && sid !== '') bySession.set(sid, ws)
          }
          const key = normalizePathKey(workspaceMainDirectory(registry, ws))
          if (key !== undefined) byPath.set(key, ws)
        } catch { /* one broken workspace entry must not clear the whole lookup */ }
      }
    } catch { /* optional host service failure must not break snapshot */ }
    return { bySession, byPath, archived }
  }

  private resolveWorkspace(
    sessionId: string,
    cwd: string | undefined,
    lookup: { bySession: Map<string, NativeWorkspaceLike>; byPath: Map<string, NativeWorkspaceLike> },
  ): NativeWorkspaceLike | undefined {
    const direct = lookup.bySession.get(sessionId)
    if (direct !== undefined) return direct
    if (cwd === undefined) return undefined
    const key = normalizePathKey(cwd)
    return key === undefined ? undefined : lookup.byPath.get(key)
  }

  private isTitleFresh(sessionId: string, nowMs: number): boolean {
    const cached = this.titleCache.get(sessionId)
    return cached !== undefined && nowMs - cached.cachedAt < TITLE_CACHE_TTL_MS
  }

  private async loadMissingTitles(sessionIds: readonly string[]): Promise<void> {
    const query = this.deps.getSessionQuery?.()
    if (query?.readTitleSnapshots === undefined) return
    const nowMs = this.now()
    const missing = sessionIds.filter(id => !this.isTitleFresh(id, nowMs)).slice(0, TITLE_CACHE_MAX)
    if (missing.length === 0) return
    // Query cold-session titles in bounded serial batches so large histories
    // never spike host I/O or concurrency during one snapshot refresh.
    for (let offset = 0; offset < missing.length; offset += TITLE_SNAPSHOT_BATCH_SIZE) {
      const batch = missing.slice(offset, offset + TITLE_SNAPSHOT_BATCH_SIZE)
      const resolvedIds = new Set<string>()
      try {
        const results = await query.readTitleSnapshots(batch)
        for (const result of results) {
          const parsed = extractTitleFromSnapshotResult(result)
          if (parsed !== undefined) {
            resolvedIds.add(parsed.sessionId)
            this.setCachedTitle(parsed.sessionId, parsed.title)
          }
        }
      } catch { /* titles are best-effort; isolate failed batches */ }
      // Negatively cache untitled/missing/failed entries within the same TTL so
      // they are not re-read on every snapshot.
      for (const id of batch) {
        if (!resolvedIds.has(id)) this.setCachedTitle(id, undefined)
      }
    }
  }

  /** Build a sorted unified snapshot across ACP and native host sessions. */
  async buildSnapshot(): Promise<AssistantSnapshot> {
    // Perform all async host reads first so the final merge sees one coherent
    // post-await snapshot of store state, live maps, and pending asks.
    const nativeById = new Map<string, NativeSessionHeaderLike>()
    try {
      const records = await this.deps.getSessionQuery?.()?.listSessions?.()
      for (const rec of records ?? []) {
        nativeById.set(rec.header.id, rec.header)
      }
    } catch { /* optional */ }
    try {
      for (const live of this.deps.listLiveNativeSessions?.() ?? []) {
        nativeById.set(live.id, live.header)
      }
    } catch { /* optional */ }

    const acpSnapshot = this.deps.listAcpSessions()
    const preOwnedDshIds = new Set<string>()
    const acpTitleIds: string[] = []
    for (const acp of acpSnapshot) {
      if (acp.dshSessionId !== undefined && acp.dshSessionId !== '') {
        preOwnedDshIds.add(acp.dshSessionId)
        if (!acp.title?.trim() && !this.shouldSkipSession(acp.dshSessionId, acp.hidden)) {
          acpTitleIds.push(acp.dshSessionId)
        }
      }
    }
    const preloadNativeIds = [
      ...[...nativeById.keys()].filter(id => !preOwnedDshIds.has(id) && !this.shouldSkipSession(id)),
      ...acpTitleIds,
    ]
    await this.loadMissingTitles(preloadNativeIds)

    const generatedAt = this.now()
    const state = this.deps.stateStore.load()
    const wsLookup = this.buildWorkspaceLookup()
    const items: AssistantSessionItem[] = []
    const acpOwnedDshIds = new Set<string>()
    const latestTaskBySession = new Map<string, Pick<AssistantTaskView, 'sessionId' | 'status' | 'finishedAt' | 'updatedAt'>>()
    for (const task of this.deps.getAssistantTasks?.() ?? []) {
      const prev = latestTaskBySession.get(task.sessionId)
      if (prev === undefined || task.updatedAt >= prev.updatedAt) {
        latestTaskBySession.set(task.sessionId, task)
      }
    }
    const trackedSessionIds = new Set<string>()
    const trackedTaskRun = (
      sessionId: string,
      running: boolean,
      terminal: { updatedAt: number } | undefined,
      hasPendingAsk: boolean,
    ): boolean => {
      const task = latestTaskBySession.get(sessionId)
      if (task === undefined) return false
      if (task.status === 'running') return true
      // A settled task no longer owns a pending ask: that ask belongs to a later
      // manual turn (which must stay out of the assistant's notification scope).
      if (hasPendingAsk) return false
      return !running && terminal !== undefined && terminal.updatedAt <= (task.finishedAt ?? task.updatedAt)
    }

    const asksBySession = new Map<string, AggregatedAcpAskInput[]>()
    for (const ask of this.deps.listAcpPendingAsks?.() ?? []) {
      const key = ask.dshSessionId !== undefined && ask.dshSessionId !== '' ? ask.dshSessionId : ask.sessionId
      if (key === undefined || key === '') continue
      const list = asksBySession.get(key) ?? []
      list.push(ask)
      asksBySession.set(key, list)
    }

    for (const acp of this.deps.listAcpSessions()) {
      const dshId = acp.dshSessionId !== undefined && acp.dshSessionId !== '' ? acp.dshSessionId : undefined
      // Mark ownership before skipping hidden/self sessions so they never leak out as 'native'.
      if (dshId !== undefined) acpOwnedDshIds.add(dshId)
      const publicId = dshId ?? acp.sessionId
      if (this.shouldSkipSession(publicId, acp.hidden) || this.shouldSkipSession(acp.sessionId, acp.hidden)) {
        continue
      }

      const askSeen = new Set<string>()
      const asks: AggregatedAcpAskInput[] = []
      for (const candidate of [publicId, acp.sessionId]) {
        for (const ask of asksBySession.get(candidate) ?? []) {
          if (askSeen.has(ask.requestId)) continue
          askSeen.add(ask.requestId)
          asks.push(ask)
        }
      }

      const tPublic = state.terminals[publicId]
      const tInternal = state.terminals[acp.sessionId]
      const terminal =
        tPublic === undefined
          ? tInternal
          : tInternal === undefined
            ? tPublic
            : tInternal.updatedAt > tPublic.updatedAt
              ? tInternal
              : tPublic

      const updatedAt = Math.max(acp.updatedAt ?? 0, terminal?.updatedAt ?? 0)
      const dismissedAt = Math.max(state.dismissals[publicId]?.cursorAt ?? 0, state.dismissals[acp.sessionId]?.cursorAt ?? 0)
      let status: AssistantSessionStatus = 'idle'
      let statusDetail: string | undefined
      if (asks.length > 0) {
        status = 'attention'
        statusDetail = truncateAssistantDetail(asks[0]?.label)
      } else if (acp.running) {
        status = 'running'
      } else if (terminal !== undefined) {
        status = terminal.status
        statusDetail = truncateAssistantDetail(terminal.summary ?? acp.errorDetail)
      } else if (acp.released === true) {
        status = 'idle'
      }
      const ws = this.resolveWorkspace(publicId, acp.cwd, wsLookup)
      const archived = wsLookup.archived.has(publicId) || (acp.closed && asks.length === 0 && !acp.running && terminal === undefined)
      const unread = !archived && (status === 'attention' || (terminal !== undefined && terminal.updatedAt > dismissedAt && !acp.running))
      if (trackedTaskRun(publicId, acp.running, terminal, asks.length > 0)) trackedSessionIds.add(publicId)
      items.push({
        sessionId: publicId,
        source: 'acp',
        kind: acp.delegatedChild === true ? 'delegated-child' : 'chat',
        title: acp.title?.trim() || this.titleCache.get(publicId)?.title || publicId,
        ...(ws === undefined ? {} : { workspaceId: ws.id, workspaceTitle: ws.title }),
        ...(acp.cwd === undefined ? {} : { cwd: acp.cwd }),
        ...(acp.parentSessionId === undefined ? {} : { parentSessionId: acp.parentSessionId }),
        status,
        ...(statusDetail === undefined ? {} : { statusDetail }),
        updatedAt,
        unread,
        ...(trackedSessionIds.has(publicId) ? { assistantTracked: true } : {}),
        canDecideInline: asks.length > 0,
        ...(asks.length === 0 ? {} : { pendingRequestIds: asks.map(a => a.requestId) }),
        openable: dshId !== undefined,
        archived,
      })
    }

    const nativeIds = [...nativeById.keys()].filter(id => !acpOwnedDshIds.has(id) && !this.shouldSkipSession(id))
    for (const id of nativeIds) {
      const header = nativeById.get(id)
      if (header === undefined) continue
      const pending = this.nativePendingApprovals.get(id)
      const pendingCount = pending?.size ?? 0
      const running = this.nativeRunning.has(id)
      const terminal = state.terminals[id]
      const updatedAt = Math.max(this.nativeUpdatedAt.get(id) ?? 0, terminal?.updatedAt ?? 0, header.createdAt ?? 0)
      const dismissedAt = state.dismissals[id]?.cursorAt ?? 0
      let status: AssistantSessionStatus = 'idle'
      let statusDetail: string | undefined
      if (pendingCount > 0) {
        status = 'attention'
        statusDetail = truncateAssistantDetail(pending?.values().next().value)
      } else if (running) {
        status = 'running'
      } else if (terminal !== undefined) {
        status = terminal.status
        statusDetail = truncateAssistantDetail(terminal.summary)
      }
      const ws = this.resolveWorkspace(id, header.cwd, wsLookup)
      const archived = wsLookup.archived.has(id)
      const unread = !archived && (status === 'attention' || (terminal !== undefined && terminal.updatedAt > dismissedAt && !running))
      if (trackedTaskRun(id, running, terminal, pendingCount > 0)) trackedSessionIds.add(id)
      items.push({
        sessionId: id,
        source: 'native',
        kind: 'native',
        title: this.titleCache.get(id)?.title || id,
        ...(ws === undefined ? {} : { workspaceId: ws.id, workspaceTitle: ws.title }),
        ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
        ...(header.parentSession !== undefined && header.origin === 'subagent'
          ? { parentSessionId: header.parentSession }
          : {}),
        status,
        ...(statusDetail === undefined ? {} : { statusDetail }),
        updatedAt,
        unread,
        ...(trackedSessionIds.has(id) ? { assistantTracked: true } : {}),
        // Native approvals follow host flow; assistant shows read-only status only.
        canDecideInline: false,
        openable: true,
        archived,
      })
    }

    items.sort(compareAssistantItems)
    return {
      settings: state.settings,
      binding: this.deps.getBindingView(),
      items,
      badge: computeAssistantBadge(items),
      generatedAt,
    }
  }
}
