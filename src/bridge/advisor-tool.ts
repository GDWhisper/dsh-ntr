/**
 * Native-session on-demand advisor tool (`advisor`) and its visibility.
 *
 * The host tool is registered globally while the live settings are in tool
 * mode; every agent gets a scoped `tools.restrict({ deny: ['advisor'] })` mask
 * first and only genuinely eligible root native conversations lift it (DSH
 * 0.3.0 ignores `tools.register(..., { when })`; the NTR preset additionally
 * denies the name in `presets/acp/acp-guard.mjs`). If the host cannot mask per
 * agent, the tool is not registered at all — fail-closed beats leaking the tool
 * and its system-prompt guidance to subagents or sessions with the advisor off.
 */

import type { AcpAdvisorSettings } from '../protocol.ts'
import { advisorToolAvailable } from '../protocol.ts'
import {
  ADVISOR_TOOL_DESCRIPTION,
  ADVISOR_TOOL_GUIDANCE,
  ADVISOR_TOOL_NAME,
  advisorToolFailureText,
} from '../impl.ts'
import type { AdvisorSessionLike } from './advisor-types.ts'

export interface AdvisorToolHost {
  consult(session: AdvisorSessionLike | undefined, signal?: AbortSignal): Promise<string>
}

export interface AdvisorToolExecLike {
  signal?: AbortSignal
  agent?: { session?: AdvisorSessionLike }
}

/** Register-ready host tool definition (empty parameters, output text block, guidance section). */
export function advisorToolDefinition(host: AdvisorToolHost): {
  name: string
  description: string
  parameters: Record<string, unknown>
  guidance: { order: string; text: string }
  output: { schema: Record<string, unknown>; render: (args: unknown, value: unknown) => Array<{ type: 'text'; text: string }> }
  execute: (args: unknown, exec: AdvisorToolExecLike) => Promise<{ text: string }>
} {
  return {
    name: ADVISOR_TOOL_NAME,
    description: ADVISOR_TOOL_DESCRIPTION,
    parameters: { type: 'object', properties: {} },
    // MiniMax injects this guidance as a system-prompt prefix. DSH's slot right
    // after the identity and persona prefix keeps it above the tool guidance,
    // where it previously lost salience.
    guidance: { order: 'DEPLOYMENT_PERSONA_PREFIX', text: ADVISOR_TOOL_GUIDANCE },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args: unknown, value: unknown) => [{
        type: 'text',
        text: String((value as { text?: unknown } | null | undefined)?.text ?? ''),
      }],
    },
    execute: async (_args: unknown, exec: AdvisorToolExecLike) => {
      try {
        return { text: await host.consult(exec?.agent?.session, exec?.signal) }
      } catch {
        return { text: advisorToolFailureText('provider_error') }
      }
    },
  }
}

interface AdvisorToolsLike {
  register(definition: unknown): unknown
  restrict?: unknown
}

interface AdvisorAgentsLike {
  list(): unknown
}

interface MaskableAgent {
  id?: unknown
  session?: AdvisorSessionLike
  ctx?: { tools?: { restrict?: unknown } }
}

interface AgentMask {
  masked: boolean
  dispose?: () => void
}

export interface AdvisorToolRegistrationCtx {
  get(name: string): unknown
  on?(event: string, listener: (payload: unknown) => unknown): unknown
  inject?(names: string[], callback: () => void): unknown
}

export interface AdvisorToolRegistrationDeps {
  ctx: AdvisorToolRegistrationCtx
  settings: () => AcpAdvisorSettings
  eligible: (session: AdvisorSessionLike) => Promise<boolean>
  consult: (session: AdvisorSessionLike | undefined, signal?: AbortSignal) => Promise<string>
  notify?: (text: string) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class AcpAdvisorToolRegistration {
  private toolRegistered = false
  private permanent = false
  private toolDispose: (() => void) | undefined
  private readonly masks = new Map<string, AgentMask>()
  private unsubscribers: Array<() => void> = []
  private lifecycleBound = false
  private injectArmed = false
  private queued = false
  private running: Promise<void> | undefined
  private epoch = 0
  private disposed = false
  private notifiedFailure = false
  private readonly definition: ReturnType<typeof advisorToolDefinition>

  constructor(private readonly deps: AdvisorToolRegistrationDeps) {
    this.definition = advisorToolDefinition({ consult: (session, signal) => deps.consult(session, signal) })
  }

  /** Request one reconciliation; coalesces bursts and lets a newer request supersede a stale pass. */
  sync(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.queued = true
    this.epoch += 1
    if (this.running === undefined) this.running = this.drain()
    return this.running
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.queued = false
    this.epoch += 1
    for (const unsubscribe of this.unsubscribers) {
      try { unsubscribe() } catch { /* idempotent */ }
    }
    this.unsubscribers = []
    this.lifecycleBound = false
    if (this.toolRegistered && !this.permanent) {
      this.disposeTool()
    }
    if (!this.permanent) this.clearMasks()
  }

  private async drain(): Promise<void> {
    try {
      while (this.queued && !this.disposed) {
        this.queued = false
        await this.syncOnce()
      }
    } finally {
      this.running = undefined
      if (this.queued && !this.disposed) this.running = this.drain()
    }
  }

  private async syncOnce(): Promise<void> {
    if (this.disposed) return
    const epoch = this.epoch
    let settings: AcpAdvisorSettings | undefined
    try { settings = this.deps.settings() } catch { settings = undefined }
    const active = settings !== undefined && advisorToolAvailable(settings)
    const tools = this.tools()
    const agents = this.agents()
    if (tools === undefined || agents === undefined) {
      if (active) this.armInject()
      if (!active) this.deactivate()
      return
    }
    if (!active) {
      this.deactivate()
      return
    }
    if (typeof tools.restrict !== 'function') {
      this.failClosed('acp: advisor tool disabled: this host cannot restrict per-agent tools')
      return
    }
    const list = this.listAgents(agents)
    // Mask every NEW agent BEFORE the tool can become visible; already tracked
    // agents keep their state until eligibility decides. (Re-masking an
    // eligible agent on every sync would briefly hide a live tool mid-turn.)
    for (const agent of list) {
      if (epoch !== this.epoch) return
      const key = this.agentKey(agent)
      if (key === undefined || agent===null || typeof agent !== 'object') {
        this.failClosed('acp: advisor tool disabled: an agent has no addressable identity')
        return
      }
      if (this.masks.has(key)) continue
      if (!this.ensureMasked(agent)) {
        this.failClosed('acp: advisor tool disabled: an agent has no scoped tools.restrict')
        return
      }
    }
    this.bindLifecycle()
    if (!this.toolRegistered) {
      try {
        const outcome = tools.register(this.definition)
        this.toolRegistered = true
        if (typeof outcome === 'function') this.toolDispose = outcome as () => void
        else this.permanent = true
      } catch (error) {
        this.notifyOnce(`acp: advisor tool registration failed: ${messageOf(error)}`)
        return
      }
    }
    for (const agent of list) {
      const key = this.agentKey(agent)
      if (key === undefined) continue
      const session = (agent as MaskableAgent).session
      let allowed = false
      try { allowed = session !== undefined && await this.deps.eligible(session) } catch { allowed = false }
      if (this.disposed || epoch !== this.epoch) return
      if (allowed) this.unmaskAgent(key)
      else if (!this.ensureMasked(agent)) {
        this.failClosed('acp: advisor tool disabled: an agent has no scoped tools.restrict')
        return
      }
    }
  }

  private deactivate(): void {
    if (this.toolRegistered && !this.permanent) {
      this.disposeTool()
      this.clearMasks()
      return
    }
    if (this.permanent) {
      // Registration cannot be revoked on an old host: keeping every agent
      // masked is the only way the tool and its guidance stay invisible.
      const agents = this.agents()
      if (agents === undefined) return
      for (const agent of this.listAgents(agents)) this.ensureMasked(agent)
      return
    }
    this.clearMasks()
  }

  private disposeTool(): void {
    try { this.toolDispose?.() } catch { /* disposer is idempotent */ }
    this.toolDispose = undefined
    this.toolRegistered = false
    this.permanent = false
  }

  private clearMasks(): void {
    for (const state of this.masks.values()) {
      if (state.dispose !== undefined) {
        try { state.dispose() } catch { /* idempotent */ }
      }
    }
    this.masks.clear()
  }

  private ensureMasked(agent: unknown): boolean {
    const key = this.agentKey(agent)
    if (key === undefined || agent === null || typeof agent !== 'object') return false
    const state = this.masks.get(key)
    if (state?.masked === true) return true
    const tools = (agent as MaskableAgent).ctx?.tools
    const restrict = tools?.restrict
    if (typeof restrict !== 'function') return false
    try {
      const outcome = (restrict as (filter: { deny: string[] }) => unknown).call(tools, { deny: [ADVISOR_TOOL_NAME] })
      if (typeof outcome !== 'function') return false
      this.masks.set(key, { masked: true, dispose: outcome as () => void })
      return true
    } catch (error) {
      this.notifyOnce(`acp: advisor tool could not be restricted: ${messageOf(error)}`)
      return false
    }
  }

  private unmaskAgent(key: string): void {
    const state = this.masks.get(key)
    if (state === undefined || !state.masked) return
    if (state.dispose === undefined) return
    try { state.dispose() } catch { /* idempotent */ }
    state.dispose = undefined
    state.masked = false
  }

  private activeNow(): boolean {
    try { return advisorToolAvailable(this.deps.settings()) } catch { return false }
  }

  private agentKey(agent: unknown): string | undefined {
    if (agent === null || typeof agent !== 'object') return undefined
    const row = agent as MaskableAgent
    if (typeof row.id === 'string' && row.id !== '') return row.id
    const sessionId = row.session?.id
    return typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined
  }

  private tools(): AdvisorToolsLike | undefined {
    let raw: unknown
    try { raw = this.deps.ctx.get('tools') } catch { return undefined }
    if (raw === null || typeof raw !== 'object') return undefined
    const tools = raw as Partial<AdvisorToolsLike>
    if (typeof tools.register !== 'function') return undefined
    return tools as AdvisorToolsLike
  }

  private agents(): AdvisorAgentsLike | undefined {
    let raw: unknown
    try { raw = this.deps.ctx.get('agents') } catch { return undefined }
    if (raw === null || typeof raw !== 'object') return undefined
    const agents = raw as Partial<AdvisorAgentsLike>
    if (typeof agents.list !== 'function') return undefined
    return agents as AdvisorAgentsLike
  }

  private listAgents(agents: AdvisorAgentsLike): unknown[] {
    try {
      const list = agents.list()
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }

  private bindLifecycle(): void {
    if (this.lifecycleBound) return
    const on = this.deps.ctx.on
    if (typeof on !== 'function') return
    this.lifecycleBound = true
    const created = (payload: unknown): Promise<void> => {
      const agent = (payload as { agent?: unknown } | undefined)?.agent
      if (this.toolRegistered || this.activeNow()) {
        if (!this.ensureMasked(agent)) this.failClosed('acp: advisor tool disabled: an agent has no scoped tools.restrict')
      }
      return this.sync()
    }
    const disposed = (payload: unknown): void => {
      const key = this.agentKey((payload as { agent?: unknown } | undefined)?.agent)
      if (key === undefined) return
      const state = this.masks.get(key)
      if (state?.dispose !== undefined) {
        try { state.dispose() } catch { /* ctx unwind */ }
      }
      this.masks.delete(key)
    }
    try {
      const offCreated = on.call(this.deps.ctx, 'agent/created', created)
      const offDisposed = on.call(this.deps.ctx, 'agent/disposed', disposed)
      if (typeof offCreated === 'function') this.unsubscribers.push(offCreated as () => void)
      if (typeof offDisposed === 'function') this.unsubscribers.push(offDisposed as () => void)
    } catch { /* a host without the event face keeps the live-agent masks */ }
  }

  private armInject(): void {
    if (this.injectArmed) return
    const inject = this.deps.ctx.inject
    if (typeof inject !== 'function') return
    this.injectArmed = true
    try {
      inject.call(this.deps.ctx, ['tools', 'agents'], () => {
        this.injectArmed = false
        this.sync()
      })
    } catch {
      this.injectArmed = false
    }
  }

  private failClosed(reason: string): void {
    this.notifyOnce(reason)
    if (!this.permanent) {
      if (this.toolRegistered) this.disposeTool()
      this.clearMasks()
    }
  }

  private notifyOnce(text: string): void {
    if (this.notifiedFailure) return
    this.notifiedFailure = true
    try { this.deps.notify?.(text) } catch { /* a broken sink must not fail registration */ }
  }
}
