/** Local-child follow-up admission and cancel-and-reopen coordination. */
import type { ChildPromptAdmission, InteropMessageSource } from '../impl/interop-contract.ts'
import { BROWSER_PROMPT_SENDER } from '../impl/interop-contract.ts'
import type { ForwardPromptSelection } from '../impl/forward.ts'
import { localChildRegistry } from './registries.ts'

export interface BusyChildFollowUp {
  readonly childId: string
  readonly targetAgentId: string
  readonly senderSessionId: string
  readonly sourceKind: 'user' | 'agent-message'
  readonly messageId?: string
}

export interface AgentMessageForwardHost {
  isBusy(dshSessionId: string, agentId: string): boolean
  canReplace?(dshSessionId: string, agentId: string): boolean
  replaceBusyChild?(followUp: BusyChildFollowUp): void
  resolveName?(sender: object, name: string, signal: AbortSignal): Promise<string>
}

export interface SendMessageExecutionLike {
  readonly name: string
  readonly arguments: unknown
  readonly agent?: object
  readonly signal: AbortSignal
}

export type PreToolDecisionLike =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info?: { name: string; code: string; reason?: string } }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason?: string }

/** Admission result for ordinary prompts is `undefined` (existing path). */
export class AgentMessageForward {
  constructor(private readonly host: AgentMessageForwardHost) {}

  admit(options: { sessionId?: string }, selection: ForwardPromptSelection): ChildPromptAdmission | undefined {
    if (selection.kind !== 'prompt' || options.sessionId === undefined) return undefined
    const child = localChildRegistry().get(options.sessionId)
    const source: InteropMessageSource | undefined = selection.source
    if (source?.kind === 'subagent-settled') {
      const settled = typeof source.senderSessionId === 'string' ? localChildRegistry().get(source.senderSessionId) : undefined
      if (settled === undefined || settled.parentSessionId !== options.sessionId) {
        return { kind: 'deny', code: 'not_local_child', message: 'acp-local: settlement target is not the verified parent' }
      }
      // The parent keeps its ordinary chat semantics; only the child has the
      // idle-only follow-up policy and sender-scoped permission policy.
      return undefined
    }
    if (source?.kind === 'agent-message') {
      if (child === undefined || child.residency !== 'live' || typeof source.senderSessionId !== 'string') {
        return { kind: 'deny', code: 'not_local_child', message: 'acp-local: follow-up target is not a live local child' }
      }
      // DSH 0.3.0 delivers a continuable child's FIRST task as an agent-message
      // (`startLocalNamed` → `createAgentMessage`), so this branch — not the
      // `user` one — is what marks the child as prompted. Without it
      // `onInboxInserted` never replaces a busy child and every `send_message`
      // follow-up silently degrades to queueing.
      child.hasPrompted = true
      return { kind: 'allow', childId: child.childId, senderSessionId: source.senderSessionId, sourceKind: 'agent-message' }
    }
    if (child !== undefined && child.residency === 'live') {
      const initial = child.hasPrompted !== true
      child.hasPrompted = true
      return {
        kind: 'allow',
        childId: child.childId,
        senderSessionId: initial ? child.parentSessionId ?? BROWSER_PROMPT_SENDER : BROWSER_PROMPT_SENDER,
        sourceKind: 'user',
      }
    }
    return undefined
  }

  /**
   * Official pre-execute seam. A busy local child is accepted only when its
   * live ACP turn can still be replaced; cancellation happens after the host
   * admits the message, so a rejected send never interrupts the current turn.
   */
  async beforeTool(
    exec: SendMessageExecutionLike,
    next: () => Promise<PreToolDecisionLike>,
  ): Promise<PreToolDecisionLike> {
    if (exec.name !== 'send_message' || exec.agent === undefined || this.host.resolveName === undefined) return next()
    const args = typeof exec.arguments === 'object' && exec.arguments !== null ? exec.arguments as { agent?: unknown } : undefined
    if (typeof args?.agent !== 'string') return next()
    let childId: string
    try {
      childId = await this.host.resolveName(exec.agent, args.agent, exec.signal)
    } catch {
      return next()
    }
    const child = localChildRegistry().get(childId)
    if (child === undefined || !this.isBusy(child)) return next()
    if (this.host.canReplace?.(child.childId, child.targetAgentId) === true) return next()
    const reason = 'turn_in_flight: acp-local child is busy and its current turn cannot be replaced'
    return { kind: 'deny', reason, info: { name: 'AcpLocalChildBusyError', code: 'turn_in_flight', reason } }
  }

  /** Cancel the exact busy child turn after its follow-up entered the host inbox. */
  onInboxInserted(payload: unknown): void {
    const event = payload as { agent?: unknown; message?: { id?: unknown; source?: InteropMessageSource } } | undefined
    const agent = event?.agent
    if (agent === null || typeof agent !== 'object') return
    const child = localChildRegistry().get((agent as { id?: unknown }).id as string)
    if (child === undefined || child.agent !== agent || child.residency !== 'live' || child.hasPrompted !== true) return
    const source = event?.message?.source
    const sourceKind = source?.kind === 'agent-message'
      ? 'agent-message'
      : source?.kind === 'user' || source?.kind === undefined ? 'user' : undefined
    if (sourceKind === undefined) return
    const senderSessionId = sourceKind === 'agent-message' ? source?.senderSessionId : BROWSER_PROMPT_SENDER
    if (typeof senderSessionId !== 'string' || !this.isBusy(child, false)) return
    if (this.host.canReplace?.(child.childId, child.targetAgentId) !== true) return
    const messageId = event?.message?.id
    this.host.replaceBusyChild?.({
      childId: child.childId,
      targetAgentId: child.targetAgentId,
      senderSessionId,
      sourceKind,
      ...(typeof messageId === 'string' ? { messageId } : {}),
    })
  }

  private isBusy(child: { childId: string; targetAgentId: string; agent?: object; residency: string }, includeAgentStatus = true): boolean {
    if (child.residency !== 'live') return false
    const status = (child.agent as { status?: unknown } | undefined)?.status
    return (includeAgentStatus && status === 'running') || this.host.isBusy(child.childId, child.targetAgentId)
  }
}
