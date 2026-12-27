/**
 * Binding pool for the ACP advisor channel: one long-lived hidden ACP session
 * per reviewed root conversation. In memory a binding is keyed by its owner
 * object (plus the reviewed DSH session id when it has one); the same object
 * is also the serialisable record the durable store writes after a clean turn
 * and reads back after a host restart.
 */
import type { AdvisorDeltaCursor, AdvisorMessageLike } from '../impl.ts'
import type { AcpAdvisorSettings } from '../protocol.ts'
import type { AcpAdvisorBindingStore, StoredAdvisorAcpBinding } from './advisor-acp-store.ts'
import { digestAdvisorDeltaCursor, restoreAdvisorDeltaCursor } from './advisor-acp-cursor.ts'

export interface AdvisorBindingPort {
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
  /** Live status probe for the post-detach safety sweep (older/test ports may omit it). */
  sessionOptions?(sessionId: string): unknown
}

/** The connection-independent facts needed to rebuild a hidden session before `session/load`. */
export interface AdvisorAcpSessionRestore {
  /** Host-minted session id of the hidden ACP session. */
  sessionId: string
  /** Agent-side ACP session id to load. */
  acpSessionId: string
  agentId: string
  cwd: string
  /** Host-internal: restore onto the dedicated `{ kind: 'assistant' }` isolated scope. */
  assistantScope?: true
}

/**
 * Settings that can change the meaning of a bound conversation. Cadence, timeout,
 * delivery, native-model choices and intervention caps are deliberately absent:
 * changing them must not cancel a review or throw away a warm ACP session.
 */
export function advisorSettingsContextKey(settings: AcpAdvisorSettings): string {
  return JSON.stringify([
    settings.enabled,
    settings.mode,
    settings.channel,
    settings.acp ?? null,
    settings.acpFallbacks,
    settings.interventionMode,
    settings.nativeDefaultEnabled,
  ])
}

/** A compaction signal that must scrap a reused advisor session (errors excluded). */
export function advisorCompactionSignal(type: unknown, data: unknown): boolean {
  if (type === 'compaction/summary') return true
  if (type !== 'compaction/end') return false
  if (data === null || typeof data !== 'object') return true
  const error = (data as { error?: unknown }).error
  return error === undefined || error === null
}

/** The hidden session id a workspace-move or archive release just parked (must not be reused). */
export function hiddenWorkspaceReleaseSessionId(
  event: { type?: unknown; cause?: unknown; sessionId?: unknown },
  hidden: ReadonlySet<string>,
): string | undefined {
  if (event.type !== 'session/released' || (event.cause !== 'workspace' && event.cause !== 'archived')) return undefined
  return typeof event.sessionId === 'string' && hidden.has(event.sessionId) ? event.sessionId : undefined
}

export interface AdvisorAcpBinding {
  owner: object
  /** The reviewed host session id when it has one; invalidated on its disposal. */
  reviewedSessionId?: string
  sessionId: string
  /** Agent-side ACP session id, persisted for `session/load` after a host restart. */
  acpSessionId?: string
  /** Resolved cwd of the hidden session, needed to rebuild it before load. */
  cwd?: string
  agentId: string
  model: string
  /** Effort actually used by the last clean answer; null = model default. */
  effort?: string | null
  /** Settings/definition snapshot the binding was created under. */
  fingerprint: string
  cursor: AdvisorDeltaCursor
  port: AdvisorBindingPort
  onSessionVisible?: (sessionId: string) => void
  /** A prompt is in flight (or a cancel/close teardown should send cancel). */
  busy: boolean
  retired: boolean
  /** Loaded from the durable store after a restart (its bridge record is not warm yet). */
  restoredFromDisk?: true
}

function isGone(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'unknown_session') return true
  return error instanceof Error && error.message.includes('unknown_session')
}

/** The `session/load` descriptor for a binding once both session ids and cwd are known. */
export function advisorSessionRestoreOf(binding: AdvisorAcpBinding): AdvisorAcpSessionRestore | undefined {
  if (binding.acpSessionId === undefined || binding.cwd === undefined || binding.cwd === '') return undefined
  return { sessionId: binding.sessionId, acpSessionId: binding.acpSessionId, agentId: binding.agentId, cwd: binding.cwd }
}

/**
 * Bindings are keyed by the live host session object and, when present, by the
 * reviewed DSH session id. The id index is what lets a binding written by a
 * previous host process be found again on the next review.
 */
export class AdvisorAcpSessions {
  private readonly byOwner = new Map<object, AdvisorAcpBinding>()
  private readonly byReviewed = new Map<string, AdvisorAcpBinding>()
  /** Reviewed ids whose disk checkpoint could not be removed: never reload them here. */
  private readonly invalidated = new Set<string>()

  constructor(private readonly store?: AcpAdvisorBindingStore) {}

  private deleteStored(reviewedSessionId: string): boolean {
    if (this.store === undefined) return true
    const ok = this.store.delete(reviewedSessionId)
    if (ok) this.invalidated.delete(reviewedSessionId)
    else this.invalidated.add(reviewedSessionId)
    return ok
  }

  private settleStoreDelete(ok: boolean, entries: readonly StoredAdvisorAcpBinding[]): void {
    for (const entry of entries) {
      if (ok) this.invalidated.delete(entry.reviewedSessionId)
      else this.invalidated.add(entry.reviewedSessionId)
    }
  }

  get(owner: object, reviewedSessionId?: string): AdvisorAcpBinding | undefined {
    const direct = this.byOwner.get(owner)
    if (direct !== undefined) return direct
    if (reviewedSessionId === undefined) return undefined
    const existing = this.byReviewed.get(reviewedSessionId)
    if (existing === undefined) return undefined
    // The host handed us a different session object for the same conversation.
    this.byOwner.delete(existing.owner)
    existing.owner = owner
    this.byOwner.set(owner, existing)
    return existing
  }

  /** Index one binding without writing it back (loading from disk must not rewrite the cursor). */
  private index(binding: AdvisorAcpBinding): void {
    this.byOwner.set(binding.owner, binding)
    if (binding.reviewedSessionId !== undefined) this.byReviewed.set(binding.reviewedSessionId, binding)
  }

  private unindex(binding: AdvisorAcpBinding): void {
    if (this.byOwner.get(binding.owner) === binding) this.byOwner.delete(binding.owner)
    if (binding.reviewedSessionId !== undefined && this.byReviewed.get(binding.reviewedSessionId) === binding) {
      this.byReviewed.delete(binding.reviewedSessionId)
    }
  }

  put(owner: object, binding: AdvisorAcpBinding): void {
    binding.owner = owner
    this.index(binding)
    this.save(binding)
  }

  /** Rebuild a binding from the durable cache when no in-process one exists. */
  restore(
    owner: object,
    reviewedSessionId: string | undefined,
    port: AdvisorBindingPort,
    cursorContext: { messages: readonly AdvisorMessageLike[]; diffText: string | undefined },
    onSessionVisible?: (sessionId: string) => void,
  ): AdvisorAcpBinding | undefined {
    const existing = this.get(owner, reviewedSessionId)
    if (existing !== undefined) return existing
    if (reviewedSessionId === undefined) return undefined
    if (this.invalidated.has(reviewedSessionId)) {
      // A failed deletion left a stale checkpoint on disk; retry, but never
      // resurrect it in this process while it is still known invalid.
      this.deleteStored(reviewedSessionId)
      return undefined
    }
    const stored = this.store?.get(reviewedSessionId)
    if (stored === undefined) return undefined
    const cursor = restoreAdvisorDeltaCursor(stored.cursor, cursorContext)
    if (cursor === undefined) {
      // The transcript moved past what the checkpoint describes (anchor gone/
      // rewritten, tail changed). Delete it and rebuild from a full snapshot.
      this.deleteStored(reviewedSessionId)
      return undefined
    }
    const binding: AdvisorAcpBinding = {
      owner,
      reviewedSessionId,
      sessionId: stored.sessionId,
      acpSessionId: stored.acpSessionId,
      cwd: stored.cwd,
      agentId: stored.agentId,
      model: stored.model,
      effort: stored.effort,
      fingerprint: stored.fingerprint,
      cursor,
      port,
      ...(onSessionVisible === undefined ? {} : { onSessionVisible }),
      busy: false,
      retired: false,
      restoredFromDisk: true,
    }
    this.index(binding)
    return binding
  }

  /** Persist a clean success (new or updated cursor). No-op unless all load fields are known. */
  save(binding: AdvisorAcpBinding): boolean {
    if (this.store === undefined) return true
    const { reviewedSessionId, acpSessionId, cwd, effort } = binding
    if (reviewedSessionId === undefined || acpSessionId === undefined || cwd === undefined || effort === undefined) return true
    const entry: StoredAdvisorAcpBinding = {
      reviewedSessionId,
      sessionId: binding.sessionId,
      acpSessionId,
      agentId: binding.agentId,
      model: binding.model,
      effort,
      cwd,
      fingerprint: binding.fingerprint,
      cursor: digestAdvisorDeltaCursor(binding.cursor),
    }
    const ok = this.store?.save(entry) ?? true
    if (ok) this.invalidated.delete(reviewedSessionId)
    return ok
  }

  /** A prompt is about to be sent: the durable record is no longer a clean checkpoint. */
  forget(binding: AdvisorAcpBinding): boolean {
    if (binding.reviewedSessionId === undefined) return true
    return this.deleteStored(binding.reviewedSessionId)
  }

  /** Remove one binding and tear its hidden session down in the background. */
  drop(binding: AdvisorAcpBinding): void {
    if (binding.retired) return
    binding.retired = true
    this.unindex(binding)
    if (binding.reviewedSessionId !== undefined && this.byReviewed.get(binding.reviewedSessionId) === undefined) {
      this.deleteStored(binding.reviewedSessionId)
    }
    void this.teardown(binding)
  }

  private async teardown(binding: AdvisorAcpBinding): Promise<void> {
    const sessionId = binding.sessionId
    if (binding.busy) {
      try { await binding.port.cancel(sessionId) } catch { /* close still runs */ }
    }
    let gone = false
    try {
      await binding.port.closeSession(sessionId)
      gone = true
    } catch (error) {
      gone = isGone(error)
    }
    if (!gone) return
    binding.busy = false
    try { binding.onSessionVisible?.(sessionId) } catch { /* visibility callback is best effort */ }
  }

  /** Drop whichever binding a reviewed host session currently owns. */
  invalidate(owner: object, reviewedSessionId?: string): void {
    const binding = this.get(owner, reviewedSessionId)
    if (binding !== undefined) {
      this.drop(binding)
      return
    }
    if (reviewedSessionId !== undefined) this.deleteStored(reviewedSessionId)
  }

  /** Drop the binding naming one ACP session id (e.g. a hub session/closed). */
  dropBySessionId(sessionId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.sessionId === sessionId) this.drop(binding)
    }
    if (this.store === undefined) return
    const affected = this.store.list().filter(entry => entry.sessionId === sessionId)
    this.settleStoreDelete(this.store.deleteBySessionId(sessionId), affected)
  }

  /**
   * Drop every binding naming one agent-side ACP session id of ONE agent.
   * Several reviewed host sessions can share the same `acpSessionId`, so every
   * matching checkpoint is deleted together; a failed store delete leaves each
   * reviewed id tombstoned through {@link settleStoreDelete}. The agent id is
   * part of the key: two agents may mint the same short session id.
   */
  dropByAcpSessionId(agentId: string, acpSessionId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.agentId === agentId && binding.acpSessionId === acpSessionId) this.drop(binding)
    }
    if (this.store === undefined) return
    const affected = this.store.list().filter(entry => entry.agentId === agentId && entry.acpSessionId === acpSessionId)
    this.settleStoreDelete(this.store.deleteByAcpSessionId(agentId, acpSessionId), affected)
  }

  /** Drop every binding of one reviewed DSH session id. */
  dropByReviewedId(dshSessionId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.reviewedSessionId === dshSessionId) this.drop(binding)
    }
    this.deleteStored(dshSessionId)
  }

  /** Drop bindings belonging to one advisor agent (agent edit / delete). */
  dropByAgentId(agentId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.agentId === agentId) this.drop(binding)
    }
    if (this.store === undefined) return
    const affected = this.store.list().filter(entry => entry.agentId === agentId)
    this.settleStoreDelete(this.store.deleteByAgentId(agentId), affected)
  }

  invalidateAll(): void {
    for (const binding of [...this.byOwner.values()]) this.drop(binding)
    if (this.store === undefined) return
    const affected = this.store.list()
    if (this.store.clear()) this.invalidated.clear()
    else for (const entry of affected) this.invalidated.add(entry.reviewedSessionId)
  }

  /**
   * Host shutdown / plugin teardown: forget the in-process pool WITHOUT sending
   * `session/close` or deleting the durable checkpoint. The bridge teardown
   * parks and kills the child, so the next host can `session/load` the same
   * session. This ordering is deliberate: `dispose` runs concurrently with
   * `shutdownAll` in the host's effect flush.
   */
  detachAll(): AdvisorAcpBinding[] {
    const detached = [...this.byOwner.values()]
    for (const binding of detached) {
      binding.retired = true
      this.unindex(binding)
    }
    this.byOwner.clear()
    this.byReviewed.clear()
    return detached
  }

  /**
   * Safety net for a dispose not paired with `shutdownAll`: after the host's
   * effect flush, close only sessions that are still LIVE. A normal shutdown
   * parks them before the timer fires, so this is a no-op and the checkpoint
   * stays loadable.
   */
  reapDetached(detached: readonly AdvisorAcpBinding[]): void {
    for (const binding of detached) {
      let live = false
      try { live = binding.port.sessionOptions?.(binding.sessionId) !== undefined } catch { live = false }
      if (!live) continue
      // This teardown really destroys a session with no host shutdown behind it;
      // its checkpoint must not point the next host at a closed ACP session.
      if (binding.reviewedSessionId !== undefined) this.deleteStored(binding.reviewedSessionId)
      void this.teardown(binding)
    }
  }

  get size(): number {
    return this.byOwner.size
  }
}
