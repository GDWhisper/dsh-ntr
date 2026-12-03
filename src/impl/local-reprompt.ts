/**
 * Pure cancel-and-reopen handoff for local continuable ACP children. The new
 * prompt carries the interrupted tail so the child can resume without repeating
 * completed work. No Node imports, no SDK runtime imports.
 */

export const LOCAL_REPROMPT_HANDOFF_MAX = 32_000

const HANDOFF_INSTRUCTION = 'The previous turn was interrupted because a new message arrived. Continue from the partial output below without repeating work that is already complete.'

/** Keep the newest code points, never cutting a UTF-16 surrogate pair in half. */
function handoffTail(text: string): { text: string; omitted: number } {
  const points = Array.from(text)
  if (points.length <= LOCAL_REPROMPT_HANDOFF_MAX) return { text, omitted: 0 }
  return {
    text: points.slice(-LOCAL_REPROMPT_HANDOFF_MAX).join(''),
    omitted: points.length - LOCAL_REPROMPT_HANDOFF_MAX,
  }
}

/** Build the interrupted-turn context block, or nothing when there is no output. */
export function localRepromptHandoff(partialText: string | undefined): string | undefined {
  if (partialText === undefined || partialText.trim() === '') return undefined
  const tail = handoffTail(partialText)
  const omission = tail.omitted > 0
    ? `[${tail.omitted} characters omitted from the beginning; the most recent output is preserved.]\n`
    : ''
  return `${HANDOFF_INSTRUCTION}\n\n<partial-output>\n${omission}${tail.text}\n</partial-output>`
}

/** Prepend interrupted-turn context to the newly arrived user message. */
export function composeLocalReprompt(partialText: string | undefined, nextText: string): string {
  const handoff = localRepromptHandoff(partialText)
  if (handoff === undefined) return nextText
  return `${handoff}\n\n<new-message>\n${nextText}\n</new-message>`
}
