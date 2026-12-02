/** Pure contracts for the Phase 1 ACP local-continuable child bridge. */

/** The minimal verified-child identity shared with the runtime registry. */
export interface LocalChildIdentity {
  readonly parentSessionId?: string
  readonly residency: 'live' | 'disposed'
  readonly agent?: object
}

/** The two host-authored message kinds Phase 1 admits for a verified local child. */
export type InteropMessageKind = 'agent-message' | 'subagent-settled'

/** Durable sender attribution carried by DSH continuation messages. */
export interface InteropMessageSource {
  readonly kind?: string
  readonly senderSessionId?: string
}

/** Sender identity used for browser/host user prompts that are not the delegating parent Agent. */
export const BROWSER_PROMPT_SENDER = 'user'

/** One admitted child prompt and the sender whose policy applies to it. */
export type ChildPromptAdmission =
  | {
      readonly kind: 'allow'
      readonly childId: string
      readonly senderSessionId: string
      readonly sourceKind: 'user' | 'agent-message'
    }
  | { readonly kind: 'deny'; readonly code: 'turn_in_flight' | 'not_local_child'; readonly message: string }

/** Whether a host continuation message may pass the ACP preset's source whitelist. */
export function interopMessageAllowed(
  targetSessionId: string | undefined,
  source: InteropMessageSource | undefined,
  targetAgent: object | undefined,
  children: ReadonlyMap<string, LocalChildIdentity>,
): boolean {
  if (targetSessionId === undefined || source?.kind === undefined) return false
  const senderSessionId = source.senderSessionId
  if (senderSessionId === undefined) return false
  if (source.kind === 'agent-message') {
    const child = children.get(targetSessionId)
    return child !== undefined && child.residency === 'live' && child.agent === targetAgent
  }
  if (source.kind === 'subagent-settled') {
    const child = children.get(senderSessionId)
    return child !== undefined && child.parentSessionId === targetSessionId
  }
  return false
}

/** Sender attribution for one forwarded prompt; absent for ordinary user input. */
export function promptSourceOf(message: { source?: InteropMessageSource }): InteropMessageSource | undefined {
  return message.source
}
