/**
 * The advisor card opened from the composer's advisor control.
 *
 * It is the conversation-side face of the advisor switch: the per-session
 * On/Off, the channel/model currently configured, and the way into the advisor
 * settings page. The card is NOT resident — the composer control is the only
 * entry, and the card only exists while it is open. It is portaled to the body
 * and docked to its trigger so the composer card never clips it.
 */

import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AcpAdvisorSessionState, AcpAdvisorSettings, AgentCatalogResult } from '../protocol.ts'
import {
  advisorChannelConfigured,
  advisorMasterEnabled,
  advisorModelStale,
  advisorSessionEnabled,
} from '../protocol.ts'
import { openAcpSettingsDialog, splitAcpModelId } from './acp-ui.tsx'
import { popupPlaced, popupStyle, useAnchoredPopup } from './native-select.tsx'
import type { AcpStore, UiState } from './store.ts'

/** The four states the composer trigger and the card's header both name. */
export type AdvisorStatus = 'on' | 'off' | 'disabled' | 'unconfigured'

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
  const configured = live !== undefined ? advisorChannelConfigured(live) : state.configured
  const masterEnabled = advisorMasterEnabled(state, live)
  const enabled = advisorSessionEnabled(state, live)
  return {
    configured,
    masterEnabled,
    enabled,
    status: !configured ? 'unconfigured' : !masterEnabled ? 'disabled' : enabled ? 'on' : 'off',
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

function variantModelName(catalog: AgentCatalogResult | undefined, model: string): string | undefined {
  for (const variant of catalog?.variants ?? []) {
    if (splitAcpModelId(variant.id).choice === model) return variant.name
  }
  return undefined
}

/**
 * Channel/model summary for the card. The model name comes from a loaded
 * catalog when one is already in memory; otherwise the stored value is shown
 * verbatim rather than guessing a display name.
 */
export function advisorChannelSummary(
  label: (zh: string, en: string) => string,
  live: AcpAdvisorSettings,
  ui: Pick<UiState, 'agents' | 'seatCatalogs' | 'advisorModels' | 'advisorModelsComplete'>,
): AdvisorChannelSummary {
  if (live.channel === 'acp') {
    const agentId = live.acp?.agentId
    const model = live.acp?.model
    const agent = agentId === undefined ? undefined : ui.agents.find(entry => entry.id === agentId)
    const agentTitle = agent?.title ?? agentId
    const channel = agentTitle === undefined
      ? 'ACP'
      : label(`ACP · ${agentTitle}`, `ACP · ${agentTitle}`)
    const modelName = agentId === undefined || model === undefined
      ? undefined
      : variantModelName(ui.seatCatalogs[agentId], model)
    return {
      channel,
      ...(model === undefined ? {} : { model: modelName ?? model }),
      ...(live.acpFallbacks.length > 0
        ? { fallback: label(`另有 ${String(live.acpFallbacks.length)} 个兜底`, `${String(live.acpFallbacks.length)} fallback(s)`) }
        : {}),
    }
  }
  const ref = live.model
  const option = ref === undefined
    ? undefined
    : ui.advisorModels?.find(entry => entry.provider === ref.provider && entry.model === ref.model)
  const stale = ref !== undefined && advisorModelStale(ref, ui.advisorModels, ui.advisorModelsComplete)
  const staleFallbacks = live.fallbacks.filter(entry => advisorModelStale(entry, ui.advisorModels, ui.advisorModelsComplete)).length
  return {
    channel: label('原生模型', 'Native model'),
    ...(ref === undefined ? {} : { model: option?.name ?? `${ref.provider} / ${ref.model}` }),
    ...(stale ? { stale: true as const } : {}),
    ...(live.fallbacks.length > 0
      ? { fallback: label(`另有 ${String(live.fallbacks.length)} 个兜底`, `${String(live.fallbacks.length)} fallback(s)`) }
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
  /** A session switch write is in flight (owned by the persistent trigger, so closing the card does not lose it). */
  saving: boolean
  /** Failure of the last switch write for this session, shown in-card. */
  error?: string
  onSetEnabled(enabled: boolean): void
  onClose(): void
}

function statusText(acp: AcpStore, status: AdvisorStatus): string {
  switch (status) {
    case 'unconfigured': return acp.label('未配置', 'Not configured')
    case 'disabled': return acp.label('未启用', 'Off')
    case 'on': return acp.label('开', 'On')
    default: return acp.label('关', 'Off')
  }
}

export function AdvisorPopover(props: AdvisorPopoverProps): ReactNode {
  const { acp, ui, state, panelId, anchor, saving, error, onSetEnabled, onClose } = props
  const live = ui.advisor
  const view = advisorControlState(state, live)
  const { menuRef, position } = useAnchoredPopup(true, anchor, 'start')
  const focused = useRef(false)
  const acpAgentId = live?.channel === 'acp' ? live.acp?.agentId : undefined
  const acpCatalog = acpAgentId === undefined ? undefined : ui.seatCatalogs[acpAgentId]

  // The settings card loads the provider/model names when it opens; the card
  // is the other place that names the configured model, so load the same list
  // once here too. The native channel needs `advisorModels` for its display
  // name; the ACP channel needs the selected agent's catalog instead. Both
  // reads are cached in the store, and a failed read keeps the last snapshot
  // (or "unknown") rather than claiming saved models are stale.
  useEffect(() => {
    if (live?.channel !== 'acp') return
    if (acpAgentId !== undefined && acpCatalog === undefined) void acp.loadAgentCatalog(acpAgentId)
  }, [acp, acpAgentId, acpCatalog, live?.channel])

  // The card is mounted fresh on every open: re-read the native catalog so a
  // model removed from the host is flagged stale instead of showing a cached
  // name. This effect deliberately does NOT depend on `ui.advisorModels` —
  // re-running after the answer would refetch in a loop.
  useEffect(() => {
    if (live?.channel !== 'native') return
    void acp.advisor.refreshModels()
  }, [acp, live?.channel])

  // Move focus into the card once placement has made it visible. jsdom (and
  // the first browser frame) has no placed box yet, so focus lands only after
  // `popupPlaced` reports the same condition the style uses.
  useEffect(() => {
    if (focused.current || !popupPlaced(anchor, position)) return
    focused.current = true
    const target = menuRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')
      ?? menuRef.current?.querySelector<HTMLElement>('button:not(:disabled)')
    target?.focus()
  }, [anchor, position, menuRef])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      anchor?.focus()
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (menuRef.current?.contains(event.target) === true) return
      if (anchor?.contains(event.target) === true) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [anchor, menuRef, onClose])

  const openSettings = (): void => {
    onClose()
    openAcpSettingsDialog('advisor')
  }
  const summary = live === undefined ? undefined : advisorChannelSummary(acp.label, live, ui)

  return createPortal(
    <div
      ref={menuRef}
      id={panelId}
      className="ntr-nselect-menu ntr-advisor-popover"
      style={popupStyle(position)}
      role="dialog"
      aria-label={acp.label('顾问', 'Advisor')}
      data-dsh-adapt="off"
    >
      <div className="ntr-advisor-pop-head">
        <span className="ntr-advisor-pop-title">{acp.label('顾问', 'Advisor')}</span>
        <span className={`ntr-advisor-pop-status is-${view.status}`}>{statusText(acp, view.status)}</span>
      </div>
      {view.status === 'unconfigured' && (
        <div className="ntr-advisor-pop-note">
          {acp.label('尚未配置顾问。先在设置里选择通道与模型。', 'Advisor is not configured yet. Pick a channel and model in settings first.')}
        </div>
      )}
      {view.status === 'disabled' && (
        <div className="ntr-advisor-pop-note">
          {acp.label('顾问总开关已关闭。要在这里切换本会话，先在设置里打开总开关。', 'The advisor master switch is off. Enable it in settings before switching this conversation.')}
        </div>
      )}
      {view.status !== 'unconfigured' && view.status !== 'disabled' && (
        <div className="ntr-advisor-pop-row">
          <div>
            <div className="ntr-advisor-pop-label">{acp.label('本会话', 'This conversation')}</div>
            <div className="ntr-advisor-pop-hint">
              {view.enabled ? acp.label('已启用', 'On') : acp.label('未启用', 'Off')}
            </div>
          </div>
          <div
            className="ntr-advisor-pop-seg"
            role="group"
            aria-label={acp.label('本会话顾问开关', "This conversation's advisor switch")}
          >
            <button
              type="button"
              className={view.enabled ? 'is-on' : ''}
              aria-pressed={view.enabled}
              aria-disabled={saving || undefined}
              onClick={() => { if (!saving && view.enabled !== true) onSetEnabled(true) }}
            >
              {acp.label('开', 'On')}
            </button>
            <button
              type="button"
              className={view.enabled ? '' : 'is-on'}
              aria-pressed={!view.enabled}
              aria-disabled={saving || undefined}
              onClick={() => { if (!saving && view.enabled !== false) onSetEnabled(false) }}
            >
              {acp.label('关', 'Off')}
            </button>
          </div>
        </div>
      )}
      {error !== undefined && (
        <div className="ntr-advisor-pop-error" role="alert">{error}</div>
      )}
      {summary !== undefined && (
        <div className="ntr-advisor-pop-summary">
          <div className="ntr-advisor-pop-summary-channel">{summary.channel}</div>
          <div className={`ntr-advisor-pop-summary-model${summary.stale === true ? ' is-stale' : ''}`}>
            {summary.model ?? acp.label('模型未配置', 'Model not configured')}
            {summary.stale === true && acp.label('（已失效）', ' (stale)')}
          </div>
          {summary.fallback !== undefined && (
            <div className={`ntr-advisor-pop-summary-fallback${summary.staleFallbacks !== undefined ? ' is-stale' : ''}`}>
              {summary.fallback}
              {summary.staleFallbacks !== undefined && acp.label(
                `（${String(summary.staleFallbacks)} 个已失效）`,
                ` (${String(summary.staleFallbacks)} stale)`,
              )}
            </div>
          )}
        </div>
      )}
      {summary?.stale === true && (
        <div className="ntr-advisor-pop-note is-stale" role="status">
          {acp.label(
            '所选模型已失效：宿主已不再提供该模型，请到「顾问设置」重新选择。',
            'The selected model is stale: the host no longer offers it. Pick another one in Advisor settings.',
          )}
        </div>
      )}
      {summary?.stale !== true && summary?.staleFallbacks !== undefined && (
        <div className="ntr-advisor-pop-note is-stale" role="status">
          {acp.label(
            '部分兜底模型已失效：宿主已不再提供，请到「顾问设置」调整。',
            'Some fallback models are stale: the host no longer offers them. Review them in Advisor settings.',
          )}
        </div>
      )}
      <button type="button" className="ntr-advisor-pop-action" onClick={openSettings}>
        <span>{view.configured ? acp.label('顾问设置', 'Advisor settings') : acp.label('配置顾问', 'Configure advisor')}</span>
        <span className="ntr-advisor-pop-action-hint" aria-hidden="true">›</span>
      </button>
    </div>,
    document.body,
  )
}
