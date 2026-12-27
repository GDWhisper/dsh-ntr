/**
 * Native DSH model selector fields shared by the assistant brain settings and
 * native task-dispatch defaults inside `AssistantSettingsTab`.
 *
 * Reuses the advisor catalog (`ui.advisorModels`, `ui.advisorModelInfo`,
 * `ui.advisorPresets`) and `SearchableSelect` without duplicating model discovery.
 */
import { useEffect, useState } from 'react'
import type { AcpAdvisorModelOption } from '../protocol.ts'
import { advisorModelKey, advisorModelStale } from '../protocol.ts'
import {
  ASSISTANT_MAX_FALLBACKS,
  type AssistantModelRef,
  type AssistantSettings,
  type AssistantSettingsPatch,
} from '../protocol/assistant.ts'
import { SearchableSelect } from './panel/searchable-select.tsx'
import type { AcpStore, UiState } from './store.ts'

function encodeRef(ref: AssistantModelRef): string {
  return JSON.stringify([ref.provider, ref.model])
}

function optionGroup(option: AcpAdvisorModelOption): string {
  return option.providerName ?? option.provider
}

function optionLabel(option: AcpAdvisorModelOption): string {
  return `${option.name} (${option.provider}/${option.model})`
}

export function AssistantNativeModelFields(props: {
  acp: AcpStore
  ui: UiState
  model: AssistantModelRef | undefined
  effort: string | undefined
  saving: boolean
  modelLabel: string
  modelCopy: string
  effortLabel: string
  effortCopy: string
  emptyLabel: string
  onPickModel: (next: AssistantModelRef | null) => void
  onPickEffort: (next: string | null) => void
}) {
  const { acp, ui, model, effort, saving, modelLabel, modelCopy, effortLabel, effortCopy, emptyLabel, onPickModel, onPickEffort } = props
  useEffect(() => {
    if (model !== undefined) void acp.advisor?.ensureModelInfo?.(model.provider, model.model)
  }, [acp, model?.provider, model?.model])

  const models = ui.advisorModels ?? []
  const primaryOptions = [...models]
  if (model !== undefined && !primaryOptions.some(opt => opt.provider === model.provider && opt.model === model.model)) {
    primaryOptions.unshift({ provider: model.provider, model: model.model, name: `${model.provider}/${model.model}` })
  }
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const modelStale = model !== undefined && advisorModelStale(model, ui.advisorModels, ui.advisorModelsComplete)
  const selectOptions = [
    { id: '', label: emptyLabel },
    ...primaryOptions.map(option => {
      const stale = advisorModelStale(option, ui.advisorModels, ui.advisorModelsComplete)
      return {
        id: encodeRef(option),
        label: stale ? `${option.name}${staleSuffix}` : option.name,
        group: optionGroup(option),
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
  const modelInfo = model === undefined ? undefined : ui.advisorModelInfo?.[advisorModelKey(model)]
  const efforts = modelInfo?.efforts ?? []
  const effortValue = effort ?? ''
  const effortChoices = effortValue !== '' && !efforts.includes(effortValue) ? [...efforts, effortValue] : [...efforts]

  return (
    <>
      <div className="dwa-preference-row">
        <div>
          <div className="dwa-preference-label">{modelLabel}</div>
          <div className="dwa-preference-copy">{modelCopy}</div>
          {modelStale && (
            <div className="dwa-error" role="status">
              {acp.label(
                '所选模型已失效：宿主已不再提供该模型，请重新选择。',
                'The selected model is stale: the host no longer offers it. Pick another one.',
              )}
            </div>
          )}
        </div>
        <SearchableSelect
          acp={acp}
          label={modelLabel}
          value={model === undefined ? '' : encodeRef(model)}
          options={selectOptions}
          onPick={raw => {
            if (raw === '') {
              onPickModel(null)
              return
            }
            const picked = primaryOptions.find(option => encodeRef(option) === raw)
            if (picked !== undefined) onPickModel({ provider: picked.provider, model: picked.model })
          }}
        />
      </div>

      <div className="dwa-preference-row">
        <div>
          <div className="dwa-preference-label">{effortLabel}</div>
          <div className="dwa-preference-copy">{effortCopy}</div>
        </div>
        <select
          className="ntr-asst-select"
          aria-label={effortLabel}
          disabled={saving || model === undefined}
          value={effortValue}
          onChange={event => {
            const raw = event.target.value
            onPickEffort(raw === '' ? null : raw)
          }}
        >
          <option value="">{acp.label('跟随模型默认', 'Follow model default')}</option>
          {effortChoices.map(id => (
            <option key={id} value={id}>{id}</option>
          ))}
        </select>
      </div>
    </>
  )
}

export function AssistantNativeFallbackFields(props: {
  acp: AcpStore
  ui: UiState
  settings: AssistantSettings
  saving: boolean
  patch: (next: AssistantSettingsPatch) => Promise<boolean>
}) {
  const { acp, ui, settings, saving, patch } = props
  const [fallbackPick, setFallbackPick] = useState('')
  const models = ui.advisorModels ?? []
  const fallbacks = settings.nativeFallbacks ?? []
  const usedKeys = new Set<string>([
    ...(settings.nativeModel === undefined ? [] : [advisorModelKey(settings.nativeModel)]),
    ...fallbacks.map(ref => advisorModelKey(ref)),
  ])
  const addOptions = models.filter(option => !usedKeys.has(advisorModelKey(option)))
  useEffect(() => {
    if (fallbackPick !== '' && !addOptions.some(option => encodeRef(option) === fallbackPick)) {
      setFallbackPick('')
    }
  }, [addOptions, fallbackPick])
  const fallbackSelectOptions = [
    { id: '', label: acp.label('选择要添加的模型', 'Pick a model to add') },
    ...addOptions.map(option => ({ id: encodeRef(option), label: option.name, group: optionGroup(option) })),
  ]
  const labelOf = (ref: AssistantModelRef): string => {
    const found = models.find(option => option.provider === ref.provider && option.model === ref.model)
    return found === undefined ? `${ref.provider}/${ref.model}` : optionLabel(found)
  }
  const staleSuffix = acp.label('（已失效）', ' (stale)')

  return (
    <div className="dwa-preference-row is-stack">
      <div>
        <div className="dwa-preference-label">{acp.label('兜底原生模型', 'Fallback native models')}</div>
        <div className="dwa-preference-copy">
          {acp.label(
            '主模型不可用或尚未产出内容即出错时按顺序尝试。',
            'Tried in order when the primary model is unavailable or fails before producing output.',
          )}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        {fallbacks.length === 0 && (
          <span className="dwa-hint">{acp.label('未设置兜底模型。', 'No fallback models.')}</span>
        )}
        {fallbacks.map((ref, index) => {
          const stale = advisorModelStale(ref, ui.advisorModels, ui.advisorModelsComplete)
          return (
            <div key={encodeRef(ref)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                {labelOf(ref)}
                {stale && <span className="dwa-error">{staleSuffix}</span>}
              </span>
              <button
                type="button"
                className="dwa-btn dwa-btn-quiet"
                disabled={saving || index === 0}
                aria-label={acp.label('上移', 'Move up')}
                onClick={() => {
                  const next = fallbacks.map(item => ({ ...item }))
                  const [moved] = next.splice(index, 1)
                  next.splice(index - 1, 0, moved)
                  void patch({ nativeFallbacks: next })
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="dwa-btn dwa-btn-quiet"
                disabled={saving || index === fallbacks.length - 1}
                aria-label={acp.label('下移', 'Move down')}
                onClick={() => {
                  const next = fallbacks.map(item => ({ ...item }))
                  const [moved] = next.splice(index, 1)
                  next.splice(index + 1, 0, moved)
                  void patch({ nativeFallbacks: next })
                }}
              >
                ↓
              </button>
              <button
                type="button"
                className="dwa-btn dwa-btn-quiet"
                disabled={saving}
                aria-label={acp.label('移除', 'Remove')}
                onClick={() => {
                  void patch({ nativeFallbacks: fallbacks.filter((_, i) => i !== index).map(item => ({ ...item })) })
                }}
              >
                ✕
              </button>
            </div>
          )
        })}
        {fallbacks.length < ASSISTANT_MAX_FALLBACKS && addOptions.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <SearchableSelect
              acp={acp}
              label={acp.label('添加兜底模型', 'Add fallback model')}
              value={fallbackPick}
              options={fallbackSelectOptions}
              onPick={id => setFallbackPick(id)}
            />
            <button
              type="button"
              className="dwa-btn"
              disabled={saving || fallbackPick === ''}
              onClick={() => {
                const picked = addOptions.find(option => encodeRef(option) === fallbackPick)
                if (picked === undefined) return
                void patch({
                  nativeFallbacks: [...fallbacks.map(item => ({ ...item })), { provider: picked.provider, model: picked.model }],
                }).then(ok => { if (ok) setFallbackPick('') })
              }}
            >
              {acp.label('添加', 'Add')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
