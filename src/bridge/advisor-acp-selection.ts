/**
 * Candidate ordering and binding fingerprints for the ACP advisor channel.
 * Kept apart from the runner so its size stays under the repo's file-size
 * warning line; the logic is pure and uses no bridge state beyond the lock.
 */
import type { AdvisorRunKind } from '../impl.ts'
import type { AcpAdvisorSettings } from '../protocol.ts'
import type { AdvisorSessionLike, AdvisorState } from './advisor-types.ts'
import { advisorDigest } from './advisor-acp-digest.ts'

export interface AcpCandidate {
  agentId: string
  model: string
}

function candidateKey(candidate: AcpCandidate): string {
  return `${candidate.agentId}\u0000${candidate.model}`
}

export function advisorReviewedSessionId(session: AdvisorSessionLike): string | undefined {
  return typeof session.id === 'string' && session.id !== '' ? session.id : undefined
}

/** Whether a restored binding still names one of today's configured candidates. */
export function advisorCandidateConfigured(settings: AcpAdvisorSettings, agentId: string, model: string): boolean {
  if (settings.acp?.agentId === agentId && settings.acp.model === model) return true
  return settings.acpFallbacks.some(candidate => candidate.agentId === agentId && candidate.model === model)
}

/** Configured order, with the session's pinned fallback candidate moved to the front. */
export function advisorCandidateChain(settings: AcpAdvisorSettings, state: AdvisorState, preferred?: AcpCandidate): AcpCandidate[] {
  const primary = settings.acp
  if (primary?.agentId === undefined || primary.model === undefined) return []
  const refs: AcpCandidate[] = [{ agentId: primary.agentId, model: primary.model }]
  for (const ref of settings.acpFallbacks) refs.push({ agentId: ref.agentId, model: ref.model })
  const seen = new Set<string>()
  const unique = refs.filter(ref => {
    const key = candidateKey(ref)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (state.acpLock !== undefined) {
    const locked = { agentId: state.acpLock.agentId, model: state.acpLock.model }
    const lockKey = candidateKey(locked)
    // The lock keeps its candidate first, but does not drop the candidates
    // before it: if the locked one becomes unavailable, the full configured
    // chain must still be reachable (otherwise a dead fallback locks the room).
    return [locked, ...unique.filter(ref => candidateKey(ref) !== lockKey)]
  }
  if (preferred !== undefined) {
    const preferredKey = candidateKey(preferred)
    const index = unique.findIndex(ref => candidateKey(ref) === preferredKey)
    if (index > 0) return [unique[index]!, ...unique.slice(0, index), ...unique.slice(index + 1)]
  }
  return unique
}

/** Everything that makes reusing the bound conversation semantically wrong when changed. */
export function advisorBindingFingerprint(input: {
  candidate: AcpCandidate
  effortKey: string | null
  settings: AcpAdvisorSettings
  kind: AdvisorRunKind
  cwd: string | undefined
  sessionKind: 'native' | 'ntr' | 'none' | undefined
  definition: unknown
}): string {
  // A digest, not the raw JSON: the definition carries env/args that must stay
  // out of the state file. The hash is the whole equality contract.
  return advisorDigest('advisor-binding-fingerprint', JSON.stringify([
    input.candidate.agentId,
    input.candidate.model,
    input.effortKey,
    input.settings.mode,
    input.settings.interventionMode,
    input.kind === 'consult' ? 'consult' : 'review',
    input.cwd ?? null,
    input.sessionKind ?? null,
    input.definition ?? null,
  ]))
}
