/**
 * Agent definition administration: adding / replacing / deleting the persisted
 * agent registry entries, plus the save gate that decides whether a save may
 * interrupt a running turn.
 *
 * Two duties share the same generation bookkeeping, which is why they live
 * together:
 * - the process-lifetime delete tombstones and the delete / save generations
 *   that let an in-flight save notice a delete or a NEWER save before it
 *   writes;
 * - the save gate lifecycle (`AcpSaveGate`), its `save/*` state machine and
 *   the strict, staged `agents.json` write a save performs.
 *
 * The registry itself (`defsMap`), the bridge table and the process teardown
 * stay in `BridgeManager`: every capability arrives through
 * {@link AgentAdminHost}, so this module never imports `manager.ts` or
 * `bridge.ts`.
 */
import {
  AcpError,
  EventHub,
  agentSaveAction,
} from '../impl.ts'
import type {
  AcpAgentDef,
  AcpAuthRegion,
  ActiveTurnView,
  AgentInstallResult,
  AgentSaveMode,
  AgentSaveResult,
  AgentTestResult,
  AgentView,
  DetectedAgentInfo,
  SaveGateFlushResult,
  SaveGateStatus,
} from '../protocol.ts'
import { DEFAULT_MODE_MAX, DEFAULT_SAVE_GATE_TIMEOUT_MS, DOUBAO_CAPABILITY_COPY, DOUBAO_CAPABILITY_ERROR_CODE, isDoubaoCommand, sanitizeDoubaoAgentDef } from '../protocol.ts'
import type { AcpSaveGate } from '../save-gate.ts'
import { SaveGateAborted } from '../save-gate.ts'
import { AgentBridge, TEST_EXIT_GRACE_MS } from './agent-bridge.ts'
import { describeError } from './errors.ts'
import { detectHostAgents, installPlanForAgent, runAgentInstall, type ResolvedInstallPlan } from './process.ts'
import { ensureDefaultWorkspace } from './state-paths.ts'
import { classifyTestFailure } from './test-failure.ts'

/**
 * The manager capabilities this service leans on. Every member is a callback
 * or a getter so the service holds no reference to `BridgeManager` itself.
 *
 * Two members are deliberately composite, because the caller must never see a
 * half-applied step:
 * - {@link stopAgent} stops every live bridge AND drops the bare process slot
 *   in one guarded step (with no process it still handles the session records
 *   per `keepReleased`, which is what delete relies on);
 * - {@link removeDef} drops the definition AND every pointer into it (the
 *   persisted default, the request-path route bindings, the catalog / fork
 *   cache).
 */
export interface AgentAdminHost {
  /** The configured definition, or `undefined` when the registry does not own the id. */
  defOf(agentId: string): AcpAgentDef | undefined
  /** Every configured definition, in registry order (host-agent detection reads it). */
  defs(): AcpAgentDef[]
  /** Commit a definition into the registry (AFTER the strict file write landed). */
  replaceDef(def: AcpAgentDef): void
  /**
   * Remove the definition and every pointer into it: the settings default, the
   * route bindings that named it, and the catalog / fork-capability cache. The
   * order is fixed (definition, settings, routes, catalog) because the state
   * file is written immediately afterwards.
   */
  removeDef(agentId: string): void
  /** Whether any process slot exists for the agent (the save / delete stop guard). */
  hasBridge(agentId: string): boolean
  /**
   * Stop every live bridge of the agent and drop its bare process slot. With
   * no process there is nothing to tear down; the session records are still
   * handled per `keepReleased`, so a caller may fire it unconditionally.
   * `keepReleased` (default) spares the parked records (see
   * `BridgeRegistryService.stopAgent`); a delete passes `false` so the removed
   * agent cannot resurrect its contexts.
   */
  stopAgent(agentId: string, persist?: boolean, keepReleased?: boolean): Promise<void>
  /**
   * Write `agents.json`. `strict` is for a user-awaited save/delete: a failed
   * write throws `persist_failed` instead of staying silent. `staged` lands in
   * the file BEFORE the definition is committed to the registry.
   */
  persistAgents(strict?: boolean, staged?: AcpAgentDef): void
  /** The live ACP turns across every agent (the save gate's subject list). */
  activeTurnViews(): ActiveTurnView[]
  /** The pre-spawn view a save publishes: a throwaway bridge built WITHOUT the live tuning. */
  preSpawnView(def: AcpAgentDef): AgentView
  /** Announce a catalog change; `withStatus` republishes the agent status frame too. */
  publishCatalog(agentId: string, withStatus: boolean): void
  /**
   * Push the idle-release window to every live bridge again. Only a bridge
   * whose effective window moved re-arms (see `IdleReleaseService.applyDefault`),
   * which is how an in-place edit of one agent's own window goes live.
   */
  reapplyIdleRelease(): void
  /** Probe the agent's model catalog right after a save. */
  probeAgentModels(agentId: string): Promise<unknown>
  /** Revoke all active chat-interop caller tokens issued for `agentId`. */
  revokeInteropAgent?(agentId: string): void
  /** The host event stream every notice and status frame is published on. */
  readonly hub: EventHub
}

/** How much installer output the settings row shows (tail only). */
const INSTALL_LOG_LIMIT = 40

export class AgentAdminService {
  /**
   * Process-lifetime delete tombstones. `deleteAgent` records the id BEFORE it
   * awaits anything, so a save that is already running can notice the delete
   * after its own await and refuse to write the definition back. The value is
   * the delete generation: `deleteAgent` bumps it every time, and a save only
   * survives when the generation it captured still matches AND no tombstone
   * exists.
   *
   * There is deliberately no "recreate a deleted id" entry point: a same-id
   * re-import would have to remove the tombstone explicitly (and start a fresh
   * generation), which no caller does today. Clearing it on a plain save would
   * reopen exactly the resurrection race this map closes.
   */
  private readonly deletedAgentIds = new Set<string>()
  /** Delete generation per agent id; absent = never deleted in this process. */
  private readonly agentDeleteGenerations = new Map<string, number>()
  /**
   * Save generation per agent id. Every `saveAgent` call that will actually
   * write (direct / defer / force) bumps it BEFORE doing anything. An older
   * save already executing captures its generation at the start and refuses to
   * write once a newer save has bumped it: otherwise the older, slower write
   * could land last and silently replace the definition the user just saved.
   */
  private readonly agentSaveGenerations = new Map<string, number>()
  /** The host-entry save gate; absent in pure bridge tests. */
  private saveGate?: AcpSaveGate

  constructor(private readonly host: AgentAdminHost) {}

  async detectAgents(): Promise<DetectedAgentInfo[]> {
    return detectHostAgents(this.host.defs())
  }

  /**
   * Run one agent's install command, after the user confirmed it.
   *
   * The plan is resolved HERE, from the same presets the row displayed, so a
   * stale browser cannot execute a command the host never offered — and an
   * agent with no verified recipe is refused instead of guessed at. Output is
   * captured (bounded) because an `ok: false` without the vendor's own last
   * words is unactionable.
   */
  async installAgent(
    agentId: string,
    expectedCommand?: string,
    install: (plan: ResolvedInstallPlan, onLog: (line: string) => void) => Promise<void> = runAgentInstall,
  ): Promise<AgentInstallResult> {
    const plan = installPlanForAgent(agentId, this.host.defOf(agentId))
    if (plan === undefined) {
      throw new AcpError('unsupported', `acp: no verified install command for "${agentId}"`)
    }
    // What the user confirmed is what runs. A definition edited between the
    // detect and this call (a new npmPackage) resolves a DIFFERENT line, and
    // silently running it would install something nobody approved.
    if (expectedCommand !== undefined && expectedCommand !== plan.command) {
      throw new AcpError('bad_payload', 'acp: the install command changed since it was shown; review it again')
    }
    // Replacing the binary under a live process is how Windows ends up with
    // EBUSY and a half-updated install; the agent restarts on its next message.
    if (this.host.hasBridge(agentId)) {
      throw new AcpError('agent_running', `acp: agent "${agentId}" is running; stop it before installing`)
    }
    const log: string[] = []
    const onLog = (line: string): void => {
      log.push(line)
      if (log.length > INSTALL_LOG_LIMIT) log.shift()
    }
    try {
      await install(plan, onLog)
      return { ok: true, command: plan.command, log }
    } catch (error) {
      return { ok: false, command: plan.command, log, error: describeError(error) }
    }
  }

  /**
   * True once `deleteAgent` ran for this id in this process. The tombstone
   * lives for the process lifetime (see `deletedAgentIds`), so a stale save
   * snapshot and a fresh explicit save are both refused.
   */
  isAgentDeleted(agentId: string): boolean {
    return this.deletedAgentIds.has(agentId)
  }

  private agentDeleteGeneration(agentId: string): number {
    return this.agentDeleteGenerations.get(agentId) ?? 0
  }

  private agentSaveGeneration(agentId: string): number {
    return this.agentSaveGenerations.get(agentId) ?? 0
  }

  /** Start a new save generation; returns the number this call owns. */
  private nextAgentSaveGeneration(agentId: string): number {
    const generation = this.agentSaveGeneration(agentId) + 1
    this.agentSaveGenerations.set(agentId, generation)
    return generation
  }

  /**
   * Abort a save whose captured delete/save generation no longer matches, or
   * whose id has a delete tombstone. Runs after every await in `saveAgentNow`,
   * so either a delete or a NEWER save that landed while this one was
   * executing wins over the definition it raced.
   * Throwing {@link SaveGateAborted} makes the gate settle `cancelled` (no
   * failure banner, no retryable entry) instead of `failed`.
   */
  private assertAgentSaveCurrent(agentId: string, saveGeneration: number, deleteGeneration: number): void {
    if (
      !this.isAgentDeleted(agentId)
      && this.agentDeleteGeneration(agentId) === deleteGeneration
      && this.agentSaveGeneration(agentId) === saveGeneration
    ) return
    throw new SaveGateAborted(`acp: agent "${agentId}" was deleted or superseded while its save was in flight`)
  }

  /** Record a delete BEFORE awaiting the stop, so in-flight saves can see it. */
  private tombstoneAgent(agentId: string): void {
    this.deletedAgentIds.add(agentId)
    this.agentDeleteGenerations.set(agentId, this.agentDeleteGeneration(agentId) + 1)
  }

  async saveAgent(def: AcpAgentDef, mode: AgentSaveMode = 'direct'): Promise<AgentSaveResult> {
    // Doubao never receives an MCP server: drop whatever a stale form, an older
    // bundle or a script sent, BEFORE the gate captures the payload.
    def = sanitizeDoubaoAgentDef(def)
    // A deleted id never comes back through this entry point. Re-creating one
    // would need an explicit "recreate" gesture that clears the tombstone; no
    // such caller exists today, and a plain save must not reopen the race.
    if (this.isAgentDeleted(def.id)) {
      throw new AcpError('agent_deleted', `acp: agent "${def.id}" was deleted and cannot be saved again`)
    }
    // The host is the single authority for this save: callers that bypass the
    // panel (RPC, scripts) must not interrupt a turn implicitly. Only the two
    // explicit gestures (`defer` / `force`) change that outcome.
    //
    // Order matters: the target's active turns decide whether a force flush is
    // even relevant. Forcing a save on an IDLE agent must not drain unrelated
    // agents' queued writes.
    const label = `agent-save:${def.id}`
    const activeSessions = this.host.activeTurnViews().filter(view => view.agentId === def.id)
    const action = agentSaveAction(activeSessions, mode)
    if (activeSessions.length > 0 && mode === 'force') {
      // This call owns the definition from here on. The bump happens BEFORE
      // the cancel: an older save already executing must see it and abort at
      // its next await rather than land after the new definition.
      const saveGeneration = this.nextAgentSaveGeneration(def.id)
      // ONLY this agent's held snapshot is dropped. The user authorised the
      // interruption from THIS agent's dialog, so the gesture may not spend
      // that authorisation on other agents: their queued writes stay behind
      // the gate and run at the next idle boundary. The global gesture is
      // the separate `save/flush` -> `saveGateFlush()` entry, which still
      // force-flushes every label.
      this.saveGate?.cancel(label)
      return this.saveAgentDirectly(def, saveGeneration)
    }
    if (activeSessions.length > 0) {
      if (action === 'defer' && this.saveGate !== undefined) {
        // The gate supersedes an older queued save of the same label: the old
        // entry would write values this save has already replaced. The
        // generation this entry owns is captured NOW, so a still-executing
        // older save cannot win after this one is queued.
        const saveGeneration = this.nextAgentSaveGeneration(def.id)
        void this.saveGate.defer(label, () => this.saveAgentNow(def, saveGeneration)).then(outcome => {
          if (outcome.status === 'failed') {
            this.host.hub.broadcast({
              type: 'agent/notice',
              agentId: def.id,
              level: 'error',
              text: `acp: deferred agent save failed: ${outcome.message}`,
            })
          } else if (outcome.status === 'expired') {
            this.host.hub.broadcast({
              type: 'agent/notice',
              agentId: def.id,
              level: 'error',
              text: 'acp: deferred agent save expired; save it again',
            })
          }
          // `cancelled` is a silent terminal state: a newer save superseded
          // this entry, or the agent was deleted.
        }, error => {
          this.host.hub.broadcast({
            type: 'agent/notice',
            agentId: def.id,
            level: 'error',
            text: `acp: deferred agent save failed: ${describeError(error)}`,
          })
        })
        return { done: true, deferred: true }
      }
      // A confirm-only gesture never supersedes a running save: no newer
      // definition exists yet. The user's next explicit save does that.
      return { done: false, confirmationRequired: true, activeSessions }
    }
    // Idle target: this save is the current version, so a stale queued entry
    // for the same agent must not flush later and overwrite it. Bump the
    // generation BEFORE the write so an older in-flight save aborts at its
    // next await instead of landing after this definition.
    const saveGeneration = this.nextAgentSaveGeneration(def.id)
    this.saveGate?.cancel(label)
    return this.saveAgentDirectly(def, saveGeneration)
  }

  /**
   * A direct save has no gate entry to settle, so a subject-gone abort becomes
   * a benign `cancelled` RESULT. Rethrowing it here would turn a delete the
   * user just performed into a failed RPC and a failure banner. The deferred
   * path deliberately keeps `saveAgentNow` unwrapped: the gate needs the thrown
   * marker to settle the queued entry `cancelled` without recording an outcome.
   */
  private async saveAgentDirectly(def: AcpAgentDef, saveGeneration: number): Promise<AgentSaveResult> {
    try {
      return await this.saveAgentNow(def, saveGeneration)
    } catch (error) {
      if (error instanceof SaveGateAborted) return { done: true, cancelled: true }
      throw error
    }
  }

  /** The original save body: stop this agent's process, persist, then probe. */
  private async saveAgentNow(def: AcpAgentDef, saveGeneration: number): Promise<AgentSaveResult> {
    // Captured before the first await. A delete bumps the generation and adds
    // the tombstone, and a newer save bumps the save generation, so each check
    // below sees that specific competing gesture.
    const deleteGeneration = this.agentDeleteGeneration(def.id)
    this.assertAgentSaveCurrent(def.id, saveGeneration, deleteGeneration)
    // A queued payload predates per-agent opt-outs: an omitted key inherits a live explicit false.
    if (def.skillsMcpEnabled === undefined && this.host.defOf(def.id)?.skillsMcpEnabled === false) {
      def = { ...def, skillsMcpEnabled: false }
    }
    if (def.sharedMcpEnabled === undefined && this.host.defOf(def.id)?.sharedMcpEnabled === false) {
      def = { ...def, sharedMcpEnabled: false }
    }
    // Same rule for native-selector visibility: the lightweight RPC can run
    // while a save is queued, and an older browser bundle omits the field; an
    // omitted key inherits a live opt-in. Clearing it is the RPC's job.
    if (def.nativeVisible === undefined && this.host.defOf(def.id)?.nativeVisible === true) {
      def = { ...def, nativeVisible: true }
    }
    if (def.allowChatDelegate === undefined && this.host.defOf(def.id)?.allowChatDelegate === true) {
      def = { ...def, allowChatDelegate: true }
    }
    // Same rule for the default chat mode. The lightweight RPC is usable while
    // a save is queued, and an older browser bundle does not carry the field;
    // an omitted key inherits the live value. Clearing it is the RPC's job.
    const liveDefaultMode = this.host.defOf(def.id)?.defaultMode
    if (def.defaultMode === undefined && liveDefaultMode !== undefined) {
      def = { ...def, defaultMode: liveDefaultMode }
    }
    // The inheritance above can re-introduce `allowChatDelegate`; Doubao must
    // still go out without MCP (its command may also have just been edited to
    // `doubao`).
    def = sanitizeDoubaoAgentDef(def)
    const defaultWorkspace = ensureDefaultWorkspace()
    const resolvedCwd = def.cwd ?? defaultWorkspace
    // Deduplicated on purpose: the panel pre-fills the same path in several
    // fields, and the old fallback also appended `process.cwd()`, which handed
    // the agent the whole launch directory as an allowed root.
    const resolvedRoots = (def.allowedCwdRoots && def.allowedCwdRoots.length > 0)
      ? [...new Set(def.allowedCwdRoots)]
      : [...new Set([resolvedCwd, defaultWorkspace])]

    const resolvedDef: AcpAgentDef = {
      ...def,
      cwd: resolvedCwd,
      allowedCwdRoots: resolvedRoots,
    }

    // The save performs its own strict registry write below, so the stop must
    // not race it with a second best-effort one (`persist: false`). Only an
    // agent that still holds a process slot is stopped: an idle save must not
    // wait on a teardown microtask that never had anything to tear down.
    if (this.host.hasBridge(resolvedDef.id)) {
      await this.host.stopAgent(resolvedDef.id, false)
      // First await cleared: the user may have deleted this agent, or a newer
      // save may have started, while the process was stopping. Abort before
      // touching the registry or the file.
      this.assertAgentSaveCurrent(resolvedDef.id, saveGeneration, deleteGeneration)
    }

    // Second gate immediately before the two writes that make the save
    // observable: either a tombstone or a newer save recorded during any
    // earlier callback wins here.
    this.assertAgentSaveCurrent(resolvedDef.id, saveGeneration, deleteGeneration)
    // Strict + STAGED: the file lands first. `defsMap` only commits after a
    // successful write, so a failed disk write cannot leave memory naming a
    // definition the registry file does not have.
    this.host.persistAgents(true, resolvedDef)
    this.host.replaceDef(resolvedDef)
    this.host.hub.broadcast({
      type: 'agent/status',
      agentId: resolvedDef.id,
      state: 'stopped',
      agent: this.host.preSpawnView(resolvedDef),
    })
    // A save is user-initiated: probe the model catalog immediately so the ACP
    // seats fill in; a failing startup surfaces as a notice.
    void this.host.probeAgentModels(resolvedDef.id).catch((error: unknown) => {
      this.host.hub.broadcast({
        type: 'agent/notice',
        agentId: resolvedDef.id,
        level: 'error',
        text: `acp: model probe failed: ${describeError(error)}`,
      })
    })
    return { done: true }
  }

  /**
   * Lightweight model-visibility update: mutates the def in place (the live
   * bridge shares the same object, so nothing needs restarting), persists, and
   * republishes status. `undefined` DELETES the field, which is the
   * default-open state — every published model is offered. An explicit array,
   * including `[]`, is the user's narrowing: empty leaves only the agent's
   * base / currently-in-force row in the ACP seats.
   */
  async setExposedModels(agentId: string, exposedModels: readonly string[] | undefined): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (exposedModels === undefined) delete def.exposedModels
    else def.exposedModels = [...exposedModels]
    this.host.persistAgents()
    // The aggregate is the agent's state; the view rides along only when a
    // holder exists, exactly as this frame always did (no `error` field here).
    this.host.publishCatalog(agentId, true)
  }

  /**
   * Toggle auto-discovery of newly published models. Lightweight like
   * `setExposedModels`: the def is mutated in place (live bridges share the
   * object) and persisted; no process is restarted, and the current selection
   * is left exactly as it is. On is the default, so only the opt-out
   * (`false`) is written to the file.
   */
  async setAutoDiscoverModels(agentId: string, autoDiscoverModels: boolean): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (autoDiscoverModels) delete def.autoDiscoverModels
    else def.autoDiscoverModels = false
    this.host.persistAgents()
    this.host.publishCatalog(agentId, false)
  }

  /**
   * Toggle whether this agent's models are advertised in DSH's own model
   * catalog (the host's native selector, and every other plugin reading
   * `ctx.llm.listModels()`). Lightweight like {@link setAutoDiscoverModels}:
   * the def is mutated in place (live bridges share the object) and persisted;
   * no process is restarted.
   *
   * The mirror image of `setAutoDiscoverModels`: OFF is the default, so only
   * the explicit opt-in (`true`) is written to the file and turning it off
   * DELETES the key.
   */
  async setNativeVisible(agentId: string, nativeVisible: boolean): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    const previous = def.nativeVisible
    if (nativeVisible) def.nativeVisible = true
    else delete def.nativeVisible
    // STRICTLY persisted, like `setSkillsMcp`: the user is waiting on this
    // click, and answering "saved" while the next boot reads the old value would
    // leave the models visibly missing (or visibly leaking) after a restart. The
    // in-place edit is rolled back on failure, so no split state survives.
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previous === undefined) delete def.nativeVisible
      else def.nativeVisible = previous
      throw error
    }
    this.host.publishCatalog(agentId, false)
  }

  /**
   * Toggle whether root NTR chats on `agentId` may delegate work to other ACP
   * agents (`allowChatDelegate`). Mutated in place, strictly persisted (with
   * rollback on failure), revokes all existing caller tokens immediately when
   * turned off, and broadcasts `agent/exposure` via `publishCatalog`.
   *
   * Enabling is read only when a session is created (`session/new` /
   * `session/load`): an agent keeps MCP servers per PROCESS, so a chat that is
   * already running never gains `dsh-acp-subagents` mid-conversation. That is why
   * the settings copy promises new chats only — do not try to hot-attach.
   */
  async setChatDelegate(agentId: string, allowChatDelegate: boolean): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (allowChatDelegate && isDoubaoCommand(def)) {
      throw new AcpError(DOUBAO_CAPABILITY_ERROR_CODE, DOUBAO_CAPABILITY_COPY.chatDelegate.en)
    }
    const previous = def.allowChatDelegate
    if (allowChatDelegate) def.allowChatDelegate = true
    else delete def.allowChatDelegate
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previous === undefined) delete def.allowChatDelegate
      else def.allowChatDelegate = previous
      throw error
    }
    if (!allowChatDelegate) this.host.revokeInteropAgent?.(agentId)
    this.host.publishCatalog(agentId, true)
  }

  /**
   * Per-agent opt-out of the built-in `dsh-skills` MCP server (the master
   * switch stays a global setting; this one narrows it for ONE agent).
   *
   * Lightweight like `setExposedModels` — the definition is mutated in place,
   * which is the WHOLE hot-apply: every live bridge of the agent shares this
   * object and reads the flag when it assembles the next `session/new` /
   * `session/load` / probe / fork request, so nothing is restarted and no
   * running turn is touched. Only the explicit opt-out is written (`true`
   * clears the key), matching the field's "unset = on" contract.
   *
   * STRICTLY persisted, unlike `setExposedModels`: the user is waiting on this
   * click, so a missing state path or a failed write must fail the request
   * (`persist_failed`) instead of answering "saved" while the next boot reads
   * the old value. The in-place edit is rolled back on failure, so no split
   * state (memory says off, disk says on) survives the throw.
   */
  async setSkillsMcp(agentId: string, skillsMcpEnabled: boolean): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (skillsMcpEnabled && isDoubaoCommand(def)) {
      throw new AcpError(DOUBAO_CAPABILITY_ERROR_CODE, DOUBAO_CAPABILITY_COPY.skillsMcp.en)
    }
    const previous = def.skillsMcpEnabled
    if (skillsMcpEnabled) delete def.skillsMcpEnabled
    else def.skillsMcpEnabled = false
    try {
      this.host.persistAgents(true)
    } catch (error) {
      // The write did not land: restore the field the live bridges read, so the
      // next request keeps the old answer and the browser's rollback matches.
      if (previous === undefined) delete def.skillsMcpEnabled
      else def.skillsMcpEnabled = previous
      throw error
    }
    // Same frame set as `setExposedModels`: the agent's state is republished
    // and the browser patches its copy of the definition from `agent/exposure`.
    this.host.publishCatalog(agentId, true)
  }

  /** Per-agent opt-out from unified shared/host MCP servers (in-place, strict persist, no restart). */
  async setSharedMcp(agentId: string, sharedMcpEnabled: boolean): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (sharedMcpEnabled && isDoubaoCommand(def)) {
      throw new AcpError(DOUBAO_CAPABILITY_ERROR_CODE, DOUBAO_CAPABILITY_COPY.sharedMcp.en)
    }
    const previous = def.sharedMcpEnabled
    if (sharedMcpEnabled) delete def.sharedMcpEnabled
    else def.sharedMcpEnabled = false
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previous === undefined) delete def.sharedMcpEnabled
      else def.sharedMcpEnabled = previous
      throw error
    }
    this.host.publishCatalog(agentId, true)
  }

  /**
   * Set (or clear, with `undefined` / a blank string) the mode a NEW chat
   * conversation starts on. In-place and strictly persisted, exactly like
   * `setSkillsMcp`: the whole hot-apply is the mutated definition, which every
   * live bridge shares and the next `session/new` reads, so nothing restarts.
   * Existing conversations keep their recorded picks; this value is a fallback
   * for conversations that never picked one.
   */
  async setDefaultMode(agentId: string, defaultMode?: string): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    const normalized = defaultMode === undefined || defaultMode.trim() === '' ? undefined : defaultMode.trim()
    if (normalized !== undefined && normalized.length > DEFAULT_MODE_MAX) {
      throw new AcpError('bad_payload', `acp: defaultMode must be at most ${String(DEFAULT_MODE_MAX)} chars`)
    }
    const previous = def.defaultMode
    if (normalized === undefined) delete def.defaultMode
    else def.defaultMode = normalized
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previous === undefined) delete def.defaultMode
      else def.defaultMode = previous
      throw error
    }
    this.host.publishCatalog(agentId, true)
  }

  /**
   * Drop the agent's own idle-release window (`AcpAgentDef.idleTimeoutMs`) so
   * the settings page's global window governs it again. In-place and strictly
   * persisted, exactly like `setDefaultMode`, and HOT: the running bridges
   * share the mutated definition and re-arm on the global window. Never
   * `agent/save` — that would close every live session of the agent just to
   * change a timer.
   */
  async clearIdleTimeout(agentId: string): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    const previous = def.idleTimeoutMs
    delete def.idleTimeoutMs
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previous !== undefined) def.idleTimeoutMs = previous
      throw error
    }
    this.host.reapplyIdleRelease()
    this.host.publishCatalog(agentId, true)
  }

  /**
   * Set (or clear, with `undefined` / a blank string) which RELEASE of this
   * agent's own service the login panel treats as the default one. In-place and
   * strictly persisted, exactly like `setDefaultMode`: the whole hot-apply is
   * the mutated definition, and no process restarts, no session is touched and
   * `agent/save` (which kills every live session) is never involved.
   *
   * This is presentation state (`AcpAgentDef.region`) — it groups login
   * buttons and changes nothing the host runs — so an unknown value is refused
   * here rather than coerced: a silently-dropped "intl" would look like the
   * toggle did nothing.
   */
  async setRegion(agentId: string, region?: AcpAuthRegion): Promise<void> {
    const def = this.host.defOf(agentId)
    if (def === undefined) throw new AcpError('unknown_agent', `acp: agent "${agentId}" is not configured`)
    if (region !== undefined && region !== 'cn' && region !== 'intl') {
      throw new AcpError('bad_payload', 'acp: region must be "cn" or "intl"')
    }
    const previous = def.region
    if (region === undefined) delete def.region
    else def.region = region
    try {
      this.host.persistAgents(true)
    } catch (error) {
      if (previous === undefined) delete def.region
      else def.region = previous
      throw error
    }
    this.host.publishCatalog(agentId, true)
  }

  async deleteAgent(agentId: string): Promise<void> {
    // Tombstone FIRST, before any await: a save that is already past its
    // generation check must see the delete when it resumes, and every later
    // save of this id is refused outright.
    this.tombstoneAgent(agentId)
    // Drop the agent's held save BEFORE stopping it: stopping ends its turns,
    // and a deferred snapshot flushing afterwards would write the definition
    // straight back into `agents.json` (the deleted agent would come back).
    this.saveGate?.cancel(`agent-save:${agentId}`)
    // This method performs its own strict registry write below. `keepReleased:
    // false` drops the parked rows too: the agent is gone, and leaving them
    // would hand their contexts back the moment the same id is added again.
    await this.host.stopAgent(agentId, false, false)
    // Definition AND every pointer into it: the persisted default, the route
    // bindings and the catalog / fork cache, in that order.
    this.host.removeDef(agentId)
    // Strict: the delete must not report success when the registry still names
    // the agent. The tombstone and the in-memory deletion stay in place even
    // when this throws, so nothing resurrects it inside this process; the RPC
    // failure tells the user the file needs another attempt.
    this.host.persistAgents(true)
    this.host.hub.broadcast({
      type: 'agent/status',
      agentId,
      state: 'stopped',
    })
  }

  /**
   * Spawn a throwaway agent process from raw form values and run the ACP
   * handshake against it. The bridge is never registered in `defsMap` /
   * `bridges` and broadcasts on a private hub with no sinks, so a test cannot
   * touch persisted config, real sessions, or the browser event stream. The
   * process is torn down in every outcome.
   */
  async testAgent(def: AcpAgentDef): Promise<AgentTestResult> {
    const bridge = new AgentBridge(def, new EventHub(), 50, () => {})
    const startedAt = Date.now()
    try {
      await bridge.ensureReady()
      const info = bridge.initResult?.agentInfo
      return {
        ok: true,
        ...(info
          ? { agentInfo: { name: info.name, title: info.title ?? undefined, version: info.version } }
          : {}),
        durationMs: Date.now() - startedAt,
        stderr: [...bridge.stderrTail],
      }
    } catch (error) {
      // The child's exit may still be in flight when the handshake failure is
      // reported (see `awaitStartChildExit`): give it a bounded moment so the
      // verdict can carry the exit code.
      await bridge.awaitStartChildExit(TEST_EXIT_GRACE_MS)
      // The failure is reported as FACTS, not only as the SDK's sentence: every
      // spawn failure rejects the pending `initialize` with the same
      // "ACP connection closed", which cannot tell "the agent is not installed"
      // from "the launch command is wrong". The browser writes the sentence from
      // `failure`; `error` stays for the raw text.
      const attempt = bridge.startAttempt
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        failure: classifyTestFailure(attempt),
        ...(attempt === undefined
          ? {}
          : {
            command: attempt.command,
            ...(attempt.executablePath === undefined ? {} : { executablePath: attempt.executablePath }),
            installTried: attempt.installTried,
            ...(attempt.spawnError === undefined ? {} : { spawnError: attempt.spawnError }),
            ...(attempt.exit === undefined ? {} : { exit: attempt.exit }),
          }),
        durationMs: Date.now() - startedAt,
        stderr: [...bridge.stderrTail],
      }
    } finally {
      await bridge.stop().catch(() => { /* already torn down by the failure path */ })
    }
  }

  /**
   * Wire the profile-save gate (host entry only). The gate is exposed as the
   * `acpSaveGate` Cordis service so `dsh-settings` / `dsh-hmr` can ask before
   * they write or replace the plugin; absent in pure bridge tests, where the
   * RPC surface answers "always save now".
   */
  setSaveGate(gate?: AcpSaveGate): void {
    this.saveGate = gate
  }

  /** Current gate state; the RPC/SSE surface and the settings page read it. */
  saveGateStatus(): SaveGateStatus {
    return this.saveGate?.status() ?? {
      // No gate wired: this is the same synthetic idle snapshot
      // `emptySaveGateStatus` answers, and it must not claim gate availability.
      gateAvailable: false,
      canSave: true,
      activeTurns: 0,
      activeSessions: [],
      pending: [],
      timeoutMs: DEFAULT_SAVE_GATE_TIMEOUT_MS,
    }
  }

  /**
   * Global explicit "强制保存": execute EVERY queued write now.
   *
   * This is the only caller of {@link AcpSaveGate.forceFlush}. A per-agent
   * `agent/save` with `mode: 'force'` deliberately does NOT come here: that
   * gesture was approved from one agent's dialog and may only drop that
   * agent's own held write.
   */
  async saveGateFlush(): Promise<SaveGateFlushResult> {
    return this.saveGate?.forceFlush() ?? { saved: 0, expired: 0, failed: 0 }
  }

  /** Cancel one label's held write (the settings form's "I kept editing" path). */
  saveGateCancel(label: string): number {
    return this.saveGate?.cancel(label) ?? 0
  }

  /** Re-run a failed/expired held write (the failure banner's retry gesture). */
  saveGateRetry(label: string): boolean {
    return this.saveGate?.retry(label) ?? false
  }

  /** Host query: wait bounded for the ACP plane to become idle. */
  async saveGateWaitIdle(timeoutMs?: number): Promise<boolean> {
    return this.saveGate?.waitForIdle(timeoutMs) ?? true
  }
}
