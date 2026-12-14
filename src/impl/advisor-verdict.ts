/**
 * Advisor verdict parsing (D11): the one machine-checked pass constant.
 *
 * Models tend to decorate a bare token with Markdown emphasis or code marks
 * (`**NO_CONCERNS**`, `` `NO_CONCERNS` ``); the comparison strips those wrappers
 * first so a quiet pass cannot be mistaken for advice.
 */

export const ADVISOR_NO_CONCERNS = 'NO_CONCERNS'

export type AdvisorVerdict =
  | { kind: 'no_concerns' }
  | { kind: 'advice'; text: string }
  | { kind: 'empty' }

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

/** Turn one raw advisor answer into its verdict. */
export function parseAdvisorVerdict(raw: string): AdvisorVerdict {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return { kind: 'empty' }
  if (stripAdvisorMarkers(text) === ADVISOR_NO_CONCERNS) return { kind: 'no_concerns' }
  return { kind: 'advice', text }
}
