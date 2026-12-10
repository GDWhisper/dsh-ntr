/**
 * The prompt-slot claim used by every entry that is about to send a
 * `session/prompt` (chat, `/acp`, resume).
 *
 * WHY the bounded wait: `onAbort` finishes OUR stream the moment the user hits
 * stop, but the cancel is a notification the agent may not have processed yet.
 * A prompt sent into that window is a second concurrent `session/prompt` on the
 * same session — forbidden by the protocol and rejected (or worse, mishandled)
 * by the agent. Waiting turns a protocol error into a short delay.
 *
 * The gate is {@link LiveSession.turnSlot} — the host prompt slot plus the
 * settle promise — NOT {@link LiveSession.running}: an ambient turn keeps
 * `running` true for the whole drain while its prompt slot is already free, so
 * `running` would refuse every message the user sends during a background task.
 *
 * Extracted from `agent-bridge.ts` (P5 split) as a pure function of the session
 * and the settle window; the bridge keeps its public `claimTurn` delegate.
 */
import type { LiveSession } from './live-session.ts'
import { hasPromptSlot, isSettling } from './session-lifecycle.ts'

/** Whether the slot was claimed, and why not when it was not. */
export type TurnClaim = { ok: true } | { ok: false; reason: 'busy' | 'unsettled' }

/**
 * Claim one turn's prompt slot, waiting (bounded by `turnSettleMs`) for a
 * predecessor the agent has not finished yet.
 */
export async function claimTurnSlot(session: LiveSession, turnSettleMs: number): Promise<TurnClaim> {
  if (hasPromptSlot(session)) return { ok: false, reason: 'busy' }
  const pending = session.turnSlot?.promise
  if (pending === undefined) return { ok: true }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      pending,
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, turnSettleMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  // The agent never acknowledged: sending now would start a concurrent turn,
  // so report it honestly instead of handing the agent two prompts at once.
  if (isSettling(session)) return { ok: false, reason: 'unsettled' }
  // Re-checked after the wait: another turn may have claimed the slot while
  // this one was waiting on the gate.
  if (hasPromptSlot(session)) return { ok: false, reason: 'busy' }
  return { ok: true }
}
