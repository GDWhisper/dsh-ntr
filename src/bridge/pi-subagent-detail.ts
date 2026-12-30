/**
 * Read-only bounded detail reader for a `pi-subagents` child session JSONL
 * (`run-0/session.jsonl`).
 *
 * Reads at most the newest 4 MiB tail, skips torn/malformed JSON lines with a
 * single trailing notice, caps entries at `MAX_SUBAGENT_DETAIL_ENTRIES`, and
 * marks every entry with `source: 'pi-transcript'` plus `refreshable: true`
 * so the detail dialog re-queries on every open while the child is running.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { boundSubagentDetailEntry } from '../impl.ts'
import { MAX_SUBAGENT_DETAIL_ENTRIES, type SubagentDetailEntry, type SubagentDetailResult } from '../protocol.ts'

const MAX_READ_BYTES = 4 * 1024 * 1024
const TEXT_CLIP = 8_000

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function clipText(text: string, limit = TEXT_CLIP): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…[+${String(text.length - limit)} chars]` : text
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function noticeEntry(notice: 'unreadable' | 'truncated_window' | 'bad_lines', detail?: string): SubagentDetailEntry {
  return {
    seq: Number.MAX_SAFE_INTEGER,
    source: 'pi-transcript',
    update: detail === undefined ? { notice } : { notice, detail },
  }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    const rec = asRecord(item)
    if (rec?.type === 'text' && typeof rec.text === 'string' && rec.text !== '') parts.push(rec.text)
  }
  return parts.join('\n')
}

function projectPiLine(obj: Record<string, unknown>): Record<string, unknown>[] {
  const type = obj.type
  const createdAt = parseTimestamp(obj.timestamp)
  const at = createdAt === undefined ? {} : { createdAt }

  if (type === 'model_change') {
    const provider = typeof obj.provider === 'string' ? obj.provider : ''
    const modelId = typeof obj.modelId === 'string' ? obj.modelId : ''
    if (provider === '' && modelId === '') return []
    return [{ kind: 'meta', title: 'model', text: provider === '' ? modelId : `${provider}/${modelId}`, ...at }]
  }
  if (type === 'session_info') {
    const name = typeof obj.name === 'string' ? obj.name : ''
    return name === '' ? [] : [{ kind: 'meta', title: 'session', text: name, ...at }]
  }
  if (type !== 'message') return []
  const msg = asRecord(obj.message)
  if (msg === undefined) return []
  const role = msg.role

  if (role === 'user') {
    const text = contentText(msg.content)
    return text.trim() === '' ? [] : [{ kind: 'user', text: clipText(text), ...at }]
  }

  if (role === 'assistant') {
    if (typeof msg.content === 'string') {
      const out: Record<string, unknown>[] = msg.content.trim() === ''
        ? []
        : [{ kind: 'text', text: clipText(msg.content), ...at }]
      if (typeof msg.errorMessage === 'string' && msg.errorMessage.trim() !== '') {
        out.push({ kind: 'error', error: clipText(msg.errorMessage), ...at })
      }
      return out
    }
    const items = Array.isArray(msg.content) ? msg.content : []
    const out: Record<string, unknown>[] = []
    for (const item of items) {
      const rec = asRecord(item)
      if (rec === undefined) continue
      if (rec.type === 'thinking' && typeof rec.thinking === 'string' && rec.thinking.trim() !== '') {
        out.push({ kind: 'reasoning', text: clipText(rec.thinking), ...at })
      } else if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim() !== '') {
        out.push({ kind: 'text', text: clipText(rec.text), ...at })
      } else if (rec.type === 'toolCall') {
        const title = typeof rec.name === 'string' && rec.name !== '' ? rec.name : 'tool'
        out.push({
          kind: 'tool',
          title,
          ...(rec.arguments === undefined ? {} : { input: rec.arguments }),
          ...at,
        })
      }
    }
    if (typeof msg.errorMessage === 'string' && msg.errorMessage.trim() !== '') {
      out.push({ kind: 'error', error: clipText(msg.errorMessage), ...at })
    }
    return out
  }

  if (role === 'toolResult') {
    const title = typeof msg.toolName === 'string' && msg.toolName !== '' ? msg.toolName : 'tool'
    const isError = msg.isError === true
    const text = contentText(msg.content)
    return [{
      kind: 'tool',
      title,
      status: isError ? 'failed' : 'completed',
      ...(text === '' ? {} : isError ? { error: clipText(text) } : { output: clipText(text) }),
      ...at,
    }]
  }

  return []
}

/** Read the newest bounded steps from one Pi child session JSONL file. */
export function readPiChildDetail(sessionFile: string | undefined): SubagentDetailResult {
  if (sessionFile === undefined || sessionFile.trim() === '' || !sessionFile.toLowerCase().endsWith('.jsonl')) {
    return { entries: [noticeEntry('unreadable')], refreshable: true }
  }
  let raw: string
  let windowCut = false
  let fd: number | undefined
  try {
    const info = statSync(sessionFile)
    if (!info.isFile()) return { entries: [noticeEntry('unreadable')], refreshable: true }
    const start = Math.max(0, info.size - MAX_READ_BYTES)
    const length = info.size - start
    windowCut = start > 0
    fd = openSync(sessionFile, 'r')
    const buf = Buffer.allocUnsafe(length)
    let read = 0
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, start + read)
      if (n <= 0) break
      read += n
    }
    raw = buf.subarray(0, read).toString('utf8')
  } catch {
    return { entries: [noticeEntry('unreadable')], refreshable: true }
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }

  const lines = raw.split(/\r?\n/)
  // If we started mid-file, drop the potentially truncated first line.
  if (windowCut && lines.length > 0) lines.shift()
  // Drop an incomplete trailing line while the child process is still appending.
  if (!raw.endsWith('\n') && lines.length > 0) lines.pop()

  const projected: Record<string, unknown>[] = []
  let badLines = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      badLines += 1
      continue
    }
    const obj = asRecord(parsed)
    if (obj === undefined) {
      badLines += 1
      continue
    }
    for (const step of projectPiLine(obj)) projected.push(step)
  }

  const notices: SubagentDetailEntry[] = []
  if (windowCut) notices.push(noticeEntry('truncated_window'))
  if (badLines > 0) notices.push(noticeEntry('bad_lines', String(badLines)))

  const budget = Math.max(1, MAX_SUBAGENT_DETAIL_ENTRIES - notices.length)
  const omitted = Math.max(0, projected.length - budget)
  const kept = omitted > 0 ? projected.slice(projected.length - budget) : projected
  const entries: SubagentDetailEntry[] = kept.map((update, index) => ({
    ...boundSubagentDetailEntry(omitted + index, update),
    source: 'pi-transcript',
  }))
  entries.push(...notices)

  return {
    entries,
    ...(omitted > 0 ? { omitted } : {}),
    refreshable: true,
  }
}
