/**
 * Coordinates `subagent-settled` inbox arrivals for root NTR sessions:
 * 1. When a `delegate_task(wait=true)` / `wait_task` call is actively waiting on
 *    that child, consumes and removes the `subagent-settled` message on arrival
 *    so the parent is never woken or interrupted twice.
 * 2. When the root NTR session is still executing its current turn (`running`
 *    or active turn stream), moves `subagent-settled` from `next-step` to
 *    `next-turn` so `ReactLoopAgent.turn` finishes its current turn cleanly
 *    without triggering `reclaimChatPrompt` (`session/cancel`), then auto-starts
 *    the next turn with the settlement notice.
 *
 * WHY THE PARENT MUST BE A ROOT NTR SESSION: the move is not free. `next-step`
 * is what a running host turn actually reads, and it is also the ONLY wakeup
 * source of `wait_agent` (`dsh-tool-subagent-control` · `waitForInput` resolves
 * on a new `agent.inbox.nextStep` id and ignores `nextTurn`). Deferring a notice
 * that a native chat turn is waiting for therefore parks it in a list nothing
 * reads until that turn ends: `wait_agent` stays blocked until its own timeout,
 * and the settlement only reaches the model once the current turn is over and
 * the next one begins. A plain chat session also has nothing to protect — its
 * `agent/pre-step` accepts `subagent-settled` and its loop consumes the notice
 * as an ordinary step message, so an immediate `next-step` steering is delivered
 * at the next step boundary and cancels nothing. NTR is the opposite case: the
 * preset guard deliberately lets the verified settlement through (see
 * `isVerifiedInteropMessage` in `presets/acp/acp-guard.mjs`), so it reaches
 * `AcpLlmAdapter` at that step boundary, is not a tool continuation, and is
 * forwarded as a fresh prompt while the agent's ACP turn is still in flight —
 * `claimTurn` answers `busy` and the turn is reclaimed with `session/cancel`.
 * That interruption is exactly what step 2 exists to avoid.
 */
import { sessionAgentPreset } from '../impl.ts'
import type { InteropCallerAgentLike, InteropInboxMessageLike } from './interop-mcp-access.ts'
import { localChildRegistry } from './registries.ts'
import { ACP_PRESET_ID } from './state-paths.ts'

export interface ExtractedSettledContent {
  readonly stopReason: string
  readonly text: string
}

export interface SettlementDeferralHost {
  consumeWaiting(parentSessionId: string, childId: string, message: InteropInboxMessageLike): boolean
  isTurnActive(dshSessionId: string): boolean
  ownsChild?(parentSessionId: string, childId: string): boolean
}

function textBlocksOf(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const out: string[] = []
  for (const item of content) {
    if (item === null || typeof item !== 'object') continue
    const block = item as { type?: unknown; text?: unknown }
    if (block.type === 'text' && typeof block.text === 'string') out.push(block.text)
  }
  return out
}

/** Extract `{ stopReason, text }` from a host-generated `subagent-settled` message. */
export function extractSettledContent(message: InteropInboxMessageLike): ExtractedSettledContent {
  const stopReason = typeof message.source?.stopReason === 'string' && message.source.stopReason !== ''
    ? message.source.stopReason
    : 'completed'
  const texts = textBlocksOf(message.content)
  const closingIdx = texts.indexOf('Its closing message:')
  if (closingIdx >= 0) {
    return { stopReason, text: texts.slice(closingIdx + 1).join('\n') }
  }
  if (
    texts.includes('It left no closing message.')
    || texts.includes('It sent you a message just before finishing, so its closing message is omitted.')
  ) {
    return { stopReason, text: '' }
  }
  return { stopReason, text: texts.length > 1 ? texts.slice(1).join('\n') : (texts[0] ?? '') }
}

/**
 * Listens on `agent/inbox/inserted` and handles wait-mode consumption plus
 * `next-step` -> `next-turn` deferral for active root NTR sessions.
 */
export class SettlementDeferral {
  constructor(private readonly host: SettlementDeferralHost) {}

  onInboxInserted(payload: unknown): void {
    if (payload === null || typeof payload !== 'object') return
    const event = payload as { agent?: unknown; message?: unknown }
    const agent = event.agent as InteropCallerAgentLike | undefined
    const message = event.message as InteropInboxMessageLike | undefined
    if (agent === undefined || typeof agent.id !== 'string' || agent.inbox === undefined || typeof agent.send !== 'function') return
    if (message === undefined || typeof message.id !== 'string') return

    const source = message.source
    if (source?.kind !== 'subagent-settled' || typeof source.senderSessionId !== 'string') return
    const childId = source.senderSessionId

    // Only act for verified root NTR sessions owning this child (never for child sessions).
    if (localChildRegistry().has(agent.id)) return
    const registered = localChildRegistry().get(childId)
    const verifiedParent = registered?.parentSessionId === agent.id || this.host.ownsChild?.(agent.id, childId) === true
    if (!verifiedParent) return

    // 1. If a `wait=true` / `wait_task` call is actively waiting, consume immediately
    // regardless of whether the host steered (`nextStep`) or queued (`nextTurn`).
    if (this.host.consumeWaiting(agent.id, childId, message)) {
      agent.inbox.remove(message.id)
      return
    }

    // `agent/inbox/inserted` carries no `target` field (`dsh-agent` / `dsh-agent-loop`):
    // membership in `inbox.nextStep` proves it entered `next-step` and naturally prevents
    // re-entrancy when `agent.send(message, 'next-turn', true)` fires the event again.
    if (!agent.inbox.nextStep.some(item => item.id === message.id)) return

    // 2. If root session A is still running its host turn (including continuation steps),
    // move `subagent-settled` to `next-turn` so A is not cancelled mid-turn.
    // Only a root NTR session needs this, and only there is it safe: a plain chat
    // session would just have the notice parked in a list its running turn never
    // reads (see the class doc). The preset can only be picked before a session's
    // first turn (`agent-preset/locked` afterwards), and `SessionLogLike` folds
    // `agent-preset/selected` over the creation header, so that pre-first-turn
    // choice is what this read sees.
    if (sessionAgentPreset(agent.session) !== ACP_PRESET_ID) return
    const rootRunning = agent.status === 'running' || this.host.isTurnActive(agent.id)
    if (!rootRunning) return
    if (!agent.inbox.remove(message.id)) return
    try {
      agent.send(message, 'next-turn', true)
    } catch {
      const alreadyQueued = agent.inbox.nextTurn.some(m => m.id === message.id)
        || agent.inbox.nextStep.some(m => m.id === message.id)
      if (!alreadyQueued) {
        try { agent.inbox.append?.('next-turn', message) } catch { /* inbox unavailable */ }
      }
    }
  }
}
