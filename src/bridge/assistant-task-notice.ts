/**
 * Model-facing wrappers for background task settlement notices.
 *
 * The same notice is shown as a quiet UI card and delivered to the assistant
 * turn context so the assistant can report the outcome to the user.
 */
const TASK_NOTICE_INSTRUCTION =
  'A dispatched project task changed state. Check its result if needed (for example with assistant_read_session_summary, optionally includeRecentTurns), then briefly report the outcome to the user in their language. Do not claim details you have not verified.'

function wrapTaskNotice(text: string): string {
  return `<task-notice>\n${text.trim()}\n</task-notice>\n${TASK_NOTICE_INSTRUCTION}`
}

/** Format one task notice as a model-facing prompt block. */
export function formatAssistantTaskNotice(text: string): string {
  return wrapTaskNotice(text)
}

/** Format queued task notices into one model-facing prompt block. */
export function formatAssistantTaskNoticeBatch(texts: readonly string[]): string {
  return texts.map(wrapTaskNotice).join('\n\n')
}
