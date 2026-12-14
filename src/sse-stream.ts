/**
 * Host `/api/acp/stream` SSE carrier with explicit teardown tracking.
 *
 * Why active streams are tracked here: `ctx.connection.fetch.register()` only
 * deletes the route from future dispatch on plugin unload — it does not abort
 * already-open response streams. Leaving old streams open across a Cordis
 * reload keeps their `: keepalive` interval firing forever, so an unrefreshed
 * Desktop renderer stays green on "Event stream live" while listening to a
 * retired `EventHub`. Closing every active stream in the effect disposer forces
 * `EventSource` to reconnect to the new instance and replay pending asks.
 */

import { randomUUID } from './ids.ts'
import { elicitationReplayFrames, permissionReplayFrames, type EventHub, type PendingPermissionView } from './impl.ts'
import type { AcpEvent, PendingElicitationView } from './protocol.ts'

const KEEPALIVE_INTERVAL_MS = 25_000

export interface SseStreamHost {
  readonly hub: EventHub
  pendingPermissionViews(): PendingPermissionView[]
  pendingElicitationViews(): PendingElicitationView[]
  isHmrDeferred(): boolean
  /** Frames that must not reach the browser (temporary ACP advisor sessions, D17/R13). */
  suppress?(event: AcpEvent): boolean
  /** Session ids whose pending asks must be filtered out of reconnect replays too. */
  isSessionHidden?(sessionId: string): boolean
  keepaliveMs?: number
}

export interface AcpSseStreamController {
  readonly epoch: string
  readonly activeCount: () => number
  fetch(request: { signal?: AbortSignal }): Promise<Response>
  closeAll(): void
}

function formatSse(event: AcpEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`
}

export function createAcpSseStreamController(host: SseStreamHost): AcpSseStreamController {
  const epoch = randomUUID()
  const activeStreams = new Set<() => void>()
  const keepaliveMs = host.keepaliveMs ?? KEEPALIVE_INTERVAL_MS
  let disposed = false

  const fetch = async (request: { signal?: AbortSignal }): Promise<Response> => {
    if (disposed) {
      return new Response(null, { status: 503, statusText: 'Stream controller closed' })
    }
    let finishStream: () => void = () => {}
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder()
        let closed = false
        let unsubscribe: () => void = () => {}
        let keepalive: ReturnType<typeof setInterval> | undefined

        const finish = (): void => {
          if (closed) return
          closed = true
          activeStreams.delete(finish)
          if (keepalive !== undefined) clearInterval(keepalive)
          unsubscribe()
          request.signal?.removeEventListener('abort', finish)
          try {
            controller.close()
          } catch { /* already closed */ }
        }
        finishStream = finish

        if (request.signal?.aborted) {
          finish()
          return
        }

        const send = (event: AcpEvent): void => {
          if (closed) return
          try {
            if (host.suppress?.(event) === true) return
            controller.enqueue(encoder.encode(formatSse(event)))
          } catch {
            finish()
          }
        }

        unsubscribe = host.hub.subscribe(send)
        keepalive = setInterval(() => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'))
          } catch {
            finish()
          }
        }, keepaliveMs)
        keepalive.unref?.()

        activeStreams.add(finish)
        request.signal?.addEventListener('abort', finish, { once: true })

        let replayFrames: AcpEvent[]
        try {
          // Snapshot pending asks AFTER subscribing so in-flight creations are
          // delivered both live and in replay, then advertise this hub's epoch.
          // Hidden sessions' asks (temporary ACP advisor sessions) never appear.
          const visiblePermissions = host.pendingPermissionViews().filter(view => host.isSessionHidden?.(view.sessionId) !== true)
          const visibleElicitations = host.pendingElicitationViews().filter(view => host.isSessionHidden?.(view.sessionId) !== true)
          replayFrames = [
            ...permissionReplayFrames(visiblePermissions),
            ...elicitationReplayFrames(visibleElicitations),
            ...(host.isHmrDeferred() ? [] : [{ type: 'hmr/settled' } as const]),
            { type: 'stream/epoch', epoch } as const,
          ]
        } catch (error) {
          finish()
          throw error
        }

        // First frame must remain bare `{ type: 'stream/open' }`.
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'stream/open' })}\n\n`))
        } catch {
          finish()
          return
        }

        for (const frame of replayFrames) {
          if (closed) break
          try {
            controller.enqueue(encoder.encode(formatSse(frame)))
          } catch {
            finish()
            break
          }
        }
      },
      cancel() {
        finishStream()
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  }

  return {
    epoch,
    activeCount: () => activeStreams.size,
    fetch,
    closeAll: () => {
      disposed = true
      for (const close of [...activeStreams]) close()
    },
  }
}
