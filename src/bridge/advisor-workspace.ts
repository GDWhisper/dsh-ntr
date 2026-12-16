/**
 * Workspace-visibility helpers for advisor reviews.
 *
 * Kept separate from the service so the safety checks stay small and directly
 * testable: the NTR guard compares the post-review session counters with the
 * snapshot taken before the ACP attempt, and a changed workspace is announced
 * instead of silently letting the advisor edit files.
 */

import type { EventHub } from '../impl.ts'
import type { AdvisorState } from './advisor-types.ts'

/** R13 visibility hardening: a workspace diff between the before/after snapshots is perceptible. */
export function emitAdvisorWorkspaceChanged(
  hub: EventHub,
  summary: string,
  candidate: { agentId: string; model: string },
): void {
  try {
    hub.broadcast({
      type: 'agent/notice',
      agentId: 'advisor',
      level: 'error',
      text: `顾问改动了工作区：${summary} [${candidate.agentId}/${candidate.model}]`,
    })
  } catch { /* logging must never break a review */ }
}

/** NTR: the reviewed session had no concurrent activity since the ACP attempt began. */
export function ntrWorkspaceQuiet(
  state: AdvisorState,
  snapshot: { tools: number; epoch: number; lastEndTurn?: number; lastEndKind?: 'completed' | 'other' },
): boolean {
  return state.ntrActiveTurn === undefined
    && (state.ntrTools ?? 0) === snapshot.tools
    && (state.ntrUserEpoch ?? 0) === snapshot.epoch
    && state.ntrLastEnd?.turn === snapshot.lastEndTurn
    && state.ntrLastEnd?.kind === snapshot.lastEndKind
}
