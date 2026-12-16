/**
 * Host `/api/acp/stream` SSE carrier with explicit teardown tracking.
 *
 * Why active streams are tracked here: registering the route only deletes it
 * from future dispatch on plugin unload — it does not abort already-open
 * response streams. Leaving old streams open across a Cordis reload keeps
 * their `: keepalive` interval firing forever, so an unrefreshed Desktop
 * renderer stays green on "Event stream live" while listening to a retired
 * `EventHub`. Closing every active stream in the effect disposer forces
 * `EventSource` to reconnect to the new instance and replay pending asks.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { randomUUID } from './ids.ts'
import { elicitationReplayFrames, permissionReplayFrames, type EventHub, type PendingPermissionView } from './impl.ts'
import type { AcpEvent, PendingElicitationView } from './protocol.ts'

const KEEPALIVE_INTERVAL_MS = 25_000

/** The one path the browser's `EventSource` opens. */
export const SSE_ROUTE_PATH = '/api/acp/stream'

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

/** One-line reason for a failed route registration. */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : 'unknown error'
}

/**
 * Mount the SSE route on the host webServer's exact-route table.
 *
 * Why not `ctx.connection.fetch.register`: every fetch route lives under the
 * host's `/api` prefix route, whose handler runs the `connection/request`
 * waterfall and only settles once the response body ends. The desktop build
 * locks the host before installing an update by draining the requests that
 * waterfall has accepted — and the window close that would end this stream is
 * scheduled AFTER that drain returns, so the two wait on each other until the
 * desktop's control call hits its 10s timeout ("desktop update: task
 * inspection timed out"). An exact webServer route is matched before the
 * `/api` prefix route, so the stream never enters that waterfall and the
 * drain has nothing of ours to wait for.
 *
 * The fallback only covers a host whose route table refuses the registration
 * (a duplicate path). The stream then lands back on the `/api` prefix route,
 * where the desktop update drain waits for it again — said out loud in the log
 * rather than silently.
 */
export function registerAcpSseRoute(ctx: Context, controller: AcpSseStreamController): () => void {
  try {
    const unregister = ctx.webServer.register({
      kind: 'exact',
      path: SSE_ROUTE_PATH,
      auth: 'required',
      resource: (request: Request) => controller.fetch(request),
    })
    return () => {
      if (typeof unregister === 'function') unregister()
    }
  } catch (error) {
    try {
      ctx.logger?.warn(`dsh-ntr: ${SSE_ROUTE_PATH} exact route unavailable (${errorText(error)}); falling back to the /api prefix route — the desktop update drain waits for this stream again`)
    } catch { /* logging must never break the mount */ }
  }
  const unregister = ctx.connection.fetch.register({
    path: SSE_ROUTE_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => controller.fetch(request),
  })
  return () => {
    if (typeof unregister === 'function') unregister()
  }
}
