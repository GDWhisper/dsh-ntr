/**
 * In-memory ledger for user approval requests raised when the personal
 * assistant attempts to send a follow-up message to a session it did not
 * originally dispatch (and that the user has not permanently allowed).
 */
import { randomUUID } from 'node:crypto'
import {
  ASSISTANT_SEND_APPROVAL_TIMEOUT_MS,
  buildSendMessagePreview,
  type AssistantSendApprovalDecision,
  type AssistantSendApprovalView,
  type AssistantSendMode,
} from '../protocol/assistant-send.ts'

export type AssistantSendApprovalOutcome = AssistantSendApprovalDecision | 'timeout' | 'cancelled'

export interface RequestSendApprovalInput {
  sessionId: string
  sessionTitle: string
  workspaceTitle?: string
  source: 'acp' | 'native'
  mode: AssistantSendMode
  message: string
}

interface PendingEntry {
  view: AssistantSendApprovalView
  resolve: (outcome: AssistantSendApprovalOutcome) => void
  timer: ReturnType<typeof setTimeout>
  cleanupAbort?: () => void
  settled: boolean
}

export interface AssistantSendApprovalLedgerOptions {
  timeoutMs?: number
  now?: () => number
  onChanged?: () => void
}

export class AssistantSendApprovalLedger {
  private readonly pending = new Map<string, PendingEntry>()
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly onChanged?: () => void
  private disposed = false

  constructor(options: AssistantSendApprovalLedgerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? ASSISTANT_SEND_APPROVAL_TIMEOUT_MS
    this.now = options.now ?? (() => Date.now())
    this.onChanged = options.onChanged
  }

  get size(): number {
    return this.pending.size
  }

  list(): AssistantSendApprovalView[] {
    return [...this.pending.values()]
      .sort((a, b) => a.view.createdAt - b.view.createdAt)
      .map(entry => ({ ...entry.view }))
  }

  request(
    input: RequestSendApprovalInput,
    signal?: AbortSignal,
  ): Promise<AssistantSendApprovalOutcome> {
    if (this.disposed || signal?.aborted === true) {
      return Promise.resolve('cancelled')
    }
    const approvalId = `send-${randomUUID()}`
    const createdAt = this.now()
    const deadlineAt = createdAt + this.timeoutMs
    const { preview, truncated } = buildSendMessagePreview(input.message)
    const view: AssistantSendApprovalView = {
      approvalId,
      sessionId: input.sessionId,
      sessionTitle: input.sessionTitle,
      ...(input.workspaceTitle === undefined ? {} : { workspaceTitle: input.workspaceTitle }),
      source: input.source,
      mode: input.mode,
      messagePreview: preview,
      ...(truncated ? { truncated: true } : {}),
      createdAt,
      deadlineAt,
    }

    return new Promise<AssistantSendApprovalOutcome>(resolve => {
      const timer = setTimeout(() => {
        this.settle(approvalId, 'timeout')
      }, this.timeoutMs)
      timer.unref?.()

      const entry: PendingEntry = { view, resolve, timer, settled: false }
      if (signal !== undefined) {
        const onAbort = (): void => { this.settle(approvalId, 'cancelled') }
        signal.addEventListener('abort', onAbort, { once: true })
        entry.cleanupAbort = () => { signal.removeEventListener('abort', onAbort) }
      }
      this.pending.set(approvalId, entry)
      this.emitChanged()
    })
  }

  decide(
    approvalId: string,
    decision: AssistantSendApprovalDecision,
  ): { ok: true } | { ok: false; error: 'not_found'; message: string } {
    if (!this.pending.has(approvalId)) {
      return { ok: false, error: 'not_found', message: `Approval "${approvalId}" is no longer pending` }
    }
    this.settle(approvalId, decision)
    return { ok: true }
  }

  cancelAll(): void {
    for (const approvalId of [...this.pending.keys()]) {
      this.settle(approvalId, 'cancelled')
    }
  }

  dispose(): void {
    this.disposed = true
    this.cancelAll()
  }

  private settle(approvalId: string, outcome: AssistantSendApprovalOutcome): void {
    const entry = this.pending.get(approvalId)
    if (entry === undefined || entry.settled) return
    entry.settled = true
    this.pending.delete(approvalId)
    clearTimeout(entry.timer)
    entry.cleanupAbort?.()
    entry.resolve(outcome)
    this.emitChanged()
  }

  private emitChanged(): void {
    try {
      this.onChanged?.()
    } catch { /* observer errors must not corrupt approval resolution */ }
  }
}
