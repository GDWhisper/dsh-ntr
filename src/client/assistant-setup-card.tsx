/**
 * First-run setup guidance rendered in the assistant conversation surface when
 * the assistant has no usable channel yet. Replaces the welcome hero so a
 * brand-new user gets concrete next actions instead of an error after sending.
 */
import { useEffect, useState } from 'react'
import { openAcpSettingsDialog } from './acp-ui.tsx'
import { ensureAssistantSetupStyle } from './assistant-setup-style.ts'
import type { AcpStore, UiState } from './store.ts'
import {
  resolveAssistantChannel,
  type AssistantModelRef,
  type AssistantSnapshot,
} from '../protocol/assistant.ts'

export interface AssistantSetupCardProps {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  compact?: boolean
}

export function AssistantSetupCard({ acp, ui, snapshot, compact = false }: AssistantSetupCardProps) {
  ensureAssistantSetupStyle()
  const channel = resolveAssistantChannel(snapshot?.settings)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const models = ui.advisorModels ?? []
  const modelsLoaded = ui.advisorModels !== undefined

  useEffect(() => {
    if (channel === 'native' && ui.advisorModels === undefined) {
      void acp.advisor?.refreshModels?.()
    }
  }, [acp, channel, ui.advisorModels])

  const save = async (patch: Parameters<AcpStore['assistant']['updateSettings']>[0]): Promise<boolean> => {
    setSaving(true)
    setError(undefined)
    const ok = await acp.assistant.updateSettings(patch)
    if (!ok) setError(acp.label('保存失败，请重试', 'Failed to save; try again'))
    setSaving(false)
    return ok
  }

  const pickNative = (model: AssistantModelRef): void => { void save({ nativeModel: model }) }

  if (channel === 'acp') {
    return (
      <section
        className={`ntr-asst-hero ntr-asst-setup${compact ? ' is-compact' : ''}`}
        aria-label={acp.label('配置 NTR 助理', 'Set up the NTR Assistant')}
      >
        <h2 className="ntr-asst-hero-title">{acp.label('先添加一个 ACP 智能体', 'Add an ACP agent first')}</h2>
        <p className="ntr-asst-hero-sub">
          {acp.label(
            'ACP 通道需要先在「智能体」页添加并连接一个支持助理工具的 ACP 智能体（豆包不支持）；也可以改用 DSH 原生模型通道，体验更完整。',
            'The ACP channel needs an ACP agent added on the Agents page (Doubao is not supported); you can also switch to the DSH native model channel for the more complete experience.',
          )}
        </p>
        <div className="ntr-asst-setup-actions">
          <button type="button" className="ntr-asst-btn" onClick={() => { openAcpSettingsDialog('agents') }}>
            {acp.label('添加 ACP 智能体', 'Add ACP agent')}
          </button>
          <button type="button" className="ntr-asst-btn" disabled={saving} onClick={() => { void save({ channel: 'native' }) }}>
            {acp.label('改用 DSH 原生模型', 'Use DSH native model')}
          </button>
        </div>
        {error !== undefined && <p className="ntr-asst-setup-error" role="alert">{error}</p>}
      </section>
    )
  }

  return (
    <section
      className={`ntr-asst-hero ntr-asst-setup${compact ? ' is-compact' : ''}`}
      aria-label={acp.label('配置 NTR 助理', 'Set up the NTR Assistant')}
    >
      <h2 className="ntr-asst-hero-title">{acp.label('先为助理选一个模型', 'Pick a model for the assistant')}</h2>
      <p className="ntr-asst-hero-sub">
        {acp.label(
          '助理默认用宿主原生模型驱动，内置会话检索、长期记忆与任务派发；选一个模型即可开始。',
          'The assistant runs on a host native model with built-in session lookup, long-term memory, and task dispatch; pick a model to start.',
        )}
      </p>
      {!modelsLoaded ? (
        <p className="ntr-asst-setup-hint" role="status">
          {acp.label('正在读取宿主可用的原生模型…', 'Loading available host models…')}
        </p>
      ) : models.length === 0 ? (
        <p className="ntr-asst-setup-hint" role="status">
          {acp.label(
            '宿主还没有可用的原生模型。请先在 DSH 中配置模型，或改用 ACP 智能体通道。',
            'No host native model is available yet. Configure a model in DSH first, or switch to the ACP agent channel.',
          )}
        </p>
      ) : (
        <div className="ntr-asst-setup-models" role="group" aria-label={acp.label('选择助理模型', 'Pick assistant model')}>
          {models.map(model => (
            <button
              key={`${model.provider}/${model.model}`}
              type="button"
              className="ntr-asst-starter-chip"
              disabled={saving}
              onClick={() => { pickNative({ provider: model.provider, model: model.model }) }}
            >
              {model.name}
            </button>
          ))}
        </div>
      )}
      <div className="ntr-asst-setup-actions">
        <button type="button" className="ntr-asst-btn" onClick={() => { openAcpSettingsDialog('assistant') }}>
          {acp.label('打开助理设置', 'Open assistant settings')}
        </button>
        <button type="button" className="ntr-asst-btn is-quiet" onClick={() => { openAcpSettingsDialog('agents') }}>
          {acp.label('添加 ACP 智能体', 'Add ACP agent')}
        </button>
      </div>
      {error !== undefined && <p className="ntr-asst-setup-error" role="alert">{error}</p>}
    </section>
  )
}
