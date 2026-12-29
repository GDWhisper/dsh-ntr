/**
 * ACP v2 wire normalization (pure): draft-v2 initialize/session/update payloads
 * translated into the v1-shaped facts the rest of the plugin already consumes.
 *
 * WHY a normalization layer instead of teaching every consumer two protocols:
 * ACP v2 is a draft with a different handshake, session lifecycle, config
 * option value shape and update vocabulary, while the plugin's transcript,
 * catalog, turn and subagent machinery is a mature v1-shaped model. The v2
 * client facade (src/bridge/acp-v2-client.ts) owns the wire; everything here
 * is deterministic data in / data out, unit-testable without an SDK or a
 * process. Unknown update kinds pass through so the existing "unhandled ACP
 * update" destination still announces them instead of dropping them silently.
 *
 * No Node APIs, no runtime SDK imports (type-only imports are erased).
 */

import type { SessionView } from '../protocol.ts'
import { modesFromConfigOptions } from './catalog.ts'

type Rec = Record<string, unknown>

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function metaRecord(meta: unknown): Rec {
  return isRecord(meta) ? { ...meta } : {}
}

/**
 * Project the plugin's v1-shaped MCP server list onto the v2 wire. The one
 * mandatory difference: v2 discriminates stdio servers by `type: 'stdio'`
 * while v1 omits it; qoder-agent-acp's `McpServer.isStdio` silently ignores a
 * type-less entry, which would drop every host/agent stdio server. HTTP/SSE
 * entries already carry their type and pass through verbatim.
 */
export function toAcpV2McpServers(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return []
  const out: Array<Record<string, unknown>> = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const type = typeof entry.type === 'string' && entry.type !== '' ? entry.type : 'stdio'
    out.push(type === entry.type ? entry : { ...entry, type })
  }
  return out
}

/** Merge the plugin's parent-call + child-session markers into an update's `_meta`. */
export function withAcpV2ChildMarker(
  update: Rec,
  parentToolCallId: string,
  childSessionId: string,
): Rec {
  return {
    ...update,
    _meta: {
      ...metaRecord(update._meta),
      'dsh-ntr/parentToolCallId': parentToolCallId,
      'dsh-ntr/childSessionId': childSessionId,
    },
  }
}

/** Merge only the child-session marker (for child state/notice fact frames). */
export function withAcpV2ChildSessionMarker(update: Rec, childSessionId: string): Rec {
  return {
    ...update,
    _meta: {
      ...metaRecord(update._meta),
      'dsh-ntr/childSessionId': childSessionId,
    },
  }
}

/** Launch metadata extracted from a root `tool_call_update` naming a subagent launch. */
export interface AcpV2LaunchInfo {
  toolCallId: string
  name?: string
  type?: string
  description?: string
  prompt?: string
  title?: string
  background: boolean
}

/**
 * Read the Agent/Task launch call qoder-agent-acp uses for a native subagent
 * (`name` Agent/Task, or a structured input carrying `subagent_type` + prompt).
 * Any other root tool call returns `undefined`; the child announcement /
 * delegation later supplies the title even when the call carried no input.
 */
export function acpV2LaunchInfoOf(update: unknown): AcpV2LaunchInfo | undefined {
  if (!isRecord(update)) return undefined
  const toolCallId = nonEmptyString(update.toolCallId)
  if (toolCallId === undefined) return undefined
  const input = isRecord(update.rawInput) ? update.rawInput : undefined
  const name = nonEmptyString(update.name) ?? nonEmptyString(input?.name)
  const type = nonEmptyString(input?.subagent_type) ?? nonEmptyString(input?.subagentType)
  const description = nonEmptyString(input?.description)
  const prompt = nonEmptyString(input?.prompt)
  const title = nonEmptyString(update.title)
  const namedLaunch = name !== undefined && (name === 'Agent' || name === 'Task' || name.toLowerCase() === 'agent' || name.toLowerCase() === 'task')
  if (!namedLaunch && !(type !== undefined && prompt !== undefined)) return undefined
  return {
    toolCallId,
    ...(name === undefined ? {} : { name }),
    ...(type === undefined ? {} : { type }),
    ...(description === undefined ? {} : { description }),
    ...(prompt === undefined ? {} : { prompt }),
    ...(title === undefined ? {} : { title }),
    background: input?.run_in_background === true,
  }
}

/** Normalized shape of one ACP v2 `initialize` answer, projected onto v1 fields. */
export interface AcpV2InitializeSummary {
  protocolVersion: number
  agentInfo: { name: string; title?: string; version: string }
  agentCapabilities: Rec
  authMethods: Array<Rec>
}

/**
 * Project a v2 `initialize` answer onto the v1 `InitializeResponse` fields the
 * bridge reads. v1's `agentInfo`/`agentCapabilities` names become
 * `info`/`capabilities` on v2; mode is now a config option and session/list +
 * session/resume are baseline, so the synthesized v1 capabilities keep the
 * plugin's fork/list/delete/resume gates working.
 */
export function normalizeAcpV2Initialize(raw: unknown): AcpV2InitializeSummary {
  const body = isRecord(raw) ? raw : {}
  const info = isRecord(body.info) ? body.info : {}
  const caps = isRecord(body.capabilities) ? body.capabilities : {}
  const sessionCaps = isRecord(caps.session) ? caps.session : {}
  const promptCaps = isRecord(sessionCaps.prompt) ? sessionCaps.prompt : {}
  const mcpCaps = isRecord(sessionCaps.mcp) ? sessionCaps.mcp : {}
  const authCaps = caps.auth
  const name = nonEmptyString(info.name) ?? 'agent'
  const title = nonEmptyString(info.title)
  const version = typeof info.version === 'string' ? info.version : ''
  const agentCapabilities: Rec = {
    loadSession: true,
    promptCapabilities: {
      image: promptCaps.image !== undefined && promptCaps.image !== null,
      embeddedContext: promptCaps.embeddedContext !== undefined && promptCaps.embeddedContext !== null,
    },
    sessionCapabilities: {
      list: {},
      ...(sessionCaps.fork !== undefined && sessionCaps.fork !== null ? { fork: {} } : {}),
      ...(sessionCaps.delete !== undefined && sessionCaps.delete !== null ? { delete: {} } : {}),
    },
    mcpCapabilities: {
      http: mcpCaps.http !== undefined && mcpCaps.http !== null,
      sse: false,
    },
    ...(isRecord(authCaps) && isRecord(authCaps.logout) ? { auth: { logout: {} } } : {}),
    ...(isRecord(caps.quota) ? { quota: {} } : {}),
  }
  const rawMethods = Array.isArray(body.authMethods) ? body.authMethods : []
  const authMethods: Array<Rec> = []
  for (const rawMethod of rawMethods) {
    if (!isRecord(rawMethod)) continue
    const id = nonEmptyString(rawMethod.id) ?? nonEmptyString(rawMethod.methodId)
    if (id === undefined) continue
    authMethods.push({
      ...rawMethod,
      id,
      ...(rawMethod.type === undefined ? { type: 'agent' } : {}),
    })
  }
  return {
    protocolVersion: finiteNumber(body.protocolVersion) ?? 0,
    agentInfo: { name, ...(title === undefined ? {} : { title }), version },
    agentCapabilities,
    authMethods,
  }
}

/** Normalized session/new | session/fork | session/resume answer. */
export interface AcpV2SessionResult {
  sessionId?: string
  configOptions?: unknown
  modes?: NonNullable<SessionView['modes']>
}

/** Project a v2 session answer, deriving `modes` from its `mode` config option. */
export function normalizeAcpV2SessionResult(raw: unknown): AcpV2SessionResult {
  const body = isRecord(raw) ? raw : {}
  const sessionId = nonEmptyString(body.sessionId)
  const configOptions = body.configOptions
  const modes = modesFromConfigOptions(configOptions)
  return {
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(configOptions === undefined ? {} : { configOptions }),
    ...(modes === undefined ? {} : { modes }),
  }
}

/** One normalized v2 `session/update` frame. */
export type AcpV2NormalizedUpdate =
  | { readonly kind: 'update'; readonly update: Rec }
  | {
      readonly kind: 'state'
      readonly state: string
      readonly stopReason?: string
      readonly usage?: unknown
      readonly error?: unknown
      readonly background?: unknown
    }
  | {
      readonly kind: 'subagent'
      readonly childSessionId: string
      readonly title?: string
      readonly description?: string
      readonly state?: unknown
      readonly capabilities?: unknown
    }
  | {
      readonly kind: 'sessionMessage'
      readonly messageId?: string
      readonly senderSessionId?: string
      readonly recipientSessionId?: string
      readonly senderMessageId?: string
      readonly recipientMessageId?: string
      readonly content?: unknown
    }
  | { readonly kind: 'notice'; readonly severity?: string; readonly title?: string; readonly description?: string }
  | { readonly kind: 'drop'; readonly why: string }

/** Extract readable text from a v2 content block / upsert content array. */
export function acpV2ContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(block => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('')
  }
  if (isRecord(content) && content.type === 'text' && typeof content.text === 'string') return content.text
  return ''
}

/** Text of a v2 tool-call result payload (string, content-block array, or nested tool_result content). */
function acpV2ToolResultText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw.map(item => acpV2ToolResultText(item)).filter(part => part !== '').join('\n')
  }
  if (isRecord(raw)) {
    if (typeof raw.text === 'string') return raw.text
    if (raw.content !== undefined) return acpV2ToolResultText(raw.content)
  }
  return ''
}

/** Decode a v2 terminal's base64 output snapshot/chunk as UTF-8 text (empty on bad input). */
function decodeTerminalOutput(data: unknown): string {
  if (typeof data !== 'string' || data === '') return ''
  try {
    const binary = atob(data)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return ''
  }
}

/**
 * Project an agent-owned terminal snapshot/chunk onto the tool call that owns
 * it (qoder-agent-acp's terminalId is the Bash toolCallId): the tool-output
 * registry then sees live output and the transcript keeps the frame. Terminal
 * exit metadata rides along in \`_meta\` (ignored by the v1 tool-card folder).
 */
function normalizeAcpV2Terminal(update: Rec, mappedToolCallId?: string): Rec | undefined {
  const terminalId = nonEmptyString(update.terminalId)
  const toolCallId = mappedToolCallId ?? terminalId
  const output = isRecord(update.output) ? decodeTerminalOutput(update.output.data) : ''
  const chunk = decodeTerminalOutput(update.data)
  const text = output !== '' ? output : chunk
  const command = nonEmptyString(update.command)
  if (toolCallId === undefined) return undefined
  const exitMeta = isRecord(update.exitStatus) ? { _meta: { 'dsh-ntr/terminal-exit': update.exitStatus } } : {}
  if (text === '' && command === undefined) {
    return { sessionUpdate: 'tool_call_update', toolCallId, ...exitMeta }
  }
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    ...(command === undefined ? {} : { rawInput: { command } }),
    ...(text === '' ? {} : {
      content: [{ type: 'content', content: { type: 'text', text } }],
      rawOutput: text,
    }),
    ...exitMeta,
  }
}

/**
 * v2 `tool_call_update` frames use `content: [{ type: 'terminal', ... }]` for
 * shell calls; the plugin's tool-output registry reads `content` through the
 * v1 text/diff folder and would only show the terminal reference. Project the
 * final `rawOutput` text into a normal content block when the frame carries
 * one, so Bash results remain readable in the tool card. Everything else
 * (title/rawInput/status/rawOutput) passes through verbatim.
 */
function normalizeAcpV2ToolUpdate(update: Rec): Rec {
  const content = update.content
  if (!Array.isArray(content) || !content.some(item => isRecord(item) && item.type === 'terminal')) return update
  const text = acpV2ToolResultText(update.rawOutput)
  if (text === '') return update
  return {
    ...update,
    content: content.map(item => (isRecord(item) && item.type === 'terminal'
      ? { type: 'content', content: { type: 'text', text } }
      : item)),
  }
}

/** Project one v2 plan update (`plan: { type: 'items', entries }`) onto v1 `plan`. */
function normalizeAcpV2Plan(update: Rec): Rec | undefined {
  const plan = isRecord(update.plan) ? update.plan : undefined
  const entries = Array.isArray(plan?.entries) ? plan.entries : Array.isArray(update.entries) ? update.entries : undefined
  if (entries === undefined) return undefined
  return { sessionUpdate: 'plan', entries }
}

/**
 * Classify + normalize one v2 `session/update`. `state_update`, subagent
 * control frames, notices and drops are returned as tagged kinds; everything
 * that has a v1 equivalent comes back as `{ kind: 'update' }`.
 */
export function normalizeAcpV2Update(
  raw: unknown,
  terminalToolId?: (terminalId: string) => string | undefined,
): AcpV2NormalizedUpdate {
  if (!isRecord(raw)) return { kind: 'drop', why: 'not-an-object' }
  const kind = nonEmptyString(raw.sessionUpdate)
  if (kind === undefined) return { kind: 'update', update: raw }
  switch (kind) {
    case 'state_update': {
      const state = typeof raw.state === 'string' ? raw.state : 'unknown'
      const stopReason = nonEmptyString(raw.stopReason)
      return {
        kind: 'state',
        state,
        ...(stopReason === undefined ? {} : { stopReason }),
        ...(raw.usage === undefined ? {} : { usage: raw.usage }),
        ...(raw.error === undefined ? {} : { error: raw.error }),
        ...(raw.background === undefined ? {} : { background: raw.background }),
      }
    }
    case 'subagent_update': {
      const childSessionId = nonEmptyString(raw.sessionId)
      if (childSessionId === undefined) return { kind: 'drop', why: 'subagent-without-session' }
      return {
        kind: 'subagent',
        childSessionId,
        ...(nonEmptyString(raw.title) === undefined ? {} : { title: nonEmptyString(raw.title) }),
        ...(typeof raw.description === 'string' && raw.description !== '' ? { description: raw.description } : {}),
        ...(raw.description === null ? { description: '' } : {}),
        ...(raw.state === undefined ? {} : { state: raw.state }),
        ...(raw.capabilities === undefined ? {} : { capabilities: raw.capabilities }),
      }
    }
    case 'session_message':
      return {
        kind: 'sessionMessage',
        ...(nonEmptyString(raw.messageId) === undefined ? {} : { messageId: nonEmptyString(raw.messageId) }),
        ...(nonEmptyString(raw.senderSessionId) === undefined ? {} : { senderSessionId: nonEmptyString(raw.senderSessionId) }),
        ...(nonEmptyString(raw.recipientSessionId) === undefined ? {} : { recipientSessionId: nonEmptyString(raw.recipientSessionId) }),
        ...(nonEmptyString(raw.senderMessageId) === undefined ? {} : { senderMessageId: nonEmptyString(raw.senderMessageId) }),
        ...(nonEmptyString(raw.recipientMessageId) === undefined ? {} : { recipientMessageId: nonEmptyString(raw.recipientMessageId) }),
        ...(raw.content === undefined ? {} : { content: raw.content }),
      }
    case 'notice':
      return {
        kind: 'notice',
        ...(nonEmptyString(raw.severity) === undefined ? {} : { severity: nonEmptyString(raw.severity) }),
        ...(nonEmptyString(raw.title) === undefined ? {} : { title: nonEmptyString(raw.title) }),
        ...(nonEmptyString(raw.description) === undefined ? {} : { description: nonEmptyString(raw.description) }),
      }
    case 'user_message':
      return { kind: 'drop', why: 'user-echo' }
    case 'user_message_chunk':
      // Replayed user turns feed the ACP transcript view; the live chat stream
      // drops user echoes via `USER_ECHO_UPDATES`, so nothing is duplicated.
      return { kind: 'update', update: raw }
    case 'replay_complete':
      return { kind: 'drop', why: 'replay-complete' }
    case 'prompt_suggestions_update':
      return { kind: 'drop', why: 'prompt-suggestions' }
    case 'terminal_update':
    case 'terminal_output_chunk': {
      const terminalId = nonEmptyString(raw.terminalId)
      const terminal = normalizeAcpV2Terminal(
        raw,
        terminalId === undefined ? undefined : terminalToolId?.(terminalId),
      )
      return terminal === undefined ? { kind: 'drop', why: 'terminal-without-id' } : { kind: 'update', update: terminal }
    }
    case 'tool_call_content_chunk': {
      const toolCallId = nonEmptyString(raw.toolCallId)
      if (toolCallId === undefined) return { kind: 'drop', why: 'tool-content-without-id' }
      return {
        kind: 'update',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          ...(raw.content === undefined ? {} : { content: [raw.content] }),
        },
      }
    }
    case 'plan_update': {
      const plan = normalizeAcpV2Plan(raw)
      return plan === undefined ? { kind: 'drop', why: 'plan-without-entries' } : { kind: 'update', update: plan }
    }
    case 'plan_removed':
      return { kind: 'update', update: { sessionUpdate: 'plan', entries: [] } }
    case 'agent_message':
    case 'agent_thought': {
      const messageId = nonEmptyString(raw.messageId)
      return {
        kind: 'update',
        update: {
          sessionUpdate: kind === 'agent_message' ? 'agent_message_chunk' : 'agent_thought_chunk',
          ...(messageId === undefined ? {} : { messageId }),
          content: { type: 'text', text: acpV2ContentText(raw.content) },
        },
      }
    }
    case 'tool_call_update':
      return { kind: 'update', update: normalizeAcpV2ToolUpdate(raw) }
    case 'agent_message_chunk':
    case 'agent_thought_chunk':
    case 'tool_call':
    case 'available_commands_update':
    case 'config_option_update':
    case 'session_info_update':
    case 'usage_update':
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return { kind: 'update', update: raw }
    default:
      // Unknown/future kinds keep their destination: the bridge's unhandled
      // update announcement (one line per distinct payload), never a silent drop.
      return { kind: 'update', update: raw }
  }
}

/** Normalized `session/request_permission` request. */
export interface AcpV2PermissionRequest {
  sessionId: string
  toolCall: Rec
  options: Array<Rec>
}

/**
 * Project a v2 permission request (`title` / `subject` / `options`) onto the v1
 * `toolCall` + `options` pair the plugin's PermissionHandler and dock render.
 * The v2 `subject` is either a command (Bash) or a tool-call snapshot; the
 * original subject fields ride along in `rawInput`, so the card names the real
 * operation without inventing one.
 */
export function normalizeAcpV2PermissionRequest(raw: unknown): AcpV2PermissionRequest | undefined {
  if (!isRecord(raw)) return undefined
  const sessionId = nonEmptyString(raw.sessionId)
  if (sessionId === undefined) return undefined
  const title = nonEmptyString(raw.title)
  const subject = isRecord(raw.subject) ? raw.subject : undefined
  const subjectCall = subject !== undefined && isRecord(subject.toolCall) ? subject.toolCall : undefined
  const toolCall: Rec = subjectCall !== undefined ? { ...subjectCall } : {}
  if (subject !== undefined && subject.type === 'command') {
    toolCall.name = toolCall.name ?? 'Bash'
    toolCall.kind = toolCall.kind ?? 'execute'
    toolCall.title = toolCall.title ?? title ?? 'Command'
    toolCall.rawInput = toolCall.rawInput ?? {
      command: subject.command,
      ...(subject.cwd === undefined ? {} : { cwd: subject.cwd }),
    }
  }
  if (nonEmptyString(toolCall.toolCallId) === undefined) {
    toolCall.toolCallId = nonEmptyString(subject?.toolCallId)
      ?? nonEmptyString(subjectCall?.toolCallId)
      ?? `acp-v2:${title ?? sessionId}`
  }
  if (nonEmptyString(toolCall.title) === undefined && title !== undefined) toolCall.title = title
  if (nonEmptyString(toolCall.kind) === undefined) toolCall.kind = 'other'
  if (toolCall.rawInput === undefined && subject !== undefined && subject.type !== 'command'
    && nonEmptyString(subject.type) !== undefined) {
    toolCall.rawInput = { subject }
  }
  const options: Array<Rec> = []
  for (const option of Array.isArray(raw.options) ? raw.options : []) {
    if (!isRecord(option)) continue
    options.push(option)
  }
  return { sessionId, toolCall, options }
}

/** Outcome the v2 facade derives from one root `state_update`. */
export interface AcpV2IdleResolution {
  stopReason: string
  usage?: unknown
  meta?: Record<string, unknown>
  failure?: { message: string; code?: number; data?: unknown }
}

/**
 * Turn a v2 idle `state_update` into the v1-style prompt outcome the bridge's
 * `runPrompt` settles with. Quota/auth failures are projected onto the
 * `refusal` + `codebuddy.ai/errorMessage` shape `agentRefusalDetail` /
 * `authRefusalDetailOf` already classify, so the existing quota banner and
 * login card fire for a Qoder v2 turn too. Every other failure becomes a
 * rejection (the caller shows the agent's own message).
 */
export function acpV2IdleOutcome(state: Rec): AcpV2IdleResolution {
  const stopReasonRaw = nonEmptyString(state.stopReason)
  const usage = state.usage === undefined ? undefined : state.usage
  const rawError = state.error
  const hasError = rawError !== undefined && rawError !== null && rawError !== ''
  const error = isRecord(rawError) ? rawError : undefined
  const message = nonEmptyString(error?.message) ?? nonEmptyString(rawError)
  const data = isRecord(error?.data) ? error.data : {}
  const errorCode = finiteNumber(error?.code)
  const status = finiteNumber(data.status) ?? finiteNumber(data.statusCode)
  const reason = nonEmptyString(data.reason) ?? ''
  const category = nonEmptyString(data.category) ?? ''
  // qoder-agent-acp's AUTH_REQUIRED_CODE is -32000; treat a bare -32000 as auth
  // only when the error carries no explicit non-auth reason/category.
  const auth = reason === 'auth_required' || category.includes('auth') || status === 401
    || (errorCode === -32000 && reason === '' && category === '')
  const quota = reason === 'rate_limited' || category === 'limit' || status === 429
  if (hasError && (auth || quota) && message !== undefined) {
    const payload = JSON.stringify({
      message,
      data: auth
        ? { category: 'auth', statusCode: 401, errorKind: 'auth' }
        : { category: 'quota', statusCode: 429, errorKind: 'quota' },
    })
    return {
      stopReason: 'refusal',
      ...(usage === undefined ? {} : { usage }),
      meta: { 'codebuddy.ai/errorMessage': payload },
    }
  }
  if (stopReasonRaw === 'error' || (hasError && stopReasonRaw !== 'cancelled' && stopReasonRaw !== 'refusal')) {
    return {
      stopReason: stopReasonRaw ?? 'error',
      ...(usage === undefined ? {} : { usage }),
      failure: {
        message: message ?? 'The agent reported the turn failed',
        ...(errorCode === undefined ? {} : { code: errorCode }),
        ...(error?.data === undefined ? {} : { data: error.data }),
      },
    }
  }
  if (stopReasonRaw === 'refusal' && message !== undefined) {
    return {
      stopReason: 'refusal',
      ...(usage === undefined ? {} : { usage }),
      meta: { 'codebuddy.ai/errorMessage': JSON.stringify({ message, data: {} }) },
    }
  }
  return {
    stopReason: stopReasonRaw ?? 'end_turn',
    ...(usage === undefined ? {} : { usage }),
  }
}

/** Which v1 operation produced a rejection when checking for an ACP v2-only agent. */
export type AcpProtocolPhase = 'initialize' | 'session-new' | 'session-load' | 'probe' | 'admin'

function errorCodeText(error: unknown, depth = 0, seen = new Set<unknown>()): { code?: number; text: string } {
  if (depth > 4 || error === null || error === undefined) return { text: '' }
  if (typeof error === 'string') return { text: error }
  if (typeof error !== 'object') return { text: String(error) }
  if (seen.has(error)) return { text: '' }
  seen.add(error)
  const rec = error as Rec
  const parts: string[] = []
  let code: number | undefined
  if (typeof rec.message === 'string') parts.push(rec.message)
  if (typeof rec.code === 'number') code = rec.code
  for (const key of ['data', 'error', 'cause'] as const) {
    if (rec[key] === undefined) continue
    const nested = errorCodeText(rec[key], depth + 1, seen)
    if (nested.text !== '') parts.push(nested.text)
    code ??= nested.code
  }
  return { code, text: parts.join(' ') }
}

/**
 * Whether a v1-side rejection says this agent serves ACP v2 only, so the
 * bridge may retry the same start/operation over the ACP v2 facade.
 *
 * Recognized evidence: an explicit v2/protocol-version message (the v2 SDK
 * protocol router rejects a v1 initialize with `unsupported ACP protocol
 * version 1; ... supports ACP protocol version 2`, and qoder-agent-acp's v1
 * compatibility shim rejects session methods with "ACP v2 only"), or JSON-RPC
 * Method Not Found on the actual negotiation methods (initialize, session/new,
 * session/load). Inner probe/admin calls only qualify on explicit v2 wording so
 * an ordinary v1 agent's unsupported set_config_option/session/list can never
 * trigger a destructive protocol switch.
 */
export function isAcpV2OnlyFailure(error: unknown, phase: AcpProtocolPhase): boolean {
  const { code, text } = errorCodeText(error)
  if (/\bACP[ -]?v2\b|protocol version 2|unsupported .*protocol version|v2[- ]only/i.test(text)) return true
  return code === -32601 && (phase === 'initialize' || phase === 'session-new' || phase === 'session-load')
}
