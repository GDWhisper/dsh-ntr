/**
 * Queue and automatic turn delivery for background task notices. Notices are
 * shown as quiet UI cards immediately and delivered to the assistant model as
 * one automated turn when idle, or folded into the next user prompt.
 */
import { formatAssistantTaskNoticeBatch } from './assistant-task-notice.ts'

export interface AssistantTaskNoticeQueueDeps {
  /** Native channel owns its own delivery queue inside the native port. */
  isNative: () => boolean
  isBusy: () => boolean
  deliver: (text: string) => Promise<{ ok: boolean }>
}

export class AssistantTaskNoticeQueue {
  private pending: string[] = []
  private inFlight = false
  private inFlightCount = 0
  private scheduled = false
  private generation = 0

  constructor(private readonly deps: AssistantTaskNoticeQueueDeps) {}

  enqueue(text: string): void {
    this.pending.push(text)
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.flush()
    })
  }

  /** Drain notices consumed by a user prompt; reinsert them if that prompt never reaches the model. */
  take(): string[] | undefined {
    return this.pending.length === 0 ? undefined : this.pending.splice(0)
  }

  restoreFront(texts: readonly string[] | undefined): void {
    if (texts !== undefined && texts.length > 0) this.pending.unshift(...texts)
  }

  clear(): void {
    this.generation++
    this.pending.length = 0
    this.inFlightCount = 0
  }

  pendingCount(): number {
    return this.pending.length + this.inFlightCount
  }

  flush(): void {
    if (this.inFlight || this.deps.isNative() || this.deps.isBusy()) return
    if (this.pending.length === 0) return
    const batch = this.pending.splice(0)
    const generation = this.generation
    this.inFlight = true
    this.inFlightCount = batch.length
    void this.deps.deliver(formatAssistantTaskNoticeBatch(batch)).then(res => {
      this.inFlight = false
      this.inFlightCount = 0
      if (!res.ok && generation === this.generation) this.pending.unshift(...batch)
    })
  }
}
