/**
 * Durable bounded conversation history for the personal assistant's native
 * DSH model channel (`~/.dsh/dsh-ntr/assistant-native-history.json`).
 *
 * Unlike ACP sessions (which recover peer context via `session/load`), the
 * native channel drives `ctx.get('llm').stream()` directly and owns its own
 * persisted turn log. Pruning always drops complete leading user turns so a
 * `tool` result message is never orphaned from its `assistant` `tool-call`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ASSISTANT_MESSAGES_MAX,
  ASSISTANT_NATIVE_HISTORY_FILE,
  ASSISTANT_NATIVE_HISTORY_MAX_CHARS,
  ASSISTANT_NATIVE_HISTORY_MAX_MESSAGES,
  ASSISTANT_NATIVE_HISTORY_VERSION,
  type AssistantChatMessage,
  type AssistantPersistError,
} from '../protocol/assistant.ts'
import { pluginStateDir } from './state-paths.ts'

export interface NativeToolCallBlock {
  type: 'tool-call'
  id: string
  name: string
  arguments: string
}

export interface NativeTextBlock {
  type: 'text'
  text: string
}

export interface NativeImageBlock {
  type: 'image'
  attachment: Record<string, unknown>
}

export type NativeContentBlock = NativeTextBlock | NativeImageBlock | NativeToolCallBlock

export interface StoredNativeUserMessage {
  role: 'user'
  content: Array<NativeTextBlock | NativeImageBlock>
}

export interface StoredNativeAssistantMessage {
  role: 'assistant'
  content: NativeContentBlock[]
  provider: string
  model: string
  replayState?: unknown
}

export interface StoredNativeToolMessage {
  role: 'tool'
  toolCallId: string
  isError?: boolean
  content: NativeTextBlock[]
}

export type StoredNativeLlmMessage =
  | StoredNativeUserMessage
  | StoredNativeAssistantMessage
  | StoredNativeToolMessage

export interface StoredAssistantNativeHistory {
  /** Model-facing multi-turn history (pruned at user-turn boundaries). */
  llmMessages: StoredNativeLlmMessage[]
  /** UI-facing transcript shown in `AssistantChat` across host restarts. */
  uiMessages: AssistantChatMessage[]
  /** SHA-256 hash of the memory bundle last injected into `llmMessages`. */
  injectedMemoryHash?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errnoCode(err: unknown): string | undefined {
  return err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
    ? err.code
    : undefined
}

function writeJsonAtomic(filePath: string, payload: unknown): { ok: true } | AssistantPersistError {
  const temp = `${filePath}.${String(process.pid)}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(temp, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 })
    renameSync(temp, filePath)
    return { ok: true }
  } catch (err) {
    try { rmSync(temp, { force: true }) } catch { /* best effort */ }
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: 'persist_failed', message }
  }
}

function emptyHistory(): StoredAssistantNativeHistory {
  return { llmMessages: [], uiMessages: [] }
}

function estimateMessageChars(msg: StoredNativeLlmMessage): number {
  let chars = 0
  for (const block of msg.content) {
    if (block.type === 'text') chars += block.text.length
    else if (block.type === 'tool-call') chars += block.name.length + block.arguments.length + 16
    else if (block.type === 'image') chars += 256
  }
  return chars
}

/**
 * Bound model-facing history by message count and character budget while
 * dropping only complete leading turns (never leaving an orphan `tool` or
 * `assistant` message ahead of the first retained `user` message).
 */
export function pruneNativeLlmMessages(
  messages: readonly StoredNativeLlmMessage[],
  maxMessages: number = ASSISTANT_NATIVE_HISTORY_MAX_MESSAGES,
  maxChars: number = ASSISTANT_NATIVE_HISTORY_MAX_CHARS,
): StoredNativeLlmMessage[] {
  const copy = [...messages]
  if (copy.length === 0) return copy

  // Ensure the history starts at a user turn; orphan assistant/tool entries are dropped.
  const firstUser = copy.findIndex(msg => msg.role === 'user')
  if (firstUser < 0) return []
  if (firstUser > 0) copy.splice(0, firstUser)

  const totalChars = (): number => copy.reduce((sum, msg) => sum + estimateMessageChars(msg), 0)

  while (copy.length > maxMessages || totalChars() > maxChars) {
    const nextUser = copy.findIndex((msg, index) => index > 0 && msg.role === 'user')
    if (nextUser <= 0) {
      // Single oversized turn: keep it intact unless it contains only one message.
      break
    }
    copy.splice(0, nextUser)
  }
  return copy
}

function parseLlmMessage(raw: unknown): StoredNativeLlmMessage | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.content)) return undefined
  if (raw.role === 'user') {
    const content: Array<NativeTextBlock | NativeImageBlock> = []
    for (const block of raw.content) {
      if (!isRecord(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') {
        content.push({ type: 'text', text: block.text })
      } else if (block.type === 'image' && isRecord(block.attachment)) {
        content.push({ type: 'image', attachment: block.attachment })
      }
    }
    return content.length === 0 ? undefined : { role: 'user', content }
  }
  if (raw.role === 'assistant') {
    if (typeof raw.provider !== 'string' || typeof raw.model !== 'string') return undefined
    const content: NativeContentBlock[] = []
    let droppedAnyBlock = false
    for (const block of raw.content) {
      if (!isRecord(block)) {
        droppedAnyBlock = true
        continue
      }
      if (block.type === 'text' && typeof block.text === 'string') {
        content.push({ type: 'text', text: block.text })
      } else if (
        block.type === 'tool-call'
        && typeof block.id === 'string'
        && typeof block.name === 'string'
        && typeof block.arguments === 'string'
      ) {
        content.push({ type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments })
      } else {
        droppedAnyBlock = true
      }
    }
    if (content.length === 0) return undefined
    const replayState = raw.replayState
    const keepReplayState = replayState !== undefined && (
      !droppedAnyBlock
      || !(isRecord(replayState) && Array.isArray(replayState.blocks))
    )
    return {
      role: 'assistant',
      content,
      provider: raw.provider,
      model: raw.model,
      ...(keepReplayState ? { replayState } : {}),
    }
  }
  if (raw.role === 'tool') {
    if (typeof raw.toolCallId !== 'string' || raw.toolCallId === '') return undefined
    const content: NativeTextBlock[] = []
    for (const block of raw.content) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        content.push({ type: 'text', text: block.text })
      }
    }
    return {
      role: 'tool',
      toolCallId: raw.toolCallId,
      ...(raw.isError === true ? { isError: true } : {}),
      content: content.length > 0 ? content : [{ type: 'text', text: '' }],
    }
  }
  return undefined
}

function parseUiMessage(raw: unknown): AssistantChatMessage | undefined {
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
      }))
    : undefined
  return {
    id: raw.id,
    role: raw.role,
    text: raw.text,
    createdAt: raw.createdAt,
    // A streaming message persisted before restart never finished cleanly.
    ...(status === undefined ? {} : { status: status === 'streaming' ? 'cancelled' : status }),
    ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
  }
}

/** File-backed store for `assistant-native-history.json`. */
export class AssistantNativeHistoryStore {
  private lastWarnedReason: string | undefined

  constructor(
    private readonly filePath: string = join(pluginStateDir(), ASSISTANT_NATIVE_HISTORY_FILE),
    private readonly onWarning: (message: string) => void = message => { console.warn(message) },
  ) {}

  private warnOnce(reason: string): void {
    if (this.lastWarnedReason === reason) return
    this.lastWarnedReason = reason
    this.onWarning(`dsh-ntr assistant-native-history: ${reason} (${this.filePath})`)
  }

  load(): StoredAssistantNativeHistory {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf-8')
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        this.lastWarnedReason = undefined
        return emptyHistory()
      }
      const message = err instanceof Error ? err.message : String(err)
      this.warnOnce(`unable to read history file: ${message}`)
      return emptyHistory()
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.warnOnce(`history file is corrupt: ${message}`)
      return emptyHistory()
    }
    if (!isRecord(parsed) || parsed.version !== ASSISTANT_NATIVE_HISTORY_VERSION) {
      this.warnOnce('history file version is unsupported')
      return emptyHistory()
    }
    this.lastWarnedReason = undefined
    const llmRaw = Array.isArray(parsed.llmMessages) ? parsed.llmMessages : []
    const uiRaw = Array.isArray(parsed.uiMessages) ? parsed.uiMessages : []
    const llmMessages: StoredNativeLlmMessage[] = []
    const expectedToolIds = new Set<string>()
    for (const item of llmRaw) {
      const valid = parseLlmMessage(item)
      if (valid === undefined) continue
      if (valid.role === 'tool') {
        if (!expectedToolIds.has(valid.toolCallId)) continue
        expectedToolIds.delete(valid.toolCallId)
        llmMessages.push(valid)
        continue
      }
      expectedToolIds.clear()
      if (valid.role === 'assistant') {
        for (const block of valid.content) {
          if (block.type === 'tool-call') expectedToolIds.add(block.id)
        }
      }
      llmMessages.push(valid)
    }
    const uiMessages: AssistantChatMessage[] = []
    for (const item of uiRaw) {
      const valid = parseUiMessage(item)
      if (valid !== undefined) uiMessages.push(valid)
    }
    return {
      llmMessages: pruneNativeLlmMessages(llmMessages),
      uiMessages: uiMessages.slice(-ASSISTANT_MESSAGES_MAX),
      ...(typeof parsed.injectedMemoryHash === 'string' ? { injectedMemoryHash: parsed.injectedMemoryHash } : {}),
    }
  }

  save(history: StoredAssistantNativeHistory): { ok: true } | AssistantPersistError {
    const llmMessages = pruneNativeLlmMessages(history.llmMessages)
    const uiMessages = history.uiMessages.slice(-ASSISTANT_MESSAGES_MAX)
    return writeJsonAtomic(this.filePath, {
      version: ASSISTANT_NATIVE_HISTORY_VERSION,
      llmMessages,
      uiMessages,
      ...(history.injectedMemoryHash === undefined ? {} : { injectedMemoryHash: history.injectedMemoryHash }),
    })
  }

  clear(): { ok: true } | AssistantPersistError {
    if (!existsSync(this.filePath)) return { ok: true }
    return writeJsonAtomic(this.filePath, {
      version: ASSISTANT_NATIVE_HISTORY_VERSION,
      llmMessages: [],
      uiMessages: [],
    })
  }
}
