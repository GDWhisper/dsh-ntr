/**
 * Bounded, read-only session transcript excerpt renderer for the personal
 * assistant's `assistant_read_session_summary` tool (P3).
 *
 * Pure module (no Node APIs, no browser globals, no SDK runtime values).
 * Matches the real DSH `SurfaceEvent` contract:
 * - `user/message`: `event.data` IS the `UserMessage` directly (no `.message` wrapper)
 * - `assistant/message` / `tool/result`: payload lives at `event.data.message`
 * - `system/message` / `developer/message`: skipped
 */

export const DEFAULT_SESSION_EXCERPT_TURNS = 6
export const MAX_SESSION_EXCERPT_TURNS = 12
export const DEFAULT_SESSION_EXCERPT_MAX_CHARS = 12_000
export const MAX_SESSION_EXCERPT_MAX_CHARS = 24_000
export const EXCERPT_TOOL_ARGS_MAX_CHARS = 200
export const EXCERPT_TOOL_RESULT_MAX_CHARS = 400

export interface SessionExcerptEventLike {
  type?: unknown
  data?: unknown
}

export interface SessionExcerptResult {
  text: string
  totalTurns: number
  includedTurns: number
  omittedTurns: number
  truncated: boolean
}

interface TurnBucket {
  number: number
  lines: string[]
}

const INTERNAL_TAG_RE = /<(\/?)(assistant-memory|memory-update|conversation-summary|branched-conversation-history)(?:\s+[^>]*)?>/giu

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function truncateSafe(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  if (maxChars === 1) return '…'
  let end = maxChars - 1
  if (isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
    end -= 1
  }
  return `${text.slice(0, end)}…`
}

function truncateHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const marker = '\n…[truncated]…\n'
  if (maxChars <= marker.length + 2) return truncateSafe(text, maxChars)
  const remaining = maxChars - marker.length
  const headLen = Math.floor(remaining * 0.4)
  const tailLen = remaining - headLen
  let headEnd = headLen
  if (headEnd > 0 && headEnd < text.length && isHighSurrogate(text.charCodeAt(headEnd - 1)) && isLowSurrogate(text.charCodeAt(headEnd))) {
    headEnd -= 1
  }
  let tailStart = text.length - tailLen
  if (tailStart > 0 && tailStart < text.length && isLowSurrogate(text.charCodeAt(tailStart)) && isHighSurrogate(text.charCodeAt(tailStart - 1))) {
    tailStart += 1
  }
  return `${text.slice(0, headEnd)}${marker}${text.slice(tailStart)}`
}

/**
 * Stack-based stripper for internal protocol envelopes: handles nested tags,
 * mismatched closing tags, attributes/whitespace, and unclosed trailing tags.
 */
export function stripInternalEnvelopes(raw: string): string {
  INTERNAL_TAG_RE.lastIndex = 0
  const stack: string[] = []
  let out = ''
  let lastIndex = 0
  for (;;) {
    const match = INTERNAL_TAG_RE.exec(raw)
    if (match === null) break
    if (stack.length === 0) out += raw.slice(lastIndex, match.index)
    const isClose = match[1] === '/'
    const tagName = (match[2] ?? '').toLowerCase()
    if (!isClose) {
      stack.push(tagName)
    } else {
      const openIdx = stack.lastIndexOf(tagName)
      if (openIdx >= 0) stack.length = openIdx
    }
    lastIndex = match.index + match[0].length
  }
  if (stack.length === 0) out += raw.slice(lastIndex)
  return out
}

function cleanText(raw: string): string {
  return stripInternalEnvelopes(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractUserText(message: Record<string, unknown>): string | undefined {
  const source = isRecord(message.source) ? message.source : undefined
  // Real DSH `user/message` events carry `source.kind === 'user'` for human turns.
  if (source?.kind !== 'user') return undefined
  const content = message.content
  if (typeof content === 'string') {
    const cleaned = cleanText(content)
    return cleaned === '' ? undefined : cleaned
  }
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      const cleaned = cleanText(block)
      if (cleaned !== '') parts.push(cleaned)
    } else if (isRecord(block)) {
      if (block.type === 'text' && typeof block.text === 'string') {
        const cleaned = cleanText(block.text)
        if (cleaned !== '') parts.push(cleaned)
      } else if (block.type === 'image') {
        parts.push('[image]')
      } else if (block.type === 'file') {
        const att = isRecord(block.attachment) ? block.attachment : undefined
        const name = typeof att?.name === 'string' && att.name.trim() !== ''
          ? att.name.trim()
          : (typeof block.name === 'string' && block.name.trim() !== '' ? block.name.trim() : undefined)
        parts.push(name === undefined ? '[file]' : `[file: ${name}]`)
      }
    }
  }
  const joined = parts.join('\n').trim()
  return joined === '' ? undefined : joined
}

function extractAssistantParts(message: Record<string, unknown>, interrupted: boolean): string[] {
  const content = message.content
  const parts: string[] = []
  if (typeof content === 'string') {
    const cleaned = cleanText(content)
    if (cleaned !== '') parts.push(cleaned)
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') {
        const cleaned = cleanText(block.text)
        if (cleaned !== '') parts.push(cleaned)
      } else if (block.type === 'tool-call') {
        const name = typeof block.name === 'string' ? block.name : 'tool'
        const rawArgs = typeof block.arguments === 'string'
          ? block.arguments
          : (block.arguments === undefined ? '' : JSON.stringify(block.arguments))
        const shortArgs = truncateSafe(rawArgs.replace(/\s+/g, ' ').trim(), EXCERPT_TOOL_ARGS_MAX_CHARS)
        parts.push(`[tool ${name}${shortArgs === '' ? '' : `(${shortArgs})`}]`)
      }
    }
  }
  if (interrupted && parts.length > 0) parts.push('[interrupted]')
  return parts
}

function extractToolResultText(message: Record<string, unknown>, eventData: Record<string, unknown>): string {
  const isError = message.isError === true
  const content = message.content
  let raw = ''
  if (typeof content === 'string') raw = content
  else if (Array.isArray(content)) {
    const chunks: string[] = []
    for (const block of content) {
      if (typeof block === 'string') chunks.push(block)
      else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') chunks.push(block.text)
    }
    raw = chunks.join(' ')
  }
  const collapsed = cleanText(raw).replace(/\s+/g, ' ').trim()
  let body = collapsed
  if (body === '' && isError && isRecord(eventData.error)) {
    const err = eventData.error
    const code = typeof err.code === 'string' && err.code !== '' ? err.code : undefined
    const name = typeof err.name === 'string' && err.name !== '' ? err.name : undefined
    const reason = typeof err.reason === 'string' && err.reason.trim() !== '' ? err.reason.trim() : undefined
    body = [code ?? name, reason].filter((v): v is string => v !== undefined).join(': ')
  }
  const short = truncateSafe(body, EXCERPT_TOOL_RESULT_MAX_CHARS)
  return `[tool-result${isError ? ' error' : ''}: ${short}]`
}

function clampTurns(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SESSION_EXCERPT_TURNS
  return Math.min(MAX_SESSION_EXCERPT_TURNS, Math.max(1, Math.round(raw)))
}

function clampMaxChars(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SESSION_EXCERPT_MAX_CHARS
  return Math.min(MAX_SESSION_EXCERPT_MAX_CHARS, Math.max(500, Math.round(raw)))
}

export function normalizeExcerptLimits(input: { maxTurns?: unknown; maxChars?: unknown }): { maxTurns: number; maxChars: number } {
  return {
    maxTurns: clampTurns(input.maxTurns),
    maxChars: clampMaxChars(input.maxChars),
  }
}

/**
 * Render a bounded excerpt of DSH `SurfaceEvent[]` preserving Turn 1 (when
 * space permits) plus the most recent turns within `maxTurns` and `maxChars`.
 */
export function renderSessionExcerpt(
  events: readonly SessionExcerptEventLike[],
  opts?: { maxTurns?: number; maxChars?: number },
): SessionExcerptResult {
  const maxTurns = clampTurns(opts?.maxTurns)
  const maxChars = clampMaxChars(opts?.maxChars)

  const turns: TurnBucket[] = []
  let current: TurnBucket | undefined

  for (const event of events) {
    if (!isRecord(event) || typeof event.type !== 'string') continue
    const data = isRecord(event.data) ? event.data : undefined
    if (data === undefined) continue

    if (event.type === 'user/message') {
      // `user/message` event.data IS the UserMessage directly (no `.message` wrapper).
      const userText = extractUserText(data)
      if (userText === undefined) continue
      current = { number: turns.length + 1, lines: [`User: ${userText}`] }
      turns.push(current)
      continue
    }

    const message = isRecord(data.message) ? data.message : undefined
    if (message === undefined) continue

    if (event.type === 'assistant/message') {
      const parts = extractAssistantParts(message, data.interrupted === true)
      if (parts.length === 0) continue
      if (current === undefined) {
        current = { number: turns.length + 1, lines: [] }
        turns.push(current)
      }
      current.lines.push(`Assistant: ${parts.join('\n')}`)
      continue
    }
    if (event.type === 'tool/result') {
      if (current === undefined) continue
      current.lines.push(extractToolResultText(message, data))
    }
  }

  if (turns.length === 0) {
    return { text: '', totalTurns: 0, includedTurns: 0, omittedTurns: 0, truncated: false }
  }

  const renderedTurns = turns.map(turn => `### Turn ${String(turn.number)}\n${turn.lines.join('\n')}`)
  const startTail = Math.max(0, renderedTurns.length - maxTurns)
  const keepIndices: number[] = []
  if (startTail > 0) keepIndices.push(0)
  for (let i = startTail; i < renderedTurns.length; i++) keepIndices.push(i)

  const buildText = (indices: readonly number[]): { text: string; omitted: number } => {
    const out: string[] = []
    let prev = -1
    let omitted = 0
    for (const idx of indices) {
      if (prev >= 0 && idx > prev + 1) {
        const gap = idx - prev - 1
        omitted += gap
        out.push(`[省略 ${String(gap)} 轮]`)
      } else if (prev < 0 && idx > 0) {
        omitted += idx
        out.push(`[省略 ${String(idx)} 轮]`)
      }
      out.push(renderedTurns[idx]!)
      prev = idx
    }
    return { text: out.join('\n\n'), omitted }
  }

  const active = [...keepIndices]
  let built = buildText(active)
  let truncated = built.omitted > 0

  while (built.text.length > maxChars && active.length > 1) {
    active.shift()
    truncated = true
    built = buildText(active)
  }

  if (built.text.length > maxChars) {
    return {
      text: truncateHeadTail(built.text, maxChars),
      totalTurns: turns.length,
      includedTurns: active.length,
      omittedTurns: Math.max(0, turns.length - active.length),
      truncated: true,
    }
  }

  return {
    text: built.text,
    totalTurns: turns.length,
    includedTurns: active.length,
    omittedTurns: Math.max(0, turns.length - active.length),
    truncated,
  }
}
