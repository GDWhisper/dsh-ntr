/**
 * Discoverable host-mode (agent preset) visibility checklist for the advisor
 * settings card. Reuses the `.dwa-model-pane` checklist grammar and tokens
 * from `ModelCatalogBlock`: unset (`undefined`) means all modes are allowed
 * (including modes installed later), while an explicit array — including `[]`
 * — restricts the advisor to the checked preset IDs.
 */
import { useState } from 'react'
import type { AcpAdvisorPatch, AcpAdvisorPresetOption, AcpAdvisorSettings } from '../../protocol.ts'
import { advisorDefaultState } from '../../protocol.ts'
import type { AcpStore, UiState } from '../store.ts'

interface BuiltInPresetCopy {
  readonly nameZh: string
  readonly nameEn: string
  readonly descZh: string
  readonly descEn: string
}

/**
 * Display copy for DSH's shipped presets. Matches
 * `@deepseek-ai/dsh-agent-preset-registry/display`: shipped presets publish
 * no `name` in `agentPresets.list()`, so only rows without a declared `name`
 * resolve here; plugin/user presets keep their published metadata verbatim.
 */
const BUILT_IN_PRESET_COPY: Readonly<Partial<Record<string, BuiltInPresetCopy>>> = {
  standard: {
    nameZh: '标准模式',
    nameEn: 'Standard mode',
    descZh: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
    descEn: 'Handles code, files, and references for most tasks, using search, edit, and terminal tools as needed.',
  },
  chat: {
    nameZh: '聊天模式',
    nameEn: 'Chat mode',
    descZh: '接近 DeepSeek 网页端的对话体验：按需联网搜索、阅读链接后作答。不读写文件，也不运行命令。',
    descEn: 'Similar to DeepSeek web chat: searches the web and reads links on demand. Does not touch files or run commands.',
  },
  ptc: {
    nameZh: 'PTC 模式',
    nameEn: 'PTC mode',
    descZh: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
    descEn: 'Includes all Standard capabilities and excels at batch tool calls, filtering, deduplication, and summaries.',
  },
  minimal: {
    nameZh: '极简模式',
    nameEn: 'Minimal mode',
    descZh: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
    descEn: 'Uses only terminal and image reading tools with context compaction, suited for baseline evaluation.',
  },
  cordis: {
    nameZh: '创造模式',
    nameEn: 'Creator mode',
    descZh: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
    descEn: 'Customize DSH through chat: write plugins, add features or UI, and compose your own modes.',
  },
}

export function resolvePresetDisplay(
  preset: AcpAdvisorPresetOption,
  label: (zh: string, en: string) => string,
): { name: string; description?: string } {
  const builtIn = preset.name === undefined ? BUILT_IN_PRESET_COPY[preset.id] : undefined
  if (builtIn !== undefined) {
    return {
      name: label(builtIn.nameZh, builtIn.nameEn),
      description: preset.description ?? label(builtIn.descZh, builtIn.descEn),
    }
  }
  return {
    name: preset.name ?? preset.id,
    ...(preset.description === undefined ? {} : { description: preset.description }),
  }
}

export function AdvisorPresetsRow(props: {
  acp: AcpStore
  ui: UiState
  advisor: AcpAdvisorSettings
  set: (patch: AcpAdvisorPatch) => void
}) {
  const { acp, ui, advisor, set } = props
  const [refreshing, setRefreshing] = useState(false)
  const [collapsed, setCollapsed] = useState(true)
  const presets = ui.advisorPresets ?? []
  const loaded = ui.advisorPresets !== undefined
  const readable = loaded && ui.advisorPresetsReadable === true
  const presetIds = presets.map(preset => preset.id)
  const presetIdSet = new Set(presetIds)
  const configured = advisor.visiblePresets
  const basis = configured === undefined ? presetIds : configured
  const selected = new Set(basis)

  const staleIds = readable ? basis.filter(id => !presetIdSet.has(id)) : []
  const unverifiedIds = readable ? [] : (configured ?? [])
  const selectedInRoster = basis.length - staleIds.length - unverifiedIds.length

  const commit = (next: string[]): void => {
    const deduped: string[] = []
    const seen = new Set<string>()
    for (const id of next) {
      if (seen.has(id)) continue
      seen.add(id)
      deduped.push(id)
    }
    // Selecting every discovered mode with no stale IDs collapses back to
    // unset (default-all) so modes installed later join automatically.
    const wholeRoster = readable
      && presets.length > 0
      && deduped.length === presets.length
      && presetIds.every(id => deduped.includes(id))
    set({ visiblePresets: wholeRoster ? null : deduped })
  }

  const toggle = (id: string): void => {
    commit(selected.has(id) ? basis.filter(item => item !== id) : [...basis, id])
  }

  const checkAll = (): void => {
    if (presets.length === 0) return
    commit([...basis, ...presetIds])
  }

  const clearAll = (): void => {
    if (configured !== undefined && configured.length === 0) return
    set({ visiblePresets: [] })
  }

  const refresh = async (): Promise<void> => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await acp.advisor.refreshPresets()
    } finally {
      setRefreshing(false)
    }
  }

  const badge = configured === undefined && presets.length === 0
    ? acp.label('默认全部', 'All by default')
    : readable && presets.length > 0
      ? acp.label(
        `已选 ${String(selectedInRoster)}/${String(presets.length)}`,
        `Selected ${String(selectedInRoster)}/${String(presets.length)}`,
      )
      : acp.label(`已选 ${String(basis.length)}`, `Selected ${String(basis.length)}`)

  const emptyCopy = presets.length > 0
    ? undefined
    : !loaded
      ? acp.label('正在读取宿主模式…', 'Loading host modes…')
      : !readable
        ? acp.label('当前宿主未提供模式列表，暂无法自动发现。', 'This host does not expose a mode roster for auto-discovery.')
        : acp.label('宿主当前没有声明可用模式。', 'No modes are currently declared by the host.')

  const globalHidden = advisorDefaultState(advisor) === 'hidden'

  return (
    <div className="dwa-preference-row is-stack" data-advisor-presets="ready">
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div className="dwa-preference-label">{acp.label('可见模式', 'Visible modes')}</div>
          <div className="dwa-preference-copy">
            {acp.label(
              '自动发现宿主模式；未勾选的模式不显示也不运行顾问。',
              'Auto-discovers host modes; unchecked modes hide and disable the advisor.',
            )}
          </div>
          {globalHidden && (
            <div className="dwa-hint" style={{ marginTop: 4 }}>
              {acp.label(
                '当前全局已隐藏，以下勾选将在设为「关闭」或「开启」后生效。',
                'Globally hidden right now; these selections apply once the default state is Off or On.',
              )}
            </div>
          )}
        </div>
        <span className="dwa-badge dwa-badge-info" style={{ flex: 'none' }}>{badge}</span>
      </div>

      <div className={`dwa-model-pane${collapsed ? ' is-collapsed' : ''}`} role="group" aria-label={acp.label('可见模式', 'Visible modes')}>
        <div className="dwa-model-pane-head">
          <span>{acp.label('全部模式', 'All modes')}</span>
          {readable && <span className="dwa-badge">{presets.length}</span>}
          <button
            type="button"
            className="dwa-btn dwa-btn-secondary"
            disabled={refreshing}
            onClick={() => { void refresh() }}
          >
            {refreshing ? acp.label('刷新中…', 'Refreshing…') : acp.label('刷新', 'Refresh')}
          </button>
          <button
            type="button"
            className="dwa-btn dwa-btn-secondary"
            disabled={!readable || presets.length === 0}
            onClick={checkAll}
          >
            {acp.label('全部勾选', 'Check all')}
          </button>
          <button
            type="button"
            className="dwa-btn dwa-btn-secondary"
            disabled={configured !== undefined ? configured.length === 0 : (!readable || presets.length === 0)}
            onClick={clearAll}
          >
            {acp.label('全部取消', 'Clear all')}
          </button>
          <button
            type="button"
            className="dwa-caret-btn"
            aria-expanded={!collapsed}
            aria-label={collapsed ? acp.label('展开模式列表', 'Expand mode list') : acp.label('收起模式列表', 'Collapse mode list')}
            title={collapsed ? acp.label('展开模式列表', 'Expand mode list') : acp.label('收起模式列表', 'Collapse mode list')}
            onClick={() => setCollapsed(value => !value)}
          >
            <span className="dwa-caret" aria-hidden>{collapsed ? '▸' : '▾'}</span>
          </button>
        </div>

        <div className="dwa-model-list">
          {presets.map(preset => {
            const checked = selected.has(preset.id)
            const display = resolvePresetDisplay(preset, acp.label)
            const titleParts = [preset.id]
            if (display.description !== undefined) titleParts.push(display.description)
            if (preset.broken !== undefined) titleParts.push(preset.broken)
            return (
              <button
                key={preset.id}
                type="button"
                className={`dwa-preset-row${checked ? ' is-on' : ''}`}
                aria-pressed={checked}
                title={titleParts.join('\n')}
                onClick={() => toggle(preset.id)}
              >
                <span className="dwa-preset-row-mark" aria-hidden>{checked ? '✓' : '+'}</span>
                <span className="dwa-preset-row-body">
                  <span className="dwa-preset-row-head">
                    <span className="dwa-preset-row-name">{display.name}</span>
                    {preset.id !== display.name && (
                      <span className="dwa-preset-row-id">{preset.id}</span>
                    )}
                    {preset.isDefault === true && (
                      <span className="dwa-badge dwa-badge-info" style={{ flex: 'none' }}>
                        {acp.label('默认', 'Default')}
                      </span>
                    )}
                    {preset.broken !== undefined && (
                      <span className="dwa-badge dwa-badge-warn" style={{ flex: 'none' }} title={preset.broken}>
                        {acp.label('加载异常', 'Broken')}
                      </span>
                    )}
                  </span>
                  {display.description !== undefined && (
                    <span className="dwa-preset-row-desc">{display.description}</span>
                  )}
                </span>
              </button>
            )
          })}
          {emptyCopy !== undefined && <span className="dwa-hint dwa-model-empty">{emptyCopy}</span>}
        </div>
      </div>

      {staleIds.length > 0 && (
        <div className="dwa-model-stale">
          <span>
            {acp.label(
              `已保存但当前模式列表未包含 ${String(staleIds.length)} 个：重新出现后自动恢复。`,
              `${String(staleIds.length)} saved mode(s) are not in the current roster; they apply again if they reappear.`,
            )}
          </span>
          <div className="dwa-chip-list">
            {staleIds.map(id => (
              <button
                key={id}
                type="button"
                className="dwa-chip"
                aria-label={acp.label(`取消勾选 ${id}`, `Uncheck ${id}`)}
                title={acp.label(`取消勾选 ${id}`, `Uncheck ${id}`)}
                onClick={() => toggle(id)}
              >
                {id} ×
              </button>
            ))}
          </div>
        </div>
      )}

      {unverifiedIds.length > 0 && (
        <div className="dwa-model-stale is-neutral">
          <span>
            {acp.label(
              `已选 ${String(unverifiedIds.length)} 个：尚未读取到宿主模式列表，暂无法核对。`,
              `${String(unverifiedIds.length)} selected — the host mode roster has not been read yet.`,
            )}
          </span>
          <div className="dwa-chip-list">
            {unverifiedIds.map(id => (
              <button
                key={id}
                type="button"
                className="dwa-chip"
                aria-label={acp.label(`取消勾选 ${id}`, `Uncheck ${id}`)}
                title={acp.label(`取消勾选 ${id}`, `Uncheck ${id}`)}
                onClick={() => toggle(id)}
              >
                {id} ×
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
