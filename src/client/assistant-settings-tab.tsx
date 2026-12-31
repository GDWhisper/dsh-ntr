/**
 * Personal assistant configuration tab mounted inside `AcpSettingsSection`.
 */
import { useEffect, useId, useState } from 'react'
import { AssistantContextSettings } from './assistant-context-settings.tsx'
import { AssistantDispatchSettings } from './assistant-dispatch-settings.tsx'
import { AssistantLogo } from './assistant-logo.tsx'
import { AssistantMemorySettings } from './assistant-memory-settings.tsx'
import { AssistantNativeFallbackFields, AssistantNativeModelFields } from './assistant-native-fields.tsx'
import { ensureAssistantStyle } from './assistant-style.ts'
import { advisorAcpChoices } from './advisor-summary-view.ts'
import { programKeyForAgent } from './agent-label-text.ts'
import { acpAgentLabel, acpEffortChoices } from './model-ref-helpers.ts'
import { resolvePresetDisplay } from './panel/advisor-presets-row.tsx'
import { SearchableSelect, type SearchableSelectOption } from './panel/searchable-select.tsx'
import type { AcpStore, UiState } from './store.ts'
import {
  ASSISTANT_CUSTOM_NAME_MAX_CHARS,
  ASSISTANT_DEFAULT_NAME_EN,
  ASSISTANT_DEFAULT_NAME_ZH,
  DEFAULT_ASSISTANT_SETTINGS,
  assistantLogoStyle,
} from '../protocol/assistant.ts'
import { DOUBAO_CAPABILITY_COPY, isDoubaoProgramCommand } from '../protocol.ts'
import { effectiveDefault } from './route-reasoning.ts'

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
  const nameHelpId = useId()
  const logoStyle = assistantLogoStyle(settings)
  const channel = settings.channel === 'native' ? 'native' : 'acp'
  const overrideAgentId = settings.overrideAgentId ?? ''
  const nativePresets = (ui.advisorPresets ?? []).filter(preset => preset.id !== 'acp')
  const [nameDraft, setNameDraft] = useState(settings.customName ?? '')
  const [modelDraft, setModelDraft] = useState(settings.overrideModel ?? '')

  useEffect(() => {
    void acp.assistant.refresh()
    void acp.advisor?.refreshModels?.()
    void acp.advisor?.refreshPresets?.()
  }, [acp])

  useEffect(() => {
    if (overrideAgentId !== '' && ui.seatCatalogs[overrideAgentId] === undefined) {
      void acp.loadAgentCatalog?.(overrideAgentId)
    }
  }, [acp, overrideAgentId, ui.seatCatalogs])

  useEffect(() => {
    setNameDraft(settings.customName ?? '')
  }, [settings.customName])

  useEffect(() => {
    setModelDraft(settings.overrideModel ?? '')
  }, [overrideAgentId, settings.overrideModel])

  const patch = async (next: Parameters<AcpStore['assistant']['updateSettings']>[0]): Promise<boolean> => {
    setSaving(true)
    try {
      return await acp.assistant.updateSettings(next)
    } finally {
      setSaving(false)
    }
  }

  const commitNameDraft = (): void => {
    const next = nameDraft.replace(/\s+/g, ' ').trim()
    if (next !== (settings.customName ?? '')) {
      void patch({ customName: next === '' ? null : next })
    } else if (nameDraft !== next) {
      setNameDraft(next)
    }
  }

  const commitModelDraft = (): void => {
    const next = modelDraft.trim()
    if (next !== (settings.overrideModel ?? '')) {
      void patch({ overrideModel: next === '' ? null : next })
    }
  }

  const overrideProgram = overrideAgentId === '' ? undefined : programKeyForAgent(agents, overrideAgentId)
  const selectedCatalog = overrideAgentId !== '' ? ui.seatCatalogs[overrideAgentId] : undefined
  const selectedProbed = selectedCatalog?.probed === true
  const selectedProbing = overrideAgentId !== '' && ui.probingModels?.[overrideAgentId] === true
  const selectedProbeError = overrideAgentId === '' ? undefined : ui.probeErrors?.[overrideAgentId]
  const modelChoices = advisorAcpChoices(selectedCatalog, overrideProgram)
  const effortChoices = acpEffortChoices(acp, overrideProgram, selectedCatalog, settings.overrideModel)

  const staleAgent = overrideAgentId !== '' && !agents.some(agent => agent.id === overrideAgentId)
  // Doubao cannot receive the `dsh-assistant` MCP server the assistant's hidden
  // session needs; it is shown but unselectable, with the reason right below.
  const isDoubaoAgent = (command: string | undefined): boolean => isDoubaoProgramCommand(command ?? '')
  const doubaoAgentSelected = overrideAgentId !== '' && agents.some(agent => agent.id === overrideAgentId && isDoubaoAgent(agent.command))
  // The current value must stay selectable (`value` needs a matching enabled
  // option): a persisted/legacy Doubao pick still renders, with the refusal copy.
  const lockDoubaoOptions = !doubaoAgentSelected
  // "Follow default agent" can resolve to Doubao too; say so before a turn fails.
  const followedAgentId = overrideAgentId === '' ? effectiveDefault(ui) : undefined
  const followedDoubao = followedAgentId !== undefined
    && agents.some(agent => agent.id === followedAgentId && isDoubaoAgent(agent.command))
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const staleModel = settings.overrideModel !== undefined && selectedProbed && !modelChoices.some(m => m.model === settings.overrideModel)
  const staleEffort = settings.overrideEffort !== undefined && effortChoices.length > 0 && !effortChoices.some(e => e.id === settings.overrideEffort)
  const staleWorkspace =
    settings.defaultDispatchWorkspaceId !== undefined
    && !workspaces.some(ws => ws.id === settings.defaultDispatchWorkspaceId)
  const modelSelectOptions: SearchableSelectOption[] = [
    { id: '', label: acp.label('智能体默认模型', 'Agent default') },
    ...(settings.overrideModel !== undefined && !modelChoices.some(m => m.model === settings.overrideModel)
      ? [{
          id: settings.overrideModel,
          label: staleModel ? `${settings.overrideModel}${staleSuffix}` : settings.overrideModel,
          ...(staleModel
            ? {
                detail: acp.label(
                  '宿主已不再提供该模型，请重新选择。',
                  'The host no longer offers this model; pick another one.',
                ),
              }
            : {}),
        }]
      : []),
    ...modelChoices.map(model => ({
      id: model.model,
      label: model.label,
      ...(model.trailing === undefined ? {} : { trailing: model.trailing }),
      ...(model.detail === undefined ? {} : { detail: model.detail, selectedDetail: model.detail }),
    })),
  ]

  return (
    <section className="dwa-section" aria-label={acp.label('NTR 助理设置', 'NTR Assistant settings')}>
      <div className="dwa-section-heading">
        <div>
          <h3 className="dwa-section-title">{acp.label(ASSISTANT_DEFAULT_NAME_ZH, ASSISTANT_DEFAULT_NAME_EN)}</h3>
          <p className="dwa-section-copy">
            {acp.label('按外观与入口、助理通道与模型、任务派发、上下文与成本控制及长期记忆分组管理配置', 'Configure appearance, channel & model, task dispatch, context limits, and long-term memory')}
          </p>
        </div>
      </div>

      {ui.assistantError !== undefined && (
        <div className="dwa-card dwa-card-warn" role="alert" style={{ marginBottom: 12 }}>
          {ui.assistantError}
        </div>
      )}

      <div className="ntr-asst-settings-stack">
        <div>
          <div className="ntr-asst-group-head">
            <h4 className="dwa-group-label">{acp.label('外观与入口', 'Appearance & entry')}</h4>
            <p className="ntr-asst-group-copy">
              {acp.label('自定义显示名称、图标风格以及侧栏和悬浮球入口', 'Customize display name, logo style, sidebar entry, and floating orb')}
            </p>
          </div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('助理名称', 'Display name')}</div>
                <div id={nameHelpId} className="dwa-preference-copy">
                  {acp.label('自定义侧栏入口、面板标题和悬浮窗名称（留空恢复默认「NTR 助理」）', 'Customize the name in the sidebar, panel header, and floating orb (blank resets to “NTR Assistant”)')}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                <input
                  type="text"
                  className="dwa-input"
                  style={{ width: 220, maxWidth: '100%' }}
                  aria-label={acp.label('助理名称', 'Display name')}
                  aria-describedby={nameHelpId}
                  disabled={saving}
                  maxLength={ASSISTANT_CUSTOM_NAME_MAX_CHARS}
                  placeholder={acp.label(ASSISTANT_DEFAULT_NAME_ZH, ASSISTANT_DEFAULT_NAME_EN)}
                  value={nameDraft}
                  onChange={event => setNameDraft(event.target.value)}
                  onBlur={commitNameDraft}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      commitNameDraft()
                    }
                  }}
                />
                {settings.customName !== undefined && (
                  <button
                    type="button"
                    className="dwa-btn"
                    disabled={saving}
                    onMouseDown={event => { event.preventDefault() }}
                    onClick={() => {
                      void patch({ customName: null }).then(ok => {
                        if (ok) setNameDraft('')
                      })
                    }}
                  >
                    {acp.label('恢复默认', 'Reset')}
                  </button>
                )}
              </div>
            </div>

            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('图标风格', 'Logo style')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('选择「动态」（三色旋转 NTR 标识）或「简约」（单色黑白线条）', 'Choose Animated (3-color spinning NTR mark) or Minimal (monochrome line icon)')}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('图标风格', 'Logo style')}>
                <button
                  type="button"
                  className={logoStyle === 'animated' ? 'is-on' : ''}
                  aria-pressed={logoStyle === 'animated'}
                  disabled={saving}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  onClick={() => { void patch({ logoStyle: 'animated' }) }}
                >
                  <AssistantLogo style="animated" size={14} />
                  <span>{acp.label('动态', 'Animated')}</span>
                </button>
                <button
                  type="button"
                  className={logoStyle === 'minimal' ? 'is-on' : ''}
                  aria-pressed={logoStyle === 'minimal'}
                  disabled={saving}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  onClick={() => { void patch({ logoStyle: 'minimal' }) }}
                >
                  <AssistantLogo style="minimal" size={14} />
                  <span>{acp.label('简约', 'Minimal')}</span>
                </button>
              </div>
            </div>

            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('左侧栏入口', 'Sidebar panel entry')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('在宿主左上角导航显示「NTR 助理」入口和未读角标', 'Show NTR Assistant and its unread badge in the left sidebar')}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('左侧栏入口', 'Sidebar panel entry')}>
                <button
                  type="button"
                  className={settings.sidebarPanelEnabled ? 'is-on' : ''}
                  aria-pressed={settings.sidebarPanelEnabled}
                  disabled={saving}
                  onClick={() => { void patch({ sidebarPanelEnabled: true }) }}
                >
                  {acp.label('开启', 'On')}
                </button>
                <button
                  type="button"
                  className={!settings.sidebarPanelEnabled ? 'is-on' : ''}
                  aria-pressed={!settings.sidebarPanelEnabled}
                  disabled={saving}
                  onClick={() => { void patch({ sidebarPanelEnabled: false }) }}
                >
                  {acp.label('关闭', 'Off')}
                </button>
              </div>
            </div>

            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('悬浮球入口', 'Floating orb')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('开启后在视口右下角显示可拖拽浮球与快捷对话窗，可随时跟助理沟通并查看后台进展', 'Show a draggable floating orb and quick chat popover across panels')}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('悬浮球入口', 'Floating orb')}>
                <button
                  type="button"
                  className={settings.floatingOrbEnabled ? 'is-on' : ''}
                  aria-pressed={settings.floatingOrbEnabled}
                  disabled={saving}
                  onClick={() => { void patch({ floatingOrbEnabled: true }) }}
                >
                  {acp.label('开启', 'On')}
                </button>
                <button
                  type="button"
                  className={!settings.floatingOrbEnabled ? 'is-on' : ''}
                  aria-pressed={!settings.floatingOrbEnabled}
                  disabled={saving}
                  onClick={() => { void patch({ floatingOrbEnabled: false }) }}
                >
                  {acp.label('关闭', 'Off')}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className="ntr-asst-group-head">
            <h4 className="dwa-group-label">{acp.label('助理通道与模型', 'Assistant channel & model')}</h4>
            <p className="ntr-asst-group-copy">
              {acp.label('选择驱动助理对话的通道（ACP 专用隐藏会话或宿主原生模型）', 'Choose whether the assistant runs on a dedicated hidden ACP session or a host native model')}
            </p>
          </div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('助理通道', 'Assistant channel')}</div>
                <div className="dwa-preference-copy">
                  {channel === 'native'
                    ? acp.label(
                      '使用宿主原生模型运行助理，通过内置工具查会话与派发任务，历史保存在本地状态目录。切换回 ACP 会清空原生历史。',
                      'Runs the assistant on a host native model with the 5 built-in tools and local history persistence. Switching back to ACP clears native history.',
                    )
                    : acp.label(
                      '使用专用隐藏 ACP 会话运行助理，支持文件附件与远端会话恢复。',
                      'Runs the assistant inside a dedicated hidden ACP session with file attachments and remote resume.',
                    )}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('助理通道', 'Assistant channel')}>
                <button
                  type="button"
                  className={channel === 'acp' ? 'is-on' : ''}
                  aria-pressed={channel === 'acp'}
                  disabled={saving}
                  onClick={() => { if (channel !== 'acp') void patch({ channel: 'acp' }) }}
                >
                  {acp.label('ACP 智能体', 'ACP agent')}
                </button>
                <button
                  type="button"
                  className={channel === 'native' ? 'is-on' : ''}
                  aria-pressed={channel === 'native'}
                  disabled={saving}
                  onClick={() => { if (channel !== 'native') void patch({ channel: 'native' }) }}
                >
                  {acp.label('DSH 原生模型', 'DSH native model')}
                </button>
              </div>
            </div>

            {channel === 'native' ? (
              <>
                <AssistantNativeModelFields
                  acp={acp}
                  ui={ui}
                  model={settings.nativeModel}
                  effort={settings.nativeEffort}
                  saving={saving}
                  modelLabel={acp.label('助理原生模型', 'Assistant native model')}
                  modelCopy={acp.label('选择宿主已配置的原生模型（不含 ACP）。', 'Pick a configured native host model (excludes ACP).')}
                  effortLabel={acp.label('原生推理等级', 'Native reasoning effort')}
                  effortCopy={acp.label('留空则跟随模型默认；不可用时自动降级到最接近的等级。', 'Blank follows the model default; falls back to the nearest published level.')}
                  emptyLabel={acp.label('未选择', 'Not selected')}
                  onPickModel={next => { void patch({ nativeModel: next }) }}
                  onPickEffort={next => { void patch({ nativeEffort: next }) }}
                />
                <AssistantNativeFallbackFields
                  acp={acp}
                  ui={ui}
                  settings={settings}
                  saving={saving}
                  patch={patch}
                />
              </>
            ) : (
              <>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('专用智能体', 'Dedicated agent')}</div>
                    <div className="dwa-preference-copy">
                      {acp.label('默认跟随 NTR 当前默认智能体；切换仅影响助理自己的隐藏会话', 'Defaults to NTR’s resolved default agent; changes affect only the assistant session')}
                    </div>
                  </div>
                  <select
                    className="dwa-select"
                    aria-label={acp.label('专用智能体', 'Dedicated agent')}
                    disabled={saving}
                    value={overrideAgentId}
                    onChange={event => {
                      const value = event.target.value
                      void patch({
                        overrideAgentId: value === '' ? null : value,
                        ...(value === overrideAgentId ? {} : { overrideModel: null, overrideEffort: null }),
                      })
                    }}
                  >
                    <option value="">{acp.label('跟随默认智能体', 'Follow default agent')}</option>
                    {staleAgent && (
                      <option value={overrideAgentId}>
                        {acp.label(`${overrideAgentId}（不可用）`, `${overrideAgentId} (unavailable)`)}
                      </option>
                    )}
                    {agents.map(agent => {
                      const unsupported = isDoubaoAgent(agent.command)
                      return (
                        <option key={agent.id} value={agent.id} disabled={unsupported && lockDoubaoOptions}>
                          {acpAgentLabel(agent)}{unsupported ? acp.label('（豆包不支持助理工具）', ' (Doubao: no assistant tools)') : ''}
                        </option>
                      )
                    })}
                  </select>
                </div>
                {(doubaoAgentSelected || followedDoubao) && (
                  <div className="dwa-preference-note">
                    <p className="dwa-hint dwa-error" role="alert" style={{ margin: 0 }}>
                      {acp.label(DOUBAO_CAPABILITY_COPY.assistantOverride.zh, DOUBAO_CAPABILITY_COPY.assistantOverride.en)}
                    </p>
                  </div>
                )}

                {overrideAgentId !== '' && (
                  <div className="dwa-preference-row">
                    <div>
                      <div className="dwa-preference-label">{acp.label('模型覆盖', 'Model override')}</div>
                      <div className="dwa-preference-copy">
                        {acp.label('留空则使用该智能体默认模型；不可用时会明确报错，不会自动替换', 'Leave blank for the agent default; unavailable models error explicitly')}
                      </div>
                      {!selectedProbed && !staleAgent && (
                        <div className="dwa-hint" style={{ marginTop: 4 }}>
                          {acp.label('尚未缓存该智能体的模型目录，可点击检测获取或直接填写模型 ID。', 'No cached model catalog yet; detect models or enter a model id.')}
                        </div>
                      )}
                      {staleModel && (
                        <div className="dwa-error" role="status" style={{ marginTop: 4 }}>
                          {modelChoices.length > 0
                            ? acp.label('所选模型已失效：宿主已不再提供该模型，请重新选择。', 'The selected model is stale: the host no longer offers it. Pick another one.')
                            : acp.label('所选模型已失效：该智能体当前未公布此模型，可清空或填写其他模型 ID。', 'The selected model is stale: the agent does not currently publish it. Clear it or enter another model id.')}
                        </div>
                      )}
                      {selectedProbeError !== undefined && (
                        <div className="dwa-error" role="alert" style={{ marginTop: 4 }}>⚠ {selectedProbeError}</div>
                      )}
                    </div>
                    <div className="dwa-preference-controls">
                      {modelChoices.length > 0 ? (
                        <span className="dwa-preference-select-slot">
                          <SearchableSelect
                            acp={acp}
                            label={acp.label('模型覆盖', 'Model override')}
                            value={settings.overrideModel ?? ''}
                            options={modelSelectOptions}
                            disabled={saving}
                            onPick={value => {
                              void patch({ overrideModel: value === '' ? null : value })
                            }}
                          />
                        </span>
                      ) : (
                        <input
                          key={overrideAgentId}
                          type="text"
                          className="dwa-input"
                          style={{ width: 220, maxWidth: '100%' }}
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
                      {!staleAgent && typeof acp.probeModels === 'function' && (
                        <button
                          type="button"
                          className="dwa-btn dwa-btn-secondary"
                          disabled={selectedProbing || saving}
                          onClick={() => { void acp.probeModels(overrideAgentId) }}
                        >
                          {selectedProbing
                            ? acp.label('检测中…', 'Probing…')
                            : selectedProbed
                              ? acp.label('刷新目录', 'Refresh catalog')
                              : acp.label('检测模型', 'Detect models')}
                        </button>
                      )}
                    </div>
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
                      className="dwa-select"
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
                          {acp.label(`${settings.overrideEffort}（已失效）`, `${settings.overrideEffort} (stale)`)}
                        </option>
                      )}
                      {!staleEffort && settings.overrideEffort !== undefined && !effortChoices.some(e => e.id === settings.overrideEffort) && (
                        <option value={settings.overrideEffort}>{settings.overrideEffort}</option>
                      )}
                      {effortChoices.map(effort => (
                        <option key={effort.id} value={effort.id} title={effort.description}>{effort.label}</option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div>
          <div className="ntr-asst-group-head">
            <h4 className="dwa-group-label">{acp.label('任务派发', 'Task dispatch')}</h4>
            <p className="ntr-asst-group-copy">
              {acp.label(
                'ACP 智能体与 DSH 原生会话同时可用；助理按任务选择通道，未指定时默认 ACP',
                'ACP agents and DSH native sessions are both available; the assistant picks per task and defaults to ACP when omitted',
              )}
            </p>
          </div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('默认派发工作区', 'Default dispatch workspace')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('后台派发子任务时的默认目标目录', 'Default target workspace directory for background task dispatch')}
                </div>
              </div>
              <select
                className="dwa-select"
                aria-label={acp.label('默认派发工作区', 'Default dispatch workspace')}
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
        </div>

        <div>
          <div className="ntr-asst-group-head">
            <h4 className="dwa-group-label">{acp.label('DSH 原生派发默认值', 'DSH native dispatch defaults')}</h4>
            <p className="ntr-asst-group-copy">
              {acp.label('仅在派发至 DSH 原生会话时生效；ACP 智能体使用下方派发清单', 'Used only when dispatching to a DSH native session; ACP dispatch uses the roster below')}
            </p>
          </div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('默认派发预设', 'Default dispatch preset')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('创建原生任务会话时使用的 DSH 模式预设（默认 standard）', 'DSH agent preset used for dispatched native task sessions (defaults to standard)')}
                </div>
              </div>
              <select
                className="dwa-select"
                aria-label={acp.label('默认派发预设', 'Default dispatch preset')}
                disabled={saving}
                value={settings.defaultDispatchPreset ?? ''}
                onChange={event => {
                  const value = event.target.value
                  void patch({ defaultDispatchPreset: value === '' ? null : value })
                }}
              >
                <option value="">{acp.label('默认 (standard)', 'Default (standard)')}</option>
                {settings.defaultDispatchPreset !== undefined
                  && !nativePresets.some(preset => preset.id === settings.defaultDispatchPreset) && (
                    <option value={settings.defaultDispatchPreset}>{settings.defaultDispatchPreset}</option>
                )}
                {nativePresets.map(preset => {
                  const display = resolvePresetDisplay(preset, acp.label)
                  return (
                    <option key={preset.id} value={preset.id} title={display.description}>{display.name}</option>
                  )
                })}
              </select>
            </div>
            <AssistantNativeModelFields
              acp={acp}
              ui={ui}
              model={settings.defaultDispatchNativeModel}
              effort={settings.defaultDispatchNativeEffort}
              saving={saving}
              modelLabel={acp.label('默认派发原生模型', 'Default dispatch native model')}
              modelCopy={acp.label('留空则跟随宿主默认模型', 'Leave blank to use the host default model')}
              effortLabel={acp.label('默认派发推理等级', 'Default dispatch reasoning effort')}
              effortCopy={acp.label('留空则跟随所选模型默认等级', 'Leave blank to use the model default effort')}
              emptyLabel={acp.label('跟随宿主默认', 'Host default')}
              onPickModel={next => { void patch({ defaultDispatchNativeModel: next }) }}
              onPickEffort={next => { void patch({ defaultDispatchNativeEffort: next }) }}
            />
          </div>
        </div>

        <AssistantDispatchSettings
          acp={acp}
          ui={ui}
          settings={settings}
          saving={saving}
          patch={patch}
        />

        <AssistantContextSettings
          acp={acp}
          settings={settings}
          saving={saving}
          patch={patch}
        />

        <AssistantMemorySettings
          acp={acp}
          ui={ui}
          settings={settings}
          workspaces={workspaces}
          saving={saving}
          patch={patch}
        />
      </div>
    </section>
  )
}
