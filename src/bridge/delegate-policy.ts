/** Per-child, per-sender permission policy for local continuable children. */
import type { ChildPromptAdmission } from '../impl/interop-contract.ts'
import type { EventHub } from '../impl.ts'
import type { AcpDelegatePolicy } from '../protocol.ts'
import { localChildRegistry } from './registries.ts'
import type { LiveSession } from './live-session.ts'

export interface AcpChildPolicyHost {
  hub: EventHub
  setPermissionPolicy(sessionId: string, policy: AcpDelegatePolicy): void
  autoPolicy(agentId: string): AcpDelegatePolicy
  notify?(text: string, agentId?: string): void
}

/** Runtime audit only; the host descriptor/catalog remains the durable truth. */
export interface AcpChildPolicyAudit {
  readonly childId: string
  readonly senderSessionId: string
  readonly autoAnswered: number
  readonly refused: number
  readonly senders: Readonly<Record<string, { readonly autoAnswered: number; readonly refused: number }>>
}

/**
 * The original delegating parent keeps auto policy. Any other sender gets a
 * human-wait policy, so follow-up authority never silently inherits approval.
 */
export class AcpChildPolicyService {
  private readonly senders = new Map<string, { childId: string; senderSessionId: string }>()
  private readonly senderAudits = new Map<string, Map<string, { autoAnswered: number; refused: number }>>()
  private readonly reported = new Map<string, { autoAnswered: number; refused: number }>()
  private readonly unsubscribe: () => void

  constructor(private readonly host: AcpChildPolicyHost) {
    this.unsubscribe = host.hub.subscribe(event => {
      if (event.type !== 'permission/expired') return
      const owner = this.senders.get(event.sessionId)
      if (owner === undefined) return
      const child = localChildRegistry().get(owner.childId)
      if (child === undefined) return
      const counts = this.senderAudits.get(owner.childId) ?? new Map<string, { autoAnswered: number; refused: number }>()
      const sender = counts.get(owner.senderSessionId) ?? { autoAnswered: 0, refused: 0 }
      // `selected` and `answered` both mean the plugin settled the ask on the
      // user's behalf; only `cancelled` is a refusal. Counting `answered` as a
      // refusal would report a delegated question as "refused" while its answer
      // actually reached the agent.
      if (event.outcome.outcome === 'selected' || event.outcome.outcome === 'answered') {
        child.autoAnswered += 1
        sender.autoAnswered += 1
      } else {
        child.refused += 1
        sender.refused += 1
      }
      counts.set(owner.senderSessionId, sender)
      this.senderAudits.set(owner.childId, counts)
    })
  }

  /** Initialize immediately before the child's prompt slot is claimed. */
  initialize(session: LiveSession, admission: ChildPromptAdmission): void {
    if (admission.kind !== 'allow') return
    const child = localChildRegistry().get(admission.childId)
    if (child === undefined) return
    this.senders.set(session.sessionId, { childId: admission.childId, senderSessionId: admission.senderSessionId })
    const inherited = child.parentSessionId !== undefined && child.parentSessionId === admission.senderSessionId
    const policy: AcpDelegatePolicy = inherited ? this.host.autoPolicy(child.targetAgentId) : { mode: 'wait', windowMs: 0, preferOnce: true }
    this.host.setPermissionPolicy(session.sessionId, policy)
  }

  auditFor(childId: string): AcpChildPolicyAudit | undefined {
    const child = localChildRegistry().get(childId)
    if (child === undefined) return undefined
    const senderSessionId = child.parentSessionId ?? ''
    const senders = Object.fromEntries(this.senderAudits.get(childId) ?? [])
    return { childId, senderSessionId, autoAnswered: child.autoAnswered, refused: child.refused, senders }
  }

  /** Report only the delta since the previous residency settlement. */
  reportAudit(childId: string): void {
    const child = localChildRegistry().get(childId)
    if (child === undefined) return
    const previous = this.reported.get(childId) ?? { autoAnswered: 0, refused: 0 }
    const autoAnswered = child.autoAnswered - previous.autoAnswered
    const refused = child.refused - previous.refused
    this.reported.set(childId, { autoAnswered: child.autoAnswered, refused: child.refused })
    if (autoAnswered <= 0 && refused <= 0) return
    const facts = [
      ...(autoAnswered > 0 ? [`${String(autoAnswered)} auto-answered`] : []),
      ...(refused > 0 ? [`${String(refused)} refused`] : []),
    ].join(', ')
    this.host.notify?.(`acp-local child ${childId} approvals: ${facts}`, child.targetAgentId)
  }

  dispose(): void {
    this.unsubscribe()
    this.senders.clear()
  }
}
