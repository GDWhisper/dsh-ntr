/**
 * ACP-agent advisor fields inside the settings card (stage 2 / Q11 / R13):
 * agent selection, model selection from the host's CACHED `agent/catalog`
 * variants, per-model reasoning effort, ordered `(agent, model)` fallback pairs
 * and the honest read-only copy.
 *
 * These are GLOBAL DEFAULTS; conversations can override the channel and model
 * in their own advisor card. The settings page only reads the host cache
 * (`loadAgentCatalog` → `agent/catalog`): it never probes and never starts an
 * agent process.
 */
import { useEffect, useState } from 'react'
import type { AcpAdvisorAcpRef, AcpAdvisorPatch, AcpAdvisorSettings, AgentCatalogResult, AgentView } from '../../protocol.ts'
import { ADVISOR_MAX_FALLBACKS } from '../../protocol.ts'
import type { AcpStore, UiState } from '../store.ts'
import { splitAcpModelId } from '../acp-ui.tsx'
import { SearchableSelect } from './searchable-select.tsx'

function encodePair(agentId: string, model: string): string {
  return JSON.stringify([agentId, model])
}

function pairKey(agentId: string, model: string): string {
  return `${agentId}\u0000${model}`
}

function agentLabel(agent: AgentView): string {
  const title = agent.title ?? agent.id
  return title === agent.id ? agent.id : `${title} (${agent.id})`
}

function variantChoices(catalog: AgentCatalogResult | undefined): Array<{ model: string; label: string; detail?: string }> {
  const out: Array<{ model: string; label: string; detail?: string }> = []
  for (const variant of catalog?.variants ?? []) {
    const choice = splitAcpModelId(variant.id).choice
    if (choice === undefined || choice === '') continue
    // The agent's own description carries facts the name cannot (the credit
    // multiplier above all), so it rides on the row instead of being dropped.
    out.push({ model: choice, label: variant.name, ...(variant.description === undefined ? {} : { detail: variant.description }) })
  }
  return out
}

function effortIdsOf(catalog: AgentCatalogResult | undefined, model: string | undefined): string[] {
  if (model === undefined || catalog === undefined) return []
  const perModel = catalog.reasoningByModel?.[model]?.efforts
  if (perModel !== undefined) return perModel.map(effort => effort.id)
  if (catalog.currentModel?.value === model) {
    return (catalog.reasoning?.efforts ?? []).map(effort => effort.id)
  }
  return []
}

export interface AdvisorAcpFieldsProps {
  acp: AcpStore
  ui: UiState
  advisor: AcpAdvisorSettings
  set: (patch: AcpAdvisorPatch) => void
}

export function AdvisorAcpFields(props: AdvisorAcpFieldsProps) {
  const { acp, ui, advisor, set } = props
  const acpSel = advisor.acp
  const agentId = acpSel?.agentId
  const model = acpSel?.model
  const agents = ui.agents
  const catalog = agentId === undefined ? undefined : ui.seatCatalogs[agentId]
  const [fallbackPick, setFallbackPick] = useState('')
  const agentIds = agents.map(agent => agent.id).join('\u0000')
  useEffect(() => {
    for (const agent of agents) void acp.loadAgentCatalog(agent.id)
  }, [acp, agentIds])

  const configured = agentId !== undefined && model !== undefined
  const choices = variantChoices(catalog)
  const probed = catalog?.probed === true
  const selectedAgent = agents.find(agent => agent.id === agentId)
  const modelKnown = model !== undefined && choices.some(choice => choice.model === model)
  const modelStale = probed && model !== undefined && !modelKnown
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const staleModelCopy = acp.label(
    '所选 ACP 模型已失效：宿主已不再提供该模型，请重新选择；否则审阅可能失败。',
    'The selected ACP model is stale: the host no longer offers it. Pick another one; reviews may fail otherwise.',
  )
  const modelOptions = [...choices]
  if (model !== undefined && !modelKnown) {
    modelOptions.unshift({ model, label: `${model}${modelStale ? staleSuffix : ''}` })
  }
  const modelSelectOptions = [
    { id: '', label: acp.label('未选择', 'Not selected') },
    ...(agentId === undefined
      ? []
      : modelOptions.map(choice => ({
        id: encodePair(agentId, choice.model),
        label: choice.label,
        ...(choice.detail === undefined ? {} : { detail: choice.detail, selectedDetail: choice.detail }),
        group: selectedAgent === undefined ? agentId : selectedAgent.title ?? selectedAgent.id,
      }))),
  ]
  const efforts = effortIdsOf(catalog, model)
  const effortValue = advisor.reasoningEffort ?? ''
  const effortChoices = effortValue !== '' && !efforts.includes(effortValue) ? [...efforts, effortValue] : [...efforts]

  const allPairs: Array<{ agentId: string; model: string; label: string; modelLabel: string; group: string; detail?: string }> = []
  for (const agent of agents) {
    const agentCatalog = ui.seatCatalogs[agent.id]
    if (agentCatalog?.probed !== true) continue
    const group = agent.title ?? agent.id
    for (const choice of variantChoices(agentCatalog)) {
      allPairs.push({
        agentId: agent.id,
        model: choice.model,
        label: `${group} · ${choice.label}`,
        modelLabel: choice.label,
        group,
        ...(choice.detail === undefined ? {} : { detail: choice.detail }),
      })
    }
  }
  // The row itself has to say which of two same-name variants it is, so the
  // agent's description (credit multiplier) rides along with the label.
  const fallbackRowText = (ref: AcpAdvisorAcpRef): string => {
    const found = allPairs.find(pair => pair.agentId === ref.agentId && pair.model === ref.model)
    if (found === undefined) return `${ref.agentId}/${ref.model}`
    return found.detail === undefined ? found.label : `${found.label} · ${found.detail}`
  }
  const usedKeys = new Set<string>([
    ...(agentId !== undefined && model !== undefined ? [pairKey(agentId, model)] : []),
    ...advisor.acpFallbacks.map(ref => pairKey(ref.agentId, ref.model)),
  ])
  const addOptions = allPairs.filter(pair => !usedKeys.has(pairKey(pair.agentId, pair.model)))
  const fallbackSelectOptions = [
    { id: '', label: acp.label('选择要添加的 agent 与模型', 'Pick an agent and model to add') },
    ...addOptions.map(pair => ({
      id: encodePair(pair.agentId, pair.model),
      label: pair.modelLabel,
      ...(pair.detail === undefined ? {} : { detail: pair.detail, selectedDetail: pair.detail }),
      group: pair.group,
    })),
  ]

  const changeAgent = (nextAgent: string): void => {
    if (nextAgent === '') { set({ acp: null }); return }
    const keepModel = nextAgent === agentId ? model : undefined
    set({ acp: { agentId: nextAgent, ...(keepModel === undefined ? {} : { model: keepModel }) } })
  }
  const changeModel = (raw: string): void => {
    if (agentId === undefined) return
    if (raw === '') { set({ acp: { agentId } }); return }
    const parsed = JSON.parse(raw) as [string, string]
    set({ acp: { agentId: parsed[0], model: parsed[1] } })
  }
  const moveFallback = (index: number, delta: number): void => {
    const target = index + delta
    if (target < 0 || target >= advisor.acpFallbacks.length) return
    const next = advisor.acpFallbacks.map(ref => ({ ...ref }))
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    set({ acpFallbacks: next })
  }
  const removeFallback = (index: number): void => {
    set({ acpFallbacks: advisor.acpFallbacks.filter((_, i) => i !== index).map(ref => ({ ...ref })) })
  }
  const addFallback = (): void => {
    if (fallbackPick === '') return
    const picked = addOptions.find(pair => encodePair(pair.agentId, pair.model) === fallbackPick)
    if (picked === undefined) return
    set({
      acpFallbacks: [
        ...advisor.acpFallbacks.map(ref => ({ ...ref })),
        { agentId: picked.agentId, model: picked.model },
      ],
    })
    setFallbackPick('')
  }

  return (
    <>
      <div className="dwa-preference-row" style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
        <div className="dwa-preference-copy">
          {acp.label(
            'ACP 顾问在临时会话中与受审会话共用工作区，可以读取文件核实；提示词要求它不写文件、不运行改动状态的命令——但这只是依赖对端 agent 自律的只读约束，插件无法阻止它修改工作区。',
            'The ACP advisor runs in a temporary session sharing the reviewed workspace and may read files to verify facts; its prompt tells it not to write files or run state-changing commands — a read-only constraint relying on the agent\'s own compliance, not enforced by the plugin.',
          )}
        </div>
        {!configured && (
          <div className="dwa-hint" data-advisor-acp="incomplete">
            {acp.label('ACP 顾问尚未配全：agent 与模型都必填，全局默认不会发起审阅；会话也可在顾问卡片单独设置通道与模型。', 'ACP advisor is incomplete (both agent and model are required), so the global default runs no review; conversations can also set their own channel and model in the advisor card.')}
          </div>
        )}
      </div>
      <div className="dwa-preference-row">
        <div>
          <div className="dwa-preference-label">{acp.label('ACP 顾问 agent', 'ACP advisor agent')}</div>
          <div className="dwa-preference-copy">{acp.label('全局默认，会话可在顾问卡片单独覆盖；只有提供模型选择的 ACP agent 才能当顾问。', 'Global default; conversations can override it in the advisor card. Only an ACP agent that offers model selection can serve as advisor.')}</div>
        </div>
        <select
          className="dwa-select"
          aria-label={acp.label('ACP 顾问 agent', 'ACP advisor agent')}
          value={agentId ?? ''}
          onChange={event => { changeAgent(event.target.value) }}
        >
          <option value="">{acp.label('未选择', 'Not selected')}</option>
          {agents.map(agent => (
            <option key={agent.id} value={agent.id}>{agentLabel(agent)}</option>
          ))}
          {agentId !== undefined && selectedAgent === undefined && (
            <option value={agentId}>{agentId}</option>
          )}
        </select>
      </div>
      {agentId !== undefined && (
        <div className="dwa-preference-row" style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
          <div>
            <div className="dwa-preference-label">{acp.label('ACP 顾问模型', 'ACP advisor model')}</div>
            <div className="dwa-preference-copy">
              {acp.label(
                '全局默认，会话可在顾问卡片单独覆盖；模型选项只来自宿主已缓存的目录，本页不会为此启动 agent。',
                'Global default; conversations can override it in the advisor card. Model options come only from the host cache; this page never starts an agent for them.',
              )}
            </div>
            {selectedAgent === undefined ? (
              <div className="dwa-preference-copy" data-advisor-acp="missing-agent">
                {acp.label('所选 ACP 顾问 agent 未在已配置列表中。', 'The selected ACP advisor agent is not configured.')}
              </div>
            ) : !probed ? (
              <div className="dwa-preference-copy" data-advisor-acp="catalog-missing">
                {catalog === undefined
                  ? acp.label('宿主尚未缓存该 agent 的模型目录（本页只读取缓存，不会启动 agent）；可重试读取缓存，或到智能体页检测模型后再回来查看。', 'The host has not cached this agent\'s model catalog (cache only; no agent starts). Retry the cache read, or probe models on the Agents page and come back.')
                  : acp.label('宿主尚未缓存该 agent 的模型目录（本页只读取缓存，不会启动 agent）；可到智能体页检测模型，或在会话中使用该 agent 后再回来查看。', 'The host has not cached this agent\'s model catalog (cache only; no agent starts). Probe models on the Agents page or use the agent in a session, then come back.')}
              </div>
            ) : choices.length === 0 ? (
              <div className="dwa-preference-copy" data-advisor-acp="no-models">
                {catalog?.currentModel === undefined
                  ? acp.label('该 agent 没有提供模型选择，不能用作 ACP 顾问。', 'This agent offers no model selection, so it cannot be an ACP advisor.')
                  : acp.label('该 agent 当前没有可选模型（可能被「对话中可见的模型」筛掉了）。', 'This agent currently offers no selectable models (possibly filtered out by “Models offered in the conversation”).')}
              </div>
            ) : null}
            {modelStale && (
              <div className="dwa-error" data-advisor-acp="stale" role="status">{staleModelCopy}</div>
            )}
            {(probed ? choices.length > 0 || model !== undefined : model !== undefined) && (
              <SearchableSelect
                acp={acp}
                label={acp.label('ACP 顾问模型', 'ACP advisor model')}
                value={model === undefined ? '' : encodePair(agentId, model)}
                options={modelSelectOptions}
                onPick={changeModel}
              />
            )}
          </div>
          {selectedAgent !== undefined && catalog === undefined && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                className="dwa-btn"
                onClick={() => { void acp.loadAgentCatalog(agentId) }}
              >
                {acp.label('重试读取缓存目录', 'Retry cached catalog')}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="dwa-preference-row">
        <div>
          <div className="dwa-preference-label">{acp.label('推理强度', 'Reasoning effort')}</div>
          <div className="dwa-preference-copy">{acp.label('留空跟随模型默认。所选等级不可用时，自动改用模型公布的最接近等级（优先较低档）；模型未公布等级时跟随默认。', 'Blank follows the model default. When the chosen level is unavailable, the nearest level published by the model is used (lower first); a model that publishes no levels uses its default.')}</div>
        </div>
        <select
          className="dwa-select"
          aria-label={acp.label('推理强度', 'Reasoning effort')}
          value={effortValue}
          disabled={model === undefined}
          onChange={event => {
            const raw = event.target.value
            set({ reasoningEffort: raw === '' ? null : raw })
          }}
        >
          <option value="">{acp.label('跟随模型默认', 'Follow model default')}</option>
          {effortChoices.map(effort => (
            <option key={effort} value={effort}>{effort}</option>
          ))}
        </select>
      </div>
      <div className="dwa-preference-row" style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
        <div>
          <div className="dwa-preference-label">{acp.label('兜底 ACP 顾问', 'Fallback ACP advisors')}</div>
          <div className="dwa-preference-copy">{acp.label('当前顾问不可用或调用出错时按顺序尝试；成功后，本会话之后的顾问调用优先用它。回复格式不对不会换模型。', 'Tried in order when the current advisor is unavailable or the call fails. After a success, later advisor calls in this conversation prefer it. A malformed reply does not trigger a fallback.')}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
          {advisor.acpFallbacks.length === 0 && (
            <span className="dwa-hint">{acp.label('未设置兜底 ACP 顾问。', 'No fallback ACP advisors.')}</span>
          )}
          {advisor.acpFallbacks.map((ref, index) => (
            <div key={encodePair(ref.agentId, ref.model)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{fallbackRowText(ref)}</span>
              <button type="button" className="dwa-btn dwa-btn-quiet" disabled={index === 0} aria-label={acp.label('上移', 'Move up')} onClick={() => { moveFallback(index, -1) }}>↑</button>
              <button type="button" className="dwa-btn dwa-btn-quiet" disabled={index === advisor.acpFallbacks.length - 1} aria-label={acp.label('下移', 'Move down')} onClick={() => { moveFallback(index, 1) }}>↓</button>
              <button type="button" className="dwa-btn dwa-btn-quiet" aria-label={acp.label('移除', 'Remove')} onClick={() => { removeFallback(index) }}>✕</button>
            </div>
          ))}
          {advisor.acpFallbacks.length < ADVISOR_MAX_FALLBACKS && addOptions.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <SearchableSelect
                acp={acp}
                label={acp.label('添加 ACP 兜底顾问', 'Add fallback ACP advisor')}
                value={fallbackPick}
                options={fallbackSelectOptions}
                onPick={id => { setFallbackPick(id) }}
              />
              <button type="button" className="dwa-btn" disabled={fallbackPick === ''} onClick={addFallback}>
                {acp.label('添加', 'Add')}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
