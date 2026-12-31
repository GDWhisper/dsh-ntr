/**
 * Durable UI transcript store for the personal assistant's ACP channel
 * (`~/.dsh/dsh-ntr/assistant-acp-history.json`).
 *
 * The peer ACP agent owns model-facing context recovery via `session/load`;
 * this file keeps the visible chat bubbles across host restarts without ever
 * persisting raw attachment base64 or injected `<assistant-instructions>` / `<assistant-memory>` envelopes.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ASSISTANT_MESSAGES_MAX,
  type AssistantChatMessage,
  type AssistantPersistError,
} from '../protocol/assistant.ts'
import {
  parseAssistantUiMessage,
  trimAssistantUiMessagesToBudget,
} from '../protocol/assistant-message-parts.ts'
import {
  ASSISTANT_ACP_HISTORY_FILE,
  ASSISTANT_ACP_HISTORY_VERSION,
} from '../protocol/assistant-memory.ts'
import { pluginStateDir } from './state-paths.ts'

export interface StoredAssistantAcpHistory {
  messages: AssistantChatMessage[]
  /** SHA-256 hash of the memory bundle last injected into the bound ACP session. */
  injectedMemoryHash?: string
  /** ACP session id corresponding to `injectedMemoryHash` (invalidates on session reset/switch). */
  injectedSessionId?: string
  /** ACP session id that has already received the `<assistant-instructions>` first-turn envelope. */
  injectedInstructionsSessionId?: string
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
    return { ok: false, error: 'persist_failed', message: err instanceof Error ? err.message : String(err) }
  }
}

export class AssistantAcpHistoryStore {
  private lastWarnedReason: string | undefined

  constructor(
    private readonly filePath: string = join(pluginStateDir(), ASSISTANT_ACP_HISTORY_FILE),
    private readonly onWarning: (message: string) => void = message => { console.warn(message) },
  ) {}

  private warnOnce(reason: string): void {
    if (this.lastWarnedReason === reason) return
    this.lastWarnedReason = reason
    this.onWarning(`dsh-ntr assistant-acp-history: ${reason} (${this.filePath})`)
  }

  load(): StoredAssistantAcpHistory {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf-8')
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        this.lastWarnedReason = undefined
        return { messages: [] }
      }
      this.warnOnce(`unable to read history file: ${err instanceof Error ? err.message : String(err)}`)
      return { messages: [] }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch (err) {
      this.warnOnce(`history file is corrupt: ${err instanceof Error ? err.message : String(err)}`)
      return { messages: [] }
    }
    if (!isRecord(parsed) || parsed.version !== ASSISTANT_ACP_HISTORY_VERSION) {
      this.warnOnce('history file version is unsupported')
      return { messages: [] }
    }
    this.lastWarnedReason = undefined
    const messagesRaw = Array.isArray(parsed.messages) ? parsed.messages : []
    const messages: AssistantChatMessage[] = []
    for (const item of messagesRaw) {
      const parsedMsg = parseAssistantUiMessage(item)
      if (parsedMsg !== undefined) messages.push(parsedMsg as AssistantChatMessage)
    }
    return {
      messages: trimAssistantUiMessagesToBudget(messages, ASSISTANT_MESSAGES_MAX),
      ...(typeof parsed.injectedMemoryHash === 'string' ? { injectedMemoryHash: parsed.injectedMemoryHash } : {}),
      ...(typeof parsed.injectedSessionId === 'string' ? { injectedSessionId: parsed.injectedSessionId } : {}),
      ...(typeof parsed.injectedInstructionsSessionId === 'string' ? { injectedInstructionsSessionId: parsed.injectedInstructionsSessionId } : {}),
    }
  }

  save(history: StoredAssistantAcpHistory): { ok: true } | AssistantPersistError {
    return writeJsonAtomic(this.filePath, {
      version: ASSISTANT_ACP_HISTORY_VERSION,
      messages: trimAssistantUiMessagesToBudget(history.messages, ASSISTANT_MESSAGES_MAX),
      ...(history.injectedMemoryHash === undefined ? {} : { injectedMemoryHash: history.injectedMemoryHash }),
      ...(history.injectedSessionId === undefined ? {} : { injectedSessionId: history.injectedSessionId }),
      ...(history.injectedInstructionsSessionId === undefined ? {} : { injectedInstructionsSessionId: history.injectedInstructionsSessionId }),
    })
  }

  clear(): { ok: true } | AssistantPersistError {
    if (!existsSync(this.filePath)) return { ok: true }
    return writeJsonAtomic(this.filePath, {
      version: ASSISTANT_ACP_HISTORY_VERSION,
      messages: [],
    })
  }
}
