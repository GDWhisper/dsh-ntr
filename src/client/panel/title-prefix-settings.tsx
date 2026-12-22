/**
 * Settings-panel control for session title prefixes (`对话外观 → 标题标识`).
 * Supports Off, `[NTR]`, and per-agent short-name prefixes with inline
 * customization and one-click preset restoration.
 */
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  SESSION_TITLE_SHORT_NAME_MAX,
  hasPresetTitleShortName,
  normalizeTitleShortName,
  presetTitleShortName,
} from '../../protocol.ts'
import type { SessionTitlePrefixMode } from '../../protocol.ts'
import type { AcpStore, UiState } from '../store.ts'

export interface TitlePrefixAgentItem {
  id: string
  name: string
}

export function TitlePrefixSettings(props: {
  acp: AcpStore
  ui: UiState
  agents: readonly TitlePrefixAgentItem[]
}): ReactNode {
  const { acp, ui, agents } = props
  const mode = ui.titlePrefixMode
  const overrides = ui.titleShortNames
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const skipBlurRef = useRef<Set<string>>(new Set())

  const clearDraft = (agentId: string): void => {
    setDrafts(prev => {
      if (!Object.hasOwn(prev, agentId)) return prev
      const next = { ...prev }
      delete next[agentId]
      return next
    })
  }

  const commitAgent = (agent: TitlePrefixAgentItem, raw: string): void => {
    const clean = normalizeTitleShortName(raw)
    if (Array.from(clean).length > SESSION_TITLE_SHORT_NAME_MAX) {
      // Keep the draft visible so the inline warning stays next to the input.
      setDrafts(prev => ({ ...prev, [agent.id]: raw }))
      return
    }
    const fallback = presetTitleShortName(agent.id, agent.name)
    const currentOverride = Object.hasOwn(overrides, agent.id) ? overrides[agent.id] : undefined
    clearDraft(agent.id)
    if (clean === '' || clean === fallback) {
      if (currentOverride !== undefined) void acp.setTitleShortNames({ [agent.id]: null })
      return
    }
    if (clean === currentOverride) return
    void acp.setTitleShortNames({ [agent.id]: clean })
  }

  const restoreAgent = (agentId: string): void => {
    clearDraft(agentId)
    void acp.setTitleShortNames({ [agentId]: null })
  }

  const customIds = Object.keys(overrides)
  const visibleCustomCount = agents.filter(agent => Object.hasOwn(overrides, agent.id)).length
  const showRestoreAll = visibleCustomCount > 0 || customIds.length > 0
  const hasAnyPresetCustom = agents.some(agent => hasPresetTitleShortName(agent.id) && Object.hasOwn(overrides, agent.id))
  const restoreAllLabel = hasAnyPresetCustom
    ? acp.label('全部恢复预设', 'Restore all presets')
    : acp.label('全部恢复默认', 'Reset all')

  const restoreAll = (): void => {
    setDrafts({})
    const patch: Record<string, null> = {}
    for (const id of customIds) patch[id] = null
    void acp.setTitleShortNames(patch)
  }

  const options: readonly { key: SessionTitlePrefixMode; label: string }[] = [
    { key: 'off', label: acp.label('关闭', 'Off') },
    { key: 'agent', label: acp.label('智能体名', 'Agent') },
    { key: 'ntr', label: '[NTR]' },
  ]

  const description = mode === 'off'
    ? acp.label('生成的会话标题不带前缀。', 'Generated session titles carry no prefix.')
    : mode === 'agent'
      ? acp.label('生成的会话标题带 [简写] 前缀，如 [CB]。', 'Generated session titles gain the [short name] prefix, e.g. [CB].')
      : acp.label('生成的会话标题带 [NTR] 前缀。', 'Generated session titles gain the [NTR] prefix.')

  return (
    <div>
      <div className="dwa-group-label">{acp.label('标题标识', 'Title badge')}</div>
      <div className="dwa-preferences">
        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('前缀模式', 'Prefix mode')}</div>
            <div className="dwa-preference-copy">{description}</div>
          </div>
          <div
            className="dwa-seg"
            role="group"
            aria-label={acp.label('标题标识', 'Title badge')}
          >
            {options.map(opt => (
              <button
                key={opt.key}
                type="button"
                aria-pressed={mode === opt.key}
                className={mode === opt.key ? 'is-on' : ''}
                onClick={() => { void acp.setTitlePrefixMode(opt.key) }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {mode === 'agent' && (
          <div className="dwa-title-short-panel" role="group" aria-label={acp.label('智能体标题简写', 'Agent title short names')}>
          <div className="dwa-title-short-head">
            <span className="dwa-preference-copy">
              {acp.label(
                '留空或点 ↺ 即回到预设简写。',
                'Clear or click ↺ to return to the preset.',
              )}
            </span>
            {showRestoreAll && (
              <button
                type="button"
                className="dwa-btn dwa-btn-secondary dwa-title-short-restore-all"
                onMouseDown={event => event.preventDefault()}
                onClick={restoreAll}
              >
                {restoreAllLabel}
              </button>
            )}
          </div>
          {agents.length === 0
            ? (
              <div className="dwa-preference-copy">
                {acp.label('暂无已接入的智能体。', 'No connected agents yet.')}
              </div>
            )
            : (
              <div className="dwa-title-short-list">
                {agents.map(agent => {
                  const isPreset = hasPresetTitleShortName(agent.id)
                  const fallback = presetTitleShortName(agent.id, agent.name)
                  const override = Object.hasOwn(overrides, agent.id) ? overrides[agent.id] : undefined
                  const effective = override ?? fallback
                  const value = Object.hasOwn(drafts, agent.id) ? drafts[agent.id] : effective
                  const cleanValue = normalizeTitleShortName(value)
                  const tooLong = Array.from(cleanValue).length > SESSION_TITLE_SHORT_NAME_MAX
                  const customized = override !== undefined
                  const resetLabel = isPreset
                    ? acp.label('恢复预设', 'Restore preset')
                    : acp.label('恢复默认', 'Reset')
                  const resetAria = isPreset
                    ? acp.label(`恢复 ${agent.name} 的预设简写`, `Restore ${agent.name} preset short name`)
                    : acp.label(`恢复 ${agent.name} 的默认简写`, `Reset ${agent.name} short name`)
                  return (
                    <div key={agent.id} className="dwa-title-short-cell">
                      <div className={`dwa-title-short-row${customized ? ' is-custom' : ''}${tooLong ? ' is-invalid' : ''}`}>
                        <span className="dwa-title-short-name" title={agent.name}>{agent.name}</span>
                        <div className="dwa-title-short-controls">
                          <span className="dwa-title-short-reset-slot">
                            {customized && (
                              <button
                                type="button"
                                className="dwa-title-short-reset"
                                aria-label={resetAria}
                                title={resetLabel}
                                onMouseDown={event => event.preventDefault()}
                                onClick={() => restoreAgent(agent.id)}
                              >
                                <span aria-hidden="true">↺</span>
                              </button>
                            )}
                          </span>
                          <label className="dwa-title-short-bracket" title={customized ? acp.label('已自定义', 'Custom') : undefined}>
                            <span aria-hidden="true">[</span>
                            <input
                              type="text"
                              className="dwa-title-short-input"
                              value={value}
                              aria-invalid={tooLong || undefined}
                              placeholder={fallback}
                              aria-label={acp.label(`${agent.name} 标题简写`, `${agent.name} title short name`)}
                              onChange={event => {
                                const nextVal = event.target.value
                                setDrafts(prev => ({ ...prev, [agent.id]: nextVal }))
                              }}
                              onFocus={() => {
                                skipBlurRef.current.delete(agent.id)
                              }}
                              onBlur={event => {
                                if (skipBlurRef.current.delete(agent.id)) return
                                // Compare against the live DOM value directly so a
                                // batched change+blur never drops an uncommitted edit.
                                commitAgent(agent, event.currentTarget.value)
                              }}
                              onKeyDown={event => {
                                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                                if (event.key === 'Enter') {
                                  skipBlurRef.current.add(agent.id)
                                  commitAgent(agent, event.currentTarget.value)
                                  event.currentTarget.blur()
                                } else if (event.key === 'Escape') {
                                  event.preventDefault()
                                  skipBlurRef.current.add(agent.id)
                                  clearDraft(agent.id)
                                  event.currentTarget.blur()
                                }
                              }}
                            />
                            <span aria-hidden="true">]</span>
                          </label>
                        </div>
                      </div>
                      {tooLong && (
                        <div className="dwa-title-short-flag" role="alert">
                          {acp.label(
                            `最多 ${String(SESSION_TITLE_SHORT_NAME_MAX)} 个字符`,
                            `Max ${String(SESSION_TITLE_SHORT_NAME_MAX)} characters`,
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
