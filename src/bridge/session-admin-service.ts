/**
 * Native session management (`session/list` / `session/delete`) host service.
 *
 * ACP agents keep their own session history; this service lets the settings
 * page list and delete those native sessions through the probe scope. It never
 * creates or loads an ACP session and never touches the chat transcript — the
 * ONLY side effects are the agent's own list/delete calls and, after a
 * confirmed delete, the cleanup of orphaned local records.
 *
 * Every capability arrives as a closure on {@link SessionAdminHost}, so this
 * module never imports `manager.ts` or the bridge registry. The per-agent
 * mutex is a small promise chain owned here: `AsyncQueue` is a streaming
 * iterator queue, not a lock.
 */

import { realpathSync } from 'node:fs'
import { AcpError, nativeSessionCanDelete, nativeSessionCanList, nativeSessionDeleteSource, nativeSessionListSource, resolveSessionAdminCwd } from '../impl.ts'
import { deleteAgySessionViaClean } from './agy-session-clean.ts'
import { deleteCodeBuddySessionOnDisk, listCodeBuddySessionsOnDisk } from './codebuddy-session-disk.ts'
import type { EventHub } from '../impl.ts'
import {
  SESSION_ADMIN_BATCH_DELETE_MAX,
  SESSION_ADMIN_CWDS_MAX,
  SESSION_ADMIN_ID_MAX,
  type AcpAgentDef,
  type AgentSessionArchiveDshResult,
  type AgentSessionCapsResult,
  type AgentSessionDeleteBatchFailure,
  type AgentSessionDeleteBatchResult,
  type AgentSessionDeleteResult,
  type AgentSessionListResult,
  type NativeSessionItemView,
  type NativeSessionListPage,
  type NativeSessionOwnerView,
  type NativeSessionRow,
} from '../protocol.ts'
import type { AgentBridge } from './agent-bridge.ts'
import { describeError } from './errors.ts'
import { collectLinkedDshSessions, createAgySessionSizeEstimator } from './session-admin-helpers.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'
import type { DshSessionExistence, DshSessionExistsProbe } from './types.ts'
import type { DshArchivedDeleteReport } from './dsh-archived-delete.ts'

// ---- DSH session existence probe (step 4) ----

/**
 * The host services an existence probe may consult. All optional: a host that
 * exposes none of them answers `unknown` (fail-closed) instead of guessing.
 */
export interface DshSessionExistenceServices {
  /** `ctx.sessions.get(id)`: the live in-memory session store. */
  liveSession?: (dshSessionId: string) => unknown
  /** `ctx.sessionQuery`: live + persisted corpus (its `listSessions` needs persistence). */
  sessionQuery?: { listSessions?: () => Promise<readonly unknown[]> }
  /** `ctx.sessionPersistence`: single-id `stat` fallback (read-only, no handle). */
  sessionPersistence?: { stat?: (dshSessionId: string) => unknown }
  /** `workspaceRegistry.archivedSessionIds`: host-archived ids (snapshotted once per probe). */
  archivedSessionIds?: () => Iterable<string> | undefined
}

/**
 * Build ONE request-level existence probe.
 *
 * `listSessions()` is called AT MOST ONCE per probe (even when it throws) and
 * its result is snapshotted into a Set — a page of parked rows must not scan
 * the whole corpus per row. The `sessionPersistence` presence guard is load-
 * bearing: without that service the host's corpus silently lists live
 * sessions only, so a miss would read as `absent` for a persisted
 * conversation. The `stat` fallback never opens a session handle.
 *
 * An existing conversation whose id appears in `archivedSessionIds` answers
 * `archived` instead of `present`. A missing/failing archive snapshot falls
 * back to `present` (fail-closed); a conversation confirmed `absent` stays
 * `absent` even if a stale id lingers in the archive set.
 */
export function createDshSessionExistsProbe(services: DshSessionExistenceServices): DshSessionExistsProbe {
  let corpus: Promise<Set<string>> | undefined
  let archived: Set<string> | undefined
  let archivedLoaded = false
  const classifyPresent = (dshSessionId: string): DshSessionExistence => {
    if (!archivedLoaded) {
      archivedLoaded = true
      if (services.archivedSessionIds !== undefined) {
        try {
          const raw = services.archivedSessionIds()
          if (raw !== undefined) archived = new Set(raw)
        } catch {
          archived = undefined
        }
      }
    }
    return archived?.has(dshSessionId) === true ? 'archived' : 'present'
  }
  return async (dshSessionId) => {
    if (services.liveSession !== undefined) {
      try {
        if (services.liveSession(dshSessionId) !== undefined) return classifyPresent(dshSessionId)
      } catch { /* fall through to the persisted sources */ }
    }
    const query = services.sessionQuery
    const listSessions = query?.listSessions
    const persistence = services.sessionPersistence
    if (typeof listSessions === 'function' && persistence !== undefined) {
      corpus ??= (async () => {
        const records = await listSessions.call(query)
        const ids = new Set<string>()
        for (const record of records) {
          const header = (record as { header?: { id?: unknown } } | null | undefined)?.header
          if (typeof header?.id === 'string' && header.id !== '') ids.add(header.id)
        }
        return ids
      })()
      try {
        return (await corpus).has(dshSessionId) ? classifyPresent(dshSessionId) : 'absent'
      } catch {
        return 'unknown'
      }
    }
    const stat = persistence?.stat
    if (typeof stat === 'function') {
      try {
        const snapshot = await stat.call(persistence, dshSessionId)
        return snapshot === undefined ? 'absent' : classifyPresent(dshSessionId)
      } catch {
        return 'unknown'
      }
    }
    return 'unknown'
  }
}

// ---- Ownership model (step 4 pure logic) ----

/** One local record referencing a native session, with its host-existence verdict. */
export interface NativeOwnerRef {
  kind: NativeSessionOwnerView['kind']
  state: NativeSessionOwnerView['state']
  dshSessionId?: string
  hostSession?: 'present' | 'archived' | 'absent' | 'unknown'
}

export type NativeDeleteBlock = 'session_in_use' | 'owner_present' | 'owner_archived' | 'owner_unverified'

export interface NativeOwnership {
  /** Representative local reference for the UI badge (most conservative one). */
  owner?: NativeSessionOwnerView
  deletable: boolean
  deleteBlockReason?: NativeDeleteBlock
  /** Why the delete is refused, for the error message the host composes. */
  detail?: 'live' | 'resident_advisor' | 'advisor_binding' | 'owner_present' | 'owner_archived' | 'owner_unverified'
  /** DSH conversations whose host record is confirmed gone (orphan cleanup set). */
  goneDshSessionIds: string[]
  /** DSH conversations confirmed archived (explicit unlink-and-delete set). */
  archivedDshSessionIds: string[]
}

const OWNER_KIND_ORDER: Record<NativeSessionOwnerView['kind'], number> = { advisor: 0, child: 1, chat: 2, ephemeral: 3 }
const HOST_SESSION_ORDER = { present: 0, unknown: 1, archived: 2, absent: 3 } as const

function ownerViewOf(ref: NativeOwnerRef): NativeSessionOwnerView {
  const hostSession = ref.state === 'parked' && (ref.kind === 'chat' || ref.kind === 'child') ? ref.hostSession : undefined
  return { kind: ref.kind, state: ref.state, ...(hostSession === undefined ? {} : { hostSession }) }
}

/**
 * Fold every local reference + the persisted advisor verdict into one delete
 * verdict, most-conservative-wins (see the plan's ownership matrix):
 * live / resident advisor / persisted advisor binding -> `session_in_use`;
 * a parked chat/child whose unarchived DSH conversation still exists -> `owner_present`;
 * any unknown existence or unreadable advisor cache -> `owner_unverified`;
 * parked chat/child refs whose DSH conversations are all archived -> `owner_archived`
 * (refused unless the caller opts in with `allowArchived: true`);
 * only all-parked-absent (or no references at all) is unconditionally deletable.
 */
export function describeNativeOwnership(
  refs: readonly NativeOwnerRef[],
  advisor: 'owned' | 'none' | 'unverified',
): NativeOwnership {
  const gone = new Set<string>()
  const archived = new Set<string>()
  for (const ref of refs) {
    if (ref.state !== 'parked' || ref.dshSessionId === undefined) continue
    if (ref.hostSession === 'absent') gone.add(ref.dshSessionId)
    else if (ref.hostSession === 'archived') archived.add(ref.dshSessionId)
  }
  const goneDshSessionIds = [...gone]
  const archivedDshSessionIds = [...archived]
  const ordered = [...refs].sort((a, b) => {
    const byState = (a.state === 'live' ? 0 : 1) - (b.state === 'live' ? 0 : 1)
    if (byState !== 0) return byState
    const byKind = OWNER_KIND_ORDER[a.kind] - OWNER_KIND_ORDER[b.kind]
    if (byKind !== 0) return byKind
    return HOST_SESSION_ORDER[a.hostSession ?? 'unknown'] - HOST_SESSION_ORDER[b.hostSession ?? 'unknown']
  })
  const owner = ordered.length === 0 ? undefined : ownerViewOf(ordered[0]!)
  const blocked = (deleteBlockReason: NativeDeleteBlock, detail: NonNullable<NativeOwnership['detail']>): NativeOwnership => ({
    ...(owner === undefined ? {} : { owner }),
    deletable: false,
    deleteBlockReason,
    detail,
    goneDshSessionIds,
    archivedDshSessionIds,
  })
  if (ordered.some(ref => ref.state === 'live')) return blocked('session_in_use', 'live')
  if (ordered.some(ref => ref.kind === 'advisor')) return blocked('session_in_use', 'resident_advisor')
  if (advisor === 'owned') return blocked('session_in_use', 'advisor_binding')
  if (ordered.some(ref => ref.hostSession === 'present')) return blocked('owner_present', 'owner_present')
  if (advisor === 'unverified' || ordered.some(ref => ref.hostSession === 'unknown')) {
    return blocked('owner_unverified', 'owner_unverified')
  }
  if (ordered.some(ref => ref.hostSession === 'archived')) return blocked('owner_archived', 'owner_archived')
  return { ...(owner === undefined ? {} : { owner }), deletable: true, goneDshSessionIds, archivedDshSessionIds }
}

/**
 * Candidate cwds for `agent/session-caps` and the default-cwd fallback:
 * the agent's own recent session cwds first (most recently active first),
 * then `def.cwd`, then `allowedCwdRoots`; deduped and bounded.
 */
export function collectSessionAdminCwds(
  agentId: string,
  def: AcpAgentDef | undefined,
  sessions: Iterable<LiveSession>,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (cwd: unknown): void => {
    if (typeof cwd !== 'string' || cwd === '' || out.length >= SESSION_ADMIN_CWDS_MAX) return
    if (seen.has(cwd)) return
    seen.add(cwd)
    out.push(cwd)
  }
  const recent = [...sessions]
    .filter(session => session.agentId === agentId && lifecycleOf(session) !== 'closed' && session.cwd !== '')
    .sort((a, b) => (b.releasedAt ?? b.lastAgentActivityAt) - (a.releasedAt ?? a.lastAgentActivityAt))
  for (const session of recent) push(session.cwd)
  if (def !== undefined) {
    push(def.cwd)
    for (const root of def.allowedCwdRoots ?? []) push(root)
  }
  return out
}

// ---- Service (step 5) ----

/**
 * The manager capabilities this service leans on. Every member is a callback
 * or getter so the service holds no reference to `BridgeManager` itself.
 */
export interface SessionAdminHost {
  defOf(agentId: string): AcpAgentDef | undefined
  isAgentDeleted(agentId: string): boolean
  liveBridgeCaps(agentId: string): { list: boolean; delete: boolean } | undefined
  cachedBridgeCaps(agentId: string): { list: boolean; delete: boolean } | undefined
  probeBridge(agentId: string): AgentBridge
  releaseProbe(agentId: string): void
  /** registry + every bridge's live/released records (deduped by sessionId). */
  localSessions(): Iterable<LiveSession>
  advisorOwnership(agentId: string, acpSessionId: string): 'owned' | 'none' | 'unverified'
  beginDshSessionExistenceCheck(): DshSessionExistsProbe
  /** Whether the host can also delete archived DSH conversations through persistence. */
  canDeleteArchivedDsh(): boolean
  /** Delete the archived DSH conversations plus their archive and workspace membership. */
  deleteArchivedDsh(dshSessionIds: readonly string[]): Promise<DshArchivedDeleteReport>
  /** Optional batch title resolver for linked DSH conversations (best-effort, never blocks). */
  lookupDshSessionTitles?: (dshSessionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>
  /** Whether the host can archive unarchived DSH conversations directly. */
  canArchiveDsh?: () => boolean
  /** Archive the given DSH conversations in the host workspace registry. */
  archiveDsh?: (dshSessionIds: readonly string[]) => Promise<{ archived: string[]; alreadyArchived: string[] }>
  knownCwds(agentId: string): string[]
  pruneOrphanRecords(agentId: string, acpSessionId: string, goneDshSessionIds: ReadonlySet<string>): number
  invalidateAdvisorBinding(agentId: string, acpSessionId: string): void
  hub: EventHub
}

/** Local fallback seams; defaults run on real disk / official agy CLI. */
export interface SessionAdminFallbacks {
  listCodeBuddyDisk(def: AcpAgentDef, cwd?: string): Promise<NativeSessionListPage>
  deleteCodeBuddyDisk(def: AcpAgentDef, sessionId: string): Promise<void>
  deleteAgyClean(def: AcpAgentDef, sessionId: string): Promise<void>
}

const DEFAULT_FALLBACKS: SessionAdminFallbacks = {
  listCodeBuddyDisk: (def, cwd) => listCodeBuddySessionsOnDisk(def, cwd),
  deleteCodeBuddyDisk: (def, sessionId) => deleteCodeBuddySessionOnDisk(def, sessionId),
  deleteAgyClean: (def, sessionId) => deleteAgySessionViaClean(def, sessionId),
}

async function cachedExistence(
  probe: DshSessionExistsProbe,
  cache: Map<string, DshSessionExistence>,
  dshSessionId: string,
): Promise<DshSessionExistence> {
  const cached = cache.get(dshSessionId)
  if (cached !== undefined) return cached
  let answer: DshSessionExistence
  try {
    answer = await probe(dshSessionId)
  } catch {
    answer = 'unknown'
  }
  cache.set(dshSessionId, answer)
  return answer
}

/** The live handshake's two bits from ONE bridge (null-ish marker = not declared). */
function bridgeCapsOf(bridge: AgentBridge): { list: boolean; delete: boolean } | undefined {
  const caps = bridge.initResult?.agentCapabilities?.sessionCapabilities
  return caps === undefined ? undefined : { list: caps.list != null, delete: caps.delete != null }
}

export class SessionAdminService {
  /** Per-agent promise-chain mutex (a lock, unlike the streaming `AsyncQueue`). */
  private readonly locks = new Map<string, Promise<void>>()

  constructor(private readonly host: SessionAdminHost, private readonly fallbacks: SessionAdminFallbacks = DEFAULT_FALLBACKS) {}

  /** Last-known or live capability bits: a live handshake outranks the cache. */
  private capabilityBits(agentId: string): { list: boolean; delete: boolean } | undefined {
    return this.host.liveBridgeCaps(agentId) ?? this.host.cachedBridgeCaps(agentId)
  }

  private requireAgent(agentId: string): AcpAgentDef {
    const def = this.host.defOf(agentId)
    if (def === undefined || this.host.isAgentDeleted(agentId)) {
      throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    }
    return def
  }

  /**
   * Capability pre-gate: when bits are already known and say "no", refuse
   * BEFORE any process is spawned. Unknown bits proceed to the probe, whose
   * fresh `initialize` is the authority (and reports `*_unsupported` itself).
   */
  private assertCapability(agentId: string, which: 'list' | 'delete'): void {
    const bits = this.capabilityBits(agentId)
    if (bits === undefined || bits[which] === true) return
    throw new AcpError(
      which === 'list' ? 'session_list_unsupported' : 'session_delete_unsupported',
      `acp: agent "${agentId}" does not advertise the session/${which} capability`,
    )
  }

  private async withAgentLock<T>(agentId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(agentId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const tail = previous.then(() => gate)
    this.locks.set(agentId, tail)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (this.locks.get(agentId) === tail) this.locks.delete(agentId)
    }
  }

  /** Local references grouped by agent-side session id (live, parked, deduped). */
  private collectRefs(agentId: string): Map<string, NativeOwnerRef[]> {
    const out = new Map<string, NativeOwnerRef[]>()
    const seen = new Set<string>()
    for (const session of this.host.localSessions()) {
      if (session.agentId !== agentId || seen.has(session.sessionId)) continue
      seen.add(session.sessionId)
      const lifecycle = lifecycleOf(session)
      if (lifecycle === 'closed') continue
      const kind: NativeSessionOwnerView['kind'] = session.hidden === true
        ? 'advisor'
        : session.delegatedChild === true
          ? 'child'
          : session.dshSessionId !== undefined ? 'chat' : 'ephemeral'
      const state: NativeSessionOwnerView['state'] = lifecycle === 'live' ? 'live' : 'parked'
      const ref: NativeOwnerRef = {
        kind,
        state,
        ...(session.dshSessionId === undefined ? {} : { dshSessionId: session.dshSessionId }),
        // A parked record with no DSH conversation to verify (advisor handled
        // above) must fail closed, whatever its kind: a delegated child or an
        // ephemeral record whose owner id never made it into the record would
        // otherwise read as deletable.
        ...(state === 'parked' && kind !== 'advisor' && session.dshSessionId === undefined ? { hostSession: 'unknown' as const } : {}),
      }
      const list = out.get(session.acpSessionId)
      if (list === undefined) out.set(session.acpSessionId, [ref])
      else list.push(ref)
    }
    return out
  }

  private async resolveRefs(
    refs: readonly NativeOwnerRef[],
    probe: DshSessionExistsProbe,
  ): Promise<NativeOwnerRef[]> {
    const cache = new Map<string, DshSessionExistence>()
    const out: NativeOwnerRef[] = []
    for (const ref of refs) {
      let hostSession = ref.hostSession
      if (ref.state === 'parked' && ref.kind !== 'advisor' && ref.dshSessionId !== undefined) {
        hostSession = await cachedExistence(probe, cache, ref.dshSessionId)
      }
      out.push({ ...ref, ...(hostSession === undefined ? {} : { hostSession }) })
    }
    return out
  }

  private ownershipError(sessionId: string, ownership: NativeOwnership): AcpError {
    if (ownership.detail === 'owner_unverified' || ownership.deleteBlockReason === 'owner_unverified') {
      return new AcpError(
        'session_owner_unverified',
        `acp: cannot confirm whether the DSH conversation referencing native session "${sessionId}" still exists; refusing to delete`,
      )
    }
    if (ownership.detail === 'owner_present') {
      return new AcpError(
        'session_in_use',
        `acp: native session "${sessionId}" is referenced by a released NTR conversation whose DSH conversation still exists; archive that DSH conversation first`,
      )
    }
    if (ownership.detail === 'owner_archived') {
      return new AcpError(
        'session_in_use',
        `acp: native session "${sessionId}" is referenced by an archived NTR conversation; confirm unlink and delete with allowArchived=true`,
      )
    }
    if (ownership.detail === 'advisor_binding') {
      return new AcpError('session_in_use', `acp: native session "${sessionId}" is still referenced by a persisted advisor or personal-assistant checkpoint`)
    }
    if (ownership.detail === 'resident_advisor') {
      return new AcpError('session_in_use', `acp: native session "${sessionId}" is still held by a resident advisor session`)
    }
    return new AcpError('session_in_use', `acp: native session "${sessionId}" is still in use by a live NTR conversation`)
  }

  private asWireError(
    error: unknown,
    code: 'session_list_failed' | 'session_delete_failed',
    label: string = code === 'session_list_failed' ? 'session/list' : 'session/delete',
  ): AcpError {
    if (error instanceof AcpError) return error
    // The SDK wraps an agent's thrown error as `-32603 Internal error` and
    // keeps the original sentence in `data.details`: surface it instead of
    // collapsing the failure into a generic line.
    const details = (error as { data?: { details?: unknown } }).data?.details
    const suffix = typeof details === 'string' && details !== '' ? ` — ${details}` : ''
    return new AcpError(code, `acp: ${label} failed: ${describeError(error)}${suffix}`)
  }

  /** Candidate cwds, through the same separator/realpath normalization as `defaultCwd`. */
  private normalizedCwds(agentId: string): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (const cwd of this.host.knownCwds(agentId)) {
      if (out.length >= SESSION_ADMIN_CWDS_MAX) break
      let normalized = cwd
      try {
        normalized = resolveSessionAdminCwd(cwd, p => realpathSync(p))
      } catch { /* keep the raw value: the agent owns the final judgement */ }
      if (seen.has(normalized)) continue
      seen.add(normalized)
      out.push(normalized)
    }
    return out
  }

  /** `agent/session-caps`: pure memory read (never spawns). */
  caps(agentId: string): AgentSessionCapsResult {
    const def = this.requireAgent(agentId)
    const bits = this.capabilityBits(agentId)
    let defaultCwd: string | undefined
    try {
      if (def.cwd !== undefined && def.cwd !== '') defaultCwd = resolveSessionAdminCwd(def.cwd, p => realpathSync(p))
    } catch { defaultCwd = undefined }
    const cwds = this.normalizedCwds(agentId)
    // The input's default must be one of the candidates too (the panel's
    // candidate select only hits when the exact normalized string is listed),
    // without ever exceeding the candidate cap: replace the last item at full
    // capacity.
    if (defaultCwd !== undefined && !cwds.includes(defaultCwd)) {
      if (cwds.length >= SESSION_ADMIN_CWDS_MAX) cwds[cwds.length - 1] = defaultCwd
      else cwds.push(defaultCwd)
    }
    return {
      agentId,
      known: bits !== undefined,
      canList: nativeSessionCanList(def, bits),
      canDelete: nativeSessionCanDelete(def, bits),
      canDeleteArchivedDsh: this.host.canDeleteArchivedDsh(),
      canArchiveDsh: this.host.canArchiveDsh?.() === true,
      supportsAllDirectories: true,
      listSource: nativeSessionListSource(def, bits),
      deleteSource: nativeSessionDeleteSource(def, bits),
      ...(defaultCwd === undefined ? {} : { defaultCwd }),
      cwds,
    }
  }

  /** Attach the shared ownership verdicts to listed native rows. */
  private async annotateItems(agentId: string, def: AcpAgentDef, rows: readonly NativeSessionRow[]): Promise<NativeSessionItemView[]> {
    const probe = this.host.beginDshSessionExistenceCheck()
    const refsBySession = this.collectRefs(agentId)
    const resolvedRows: Array<{ row: NativeSessionRow; resolved: NativeOwnerRef[]; ownership: NativeOwnership }> = []
    const dshIdsForTitles = new Set<string>()
    for (const row of rows) {
      const resolved = await this.resolveRefs(refsBySession.get(row.sessionId) ?? [], probe)
      const ownership = describeNativeOwnership(resolved, this.host.advisorOwnership(agentId, row.sessionId))
      for (const ref of resolved) {
        if (ref.dshSessionId !== undefined && ref.dshSessionId !== '' && ref.hostSession !== 'absent') {
          dshIdsForTitles.add(ref.dshSessionId)
        }
      }
      resolvedRows.push({ row, resolved, ownership })
    }
    let titles: ReadonlyMap<string, string> | undefined
    if (dshIdsForTitles.size > 0 && this.host.lookupDshSessionTitles !== undefined) {
      try {
        titles = await this.host.lookupDshSessionTitles([...dshIdsForTitles])
      } catch { /* titles are presentation-only */ }
    }
    const items: NativeSessionItemView[] = []
    const estimateAgySize = createAgySessionSizeEstimator(def)
    for (const { row, resolved, ownership } of resolvedRows) {
      const linked = collectLinkedDshSessions(resolved, titles)
      const owner = ownership.owner === undefined
        ? undefined
        : {
            ...ownership.owner,
            ...(linked.length === 0 ? {} : { linkedDshSessions: linked }),
          }
      const sizeBytes = row.sizeBytes ?? estimateAgySize(row.sessionId)
      items.push({
        ...row,
        ...(sizeBytes === undefined ? {} : { sizeBytes }),
        ...(owner === undefined ? {} : { owner }),
        deletable: ownership.deletable,
        ...(ownership.deleteBlockReason === undefined ? {} : { deleteBlockReason: ownership.deleteBlockReason }),
      })
    }
    return items
  }

  /** `agent/session-list`: probe-scoped ACP list (or CodeBuddy disk list) + ownership annotation. */
  async list(agentId: string, input: { cwd?: string; allDirectories?: boolean; cursor?: string }): Promise<AgentSessionListResult> {
    const def = this.requireAgent(agentId)
    const allDirectories = input.allDirectories === true
    let cwd = ''
    if (!allDirectories) {
      const fallbackCwd = def.cwd === undefined || def.cwd === '' ? this.normalizedCwds(agentId)[0] : def.cwd
      const candidate = input.cwd === undefined || input.cwd === '' ? fallbackCwd : input.cwd
      cwd = resolveSessionAdminCwd(candidate, p => realpathSync(p))
    }
    if (nativeSessionListSource(def, this.capabilityBits(agentId)) === 'acp') this.assertCapability(agentId, 'list')
    return this.withAgentLock(agentId, async () => {
      // Re-check INSIDE the lock: an agent delete may have been queued while
      // this request waited (the tombstone is set before the async teardown).
      const freshDef = this.requireAgent(agentId)
      const listSource = nativeSessionListSource(freshDef, this.capabilityBits(agentId))
      const canDelete = nativeSessionCanDelete(freshDef, this.capabilityBits(agentId))
      if (listSource === 'disk') {
        let page: NativeSessionListPage
        try {
          page = await this.fallbacks.listCodeBuddyDisk(freshDef, allDirectories ? undefined : cwd)
        } catch (error) {
          throw this.asWireError(error, 'session_list_failed', 'local session list')
        }
        return {
          agentId,
          cwd,
          ...(allDirectories ? { allDirectories: true } : {}),
          sessions: await this.annotateItems(agentId, freshDef, page.sessions),
          canList: true,
          canDelete,
          canDeleteArchivedDsh: this.host.canDeleteArchivedDsh(),
          canArchiveDsh: this.host.canArchiveDsh?.() === true,
          supportsAllDirectories: true,
          listSource,
          deleteSource: nativeSessionDeleteSource(freshDef, this.capabilityBits(agentId)),
        }
      }
      this.assertCapability(agentId, 'list')
      const bridge = this.host.probeBridge(agentId)
      let page: NativeSessionListPage
      let liveCaps: { list: boolean; delete: boolean } | undefined
      try {
        page = await bridge.listAgentSessions({
          ...(allDirectories ? {} : { cwd }),
          ...(input.cursor === undefined || input.cursor === '' ? {} : { cursor: input.cursor }),
        })
        // THIS request's probe bridge is the authority (an A1 agent can have
        // older chat processes whose handshake answers differently).
        liveCaps = bridgeCapsOf(bridge)
      } catch (error) {
        throw this.asWireError(error, 'session_list_failed')
      } finally {
        this.host.releaseProbe(agentId)
      }
      const bits = liveCaps ?? this.capabilityBits(agentId)
      return {
        agentId,
        cwd,
        ...(allDirectories ? { allDirectories: true } : {}),
        sessions: await this.annotateItems(agentId, freshDef, page.sessions),
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        canList: nativeSessionCanList(freshDef, bits),
        canDelete: nativeSessionCanDelete(freshDef, bits),
        canDeleteArchivedDsh: this.host.canDeleteArchivedDsh(),
        canArchiveDsh: this.host.canArchiveDsh?.() === true,
        supportsAllDirectories: true,
        listSource,
        deleteSource: nativeSessionDeleteSource(freshDef, bits),
      }
    })
  }

  /** Execute ONE delete inside an already-acquired per-agent lock, optionally reusing an ACP probe bridge. */
  private async deleteLockedOne(
    agentId: string,
    freshDef: AcpAgentDef,
    deleteSource: 'acp' | 'cli' | 'disk',
    sessionId: string,
    options: { allowArchived?: boolean; deleteArchivedDsh?: boolean } | undefined,
    sharedProbe?: () => AgentBridge,
  ): Promise<AgentSessionDeleteResult> {
    // Ownership is re-read INSIDE the lock: the list answer may be stale by
    // the time the user confirms the delete.
    const probe = this.host.beginDshSessionExistenceCheck()
    const refs = await this.resolveRefs(this.collectRefs(agentId).get(sessionId) ?? [], probe)
    const ownership = describeNativeOwnership(refs, this.host.advisorOwnership(agentId, sessionId))
    const canDeleteArchived = options?.allowArchived === true && ownership.deleteBlockReason === 'owner_archived'
    if (!ownership.deletable && !canDeleteArchived) throw this.ownershipError(sessionId, ownership)
    // The archived DSH conversations are deleted FIRST so an unavailable
    // write lock refuses the whole request before any agent-side data is
    // gone. A native delete failure afterwards is reported with that fact.
    let hostDeletedDsh: string[] = []
    let archivedDshCleanupError: string | undefined
    if (options?.deleteArchivedDsh === true && ownership.archivedDshSessionIds.length > 0) {
      if (!this.host.canDeleteArchivedDsh()) {
        throw new AcpError('session_delete_unsupported', 'acp: this host cannot delete archived DSH conversations')
      }
      const report = await this.host.deleteArchivedDsh(ownership.archivedDshSessionIds)
      hostDeletedDsh = report.deleted
      if (report.failed.length > 0) {
        const failed = report.failed.map(entry => `${entry.sessionId}: ${entry.message}`).join('; ')
        const outcome = report.deleted.length > 0
          ? `acp: deleted ${report.deleted.length} archived DSH conversation(s), but could not delete: ${failed}`
          : `acp: could not delete the archived DSH conversation(s): ${failed}`
        const cleanup = report.cleanupFailures.length > 0
          ? ` Host cleanup also failed: ${report.cleanupFailures.map(entry => `${entry.sessionId}: ${entry.message}`).join('; ')}.`
          : ''
        throw new AcpError('session_delete_failed', `${outcome}. The agent session was left untouched.${cleanup}`)
      }
      if (report.cleanupFailures.length > 0) {
        archivedDshCleanupError = report.cleanupFailures.map(entry => `${entry.sessionId}: ${entry.message}`).join('; ')
      }
    }
    const deleteLabel = deleteSource === 'cli'
      ? 'agy conversations clean'
      : deleteSource === 'disk' ? 'local session delete' : 'session/delete'
    try {
      if (deleteSource === 'acp') {
        if (sharedProbe !== undefined) {
          await sharedProbe().deleteAgentSession(sessionId)
        } else {
          const bridge = this.host.probeBridge(agentId)
          try {
            await bridge.deleteAgentSession(sessionId)
          } finally {
            this.host.releaseProbe(agentId)
          }
        }
      } else if (deleteSource === 'cli') {
        await this.fallbacks.deleteAgyClean(freshDef, sessionId)
      } else {
        await this.fallbacks.deleteCodeBuddyDisk(freshDef, sessionId)
      }
    } catch (error) {
      const wrapped = this.asWireError(error, 'session_delete_failed', deleteLabel)
      if (hostDeletedDsh.length === 0) throw wrapped
      const cleanup = archivedDshCleanupError === undefined
        ? ''
        : ` Host cleanup also failed: ${archivedDshCleanupError}.`
      throw new AcpError(
        wrapped.code,
        `${wrapped.message} — ${hostDeletedDsh.length} archived DSH conversation(s) were already deleted; refresh and retry to remove the agent session.${cleanup}`,
      )
    }
    let cleanedOrphan = false
    let unlinkedArchived = false
    const failures: string[] = []
    const pruneIds = [...ownership.goneDshSessionIds, ...ownership.archivedDshSessionIds]
    if (pruneIds.length > 0) {
      try {
        this.host.pruneOrphanRecords(agentId, sessionId, new Set(pruneIds))
        cleanedOrphan = ownership.goneDshSessionIds.length > 0
        unlinkedArchived = ownership.archivedDshSessionIds.length > 0
      } catch (error) {
        failures.push(`orphan records: ${describeError(error)}`)
      }
    }
    try {
      this.host.invalidateAdvisorBinding(agentId, sessionId)
    } catch (error) {
      failures.push(`advisor binding: ${describeError(error)}`)
    }
    if (failures.length > 0) {
      cleanedOrphan = false
      unlinkedArchived = false
      this.host.hub.broadcast({
        type: 'agent/notice',
        agentId,
        level: 'error',
        quiet: true,
        text: `acp: deleted native session "${sessionId}" but local cleanup failed (${failures.join('; ')})`,
      })
    }
    return {
      deleted: true,
      cleanedOrphan,
      ...(unlinkedArchived ? { unlinkedArchived: true } : {}),
      ...(hostDeletedDsh.length > 0 ? { deletedArchivedDsh: hostDeletedDsh } : {}),
      ...(archivedDshCleanupError === undefined ? {} : { archivedDshCleanupError }),
    }
  }

  /** `agent/session-delete`: capability + ownership checks, ACP wire or local fallback, orphan/archived cleanup. */
  async delete(agentId: string, sessionId: string, options?: { allowArchived?: boolean; deleteArchivedDsh?: boolean }): Promise<AgentSessionDeleteResult> {
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > SESSION_ADMIN_ID_MAX) {
      throw new AcpError('bad_payload', 'acp: sessionId must be a non-empty string within bounds')
    }
    const initialDef = this.requireAgent(agentId)
    if (nativeSessionDeleteSource(initialDef, this.capabilityBits(agentId)) === 'acp') this.assertCapability(agentId, 'delete')
    return this.withAgentLock(agentId, async () => {
      // Re-check under the lock: a delete queued before an agent deletion must
      // not touch a tombstoned agent or spawn a probe for it.
      const freshDef = this.requireAgent(agentId)
      const deleteSource = nativeSessionDeleteSource(freshDef, this.capabilityBits(agentId))
      if (deleteSource === 'acp') this.assertCapability(agentId, 'delete')
      return this.deleteLockedOne(agentId, freshDef, deleteSource, sessionId, options)
    })
  }

  /** `agent/session-delete-batch`: sequential per-item delete under one agent lock, reusing one ACP probe bridge. */
  async deleteBatch(
    agentId: string,
    sessionIds: readonly string[],
    options?: { allowArchived?: boolean; deleteArchivedDsh?: boolean },
  ): Promise<AgentSessionDeleteBatchResult> {
    if (!Array.isArray(sessionIds) || sessionIds.length === 0 || sessionIds.length > SESSION_ADMIN_BATCH_DELETE_MAX) {
      throw new AcpError('bad_payload', `acp: sessionIds must contain 1..${String(SESSION_ADMIN_BATCH_DELETE_MAX)} entries`)
    }
    const unique: string[] = []
    const seen = new Set<string>()
    for (const id of sessionIds) {
      if (typeof id !== 'string' || id === '' || id.length > SESSION_ADMIN_ID_MAX) {
        throw new AcpError('bad_payload', 'acp: every sessionId must be a non-empty string within bounds')
      }
      if (!seen.has(id)) { seen.add(id); unique.push(id) }
    }
    const initialDef = this.requireAgent(agentId)
    if (nativeSessionDeleteSource(initialDef, this.capabilityBits(agentId)) === 'acp') this.assertCapability(agentId, 'delete')
    return this.withAgentLock(agentId, async () => {
      const freshDef = this.requireAgent(agentId)
      const deleteSource = nativeSessionDeleteSource(freshDef, this.capabilityBits(agentId))
      if (deleteSource === 'acp') this.assertCapability(agentId, 'delete')
      const deleted: string[] = []
      const failed: AgentSessionDeleteBatchFailure[] = []
      const cleanupErrors: string[] = []
      let cleanedOrphans = 0
      let unlinkedArchived = 0
      let deletedArchivedDshCount = 0
      let probe: AgentBridge | undefined
      const acquireProbe = (): AgentBridge => {
        probe ??= this.host.probeBridge(agentId)
        return probe
      }
      try {
        for (let index = 0; index < unique.length; index += 1) {
          const sessionId = unique[index]!
          // Stop touching a tombstoned agent mid-batch without discarding already-completed results.
          if (this.host.defOf(agentId) === undefined || this.host.isAgentDeleted(agentId)) {
            if (deleted.length === 0 && failed.length === 0) this.requireAgent(agentId)
            const msg = `acp: agent "${agentId}" is no longer configured`
            for (let rest = index; rest < unique.length; rest += 1) {
              failed.push({ sessionId: unique[rest]!, code: 'unknown_agent', message: msg })
            }
            break
          }
          try {
            const one = await this.deleteLockedOne(
              agentId,
              freshDef,
              deleteSource,
              sessionId,
              options,
              deleteSource === 'acp' ? acquireProbe : undefined,
            )
            deleted.push(sessionId)
            if (one.cleanedOrphan) cleanedOrphans += 1
            if (one.unlinkedArchived === true) unlinkedArchived += 1
            deletedArchivedDshCount += one.deletedArchivedDsh?.length ?? 0
            if (one.archivedDshCleanupError !== undefined) cleanupErrors.push(`${sessionId}: ${one.archivedDshCleanupError}`)
          } catch (error) {
            const acpErr = error instanceof AcpError
              ? error
              : new AcpError('session_delete_failed', describeError(error))
            failed.push({ sessionId, code: acpErr.code, message: acpErr.message })
          }
        }
      } finally {
        if (probe !== undefined) this.host.releaseProbe(agentId)
      }
      return {
        deleted,
        failed,
        cleanedOrphans,
        unlinkedArchived,
        deletedArchivedDshCount,
        ...(cleanupErrors.length === 0 ? {} : { cleanupErrors }),
      }
    })
  }

  /** `agent/session-archive-dsh`: archive unarchived DSH conversations that currently block a parked native session. */
  async archiveLinkedDsh(agentId: string, sessionId: string, requestedIds?: readonly string[]): Promise<AgentSessionArchiveDshResult> {
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > SESSION_ADMIN_ID_MAX) {
      throw new AcpError('bad_payload', 'acp: sessionId must be a non-empty string within bounds')
    }
    this.requireAgent(agentId)
    if (this.host.canArchiveDsh?.() !== true || this.host.archiveDsh === undefined) {
      throw new AcpError('unsupported', 'acp: this host cannot archive DSH conversations from Session management')
    }
    return this.withAgentLock(agentId, async () => {
      this.requireAgent(agentId)
      const probe = this.host.beginDshSessionExistenceCheck()
      const refs = await this.resolveRefs(this.collectRefs(agentId).get(sessionId) ?? [], probe)
      const ownership = describeNativeOwnership(refs, this.host.advisorOwnership(agentId, sessionId))
      if (ownership.detail === 'live' || ownership.detail === 'resident_advisor' || ownership.detail === 'advisor_binding') {
        throw this.ownershipError(sessionId, ownership)
      }
      const presentIds = new Set<string>()
      const archivedIds = new Set<string>()
      for (const ref of refs) {
        if (ref.state !== 'parked' || ref.dshSessionId === undefined || ref.dshSessionId === '') continue
        if (ref.hostSession === 'present') presentIds.add(ref.dshSessionId)
        else if (ref.hostSession === 'archived') archivedIds.add(ref.dshSessionId)
      }
      if (requestedIds !== undefined && requestedIds.length === 0) {
        return { archived: [], alreadyArchived: [] }
      }
      const targetIds = requestedIds === undefined
        ? [...presentIds]
        : [...new Set(requestedIds)].filter(id => presentIds.has(id) || archivedIds.has(id))
      const toArchive = targetIds.filter(id => presentIds.has(id))
      const alreadyArchived = targetIds.filter(id => !presentIds.has(id) && archivedIds.has(id))
      if (toArchive.length === 0) {
        return { archived: [], alreadyArchived }
      }
      try {
        const result = await this.host.archiveDsh!(toArchive)
        return {
          archived: result.archived,
          alreadyArchived: [...new Set([...alreadyArchived, ...result.alreadyArchived])],
        }
      } catch (error) {
        if (error instanceof AcpError) throw error
        const name = error instanceof Error ? error.name : ''
        const message = describeError(error)
        if (/ActiveSession/i.test(name) || /active/i.test(message)) {
          throw new AcpError('session_in_use', `acp: cannot archive active DSH conversation: ${message}`)
        }
        throw new AcpError('session_archive_failed', `acp: failed to archive linked DSH conversation(s): ${message}`)
      }
    })
  }
}
