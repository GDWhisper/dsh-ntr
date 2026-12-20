/**
 * Durable, privacy-preserving form of the in-memory `AdvisorDeltaCursor`.
 *
 * The delta engine compares rendered message signatures and the normalized
 * diff for equality only. The checkpoint therefore stores SHA-256 digests
 * (not the transcript text or diff body) and reconstructs a usable raw cursor
 * by re-deriving the signatures of today's messages. Any mismatch means the
 * checkpoint is stale: the caller deletes it and rebuilds from a full snapshot.
 */
import { advisorMessageId, advisorMessageSignature, type AdvisorDeltaCursor, type AdvisorMessageLike } from '../impl.ts'
import { advisorDigest } from './advisor-acp-digest.ts'

export interface StoredAdvisorDeltaCursor {
  anchorId: string
  anchorHash: string
  tailHashes: string[]
  /** Null = no normalized diff was sent; otherwise a digest of the trimmed diff. */
  diffHash: string | null
  spentTokens: number
}

function normalizedDiff(text: string | undefined): string {
  return typeof text === 'string' ? text.trim() : ''
}

function digestOf(domain: string, value: string): string {
  return advisorDigest(domain, value)
}

export function digestAdvisorDeltaCursor(cursor: AdvisorDeltaCursor): StoredAdvisorDeltaCursor {
  const diff = normalizedDiff(cursor.diffText)
  return {
    anchorId: cursor.anchorId,
    anchorHash: digestOf('advisor-anchor', cursor.anchorSignature),
    tailHashes: cursor.tailKeys.map(key => digestOf('advisor-tail', key)),
    diffHash: diff === '' ? null : digestOf('advisor-diff', diff),
    spentTokens: cursor.spentTokens,
  }
}

function sameMultiset(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const counts = new Map<string, number>()
  for (const value of left) counts.set(value, (counts.get(value) ?? 0) + 1)
  for (const value of right) {
    const count = counts.get(value) ?? 0
    if (count === 0) return false
    if (count === 1) counts.delete(value)
    else counts.set(value, count - 1)
  }
  return counts.size === 0
}

/** Rebuild a raw cursor from stored digests + today's messages/diff; undefined = rebuild. */
export function restoreAdvisorDeltaCursor(
  stored: StoredAdvisorDeltaCursor,
  input: { messages: readonly AdvisorMessageLike[]; diffText: string | undefined },
): AdvisorDeltaCursor | undefined {
  const anchorIndex = input.messages.findIndex(message => advisorMessageId(message) === stored.anchorId)
  if (anchorIndex < 0) return undefined
  const anchor = input.messages[anchorIndex]!
  const anchorSignature = advisorMessageSignature(anchor)
  if (digestOf('advisor-anchor', anchorSignature) !== stored.anchorHash) return undefined
  const after = input.messages.slice(anchorIndex + 1)
  if (stored.tailHashes.length > after.length) return undefined
  const tailMessages = after.slice(0, stored.tailHashes.length)
  const tailKeys = tailMessages.map(advisorMessageSignature)
  if (!sameMultiset(tailKeys.map(key => digestOf('advisor-tail', key)), stored.tailHashes)) return undefined

  const currentDiff = normalizedDiff(input.diffText)
  const currentDiffHash = currentDiff === '' ? null : digestOf('advisor-diff', currentDiff)
  // The delta planner only asks whether the normalized diff changed. If it did,
  // any non-equal placeholder is equivalent because only the NEW diff is sent.
  const diffText = currentDiffHash === stored.diffHash
    ? input.diffText
    : currentDiff === '' ? 'previous advisor workspace diff differed' : undefined
  return {
    anchorId: stored.anchorId,
    anchorSignature,
    tailKeys,
    diffText,
    spentTokens: stored.spentTokens,
  }
}
