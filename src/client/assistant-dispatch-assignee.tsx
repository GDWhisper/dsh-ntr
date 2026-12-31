/**
 * Equal-citizen ACP / DSH-native assignee slot editors extracted from
 * `assistant-dispatch-settings.tsx` so both files stay well below the size cap.
 */
import { useEffect, useState } from 'react'
import { advisorModelKey, advisorModelStale } from '../protocol.ts'
import type {
  AssistantDispatchAcpAssignee,
  AssistantDispatchAssignee,
  AssistantDispatchNativeAssignee,
} from '../protocol/assistant-dispatch.ts'
import { programKeyForAgent } from './agent-label-text.ts'
import { encodeModelRef, modelOptionGroup } from './model-ref-helpers.ts'
import { resolvePresetDisplay } from './panel/advisor-presets-row.tsx'
import { SearchableSelect, type SearchableSelectOption } from './panel/searchable-select.tsx'
import {
  axisChoices,
  choiceLabel,
  isStaleValue,
  resolvedAxisDefaultLabel,
} from './panel/subagent-defaults.tsx'
import type { AcpStore, UiState } from './store.ts'

const WARN_FG = 'var(--dsw-alias-state-warn-primary, #b45309)'
const SUBTLE_BORDER = 'var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22))'
const SLOT_BG = 'var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.05))'

export function defaultAcpAssignee(ui: UiState): AssistantDispatchAcpAssignee | undefined {
  const first = ui.agents[0]
  if (first === undefined) return undefined
  return { channel: 'acp', agentId: first.id }
}

export function AssigneeSlotEditor(props: {
  acp: AcpStore
  ui: UiState
  roleId: string
  slot: 'primary' | 'backup'
  title: string
  value: AssistantDispatchAssignee | undefined
  saving: boolean
  allowEmpty?: boolean
  onChange: (next: AssistantDispatchAssignee | undefined) => void
}) {
  const { acp, ui, roleId, title, value, saving, allowEmpty = false, onChange } = props
  const mode: 'none' | 'acp' | 'native' = value === undefined ? 'none' : value.channel
  const slotPrefix = `${title} · ${roleId}`
  const canPickAcp = ui.agents.length > 0 || value?.channel === 'acp'

  const switchMode = (nextMode: 'none' | 'acp' | 'native'): void => {
    if (nextMode === mode) return
    if (nextMode === 'none') {
      onChange(undefined)
      return
    }
    if (nextMode === 'acp') {
      const nextAcp = defaultAcpAssignee(ui)
      if (nextAcp !== undefined) onChange(nextAcp)
      return
    }
    onChange({ channel: 'native', agentPreset: 'standard' })
  }

  return (
    <div
      style={{
        border: `1px solid ${SUBTLE_BORDER}`,
        borderRadius: 8,
        padding: 12,
        background: SLOT_BG,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <span className="dwa-field-label" style={{ margin: 0 }}>{title}</span>
        <div className="dwa-seg" role="group" aria-label={acp.label(`${slotPrefix} 通道`, `${slotPrefix} channel`)}>
          {allowEmpty && (
            <button
              type="button"
              className={mode === 'none' ? 'is-on' : ''}
              aria-pressed={mode === 'none'}
              disabled={saving}
              onClick={() => switchMode('none')}
            >
              {acp.label('无', 'None')}
            </button>
          )}
          <button
            type="button"
            className={mode === 'acp' ? 'is-on' : ''}
            aria-pressed={mode === 'acp'}
            disabled={saving || !canPickAcp}
            onClick={() => switchMode('acp')}
          >
            {acp.label('ACP', 'ACP')}
          </button>
          <button
            type="button"
            className={mode === 'native' ? 'is-on' : ''}
            aria-pressed={mode === 'native'}
            disabled={saving}
            onClick={() => switchMode('native')}
          >
            {acp.label('DSH 原生', 'DSH native')}
          </button>
        </div>
      </div>

      {value?.channel === 'acp' && (
        <AcpAssigneeFields
          acp={acp}
          ui={ui}
          labelPrefix={slotPrefix}
          value={value}
          saving={saving}
          onChange={onChange}
        />
      )}

      {value?.channel === 'native' && (
        <NativeAssigneeFields
          acp={acp}
          ui={ui}
          labelPrefix={slotPrefix}
          value={value}
          saving={saving}
          onChange={onChange}
        />
      )}
    </div>
  )
}

function AcpAssigneeFields(props: {
  acp: AcpStore
  ui: UiState
  labelPrefix: string
  value: AssistantDispatchAcpAssignee
  saving: boolean
  onChange: (next: AssistantDispatchAcpAssignee) => void
}) {
  const { acp, ui, labelPrefix, value, saving, onChange } = props
  const [modelDraft, setModelDraft] = useState(value.model ?? '')
  const [modeDraft, setModeDraft] = useState(value.mode ?? '')
  const [editingModel, setEditingModel] = useState(false)

  useEffect(() => { setModelDraft(value.model ?? '') }, [value.model])
  useEffect(() => { setModeDraft(value.mode ?? '') }, [value.mode])

  const agentExists = ui.agents.some(agent => agent.id === value.agentId)
  const program = programKeyForAgent(ui.agents, value.agentId)
  const catalog = ui.modelCatalogs?.[value.agentId]?.catalog
  const probing = ui.probingModels?.[value.agentId] === true
  const probeError = ui.probeErrors?.[value.agentId]

  const modeChoices = axisChoices(catalog, 'mode', value.model)
  const modelChoices = axisChoices(catalog, 'model', value.model)
  const effortChoices = axisChoices(catalog, 'effort', value.model)

  const staleModel = isStaleValue(value.model, modelChoices)
  const staleEffort = isStaleValue(value.effort, effortChoices)
  const staleMode = isStaleValue(value.mode, modeChoices)
  const probeAvailable = agentExists && typeof acp.probeModels === 'function'
  // The effort levels belong to the effective model (the picked one, or the
  // catalog's current model when the slot follows the process default). A
  // stale kept model cannot be probed: the agent would reject `unknown_model`.
  const effortTarget = value.model !== undefined
    ? (staleModel ? undefined : value.model)
    : catalog?.model?.currentValue ?? undefined
  const effortFetchable = probeAvailable && catalog !== undefined && effortChoices === undefined && effortTarget !== undefined

  let effortHint: string | undefined
  if (probeAvailable && effortChoices === undefined) {
    if (probing) {
      effortHint = catalog === undefined
        ? acp.label('正在获取模型目录…', 'Fetching model catalog…')
        : acp.label('正在获取思考等级…', 'Fetching thought levels…')
    } else if (catalog === undefined) {
      effortHint = acp.label('尚未读取模型目录，先点上方「检测模型」获取可选等级。', 'No catalog yet — click "Detect models" above to load thought levels.')
    } else if (staleModel) {
      effortHint = acp.label('所选模型已失效，请先重新选择模型。', 'The selected model is unavailable; pick another one first.')
    } else if (effortTarget !== undefined) {
      effortHint = acp.label('尚未获取该模型的思考等级。', 'Thought levels for this model have not been fetched yet.')
    } else {
      effortHint = acp.label('尚未获取可选思考等级，点上方「刷新目录」获取。', 'No thought levels loaded — click "Refresh catalog" above.')
    }
  } else if (effortChoices !== undefined && effortChoices.length === 0 && !staleEffort) {
    effortHint = acp.label('该模型未提供可选思考等级。', 'This model offers no thought levels.')
  }

  const modelOptions: SearchableSelectOption[] = [
    {
      id: '',
      label: (() => {
        const def = resolvedAxisDefaultLabel(catalog, 'model', value.model, program)
        return def === undefined
          ? acp.label('跟随进程默认', 'Follow process default')
          : acp.label(`默认（${def.text}）`, `Default (${def.text})`)
      })(),
    },
    ...(value.model !== undefined && !(modelChoices ?? []).some(choice => choice.value === value.model)
      ? [{
          id: value.model,
          label: staleModel
            ? acp.label(`${value.model}（已失效）`, `${value.model} (stale)`)
            : value.model,
        }]
      : []),
    ...(modelChoices ?? []).map(choice => ({
      id: choice.value,
      label: choiceLabel(choice, program),
    })),
  ]

  const commitAxis = (key: 'model' | 'effort' | 'mode', raw: string): void => {
    const trimmed = raw.trim()
    if (trimmed === (value[key] ?? '')) return
    const next: AssistantDispatchAcpAssignee = { ...value }
    if (trimmed === '') delete next[key]
    else next[key] = trimmed
    // Changing the model invalidates any previously picked reasoning effort.
    if (key === 'model') delete next.effort
    onChange(next)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label className="dwa-field">
        <span className="dwa-field-label">{acp.label('ACP 智能体', 'ACP agent')}</span>
        <select
          className="dwa-select"
          aria-label={acp.label(`${labelPrefix} 智能体`, `${labelPrefix} agent`)}
          disabled={saving}
          value={value.agentId}
          onChange={event => {
            const nextId = event.target.value
            if (nextId === value.agentId) return
            onChange({ channel: 'acp', agentId: nextId })
          }}
        >
          {!agentExists && (
            <option value={value.agentId}>
              {acp.label(`${value.agentId}（已删除）`, `${value.agentId} (deleted)`)}
            </option>
          )}
          {ui.agents.map(agent => (
            <option key={agent.id} value={agent.id}>
              {agent.title === agent.id ? agent.id : `${agent.title} (${agent.id})`}
            </option>
          ))}
        </select>
        {!agentExists && (
          <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
            {acp.label('智能体已删除', 'Agent deleted')}
          </span>
        )}
      </label>

      <div className="dwa-field">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="dwa-field-label">{acp.label('模型', 'Model')}</span>
          {agentExists && typeof acp.probeModels === 'function' && (
            <button
              type="button"
              className="dwa-btn dwa-btn-secondary"
              disabled={probing || saving}
              onClick={() => { void acp.probeModels(value.agentId) }}
            >
              {probing
                ? acp.label('检测中…', 'Probing…')
                : catalog !== undefined
                  ? acp.label('刷新目录', 'Refresh catalog')
                  : acp.label('检测模型', 'Detect models')}
            </button>
          )}
        </div>
        {(modelChoices ?? []).length > 0 && !editingModel ? (
          <SearchableSelect
            acp={acp}
            label={acp.label(`${labelPrefix} 模型`, `${labelPrefix} model`)}
            value={value.model ?? ''}
            options={modelOptions}
            disabled={saving}
            onPick={next => commitAxis('model', next)}
          />
        ) : (
          <input
            className="dwa-input"
            aria-label={acp.label(`${labelPrefix} 模型`, `${labelPrefix} model`)}
            disabled={saving}
            placeholder={acp.label('跟随进程默认', 'Follow process default')}
            value={modelDraft}
            onFocus={() => setEditingModel(true)}
            onChange={event => setModelDraft(event.target.value)}
            onBlur={() => {
              setEditingModel(false)
              commitAxis('model', modelDraft)
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                setEditingModel(false)
                commitAxis('model', modelDraft)
              }
            }}
          />
        )}
        {staleModel && (
          <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
            {acp.label('模型已失效', 'Model unavailable')}
          </span>
        )}
        {probeError !== undefined && (
          <div className="dwa-error" role="alert">⚠ {probeError}</div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
        <div className="dwa-field">
          <div className="dwa-field-head">
            <span className="dwa-field-label">{acp.label('思考等级', 'Effort')}</span>
            {effortFetchable && effortTarget !== undefined && (
              <span className="dwa-field-tools">
                <button
                  type="button"
                  className="dwa-btn dwa-btn-secondary"
                  disabled={probing || saving}
                  onClick={() => { void acp.probeModels(value.agentId, effortTarget) }}
                >
                  {probing ? acp.label('获取中…', 'Fetching…') : acp.label('获取等级', 'Get levels')}
                </button>
              </span>
            )}
          </div>
          <select
            className="dwa-select"
            aria-label={acp.label(`${labelPrefix} 思考等级`, `${labelPrefix} effort`)}
            disabled={saving}
            value={value.effort ?? ''}
            onChange={event => commitAxis('effort', event.target.value)}
          >
            <option value="">{acp.label('跟随进程默认', 'Follow process default')}</option>
            {value.effort !== undefined && !(effortChoices ?? []).some(choice => choice.value === value.effort) && (
              <option value={value.effort}>
                {staleEffort
                  ? acp.label(`${value.effort}（已失效）`, `${value.effort} (stale)`)
                  : value.effort}
              </option>
            )}
            {(effortChoices ?? []).map(choice => (
              <option key={choice.value} value={choice.value}>{choiceLabel(choice)}</option>
            ))}
          </select>
          {effortHint !== undefined && <span className="dwa-hint">{effortHint}</span>}
          {staleEffort && (
            <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
              {acp.label('等级已失效', 'Effort unavailable')}
            </span>
          )}
        </div>

        <label className="dwa-field">
          <span className="dwa-field-label">{acp.label('模式', 'Mode')}</span>
          {(modeChoices ?? []).length > 0 ? (
            <select
              className="dwa-select"
              aria-label={acp.label(`${labelPrefix} 模式`, `${labelPrefix} mode`)}
              disabled={saving}
              value={value.mode ?? ''}
              onChange={event => commitAxis('mode', event.target.value)}
            >
              <option value="">{acp.label('跟随进程默认', 'Follow process default')}</option>
              {value.mode !== undefined && !(modeChoices ?? []).some(choice => choice.value === value.mode) && (
                <option value={value.mode}>
                  {staleMode
                    ? acp.label(`${value.mode}（已失效）`, `${value.mode} (stale)`)
                    : value.mode}
                </option>
              )}
              {(modeChoices ?? []).map(choice => (
                <option key={choice.value} value={choice.value}>{choiceLabel(choice)}</option>
              ))}
            </select>
          ) : (
            <input
              className="dwa-input"
              aria-label={acp.label(`${labelPrefix} 模式`, `${labelPrefix} mode`)}
              disabled={saving}
              placeholder={acp.label('跟随进程默认', 'Follow process default')}
              value={modeDraft}
              onChange={event => setModeDraft(event.target.value)}
              onBlur={() => commitAxis('mode', modeDraft)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  commitAxis('mode', modeDraft)
                }
              }}
            />
          )}
          {staleMode && (
            <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
              {acp.label('模式已失效', 'Mode unavailable')}
            </span>
          )}
        </label>
      </div>
    </div>
  )
}

function NativeAssigneeFields(props: {
  acp: AcpStore
  ui: UiState
  labelPrefix: string
  value: AssistantDispatchNativeAssignee
  saving: boolean
  onChange: (next: AssistantDispatchNativeAssignee) => void
}) {
  const { acp, ui, labelPrefix, value, saving, onChange } = props
  useEffect(() => {
    if (value.model !== undefined) {
      void acp.advisor?.ensureModelInfo?.(value.model.provider, value.model.model)
    }
  }, [acp, value.model?.provider, value.model?.model])

  const nativePresets = (ui.advisorPresets ?? []).filter(preset => preset.id !== 'acp')
  const presetValue = value.agentPreset ?? ''
  const models = ui.advisorModels ?? []
  const modelOptionsList = [...models]
  if (value.model !== undefined && !modelOptionsList.some(opt => opt.provider === value.model!.provider && opt.model === value.model!.model)) {
    modelOptionsList.unshift({
      provider: value.model.provider,
      model: value.model.model,
      name: `${value.model.provider}/${value.model.model}`,
    })
  }
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const modelStale = value.model !== undefined && advisorModelStale(value.model, ui.advisorModels, ui.advisorModelsComplete)
  const selectOptions: SearchableSelectOption[] = [
    { id: '', label: acp.label('跟随宿主默认', 'Host default') },
    ...modelOptionsList.map(option => {
      const stale = advisorModelStale(option, ui.advisorModels, ui.advisorModelsComplete)
      return {
        id: encodeModelRef(option),
        label: stale ? `${option.name}${staleSuffix}` : option.name,
        group: modelOptionGroup(option),
        ...(stale
          ? {
              detail: acp.label(
                '宿主已不再提供该模型，请重新选择。',
                'The host no longer offers this model; pick another one.',
              ),
            }
          : {}),
      }
    }),
  ]
  const modelInfo = value.model === undefined ? undefined : ui.advisorModelInfo?.[advisorModelKey(value.model)]
  const efforts = modelInfo?.efforts ?? []
  const effortValue = value.effort ?? ''
  const effortChoices = effortValue !== '' && !efforts.includes(effortValue) ? [...efforts, effortValue] : [...efforts]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label className="dwa-field">
        <span className="dwa-field-label">{acp.label('预设', 'Preset')}</span>
        <select
          className="dwa-select"
          aria-label={acp.label(`${labelPrefix} 预设`, `${labelPrefix} preset`)}
          disabled={saving}
          value={presetValue}
          onChange={event => {
            const raw = event.target.value
            const next: AssistantDispatchNativeAssignee = { ...value }
            if (raw === '') delete next.agentPreset
            else next.agentPreset = raw
            onChange(next)
          }}
        >
          <option value="">{acp.label('默认 (standard)', 'Default (standard)')}</option>
          {presetValue !== '' && !nativePresets.some(preset => preset.id === presetValue) && (
            <option value={presetValue}>{presetValue}</option>
          )}
          {nativePresets.map(preset => {
            const display = resolvePresetDisplay(preset, acp.label)
            return (
              <option key={preset.id} value={preset.id} title={display.description}>{display.name}</option>
            )
          })}
        </select>
      </label>

      <div className="dwa-field">
        <span className="dwa-field-label">{acp.label('原生模型', 'Native model')}</span>
        <SearchableSelect
          acp={acp}
          label={acp.label(`${labelPrefix} 原生模型`, `${labelPrefix} native model`)}
          value={value.model === undefined ? '' : encodeModelRef(value.model)}
          options={selectOptions}
          disabled={saving}
          onPick={raw => {
            const next: AssistantDispatchNativeAssignee = { ...value }
            if (raw === '') {
              delete next.model
              delete next.effort
              onChange(next)
              return
            }
            const picked = modelOptionsList.find(option => encodeModelRef(option) === raw)
            if (picked !== undefined) {
              const changed = value.model === undefined
                || value.model.provider !== picked.provider
                || value.model.model !== picked.model
              next.model = { provider: picked.provider, model: picked.model }
              if (changed) delete next.effort
              onChange(next)
            }
          }}
        />
        {modelStale && (
          <span className="dwa-preference-copy" style={{ color: WARN_FG }}>
            {acp.label('模型已失效', 'Model unavailable')}
          </span>
        )}
      </div>

      <label className="dwa-field">
        <span className="dwa-field-label">{acp.label('推理等级', 'Reasoning effort')}</span>
        <select
          className="dwa-select"
          aria-label={acp.label(`${labelPrefix} 推理等级`, `${labelPrefix} reasoning effort`)}
          disabled={saving || value.model === undefined}
          value={effortValue}
          onChange={event => {
            const raw = event.target.value
            const next: AssistantDispatchNativeAssignee = { ...value }
            if (raw === '') delete next.effort
            else next.effort = raw
            onChange(next)
          }}
        >
          <option value="">{acp.label('跟随模型默认', 'Follow model default')}</option>
          {effortChoices.map(id => (
            <option key={id} value={id}>{id}</option>
          ))}
        </select>
      </label>
    </div>
  )
}
