/** Local continuable ACP child provider (Phase 1 hybrid delegation). */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent'
import { delegateLabel } from '../impl.ts'
import type { DelegateChoiceSet } from '../impl.ts'

/** Local-continuable provider registration name. */
export const ACP_LOCAL_SUBAGENT_PROVIDER = 'acp-local'

/**
 * DSH 0.2.2 `ContinuableCreateRequest`, restated field for field.
 *
 * 0.3.0 deleted `ContinuableCreateRequest` / `ContinuableCreateSpec` and
 * `prepareContinuable` itself in favor of `readonly continuable?: true`, but
 * legacy hosts still call the method, so the 0.2.2 shapes live here instead of
 * being imported from the host package. `SessionId` / `Agent` / `SessionEvent`
 * still come from the host packages, so only the two deleted interfaces are
 * hand-copied; both stay file-local because nothing outside this provider uses
 * them (declaration emit re-declares them unexported).
 */
interface LegacyContinuableCreateRequest {
  /** Absolute initial directory captured before provider preparation. */
  readonly cwd: string
  /** The reserved durable child session id, for provider diagnostics. */
  readonly sessionId: SessionId
  /** The delegating parent agent whose history a seeding provider reads. */
  readonly parent: Agent
  /** Caller cancellation, which owns preparation only until the manager accepts the initial prompt. */
  readonly signal: AbortSignal
}

/** DSH 0.2.2 `ContinuableCreateSpec`; this provider always answers a fresh `{}`. */
interface LegacyContinuableCreateSpec {
  /** Completed-turn prefix of the parent's log to seed the child session with. */
  readonly seed?: readonly SessionEvent[]
}

/** Encode the ACP target and explicit choices in the host's durable label carrier. */
export function acpLocalDelegateLabel(agentId: string, task: string, choices: import('../impl.ts').DelegateChoiceSet): string {
  return delegateLabel(agentId, task, choices)
}

const LOCAL_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: true,
  outputSchema: false,
  depthLimit: false,
})

/**
 * The provider contributes creation data only. DSH owns the child Agent,
 * prompt, settlement, interrupt, capacity and cold resume; NTR binds the ACP
 * route from the durable descriptor at `agent/created`.
 */
export class AcpLocalSubagentProvider implements SubagentProvider {
  readonly name = ACP_LOCAL_SUBAGENT_PROVIDER
  readonly capabilities = LOCAL_CAPABILITIES
  readonly inheritsParentContext = false
  /**
   * DSH 0.3.0 replaced `prepareContinuable` with this declaration: its
   * `registerProvider` throws `UNSUPPORTED_CAPABILITY` for a provider with
   * neither `start` nor `continuable`, which would roll BOTH providers back
   * in `wireSubagentProvider` and kill `acp_delegate` outright.
   */
  readonly continuable = true as const

  /** Legacy (0.2.2) hosts still call this; 0.3.0 only reads `continuable`. */
  async prepareContinuable(request: LegacyContinuableCreateRequest): Promise<LegacyContinuableCreateSpec> {
    request.signal.throwIfAborted()
    // Phase 1 is deliberately fresh. Parent-history handoff is Phase 2.
    return {}
  }
}
