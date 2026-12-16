import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { EventHub } from '../src/impl.ts'
import { createAcpSseStreamController, registerAcpSseRoute } from '../src/sse-stream.ts'

/**
 * The SSE route must NOT live under the host's `/api` prefix route.
 *
 * That route runs the `connection/request` waterfall and settles only after
 * the response body ends, so a never-ending stream keeps one of its requests
 * "in flight" forever. The desktop build drains exactly those requests before
 * installing an update — and the window close that would end the stream is
 * scheduled AFTER that drain returns, so the two wait on each other until the
 * desktop's control call hits its 10s timeout ("desktop update: task
 * inspection timed out", host issue #51).
 *
 * This spec runs the real host webServer: an exact route is matched before the
 * `/api` prefix route, so the stream never enters that waterfall and no host
 * drain has anything of ours to wait for.
 */
describe('SSE route on the real host webServer', () => {
  it('streams from the exact route without entering the /api prefix route', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
      const server = ctx.get('webServer')
      expect(server).toBeDefined()

      // The host admits through its connection authentication service; this
      // spec mounts that decision directly instead of the whole service.
      ctx.on('webserver/authorize', () => ({
        kind: 'allow',
        peer: { signal: new AbortController().signal } as unknown as PeerScope,
      }))

      // The host's `/api` prefix route, standing in for the one the desktop's
      // update drain waits on.
      const prefixHits: string[] = []
      server!.register({
        kind: 'prefix',
        path: '/api',
        auth: 'anonymous',
        handler: (req, res) => {
          prefixHits.push(req.url ?? '')
          res.writeHead(200, { 'content-type': 'text/plain' })
          res.end('prefix route')
        },
      })

      const controller = createAcpSseStreamController({
        hub: new EventHub(),
        pendingPermissionViews: () => [],
        pendingElicitationViews: () => [],
        isHmrDeferred: () => false,
      })
      registerAcpSseRoute(ctx as never, controller)

      const response = await fetch(`${server!.getOrigin()}/api/acp/stream`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/event-stream')

      const reader = (response.body as ReadableStream<Uint8Array>).getReader()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toContain('"stream/open"')
      await reader.cancel()

      // The prefix route never saw the stream — the desktop's update drain has
      // nothing of ours to wait for.
      expect(prefixHits).toEqual([])
      controller.closeAll()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
