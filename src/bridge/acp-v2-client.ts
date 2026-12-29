/**
 * Raw ACP v2 client connection for ACP v2 agents (draft v2 wire; e.g. `qoder-acp` / `qoder-cn-acp`).
 *
 * WHY raw JSON-RPC over the SDK's v1 connection helper: ACP v2 is an
 * experimental draft whose schema moved faster than the stable SDK entry the
 * rest of the bridge is built on (subagent_update / session_message / new
 * config value shapes are absent there). The transport framing is the same
 * newline-delimited JSON the SDK's `ndJsonStream` already produces, so this
 * module speaks v2 directly and exposes the SAME v1-shaped
 * `ClientConnection` surface the bridge calls. Existing bridge/session/turn
 * logic stays untouched; normalization lives in src/impl/acp-v2.ts.
 *
 * Prompt lifecycle difference: v2 `session/prompt` only acknowledges receipt —
 * the turn ends on a `state_update: idle` notification. The pending prompt
 * promise is therefore held until that idle state and resolved with a
 * v1-shaped { stopReason, usage?, _meta? } outcome, so the existing turn
 * settlement, watchdog and cancel-fallback paths keep working unchanged.
 */
import type {
  ClientConnection, InitializeResponse, PermissionOption, RequestPermissionResponse, SessionUpdate,
} from '@agentclientprotocol/sdk'
import type { ndJsonStream } from '@agentclientprotocol/sdk'
import {
  AcpError,
  acpV2ContentText,
  acpV2IdleOutcome,
  normalizeAcpV2Initialize,
  normalizeAcpV2PermissionRequest,
  normalizeAcpV2SessionResult,
  normalizeAcpV2Update,
  toAcpV2McpServers,
  withAcpV2ChildMarker,
  withAcpV2ChildSessionMarker,
  type AcpV2IdleResolution,
} from '../impl.ts'
import type { AcpClientHost } from './bridge-session-ops.ts'
import { handleBridgeElicitationRequest } from './elicitation-bridge.ts'

type AcpStream = ReturnType<typeof ndJsonStream>
type Rec = Record<string, unknown>
type PromptOutcome = { stopReason: string; usage?: unknown; _meta?: Record<string, unknown> }

interface PendingRpc {
  resolve(value: unknown): void
  reject(error: unknown): void
  method: string
}
interface PendingPrompt {
  done: boolean
  resolve(value: PromptOutcome): void
  reject(error: unknown): void
}
type ChildBuffered =
  | { kind: 'update'; update: Rec }
  | { kind: 'fact'; update: Rec }

class AcpV2ClientError extends Error {
  readonly code?: number
  readonly data?: unknown
  constructor(message: string, code?: number, data?: unknown) {
    super(message)
    this.name = 'AcpV2ClientError'
    this.code = code
    this.data = data
  }
}

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Child content/tool frames worth projecting into the parent transcript for the detail view. */
const CHILD_PROJECTED_KINDS: ReadonlySet<string> = new Set([
  'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update',
])

/**
 * Connect one ACP v2 agent over the already-created NDJSON message stream.
 * Exposed for the bridge's `buildAcpClient` factory; callers never build the
 * stream themselves.
 */
export function createAcpV2Connection(host: AcpClientHost, stream: AcpStream): ClientConnection {
  const reader = stream.readable.getReader() as unknown as {
    read(): Promise<{ done: boolean; value?: unknown }>
    cancel(reason?: unknown): Promise<void>
  }
  const writer = stream.writable.getWriter() as unknown as {
    write(chunk: Rec): Promise<void>
    close(): Promise<void>
  }
  let nextId = 1
  const pending = new Map<number, PendingRpc>()
  const rootSessions = new Set<string>()
  const childToRoot = new Map<string, string>()
  const childToLaunch = new Map<string, string>()
  const childStreamedText = new Map<string, string>()
  const childBuffers = new Map<string, ChildBuffered[]>()
  const terminalToTool = new Map<string, string>()
  const modeConfigIds = new Map<string, string>()
  const incomingAborts = new Map<unknown, AbortController>()
  const pendingPrompts = new Map<string, PendingPrompt>()
  let closed = false
  let resolveClosed!: () => void
  const closedPromise = new Promise<void>(resolve => { resolveClosed = resolve })
  let writeTail: Promise<void> = Promise.resolve()

  function send(message: Rec): Promise<void> {
    const next = writeTail.then(() => writer.write(message))
    writeTail = next.catch(() => { /* the caller observes its own write failure */ })
    return next
  }

  function failAll(error: unknown): void {
    for (const p of pending.values()) p.reject(error)
    pending.clear()
    for (const p of pendingPrompts.values()) {
      if (p.done) continue
      p.done = true
      p.reject(error)
    }
    pendingPrompts.clear()
  }

  function closeNow(error?: unknown): void {
    if (closed) return
    closed = true
    const closeError = error ?? new AcpError('agent_unreachable', 'acp: v2 connection closed')
    for (const controller of incomingAborts.values()) controller.abort(closeError)
    incomingAborts.clear()
    failAll(closeError)
    void reader.cancel().catch(() => {})
    void writer.close().catch(() => {})
    resolveClosed()
  }

  function request(method: string, params: unknown): Promise<unknown> {
    if (closed) return Promise.reject(new AcpError('agent_unreachable', 'acp: v2 connection is closed'))
    const id = nextId++
    const promise = new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject, method })
    })
    void send({ jsonrpc: '2.0', id, method, params }).catch(error => {
      const entry = pending.get(id)
      if (entry !== undefined) {
        pending.delete(id)
        entry.reject(error)
      }
    })
    return promise
  }

  function notify(method: string, params: unknown): Promise<void> {
    if (closed) return Promise.resolve()
    return send({ jsonrpc: '2.0', method, params })
  }

  function respond(id: unknown, result: unknown): Promise<void> {
    if (closed) return Promise.resolve()
    return send({ jsonrpc: '2.0', id, result: result ?? {} })
  }

  function respondError(id: unknown, code: number, message: string): Promise<void> {
    if (closed) return Promise.resolve()
    return send({ jsonrpc: '2.0', id, error: { code, message } })
  }

  function broadcastNotice(severity: string | undefined, title: string | undefined, description: string | undefined): void {
    const text = [title, description].filter((part): part is string => part !== undefined && part !== '').join(' — ')
    if (text === '') return
    host.hub.broadcast({
      type: 'agent/notice',
      agentId: host.def.id,
      level: severity === 'error' ? 'error' : 'info',
      text: `acp: ${text}`,
    })
  }

  function forgetRoot(rootId: string): void {
    rootSessions.delete(rootId)
    modeConfigIds.delete(rootId)
    forgetTerminals(rootId)
    for (const [child, root] of childToRoot) {
      if (root !== rootId) continue
      forgetTerminals(child)
      childToRoot.delete(child)
      childToLaunch.delete(child)
      childBuffers.delete(child)
      childStreamedText.delete(child)
    }
    const prompt = pendingPrompts.get(rootId)
    if (prompt !== undefined && !prompt.done) {
      prompt.done = true
      pendingPrompts.delete(rootId)
      prompt.reject(new AcpError('session_closed', 'acp: session was closed'))
    }
  }

  /** Remember which config id carries the `mode` axis for this root session. */
  function terminalKey(sessionId: string, terminalId: string): string {
    return `${sessionId}\0${terminalId}`
  }

  /** Learn terminal → owning tool call from `tool_call(_update).content` terminal refs. */
  function rememberToolTerminals(sessionId: string, update: Rec): void {
    const callId = nonEmptyString(update.toolCallId)
    if (callId === undefined || update.content === undefined) return
    const items = Array.isArray(update.content) ? update.content : [update.content]
    for (const item of items) {
      if (!isRecord(item) || item.type !== 'terminal') continue
      const terminalId = nonEmptyString(item.terminalId)
      if (terminalId !== undefined) terminalToTool.set(terminalKey(sessionId, terminalId), callId)
    }
  }

  function forgetTerminals(sessionId: string): void {
    const prefix = `${sessionId}\0`
    for (const key of terminalToTool.keys()) {
      if (key.startsWith(prefix)) terminalToTool.delete(key)
    }
  }

  function rememberModeConfig(rootId: string, configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return
    for (const item of configOptions) {
      if (!isRecord(item) || item.category !== 'mode') continue
      const id = nonEmptyString(item.configId) ?? nonEmptyString(item.id)
      if (id !== undefined) { modeConfigIds.set(rootId, id); return }
    }
    modeConfigIds.delete(rootId)
  }

  function emitChildUpdate(rootId: string, childId: string, update: Rec): void {
    const launchId = childToLaunch.get(childId)
    if (launchId === undefined) {
      const list = childBuffers.get(childId) ?? []
      list.push({ kind: 'update', update })
      childBuffers.set(childId, list)
      return
    }
    host.onSessionUpdate({
      sessionId: rootId,
      update: withAcpV2ChildMarker(update, launchId, childId) as unknown as SessionUpdate,
    })
  }

  function emitChildFact(rootId: string, childId: string, update: Rec): void {
    const marked = withAcpV2ChildSessionMarker(update, childId)
    if (childToLaunch.has(childId)) {
      host.onAcpV2Fact?.(rootId, marked)
      return
    }
    const list = childBuffers.get(childId) ?? []
    list.push({ kind: 'fact', update: marked })
    childBuffers.set(childId, list)
  }

  function flushChildBuffer(rootId: string, childId: string): void {
    const list = childBuffers.get(childId)
    if (list === undefined) return
    childBuffers.delete(childId)
    for (const item of list) {
      if (item.kind === 'update') emitChildUpdate(rootId, childId, item.update)
      else host.onAcpV2Fact?.(rootId, item.update)
    }
  }

  function settlePrompt(rootId: string, pending: PendingPrompt, outcome: AcpV2IdleResolution): void {
    if (pending.done) return
    pending.done = true
    if (pendingPrompts.get(rootId) === pending) pendingPrompts.delete(rootId)
    if (outcome.failure !== undefined) {
      pending.reject(new AcpV2ClientError(outcome.failure.message, outcome.failure.code, outcome.failure.data))
      return
    }
    pending.resolve({
      stopReason: outcome.stopReason,
      ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      ...(outcome.meta === undefined ? {} : { _meta: outcome.meta }),
    })
  }

  function handleRootState(rootId: string, update: Rec): void {
    if (update.state !== 'idle') return
    const pending = pendingPrompts.get(rootId)
    if (pending === undefined || pending.done) return
    settlePrompt(rootId, pending, acpV2IdleOutcome(update))
  }

  function mapChildToRoot(rootId: string, childId: string): void {
    const previous = childToRoot.get(childId)
    if (previous !== undefined && previous !== rootId) {
      childToLaunch.delete(childId)
      childBuffers.delete(childId)
      childStreamedText.delete(childId)
    }
    childToRoot.set(childId, rootId)
  }

  function handleRootSessionMessage(rootId: string, update: Rec): void {
    const sender = nonEmptyString(update.senderSessionId)
    const recipient = nonEmptyString(update.recipientSessionId)
    const messageId = nonEmptyString(update.messageId)
    // Only the parent's copy of a DELEGATION (parent -> child) links the child
    // session to its launch tool call id. The mirrored reply (child -> parent)
    // is handled below only when the child emitted no streaming text of its own.
    if (sender === rootId && recipient !== undefined && recipient !== rootId) {
      mapChildToRoot(rootId, recipient)
      host.onAcpV2Fact?.(rootId, update)
      if (messageId !== undefined) {
        if (childToLaunch.get(recipient) !== messageId) {
          childStreamedText.delete(recipient)
          childToLaunch.set(recipient, messageId)
        }
        flushChildBuffer(rootId, recipient)
      }
      return
    }
    // The parent's copy of a child's reply is the only wire carrier of that
    // child's final text for some Qoder SDK runs (no child agent_message_chunk
    // is emitted), and the launch tool card already renders it for the parent.
    // Project it into the child's own detail stream (neutral marker keeps it
    // out of the parent chat). A child may stream an intermediate progress
    // chunk and still deliver its final report only through this mirror, so
    // skip only when the streamed text already ends with the reply.
    if (recipient === rootId && sender !== undefined && sender !== rootId) {
      const replyId = messageId ?? nonEmptyString(update.senderMessageId)
      const launchId = childToLaunch.get(sender)
        ?? (replyId !== undefined && replyId.endsWith(':reply') ? replyId.slice(0, -':reply'.length) : undefined)
      if (launchId === undefined || launchId === '') return
      const text = acpV2ContentText(update.content)
      if (text === '') return
      const streamed = childStreamedText.get(sender)?.trimEnd() ?? ''
      if (streamed !== '' && streamed.endsWith(text.trim())) return
      const chunkMessageId = replyId === undefined
        ? `${sender}:reply`
        : replyId.endsWith(':reply') ? replyId : `${replyId}:reply`
      host.onSessionUpdate({
        sessionId: rootId,
        update: withAcpV2ChildMarker({
          sessionUpdate: 'agent_message_chunk',
          messageId: chunkMessageId,
          content: { type: 'text', text },
        }, launchId, sender) as unknown as SessionUpdate,
      })
    }
  }

  function processSessionUpdate(params: unknown): void {
    if (!isRecord(params)) return
    const sessionId = nonEmptyString(params.sessionId)
    const rawUpdate = params.update
    if (sessionId === undefined || !isRecord(rawUpdate)) return
    rememberToolTerminals(sessionId, rawUpdate)
    const normalized = normalizeAcpV2Update(rawUpdate, terminalId => terminalToTool.get(terminalKey(sessionId, terminalId)))
    const rootId = childToRoot.get(sessionId)
    if (rootId !== undefined) {
      // Child-session traffic: never reaches the parent transcript as itself.
      if (normalized.kind === 'state') {
        emitChildFact(rootId, sessionId, rawUpdate)
      } else if (normalized.kind === 'notice') {
        // Child retry/status notices would otherwise appear on the parent's
        // notice log with no attribution; leave them in the child's own state.
      } else if (normalized.kind === 'update') {
        if (CHILD_PROJECTED_KINDS.has(String(normalized.update.sessionUpdate ?? ''))) {
          if (String(normalized.update.sessionUpdate) === 'agent_message_chunk') {
            const text = acpV2ContentText(normalized.update.content)
            if (text !== '') childStreamedText.set(sessionId, (childStreamedText.get(sessionId) ?? '') + text)
          }
          emitChildUpdate(rootId, sessionId, normalized.update)
        }
      }
      return
    }
    if (normalized.kind === 'state') {
      if (rootSessions.has(sessionId)) handleRootState(sessionId, rawUpdate)
      return
    }
    if (normalized.kind === 'drop') return
    if (normalized.kind === 'subagent') {
      if (!rootSessions.has(sessionId)) return
      mapChildToRoot(sessionId, normalized.childSessionId)
      host.onAcpV2Fact?.(sessionId, rawUpdate)
      return
    }
    if (normalized.kind === 'sessionMessage') {
      if (rootSessions.has(sessionId)) handleRootSessionMessage(sessionId, rawUpdate)
      return
    }
    if (normalized.kind === 'notice') {
      if (rootSessions.has(sessionId)) broadcastNotice(normalized.severity, normalized.title, normalized.description)
      return
    }
    // Root-session v1-shaped update.
    if (!rootSessions.has(sessionId)) return
    if (normalized.update.sessionUpdate === 'config_option_update') {
      rememberModeConfig(sessionId, normalized.update.configOptions)
    }
    host.onSessionUpdate({ sessionId, update: normalized.update as unknown as SessionUpdate })
  }

  async function handleAgentRequest(id: unknown, method: string, rawParams: unknown, signal: AbortSignal): Promise<void> {
    try {
      if (method === 'session/request_permission') {
        const normalized = normalizeAcpV2PermissionRequest(rawParams)
        if (normalized === undefined) {
          await respondError(id, -32602, 'Invalid permission request')
          return
        }
        const sessionId = childToRoot.get(normalized.sessionId) ?? normalized.sessionId
        const response = await host.onPermissionRequest(
          sessionId,
          normalized.toolCall,
          normalized.options as unknown as PermissionOption[],
          signal,
        ) as RequestPermissionResponse
        await respond(id, response)
        return
      }
      if (method === 'elicitation/create') {
        const p = isRecord(rawParams) ? rawParams : {}
        const sid = nonEmptyString(p.sessionId) ?? ''
        const sessionId = childToRoot.get(sid) ?? sid
        const response = await handleBridgeElicitationRequest({
          agentId: host.def.id,
          elicitationTimeoutMs: host.elicitationTimeoutMs(),
          hub: host.hub,
          elicitations: host.elicitations,
          ...(host.allowHiddenElicitations === true ? { allowHiddenElicitations: true } : {}),
          sessionByAcpId: acpId => host.acpIndex.get(acpId),
          touch: () => { host.touch() },
        }, { ...p, sessionId } as never, signal)
        await respond(id, response)
        return
      }
      await respondError(id, -32601, `Method not found: ${method}`)
    } catch (error) {
      await respondError(id, -32603, error instanceof Error ? error.message : String(error)).catch(() => {})
    }
  }

  async function handleNotification(method: string, params: unknown): Promise<void> {
    if (method === 'session/update') {
      processSessionUpdate(params)
      return
    }
    if (method === 'quota/status_update') {
      host.onAcpV2Quota?.(params)
      return
    }
    if (method === '$/cancel_request' && isRecord(params)) {
      const requestId = params.requestId
      if (requestId !== undefined && requestId !== null) {
        const controller = incomingAborts.get(requestId)
        if (controller !== undefined) {
          incomingAborts.delete(requestId)
          controller.abort(new AcpV2ClientError('acp: the agent cancelled this request', -32800))
        }
      }
    }
  }

  async function handleMessage(message: unknown): Promise<void> {
    if (Array.isArray(message)) {
      for (const item of message) await handleMessage(item)
      return
    }
    if (!isRecord(message)) return
    const method = message.method
    if (typeof method === 'string') {
      const id = message.id
      if (id !== undefined && id !== null) {
        const controller = new AbortController()
        incomingAborts.set(id, controller)
        void handleAgentRequest(id, method, message.params, controller.signal).finally(() => {
          if (incomingAborts.get(id) === controller) incomingAborts.delete(id)
        })
      } else await handleNotification(method, message.params)
      return
    }
    const id = message.id
    if (typeof id !== 'number') return
    const entry = pending.get(id)
    if (entry === undefined) return
    pending.delete(id)
    if (isRecord(message.error)) {
      const error = message.error
      const code = typeof error.code === 'number' ? error.code : undefined
      entry.reject(new AcpV2ClientError(
        typeof error.message === 'string' && error.message !== '' ? error.message : `${entry.method} failed`,
        code,
        error.data,
      ))
      return
    }
    entry.resolve(message.result)
  }

  async function initialize(params: Rec): Promise<InitializeResponse> {
    const clientInfo = isRecord(params.clientInfo) ? params.clientInfo : {}
    const info: Rec = {
      name: nonEmptyString(clientInfo.name) ?? 'dsh-ntr',
      version: typeof clientInfo.version === 'string' ? clientInfo.version : '',
      ...(nonEmptyString(clientInfo.title) === undefined ? {} : { title: clientInfo.title }),
    }
    const raw = await request('initialize', {
      protocolVersion: 2,
      info,
      // Advertise terminal auth so the adapter publishes its terminal login
      // method (the login panel runs that command in the user's own terminal),
      // and form elicitation for Qoder's AskUserQuestion bridge.
      capabilities: { auth: { terminal: {} }, elicitation: { form: {} } },
    })
    const summary = normalizeAcpV2Initialize(raw)
    if (summary.protocolVersion !== 2) {
      throw new AcpV2ClientError(`acp: agent "${host.def.id}" answered protocol version ${String(summary.protocolVersion)}, expected ACP v2`, -32603)
    }
    return summary as unknown as InitializeResponse
  }

  function prompt(rootId: string, params: Rec): Promise<PromptOutcome> {
    if (pendingPrompts.has(rootId)) {
      return Promise.reject(new AcpV2ClientError('acp: a prompt is already in flight on this session', -32603))
    }
    return new Promise<PromptOutcome>((resolve, reject) => {
      const pendingPrompt: PendingPrompt = {
        done: false,
        resolve,
        reject,
      }
      pendingPrompts.set(rootId, pendingPrompt)
      void request('session/prompt', { sessionId: rootId, prompt: params.prompt }).then(result => {
        if (pendingPrompt.done) return
        if (isRecord(result) && typeof result.stopReason === 'string') {
          // Defensive: a v1-shaped answer that also carries a stop reason ends
          // the turn here; qoder-agent-acp answers only { messageId } and relies
          // on the idle state_update handled in handleRootState.
          settlePrompt(rootId, pendingPrompt, acpV2IdleOutcome({
            stopReason: result.stopReason,
            usage: result.usage,
            error: result.error,
          }))
        }
      }, error => {
        if (pendingPrompt.done) return
        pendingPrompt.done = true
        if (pendingPrompts.get(rootId) === pendingPrompt) pendingPrompts.delete(rootId)
        reject(error)
      })
    })
  }

  async function agentRequest(method: string, params: unknown): Promise<unknown> {
    const p = isRecord(params) ? params : {}
    switch (method) {
      case 'initialize':
        return initialize(p)
      case 'session/new': {
        const raw = await request('session/new', {
          cwd: p.cwd,
          mcpServers: toAcpV2McpServers(p.mcpServers),
        })
        const normalized = normalizeAcpV2SessionResult(raw)
        if (normalized.sessionId !== undefined) {
          rootSessions.add(normalized.sessionId)
          rememberModeConfig(normalized.sessionId, normalized.configOptions)
        }
        return { ...(isRecord(raw) ? raw : {}), ...normalized }
      }
      case 'session/load': {
        const sessionId = nonEmptyString(p.sessionId)
        if (sessionId === undefined) throw new AcpV2ClientError('acp: session/load without a session id', -32602)
        // Replay notifications arrive BEFORE the resume response; register the
        // root first or they would be mistaken for an unknown session and
        // dropped (the v1 session/load contract has the same ordering).
        forgetRoot(sessionId)
        rootSessions.add(sessionId)
        let raw: unknown
        try {
          raw = await request('session/resume', {
            sessionId,
            cwd: p.cwd,
            mcpServers: toAcpV2McpServers(p.mcpServers),
            // The v1 load contract replays history before answering; v2 makes
            // that explicit and orders it before the answer.
            replayFrom: { type: 'start' },
          })
        } catch (error) {
          forgetRoot(sessionId)
          throw error
        }
        const normalized = normalizeAcpV2SessionResult(raw)
        rememberModeConfig(sessionId, normalized.configOptions)
        return { ...(isRecord(raw) ? raw : {}), ...normalized, sessionId }
      }
      case 'session/fork': {
        const raw = await request('session/fork', {
          sessionId: p.sessionId,
          cwd: p.cwd,
          mcpServers: toAcpV2McpServers(p.mcpServers),
        })
        const normalized = normalizeAcpV2SessionResult(raw)
        if (normalized.sessionId !== undefined) {
          rootSessions.add(normalized.sessionId)
          rememberModeConfig(normalized.sessionId, normalized.configOptions)
        }
        return { ...(isRecord(raw) ? raw : {}), ...normalized }
      }
      case 'session/list':
        return request('session/list', p)
      case 'session/delete': {
        const raw = await request('session/delete', { sessionId: p.sessionId })
        if (typeof p.sessionId === 'string') forgetRoot(p.sessionId)
        return raw ?? {}
      }
      case 'session/close': {
        try {
          return await request('session/close', { sessionId: p.sessionId }) ?? {}
        } finally {
          if (typeof p.sessionId === 'string') forgetRoot(p.sessionId)
        }
      }
      case 'session/set_config_option': {
        const value = p.value
        const isBoolean = typeof value === 'boolean' || p.type === 'boolean'
        const raw = await request('session/set_config_option', {
          sessionId: p.sessionId,
          configId: p.configId,
          ...(isBoolean
            ? { type: 'boolean', value: value === true || value === 'true' }
            : { type: 'id', value }),
        })
        const normalized = normalizeAcpV2SessionResult(raw)
        const sessionId = nonEmptyString(p.sessionId)
        if (sessionId !== undefined) rememberModeConfig(sessionId, normalized.configOptions)
        return {
          ...(isRecord(raw) ? raw : {}),
          ...(normalized.configOptions === undefined ? {} : { configOptions: normalized.configOptions }),
          ...(normalized.modes === undefined ? {} : { modes: normalized.modes }),
        }
      }
      case 'session/set_mode': {
        // ACP v2 removed session/set_mode: the permission-mode axis is the
        // 'mode' config option. NTR's bridge still calls setMode; translate it,
        // honoring the config id the session actually advertised.
        const sessionId = nonEmptyString(p.sessionId)
        const raw = await request('session/set_config_option', {
          sessionId: p.sessionId,
          configId: sessionId === undefined ? 'mode' : (modeConfigIds.get(sessionId) ?? 'mode'),
          type: 'id',
          value: p.modeId,
        })
        const normalized = normalizeAcpV2SessionResult(raw)
        if (sessionId !== undefined && normalized.configOptions !== undefined) {
          rememberModeConfig(sessionId, normalized.configOptions)
          // The response is authoritative even if the agent does not push a
          // config_option_update; feed it back through the normal update path.
          if (rootSessions.has(sessionId)) {
            host.onSessionUpdate({
              sessionId,
              update: { sessionUpdate: 'config_option_update', configOptions: normalized.configOptions } as never,
            })
          }
        }
        return {}
      }
      case 'session/prompt': {
        const sessionId = nonEmptyString(p.sessionId)
        if (sessionId === undefined) throw new AcpV2ClientError('acp: session/prompt without a session id', -32602)
        return prompt(sessionId, p)
      }
      case 'session/cancel':
        await notify('session/cancel', { sessionId: p.sessionId })
        return {}
      case 'authenticate': {
        return await request('auth/login', { methodId: p.methodId }) ?? {}
      }
      case 'logout':
        return await request('auth/logout', {}) ?? {}
      default:
        // Extension / future method: pass through with the v1 name (the shared
        // method table uses the same wire strings for the methods the bridge
        // calls that are not translated above).
        return request(method, p)
    }
  }

  function agentNotify(method: string, params: unknown): Promise<void> {
    return notify(method, params)
  }

  void (async () => {
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        await handleMessage(chunk.value)
      }
    } catch {
      // A broken pipe is a closed connection; failAll below tells the bridge.
    } finally {
      closeNow()
    }
  })()

  return {
    agent: {
      request: agentRequest,
      notify: agentNotify,
    },
    closed: closedPromise,
    close: (error?: unknown) => { closeNow(error) },
  } as unknown as ClientConnection
}

/** Builder matching the v1 `client()` shape so `AgentBridge.start` stays protocol-agnostic. */
export function buildAcpV2App(host: AcpClientHost): { connect(stream: AcpStream): ClientConnection } {
  return {
    connect: stream => createAcpV2Connection(host, stream),
  }
}
