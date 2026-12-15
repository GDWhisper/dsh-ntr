/**
 * Advisor verdict parsing (D11): strict structured JSON protocol.
 *
 * The runtime contract accepts only `{ "verdict": "no_concerns" }` or
 * `{ "verdict": "advice", "advice": "..." }` (optionally wrapped in a single
 * Markdown code fence). The exact legacy `NO_CONCERNS` constant stays
 * recognised as a pass for provider wrappers, but free-form text is NEVER
 * interpreted as advice: malformed/unknown/missing fields become protocol
 * errors and are handled fail-open by the callers.
 */

export const ADVISOR_NO_CONCERNS = 'NO_CONCERNS'

export type AdvisorVerdict =
  | { kind: 'no_concerns' }
  | { kind: 'advice'; text: string }
  | { kind: 'empty' }
  | { kind: 'malformed'; reason: string }

/**
 * Strip surrounding Markdown emphasis / code markers and trailing punctuation
 * from a candidate token before comparing it with {@link ADVISOR_NO_CONCERNS}.
 */
export function stripAdvisorMarkers(raw: string): string {
  return raw
    .trim()
    .replace(/^[*_`~\s]+/u, '')
    .replace(/[*_`~.!?,:;\s]+$/u, '')
    .trim()
}

function unfence(text: string): string {
  const match = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/iu.exec(text)
  return match === null ? text : match[1].trim()
}

/** Turn one raw advisor answer into its verdict. */
export function parseAdvisorVerdict(raw: string): AdvisorVerdict {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return { kind: 'empty' }
  if (stripAdvisorMarkers(text) === ADVISOR_NO_CONCERNS) return { kind: 'no_concerns' }
  let parsed: unknown
  try {
    parsed = JSON.parse(unfence(text))
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'parse failure'
    return { kind: 'malformed', reason: `invalid JSON (${detail})` }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'malformed', reason: 'verdict must be a JSON object' }
  }
  const record = parsed as Record<string, unknown>
  const verdict = record.verdict
  if (verdict === 'no_concerns') return { kind: 'no_concerns' }
  if (verdict !== 'advice') {
    if (typeof verdict !== 'string' || verdict.trim() === '') {
      return { kind: 'malformed', reason: 'missing or invalid verdict field' }
    }
    return { kind: 'malformed', reason: `unknown verdict "${verdict}"` }
  }
  const advice = record.advice
  if (typeof advice !== 'string' || advice.trim() === '') {
    return { kind: 'malformed', reason: 'advice verdict requires non-empty advice text' }
  }
  return { kind: 'advice', text: advice.trim() }
}
