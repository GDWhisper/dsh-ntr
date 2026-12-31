/**
 * Cohesive update-folding helpers for `AssistantChatMessage` structured parts
 * (`reasoning`, `toolCalls`, transient `activity`) shared across the ACP and
 * native assistant channels.
 */
import {
  ASSISTANT_MESSAGE_MAX_CHARS,
  ASSISTANT_REASONING_MAX_CHARS,
  ASSISTANT_TOOL_CALLS_MAX,
  ASSISTANT_TOOL_DIFF_MAX_CHARS,
  ASSISTANT_TOOL_ERROR_MAX_CHARS,
  ASSISTANT_TOOL_INPUT_MAX_CHARS,
  ASSISTANT_TOOL_OUTPUT_MAX_CHARS,
  ASSISTANT_TOOL_TITLE_MAX_CHARS,
  type AssistantActivityKind,
  type AssistantChatMessage,
  type AssistantToolCallStatus,
  type AssistantToolCallView,
} from '../protocol/assistant.ts'
import { isChildSessionUpdate } from '../impl.ts'
import { capAssistantText } from '../protocol/assistant-message-parts.ts'
import { chunkTextOf, codebuddyMetaOf } from './turn-facts.ts'

export function setAssistantMessageActivity(
  target: AssistantChatMessage,
  activity: AssistantActivityKind,
  label?: string,
): boolean {
  if (target.activity === activity && target.activityLabel === label) return false
  target.activity = activity
  if (label === undefined) delete target.activityLabel
  else target.activityLabel = label
  return true
}

export function appendAssistantReasoning(target: AssistantChatMessage, delta: string): boolean {
  if (delta === '') return false
  const current = target.reasoning ?? ''
  if (current.length >= ASSISTANT_REASONING_MAX_CHARS) return false
  const remaining = ASSISTANT_REASONING_MAX_CHARS - current.length
  target.reasoning = current + (delta.length <= remaining ? delta : `${delta.slice(0, Math.max(0, remaining - 1))}…`)
  return true
}

export interface AssistantToolCallPatch {
  id: string
  title?: string
  kind?: string
  status?: AssistantToolCallStatus
  inputSummary?: string
  outputSummary?: string
  error?: string
  diff?: string
}

export function upsertAssistantToolCall(target: AssistantChatMessage, patch: AssistantToolCallPatch): boolean {
  const id = capAssistantText(patch.id.trim(), 128)
  if (id === '') return false
  const list = target.toolCalls ?? (target.toolCalls = [])
  let existing = list.find(tc => tc.id === id)
  let changed = false

  if (existing === undefined) {
    existing = {
      id,
      title: capAssistantText(patch.title?.trim() || id, ASSISTANT_TOOL_TITLE_MAX_CHARS),
      status: patch.status ?? 'running',
    }
    list.push(existing)
    if (list.length > ASSISTANT_TOOL_CALLS_MAX) {
      list.splice(0, list.length - ASSISTANT_TOOL_CALLS_MAX)
    }
    changed = true
  } else if (patch.title !== undefined && patch.title.trim() !== '') {
    const nextTitle = capAssistantText(patch.title.trim(), ASSISTANT_TOOL_TITLE_MAX_CHARS)
    if (existing.title !== nextTitle) {
      existing.title = nextTitle
      changed = true
    }
  }

  if (patch.kind !== undefined && patch.kind.trim() !== '') {
    const nextKind = capAssistantText(patch.kind.trim(), 48)
    if (existing.kind !== nextKind) {
      existing.kind = nextKind
      changed = true
    }
  }
  if (patch.status !== undefined && existing.status !== patch.status) {
    existing.status = patch.status
    changed = true
  }
  if (patch.inputSummary !== undefined && patch.inputSummary !== '') {
    const nextInput = capAssistantText(patch.inputSummary, ASSISTANT_TOOL_INPUT_MAX_CHARS)
    if (existing.inputSummary !== nextInput) {
      existing.inputSummary = nextInput
      changed = true
    }
  }
  if (patch.outputSummary !== undefined && patch.outputSummary !== '') {
    const nextOutput = capAssistantText(patch.outputSummary, ASSISTANT_TOOL_OUTPUT_MAX_CHARS)
    if (existing.outputSummary !== nextOutput) {
      existing.outputSummary = nextOutput
      changed = true
    }
  }
  if (patch.error !== undefined && patch.error !== '') {
    const nextErr = capAssistantText(patch.error, ASSISTANT_TOOL_ERROR_MAX_CHARS)
    if (existing.error !== nextErr) {
      existing.error = nextErr
      changed = true
    }
  }
  if (patch.diff !== undefined && patch.diff !== '') {
    const nextDiff = capAssistantText(patch.diff, ASSISTANT_TOOL_DIFF_MAX_CHARS)
    if (existing.diff !== nextDiff) {
      existing.diff = nextDiff
      changed = true
    }
  }
  return changed
}

function summarizeRawInput(rawInput: unknown): string | undefined {
  if (rawInput === undefined || rawInput === null) return undefined
  if (typeof rawInput === 'string') return rawInput.trim() === '' ? undefined : rawInput
  try {
    return JSON.stringify(rawInput, null, 2)
  } catch {
    return String(rawInput)
  }
}

function extractDiffText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const chunks: string[] = []
  for (const item of content) {
    if (item === null || typeof item !== 'object') continue
    const row = item as { type?: unknown; path?: unknown; oldText?: unknown; newText?: unknown }
    if (row.type !== 'diff') continue
    const path = typeof row.path === 'string' ? row.path : 'file'
    const oldLines = typeof row.oldText === 'string' ? row.oldText.split('\n') : []
    const newLines = typeof row.newText === 'string' ? row.newText.split('\n') : []
    chunks.push(`--- ${path}\n+++ ${path}`)
    for (const line of oldLines.slice(0, 40)) chunks.push(`-${line}`)
    if (oldLines.length > 40) chunks.push(`-… (${String(oldLines.length - 40)} more lines)`)
    for (const line of newLines.slice(0, 40)) chunks.push(`+${line}`)
    if (newLines.length > 40) chunks.push(`+… (${String(newLines.length - 40)} more lines)`)
  }
  return chunks.length > 0 ? chunks.join('\n') : undefined
}

function safeJsonText(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function extractToolContentText(content: unknown): string | undefined {
  if (content === undefined || content === null) return undefined
  if (typeof content === 'string') return content.trim() === '' ? undefined : content
  if (!Array.isArray(content)) {
    const rec = content as { type?: unknown; text?: unknown; content?: unknown }
    if (rec.type === 'text' && typeof rec.text === 'string') return rec.text
    if (rec.type === 'content' && rec.content !== undefined) return extractToolContentText(rec.content)
    return safeJsonText(content)
  }
  const parts: string[] = []
  for (const item of content) {
    if (item === null || typeof item !== 'object') {
      if (typeof item === 'string' && item !== '') parts.push(item)
      continue
    }
    const row = item as { type?: unknown; text?: unknown; content?: unknown }
    // Diff items are formatted separately by `extractDiffText`.
    if (row.type === 'diff') continue
    if (row.type === 'text' && typeof row.text === 'string') {
      if (row.text !== '') parts.push(row.text)
    } else if (row.type === 'content' && row.content !== undefined) {
      const nested = extractToolContentText(row.content)
      if (nested !== undefined && nested !== '') parts.push(nested)
    } else {
      parts.push(safeJsonText(item))
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

function normalizeAcpToolStatus(raw: unknown): AssistantToolCallStatus | undefined {
  if (raw === 'completed') return 'completed'
  if (raw === 'failed' || raw === 'error') return 'failed'
  if (raw === 'cancelled') return 'cancelled'
  if (raw === 'pending' || raw === 'in_progress' || raw === 'running') return 'running'
  return undefined
}

/**
 * Fold one ACP `session/update` payload onto the active assistant message.
 * Returns `true` when any visible field changed and an SSE broadcast is warranted.
 */
export function applyAcpSessionUpdate(target: AssistantChatMessage, update: unknown): boolean {
  if (update === null || typeof update !== 'object' || isChildSessionUpdate(update)) return false
  const row = update as {
    sessionUpdate?: unknown
    toolCallId?: unknown
    kind?: unknown
    content?: unknown
    title?: unknown
    name?: unknown
    status?: unknown
    rawInput?: unknown
    rawOutput?: unknown
  }

  if (row.sessionUpdate === 'agent_message_chunk') {
    const chunk = chunkTextOf(row.content)
    if (chunk === '') return false
    if (target.text.length >= ASSISTANT_MESSAGE_MAX_CHARS) {
      if (target.activity === undefined && target.activityLabel === undefined) return false
      delete target.activity
      delete target.activityLabel
      return true
    }
    const remaining = ASSISTANT_MESSAGE_MAX_CHARS - target.text.length
    target.text += chunk.length <= remaining ? chunk : `${chunk.slice(0, Math.max(0, remaining - 1))}…`
    delete target.activity
    delete target.activityLabel
    return true
  }

  if (row.sessionUpdate === 'agent_thought_chunk' || row.sessionUpdate === 'plan') {
    let changed = false
    if (row.sessionUpdate === 'agent_thought_chunk') {
      const thought = chunkTextOf(row.content)
      if (thought !== '' && appendAssistantReasoning(target, thought)) {
        changed = true
      }
    }
    if (target.text === '' && target.activity !== 'tool') {
      if (setAssistantMessageActivity(target, 'thinking')) changed = true
    }
    return changed
  }

  if (row.sessionUpdate === 'tool_call' || row.sessionUpdate === 'tool_call_update') {
    const status = normalizeAcpToolStatus(row.status)
    const isTerminal = status === 'completed' || status === 'failed' || status === 'cancelled'
    const rawTitle = typeof row.title === 'string' && row.title.trim() !== ''
      ? row.title.trim()
      : typeof row.name === 'string' && row.name.trim() !== ''
        ? row.name.trim()
        : codebuddyMetaOf(row)?.toolName
    const toolId = typeof row.toolCallId === 'string' && row.toolCallId.trim() !== ''
      ? row.toolCallId.trim()
      : undefined
    const inputSummary = summarizeRawInput(row.rawInput)
    const outputText = extractToolContentText(row.content) ?? summarizeRawInput(row.rawOutput)
    const diff = extractDiffText(row.content)

    let changed = false
    if (toolId !== undefined) {
      const patch: AssistantToolCallPatch = {
        id: toolId,
        ...(rawTitle === undefined ? {} : { title: rawTitle }),
        ...(typeof row.kind === 'string' ? { kind: row.kind } : {}),
        ...(status === undefined ? (row.sessionUpdate === 'tool_call' ? { status: 'running' as const } : {}) : { status }),
        ...(inputSummary === undefined ? {} : { inputSummary }),
        ...(outputText === undefined ? {} : (status === 'failed' ? { error: outputText } : { outputSummary: outputText })),
        ...(diff === undefined ? {} : { diff }),
      }
      if (upsertAssistantToolCall(target, patch)) changed = true
    }

    if (isTerminal) {
      if (target.text !== '') {
        if (target.activity !== undefined || target.activityLabel !== undefined) {
          delete target.activity
          delete target.activityLabel
          changed = true
        }
      } else if (setAssistantMessageActivity(target, 'thinking')) {
        changed = true
      }
      return changed
    }

    const label = rawTitle === undefined
      ? undefined
      : rawTitle.length > 60
        ? `${rawTitle.slice(0, 59)}…`
        : rawTitle
    if (row.sessionUpdate === 'tool_call_update' && label === undefined && target.activity === 'tool') {
      return changed
    }
    if (setAssistantMessageActivity(target, 'tool', label)) changed = true
    return changed
  }

  return false
}

export function stripTransientAssistantFields(msg: AssistantChatMessage): AssistantChatMessage {
  if (msg.activity === undefined && msg.activityLabel === undefined) return msg
  const { activity: _activity, activityLabel: _activityLabel, ...rest } = msg
  return rest
}

export type { AssistantToolCallView }
