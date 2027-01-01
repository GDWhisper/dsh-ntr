/**
 * Pure session-setup, view-mapping, probe, and fork helpers extracted from
 * `agent-bridge.ts` to keep that module under the file-size cap without
 * touching its guarded teardown, prompt, or update-routing clusters.
 *
 * No runtime reverse-imports of `agent-bridge.ts` are allowed here.
 */

import { realpathSync } from 'node:fs'
import {
  client, methods, PROTOCOL_VERSION,
  type ClientConnection, type InitializeRequest, type InitializeResponse, type McpServer,
  type PermissionOption, type RequestPermissionResponse, type SessionNotification,
} from '@agentclientprotocol/sdk'
import {
  AcpError, Transcript, hasUnambiguousModelSelector, modesDuplicateThought, modesFromConfigOptions, parseCatalogOptions, randomUUID,
  resolveSessionCwd, usableConfigOptions,
} from '../impl.ts'
import type { ElicitationLedger, EventHub } from '../impl.ts'
import {
  isCodeBuddyCommand,
  type AcpAgentDef, type AgentView, type SessionView,
} from '../protocol.ts'
import { PLUGIN_VERSION, isSingleSessionProtocolAgent, type BridgeScope } from './identity.ts'
import type { BridgeState, SessionWorkspaceResolver, StartAttempt } from './types.ts'
import { codebuddyClientCapabilities } from './codebuddy-ask.ts'
import type { LiveSession } from './turn-stream.ts'
import { clearAmbientState } from './turn-facts.ts'
import { freshSessionFacts, markLive } from './session-lifecycle.ts'
import { handleBridgeElicitationRequest } from './elicitation-bridge.ts'
import { handleBridgeFsRead, handleBridgeFsWrite, SESSION_CLOSE_TIMEOUT_MS } from './agent-bridge-limits.ts'
import type { ProbeConfigUpdateHub } from './probe-catalog-wait.ts'
import { prepareRootInteropMcp, type InteropMcpLiveTarget } from './mcp.ts'
import type { InteropMcpBridgeSeam } from './interop-mcp-tokens.ts'
import { isAcpV2Agent, isDeclaredAcpV2Agent } from './acp-v2-identity.ts'
import { emitAcpV2Quota } from './acp-v2-quota-hub.ts'
import { isAntigravityCommand, isDoubaoCommand } from '../protocol.ts'
import { buildAcpV2App } from './acp-v2-client.ts'

export type AcpSessionModes = {
  currentModeId: string
  availableModes: ReadonlyArray<{ id: string; name: string; description?: string | null }>
}

export const PROBE_THOUGHT_PER_MODEL_TIMEOUT_MS = 3_000
export const PROBE_THOUGHT_TOTAL_BUDGET_MS = 15_000
export const PROBE_THOUGHT_MAX_CONSECUTIVE_TIMEOUTS = 2

export interface ProbeThoughtObservation {
  model: string
  configOptions: unknown[]
}

export interface ProbeThoughtSweepResult {
  observations: ProbeThoughtObservation[]
  total: number
  probed: number
  skipped: number
  truncated: boolean
}

export interface ProbeConfigOptionsRequest {
  /** Pick which model ids to sweep for per-model `thought_level` options inside the same probe session. */
  selectSweepModels?: (configOptions: unknown[]) => readonly string[]
  /** Per-model `session/set_config_option` timeout in ms. */
  perModelTimeoutMs?: number
  /** Total time budget in ms for the entire thought-level sweep. */
  totalBudgetMs?: number
  /** Called once when the sweep finishes (or stops early). */
  onThoughtSweep?: (result: ProbeThoughtSweepResult) => void
  /** The throwaway session's declared mode list (already duplicate-filtered), when it published one. */
  onModes?: (modes: SessionView['modes'] | undefined) => void
}

export interface ProbeConfigOptionsHost {
  readonly def: AcpAgentDef
  readonly conn: () => ClientConnection | undefined
  readonly ensureReady: () => Promise<void>
  readonly withStartupTimeout: <T>(request: Promise<T>, what: string) => Promise<T>
  readonly mcpServersForSession: () => McpServer[]
  /** Observes late `config_option_update` pushes for unregistered probe sessions. */
  readonly probeConfigUpdates?: ProbeConfigUpdateHub
}

export interface ForkSessionHost {
  readonly def: AcpAgentDef
  readonly transcriptMax: number
  readonly conn: ClientConnection
  readonly withStartupTimeout: <T>(request: Promise<T>, what: string) => Promise<T>
  readonly mcpServersForSession: () => McpServer[]
  readonly hasAcpSession: (acpSessionId: string) => boolean
  readonly registerLiveSession: (session: LiveSession, configOptions: unknown) => void
}

/** Build the ACP `initialize` request payload for one agent definition. */
export function buildInitializeParams(def: AcpAgentDef, writeTextFile: boolean): InitializeRequest {
  return {
    protocolVersion: PROTOCOL_VERSION,
    // The fs handlers are implemented below behind the same workspace
    // sandbox that gates session cwds; terminal is not implemented.
    // `session.configOptions.boolean` advertises the toggle form of
    // `configOptions`; agents that gate `type: "boolean"` entries on it
    // would otherwise never publish them.
    clientCapabilities: {
      fs: { readTextFile: true, writeTextFile },
      terminal: false,
      // Terminal LOGIN is a different axis from the agent→client
      // terminal above (which stays false: no terminal surface exists
      // for the agent to drive). Advertising `auth.terminal` is what
      // makes agents include their terminal auth methods at all —
      // measured: opencode drops the method's `args`, omp drops the
      // method entirely, when it is absent. The login itself runs in
      // the user's own terminal window (see `login-terminal.ts`);
      // nothing here claims a terminal surface for the agent.
      auth: { terminal: true },
      elicitation: { form: {} },
      session: { configOptions: { boolean: {} }, compaction: {} },
      // CodeBuddy asks its question tool through the APPROVAL method, and
      // this flag only decides whether it calls the tool directly or wraps
      // it in `DeferExecuteTool`. Both shapes are handled, so this is not a
      // correctness switch — it keeps the tool name the human sees real.
      // Sent to no other agent: a capability is a claim about the client.
      ...(isCodeBuddyCommand(def) ? { _meta: codebuddyClientCapabilities() } : {}),
    },
    clientInfo: { name: 'dsh-ntr', title: 'DSH NTR', version: PLUGIN_VERSION },
  }
}

/** Project one bridge's live status snapshot into the browser-facing `AgentView`. */
export function buildAgentView(
  def: AcpAgentDef,
  state: BridgeState,
  stderrTail: readonly string[],
  initResult: InitializeResponse | undefined,
  sessions: Iterable<LiveSession>,
  idleTimeoutMs: number,
): AgentView {
  const hasV2Quota = isAcpV2Agent(def) && (initResult?.agentCapabilities as Record<string, unknown> | undefined)?.quota !== undefined
  const usageAvailable = isAntigravityCommand(def) || isDoubaoCommand(def) || (initResult === undefined ? isDeclaredAcpV2Agent(def) : hasV2Quota)
  return {
    id: def.id,
    title: def.title ?? def.id,
    ...(def.icon === undefined ? {} : { icon: def.icon }),
    command: def.command,
    args: [...(def.args ?? [])],
    cwd: def.cwd,
    allowedCwdRoots: [...(def.allowedCwdRoots ?? [])],
    state,
    ...(state === 'error' ? { stderrTail: [...stderrTail] } : {}),
    agentInfo: initResult?.agentInfo
      ? {
        name: initResult.agentInfo.name,
        title: initResult.agentInfo.title ?? undefined,
        version: initResult.agentInfo.version,
      }
      : undefined,
    agentCapabilities: initResult?.agentCapabilities,
    liveSessions: [...sessions].filter(session => session.hidden !== true).map(session => session.sessionId),
    idleTimeoutMs,
    ...(usageAvailable ? { usageAvailable: true } : {}),
  }
}

/** Map wire `modes` from `session/new`, `session/fork`, or `session/load` into `SessionView['modes']`. */
export function mapSessionModes(modes: AcpSessionModes | null | undefined): SessionView['modes'] | undefined {
  if (modes === undefined || modes === null) return undefined
  return {
    currentModeId: modes.currentModeId,
    availableModes: modes.availableModes.map(m => ({
      id: m.id,
      name: m.name,
      ...(m.description !== null ? { description: m.description } : {}),
    })),
  }
}

/** `mapSessionModes` with a `modes` payload that merely restates the session's
 * own `thought_level` option dropped: that list is the thought axis, not a
 * permission-mode axis (see `modesDuplicateThought`). */
export function sessionModesFromAnswer(
  modes: AcpSessionModes | null | undefined,
  configOptions: unknown,
): SessionView['modes'] | undefined {
  const mapped = mapSessionModes(modes)
  return modesDuplicateThought(mapped, configOptions) ? undefined : mapped
}

/**
 * Apply a `session/load` answer's `modes` onto the resumed session. An answer
 * without `modes` keeps whatever the parked record carried; an answer whose
 * `modes` only restates its own `thought_level` option clears the parked copy
 * instead of keeping a stale thinking-level list in the mode seat.
 */
export function applyLoadedSessionModes(
  session: LiveSession,
  modes: AcpSessionModes | null | undefined,
  configOptions: unknown,
): void {
  if (modes === undefined || modes === null) return
  const config = usableConfigOptions(configOptions) ? configOptions : session.configOptions
  // `session.configOptions` is already the narrowed array type.
  const mapped = sessionModesFromAnswer(modes, config)
  if (mapped === undefined) delete session.modes
  else session.modes = mapped
}

/**
 * Record the authoritative `configOptions` on a session and drop a `modes`
 * list that turns out to only restate its own `thought_level` option (an
 * answer can reveal the duplicate axis after the modes were already kept).
 */
export function adoptSessionConfigOptions(session: LiveSession, configOptions: unknown[]): void {
  session.configOptions = configOptions
  // ACP v2's `session/set_config_option` response is authoritative; keep the
  // mode seat in sync when the response carries the mode config option.
  if (isAcpV2Agent({ id: session.agentId })) {
    const derivedModes = modesFromConfigOptions(configOptions)
    if (derivedModes !== undefined && !modesDuplicateThought(derivedModes, configOptions)) {
      session.modes = derivedModes
    }
  }
  if (modesDuplicateThought(session.modes, session.configOptions)) delete session.modes
}

/** Construct a fresh `LiveSession` record from a `session/new` or `session/fork` response. */
export function buildNewLiveSession(params: {
  agentId: string
  acpSessionId: string
  cwd: string
  transcriptMax: number
  modes?: AcpSessionModes | null
  configOptions: unknown
  dshSessionId?: string
  delegatedChild?: boolean
  hidden?: boolean
  alignSpawnCwd?: boolean
  /** Seed for the session-cumulative credit ledger; only `session/new` knows it starts at 0. */
  creditTotal?: number
}): LiveSession {
  const modes = sessionModesFromAnswer(params.modes, params.configOptions)
  return {
    sessionId: randomUUID(),
    agentId: params.agentId,
    acpSessionId: params.acpSessionId,
    cwd: params.cwd,
    running: false,
    turnSeq: 0,
    ...freshSessionFacts(),
    lastAgentActivityAt: Date.now(),
    activeToolCalls: new Set(),
    transcript: new Transcript(params.transcriptMax),
    ...(params.dshSessionId === undefined ? {} : { dshSessionId: params.dshSessionId }),
    ...(params.delegatedChild === true ? { delegatedChild: true as const } : {}),
    ...(params.hidden === true ? { hidden: true as const } : {}),
    ...(params.alignSpawnCwd === true ? { alignSpawnCwd: true as const } : {}),
    ...(params.creditTotal === undefined ? {} : { creditTotal: params.creditTotal }),
    ...(modes !== undefined ? { modes } : {}),
    ...(usableConfigOptions(params.configOptions) ? { configOptions: params.configOptions } : {}),
  }
}

/** Rebuild the parked hidden advisor record kept by a previous host process. */
export function buildRestoredHiddenSession(params: {
  sessionId: string
  acpSessionId: string
  agentId: string
  cwd: string
  transcriptMax: number
}): LiveSession {
  return {
    sessionId: params.sessionId,
    agentId: params.agentId,
    acpSessionId: params.acpSessionId,
    cwd: params.cwd,
    running: false,
    turnSeq: 0,
    ...freshSessionFacts(),
    lastAgentActivityAt: Date.now(),
    activeToolCalls: new Set(),
    transcript: new Transcript(params.transcriptMax),
    hasHistory: true,
    hidden: true,
    alignSpawnCwd: true,
  }
}


/** One `session/new` creation through the connection's current protocol. */
export interface SessionOpenHost {
  readonly def: AcpAgentDef
  readonly scope: BridgeScope
  readonly conn: () => ClientConnection | undefined
  readonly initResult: InitializeResponse | undefined
  readonly interopMcp?: InteropMcpBridgeSeam
  readonly transcriptMax: number
  readonly withStartupTimeout: <T>(request: Promise<T>, what: string) => Promise<T>
  readonly mcpServersForSession: (interop?: InteropMcpLiveTarget) => McpServer[]
  readonly onCatalog?: (agentId: string, configOptions: unknown, shapeOnly?: boolean, modes?: SessionView['modes']) => void
  readonly registerLiveSession: (session: LiveSession) => void
}

export async function openAcpSession(
  host: SessionOpenHost,
  cwd: string | undefined,
  extraRoots: readonly string[],
  sessionMeta?: { dshSessionId?: string; delegatedChild?: boolean; hidden?: boolean; alignSpawnCwd?: boolean },
): Promise<LiveSession> {
  const conn = host.conn()
  if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
  const resolved = resolveSessionCwd(host.def, cwd, p => realpathSync(p), extraRoots)
  const { target: interopTarget, issuedTokenHash } = await prepareRootInteropMcp(
    host.def, host.scope, host.initResult, host.interopMcp, sessionMeta?.dshSessionId, sessionMeta?.delegatedChild,
  )
  try {
    const result = await host.withStartupTimeout(
      conn.agent.request(methods.agent.session.new, { cwd: resolved, mcpServers: host.mcpServersForSession(interopTarget) }),
      'session/new',
    )
    const session = buildNewLiveSession({
      agentId: host.def.id,
      acpSessionId: result.sessionId,
      cwd: resolved,
      transcriptMax: host.transcriptMax,
      modes: result.modes,
      configOptions: result.configOptions,
      dshSessionId: sessionMeta?.dshSessionId,
      delegatedChild: sessionMeta?.delegatedChild,
      hidden: sessionMeta?.hidden,
      alignSpawnCwd: sessionMeta?.alignSpawnCwd,
      creditTotal: 0,
    })
    // An empty `configOptions` answer is a non-answer — see `usableConfigOptions`
    // — but a modes-only answer (Doubao) still teaches the catalog its
    // permission list.
    if (host.onCatalog !== undefined && (usableConfigOptions(result.configOptions) || session.modes !== undefined)) {
      host.onCatalog(host.def.id, result.configOptions, undefined, session.modes)
    }
    host.registerLiveSession(session)
    return session
  } catch (error) {
    if (issuedTokenHash !== undefined) host.interopMcp?.revokeTokenHash(issuedTokenHash)
    throw error
  }
}

function raceNonDestructiveTimeout<T>(request: Promise<T>, timeoutMs: number): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ timedOut: true }>(resolve => {
    timer = setTimeout(() => { resolve({ timedOut: true }) }, timeoutMs)
    timer.unref?.()
  })
  return Promise.race([
    request.then(value => ({ timedOut: false as const, value })),
    timeout,
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
    void request.catch(() => { /* ignored after timeout */ })
  })
}

/**
 * Switch a throwaway probe session through `targets` to collect each model's
 * `thought_level` shape within a bounded per-model and total time budget.
 * Never kills the connection on timeout or error: unprobed models are counted
 * as skipped so the model catalog itself still succeeds.
 */
async function sweepModelThoughtOptions(
  host: ProbeConfigOptionsHost,
  conn: ClientConnection,
  sessionId: string,
  initialConfigOptions: unknown[],
  request: ProbeConfigOptionsRequest,
): Promise<ProbeThoughtSweepResult | undefined> {
  if (request.selectSweepModels === undefined) return undefined
  if (!usableConfigOptions(initialConfigOptions)) return undefined
  if (!hasUnambiguousModelSelector(initialConfigOptions)) return undefined
  const selector = parseCatalogOptions(initialConfigOptions).model
  if (selector === undefined) return undefined
  const rawTargets = request.selectSweepModels(initialConfigOptions)
  const targets: string[] = []
  const seen = new Set<string>()
  for (const model of rawTargets) {
    if (typeof model !== 'string' || model === '' || seen.has(model)) continue
    seen.add(model)
    targets.push(model)
  }
  if (targets.length === 0) return undefined

  const totalBudgetMs = Math.max(0, request.totalBudgetMs ?? PROBE_THOUGHT_TOTAL_BUDGET_MS)
  const perModelTimeoutMs = Math.max(1, request.perModelTimeoutMs ?? PROBE_THOUGHT_PER_MODEL_TIMEOUT_MS)
  const startedAt = Date.now()
  const observations: ProbeThoughtObservation[] = []
  let probed = 0
  let skipped = 0
  let truncated = false
  let consecutiveTimeouts = 0

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]!
    // The session's initial model is already captured in `initialConfigOptions`.
    if (target === selector.currentValue) {
      probed += 1
      continue
    }
    if (host.conn() !== conn) {
      truncated = true
      skipped += targets.length - i
      break
    }
    const remainingMs = totalBudgetMs - (Date.now() - startedAt)
    if (remainingMs <= 0) {
      truncated = true
      skipped += targets.length - i
      break
    }
    try {
      const raced = await raceNonDestructiveTimeout(
        conn.agent.request(methods.agent.session.setConfigOption, {
          sessionId,
          configId: selector.configId,
          value: target,
        }) as Promise<{ configOptions?: unknown }>,
        Math.min(perModelTimeoutMs, remainingMs),
      )
      if (raced.timedOut) {
        consecutiveTimeouts += 1
        skipped += 1
        if (consecutiveTimeouts >= PROBE_THOUGHT_MAX_CONSECUTIVE_TIMEOUTS) {
          truncated = true
          skipped += targets.length - i - 1
          break
        }
        continue
      }
      consecutiveTimeouts = 0
      const nextOptions = raced.value?.configOptions
      if (!usableConfigOptions(nextOptions)) {
        skipped += 1
        continue
      }
      if (parseCatalogOptions(nextOptions).model?.currentValue !== target) {
        skipped += 1
        continue
      }
      observations.push({ model: target, configOptions: nextOptions })
      probed += 1
    } catch {
      consecutiveTimeouts = 0
      skipped += 1
      if (host.conn() !== conn) {
        truncated = true
        skipped += targets.length - i - 1
        break
      }
    }
  }
  return { observations, total: targets.length, probed, skipped, truncated }
}

/**
 * Core body of `AgentBridge.probeConfigOptions`. The caller owns
 * `pendingProbes` tracking and `touch()` around this call so `session/close`
 * finishes before the idle counter drops.
 */
export async function runProbeConfigOptions(
  host: ProbeConfigOptionsHost,
  model?: string,
  options?: ProbeConfigOptionsRequest,
): Promise<unknown[]> {
  let probeSession: string | undefined
  try {
    await host.ensureReady()
    const conn = host.conn()
    if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
    const resolved = resolveSessionCwd(host.def, undefined, p => realpathSync(p))
    // Snapshot BEFORE `session/new` so a catalog push racing the response is seen.
    // Only CodeBuddy's full catalog comes from its versioned disk cache first and
    // pushes the remote refresh later; other agents keep their immediate probe.
    const updates = model === undefined && isCodeBuddyCommand(host.def) ? host.probeConfigUpdates : undefined
    const revisionMark = updates?.currentRevision() ?? 0
    const result = await host.withStartupTimeout(
      conn.agent.request(methods.agent.session.new, { cwd: resolved, mcpServers: host.mcpServersForSession() }),
      'session/new',
    )
    probeSession = result.sessionId
    // `model` asks for ONE model's option set (the thought card's fetch).
    let configOptions: unknown = result.configOptions
    const selector = model === undefined ? undefined : parseCatalogOptions(configOptions).model
    if (model !== undefined) {
      if (selector === undefined || (selector.choices.length > 0 && !selector.choices.some(choice => choice.value === model))) {
        throw new AcpError('unknown_model', `acp: agent "${host.def.id}" does not offer model "${model}"`)
      }
      if (selector.currentValue !== model) {
        const answer = await host.withStartupTimeout(
          conn.agent.request(methods.agent.session.setConfigOption, { sessionId: result.sessionId, configId: selector.configId, value: model }),
          'session/set_config_option',
        ) as { configOptions?: unknown }
        if (usableConfigOptions(answer.configOptions)) configOptions = answer.configOptions
      }
    }
    // CodeBuddy can answer `session/new` from its versioned disk cache and push
    // the remote-refreshed catalog via `config_option_update` moments later.
    // Give that push a short bounded window before closing the throwaway session.
    if (updates !== undefined) {
      const initial = Array.isArray(configOptions) ? configOptions : []
      const abort = new AbortController()
      void conn.closed.then(() => abort.abort(), () => abort.abort())
      configOptions = await updates.waitForUpdate(probeSession, initial, revisionMark, {}, abort.signal)
    }
    if (host.conn() !== conn) throw new AcpError('agent_unreachable', 'acp: connection closed during model catalog probe')
    const initialOptions = Array.isArray(configOptions) ? configOptions : []
    if (model === undefined) options?.onModes?.(sessionModesFromAnswer(result.modes, result.configOptions))
    if (model === undefined && options?.selectSweepModels !== undefined) {
      const sweep = await sweepModelThoughtOptions(host, conn, probeSession, initialOptions, options)
      if (sweep !== undefined) options.onThoughtSweep?.(sweep)
    }
    return initialOptions
  } finally {
    if (probeSession !== undefined) {
      const closing = host.conn()?.agent.request(methods.agent.session.close, { sessionId: probeSession }).catch(() => { /* optional capability */ })
      if (closing !== undefined) {
        // Bound graceful close without killing a shared connection: a wedged
        // agent must not block this agent's serialized probe queue forever.
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          closing,
          new Promise<void>(resolve => { timer = setTimeout(resolve, SESSION_CLOSE_TIMEOUT_MS) }),
        ]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
      }
    }
  }
}

/**
 * Synchronous pre-flight checks for `session/fork`, run before incrementing
 * `pendingForks`.
 */
export function validateForkTarget(
  def: AcpAgentDef,
  scope: BridgeScope,
  initResult: InitializeResponse | undefined,
  conn: ClientConnection | undefined,
  parentCwd: string,
): { conn: ClientConnection; resolved: string } {
  // Isolated per-conversation processes (A1, `allowChatDelegate`, or
  // delegated `child` scopes) cannot share one connection for `session/fork`.
  if (isSingleSessionProtocolAgent(def) || def.allowChatDelegate === true || scope.kind !== 'agent') {
    throw new AcpError('fork_unsupported', `acp: agent "${def.id}" runs one process per conversation and cannot fork`)
  }
  if (initResult?.agentCapabilities?.sessionCapabilities?.fork == null) {
    throw new AcpError('fork_unsupported', `acp: agent "${def.id}" does not advertise the session/fork capability`)
  }
  if (conn === undefined) throw new AcpError('agent_unreachable', 'acp: connection is not open')
  // The child runs where the parent runs: its cwd is the parent's already
  // validated workspace, re-trusted as its own extra root (the same minimal
  // trust `resolveSessionCwd` applied when the parent was created — never
  // the agent's configured sandbox cwd, which is not where the conversation
  // lives).
  const resolved = resolveSessionCwd(def, parentCwd, p => realpathSync(p), [parentCwd])
  return { conn, resolved }
}

/**
 * Core body of `AgentBridge.forkSession`. The caller validates via
 * {@link validateForkTarget} and owns `pendingForks` tracking + `touch()`.
 */
export async function runForkSession(
  host: ForkSessionHost,
  parent: LiveSession,
  dshSessionId: string,
  resolved: string,
): Promise<LiveSession> {
  const result = await host.withStartupTimeout(
    host.conn.agent.request(methods.agent.session.fork, {
      sessionId: parent.acpSessionId,
      cwd: resolved,
      mcpServers: host.mcpServersForSession(),
    }),
    'session/fork',
  )
  // A fork answer that names the parent (or any session already routed on
  // this connection) would interleave the parent's updates, asks and
  // permission cards into the child — refuse it rather than register it.
  if (typeof result.sessionId !== 'string' || result.sessionId === '') {
    throw new AcpError('fork_failed', 'acp: session/fork returned no session id')
  }
  if (result.sessionId === parent.acpSessionId || host.hasAcpSession(result.sessionId)) {
    throw new AcpError('fork_id_conflict', 'acp: session/fork returned an id that already exists on this connection')
  }
  const session = buildNewLiveSession({
    agentId: host.def.id,
    acpSessionId: result.sessionId,
    cwd: resolved,
    transcriptMax: host.transcriptMax,
    modes: result.modes,
    configOptions: result.configOptions,
    dshSessionId,
    // A fork continues in the same directory, so it carries the child's
    // process-directory rule (see `LiveSession.delegatedChild`).
    delegatedChild: parent.delegatedChild,
    // Inherit the parent's baseline: a fork that carries parent history gets
    // the right first-turn delta; one whose ledger restarts at 0 rebases silently.
    creditTotal: parent.creditTotal,
  })
  host.registerLiveSession(session, result.configOptions)
  return session
}

export interface AcpClientHost {
  readonly def: AcpAgentDef
  readonly hub: EventHub
  readonly elicitations: ElicitationLedger
  readonly allowHiddenElicitations?: boolean
  readonly acpIndex: ReadonlyMap<string, LiveSession>
  readonly elicitationTimeoutMs: () => number
  readonly onSessionUpdate: (params: SessionNotification) => void
  readonly onPermissionRequest: (acpSessionId: string, toolCall: unknown, options: PermissionOption[], signal?: AbortSignal) => Promise<RequestPermissionResponse>
  /** ACP v2 only: control/subagent facts that never become parent transcript updates. */
  readonly onAcpV2Fact?: (acpSessionId: string, update: unknown) => void
  /** ACP v2 only: pushed `quota/status_update` notifications. */
  readonly onAcpV2Quota?: (params: unknown) => void
  readonly touch: () => void
  readonly sessionWorkspace?: () => SessionWorkspaceResolver | undefined
}

/** Wire ACP client notification and request handlers onto a fresh `client()` builder. */
export function buildAcpClient(host: AcpClientHost, writeTextFile: boolean) {
  // Built-in ACP v2 presets (qoder-acp / qoder-cn-acp) and v2-negotiated agents
  // speak the draft ACP v2 wire; every other agent keeps the stable v1 connection.
  if (isAcpV2Agent(host.def)) return buildAcpV2App({ ...host, onAcpV2Quota: host.onAcpV2Quota ?? (params => { emitAcpV2Quota(host.hub, host.def.id, params) }) })
  const app = client({ name: 'dsh-ntr' })
    .onNotification(methods.client.session.update, ctx => {
      host.onSessionUpdate(ctx.params)
    })
    .onRequest(methods.client.session.requestPermission, async ctx => {
      return host.onPermissionRequest(ctx.params.sessionId, ctx.params.toolCall, ctx.params.options, ctx.signal)
    })
    .onRequest(methods.client.elicitation.create, async ctx => {
      return handleBridgeElicitationRequest({
        agentId: host.def.id,
        elicitationTimeoutMs: host.elicitationTimeoutMs(),
        hub: host.hub,
        elicitations: host.elicitations,
        ...(host.allowHiddenElicitations === true ? { allowHiddenElicitations: true } : {}),
        sessionByAcpId: id => host.acpIndex.get(id),
        touch: () => { host.touch() },
      }, ctx.params, ctx.signal)
    })
    .onRequest(methods.client.fs.readTextFile, async ctx => handleBridgeFsRead(host.def, host.acpIndex, ctx.params, host.sessionWorkspace?.()))
  if (writeTextFile) {
    app.onRequest(methods.client.fs.writeTextFile, async ctx => handleBridgeFsWrite(host.def, host.acpIndex, ctx.params, host.sessionWorkspace?.()))
  }
  return app
}

/**
 * Bound one agent-startup request (`initialize`, `session/new`, `session/load`).
 * On expiry, marks `attempt.timedOut` (when provided), calls `onTimeout` to tear
 * down the child, and rejects with `agent_timeout`.
 */
export function raceStartupTimeout<T>(
  request: Promise<T>,
  what: string,
  timeoutMs: number,
  agentId: string,
  stderrTail: readonly string[],
  onTimeout: () => void,
  attempt?: StartAttempt,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Marks THE attempt this start owns, not whatever `startAttempt`
      // points at when the timer fires: a late timer from an older start must
      // not make a fresh attempt read as timed out.
      if (attempt !== undefined) attempt.timedOut = true
      onTimeout()
      reject(new AcpError('agent_timeout', `acp: agent "${agentId}" did not answer ${what} within ${String(timeoutMs)}ms${stderrTail.length > 0 ? `; stderr: ${stderrTail.slice(-5).join(' | ')}` : ''}`))
    }, timeoutMs)
    timer.unref?.()
  })
  return Promise.race([request, timeout]).finally(() => {
    clearTimeout(timer)
    // The losing request may still reject when the child is torn down below.
    void request.catch(() => { /* already surfaced through the timeout path */ })
  })
}

/** Reset a parked session's turn/transcript/ambient state in place before `session/load`. */
export function resetSessionForResume(session: LiveSession, resolved: string, transcriptMax: number): void {
  // Replay arrives as brand-new updates, so the transcript restarts too;
  // seq keeps meaning "position in the current epoch". What the buffer held
  // is now the agent's to replay — remember that there IS history before
  // dropping it, or a failed resume parks an empty buffer back and the
  // view claims the conversation never happened.
  session.hasHistory = session.hasHistory === true || session.transcript.since(0).length > 0
  session.transcript = new Transcript(transcriptMax)
  session.cwd = resolved
  session.running = false
  markLive(session)
  // A resume is a fresh agent-side state: nothing from the dead process's
  // turn survives it, including the settle gate and the stall markers. A
  // background drain belonged to that process too.
  session.orphanPromptTurnSeq = undefined
  session.reclaimedTurnSeq = undefined
  session.activeToolCalls.clear()
  session.plan = undefined
  session.planToolCallIds?.clear()
  clearAmbientState(session)
  // `creditTotal` deliberately survives: it is the session-cumulative credit
  // ledger baseline, and the resumed agent session continues that history.
  session.lastAgentActivityAt = Date.now()
}
