/**
 * One agent row: the compact summary (status, model count, badges), the
 * overflow menu with its inline confirms, and the body that hands off to the
 * catalog, login and connection editors.
 *
 * Every save gesture lives here — the row owns the form state, the save-gate
 * read, and the queue / defer bookkeeping — because a save stops the child and
 * kills its live sessions, so the warning and the gesture have to be one
 * surface.
 */
import { useEffect, useRef, useState } from 'react'
import { formatCommandLine, isAbsolutePathLike, splitCommandLine } from '../acp-ui.tsx'
import { AGENT_ID_PATTERN } from '../agent-id.ts'
import {
  DEFAULT_KNOWN_PRESETS,
  saveGateIsAvailable,
  saveGateOutcomeForLabel,
  saveGateOutcomeSuperseded,
} from '../store.ts'
import type { AcpStore } from '../store.ts'
import type { ActiveTurnView, AgentInstallResult, AgentSaveMode, AgentSavePayload, AgentView, DetectedAgentInfo } from '../../protocol.ts'
import { effectiveExposedModels } from '../../protocol.ts'
import { AgentDetails } from './agent-details.tsx'
import { AgentAvatar } from './agent-avatar.tsx'
import type { AgentForm } from './form.ts'
import { buildPayload, iconInvalid as iconValueInvalid, idleText, idleValid, initialForm, mcpTextValid, payloadEquals } from './form.ts'
import { ModelCatalogBlock } from './model-catalog-block.tsx'
import type { AgentTestOutcome } from './permission-mirror.tsx'
import { buildAgentTestOutcome } from './permission-mirror.tsx'
import { exposureKey, persistedDef, stateVisual, useUi } from './shared.ts'
import { LoginStateBadge } from './login-badge.tsx'
import { LoginMethods, readingLoginMethodsLabel } from '../login-panel.tsx'
import { NativeSessionsBlock } from './native-sessions-block.tsx'

/** Preset ids (drives the「自定义」badge); mirrors AGENT_PRESETS via store copies. */
const PRESET_IDS = new Set(DEFAULT_KNOWN_PRESETS.map(preset => preset.id))

/**
 * The「默认」badge, doubling as the un-set gesture.
 *
 * The badge already said which agent serves new NTR conversations; clicking it
 * now gives that up instead of forcing a second button beside it. Hovering (or
 * focusing) swaps the label to「取消默认」so the badge never lies about what a
 * press does — the resting state names the STATE, the engaged state names the
 * ACTION.
 *
 * A real `<button>` on purpose: a hover-only affordance is unreachable by
 * keyboard and invisible to a screen reader, and this control changes which
 * agent the next conversation runs. Its accessible name is the action (the
 * promise a button makes), while the visible resting label states the fact.
 * Clearing is not destructive — nothing is deleted and any agent card can take
 * the default back — so it asks for no confirmation.
 */
function DefaultBadge({ acp, name }: { acp: AcpStore; name: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="dwa-badge dwa-badge-info dwa-default-badge"
      // `aria-busy` instead of `disabled`: a disabled button stops matching
      // `:hover`, so the label would snap back to「默认」while the request is in
      // flight. The guard below makes a double press a no-op instead.
      aria-busy={busy || undefined}
      // The label states the state and the tooltip spells out the consequence:
      // a bare「取消默认」does not say what happens afterwards.
      aria-label={acp.label(`取消 ${name} 的默认智能体身份`, `Clear ${name}'s default-agent status`)}
      title={acp.label(
        `取消后，新的 NTR 会话自动沿用上一次使用的智能体；从未用过时取名册里的第一个。`,
        'After clearing, new NTR sessions reuse the agent you used last; with none used yet, the first in the roster.',
      )}
      onClick={() => {
        if (busy) return
        setBusy(true)
        void acp.setDefaultAgent(undefined).finally(() => setBusy(false))
      }}
    >
      <span className="dwa-default-badge-rest">{acp.label('默认', 'Default')}</span>
      <span className="dwa-default-badge-hover">{acp.label('取消默认', 'Clear default')}</span>
    </button>
  )
}

/**
 * One agent row's save gesture. `held` is the only staged stage: the queue lists
 * `agent-save:<id>` and the write waits behind active turns. `confirming` and
 * `saving` describe one attempt, never a staged one; the dialog stays in `saveConfirm`.
 */
type SaveStage =
  | { kind: 'idle' }
  | { kind: 'confirming'; payload: AgentSavePayload }
  | { kind: 'saving'; payload: AgentSavePayload }
  | { kind: 'held'; signature: string; sawQueue: boolean; outcomeBaseline?: number }

/** One row per agent: compact when collapsed, the full form when expanded. */
export function AgentRow({
  detected,
  activeAgent,
  acp,
  isDefault,
  synthesized,
  active,
  newCustom = false,
  onCreated,
}: {
  detected: DetectedAgentInfo
  activeAgent?: AgentView
  acp: AcpStore
  isDefault: boolean
  synthesized: boolean
  active: boolean
  /** From-scratch creation: the id is editable and no preset defaults exist. */
  newCustom?: boolean
  /** Fired after a creation-card save succeeds (the list re-derives its selection). */
  onCreated?: () => void
}) {
  const ui = useUi(acp)
  const configured = activeAgent !== undefined || detected.currentConfig !== undefined
  // A configured agent starts collapsed; a creation card opens straight away
  // (nothing to summarise yet).
  const [expanded, setExpanded] = useState(!configured)
  const [detailPage, setDetailPage] = useState<'models' | 'connection' | 'login' | 'advanced' | 'sessions'>(configured ? 'models' : 'connection')
  /**
   * The native-sessions body is mounted on FIRST entry only. Before that the
   * tab has no state worth preserving, and a mounted block would subscribe to
   * every store update (one subscription per configured agent) for a panel that
   * never shows it. Once entered it stays mounted like the other detail pages.
   */
  const [sessionsEntered, setSessionsEntered] = useState(false)
  const [form, setForm] = useState<AgentForm>(() => initialForm(detected, activeAgent))
  const [savedSuccess, setSavedSuccess] = useState(false)
  /**
   * The save gesture. `held` is the only staged stage: the queue lists
   * `agent-save:<id>`, so a remount or refresh still shows it. `signature`
   * freezes the payload it will write; `sawQueue` records that the queue listed
   * this label, and `outcomeBaseline` the terminal outcome seen at queue time.
   */
  const [saveStage, setSaveStage] = useState<SaveStage>({ kind: 'idle' })
  const saving = saveStage.kind === 'saving'
  /** One line of edit/cancel feedback; a failed cancel is a page banner. */
  const [saveNotice, setSaveNotice] = useState<string>()
  // Every save re-reads the gate before it shows the dialog, so this starting
  // value only bridges a transient status-read failure: it keeps the queue
  // gesture available until a snapshot positively says the gate is absent.
  // A snapshot without `gateAvailable` flips this to `false` in `handleSave`.
  const [saveGateAvailable, setSaveGateAvailable] = useState(true)
  const [saveConfirm, setSaveConfirm] = useState<ActiveTurnView[] | undefined>(undefined)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<AgentTestOutcome | undefined>(undefined)
  /**
   * The install gesture's stages. `confirm` is the only one that runs nothing:
   * the row shows the host-resolved command verbatim first, because an
   * installer is a program that will write to this machine.
   */
  const [installPhase, setInstallPhase] = useState<'idle' | 'confirm' | 'running' | 'done'>('idle')
  const [installResult, setInstallResult] = useState<AgentInstallResult | undefined>(undefined)
  const runInstall = async (): Promise<void> => {
    // The line the user is looking at, echoed back so the host can refuse to
    // run a different one (an edited definition between detect and click).
    const expected = detected.install?.command
    setInstallPhase('running')
    setInstallResult(undefined)
    const result = await acp.installAgent(detected.id, expected)
    setInstallResult(result)
    // Re-detect BEFORE declaring the outcome: the success line has to describe
    // the roster the user is looking at, not flash "still not found" while the
    // fresh detection is in flight.
    if (result.ok) await acp.detectAgents()
    setInstallPhase('done')
  }
  const patch = (next: Partial<AgentForm>): void => setForm(prev => ({ ...prev, ...next }))

  const serverExposureKey = exposureKey(detected.currentConfig?.exposedModels)
  useEffect(() => {
    const server = detected.currentConfig?.exposedModels
    setForm(prev => ({ ...prev, exposed: server === undefined ? undefined : [...server] }))
    // Re-sync the editor only when the persisted filter actually changes, so
    // background resyncs never clobber in-progress checkbox edits.
  }, [serverExposureKey])

  const serverAutoDiscover = detected.currentConfig?.autoDiscoverModels !== false
  useEffect(() => {
    // The switch saves itself through the lightweight RPC, so the host is the
    // truth; this keeps the form (and therefore a later full save) in step.
    setForm(prev => ({ ...prev, autoDiscoverModels: serverAutoDiscover }))
  }, [serverAutoDiscover])

  // Same deal for native-selector visibility: it saves itself through
  // `agent/set-native-visible`, so the host answer is the truth and the form
  // must follow it (a later full save carries the field).
  const serverNativeVisible = detected.currentConfig?.nativeVisible === true
  useEffect(() => {
    setForm(prev => (prev.nativeVisible === serverNativeVisible ? prev : { ...prev, nativeVisible: serverNativeVisible }))
  }, [serverNativeVisible])

  const serverAllowChatDelegate = detected.currentConfig?.allowChatDelegate === true
  useEffect(() => {
    setForm(prev => (prev.allowChatDelegate === serverAllowChatDelegate ? prev : { ...prev, allowChatDelegate: serverAllowChatDelegate }))
  }, [serverAllowChatDelegate])

  const serverSkillsMcp = detected.currentConfig?.skillsMcpEnabled !== false
  useEffect(() => {
    // Same deal for the per-agent `dsh-skills` checkbox: it is edited through
    // the lightweight RPC, never through this form. Following the host answer
    // is what stops a later full save from writing the value from before the
    // click (the payload carries the field so a save cannot enable it either).
    setForm(prev => ({ ...prev, skillsMcpEnabled: serverSkillsMcp }))
  }, [serverSkillsMcp])

  const serverSharedMcp = detected.currentConfig?.sharedMcpEnabled !== false
  useEffect(() => {
    setForm(prev => ({ ...prev, sharedMcpEnabled: serverSharedMcp }))
  }, [serverSharedMcp])

  const serverDefaultMode = detected.currentConfig?.defaultMode ?? ''
  useEffect(() => {
    // The default mode is another lightweight-RPC field: carry the host answer
    // in the form so a later full save preserves it rather than clearing it.
    setForm(prev => (prev.defaultMode === serverDefaultMode ? prev : { ...prev, defaultMode: serverDefaultMode }))
  }, [serverDefaultMode])

  // The last-login date rides the same pattern: a login landing while this row
  // is open updates `currentConfig` via `agent/exposure`, and without this
  // sync the form's stale copy would both read phantom-dirty against the host
  // AND wipe the just-recorded date on the next full save.
  const serverLastAuthAt = detected.currentConfig?.lastAuthAt
  const serverLastAuthMethodId = detected.currentConfig?.lastAuthMethodId
  useEffect(() => {
    setForm(prev => (prev.lastAuthAt === serverLastAuthAt && prev.lastAuthMethodId === serverLastAuthMethodId
      ? prev
      : { ...prev, lastAuthAt: serverLastAuthAt, lastAuthMethodId: serverLastAuthMethodId }))
  }, [serverLastAuthAt, serverLastAuthMethodId])

  // The login strip's release preference rides the same pattern: it is written
  // by `agent/set-region`, and without this sync the form's stale copy would
  // read phantom-dirty and the next full save would write the old release back.
  const serverRegion = detected.currentConfig?.region
  useEffect(() => {
    setForm(prev => (prev.region === serverRegion ? prev : { ...prev, region: serverRegion }))
  }, [serverRegion])

  // The idle-window override is edited here, but the Processes page can also
  // CLEAR it in place (`agent/clear-idle-timeout`). Re-sync only when the stored
  // value moves — like `exposed`, a background resync never clobbers a draft —
  // or the stale override would read dirty and the next full save would
  // freeze it back into the definition.
  const serverIdleStr = idleText(detected.currentConfig?.idleTimeoutMs)
  useEffect(() => {
    setForm(prev => (prev.idleStr === serverIdleStr ? prev : { ...prev, idleStr: serverIdleStr }))
  }, [serverIdleStr])

  const trimmedId = form.agentId.trim()
  const idValid = !newCustom || AGENT_ID_PATTERN.test(trimmedId)
  const idTaken = newCustom && trimmedId !== '' && ui.agents.some(a => a.id === trimmedId)
  // A tombstone is per host run: the deleted id cannot come back until a
  // restart, so warn before a doomed save is attempted.
  const idDeleted = newCustom && trimmedId !== '' && ui.deletedAgentIds.includes(trimmedId)
  const cwdInvalid = form.cwd.trim() !== '' && !isAbsolutePathLike(form.cwd.trim())
  const rootValues = form.roots.map(root => root.trim()).filter(root => root !== '')
  const rootsInvalid = form.rootsOpen && (rootValues.length === 0 || rootValues.some(root => !isAbsolutePathLike(root)))
  const idleInvalid = !idleValid(form.idleStr)
  const mcpInvalid = !mcpTextValid(form.mcpText)
  const iconInvalid = iconValueInvalid(form.icon)
  const formIncomplete = splitCommandLine(form.commandLine).command === '' || !idValid || idTaken || idDeleted || cwdInvalid || rootsInvalid || idleInvalid || mcpInvalid || iconInvalid

  const payload = buildPayload(form, detected, newCustom)
  const current = persistedDef(detected, activeAgent)
  const clearingIdleOverride = payload.idleTimeoutMs === undefined && detected.currentConfig?.idleTimeoutMs !== undefined
  const dirty = current !== undefined && (!payloadEquals(payload, current) || clearingIdleOverride)
  // A save stops the child and kills every live session (see BridgeManager.saveAgent).
  const showSaveWarning = dirty && activeAgent !== undefined && activeAgent.state !== 'stopped'

  /**
   * Active turns for THIS agent. A trusted gate is the authority; an older host
   * has no gate, so only the browser's own session rows can answer. Never read
   * an untrusted snapshot's empty `activeSessions` as proof of idle.
   */
  const activeSessionsForSave = (trustGate = true): ActiveTurnView[] => {
    if (trustGate) {
      const fromGate = ui.saveGate.activeSessions.filter(view => view.agentId === payload.id)
      if (fromGate.length > 0) return fromGate
    }
    // The host also counts a session whose agent has not settled its prompt
    // (`settled`). An older host half never sends that field, so this fallback
    // can still under-report that brief window — it is the known limitation.
    return ui.sessions
      .filter(session => session.agentId === payload.id && session.released !== true && (session.running || session.settled === true))
      .map(session => ({ sessionId: session.sessionId, agentId: session.agentId }))
  }

  const saveLabel = `agent-save:${payload.id}`
  const labelOutcome = saveGateOutcomeForLabel(ui.saveGate, saveLabel)
  const savePending = ui.saveGate.pending.some(entry => entry.label === saveLabel)
  const payloadSignature = JSON.stringify(payload)
  if (saveStage.kind === 'idle' && savePending) {
    // A queue entry with no local answer (a remount, or another surface's
    // write) becomes this row's held attempt with the form signature frozen.
    // The update makes `idle` false on the re-render, so this cannot loop.
    setSaveStage({ kind: 'held', signature: payloadSignature, sawQueue: true })
  }
  // Held while this label is queued, or while the local defer answer is still
  // waiting for its first queue frame. No browser clock is compared with the
  // host's: the queue plus a terminal outcome for this label decide settlement.
  const saveDeferred = saveStage.kind === 'held'
  const cancelInFlight = useRef(false)
  const latestPayloadSignature = useRef(payloadSignature)
  latestPayloadSignature.current = payloadSignature

  useEffect(() => {
    if (savePending) {
      // The queue is back: a "cancelled, save again" line would now contradict
      // the held state shown in the same composer.
      if (saveNotice !== undefined) setSaveNotice(undefined)
      if (saveStage.kind === 'held' && !saveStage.sawQueue) setSaveStage({ ...saveStage, sawQueue: true })
      return
    }
    if (saveStage.kind !== 'held') return
    if (labelOutcome === undefined) return
    // A superseded row belongs to a newer save, not to this held attempt.
    if (saveGateOutcomeSuperseded(labelOutcome)) return
    // A terminal outcome that predates this defer cannot settle it. Identity
    // (not ordering) is enough: the outcome's `at` names the host's settlement,
    // and it is only "new" when it differs from the one captured at defer time.
    const outcomeIsNew = saveStage.outcomeBaseline === undefined || labelOutcome.at !== saveStage.outcomeBaseline
    if (!saveStage.sawQueue && !outcomeIsNew) return
    setSaveStage({ kind: 'idle' })
    if (labelOutcome.status === 'cancelled') {
      setSaveNotice(acp.label('已取消暂存，请重新保存。', 'The held setting was cancelled. Please save again.'))
    }
  }, [savePending, saveStage, labelOutcome, saveNotice, acp])

  useEffect(() => {
    if (saveStage.kind !== 'held') return
    // The user kept editing: the held snapshot would write stale values, so
    // drop it explicitly and tell the user to save again. Checking the queue
    // keeps this working after a remount, where the exact payload is gone.
    if (payloadSignature === saveStage.signature) return
    if (cancelInFlight.current) return
    cancelInFlight.current = true
    const signatureAtStart = payloadSignature
    void (async () => {
      try {
        let cancelled = await acp.cancelSaveGate(saveLabel)
        // An edit can land while the cancel request is in flight. The effect
        // above skipped it, so compare the LATEST signature here and send one
        // follow-up cancellation; otherwise the last edit would never be
        // applied to the queue.
        if (latestPayloadSignature.current !== signatureAtStart) {
          cancelled = await acp.cancelSaveGate(saveLabel)
        }
        // A failed cancel keeps the held state; the store already raised the
        // "cancel did not take effect" banner with its retry gesture.
        if (!cancelled) return
        setSaveStage({ kind: 'idle' })
        setSaveNotice(acp.label('已取消暂存，请重新保存。', 'The held setting was cancelled. Please save again.'))
        void acp.readSaveGate().catch(() => { /* the status frame remains authoritative */ })
      } finally {
        cancelInFlight.current = false
      }
    })()
  }, [payloadSignature, saveStage, saveLabel, acp])

  const handleUseDefault = (): void => patch({ commandLine: formatCommandLine(detected.defaultCommand, detected.defaultArgs) })

  /**
   * The actual save, after the user's gesture is known. The host re-checks the
   * gate, so a turn that started between the pre-check and this call still
   * returns `confirmationRequired` instead of interrupting.
   */
  const performSave = async (mode: AgentSaveMode): Promise<void> => {
    // An older host has no gate to queue behind: offering "save after turns"
    // there would silently interrupt them when it ignores `saveMode`.
    if (mode === 'defer' && !saveGateAvailable) return
    setSavedSuccess(false)
    setSaveStage({ kind: 'saving', payload })
    setSaveNotice(undefined)
    setSaveConfirm(undefined)
    try {
      const result = await acp.saveAgent(payload, mode)
      // The agent was deleted while this save ran; the host aborted without
      // writing. That is not a success and not a staged settlement.
      if (result.cancelled === true) {
        setSaveStage({ kind: 'idle' })
        return
      }
      if (result.confirmationRequired) {
        const fromHost = result.activeSessions ?? []
        const active = fromHost.length > 0 ? fromHost : activeSessionsForSave(saveGateAvailable)
        setSaveConfirm(active)
        setSaveStage({ kind: 'confirming', payload })
        return
      }
      if (result.deferred) {
        // Freeze the signature this deferred save will write. Editing the form
        // afterwards cancels it (see the effect above). The gate read brings the
        // queue in immediately; the pending state itself survives a remount.
        setSaveStage({ kind: 'held', signature: payloadSignature, sawQueue: false, outcomeBaseline: labelOutcome?.at })
        void acp.readSaveGate().catch(() => { /* the status frame remains authoritative */ })
        return
      }
      // A save from the creation card resets the list's selection: the agent
      // now lives in the configured list, and keeping the same card mounted
      // would render it twice. Configured rows pass no `onCreated`, so this is
      // a no-op for them.
      setSaveStage({ kind: 'idle' })
      onCreated?.()
      if (newCustom) return
      setSavedSuccess(true)
      setTimeout(() => setSavedSuccess(false), 2000)
    } catch {
      // Error handled by store
      setSaveStage({ kind: 'idle' })
    }
  }

  const handleSave = async (): Promise<void> => {
    if (saving) return
    // Ask the host before opening the form's own confirmation. If the status
    // endpoint is unavailable (older host), the host's `agent/save` guard is
    // still the authority and will answer `confirmationRequired`.
    try {
      const status = await acp.readSaveGate()
      const available = saveGateIsAvailable(status)
      setSaveGateAvailable(available)
      // Only a live gate snapshot is an authority. `false` also covers a
      // disposed gate. On an older/non-wired host its empty `activeSessions`
      // proves nothing: use the browser's own live session rows, and if those
      // are empty still send the direct save — the host's `agent/save` guard
      // answers `confirmationRequired` and the dialog opens from that answer.
      const active = available
        ? status.activeSessions.filter(view => view.agentId === payload.id)
        : activeSessionsForSave(false)
      if (active.length > 0) {
        setSaveConfirm(active)
        // A dialog must not overwrite a staged write, or the next edit stops cancelling it.
        if (saveStage.kind !== 'held') setSaveStage({ kind: 'confirming', payload })
        return
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = (error as { code?: string }).code
      // Only a host without the endpoint loses the queue gesture. A transient
      // read failure keeps it: the next attempt may succeed, and the host's
      // agent/save guard is still the final authority.
      const unsupported = code === 'unsupported' || message.includes('unknown endpoint save/status')
      if (unsupported) setSaveGateAvailable(false)
      if (!unsupported) {
        setSaveNotice(acp.label(
          '读取保存状态失败，请稍后重试。',
          'Could not read the save status. Please try again later.',
        ))
      }
      const active = activeSessionsForSave(!unsupported && saveGateAvailable)
      if (active.length > 0) {
        setSaveConfirm(active)
        if (saveStage.kind !== 'held') setSaveStage({ kind: 'confirming', payload })
        return
      }
      if (!unsupported) return
    }
    await performSave('direct')
  }

  const handleTest = async (): Promise<void> => {
    // The result block lives in the connection editor, so a test started from
    // a tab that does not show it (models, login, native sessions) has to land there.
    if (detailPage === 'models' || detailPage === 'login' || detailPage === 'sessions') setDetailPage('connection')
    setTesting(true)
    setTestResult(undefined)
    try {
      const result = await acp.testAgent(payload)
      setTestResult(buildAgentTestOutcome(result, acp.label))
    } catch (error) {
      setTestResult({
        ok: false,
        text: acp.label('连接测试未通过', 'Connection test failed'),
        rawError: error instanceof Error ? error.message : String(error),
        detail: [],
      })
    } finally {
      setTesting(false)
    }
  }

  const state = activeAgent !== undefined ? stateVisual(activeAgent.state, acp) : undefined
  // Sessions a delete or stop would interrupt. The gate's active-turn views
  // cover turns the session list may not have hydrated yet; the list covers
  // live sessions between turns.
  const affectedSessionIds = new Set<string>()
  for (const view of ui.saveGate.activeSessions) {
    if (view.agentId === detected.id) affectedSessionIds.add(view.sessionId)
  }
  for (const session of ui.sessions) {
    // A released session waits for `session/load`; it has no live turn to
    // interrupt, so it must not inflate the destructive-action count.
    if (session.agentId === detected.id && !session.closed && session.released !== true) {
      affectedSessionIds.add(session.sessionId)
    }
  }
  const affectedSessions = affectedSessionIds.size
  const displayName = newCustom
    ? acp.label('新建自定义 Agent', 'New Custom Agent')
    : (activeAgent?.title ?? detected.currentConfig?.title ?? detected.name)
  const stderr = activeAgent?.state === 'error' ? (activeAgent.stderrTail ?? []) : []
  const errorSummary = stderr.length > 0 ? stderr[stderr.length - 1] : undefined
  const catalogChoices = ui.modelCatalogs[detected.id]?.catalog.model?.choices ?? []
  const selectedModelCount = effectiveExposedModels(
    form.exposed,
    catalogChoices.map(choice => choice.value),
  ).length
  // Unset (`undefined`) is default-open ("all models"), not 0 selected; until
  // the catalog cache is read (collapsed rows stay silent), say so instead of
  // reporting `0`. Matches `ModelCatalogBlock.selectionBadge`.
  const modelSummary = form.exposed === undefined && catalogChoices.length === 0
    ? acp.label('默认全部模型', 'All models by default')
    : acp.label(
      `${String(selectedModelCount)} 个已选模型`,
      selectedModelCount === 1 ? '1 selected model' : `${String(selectedModelCount)} selected models`,
    )
  const isPreset = PRESET_IDS.has(detected.id)
  /**
   * The strip owns BOTH the trigger and the preview, so it stays outside the
   * collapsible body: a run in flight must survive a collapsed row, even if
   * `install` disappears from a refreshed detection. (Adding a NEW agent does
   * not come through here — that is the add wizard.)
   */
  const installVisible = !synthesized && !newCustom
    && (installPhase !== 'idle' || (!detected.detected && detected.install !== undefined))
  const installStatus = (): string => {
    if (installPhase === 'running') return acp.label('正在安装…（需要网络，可能要一两分钟）', 'Installing… (needs network, may take a minute)')
    if (installPhase === 'confirm') return acp.label('将在这台机器上执行下面的命令，确认后才会运行。', 'This command will run on this machine, only after you confirm.')
    if (installResult?.ok === true) {
      return detected.detected
        ? acp.label('安装完成，已经能检测到这个程序。', 'Installed — the program is detected now.')
        : acp.label('安装命令执行完了，但还没找到这个程序：可能需要重启 dsh，或把它的安装目录加进 PATH。', 'The installer finished but the program is still not found: restart dsh, or add its install folder to PATH.')
    }
    return acp.label('安装没有成功。', 'The installer did not succeed.')
  }
  // An error row opens itself so the stderr tail is never behind a click.
  const open = expanded || (activeAgent?.state === 'error' && configured)

  // The login surface is a tab of its own, for configured agents only (nothing
  // to log in to before the agent is saved).
  const loginTab = configured && !newCustom
  /**
   * Every ENTRY into the login tab re-runs the readout (methods plus the
   * agent's own status probe), so a login finished in the user's own terminal
   * since the last visit is seen. A counter rather than a visibility flag, on
   * purpose: only the two gestures that put the tab in front of the user
   * (clicking the tab, re-opening a row that was collapsed on it) may probe —
   * an error row opening itself, or the settings section becoming visible
   * again, must never start a process. One read at a time: an entry that lands
   * while a read is in flight is remembered and re-read once that one settles,
   * never run alongside it.
   */
  const [loginEntries, setLoginEntries] = useState(0)
  const loginHandled = useRef(0)
  const loginReading = useRef(false)
  const loginQueued = useRef(false)
  useEffect(() => {
    // Only a NEW entry reads: a dependency changing on its own (this row now
    // describing another agent, another store) is not the user entering the tab.
    if (loginEntries === loginHandled.current) return
    loginHandled.current = loginEntries
    if (loginReading.current) {
      loginQueued.current = true
      return
    }
    const read = (): void => {
      loginReading.current = true
      void acp.loadAuthMethods(detected.id).finally(() => {
        loginReading.current = false
        if (!loginQueued.current) return
        loginQueued.current = false
        read()
      })
    }
    read()
  }, [loginEntries, acp, detected.id])

  return (
    <div className={`dwa-agent-card${open ? ' is-open' : ''}`}>
      <div className="dwa-agent-row">
        <AgentAvatar agentId={detected.id} title={displayName} icon={activeAgent?.icon ?? detected.currentConfig?.icon} />
        <div className="dwa-agent-summary">
          <div className="dwa-agent-titleline">
            <span className="dwa-agent-name" title={detected.executablePath ?? detected.description}>{displayName}</span>
            {isDefault && <DefaultBadge acp={acp} name={displayName} />}
            {!isPreset && !newCustom && <span className="dwa-badge">{acp.label('自定义', 'Custom')}</span>}
          </div>
          <div className="dwa-agent-meta">
            {state !== undefined && (
              <span title={state.title ?? activeAgent?.state} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className="dwa-dot" style={{ background: state.color }} />
                {state.text}
              </span>
            )}
            {configured && (
              <>
                {state !== undefined && <span className="dwa-agent-meta-separator">·</span>}
                <span>{modelSummary}</span>
              </>
            )}
            {!synthesized && !newCustom && !detected.detected && (
              <span style={{ color: 'var(--ntr-warn)' }} title={detected.description}>
                · {acp.label('未找到程序', 'Program not found')}
              </span>
            )}
            {configured && !newCustom && (
              <LoginStateBadge acp={acp} agentId={detected.id} authState={ui.authStates[detected.id]} lastAuthAt={detected.currentConfig?.lastAuthAt} logout={activeAgent?.logout} />
            )}
          </div>
          {errorSummary !== undefined && (
            <div className="dwa-error dwa-mono" style={{ marginTop: 6, wordBreak: 'break-all' }}>{errorSummary}</div>
          )}
        </div>
        <div className="dwa-row-actions">
          {configured && (
            <button
              type="button"
              className="dwa-btn dwa-btn-quiet"
              aria-expanded={open}
              aria-label={acp.label(`${open ? '收起' : '管理'} ${displayName}`, `${open ? 'Collapse' : 'Manage'} ${displayName}`)}
              onClick={() => {
                // Re-opening a row that was collapsed on the login tab is an
                // entry into it, like clicking the tab.
                if (!open && loginTab && detailPage === 'login') setLoginEntries(count => count + 1)
                setExpanded(value => !value)
              }}
            >
              {open ? acp.label('收起', 'Collapse') : acp.label('管理', 'Manage')}
            </button>
          )}
          {activeAgent?.state === 'error' && (
            <button type="button" className="dwa-btn" disabled={testing || saving || formIncomplete} onClick={() => void handleTest()}>
              {testing ? acp.label('测试中...', 'Testing...') : acp.label('测试', 'Test')}
            </button>
          )}
          {configured && (
            <RowMenu
              acp={acp}
              canStop={activeAgent !== undefined && activeAgent.state !== 'stopped'}
              sessionCount={affectedSessions}
              onStop={() => void acp.stopAgent(detected.id)}
              // The store already surfaced the failure as a notice; swallowing it
              // here only prevents an unhandled rejection.
              onRemove={async () => { await acp.deleteAgent(detected.id).catch(() => { /* notice shown by the store */ }) }}
            />
          )}
        </div>
      </div>

      {/* The install gesture lives OUTSIDE the collapsible body, so a run in
          flight survives collapsing the row, and it shows the command before
          anything runs. It serves a configured agent whose program went
          missing; a new agent is installed by the add wizard. */}
      {installVisible && (
        <div className="dwa-install-strip" role="region" aria-label={acp.label(`${displayName} 安装`, `${displayName} install`)}>
          {installPhase === 'idle' ? (
            <div className="dwa-row-actions">
              <button
                type="button"
                className="dwa-btn"
                aria-label={acp.label(`安装 ${displayName}`, `Install ${displayName}`)}
                onClick={() => { setInstallPhase('confirm') }}
              >
                {acp.label('一键安装', 'Install')}
              </button>
              <span className="dwa-hint">{acp.label('会先给你看要执行的命令', 'You see the command first')}</span>
            </div>
          ) : (
            <>
              <div className="dwa-hint" style={{ marginBottom: 6 }}>{installStatus()}</div>
              <pre className="dwa-mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: '0 0 8px' }}>
                {installResult?.command ?? detected.install?.command ?? ''}
              </pre>
              {/* A failure with no captured output (older host, refused RPC)
                  still has to say WHY — the log tail is not the only evidence. */}
              {installResult?.error !== undefined && (
                <div className="dwa-error" style={{ marginBottom: 6 }}>{installResult.error}</div>
              )}
              {installResult !== undefined && installResult.log.length > 0 && (
                <pre className={installResult.ok ? 'dwa-install-log' : 'dwa-stderr'}>
                  {installResult.log.slice(-12).join('\n')}
                </pre>
              )}
              {installPhase === 'confirm' && (
                <div className="dwa-row-actions" style={{ marginTop: 8 }}>
                  <button type="button" className="dwa-btn dwa-btn-primary" onClick={() => { void runInstall() }}>
                    {acp.label('运行安装', 'Run install')}
                  </button>
                  <button type="button" className="dwa-btn dwa-btn-quiet" onClick={() => { setInstallPhase('idle') }}>
                    {acp.label('取消', 'Cancel')}
                  </button>
                </div>
              )}
              {installPhase === 'done' && (
                <div className="dwa-row-actions" style={{ marginTop: 8 }}>
                  <button type="button" className="dwa-btn dwa-btn-quiet" onClick={() => { setInstallPhase('idle') }}>
                    {acp.label('关闭', 'Dismiss')}
                  </button>
                  <button type="button" className="dwa-btn" onClick={() => { setInstallResult(undefined); setInstallPhase('confirm') }}>
                    {acp.label('重新运行', 'Run again')}
                  </button>
                  {installResult?.ok === true && !detected.detected && (
                    <button type="button" className="dwa-btn" onClick={() => { void acp.detectAgents() }}>
                      {acp.label('重新检测', 'Check again')}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* display-toggled (not conditionally mounted) so an in-progress edit
          survives collapsing the row. */}
      <div className="dwa-agent-body" style={open ? undefined : { display: 'none' }}>
        {stderr.length > 0 && <pre className="dwa-stderr">{stderr.join('\n')}</pre>}
        <nav className="dwa-tabs dwa-detail-tabs" aria-label={acp.label(`${displayName} 配置`, `${displayName} settings`)}>
          {configured && <button type="button" aria-pressed={detailPage === 'models'} onClick={() => setDetailPage('models')}>{acp.label('模型', 'Models')}</button>}
          <button type="button" aria-pressed={detailPage === 'connection'} onClick={() => setDetailPage('connection')}>{acp.label('连接', 'Connection')}</button>
          {loginTab && (
            <button type="button" aria-pressed={detailPage === 'login'} onClick={() => { setDetailPage('login'); setLoginEntries(count => count + 1) }}>
              {acp.label('登录', 'Login')}
            </button>
          )}
          {configured && (
            <button type="button" aria-pressed={detailPage === 'sessions'} onClick={() => { setSessionsEntered(true); setDetailPage('sessions') }}>
              {acp.label('原生会话', 'Native sessions')}
            </button>
          )}
          <button type="button" aria-pressed={detailPage === 'advanced'} onClick={() => setDetailPage('advanced')}>{acp.label('高级', 'Advanced')}</button>
          {/* The login readout's progress, at the right end of the tab row
              rather than in the tab's content: there it pushed every method
              down and back up again on each entry. The row's height is the tab
              buttons', so this moves nothing. The spinner IS a native
              indeterminate `<progress>` (no `value`): assistive tech reads the
              busy state from the element itself, and the clock ticks are
              painted on it by a mask (see `.dwa-tab-spinner`). */}
          {loginTab && detailPage === 'login' && ui.loadingAuthMethods[detected.id] === true && (
            <span className="dwa-tab-status">
              <progress
                className="dwa-tab-spinner"
                aria-label={readingLoginMethodsLabel(acp)}
                title={readingLoginMethodsLabel(acp)}
              />
            </span>
          )}
        </nav>
        {configured && (
          <section className="dwa-subsection" hidden={detailPage !== 'models'}>
            <ModelCatalogBlock
              agentId={detected.id}
              detected={detected}
              acp={acp}
              active={active && open && detailPage === 'models'}
              exposed={form.exposed}
              onExposedChange={exposed => patch({ exposed })}
              autoDiscover={form.autoDiscoverModels}
              onAutoDiscoverChange={autoDiscoverModels => patch({ autoDiscoverModels })}
              nativeVisible={form.nativeVisible}
              onNativeVisibleChange={nativeVisible => patch({ nativeVisible })}
              isDefault={isDefault}
            />
          </section>
        )}
        {/* The login tab is display-toggled like the editors above: a login
            waiting on its terminal window must survive a tab switch or a
            collapsed row. Entering the tab is what probes (see the effect
            above); nothing here probes on its own. */}
        {loginTab && (
          <section className="dwa-subsection" hidden={detailPage !== 'login'}>
            <LoginMethods
              acp={acp}
              agentId={detected.id}
              agentName={displayName}
              variant="strip"
            />
          </section>
        )}
        {configured && sessionsEntered && (
          <section className="dwa-subsection" hidden={detailPage !== 'sessions'}>
            <NativeSessionsBlock
              acp={acp}
              agentId={detected.id}
              agentName={displayName}
              active={active && open && detailPage === 'sessions'}
            />
          </section>
        )}
        <section className="dwa-subsection" hidden={detailPage === 'models' || detailPage === 'login' || detailPage === 'sessions'}>
          <AgentDetails
            acp={acp}
            advancedOpen={detailPage === 'advanced'}
            dirty={dirty}
            detected={detected}
            form={form}
            patch={patch}
            isConfigured={configured}
            isPreset={isPreset}
            newCustom={newCustom}
            formIncomplete={formIncomplete}
            idValid={idValid}
            idTaken={idTaken}
            idDeleted={idDeleted}
            cwdInvalid={cwdInvalid}
            rootsInvalid={rootsInvalid}
            idleInvalid={idleInvalid}
            mcpInvalid={mcpInvalid}
            iconInvalid={iconInvalid}
            saving={saving}
            savedSuccess={savedSuccess}
            saveDeferred={saveDeferred}
            saveNotice={saveNotice}
            saveConfirm={saveConfirm}
            canDefer={saveGateAvailable}
            onSaveCancel={() => {
              setSaveConfirm(undefined)
              setSaveStage(prev => (prev.kind === 'confirming' ? { kind: 'idle' } : prev))
            }}
            onSaveDefer={() => void performSave('defer')}
            onSaveForce={() => void performSave('force')}
            testing={testing}
            testResult={testResult}
            showSaveWarning={showSaveWarning}
            onOpenAdvanced={() => setDetailPage('advanced')}
            onUseDefault={handleUseDefault}
            onSave={() => void handleSave()}
            onTest={() => void handleTest()}
          />
        </section>
      </div>
    </div>
  )
}

/** Row overflow menu: the dangerous actions, plus an inline confirm for each. */
function RowMenu({
  acp,
  canStop,
  sessionCount,
  onStop,
  onRemove,
}: {
  acp: AcpStore
  canStop: boolean
  /** Sessions a stop or delete would interrupt; shown before confirming. */
  sessionCount: number
  onStop: () => void
  onRemove: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState<'stop' | 'remove' | undefined>(undefined)
  const wrap = useRef<HTMLDivElement | null>(null)

  const affected = (): string => acp.label(
    `将影响 ${String(sessionCount)} 个会话。`,
    `${String(sessionCount)} session(s) will be affected.`,
  )

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (wrap.current !== null && event.target instanceof Node && wrap.current.contains(event.target)) return
      setOpen(false)
      setConfirming(undefined)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOpen(false)
      setConfirming(undefined)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const close = (): void => {
    setOpen(false)
    setConfirming(undefined)
  }

  return (
    <div className="dwa-menu-wrap" ref={wrap}>
      <button
        type="button"
        className="dwa-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        title={acp.label('更多操作', 'More actions')}
        onClick={() => {
          setOpen(value => !value)
          setConfirming(undefined)
        }}
      >
        ⋯
      </button>
      {open && (
        <div className="dwa-menu" role="menu">
          {confirming !== undefined ? (
            <div className="dwa-menu-confirm">
              <span className="dwa-hint" style={{ color: 'var(--ntr-warn)' }}>{affected()}</span>
              <button
                type="button"
                className="dwa-btn dwa-btn-danger"
                onClick={() => {
                  close()
                  if (confirming === 'stop') onStop()
                  else void onRemove()
                }}
              >
                {confirming === 'stop'
                  ? acp.label('确认停止？', 'Confirm stop?')
                  : acp.label('确认移除？', 'Confirm remove?')}
              </button>
              <button type="button" className="dwa-btn" onClick={() => setConfirming(undefined)}>
                {acp.label('取消', 'Cancel')}
              </button>
            </div>
          ) : (
            <>
              {canStop && (
                <button
                  type="button"
                  role="menuitem"
                  className="dwa-menu-item"
                  onClick={() => {
                    // Stopping closes live sessions, so a busy agent asks first.
                    // A silent process stops in one click.
                    if (sessionCount > 0) {
                      setConfirming('stop')
                      return
                    }
                    close()
                    onStop()
                  }}
                >
                  {acp.label('停止当前运行实例', 'Stop Running Process')}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="dwa-btn dwa-menu-item dwa-menu-item-danger"
                onClick={() => setConfirming('remove')}
              >
                {acp.label('移除配置', 'Remove')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
