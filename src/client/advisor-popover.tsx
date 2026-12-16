/**
 * The advisor card opened from the composer's advisor control.
 *
 * It is the conversation-side face of the advisor switch: the per-session
 * On/Off, the channel/model currently configured, and the way into the advisor
 * settings page. The card is NOT resident — the composer control is the only
 * entry, and the card only exists while it is open. It is portaled to the body
 * and docked to its trigger so the composer card never clips it.
 */

import { useEffect, useRef, useState } from 'react'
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
  onSetEnabled(enabled: boolean | null): void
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
  const mode = live?.mode ?? state.mode ?? 'proactive'
  const { menuRef, position } = useAnchoredPopup(true, anchor, 'start')
  const focused = useRef(false)
  const [settling, setSettling] = useState(false)
  const [settleError, setSettleError] = useState<string>()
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
  const [activityExpanded, setActivityExpanded] = useState(false)
  const latest = state.activity?.[0]
  const pending = state.activity?.find(item => item.delivery === 'pending_confirmation' && item.advice !== undefined)
  const settle = async (accept: boolean): Promise<void> => {
    if (pending === undefined || settling) return
    setSettling(true)
    setSettleError(undefined)
    try { await acp.advisor.settleAdvice(state.sessionId ?? '', pending.reviewId, accept) } catch (error) { setSettleError(error instanceof Error ? error.message : String(error)) } finally { setSettling(false) }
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
        <div className="ntr-advisor-pop-note">
          {mode === 'tool'
            ? acp.label('按需询问：主模型需要时调用顾问，不自动介入。', 'On demand: the main model asks when needed; it never interrupts on its own.')
            : acp.label('自动审查：按节奏审阅，通过时静默。', 'Automatic review: checks on a cadence, silent when all is well.')}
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
            {([true, false, null] as const).map(value => (
              <button
                key={String(value)}
                type="button"
                className={(state.recorded === true ? (state.sessionEnabled ?? view.enabled) : null) === value ? 'is-on' : ''}
                aria-pressed={(state.recorded === true ? (state.sessionEnabled ?? view.enabled) : null) === value}
                aria-disabled={saving || undefined}
                onClick={() => { if (!saving && (state.recorded === true ? (state.sessionEnabled ?? view.enabled) : null) !== value) onSetEnabled(value) }}
              >
                {value === true ? acp.label('开', 'On') : value === false ? acp.label('关', 'Off') : acp.label('跟随默认', 'Default')}
              </button>
            ))}
          </div>
        </div>
      )}
      {error !== undefined && (
        <div className="ntr-advisor-pop-error" role="alert">{error}</div>
      )}
      {state.cadenceTarget !== undefined && view.status === 'on' && mode === 'proactive' && (
        <div className="ntr-advisor-pop-note">
          {state.ntr === true
            ? acp.label(`距下次工具节奏审阅：已完成 ${String(state.cadenceCompleted ?? 0)} / ${String(state.cadenceTarget)} 次工具调用。`, `Tool-cadence progress: ${String(state.cadenceCompleted ?? 0)} / ${String(state.cadenceTarget)} completed tool calls.`)
            : acp.label(`模型步节奏：已观察 ${String(state.cadenceCompleted ?? 0)} 步，每 ${String(state.cadenceTarget)} 步审阅一次；交付前审阅${live?.deliveryReview === false ? '已关闭' : '已开启'}。`, `Model-step cadence: ${String(state.cadenceCompleted ?? 0)} observed; review every ${String(state.cadenceTarget)}. Delivery review is ${live?.deliveryReview === false ? 'off' : 'on'}.`)}
        </div>
      )}
      {state.ntr === true && (
        <div className="ntr-advisor-pop-note">
          {mode === 'proactive'
            ? acp.label('回合内建议可能取消并重发当前 ACP 回合，下一次请求已开始时可能多消耗一次调用。回合结束后的建议必须由你确认，绝不会自动续轮。', 'Mid-turn advice may cancel and resend the ACP turn; an already-started request may be wasted. Advice arriving after the turn ends requires your confirmation and never auto-continues.')
            : acp.label('NTR 会话的按需模式需新开对话后生效；已开启的会话下次新开时可用。', 'On-demand mode takes effect in new NTR conversations; an already-open conversation gains it on a new chat.')}
        </div>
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
      {latest !== undefined && (
        <div className="ntr-advisor-activity" aria-label={acp.label('最近顾问活动', 'Latest advisor activity')}>
          <div className="ntr-advisor-activity-title">{mode === 'tool' ? acp.label('最近咨询', 'Latest consultation') : acp.label('最近审阅', 'Latest review')}</div>
          <div className="ntr-advisor-activity-outcome">
            {latest.outcome === 'no_concerns' ? acp.label('通过 · 未介入', 'Passed · no intervention') : latest.outcome === 'advice' ? acp.label('顾问提出了建议', 'Advisor suggested a change') : mode === 'tool' ? acp.label('咨询未完成', 'Consultation did not complete') : acp.label('审阅未完成', 'Review did not complete')}
          </div>
          <div className="dwa-hint">
            {latest.phase === 'consult' ? acp.label('按需询问', 'On demand') : latest.phase === 'final' ? acp.label('交付前', 'Delivery') : acp.label('回合内', 'Mid-turn')}
            {' · '}{latest.trigger === 'tool-request' ? acp.label('主模型调用', 'Model request') : latest.trigger === 'tool-cadence' ? acp.label('工具节奏', 'Tool cadence') : latest.trigger === 'compaction' ? acp.label('压缩复审', 'Compaction') : acp.label('模型步节奏', 'Step cadence')}
            {' · '}{latest.model ?? acp.label('模型未报告', 'Model not reported')}
            {latest.effort !== undefined ? ` · ${latest.effort}` : ''}{' · '}{`${String(latest.durationMs)}ms`}
          </div>
          {latest.input !== undefined && (
            <div className="dwa-hint">{acp.label(`输入：保留 ${String(latest.input.included)} 条，省略 ${String(latest.input.omitted)} 条；图片 ${String(latest.input.imagesIncluded)} 张已传入 / ${String(latest.input.imagesOmitted)} 张省略；${latest.input.diffIncluded ? '含工作区 diff' : '不含工作区 diff'}。`, `Input: ${String(latest.input.included)} kept, ${String(latest.input.omitted)} omitted; images ${String(latest.input.imagesIncluded)} included / ${String(latest.input.imagesOmitted)} omitted; ${latest.input.diffIncluded ? 'workspace diff included' : 'no workspace diff'}.`)}</div>
          )}
          {(latest.failureReason ?? latest.detail) !== undefined && <div className="dwa-hint">{latest.failureReason ?? latest.detail}</div>}
          <div className="dwa-hint">
            {latest.delivery === 'injected' ? acp.label('建议已注入主会话', 'Advice injected into the conversation') : latest.delivery === 'returned' ? acp.label('建议已作为工具结果返回', 'Advice returned as the tool result') : latest.delivery === 'pending_confirmation' ? acp.label('建议尚未执行，等待你的确认', 'Advice not applied; awaiting confirmation') : latest.delivery === 'failed' ? acp.label('建议投递失败', 'Advice delivery failed') : latest.delivery === 'dropped' ? acp.label('建议未执行', 'Advice not applied') : acp.label('未产生介入', 'No intervention produced')}
          </div>
        </div>
      )}
      {pending !== undefined && (
        <div className="ntr-advisor-activity" role="alert">
          <div className="ntr-advisor-activity-title">{acp.label('回合结束后的顾问建议', 'Advice after the turn ended')}</div>
          <div className="ntr-advisor-activity-copy">{pending.advice}</div>
          <div className="dwa-hint">{acp.label('尚未执行。确认后才会在原 ACP 会话开启一次后续修正；可以安全忽略。', 'Not applied. Confirm to start one follow-up on the original ACP session, or safely ignore it.')}</div>
          <div className="ntr-advisor-activity-actions">
            <button type="button" className="dwa-btn dwa-btn-primary" disabled={settling || state.sessionId === undefined} onClick={() => { void settle(true) }}>{acp.label('确认后续修正', 'Apply follow-up')}</button>
            <button type="button" className="dwa-btn" disabled={settling || state.sessionId === undefined} onClick={() => { void settle(false) }}>{acp.label('忽略此建议', 'Dismiss advice')}</button>
          </div>
        </div>
      )}
      {settleError !== undefined && <div className="ntr-advisor-pop-error" role="alert">{settleError}</div>}
      {(state.activity?.length ?? 0) > 1 && (
        <button type="button" className="ntr-advisor-pop-action" aria-expanded={activityExpanded} onClick={() => { setActivityExpanded(value => !value) }}>
          {acp.label(`顾问活动（${String(state.activity?.length ?? 0)}）`, `Advisor activity (${String(state.activity?.length ?? 0)})`)}
        </button>
      )}
      {activityExpanded && (
        <ol className="ntr-advisor-activity" aria-label={acp.label('顾问活动记录', 'Advisor activity history')}>
          {state.activity?.map(item => (
            <li key={item.id}>
              <div className="dwa-hint">{new Date(item.at).toLocaleTimeString()} · {item.outcome} · {item.delivery}</div>
              {item.advice !== undefined && <div className="ntr-advisor-activity-copy">{item.advice}</div>}
            </li>
          ))}
        </ol>
      )}
      <button type="button" className="ntr-advisor-pop-action" onClick={openSettings}>
        <span>{view.configured ? acp.label('顾问设置', 'Advisor settings') : acp.label('配置顾问', 'Configure advisor')}</span>
        <span className="ntr-advisor-pop-action-hint" aria-hidden="true">›</span>
      </button>
    </div>,
    document.body,
  )
}
