/**
 * Personal assistant configuration tab mounted inside `AcpSettingsSection`.
 */
import { useEffect, useState } from 'react'
import { ensureAssistantStyle } from './assistant-style.ts'
import type { AcpStore, UiState } from './store.ts'
import { DEFAULT_ASSISTANT_SETTINGS } from '../protocol/assistant.ts'

export interface AssistantSettingsTabProps {
  acp: AcpStore
  ui: UiState
}

export function AssistantSettingsTab({ acp, ui }: AssistantSettingsTabProps) {
  ensureAssistantStyle()
  const snapshot = ui.assistant
  const settings = snapshot?.settings ?? DEFAULT_ASSISTANT_SETTINGS
  const workspaces = snapshot?.workspaces ?? []
  const agents = ui.agents
  const [saving, setSaving] = useState(false)
  const overrideAgentId = settings.overrideAgentId ?? ''
  const [modelDraft, setModelDraft] = useState(settings.overrideModel ?? '')

  useEffect(() => {
    void acp.assistant.refresh()
  }, [acp])

  useEffect(() => {
    if (overrideAgentId !== '' && ui.seatCatalogs[overrideAgentId] === undefined) {
      void acp.loadAgentCatalog?.(overrideAgentId)
    }
  }, [acp, overrideAgentId, ui.seatCatalogs])

  useEffect(() => {
    setModelDraft(settings.overrideModel ?? '')
  }, [overrideAgentId, settings.overrideModel])

  const patch = async (next: Parameters<AcpStore['assistant']['updateSettings']>[0]): Promise<void> => {
    setSaving(true)
    try {
      await acp.assistant.updateSettings(next)
    } finally {
      setSaving(false)
    }
  }

  const commitModelDraft = (): void => {
    const next = modelDraft.trim()
    if (next !== (settings.overrideModel ?? '')) {
      void patch({ overrideModel: next === '' ? null : next })
    }
  }

  const selectedCatalog = overrideAgentId !== '' ? ui.seatCatalogs[overrideAgentId] : undefined
  const prefix = `${overrideAgentId}@`
  const modelChoices = (selectedCatalog?.variants ?? []).map(variant => ({
    value: variant.id.startsWith(prefix) ? variant.id.slice(prefix.length) : variant.id,
    name: variant.name,
  }))
  const effortChoices = settings.overrideModel !== undefined
    ? (selectedCatalog?.reasoningByModel?.[settings.overrideModel]?.efforts ?? [])
    : (selectedCatalog?.reasoning?.efforts ?? [])

  const staleAgent = overrideAgentId !== '' && !agents.some(agent => agent.id === overrideAgentId)
  const staleModel = settings.overrideModel !== undefined && modelChoices.length > 0 && !modelChoices.some(m => m.value === settings.overrideModel)
  const staleEffort = settings.overrideEffort !== undefined && effortChoices.length > 0 && !effortChoices.some(e => e.id === settings.overrideEffort)
  const staleWorkspace =
    settings.defaultDispatchWorkspaceId !== undefined
    && !workspaces.some(ws => ws.id === settings.defaultDispatchWorkspaceId)

  return (
    <section className="dwa-section" aria-label={acp.label('个人助理设置', 'Personal assistant settings')}>
      <div className="dwa-section-heading">
        <div>
          <h3 className="dwa-section-title">{acp.label('个人助理', 'Personal assistant')}</h3>
          <p className="dwa-section-copy">
            {acp.label('管理侧栏入口、专用隐藏会话的智能体覆盖以及默认派活工作区', 'Configure sidebar launcher, dedicated hidden session routing, and default dispatch workspace')}
          </p>
        </div>
      </div>

      {ui.assistantError !== undefined && (
        <div className="dwa-card dwa-card-warn" role="alert" style={{ marginBottom: 12 }}>
          {ui.assistantError}
        </div>
      )}

      <div className="dwa-preferences">
        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('左侧栏入口', 'Sidebar panel entry')}</div>
            <div className="dwa-preference-copy">
              {acp.label('在宿主左上角导航显示「个人助理」入口和未读角标', 'Show Personal assistant and its unread badge in the left sidebar')}
            </div>
          </div>
          <div className="dwa-seg">
            <button
              type="button"
              className={settings.sidebarPanelEnabled ? 'is-on' : ''}
              disabled={saving}
              onClick={() => { void patch({ sidebarPanelEnabled: true }) }}
            >
              {acp.label('开启', 'On')}
            </button>
            <button
              type="button"
              className={!settings.sidebarPanelEnabled ? 'is-on' : ''}
              disabled={saving}
              onClick={() => { void patch({ sidebarPanelEnabled: false }) }}
            >
              {acp.label('关闭', 'Off')}
            </button>
          </div>
        </div>

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('悬浮球入口', 'Floating orb preference')}</div>
            <div className="dwa-preference-copy">
              {acp.label('开启后在视口右下角显示常驻浮球（当前版本先保存偏好）', 'Keep a floating orb visible across panels (preference saved for the overlay release)')}
            </div>
          </div>
          <div className="dwa-seg">
            <button
              type="button"
              className={settings.floatingOrbEnabled ? 'is-on' : ''}
              disabled={saving}
              onClick={() => { void patch({ floatingOrbEnabled: true }) }}
            >
              {acp.label('开启', 'On')}
            </button>
            <button
              type="button"
              className={!settings.floatingOrbEnabled ? 'is-on' : ''}
              disabled={saving}
              onClick={() => { void patch({ floatingOrbEnabled: false }) }}
            >
              {acp.label('关闭', 'Off')}
            </button>
          </div>
        </div>

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('专用智能体', 'Dedicated agent')}</div>
            <div className="dwa-preference-copy">
              {acp.label('默认跟随 NTR 当前默认智能体；切换仅影响助理自己的隐藏会话', 'Defaults to NTR’s resolved default agent; changes affect only the assistant session')}
            </div>
          </div>
          <select
            className="ntr-asst-select"
            aria-label={acp.label('专用智能体', 'Dedicated agent')}
            disabled={saving}
            value={overrideAgentId}
            onChange={event => {
              const value = event.target.value
              void patch({ overrideAgentId: value === '' ? null : value })
            }}
          >
            <option value="">{acp.label('跟随默认智能体', 'Follow default agent')}</option>
            {staleAgent && (
              <option value={overrideAgentId}>
                {acp.label(`${overrideAgentId}（不可用）`, `${overrideAgentId} (unavailable)`)}
              </option>
            )}
            {agents.map(agent => (
              <option key={agent.id} value={agent.id}>{agent.title || agent.id}</option>
            ))}
          </select>
        </div>

        {overrideAgentId !== '' && (
          <div className="dwa-preference-row">
            <div>
              <div className="dwa-preference-label">{acp.label('模型覆盖', 'Model override')}</div>
              <div className="dwa-preference-copy">
                {acp.label('留空则使用该智能体默认模型；不可用时会明确报错，不会自动替换', 'Leave blank for the agent default; unavailable models error explicitly')}
              </div>
            </div>
            {modelChoices.length > 0 ? (
              <select
                className="ntr-asst-select"
                aria-label={acp.label('模型覆盖', 'Model override')}
                disabled={saving}
                value={settings.overrideModel ?? ''}
                onChange={event => {
                  const value = event.target.value
                  void patch({ overrideModel: value === '' ? null : value })
                }}
              >
                <option value="">{acp.label('智能体默认模型', 'Agent default')}</option>
                {staleModel && settings.overrideModel !== undefined && (
                  <option value={settings.overrideModel}>
                    {acp.label(`${settings.overrideModel}（不可用）`, `${settings.overrideModel} (unavailable)`)}
                  </option>
                )}
                {modelChoices.map(model => (
                  <option key={model.value} value={model.value}>{model.name || model.value}</option>
                ))}
              </select>
            ) : (
              <input
                key={overrideAgentId}
                type="text"
                className="ntr-asst-select"
                aria-label={acp.label('模型覆盖', 'Model override')}
                disabled={saving}
                placeholder={acp.label('默认模型', 'Default model')}
                value={modelDraft}
                onChange={event => setModelDraft(event.target.value)}
                onBlur={commitModelDraft}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    commitModelDraft()
                  }
                }}
              />
            )}
          </div>
        )}

        {overrideAgentId !== '' && (effortChoices.length > 0 || settings.overrideEffort !== undefined) && (
          <div className="dwa-preference-row">
            <div>
              <div className="dwa-preference-label">{acp.label('推理等级', 'Reasoning effort')}</div>
              <div className="dwa-preference-copy">
                {acp.label('留空则使用该模型的默认等级；不可用时会明确报错', 'Leave blank for the model default; unavailable levels error explicitly')}
              </div>
            </div>
            <select
              className="ntr-asst-select"
              aria-label={acp.label('推理等级', 'Reasoning effort')}
              disabled={saving}
              value={settings.overrideEffort ?? ''}
              onChange={event => {
                const value = event.target.value
                void patch({ overrideEffort: value === '' ? null : value })
              }}
            >
              <option value="">{acp.label('模型默认等级', 'Model default')}</option>
              {staleEffort && settings.overrideEffort !== undefined && (
                <option value={settings.overrideEffort}>
                  {acp.label(`${settings.overrideEffort}（不可用）`, `${settings.overrideEffort} (unavailable)`)}
                </option>
              )}
              {effortChoices.map(effort => (
                <option key={effort.id} value={effort.id}>{effort.name || effort.id}</option>
              ))}
            </select>
          </div>
        )}

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('默认派活工作区', 'Default dispatch workspace')}</div>
            <div className="dwa-preference-copy">
              {acp.label('后台派发子任务时的默认目标目录', 'Default target workspace directory for background task dispatch')}
            </div>
          </div>
          <select
            className="ntr-asst-select"
            aria-label={acp.label('默认派活工作区', 'Default dispatch workspace')}
            disabled={saving}
            value={settings.defaultDispatchWorkspaceId ?? ''}
            onChange={event => {
              const value = event.target.value
              void patch({ defaultDispatchWorkspaceId: value === '' ? null : value })
            }}
          >
            <option value="">{acp.label('未指定', 'Unset')}</option>
            {staleWorkspace && settings.defaultDispatchWorkspaceId !== undefined && (
              <option value={settings.defaultDispatchWorkspaceId}>
                {acp.label(`${settings.defaultDispatchWorkspaceId}（不可用）`, `${settings.defaultDispatchWorkspaceId} (unavailable)`)}
              </option>
            )}
            {workspaces.map(ws => (
              <option key={ws.id} value={ws.id}>{ws.title || ws.path}</option>
            ))}
          </select>
        </div>
      </div>
    </section>
  )
}
