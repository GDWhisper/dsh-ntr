/**
 * Durable bounded conversation history for the personal assistant's native
 * DSH model channel (`~/.dsh/dsh-ntr/assistant-native-history.json`).
 *
 * Unlike ACP sessions (which recover peer context via `session/load`), the
 * native channel drives `ctx.get('llm').stream()` directly and owns its own
 * persisted turn log. Pruning always drops complete leading user turns so a
 * `tool` result message is never orphaned from its `assistant` `tool-call`.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ASSISTANT_MESSAGES_MAX,
  ASSISTANT_NATIVE_HISTORY_FILE,
  ASSISTANT_NATIVE_HISTORY_MAX_CHARS,
  ASSISTANT_NATIVE_HISTORY_MAX_MESSAGES,
  type AssistantChatMessage,
  type AssistantPersistError,
} from '../protocol/assistant.ts'
import {
  ASSISTANT_CONTEXT_FOLD_TOOL_AFTER_TURNS,
  ASSISTANT_CONTEXT_FOLD_TOOL_MAX_CHARS,
  ASSISTANT_CONTEXT_IMAGE_TOKEN_ESTIMATE,
  ASSISTANT_CONTEXT_MAX_KEEP_TURNS,
  ASSISTANT_CONTEXT_MIN_KEEP_TURNS,
  estimateAssistantTokens,
} from '../protocol/assistant-context.ts'
import { pluginStateDir } from './state-paths.ts'

export const NATIVE_HISTORY_SCHEMA_VERSION = 2

export interface StoredRollingSummary {
  text: string
  updatedAt: number
  coveredTurns: number
}

export interface StoredShadowSummary {
  text: string
  /** Number of leading `llmMessages` covered by this shadow summary. */
  coveredMessageCount: number
  /** SHA-256 digest of the exact covered prefix to detect any mutation/re-index. */
  headDigest?: string
  modelKey: string
  createdAt: number
  estimatedTokens: number
}

/** Compute a deterministic digest over a slice of stored native messages. */
export function nativeHeadDigest(messages: readonly StoredNativeLlmMessage[]): string {
  return createHash('sha256').update(JSON.stringify(messages), 'utf8').digest('hex').slice(0, 24)
}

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
  /** Compacted rolling summary of older evicted turns. */
  rollingSummary?: StoredRollingSummary
  /** Warm-cache shadow summary prepared before cache expiry (never mutates raw history until applied). */
  shadowSummary?: StoredShadowSummary
  /** Timestamp of the last completed turn (used for cold-wake checks). */
  lastTurnAt?: number
  /** Latest upstream-reported input token count (when provided by the LLM runtime). */
  lastInputTokens?: number
  /** Cached model context window (positive integer tokens), scoped by `contextWindowModelKey`. */
  contextWindow?: number
  /** `provider\0model` key identifying which model `contextWindow` belongs to. */
  contextWindowModelKey?: string
}

export function normalizeContextWindow(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const floored = Math.floor(value)
  return floored >= 1 ? floored : undefined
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

/** Estimate tokens for one stored native message (conservative CJK/ASCII + image heuristic). */
export function estimateNativeMessageTokens(msg: StoredNativeLlmMessage): number {
  let tokens = 4
  for (const block of msg.content) {
    if (block.type === 'text') tokens += estimateAssistantTokens(block.text)
    else if (block.type === 'tool-call') tokens += estimateAssistantTokens(block.name) + estimateAssistantTokens(block.arguments) + 8
    else if (block.type === 'image') tokens += ASSISTANT_CONTEXT_IMAGE_TOKEN_ESTIMATE
  }
  return tokens
}

/** Estimate total tokens for a history array plus optional rolling summary text. */
export function estimateNativeHistoryTokens(
  messages: readonly StoredNativeLlmMessage[],
  rollingSummaryText?: string,
): number {
  let sum = rollingSummaryText !== undefined && rollingSummaryText !== ''
    ? estimateAssistantTokens(rollingSummaryText) + 24
    : 0
  for (const msg of messages) sum += estimateNativeMessageTokens(msg)
  return sum
}

/**
 * Zero-cost observation masking: fold bulky tool outputs older than
 * `afterTurns` user turns into a compact single-line placeholder while
 * preserving tool-call pairing and error markers.
 */
export function foldOldToolOutputs(
  messages: readonly StoredNativeLlmMessage[],
  afterTurns: number = ASSISTANT_CONTEXT_FOLD_TOOL_AFTER_TURNS,
  maxChars: number = ASSISTANT_CONTEXT_FOLD_TOOL_MAX_CHARS,
): StoredNativeLlmMessage[] {
  if (afterTurns <= 0) return [...messages]
  const userIndices: number[] = []
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === 'user') userIndices.push(i)
  }
  if (userIndices.length <= afterTurns) return [...messages]
  const cutoff = userIndices[userIndices.length - afterTurns]!
  return messages.map((msg, index) => {
    if (index >= cutoff || msg.role !== 'tool') return msg
    const fullText = msg.content.map(b => b.text).join('')
    if (fullText.length <= maxChars) return msg
    const tag = msg.isError === true ? 'error tool output' : 'tool output'
    const marker = `[folded ${tag}; original ${String(fullText.length)} chars]`
    return { ...msg, content: [{ type: 'text', text: marker }] }
  })
}

/**
 * Split `messages` at a complete user-turn boundary for rolling compaction.
 * Returns `{ head, tail, headTurns }`, or `undefined` if there are too few
 * turns to compact safely.
 */
export function splitTurnsForCompaction(
  messages: readonly StoredNativeLlmMessage[],
  keepBudgetTokens: number,
  minKeepTurns: number = ASSISTANT_CONTEXT_MIN_KEEP_TURNS,
  maxKeepTurns: number = ASSISTANT_CONTEXT_MAX_KEEP_TURNS,
): { head: StoredNativeLlmMessage[]; tail: StoredNativeLlmMessage[]; headTurns: number } | undefined {
  const userStarts: number[] = []
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === 'user') userStarts.push(i)
  }
  if (userStarts.length <= minKeepTurns) return undefined

  let keepTurns = 0
  let keptTokens = 0
  let splitIndex = messages.length
  for (let t = userStarts.length - 1; t >= 0; t--) {
    const start = userStarts[t]!
    const end = t + 1 < userStarts.length ? userStarts[t + 1]! : messages.length
    let turnTokens = 0
    for (let i = start; i < end; i++) turnTokens += estimateNativeMessageTokens(messages[i]!)
    if (keepTurns >= minKeepTurns && (keepTurns >= maxKeepTurns || keptTokens + turnTokens > keepBudgetTokens)) {
      break
    }
    keptTokens += turnTokens
    keepTurns++
    splitIndex = start
  }
  if (splitIndex <= 0) return undefined
  const headTurns = userStarts.filter(idx => idx < splitIndex).length
  if (headTurns <= 0) return undefined
  return {
    head: messages.slice(0, splitIndex),
    tail: messages.slice(splitIndex),
    headTurns,
  }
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
    if (!isRecord(parsed) || (parsed.version !== 1 && parsed.version !== NATIVE_HISTORY_SCHEMA_VERSION)) {
      this.warnOnce('history file version is unsupported')
      return emptyHistory()
    }
    this.lastWarnedReason = undefined
    const llmRaw = Array.isArray(parsed.llmMessages) ? parsed.llmMessages : []
    const uiRaw = Array.isArray(parsed.uiMessages) ? parsed.uiMessages : []
    const llmMessages: StoredNativeLlmMessage[] = []
    const expectedToolIds = new Set<string>()
    let droppedAnyMessage = false
    for (const item of llmRaw) {
      const valid = parseLlmMessage(item)
      if (valid === undefined) {
        droppedAnyMessage = true
        continue
      }
      if (valid.role === 'tool') {
        if (!expectedToolIds.has(valid.toolCallId)) {
          droppedAnyMessage = true
          continue
        }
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
    const pruned = pruneNativeLlmMessages(llmMessages)
    const historyModified = droppedAnyMessage || pruned.length < llmMessages.length
    const rollingRaw = isRecord(parsed.rollingSummary) ? parsed.rollingSummary : undefined
    const rollingSummary: StoredRollingSummary | undefined =
      rollingRaw !== undefined
      && typeof rollingRaw.text === 'string'
      && rollingRaw.text.trim() !== ''
      && typeof rollingRaw.updatedAt === 'number'
      && Number.isFinite(rollingRaw.updatedAt)
      && rollingRaw.updatedAt >= 0
      && typeof rollingRaw.coveredTurns === 'number'
      && Number.isInteger(rollingRaw.coveredTurns)
      && rollingRaw.coveredTurns >= 0
        ? { text: rollingRaw.text, updatedAt: rollingRaw.updatedAt, coveredTurns: rollingRaw.coveredTurns }
        : undefined
    const shadowRaw = !historyModified && isRecord(parsed.shadowSummary) ? parsed.shadowSummary : undefined
    const shadowCount = shadowRaw !== undefined && typeof shadowRaw.coveredMessageCount === 'number'
      ? shadowRaw.coveredMessageCount
      : -1
    const shadowDigestOk =
      shadowRaw !== undefined
      && (shadowRaw.headDigest === undefined
        || (typeof shadowRaw.headDigest === 'string'
          && Number.isInteger(shadowCount)
          && shadowCount > 0
          && shadowCount < pruned.length
          && shadowRaw.headDigest === nativeHeadDigest(pruned.slice(0, shadowCount))))
    const shadowSummary: StoredShadowSummary | undefined =
      shadowRaw !== undefined
      && typeof shadowRaw.text === 'string'
      && shadowRaw.text.trim() !== ''
      && Number.isInteger(shadowCount)
      && shadowCount > 0
      && shadowCount < pruned.length
      && pruned[shadowCount]?.role === 'user'
      && shadowDigestOk
      && typeof shadowRaw.modelKey === 'string'
      && typeof shadowRaw.createdAt === 'number'
      && Number.isFinite(shadowRaw.createdAt)
      && shadowRaw.createdAt >= 0
      && typeof shadowRaw.estimatedTokens === 'number'
      && Number.isFinite(shadowRaw.estimatedTokens)
      && shadowRaw.estimatedTokens >= 0
        ? {
            text: shadowRaw.text,
            coveredMessageCount: shadowCount,
            ...(typeof shadowRaw.headDigest === 'string' ? { headDigest: shadowRaw.headDigest } : {}),
            modelKey: shadowRaw.modelKey,
            createdAt: shadowRaw.createdAt,
            estimatedTokens: shadowRaw.estimatedTokens,
          }
        : undefined
    const validLastInputTokens =
      !historyModified
      && typeof parsed.lastInputTokens === 'number'
      && Number.isFinite(parsed.lastInputTokens)
      && parsed.lastInputTokens > 0
        ? Math.round(parsed.lastInputTokens)
        : undefined
    const normalizedWindow = normalizeContextWindow(parsed.contextWindow)
    const validContextWindow =
      normalizedWindow !== undefined
      && typeof parsed.contextWindowModelKey === 'string'
      && parsed.contextWindowModelKey !== ''
        ? normalizedWindow
        : undefined
    return {
      llmMessages: pruned,
      uiMessages: uiMessages.slice(-ASSISTANT_MESSAGES_MAX),
      ...(typeof parsed.injectedMemoryHash === 'string' && !historyModified ? { injectedMemoryHash: parsed.injectedMemoryHash } : {}),
      ...(rollingSummary === undefined ? {} : { rollingSummary }),
      ...(shadowSummary === undefined ? {} : { shadowSummary }),
      ...(typeof parsed.lastTurnAt === 'number' && Number.isFinite(parsed.lastTurnAt) && parsed.lastTurnAt >= 0 ? { lastTurnAt: parsed.lastTurnAt } : {}),
      ...(validLastInputTokens === undefined ? {} : { lastInputTokens: validLastInputTokens }),
      ...(validContextWindow === undefined ? {} : {
        contextWindow: validContextWindow,
        contextWindowModelKey: parsed.contextWindowModelKey as string,
      }),
    }
  }

  save(history: StoredAssistantNativeHistory): { ok: true } | AssistantPersistError {
    const llmMessages = pruneNativeLlmMessages(history.llmMessages)
    const uiMessages = history.uiMessages.slice(-ASSISTANT_MESSAGES_MAX)
    const normalizedWindow = normalizeContextWindow(history.contextWindow)
    const hasContextWindow =
      normalizedWindow !== undefined
      && typeof history.contextWindowModelKey === 'string'
      && history.contextWindowModelKey !== ''
    return writeJsonAtomic(this.filePath, {
      version: NATIVE_HISTORY_SCHEMA_VERSION,
      llmMessages,
      uiMessages,
      ...(history.injectedMemoryHash === undefined ? {} : { injectedMemoryHash: history.injectedMemoryHash }),
      ...(history.rollingSummary === undefined ? {} : { rollingSummary: history.rollingSummary }),
      ...(history.shadowSummary === undefined ? {} : { shadowSummary: history.shadowSummary }),
      ...(history.lastTurnAt === undefined ? {} : { lastTurnAt: history.lastTurnAt }),
      ...(history.lastInputTokens === undefined ? {} : { lastInputTokens: history.lastInputTokens }),
      ...(hasContextWindow ? {
        contextWindow: normalizedWindow,
        contextWindowModelKey: history.contextWindowModelKey,
      } : {}),
    })
  }

  clear(): { ok: true } | AssistantPersistError {
    if (!existsSync(this.filePath)) return { ok: true }
    return writeJsonAtomic(this.filePath, {
      version: NATIVE_HISTORY_SCHEMA_VERSION,
      llmMessages: [],
      uiMessages: [],
    })
  }
}
