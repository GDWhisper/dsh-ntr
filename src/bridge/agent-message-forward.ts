/** Phase 1 follow-up admission: idle local children only, never a busy queue. */
import type { ChildPromptAdmission, InteropMessageSource } from '../impl/interop-contract.ts'
import { BROWSER_PROMPT_SENDER } from '../impl/interop-contract.ts'
import type { ForwardPromptSelection } from '../impl/forward.ts'
import { localChildRegistry } from './registries.ts'

export interface AgentMessageForwardHost {
  isBusy(dshSessionId: string, agentId: string): boolean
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
      if (this.isBusy(child, false)) {
        return { kind: 'deny', code: 'turn_in_flight', message: 'turn_in_flight: acp-local child is busy; follow-up was not queued' }
      }
      return { kind: 'allow', childId: child.childId, senderSessionId: source.senderSessionId, sourceKind: 'agent-message' }
    }
    if (child !== undefined && child.residency === 'live') {
      if (child.hasPrompted === true && this.isBusy(child, false)) {
        return { kind: 'deny', code: 'turn_in_flight', message: 'turn_in_flight: acp-local child is busy; follow-up was not queued' }
      }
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
   * Official pre-execute seam: deny before `send_message` accepts a durable
   * steer. This check is not atomic with the later send; prompt admission is
   * the defense-in-depth path and reports that race honestly if it occurs.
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
    if (child === undefined) return next()
    if (!this.isBusy(child)) return next()
    const reason = 'turn_in_flight: acp-local child is busy; follow-up was not queued'
    return { kind: 'deny', reason, info: { name: 'AcpLocalChildBusyError', code: 'turn_in_flight', reason } }
  }

  private isBusy(child: { childId: string; targetAgentId: string; agent?: object; residency: string }, includeAgentStatus = true): boolean {
    if (child.residency !== 'live') return false
    const status = (child.agent as { status?: unknown } | undefined)?.status
    return (includeAgentStatus && status === 'running') || this.host.isBusy(child.childId, child.targetAgentId)
  }
}
