/**
 * Pure ACP context-compaction helpers (`session.compaction` capability,
 * `compaction_update` / `compaction_summary_chunk` formatting, and `/compact`
 * silent-turn detection). No Node imports, no SDK runtime imports.
 */

const COMPACT_COMMAND_RE = /^\/compact(?:\s|$)/i

/** Whether a user prompt invokes `/compact` (or `/compact <args>`). */
export function isCompactCommand(promptText: string): boolean {
  const trimmed = promptText.trim()
  if (trimmed === '') return false
  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? ''
  return COMPACT_COMMAND_RE.test(firstLine)
}

/**
 * CodeBuddy wraps its engineering-compact record in a fixed XML envelope
 * (`<conversation_history_summary><summary>…</summary></conversation_history_summary>`)
 * and re-wraps the previous record on every new compact, so the tags nest.
 * The envelope is machine packaging, not answer prose: display surfaces strip
 * it while the transcript keeps the raw updates (constraint 29).
 */
const ENVELOPE_TAGS = ['<conversation_history_summary>', '</conversation_history_summary>', '<summary>', '</summary>'] as const
const ENVELOPE_OPEN = '<conversation_history_summary>'

/** Remove every compaction-envelope tag (nested wrappers included), keep the body. */
export function stripCompactionEnvelope(text: string): string {
  let out = text
  for (const tag of ENVELOPE_TAGS) out = out.split(tag).join('')
  return out
}

/** Display projection: a message that IS the envelope shows its body; anything else passes through. */
export function compactionDisplayText(text: string): string {
  return text.trimStart().startsWith(ENVELOPE_OPEN) ? stripCompactionEnvelope(text) : text
}

/** Longest suffix of `text` that is a proper prefix of an envelope tag (a tag split by a chunk boundary). */
function envelopeTagTail(text: string): number {
  let hold = 0
  for (const tag of ENVELOPE_TAGS) {
    for (let len = Math.min(tag.length - 1, text.length); len > hold; len--) {
      if (text.endsWith(tag.slice(0, len))) { hold = len; break }
    }
  }
  return hold
}

/**
 * Streaming envelope stripper for one text segment. Probes the segment's first
 * non-whitespace bytes (leading whitespace is emitted as-is): only a stream
 * that OPENS with the envelope is stripped (ordinary answers pass through
 * untouched); once active, tags are removed even when a chunk boundary splits
 * them, holding back a partial-tag tail until the next chunk completes it.
 * Once active, literal tag look-alikes inside the body are stripped too — a
 * display-surface trade-off; the transcript keeps the raw updates.
 */
export class CompactionEnvelopeFilter {
  private mode: 'probe' | 'strip' | 'off' = 'probe'
  private carry = ''

  feed(chunk: string): string {
    if (this.mode === 'off') return chunk
    this.carry += chunk
    if (this.mode === 'probe') {
      // Whitespace can never be part of a tag: emit it now, probe the rest.
      const rest = this.carry.replace(/^\s+/, '')
      const lead = this.carry.slice(0, this.carry.length - rest.length)
      this.carry = rest
      if (rest.startsWith(ENVELOPE_OPEN)) this.mode = 'strip'
      else if (rest === '' || ENVELOPE_OPEN.startsWith(rest)) return lead
      else {
        this.mode = 'off'
        this.carry = ''
        return lead + rest
      }
      return lead + this.stripCarry()
    }
    return this.stripCarry()
  }

  private stripCarry(): string {
    const cleaned = stripCompactionEnvelope(this.carry)
    const hold = envelopeTagTail(cleaned)
    this.carry = hold === 0 ? '' : cleaned.slice(cleaned.length - hold)
    return hold === 0 ? cleaned : cleaned.slice(0, cleaned.length - hold)
  }

  flush(): string {
    // The held tail is by construction an INCOMPLETE envelope tag — machine
    // packaging, raw kept in the transcript — so segment end drops it instead
    // of emitting a stray half-tag as prose (and never after the zero-output
    // verdict, which a stray tail would contradict).
    this.carry = ''
    this.mode = 'off'
    return ''
  }
}

/** Readable text extracted from a `ContentBlock` or `ContentBlock[]` compaction payload. */
export function compactionContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      const text = compactionContentText(item)
      if (text !== '') parts.push(text)
    }
    return parts.join('\n')
  }
  if (typeof content === 'object' && content !== null) {
    const row = content as Record<string, unknown>
    if (typeof row.text === 'string') return row.text
    if (row.type === 'content' && row.content !== undefined) return compactionContentText(row.content)
  }
  return ''
}

/**
 * Format one `compaction_update` or `compaction_summary_chunk` notification for
 * the host chat stream. Returns `undefined` when nothing new needs emitting
 * (e.g., repeated `in_progress` ticks for the same `compactionId`).
 */
export function formatCompactionNotification(
  update: Record<string, unknown>,
  statuses: Map<string, string>,
): string | undefined {
  const kind = String(update.sessionUpdate ?? '')
  const compactionId = typeof update.compactionId === 'string' ? update.compactionId : ''
  if (kind === 'compaction_summary_chunk') {
    const text = stripCompactionEnvelope(compactionContentText(update.content))
    return text === '' ? undefined : text
  }
  if (kind !== 'compaction_update') return undefined
  const status = typeof update.status === 'string' && update.status !== '' ? update.status : 'unknown'
  const summary = stripCompactionEnvelope(compactionContentText(update.summary))
  const error = typeof update.error === 'string' ? update.error.trim() : ''
  const prevStatus = compactionId === '' ? undefined : statuses.get(compactionId)
  if (compactionId !== '') statuses.set(compactionId, status)

  if (status === 'in_progress') {
    if (prevStatus === 'in_progress') return undefined
    return '[dsh-ntr] context compaction in progress…'
  }
  if (status === 'completed') {
    if (summary !== '') return `[dsh-ntr] context compaction completed.\n\n${summary}`
    if (prevStatus === 'completed') return undefined
    return '[dsh-ntr] context compaction completed.'
  }
  if (status === 'failed') {
    return error !== ''
      ? `[dsh-ntr] context compaction failed: ${error}`
      : '[dsh-ntr] context compaction failed.'
  }
  if (status === 'cancelled') {
    if (prevStatus === 'cancelled') return undefined
    return '[dsh-ntr] context compaction cancelled.'
  }
  const detail = summary !== '' ? `: ${summary}` : error !== '' ? `: ${error}` : '.'
  return `[dsh-ntr] context compaction (${status})${detail}`
}

/** Completion line when `/compact` ends normally with no visible output from the agent. */
export function compactCompletionLine(agentId: string, stopReason?: string): string {
  const reason = stopReason !== undefined && stopReason !== 'end_turn' ? ` (${stopReason})` : ''
  return `\n[dsh-ntr] agent "${agentId}" completed context compaction${reason}.\n`
}
