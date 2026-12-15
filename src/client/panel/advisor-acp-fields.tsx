/**
 * ACP-agent advisor fields inside the settings card (stage 2 / Q11 / R13):
 * agent selection, model selection from the exposed `agent/catalog` variants,
 * explicit catalog-reading gesture, per-model reasoning effort, ordered
 * `(agent, model)` fallback pairs and the honest read-only copy.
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

function variantChoices(catalog: AgentCatalogResult | undefined): Array<{ model: string; label: string }> {
  const out: Array<{ model: string; label: string }> = []
  for (const variant of catalog?.variants ?? []) {
    const choice = splitAcpModelId(variant.id).choice
    if (choice === undefined || choice === '') continue
    out.push({ model: choice, label: variant.name })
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
  const probing = agentId !== undefined && ui.probingModels[agentId] === true
  const probeError = agentId === undefined ? undefined : ui.probeErrors[agentId]
  const selectedAgent = agents.find(agent => agent.id === agentId)
  const modelOptions = [...choices]
  if (model !== undefined && !modelOptions.some(choice => choice.model === model)) {
    modelOptions.unshift({ model, label: model })
  }
  const modelSelectOptions = [
    { id: '', label: acp.label('未选择', 'Not selected') },
    ...(agentId === undefined
      ? []
      : modelOptions.map(choice => ({
        id: encodePair(agentId, choice.model),
        label: choice.label,
        group: selectedAgent === undefined ? agentId : selectedAgent.title ?? selectedAgent.id,
      }))),
  ]
  const efforts = effortIdsOf(catalog, model)
  const effortValue = advisor.reasoningEffort ?? ''
  const effortChoices = effortValue !== '' && !efforts.includes(effortValue) ? [...efforts, effortValue] : [...efforts]

  const allPairs: Array<{ agentId: string; model: string; label: string; modelLabel: string; group: string }> = []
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
      })
    }
  }
  const labelOf = (ref: AcpAdvisorAcpRef): string => {
    const found = allPairs.find(pair => pair.agentId === ref.agentId && pair.model === ref.model)
    return found === undefined ? `${ref.agentId}/${ref.model}` : found.label
  }
  const usedKeys = new Set<string>([
    ...(agentId !== undefined && model !== undefined ? [pairKey(agentId, model)] : []),
    ...advisor.acpFallbacks.map(ref => pairKey(ref.agentId, ref.model)),
  ])
  const addOptions = allPairs.filter(pair => !usedKeys.has(pairKey(pair.agentId, pair.model)))
  const fallbackSelectOptions = [
    { id: '', label: acp.label('选择要添加的 agent 与模型', 'Pick an agent and model to add') },
    ...addOptions.map(pair => ({ id: encodePair(pair.agentId, pair.model), label: pair.modelLabel, group: pair.group })),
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
            {acp.label('ACP 顾问尚未配全：agent 与模型都必填，当前不会发起审阅。', 'ACP advisor is incomplete (both agent and model are required); no review runs yet.')}
          </div>
        )}
      </div>
      <div className="dwa-preference-row">
        <div>
          <div className="dwa-preference-label">{acp.label('ACP 顾问 agent', 'ACP advisor agent')}</div>
          <div className="dwa-preference-copy">{acp.label('选择一个已配置的 ACP agent；声明需要模型的 agent 才能当顾问。', 'Pick a configured ACP agent; it must publish a model selector to serve as advisor.')}</div>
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
            {!probed ? (
              <div className="dwa-preference-copy">
                {selectedAgent === undefined
                  ? acp.label('所选 ACP 顾问 agent 未在已配置列表中。', 'The selected ACP advisor agent is not configured.')
                  : acp.label('尚未读取该 agent 的模型目录；读取后才能选择模型。', 'This agent\'s model catalog has not been read yet; read it to pick a model.')}
              </div>
            ) : choices.length === 0 ? (
              <div className="dwa-preference-copy" data-advisor-acp="no-models">
                {catalog?.currentModel === undefined
                  ? acp.label('该 agent 未发布模型选择，不能用作 ACP 顾问。', 'This agent publishes no model selector, so it cannot be an ACP advisor.')
                  : acp.label('该 agent 当前没有可选模型（可能被暴露模型筛选隐藏）。', 'This agent currently offers no selectable models (possibly hidden by the exposed-models filter).')}
              </div>
            ) : null}
            {probed && choices.length > 0 && (
              <SearchableSelect
                acp={acp}
                label={acp.label('ACP 顾问模型', 'ACP advisor model')}
                value={model === undefined ? '' : encodePair(agentId, model)}
                options={modelSelectOptions}
                onPick={changeModel}
              />
            )}
          </div>
          {selectedAgent !== undefined && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                className="dwa-btn"
                disabled={probing}
                onClick={() => { void acp.probeModels(agentId) }}
              >
                {probing
                  ? acp.label('读取中…', 'Reading…')
                  : probed ? acp.label('刷新目录', 'Refresh catalog') : acp.label('读取目录', 'Read catalog')}
              </button>
              {probeError !== undefined && <span className="dwa-hint">{probeError}</span>}
            </div>
          )}
        </div>
      )}
      <div className="dwa-preference-row">
        <div>
          <div className="dwa-preference-label">{acp.label('推理强度', 'Reasoning effort')}</div>
          <div className="dwa-preference-copy">{acp.label('留空跟随模型默认；不支持的等级自动降级。', 'Blank follows the model default; unsupported levels fall back automatically.')}</div>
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
          <div className="dwa-preference-copy">{acp.label('按顺序尝试 (agent, model)；成功后锁定到会话结束。', 'Ordered (agent, model) pairs; the first success is locked for the rest of the session.')}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
          {advisor.acpFallbacks.length === 0 && (
            <span className="dwa-hint">{acp.label('未设置兜底 ACP 顾问。', 'No fallback ACP advisors.')}</span>
          )}
          {advisor.acpFallbacks.map((ref, index) => (
            <div key={encodePair(ref.agentId, ref.model)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{labelOf(ref)}</span>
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
