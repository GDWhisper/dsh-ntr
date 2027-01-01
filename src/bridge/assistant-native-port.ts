/**
 * Stateful turn/history controller for the assistant's native DSH model channel.
 *
 * Owns:
 * - Lazy loading and atomic saving of `assistant-native-history.json` (v2)
 * - In-flight `AbortController`, `dispose()` guard, and live streaming bubbles
 * - Dual-watermark automatic rolling compaction (`min(window * ratio, softCap)`)
 * - Warm-cache shadow summary scheduling (reuses exact `(system, tools, messages)` prefix)
 * - Cold-wake status calculation & explicit/automatic summary promotion
 */
import {
  ASSISTANT_ERROR_CODE_MAX_CHARS,
  ASSISTANT_ERROR_MESSAGE_MAX_CHARS,
  ASSISTANT_MESSAGE_MAX_CHARS,
  ASSISTANT_MESSAGES_MAX,
  resolveAssistantChannel,
  type AssistantAttachmentInput,
  type AssistantBindingView,
  type AssistantChatMessage,
  type AssistantSettings,
} from '../protocol/assistant.ts'
import { capAssistantText, cloneAssistantUiMessage } from '../protocol/assistant-message-parts.ts'
import type { AssistantMediaStore } from './assistant-media-store.ts'
import {
  appendAssistantReasoning,
  setAssistantMessageActivity,
  stripTransientAssistantFields,
  upsertAssistantToolCall,
} from './assistant-message-fold.ts'
import {
  capAssistantSummaryView,
  computeAssistantContextBudget,
  resolveAssistantContextSettings,
  type AssistantColdWakeAction,
  type AssistantContextStatusView,
} from '../protocol/assistant-context.ts'
import type { AssistantLlmLike, AssistantNativeRunner, AssistantNativeRunErrorCode } from './assistant-native.ts'
import { formatAssistantTaskNoticeBatch } from './assistant-task-notice.ts'
import {
  estimateSummaryTokens,
  resolveCompactionModel,
  summarizeNativeTurns,
} from './assistant-native-compactor.ts'
import {
  estimateNativeHistoryTokens,
  nativeHeadDigest,
  normalizeContextWindow,
  pruneNativeLlmMessages,
  splitTurnsForCompaction,
  type AssistantNativeHistoryStore,
  type StoredNativeLlmMessage,
  type StoredRollingSummary,
  type StoredShadowSummary,
} from './assistant-native-store.ts'

export interface AssistantNativePortDeps {
  runner: AssistantNativeRunner
  historyStore: AssistantNativeHistoryStore
  mediaStore?: AssistantMediaStore
  getSettings: () => AssistantSettings
  onBindingChange: () => void
  onMessagesChange: (immediate?: boolean) => void
  /** Returns cache-friendly memory block + hash for first turn or delta update. */
  getMemoryContext?: (tag: 'assistant-memory' | 'memory-update') => { text: string; hash: string } | undefined
  /** Optional LLM getter enabling rolling compaction and warm-cache shadow summaries. */
  getLlm?: () => AssistantLlmLike | undefined
  /** Invoked when a native assistant turn settles with `ok: true`. */
  onTurnComplete?: () => void
  /** Optional warning sink for background compaction/shadow errors. */
  onWarning?: (message: string) => void
  now?: () => number
}

export type AssistantNativePromptResult =
  | { ok: true; sessionId: string; turnId: string }
  | { ok: false; error: AssistantNativeRunErrorCode | 'turn_in_flight' | 'empty_prompt'; message: string }

export type AssistantCompactResult =
  | { ok: true; compacted: boolean; estimatedTokens: number; coveredTurns: number }
  | { ok: false; error: string; message: string }

function modelKeyOf(settings: AssistantSettings): string {
  return settings.nativeModel === undefined ? '' : `${settings.nativeModel.provider}\u0000${settings.nativeModel.model}`
}

export class AssistantNativePort {
  private readonly now: () => number
  private readonly warn: (message: string) => void
  private llmMessages: StoredNativeLlmMessage[] = []
  private uiMessages: AssistantChatMessage[] = []
  private injectedMemoryHash: string | undefined
  private rollingSummary: StoredRollingSummary | undefined
  private shadowSummary: StoredShadowSummary | undefined
  private lastTurnAt: number | undefined
  private lastInputTokens: number | undefined
  private cachedContextWindow: number | undefined
  private cachedModelKey: string | undefined
  private contextWindowProbeKey: string | undefined
  private contextWindowProbeFailedKey: string | undefined
  private contextWindowProbeController: AbortController | undefined
  private historyRevision = 0
  private lastCompactedAtRevision: number | undefined
  private loaded = false
  private disposed = false
  private abortController: AbortController | undefined
  private compactController: AbortController | undefined
  private shadowTimer: ReturnType<typeof setTimeout> | undefined
  private activeMsgId: string | undefined
  private readonly pendingTaskNotices: string[] = []
  private pendingNoticeBatch: string[] | undefined
  private lastError: string | undefined
  private resetEpoch = 0
  private seq = 0

  constructor(private readonly deps: AssistantNativePortDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.warn = deps.onWarning ?? (message => { console.warn(message) })
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const loaded = this.deps.historyStore.load()
    this.llmMessages = loaded.llmMessages
    this.uiMessages = loaded.uiMessages
    this.injectedMemoryHash = loaded.injectedMemoryHash
    this.rollingSummary = loaded.rollingSummary
    this.shadowSummary = loaded.shadowSummary
    this.lastTurnAt = loaded.lastTurnAt
    this.lastInputTokens = loaded.lastInputTokens
    this.cachedModelKey = modelKeyOf(this.deps.getSettings())
    if (
      loaded.contextWindow !== undefined
      && loaded.contextWindowModelKey !== undefined
      && loaded.contextWindowModelKey === this.cachedModelKey
    ) {
      this.cachedContextWindow = loaded.contextWindow
    }
  }

  /** Detect `settings.nativeModel` changes and invalidate stale model-scoped cache metrics. */
  private syncModelKey(settings: AssistantSettings): void {
    const key = modelKeyOf(settings)
    if (this.cachedModelKey !== undefined && this.cachedModelKey !== key) {
      this.cachedContextWindow = undefined
      this.contextWindowProbeKey = undefined
      this.contextWindowProbeFailedKey = undefined
      this.contextWindowProbeController?.abort()
      this.contextWindowProbeController = undefined
      this.lastInputTokens = undefined
      this.shadowSummary = undefined
      this.lastCompactedAtRevision = undefined
    }
    this.cachedModelKey = key
  }

  /**
   * Proactively read `context.contextWindow` from the host LLM runtime for the
   * active native model, persisting it so restarts show the real budget right away.
   * Deduplicated per model key so snapshot polling never storms `resolveModelInfo`;
   * callers on explicit settings changes pass `retryOnPreviousError` to retry after
   * a transient startup failure. Silently skipped when not on the native channel or
   * when `resolveModelInfo` is unavailable.
   */
  refreshContextWindow(opts?: { retryOnPreviousError?: boolean }): void {
    if (this.disposed || this.deps.getLlm === undefined) return
    this.ensureLoaded()
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    if (resolveAssistantChannel(settings) !== 'native') return
    const model = settings.nativeModel
    if (model === undefined) return
    const key = modelKeyOf(settings)
    const canRetryFailure =
      opts?.retryOnPreviousError === true
      && this.contextWindowProbeFailedKey === key
      && this.cachedContextWindow === undefined
      && this.contextWindowProbeController === undefined
    if (this.contextWindowProbeKey === key && !canRetryFailure) return
    const llm = this.deps.getLlm()
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return

    this.contextWindowProbeController?.abort()
    const controller = new AbortController()
    this.contextWindowProbeKey = key
    this.contextWindowProbeFailedKey = undefined
    this.contextWindowProbeController = controller

    void (async () => {
      try {
        const info = await llm.resolveModelInfo!(model.provider, model.model, controller.signal)
        const latest = this.deps.getSettings()
        if (
          this.disposed
          || this.contextWindowProbeController !== controller
          || controller.signal.aborted
          || resolveAssistantChannel(latest) !== 'native'
          || modelKeyOf(latest) !== key
        ) {
          return
        }
        const nextWindow = normalizeContextWindow(info?.context?.contextWindow)
        if (nextWindow === undefined || nextWindow === this.cachedContextWindow) return
        this.cachedContextWindow = nextWindow
        this.persist({ silentError: true })
        this.deps.onBindingChange()
      } catch {
        // Keep any previously cached window; avoid polluting binding error state from a metadata probe.
        if (this.contextWindowProbeController === controller && !controller.signal.aborted) {
          this.contextWindowProbeFailedKey = key
        }
      } finally {
        if (this.contextWindowProbeController === controller) {
          this.contextWindowProbeController = undefined
        }
      }
    })()
  }

  private keepBudgetFor(settings: AssistantSettings, currentTokens: number): number {
    const budget = computeAssistantContextBudget({
      contextWindow: this.cachedContextWindow,
      settings: settings.context,
    })
    return Math.min(budget.keepBudgetTokens, Math.max(2_000, Math.floor(currentTokens * 0.35)))
  }

  isBusy(): boolean {
    return this.abortController !== undefined
  }

  isCompacting(): boolean {
    return this.compactController !== undefined
  }

  getPendingNoticeCount(): number {
    return this.pendingTaskNotices.length + (this.pendingNoticeBatch?.length ?? 0)
  }

  getMessages(): AssistantChatMessage[] {
    this.ensureLoaded()
    return this.uiMessages.map(cloneAssistantUiMessage)
  }

  getContextStatus(): AssistantContextStatusView {
    this.ensureLoaded()
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    this.refreshContextWindow()
    const ctxSettings = resolveAssistantContextSettings(settings.context)
    const budget = computeAssistantContextBudget({
      contextWindow: this.cachedContextWindow,
      settings: settings.context,
    })
    const heuristicTokens = estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text)
    const estimatedTokens = this.lastInputTokens !== undefined && this.lastInputTokens > heuristicTokens
      ? this.lastInputTokens
      : heuristicTokens
    const rolling = this.rollingSummary
    const validShadow = this.isShadowValid(settings) ? this.shadowSummary : undefined
    const rollingSummaryText = capAssistantSummaryView(rolling?.text)
    const shadowSummaryText = capAssistantSummaryView(validShadow?.text)
    const idleMs = this.lastTurnAt === undefined ? undefined : Math.max(0, this.now() - this.lastTurnAt)
    const coldWakePending =
      this.llmMessages.length > 0
      && estimatedTokens >= ctxSettings.shadowSummaryMinTokens
      && idleMs !== undefined
      && idleMs >= ctxSettings.cacheWindowMs
    return {
      channel: 'native',
      estimatedTokens,
      contextWindow: budget.contextWindow,
      availableBudgetTokens: budget.availableBudgetTokens,
      compactionThresholdTokens: budget.compactionThresholdTokens,
      hasRollingSummary: rolling !== undefined,
      ...(rolling === undefined ? {} : { rollingSummaryTurns: rolling.coveredTurns }),
      ...(rolling !== undefined && rollingSummaryText !== undefined
        ? { rollingSummaryText, rollingSummaryUpdatedAt: rolling.updatedAt }
        : {}),
      hasShadowSummary: validShadow !== undefined,
      ...(validShadow === undefined ? {} : { shadowSummaryTokens: validShadow.estimatedTokens }),
      ...(shadowSummaryText === undefined ? {} : { shadowSummaryText }),
      compacting: this.compactController !== undefined,
      ...(this.lastTurnAt === undefined ? {} : { lastTurnAt: this.lastTurnAt }),
      coldWakePending,
      ...(idleMs === undefined ? {} : { coldWakeIdleMs: idleMs }),
      coldWakePolicy: ctxSettings.coldWakePolicy,
    }
  }

  noteTaskNotice(text: string, status: 'done' | 'error' | 'cancelled'): void {
    this.ensureLoaded()
    const trimmed = text.trim()
    if (trimmed === '') return
    const id = `nn-${String(this.now())}-${String(++this.seq)}`
    this.pushUi({ id, role: 'assistant', kind: 'notice', text: trimmed, createdAt: this.now(), status })
    if (!this.persist()) this.deps.onBindingChange()
    this.pendingTaskNotices.push(trimmed)
    queueMicrotask(() => { this.flushPendingTaskNotices() })
  }

  private flushPendingTaskNotices(): void {
    if (this.disposed || this.abortController !== undefined || this.pendingTaskNotices.length === 0) return
    const batch = this.pendingTaskNotices.splice(0)
    this.pendingNoticeBatch = batch
    const res = this.startPrompt(formatAssistantTaskNoticeBatch(batch), undefined, undefined, 'task-notice')
    if (!res.ok) {
      this.pendingNoticeBatch = undefined
      this.pendingTaskNotices.unshift(...batch)
    }
  }

  getBindingView(): AssistantBindingView {
    const settings = this.deps.getSettings()
    const model = settings.nativeModel
    if (model === undefined) {
      return {
        state: 'unconfigured',
        channel: 'native',
        code: 'unconfigured',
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

  private isShadowValid(settings: AssistantSettings): boolean {
    const shadow = this.shadowSummary
    if (shadow === undefined) return false
    if (shadow.modelKey !== modelKeyOf(settings)) return false
    if (!Number.isInteger(shadow.coveredMessageCount) || shadow.coveredMessageCount <= 0) return false
    if (shadow.coveredMessageCount >= this.llmMessages.length) return false
    if (this.llmMessages[shadow.coveredMessageCount]?.role !== 'user') return false
    if (shadow.headDigest !== undefined && shadow.headDigest !== nativeHeadDigest(this.llmMessages.slice(0, shadow.coveredMessageCount))) {
      return false
    }
    return true
  }

  /** Promote the prepared shadow summary into `rollingSummary` and trim covered head turns. */
  applyShadowSummary(): { ok: true; applied: boolean; estimatedTokens: number } | { ok: false; error: 'persist_failed'; message: string } {
    this.ensureLoaded()
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    if (!this.isShadowValid(settings) || this.shadowSummary === undefined) {
      return { ok: true, applied: false, estimatedTokens: estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text) }
    }
    const shadow = this.shadowSummary
    const prevLlm = this.llmMessages
    const prevRolling = this.rollingSummary
    const prevHash = this.injectedMemoryHash
    const prevInputTokens = this.lastInputTokens
    const head = this.llmMessages.slice(0, shadow.coveredMessageCount)
    const coveredHeadTurns = head.filter(m => m.role === 'user').length
    this.llmMessages = this.llmMessages.slice(shadow.coveredMessageCount)
    this.rollingSummary = {
      text: shadow.text,
      updatedAt: this.now(),
      coveredTurns: (this.rollingSummary?.coveredTurns ?? 0) + coveredHeadTurns,
    }
    this.shadowSummary = undefined
    this.injectedMemoryHash = undefined
    this.lastInputTokens = undefined
    this.historyRevision++
    this.lastCompactedAtRevision = this.historyRevision
    this.clearShadowTimer()
    if (!this.persist()) {
      const message = this.lastError ?? 'Failed to persist shadow summary compaction'
      this.llmMessages = prevLlm
      this.rollingSummary = prevRolling
      this.injectedMemoryHash = prevHash
      this.lastInputTokens = prevInputTokens
      this.shadowSummary = shadow
      return { ok: false, error: 'persist_failed', message }
    }
    this.deps.onBindingChange()
    return {
      ok: true,
      applied: true,
      estimatedTokens: estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary.text),
    }
  }

  /** Run rolling compaction immediately (manual `/compact`, UI button, or auto compaction). */
  async compactNow(opts?: { preferWarmActive?: boolean }): Promise<AssistantCompactResult> {
    if (this.disposed) return { ok: false, error: 'cancelled', message: 'Assistant service is disposed' }
    this.ensureLoaded()
    if (this.abortController !== undefined) {
      return { ok: false, error: 'turn_in_flight', message: 'Cancel the running assistant turn before compacting' }
    }
    if (this.compactController !== undefined) {
      return { ok: false, error: 'compaction_in_flight', message: 'Context compaction is already running' }
    }
    if (this.deps.getLlm === undefined) {
      return { ok: false, error: 'unconfigured', message: 'LLM runtime is not available for compaction' }
    }
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    const route = resolveCompactionModel(settings, opts?.preferWarmActive === true)
    if (route === undefined) {
      return { ok: false, error: 'unconfigured', message: 'No native model configured for compaction' }
    }
    const est = estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text)
    const split = splitTurnsForCompaction(this.llmMessages, this.keepBudgetFor(settings, est))
    if (split === undefined) {
      return {
        ok: true,
        compacted: false,
        estimatedTokens: est,
        coveredTurns: this.rollingSummary?.coveredTurns ?? 0,
      }
    }

    this.clearShadowTimer()
    const controller = new AbortController()
    this.compactController = controller
    const capturedEpoch = this.resetEpoch
    const capturedRevision = this.historyRevision
    this.deps.onBindingChange()
    const currentTools = typeof this.deps.runner.currentTools === 'function'
      ? this.deps.runner.currentTools()
      : undefined
    try {
      const summary = await summarizeNativeTurns({
        getLlm: this.deps.getLlm,
        model: route.model,
        ...(route.effort === undefined ? {} : { effort: route.effort }),
        ...(this.rollingSummary === undefined ? {} : { previousSummary: this.rollingSummary.text }),
        turns: split.head,
        signal: controller.signal,
        preferWarmPrefix: opts?.preferWarmActive === true,
        ...(opts?.preferWarmActive === true && currentTools !== undefined ? { tools: currentTools } : {}),
      })
      if (this.disposed || this.resetEpoch !== capturedEpoch || controller.signal.aborted) {
        return { ok: false, error: 'cancelled', message: 'Context compaction was cancelled' }
      }
      if (this.historyRevision !== capturedRevision) {
        return { ok: false, error: 'conflict', message: 'Conversation history changed during compaction' }
      }
      const prevLlm = this.llmMessages
      const prevRolling = this.rollingSummary
      const prevShadow = this.shadowSummary
      const prevHash = this.injectedMemoryHash
      const prevInputTokens = this.lastInputTokens
      this.llmMessages = this.llmMessages.slice(split.head.length)
      this.rollingSummary = {
        text: summary,
        updatedAt: this.now(),
        coveredTurns: (this.rollingSummary?.coveredTurns ?? 0) + split.headTurns,
      }
      this.shadowSummary = undefined
      this.injectedMemoryHash = undefined
      this.lastInputTokens = undefined
      this.historyRevision++
      this.lastCompactedAtRevision = this.historyRevision
      if (!this.persist()) {
        const message = this.lastError ?? 'Failed to persist compacted history'
        this.llmMessages = prevLlm
        this.rollingSummary = prevRolling
        this.shadowSummary = prevShadow
        this.injectedMemoryHash = prevHash
        this.lastInputTokens = prevInputTokens
        return { ok: false, error: 'persist_failed', message }
      }
      return {
        ok: true,
        compacted: true,
        estimatedTokens: estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary.text),
        coveredTurns: this.rollingSummary.coveredTurns,
      }
    } catch (err) {
      if (this.disposed || controller.signal.aborted) {
        return { ok: false, error: 'cancelled', message: 'Context compaction was cancelled' }
      }
      const message = err instanceof Error ? err.message : String(err)
      this.warn(`dsh-ntr assistant-native-compactor: ${message}`)
      return { ok: false, error: 'provider_error', message }
    } finally {
      if (this.compactController === controller) this.compactController = undefined
      if (!this.disposed) this.deps.onBindingChange()
    }
  }

  private clearShadowTimer(): void {
    if (this.shadowTimer !== undefined) {
      clearTimeout(this.shadowTimer)
      this.shadowTimer = undefined
    }
  }

  private scheduleShadowIfNeeded(): void {
    this.clearShadowTimer()
    if (this.disposed || this.deps.getLlm === undefined) return
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    const ctxSettings = resolveAssistantContextSettings(settings.context)
    if (!ctxSettings.shadowSummaryEnabled) return
    const est = estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text)
    if (est < ctxSettings.shadowSummaryMinTokens) return
    if (this.shadowSummary !== undefined && this.isShadowValid(settings) && this.shadowSummary.coveredMessageCount >= this.llmMessages.length - 4) {
      return
    }
    const timer = setTimeout(() => {
      this.shadowTimer = undefined
      if (!this.disposed) void this.runShadowSummary()
    }, ctxSettings.shadowSummaryIdleMs)
    timer.unref?.()
    this.shadowTimer = timer
  }

  private async runShadowSummary(): Promise<void> {
    if (this.disposed || this.abortController !== undefined || this.compactController !== undefined) return
    if (this.deps.getLlm === undefined) return
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    const ctxSettings = resolveAssistantContextSettings(settings.context)
    if (!ctxSettings.shadowSummaryEnabled) return
    const route = resolveCompactionModel(settings, true)
    if (route === undefined) return
    const est = estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text)
    const split = splitTurnsForCompaction(this.llmMessages, this.keepBudgetFor(settings, est))
    if (split === undefined) return

    const controller = new AbortController()
    this.compactController = controller
    const capturedEpoch = this.resetEpoch
    const capturedRevision = this.historyRevision
    const capturedCount = split.head.length
    const headDigest = nativeHeadDigest(split.head)
    const currentTools = typeof this.deps.runner.currentTools === 'function'
      ? this.deps.runner.currentTools()
      : undefined
    try {
      const summary = await summarizeNativeTurns({
        getLlm: this.deps.getLlm,
        model: route.model,
        ...(route.effort === undefined ? {} : { effort: route.effort }),
        ...(this.rollingSummary === undefined ? {} : { previousSummary: this.rollingSummary.text }),
        turns: split.head,
        signal: controller.signal,
        preferWarmPrefix: true,
        ...(currentTools === undefined ? {} : { tools: currentTools }),
      })
      if (this.disposed || this.resetEpoch !== capturedEpoch || controller.signal.aborted) return
      if (this.historyRevision !== capturedRevision || capturedCount >= this.llmMessages.length) return
      if (this.llmMessages[capturedCount]?.role !== 'user') return
      this.shadowSummary = {
        text: summary,
        coveredMessageCount: capturedCount,
        headDigest,
        modelKey: modelKeyOf(settings),
        createdAt: this.now(),
        estimatedTokens: estimateSummaryTokens(summary),
      }
      this.persist()
    } catch (err) {
      if (!this.disposed && !controller.signal.aborted) {
        this.warn(`dsh-ntr assistant-native shadow summary failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      if (this.compactController === controller) this.compactController = undefined
      if (!this.disposed) this.deps.onBindingChange()
    }
  }

  private maybeAutoCompactAfterTurn(): void {
    if (this.disposed || this.deps.getLlm === undefined || this.abortController !== undefined || this.compactController !== undefined) {
      return
    }
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    const budget = computeAssistantContextBudget({
      contextWindow: this.cachedContextWindow,
      settings: settings.context,
    })
    const heuristicTokens = estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text)
    const currentTokens = this.lastInputTokens !== undefined && this.lastInputTokens > heuristicTokens
      ? this.lastInputTokens
      : heuristicTokens
    // Avoid infinite compaction loops when a fresh compaction just ran at this revision.
    if (currentTokens >= budget.compactionThresholdTokens && this.lastCompactedAtRevision !== this.historyRevision) {
      void this.compactNow({ preferWarmActive: true })
      return
    }
    this.scheduleShadowIfNeeded()
  }

  startPrompt(
    text: string,
    attachments?: readonly AssistantAttachmentInput[],
    coldWakeAction?: AssistantColdWakeAction,
    delivery?: 'task-notice',
  ): AssistantNativePromptResult {
    const noticeDelivery = delivery === 'task-notice'
    if (this.disposed) {
      return { ok: false, error: 'cancelled', message: 'Assistant service is disposed' }
    }
    this.ensureLoaded()
    const hasAttachments = attachments !== undefined && attachments.length > 0
    if (text === '' && !hasAttachments) {
      return { ok: false, error: 'empty_prompt', message: 'Prompt text or attachment is required' }
    }
    if (this.abortController !== undefined) {
      return { ok: false, error: 'turn_in_flight', message: 'An assistant turn is already running' }
    }
    const settings = this.deps.getSettings()
    this.syncModelKey(settings)
    if (settings.nativeModel === undefined) {
      this.lastError = undefined
      this.deps.onBindingChange()
      return {
        ok: false,
        error: 'unconfigured',
        message: 'No DSH native model is configured for the assistant',
      }
    }

    const status = this.getContextStatus()
    if (coldWakeAction === 'shadow') {
      if (!status.hasShadowSummary) {
        return { ok: false, error: 'provider_error', message: 'No valid shadow summary is available to apply' }
      }
      const applied = this.applyShadowSummary()
      if (!applied.ok) return { ok: false, error: 'provider_error', message: applied.message }
    } else if (coldWakeAction === undefined && status.coldWakePending && status.coldWakePolicy === 'auto_summary' && status.hasShadowSummary) {
      this.applyShadowSummary()
    }

    this.clearShadowTimer()
    this.compactController?.abort()

    const controller = new AbortController()
    this.abortController = controller
    const turnId = `nt-${String(this.now())}-${String(++this.seq)}`
    const createdAt = this.now()
    const userMsgId = `nu-${String(createdAt)}-${String(this.seq)}`
    const assistantMsgId = `na-${String(createdAt)}-${String(this.seq)}`
    this.activeMsgId = assistantMsgId
    let consumedNotices: string[] | undefined
    if (!noticeDelivery && this.pendingTaskNotices.length > 0) {
      consumedNotices = this.pendingTaskNotices.splice(0)
    }
    const modelText = noticeDelivery
      ? text
      : (consumedNotices === undefined ? text : `${formatAssistantTaskNoticeBatch(consumedNotices)}\n\n${text}`)
    if (!noticeDelivery) {
      this.pushUi({
        id: userMsgId,
        role: 'user',
        text,
        createdAt,
        status: 'done',
        ...(hasAttachments
          ? {
              attachments: attachments.map(att => {
                const thumbnailUrl = att.kind === 'image' ? this.deps.mediaStore?.saveImage(att) : undefined
                return {
                  kind: att.kind,
                  name: att.name,
                  ...(att.mimeType === undefined ? {} : { mimeType: att.mimeType }),
                  bytes: att.bytes,
                  ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
                }
              }),
            }
          : {}),
      })
    }
    this.pushUi({ id: assistantMsgId, role: 'assistant', text: '', createdAt, status: 'streaming', activity: 'thinking' })
    this.lastError = undefined
    this.deps.onMessagesChange(true)
    this.deps.onBindingChange()

    const runTurn = async (): Promise<void> => {
      if (coldWakeAction === 'compact' && this.deps.getLlm !== undefined) {
        const route = resolveCompactionModel(settings, false)
        const est = estimateNativeHistoryTokens(this.llmMessages, this.rollingSummary?.text)
        const split = splitTurnsForCompaction(this.llmMessages, this.keepBudgetFor(settings, est))
        if (route !== undefined && split !== undefined) {
          this.compactController = controller
          try {
            const summary = await summarizeNativeTurns({
              getLlm: this.deps.getLlm,
              model: route.model,
              ...(route.effort === undefined ? {} : { effort: route.effort }),
              ...(this.rollingSummary === undefined ? {} : { previousSummary: this.rollingSummary.text }),
              turns: split.head,
              signal: controller.signal,
            })
            if (this.disposed || this.abortController !== controller || controller.signal.aborted) return
            this.llmMessages = this.llmMessages.slice(split.head.length)
            this.rollingSummary = {
              text: summary,
              updatedAt: this.now(),
              coveredTurns: (this.rollingSummary?.coveredTurns ?? 0) + split.headTurns,
            }
            this.shadowSummary = undefined
            this.injectedMemoryHash = undefined
            this.lastInputTokens = undefined
            this.historyRevision++
            this.lastCompactedAtRevision = this.historyRevision
          } catch (err) {
            if (this.disposed || this.abortController !== controller || controller.signal.aborted) return
            const message = `Cold-wake compaction failed (stopped before sending full context): ${err instanceof Error ? err.message : String(err)}`
            const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
            if (target !== undefined) {
              const capped = capAssistantText(message, ASSISTANT_ERROR_MESSAGE_MAX_CHARS)
              target.status = 'error'
              delete target.activity
              delete target.activityLabel
              target.errorCode = 'compaction_failed'
              target.errorMessage = capped
              target.text = capped
            }
            this.lastError = message
            this.abortController = undefined
            this.activeMsgId = undefined
            this.persist()
            this.deps.onMessagesChange(true)
            this.deps.onBindingChange()
            return
          } finally {
            if (this.compactController === controller) this.compactController = undefined
          }
        }
      }
      if (this.disposed || this.abortController !== controller || controller.signal.aborted) {
        const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
        if (target !== undefined) {
          target.status = 'cancelled'
          delete target.activity
          delete target.activityLabel
        }
        this.abortController = undefined
        this.activeMsgId = undefined
        if (!this.disposed) {
          this.persist()
          this.deps.onMessagesChange(true)
          this.deps.onBindingChange()
        }
        return
      }

      const historySnapshot = [...this.llmMessages]
      const isInitialInjection = historySnapshot.length === 0 || this.injectedMemoryHash === undefined
      const memoryBundle = this.deps.getMemoryContext?.(isInitialInjection ? 'assistant-memory' : 'memory-update')
      let memoryPrefix: string | undefined
      let pendingMemoryHash: string | undefined
      if (memoryBundle !== undefined && memoryBundle.text !== '' && (isInitialInjection || memoryBundle.hash !== this.injectedMemoryHash)) {
        memoryPrefix = memoryBundle.text
        pendingMemoryHash = memoryBundle.hash
      }

      const result = await this.deps.runner.run({
        settings,
        history: historySnapshot,
        ...(this.rollingSummary === undefined ? {} : { rollingSummary: this.rollingSummary.text }),
        text: modelText,
        ...(memoryPrefix === undefined ? {} : { memoryPrefix }),
        attachments,
        signal: controller.signal,
        onTextDelta: delta => {
          if (this.disposed || this.activeMsgId !== assistantMsgId) return
          const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
          if (target === undefined) return
          if (target.text.length >= ASSISTANT_MESSAGE_MAX_CHARS) return
          const remaining = ASSISTANT_MESSAGE_MAX_CHARS - target.text.length
          target.text += delta.length <= remaining ? delta : `${delta.slice(0, Math.max(0, remaining - 1))}…`
          delete target.activity
          delete target.activityLabel
          this.deps.onMessagesChange()
        },
        onReasoningDelta: delta => {
          if (this.disposed || this.activeMsgId !== assistantMsgId) return
          const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
          if (target === undefined) return
          let changed = appendAssistantReasoning(target, delta)
          if (target.text === '' && target.activity !== 'tool') {
            if (setAssistantMessageActivity(target, 'thinking')) changed = true
          }
          if (changed) this.deps.onMessagesChange()
        },
        onToolEvent: ev => {
          if (this.disposed || this.activeMsgId !== assistantMsgId) return
          const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
          if (target === undefined) return
          let changed = upsertAssistantToolCall(target, {
            id: ev.id,
            title: ev.name,
            status: ev.status,
            ...(ev.inputSummary === undefined ? {} : { inputSummary: ev.inputSummary }),
            ...(ev.outputSummary === undefined ? {} : { outputSummary: ev.outputSummary }),
            ...(ev.error === undefined ? {} : { error: ev.error }),
          })
          if (ev.status === 'running') {
            const label = ev.name.length > 60 ? `${ev.name.slice(0, 59)}…` : ev.name
            if (setAssistantMessageActivity(target, 'tool', label)) changed = true
          } else if (target.text === '') {
            if (setAssistantMessageActivity(target, 'thinking')) changed = true
          } else if (target.activity !== undefined || target.activityLabel !== undefined) {
            delete target.activity
            delete target.activityLabel
            changed = true
          }
          if (changed) this.deps.onMessagesChange()
        },
      })
      if (this.disposed || this.abortController !== controller) return
      const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
      if (target !== undefined) {
        delete target.activity
        delete target.activityLabel
      }
      if (result.ok) {
        this.llmMessages.push(...result.messagesToAppend)
        this.historyRevision++
        if (pendingMemoryHash !== undefined) this.injectedMemoryHash = pendingMemoryHash
        const currentSettings = this.deps.getSettings()
        this.syncModelKey(currentSettings)
        const currentKey = modelKeyOf(currentSettings)
        const startedKey = modelKeyOf(settings)
        const resultKey = `${result.provider}\u0000${result.model}`
        if (currentSettings.nativeModel !== undefined && resultKey === currentKey) {
          const nextWindow = normalizeContextWindow(result.contextWindow)
          if (nextWindow !== undefined) {
            if (this.contextWindowProbeController !== undefined && this.contextWindowProbeKey === currentKey) {
              this.contextWindowProbeController.abort()
              this.contextWindowProbeController = undefined
            }
            this.cachedContextWindow = nextWindow
            this.contextWindowProbeKey = currentKey
            this.contextWindowProbeFailedKey = undefined
          }
        }
        if (result.inputTokens !== undefined && currentKey === startedKey) {
          this.lastInputTokens = result.inputTokens
        }
        this.lastTurnAt = this.now()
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
          const capped = capAssistantText(result.message, ASSISTANT_ERROR_MESSAGE_MAX_CHARS)
          target.status = 'error'
          target.errorCode = capAssistantText(result.failureCode ?? result.error, ASSISTANT_ERROR_CODE_MAX_CHARS)
          target.errorMessage = capped
          if (target.text === '') target.text = capped
        }
        this.lastError = result.message
      }
      this.abortController = undefined
      this.activeMsgId = undefined
      this.persist()
      this.deps.onMessagesChange(true)
      this.deps.onBindingChange()
      if (result.ok) {
        if (noticeDelivery) this.pendingNoticeBatch = undefined
        if (!this.disposed) {
          this.deps.onTurnComplete?.()
          this.maybeAutoCompactAfterTurn()
          this.flushPendingTaskNotices()
        }
      } else {
        if (consumedNotices !== undefined) this.pendingTaskNotices.unshift(...consumedNotices)
        if (noticeDelivery && this.pendingNoticeBatch !== undefined) {
          this.pendingTaskNotices.unshift(...this.pendingNoticeBatch)
          this.pendingNoticeBatch = undefined
        }
      }
    }

    void runTurn().catch(err => {
      if (this.disposed || this.abortController !== controller) return
      const message = err instanceof Error ? err.message : String(err)
      const target = this.uiMessages.find(msg => msg.id === assistantMsgId)
      if (target !== undefined) {
        const capped = capAssistantText(message, ASSISTANT_ERROR_MESSAGE_MAX_CHARS)
        target.status = 'error'
        delete target.activity
        delete target.activityLabel
        target.errorCode = 'provider_error'
        target.errorMessage = capped
        if (target.text === '') target.text = capped
      }
      this.lastError = message
      this.abortController = undefined
      this.activeMsgId = undefined
      if (consumedNotices !== undefined) this.pendingTaskNotices.unshift(...consumedNotices)
      if (noticeDelivery && this.pendingNoticeBatch !== undefined) {
        this.pendingTaskNotices.unshift(...this.pendingNoticeBatch)
        this.pendingNoticeBatch = undefined
      }
      this.persist()
      this.deps.onMessagesChange(true)
      this.deps.onBindingChange()
    })

    return { ok: true, sessionId: 'native', turnId }
  }

  cancel(): void {
    this.clearShadowTimer()
    this.compactController?.abort()
    this.abortController?.abort()
  }

  dispose(): void {
    this.disposed = true
    this.cancel()
    this.contextWindowProbeController?.abort()
    this.contextWindowProbeController = undefined
    this.abortController = undefined
    this.compactController = undefined
  }

  reset(opts?: { abortInFlight?: boolean }): { ok: true } | { ok: false; error: 'persist_failed'; message: string } {
    this.ensureLoaded()
    const cleared = this.deps.historyStore.clear()
    if (!cleared.ok) {
      this.lastError = cleared.message
      this.deps.onBindingChange()
      return cleared
    }
    this.resetEpoch++
    this.historyRevision++
    this.lastCompactedAtRevision = undefined
    this.clearShadowTimer()
    this.compactController?.abort()
    this.compactController = undefined
    this.contextWindowProbeController?.abort()
    this.contextWindowProbeController = undefined
    this.contextWindowProbeKey = undefined
    this.contextWindowProbeFailedKey = undefined
    if (opts?.abortInFlight === true) {
      this.abortController?.abort()
      // Leaving native channel clears model-scoped cache too (A2 cleanup contract).
      this.cachedContextWindow = undefined
    }
    this.abortController = undefined
    this.activeMsgId = undefined
    this.pendingTaskNotices.length = 0
    this.pendingNoticeBatch = undefined
    this.lastError = undefined
    this.llmMessages = []
    this.uiMessages = []
    this.injectedMemoryHash = undefined
    this.rollingSummary = undefined
    this.shadowSummary = undefined
    this.lastTurnAt = undefined
    this.lastInputTokens = undefined
    this.deps.mediaStore?.clear()
    this.deps.onMessagesChange(true)
    this.deps.onBindingChange()
    return { ok: true }
  }

  private pushUi(msg: AssistantChatMessage): void {
    this.uiMessages.push(msg)
    if (this.uiMessages.length > ASSISTANT_MESSAGES_MAX) {
      this.uiMessages.splice(0, this.uiMessages.length - ASSISTANT_MESSAGES_MAX)
      if (this.deps.mediaStore !== undefined) {
        const keep = new Set<string>()
        for (const item of this.uiMessages) {
          for (const att of item.attachments ?? []) {
            if (att.thumbnailUrl !== undefined) keep.add(att.thumbnailUrl)
          }
        }
        this.deps.mediaStore.pruneUnreferenced(keep)
      }
    }
  }

  private persist(opts?: { silentError?: boolean }): boolean {
    const next = pruneNativeLlmMessages(this.llmMessages)
    if (next.length < this.llmMessages.length) {
      this.llmMessages = next
      this.injectedMemoryHash = undefined
      this.shadowSummary = undefined
      this.lastInputTokens = undefined
      this.historyRevision++
    }
    const hasContextWindow = this.cachedContextWindow !== undefined && this.cachedModelKey !== undefined && this.cachedModelKey !== ''
    const saved = this.deps.historyStore.save({
      llmMessages: this.llmMessages,
      uiMessages: this.uiMessages.map(stripTransientAssistantFields),
      ...(this.injectedMemoryHash === undefined ? {} : { injectedMemoryHash: this.injectedMemoryHash }),
      ...(this.rollingSummary === undefined ? {} : { rollingSummary: this.rollingSummary }),
      ...(this.shadowSummary === undefined ? {} : { shadowSummary: this.shadowSummary }),
      ...(this.lastTurnAt === undefined ? {} : { lastTurnAt: this.lastTurnAt }),
      ...(this.lastInputTokens === undefined ? {} : { lastInputTokens: this.lastInputTokens }),
      ...(hasContextWindow ? {
        contextWindow: this.cachedContextWindow,
        contextWindowModelKey: this.cachedModelKey,
      } : {}),
    })
    if (!saved.ok) {
      if (opts?.silentError !== true) this.lastError = saved.message
      return false
    }
    return true
  }
}
