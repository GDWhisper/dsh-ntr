/**
 * Browser-side `/api/acp/stream` EventSource lifecycle with bounded backoff
 * recovery when an HTTP 404/fallback transitions `EventSource` into `CLOSED`.
 */

import type { AcpEvent, PendingElicitationView } from '../../protocol.ts'
import { pendingPermissionFrom, type PendingPermission } from './permission.ts'

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 10_000
const EVENT_SOURCE_CLOSED = 2

function closedReadyState(): number {
  return typeof EventSource === 'function' && typeof EventSource.CLOSED === 'number'
    ? EventSource.CLOSED
    : EVENT_SOURCE_CLOSED
}

export interface PendingListPayload {
  permissions?: Parameters<typeof pendingPermissionFrom>[0][]
  elicitations?: PendingElicitationView[]
  epoch?: string
}

/** Extract a safe pending-ask patch from `pending/list` when shapes match and no newer SSE event intervened. */
export function pendingPatchFromResync(
  result: PendingListPayload | null,
  unchangedSinceStart: boolean,
): { permissions: PendingPermission[]; elicitations: PendingElicitationView[] } | Record<string, never> {
  if (!unchangedSinceStart || result === null || !Array.isArray(result.permissions) || !Array.isArray(result.elicitations)) {
    return {}
  }
  return {
    permissions: result.permissions.map(pendingPermissionFrom),
    elicitations: result.elicitations,
  }
}

/** Whether a non-empty RPC epoch differs from the currently active SSE stream's epoch. */
export function hasStaleStreamEpoch(rpcEpoch: unknown, sseEpoch: string | undefined): boolean {
  return typeof rpcEpoch === 'string' && rpcEpoch !== '' && sseEpoch !== undefined && rpcEpoch !== sseEpoch
}

export interface StreamClientOptions {
  readonly url?: string
  readonly onOpen: () => void
  readonly onDown: () => void
  readonly onEvent: (event: AcpEvent) => void
  readonly createEventSource?: (url: string) => EventSource
}

export class AcpStreamClient {
  private source?: EventSource
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private attempt = 0
  private started = false
  private disposed = false

  constructor(private readonly opts: StreamClientOptions) {}

  start(): void {
    if (this.disposed || this.started) return
    this.started = true
    this.open()
  }

  /** Whether the stream was started, is not disposed, and currently has no live/connecting EventSource. */
  isClosed(): boolean {
    if (!this.started || this.disposed) return false
    if (this.source === undefined) return true
    return this.source.readyState === closedReadyState()
  }

  /** Force-close any current stream and open a fresh EventSource immediately. */
  reconnect(): void {
    if (this.disposed) return
    this.started = true
    this.clearReconnectTimer()
    this.closeCurrentSource()
    this.attempt = 0
    this.open()
  }

  dispose(): void {
    this.disposed = true
    this.clearReconnectTimer()
    this.closeCurrentSource()
  }

  private open(): void {
    if (this.disposed || this.source !== undefined) return
    const url = this.opts.url ?? '/api/acp/stream'
    const source = this.opts.createEventSource
      ? this.opts.createEventSource(url)
      : new EventSource(url)
    this.source = source

    source.onopen = () => {
      if (this.disposed || this.source !== source) return
      this.attempt = 0
      this.clearReconnectTimer()
      this.opts.onOpen()
    }
    source.onerror = () => {
      if (this.disposed || this.source !== source) return
      this.opts.onDown()
      if (source.readyState === closedReadyState()) {
        this.closeCurrentSource()
        this.scheduleReconnect()
      }
    }
    source.onmessage = raw => {
      if (this.disposed || this.source !== source) return
      let event: AcpEvent
      try {
        event = JSON.parse(String(raw.data)) as AcpEvent
      } catch {
        return
      }
      this.opts.onEvent(event)
    }
  }

  private closeCurrentSource(): void {
    if (this.source === undefined) return
    const current = this.source
    this.source = undefined
    current.onopen = null
    current.onerror = null
    current.onmessage = null
    try {
      current.close()
    } catch { /* already closed */ }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === undefined) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== undefined) return
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * (2 ** this.attempt))
    this.attempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.disposed) return
      this.open()
    }, delay)
    ;(this.reconnectTimer as unknown as { unref?: () => void }).unref?.()
  }
}
