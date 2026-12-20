/**
 * In-process binding pool for the ACP advisor channel: one long-lived hidden
 * ACP session per reviewed root conversation. All durable-looking state lives
 * in the binding object so a later phase can serialise it; this phase keeps
 * the pool strictly in memory and drops a dirty binding before its next use.
 */
import type { AdvisorDeltaCursor } from '../impl.ts'
import type { AcpAdvisorSettings } from '../protocol.ts'

export interface AdvisorBindingPort {
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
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

/** The hidden session id a workspace-move release just parked (must not be reused). */
export function hiddenWorkspaceReleaseSessionId(
  event: { type?: unknown; cause?: unknown; sessionId?: unknown },
  hidden: ReadonlySet<string>,
): string | undefined {
  if (event.type !== 'session/released' || event.cause !== 'workspace') return undefined
  return typeof event.sessionId === 'string' && hidden.has(event.sessionId) ? event.sessionId : undefined
}

export interface AdvisorAcpBinding {
  owner: object
  /** The reviewed host session id when it has one; invalidated on its disposal. */
  reviewedSessionId?: string
  sessionId: string
  agentId: string
  model: string
  /** Settings/definition snapshot the binding was created under. */
  fingerprint: string
  cursor: AdvisorDeltaCursor
  port: AdvisorBindingPort
  onSessionVisible?: (sessionId: string) => void
  /** A prompt is in flight (or a cancel/close teardown should send cancel). */
  busy: boolean
  retired: boolean
}

function isGone(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'unknown_session') return true
  return error instanceof Error && error.message.includes('unknown_session')
}

/**
 * Bindings are keyed by the live host session object (a WeakMap-like Map with
 * explicit invalidation: enumeration is needed for mode/agent-wide drops). The
 * owner is strongly held until invalidation, exactly like the service's state
 * map — a reviewed session that disappears always goes through an
 * invalidation hook (session disposed / closed / replaced).
 */
export class AdvisorAcpSessions {
  private readonly byOwner = new Map<object, AdvisorAcpBinding>()

  get(owner: object): AdvisorAcpBinding | undefined {
    return this.byOwner.get(owner)
  }

  put(owner: object, binding: AdvisorAcpBinding): void {
    this.byOwner.set(owner, binding)
  }

  /** Remove one binding and tear its hidden session down in the background. */
  drop(binding: AdvisorAcpBinding): void {
    if (binding.retired) return
    binding.retired = true
    if (this.byOwner.get(binding.owner) === binding) this.byOwner.delete(binding.owner)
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
  invalidate(owner: object): void {
    const binding = this.byOwner.get(owner)
    if (binding !== undefined) this.drop(binding)
  }

  /** Drop the binding naming one ACP session id (e.g. a hub session/closed). */
  dropBySessionId(sessionId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.sessionId === sessionId) this.drop(binding)
    }
  }

  /** Drop every binding of one reviewed DSH session id. */
  dropByReviewedId(dshSessionId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.reviewedSessionId === dshSessionId) this.drop(binding)
    }
  }

  /** Drop bindings belonging to one advisor agent (agent edit / delete). */
  dropByAgentId(agentId: string): void {
    for (const binding of [...this.byOwner.values()]) {
      if (binding.agentId === agentId) this.drop(binding)
    }
  }

  invalidateAll(): void {
    for (const binding of [...this.byOwner.values()]) this.drop(binding)
  }

  get size(): number {
    return this.byOwner.size
  }
}
