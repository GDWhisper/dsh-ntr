/**
 * Assistant ACP dispatch roster settings mounted inside `AssistantSettingsTab`.
 *
 * Lets the user either mirror the existing `acp_delegate` roster
 * (`follow-delegate`, default) or maintain an independent allowlist and
 * per-agent profile map (`custom`). Switching back to `follow-delegate` keeps
 * the saved custom entries intact so toggling between modes is non-destructive.
 */
import { useEffect, useRef, useState } from 'react'
import type { AcpDelegateAgentDefaults } from '../protocol.ts'
import { DELEGATE_DESCRIPTION_MAX } from '../protocol.ts'
import type { AssistantSettings, AssistantSettingsPatch } from '../protocol/assistant.ts'
import { assistantDispatchRosterMode } from '../protocol/assistant-dispatch.ts'
import { buildAssistantDispatchRoster } from '../impl/assistant-dispatch.ts'
import { programKeyForAgent } from './agent-label-text.ts'
import { AgentAvatar } from './panel/agent-avatar.tsx'
import { IdentityField } from './panel/delegate-identity.tsx'
import { SearchableSelect, type SearchableSelectOption } from './panel/searchable-select.tsx'
import {
  axisChoices,
  choiceLabel,
  isDelegateAgentEnabled,
  isStaleValue,
  resolvedAxisDefaultLabel,
} from './panel/subagent-defaults.tsx'
import { PillSwitch } from './skills-mcp-preference.tsx'
import type { AcpStore, UiState } from './store.ts'

const WARN_FG = 'var(--dsw-alias-state-warn-primary, #b45309)'

export interface AssistantDispatchSettingsProps {
  acp: AcpStore
  ui: UiState
  settings: AssistantSettings
  saving: boolean
  patch: (next: AssistantSettingsPatch) => Promise<boolean>
}

function cleanEntryPatch(entry: AcpDelegateAgentDefaults): AcpDelegateAgentDefaults | null {
  const out: AcpDelegateAgentDefaults = {}
  if (entry.enabled === false) out.enabled = false
  if (entry.model !== undefined && entry.model !== '') out.model = entry.model
  if (entry.effort !== undefined && entry.effort !== '') out.effort = entry.effort
  if (entry.mode !== undefined && entry.mode !== '') out.mode = entry.mode
  const desc = entry.description?.trim()
  if (desc !== undefined && desc !== '') out.description = desc
  const identity = entry.identity?.trim()
  if (identity !== undefined && identity !== '') out.identity = identity
  return Object.keys(out).length === 0 ? null : out
}

function formatSummaryDefaults(entry: { model?: string; effort?: string; mode?: string }, acp: AcpStore): string {
  const parts: string[] = []
  if (entry.model !== undefined) parts.push(`${acp.label('模型', 'model')} ${entry.model}`)
  if (entry.effort !== undefined) parts.push(`${acp.label('等级', 'level')} ${entry.effort}`)
  if (entry.mode !== undefined) parts.push(`${acp.label('模式', 'mode')} ${entry.mode}`)
  return parts.length === 0 ? acp.label('跟随进程默认', 'Follow process') : parts.join(' · ')
}

export function AssistantDispatchSettings({
  acp,
  ui,
  settings,
  saving,
  patch,
}: AssistantDispatchSettingsProps) {
  const mode = assistantDispatchRosterMode(settings.dispatch)
  const agents = ui.agents
  const delegateSettings = ui.delegate
  const customDefaults = settings.dispatch?.agentDefaults
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const rootRef = useRef<HTMLDivElement>(null)
  const requestedCatalogsRef = useRef<Set<string>>(new Set())

  const views = agents.map(agent => ({ id: agent.id, title: agent.title }))
  const activeRoster = buildAssistantDispatchRoster(views, settings, delegateSettings)

  useEffect(() => {
    if (mode !== 'custom' || typeof acp.loadCachedModels !== 'function') return
    if (rootRef.current?.closest('[hidden]') !== null) return
    for (const agent of agents) {
      if (ui.modelCatalogs?.[agent.id] !== undefined) continue
      if (requestedCatalogsRef.current.has(agent.id)) continue
      requestedCatalogsRef.current.add(agent.id)
      void acp.loadCachedModels(agent.id)
    }
  }, [acp, agents, mode, ui.modelCatalogs])

  const patchEntry = (agentId: string, next: AcpDelegateAgentDefaults | undefined): void => {
    const cleaned = next === undefined ? null : cleanEntryPatch(next)
    void patch({ dispatch: { agentDefaults: { [agentId]: cleaned } } })
  }

  const copyFromDelegate = (): void => {
    const copied: Record<string, AcpDelegateAgentDefaults | null> = {}
    for (const staleId of Object.keys(customDefaults ?? {})) {
      copied[staleId] = null
    }
    for (const [id, entry] of Object.entries(delegateSettings?.agentDefaults ?? {})) {
      const cleaned = cleanEntryPatch(entry)
      if (cleaned !== null) copied[id] = cleaned
    }
    void patch({
      dispatch: {
        mode: 'custom',
        defaultAgent: delegateSettings?.defaultAgent ?? null,
        agentDefaults: copied,
      },
    })
  }

  const customDefaultId = settings.dispatch?.defaultAgent ?? ''
  const customDefaultMissing = customDefaultId !== '' && !agents.some(agent => agent.id === customDefaultId)
  const customDefaultDisabled = customDefaultId !== ''
    && !customDefaultMissing
    && !isDelegateAgentEnabled(customDefaults, customDefaultId)
  const globalDefaultId = delegateSettings?.globalDefaultAgent
  const globalDefaultMissing = customDefaultId === ''
    && globalDefaultId !== undefined
    && !agents.some(agent => agent.id === globalDefaultId)
  const globalDefaultDisabled = customDefaultId === ''
    && globalDefaultId !== undefined
    && !globalDefaultMissing
    && !isDelegateAgentEnabled(customDefaults, globalDefaultId)
  const enabledCustomAgents = agents.filter(agent => isDelegateAgentEnabled(customDefaults, agent.id))

  return (
    <div ref={rootRef}>
      <div className="ntr-asst-group-head">
        <h4 className="dwa-group-label">
          {acp.label('派发目标清单（ACP）', 'ACP dispatch roster')}
        </h4>
        <p className="ntr-asst-group-copy">
          {acp.label(
            '决定助理能看见并派发给哪些 ACP 智能体；清单外或已关闭的智能体会被拦截',
            'Controls which ACP agents the assistant sees and can dispatch to; unlisted or disabled agents are rejected',
          )}
        </p>
      </div>

      <div className="dwa-preferences">
        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('清单来源', 'Roster source')}</div>
            <div className="dwa-preference-copy">
              {mode === 'custom'
                ? acp.label('使用助理独立的派发清单（不影响子智能体委派）', 'Uses an assistant-only list without affecting delegation')
                : acp.label('跟随「子智能体委派配置」实时同步', 'Mirrors the Subagent Delegation roster in real time')}
            </div>
          </div>
          <div className="dwa-seg" role="group" aria-label={acp.label('派发清单来源', 'Dispatch roster source')}>
            <button
              type="button"
              className={mode === 'follow-delegate' ? 'is-on' : ''}
              aria-pressed={mode === 'follow-delegate'}
              disabled={saving}
              onClick={() => { if (mode !== 'follow-delegate') void patch({ dispatch: { mode: 'follow-delegate' } }) }}
            >
              {acp.label('沿用委派名册', 'Follow delegation')}
            </button>
            <button
              type="button"
              className={mode === 'custom' ? 'is-on' : ''}
              aria-pressed={mode === 'custom'}
              disabled={saving}
              onClick={() => { if (mode !== 'custom') void patch({ dispatch: { mode: 'custom' } }) }}
            >
              {acp.label('独立清单', 'Custom list')}
            </button>
          </div>
        </div>

        {mode === 'follow-delegate' ? (
          <div className="dwa-preference-row" style={{ alignItems: 'flex-start', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div className="dwa-preference-copy" style={{ margin: 0 }}>
                {activeRoster.targets.length === 0
                  ? acp.label('当前委派名册没有可用智能体', 'No enabled agents in the current delegation roster')
                  : acp.label(
                      `当前可用 ${String(activeRoster.targets.length)} 个智能体${activeRoster.defaultAgentId === undefined ? '，未设置默认目标' : `，默认：${activeRoster.defaultAgentId}`}`,
                      `${String(activeRoster.targets.length)} enabled agent(s)${activeRoster.defaultAgentId === undefined ? ', no default target' : `, default: ${activeRoster.defaultAgentId}`}`,
                    )}
              </div>
              <button
                type="button"
                className="dwa-btn dwa-btn-secondary"
                disabled={saving}
                onClick={copyFromDelegate}
              >
                {acp.label('复制为独立清单', 'Copy to custom list')}
              </button>
            </div>
            {activeRoster.targets.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%' }}>
                {activeRoster.targets.map(target => (
                  <div
                    key={target.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 13,
                      color: 'var(--dsw-alias-label-secondary, inherit)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ color: 'var(--dsw-alias-label-primary, inherit)' }}>
                      {target.title === target.id ? target.id : `${target.title} (${target.id})`}
                    </span>
                    {target.isDefault && (
                      <span style={{ fontSize: 12, color: 'var(--dsw-alias-state-business-primary, #2563eb)' }}>
                        {acp.label('默认', 'default')}
                      </span>
                    )}
                    {target.identity !== undefined && <span>· {target.identity}</span>}
                    <span>· {formatSummaryDefaults(target, acp)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('默认派发智能体', 'Default dispatch agent')}</div>
                <div className="dwa-preference-copy">
                  {acp.label(
                    '助理未点名 agentId 时优先派发给它；留空则跟随全局默认智能体',
                    'Used when the assistant omits agentId; blank falls back to the global default',
                  )}
                </div>
              </div>
              <select
                className="dwa-select"
                aria-label={acp.label('默认派发智能体', 'Default dispatch agent')}
                disabled={saving}
                value={customDefaultId}
                onChange={event => {
                  const value = event.target.value
                  void patch({ dispatch: { defaultAgent: value === '' ? null : value } })
                }}
              >
                <option value="">
                  {delegateSettings?.globalDefaultAgent !== undefined
                    ? acp.label(
                        `跟随全局默认（${delegateSettings.globalDefaultAgent}）`,
                        `Global default (${delegateSettings.globalDefaultAgent})`,
                      )
                    : acp.label('跟随全局默认（未设置）', 'Global default (unset)')}
                </option>
                {customDefaultMissing && (
                  <option value={customDefaultId}>
                    {acp.label(`${customDefaultId}（已删除）`, `${customDefaultId} (deleted)`)}
                  </option>
                )}
                {customDefaultDisabled && (
                  <option value={customDefaultId}>
                    {acp.label(`${customDefaultId}（已关闭）`, `${customDefaultId} (disabled)`)}
                  </option>
                )}
                {enabledCustomAgents.map(agent => (
                  <option key={agent.id} value={agent.id}>
                    {agent.title === agent.id ? agent.id : `${agent.title} (${agent.id})`}
                  </option>
                ))}
              </select>
            </div>
            {(customDefaultMissing || customDefaultDisabled || globalDefaultMissing || globalDefaultDisabled) && (
              <div className="dwa-preference-note">
                <div className="dwa-preference-copy" style={{ color: WARN_FG, marginTop: 0 }}>
                  {customDefaultMissing
                    ? acp.label('所选默认智能体已不在名册中，请重新选择或清空。', 'Selected default agent is no longer configured; choose another or clear it.')
                    : customDefaultDisabled
                      ? acp.label('所选默认智能体已在独立清单中关闭，派发时不会自动选中它。', 'Selected default agent is disabled in the custom list and will not be picked.')
                      : globalDefaultMissing
                        ? acp.label(`全局默认智能体 ${globalDefaultId} 已不在名册中，未指定 agentId 时派发会失败。`, `Global default agent ${globalDefaultId} is no longer configured; dispatch without agentId will fail.`)
                        : acp.label(`全局默认智能体 ${globalDefaultId} 已在独立清单中关闭，未指定 agentId 时派发会失败。`, `Global default agent ${globalDefaultId} is disabled in the custom list; dispatch without agentId will fail.`)}
                </div>
              </div>
            )}

            {agents.length === 0 ? (
              <div className="dwa-preference-row">
                <div className="dwa-preference-copy">
                  {acp.label('尚未配置任何 ACP 智能体。', 'No ACP agents are configured yet.')}
                </div>
              </div>
            ) : (
              agents.map(agent => {
                const entry = customDefaults?.[agent.id]
                const enabled = isDelegateAgentEnabled(customDefaults, agent.id)
                const isOpen = expanded[agent.id] === true
                return (
                  <AssistantDispatchAgentRow
                    key={agent.id}
                    acp={acp}
                    ui={ui}
                    agent={agent}
                    entry={entry}
                    enabled={enabled}
                    isDefault={activeRoster.defaultAgentId === agent.id}
                    expanded={isOpen}
                    saving={saving}
                    onToggleExpand={() => {
                      setExpanded(prev => ({ ...prev, [agent.id]: !isOpen }))
                    }}
                    onToggleEnabled={nextEnabled => {
                      patchEntry(agent.id, { ...(entry ?? {}), enabled: nextEnabled ? undefined : false })
                    }}
                    onPatch={nextEntry => patchEntry(agent.id, nextEntry)}
                  />
                )
              })
            )}
            <div className="dwa-preference-note">
              <div className="dwa-preference-copy" style={{ marginTop: 0 }}>
                {acp.label(
                  '注：新开对话与原生长连接会话立刻生效；长驻 ACP 助理会话可通过查询工具读取最新清单。',
                  'Changes apply immediately to new turns and native sessions; long-lived ACP assistant sessions can query the latest list on demand.',
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function AssistantDispatchAgentRow(props: {
  acp: AcpStore
  ui: UiState
  agent: UiState['agents'][number]
  entry: AcpDelegateAgentDefaults | undefined
  enabled: boolean
  isDefault: boolean
  expanded: boolean
  saving: boolean
  onToggleExpand: () => void
  onToggleEnabled: (enabled: boolean) => void
  onPatch: (entry: AcpDelegateAgentDefaults | undefined) => void
}) {
  const { acp, ui, agent, entry, enabled, isDefault, expanded, saving, onToggleExpand, onToggleEnabled, onPatch } = props
  const [descDraft, setDescDraft] = useState(entry?.description ?? '')
  const [modelDraft, setModelDraft] = useState(entry?.model ?? '')
  const [effortDraft, setEffortDraft] = useState(entry?.effort ?? '')
  const [modeDraft, setModeDraft] = useState(entry?.mode ?? '')

  useEffect(() => { setDescDraft(entry?.description ?? '') }, [entry?.description])
  useEffect(() => { setModelDraft(entry?.model ?? '') }, [entry?.model])
  useEffect(() => { setEffortDraft(entry?.effort ?? '') }, [entry?.effort])
  useEffect(() => { setModeDraft(entry?.mode ?? '') }, [entry?.mode])

  const program = programKeyForAgent(ui.agents, agent.id)
  const catalog = ui.modelCatalogs?.[agent.id]?.catalog
  const probing = ui.probingModels?.[agent.id] === true
  const probeError = ui.probeErrors?.[agent.id]

  const modeChoices = axisChoices(catalog, 'mode', entry?.model)
  const modelChoices = axisChoices(catalog, 'model', entry?.model)
  const effortChoices = axisChoices(catalog, 'effort', entry?.model)

  const staleMode = isStaleValue(entry?.mode, modeChoices)
  const staleModel = isStaleValue(entry?.model, modelChoices)
  const staleEffort = isStaleValue(entry?.effort, effortChoices)

  const modelOptions: SearchableSelectOption[] = [
    {
      id: '',
      label: (() => {
        const def = resolvedAxisDefaultLabel(catalog, 'model', entry?.model, program)
        return def === undefined
          ? acp.label('跟随进程默认', 'Follow process default')
          : acp.label(`默认（${def.text}）`, `Default (${def.text})`)
      })(),
    },
    ...(entry?.model !== undefined && !(modelChoices ?? []).some(choice => choice.value === entry.model)
      ? [{
          id: entry.model,
          label: staleModel
            ? acp.label(`${entry.model}（已失效）`, `${entry.model} (stale)`)
            : entry.model,
        }]
      : []),
    ...(modelChoices ?? []).map(choice => ({
      id: choice.value,
      label: choiceLabel(choice, program),
    })),
  ]

  const commitField = (key: 'model' | 'effort' | 'mode', raw: string): void => {
    const trimmed = raw.trim()
    const current = entry?.[key]
    if (trimmed === (current ?? '')) return
    const next: AcpDelegateAgentDefaults = { ...(entry ?? {}) }
    if (trimmed === '') delete next[key]
    else next[key] = trimmed
    onPatch(next)
  }

  return (
    <div
      className="dwa-preference-row"
      style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, opacity: enabled ? 1 : 0.72 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            color: 'inherit',
            textAlign: 'left',
            flex: 1,
            minWidth: 0,
          }}
        >
          <AgentAvatar agentId={agent.id} title={agent.title} icon={agent.icon} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="dwa-preference-label">{agent.title}</span>
              {agent.title !== agent.id && (
                <span className="dwa-preference-copy" style={{ margin: 0 }}>{agent.id}</span>
              )}
              {isDefault && (
                <span style={{ fontSize: 12, color: 'var(--dsw-alias-state-business-primary, #2563eb)' }}>
                  {acp.label('默认', 'default')}
                </span>
              )}
              {entry?.identity !== undefined && (
                <span className="dwa-preference-copy" style={{ margin: 0 }}>· {entry.identity}</span>
              )}
            </div>
            <div className="dwa-preference-copy" style={{ margin: 0 }}>
              {formatSummaryDefaults(entry ?? {}, acp)}
            </div>
          </div>
          <span aria-hidden="true" style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary, inherit)' }}>
            {expanded ? '▾' : '▸'}
          </span>
        </button>
        <PillSwitch
          checked={enabled}
          disabled={saving}
          label={acp.label(`允许助理派发给 ${agent.title}`, `Allow assistant dispatch to ${agent.title}`)}
          onChange={onToggleEnabled}
        />
      </div>

      {expanded && (
        <div style={{ paddingTop: 4 }}>
          <IdentityField
            acp={acp}
            title={agent.title}
            identity={entry?.identity}
            description={descDraft}
            onIdentity={nextIdentity => {
              const next: AcpDelegateAgentDefaults = { ...(entry ?? {}) }
              if (nextIdentity === undefined) delete next.identity
              else next.identity = nextIdentity
              onPatch(next)
            }}
            onIdentityWithDescription={(nextIdentity, nextDescription) => {
              setDescDraft(nextDescription)
              onPatch({ ...(entry ?? {}), identity: nextIdentity, description: nextDescription })
            }}
          />

          <label className="dwa-field" style={{ marginTop: 12 }}>
            <span className="dwa-field-label">{acp.label('描述（写给助理看）', 'Description (shown to assistant)')}</span>
            <input
              className="dwa-input"
              aria-label={acp.label(`派发描述 · ${agent.title}`, `Dispatch description · ${agent.title}`)}
              maxLength={DELEGATE_DESCRIPTION_MAX}
              disabled={saving}
              placeholder={acp.label('该智能体擅长什么，以及适合派发哪些任务', 'What this agent is good at and when to dispatch to it')}
              value={descDraft}
              onChange={event => setDescDraft(event.target.value)}
              onBlur={() => {
                const trimmed = descDraft.trim()
                if (trimmed === (entry?.description ?? '')) return
                const next: AcpDelegateAgentDefaults = { ...(entry ?? {}) }
                if (trimmed === '') delete next.description
                else next.description = trimmed
                onPatch(next)
              }}
            />
          </label>

          <div className="dwa-field" style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span className="dwa-field-label">{acp.label('默认模型', 'Default model')}</span>
              {typeof acp.probeModels === 'function' && (
                <button
                  type="button"
                  className="dwa-btn dwa-btn-secondary"
                  disabled={probing || saving}
                  onClick={() => { void acp.probeModels(agent.id) }}
                >
                  {probing
                    ? acp.label('检测中…', 'Probing…')
                    : catalog !== undefined
                      ? acp.label('刷新目录', 'Refresh catalog')
                      : acp.label('检测模型', 'Detect models')}
                </button>
              )}
            </div>
            {(modelChoices ?? []).length > 0 ? (
              <SearchableSelect
                acp={acp}
                label={acp.label(`默认模型 · ${agent.title}`, `Default model · ${agent.title}`)}
                value={entry?.model ?? ''}
                options={modelOptions}
                disabled={saving}
                onPick={value => commitField('model', value)}
              />
            ) : (
              <input
                className="dwa-input"
                aria-label={acp.label(`默认模型 · ${agent.title}`, `Default model · ${agent.title}`)}
                disabled={saving}
                placeholder={acp.label('跟随进程默认', 'Follow process default')}
                value={modelDraft}
                onChange={event => setModelDraft(event.target.value)}
                onBlur={() => commitField('model', modelDraft)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    commitField('model', modelDraft)
                  }
                }}
              />
            )}
            {staleModel && (
              <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
                {acp.label('当前默认模型已不在目录中。', 'Selected default model is no longer in the catalog.')}
              </span>
            )}
            {probeError !== undefined && (
              <div className="dwa-error" role="alert">⚠ {probeError}</div>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginTop: 12 }}>
            <label className="dwa-field">
              <span className="dwa-field-label">{acp.label('默认思考等级', 'Default effort')}</span>
              {(effortChoices ?? []).length > 0 ? (
                <select
                  className="dwa-select"
                  aria-label={acp.label(`默认思考等级 · ${agent.title}`, `Default effort · ${agent.title}`)}
                  disabled={saving}
                  value={entry?.effort ?? ''}
                  onChange={event => commitField('effort', event.target.value)}
                >
                  <option value="">{acp.label('跟随进程默认', 'Follow process default')}</option>
                  {entry?.effort !== undefined && !(effortChoices ?? []).some(c => c.value === entry.effort) && (
                    <option value={entry.effort}>
                      {staleEffort
                        ? acp.label(`${entry.effort}（已失效）`, `${entry.effort} (stale)`)
                        : entry.effort}
                    </option>
                  )}
                  {(effortChoices ?? []).map(choice => (
                    <option key={choice.value} value={choice.value}>{choiceLabel(choice)}</option>
                  ))}
                </select>
              ) : (
                <input
                  className="dwa-input"
                  aria-label={acp.label(`默认思考等级 · ${agent.title}`, `Default effort · ${agent.title}`)}
                  disabled={saving}
                  placeholder={acp.label('跟随进程默认', 'Follow process default')}
                  value={effortDraft}
                  onChange={event => setEffortDraft(event.target.value)}
                  onBlur={() => commitField('effort', effortDraft)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      commitField('effort', effortDraft)
                    }
                  }}
                />
              )}
              {staleEffort && (
                <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
                  {acp.label('当前思考等级已不在目录中。', 'Selected effort is no longer in the catalog.')}
                </span>
              )}
            </label>

            <label className="dwa-field">
              <span className="dwa-field-label">{acp.label('默认模式', 'Default mode')}</span>
              {(modeChoices ?? []).length > 0 ? (
                <select
                  className="dwa-select"
                  aria-label={acp.label(`默认模式 · ${agent.title}`, `Default mode · ${agent.title}`)}
                  disabled={saving}
                  value={entry?.mode ?? ''}
                  onChange={event => commitField('mode', event.target.value)}
                >
                  <option value="">{acp.label('跟随进程默认', 'Follow process default')}</option>
                  {entry?.mode !== undefined && !(modeChoices ?? []).some(c => c.value === entry.mode) && (
                    <option value={entry.mode}>
                      {staleMode
                        ? acp.label(`${entry.mode}（已失效）`, `${entry.mode} (stale)`)
                        : entry.mode}
                    </option>
                  )}
                  {(modeChoices ?? []).map(choice => (
                    <option key={choice.value} value={choice.value}>{choiceLabel(choice)}</option>
                  ))}
                </select>
              ) : (
                <input
                  className="dwa-input"
                  aria-label={acp.label(`默认模式 · ${agent.title}`, `Default mode · ${agent.title}`)}
                  disabled={saving}
                  placeholder={acp.label('跟随进程默认', 'Follow process default')}
                  value={modeDraft}
                  onChange={event => setModeDraft(event.target.value)}
                  onBlur={() => commitField('mode', modeDraft)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      commitField('mode', modeDraft)
                    }
                  }}
                />
              )}
              {staleMode && (
                <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
                  {acp.label('当前默认模式已不在目录中。', 'Selected mode is no longer in the catalog.')}
                </span>
              )}
            </label>
          </div>
        </div>
      )}
    </div>
  )
}
