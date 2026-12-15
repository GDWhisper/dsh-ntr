/**
 * Native-session advisor switch in the composer tool row
 * (`conversation.input.left`).
 *
 * The host decides eligibility and visibility per session (root native session
 * + the global `showNativeControl` setting). An unconfigured primary model
 * still shows the control; clicking it leads to the settings dialog (D14).
 */

import { useEffect } from 'react'
import { advisorChannelConfigured, advisorMasterEnabled, advisorSessionEnabled } from '../protocol.ts'
import { openAcpSettingsDialog, useUi } from './acp-ui.tsx'
import type { AcpStore } from './store.ts'

export interface AdvisorControlProps {
  acp: AcpStore
  sessionId: string
}

export function AdvisorControl({ acp, sessionId }: AdvisorControlProps) {
  const ui = useUi(acp)
  useEffect(() => {
    if (sessionId !== '') void acp.advisor.loadSession(sessionId)
  }, [acp, sessionId])
  const state = ui.advisorSessions[sessionId]
  if (state === undefined || !state.eligible || state.ntr === true) return null
  // Derive the settings-dependent fields from the LIVE settings snapshot so a
  // settings edit (control visibility, model configured, default switch)
  // reaches an already-loaded conversation without a refetch (D14).
  const live = ui.advisor
  const visible = live !== undefined ? live.showNativeControl : state.visible
  if (!visible) return null
  const configured = live !== undefined ? advisorChannelConfigured(live) : state.configured
  if (!configured) {
    return (
      <button
        type="button"
        className="ntr-advisor-control is-unconfigured"
        data-advisor="unconfigured"
        title={acp.label('未配置顾问，点击前往设置', 'No advisor configured — click to open settings')}
        aria-label={acp.label('顾问（未配置）', 'Advisor (not configured)')}
        onClick={() => { openAcpSettingsDialog('advisor') }}
      >
        <span className="ntr-advisor-control-dot" aria-hidden="true" />
        {acp.label('顾问', 'Advisor')}
      </button>
    )
  }
  if (!advisorMasterEnabled(state, live)) {
    return (
      <button
        type="button"
        className="ntr-advisor-control"
        data-advisor="disabled"
        title={acp.label('顾问总开关已关闭，点击前往设置开启', 'Advisor is switched off globally — click to open settings')}
        onClick={() => { openAcpSettingsDialog('advisor') }}
      >
        <span className="ntr-advisor-control-dot" aria-hidden="true" />
        {acp.label('顾问', 'Advisor')}
        <span className="ntr-advisor-control-state">{acp.label('未启用', 'Off')}</span>
      </button>
    )
  }
  const on = advisorSessionEnabled(state, live)
  return (
    <button
      type="button"
      className={`ntr-advisor-control${on ? ' is-on' : ''}`}
      data-advisor={on ? 'on' : 'off'}
      aria-pressed={on}
      title={on
        ? acp.label('本会话已启用顾问，点击关闭', 'Advisor on for this conversation — click to turn off')
        : acp.label('本会话未启用顾问，点击开启', 'Advisor off for this conversation — click to turn on')}
      onClick={() => { void acp.advisor.setSession(sessionId, !on) }}
    >
      <span className="ntr-advisor-control-dot" aria-hidden="true" />
      {acp.label('顾问', 'Advisor')}
      <span className="ntr-advisor-control-state">{on ? acp.label('开', 'On') : acp.label('关', 'Off')}</span>
    </button>
  )
}
