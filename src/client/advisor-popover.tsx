import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import type {
  AcpAdvisorChannel,
  AcpAdvisorMode,
  AcpAdvisorModelRef,
  AcpAdvisorSessionRoute,
  AcpAdvisorSessionState,
  AgentCatalogResult,
  AgentView,
} from '../protocol.ts'
import {
  ADVISOR_CHANNELS,
  DOUBAO_CAPABILITY_COPY,
  advisorModelKey,
  advisorModelStale,
  advisorSessionSettings,
} from '../protocol.ts'
import type { AdvisorSummarySettings } from './advisor-summary-view.ts'
import { advisorAcpChoices, advisorChannelSummary, advisorControlState } from './advisor-summary-view.ts'
import { openAcpSettingsDialog } from './acp-ui.tsx'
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
import { BetaBadge } from './beta-badge.tsx'
import { placeAdvisorEffortMenu } from './advisor-effort-placement.ts'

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
  onSetEffort(effort: string | null): void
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

interface EffortChoice {
  id: string
  label: string
}

/** Hold time before a touch long-press opens the thinking-level cascade. */
const ADVISOR_LONG_PRESS_MS = 480
/** Mirrors `.ntr-advisor-effort-menu`; the visual viewport can be smaller than 100dvh. */
const EFFORT_MENU_MAX_HEIGHT = 320
const EFFORT_MENU_VIEWPORT_GUTTER = 16

/** Ordered effort levels the advisor model advertises (native: `ui/advisor-model-info`). */
function nativeEffortChoices(info: { efforts?: readonly string[] } | undefined): EffortChoice[] {
  return (info?.efforts ?? []).map(id => ({ id, label: id }))
}

/** Ordered effort levels the ACP agent advertised for the selected model. */
function acpEffortChoices(catalog: AgentCatalogResult | undefined, model: string | undefined): EffortChoice[] {
  if (catalog === undefined || model === undefined) return []
  const reasoning = catalog.reasoningByModel?.[model]
    ?? (catalog.currentModel?.value === model ? catalog.reasoning : undefined)
  return (reasoning?.efforts ?? []).map(effort => ({
    id: effort.id,
    label: effort.name === '' ? effort.id : effort.name,
  }))
}

export function AdvisorPopover(props: AdvisorPopoverProps): ReactNode {
  const {
    acp, ui, state, panelId, anchor, saving, modeSaving, modeError, error,
    onSetMode, onSetEnabled, onSetRoute, onSetEffort, onClose,
  } = props
  const live = ui.advisor
  const view = advisorControlState(state, live)
  const mode = live?.mode ?? state.mode ?? 'proactive'
  const { menuRef, position } = useAnchoredPopup(true, anchor, 'start')
  const [pane, setPane] = useState<'root' | 'model' | 'details'>('root')
  const [query, setQuery] = useState('')
  const [effortOpen, setEffortOpen] = useState(false)
  const [effortPos, setEffortPos] = useState<{ left: number; top: number; maxHeight: number }>()
  const focusedPane = useRef<string | undefined>(undefined)
  const backTo = useRef<'model' | 'details' | undefined>(undefined)
  const searchRef = useRef<HTMLInputElement>(null)
  const modelRowRef = useRef<HTMLButtonElement>(null)
  const effortMenuRef = useRef<HTMLDivElement>(null)
  const effortCloseTimer = useRef<number | undefined>(undefined)
  const effortFocusRef = useRef(false)
  const longPressTimer = useRef<number | undefined>(undefined)
  const longPressStart = useRef<{ x: number; y: number } | null>(null)
  const suppressClickRef = useRef(false)
  const touchPointerRef = useRef(false)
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
      ? advisorSessionSettings(live, sessionRoute, state.sessionEffort)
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
  const choices = advisorAcpChoices(catalog)
  const nativeModelInfo = channel === 'native' && model !== undefined
    ? ui.advisorModelInfo?.[advisorModelKey(model)]
    : undefined
  const effortChoices: EffortChoice[] = channel === 'native'
    ? nativeEffortChoices(nativeModelInfo)
    : acpEffortChoices(catalog, acpModel)
  const sessionEffort = state.sessionEffort
  const effectiveEffort = sessionEffort ?? live?.reasoningEffort ?? state.reasoningEffort
  const effortLabelOf = (value: string): string => effortChoices.find(choice => choice.id === value)?.label ?? value
  const effortSelectChoices: EffortChoice[] = [...effortChoices]
  if (sessionEffort !== undefined && !effortSelectChoices.some(choice => choice.id === sessionEffort)) {
    effortSelectChoices.push({ id: sessionEffort, label: sessionEffort })
  }
  const globalEffortText = live?.reasoningEffort === undefined
    ? acp.label('默认', 'default')
    : effortLabelOf(live.reasoningEffort)
  const effortText = effectiveEffort === undefined ? acp.label('默认', 'default') : effortLabelOf(effectiveEffort)
  const hasEffortModel = channel === 'native' ? model !== undefined : acpAgentId !== undefined && acpModel !== undefined
  const showEffortMenu = hasEffortModel && (effortChoices.length > 0 || sessionEffort !== undefined)
  const followGlobalLabel = acp.label(`跟随全局默认（${globalEffortText}）`, `Follow global default (${globalEffortText})`)

  // These are cache reads, never agent probes or process starts.
  useEffect(() => {
    void acp.advisor.refreshModels()
  }, [acp])
  useEffect(() => {
    if (channel === 'acp' && acpAgentId !== undefined) void acp.loadAgentCatalog(acpAgentId)
  }, [acp, channel, acpAgentId])
  useEffect(() => {
    if (channel === 'native' && model !== undefined) void acp.advisor.ensureModelInfo(model.provider, model.model)
  }, [acp, channel, model?.provider, model?.model])
  useEffect(() => () => {
    if (effortCloseTimer.current !== undefined) window.clearTimeout(effortCloseTimer.current)
    if (longPressTimer.current !== undefined) window.clearTimeout(longPressTimer.current)
  }, [])
  useEffect(() => {
    if (!showEffortMenu) setEffortOpen(false)
  }, [showEffortMenu])
  // `position` is not read below, but it is a dependency: when the root card
  // moves, this effect re-runs after the commit so it reads the moved row.
  useLayoutEffect(() => {
    if (!effortOpen || !showEffortMenu) return
    const update = (): void => {
      const row = modelRowRef.current
      if (row === null) return
      const rect = row.getBoundingClientRect()
      const menuRect = effortMenuRef.current?.getBoundingClientRect()
      const width = menuRect !== undefined && menuRect.width > 0 ? menuRect.width : 196
      const height = menuRect !== undefined && menuRect.height > 0 ? menuRect.height : 0
      const vv = window.visualViewport
      const viewport = vv === undefined || vv === null
        ? { width: window.innerWidth, height: window.innerHeight }
        : { width: vv.width, height: vv.height, offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop }
      const maxHeight = Math.max(0, Math.min(EFFORT_MENU_MAX_HEIGHT, viewport.height - EFFORT_MENU_VIEWPORT_GUTTER))
      const next = placeAdvisorEffortMenu(rect, { width, height: Math.min(height, maxHeight) }, viewport)
      setEffortPos(prev => (prev !== undefined
        && prev.left === next.left
        && prev.top === next.top
        && prev.maxHeight === maxHeight
        ? prev
        : { ...next, maxHeight }))
    }
    update()
    // Options can load after the first frame, and the row moves with the card;
    // re-measure whenever either box changes rather than keeping a stale edge.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    if (observer !== undefined) {
      if (effortMenuRef.current !== null) observer.observe(effortMenuRef.current)
      if (menuRef.current !== null) observer.observe(menuRef.current)
    }
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      window.visualViewport?.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('scroll', update)
    }
  }, [effortOpen, showEffortMenu, effortChoices.length, position])
  useEffect(() => {
    if (!effortOpen || effortPos === undefined || !effortFocusRef.current) return
    effortFocusRef.current = false
    const menu = effortMenuRef.current
    const target = menu?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')
      ?? menu?.querySelector<HTMLElement>('button[role^="menuitem"]')
    target?.focus()
  }, [effortOpen, effortPos])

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
            : menuRef.current?.querySelector<HTMLElement>('[role="switch"]')
    target?.focus()
  }, [pane, anchor, position, menuRef])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented) return
      const editable = event.target instanceof Element && event.target.matches('input, select, textarea')
      const inside = event.target instanceof Node && menuRef.current?.contains(event.target) === true
      const insideEffort = event.target instanceof Node && effortMenuRef.current?.contains(event.target) === true
      if (effortOpen && (event.key === 'Escape' || (event.key === 'ArrowLeft' && insideEffort))) {
        event.preventDefault()
        event.stopPropagation()
        setEffortOpen(false)
        modelRowRef.current?.focus()
        return
      }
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
      // A pinned host Tooltip bubble is portaled outside menuRef; clicking or
      // tapping inside it must not dismiss the card that owns the anchor.
      if (event.target instanceof Element) {
        const bubble = event.target.closest('[role="tooltip"]')
        if (
          bubble !== null
          && bubble.id !== ''
          && [...(menuRef.current?.querySelectorAll('[aria-describedby]') ?? [])]
            .some(el => (el.getAttribute('aria-describedby') ?? '').split(/\s+/).includes(bubble.id))
        ) return
      }
      if (
        effortOpen
        && effortMenuRef.current?.contains(event.target) !== true
        && modelRowRef.current?.contains(event.target) !== true
      ) setEffortOpen(false)
      if (
        menuRef.current?.contains(event.target) === true
        || effortMenuRef.current?.contains(event.target) === true
        || anchor?.contains(event.target) === true
      ) return
      onClose()
      anchor?.focus()
    }
    // Bubble phase so a pinned host Tooltip can claim Escape first in its
    // capture listener (same rule as the settings dialog's close handler).
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [pane, anchor, menuRef, onClose, effortOpen])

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
          ...(choice.detail === undefined ? {} : { detail: choice.detail }),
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
    `${option.label} ${option.group ?? ''} ${option.detail ?? ''}`.toLocaleLowerCase().includes(normalizedQuery),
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
  // Doubao conversations in on-demand mode: on-demand review needs an advisor
  // MCP tool injected into the main agent, which fails Doubao's session create.
  const locked = state.onDemandLocked === true
  const switchHint = locked
    ? acp.label(DOUBAO_CAPABILITY_COPY.advisorOnDemand.zh, DOUBAO_CAPABILITY_COPY.advisorOnDemand.en)
    : state.sessionEnabled === undefined
      ? acp.label('使用全局开关', 'Global switch')
      : acp.label('本会话开关', 'Session switch')
  const primaryStale = channel === 'native' ? nativeStale : acpStale
  const cancelEffortClose = (): void => {
    if (effortCloseTimer.current !== undefined) {
      window.clearTimeout(effortCloseTimer.current)
      effortCloseTimer.current = undefined
    }
  }
  const openEffortMenu = (): void => {
    if (!showEffortMenu) return
    cancelEffortClose()
    setEffortOpen(true)
  }
  const scheduleEffortClose = (): void => {
    cancelEffortClose()
    effortCloseTimer.current = window.setTimeout(() => {
      effortCloseTimer.current = undefined
      setEffortOpen(false)
    }, 160)
  }
  const pickEffort = (effort: string | null): void => {
    cancelEffortClose()
    setEffortOpen(false)
    if (!saving) onSetEffort(effort)
    modelRowRef.current?.focus()
  }
  const onModelRowKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.nativeEvent.isComposing || event.key !== 'ArrowRight' || !showEffortMenu) return
    event.preventDefault()
    event.stopPropagation()
    cancelEffortClose()
    effortFocusRef.current = true
    setEffortOpen(true)
  }
  const clearLongPress = (): void => {
    if (longPressTimer.current !== undefined) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = undefined
    }
    longPressStart.current = null
  }
  const onModelRowPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    suppressClickRef.current = false
    touchPointerRef.current = event.pointerType === 'touch'
    if (event.pointerType !== 'touch' || !showEffortMenu) return
    clearLongPress()
    longPressStart.current = { x: event.clientX, y: event.clientY }
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = undefined
      longPressStart.current = null
      suppressClickRef.current = true
      cancelEffortClose()
      setEffortOpen(true)
      try { navigator.vibrate?.(12) } catch { /* ignore */ }
    }, ADVISOR_LONG_PRESS_MS)
  }
  const onModelRowPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const start = longPressStart.current
    if (start === null) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) clearLongPress()
  }
  const onModelRowContextMenu = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    if (touchPointerRef.current) event.preventDefault()
  }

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
      data-advisor-state={view.status}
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
          {pane === 'root' && <BetaBadge acp={acp} />}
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
          <div className="ntr-advisor-pop-body">
            <div className="ntr-advisor-pop-row ntr-advisor-pop-session">
              <div className="ntr-advisor-pop-row-copy">
                <div className="ntr-advisor-pop-label">{acp.label('本会话', 'This conversation')}</div>
              </div>
              <button
                type="button"
                role="switch"
                className="ntr-advisor-switch"
                aria-checked={locked ? false : view.enabled}
                aria-label={acp.label('本会话顾问开关', "This conversation's advisor switch")}
                title={switchHint}
                aria-disabled={saving || locked || undefined}
                onClick={() => {
                  if (!saving && !locked) onSetEnabled(!view.enabled)
                }}
              >
                <span className="ntr-advisor-switch-knob" aria-hidden="true" />
              </button>
            </div>
            {locked && (
              <div className="ntr-advisor-pop-note" role="note">
                {acp.label(DOUBAO_CAPABILITY_COPY.advisorOnDemand.zh, DOUBAO_CAPABILITY_COPY.advisorOnDemand.en)}
              </div>
            )}
            <button
              ref={modelRowRef}
              type="button"
              className="ntr-advisor-pop-action ntr-advisor-pop-model"
              data-advisor-drill="model"
              aria-label={acp.label('本会话顾问模型', "This conversation's advisor model")}
              title={summary?.model}
              onMouseEnter={() => {
                if (!touchPointerRef.current) openEffortMenu()
              }}
              onMouseLeave={() => {
                if (!touchPointerRef.current) scheduleEffortClose()
              }}
              onPointerEnter={event => {
                if (event.pointerType === 'mouse') touchPointerRef.current = false
              }}
              onPointerDown={onModelRowPointerDown}
              onPointerMove={onModelRowPointerMove}
              onPointerUp={clearLongPress}
              onPointerCancel={clearLongPress}
              onContextMenu={onModelRowContextMenu}
              onKeyDown={onModelRowKeyDown}
              onClick={event => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false
                  event.preventDefault()
                  event.stopPropagation()
                  return
                }
                cancelEffortClose()
                setEffortOpen(false)
                setPane('model')
              }}
            >
              <span className="ntr-advisor-pop-model-copy">
                <span className="ntr-advisor-pop-model-line">
                  <span className="ntr-advisor-pop-label">{acp.label('顾问模型', 'Advisor model')}</span>
                  <span className={`ntr-advisor-pop-summary-model${primaryStale ? ' is-stale' : ''}`}>
                    {summary?.model ?? acp.label('模型未配置', 'Model not configured')}
                    {primaryStale && staleSuffix}
                  </span>
                </span>
                <span className="ntr-advisor-pop-model-meta">
                  <span className="ntr-advisor-pop-summary-channel">
                    {summary?.channel ?? (channel === 'native' ? acp.label('原生模型', 'Native model') : 'ACP')}
                  </span>
                  <span className="ntr-advisor-pop-meta-sep" aria-hidden="true">·</span>
                  <span
                    className="ntr-advisor-pop-summary-effort"
                    title={acp.label(
                      '当前生效的思考等级；悬停或长按顾问模型栏可调整',
                      'Effective thinking level; hover or long-press the advisor model row to change it',
                    )}
                  >
                    {acp.label('思考', 'think')} · {effortText}
                  </span>
                  <span className="ntr-advisor-pop-meta-sep" aria-hidden="true">·</span>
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
          </div>
          <div className="ntr-advisor-pop-footer">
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
          </div>
          {effortOpen && showEffortMenu && createPortal(
            <div
              ref={effortMenuRef}
              className="ntr-nselect-menu ntr-advisor-effort-menu"
              role="menu"
              aria-label={acp.label('顾问思考等级', 'Advisor thinking level')}
              data-dsh-adapt="off"
              style={effortPos === undefined
                ? { visibility: 'hidden' }
                : { left: effortPos.left, top: effortPos.top, maxHeight: effortPos.maxHeight }}
              onMouseEnter={() => {
                if (!touchPointerRef.current) cancelEffortClose()
              }}
              onMouseLeave={() => {
                if (!touchPointerRef.current) scheduleEffortClose()
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                handleNativeMenuKey(event)
              }}
            >
              <NativeMenuGroup label={acp.label('思考等级', 'Thinking level')}>
                <NativeMenuOption
                  label={followGlobalLabel}
                  active={sessionEffort === undefined}
                  disabled={saving}
                  onClick={() => { pickEffort(null) }}
                />
                {effortSelectChoices.map(choice => (
                  <NativeMenuOption
                    key={choice.id}
                    label={choice.label}
                    active={sessionEffort === choice.id}
                    disabled={saving}
                    onClick={() => { pickEffort(choice.id) }}
                  />
                ))}
              </NativeMenuGroup>
            </div>,
            document.body,
          )}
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
                    '该 agent 没有提供模型选择，不能用作 ACP 顾问。',
                    'This agent offers no model selection, so it cannot be an ACP advisor.',
                  )
                : acp.label(
                    '该 agent 当前没有可选模型（可能被「对话中可见的模型」筛掉了）。',
                    'This agent currently offers no selectable models (possibly filtered out by “Models offered in the conversation”).',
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
            {state.sessionEnabled !== undefined && !locked && (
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
                    `距下次审阅：已完成 ${String(state.cadenceCompleted ?? 0)} / ${String(state.cadenceTarget)} 次工具调用。`,
                    `Next review: ${String(state.cadenceCompleted ?? 0)} / ${String(state.cadenceTarget)} tool calls completed.`,
                  )
                : acp.label(
                    `已观察到 ${String(state.cadenceCompleted ?? 0)} 个模型步，每 ${String(state.cadenceTarget)} 步审阅一次；交付前审阅${live?.deliveryReview === false ? '已关闭' : '已开启'}。`,
                    `Observed ${String(state.cadenceCompleted ?? 0)} model steps; a review runs every ${String(state.cadenceTarget)} steps. Delivery review is ${live?.deliveryReview === false ? 'off' : 'on'}.`,
                  )}
            </div>
          )}
          {state.ntr === true && (
            <div className="ntr-advisor-pop-note">
              {mode === 'proactive'
                ? acp.label(
                    '回合进行中收到建议时，可能取消当前回合并带着建议重新发起，已经开始的一次请求可能因此作废。回合结束后才收到的建议必须由你确认，不会自动开始新一轮。',
                    'Advice arriving mid-turn may cancel the current turn and resend it with the advice, wasting a request that had already started. Advice arriving after the turn ends waits for your confirmation and never starts a new turn on its own.',
                  )
                : acp.label(
                    '切换到按需模式后，已经打开的 NTR 对话不会获得顾问工具；需要新开对话才会生效。',
                    'After switching to on-demand mode, an already-open NTR conversation does not gain the advisor tool; it takes effect in a new conversation.',
                  )}
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  )
}
