/**
 * Host wiring assembly for `dsh-acp-subagents`: connects `InteropMcpAccessGate`,
 * `InteropMcpService`, `SettlementDeferral`, and `InteropMcpHttpServer` to
 * Cordis host events (`subagent/start`, `subagent/end`, `agent/inbox/inserted`).
 */
import type { AcpAdvisorSessionState, AcpDelegateSettings, AgentView, DelegateGuidance } from '../protocol.ts'
import { ADVISOR_TOOL_MCP_DESCRIPTION, ADVISOR_TOOL_NAME } from '../impl.ts'
import { CONTINUABLE_GUIDANCE_PREFIX } from './delegate-service.ts'
import {
  createInteropAccessGate,
  type InteropCallerAgentLike,
  type InteropDescendantEntry,
} from './interop-mcp-access.ts'
import { InteropMcpHttpServer } from './interop-mcp-http.ts'
import {
  InteropMcpService,
  type InteropActivationLike,
  type InteropMcpServiceHost,
} from './interop-mcp-service.ts'
import type { InteropTokenStore } from './interop-mcp-tokens.ts'
import { DSH_ACP_SUBAGENTS_MCP_NAME } from './mcp.ts'
import { SettlementDeferral } from './settlement-deferral.ts'

/**
 * Whether `tools/list` on `dsh-acp-subagents` should expose the on-demand
 * `advisor` tool for a conversation: requires a root NTR session in `tool`
 * mode with the global switch on, effective channel configured, and the
 * conversation's own switch enabled so its "on in this session" description
 * never contradicts runtime gating.
 */
export function isAdvisorMcpToolVisible(
  state: Pick<AcpAdvisorSessionState, 'ntr' | 'mode' | 'masterEnabled' | 'configured' | 'enabled'> & { visible?: boolean } | undefined,
): boolean {
  return state?.ntr === true
    && state.mode === 'tool'
    && state.masterEnabled === true
    && state.visible !== false
    && state.configured
    && state.enabled === true
}

/** JSON Schemas for the built-in `dsh-acp-subagents` tools. */
export function buildInteropToolSchemas(
  agentDesc: string,
  opts?: {
    readonly agentRequired?: boolean
    readonly includeDelegate?: boolean
    readonly includeControl?: boolean
    readonly includeAdvisor?: boolean
    readonly guidance?: DelegateGuidance
  },
): readonly Record<string, unknown>[] {
  // The MCP surface is caller-facing exactly like `acp_delegate`: enhanced and
  // force prepend the same MUST sentence so a non-DSH caller (OpenCode and
  // friends) is steered too. `force` cannot mask another agent's native tools —
  // on this surface it is `enhanced` by construction, never a silent no-op.
  const delegateDescription = 'Delegate a self-contained task to a continuable ACP subagent worker (depth=1; worker has no parent history). Supports async return (default) or short blocking wait (`wait=true`).'
  const steering = opts?.guidance === 'enhanced' || opts?.guidance === 'force'
  const delegateSchema: Record<string, unknown> = {
    name: 'delegate_task',
    description: steering ? `${CONTINUABLE_GUIDANCE_PREFIX} ${delegateDescription}` : delegateDescription,
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Self-contained task instructions for the subagent worker.' },
        agent: { type: 'string', description: agentDesc },
        cwd: { type: 'string', description: 'Optional working directory inside the allowed workspace fence.' },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', description: 'Optional reasoning effort override.' },
        mode: { type: 'string', description: 'Optional agent mode override.' },
        wait: { type: 'boolean', description: 'If true, wait up to waitTimeoutMs for the worker to settle and return its result directly.' },
        waitTimeoutMs: { type: 'number', description: 'Wait timeout in ms when wait=true (default 45000, range 1000..120000).' },
      },
      required: opts?.agentRequired ? ['task', 'agent'] : ['task'],
    },
  }
  const controlSchemas: Record<string, unknown>[] = [
    {
      name: 'wait_task',
      description: 'Wait for a previously delegated ACP subagent worker to finish its active turn and return its result directly.',
      inputSchema: {
        type: 'object',
        properties: {
          agent: { type: 'string', description: 'Subagent name or child session id returned by delegate_task or list_agents.' },
          timeoutMs: { type: 'number', description: 'Wait timeout in ms (default 45000, range 1000..120000).' },
        },
        required: ['agent'],
      },
    },
    {
      name: 'send_message',
      description: 'Send a follow-up message or instruction to an existing continuable ACP subagent worker.',
      inputSchema: {
        type: 'object',
        properties: {
          agent: { type: 'string', description: 'Subagent name or child session id.' },
          message: { type: 'string', description: 'Follow-up message text.' },
        },
        required: ['agent', 'message'],
      },
    },
    {
      name: 'list_agents',
      description: 'List continuable ACP subagent workers belonging to this chat session and their live status.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'interrupt_agent',
      description: 'Interrupt a running ACP subagent worker turn without destroying its session (can still receive send_message later).',
      inputSchema: {
        type: 'object',
        properties: { agent: { type: 'string', description: 'Subagent name or child session id.' } },
        required: ['agent'],
      },
    },
  ]
  const tools: Record<string, unknown>[] = []
  if (opts?.includeDelegate !== false) tools.push(delegateSchema)
  if (opts?.includeControl !== false) tools.push(...controlSchemas)
  if (opts?.includeAdvisor === true) {
    tools.push({
      name: ADVISOR_TOOL_NAME,
      description: ADVISOR_TOOL_MCP_DESCRIPTION,
      inputSchema: { type: 'object', properties: {} },
    })
  }
  return tools
}

export interface InteropRuntimeDeps {
  readonly tokens: InteropTokenStore
  readonly serverVersion: string
  readonly continuableAvailable: () => boolean
  readonly defOf: (agentId: string) => ReturnType<Parameters<typeof createInteropAccessGate>[0]['defOf']>
  readonly agentViews: () => readonly AgentView[]
  readonly delegateSettings: () => Pick<AcpDelegateSettings, 'agentDefaults' | 'defaultAgent' | 'globalDefaultAgent' | 'guidance'> | undefined
  readonly resolveDelegate: InteropMcpServiceHost['resolveDelegate']
  readonly validateLocalCwd: InteropMcpServiceHost['validateLocalCwd']
  readonly childTurnBusy: (dshSessionId: string, agentId: string) => boolean
  readonly canReplaceLocalChildTurn: (dshSessionId: string, agentId: string) => boolean
  readonly isTurnActive: (dshSessionId: string) => boolean
  /** Live on-demand advisor flag (checked on every HTTP request). */
  readonly advisorToolActive?: (dshSessionId: string) => boolean
  /** Live per-session advisor availability for tools/list. */
  readonly advisorAvailable?: (dshSessionId: string) => Promise<boolean>
  /** On-demand advisor consultation for the `advisor` MCP tool. */
  readonly advisorConsult?: (callerAgent: InteropCallerAgentLike, signal: AbortSignal) => Promise<string>
  /** Whether delegate tools are live for the token's agent (absent = always-on legacy tests). */
  readonly delegateAvailable?: (callerAgentId: string | undefined) => boolean
  readonly setInteropMcpUrl: (ensurer: (() => Promise<string | undefined>) | undefined) => void
  readonly getCtxService: (name: string) => unknown
  readonly onEvent: (event: string, listener: (payload: unknown) => unknown) => unknown
  readonly probeSubagents: () => {
    rootOf?(caller: unknown): unknown
    resolveName?(caller: unknown, targetName: string, signal?: AbortSignal): Promise<string>
    listDescendants?(rootSessionId: string, signal?: AbortSignal): Promise<readonly InteropDescendantEntry[]>
    startActivation?(spec: unknown): Promise<InteropActivationLike>
    sendMessage?(sender: unknown, targetId: string, content: unknown, options: { signal: AbortSignal }): Promise<string>
    interrupt?(targetSessionId: string, authority: unknown): void
  } | undefined
}

/** Assemble and wire the built-in chat-interop HTTP MCP server and event listeners. */
export function createInteropMcpRuntime(deps: InteropRuntimeDeps): {
  readonly server: InteropMcpHttpServer
  readonly service: InteropMcpService
  readonly deferral: SettlementDeferral
  dispose(): Promise<void>
} {
  const getAgent = (dshSessionId: string): InteropCallerAgentLike | undefined => {
    const agents = deps.getCtxService('agents') as { get?(id: string): unknown } | undefined
    return agents?.get?.(dshSessionId) as InteropCallerAgentLike | undefined
  }
  const access = createInteropAccessGate({
    tokens: deps.tokens,
    defOf: deps.defOf,
    getCtxService: deps.getCtxService,
    probeSubagents: deps.probeSubagents,
    ...(deps.advisorToolActive === undefined ? {} : {
      advisorActive: binding => deps.advisorToolActive!(binding.callerDshSessionId) === true,
    }),
  })
  const service = new InteropMcpService({
    continuableAvailable: deps.continuableAvailable,
    agentViews: deps.agentViews,
    delegateSettings: deps.delegateSettings,
    resolveDelegate: deps.resolveDelegate,
    validateLocalCwd: deps.validateLocalCwd,
    childTurnBusy: deps.childTurnBusy,
    canReplaceLocalChildTurn: deps.canReplaceLocalChildTurn,
    getAgent,
    resolveOwnedChild: (callerAgent, targetName, signal) => access.resolveOwnedChild(callerAgent, targetName, signal),
    startActivation: spec => {
      const subagents = deps.probeSubagents()
      if (typeof subagents?.startActivation !== 'function') {
        return Promise.reject(new Error('interop: host subagent startActivation is unavailable'))
      }
      return subagents.startActivation(spec)
    },
    sendMessage: (sender, targetId, content, options) => {
      const subagents = deps.probeSubagents()
      if (typeof subagents?.sendMessage !== 'function') {
        return Promise.reject(new Error('interop: host subagent sendMessage is unavailable'))
      }
      return subagents.sendMessage(sender, targetId, content, options)
    },
    listDescendants: (rootSessionId, signal) => {
      const subagents = deps.probeSubagents()
      if (typeof subagents?.listDescendants !== 'function') return Promise.resolve([])
      return subagents.listDescendants(rootSessionId, signal)
    },
    interrupt: (targetSessionId, authority) => {
      deps.probeSubagents()?.interrupt?.(targetSessionId, authority)
    },
    ...(deps.delegateAvailable === undefined ? {} : { delegateAvailable: deps.delegateAvailable }),
    ...(deps.advisorAvailable === undefined ? {} : { advisorAvailable: deps.advisorAvailable }),
    ...(deps.advisorConsult === undefined ? {} : { advisorConsult: deps.advisorConsult }),
  })
  const deferral = new SettlementDeferral({
    consumeWaiting: (parentId, childId, message) => service.consumeWaiting(parentId, childId, message),
    isTurnActive: dshSessionId => deps.isTurnActive(dshSessionId),
    ownsChild: (parentId, childId) => service.ownsChild(parentId, childId),
  })
  const server = new InteropMcpHttpServer({
    serverInfo: { name: DSH_ACP_SUBAGENTS_MCP_NAME, version: deps.serverVersion },
    authenticateToken: token => access.authenticateToken(token),
    listTools: (token, signal) => {
      const verdict = access.authorizeCaller(token, false)
      return verdict.ok ? service.listTools(verdict.binding.agentId, verdict.binding.callerDshSessionId, signal) : []
    },
    callTool: async (token, params, signal) => {
      const verdict = access.authorizeCaller(token, true)
      if (!verdict.ok) return { content: [{ type: 'text', text: verdict.reason }], isError: true }
      return await service.callTool(verdict.callerAgent, params.name, params.arguments, signal, verdict.binding.agentId)
    },
  })
  deps.setInteropMcpUrl(async () => (await server.ensureStarted()).url)
  const offStart = deps.onEvent('subagent/start', payload => { service.onSubagentStart(payload) })
  const offEnd = deps.onEvent('subagent/end', payload => { service.onSubagentEnd(payload) })
  const offInbox = deps.onEvent('agent/inbox/inserted', payload => { deferral.onInboxInserted(payload) })
  return {
    server,
    service,
    deferral,
    dispose: () => {
      deps.setInteropMcpUrl(undefined)
      if (typeof offStart === 'function') offStart()
      if (typeof offEnd === 'function') offEnd()
      if (typeof offInbox === 'function') offInbox()
      return server.stop().catch(() => { /* server teardown never throws */ })
    },
  }
}
