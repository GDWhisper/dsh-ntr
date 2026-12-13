/**
 * Step 1 of the add-agent wizard: pick one.
 *
 * A gallery of the presets that are not configured yet, each card stating what
 * the host knows about it on THIS machine: 已安装 (the program is on PATH),
 * 未安装 (not found, and the host has a verified install command for it), 需手动安装
 * (not found and no verified command — the wizard must not offer one). The
 * from-scratch「自定义」agent is the last card.
 *
 * The status is read from `DetectedAgentInfo` alone; the browser never guesses
 * an installer. Search and the status filter narrow the same list the counts
 * are computed from, and an empty result says so with a way back.
 */
import { useMemo, useState } from 'react'

import type { DetectedAgentInfo } from '../../protocol.ts'
import { formatCommandLine } from '../acp-ui.tsx'
import type { AcpStore } from '../store.ts'
import { AgentAvatar } from './agent-avatar.tsx'

export type PresetStatus = 'installed' | 'missing' | 'manual'
type Filter = 'all' | 'installed' | 'missing'

/** How one unconfigured preset stands on this machine, from the host's detect answer. */
export function presetStatus(info: DetectedAgentInfo): PresetStatus {
  if (info.detected) return 'installed'
  return info.install === undefined ? 'manual' : 'missing'
}

export interface AddPickerProps {
  acp: AcpStore
  /** The presets that are not configured yet (`partitionAgents().available`). */
  agents: readonly DetectedAgentInfo[]
  /** `''` = the from-scratch custom agent, `null` = nothing picked yet. */
  selectedId: string | null
  onSelect: (id: string) => void
}

function matches(info: DetectedAgentInfo, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return `${info.name} ${info.id} ${info.description ?? ''} ${info.defaultCommand}`.toLowerCase().includes(needle)
}

function PresetCard({ acp, info, selected, onSelect }: {
  acp: AcpStore
  info: DetectedAgentInfo
  selected: boolean
  onSelect: () => void
}) {
  const status = presetStatus(info)
  const statusText = status === 'installed'
    ? acp.label('已安装', 'Installed')
    : status === 'missing'
      ? acp.label('未安装', 'Not installed')
      : acp.label('需手动安装', 'Manual install')
  const statusTone = status === 'installed' ? ' dwa-badge-success' : status === 'missing' ? ' dwa-badge-warn' : ''
  const cta = status === 'installed'
    ? acp.label('添加', 'Add')
    : status === 'missing'
      ? acp.label('安装并添加', 'Install & add')
      : acp.label('查看安装方式', 'How to install')
  return (
    <button
      type="button"
      className={`dwa-pick-card${selected ? ' is-selected' : ''}`}
      aria-pressed={selected}
      title={info.description}
      onClick={onSelect}
    >
      <AgentAvatar agentId={info.id} title={info.name} />
      <span className="dwa-pick-name">{info.name}</span>
      <span className={`dwa-pick-status dwa-badge${statusTone}`}>{statusText}</span>
      <span className="dwa-pick-command dwa-mono">{formatCommandLine(info.defaultCommand, info.defaultArgs)}</span>
      <span className="dwa-pick-cta">{cta}</span>
    </button>
  )
}

export function AddPicker({ acp, agents, selectedId, onSelect }: AddPickerProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const matched = useMemo(() => agents.filter(info => matches(info, query)), [agents, query])
  const counts = useMemo(() => {
    const tally = { all: matched.length, installed: 0, missing: 0 }
    for (const info of matched) {
      const status = presetStatus(info)
      if (status !== 'manual') tally[status]++
    }
    return tally
  }, [matched])
  const visible = filter === 'all' ? matched : matched.filter(info => presetStatus(info) === filter)
  const filters: Array<{ key: Filter; label: string; count: number }> = [
    { key: 'all', label: acp.label('全部', 'All'), count: counts.all },
    { key: 'installed', label: acp.label('已安装', 'Installed'), count: counts.installed },
    { key: 'missing', label: acp.label('未安装', 'Not installed'), count: counts.missing },
  ]
  return (
    <div className="dwa-pick">
      <div className="dwa-pick-toolbar">
        <input
          type="search"
          className="dwa-input dwa-pick-search"
          aria-label={acp.label('搜索智能体', 'Search agents')}
          placeholder={acp.label('搜索智能体…', 'Search agents…')}
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <div className="dwa-seg" role="group" aria-label={acp.label('按状态筛选', 'Filter by status')}>
          {filters.map(item => (
            <button
              key={item.key}
              type="button"
              className={filter === item.key ? 'is-on' : ''}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}<span className="dwa-pick-count">{item.count}</span>
            </button>
          ))}
        </div>
      </div>
      {agents.length === 0 && (
        <p className="dwa-hint">{acp.label('没有更多可启用的预设 Agent。', 'No more presets to enable.')}</p>
      )}
      {visible.length === 0 && (
        <div className="dwa-empty" role="status">
          <p>{acp.label('没有匹配的智能体。', 'No matching agents.')}</p>
          <button type="button" className="dwa-btn" onClick={() => { setQuery(''); setFilter('all') }}>
            {acp.label('清除筛选', 'Clear filters')}
          </button>
        </div>
      )}
      <div className="dwa-pick-grid">
        {visible.map(info => (
          <PresetCard key={info.id} acp={acp} info={info} selected={selectedId === info.id} onSelect={() => onSelect(info.id)} />
        ))}
        <button
          type="button"
          className={`dwa-pick-card is-custom${selectedId === '' ? ' is-selected' : ''}`}
          aria-pressed={selectedId === ''}
          onClick={() => onSelect('')}
        >
          <span className="dwa-agent-avatar" aria-hidden>+</span>
          <span className="dwa-pick-name">{acp.label('自定义', 'Custom')}</span>
          <span className="dwa-pick-status dwa-hint">{acp.label('填写自己的 ACP 启动命令', 'Enter your own ACP launch command')}</span>
          <span className="dwa-pick-cta">{acp.label('自定义连接', 'Custom connection')}</span>
        </button>
      </div>
    </div>
  )
}
