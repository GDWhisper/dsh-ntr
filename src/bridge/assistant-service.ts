/**
 * Dedicated hidden ACP session controller for the hosted personal assistant.
 *
 * Mirrors the advisor channel's proven isolation pattern (`advisor-acp.ts` +
 * `advisor-acp-store.ts`):
 * - Spawns / resumes one `{ hidden: true }` ACP session anchored in
 *   `assistantWorkspaceDir()` (`~/.dsh/dsh-ntr/workspaces/assistant/`).
 * - Exposes `hidesSession(sessionId)` so `SseStreamHost.isSessionHidden`
 *   suppresses raw `session/*` and `turn/*` frames from the regular chat stream.
 * - Never writes `ctx.agentDefaultModel`, never touches `chatSessions` or
 *   `AutoDefaultService`, and never auto-approves permissions (asks continue
 *   through `PermissionLedger` so users can decide them inline).
 * - Never silently swaps a missing configured agent, model, or effort.
 *
 * Turn lifetime note: `BridgeRpcService.prompt()` starts `runPrompt` in the
 * background and returns `{ turnId }` before `turn/end` fires. Callers wire
 * `noteTurnEnd` / `noteReleased` / `noteClosed` (or pass `subscribe` on the
 * port) so `activeTurn` stays latched until the turn actually settles.
 */
import { mkdirSync } from 'node:fs'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import type { AcpStartSessionOpts } from '../protocol.ts'
import {
  ASSISTANT_ERROR_CODE_MAX_CHARS,
  ASSISTANT_ERROR_MESSAGE_MAX_CHARS,
  ASSISTANT_MESSAGES_MAX,
  resolveAssistantChannel,
  type AssistantActivityKind,
  type AssistantAttachmentInput,
  type AssistantBindingErrorCode,
  type AssistantBindingView,
  type AssistantChatMessage,
  type AssistantSettings,
} from '../protocol/assistant.ts'
import { capAssistantText, cloneAssistantUiMessage } from '../protocol/assistant-message-parts.ts'
import type { DelegateLiveOptions } from '../impl.ts'
import { prepareAssistantPromptBlocks } from './assistant-attachments.ts'
import type { AssistantMediaStore } from './assistant-media-store.ts'
import {
  applyAcpSessionUpdate,
  setAssistantMessageActivity,
  stripTransientAssistantFields,
} from './assistant-message-fold.ts'
import {
  assistantWorkspaceDir,
  type AssistantBindingStore,
  type StoredAssistantBinding,
} from './assistant-store.ts'
import type { AssistantAcpHistoryStore } from './assistant-acp-history-store.ts'
import { formatAssistantAcpInstructionsEnvelope } from './assistant-tools.ts'
import { formatAssistantTaskNoticeBatch } from './assistant-task-notice.ts'
import { AssistantTaskNoticeQueue } from './assistant-task-notice-queue.ts'
import {
  applyAssistantRouteOverrides,
  buildAcpBindingView,
  resolveAssistantRoute,
  type ResolvedRoute,
} from './assistant-acp-route.ts'
import type { AssistantNativePort } from './assistant-native-port.ts'
import { buildAcpContextStatus } from './assistant-context-status.ts'
import type { AssistantColdWakeAction, AssistantContextStatusView } from '../protocol/assistant-context.ts'

export interface AssistantSessionRestore {
  sessionId: string
  acpSessionId: string
  agentId: string
  cwd: string
  assistantScope?: true
}

/** Narrow bridge surface required by {@link AssistantService} (wired in `src/index.ts`). */
export interface AssistantAcpPort {
  /** Probe whether an agent id is currently configured. */
  defOf(agentId: string): { id: string; command?: string } | undefined
  /** Resolve the default agent id (`SettingsService.resolvedDefaultAgent()`). */
  resolvedDefaultAgent(): string | undefined
  /** Create a new hidden ACP session in the assistant's dedicated workspace. */
  startSession(agentId: string, cwd: string, opts?: AcpStartSessionOpts): Promise<{ sessionId: string; cwd: string }>
  /** Bring a parked hidden session live (`session/load`) before its next prompt. */
  ensureLive?(sessionId: string, restore?: AssistantSessionRestore): Promise<void>
  /** Agent-side ACP session id behind a host-minted session id. */
  acpSessionId?(sessionId: string): string | undefined
  /** Current live configOptions snapshot for a session. */
  sessionOptions(sessionId: string): DelegateLiveOptions | undefined
  /** Set a config option on the live session (goes through bridge snapshot update). */
  setConfigOption(sessionId: string, configId: string, value: string): Promise<void>
  /** Submit a prompt through the bridge's shared prompt slot (`beginTurn` / `claimTurn`). */
  prompt(sessionId: string, prompt: string | ContentBlock[]): Promise<{ turnId: string }>
  /** Cancel an active turn on the hidden session. */
  cancel(sessionId: string): Promise<void>
  /** Close the hidden session and clear its bridge entry. */
  closeSession(sessionId: string): Promise<void>
}

export type AssistantServiceErrorCode =
  | 'empty_prompt'
  | 'turn_in_flight'
  | 'cancelled'
  | 'unconfigured'
  | 'agent_unavailable'
  | 'agent_unsupported'
  | 'model_unavailable'
  | 'effort_unavailable'
  | 'image_unsupported'
  | 'persist_failed'
  | 'provider_error'

export type AssistantPromptResult =
  | { ok: true; sessionId: string; turnId: string }
  | { ok: false; error: AssistantServiceErrorCode; message: string }

export type AssistantSimpleResult =
  | { ok: true }
  | { ok: false; error: AssistantServiceErrorCode; message: string }

export interface AssistantServiceDeps {
  port: AssistantAcpPort
  bindingStore: AssistantBindingStore
  getSettings: () => AssistantSettings
  /** Optional native DSH model channel controller (the default channel unless settings explicitly pick `'acp'`). */
  native?: AssistantNativePort
  /** Optional UI bubble history store for the ACP channel. */
  acpHistoryStore?: AssistantAcpHistoryStore
  /** Optional media store for persisting sent image thumbnails behind an exact route. */
  mediaStore?: AssistantMediaStore
  /** Returns cache-friendly memory block + hash for first turn or delta update. */
  getMemoryContext?: (tag: 'assistant-memory' | 'memory-update') => { text: string; hash: string } | undefined
  /** Invoked when an ACP assistant turn settles cleanly (drives throttled extraction). */
  onTurnComplete?: () => void
  /** Dedicated workspace directory; defaults to `assistantWorkspaceDir()`. */
  workspaceDir?: () => string
  /** Optional listener invoked whenever `getBindingView()` changes. */
  onBindingChange?: (view: AssistantBindingView) => void
  /** Optional listener invoked when visible ACP messages/activity change. `immediate` flushes without coalescing. */
  onMessagesChange?: (immediate?: boolean) => void
  /** Optional clock hook for deterministic tests. */
  now?: () => number
}

interface ScopedError {
  fingerprint: string | undefined
  message: string
  code?: AssistantBindingErrorCode
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isUnknownSessionError(err: unknown): boolean {
  if (err !== null && typeof err === 'object' && 'code' in err && err.code === 'unknown_session') {
    return true
  }
  return errorMessage(err).includes('unknown_session')
}

/**
 * Manages the personal assistant's single reusable hidden ACP session.
 * All lifecycle mutations preserve explicit error reporting and keep hidden
 * session ids suppressed for as long as the session may still exist.
 */
export class AssistantService {
  private readonly now: () => number
  private readonly workspaceDir: () => string
  private readonly hiddenIds = new Set<string>()
  private readonly orphanIds = new Set<string>()
  private liveSessionId: string | undefined
  private activeTurn = false
  private activeTurnSessionId: string | undefined
  private activeTurnId: string | undefined
  private preparing = false
  private resetting = false
  private prepareEpoch = 0
  private lifecycleEpoch = 0
  private lastError: ScopedError | undefined
  private messageSeq = 0
  private messages: AssistantChatMessage[] = []
  private injectedMemoryHash: string | undefined
  private injectedSessionId: string | undefined
  private injectedInstructionsSessionId: string | undefined
  private activeAssistantMsgId: string | undefined
  private pendingProvisional: { prepEpoch: number; userMsgId: string | undefined; assistantMsgId: string } | undefined
  private readonly taskNotices = new AssistantTaskNoticeQueue({
    isNative: () => this.isNativeChannel(),
    isBusy: () => this.preparing || this.activeTurn || this.resetting,
    deliver: text => this.sendPrompt(text, undefined, undefined, 'task-notice'),
  })
  private lastChannel: 'acp' | 'native'

  constructor(private readonly deps: AssistantServiceDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.workspaceDir = deps.workspaceDir ?? (() => assistantWorkspaceDir())
    this.lastChannel = resolveAssistantChannel(deps.getSettings())
    const existing = this.deps.bindingStore.get()
    if (existing !== undefined) {
      this.hiddenIds.add(existing.sessionId)
    }
    if (this.deps.acpHistoryStore !== undefined) {
      const loaded = this.deps.acpHistoryStore.load()
      this.messages = loaded.messages
      this.injectedMemoryHash = loaded.injectedMemoryHash
      this.injectedSessionId = loaded.injectedSessionId
      this.injectedInstructionsSessionId = loaded.injectedInstructionsSessionId
      let maxSeq = this.messages.length
      for (const msg of this.messages) {
        const match = /-(\d+)$/.exec(msg.id)
        if (match?.[1] !== undefined) {
          const parsed = Number.parseInt(match[1], 10)
          if (Number.isFinite(parsed) && parsed > maxSeq) maxSeq = parsed
        }
      }
      this.messageSeq = maxSeq
    }
  }

  private persistAcpHistory(): void {
    this.deps.acpHistoryStore?.save({
      messages: this.messages.map(stripTransientAssistantFields),
      ...(this.injectedMemoryHash === undefined ? {} : { injectedMemoryHash: this.injectedMemoryHash }),
      ...(this.injectedSessionId === undefined ? {} : { injectedSessionId: this.injectedSessionId }),
      ...(this.injectedInstructionsSessionId === undefined ? {} : { injectedInstructionsSessionId: this.injectedInstructionsSessionId }),
    })
  }

  private isNativeChannel(): boolean {
    return resolveAssistantChannel(this.deps.getSettings()) === 'native'
  }

  /** Whether `sessionId` belongs to the assistant's hidden ACP session (or an unclosed orphan). */
  hidesSession(sessionId: string): boolean {
    return this.hiddenIds.has(sessionId)
  }

  /** Host-minted session id currently owned by the assistant (persisted or live). */
  getAssistantSessionId(): string | undefined {
    return this.liveSessionId ?? this.deps.bindingStore.get()?.sessionId
  }

  /** Recent messages in the assistant's own hidden conversation (cloned). */
  getMessages(): AssistantChatMessage[] {
    if (this.isNativeChannel() && this.deps.native !== undefined) {
      return this.deps.native.getMessages()
    }
    return this.messages.map(cloneAssistantUiMessage)
  }

  /** Task-completion notices queued but not yet delivered to the assistant. */
  getPendingNoticeCount(): number {
    return this.isNativeChannel() && this.deps.native !== undefined ? this.deps.native.getPendingNoticeCount() : this.taskNotices.pendingCount()
  }

  /** Record a concise completion/failure notice from a dispatched project task. */
  noteTaskNotice(text: string, status: 'done' | 'error' | 'cancelled' = 'done'): void {
    if (this.isNativeChannel() && this.deps.native !== undefined) {
      this.deps.native.noteTaskNotice(text, status)
      return
    }
    const trimmed = text.trim()
    if (trimmed === '') return
    const msgSeq = ++this.messageSeq
    this.appendMessage({
      id: `n-${String(this.now())}-${String(msgSeq)}`,
      role: 'assistant',
      kind: 'notice',
      text: trimmed,
      createdAt: this.now(),
      status,
    })
    this.persistAcpHistory()
    this.taskNotices.enqueue(trimmed)
  }

  /** Invalidate persisted binding if native session management deleted the underlying ACP session. */
  invalidateByAcpSessionId(agentId: string, acpSessionId: string): boolean {
    const persisted = this.deps.bindingStore.get()
    if (persisted === undefined || persisted.agentId !== agentId || persisted.acpSessionId !== acpSessionId) {
      return false
    }
    return this.invalidateBinding(persisted)
  }

  /** Drop persisted binding when its owning agent definition is deleted. */
  invalidateAgent(agentId: string): boolean {
    const persisted = this.deps.bindingStore.get()
    if (persisted === undefined || persisted.agentId !== agentId) {
      return false
    }
    return this.invalidateBinding(persisted)
  }

  private invalidateBinding(persisted: StoredAssistantBinding): boolean {
    this.lifecycleEpoch++
    let historyDirty = false
    if (this.liveSessionId === persisted.sessionId) this.liveSessionId = undefined
    if (this.activeTurnSessionId === persisted.sessionId) {
      this.finalizeActiveMessage('cancelled')
      this.clearActiveTurn()
      historyDirty = true
    }
    const removed = this.deps.bindingStore.delete()
    if (removed.ok) {
      this.hiddenIds.delete(persisted.sessionId)
      if (this.injectedSessionId === persisted.sessionId || this.injectedInstructionsSessionId === persisted.sessionId) {
        if (this.injectedSessionId === persisted.sessionId) { this.injectedSessionId = undefined; this.injectedMemoryHash = undefined }
        if (this.injectedInstructionsSessionId === persisted.sessionId) this.injectedInstructionsSessionId = undefined
        historyDirty = true
      }
      if (this.lastError?.fingerprint === persisted.fingerprint) this.lastError = undefined
    } else {
      this.lastError = { fingerprint: persisted.fingerprint, message: removed.message }
    }
    if (historyDirty) this.persistAcpHistory()
    this.emitBindingChange(this.getBindingView())
    return removed.ok
  }

  /** Append streamed assistant text, reasoning, tool calls, or activity hints for the active turn. */
  noteUpdate(sessionId: string, update: unknown): boolean {
    if (!this.activeTurn || this.activeTurnSessionId !== sessionId || this.activeAssistantMsgId === undefined) {
      return false
    }
    const target = this.messages.find(msg => msg.id === this.activeAssistantMsgId)
    if (target === undefined) return false
    return applyAcpSessionUpdate(target, update)
  }

  /** Pure read-only status summary (never spawns a subprocess). */
  getBindingView(): AssistantBindingView {
    if (this.isNativeChannel()) {
      return this.deps.native !== undefined
        ? this.deps.native.getBindingView()
        : { state: 'unconfigured', channel: 'native', code: 'unconfigured', message: 'Native DSH model channel is not available on this host' }
    }
    const binding = this.deps.bindingStore.get()
    const route = this.resolveRoute()
    const activeFp = route.ok ? route.route.fingerprint : undefined
    return buildAcpBindingView({
      binding,
      route,
      scopedError: this.lastError?.fingerprint === activeFp ? this.lastError : undefined,
      live: binding !== undefined && this.liveSessionId === binding.sessionId,
      preparing: this.preparing,
    })
  }

  /** Notify listeners after settings change without killing unrelated sessions. */
  syncSettings(): AssistantBindingView {
    const nextChannel: 'acp' | 'native' = this.isNativeChannel() ? 'native' : 'acp'
    const prevChannel = this.lastChannel
    this.lastChannel = nextChannel
    this.lastError = undefined
    this.deps.native?.clearError()
    // Switching away from native clears persisted native history (A2 contract).
    if (prevChannel === 'native' && nextChannel === 'acp' && this.deps.native !== undefined) {
      const cleared = this.deps.native.reset({ abortInFlight: true })
      if (!cleared.ok) {
        this.lastError = { fingerprint: undefined, message: cleared.message }
      }
    } else if (nextChannel === 'native') {
      this.deps.native?.refreshContextWindow({ retryOnPreviousError: true })
    }
    const view = this.getBindingView()
    this.emitBindingChange(view)
    return view
  }

  /** Release the turn latch when the bridge emits `turn/end` for the owned session. */
  noteTurnEnd(sessionId: string, turnId?: string, stopReason?: string, error?: string): void {
    if (this.activeTurnSessionId !== sessionId) return
    if (turnId !== undefined && this.activeTurnId !== undefined && this.activeTurnId !== turnId) return
    let completedCleanly = false
    if (error !== undefined && error !== '') {
      this.finalizeActiveMessage('error', error)
    } else if (stopReason === 'cancelled') {
      this.finalizeActiveMessage('cancelled')
    } else {
      this.finalizeActiveMessage('done')
      completedCleanly = true
    }
    this.clearActiveTurn()
    this.persistAcpHistory()
    this.emitMessagesChange(true)
    this.emitBindingChange(this.getBindingView())
    if (completedCleanly) this.deps.onTurnComplete?.()
    this.taskNotices.flush()
  }

  /** Mark the owned hidden session as parked (keeps binding on disk for resume). */
  noteReleased(sessionId: string): void {
    const ownedId = this.liveSessionId ?? this.deps.bindingStore.get()?.sessionId
    if (sessionId !== ownedId) return
    this.lifecycleEpoch++
    if (this.liveSessionId === sessionId) this.liveSessionId = undefined
    let messagesChanged = false
    if (this.activeTurnSessionId === sessionId) {
      this.finalizeActiveMessage('cancelled')
      this.clearActiveTurn()
      this.persistAcpHistory()
      messagesChanged = true
    }
    if (messagesChanged) this.emitMessagesChange(true)
    this.emitBindingChange(this.getBindingView())
  }

  /** Handle genuine `session/closed`: clear live handle and remove dead persisted binding. */
  noteClosed(sessionId: string): void {
    const persisted = this.deps.bindingStore.get()
    const isOrphan = this.orphanIds.delete(sessionId)
    if (isOrphan) {
      this.hiddenIds.delete(sessionId)
      return
    }
    if (this.liveSessionId !== sessionId && persisted?.sessionId !== sessionId) return
    this.lifecycleEpoch++
    if (this.liveSessionId === sessionId) this.liveSessionId = undefined
    let messagesChanged = false
    let historyDirty = false
    if (this.activeTurnSessionId === sessionId) {
      this.finalizeActiveMessage('cancelled')
      this.clearActiveTurn()
      historyDirty = true
      messagesChanged = true
    }
    if (this.injectedSessionId === sessionId || this.injectedInstructionsSessionId === sessionId) {
      if (this.injectedSessionId === sessionId) { this.injectedSessionId = undefined; this.injectedMemoryHash = undefined }
      if (this.injectedInstructionsSessionId === sessionId) this.injectedInstructionsSessionId = undefined
      historyDirty = true
    }
    if (historyDirty) this.persistAcpHistory()
    if (persisted?.sessionId === sessionId) {
      const removed = this.deps.bindingStore.delete()
      if (removed.ok) {
        this.hiddenIds.delete(sessionId)
      } else {
        this.lastError = { fingerprint: persisted.fingerprint, message: removed.message }
      }
    } else {
      this.hiddenIds.delete(sessionId)
    }
    if (messagesChanged) this.emitMessagesChange(true)
    this.emitBindingChange(this.getBindingView())
  }

  /**
   * Send one prompt to the assistant's hidden ACP session through the bridge prompt slot.
   *
   * Stays latched (`activeTurn = true`) until `noteTurnEnd` / `noteReleased` /
   * `noteClosed` fires, matching `BridgeRpcService.prompt()` returning `{ turnId }`
   * before `turn/end`.
   */
  /** Context usage and cold-wake status for the active assistant channel. */
  getContextStatus(): AssistantContextStatusView {
    if (this.isNativeChannel() && this.deps.native !== undefined) {
      return this.deps.native.getContextStatus()
    }
    return buildAcpContextStatus(this.messages, this.deps.getSettings(), this.now())
  }

  async sendPrompt(
    rawText: string,
    attachments?: readonly AssistantAttachmentInput[],
    coldWakeAction?: AssistantColdWakeAction,
    delivery?: 'task-notice',
  ): Promise<AssistantPromptResult> {
    const noticeDelivery = delivery === 'task-notice'
    if (this.isNativeChannel()) {
      if (this.deps.native === undefined) {
        return { ok: false, error: 'unconfigured', message: 'Native DSH model channel is not available on this host' }
      }
      return this.deps.native.startPrompt(rawText.trim(), attachments, coldWakeAction, delivery)
    }
    const text = rawText.trim()
    const hasAttachments = attachments !== undefined && attachments.length > 0
    if (text === '' && !hasAttachments) {
      return { ok: false, error: 'empty_prompt', message: 'Prompt text or attachment is required' }
    }
    if (this.preparing || this.activeTurn || this.resetting) {
      return { ok: false, error: 'turn_in_flight', message: 'An assistant turn is already running' }
    }

    const resolved = this.resolveRoute()
    if (!resolved.ok) {
      this.lastError = resolved.error === 'unconfigured' ? undefined : { fingerprint: undefined, message: resolved.message, code: resolved.error }
      this.emitBindingChange(this.getBindingView())
      return resolved
    }
    const route = resolved.route
    const activeFp = route.fingerprint
    const existing = this.deps.bindingStore.get()
    const willRotate = existing !== undefined && existing.fingerprint !== activeFp
    const needsWake = existing === undefined || willRotate || this.liveSessionId !== existing.sessionId
    const prepEpoch = ++this.prepareEpoch
    const startLifecycle = this.lifecycleEpoch
    if (this.lastError?.fingerprint === activeFp) this.lastError = undefined
    this.preparing = true
    let userMsgId: string | undefined
    let assistantMsgId: string | undefined
    let consumedNotices: string[] | undefined
    const appendProvisional = (activity: AssistantActivityKind, includeUser = true): void => {
      const attachmentViews = hasAttachments
        ? attachments.map(att => {
            const thumbnailUrl = att.kind === 'image' ? this.deps.mediaStore?.saveImage(att) : undefined
            return {
              kind: att.kind,
              name: att.name,
              ...(att.mimeType === undefined ? {} : { mimeType: att.mimeType }),
              bytes: att.bytes,
              ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
            }
          })
        : undefined
      const msgSeq = ++this.messageSeq
      const createdAt = this.now()
      userMsgId = `u-${String(createdAt)}-${String(msgSeq)}`
      assistantMsgId = `a-${String(createdAt)}-${String(msgSeq)}`
      if (includeUser) {
        this.appendMessage({
          id: userMsgId,
          role: 'user',
          text,
          createdAt,
          status: 'done',
          ...(attachmentViews !== undefined && attachmentViews.length > 0 ? { attachments: attachmentViews } : {}),
        })
      } else {
        userMsgId = undefined
      }
      this.appendMessage({
        id: assistantMsgId,
        role: 'assistant',
        text: '',
        createdAt,
        status: 'streaming',
        activity,
      })
      this.activeAssistantMsgId = assistantMsgId
      this.pendingProvisional = { prepEpoch, userMsgId, assistantMsgId }
    }
    const finishPreparing = (): void => {
      if (this.pendingProvisional?.prepEpoch === prepEpoch) this.pendingProvisional = undefined
      if (this.prepareEpoch === prepEpoch) this.preparing = false
    }
    if (!willRotate) {
      appendProvisional(needsWake ? 'waking' : 'thinking', !noticeDelivery)
      // Flush both the provisional bubbles and `binding.state === 'waking'` before any async work.
      this.emitMessagesChange(true)
    }
    this.emitBindingChange(this.getBindingView())

    let prepared: ReturnType<typeof prepareAssistantPromptBlocks> | undefined
    try {
      await this.reapOrphans()
      if (this.prepareEpoch !== prepEpoch) {
        finishPreparing()
        this.rollbackProvisional(userMsgId, assistantMsgId)
        this.emitBindingChange(this.getBindingView())
        return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled before dispatch' }
      }
      const ensured = await this.ensureSession(route, startLifecycle, prepEpoch, () => {
        if (this.prepareEpoch === prepEpoch && this.lifecycleEpoch === startLifecycle) {
          appendProvisional('waking', !noticeDelivery)
          this.emitMessagesChange(true)
        }
      })
      if (this.prepareEpoch !== prepEpoch || this.lifecycleEpoch !== startLifecycle) {
        finishPreparing()
        this.rollbackProvisional(userMsgId, assistantMsgId)
        this.emitMessagesChange(true)
        this.emitBindingChange(this.getBindingView())
        return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled before dispatch' }
      }
      if (!ensured.ok) {
        finishPreparing()
        this.lastError = { fingerprint: activeFp, message: ensured.message, code: ensured.error }
        this.rollbackProvisional(userMsgId, assistantMsgId)
        this.emitBindingChange(this.getBindingView())
        return ensured
      }
      const applied = await this.applyExplicitOverrides(ensured.sessionId, route)
      if (this.prepareEpoch !== prepEpoch || this.lifecycleEpoch !== startLifecycle) {
        finishPreparing()
        this.rollbackProvisional(userMsgId, assistantMsgId)
        this.emitMessagesChange(true)
        this.emitBindingChange(this.getBindingView())
        return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled before dispatch' }
      }
      if (!applied.ok) {
        finishPreparing()
        this.lastError = { fingerprint: activeFp, message: applied.message, code: applied.error }
        this.rollbackProvisional(userMsgId, assistantMsgId)
        this.emitBindingChange(this.getBindingView())
        return applied
      }
      const needsInstructions = this.injectedInstructionsSessionId !== ensured.sessionId
      const instructionsPrefix = needsInstructions ? formatAssistantAcpInstructionsEnvelope() : undefined
      const isInitialForSession = this.injectedSessionId !== ensured.sessionId
      const memoryBundle = this.deps.getMemoryContext?.(isInitialForSession ? 'assistant-memory' : 'memory-update')
      let memoryPrefix: string | undefined
      let pendingMemoryHash: string | undefined
      if (memoryBundle !== undefined && memoryBundle.text !== '' && (isInitialForSession || memoryBundle.hash !== this.injectedMemoryHash)) {
        memoryPrefix = memoryBundle.text
        pendingMemoryHash = memoryBundle.hash
      } else if (!isInitialForSession && this.injectedMemoryHash !== undefined && (memoryBundle === undefined || memoryBundle.text === '')) {
        memoryPrefix = '<memory-update>\nAll durable assistant memories have been cleared or disabled. Do not rely on earlier injected memory entries.\n</memory-update>'
        pendingMemoryHash = ''
      }
      if (!noticeDelivery) consumedNotices = this.taskNotices.take()
      const modelText = noticeDelivery
        ? text
        : (consumedNotices === undefined ? text : `${formatAssistantTaskNoticeBatch(consumedNotices)}\n\n${text}`)
      const promptTextForModel = [instructionsPrefix, memoryPrefix, modelText].filter(p => p !== undefined && p !== '').join('\n\n')
      prepared = hasAttachments
        ? prepareAssistantPromptBlocks(promptTextForModel, attachments, ensured.cwd, this.now())
        : undefined
      const promptPayload: string | ContentBlock[] = prepared !== undefined ? prepared.blocks : promptTextForModel
      if (assistantMsgId === undefined) {
        appendProvisional('thinking', !noticeDelivery)
      } else {
        const provisionalAssistant = this.messages.find(msg => msg.id === assistantMsgId)
        if (provisionalAssistant !== undefined) {
          setAssistantMessageActivity(provisionalAssistant, 'thinking')
        }
      }
      this.pendingProvisional = undefined
      this.activeTurn = true
      this.activeTurnSessionId = ensured.sessionId
      this.activeTurnId = undefined
      // Transition from waking -> ready/thinking right as the prompt enters the bridge.
      this.emitMessagesChange(true)
      this.emitBindingChange(this.getBindingView())
      let answered: { turnId: string }
      try {
        answered = await this.deps.port.prompt(ensured.sessionId, promptPayload)
      } catch (err) {
        const ownsTurn = this.lifecycleEpoch === startLifecycle
          && this.activeTurnSessionId === ensured.sessionId
          && this.activeAssistantMsgId === assistantMsgId
        if (ownsTurn) {
          this.clearActiveTurn()
        }
        finishPreparing()
        const code = (err as { code?: unknown } | null)?.code
        const message = errorMessage(err)
        const errorCode: AssistantServiceErrorCode =
          code === 'image_unsupported'
            ? 'image_unsupported'
            : code === 'turn_in_flight'
              ? 'turn_in_flight'
              : 'provider_error'
        if (this.lifecycleEpoch === startLifecycle) {
          this.lastError = { fingerprint: activeFp, message }
        }
        this.taskNotices.restoreFront(consumedNotices)
        // Roll back the provisional bubbles and uploaded files so a preflight
        // rejection (e.g. image_unsupported) never leaves duplicate ghosts on retry.
        this.rollbackProvisional(userMsgId, assistantMsgId, prepared)
        prepared = undefined
        this.emitBindingChange(this.getBindingView())
        return { ok: false, error: errorCode, message }
      }
      // Only fill turnId if turn/end did not already arrive during the await.
      if (this.lifecycleEpoch !== startLifecycle) {
        finishPreparing()
        this.emitMessagesChange(true)
        this.emitBindingChange(this.getBindingView())
        return { ok: false, error: 'cancelled', message: 'Assistant session changed during prompt dispatch' }
      }
      if (this.activeTurn && this.activeTurnSessionId === ensured.sessionId) {
        this.activeTurnId = answered.turnId
      }
      if (needsInstructions) this.injectedInstructionsSessionId = ensured.sessionId
      if (pendingMemoryHash !== undefined) {
        this.injectedSessionId = ensured.sessionId
        this.injectedMemoryHash = pendingMemoryHash === '' ? undefined : pendingMemoryHash
      }
      this.persistAcpHistory()
      if (this.lastError?.fingerprint === activeFp) this.lastError = undefined
      finishPreparing()
      this.emitBindingChange(this.getBindingView())
      return { ok: true, sessionId: ensured.sessionId, turnId: answered.turnId }
    } catch (err) {
      finishPreparing()
      const message = errorMessage(err)
      if (this.lifecycleEpoch === startLifecycle) {
        this.lastError = { fingerprint: activeFp, message }
      }
      this.taskNotices.restoreFront(consumedNotices)
      this.rollbackProvisional(userMsgId, assistantMsgId, prepared)
      this.emitBindingChange(this.getBindingView())
      return { ok: false, error: 'provider_error', message }
    } finally {
      finishPreparing()
    }
  }

  /** Cancel an in-flight setup or active turn on the assistant's hidden session. */
  async cancel(): Promise<AssistantSimpleResult> {
    if (this.isNativeChannel()) {
      this.deps.native?.cancel()
      return { ok: true }
    }
    if (this.preparing) {
      this.prepareEpoch++
      this.preparing = false
      if (this.pendingProvisional !== undefined) {
        const pending = this.pendingProvisional
        this.pendingProvisional = undefined
        this.rollbackProvisional(pending.userMsgId, pending.assistantMsgId)
      }
      this.emitBindingChange(this.getBindingView())
    }
    const sessionId = this.activeTurnSessionId ?? this.liveSessionId ?? this.deps.bindingStore.get()?.sessionId
    if (sessionId === undefined) return { ok: true }
    try {
      await this.deps.port.cancel(sessionId)
      return { ok: true }
    } catch (err) {
      if (isUnknownSessionError(err)) return { ok: true }
      return { ok: false, error: 'provider_error', message: errorMessage(err) }
    }
  }

  /** Close the hidden session and clear its persisted binding. */
  async reset(): Promise<AssistantSimpleResult> {
    if (this.isNativeChannel()) {
      if (this.deps.native === undefined) return { ok: true }
      if (this.deps.native.isBusy()) {
        return { ok: false, error: 'turn_in_flight', message: 'Cancel the running assistant turn before resetting' }
      }
      return this.deps.native.reset()
    }
    if (this.preparing || this.activeTurn || this.resetting) {
      return { ok: false, error: 'turn_in_flight', message: 'Cancel the running assistant turn before resetting' }
    }
    this.resetting = true
    try {
      await this.reapOrphans()
      this.lifecycleEpoch++
      const existing = this.deps.bindingStore.get()
      const targetId = this.liveSessionId ?? existing?.sessionId
      if (targetId !== undefined) {
        const closed = await this.tryClose(targetId)
        if (!closed.ok) return closed
        // Session is already gone in the bridge; clear live pointer even if delete fails below.
        this.liveSessionId = undefined
        this.emitBindingChange(this.getBindingView())
      }
      const removed = this.deps.bindingStore.delete()
      if (!removed.ok) {
        return { ok: false, error: 'persist_failed', message: removed.message }
      }
      if (this.deps.acpHistoryStore !== undefined) {
        const clearedHistory = this.deps.acpHistoryStore.clear()
        if (!clearedHistory.ok) {
          return { ok: false, error: 'persist_failed', message: clearedHistory.message }
        }
      }
      this.liveSessionId = undefined
      this.lastError = undefined
      this.messages = []
      this.taskNotices.clear()
      this.injectedMemoryHash = undefined
      this.injectedSessionId = undefined
      this.injectedInstructionsSessionId = undefined
      this.activeAssistantMsgId = undefined
      if (targetId !== undefined) this.hiddenIds.delete(targetId)
      this.deps.mediaStore?.clear()
      this.emitMessagesChange(true)
      this.emitBindingChange(this.getBindingView())
      return { ok: true }
    } finally {
      this.resetting = false
    }
  }

  private appendMessage(message: AssistantChatMessage): void {
    this.messages.push(message)
    if (this.messages.length > ASSISTANT_MESSAGES_MAX) {
      this.messages.splice(0, this.messages.length - ASSISTANT_MESSAGES_MAX)
      if (this.deps.mediaStore !== undefined) {
        const keep = new Set<string>()
        for (const item of this.messages) {
          for (const att of item.attachments ?? []) {
            if (att.thumbnailUrl !== undefined) keep.add(att.thumbnailUrl)
          }
        }
        this.deps.mediaStore.pruneUnreferenced(keep)
      }
    }
  }

  private finalizeActiveMessage(status: 'done' | 'error' | 'cancelled', fallbackError?: string, errorCode?: string): void {
    if (this.activeAssistantMsgId === undefined) return
    const target = this.messages.find(msg => msg.id === this.activeAssistantMsgId)
    if (target !== undefined) {
      target.status = status
      delete target.activity
      delete target.activityLabel
      if (status === 'error' && fallbackError !== undefined && fallbackError !== '') {
        const capped = capAssistantText(fallbackError, ASSISTANT_ERROR_MESSAGE_MAX_CHARS)
        target.errorMessage = capped
        target.errorCode = capAssistantText(errorCode ?? 'provider_error', ASSISTANT_ERROR_CODE_MAX_CHARS)
        if (target.text === '') target.text = capped
      } else if (fallbackError !== undefined && fallbackError !== '' && target.text === '') {
        target.text = capAssistantText(fallbackError, ASSISTANT_ERROR_MESSAGE_MAX_CHARS)
      }
    }
    this.activeAssistantMsgId = undefined
  }

  private rollbackProvisional(
    userMsgId: string | undefined,
    assistantMsgId: string | undefined,
    prepared?: { cleanup(): void },
  ): void {
    if (userMsgId !== undefined || assistantMsgId !== undefined) {
      const removedUrls: string[] = []
      for (const msg of this.messages) {
        if (msg.id !== userMsgId) continue
        for (const att of msg.attachments ?? []) {
          if (att.thumbnailUrl !== undefined) removedUrls.push(att.thumbnailUrl)
        }
      }
      const before = this.messages.length
      this.messages = this.messages.filter(m => m.id !== userMsgId && m.id !== assistantMsgId)
      if (assistantMsgId !== undefined && this.activeAssistantMsgId === assistantMsgId) {
        this.activeAssistantMsgId = undefined
      }
      if (removedUrls.length > 0) this.deps.mediaStore?.deleteUrls(removedUrls)
      if (this.messages.length !== before) {
        this.emitMessagesChange(true)
      }
    }
    prepared?.cleanup()
  }

  private clearActiveTurn(): void {
    this.activeTurn = false
    this.activeTurnSessionId = undefined
    this.activeTurnId = undefined
  }

  private resolveRoute(): { ok: true; route: ResolvedRoute } | { ok: false; error: 'unconfigured' | 'agent_unavailable' | 'agent_unsupported'; message: string } {
    return resolveAssistantRoute(this.deps.port, this.deps.getSettings(), this.workspaceDir())
  }

  private async ensureSession(
    route: ResolvedRoute,
    startLifecycle: number,
    prepEpoch: number,
    onRotated?: () => void,
  ): Promise<{ ok: true; sessionId: string; cwd: string } | { ok: false; error: AssistantServiceErrorCode; message: string }> {
    const existing = this.deps.bindingStore.get()
    if (existing !== undefined && existing.fingerprint === route.fingerprint) {
      this.hiddenIds.add(existing.sessionId)
      if (this.liveSessionId !== existing.sessionId && this.deps.port.ensureLive !== undefined) {
        await this.deps.port.ensureLive(existing.sessionId, {
          sessionId: existing.sessionId,
          acpSessionId: existing.acpSessionId,
          agentId: existing.agentId,
          cwd: existing.cwd,
          assistantScope: true,
        })
      }
      if (this.lifecycleEpoch !== startLifecycle || this.prepareEpoch !== prepEpoch) {
        return { ok: false, error: 'cancelled', message: 'Assistant session changed while resuming' }
      }
      this.liveSessionId = existing.sessionId
      return { ok: true, sessionId: existing.sessionId, cwd: existing.cwd }
    }

    // Rotate away from an older binding whose route/workspace/command fingerprint changed.
    if (existing !== undefined) {
      const closed = await this.tryClose(existing.sessionId)
      if (!closed.ok) return closed
      if (this.prepareEpoch !== prepEpoch || this.lifecycleEpoch !== startLifecycle) {
        return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled while rotating' }
      }
      this.liveSessionId = undefined
      const removed = this.deps.bindingStore.delete()
      if (!removed.ok) {
        return { ok: false, error: 'persist_failed', message: removed.message }
      }
      this.hiddenIds.delete(existing.sessionId)
      // Drop stale replies and injection markers from the retired session/agent so the new conversation starts clean.
      this.messages = []
      this.taskNotices.clear()
      this.activeAssistantMsgId = undefined
      this.injectedMemoryHash = undefined
      this.injectedSessionId = undefined
      this.injectedInstructionsSessionId = undefined
      this.persistAcpHistory()
      this.deps.mediaStore?.pruneUnreferenced(new Set())
      onRotated?.()
    }

    mkdirSync(route.cwd, { recursive: true })
    const started = await this.deps.port.startSession(route.agentId, route.cwd, {
      extraRoots: [route.cwd],
      alignSpawnCwd: true,
      hidden: true,
      assistantScope: true,
    })
    // Register as hidden immediately so late events cannot leak even if cancelled or save fails.
    this.hiddenIds.add(started.sessionId)
    if (this.prepareEpoch !== prepEpoch || this.lifecycleEpoch !== startLifecycle) {
      const closed = await this.tryClose(started.sessionId)
      if (closed.ok) this.hiddenIds.delete(started.sessionId)
      else this.orphanIds.add(started.sessionId)
      return { ok: false, error: 'cancelled', message: 'Assistant prompt was cancelled before dispatch' }
    }
    const acpSessionId = this.deps.port.acpSessionId?.(started.sessionId) ?? started.sessionId
    const binding: StoredAssistantBinding = {
      sessionId: started.sessionId,
      acpSessionId,
      agentId: route.agentId,
      model: route.model,
      effort: route.effort,
      cwd: started.cwd,
      fingerprint: route.fingerprint,
      updatedAt: this.now(),
    }
    const saved = this.deps.bindingStore.save(binding)
    if (!saved.ok) {
      const closed = await this.tryClose(started.sessionId)
      if (closed.ok) {
        this.hiddenIds.delete(started.sessionId)
      } else {
        // Retain hidden flag and track for retry reap so SSE frames cannot leak.
        this.orphanIds.add(started.sessionId)
      }
      return { ok: false, error: 'persist_failed', message: saved.message }
    }
    this.liveSessionId = started.sessionId
    return { ok: true, sessionId: started.sessionId, cwd: started.cwd }
  }

  private async applyExplicitOverrides(sessionId: string, route: ResolvedRoute): Promise<AssistantSimpleResult> {
    return applyAssistantRouteOverrides(this.deps.port, sessionId, route)
  }

  private async reapOrphans(): Promise<void> {
    for (const id of [...this.orphanIds]) {
      const closed = await this.tryClose(id)
      if (closed.ok) {
        this.orphanIds.delete(id)
        this.hiddenIds.delete(id)
      }
    }
  }

  private async tryClose(sessionId: string): Promise<AssistantSimpleResult> {
    try {
      await this.deps.port.closeSession(sessionId)
      return { ok: true }
    } catch (err) {
      if (isUnknownSessionError(err)) return { ok: true }
      return { ok: false, error: 'provider_error', message: errorMessage(err) }
    }
  }

  private emitBindingChange(view: AssistantBindingView): void {
    try {
      this.deps.onBindingChange?.(view)
    } catch { /* observer errors must not break assistant operations */ }
  }

  private emitMessagesChange(immediate?: boolean): void {
    try {
      this.deps.onMessagesChange?.(immediate)
    } catch { /* observer errors must not break assistant operations */ }
  }
}
