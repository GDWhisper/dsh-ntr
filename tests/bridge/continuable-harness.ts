/**
 * Real DSH service graph for Phase 1 `acp-local` continuable integration tests.
 *
 * This file deliberately owns only assembly and test conveniences. Child
 * creation, cataloging, messaging, interruption and cold restoration remain
 * SubagentRuntime's job; model turns run through production AgentLoop and the
 * production AcpLlmAdapter/BridgeManager over tests/mock-agent.mjs.
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import TeamService from '@deepseek-ai/dsh-agent-team'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { CreateTeamTaskRequest, TeamTaskAction, TeamTaskId, TeamTaskView, UpdateTeamTaskRequest } from '@deepseek-ai/dsh-agent-team'
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type { ContentBlock, LlmAdapter } from '@deepseek-ai/dsh-llm'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionQueryEngine, SessionQueryError } from '@deepseek-ai/dsh-session-query'
import type { SessionEventSearchPage, SessionEventSearchRequest, SessionSearchHit, SessionSearchPage, SessionSearchRequest } from '@deepseek-ai/dsh-session-query'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentActivation, SubagentActivationSpec, SubagentCatalogEntry, SubagentDescendantListEntry, SubagentPromptRequestId, SubagentProvider, SubagentResult } from '@deepseek-ai/dsh-subagent'
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control'
import { AcpChildLifecycle, AcpChildPolicyService, AcpLlmAdapter, AgentMessageForward, SubagentRouteBinder, autoPolicyFor, BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'

const MOCK = fileURLToPath(new URL('../mock-agent.mjs', import.meta.url))

/**
 * dsh-session-query intentionally ships an abstract engine, not a backend.
 * These tests need its real live/cold observations and catalog projections, not
 * ranked FTS. Keep that one absent capability explicit instead of installing a
 * second database or fabricating search results.
 */
class ExactSessionQuery extends SessionQueryEngine {
  searchSessions(_request: SessionSearchRequest, _exec?: { signal?: AbortSignal }): Promise<SessionSearchPage<SessionSearchHit>> {
    return Promise.reject(new SessionQueryError('full-text search is not installed in the continuable harness', 'SESSION_QUERY_SEARCH_DISABLED'))
  }

  searchEvents(_request: SessionEventSearchRequest, _exec?: { signal?: AbortSignal }): Promise<SessionEventSearchPage> {
    return Promise.reject(new SessionQueryError('full-text search is not installed in the continuable harness', 'SESSION_QUERY_SEARCH_DISABLED'))
  }
}

export interface ContinuableHarnessOptions {
  /** The real provider under test; the harness never impersonates it. */
  readonly provider: SubagentProvider
  /** Existing empty directory to reuse across a cold restart. */
  readonly workspace?: string
  /** Durable root identity; defaults to a fresh UUID. */
  readonly rootId?: SessionIdType
  /** Root model route. The model id is the ACP agent id (default `mock`). */
  readonly agentId?: string
  /** Opt-in ACP mock behavior (for example MOCK_NO_MODES). */
  readonly agentEnv?: Readonly<Record<string, string>>
  readonly rootOptions?: AgentOptions
  /** Mount the real Team task board and control tools. Defaults to true. */
  readonly team?: boolean
  /** Resume an already-persisted root instead of creating a fresh one. */
  readonly resumeRoot?: boolean
  /** BridgeManager's transcript retention. */
  readonly transcriptMax?: number
  /** Shared ActivationPool capacity for this root tree. */
  readonly maxActiveSubagents?: number
}

export interface ActivateOptions {
  readonly provider?: SubagentProvider
  readonly prompt: string | readonly ContentBlock[]
  readonly label?: string
  readonly name?: string
  readonly childId?: SessionIdType
  readonly cwd?: string
  readonly parent?: Agent
  readonly delivery?: 'parent' | 'caller'
  readonly signal?: AbortSignal
  readonly agentPreset?: string
  readonly agentOptions?: AgentOptions
  readonly maxDepth?: number
  readonly outputSchema?: SubagentActivationSpec['outputSchema']
}

function textContent(prompt: string | readonly ContentBlock[]): ContentBlock[] {
  return typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : [...prompt]
}

function rootOptionsOf(options: ContinuableHarnessOptions): AgentOptions {
  return {
    provider: 'acp',
    model: options.agentId ?? 'mock',
    ...options.rootOptions,
  }
}

/** One owned Cordis world plus its real stdio ACP manager. */
export class ContinuableHarness {
  readonly ctx: Context
  readonly manager: BridgeManager
  readonly adapter: AcpLlmAdapter
  readonly hub: EventHub
  readonly events: AcpEvent[] = []
  readonly root: Agent
  readonly rootHandle: AgentHandle
  readonly workspace: string
  readonly sessionLogs: string
  readonly provider: SubagentProvider
  readonly childPolicy: AcpChildPolicyService
  readonly routeBinder: SubagentRouteBinder
  readonly childLifecycle: AcpChildLifecycle
  readonly agentErrors: unknown[] = []
  readonly options: ContinuableHarnessOptions

  private constructor(
    options: ContinuableHarnessOptions,
    ctx: Context,
    manager: BridgeManager,
    adapter: AcpLlmAdapter,
    hub: EventHub,
    rootHandle: AgentHandle,
    workspace: string,
    sessionLogs: string,
    childPolicy: AcpChildPolicyService,
    routeBinder: SubagentRouteBinder,
    childLifecycle: AcpChildLifecycle,
  ) {
    this.options = options
    this.ctx = ctx
    this.manager = manager
    this.adapter = adapter
    this.hub = hub
    this.rootHandle = rootHandle
    this.root = rootHandle.agent
    this.workspace = workspace
    this.sessionLogs = sessionLogs
    this.provider = options.provider
    this.childPolicy = childPolicy
    this.routeBinder = routeBinder
    this.childLifecycle = childLifecycle
    hub.subscribe(event => { this.events.push(event) })
    ctx.on('agent/error', ({ error }) => { this.agentErrors.push(error) })
  }

  /** Create a fresh root or resume the persisted root from the same log root. */
  static async create(options: ContinuableHarnessOptions): Promise<ContinuableHarness> {
    const workspace = options.workspace ?? mkdtempSync(join(tmpdir(), 'dsh-ntr-continuable-'))
    mkdirSync(workspace, { recursive: true })
    const sessionLogs = join(workspace, 'sessions')
    const bridgeState = join(workspace, 'bridge')
    mkdirSync(sessionLogs, { recursive: true })
    mkdirSync(bridgeState, { recursive: true })
    const rootId = options.rootId ?? SessionId(crypto.randomUUID())
    const agentId = options.agentId ?? 'mock'
    const agent: AcpAgentDef = {
      id: agentId,
      title: 'Mock ACP',
      command: process.execPath,
      args: [MOCK],
      env: options.agentEnv ?? {},
      cwd: workspace,
      allowedCwdRoots: [workspace],
    }
    const hub = new EventHub()
    const manager = new BridgeManager(
      [agent], hub, options.transcriptMax ?? 500,
      join(bridgeState, 'agents.json'), join(bridgeState, 'model-catalog.json'), false,
      { turnStallMs: 0, cancelFallbackMs: 100, turnSettleMs: 50, staleCancelRetryDelayMs: 350 },
    )
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
      await ctx.plugin(JsonlSessionPersistence, { root: sessionLogs, compression: 'none' })
      await ctx.plugin(ExactSessionQuery)
      await mountAgentLoopTestHarness(ctx)
      await ctx.plugin(Loader)
      await ctx.plugin(AgentPresetRegistry, { default: 'acp' })
      await ctx.agentPresets.register({ id: 'acp', name: 'NTR test preset', plugins: [] })
      // Production registers this same structural adapter across the host's
      // `unknown` boundary. The newer abstract LlmAdapter type additionally
      // declares imageRequestTarget; these text-only ACP tests never call it.
      ctx.llm.registerAdapter(['acp'], new AcpLlmAdapter(manager) as unknown as LlmAdapter)
      await ctx.plugin(SubagentRuntime, { maxDepth: 1, maxActiveSubagents: options.maxActiveSubagents ?? 8 })
      ctx.subagents.registerProvider(options.provider)
      if (options.team !== false) {
        await ctx.plugin(TeamService, { maxTasks: 256, defaultEnabled: false })
        await ctx.plugin(SubagentControl, { interrupt: true })
      }
      const childPolicy = new AcpChildPolicyService({
        hub,
        setPermissionPolicy: (sessionId, policy) => manager.setPermissionPolicy(sessionId, policy),
        autoPolicy: autoPolicyFor,
      })
      const childForward = new AgentMessageForward({
        isBusy: (sessionId, agentId) => manager.childTurnBusy(sessionId, agentId),
        canReplace: (sessionId, agentId) => manager.canReplaceLocalChildTurn(sessionId, agentId),
        replaceBusyChild: followUp => {
          const child = ctx.agents.get(followUp.childId as SessionId)
          const replace = (authority: { kind: 'user' } | { kind: 'ancestor'; agent: Agent }): void => {
            manager.replaceLocalChildTurn(followUp.childId, followUp.targetAgentId, followUp.messageId, () => {
              ctx.subagents.interrupt(followUp.childId as SessionId, authority)
              if (child === undefined || followUp.messageId === undefined) return
              const message = [...child.inbox.nextTurn, ...child.inbox.nextStep].find(item => item.id === followUp.messageId)
              if (message === undefined) return
              child.inbox.remove(message.id)
              child.send(message, 'next-turn', true)
            })
          }
          if (followUp.sourceKind === 'user') {
            replace({ kind: 'user' })
            return
          }
          const sender = ctx.agents.get(followUp.senderSessionId as SessionId)
          if (sender !== undefined) replace({ kind: 'ancestor', agent: sender })
        },
        resolveName: (sender, name, signal) => ctx.subagents.resolveName(sender as Agent, name, signal),
      })
      manager.setChildInterop(childForward, childPolicy)
      ctx.on('agent/inbox/inserted', payload => childForward.onInboxInserted(payload))
      const routeBinder = new SubagentRouteBinder({
        ctx,
        patchChatChoice: (id, patch) => manager.patchChatChoice(id, patch),
        chatChoice: id => manager.chatChoice(id),
        delegateDefaults: agentId => {
          const defaults = manager.delegateConfig().agentDefaults[agentId]
          return {
            ...(defaults?.model === undefined ? {} : { model: defaults.model }),
            ...(defaults?.effort === undefined ? {} : { effort: defaults.effort }),
            ...(defaults?.mode === undefined ? {} : { mode: defaults.mode }),
          }
        },
        notify: text => hub.broadcast({ type: 'agent/notice', agentId, level: 'info', text }),
      })
      manager.setChildSessionSetup((session, childId) => routeBinder.initializeSession(session, childId))
      const childLifecycle = new AcpChildLifecycle({ ctx, reportAudit: childId => childPolicy.reportAudit(childId) })
      ctx.on('tools/pre-execute', (exec, next) => childForward.beforeTool(exec, next))
      const rootHandle = options.resumeRoot === true
        ? await ctx.agents.resume({ resumeSessionId: rootId, agentOptions: rootOptionsOf(options) })
        : await ctx.agents.create({ sessionId: rootId, agentOptions: rootOptionsOf(options), meta: { cwd: workspace } })
      if (options.team !== false) await ctx.agentTeams.setEnabled(rootHandle.agent, true)
      return new ContinuableHarness(options, ctx, manager, new AcpLlmAdapter(manager), hub, rootHandle, workspace, sessionLogs, childPolicy, routeBinder, childLifecycle)
    } catch (error) {
      await Promise.allSettled([manager.shutdownAll(), ctx.fiber.dispose()])
      throw error
    }
  }

  /** Register an additional real provider under the same effect-scoped runtime. */
  registerProvider(provider: SubagentProvider): () => void {
    return this.ctx.subagents.registerProvider(provider)
  }

  /** Start exactly one DSH-owned local activation (the provider only prepares creation data). */
  async startActivation(spec: SubagentActivationSpec): Promise<SubagentActivation> {
    return this.ctx.subagents.startActivation(spec)
  }

  /** Text-oriented convenience over startActivation; no lifecycle behavior lives here. */
  async activate(options: ActivateOptions): Promise<SubagentActivation> {
    return this.startActivation({
      provider: options.provider?.name ?? this.provider.name,
      parent: options.parent ?? this.root,
      label: options.label ?? options.name ?? 'acp-local',
      prompt: textContent(options.prompt),
      signal: options.signal ?? new AbortController().signal,
      delivery: options.delivery ?? 'parent',
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.childId === undefined ? {} : { childId: options.childId }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
      ...(options.agentOptions === undefined ? {} : { agentOptions: options.agentOptions }),
      ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
      ...(options.outputSchema === undefined ? {} : { outputSchema: options.outputSchema }),
    })
  }

  /** Run a real AgentLoop turn; AcpLlmAdapter is the registered provider backend. */
  async runTurn(agent: Agent, prompt: string): Promise<void> {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
    await agent.whenIdle()
  }

  /** Join DSH-managed child work and the root's settlement-delivery turn. */
  async waitForIdle(): Promise<void> {
    while (await this.ctx.subagents.waitForTreeWork(this.root)) await this.root.whenIdle()
    await this.root.whenIdle()
  }

  /** Wait for the whole activation, including teardown and result capture. */
  async resultOf(activation: SubagentActivation): Promise<SubagentResult> {
    return activation.result
  }

  /** Resolve a name (`lead`, `agent-1`, a path, or a raw Session id). */
  resolveName(name: string, signal = new AbortController().signal): Promise<SessionIdType> {
    return this.ctx.subagents.resolveName(this.root, name, signal)
  }

  /** Read the parent-owned direct catalog through real SessionQuery projections. */
  async catalog(parent: Agent = this.root): Promise<readonly SubagentCatalogEntry[]> {
    using observation = await this.ctx.sessionQuery.observeSession(parent.id)
    const entries = observation.projections?.values.subagentCatalog
    if (entries === undefined) throw new Error('subagentCatalog projection is unavailable')
    return entries
  }

  /** Runtime-owned recursive catalog walk; does not load cold child Agents. */
  listDescendants(signal?: AbortSignal): Promise<SubagentDescendantListEntry[]> {
    return this.ctx.subagents.listDescendants(this.root.id, signal)
  }

  /** Exact live-preferred durable read, useful after natural child settlement. */
  readSession(id: SessionIdType): ReturnType<ExactSessionQuery['readSession']> {
    return this.ctx.sessionQuery.readSession(id)
  }

  /** Real model-authored steer/queue delivery through SubagentRuntime. */
  sendMessage(targetId: SessionIdType, message: string, sender: Agent = this.root): ReturnType<SubagentRuntime['sendMessage']> {
    return this.ctx.subagents.sendMessage(sender, targetId, [{ type: 'text', text: message }], { signal: new AbortController().signal })
  }

  /** Trusted-host interruption; returns immediately, then call waitForIdle/resultOf. */
  interrupt(targetId: SessionIdType): void {
    this.ctx.subagents.interrupt(targetId, { kind: 'user' })
  }

  /** Browser-authored user follow-up through the real runtime control seam. */
  async promptChild(childId: SessionIdType, prompt: string): Promise<void> {
    await this.ctx.subagents.prompt({
      requestId: crypto.randomUUID() as SubagentPromptRequestId,
      childSessionId: childId,
      delivery: 'queue',
      content: [{ type: 'text', text: prompt }],
    }, new AbortController().signal)
    await this.waitForIdle()
  }

  /** Restore a cold child with a user-authored prompt, then join both sides. */
  async coldResume(childId: SessionIdType, prompt: string): Promise<void> {
    await this.promptChild(childId, prompt)
  }

  /** Real Team service, present unless `team: false` was selected. */
  get team(): TeamService {
    const team = this.ctx.get('agentTeams')
    if (team === undefined) throw new Error('Team service was disabled for this harness')
    return team
  }

  createTeamTask(request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return this.team.createTask(this.root, request, signal)
  }

  listTeamTasks(): TeamTaskView[] {
    return this.team.listTasks(this.root)
  }

  updateTeamTask(request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return this.team.updateTask(this.root, request, signal)
  }

  /** Compare-and-set Team reassignment, including cold continuable descendants. */
  async reassignTeamTask(taskId: TeamTaskId, owner: SessionIdType, signal?: AbortSignal): Promise<TeamTaskView> {
    const task = this.listTeamTasks().find(candidate => candidate.id === taskId)
    if (task === undefined) throw new Error(`team task ${taskId} not found`)
    return this.updateTeamTask({ taskId, expectedRevision: task.revision, action: 'reassign', owner }, signal)
  }

  /** The actual registered control definitions (`list_agents`, `send_message`, ...). */
  controlTools(): readonly string[] {
    return ['list_agents', 'wait_agent', 'send_message', 'interrupt_agent']
      .filter(name => this.ctx.tools.get(name) !== undefined)
  }

  /** Execute one real control tool through the host's pre-execute/policy pipeline. */
  async executeTool(agent: Agent, name: string, args: unknown) {
    const signal = new AbortController().signal
    // DSH 0.3.0: a step's declarations are captured up front (`ToolStep.capture`)
    // instead of resolved through the removed `tools.resolve()`.
    const toolStep = ToolStep.capture(this.ctx.tools, agent)
    return await this.ctx.tools.execute({
      agent,
      signal,
      toolStep,
      calls: [{ id: ToolCallId(crypto.randomUUID()), name, arguments: JSON.stringify(args) }],
    })
  }

  /** Durable root events, detached through the real query engine. */
  async rootEvents(): Promise<readonly SessionEvent[]> {
    return (await this.readSession(this.root.id)).events
  }

  /** Flush real session logs and stop all stdio ACP processes. */
  async flush(): Promise<void> {
    await this.ctx.sessionPersistence.flush()
  }

  /** Dispose the whole context; safe to call repeatedly. */
  async dispose(): Promise<void> {
    await Promise.allSettled([
      this.ctx.subagents.drainDescendants([this.root]),
      this.manager.shutdownAll(),
      this.rootHandle.dispose(),
    ])
    this.childLifecycle.dispose()
    this.routeBinder.dispose()
    this.childPolicy.dispose()
    await this.ctx.fiber.dispose()
  }

  /** Remove the isolated workspace after dispose(). */
  removeWorkspace(): void {
    rmSync(this.workspace, { recursive: true, force: true })
  }

  /** Dispose this process world and resume the same root from the same JSONL logs. */
  async coldRestart(): Promise<ContinuableHarness> {
    await this.flush()
    await this.dispose()
    return ContinuableHarness.create({ ...this.options, rootId: this.root.id, workspace: this.workspace, resumeRoot: true })
  }
}

/** Create the complete real service graph and its root Agent. */
export function createContinuableHarness(options: ContinuableHarnessOptions): Promise<ContinuableHarness> {
  return ContinuableHarness.create(options)
}
