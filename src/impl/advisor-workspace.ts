/**
 * Pure workspace-mutation visibility helper for the ACP advisor channel (R13).
 *
 * The two `git status --porcelain` snapshots (before / after one ACP review)
 * are compared as line sets; only differing lines are named. The summary is
 * bounded (file count + characters) with a visible truncation marker.
 */
export const ADVISOR_WORKSPACE_FILES_MAX = 10
export const ADVISOR_WORKSPACE_SUMMARY_MAX_CHARS = 400

function normalizedLines(raw: string): string[] {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line !== '')
}

function statusPath(line: string): string {
  const body = line.length > 3 ? line.slice(3) : line
  const arrow = body.indexOf(' -> ')
  const raw = arrow >= 0 ? body.slice(arrow + 4) : body
  return raw.trim().replace(/^"|"$/g, '')
}

/**
 * Summarize the files that differ between two porcelain snapshots; `undefined`
 * when the snapshots are identical (nothing observable changed).
 */
export function summarizeAdvisorWorkspaceStatusChange(before: string, after: string): string | undefined {
  const beforeLines = normalizedLines(before)
  const afterLines = normalizedLines(after)
  if (beforeLines.join('\n') === afterLines.join('\n')) return undefined
  const beforeSet = new Set(beforeLines)
  const afterSet = new Set(afterLines)
  const changed = [
    ...new Set([
      ...afterLines.filter(line => !beforeSet.has(line)),
      ...beforeLines.filter(line => !afterSet.has(line)),
    ]),
  ]
  if (changed.length === 0) return undefined
  const paths = [...new Set(changed.map(statusPath))].filter(path => path !== '')
  const names = paths.length > 0 ? paths : ['(workspace status changed)']
  const shown = names.slice(0, ADVISOR_WORKSPACE_FILES_MAX)
  let text = shown.join(', ')
  if (names.length > shown.length) text += ` … (+${String(names.length - shown.length)})`
  if (text.length > ADVISOR_WORKSPACE_SUMMARY_MAX_CHARS) {
    text = text.slice(0, ADVISOR_WORKSPACE_SUMMARY_MAX_CHARS - 1) + '…'
  }
  return text
}
