/**
 * Personal assistant client slice, lifted out of `AcpStore` so the store facade
 * stays within its line budget (same pattern as `AdvisorService`).
 */
import type { AcpEvent } from '../../protocol.ts'
import type { AssistantSendApprovalDecision } from '../../protocol/assistant-send.ts'
import type {
  AssistantMemoryDocument,
  AssistantMemoryListResult,
  AssistantMemoryScope,
} from '../../protocol/assistant-memory.ts'
import type { AssistantColdWakeAction } from '../../protocol/assistant-context.ts'
import type {
  AssistantAttachmentInput,
  AssistantBindingErrorCode,
  AssistantBindingView,
  AssistantChatMessage,
  AssistantDispatchRequest,
  AssistantDismissCursor,
  AssistantSettingsPatch,
  AssistantSnapshot,
  AssistantTaskView,
} from '../../protocol/assistant.ts'
import { resolveAssistantChannel } from '../../protocol/assistant.ts'
import type { UiState } from './state.ts'
import {
  AssistantCompletionTracker,
  maybeRequestAssistantNotificationPermission,
  readAssistantNotificationEnvironment,
  showAssistantCompletionNotification,
} from '../assistant-desktop-notify.ts'
import { shouldShowAssistantNotification } from '../../protocol/assistant-notify.ts'
import { assistantErrorText } from '../assistant-error-text.ts'

const EVENT_REFRESH_COALESCE_MS = 100

export interface AssistantClientHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  mutate(patch: Partial<UiState>): void
  state(): UiState
  flashError(error: unknown): void
  /** Localize notification copy (optional for minimal test hosts). */
  label?: (zh: string, en: string) => string
}

export class AssistantSlice {
  private readSeq = 0
  private writeSeq = 0
  private promptInFlight = 0
  private messageEpoch = 0
  private optimisticSeq = 0
  private disposed = false
  private refreshTimer: ReturnType<typeof setTimeout> | undefined
  private readonly completionTracker = new AssistantCompletionTracker()
  private sawCompletedReply = false

  constructor(private readonly host: AssistantClientHost) {}

  dispose(): void {
    this.disposed = true
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = undefined
    }
  }

  /** Fold `assistant/*` SSE frames; returns true when handled by this slice. */
  foldEvent(event: AcpEvent): boolean {
    if (event.type === 'assistant/messages') {
      this.messageEpoch++
      const current = this.host.state().assistant
      if (current !== undefined) {
        this.host.mutate({
          assistant: {
            ...current,
            messages: event.messages,
            binding: event.binding,
          },
        })
      }
      this.observeAssistantMessages(event.messages)
      return true
    }
    if (event.type !== 'assistant/changed') return false
    const current = this.host.state().assistant
    if (current !== undefined) {
      this.host.mutate({
        assistant: {
          ...current,
          binding: event.binding,
          generatedAt: event.generatedAt,
        },
      })
    }
    this.scheduleRefresh()
    return true
  }

  private scheduleRefresh(): void {
    if (this.disposed || this.refreshTimer !== undefined) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined
      if (!this.disposed) void this.refresh()
    }, EVENT_REFRESH_COALESCE_MS)
  }

  /** Raise desktop notifications for replies that finished while this page was connected. */
  private observeAssistantMessages(messages: readonly AssistantChatMessage[] | undefined): void {
    const completed = this.completionTracker.observe(messages)
    if (completed.length === 0) return
    this.sawCompletedReply = true
    const assistant = this.host.state().assistant
    if (assistant === undefined) return
    const environment = readAssistantNotificationEnvironment()
    for (const message of completed) {
      if (!shouldShowAssistantNotification(assistant.settings, environment)) continue
      showAssistantCompletionNotification({
        message,
        settings: assistant.settings,
        ...(this.host.label === undefined ? {} : { label: this.host.label }),
      })
    }
  }

  /** Localize known host failure codes; keep raw detail for everything else. */
  private localizedError(error: unknown): string {
    const code = (error as { code?: unknown } | null)?.code
    const raw = error instanceof Error ? error.message : String(error)
    const label = this.host.label ?? ((zh: string, _en: string): string => zh)
    const channel = resolveAssistantChannel(this.host.state().assistant?.settings)
    return assistantErrorText(label, {
      ...(typeof code === 'string' ? { code: code as AssistantBindingErrorCode } : {}),
      channel,
      message: raw,
    }) ?? raw
  }

  async refresh(): Promise<void> {
    if (this.disposed) return
    const seq = ++this.readSeq
    const writeAtStart = this.writeSeq
    const msgEpochAtStart = this.messageEpoch
    try {
      const snapshot = await this.host.call<AssistantSnapshot>('assistant/snapshot')
      if (this.disposed || seq !== this.readSeq) return
      const current = this.host.state().assistant
      // Preserve newer local settings if a settings write started while this snapshot was in flight.
      let merged =
        this.writeSeq > writeAtStart && current !== undefined
          ? { ...snapshot, settings: current.settings }
          : snapshot
      // Preserve newer optimistic/streamed messages and binding if they arrived after this snapshot started.
      if (this.messageEpoch > msgEpochAtStart && current !== undefined) {
        merged = {
          ...merged,
          messages: current.messages,
          binding: current.binding,
        }
      }
      this.host.mutate({ assistant: merged, assistantSupported: true, assistantError: undefined })
      this.observeAssistantMessages(merged.messages)
    } catch (error) {
      if (this.disposed || seq !== this.readSeq) return
      const code = (error as { code?: unknown } | null)?.code
      const message = error instanceof Error ? error.message : String(error)
      if (
        code === 'assistant_unavailable'
        || code === 'unknown_endpoint'
        || /unknown endpoint/i.test(message)
      ) {
        this.host.mutate({ assistant: undefined, assistantSupported: false, assistantError: undefined })
        return
      }
      this.host.mutate({
        assistantError: this.localizedError(error),
      })
    }
  }

  async updateSettings(patch: AssistantSettingsPatch): Promise<boolean> {
    const seq = ++this.writeSeq
    try {
      const result = await this.host.call<{ settings: AssistantSnapshot['settings'] }>('assistant/settings-set', patch)
      if (this.disposed) return false
      const current = this.host.state().assistant
      if (seq === this.writeSeq && current !== undefined) {
        this.host.mutate({
          assistant: { ...current, settings: result.settings },
          assistantSupported: true,
          assistantError: undefined,
        })
      }
      void this.refresh()
      return true
    } catch (error) {
      if (!this.disposed && seq === this.writeSeq) {
        this.host.mutate({
          assistantError: this.localizedError(error),
        })
        this.host.flashError(error)
      }
      return false
    }
  }

  async sendPrompt(
    text: string,
    attachments?: readonly AssistantAttachmentInput[],
    coldWakeAction?: AssistantColdWakeAction,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    // Ask for notification permission only after the assistant has actually
    // completed a reply and the user sends again (a real user gesture).
    if (this.sawCompletedReply) {
      maybeRequestAssistantNotificationPermission(this.host.state().assistant?.settings)
    }
    this.promptInFlight++
    const prev = this.host.state().assistant
    let localIds: { userId: string; assistantId: string; prevBinding: AssistantBindingView; flippedBinding: boolean } | undefined
    if (prev !== undefined && prev.binding.state !== 'unconfigured') {
      const isAcpReleased = prev.binding.channel !== 'native' && prev.binding.state === 'released'
      const localSeq = ++this.optimisticSeq
      const createdAt = Date.now()
      const userId = `opt-u-${String(createdAt)}-${String(localSeq)}`
      const assistantId = `opt-a-${String(createdAt)}-${String(localSeq)}`
      const attachmentsView = attachments !== undefined && attachments.length > 0
        ? attachments.map(att => ({
            kind: att.kind,
            name: att.name,
            ...(att.mimeType === undefined ? {} : { mimeType: att.mimeType }),
            bytes: att.bytes,
          }))
        : undefined
      const userMsg: AssistantChatMessage = {
        id: userId,
        role: 'user',
        text: text.trim(),
        createdAt,
        status: 'done',
        ...(attachmentsView === undefined ? {} : { attachments: attachmentsView }),
      }
      const assistantMsg: AssistantChatMessage = {
        id: assistantId,
        role: 'assistant',
        text: '',
        createdAt,
        status: 'streaming',
        activity: isAcpReleased ? 'waking' : 'thinking',
      }
      const nextBinding: AssistantBindingView = isAcpReleased
        ? { ...prev.binding, state: 'waking' }
        : prev.binding
      this.messageEpoch++
      localIds = { userId, assistantId, prevBinding: prev.binding, flippedBinding: isAcpReleased }
      this.host.mutate({
        assistantBusy: true,
        assistantError: undefined,
        assistant: {
          ...prev,
          binding: nextBinding,
          messages: [...(prev.messages ?? []), userMsg, assistantMsg],
        },
      })
    } else {
      this.host.mutate({ assistantBusy: true, assistantError: undefined })
    }
    try {
      const payload: Record<string, unknown> = { text }
      if (attachments !== undefined && attachments.length > 0) payload.attachments = attachments
      if (coldWakeAction !== undefined) payload.coldWakeAction = coldWakeAction
      await this.host.call<{ sessionId: string; turnId: string }>('assistant/prompt', payload)
      if (!this.disposed) void this.refresh()
      return { ok: true }
    } catch (error) {
      const message = this.localizedError(error)
      if (!this.disposed) {
        const current = this.host.state().assistant
        if (localIds !== undefined && current !== undefined) {
          const filtered = (current.messages ?? []).filter(
            msg => msg.id !== localIds!.userId && msg.id !== localIds!.assistantId,
          )
          const nextBinding =
            localIds.flippedBinding && current.binding.state === 'waking'
              ? localIds.prevBinding
              : current.binding
          this.host.mutate({
            assistantError: message,
            assistant: {
              ...current,
              binding: nextBinding,
              messages: filtered,
            },
          })
        } else {
          this.host.mutate({ assistantError: message })
        }
        void this.refresh()
      }
      return { ok: false, message }
    } finally {
      this.promptInFlight = Math.max(0, this.promptInFlight - 1)
      if (!this.disposed && this.promptInFlight === 0) {
        this.host.mutate({ assistantBusy: false })
      }
    }
  }

  async cancel(): Promise<void> {
    try {
      await this.host.call('assistant/cancel', {})
      if (!this.disposed) void this.refresh()
    } catch (error) {
      if (!this.disposed) {
        this.host.mutate({
          assistantError: this.localizedError(error),
        })
      }
    }
  }

  async reset(): Promise<boolean> {
    try {
      await this.host.call('assistant/reset', {})
      if (!this.disposed) {
        this.host.mutate({ assistantError: undefined })
        void this.refresh()
      }
      return true
    } catch (error) {
      if (!this.disposed) {
        this.host.mutate({
          assistantError: this.localizedError(error),
        })
      }
      return false
    }
  }

  async dismiss(sessionId: string, cursorAt: number): Promise<void> {
    try {
      await this.host.call('assistant/dismiss', { sessionId, cursorAt })
      if (!this.disposed) void this.refresh()
    } catch (error) {
      if (!this.disposed) this.host.flashError(error)
    }
  }

  async clearResults(entries: readonly AssistantDismissCursor[]): Promise<void> {
    if (entries.length === 0) return
    try {
      await this.host.call('assistant/clear-results', { entries })
      if (!this.disposed) void this.refresh()
    } catch (error) {
      if (!this.disposed) this.host.flashError(error)
    }
  }

  async dispatchTask(
    request: AssistantDispatchRequest,
  ): Promise<{ ok: true; task: AssistantTaskView } | { ok: false; message: string }> {
    try {
      const result = await this.host.call<{ task: AssistantTaskView }>('assistant/dispatch', request)
      if (!this.disposed) {
        this.host.mutate({ assistantError: undefined })
        void this.refresh()
      }
      return { ok: true, task: result.task }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  async decideSendApproval(
    approvalId: string,
    decision: AssistantSendApprovalDecision,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      await this.host.call('assistant/send-approval-decide', { approvalId, decision })
      if (!this.disposed) {
        this.host.mutate({ assistantError: undefined })
        void this.refresh()
      }
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!this.disposed) void this.refresh()
      return { ok: false, message }
    }
  }

  /** Send a follow-up message to a session dispatched by the assistant. */
  async followUpTask(
    sessionId: string,
    message: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      await this.host.call('assistant/follow-up', { sessionId, message })
      if (!this.disposed) {
        this.host.mutate({ assistantError: undefined })
        void this.refresh()
      }
      return { ok: true }
    } catch (error) {
      if (!this.disposed) void this.refresh()
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Stop a running assistant-dispatched task session. */
  async stopTask(sessionId: string): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      await this.host.call('assistant/stop-task', { sessionId })
      if (!this.disposed) {
        this.host.mutate({ assistantError: undefined })
        void this.refresh()
      }
      return { ok: true }
    } catch (error) {
      if (!this.disposed) void this.refresh()
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  async memoryList(): Promise<AssistantMemoryListResult> {
    return this.host.call<AssistantMemoryListResult>('assistant/memory-list', {})
  }

  async memoryRead(scope: AssistantMemoryScope, workspaceId?: string): Promise<AssistantMemoryDocument> {
    return this.host.call<AssistantMemoryDocument>('assistant/memory-read', {
      scope,
      ...(workspaceId === undefined ? {} : { workspaceId }),
    })
  }

  async memorySave(input: {
    scope: AssistantMemoryScope
    workspaceId?: string
    content: string
    expectedHash?: string
  }): Promise<{ ok: true; document: AssistantMemoryDocument; warning?: string } | { ok: false; code?: string; message: string; current?: AssistantMemoryDocument }> {
    try {
      const res = await this.host.call<{ document: AssistantMemoryDocument; warning?: string }>(
        'assistant/memory-save',
        input,
      )
      return { ok: true, document: res.document, ...(res.warning === undefined ? {} : { warning: res.warning }) }
    } catch (error) {
      const errObj = error as { code?: unknown; details?: { current?: AssistantMemoryDocument } } | null
      return {
        ok: false,
        ...(typeof errObj?.code === 'string' ? { code: errObj.code } : {}),
        message: error instanceof Error ? error.message : String(error),
        ...(errObj?.details?.current === undefined ? {} : { current: errObj.details.current }),
      }
    }
  }

  async memoryDelete(input: {
    scope: AssistantMemoryScope
    workspaceId?: string
    expectedHash?: string
  }): Promise<{ ok: true; document: AssistantMemoryDocument } | { ok: false; code?: string; message: string; current?: AssistantMemoryDocument }> {
    try {
      const res = await this.host.call<{ document: AssistantMemoryDocument }>('assistant/memory-delete', input)
      return { ok: true, document: res.document }
    } catch (error) {
      const errObj = error as { code?: unknown; details?: { current?: AssistantMemoryDocument } } | null
      return {
        ok: false,
        ...(typeof errObj?.code === 'string' ? { code: errObj.code } : {}),
        message: error instanceof Error ? error.message : String(error),
        ...(errObj?.details?.current === undefined ? {} : { current: errObj.details.current }),
      }
    }
  }

  async memoryRestore(
    scope: AssistantMemoryScope,
    workspaceId?: string,
    expectedHash?: string,
  ): Promise<{ ok: true; document: AssistantMemoryDocument } | { ok: false; code?: string; message: string; current?: AssistantMemoryDocument }> {
    try {
      const res = await this.host.call<{ document: AssistantMemoryDocument }>('assistant/memory-restore', {
        scope,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(expectedHash === undefined ? {} : { expectedHash }),
      })
      return { ok: true, document: res.document }
    } catch (error) {
      const errObj = error as { code?: unknown; details?: { current?: AssistantMemoryDocument } } | null
      return {
        ok: false,
        ...(typeof errObj?.code === 'string' ? { code: errObj.code } : {}),
        message: error instanceof Error ? error.message : String(error),
        ...(errObj?.details?.current === undefined ? {} : { current: errObj.details.current }),
      }
    }
  }

  async compact(): Promise<{ ok: true; compacted: boolean; estimatedTokens: number; coveredTurns: number } | { ok: false; message: string }> {
    try {
      const res = await this.host.call<{ compacted: boolean; estimatedTokens: number; coveredTurns: number }>('assistant/compact', {})
      if (!this.disposed) void this.refresh()
      return { ok: true, ...res }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!this.disposed) void this.refresh()
      return { ok: false, message }
    }
  }

  async applyShadowSummary(): Promise<{ ok: true; applied: boolean; estimatedTokens: number } | { ok: false; message: string }> {
    try {
      const res = await this.host.call<{ applied: boolean; estimatedTokens: number }>('assistant/apply-shadow-summary', {})
      if (!this.disposed) void this.refresh()
      return { ok: true, ...res }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }
}
