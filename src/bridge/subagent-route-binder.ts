/** Bind verified `acp-local` children to NTR's conversation route at creation. */
import { AcpError, agentIdFromDelegateLabel, buildAdapterModelId, delegateChoicesFromLabel, parseCatalogOptions, splitAdapterModelId } from '../impl.ts'
import type { DelegateChoiceSet } from '../impl.ts'
import type { AcpConversationChoice } from '../protocol.ts'
import { ACP_LOCAL_SUBAGENT_PROVIDER } from './acp-local-provider.ts'
import { localChildRegistry, rememberLocalChild, routeBindingRegistry } from './registries.ts'
import type { AcpLocalChildRuntime } from './registries.ts'
import type { LiveSession } from './live-session.ts'

interface ChildAgentLike {
  readonly id: string
  readonly session: { readonly id: string }
  readonly model?: { select(selection: { provider: string; model: string }): void }
}

interface SessionObservationLike {
  readonly events: readonly { readonly type: string; readonly data?: unknown }[]
  [Symbol.dispose]?(): void
}

export interface SubagentRouteBinderHost {
  ctx: {
    get(name: string): unknown
    on(event: string, listener: (payload: unknown) => unknown): unknown
  }
  patchChatChoice(dshSessionId: string, patch: Partial<AcpConversationChoice>): void
  chatChoice(dshSessionId: string): AcpConversationChoice | undefined
  delegateDefaults(agentId: string): { model?: string; effort?: string; mode?: string }
  notify?(text: string): void
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Read the host-owned descriptor without introducing an NTR catalog copy. */
function localDescriptor(events: readonly { readonly type: string; readonly data?: unknown }[]): { label: string } | undefined {
  const event = events.find(candidate => candidate.type === 'subagent/descriptor')
  const data = recordOf(event?.data)
  if (data === undefined || data.version !== 3 || data.mode !== 'continuable' || data.provider !== ACP_LOCAL_SUBAGENT_PROVIDER) return undefined
  return typeof data.label === 'string' ? { label: data.label } : undefined
}

/** Explicit label choices outrank persisted picks, which outrank live defaults. */
function choicesFor(host: SubagentRouteBinderHost, childId: string, agentId: string, label: string): { choices: DelegateChoiceSet; explicit: DelegateChoiceSet } {
  const explicit = delegateChoicesFromLabel(label) ?? {}
  const persisted = host.chatChoice(childId)
  const persistedModel = persisted?.modelId === undefined ? undefined : splitAdapterModelId(persisted.modelId).choice
  const defaults = host.delegateDefaults(agentId)
  return {
    explicit,
    choices: {
      ...(defaults.model === undefined ? {} : { model: defaults.model }),
      ...(defaults.effort === undefined ? {} : { effort: defaults.effort }),
      ...(defaults.mode === undefined ? {} : { mode: defaults.mode }),
      ...(persistedModel === undefined ? {} : { model: persistedModel }),
      ...(persisted?.effort === undefined ? {} : { effort: persisted.effort }),
      ...(persisted?.mode === undefined ? {} : { mode: persisted.mode }),
      ...explicit,
    },
  }
}

/** Persist the merged pick through the one chat-choice write path. */
function applyChoices(host: SubagentRouteBinderHost, childId: string, agentId: string, choices: DelegateChoiceSet): void {
  host.patchChatChoice(childId, {
    agentId,
    ...(choices.model === undefined ? {} : { modelId: buildAdapterModelId(agentId, choices.model) }),
    ...(choices.effort === undefined ? {} : { effort: choices.effort }),
    ...(choices.mode === undefined ? {} : { mode: choices.mode }),
  })
}

/**
 * Generation-safe event binder. Duplicate created events are idempotent; a late
 * disposed event only retires the exact Agent instance it names.
 */
export class SubagentRouteBinder {
  private readonly disposers: Array<() => void> = []
  private readonly pendingParents = new Map<string, string>()
  private readonly pendingRuns = new Map<string, string>()

  constructor(private readonly host: SubagentRouteBinderHost) {
    this.listen('agent/created', payload => this.created(payload))
    this.listen('subagent/start', payload => this.started(payload))
  }

  dispose(): void {
    this.pendingParents.clear()
    this.pendingRuns.clear()
    for (const dispose of this.disposers.splice(0)) {
      try { dispose() } catch { /* event disposers are idempotent */ }
    }
  }

  /** Validate explicit local choices against the live ACP session before prompting. */
  initializeSession(session: LiveSession, childId: string): void {
    const child = localChildRegistry().get(childId)
    if (child?.choices === undefined || child.explicitChoices === undefined) return
    const catalog = parseCatalogOptions(session.configOptions)
    if (child.explicitChoices.model !== undefined) {
      const model = catalog.model
      if (model === undefined || (model.choices.length > 0 && !model.choices.some(choice => choice.value === child.explicitChoices?.model))) {
        throw new AcpError('model_unavailable', `acp-local: agent "${child.targetAgentId}" does not offer model "${child.explicitChoices.model}"`)
      }
    }
    if (child.explicitChoices.mode !== undefined) {
      const modes = session.modes?.availableModes ?? []
      if (modes.length === 0 || !modes.some(mode => mode.id === child.explicitChoices?.mode)) {
        throw new AcpError('mode_unavailable', `acp-local: agent "${child.targetAgentId}" does not offer mode "${child.explicitChoices.mode}"`)
      }
    }
    if (child.explicitChoices.model === undefined && child.choices.model !== undefined) {
      const model = catalog.model
      if (model !== undefined && model.choices.length > 0 && !model.choices.some(choice => choice.value === child.choices?.model)) {
        this.host.patchChatChoice(childId, { modelId: undefined })
        session.modelId = undefined
        session.choice = undefined
        this.host.notify?.(`acp-local: agent "${child.targetAgentId}" no longer offers default model "${child.choices.model}"; using its own`)
      }
    }
  }

  private listen(event: string, listener: (payload: unknown) => unknown): void {
    const outcome = this.host.ctx.on(event, listener)
    if (typeof outcome === 'function') this.disposers.push(outcome as () => void)
  }

  private async created(payload: unknown): Promise<void> {
    const row = recordOf(payload)
    const agent = recordOf(row?.agent) as unknown as ChildAgentLike | undefined
    if (agent === undefined || typeof agent.id !== 'string' || typeof agent.session?.id !== 'string') return
    const agents = this.host.ctx.get('agents') as { get?(id: string): unknown } | undefined
    if (agents?.get !== undefined && agents.get(agent.id) !== agent) return
    const query = this.host.ctx.get('sessionQuery') as { observeSession?(id: string): Promise<SessionObservationLike> } | undefined
    if (query?.observeSession === undefined) return
    let observation: SessionObservationLike
    try {
      observation = await query.observeSession(agent.session.id)
    } catch (error) {
      this.host.notify?.(`acp-local: cannot inspect child descriptor ${agent.session.id}: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    try {
      const descriptor = localDescriptor(observation.events)
      if (descriptor === undefined) return
      const agentId = agentIdFromDelegateLabel(descriptor.label)
      if (agentId === undefined) throw new Error(`acp-local: child ${agent.session.id} descriptor carries no ACP agent id`)
      const children = localChildRegistry()
      const previous = children.get(agent.session.id)
      if (previous?.agent === agent && previous.targetAgentId === agentId) return
      const merged = choicesFor(this.host, agent.session.id, agentId, descriptor.label)
      const workingDirectory = this.host.ctx.get('workingDirectory') as { get?(session: object): string } | undefined
      const child: AcpLocalChildRuntime = {
        childId: agent.session.id,
        targetAgentId: agentId,
        generation: (previous?.generation ?? 0) + 1,
        agent,
        ...(this.pendingParents.has(agent.session.id) ? { parentSessionId: this.pendingParents.get(agent.session.id) } : {}),
        ...(this.pendingRuns.has(agent.session.id) ? { runId: this.pendingRuns.get(agent.session.id) } : {}),
        ...(workingDirectory?.get === undefined ? {} : { workspaceRoot: workingDirectory.get(agent.session) }),
        choices: merged.choices,
        explicitChoices: merged.explicit,
        residency: 'live',
        hasPrompted: row?.source === 'resume' || previous?.hasPrompted === true,
        autoAnswered: previous?.autoAnswered ?? 0,
        refused: previous?.refused ?? 0,
      }
      rememberLocalChild(child)
      applyChoices(this.host, agent.session.id, agentId, merged.choices)
      if (children.get(agent.session.id) !== child) return
      const model = routeBindingRegistry().conversations.get(agent.session.id) ?? agentId
      agent.model?.select({ provider: 'acp', model })
    } finally {
      observation[Symbol.dispose]?.()
    }
  }

  private started(payload: unknown): void {
    const row = recordOf(payload)
    if (row?.provider !== ACP_LOCAL_SUBAGENT_PROVIDER || typeof row.id !== 'string') return
    if (typeof row.parentSessionId === 'string') {
      this.pendingParents.set(row.id, row.parentSessionId)
      while (this.pendingParents.size > 200) {
        const oldest = this.pendingParents.keys().next().value
        if (oldest === undefined) break
        this.pendingParents.delete(oldest)
      }
    }
    if (typeof row.runId === 'string') {
      this.pendingRuns.set(row.id, row.runId)
      while (this.pendingRuns.size > 200) {
        const oldest = this.pendingRuns.keys().next().value
        if (oldest === undefined) break
        this.pendingRuns.delete(oldest)
      }
    }
    const child = localChildRegistry().get(row.id)
    if (child === undefined) {
      const agents = this.host.ctx.get('agents') as { get?(id: string): unknown } | undefined
      const agent = agents?.get?.(row.id)
      if (agent !== undefined) void this.created({ agent }).catch(() => { /* created listener already reports */ })
      return
    }
    if (typeof row.parentSessionId === 'string') child.parentSessionId = row.parentSessionId
    if (typeof row.runId === 'string') child.runId = row.runId
    const agents = this.host.ctx.get('agents') as { get?(id: string): unknown } | undefined
    const agent = agents?.get?.(row.id)
    if (typeof agent === 'object' && agent !== null) child.agent = agent
    child.residency = 'live'
  }
}
