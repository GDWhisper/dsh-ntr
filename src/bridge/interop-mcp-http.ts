import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export const INTEROP_SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const

const MAX_BODY_BYTES = 4 * 1024 * 1024
const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603

export interface InteropMcpToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

export interface InteropMcpHttpHandler {
  readonly serverInfo: { readonly name: string; readonly version: string }
  authenticateToken(rawToken: string): boolean
  listTools(rawToken: string, signal?: AbortSignal): Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[]
  callTool(
    rawToken: string,
    params: { name: string; arguments: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<InteropMcpToolResult>
}

class JsonRpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message)
  }
}

function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === 'string' && (INTEROP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested
  }
  return INTEROP_SUPPORTED_PROTOCOL_VERSIONS[0]
}

function isLoopbackAddress(addr: string | undefined): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function bearerTokenOf(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1]
}

function sendJson(res: ServerResponse, status: number, body: unknown, closeConnection = false): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload, 'utf8'),
    'Cache-Control': 'no-store',
    ...(closeConnection ? { Connection: 'close' } : {}),
  })
  res.end(payload)
}

function readJsonBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let done = false
    const onData = (chunk: Buffer): void => {
      if (done) return
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        done = true
        req.off('data', onData)
        req.off('end', onEnd)
        req.off('error', onError)
        req.pause()
        reject(new JsonRpcError(INVALID_REQUEST, 'Request body too large'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = (): void => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (err: Error): void => {
      if (done) return
      done = true
      reject(err)
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

function closeServerAsync(server: Server): Promise<void> {
  return new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}

/**
 * In-process loopback Streamable HTTP MCP server (`127.0.0.1:0`, one route per
 * mounted handler).
 *
 * Routes are registered by path (`/mcp` is the interop bridge's own route; the
 * `native-tools-mcp` row mounts `/mcp/<presetId>`), so several MCP servers can
 * share one listener without sharing credentials: authentication is asked of
 * the route's OWN handler. Stateless per request: `POST` executes JSON-RPC and
 * returns `200` JSON or `202 Accepted` (empty body) for notifications;
 * `GET`/`DELETE` return `405 Method Not Allowed` with `Allow: POST`; invalid or
 * non-loopback requests return `401`.
 */
export class InteropMcpHttpServer {
  private readonly routes = new Map<string, InteropMcpHttpHandler>()
  private server?: Server
  private listeningPort?: number
  private starting?: Promise<{ port: number; url: string }>
  private lifecycleEpoch = 0
  private readonly inflight = new Set<AbortController>()

  /**
   * `handler` (optional) is mounted at `/mcp` — the interop bridge's own
   * convention. A server that only mounts routes through {@link registerRoute}
   * passes nothing.
   */
  constructor(handler?: InteropMcpHttpHandler) {
    if (handler !== undefined) this.routes.set('/mcp', handler)
  }

  /** Mount one MCP handler at an absolute path (before or after start). */
  registerRoute(path: string, handler: InteropMcpHttpHandler): void {
    this.routes.set(path, handler)
  }

  get port(): number | undefined {
    return this.listeningPort
  }

  get url(): string | undefined {
    return this.listeningPort === undefined ? undefined : `http://127.0.0.1:${String(this.listeningPort)}/mcp`
  }

  async ensureStarted(): Promise<{ port: number; url: string }> {
    if (this.listeningPort !== undefined && this.server?.listening) {
      return { port: this.listeningPort, url: `http://127.0.0.1:${String(this.listeningPort)}/mcp` }
    }
    if (this.starting !== undefined) return this.starting
    const epoch = ++this.lifecycleEpoch
    const startPromise = (async () => {
      const server = createServer((req, res) => {
        void this.handleHttp(req, res)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', () => {
            server.off('error', reject)
            resolve()
          })
        })
      } catch (error) {
        await closeServerAsync(server).catch(() => {})
        throw error
      }
      if (this.lifecycleEpoch !== epoch) {
        await closeServerAsync(server).catch(() => {})
        throw new Error('interop-mcp: server stopped during startup')
      }
      const addr = server.address() as AddressInfo | null
      if (addr === null || typeof addr.port !== 'number') {
        await closeServerAsync(server).catch(() => {})
        throw new Error('interop-mcp: failed to resolve loopback listener port')
      }
      this.server = server
      this.listeningPort = addr.port
      return { port: addr.port, url: `http://127.0.0.1:${String(addr.port)}/mcp` }
    })().finally(() => {
      if (this.starting === startPromise) this.starting = undefined
    })
    this.starting = startPromise
    return startPromise
  }

  async stop(): Promise<void> {
    this.lifecycleEpoch += 1
    for (const controller of [...this.inflight]) controller.abort()
    this.inflight.clear()
    const inFlightStart = this.starting
    const server = this.server
    this.server = undefined
    this.listeningPort = undefined
    if (inFlightStart !== undefined) await inFlightStart.catch(() => {})
    if (server === undefined) return
    await closeServerAsync(server)
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 401, { error: 'unauthorized' })
      return
    }
    let path: string
    try {
      path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    } catch {
      sendJson(res, 400, { error: 'bad_request' })
      return
    }
    const routeHandler = this.routes.get(path)
    if (routeHandler === undefined) {
      sendJson(res, 404, { error: 'not_found' })
      return
    }
    const token = bearerTokenOf(req)
    if (token === undefined || !routeHandler.authenticateToken(token)) {
      sendJson(res, 401, { error: 'unauthorized' })
      return
    }
    const method = (req.method ?? '').toUpperCase()
    if (method === 'GET' || method === 'DELETE' || method !== 'POST') {
      res.writeHead(405, { Allow: 'POST', 'Cache-Control': 'no-store' })
      res.end()
      return
    }

    let rawBody: string
    try {
      rawBody = await readJsonBody(req)
    } catch (error) {
      const tooLarge = error instanceof JsonRpcError && error.message === 'Request body too large'
      sendJson(res, tooLarge ? 413 : 400, { error: error instanceof Error ? error.message : 'bad_request' }, tooLarge)
      return
    }

    let msg: unknown
    try {
      msg = JSON.parse(rawBody)
    } catch {
      sendJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Parse error' } })
      return
    }

    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
      sendJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Invalid Request' } })
      return
    }
    const record = msg as Record<string, unknown>
    const hasId = Object.hasOwn(record, 'id')
    if (typeof record.method !== 'string' || record.method === '') {
      if (hasId) {
        sendJson(res, 200, { jsonrpc: '2.0', id: record.id, error: { code: INVALID_REQUEST, message: 'Invalid Request' } })
      } else {
        res.writeHead(202, { 'Cache-Control': 'no-store' })
        res.end()
      }
      return
    }
    // Notifications (no `id`) yield 202 Accepted with an empty body per Streamable HTTP MCP.
    if (!hasId || record.method.startsWith('notifications/') && !hasId) {
      res.writeHead(202, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }

    const controller = new AbortController()
    this.inflight.add(controller)
    const onClose = (): void => {
      if (!res.writableFinished) controller.abort()
    }
    res.on('close', onClose)
    try {
      const result = await this.dispatchRpc(routeHandler, token, record.method, record.params, controller.signal)
      if (!res.writableEnded) sendJson(res, 200, { jsonrpc: '2.0', id: record.id, result })
    } catch (error) {
      if (!res.writableEnded) {
        const code = error instanceof JsonRpcError ? error.code : INTERNAL_ERROR
        const message = error instanceof Error ? error.message : String(error)
        sendJson(res, 200, { jsonrpc: '2.0', id: record.id, error: { code, message } })
      }
    } finally {
      res.off('close', onClose)
      this.inflight.delete(controller)
    }
  }

  private async dispatchRpc(
    handler: InteropMcpHttpHandler,
    token: string,
    method: string,
    params: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const requested = params !== null && typeof params === 'object' ? (params as Record<string, unknown>).protocolVersion : undefined
        return {
          protocolVersion: negotiateProtocolVersion(requested),
          capabilities: { tools: {} },
          serverInfo: handler.serverInfo,
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: await handler.listTools(token, signal) }
      case 'tools/call': {
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
          throw new JsonRpcError(INVALID_PARAMS, 'tools/call expects an object params')
        }
        const record = params as Record<string, unknown>
        if (typeof record.name !== 'string' || record.name === '') {
          throw new JsonRpcError(INVALID_PARAMS, 'tools/call requires a string "name"')
        }
        if (record.arguments !== undefined && (record.arguments === null || typeof record.arguments !== 'object' || Array.isArray(record.arguments))) {
          throw new JsonRpcError(INVALID_PARAMS, 'tools/call "arguments" must be an object')
        }
        return await handler.callTool(
          token,
          { name: record.name, arguments: (record.arguments as Record<string, unknown> | undefined) ?? {} },
          signal,
        )
      }
      default:
        throw new JsonRpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
  }
}
