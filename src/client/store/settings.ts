/**
 * The settings page's preference writes, lifted out of `AcpStore` (split plan
 * P3b): the agent-tag halo, the `[NTR]` title prefix, the approval deadlines
 * (window, expiry mode, reset) and the idle-release window.
 *
 * Two shapes share this cluster because they share one contract: an optimistic
 * local write for the click, then the host answer — the SAME route reports the
 * value now in force — as the authority. A failure restores the previous view
 * and flashes the notice.
 *
 * The service never imports the facade: `call` / `mutate` / the snapshot and
 * `flashError` arrive through {@link SettingsHost}, so the broadcast and merge
 * timing of every write is exactly the store's.
 */

import type {
  AcpDelegateAgentDefaults,
  AcpDelegateSettings,
  AcpHeroBackdrop,
  AcpSharedMcpSettings,
  AcpTagHalo,
  ApprovalDeadlinesResult,
  ApprovalDeadlinesSetPayload,
  DelegateResult,
  DelegateSetPayload,
  DelegateSettingKey,
  IdleReleaseResult,
  IdleReleaseSetPayload,
  PermissionTimeoutMode,
  QuestionTimeoutMode,
  SessionTitlePrefixMode,
  SessionTitlePrefixResult,
  SharedMcpResult,
  SharedMcpSetPayload,
  SkillsMcpResult,
} from '../../protocol.ts'
import {
  DEFAULT_DELEGATE_GUIDANCE,
  DEFAULT_SESSION_TITLE_PREFIX_MODE,
  isValidTitleShortNameKey,
  normalizeSessionTitlePrefixMode,
  normalizeTitleShortName,
  normalizeTitleShortNames,
  resolveTitlePrefixMode,
} from '../../protocol.ts'
import type { UiState } from './state.ts'

/**
 * The built-in baseline a delegate reset falls back to OPTIMISTICALLY when the
 * config file names no value for the key. `timeoutMs` mirrors the built-in
 * global background-task long window (40 minutes); the host-reported
 * `defaultTimeoutMs` is the authority and corrects this placeholder on the
 * write's answer — the same optimistic-then-authority split the idle-release
 * card keeps. `defaultAgent` resets to "follow the global default" (undefined)
 * and `agentDefaults` to "no per-agent overrides" ({}); both keys must be
 * PRESENT here so the baseline spread clears the running override before the
 * config file's value (if any) lands on top. `agentOrder` has the same
 * "no custom order" baseline (undefined): the registry order decides again.
 */
export const DELEGATE_DEFAULTS: Pick<AcpDelegateSettings, DelegateSettingKey> = {
  guidance: DEFAULT_DELEGATE_GUIDANCE,
  timeoutMs: 2_400_000,
  defaultAgent: undefined,
  agentDefaults: {},
  agentOrder: undefined,
}

/**
 * Reset one key optimistically to the baseline the reset restores.
 *
 * A key the baseline has NO value for is DELETED rather than assigned
 * `undefined`. The settings view is a plain object that gets spread
 * (`{ ...previous, … }`) and compared against the host answer, so a lingering
 * `key: undefined` survives `Object.hasOwn` / `'key' in view` while reading as
 * absent everywhere else — the reset would invent a key the host never
 * reports. `defaultAgent` is exactly that case (its baseline is "follow the
 * global default", i.e. no override); `guidance` / `timeoutMs` /
 * `agentDefaults` always have a baseline value and take the assignment branch.
 */
function resetDelegateKey<K extends DelegateSettingKey>(next: AcpDelegateSettings, key: K, baseline: AcpDelegateSettings): void {
  if (key === 'agentOrder') {
    const order = baseline.agentOrder
    if (order === undefined) delete next.agentOrder
    else next.agentOrder = [...order]
    return
  }
  if (baseline[key] === undefined) delete next[key]
  else next[key] = baseline[key]
}

/**
 * Optimistic merge of the per-agent delegation overrides: each named entry
 * REPLACES that agent's whole entry — `{}` is a valid all-default override
 * that shadows the baseline — and a `null` entry deletes it so the baseline
 * decides again (the `ui/delegate-set` contract). Absent keys keep their value.
 * The result may be an empty map; the view builder then drops the key entirely
 * (the host reports no `agentDefaults` key for an empty map).
 */
export function mergeDelegateAgentDefaults(
  current: Record<string, AcpDelegateAgentDefaults> | undefined,
  patch: Record<string, AcpDelegateAgentDefaults | null>,
): Record<string, AcpDelegateAgentDefaults> {
  const next = { ...current }
  for (const [agentId, entry] of Object.entries(patch)) {
    if (entry === null) delete next[agentId]
    else next[agentId] = entry
  }
  return next
}

/**
 * Apply one delegate patch to a view, for the optimistic projection. Pure so
 * the same rules rebuild the view after each queued host answer/failure.
 */
function applyDelegateSettingsPatch(previous: AcpDelegateSettings, payload: DelegateSetPayload): AcpDelegateSettings {
  const next: AcpDelegateSettings = {
    ...previous,
    ...(payload.guidance === undefined ? {} : { guidance: payload.guidance }),
    ...(payload.timeoutMs === undefined ? {} : { timeoutMs: payload.timeoutMs }),
    ...(payload.defaultAgent === undefined ? {} : { defaultAgent: payload.defaultAgent }),
    ...(payload.agentOrder === undefined ? {} : { agentOrder: [...payload.agentOrder] }),
    ...(payload.agentDefaults === undefined
      ? {}
      : { agentDefaults: mergeDelegateAgentDefaults(previous.agentDefaults, payload.agentDefaults) }),
  }
  // The baseline a reset restores: the config file's value where it names one,
  // else the built-in default.
  const baseline: AcpDelegateSettings = { ...previous, ...DELEGATE_DEFAULTS, ...previous.configured }
  for (const key of payload.reset ?? []) resetDelegateKey(next, key, baseline)
  // Empty-map hygiene, mirroring the host view: a map with no entries is NO key
  // (`delegateSettingsView` omits it), so deleting the last entry — or resetting
  // to a baseline that names none — must not leave an `agentDefaults: {}` the
  // host would never report. A stored `{}` ENTRY is a valid all-default override.
  if (next.agentDefaults !== undefined && Object.keys(next.agentDefaults).length === 0) delete next.agentDefaults
  if (next.agentOrder !== undefined && next.agentOrder.length === 0) delete next.agentOrder
  // The「当前：X」display fact is derived from the override it names; keep it
  // consistent with the optimistic defaultAgent (the host answer stays the
  // authority). Only recompute when this write touches that axis.
  if (payload.defaultAgent !== undefined || (payload.reset ?? []).includes('defaultAgent')) {
    next.resolvedDefaultAgent = next.defaultAgent ?? next.globalDefaultAgent
  }
  return next
}

/** What the settings service needs from the store, injected. */
export interface SettingsHost {
  /** The `/acp` RPC face (the store's own `call`, code-preserving errors included). */
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  /** Commit one snapshot patch and notify listeners — the store's single writer. */
  mutate(patch: Partial<UiState>): void
  /** The current snapshot (reads only). */
  state(): UiState
  /** Surface an action failure in the settings page's notice line. */
  flashError(error: unknown): void
}

/**
 * Write the agent tag's halo preference (settings card). The value is
 * validated host-side; this side writes optimistically first so the tag's
 * look changes with the click, and reverts to the host answer on a failure.
 */
function applySharedMcpOptimistic(
  previous: AcpSharedMcpSettings,
  patch: SharedMcpSetPayload,
): AcpSharedMcpSettings {
  const next: AcpSharedMcpSettings = {
    ...previous,
    ...(patch.servers === undefined ? {} : { servers: patch.servers }),
    ...(patch.hostSyncEnabled === undefined ? {} : { hostSyncEnabled: patch.hostSyncEnabled }),
  }
  if (patch.disabledSharedServers !== undefined) {
    if (patch.disabledSharedServers.length === 0) delete next.disabledSharedServers
    else next.disabledSharedServers = [...patch.disabledSharedServers]
  }
  if (patch.disabledHostServers !== undefined) {
    const prevDisabledHost = new Set(previous.disabledHostServers ?? [])
    const nextDisabledHost = new Set(patch.disabledHostServers)
    if (patch.disabledHostServers.length === 0) delete next.disabledHostServers
    else next.disabledHostServers = [...patch.disabledHostServers]
    // Keep a newly re-enabled host row marked syncable during the RPC round-trip
    // so the UI does not flash "over limit" or unmount the switch mid-click.
    if (previous.hostServers !== undefined) {
      next.hostServers = previous.hostServers.map(row => {
        if (!row.enabled || row.hasCredentialTemplate || row.hasOAuth) return row
        const wasDisabled = prevDisabledHost.has(row.name)
        const nowDisabled = nextDisabledHost.has(row.name)
        if (!wasDisabled && nowDisabled && row.syncable) return { ...row, syncable: false }
        if (wasDisabled && !nowDisabled && !row.syncable) return { ...row, syncable: true }
        return row
      })
    }
  }
  if (patch.servers !== undefined && next.disabledSharedServers !== undefined) {
    const liveNames = new Set(patch.servers.map(server => server.name))
    const pruned = next.disabledSharedServers.filter(name => liveNames.has(name))
    if (pruned.length === 0) delete next.disabledSharedServers
    else next.disabledSharedServers = pruned
  }
  return next
}

export class SettingsService {
  private sharedMcpInFlight = false
  private sharedMcpQueue: Array<() => Promise<void>> = []
  constructor(private readonly host: SettingsHost) {}

  private approvalDeadlineWriteSeq = 0
  private delegateWriteQueue: Array<{ payload: DelegateSetPayload; done: () => void }> = []
  private delegateWriteBusy = false
  private delegateConfirmed: AcpDelegateSettings | undefined

  async setTagHalo(halo: AcpTagHalo): Promise<void> {
    const previous = this.host.state().tagHalo
    this.host.mutate({ tagHalo: halo })
    try {
      await this.host.call('ui/tag-halo-set', { halo })
    } catch (error) {
      this.host.mutate({ tagHalo: previous })
      this.host.flashError(error)
    }
  }

  private heroBackdropWriteSeq = 0

  async setHeroBackdrop(backdrop: AcpHeroBackdrop): Promise<void> {
    const seq = ++this.heroBackdropWriteSeq
    const previous = this.host.state().heroBackdrop
    this.host.mutate({ heroBackdrop: backdrop })
    try {
      await this.host.call('ui/hero-backdrop-set', { backdrop })
    } catch (error) {
      if (seq !== this.heroBackdropWriteSeq) return
      this.host.mutate({ heroBackdrop: previous })
      this.host.flashError(error)
    }
  }

  private titlePrefixModeWriteSeq = 0
  private titleShortNameWriteSeq = 0
  private readonly shortNameKeySeq = new Map<string, number>()

  /** Monotonic snapshot so a stale `resync()` cannot clobber in-flight title-prefix writes. */
  titlePrefixWriteSeqSnapshot(): { mode: number; shortNames: number } {
    return {
      mode: this.titlePrefixModeWriteSeq,
      shortNames: this.titleShortNameWriteSeq,
    }
  }

  /**
   * Write the title-prefix toggle (legacy boolean wrapper around
   * {@link setTitlePrefixMode}).
   */
  async setTitlePrefix(value: boolean): Promise<void> {
    return this.setTitlePrefixMode(value === true ? DEFAULT_SESSION_TITLE_PREFIX_MODE : 'off')
  }

  /** Write the 3-way session title prefix mode (optimistic with per-axis sequence guard). */
  async setTitlePrefixMode(mode: SessionTitlePrefixMode): Promise<void> {
    const seq = ++this.titlePrefixModeWriteSeq
    const shortNamesBefore = this.titleShortNameWriteSeq
    const state = this.host.state()
    const prevMode = state.titlePrefixMode
    const prevPrefix = state.titlePrefix
    this.host.mutate({ titlePrefixMode: mode, titlePrefix: mode !== 'off' })
    try {
      const result = await this.host.call<SessionTitlePrefixResult>('ui/session-title-prefix-set', {
        mode,
        titlePrefix: mode !== 'off',
      })
      if (result === null || typeof result !== 'object') return
      const patch: Partial<UiState> = {}
      if (seq === this.titlePrefixModeWriteSeq && ('mode' in result || 'titlePrefix' in result)) {
        const nextMode = resolveTitlePrefixMode(result.mode, result.titlePrefix)
        patch.titlePrefixMode = nextMode
        patch.titlePrefix = nextMode !== 'off'
      }
      // On a new host (`'mode' in result`), an omitted `shortNames` means the
      // map is empty on the host — sync it unless a local short-name write started.
      if (shortNamesBefore === this.titleShortNameWriteSeq && 'mode' in result) {
        patch.titleShortNames = normalizeTitleShortNames(result.shortNames)
      }
      if (Object.keys(patch).length > 0) this.host.mutate(patch)
    } catch (error) {
      if (seq === this.titlePrefixModeWriteSeq) {
        this.host.mutate({ titlePrefixMode: prevMode, titlePrefix: prevPrefix })
      }
      this.host.flashError(error)
    }
  }

  /**
   * Set or clear one or more custom per-agent title short names (optimistic with
   * per-key rollback so concurrent writes never strand failed values or drop errors).
   */
  async setTitleShortNames(patch: Record<string, string | null>): Promise<void> {
    const batchSeq = ++this.titleShortNameWriteSeq
    const modeBefore = this.titlePrefixModeWriteSeq
    const prev = this.host.state().titleShortNames
    const optimistic = { ...prev }
    const wirePatch: Record<string, string | null> = {}
    const keySeqs = new Map<string, number>()
    const prevValues = new Map<string, string | undefined>()
    for (const [id, raw] of Object.entries(patch)) {
      if (!isValidTitleShortNameKey(id)) continue
      const nextKeySeq = (this.shortNameKeySeq.get(id) ?? 0) + 1
      this.shortNameKeySeq.set(id, nextKeySeq)
      keySeqs.set(id, nextKeySeq)
      prevValues.set(id, Object.hasOwn(prev, id) ? prev[id] : undefined)
      if (raw === null) {
        delete optimistic[id]
        wirePatch[id] = null
        continue
      }
      const clean = normalizeTitleShortName(raw)
      if (clean === '') {
        delete optimistic[id]
        wirePatch[id] = null
      } else {
        optimistic[id] = clean
        wirePatch[id] = clean
      }
    }
    if (Object.keys(wirePatch).length === 0) return
    this.host.mutate({ titleShortNames: optimistic })
    try {
      const result = await this.host.call<SessionTitlePrefixResult>('ui/session-title-prefix-set', {
        shortNames: wirePatch,
      })
      if (result === null || typeof result !== 'object') return
      const update: Partial<UiState> = {}
      if (batchSeq === this.titleShortNameWriteSeq && 'titlePrefix' in result) {
        update.titleShortNames = normalizeTitleShortNames(result.shortNames)
      }
      if (modeBefore === this.titlePrefixModeWriteSeq && result.mode !== undefined) {
        const nextMode = resolveTitlePrefixMode(result.mode, result.titlePrefix)
        update.titlePrefixMode = nextMode
        update.titlePrefix = nextMode !== 'off'
      }
      if (Object.keys(update).length > 0) this.host.mutate(update)
    } catch (error) {
      const reverted = { ...this.host.state().titleShortNames }
      let changed = false
      for (const [id, seq] of keySeqs.entries()) {
        if (this.shortNameKeySeq.get(id) !== seq) continue
        const before = prevValues.get(id)
        if (before === undefined) {
          if (Object.hasOwn(reverted, id)) {
            delete reverted[id]
            changed = true
          }
        } else if (reverted[id] !== before) {
          reverted[id] = before
          changed = true
        }
      }
      if (changed) this.host.mutate({ titleShortNames: reverted })
      this.host.flashError(error)
    }
  }

  /**
   * Write the built-in skills MCP switch (settings page). Optimistic like
   * {@link setTitlePrefix}; a failure restores the previous value and flashes
   * the notice, so the row never claims a state the host refused to persist.
   * Deliberately NOT part of the save gate: this is not an agent save, the
   * host applies it to the sessions it creates from now on, and no process is
   * restarted.
   */
  async setSkillsMcp(value: boolean): Promise<void> {
    const previous = this.host.state().skillsMcpEnabled
    this.host.mutate({ skillsMcpEnabled: value === true })
    try {
      const result = await this.host.call<SkillsMcpResult>('ui/skills-mcp-set', { skillsMcpEnabled: value === true })
      this.host.mutate({ skillsMcpEnabled: result.skillsMcpEnabled === true })
    } catch (error) {
      this.host.mutate({ skillsMcpEnabled: previous })
      this.host.flashError(error)
    }
  }

  /** Re-read unified MCP view (including the latest host MCP entries) silently on older hosts. */
  async refreshSharedMcp(): Promise<void> {
    try {
      const result = await this.host.call<SharedMcpResult>('ui/shared-mcp')
      this.host.mutate({ sharedMcp: result.sharedMcp })
    } catch { /* older host or transient error keeps last snapshot */ }
  }

  /** Write unified MCP servers, host sync toggle, and/or per-server disabled lists (FIFO-serialized; host answer is authority). */
  async setSharedMcp(patch: SharedMcpSetPayload): Promise<void> {
    return new Promise<void>(resolve => {
      const task = async (): Promise<void> => {
        let previous: AcpSharedMcpSettings | undefined
        try {
          previous = this.host.state().sharedMcp
          if (previous !== undefined) {
            this.host.mutate({ sharedMcp: applySharedMcpOptimistic(previous, patch) })
          }
          const result = await this.host.call<SharedMcpResult>('ui/shared-mcp-set', patch)
          this.host.mutate({ sharedMcp: result.sharedMcp })
        } catch (error) {
          this.host.mutate({ sharedMcp: previous })
          this.host.flashError(error)
        } finally {
          const next = this.sharedMcpQueue.shift()
          if (next !== undefined) void next()
          else this.sharedMcpInFlight = false
          resolve()
        }
      }
      if (this.sharedMcpInFlight) {
        this.sharedMcpQueue.push(task)
      } else {
        this.sharedMcpInFlight = true
        void task()
      }
    })
  }

  /**
   * Write the approval deadline (settings card), or drop the persisted override
   * with `reset` so the `cordis.patch.yml` baseline applies again.
   *
   * The host answer — the same route returns the deadlines now in force — is the
   * authority, so an optimistic write that the host trims (out of range, or
   * merged with a value this browser did not know about) self-corrects instead
   * of drifting from what runs.
   */
  async setApprovalDeadline(ms: number): Promise<void> {
    await this.writeApprovalDeadlines({ permissionTimeoutMs: ms })
  }

  /**
   * Write the mode: what an expired deadline DOES (`abort` refuses, `auto`
   * answers with the option the agent's own kinds imply, `wait` never
   * expires). Same write path as the window, so the host answer stays
   * the authority.
   */
  async setApprovalTimeoutMode(mode: PermissionTimeoutMode): Promise<void> {
    await this.writeApprovalDeadlines({ mode })
  }

  /** Write the independent form-question window; `0` means no deadline. */
  async setElicitationDeadline(ms: number): Promise<void> {
    await this.writeApprovalDeadlines({ elicitationTimeoutMs: ms })
  }

  /**
   * Write what an expired QUESTION ask does (`cancel` / `first`). Deliberately
   * separate from {@link setApprovalTimeoutMode}: a question is not a
   * permission, and the two answers must not travel under one control.
   */
  async setQuestionTimeoutMode(mode: QuestionTimeoutMode): Promise<void> {
    await this.writeApprovalDeadlines({ questionTimeoutMode: mode })
  }

  /** Drop the persisted override: the config file (or the built-in default) decides again. */
  async resetApprovalDeadlines(): Promise<void> {
    await this.writeApprovalDeadlines({ reset: true })
  }

  /**
   * Write the idle-release window (in ms).
   *
   * The host answer — the same route returns the window now in force — is
   * the authority, so an optimistic write that the host trims self-corrects
   * instead of drifting from what runs.
   */
  async setIdleRelease(idleTimeoutMs: number): Promise<void> {
    await this.writeIdleRelease({ idleTimeoutMs })
  }

  /**
   * Drop the persisted override: the config file (or the built-in default)
   * decides again.
   */
  async resetIdleRelease(): Promise<void> {
    await this.writeIdleRelease({ reset: true })
  }

  /**
   * Write the `acp_delegate` settings (subagent card). Only the keys the
   * patch names move; omitted keys keep their current value, so moving the
   * guidance never resets the window. Immediate RPC — not an agent save.
   */
  async setDelegateSettings(patch: DelegateSetPayload): Promise<void> {
    await this.writeDelegate(patch)
  }

  /**
   * Drop ONE persisted delegate override: the config file (or the built-in
   * default) decides again for that key alone.
   */
  async resetDelegateSetting(key: DelegateSettingKey): Promise<void> {
    await this.writeDelegate({ reset: [key] })
  }

  private async writeIdleRelease(payload: IdleReleaseSetPayload): Promise<void> {
    const previous = this.host.state().idleRelease
    try {
      const result = await this.host.call<IdleReleaseResult>('ui/idle-release-set', payload)
      this.host.mutate({ idleRelease: result.idleRelease })
    } catch (error) {
      this.host.mutate({ idleRelease: previous })
      this.host.flashError(error)
    }
  }

  private async writeApprovalDeadlines(payload: ApprovalDeadlinesSetPayload): Promise<void> {
    const seq = ++this.approvalDeadlineWriteSeq
    const previous = this.host.state().approvalDeadlines
    // Optimistic only where it is safe: the effective numbers and the mode move
    // now, and the override facts (`configured`) stay as the host last reported
    // them. A failure restores the whole view.
    if (previous !== undefined) {
      this.host.mutate({
        approvalDeadlines: {
          ...previous,
          ...(payload.permissionTimeoutMs === undefined ? {} : { permissionTimeoutMs: payload.permissionTimeoutMs }),
          ...(payload.elicitationTimeoutMs === undefined ? {} : { elicitationTimeoutMs: payload.elicitationTimeoutMs }),
          ...(payload.mode === undefined ? {} : { mode: payload.mode }),
          ...(payload.questionTimeoutMode === undefined ? {} : { questionTimeoutMode: payload.questionTimeoutMode }),
        },
      })
    }
    try {
      const result = await this.host.call<ApprovalDeadlinesResult>('ui/approval-deadlines-set', payload)
      // Only the newest write may commit an authoritative answer: an older RPC
      // returning late must not roll back a newer slider pick or failure state.
      if (seq === this.approvalDeadlineWriteSeq) this.host.mutate({ approvalDeadlines: result.deadlines })
    } catch (error) {
      if (seq === this.approvalDeadlineWriteSeq) this.host.mutate({ approvalDeadlines: previous })
      this.host.flashError(error)
    }
  }

  /**
   * The one delegate write path, optimistic like {@link writeApprovalDeadlines}:
   * the value keys the payload names move now, a reset key falls back to the
   * baseline it restores, and the override facts (`configured`) plus the
   * availability facts stay as the host last reported them. The host answer —
   * the same route returns the settings now in force — is the authority.
   *
   * Writes are optimistic but RPCs run one at a time: rapid drags and keyboard
   * moves on the delegation cards must not race each other. The visible view is
   * always rebuilt from the last HOST-CONFIRMED snapshot plus the still-pending
   * patches, so a failed patch rolls back only itself instead of an intermediate
   * optimistic state (and every failure still flashes its notice).
   */
  private writeDelegate(payload: DelegateSetPayload): Promise<void> {
    if (!this.delegateWriteBusy && this.delegateWriteQueue.length === 0) {
      this.delegateConfirmed = this.host.state().delegate
    }
    return new Promise<void>(resolve => {
      this.delegateWriteQueue.push({ payload, done: resolve })
      this.refreshDelegateView()
      if (!this.delegateWriteBusy) void this.drainDelegateWrites()
    })
  }

  /** Rebuild the visible delegate view: confirmed host state + pending patches. */
  private refreshDelegateView(): void {
    const base = this.delegateConfirmed
    // Without a confirmed view there is nothing to rebuild from; never write an
    // invented `undefined` over a view that may have been loaded by a resync.
    if (base === undefined) return
    let next = base
    for (const job of this.delegateWriteQueue) next = applyDelegateSettingsPatch(next, job.payload)
    this.host.mutate({ delegate: next })
  }

  /** Send queued delegate writes in order; each answer becomes the new base. */
  private async drainDelegateWrites(): Promise<void> {
    this.delegateWriteBusy = true
    try {
      while (this.delegateWriteQueue.length > 0) {
        const job = this.delegateWriteQueue[0]
        try {
          const result = await this.host.call<DelegateResult>('ui/delegate-set', job.payload)
          this.delegateConfirmed = result.delegate
        } catch (error) {
          this.host.flashError(error)
        }
        this.delegateWriteQueue.shift()
        this.refreshDelegateView()
        job.done()
      }
    } finally {
      this.delegateWriteBusy = false
    }
  }
}
