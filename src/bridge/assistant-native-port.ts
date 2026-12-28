/**
 * Stateful turn/history controller for the assistant's native DSH model channel.
 *
 * Keeps `src/bridge/assistant-service.ts` small while owning:
 * - Lazy loading and atomic saving of `assistant-native-history.json`
 * - In-flight `AbortController` and live streaming bubble updates
 * - Explicit binding view computation (`ready` / `unconfigured` / `error`)
 */
import {
  ASSISTANT_MESSAGE_MAX_CHARS,
  ASSISTANT_MESSAGES_MAX,
  type AssistantAttachmentInput,
  type AssistantBindingView,
  type AssistantChatMessage,
  type AssistantSettings,
} from '../protocol/assistant.ts'
import type { AssistantNativeRunner, AssistantNativeRunErrorCode } from './assistant-native.ts'
import {
  pruneNativeLlmMessages,
  type AssistantNativeHistoryStore,
  type StoredNativeLlmMessage,
} from './assistant-native-store.ts'

export interface AssistantNativePortDeps {
  runner: AssistantNativeRunner
  historyStore: AssistantNativeHistoryStore
  getSettings: () => AssistantSettings
  onBindingChange: () => void
  onMessagesChange: () => void
  /** Returns cache-friendly memory block + hash for first turn or delta update. */
  getMemoryContext?: (tag: 'assistant-memory' | 'memory-update') => { text: string; hash: string } | undefined
  /** Invoked when a native assistant turn settles with `ok: true`. */
  onTurnComplete?: () => void
  now?: () => number
}

export type AssistantNativePromptResult =
  | { ok: true; sessionId: string; turnId: string }
  | { ok: false; error: AssistantNativeRunErrorCode | 'turn_in_flight' | 'empty_prompt'; message: string }

export class AssistantNativePort {
  private readonly now: () => number
  private llmMessages: StoredNativeLlmMessage[] = []
  private uiMessages: AssistantChatMessage[] = []
  private injectedMemoryHash: string | undefined
  private loaded = false
  private abortController: AbortController | undefined
  private activeMsgId: string | undefined
  private lastError: string | undefined
  private seq = 0

  constructor(private readonly deps: AssistantNativePortDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const loaded = this.deps.historyStore.load()
    this.llmMessages = loaded.llmMessages
    this.uiMessages = loaded.uiMessages
    this.injectedMemoryHash = loaded.injectedMemoryHash
  }

  isBusy(): boolean {
    return this.abortController !== undefined
  }

  getMessages(): AssistantChatMessage[] {
    this.ensureLoaded()
    return this.uiMessages.map(msg => ({ ...msg }))
  }

  noteTaskNotice(text: string, status: 'done' | 'error' | 'cancelled'): void {
    this.ensureLoaded()
    const trimmed = text.trim()
    if (trimmed === '') return
    const id = `nn-${String(this.now())}-${String(++this.seq)}`
    this.pushUi({ id, role: 'assistant', text: trimmed, createdAt: this.now(), status })
    if (!this.persist()) this.deps.onBindingChange()
  }

  getBindingView(): AssistantBindingView {
    const settings = this.deps.getSettings()
    const model = settings.nativeModel
    if (model === undefined) {
      return {
        state: 'unconfigured',
        channel: 'native',
        message: 'No DSH native model is configured for the assistant',
      }
    }
    if (this.lastError !== undefined) {
      return {
        state: 'error',
        channel: 'native',
        provider: model.provider,
        model: model.model,
        effort: settings.nativeEffort ?? null,
        message: this.lastError,
      }
    }
    return {
      state: 'ready',
      channel: 'native',
      provider: model.provider,
      model: model.model,
      effort: settings.nativeEffort ?? null,
    }
  }

  clearError(): void {
    this.lastError = undefined
  }

  startPrompt(text: string, attachments?: readonly AssistantAttachmentInput[]): AssistantNativePromptResult {
    this.ensureLoaded()
    const hasAttachments = attachments !== undefined && attachments.length > 0
    if (text === '' && !hasAttachments) {
      return { ok: false, error: 'empty_prompt', message: 'Prompt text or attachment is required' }
    }
    if (this.abortController !== undefined) {
      return { ok: false, error: 'turn_in_flight', message: 'An assistant turn is already running' }
    }
    const settings = this.deps.getSettings()
    if (settings.nativeModel === undefined) {
      this.lastError = undefined
      this.deps.onBindingChange()
      return {
        ok: false,
        error: 'unconfigured',
        message: 'No DSH native model is configured for the assistant',
      }
    }

    const controller = new AbortController()
    this.abortController = controller
    const turnId = `nt-${String(this.now())}-${String(++this.seq)}`
    const createdAt = this.now()
    const userMsgId = `nu-${String(createdAt)}-${String(this.seq)}`
    const assistantMsgId = `na-${String(createdAt)}-${String(this.seq)}`
    this.activeMsgId = assistantMsgId
    this.pushUi({
      id: userMsgId,
      role: 'user',
      text,
      createdAt,
      status: 'done',
      ...(hasAttachments
        ? {
            attachments: attachments.map(att => ({
              kind: att.kind,
              name: att.name,
              ...(att.mimeType === undefined ? {} : { mimeType: att.mimeType }),
              bytes: att.bytes,
            })),
          }
        : {}),
    })
    this.pushUi({ id: assistantMsgId, role: 'assistant', text: '', createdAt, status: 'streaming' })
    this.lastError = undefined
    this.deps.onMessagesChange()
    this.deps.onBindingChange()

    const historySnapshot = [...this.llmMessages]
    const isInitialInjection = historySnapshot.length === 0 || this.injectedMemoryHash === undefined
    const memoryBundle = this.deps.getMemoryContext?.(isInitialInjection ? 'assistant-memory' : 'memory-update')
    let memoryPrefix: string | undefined
    let pendingMemoryHash: string | undefined
    if (memoryBundle !== undefined && memoryBundle.text !== '' && (isInitialInjection || memoryBundle.hash !== this.injectedMemoryHash)) {
      memoryPrefix = memoryBundle.text
      pendingMemoryHash = memoryBundle.hash
    }
    void this.deps.runner
      .run({
        settings,
        history: historySnapshot,
        text,
        ...(memoryPrefix === undefined ? {} : { memoryPrefix }),
        attachments,
        signal: controller.signal,
        onTextDelta: delta => {
          if (this.activeMsgId !== assistantMsgId) return
          const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
          if (target === undefined) return
          if (target.text.length >= ASSISTANT_MESSAGE_MAX_CHARS) return
          const remaining = ASSISTANT_MESSAGE_MAX_CHARS - target.text.length
          target.text += delta.length <= remaining ? delta : `${delta.slice(0, Math.max(0, remaining - 1))}…`
          this.deps.onMessagesChange()
        },
      })
      .then(result => {
        if (this.abortController !== controller) return
        const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
        if (result.ok) {
          this.llmMessages.push(...result.messagesToAppend)
          if (pendingMemoryHash !== undefined) {
            this.injectedMemoryHash = pendingMemoryHash
          }
          if (target !== undefined) {
            target.status = 'done'
            if (target.text === '' && result.text !== '') target.text = result.text
          }
          this.lastError = undefined
        } else if (result.error === 'cancelled') {
          if (target !== undefined) target.status = 'cancelled'
          this.lastError = undefined
        } else {
          if (target !== undefined) {
            target.status = 'error'
            if (target.text === '') target.text = result.message
          }
          this.lastError = result.message
        }
        this.abortController = undefined
        this.activeMsgId = undefined
        this.persist()
        this.deps.onMessagesChange()
        this.deps.onBindingChange()
        if (result.ok) this.deps.onTurnComplete?.()
      })
      .catch(err => {
        if (this.abortController !== controller) return
        const message = err instanceof Error ? err.message : String(err)
        const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
        if (target !== undefined) {
          target.status = 'error'
          if (target.text === '') target.text = message
        }
        this.lastError = message
        this.abortController = undefined
        this.activeMsgId = undefined
        this.persist()
        this.deps.onMessagesChange()
        this.deps.onBindingChange()
      })

    return { ok: true, sessionId: 'native', turnId }
  }

  cancel(): void {
    this.abortController?.abort()
  }

  reset(opts?: { abortInFlight?: boolean }): { ok: true } | { ok: false; error: 'persist_failed'; message: string } {
    this.ensureLoaded()
    const cleared = this.deps.historyStore.clear()
    if (!cleared.ok) {
      this.lastError = cleared.message
      this.deps.onBindingChange()
      return cleared
    }
    if (opts?.abortInFlight === true) {
      this.abortController?.abort()
    }
    this.abortController = undefined
    this.activeMsgId = undefined
    this.lastError = undefined
    this.llmMessages = []
    this.uiMessages = []
    this.injectedMemoryHash = undefined
    this.deps.onMessagesChange()
    this.deps.onBindingChange()
    return { ok: true }
  }

  private pushUi(msg: AssistantChatMessage): void {
    this.uiMessages.push(msg)
    if (this.uiMessages.length > ASSISTANT_MESSAGES_MAX) {
      this.uiMessages.splice(0, this.uiMessages.length - ASSISTANT_MESSAGES_MAX)
    }
  }

  private persist(): boolean {
    const next = pruneNativeLlmMessages(this.llmMessages)
  if (next.length < this.llmMessages.length) {
    // Head turns were evicted — clear injectedMemoryHash so the next prompt re-injects `<assistant-memory>`.
    this.llmMessages = next
    this.injectedMemoryHash = undefined
  }
  const saved = this.deps.historyStore.save({
      llmMessages: this.llmMessages,
      uiMessages: this.uiMessages,
      ...(this.injectedMemoryHash === undefined ? {} : { injectedMemoryHash: this.injectedMemoryHash }),
    })
    if (!saved.ok) {
      this.lastError = saved.message
      return false
    }
    return true
  }
}
