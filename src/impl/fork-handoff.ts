/**
 * Portable context handoff for tiered session branching: renders a truncated
 * prior-history block for a fresh `session/new` conversation when native
 * `session/fork` is unavailable or the user opted for a history-only branch.
 */

import type { PromptContentBlock } from './image.ts'

export interface ForkHandoffBlockLike {
  type?: unknown
  text?: unknown
  id?: unknown
  name?: unknown
  arguments?: unknown
  toolCallId?: unknown
  [key: string]: unknown
}

export interface ForkHandoffMessageLike {
  role: string
  content?: unknown
  source?: { kind?: string; [key: string]: unknown }
  toolCallId?: string
  isError?: boolean
}

export interface ForkHandoffOptions {
  maxChars?: number
}

export const DEFAULT_FORK_HANDOFF_MAX_CHARS = 40_000

const TOOL_ARGS_MAX_CHARS = 120
const TOOL_RESULT_MAX_CHARS = 200
const FIRST_TURN_BUDGET_RATIO = 0.25

const HISTORY_OPEN_TAG = '<branched-conversation-history>'
const HISTORY_CLOSE_TAG = '</branched-conversation-history>'
const HISTORY_INTRO = [
  "Below is a truncated prior conversation history carried into this fresh session from a branched conversation (no prior runtime state or cache was transferred).",
  "Use it only as background context; respond to the user's new message that follows after this block.",
].join('\n')

interface HandoffTurn {
  user: string[]
  assistant: string[]
}

interface RenderedTurn {
  number: number
  text: string
}

function isRealUser(message: ForkHandoffMessageLike): boolean {
  return message.role === 'user' && (message.source?.kind === undefined || message.source.kind === 'user')
}

function blocksOf(content: unknown): ForkHandoffBlockLike[] {
  if (typeof content === 'string') return content.trim() === '' ? [] : [{ type: 'text', text: content }]
  if (!Array.isArray(content)) return []
  const out: ForkHandoffBlockLike[] = []
  for (const item of content) {
    if (item !== null && typeof item === 'object') out.push(item as ForkHandoffBlockLike)
    else if (typeof item === 'string' && item.trim() !== '') out.push({ type: 'text', text: item })
  }
  return out
}

function escapeBoundaryTags(text: string): string {
  return text.replace(/<\/?branched-conversation-history/giu, match => match.replace('<', '&lt;'))
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function truncateHead(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  if (maxChars === 1) return '…'
  let end = maxChars - 1
  // Never cut a surrogate pair in half (that would leave a lone surrogate).
  if (end > 0 && end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
    end -= 1
  }
  return `${text.slice(0, end)}…`
}

function truncateTail(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  if (maxChars === 1) return '…'
  let start = text.length - (maxChars - 1)
  if (start < text.length && isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))) {
    start += 1
  }
  return `…${text.slice(start)}`
}

function toolCallIdOf(message: ForkHandoffMessageLike): string | undefined {
  if (typeof message.toolCallId === 'string' && message.toolCallId !== '') return message.toolCallId
  const callId = message.source?.callId
  return typeof callId === 'string' && callId !== '' ? callId : undefined
}

function textFromBlocks(blocks: readonly ForkHandoffBlockLike[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n')
}

interface ToolResultSummary {
  text: string
  isError: boolean
}

function collectToolResults(messages: readonly ForkHandoffMessageLike[]): Map<string, ToolResultSummary> {
  const results = new Map<string, ToolResultSummary>()
  for (const message of messages) {
    if (message.role !== 'tool') continue
    const id = toolCallIdOf(message)
    if (id === undefined) continue
    results.set(id, { text: textFromBlocks(blocksOf(message.content)), isError: message.isError === true })
  }
  return results
}

function userText(message: ForkHandoffMessageLike): string[] {
  const blocks = blocksOf(message.content)
  // Attachments are recorded even next to caption text: a turn that carried an
  // image and a sentence must not read, in the carried history, like a turn
  // that carried only the sentence. Blocks keep their original order.
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
      parts.push(escapeBoundaryTags(block.text.trim()))
    } else if (block.type === 'image') {
      parts.push('[image]')
    } else if (block.type === 'file') {
      parts.push('[file]')
    }
  }
  return parts
}

function renderToolCall(block: ForkHandoffBlockLike, results: ReadonlyMap<string, ToolResultSummary>): string {
  // Tool names, arguments and results are agent-authored or came back from a
  // tool, so they carry the same untrusted-content risk as prose and get the
  // same boundary escaping. Without it, a result containing the closing tag
  // ends the frame early and everything after it reads as live instructions.
  const name = escapeBoundaryTags(collapseWhitespace(typeof block.name === 'string' && block.name !== '' ? block.name : 'tool'))
  let rawArgs = '{}'
  if (typeof block.arguments === 'string') rawArgs = block.arguments
  else if (block.arguments !== undefined) {
    try {
      rawArgs = JSON.stringify(block.arguments) ?? '{}'
    } catch {
      rawArgs = String(block.arguments)
    }
  }
  const args = truncateHead(escapeBoundaryTags(collapseWhitespace(rawArgs)), TOOL_ARGS_MAX_CHARS)
  const id = typeof block.id === 'string' && block.id !== ''
    ? block.id
    : typeof block.toolCallId === 'string' && block.toolCallId !== '' ? block.toolCallId : undefined
  const result = id === undefined ? undefined : results.get(id)
  if (result === undefined) return `- [tool] ${name}(${args})`
  const summary = truncateHead(escapeBoundaryTags(collapseWhitespace(result.text)), TOOL_RESULT_MAX_CHARS)
  return `- [tool] ${name}(${args}) -> ${result.isError ? 'error' : 'ok'}: ${summary === '' ? '(empty)' : summary}`
}

function assistantParts(message: ForkHandoffMessageLike, results: ReadonlyMap<string, ToolResultSummary>): string[] {
  const parts: string[] = []
  for (const block of blocksOf(message.content)) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
      parts.push(escapeBoundaryTags(block.text.trim()))
    } else if (block.type === 'tool-call') {
      parts.push(renderToolCall(block, results))
    }
  }
  return parts
}

function turnBody(turn: HandoffTurn): string {
  const sections: string[] = []
  if (turn.user.length > 0) sections.push(`User:\n${turn.user.join('\n')}`)
  if (turn.assistant.length > 0) sections.push(`Assistant:\n${turn.assistant.join('\n')}`)
  return sections.join('\n\n')
}

function wrapHistory(body: string): string {
  return `${HISTORY_OPEN_TAG}\n${HISTORY_INTRO}\n\n${body}\n${HISTORY_CLOSE_TAG}`
}

function omissionMarker(count: number): string {
  return `[... ${count} earlier turns omitted due to context budget ...]`
}

function partsLength(parts: readonly string[]): number {
  if (parts.length === 0) return 0
  let total = 0
  for (const part of parts) total += part.length
  return total + 2 * (parts.length - 1)
}

function fitBudget(turns: readonly HandoffTurn[], bodyBudget: number): string {
  const rendered: RenderedTurn[] = []
  for (const turn of turns) {
    const body = turnBody(turn)
    if (body !== '') rendered.push({ number: rendered.length + 1, text: body })
  }
  if (rendered.length === 0) return ''
  const formatTurn = (number: number, body: string): string => `### Turn ${number}\n${body}`
  const full = rendered.map(item => formatTurn(item.number, item.text)).join('\n\n')
  if (full.length <= bodyBudget) return full

  const firstHeader = '### Turn 1\n'
  if (rendered.length === 1) {
    // The only turn IS the newest turn: use the whole body budget, not the
    // 25% anchor share reserved for multi-turn histories. A budget too small
    // for even the header carries nothing (the caller skips the handoff).
    if (bodyBudget <= firstHeader.length) return ''
    return formatTurn(1, truncateHead(rendered[0].text, bodyBudget - firstHeader.length))
  }
  const firstBodyCap = Math.max(0, Math.min(rendered[0].text.length, Math.floor(bodyBudget * FIRST_TURN_BUDGET_RATIO) - firstHeader.length))
  const firstPart = formatTurn(1, truncateHead(rendered[0].text, firstBodyCap))

  const suffix: string[] = []
  for (let index = rendered.length - 1; index >= 1; index--) {
    const candidate = formatTurn(rendered[index].number, rendered[index].text)
    const nextOmitted = index - 1
    const nextParts: string[] = nextOmitted > 0 ? [firstPart, omissionMarker(nextOmitted)] : [firstPart]
    nextParts.push(candidate, ...suffix)
    if (partsLength(nextParts) <= bodyBudget) suffix.unshift(candidate)
    else break
  }

  let parts: string[] = [firstPart]
  if (suffix.length > 0) {
    const omitted = rendered.length - 1 - suffix.length
    if (omitted > 0) parts.push(omissionMarker(omitted))
    parts.push(...suffix)
  } else {
    const lastIndex = rendered.length - 1
    const lastHeader = `### Turn ${rendered[lastIndex].number}\n`
    // Turn 1 plus the newest turn's tail leaves turns 2..last-1 omitted. If
    // even that does not fit, only Turn 1 survives and the marker must count
    // every turn after it. The marker is the ONLY evidence that turns were
    // dropped, so it keeps its place and Turn 1's body shrinks instead — but
    // it is never rendered without Turn 1, which is the one turn that anchors
    // the history.
    const tailPrefix = rendered.length > 2 ? [firstPart, omissionMarker(rendered.length - 2)] : [firstPart]
    const tailBudget = bodyBudget - partsLength(tailPrefix) - 2 - lastHeader.length
    if (tailBudget > 0) {
      parts = [...tailPrefix, `${lastHeader}${truncateTail(rendered[lastIndex].text, tailBudget)}`]
    } else {
      // Only Turn 1 can survive, so the marker must name every turn after it.
      // It is also non-negotiable: a Turn 1 with no marker would present a
      // clipped history as the whole conversation. When the budget cannot hold
      // both, carry nothing and let the caller skip the handoff entirely.
      const head = `### Turn 1\n`
      const marker = rendered.length > 1 ? omissionMarker(rendered.length - 1) : ''
      const bodyCap = bodyBudget - head.length - (marker === '' ? 0 : marker.length + 2)
      if (bodyCap < 0) return ''
      parts = [`${head}${truncateHead(rendered[0].text, bodyCap)}`.trimEnd(), ...(marker === '' ? [] : [marker])]
    }
  }
  const assembled = parts.join('\n\n')
  return assembled.length <= bodyBudget ? assembled : truncateHead(assembled, bodyBudget)
}

export function buildForkHandoffPrefix(
  messages: readonly ForkHandoffMessageLike[],
  options?: ForkHandoffOptions,
): string | undefined {
  const maxChars = options?.maxChars ?? DEFAULT_FORK_HANDOFF_MAX_CHARS
  if (!Number.isFinite(maxChars) || maxChars <= 0) return undefined

  let cutoff = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (!isRealUser(messages[index])) continue
    cutoff = index
    while (cutoff > 0 && isRealUser(messages[cutoff - 1])) cutoff--
    break
  }
  if (cutoff === -1) cutoff = messages.length

  const prefix = messages.slice(0, cutoff)
  const results = collectToolResults(prefix)
  const turns: HandoffTurn[] = []
  let current: HandoffTurn | undefined
  for (const message of prefix) {
    if (isRealUser(message)) {
      current = { user: userText(message), assistant: [] }
      turns.push(current)
    } else if (current !== undefined && message.role === 'assistant') {
      current.assistant.push(...assistantParts(message, results))
    }
  }

  const wrapperOverhead = wrapHistory('').length
  const body = fitBudget(turns, Math.max(0, maxChars - wrapperOverhead))
  if (body === '') return undefined
  return wrapHistory(body).slice(0, maxChars)
}

export function prependHandoffToPrompt<T extends { type: string } = PromptContentBlock>(
  handoffPrefix: string,
  promptText: string,
  content?: T[],
): { text: string; content?: Array<T | { type: 'text'; text: string }> } {
  const text = handoffPrefix === '' ? promptText : `${handoffPrefix}\n\n${promptText}`
  if (content === undefined || content.length === 0) return { text }
  return { text, content: [{ type: 'text', text: `${handoffPrefix}\n\n` }, ...content] }
}
