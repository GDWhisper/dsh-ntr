/** Local continuable ACP child provider (Phase 1 hybrid delegation). */
import type { ContinuableCreateRequest, ContinuableCreateSpec, SubagentProvider } from '@deepseek-ai/dsh-subagent'
import { delegateLabel } from '../impl.ts'
import type { DelegateChoiceSet } from '../impl.ts'

/** Local-continuable provider registration name. */
export const ACP_LOCAL_SUBAGENT_PROVIDER = 'acp-local'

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

  async prepareContinuable(request: ContinuableCreateRequest): Promise<ContinuableCreateSpec> {
    request.signal.throwIfAborted()
    // Phase 1 is deliberately fresh. Parent-history handoff is Phase 2.
    return {}
  }
}
