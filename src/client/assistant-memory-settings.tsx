/**
 * Durable long-term memory settings and Markdown editor mounted inside
 * `AssistantSettingsTab`. Reuses `AssistantNativeModelFields` and the host's
 * `ui.agents` / `ui.seatCatalogs` selectors for extraction model routing.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { advisorModelKey } from '../protocol.ts'
import type { AssistantSettings, AssistantSettingsPatch, AssistantWorkspaceOption } from '../protocol/assistant.ts'
import {
  ASSISTANT_MEMORY_MAX_BYTES,
  ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS,
  ASSISTANT_MEMORY_MAX_EXTRACT_TURNS,
  ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS,
  ASSISTANT_MEMORY_MIN_EXTRACT_TURNS,
  ASSISTANT_MEMORY_RECOMMENDED_EFFORT,
  resolveAssistantMemorySettings,
  utf8ByteLength,
  type AssistantMemoryDocument,
  type AssistantMemoryEntryMeta,
  type AssistantMemoryScope,
  type AssistantMemorySettingsPatch,
} from '../protocol/assistant-memory.ts'
import { AssistantNativeModelFields } from './assistant-native-fields.tsx'
import { advisorAcpChoices } from './advisor-summary-view.ts'
import { programKeyForAgent } from './agent-label-text.ts'
import { acpAgentLabel, acpEffortChoices } from './model-ref-helpers.ts'
import { SearchableSelect, type SearchableSelectOption } from './panel/searchable-select.tsx'
import { reasoningForModel } from './route-reasoning.ts'
import type { AcpStore, UiState } from './store.ts'

export interface AssistantMemorySettingsProps {
  acp: AcpStore
  ui: UiState
  settings: AssistantSettings
  workspaces: readonly AssistantWorkspaceOption[]
  saving: boolean
  patch: (next: AssistantSettingsPatch) => Promise<boolean>
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} / ${(ASSISTANT_MEMORY_MAX_BYTES / 1024).toFixed(1)} KB`
}

function formatSensitiveWarning(
  raw: string,
  label: (zh: string, en: string) => string,
): string {
  const match = /\(([^)]+)\)/.exec(raw)
  const reason = match?.[1]
  if (reason === undefined) {
    return label(
      '检测到疑似敏感凭据，已保留本次手动保存，请确认不要在记忆文件中存放密钥或密码。',
      raw,
    )
  }
  return label(
    `检测到疑似敏感凭据（${reason}），已保留本次手动保存，请避免在记忆文件中存放真实密钥或密码。`,
    raw,
  )
}

export function AssistantMemorySettings({ acp, ui, settings, workspaces, saving, patch }: AssistantMemorySettingsProps) {
  const mem = resolveAssistantMemorySettings(settings.memory)
  const extractAcpAgentId = mem.extractAcpAgentId ?? ''
  const [scope, setScope] = useState<AssistantMemoryScope>('global')
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('')
  const [projectEntries, setProjectEntries] = useState<AssistantMemoryEntryMeta[]>([])
  const [doc, setDoc] = useState<AssistantMemoryDocument | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const [editorLoading, setEditorLoading] = useState(false)
  const [editorSaving, setEditorSaving] = useState(false)
  const [editorError, setEditorError] = useState<string | undefined>(undefined)
  const [editorWarning, setEditorWarning] = useState<string | undefined>(undefined)
  const [editorStatus, setEditorStatus] = useState<string | undefined>(undefined)
  const [conflictDoc, setConflictDoc] = useState<AssistantMemoryDocument | undefined>(undefined)
  const [confirmClear, setConfirmClear] = useState(false)
  const [turnsDraft, setTurnsDraft] = useState(String(mem.extractEveryTurns))
  const [idleSecDraft, setIdleSecDraft] = useState(String(Math.round(mem.extractIdleMs / 1000)))
  const loadSeqRef = useRef(0)
  const activeTargetRef = useRef(`${scope}:${selectedWorkspaceId}`)
  activeTargetRef.current = `${scope}:${selectedWorkspaceId}`
  const generalWorkspaceIds = new Set(workspaces.filter(ws => ws.isGeneral === true).map(ws => ws.id))
  const memoryWorkspaces = workspaces.filter(ws => ws.isGeneral !== true)
  const workspaceIdsKey = memoryWorkspaces.map(ws => ws.id).join('\u0000')

  const patchMemory = (next: AssistantMemorySettingsPatch): Promise<boolean> => patch({ memory: next })

  useEffect(() => {
    setTurnsDraft(String(mem.extractEveryTurns))
  }, [mem.extractEveryTurns])

  useEffect(() => {
    setIdleSecDraft(String(Math.round(mem.extractIdleMs / 1000)))
  }, [mem.extractIdleMs])

  useEffect(() => {
    if (extractAcpAgentId !== '' && ui.seatCatalogs[extractAcpAgentId] === undefined) {
      void acp.loadAgentCatalog?.(extractAcpAgentId)
    }
  }, [acp, extractAcpAgentId, ui.seatCatalogs])

  const loadList = useCallback(async (): Promise<AssistantMemoryEntryMeta[]> => {
    try {
      const list = await acp.assistant.memoryList()
      setProjectEntries(list.projects)
      return list.projects
    } catch {
      return []
    }
  }, [acp])

  const loadDoc = useCallback(async (targetScope: AssistantMemoryScope, targetWorkspaceId?: string): Promise<void> => {
    const seq = ++loadSeqRef.current
    const targetKey = `${targetScope}:${targetWorkspaceId ?? ''}`
    if (targetScope === 'project' && (targetWorkspaceId === undefined || targetWorkspaceId === '')) {
      setDoc(undefined)
      setDraft('')
      setConflictDoc(undefined)
      setConfirmClear(false)
      return
    }
    setEditorLoading(true)
    setEditorError(undefined)
    setEditorWarning(undefined)
    setEditorStatus(undefined)
    setConflictDoc(undefined)
    setConfirmClear(false)
    try {
      const loaded = await acp.assistant.memoryRead(targetScope, targetScope === 'project' ? targetWorkspaceId : undefined)
      if (seq !== loadSeqRef.current || activeTargetRef.current !== targetKey) return
      setDoc(loaded)
      setDraft(loaded.content)
    } catch (err) {
      if (seq !== loadSeqRef.current || activeTargetRef.current !== targetKey) return
      setDoc(undefined)
      setDraft('')
      setEditorError(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === loadSeqRef.current) setEditorLoading(false)
    }
  }, [acp])

  useEffect(() => {
    let alive = true
    void loadList().then(entries => {
      if (!alive) return
      setSelectedWorkspaceId(prev => {
        if (prev !== '') return prev
        return memoryWorkspaces[0]?.id
          ?? entries.find(entry => entry.workspaceId !== undefined && !generalWorkspaceIds.has(entry.workspaceId))?.workspaceId
          ?? ''
      })
    })
    return () => { alive = false }
    // Depend on stable workspace id key so unrelated SSE snapshots don't refetch memory metadata.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadList, workspaceIdsKey])

  useEffect(() => {
    void loadDoc(scope, selectedWorkspaceId)
  }, [loadDoc, scope, selectedWorkspaceId])

  const draftBytes = utf8ByteLength(draft)
  const overLimit = draftBytes > ASSISTANT_MEMORY_MAX_BYTES
  const dirty = doc !== undefined && draft.replace(/\r\n/g, '\n') !== doc.content.replace(/\r\n/g, '\n')

  const handleSave = async (): Promise<void> => {
    if (scope === 'project' && selectedWorkspaceId === '') return
    const targetKey = activeTargetRef.current
    setEditorSaving(true)
    setEditorError(undefined)
    setEditorWarning(undefined)
    setEditorStatus(undefined)
    setConflictDoc(undefined)
    setConfirmClear(false)
    try {
      const res = await acp.assistant.memorySave({
        scope,
        ...(scope === 'project' ? { workspaceId: selectedWorkspaceId } : {}),
        content: draft,
        ...(doc === undefined ? {} : { expectedHash: doc.hash ?? '' }),
      })
      if (activeTargetRef.current !== targetKey) return
      if (!res.ok) {
        setEditorError(res.message)
        if (res.code === 'conflict' && res.current !== undefined) setConflictDoc(res.current)
        return
      }
      setDoc(res.document)
      setDraft(res.document.content)
      if (res.warning !== undefined) setEditorWarning(formatSensitiveWarning(res.warning, acp.label))
      setEditorStatus(acp.label('已保存', 'Saved'))
      void loadList()
    } finally {
      setEditorSaving(false)
    }
  }

  const handleRestore = async (): Promise<void> => {
    if (scope === 'project' && selectedWorkspaceId === '') return
    const targetKey = activeTargetRef.current
    setEditorSaving(true)
    setEditorError(undefined)
    setEditorWarning(undefined)
    setEditorStatus(undefined)
    setConflictDoc(undefined)
    setConfirmClear(false)
    try {
      const res = await acp.assistant.memoryRestore(
        scope,
        scope === 'project' ? selectedWorkspaceId : undefined,
        doc?.hash,
      )
      if (activeTargetRef.current !== targetKey) return
      if (!res.ok) {
        setEditorError(res.message)
        if (res.code === 'conflict' && res.current !== undefined) setConflictDoc(res.current)
        return
      }
      setDoc(res.document)
      setDraft(res.document.content)
      setEditorStatus(acp.label('已恢复上一版本', 'Restored previous backup'))
      void loadList()
    } finally {
      setEditorSaving(false)
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (scope === 'project' && selectedWorkspaceId === '') return
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    const targetKey = activeTargetRef.current
    setConfirmClear(false)
    setEditorSaving(true)
    setEditorError(undefined)
    setEditorWarning(undefined)
    setEditorStatus(undefined)
    setConflictDoc(undefined)
    try {
      const res = await acp.assistant.memoryDelete({
        scope,
        ...(scope === 'project' ? { workspaceId: selectedWorkspaceId } : {}),
        ...(doc === undefined ? {} : { expectedHash: doc.hash ?? '' }),
      })
      if (activeTargetRef.current !== targetKey) return
      if (!res.ok) {
        setEditorError(res.message)
        if (res.code === 'conflict' && res.current !== undefined) setConflictDoc(res.current)
        return
      }
      setDoc(res.document)
      setDraft(res.document.content)
      setEditorStatus(acp.label('已清空（已保留 .bak 备份）', 'Cleared (.bak backup kept)'))
      void loadList()
    } finally {
      setEditorSaving(false)
    }
  }

  const commitTurns = (): void => {
    const parsed = Number.parseInt(turnsDraft, 10)
    if (!Number.isFinite(parsed)) {
      setTurnsDraft(String(mem.extractEveryTurns))
      return
    }
    const clamped = Math.min(ASSISTANT_MEMORY_MAX_EXTRACT_TURNS, Math.max(ASSISTANT_MEMORY_MIN_EXTRACT_TURNS, parsed))
    setTurnsDraft(String(clamped))
    if (clamped !== mem.extractEveryTurns) void patchMemory({ extractEveryTurns: clamped })
  }

  const commitIdleSec = (): void => {
    const parsed = Number.parseInt(idleSecDraft, 10)
    if (!Number.isFinite(parsed)) {
      setIdleSecDraft(String(Math.round(mem.extractIdleMs / 1000)))
      return
    }
    const clampedMs = Math.min(
      ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS,
      Math.max(ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS, parsed * 1000),
    )
    setIdleSecDraft(String(Math.round(clampedMs / 1000)))
    if (clampedMs !== mem.extractIdleMs) void patchMemory({ extractIdleMs: clampedMs })
  }

  // Merge registered project workspaces (excluding the built-in general fallback dir) with any historical memory records.
  const workspaceOptions: Array<{ id: string; label: string }> = memoryWorkspaces.map(ws => ({
    id: ws.id,
    label: ws.title || ws.path || ws.id,
  }))
  const knownIds = new Set(workspaceOptions.map(opt => opt.id))
  for (const entry of projectEntries) {
    if (entry.workspaceId !== undefined && !generalWorkspaceIds.has(entry.workspaceId) && !knownIds.has(entry.workspaceId)) {
      workspaceOptions.push({ id: entry.workspaceId, label: `${entry.workspaceId} (${formatBytes(entry.bytes)})` })
    }
  }

  const agents = ui.agents
  const acpProgram = extractAcpAgentId === '' ? undefined : programKeyForAgent(agents, extractAcpAgentId)
  const acpCatalog = extractAcpAgentId !== '' ? ui.seatCatalogs[extractAcpAgentId] : undefined
  const acpProbed = acpCatalog?.probed === true
  const acpProbing = extractAcpAgentId !== '' && ui.probingModels?.[extractAcpAgentId] === true
  const acpProbeError = extractAcpAgentId === '' ? undefined : ui.probeErrors?.[extractAcpAgentId]
  const acpModelChoices = advisorAcpChoices(acpCatalog, acpProgram)
  const acpEffortOptions = acpEffortChoices(acp, acpProgram, acpCatalog, mem.extractAcpModel)
  const staleAcpAgent = extractAcpAgentId !== '' && !agents.some(agent => agent.id === extractAcpAgentId)
  const staleAcpModel = acpProbed && mem.extractAcpModel !== undefined && !acpModelChoices.some(choice => choice.model === mem.extractAcpModel)
  const staleAcpEffort = mem.extractAcpEffort !== undefined && acpEffortOptions.length > 0 && !acpEffortOptions.some(e => e.id === mem.extractAcpEffort)
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const acpModelSelectOptions: SearchableSelectOption[] = [
    { id: '', label: acp.label('智能体默认模型', 'Agent default') },
    ...(mem.extractAcpModel !== undefined && !acpModelChoices.some(choice => choice.model === mem.extractAcpModel)
      ? [{
          id: mem.extractAcpModel,
          label: staleAcpModel ? `${mem.extractAcpModel}${staleSuffix}` : mem.extractAcpModel,
          ...(staleAcpModel
            ? {
                detail: acp.label(
                  '宿主已不再提供该模型，请重新选择。',
                  'The host no longer offers this model; pick another one.',
                ),
              }
            : {}),
        }]
      : []),
    ...acpModelChoices.map(choice => ({
      id: choice.model,
      label: choice.label,
      ...(choice.trailing === undefined ? {} : { trailing: choice.trailing }),
      ...(choice.detail === undefined ? {} : { detail: choice.detail, selectedDetail: choice.detail }),
    })),
  ]

  const defaultNativeEffortFor = (ref: { provider: string; model: string }): string | null => {
    const info = ui.advisorModelInfo?.[advisorModelKey(ref)]
    if (info?.efforts?.includes(ASSISTANT_MEMORY_RECOMMENDED_EFFORT)) {
      return ASSISTANT_MEMORY_RECOMMENDED_EFFORT
    }
    return null
  }

  return (
    <div>
      <div className="ntr-asst-group-head">
        <h4 className="dwa-group-label">
          {acp.label('长期记忆', 'Long-term memory')}
        </h4>
        <p className="ntr-asst-group-copy">
          {acp.label(
            '两层本地 Markdown（全局 user_profile.md + 按工作区隔离的 project_memory.md），仅 NTR 助理自身读写与注入；敏感凭据会自动拦截',
            'Two-layer local Markdown (global user_profile.md + per-workspace project_memory.md), scoped to NTR Assistant only; suspected credentials are blocked',
          )}
        </p>
      </div>

      <div className="dwa-preferences">
        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('启用长期记忆', 'Enable long-term memory')}</div>
            <div className="dwa-preference-copy">
              {acp.label('开启后，助理可调用记忆工具并在首轮/变更时以缓存友好方式注入记忆', 'Allows memory tools and cache-friendly memory injection on session start or updates')}
            </div>
          </div>
          <div className="dwa-seg" role="group" aria-label={acp.label('启用长期记忆', 'Enable long-term memory')}>
            <button
              type="button"
              className={mem.enabled ? 'is-on' : ''}
              aria-pressed={mem.enabled}
              disabled={saving}
              onClick={() => { if (!mem.enabled) void patchMemory({ enabled: true }) }}
            >
              {acp.label('开启', 'On')}
            </button>
            <button
              type="button"
              className={!mem.enabled ? 'is-on' : ''}
              aria-pressed={!mem.enabled}
              disabled={saving}
              onClick={() => { if (mem.enabled) void patchMemory({ enabled: false }) }}
            >
              {acp.label('关闭', 'Off')}
            </button>
          </div>
        </div>

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('后台自动提炼', 'Background auto-extraction')}</div>
            <div className="dwa-preference-copy">
              {acp.label('按轮数或空闲时间在后台异步合并提炼长期偏好与项目约定（不占主对话）', 'Periodically distills durable preferences and project conventions out-of-band')}
            </div>
          </div>
          <div className="dwa-seg" role="group" aria-label={acp.label('后台自动提炼', 'Background auto-extraction')}>
            <button
              type="button"
              className={mem.autoExtract ? 'is-on' : ''}
              aria-pressed={mem.autoExtract}
              disabled={saving || !mem.enabled}
              onClick={() => { if (!mem.autoExtract) void patchMemory({ autoExtract: true }) }}
            >
              {acp.label('开启', 'On')}
            </button>
            <button
              type="button"
              className={!mem.autoExtract ? 'is-on' : ''}
              aria-pressed={!mem.autoExtract}
              disabled={saving || !mem.enabled}
              onClick={() => { if (mem.autoExtract) void patchMemory({ autoExtract: false }) }}
            >
              {acp.label('关闭', 'Off')}
            </button>
          </div>
        </div>

        {mem.enabled && mem.autoExtract && (
          <>
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('提炼触发节奏', 'Extraction cadence')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('累计新对话轮数或回合后空闲秒数到达任一阈值即触发', 'Runs when either new completed turns or idle debounce reaches its threshold')}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap' }}>
                  {acp.label('每', 'Every')}
                  <input
                    type="number"
                    className="dwa-input"
                    style={{ width: 64 }}
                    min={ASSISTANT_MEMORY_MIN_EXTRACT_TURNS}
                    max={ASSISTANT_MEMORY_MAX_EXTRACT_TURNS}
                    disabled={saving}
                    value={turnsDraft}
                    onChange={event => setTurnsDraft(event.target.value)}
                    onBlur={commitTurns}
                    onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); commitTurns() }
                    }}
                  />
                  {acp.label('轮', 'turns')}
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap' }}>
                  {acp.label('空闲', 'Idle')}
                  <input
                    type="number"
                    className="dwa-input"
                    style={{ width: 72 }}
                    min={ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS / 1000}
                    max={ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS / 1000}
                    disabled={saving}
                    value={idleSecDraft}
                    onChange={event => setIdleSecDraft(event.target.value)}
                    onBlur={commitIdleSec}
                    onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); commitIdleSec() }
                    }}
                  />
                  {acp.label('秒', 's')}
                </label>
              </div>
            </div>

            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('提炼模型来源', 'Extraction model')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('推荐为提炼选择轻量模型并将思考等级设为 low', 'A lightweight model with low reasoning effort is recommended')}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('提炼模型来源', 'Extraction model')}>
                <button
                  type="button"
                  className={mem.extractMode === 'follow' ? 'is-on' : ''}
                  aria-pressed={mem.extractMode === 'follow'}
                  disabled={saving}
                  onClick={() => { if (mem.extractMode !== 'follow') void patchMemory({ extractMode: 'follow' }) }}
                >
                  {acp.label('跟随助理', 'Follow assistant')}
                </button>
                <button
                  type="button"
                  className={mem.extractMode === 'native' ? 'is-on' : ''}
                  aria-pressed={mem.extractMode === 'native'}
                  disabled={saving}
                  onClick={() => { if (mem.extractMode !== 'native') void patchMemory({ extractMode: 'native' }) }}
                >
                  {acp.label('原生模型', 'Native model')}
                </button>
                <button
                  type="button"
                  className={mem.extractMode === 'acp' ? 'is-on' : ''}
                  aria-pressed={mem.extractMode === 'acp'}
                  disabled={saving}
                  onClick={() => { if (mem.extractMode !== 'acp') void patchMemory({ extractMode: 'acp' }) }}
                >
                  {acp.label('ACP 智能体', 'ACP agent')}
                </button>
              </div>
            </div>

            {mem.extractMode === 'native' && (
              <AssistantNativeModelFields
                acp={acp}
                ui={ui}
                model={mem.extractNativeModel}
                effort={mem.extractNativeEffort}
                saving={saving}
                modelLabel={acp.label('提炼原生模型', 'Extraction native model')}
                modelCopy={acp.label('独立调用无工具单次提炼，不占用主对话上下文', 'Called out-of-band without tools')}
                effortLabel={acp.label('提炼思考等级', 'Extraction reasoning effort')}
                effortCopy={acp.label('推荐选择 low 以降低成本与延迟', 'Prefer low to keep extraction fast and cheap')}
                emptyLabel={acp.label('未选择', 'Unset')}
                onPickModel={next => {
                  const defaultEffort = next === null ? null : defaultNativeEffortFor(next)
                  void patchMemory({
                    extractNativeModel: next,
                    extractNativeEffort: defaultEffort,
                  })
                }}
                onPickEffort={next => { void patchMemory({ extractNativeEffort: next }) }}
              />
            )}

            {mem.extractMode === 'acp' && (
              <>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('提炼 ACP 智能体', 'Extraction ACP agent')}</div>
                    <div className="dwa-preference-copy">
                      {acp.label('在独立临时隐藏会话中运行（不注入助理 MCP）', 'Runs in an isolated temporary hidden session without assistant MCP tools')}
                    </div>
                  </div>
                  <select
                    className="dwa-select"
                    aria-label={acp.label('提炼 ACP 智能体', 'Extraction ACP agent')}
                    disabled={saving}
                    value={extractAcpAgentId}
                    onChange={event => {
                      const nextId = event.target.value
                      void patchMemory({
                        extractAcpAgentId: nextId === '' ? null : nextId,
                        ...(nextId === extractAcpAgentId ? {} : { extractAcpModel: null, extractAcpEffort: null }),
                      })
                    }}
                  >
                    <option value="">{acp.label('未选择', 'Unset')}</option>
                    {staleAcpAgent && (
                      <option value={extractAcpAgentId}>
                        {acp.label(`${extractAcpAgentId}（不可用）`, `${extractAcpAgentId} (unavailable)`)}
                      </option>
                    )}
                    {agents.map(agent => (
                      <option key={agent.id} value={agent.id}>{acpAgentLabel(agent)}</option>
                    ))}
                  </select>
                </div>

                {extractAcpAgentId !== '' && (
                  <>
                    <div className="dwa-preference-row">
                      <div>
                        <div className="dwa-preference-label">{acp.label('提炼模型', 'Extraction model')}</div>
                        <div className="dwa-preference-copy">
                          {acp.label('留空则使用该智能体默认模型', 'Leave blank for the agent default model')}
                        </div>
                        {!acpProbed && !staleAcpAgent && (
                          <div className="dwa-hint" style={{ marginTop: 4 }}>
                            {acp.label('尚未缓存该智能体的模型目录，可点击检测获取。', 'No cached model catalog yet; click detect to fetch.')}
                          </div>
                        )}
                        {staleAcpModel && (
                          <div className="dwa-error" role="status" style={{ marginTop: 4 }}>
                            {acp.label('所选模型已失效：宿主已不再提供该模型，请重新选择。', 'The selected model is stale: the host no longer offers it. Pick another one.')}
                          </div>
                        )}
                        {acpProbeError !== undefined && (
                          <div className="dwa-error" role="alert" style={{ marginTop: 4 }}>⚠ {acpProbeError}</div>
                        )}
                      </div>
                      <div className="dwa-preference-controls">
                        <span className="dwa-preference-select-slot">
                          <SearchableSelect
                            acp={acp}
                            label={acp.label('提炼模型', 'Extraction model')}
                            value={mem.extractAcpModel ?? ''}
                            options={acpModelSelectOptions}
                            disabled={saving}
                            onPick={nextModel => {
                              const resolved = reasoningForModel(acpCatalog, nextModel === '' ? undefined : nextModel)
                              const hasLow = (resolved?.efforts ?? []).some(e => e.id === ASSISTANT_MEMORY_RECOMMENDED_EFFORT)
                              void patchMemory({
                                extractAcpModel: nextModel === '' ? null : nextModel,
                                extractAcpEffort: hasLow ? ASSISTANT_MEMORY_RECOMMENDED_EFFORT : null,
                              })
                            }}
                          />
                        </span>
                        {!staleAcpAgent && typeof acp.probeModels === 'function' && (
                          <button
                            type="button"
                            className="dwa-btn dwa-btn-secondary"
                            disabled={acpProbing || saving}
                            onClick={() => { void acp.probeModels(extractAcpAgentId) }}
                          >
                            {acpProbing
                              ? acp.label('检测中…', 'Probing…')
                              : acpProbed
                                ? acp.label('刷新目录', 'Refresh catalog')
                                : acp.label('检测模型', 'Detect models')}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="dwa-preference-row">
                      <div>
                        <div className="dwa-preference-label">{acp.label('提炼思考等级', 'Extraction reasoning effort')}</div>
                        <div className="dwa-preference-copy">
                          {acp.label('推荐选择 low 以降低提炼成本', 'Prefer low to reduce extraction cost')}
                        </div>
                      </div>
                      <select
                        className="dwa-select"
                        aria-label={acp.label('提炼思考等级', 'Extraction reasoning effort')}
                        disabled={saving}
                        value={mem.extractAcpEffort ?? ''}
                        onChange={event => {
                          const nextEffort = event.target.value
                          void patchMemory({ extractAcpEffort: nextEffort === '' ? null : nextEffort })
                        }}
                      >
                        <option value="">{acp.label('跟随模型默认', 'Follow model default')}</option>
                        {mem.extractAcpEffort !== undefined && !acpEffortOptions.some(e => e.id === mem.extractAcpEffort) && (
                          <option value={mem.extractAcpEffort}>
                            {staleAcpEffort ? `${mem.extractAcpEffort}${staleSuffix}` : mem.extractAcpEffort}
                          </option>
                        )}
                        {acpEffortOptions.map(choice => (
                          <option key={choice.id} value={choice.id} title={choice.description}>{choice.label}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}

        <div className="dwa-preference-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div className="dwa-seg" role="group" aria-label={acp.label('记忆作用域', 'Memory scope')}>
              <button
                type="button"
                className={scope === 'global' ? 'is-on' : ''}
                aria-pressed={scope === 'global'}
                disabled={editorSaving}
                onClick={() => setScope('global')}
              >
                {acp.label('全局 (user_profile.md)', 'Global (user_profile.md)')}
              </button>
              <button
                type="button"
                className={scope === 'project' ? 'is-on' : ''}
                aria-pressed={scope === 'project'}
                disabled={editorSaving}
                onClick={() => setScope('project')}
              >
                {acp.label('项目 (project_memory.md)', 'Project (project_memory.md)')}
              </button>
            </div>
            <div style={{ fontSize: 12, opacity: 0.75 }}>
              {formatBytes(draftBytes)}
              {doc?.updatedAt !== undefined ? ` · ${new Date(doc.updatedAt).toLocaleString()}` : ''}
            </div>
          </div>

          {scope === 'project' && (
            <select
              className="dwa-select"
              aria-label={acp.label('选择工作区记忆', 'Select workspace memory')}
              disabled={editorSaving}
              value={selectedWorkspaceId}
              onChange={event => setSelectedWorkspaceId(event.target.value)}
            >
              {workspaceOptions.length === 0 && (
                <option value="">{acp.label('暂无工作区', 'No workspaces')}</option>
              )}
              {workspaceOptions.map(opt => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          )}

          {editorError !== undefined && (
            <div className="dwa-error" role="alert">
              {editorError}
              {conflictDoc !== undefined && (
                <button
                  type="button"
                  className="dwa-btn"
                  style={{ marginLeft: 8 }}
                  onClick={() => {
                    setDoc(conflictDoc)
                    setDraft(conflictDoc.content)
                    setConflictDoc(undefined)
                    setEditorError(undefined)
                  }}
                >
                  {acp.label('加载最新', 'Load latest')}
                </button>
              )}
            </div>
          )}

          {editorWarning !== undefined && (
            <div className="dwa-card dwa-card-warn" role="status">{editorWarning}</div>
          )}

          <textarea
            aria-label={acp.label('记忆内容编辑器', 'Memory content editor')}
            rows={8}
            disabled={editorLoading || editorSaving || (scope === 'project' && selectedWorkspaceId === '')}
            value={draft}
            onChange={event => {
              setDraft(event.target.value)
              setEditorStatus(undefined)
              setEditorWarning(undefined)
              setConfirmClear(false)
            }}
            placeholder={scope === 'global'
              ? acp.label('# 用户偏好与通用约定\n- 使用中文回复…', '# User preferences and conventions\n- Reply concisely…')
              : acp.label('# 项目背景与约定\n- 技术栈、重要目录、测试命令…', '# Project context and conventions\n- Stack, key paths, test commands…')}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              fontFamily: 'var(--ds-font-family-code, ui-monospace, monospace)',
              fontSize: 12,
              lineHeight: 1.5,
              padding: 10,
              borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28))',
              background: 'var(--dsw-alias-bg-base, transparent)',
              color: 'inherit',
              resize: 'vertical',
            }}
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="dwa-btn"
                disabled={editorSaving || editorLoading || overLimit || !dirty || (scope === 'project' && selectedWorkspaceId === '')}
                onClick={() => { void handleSave() }}
              >
                {acp.label('保存', 'Save')}
              </button>
              <button
                type="button"
                className="dwa-btn"
                disabled={editorSaving || editorLoading || !doc?.hasBackup}
                onClick={() => { void handleRestore() }}
              >
                {acp.label('恢复上一版', 'Restore backup')}
              </button>
              <button
                type="button"
                className="dwa-btn"
                disabled={editorSaving || editorLoading || !doc?.exists || doc.bytes === 0}
                onClick={() => { void handleDelete() }}
              >
                {confirmClear
                  ? acp.label('确认清空', 'Confirm clear')
                  : acp.label('清空', 'Clear')}
              </button>
              <button
                type="button"
                className="dwa-btn"
                disabled={editorSaving || editorLoading || (scope === 'project' && selectedWorkspaceId === '')}
                onClick={() => { void loadDoc(scope, selectedWorkspaceId) }}
              >
                {acp.label('刷新', 'Refresh')}
              </button>
            </div>
            <div style={{ fontSize: 12, opacity: overLimit ? 1 : 0.7 }} className={overLimit ? 'dwa-error' : undefined}>
              {overLimit
                ? acp.label('已超过 8 KB 上限，请精简后再保存', 'Exceeds 8 KB limit; trim before saving')
                : (editorStatus ?? '')}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
