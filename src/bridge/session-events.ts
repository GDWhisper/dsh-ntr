/**
 * Pure hub-frame builders for session lifecycle events whose payload carries
 * host facts the browser row itself does not expose (the DSH conversation id
 * behind an ACP session).
 */

import type { AcpEvent } from '../protocol.ts'

type SessionClosedReason = Extract<AcpEvent, { type: 'session/closed' }>['reason']

/**
 * Build the `session/closed` frame. `sessionId` is the plugin's ACP session id
 * (the browser row key); `dshSessionId` is added when this session serves a
 * DSH conversation, so the host half can revoke advisor work by its real id
 * instead of mistaking the ACP id for one. Hidden/standalone sessions omit it.
 */
export function sessionClosedEvent(
  session: { sessionId: string; dshSessionId?: string },
  reason: SessionClosedReason,
): Extract<AcpEvent, { type: 'session/closed' }> {
  const base = { type: 'session/closed' as const, sessionId: session.sessionId, reason }
  return session.dshSessionId === undefined ? base : { ...base, dshSessionId: session.dshSessionId }
}
