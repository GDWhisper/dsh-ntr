/**
 * The model / thought-level catalog card: one list of every known model whose
 * mark IS the selection, plus the per-agent exposure policies.
 */
import { useEffect, useRef, useState } from 'react'
import type { AcpStore } from '../store.ts'
import type { DetectedAgentInfo } from '../../protocol.ts'
import { configuredProgramKey, effectiveExposedModels } from '../../protocol.ts'
import { formatModelChoiceLabel } from '../agent-label-text.ts'
import { PillSwitch } from '../skills-mcp-preference.tsx'
import { useUi } from './shared.ts'

/** How long a chip edit is coalesced before the lightweight exposure RPC fires. */
const EXPOSURE_SAVE_DEBOUNCE_MS = 400

/** `MM-DD HH:mm`, local time — compact enough for the catalog's status line. */
function formatStamp(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Measure the id cell on row hover so its CSS marquee can reach the end of the
 * text. The id is the only cell that yields width, and the panel is resizable,
 * so the overflow is re-read on every entry rather than cached. The animation
 * itself lives in CSS and only runs while the row is hovered; `title` on the
 * row stays the fallback for reduced-motion users.
 */
function armModelIdMarquee(row: HTMLElement): void {
  const view = row.querySelector<HTMLElement>('.dwa-model-row-value')
  const text = view?.querySelector<HTMLElement>('.dwa-model-row-value-text')
  if (view === null || view === undefined || text === null || text === undefined) return
  const fade = Number.parseFloat(getComputedStyle(view).paddingRight) || 0
  const shift = Math.max(0, text.offsetWidth - (view.clientWidth - fade))
  row.style.setProperty('--dwa-id-shift', `${String(-shift)}px`)
  row.style.setProperty('--dwa-id-duration', `${String(Math.min(4, Math.max(1.2, shift / 30)))}s`)
}

/**
 * Model / thought-level catalog display plus the per-agent exposure policies
 * (auto-discovery and native-selector visibility), as ONE check list: every
 * known model in one column, its mark (`✓` / `+`) being the selection that
 * reaches the NTR surfaces. Unset is the
 * default-open state (every published model is offered), and an explicitly
 * empty selection is a legitimate state (base entry only) — edits save
 * themselves (debounced), so there is no apply button and no second dirty
 * state to lose track of.
 *
 * There used to be a second「已选模型」pane under this one, and it was the same
 * fact a second time: the list above already says what is selected, so the pane
 * below only restated it while pushing the rest of the card off the screen
 * (user report). The two things that only the lower pane could show survived
 * the merge: the bulk clear became a toolbar button, and a model still selected
 * after the agent stopped publishing it gets the strip under the list.
 *
 * The list is ALWAYS shown, never gated on a probe: the marks come from the
 * agent definition (`exposedModels`) and the rows from the host's persisted
 * catalog cache, so opening the card shows what is already configured instead
 * of an empty box that costs one click per visit. 「检测可用模型」 therefore
 * sits with the list and acts as a REFRESH of the rows only — models the
 * agent newly publishes appear (unchecked unless the selection is unset),
 * models it stopped advertising drop out.
 *
 * The auto-discovery switch is a per-agent POLICY, not a one-shot action: it
 * appends models the agent NEWLY publishes to the selection (see
 * `AcpAgentDef.autoDiscoverModels`). It saves itself through the lightweight
 * RPC, so flipping it never restarts the agent process.
 */
export function ModelCatalogBlock({
  agentId,
  detected,
  acp,
  active,
  exposed,
  onExposedChange,
  autoDiscover,
  onAutoDiscoverChange,
  nativeVisible,
  onNativeVisibleChange,
  isDefault,
}: {
  agentId: string
  detected: DetectedAgentInfo
  acp: AcpStore
  /** The card's body is visible; the display read waits for the first expand. */
  active: boolean
  exposed: string[] | undefined
  onExposedChange: (next: string[] | undefined) => void
  autoDiscover: boolean
  onAutoDiscoverChange: (next: boolean) => void
  /** Whether DSH's own model catalog advertises this agent's models. */
  nativeVisible: boolean
  onNativeVisibleChange: (next: boolean) => void
  isDefault: boolean
}) {
  const ui = useUi(acp)
  // Whether THIS card's agent is the one the host picked automatically. Gated on
  // the agent id, not merely on "no explicit default": the hint must not appear
  // under every agent in the roster, and it must disappear the moment another
  // agent becomes the answer.
  const autoSource = ui.defaultAgent === undefined && ui.autoDefault?.agentId === agentId
    ? ui.autoDefault.source
    : undefined
  const [saveError, setSaveError] = useState<string | undefined>(undefined)
  const [search, setSearch] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<string[] | undefined>(undefined)
  const hasPending = useRef(false)
  // In-flight auto-discovery toggle. A ref, not state: the switch saves
  // silently, and a "saving" render here made the row wrap and snap back
  // (user report, 2026-10-21). The guard only prevents double-submits.
  const autoDiscoverBusy = useRef(false)
  // In-flight native-visibility toggle, same ref discipline.
  const nativeVisibleBusy = useRef(false)
  const [nativeVisibleError, setNativeVisibleError] = useState<string | undefined>(undefined)
  // Latest host-confirmed filter: the rollback target when a save fails.
  const serverValue = useRef(exposed)
  serverValue.current = detected.currentConfig?.exposedModels

  const probing = ui.probingModels[agentId] === true
  const probeError = ui.probeErrors[agentId]
  const result = ui.modelCatalogs[agentId]
  const modelChoices = result?.catalog.model?.choices ?? []
  const command = detected.currentConfig?.command ?? ui.agents.find(agent => agent.id === agentId)?.command
  const program = command === undefined ? undefined : configuredProgramKey(command)
  /** Result of the last click on 「检测可用模型」 (what the refresh changed). */
  const [detectNote, setDetectNote] = useState<string | undefined>(undefined)
  // The list folds so a long catalog can be parked. It stays mounted
  // (display-toggled) to keep its scroll position.
  const [collapsed, setCollapsed] = useState(false)

  // Display read, not a probe: the host answers from its persisted catalog
  // cache, so the list already shows the known models the first time the card
  // opens. Gated on `active` because every configured agent's body stays
  // mounted (display-toggled) and a collapsed card has nothing to show.
  useEffect(() => {
    if (!active) return
    void acp.loadCachedModels(agentId)
  }, [active, agentId])

  useEffect(() => () => {
    if (timer.current === undefined) return
    clearTimeout(timer.current)
    // Flush a pending edit instead of dropping it with the unmount (the
    // panel can be closed mid-debounce); the host keeps the last word.
    if (!hasPending.current) return
    hasPending.current = false
    void acp.setExposedModels(agentId, pending.current).catch(() => { /* host keeps its value */ })
  }, [])

  // A failure notice describes ONE failed write of this opt-in. Once the HOST
  // answers with a different value (an `agent/exposure` from another surface),
  // the red line would be accusing a state that no longer exists — and this card
  // stays mounted while collapsed / off-tab, so nothing else would ever clear
  // it. The dependency is the host-confirmed value, NOT the `nativeVisible`
  // prop: the failure path rolls the optimistic edit back, which flips that prop
  // and would erase the very message the rollback exists to explain.
  const serverNativeVisible = detected.currentConfig?.nativeVisible === true
  useEffect(() => {
    setNativeVisibleError(undefined)
  }, [serverNativeVisible])

  const rollback = (error: unknown): void => {
    onExposedChange(serverValue.current === undefined ? undefined : [...serverValue.current])
    setSaveError(error instanceof Error ? error.message : String(error))
  }

  /** Persist a filter now (mode switch); a failure restores the editor. */
  const commit = async (next: string[] | undefined): Promise<void> => {
    setSaveError(undefined)
    try {
      await acp.setExposedModels(agentId, next)
      onExposedChange(next)
    } catch (error) {
      rollback(error)
    }
  }

  /** Persist selection edits after a short idle — several clicks coalesce into one call. */
  const queueExposure = (next: string[] | undefined): void => {
    pending.current = next
    hasPending.current = true
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (!hasPending.current) return
      hasPending.current = false
      void commit(pending.current)
    }, EXPOSURE_SAVE_DEBOUNCE_MS)
  }

  const toggleAutoDiscover = async (next: boolean): Promise<void> => {
    if (autoDiscoverBusy.current) return
    autoDiscoverBusy.current = true
    onAutoDiscoverChange(next)
    setSaveError(undefined)
    try {
      await acp.setAutoDiscoverModels(agentId, next)
    } catch (error) {
      onAutoDiscoverChange(!next)
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      autoDiscoverBusy.current = false
    }
  }

  /**
   * The native-selector opt-in is a lightweight RPC here for the same reason as
   * auto-discovery: it saves itself, never goes through `agent/save` (which
   * stops the child and kills live sessions). Local error state, because the
   * message belongs next to this control, not in the catalog's save line.
   */
  const toggleNativeVisible = async (next: boolean): Promise<void> => {
    if (nativeVisibleBusy.current) return
    nativeVisibleBusy.current = true
    onNativeVisibleChange(next)
    setNativeVisibleError(undefined)
    try {
      await acp.setNativeVisible(agentId, next)
    } catch (error) {
      onNativeVisibleChange(!next)
      setNativeVisibleError(error instanceof Error ? error.message : String(error))
    } finally {
      nativeVisibleBusy.current = false
    }
  }

  const query = search.trim().toLowerCase()
  const visibleChoices = query === ''
    ? modelChoices
    : modelChoices.filter(choice =>
      choice.name.toLowerCase().includes(query) || choice.value.toLowerCase().includes(query))
  const isFiltered = query !== ''

  // Unset means DEFAULT-OPEN: every model the agent publishes is offered. An
  // explicit array — including `[]` — is the user's narrowing. The same rule
  // lives in `effectiveExposedModels`, shared with the host.
  const basis = effectiveExposedModels(exposed, modelChoices.map(choice => choice.value))
  const selected = new Set(basis)
  // Selected values the last probe does not list. Still saved and still usable,
  // so they are NOT silently dropped from the card — the old lower pane was the
  // only surface that named them, and dropping them silently would make the
  // count above disagree with what is actually configured.
  //
  // Two different situations, and they must not share a sentence. Once the
  // catalog HAS been read, a selected value missing from it is genuinely
  // withdrawn. Before that read — `null` from `agent/cached-models`, an older
  // host half, a read in flight — nothing is known about any model, and calling
  // them withdrawn was a lie that also put a one-click delete under every one of
  // them. The rows still get listed (they are checked, and this is the only
  // place that names them), just without the accusation.
  const catalogKnown = result !== undefined
  const catalogValues = new Set(modelChoices.map(choice => choice.value))
  const unverifiedChoices = catalogKnown ? [] : basis
  const droppedChoices = catalogKnown ? basis.filter(value => !catalogValues.has(value)) : []
  const selectedInCatalog = basis.length - droppedChoices.length - unverifiedChoices.length
  const visibleSelected = visibleChoices.filter(choice => selected.has(choice.value)).length

  const apply = (next: string[]): void => {
    // Selecting every published model IS the unset default: collapse it so a
    // later agent catalog addition keeps flowing in, and the form matches the
    // persisted definition (no spurious dirty state).
    //
    // The length check counts `next` WHOLE, stale values included, and that is
    // load-bearing: comparing against the published models alone would collapse
    // a mixed selection like [A, B, S] (S no longer published) to `undefined`,
    // and `undefined` means "the catalog", which would silently DROP S — the
    // exact loss the stale strip exists to make visible. So a selection that
    // happens to cover the whole catalog stays explicit while a stale value
    // rides along; the cost is that new models do not auto-join in that one
    // state, which is the conservative side of the trade.
    const wholeCatalog = modelChoices.length > 0
      && next.length === modelChoices.length
      && modelChoices.every(choice => next.includes(choice.value))
    const value = wholeCatalog ? undefined : next
    onExposedChange(value)
    queueExposure(value)
  }

  const toggleChoice = (value: string): void => {
    apply(selected.has(value) ? basis.filter(v => v !== value) : [...basis, value])
  }

  /** Add every model matching the current search that is not selected yet. */
  const addVisible = (): void => {
    const added = visibleChoices.map(choice => choice.value).filter(value => !selected.has(value))
    if (added.length === 0) return
    apply([...basis, ...added])
  }

  const clearAll = (): void => {
    if (basis.length === 0) return
    apply([])
  }

  /**
   * Refresh the list from the agent: re-probe, then report what moved.
   * The note is what makes the button legible — a refresh that changes nothing
   * looks identical to a dead button otherwise (the catalog `updatedAt` does
   * not even move, since the host keeps the entry when the answer is equal).
   */
  const detect = async (): Promise<void> => {
    const before = new Set(modelChoices.map(choice => choice.value))
    setDetectNote(undefined)
    await acp.probeModels(agentId)
    const state = acp.getSnapshot()
    if (state.probeErrors[agentId] !== undefined) return
    const afterResult = state.modelCatalogs[agentId]
    const after = afterResult?.catalog.model?.choices ?? []
    const afterValues = new Set(after.map(choice => choice.value))
    const added = after.filter(choice => !before.has(choice.value)).length
    const removed = [...before].filter(value => !afterValues.has(value)).length
    const modelNote = added === 0 && removed === 0
      ? acp.label('目录无变化', 'Catalog unchanged')
      : acp.label(
        `新增 ${String(added)} · 移除 ${String(removed)}`,
        `${String(added)} added · ${String(removed)} removed`,
      )
    const thoughtProbe = afterResult?.thoughtProbe
    const thoughtNote = thoughtProbe === undefined || thoughtProbe.total === 0
      ? undefined
      : thoughtProbe.truncated
        ? acp.label(
          `思考等级已同步 ${String(thoughtProbe.probed)}/${String(thoughtProbe.total)}（部分未完成）`,
          `thought levels synced ${String(thoughtProbe.probed)}/${String(thoughtProbe.total)} (partial)`,
        )
        : thoughtProbe.skipped > 0
          ? acp.label(
            `思考等级已同步 ${String(thoughtProbe.probed)}/${String(thoughtProbe.total)}（跳过 ${String(thoughtProbe.skipped)}）`,
            `thought levels synced ${String(thoughtProbe.probed)}/${String(thoughtProbe.total)} (${String(thoughtProbe.skipped)} skipped)`,
          )
          : acp.label(
            `思考等级已同步 ${String(thoughtProbe.probed)}/${String(thoughtProbe.total)}`,
            `thought levels synced ${String(thoughtProbe.probed)}/${String(thoughtProbe.total)}`,
          )
    setDetectNote(thoughtNote === undefined ? modelNote : `${modelNote} · ${thoughtNote}`)
  }

  const selectionBadge = exposed === undefined && modelChoices.length === 0
    ? acp.label('默认全部', 'All by default')
    : modelChoices.length > 0
      ? acp.label(
        `已选 ${String(selectedInCatalog)}/${String(modelChoices.length)}`,
        `Selected ${String(selectedInCatalog)}/${String(modelChoices.length)}`,
      )
      : acp.label(`已选 ${String(basis.length)}`, `Selected ${String(basis.length)}`)

  // Freshness of the cached list (a probe that finds nothing new keeps the old
  // stamp by design — see `detect`), superseded by the click's own outcome.
  const catalogStatus = detectNote ?? (
    result !== undefined && result.updatedAt > 0
      ? acp.label(`目录更新于 ${formatStamp(result.updatedAt)}`, `Catalog from ${formatStamp(result.updatedAt)}`)
      : undefined
  )

  const emptyCopy = visibleChoices.length > 0
    ? undefined
    : modelChoices.length > 0
      ? acp.label('无匹配模型', 'No matching models')
      : result === undefined
        ? acp.label('尚未读取模型目录，点「检测可用模型」从 Agent 读取。', 'No catalog yet — click "Detect available models" to read it from the agent.')
        : acp.label('该 Agent 未暴露模型选择器（category: model）。', 'This agent exposes no model selector (category: model).')

  // A filter can hide everything the user checked, and then the list looks like
  // nothing is selected while the badge counts otherwise. Say how many checked
  // rows the filter is hiding instead of letting the two disagree.
  const hiddenSelected = query === ''
    ? 0
    : basis.filter(value => !visibleChoices.some(choice => choice.value === value)).length

  return (
    <div>
      {!isDefault && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="dwa-btn" onClick={() => void acp.setDefaultAgent(agentId)}>
            {acp.label('设为默认智能体', 'Set as default agent')}
          </button>
          {/* Which agent serves new NTR sessions while nothing is explicit, and
              why. One line, next to the gesture that would override it (the
              settings copy budget, constraint 33). */}
          {autoSource !== undefined && (
            <span className="dwa-hint">
              {autoSource === 'last-used'
                ? acp.label('未设默认，自动沿用上次使用的智能体', 'No default set; reusing the agent you used last')
                : acp.label('未设默认，自动选用名册中的第一个智能体', 'No default set; using the first agent in the roster')}
            </span>
          )}
        </div>
      )}
      {isDefault && (
        // This default belongs to the plugin, not the deployment model route.
        <div className="dwa-hint" style={{ marginTop: 8 }}>
          {acp.label(
            '当前为默认智能体：新的 NTR 会话由它服务，不影响其他模式的默认模型。',
            "This is the default agent for new NTR sessions; other modes' default models are untouched.",
          )}
        </div>
      )}

      {/* Two switches that govern WHERE these models are offered, laid out as
          one card: option on the left, its explanation on the right. The right
          column is what aligns them into a single reading edge — a plain flex
          row let each copy collapse into a narrow ribbon beside its label and
          left a dead column at the panel's right edge (user report). */}
      <div className="dwa-model-switches">
        <div className="dwa-model-switch">
          <div className="dwa-model-switch-control">
            <PillSwitch
              checked={autoDiscover}
              label={acp.label('自动发现新模型', 'Auto-discover new models')}
              title={acp.label(
                'Agent 新发布的模型会自动加入已选列表。默认「全部可用」时新模型本来就会列出；这条只在已手动收窄后生效。首次检测到的目录只作为基线，不会把整份目录写进配置。',
                'Models the agent newly publishes are added to the selected list. While the list is left unset (all models), new models are offered anyway; this only matters after you narrow the list. The first observed catalog is only a baseline and is never written into the definition wholesale.',
              )}
              onChange={checked => void toggleAutoDiscover(checked)}
            />
            <span
              className="dwa-switch"
              aria-hidden="true"
              title={acp.label(
                'Agent 新发布的模型会自动加入已选列表。默认「全部可用」时新模型本来就会列出；这条只在已手动收窄后生效。首次检测到的目录只作为基线，不会把整份目录写进配置。',
                'Models the agent newly publishes are added to the selected list. While the list is left unset (all models), new models are offered anyway; this only matters after you narrow the list. The first observed catalog is only a baseline and is never written into the definition wholesale.',
              )}
              onClick={() => void toggleAutoDiscover(!autoDiscover)}
            >
              {acp.label('自动发现新模型', 'Auto-discover new models')}
            </span>
          </div>
          <div className="dwa-model-switch-copy">
            <span className="dwa-setting-copy">
              {acp.label('已收窄列表时，新增模型自动加入已选；默认全部可用状态不受影响。', 'After you narrow the list, new models join the selection automatically; the unset default already offers them.')}
            </span>
          </div>
        </div>

        {/* Sits with the model surfaces it affects, not under 「高级」: the switch
            is about where these models are OFFERED, which is this card's
            question. It still saves itself (`agent/set-native-visible`) and never
            rides `agent/save`, whose payload would restart the child. */}
        <div className="dwa-model-switch">
          <div className="dwa-model-switch-control">
            <PillSwitch
              checked={nativeVisible}
              label={acp.label('原生会话模式可见', 'Visible in native conversation modes')}
              title={acp.label(
                '实验性兼容功能：开启后，原生会话的模型列表会列出本 Agent 勾选的模型（供移动端等外部界面调用），所有对话都能看到并选中。选中不会切入 NTR 模式：没有 ACP / 命令与技能菜单、没有智能体权限切换与 NTR 视图、标准模式超长切模型仍受宿主压缩限制。已锁定到其他 Agent 的对话会拒绝这次选择。',
                'Experimental compatibility feature: when on, native conversations list this agent\'s selected models (for mobile/external UIs), selectable everywhere. Picking one does NOT switch to NTR mode: no ACP / commands or skills menu, no agent permission switching or NTR view tab, and non-NTR model switches past the compaction threshold still fail. Conversations locked to another agent refuse the pick.',
              )}
              onChange={checked => void toggleNativeVisible(checked)}
            />
            <span
              className="dwa-switch"
              aria-hidden="true"
              title={acp.label(
                '实验性兼容功能：开启后，原生会话的模型列表会列出本 Agent 勾选的模型（供移动端等外部界面调用），所有对话都能看到并选中。选中不会切入 NTR 模式：没有 ACP / 命令与技能菜单、没有智能体权限切换与 NTR 视图、标准模式超长切模型仍受宿主压缩限制。已锁定到其他 Agent 的对话会拒绝这次选择。',
                'Experimental compatibility feature: when on, native conversations list this agent\'s selected models (for mobile/external UIs), selectable everywhere. Picking one does NOT switch to NTR mode: no ACP / commands or skills menu, no agent permission switching or NTR view tab, and non-NTR model switches past the compaction threshold still fail. Conversations locked to another agent refuse the pick.',
              )}
              onClick={() => void toggleNativeVisible(!nativeVisible)}
            >
              {acp.label('原生会话模式可见', 'Visible in native conversation modes')}
            </span>
            <span className="dwa-badge dwa-badge-warn">{acp.label('实验性', 'Experimental')}</span>
          </div>
          <div className="dwa-model-switch-copy">
            <span className="dwa-setting-copy">
              {acp.label(
                '开启后，所有原生会话的模型列表都会列出本 Agent 勾选的模型；选中不切入 NTR 模式，能力受限。',
                "When on, every native conversation lists this agent's selected models; picking one does not enter NTR mode, so capabilities are limited.",
              )}
            </span>
            {nativeVisible && (
              <div className="dwa-deadline-warn" style={{ marginTop: 0 }}>
                {acp.label(
                  '实验性兼容限制：仅提供基础对话与审批。不支持 ACP 原生 / 命令与技能菜单（/compact 等重名命令会被宿主拦截）、智能体权限切换及 NTR 过程视图；非 NTR 模式下超长对话（默认约 83.8 万 tokens 后）切模型仍会受宿主压缩机制拦截。请勿在宿主设置中将其选作翻译、时间线或自动审查等辅助模型（会被拒绝）。完整功能请使用 NTR 模式。',
                  'Experimental compatibility limits: basic chat and approvals only. ACP / commands & skills (host names like /compact are intercepted), agent permission switching, and the NTR view tab are unavailable; in non-NTR modes, switching models past the host compaction threshold (~838K tokens by default) is still blocked. Do not pick it as a host auxiliary model such as translation, timeline, or auto-review (those calls are rejected). Use NTR mode for full support.',
                )}
              </div>
            )}
            {nativeVisibleError !== undefined && <div className="dwa-error">{nativeVisibleError}</div>}
          </div>
        </div>
      </div>
      {saveError !== undefined && <div className="dwa-error" style={{ marginTop: 4 }}>{saveError}</div>}
      {probeError !== undefined && (
        <div className="dwa-error" style={{ marginTop: 8, wordBreak: 'break-word' }}>
          ⚠ {acp.label('模型检测失败：', 'Model detection failed: ')}{probeError}
        </div>
      )}

      {/* Always rendered, never gated on a probe: the selection is known from
          the agent definition and the rows from the host's persisted catalog
          cache. A card that only fills in after a click makes the configured
          state invisible on every visit. */}
      <div className="dwa-model-section">
        <div className="dwa-model-toolbar">
          <span className="dwa-form-label">
            {acp.label('对话中可见的模型', 'Models offered in the conversation')}
            <span
              className="dwa-hint"
              style={{ marginLeft: 6, fontWeight: 400 }}
              title={acp.label(
                '未手动设置时默认全部模型可用；取消勾选即开始收窄。NTR 菜单只列出这里勾选的模型，未勾选的仍可用——正在生效的那个也会以「· 当前」列出来。',
                'Left unset, every model the agent publishes is offered; unchecking narrows the list. NTR menus list only what is checked here; unchecked models still work, and the one in force is still listed as current.',
              )}
            >
              {acp.label('仅影响菜单可见性', 'Menu visibility only')}
            </span>
          </span>
          <span className="dwa-badge dwa-badge-info">{selectionBadge}</span>
          {/* Freshness of the list stays on the header line, right-aligned; the
              controls below it wrap as one unit. */}
          {catalogStatus !== undefined && <span className="dwa-hint dwa-model-status">{catalogStatus}</span>}
          <div className="dwa-model-toolbar-actions">
            {/* Sits with the list it acts on: a refresh of the rows only.
                Detection is not what reveals the models — the cache read above
                already does — so keeping it at the top made it read as the
                price of seeing anything at all. */}
            <button
              type="button"
              className="dwa-btn dwa-btn-secondary"
              disabled={probing}
              onClick={() => void detect()}
              title={acp.label(
                '重新读取 Agent 的模型目录：新增的加入列表，已下架的从列表移除；已勾选的不受影响。',
                'Re-read the agent catalog: newly published models join the list, withdrawn ones drop out. Your checks are untouched.',
              )}
            >
              {probing ? acp.label('模型检测中...', 'Probing models...') : acp.label('检测可用模型', 'Detect available models')}
            </button>
            <input
              className="dwa-input dwa-model-search"
              aria-label={acp.label('搜索模型', 'Search models')}
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={acp.label('搜索模型…', 'Search models…')}
            />
          </div>
        </div>

        <div className={`dwa-model-pane${collapsed ? ' is-collapsed' : ''}`}>
          <div className="dwa-model-pane-head">
            <span>{acp.label('全部模型', 'All models')}</span>
            {result !== undefined && <span className="dwa-badge">{modelChoices.length}</span>}
            {result !== undefined && modelChoices.length > 0 && (
              <span className="dwa-hint" style={{ fontWeight: 400 }}>
                {isFiltered
                  ? acp.label(
                    `已筛选 ${String(visibleChoices.length)} · 已勾选 ${String(visibleSelected)}`,
                    `Filtered ${String(visibleChoices.length)} · Checked ${String(visibleSelected)}`,
                  )
                  : acp.label(
                    `已勾选 ${String(selectedInCatalog)}`,
                    `Checked ${String(selectedInCatalog)}`,
                  )}
              </span>
            )}
            {/* Bulk actions sit on the list they act on. 「全部取消」 used to
                live in the 已选模型 pane's head; that pane is gone, and clear
                belongs beside its opposite, not in the toolbar. */}
            <button
              type="button"
              className="dwa-btn dwa-btn-secondary"
              disabled={visibleChoices.length === 0}
              onClick={addVisible}
              title={acp.label('把当前搜索范围内的模型全部勾选', 'Check every model matching the current search')}
            >
              {acp.label('全部勾选', 'Check all')}
            </button>
            <button
              type="button"
              className="dwa-btn dwa-btn-secondary"
              disabled={basis.length === 0}
              onClick={clearAll}
              title={acp.label(
                '取消勾选全部模型（含当前搜索隐藏的、以及已下架仍选中的）：菜单只保留当前正在使用的那个。',
                'Uncheck every model — including ones hidden by the current search and ones no longer published — so only the model in use stays listed.',
              )}
            >
              {acp.label('全部取消', 'Clear all')}
            </button>
            <button
              type="button"
              className="dwa-caret-btn"
              aria-expanded={!collapsed}
              aria-label={collapsed ? acp.label('展开模型列表', 'Expand the model list') : acp.label('收起模型列表', 'Collapse the model list')}
              onClick={() => setCollapsed(value => !value)}
              title={collapsed ? acp.label('展开模型列表', 'Expand the model list') : acp.label('收起模型列表', 'Collapse the model list')}
            >
              <span className="dwa-caret" aria-hidden>{collapsed ? '▸' : '▾'}</span>
            </button>
          </div>
          <div className="dwa-model-list">
            {visibleChoices.map(choice => {
              const checked = selected.has(choice.value)
              const display = formatModelChoiceLabel(program, choice.name)
              const hasDescription = choice.description !== undefined
                && choice.description.trim() !== ''
                && choice.description !== choice.group
              // group 前缀仅来自 agent 返回的 SessionConfigSelectGroup（见 impl.ts
              // pushCatalogChoice）；供应商可见性兜底靠原样展示 value，严禁从
              // value 路径截取供应商段做标签（约束 8）。
              const title = choice.description === undefined
                ? choice.value
                : `${choice.value}\n${choice.description}`
              return (
                <button
                  type="button"
                  key={choice.value}
                  className={`dwa-model-row${checked ? ' is-on' : ''}`}
                  title={title}
                  // The ✓ / + glyph is now the ONLY selection indicator on the
                  // card (the second pane that used to state the selection in
                  // words is gone), so the state has to reach assistive tech
                  // too: `aria-pressed` carries it, the glyph is decoration.
                  aria-pressed={checked}
                  onClick={() => toggleChoice(choice.value)}
                  onPointerEnter={event => { armModelIdMarquee(event.currentTarget) }}
                >
                  <span className="dwa-model-row-mark" aria-hidden>{checked ? '✓' : '+'}</span>
                  <span className="dwa-model-row-name">
                    {choice.group !== undefined && <span style={{ opacity: 0.7 }}>{choice.group} · </span>}
                    {hasDescription ? display.inline : display.label}
                  </span>
                  {choice.value !== choice.name && (
                    <span className="dwa-model-row-value">
                      <span className="dwa-model-row-value-text">{choice.value}</span>
                    </span>
                  )}
                  {/* Credit / capability notes belong on the row itself: the
                      list exists to compare models, and a hover-only price
                      cannot be scanned. Grouped choices reuse the group label
                      as their fallback description — that one is already
                      printed before the name. */}
                  {hasDescription && (
                    <span className="dwa-model-row-desc">{choice.description}</span>
                  )}
                  {!hasDescription && display.trailing !== undefined && (
                    <span className="dwa-model-row-desc">{display.trailing}</span>
                  )}
                </button>
              )
            })}
            {emptyCopy !== undefined && <span className="dwa-hint dwa-model-empty">{emptyCopy}</span>}
            {hiddenSelected > 0 && (
              <span className="dwa-hint dwa-model-empty">
                {acp.label(
                  `当前筛选另有 ${String(hiddenSelected)} 个已勾选的模型未显示，清除搜索即可看到。`,
                  `${String(hiddenSelected)} checked model(s) are hidden by this filter — clear the search to see them.`,
                )}
              </span>
            )}
          </div>
        </div>

        {/* Models still selected that the agent no longer publishes. The old
            已选模型 pane was the only place they were named, so this strip is
            what keeps「已下架但还选着」visible instead of letting the count
            above describe a row nobody can see. Not folded with the list: it is
            an exception, and an exception behind a fold is a hidden fact. */}
        {droppedChoices.length > 0 && (
          <div className="dwa-model-stale">
            {/* No dwa-hint class here: it carries muted ink and would paint
                this sentence gray on the warning surface that exists to warn.
                The type comes from the strip itself. */}
            <span>
              {acp.label(
                `已下架但仍选中 ${String(droppedChoices.length)} 个：Agent 不再提供，菜单里不会出现；重新提供后自动恢复。`,
                `${String(droppedChoices.length)} selected but no longer published: the agent stopped offering them, so they are not listed in menus; they come back if published again.`,
              )}
            </span>
            <div className="dwa-chip-list">
              {droppedChoices.map(value => (
                <button
                  key={value}
                  type="button"
                  className="dwa-chip"
                  // The chip's own text IS the model id, so the action goes in
                  // the accessible name instead of a `title` nobody tabbing
                  // through would read.
                  aria-label={acp.label(`取消勾选 ${value}`, `Uncheck ${value}`)}
                  title={acp.label(`取消勾选 ${value}`, `Uncheck ${value}`)}
                  onClick={() => toggleChoice(value)}
                >
                  {value} ×
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Checked, but the catalog has never been read, so there is nothing to
            check them against. Same chips, neutral tone, no claim either way:
            the rows have to stay reachable (this is the only surface that names
            them) without being accused of anything. */}
        {unverifiedChoices.length > 0 && (
          <div className="dwa-model-stale is-neutral">
            <span>
              {acp.label(
                `已选 ${String(unverifiedChoices.length)} 个：尚未读取模型目录，暂无法核对它们是否仍在列表里。`,
                `${String(unverifiedChoices.length)} selected — the catalog has not been read yet, so there is nothing to check them against.`,
              )}
            </span>
            <div className="dwa-chip-list">
              {unverifiedChoices.map(value => (
                <button
                  key={value}
                  type="button"
                  className="dwa-chip"
                  aria-label={acp.label(`取消勾选 ${value}`, `Uncheck ${value}`)}
                  title={acp.label(`取消勾选 ${value}`, `Uncheck ${value}`)}
                  onClick={() => toggleChoice(value)}
                >
                  {value} ×
                </button>
              ))}
            </div>
          </div>
        )}

        {result?.catalog.thought !== undefined && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="dwa-form-label">{acp.label('思考等级', 'Thought Levels')}</span>
            {result.catalog.thought.choices.map(choice => (
              <span key={choice.value} className="dwa-badge" title={choice.description}>
                {choice.name}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
