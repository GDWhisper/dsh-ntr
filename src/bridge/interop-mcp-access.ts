import { sessionAgentPreset } from '../impl.ts'
import type { AcpAgentDef } from '../protocol.ts'
import { ACP_PRESET_ID } from './state-paths.ts'
import type { InteropCallerBinding, InteropTokenStore } from './interop-mcp-tokens.ts'

export interface InteropInboxMessageLike {
  readonly id: string
  readonly source?: {
    readonly kind?: unknown
    readonly senderSessionId?: unknown
    readonly stopReason?: unknown
    readonly summary?: unknown
  }
  readonly content?: unknown
}

export interface InteropAgentInboxLike {
  readonly nextStep: readonly InteropInboxMessageLike[]
  readonly nextTurn: readonly InteropInboxMessageLike[]
  remove(messageId: string): boolean
  append?(target: 'next-turn' | 'next-step', message: InteropInboxMessageLike): void
}

/** Minimal structural view of a live DSH `Agent` needed for access checks. */
export interface InteropCallerAgentLike {
  readonly id: string
  readonly disposed?: boolean
  readonly status?: unknown
  readonly session?: {
    readonly id?: string
    readonly events?: readonly unknown[]
    readonly seq?: number
    eventAt?(seq: number): unknown
    snapshotEvents?(): readonly unknown[]
    readonly header?: {
      readonly origin?: unknown
      readonly agentPreset?: unknown
      readonly cwd?: unknown
    }
  }
  readonly inbox?: InteropAgentInboxLike
  send?(message: InteropInboxMessageLike, target: 'next-turn' | 'next-step', wakeup: boolean): void
}

export interface InteropDescendantEntry {
  readonly id: string
  readonly kind?: string
  readonly mode?: string
  readonly label?: string
  readonly name?: string
  readonly activity?: string
  readonly status?: string
  readonly parentId?: string
  readonly depth?: number
}

export interface InteropMcpAccessHost {
  readonly tokens: InteropTokenStore
  defOf(agentId: string): Pick<AcpAgentDef, 'id' | 'allowChatDelegate'> | undefined
  getAgent(dshSessionId: string): InteropCallerAgentLike | undefined
  /** Live on-demand advisor flag for a token's bound chat session. */
  advisorActive?(binding: InteropCallerBinding): boolean
  isRootAgent?(agent: InteropCallerAgentLike): boolean
  resolveName?(callerAgent: InteropCallerAgentLike, targetName: string, signal: AbortSignal): Promise<string>
  listDescendants?(callerAgentId: string, signal?: AbortSignal): Promise<readonly InteropDescendantEntry[]>
}

export type InteropAccessResult =
  | { ok: true; binding: InteropCallerBinding; callerAgent: InteropCallerAgentLike }
  | { ok: false; code: 'unauthorized' | 'delegate_disabled' | 'caller_unavailable' | 'not_root'; reason: string }

export type InteropTargetResolution =
  | { ok: true; targetId: string }
  | { ok: false; reason: string }

/**
 * Real-time authorization gate evaluated on every MCP `tools/call` (never cached
 * from `session/new` time): verifies token validity, `allowChatDelegate === true`,
 * live non-disposed host `Agent`, root (`origin !== 'subagent'`), `acp` preset, and
 * `subagents.rootOf(callerAgent) === callerAgent`.
 */
export class InteropMcpAccessGate {
  constructor(private readonly host: InteropMcpAccessHost) {}

  /** Fast HTTP-level bearer check before dispatching `initialize` / `tools/list` / `tools/call`. */
  authenticateToken(rawToken: string | undefined): boolean {
    const binding = this.host.tokens.resolve(rawToken)
    if (binding === undefined) return false
    if (this.host.defOf(binding.agentId)?.allowChatDelegate === true) return true
    return this.host.advisorActive?.(binding) === true
  }

  /**
   * Real-time caller authorization shared by every tool (token, live root
   * agent, ACP preset, optional root-tree check); feature gates such as
   * `allowChatDelegate` or advisor mode are checked by the caller/tool.
   */
  authorizeCaller(rawToken: string | undefined, requireRoot = false): InteropAccessResult {
    const binding = this.host.tokens.resolve(rawToken)
    if (binding === undefined) {
      return { ok: false, code: 'unauthorized', reason: 'interop: caller token is missing, expired, or revoked' }
    }
    if (this.host.defOf(binding.agentId) === undefined) {
      return { ok: false, code: 'delegate_disabled', reason: `interop: agent "${binding.agentId}" is not configured` }
    }
    const callerAgent = this.host.getAgent(binding.callerDshSessionId)
    if (callerAgent === undefined || callerAgent.disposed === true) {
      return { ok: false, code: 'caller_unavailable', reason: 'interop: caller chat session is no longer active' }
    }
    const header = callerAgent.session?.header
    if (header?.origin === 'subagent') {
      return { ok: false, code: 'not_root', reason: 'interop: subagent sessions are not permitted to call interop tools' }
    }
    if (sessionAgentPreset(callerAgent.session) !== ACP_PRESET_ID) {
      return { ok: false, code: 'not_root', reason: 'interop: caller session is not running the ACP preset' }
    }
    if (requireRoot && this.host.isRootAgent !== undefined && !this.host.isRootAgent(callerAgent)) {
      return { ok: false, code: 'not_root', reason: 'interop: caller agent is not the root of a session tree' }
    }
    return { ok: true, binding, callerAgent }
  }

  /** Full delegate-tool authorization (kept for the delegate tools' own gate). */
  authorizeCall(rawToken: string | undefined, requireRoot = false): InteropAccessResult {
    const result = this.authorizeCaller(rawToken, requireRoot)
    if (!result.ok) return result
    if (this.host.defOf(result.binding.agentId)?.allowChatDelegate !== true) {
      return { ok: false, code: 'delegate_disabled', reason: `interop: chat delegation is disabled for agent "${result.binding.agentId}"` }
    }
    return result
  }

  /**
   * Resolve a target subagent name/id inside `callerAgent`'s tree and confirm
   * tree ownership via `listDescendants` when available.
   */
  async resolveOwnedChild(
    callerAgent: InteropCallerAgentLike,
    targetName: string,
    signal: AbortSignal,
  ): Promise<InteropTargetResolution> {
    if (this.host.resolveName === undefined) {
      return { ok: false, reason: 'interop: host subagent name resolution is unavailable' }
    }
    let targetId: string
    try {
      targetId = await this.host.resolveName(callerAgent, targetName, signal)
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
    if (this.host.listDescendants !== undefined) {
      let descendants: readonly InteropDescendantEntry[]
      try {
        descendants = await this.host.listDescendants(callerAgent.id, signal)
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
      if (!descendants.some(entry => entry.id === targetId)) {
        return { ok: false, reason: `interop: target "${targetName}" does not belong to caller session tree` }
      }
    }
    return { ok: true, targetId }
  }
}

export interface InteropAccessContextHost {
  readonly tokens: InteropTokenStore
  defOf(agentId: string): Pick<AcpAgentDef, 'id' | 'allowChatDelegate'> | undefined
  getCtxService(name: string): unknown
  /** Live on-demand advisor flag for a token's bound chat session. */
  advisorActive?(binding: InteropCallerBinding): boolean
  probeSubagents(): {
    rootOf?(caller: unknown): unknown
    resolveName?(caller: unknown, targetName: string, signal?: AbortSignal): Promise<string>
    listDescendants?(rootSessionId: string, signal?: AbortSignal): Promise<readonly InteropDescendantEntry[]>
  } | undefined
}

/** Build an {@link InteropMcpAccessGate} backed by live Cordis host probes. */
export function createInteropAccessGate(host: InteropAccessContextHost): InteropMcpAccessGate {
  return new InteropMcpAccessGate({
    tokens: host.tokens,
    defOf: agentId => host.defOf(agentId),
    ...(host.advisorActive === undefined ? {} : { advisorActive: binding => host.advisorActive?.(binding) === true }),
    getAgent: dshSessionId => {
      const agents = host.getCtxService('agents') as { get?(id: string): unknown } | undefined
      return agents?.get?.(dshSessionId) as InteropCallerAgentLike | undefined
    },
    isRootAgent: agent => {
      const subagents = host.probeSubagents()
      if (typeof subagents?.rootOf !== 'function') return false
      try { return subagents.rootOf(agent) === agent } catch { return false }
    },
    resolveName: (callerAgent, targetName, signal) => {
      const subagents = host.probeSubagents()
      if (typeof subagents?.resolveName !== 'function') {
        throw new Error('interop: host subagent name resolution is unavailable')
      }
      return subagents.resolveName(callerAgent, targetName, signal)
    },
    listDescendants: (callerAgentId, signal) => {
      const subagents = host.probeSubagents()
      if (typeof subagents?.listDescendants !== 'function') return Promise.resolve([])
      return subagents.listDescendants(callerAgentId, signal)
    },
  })
}
