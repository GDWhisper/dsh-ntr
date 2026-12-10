/**
 * Client-side plan extraction and immutable state patching for `session/update`
 * batches and `session/meta` / `session/reset` frames.
 *
 * Kept apart from `src/client/store.ts` so that file stays comfortably inside
 * the size ratchet while supporting both standard ACP `plan` notifications and
 * Antigravity `update_steps` tool calls.
 */

import type { AcpPlanEntry, ChatSessionView, SessionView } from '../../protocol.ts'
import { extractPlanFromToolUpdate, isPlanToolName, normalizePlanEntries } from '../../protocol.ts'
import type { LiveToolCallIndex } from './live-tools.ts'

function isDetachedWorkerUpdate(update: Record<string, unknown>): boolean {
  const meta = update._meta
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return false
  const parentId = (meta as Record<string, unknown>)['codebuddy.ai/parentToolCallId']
  return typeof parentId === 'string' && parentId.trim() !== ''
}

function samePlanEntries(a: readonly AcpPlanEntry[] | undefined, b: readonly AcpPlanEntry[] | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]
    const y = b[i]
    if (x?.content !== y?.content || x?.status !== y?.status || x?.priority !== y?.priority || x?.rawStatus !== y?.rawStatus) {
      return false
    }
  }
  return true
}

/**
 * Extract the latest normalized plan snapshot from a coalesced `session/update`
 * batch, or `undefined` when nothing in the batch changed the plan.
 */
export function planOfBatch(
  items: ReadonlyArray<{ update: unknown }>,
  sessionId: string,
  liveTools?: LiveToolCallIndex,
): AcpPlanEntry[] | undefined {
  let latest: AcpPlanEntry[] | undefined
  for (const item of items) {
    const update = item.update as Record<string, unknown> | undefined
    if (update === undefined || typeof update !== 'object' || update === null) continue
    if (isDetachedWorkerUpdate(update)) continue
    const kind = update.sessionUpdate
    if (kind === 'plan') {
      latest = normalizePlanEntries(update.entries)
      continue
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const callId = typeof update.toolCallId === 'string' ? update.toolCallId.trim() : ''
      const knownCall = callId !== '' ? liveTools?.byAcpSession(sessionId, callId) : undefined
      const known = knownCall !== undefined && (isPlanToolName(knownCall.tool) || isPlanToolName(knownCall.title))
      const extracted = extractPlanFromToolUpdate(update, known)
      if (extracted?.entries !== undefined) latest = extracted.entries
    }
  }
  return latest
}

/** Patch `plan` onto the matching `ChatSessionView` row without copying when unchanged. */
export function withSessionPlan(
  sessions: ChatSessionView[],
  sessionId: string,
  plan: AcpPlanEntry[] | undefined,
): ChatSessionView[] {
  const index = sessions.findIndex(s => s.sessionId === sessionId)
  if (index === -1) return sessions
  const current = sessions[index]
  if (current === undefined || samePlanEntries(current.plan, plan)) return sessions
  const updated: ChatSessionView = { ...current }
  if (plan === undefined) delete updated.plan
  else updated.plan = plan
  const next = [...sessions]
  next[index] = updated
  return next
}

/** Patch `plan` onto the matching `SessionView` row without copying when unchanged. */
export function withLiveSessionPlan(
  sessions: SessionView[],
  sessionId: string,
  plan: AcpPlanEntry[] | undefined,
): SessionView[] {
  const index = sessions.findIndex(s => s.sessionId === sessionId)
  if (index === -1) return sessions
  const current = sessions[index]
  if (current === undefined || samePlanEntries(current.plan, plan)) return sessions
  const updated: SessionView = { ...current }
  if (plan === undefined) delete updated.plan
  else updated.plan = plan
  const next = [...sessions]
  next[index] = updated
  return next
}
