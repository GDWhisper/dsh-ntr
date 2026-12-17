import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  AcpAdvisorChannel,
  AcpAdvisorMode,
  AcpAdvisorModelRef,
  AcpAdvisorSessionRoute,
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AgentCatalogResult,
  AgentView,
} from '../protocol.ts'
import {
  ADVISOR_CHANNELS,
  advisorChannelConfigured,
  advisorMasterEnabled,
  advisorModelStale,
  advisorSessionEnabled,
  advisorSessionSettings,
} from '../protocol.ts'
import { openAcpSettingsDialog, splitAcpModelId } from './acp-ui.tsx'
import {
  handleNativeMenuKey,
  NativeMenuAction,
  NativeMenuGroup,
  NativeMenuList,
  NativeMenuOption,
  NativeMenuSearch,
  NativeMenuStatus,
  popupPlaced,
  popupStyle,
  useAnchoredPopup,
} from './native-select.tsx'
import type { SearchableSelectOption } from './panel/searchable-select.tsx'
import type { AcpStore, UiState } from './store.ts'

/** The states the composer trigger and the card's header name. `hidden` is never rendered by the control. */
export type AdvisorStatus = 'hidden' | 'on' | 'off' | 'unconfigured'

/** Effective advisor state derived from the live settings + the session answer. */
export interface AdvisorControlState {
  configured: boolean
  masterEnabled: boolean
  enabled: boolean
  status: AdvisorStatus
}

export function advisorControlState(
  state: AcpAdvisorSessionState,
  live: AcpAdvisorSettings | undefined,
): AdvisorControlState {
  // A session route replaces the global selection, even when it has no model.
  const effective = live === undefined ? undefined : advisorSessionSettings(live, state.sessionRoute)
  const configured = effective !== undefined ? advisorChannelConfigured(effective) : state.configured
  const masterEnabled = advisorMasterEnabled(state, live)
  const enabled = advisorSessionEnabled(state, live)
  return {
    configured,
    masterEnabled,
    enabled,
    status: !masterEnabled ? 'hidden' : !configured ? 'unconfigured' : enabled ? 'on' : 'off',
  }
}

/** What the card says about the active channel and its primary model. */
export interface AdvisorChannelSummary {
  channel: string
  model?: string
  fallback?: string
  /** Native primary model absent from a loaded host model catalog. */
  stale?: true
  /** Native fallback models absent from a loaded host model catalog. */
  staleFallbacks?: number
}

export type AdvisorSummarySettings = Pick<
  AcpAdvisorSettings,
  'channel' | 'model' | 'acp' | 'fallbacks' | 'acpFallbacks'
>

function variantModelName(catalog: AgentCatalogResult | undefined, model: string): string | undefined {
  for (const variant of catalog?.variants ?? []) {
    if (splitAcpModelId(variant.id).choice === model) return variant.name
  }
  return undefined
}

export function advisorChannelSummary(
  label: (zh: string, en: string) => string,
  live: AdvisorSummarySettings,
  ui: Pick<UiState, 'agents' | 'seatCatalogs' | 'advisorModels' | 'advisorModelsComplete'>,
): AdvisorChannelSummary {
  if (live.channel === 'acp') {
    const agentId = live.acp?.agentId
    const model = live.acp?.model
    const agent = agentId === undefined ? undefined : ui.agents.find(entry => entry.id === agentId)
    const agentTitle = agent?.title ?? agentId
    const channel = agentTitle === undefined ? 'ACP' : label(`ACP · ${agentTitle}`, `ACP · ${agentTitle}`)
    const modelName =
      agentId === undefined || model === undefined ? undefined : variantModelName(ui.seatCatalogs[agentId], model)
    return {
      channel,
      ...(model === undefined ? {} : { model: modelName ?? model }),
      ...(live.acpFallbacks.length > 0
        ? {
            fallback: label(
              `另有 ${String(live.acpFallbacks.length)} 个兜底`,
              `${String(live.acpFallbacks.length)} fallback(s)`,
            ),
          }
        : {}),
    }
  }
  const ref = live.model
  const option =
    ref === undefined
      ? undefined
      : ui.advisorModels?.find(entry => entry.provider === ref.provider && entry.model === ref.model)
  const stale = ref !== undefined && advisorModelStale(ref, ui.advisorModels, ui.advisorModelsComplete)
  const staleFallbacks = live.fallbacks.filter(entry =>
    advisorModelStale(entry, ui.advisorModels, ui.advisorModelsComplete),
  ).length
  return {
    channel: label('原生模型', 'Native model'),
    ...(ref === undefined ? {} : { model: option?.name ?? `${ref.provider} / ${ref.model}` }),
    ...(stale ? { stale: true as const } : {}),
    ...(live.fallbacks.length > 0
      ? {
          fallback: label(
            `另有 ${String(live.fallbacks.length)} 个兜底`,
            `${String(live.fallbacks.length)} fallback(s)`,
          ),
        }
      : {}),
    ...(staleFallbacks > 0 ? { staleFallbacks } : {}),
  }
}

export interface AdvisorPopoverProps {
  acp: AcpStore
  ui: UiState
  state: AcpAdvisorSessionState
  panelId: string
  anchor: HTMLElement | undefined
  /** A write (switch or route) is in flight for this session. */
  saving: boolean
  modeSaving: boolean
  modeError?: string
  /** Failure of the last write for this session, shown in-card. */
  error?: string
  onSetMode(mode: AcpAdvisorMode): void
  onSetEnabled(enabled: boolean | null): void
  onSetRoute(route: AcpAdvisorSessionRoute | null): void
  onClose(): void
}

function encodeRef(ref: AcpAdvisorModelRef): string {
  return JSON.stringify([ref.provider, ref.model])
}

function encodePair(agentId: string, model: string): string {
  return JSON.stringify([agentId, model])
}

function agentLabel(agent: AgentView): string {
  const title = agent.title ?? agent.id
  return title === agent.id ? agent.id : `${title} (${agent.id})`
}

function variantChoices(catalog: AgentCatalogResult | undefined): Array<{ model: string; label: string }> {
  const out: Array<{ model: string; label: string }> = []
  const seen = new Set<string>()
  for (const variant of catalog?.variants ?? []) {
    const choice = splitAcpModelId(variant.id).choice
    if (choice === undefined || choice === '' || seen.has(choice)) continue
    seen.add(choice)
    out.push({ model: choice, label: variant.name })
  }
  return out
}

export function AdvisorPopover(props: AdvisorPopoverProps): ReactNode {
  const {
    acp, ui, state, panelId, anchor, saving, modeSaving, modeError, error,
    onSetMode, onSetEnabled, onSetRoute, onClose,
  } = props
  const live = ui.advisor
  const view = advisorControlState(state, live)
  const mode = live?.mode ?? state.mode ?? 'proactive'
  const { menuRef, position } = useAnchoredPopup(true, anchor, 'start')
  const [pane, setPane] = useState<'root' | 'model' | 'details'>('root')
  const [query, setQuery] = useState('')
  const focusedPane = useRef<string | undefined>(undefined)
  const backTo = useRef<'model' | 'details' | undefined>(undefined)
  const searchRef = useRef<HTMLInputElement>(null)
  const returnToRoot = (): void => {
    if (pane !== 'root') backTo.current = pane
    setQuery('')
    setPane('root')
  }

  const sessionRoute = state.sessionRoute
  const displayRoute: AcpAdvisorSessionRoute | undefined = state.route ?? sessionRoute
  // Session choices drop global fallbacks rather than merging with them.
  const summarySettings: AdvisorSummarySettings | undefined =
    live !== undefined
      ? advisorSessionSettings(live, sessionRoute)
      : displayRoute === undefined
        ? undefined
        : {
            channel: displayRoute.channel,
            model: displayRoute.model,
            acp: displayRoute.acp,
            fallbacks: [],
            acpFallbacks: [],
          }
  const channel: AcpAdvisorChannel = summarySettings?.channel ?? 'native'
  const model = summarySettings?.model
  const acpAgentId = summarySettings?.acp?.agentId
  const acpModel = summarySettings?.acp?.model
  const agents = ui.agents
  const selectedAgent = agents.find(agent => agent.id === acpAgentId)
  const catalog = acpAgentId === undefined ? undefined : ui.seatCatalogs[acpAgentId]
  const probed = catalog?.probed === true
  const choices = variantChoices(catalog)

  // These are cache reads, never agent probes or process starts.
  useEffect(() => {
    void acp.advisor.refreshModels()
  }, [acp])
  useEffect(() => {
    if (channel === 'acp' && acpAgentId !== undefined) void acp.loadAgentCatalog(acpAgentId)
  }, [acp, channel, acpAgentId])

  useEffect(() => {
    if (focusedPane.current === pane || !popupPlaced(anchor, position)) return
    focusedPane.current = pane
    const previous = pane === 'root' ? backTo.current : undefined
    backTo.current = undefined
    const target =
      previous !== undefined
        ? menuRef.current?.querySelector<HTMLElement>(`[data-advisor-drill="${previous}"]`)
        : pane === 'model'
          ? (searchRef.current ?? menuRef.current?.querySelector<HTMLElement>('select, button'))
          : pane === 'details'
            ? (menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')
              ?? menuRef.current?.querySelector<HTMLElement>('[data-advisor-back]'))
            : menuRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')
    target?.focus()
  }, [pane, anchor, position, menuRef])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented) return
      const editable = event.target instanceof Element && event.target.matches('input, select, textarea')
      const inside = event.target instanceof Node && menuRef.current?.contains(event.target) === true
      if (event.key !== 'Escape' && !(event.key === 'ArrowLeft' && pane !== 'root' && !editable && inside)) return
      event.preventDefault()
      event.stopPropagation()
      if (pane !== 'root') returnToRoot()
      else {
        onClose()
        anchor?.focus()
      }
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (menuRef.current?.contains(event.target) === true || anchor?.contains(event.target) === true) return
      onClose()
      anchor?.focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [pane, anchor, menuRef, onClose])

  const summary = summarySettings === undefined ? undefined : advisorChannelSummary(acp.label, summarySettings, ui)
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const staleModelDetail = acp.label(
    '宿主已不再提供该模型，请重新选择。',
    'The host no longer offers this model; pick another one.',
  )
  const nativeChoices = ui.advisorModels ?? []
  const modelInChoices =
    model !== undefined &&
    nativeChoices.some(option => option.provider === model.provider && option.model === model.model)
  const nativeStale =
    model !== undefined && !modelInChoices && advisorModelStale(model, ui.advisorModels, ui.advisorModelsComplete)
  const nativeValue = model === undefined ? '' : encodeRef(model)
  const nativeOptions: SearchableSelectOption[] = nativeChoices.map(option => ({
    id: encodeRef({ provider: option.provider, model: option.model }),
    label: option.name,
    group: option.providerName ?? option.provider,
  }))
  if (model !== undefined && !modelInChoices) {
    nativeOptions.push({
      id: encodeRef(model),
      label: `${model.provider}/${model.model}${nativeStale ? staleSuffix : ''}`,
      ...(nativeStale ? { detail: staleModelDetail } : {}),
    })
  }
  const pickNative = (raw: string): void => {
    if (raw === '') {
      if (model !== undefined) onSetRoute({ channel: 'native' })
      return
    }
    const picked = nativeChoices.find(option => encodeRef({ provider: option.provider, model: option.model }) === raw)
    if (
      picked !== undefined &&
      (sessionRoute === undefined || model === undefined || model.provider !== picked.provider || model.model !== picked.model)
    ) {
      onSetRoute({ channel: 'native', model: { provider: picked.provider, model: picked.model } })
    }
  }

  const acpModelInChoices = acpModel !== undefined && choices.some(choice => choice.model === acpModel)
  const acpStale = acpModel !== undefined && !acpModelInChoices && probed
  const acpValue = acpAgentId === undefined || acpModel === undefined ? '' : encodePair(acpAgentId, acpModel)
  const acpGroup = selectedAgent === undefined ? (acpAgentId ?? '') : (selectedAgent.title ?? selectedAgent.id)
  const acpOptions: SearchableSelectOption[] =
    acpAgentId === undefined
      ? []
      : choices.map(choice => ({
          id: encodePair(acpAgentId, choice.model),
          label: choice.label,
          group: acpGroup,
        }))
  if (acpAgentId !== undefined && acpModel !== undefined && !acpModelInChoices) {
    acpOptions.push({
      id: encodePair(acpAgentId, acpModel),
      label: `${acpModel}${acpStale ? staleSuffix : ''}`,
      group: acpGroup,
      ...(acpStale ? { detail: staleModelDetail } : {}),
    })
  }
  const changeAgent = (nextAgent: string): void => {
    setQuery('')
    if (nextAgent === (acpAgentId ?? '')) return
    onSetRoute(nextAgent === '' ? { channel: 'acp' } : { channel: 'acp', acp: { agentId: nextAgent } })
  }
  const pickAcpModel = (raw: string): void => {
    if (acpAgentId === undefined) return
    if (raw === '') {
      if (acpModel !== undefined) onSetRoute({ channel: 'acp', acp: { agentId: acpAgentId } })
      return
    }
    const picked = choices.find(choice => encodePair(acpAgentId, choice.model) === raw)
    if (picked !== undefined && (sessionRoute === undefined || picked.model !== acpModel)) {
      onSetRoute({ channel: 'acp', acp: { agentId: acpAgentId, model: picked.model } })
    }
  }
  const changeChannel = (next: AcpAdvisorChannel): void => {
    if (next === channel) return
    setQuery('')
    // A model cannot carry over to another channel.
    onSetRoute({ channel: next })
  }
  const pickModel = (raw: string): void => {
    if (channel === 'native') pickNative(raw)
    else pickAcpModel(raw)
    returnToRoot()
  }
  const options = channel === 'native' ? nativeOptions : acpOptions
  const value = channel === 'native' ? nativeValue : acpValue
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filtered = options.filter(option =>
    `${option.label} ${option.group ?? ''}`.toLocaleLowerCase().includes(normalizedQuery),
  )
  const groups = Array.from(new Set(filtered.map(option => option.group)))
  const modelLabel =
    channel === 'native'
      ? acp.label('本会话顾问模型', "This conversation's advisor model")
      : acp.label('本会话 ACP 顾问模型', "This conversation's ACP advisor model")
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing || (event.target instanceof Element && event.target.matches('select'))) return
    handleNativeMenuKey(event)
    if (event.key !== 'Home' && event.key !== 'End') return
    if (!(event.target instanceof Element) || !event.target.matches('button[role^="menuitem"]')) return
    const rows = event.currentTarget.querySelectorAll<HTMLElement>('button[role^="menuitem"]')
    event.preventDefault()
    rows[event.key === 'Home' ? 0 : rows.length - 1]?.focus()
  }
  const sourceLabel =
    sessionRoute !== undefined
      ? acp.label('本会话选择', 'Session override')
      : acp.label('跟随全局默认', 'Global default')
  const modeLabel = mode === 'tool' ? acp.label('按需询问', 'On demand') : acp.label('自动审查', 'Automatic review')
  const switchHint =
    state.sessionEnabled === undefined
      ? acp.label('使用全局开关', 'Global switch')
      : acp.label('本会话开关', 'Session switch')
  const primaryStale = channel === 'native' ? nativeStale : acpStale

  return createPortal(
    <div
      ref={menuRef}
      id={panelId}
      className="ntr-nselect-menu ntr-advisor-popover"
      style={popupStyle(position)}
      role="dialog"
      aria-label={acp.label('顾问', 'Advisor')}
      data-dsh-adapt="off"
      data-advisor-pane={pane}
      onKeyDown={onMenuKeyDown}
    >
      <div className="ntr-advisor-pop-head">
        {pane !== 'root' && (
          <button
            type="button"
            className="ntr-advisor-pop-back"
            data-advisor-back
            aria-label={acp.label('返回顾问菜单', 'Back to advisor menu')}
            onClick={returnToRoot}
          >
            ‹
          </button>
        )}
        <span className="ntr-advisor-pop-title">
          {pane === 'root'
            ? acp.label('顾问', 'Advisor')
            : pane === 'model'
              ? acp.label('顾问模型', 'Advisor model')
              : acp.label('顾问模式', 'Advisor mode')}
        </span>
        {pane === 'root' && (
          <button
            type="button"
            className="ntr-advisor-pop-mode"
            data-advisor-drill="details"
            aria-label={acp.label(`${modeLabel} · 顾问模式`, `${modeLabel} · Advisor mode`)}
            onClick={() => {
              setPane('details')
            }}
          >
            {modeLabel}
            <span aria-hidden="true">›</span>
          </button>
        )}
      </div>
      {error !== undefined && (
        <div className="ntr-advisor-pop-error" role="alert">
          {error}
        </div>
      )}
      {modeError !== undefined && (
        <div className="ntr-advisor-pop-error" role="alert">{modeError}</div>
      )}
      {pane !== 'details' && view.status === 'unconfigured' && (
        <div className="ntr-advisor-pop-note">
          {channel === 'acp' && (acpAgentId === undefined || acpModel === undefined)
            ? acp.label(
                '尚未配置顾问：请选择 ACP agent 与模型。',
                'Advisor is not configured: pick an ACP agent and model.',
              )
            : acp.label('尚未配置顾问：请选择模型。', 'Advisor is not configured: pick a model.')}
        </div>
      )}
      {pane !== 'details' && primaryStale && (
        <div className="ntr-advisor-pop-note is-stale" role="status">
          {channel === 'native'
            ? acp.label(
                '所选模型已失效：请重新选择或恢复跟随全局。',
                'The selected model is stale: pick another one or follow the global default.',
              )
            : acp.label(
                '所选 ACP 模型已失效：请重新选择或恢复跟随全局。',
                'The selected ACP model is stale: pick another one or follow the global default.',
              )}
        </div>
      )}
      {pane === 'root' && (
        <>
          <div className="ntr-advisor-pop-row">
            <div>
              <div className="ntr-advisor-pop-label">{acp.label('本会话', 'This conversation')}</div>
              <div className="ntr-advisor-pop-hint">{switchHint}</div>
            </div>
            <div
              className="ntr-advisor-pop-seg"
              role="group"
              aria-label={acp.label('本会话顾问开关', "This conversation's advisor switch")}
            >
              {[true, false].map(enabled => (
                <button
                  key={String(enabled)}
                  type="button"
                  className={view.enabled === enabled ? 'is-on' : ''}
                  aria-pressed={view.enabled === enabled}
                  aria-disabled={saving || undefined}
                  onClick={() => {
                    if (!saving && state.sessionEnabled !== enabled) onSetEnabled(enabled)
                  }}
                >
                  {enabled ? acp.label('开', 'On') : acp.label('关', 'Off')}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="ntr-advisor-pop-action ntr-advisor-pop-model"
            data-advisor-drill="model"
            aria-label={acp.label('本会话顾问模型', "This conversation's advisor model")}
            title={summary?.model}
            onClick={() => {
              setPane('model')
            }}
          >
            <span className="ntr-advisor-pop-model-copy">
              <span className="ntr-advisor-pop-label">{acp.label('顾问模型', 'Advisor model')}</span>
              <span className={`ntr-advisor-pop-summary-model${primaryStale ? ' is-stale' : ''}`}>
                {summary?.model ?? acp.label('模型未配置', 'Model not configured')}
                {primaryStale && staleSuffix}
              </span>
              <span className="ntr-advisor-pop-model-meta">
                <span className="ntr-advisor-pop-summary-channel">
                  {summary?.channel ?? (channel === 'native' ? acp.label('原生模型', 'Native model') : 'ACP')}
                </span>
                <span aria-hidden="true">·</span>
                <span
                  className="ntr-advisor-pop-source-badge"
                  data-advisor-source={sessionRoute !== undefined ? 'session' : 'global'}
                >
                  {sourceLabel}
                </span>
              </span>
            </span>
            <span className="ntr-advisor-pop-action-hint" aria-hidden="true">
              ›
            </span>
          </button>
          <button
            type="button"
            className="ntr-advisor-pop-action"
            onClick={() => {
              onClose()
              openAcpSettingsDialog('advisor')
            }}
          >
            <span>
              {view.configured ? acp.label('顾问设置', 'Advisor settings') : acp.label('配置顾问', 'Configure advisor')}
            </span>
            <span className="ntr-advisor-pop-action-hint" aria-hidden="true">
              ›
            </span>
          </button>
        </>
      )}
      {pane === 'model' && (
        <>
          <div className="ntr-advisor-pop-source">
            <span
              className="ntr-advisor-pop-source-badge"
              data-advisor-source={sessionRoute !== undefined ? 'session' : 'global'}
            >
              {sourceLabel}
            </span>
            {sessionRoute !== undefined && (
              <button
                type="button"
                className="ntr-advisor-pop-link"
                onClick={() => {
                  onSetRoute(null)
                  returnToRoot()
                }}
              >
                {acp.label('恢复跟随全局', 'Follow global')}
              </button>
            )}
          </div>
          <div className="ntr-advisor-pop-row">
            <div className="ntr-advisor-pop-label">{acp.label('通道', 'Channel')}</div>
            <div
              className="ntr-advisor-pop-seg"
              role="group"
              aria-label={acp.label('本会话顾问通道', "This conversation's advisor channel")}
            >
              {ADVISOR_CHANNELS.map(entry => (
                <button
                  key={entry}
                  type="button"
                  className={channel === entry ? 'is-on' : ''}
                  aria-pressed={channel === entry}
                  onClick={() => {
                    changeChannel(entry)
                  }}
                >
                  {entry === 'native' ? acp.label('原生模型', 'Native model') : acp.label('ACP agent', 'ACP agent')}
                </button>
              ))}
            </div>
          </div>
          {channel === 'acp' && (
            <div className="ntr-advisor-pop-field">
              <label className="ntr-advisor-pop-label" htmlFor={`${panelId}-agent`}>
                {acp.label('ACP 顾问 agent', 'ACP advisor agent')}
              </label>
              <select
                id={`${panelId}-agent`}
                className="ntr-advisor-pop-select"
                aria-label={acp.label('本会话 ACP 顾问 agent', "This conversation's ACP advisor agent")}
                value={acpAgentId ?? ''}
                onChange={event => {
                  changeAgent(event.target.value)
                }}
              >
                <option value="">{acp.label('未选择', 'Not selected')}</option>
                {agents.map(agent => (
                  <option key={agent.id} value={agent.id}>
                    {agentLabel(agent)}
                  </option>
                ))}
                {acpAgentId !== undefined && selectedAgent === undefined && (
                  <option value={acpAgentId}>{acpAgentId}</option>
                )}
              </select>
              {acpAgentId === undefined && (
                <div className="ntr-advisor-pop-hint">
                  {acp.label('先选择 ACP agent，再选择模型。', 'Pick an ACP agent, then a model.')}
                </div>
              )}
              {acpAgentId !== undefined && selectedAgent === undefined && (
                <div className="ntr-advisor-pop-hint">
                  {acp.label(
                    '所选 ACP 顾问 agent 未在已配置列表中。',
                    'The selected ACP advisor agent is not configured.',
                  )}
                </div>
              )}
            </div>
          )}
          <NativeMenuSearch
            inputRef={searchRef}
            value={query}
            placeholder={acp.label('搜索模型…', 'Search models…')}
            ariaLabel={acp.label('搜索菜单项', 'Search menu items')}
            onChange={value => {
              setQuery(value)
              if (value === '') searchRef.current?.focus()
            }}
            onSubmit={() => {
              if (filtered[0] !== undefined) pickModel(filtered[0].id)
            }}
          />
          <NativeMenuList ariaLabel={modelLabel}>
            {groups.map(group => (
              <NativeMenuGroup key={group ?? ''} label={group}>
                {filtered
                  .filter(option => option.group === group)
                  .map(option => (
                    <NativeMenuOption
                      key={option.id}
                      label={option.label}
                      detail={option.detail}
                      title={option.label}
                      active={option.id === value}
                      onClick={() => {
                        pickModel(option.id)
                      }}
                    />
                  ))}
              </NativeMenuGroup>
            ))}
            {filtered.length === 0 && (
              <NativeMenuStatus>
                {normalizedQuery !== ''
                  ? acp.label('没有匹配项', 'No matching items')
                  : acp.label('暂无可选模型', 'No models available')}
              </NativeMenuStatus>
            )}
            <NativeMenuAction
              label={acp.label('未选择（本会话未配置）', 'None (unconfigured for this session)')}
              disabled={channel === 'acp' && acpAgentId === undefined}
              onClick={() => {
                pickModel('')
              }}
            />
          </NativeMenuList>
          {sessionRoute !== undefined && (
            <div className="ntr-advisor-pop-hint">
              {acp.label('本会话选择不使用全局兜底模型。', 'Session choices do not use global fallback models.')}
            </div>
          )}
          {summary?.fallback !== undefined && (
            <div
              className={`ntr-advisor-pop-summary-fallback${summary.staleFallbacks !== undefined ? ' is-stale' : ''}`}
            >
              {summary.fallback}
              {summary.staleFallbacks !== undefined &&
                acp.label(
                  `（${String(summary.staleFallbacks)} 个已失效）`,
                  ` (${String(summary.staleFallbacks)} stale)`,
                )}
            </div>
          )}
          {channel === 'native' && ui.advisorModels === undefined && (
            <div className="ntr-advisor-pop-hint" data-advisor-catalog="missing">
              {acp.label(
                '模型目录尚未读取或读取失败，无法判断当前模型是否失效；不会为此启动 agent。',
                'The model catalog is unread or failed to load, so staleness cannot be checked; no agent is started for it.',
              )}
            </div>
          )}
          {channel === 'acp' && acpAgentId !== undefined && !probed && selectedAgent !== undefined && (
            <div className="ntr-advisor-pop-hint" data-advisor-catalog="missing">
              {acp.label(
                '宿主尚未缓存该 agent 的模型目录（只读取缓存，不会启动 agent）；目录可用后可选模型会出现在这里。',
                "The host has not cached this agent's model catalog (cache only; no agent starts); models appear here once cached.",
              )}
            </div>
          )}
          {channel === 'acp' && !probed && acpModel !== undefined && (
            <div className="ntr-advisor-pop-hint">
              {acp.label(
                '当前模型按保存值显示，尚不能判断是否失效。',
                'The saved model is shown verbatim; staleness cannot be checked yet.',
              )}
            </div>
          )}
          {channel === 'acp' && probed && choices.length === 0 && (
            <div className="ntr-advisor-pop-hint" data-advisor-acp="no-models">
              {catalog?.currentModel === undefined
                ? acp.label(
                    '该 agent 未发布模型选择，不能用作 ACP 顾问。',
                    'This agent publishes no model selector, so it cannot be an ACP advisor.',
                  )
                : acp.label(
                    '该 agent 当前没有可选模型（可能被暴露模型筛选隐藏）。',
                    'This agent currently offers no selectable models (possibly hidden by the exposed-models filter).',
                  )}
            </div>
          )}
        </>
      )}
      {pane === 'details' && (
        <>
          <div className="ntr-advisor-pop-hint">
            {acp.label('全局设置，影响所有会话。', 'Global setting, applies to all conversations.')}
          </div>
          <NativeMenuList ariaLabel={acp.label('顾问模式', 'Advisor mode')}>
            <NativeMenuOption
              label={acp.label('按需询问', 'On demand')}
              active={mode === 'tool'}
              disabled={modeSaving || live === undefined}
              onClick={() => { if (mode !== 'tool') onSetMode('tool') }}
            />
            <NativeMenuOption
              label={acp.label('自动审查', 'Automatic review')}
              active={mode === 'proactive'}
              disabled={modeSaving || live === undefined}
              onClick={() => { if (mode !== 'proactive') onSetMode('proactive') }}
            />
          </NativeMenuList>
          {live === undefined && (
            <div className="ntr-advisor-pop-hint">
              {acp.label('宿主暂不支持切换顾问模式。', 'This host cannot switch advisor modes yet.')}
            </div>
          )}
          <div className="ntr-advisor-pop-note">
            {mode === 'tool'
              ? acp.label(
                  '按需询问：主模型需要时调用顾问，不自动介入。',
                  'On demand: the main model asks when needed; it never interrupts on its own.',
                )
              : acp.label(
                  '自动审查：按节奏审阅，通过时静默。',
                  'Automatic review: checks on a cadence, silent when all is well.',
                )}
          </div>
          <div className="ntr-advisor-pop-row">
            <div className="ntr-advisor-pop-hint">{switchHint}</div>
            {state.sessionEnabled !== undefined && (
              <button
                type="button"
                className="ntr-advisor-pop-link"
                aria-disabled={saving || undefined}
                onClick={() => {
                  if (saving) return
                  onSetEnabled(null)
                  returnToRoot()
                }}
              >
                {acp.label('恢复默认开关', 'Reset switch to default')}
              </button>
            )}
          </div>
          {state.cadenceTarget !== undefined && view.status === 'on' && mode === 'proactive' && (
            <div className="ntr-advisor-pop-note">
              {state.ntr === true
                ? acp.label(
                    `距下次工具节奏审阅：已完成 ${String(state.cadenceCompleted ?? 0)} / ${String(state.cadenceTarget)} 次工具调用。`,
                    `Tool-cadence progress: ${String(state.cadenceCompleted ?? 0)} / ${String(state.cadenceTarget)} completed tool calls.`,
                  )
                : acp.label(
                    `模型步节奏：已观察 ${String(state.cadenceCompleted ?? 0)} 步，每 ${String(state.cadenceTarget)} 步审阅一次；交付前审阅${live?.deliveryReview === false ? '已关闭' : '已开启'}。`,
                    `Model-step cadence: ${String(state.cadenceCompleted ?? 0)} observed; review every ${String(state.cadenceTarget)}. Delivery review is ${live?.deliveryReview === false ? 'off' : 'on'}.`,
                  )}
            </div>
          )}
          {state.ntr === true && (
            <div className="ntr-advisor-pop-note">
              {mode === 'proactive'
                ? acp.label(
                    '回合内建议可能取消并重发当前 ACP 回合，下一次请求已开始时可能多消耗一次调用。回合结束后的建议必须由你确认，绝不会自动续轮。',
                    'Mid-turn advice may cancel and resend the ACP turn; an already-started request may be wasted. Advice arriving after the turn ends requires your confirmation and never auto-continues.',
                  )
                : acp.label(
                    'NTR 会话的按需模式需新开对话后生效；已开启的会话下次新开时可用。',
                    'On-demand mode takes effect in new NTR conversations; an already-open conversation gains it on a new chat.',
                  )}
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  )
}
