/**
 * Incremental prompts for a reused ACP advisor session (pure half).
 *
 * A binding is anchored on the last committed host message id sent in the
 * previous review. The next review sends only the id-bearing messages after
 * that anchor plus the NTR uncommitted tail that actually changed. Tail
 * messages have no stable id: they are matched by rendered content signature
 * and, once committed, replaced by a one-line accounting hint rather than
 * repeated verbatim. Every failure mode asks the runner to discard the session
 * and rebuild from a full snapshot — this module never guesses about a cursor
 * that no longer matches.
 */
import {
  advisorContextBudgetTokens,
  buildAdvisorTranscript,
  estimateAdvisorTokens,
  type AdvisorMessageLike,
} from './advisor-transcript.ts'

export interface AdvisorDeltaCursor {
  /** Last committed host message id included in the last successful prompt. */
  anchorId: string
  /** Content signature of that anchor — a same-id rewrite must reset. */
  anchorSignature: string
  /** Signatures of the uncommitted tail messages shown last time. */
  tailKeys: string[]
  /** Last workspace diff actually sent (raw; undefined = none reported). */
  diffText: string | undefined
  /** Conservative estimate of everything this ACP session has received/sent. */
  spentTokens: number
}

export interface AdvisorDeltaStats {
  included: number
  omitted: number
  diffIncluded: boolean
  imagesIncluded: number
  imagesOmitted: number
}

export type AdvisorDeltaResetReason =
  | 'anchor-missing'
  | 'anchor-changed'
  | 'budget'
  | 'fragment-omitted'

export interface AdvisorDeltaInput {
  messages: readonly AdvisorMessageLike[]
  systemPrompt: string
  note: string
  diffText: string | undefined
  seesImages: boolean
  cursor: AdvisorDeltaCursor
  contextWindow?: number
}

export type AdvisorDeltaPlan =
  | {
    kind: 'delta'
    prompt: string
    cursor: AdvisorDeltaCursor
    stats: AdvisorDeltaStats
    skippedCommitted: number
  }
  | { kind: 'reset'; reason: AdvisorDeltaResetReason }

/** The follow-up framing; the first review's system prompt stays in the session. */
export const ADVISOR_DELTA_PREFACE =
  'This is a follow-up message in the same advisor conversation. Only new material since your previous review is included below; content you already saw is not repeated unless it changed. Continue following the instructions and the required reply format from the start of this conversation.'

/** Tells the advisor a previously sent uncommitted snapshot is no longer current. */
export const ADVISOR_DELTA_DIFF_CLEARED =
  '(No workspace diff is reported this round. Treat any earlier diff snapshot as no longer current.)'

/** Stable-ish id accessor: NTR tail messages deliberately carry no id. */
export function advisorMessageId(message: AdvisorMessageLike): string | undefined {
  const id = (message as { id?: unknown }).id
  return typeof id === 'string' && id !== '' ? id : undefined
}

/**
 * Content signature used to recognise an uncommitted tail message after it is
 * committed to the host transcript (the source/id fields change, the rendered
 * role/content/tool fields do not).
 */
export function advisorMessageSignature(message: AdvisorMessageLike): string {
  const content = Array.isArray(message.content) ? message.content : []
  return JSON.stringify([message.role ?? null, content, message.toolCallId ?? null, message.isError === true])
}

/** Anchor state of a full snapshot: the last id-bearing message + tail after it. */
export function advisorAnchorOf(messages: readonly AdvisorMessageLike[]): {
  anchorId: string
  anchorSignature: string
  tailKeys: string[]
} | undefined {
  let index = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (advisorMessageId(messages[i]!) !== undefined) { index = i; break }
  }
  if (index < 0) return undefined
  const anchor = messages[index]!
  return {
    anchorId: advisorMessageId(anchor)!,
    anchorSignature: advisorMessageSignature(anchor),
    tailKeys: messages.slice(index + 1).map(advisorMessageSignature),
  }
}

/** Cursor after a full snapshot succeeds. undefined = messages carry no ids, so no reuse. */
export function initialAdvisorDeltaCursor(input: {
  messages: readonly AdvisorMessageLike[]
  diffText: string | undefined
  prompt: string
  replyText?: string
  /** Indices the full builder actually kept; omitted middle messages must not become an anchor. */
  includedMessageIndices?: readonly number[]
}): AdvisorDeltaCursor | undefined {
  const included = input.includedMessageIndices === undefined
    ? input.messages
    : (() => {
      const keep = new Set(input.includedMessageIndices)
      return input.messages.filter((_, index) => keep.has(index))
    })()
  const anchor = advisorAnchorOf(included)
  if (anchor === undefined) return undefined
  return {
    ...anchor,
    diffText: input.diffText,
    spentTokens: estimateAdvisorTokens(input.prompt) + estimateAdvisorTokens(input.replyText ?? ''),
  }
}

/** Add the reply text to a cursor after its prompt succeeded. */
export function advanceAdvisorDeltaCursor(cursor: AdvisorDeltaCursor, replyText: string): AdvisorDeltaCursor {
  return { ...cursor, spentTokens: cursor.spentTokens + estimateAdvisorTokens(replyText) }
}

function normalizedDiff(text: string | undefined): string {
  return typeof text === 'string' ? text.trim() : ''
}

export function prepareAdvisorDelta(input: AdvisorDeltaInput): AdvisorDeltaPlan {
  const { messages, cursor } = input
  let anchorIndex = -1
  for (let i = 0; i < messages.length; i += 1) {
    if (advisorMessageId(messages[i]!) === cursor.anchorId) { anchorIndex = i; break }
  }
  if (anchorIndex < 0) return { kind: 'reset', reason: 'anchor-missing' }
  const anchor = messages[anchorIndex]!
  if (advisorMessageSignature(anchor) !== cursor.anchorSignature) {
    return { kind: 'reset', reason: 'anchor-changed' }
  }

  const after = messages.slice(anchorIndex + 1)
  // Multiset: one previously-shown tail message excuses exactly one new
  // occurrence. Equal text at two positions is two messages, not a duplicate.
  const remainingTail = new Map<string, number>()
  for (const key of cursor.tailKeys) remainingTail.set(key, (remainingTail.get(key) ?? 0) + 1)
  const takePreviousTail = (signature: string): boolean => {
    const remaining = remainingTail.get(signature) ?? 0
    if (remaining <= 0) return false
    if (remaining === 1) remainingTail.delete(signature)
    else remainingTail.set(signature, remaining - 1)
    return true
  }
  const toSend: AdvisorMessageLike[] = []
  let skippedCommitted = 0
  for (const message of after) {
    const signature = advisorMessageSignature(message)
    if (advisorMessageId(message) !== undefined) {
      // This body may already have reached the model as last review's
      // uncommitted snapshot. Never repeat it; only account for it.
      if (takePreviousTail(signature)) { skippedCommitted += 1; continue }
      toSend.push(message)
      continue
    }
    if (takePreviousTail(signature)) continue
    toSend.push(message)
  }

  const diffChanged = normalizedDiff(cursor.diffText) !== normalizedDiff(input.diffText)
  let diffForFragment: string | undefined
  if (diffChanged) {
    diffForFragment = normalizedDiff(input.diffText) === ''
      ? ADVISOR_DELTA_DIFF_CLEARED
      : input.diffText
  }
  const transcript = buildAdvisorTranscript({
    messages: toSend,
    systemPrompt: input.systemPrompt,
    note: input.note,
    seesImages: input.seesImages,
    toolNameMessages: messages,
    ...(diffForFragment === undefined ? {} : { diffText: diffForFragment }),
    ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
    scopeToFirstUser: false,
  })
  if (transcript.omitted > 0) return { kind: 'reset', reason: 'fragment-omitted' }

  const preface = [
    ADVISOR_DELTA_PREFACE,
    ...(skippedCommitted > 0
      ? [`${String(skippedCommitted)} committed message(s) were already shown to you in an earlier uncommitted snapshot and are unchanged, so their bodies are not repeated here.`]
      : []),
    ...(toSend.length === 0 ? ['No transcript content changed since your previous review; use the existing context and the note below.'] : []),
  ].join(' ')
  const prompt = `${preface}\n\n${transcript.text}`

  const budget = advisorContextBudgetTokens(input.contextWindow, '')
  if (cursor.spentTokens + estimateAdvisorTokens(prompt) > budget) {
    return { kind: 'reset', reason: 'budget' }
  }

  // The next anchor is the last id-bearing message in the current snapshot.
  let lastBaseIndex = anchorIndex
  for (let i = anchorIndex + 1; i < messages.length; i += 1) {
    if (advisorMessageId(messages[i]!) !== undefined) lastBaseIndex = i
  }
  const lastBase = messages[lastBaseIndex]!
  const nextCursor: AdvisorDeltaCursor = {
    anchorId: advisorMessageId(lastBase)!,
    anchorSignature: advisorMessageSignature(lastBase),
    tailKeys: messages.slice(lastBaseIndex + 1).map(advisorMessageSignature),
    diffText: input.diffText,
    spentTokens: cursor.spentTokens + estimateAdvisorTokens(prompt),
  }
  return {
    kind: 'delta',
    prompt,
    cursor: nextCursor,
    skippedCommitted,
    stats: {
      included: transcript.included,
      omitted: transcript.omitted,
      diffIncluded: transcript.diffIncluded,
      imagesIncluded: transcript.imagesIncluded,
      imagesOmitted: transcript.imagesOmitted,
    },
  }
}
