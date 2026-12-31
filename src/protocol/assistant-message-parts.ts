/**
 * Pure protocol types, size caps, and shared sanitizers for structured
 * assistant message parts (`reasoning`, `toolCalls`, structured error fields,
 * notice markers, and bounded persisted UI history budgets).
 */

export const ASSISTANT_REASONING_MAX_CHARS = 16_000
export const ASSISTANT_TOOL_CALLS_MAX = 32
export const ASSISTANT_TOOL_TITLE_MAX_CHARS = 120
export const ASSISTANT_TOOL_INPUT_MAX_CHARS = 2_000
export const ASSISTANT_TOOL_OUTPUT_MAX_CHARS = 4_000
export const ASSISTANT_TOOL_ERROR_MAX_CHARS = 1_000
export const ASSISTANT_TOOL_DIFF_MAX_CHARS = 4_000
export const ASSISTANT_ERROR_MESSAGE_MAX_CHARS = 2_000
export const ASSISTANT_ERROR_CODE_MAX_CHARS = 128
export const ASSISTANT_PERSISTED_UI_MAX_CHARS = 1_500_000
export const ASSISTANT_MEDIA_ROUTE_PATH = '/api/acp/assistant-media'
export const ASSISTANT_MEDIA_ID_RE = /^[A-Za-z0-9_-]{16,48}$/

export type AssistantToolCallStatus = 'running' | 'completed' | 'failed' | 'cancelled'
export type AssistantChatMessageKind = 'notice'

export interface AssistantToolCallView {
  id: string
  title: string
  kind?: string
  status: AssistantToolCallStatus
  inputSummary?: string
  outputSummary?: string
  error?: string
  diff?: string
}

export interface AssistantMediaAttachmentLike {
  kind: 'image' | 'file'
  name: string
  mimeType?: string
  bytes: number
  thumbnailUrl?: string
}

export interface AssistantPersistedMessageShape {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: number
  status?: 'streaming' | 'done' | 'error' | 'cancelled'
  attachments?: AssistantMediaAttachmentLike[]
  kind?: AssistantChatMessageKind
  reasoning?: string
  toolCalls?: AssistantToolCallView[]
  errorCode?: string
  errorMessage?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function capAssistantText(value: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (value.length <= maxChars) return value
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`
}

export function isValidAssistantThumbnailUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const prefix = `${ASSISTANT_MEDIA_ROUTE_PATH}?id=`
  if (!value.startsWith(prefix)) return false
  const id = value.slice(prefix.length)
  return ASSISTANT_MEDIA_ID_RE.test(id)
}

export function assistantMediaIdFromUrl(url: string | undefined): string | undefined {
  if (!isValidAssistantThumbnailUrl(url)) return undefined
  return url.slice(`${ASSISTANT_MEDIA_ROUTE_PATH}?id=`.length)
}

export function sanitizeAssistantToolCall(raw: unknown): AssistantToolCallView | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== 'string' || raw.id === '') return undefined
  const titleRaw = typeof raw.title === 'string' && raw.title.trim() !== '' ? raw.title.trim() : raw.id
  const status: AssistantToolCallStatus =
    raw.status === 'running' || raw.status === 'completed' || raw.status === 'failed' || raw.status === 'cancelled'
      ? raw.status
      : 'completed'
  const out: AssistantToolCallView = {
    id: capAssistantText(raw.id, 128),
    title: capAssistantText(titleRaw, ASSISTANT_TOOL_TITLE_MAX_CHARS),
    status,
  }
  if (typeof raw.kind === 'string' && raw.kind.trim() !== '') {
    out.kind = capAssistantText(raw.kind.trim(), 48)
  }
  if (typeof raw.inputSummary === 'string' && raw.inputSummary !== '') {
    out.inputSummary = capAssistantText(raw.inputSummary, ASSISTANT_TOOL_INPUT_MAX_CHARS)
  }
  if (typeof raw.outputSummary === 'string' && raw.outputSummary !== '') {
    out.outputSummary = capAssistantText(raw.outputSummary, ASSISTANT_TOOL_OUTPUT_MAX_CHARS)
  }
  if (typeof raw.error === 'string' && raw.error !== '') {
    out.error = capAssistantText(raw.error, ASSISTANT_TOOL_ERROR_MAX_CHARS)
  }
  if (typeof raw.diff === 'string' && raw.diff !== '') {
    out.diff = capAssistantText(raw.diff, ASSISTANT_TOOL_DIFF_MAX_CHARS)
  }
  return out
}

export function cloneAssistantToolCalls(
  toolCalls: readonly AssistantToolCallView[] | undefined,
): AssistantToolCallView[] | undefined {
  if (toolCalls === undefined || toolCalls.length === 0) return undefined
  return toolCalls.map(tc => ({ ...tc }))
}

export function cloneAssistantUiMessage<T extends AssistantPersistedMessageShape>(msg: T): T {
  const clonedTools = cloneAssistantToolCalls(msg.toolCalls)
  const clonedAttachments = msg.attachments === undefined
    ? undefined
    : msg.attachments.map(att => ({ ...att }))
  return {
    ...msg,
    ...(clonedTools === undefined ? {} : { toolCalls: clonedTools }),
    ...(clonedAttachments === undefined ? {} : { attachments: clonedAttachments }),
  }
}

/** Shared parser/sanitizer for persisted ACP and native UI message logs. */
export function parseAssistantUiMessage(raw: unknown): AssistantPersistedMessageShape | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== 'string' || raw.id === '') return undefined
  if (raw.role !== 'user' && raw.role !== 'assistant') return undefined
  if (typeof raw.text !== 'string') return undefined
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return undefined

  const status = raw.status === 'streaming' || raw.status === 'done' || raw.status === 'error' || raw.status === 'cancelled'
    ? raw.status
    : undefined
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .filter(item =>
        (item.kind === 'image' || item.kind === 'file')
        && typeof item.name === 'string'
        && typeof item.bytes === 'number'
        && Number.isFinite(item.bytes),
      )
      .map(item => ({
        kind: item.kind as 'image' | 'file',
        name: item.name as string,
        bytes: item.bytes as number,
        ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
        ...(isValidAssistantThumbnailUrl(item.thumbnailUrl) ? { thumbnailUrl: item.thumbnailUrl } : {}),
      }))
    : undefined

  const toolCalls: AssistantToolCallView[] = []
  if (Array.isArray(raw.toolCalls)) {
    for (const entry of raw.toolCalls) {
      const sanitized = sanitizeAssistantToolCall(entry)
      if (sanitized !== undefined) {
        // A tool call still marked running before restart never finished cleanly.
        toolCalls.push(sanitized.status === 'running' ? { ...sanitized, status: 'cancelled' } : sanitized)
      }
    }
  }

  const reasoning = typeof raw.reasoning === 'string' && raw.reasoning !== ''
    ? capAssistantText(raw.reasoning, ASSISTANT_REASONING_MAX_CHARS)
    : undefined
  const errorCode = typeof raw.errorCode === 'string' && raw.errorCode.trim() !== ''
    ? capAssistantText(raw.errorCode.trim(), ASSISTANT_ERROR_CODE_MAX_CHARS)
    : undefined
  const errorMessage = typeof raw.errorMessage === 'string' && raw.errorMessage !== ''
    ? capAssistantText(raw.errorMessage, ASSISTANT_ERROR_MESSAGE_MAX_CHARS)
    : undefined
  const kind: AssistantChatMessageKind | undefined = raw.kind === 'notice' ? 'notice' : undefined

  return {
    id: raw.id,
    role: raw.role,
    text: raw.text,
    createdAt: raw.createdAt,
    // A streaming message persisted before restart never finished cleanly.
    ...(status === undefined ? {} : { status: status === 'streaming' ? 'cancelled' : status }),
    ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
    ...(kind === undefined ? {} : { kind }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(toolCalls.length === 0 ? {} : { toolCalls: toolCalls.slice(-ASSISTANT_TOOL_CALLS_MAX) }),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(errorMessage === undefined ? {} : { errorMessage }),
  }
}

function estimateUiMessageChars(msg: AssistantPersistedMessageShape): number {
  let total = msg.text.length + (msg.reasoning?.length ?? 0) + (msg.errorMessage?.length ?? 0) + 128
  if (msg.toolCalls !== undefined) {
    for (const tc of msg.toolCalls) {
      total += tc.title.length
        + (tc.inputSummary?.length ?? 0)
        + (tc.outputSummary?.length ?? 0)
        + (tc.error?.length ?? 0)
        + (tc.diff?.length ?? 0)
        + 64
    }
  }
  return total
}

/**
 * Trim oldest messages so persisted UI logs respect both count and total char
 * budgets while preserving the most recent turn even if it is large.
 */
export function trimAssistantUiMessagesToBudget<T extends AssistantPersistedMessageShape>(
  messages: readonly T[],
  maxMessages: number,
  maxChars: number = ASSISTANT_PERSISTED_UI_MAX_CHARS,
): T[] {
  if (maxMessages <= 0 || messages.length === 0) return []
  const sliced = messages.slice(-maxMessages)
  let total = 0
  let keepFrom = sliced.length
  for (let i = sliced.length - 1; i >= 0; i--) {
    const cost = estimateUiMessageChars(sliced[i]!)
    if (keepFrom < sliced.length && total + cost > maxChars) break
    total += cost
    keepFrom = i
  }
  return sliced.slice(keepFrom)
}
