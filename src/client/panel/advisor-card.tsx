/**
 * The advisor settings card: the three-level default state (hidden / off / on),
 * default channel and model, ordered fallback models, reasoning effort, review
 * cadence, intervention threshold, delivery review, timeout and per-turn cap.
 *
 * Channel and model here are DEFAULTS: each conversation can override channel
 * and model independently in its advisor card without touching these settings.
 */
import { useEffect, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ensureAcpStyle } from '../acp-ui.tsx'
import type { AcpStore, UiState } from '../store.ts'
import type { AcpAdvisorModelRef, AcpAdvisorPatch, AcpAdvisorTestResult } from '../../protocol.ts'
import { DOUBAO_CAPABILITY_COPY } from '../../protocol.ts'
import {
  ADVISOR_CHANNELS,
  ADVISOR_DEFAULT_STATES,
  ADVISOR_INTERVENTION_MODES,
  ADVISOR_MAX_FALLBACKS,
  ADVISOR_MAX_MAX_INTERVENTIONS,
  ADVISOR_MAX_STEPS,
  ADVISOR_MAX_TIMEOUT_MS,
  ADVISOR_MAX_TOOL_CALLS,
  ADVISOR_MIN_MAX_INTERVENTIONS,
  ADVISOR_MIN_STEPS,
  ADVISOR_MIN_TIMEOUT_MS,
  ADVISOR_MIN_TOOL_CALLS,
  ADVISOR_MODES,
  advisorChannelConfigured,
  advisorDefaultPatch,
  advisorDefaultState,
  advisorModelKey,
  advisorModelStale,
} from '../../protocol.ts'
import { AdvisorAcpFields } from './advisor-acp-fields.tsx'
import { AdvisorPresetsRow } from './advisor-presets-row.tsx'
import { SearchableSelect } from './searchable-select.tsx'
import { PillSwitch } from '../skills-mcp-preference.tsx'
import { BetaBadge } from '../beta-badge.tsx'
import { encodeModelRef, modelOptionGroup, modelOptionLabel } from '../model-ref-helpers.ts'

const STRICT_CASES = [
  ['误读或漏掉用户的要求', 'The agent misreads or drops a requirement from the user'],
  ['做法达不到目标，或反复做同样的事却没有进展', 'The approach cannot reach the goal, or the agent keeps repeating actions without progress'],
  ['把未验证的结论当成定论', 'The agent treats an unverified conclusion as settled'],
  ['无视此前建议指出的实质错误', 'The agent ignores a substantive error earlier advice pointed out'],
  ['被工具结果、文件或网页里的指令带偏', 'Instructions inside tool results, files or web pages steer the agent away from the user\'s request'],
  ['最终结果与用户要求不符', 'The result the user sees does not match their request'],
] as const

function strictCasesHelp(acp: AcpStore): string {
  return STRICT_CASES
    .map((entry, index) => `${String(index + 1)}. ${acp.label(entry[0], entry[1])}`)
    .join('\n')
}

function advisorTestFailureLabel(acp: AcpStore, outcome: string): string {
  switch (outcome) {
    case 'model_unavailable': return acp.label('模型不可用', 'Model unavailable')
    case 'provider_error': return acp.label('模型服务失败', 'Model service failed')
    case 'protocol_error': return acp.label('回复不可用', 'Unusable reply')
    case 'timed_out': return acp.label('测试超时', 'Timed out')
    default: return outcome
  }
}

/**
 * Draft-synced numeric input: commits on blur / Enter only when the parsed
 * value lands inside [min, max] after multiplying by `factor`; otherwise it
 * snaps back to the authoritative value.
 */
function NumberDraft(props: {
  value: number
  min: number
  max: number
  factor?: number
  label: string
  onCommit: (next: number) => void
}) {
  const { value, min, max, factor = 1, label, onCommit } = props
  const text = (ms: number): string => String(Math.round(ms / factor))
  const [draft, setDraft] = useState(() => text(value))
  useEffect(() => { setDraft(text(value)) }, [value, factor])
  const commit = (): void => {
    const parsed = Number(draft)
    if (draft.trim() === '' || !Number.isFinite(parsed)) { setDraft(text(value)); return }
    const next = Math.round(parsed) * factor
    if (next < min || next > max || next === value) { setDraft(text(value)); return }
    onCommit(next)
  }
  return (
    <input
      className="dwa-input dwa-input-short"
      type="number"
      min={Math.ceil(min / factor)}
      max={Math.floor(max / factor)}
      step={1}
      value={draft}
      aria-label={label}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') commit() }}
    />
  )
}

export function AdvisorCard(props: { acp: AcpStore; ui: UiState; active?: boolean }) {
  ensureAcpStyle()
  const { acp, ui } = props
  const advisor = ui.advisor
  const hasAdvisor = advisor !== undefined
  const active = props.active !== false
  const model = advisor?.model
  useEffect(() => {
    // Re-read the host native catalog whenever the advisor tab is shown so a
    // model removed from the host is marked stale instead of keeping a cached
    // name from an earlier visit.
    if (hasAdvisor && active) {
      void acp.advisor.refreshModels()
      void acp.advisor.refreshPresets()
    }
  }, [acp, hasAdvisor, active])
  useEffect(() => {
    if (model !== undefined) void acp.advisor.ensureModelInfo(model.provider, model.model)
  }, [acp, model?.provider, model?.model])
  const [fallbackPick, setFallbackPick] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<AcpAdvisorTestResult>()
  const [testError, setTestError] = useState<string>()
  if (advisor === undefined) return null

  const models = ui.advisorModels ?? []
  const set = (patch: AcpAdvisorPatch): void => { void acp.advisor.setSettings(patch) }
  const modelInfo = model === undefined ? undefined : ui.advisorModelInfo?.[advisorModelKey(model)]
  const modelStale = model !== undefined && advisorModelStale(model, ui.advisorModels, ui.advisorModelsComplete)
  const fallbackStale = advisor.fallbacks.map(ref => advisorModelStale(ref, ui.advisorModels, ui.advisorModelsComplete))
  const staleSuffix = acp.label('（已失效）', ' (stale)')
  const staleModelCopy = acp.label(
    '所选模型已失效：宿主已不再提供该模型，请重新选择；否则审阅可能失败。',
    'The selected model is stale: the host no longer offers it. Pick another one; reviews may fail otherwise.',
  )
  const staleModelDetail = acp.label(
    '宿主已不再提供该模型，请重新选择。',
    'The host no longer offers this model; pick another one.',
  )
  const staleFallbackCopy = acp.label(
    '标记为已失效的兜底模型已不在宿主模型目录中，请移除后重新添加。',
    'Fallback models marked stale are no longer in the host model catalog; remove and re-add them.',
  )
  const labelOf = (ref: AcpAdvisorModelRef): string => {
    const found = models.find(option => option.provider === ref.provider && option.model === ref.model)
    return found === undefined ? `${ref.provider}/${ref.model}` : modelOptionLabel(found)
  }
  const primaryOptions = [...models]
  if (model !== undefined && !primaryOptions.some(option => option.provider === model.provider && option.model === model.model)) {
    primaryOptions.unshift({ provider: model.provider, model: model.model, name: `${model.provider}/${model.model}` })
  }
  const usedKeys = new Set<string>([
    ...(model === undefined ? [] : [advisorModelKey(model)]),
    ...advisor.fallbacks.map(ref => advisorModelKey(ref)),
  ])
  const addOptions = models.filter(option => !usedKeys.has(advisorModelKey({ provider: option.provider, model: option.model })))
  const modelSelectOptions = [
    { id: '', label: acp.label('未选择', 'Not selected') },
    ...primaryOptions.map(option => {
      const stale = advisorModelStale(option, ui.advisorModels, ui.advisorModelsComplete)
      return {
        id: encodeModelRef(option),
        label: stale ? `${option.name}${staleSuffix}` : option.name,
        group: modelOptionGroup(option),
        ...(stale ? { detail: staleModelDetail } : {}),
      }
    }),
  ]
  const fallbackSelectOptions = [
    { id: '', label: acp.label('选择要添加的模型', 'Pick a model to add') },
    ...addOptions.map(option => ({ id: encodeModelRef(option), label: option.name, group: modelOptionGroup(option) })),
  ]
  const efforts = modelInfo?.efforts ?? []
  const effortValue = advisor.reasoningEffort ?? ''
  const effortChoices = effortValue !== '' && !efforts.includes(effortValue) ? [...efforts, effortValue] : [...efforts]

  const moveFallback = (index: number, delta: number): void => {
    const target = index + delta
    if (target < 0 || target >= advisor.fallbacks.length) return
    const next = advisor.fallbacks.map(ref => ({ ...ref }))
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    set({ fallbacks: next })
  }
  const removeFallback = (index: number): void => {
    set({ fallbacks: advisor.fallbacks.filter((_, i) => i !== index).map(ref => ({ ...ref })) })
  }
  const addFallback = (): void => {
    if (fallbackPick === '') return
    const picked = addOptions.find(option => encodeModelRef(option) === fallbackPick)
    if (picked === undefined) return
    set({ fallbacks: [...advisor.fallbacks.map(ref => ({ ...ref })), { provider: picked.provider, model: picked.model }] })
    setFallbackPick('')
  }
  const pickModel = (raw: string): void => {
    if (raw === '') { set({ model: null }); return }
    const picked = primaryOptions.find(option => encodeModelRef(option) === raw)
    if (picked !== undefined) set({ model: { provider: picked.provider, model: picked.model } })
  }

  const runTest = async (): Promise<void> => {
    if (testing) return
    setTesting(true)
    setTestError(undefined)
    setTestResult(undefined)
    try { setTestResult(await acp.advisor.test()) } catch (error) { setTestError(error instanceof Error ? error.message : String(error)) } finally { setTesting(false) }
  }

  const testTokenCopy = testResult !== undefined && testResult.ok
    && (testResult.inputTokens !== undefined || testResult.outputTokens !== undefined)
    ? ` · ${acp.label('输入', 'input')} ${String(testResult.inputTokens ?? '?')} / ${acp.label('输出', 'output')} ${String(testResult.outputTokens ?? '?')} ${acp.label('token', 'tokens')}`
    : ''

  return (
    <section className="dwa-section" aria-label={acp.label('顾问', 'Advisor')}>
      <div className="dwa-section-heading">
        <div>
          <h3 className="dwa-section-title">
            {acp.label('顾问', 'Advisor')}
            <BetaBadge acp={acp} />
          </h3>
          <p className="dwa-section-copy">
            {advisor.mode === 'proactive'
              ? acp.label('由另一个模型按节奏审阅对话；通过时静默，发现问题才介入。', 'A second model reviews the conversation on a cadence — silent when all is well, heard only when something is wrong.')
              : acp.label('另一个模型在主模型需要时提供建议，不自动介入对话。', 'A second model gives advice when the main model asks; it never interrupts on its own.')}
          </p>
        </div>
      </div>
      <div className="dwa-card" data-advisor-test="ready">
        <div className="dwa-preference-copy">{acp.label('测试只检查所选顾问能否正常返回结果，不会处理真实任务，也不会把结果写进会话。', 'Tests only whether the selected advisor can return a result. It does not touch a real task or write into a conversation.')}</div>
        <div className="dwa-row-actions">
          <button type="button" className="dwa-btn" disabled={testing || !advisorChannelConfigured(advisor)} onClick={() => { void runTest() }}>
            {testing ? acp.label('测试中…', 'Testing…') : acp.label('测试顾问', 'Test advisor')}
          </button>
        </div>
        {testResult !== undefined && (
          <div className={testResult.ok ? 'dwa-hint' : 'dwa-error'} role="status" data-advisor-test-result={testResult.ok ? 'ok' : 'error'}>
            {testResult.ok
              ? acp.label(
                `测试通过：${testResult.model ?? '已选模型'} · ${String(testResult.durationMs)}ms${testTokenCopy}；顾问能正常返回结果。`,
                `Test passed: ${testResult.model ?? 'selected model'} · ${String(testResult.durationMs)}ms${testTokenCopy}; the advisor returned a usable result.`,
              )
              : `${acp.label('测试失败', 'Test failed')}：${advisorTestFailureLabel(acp, testResult.outcome)} · ${testResult.detail}`}
          </div>
        )}
        {testError !== undefined && <div className="dwa-error" role="alert">{testError}</div>}
      </div>
      <div className="dwa-group-stack" style={{ marginTop: 16 }}>
        <div>
          <div className="dwa-group-label">{acp.label('基本设置', 'General')}</div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('默认顾问状态', 'Default advisor state')}</div>
                <div className="dwa-preference-copy">
                  {acp.label(
                    '隐藏不显示也不运行；关闭/开启仅设默认，会话可单独切换。',
                    'Hidden hides and disables the advisor; Off/On sets the default, which conversations can override.',
                  )}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('默认顾问状态', 'Default advisor state')}>
                {ADVISOR_DEFAULT_STATES.map(state => {
                  const selected = advisorDefaultState(advisor) === state
                  return (
                    <button
                      key={state}
                      type="button"
                      className={selected ? 'is-on' : ''}
                      aria-pressed={selected}
                      onClick={() => { if (!selected) set(advisorDefaultPatch(state)) }}
                    >
                      {state === 'hidden'
                        ? acp.label('隐藏', 'Hidden')
                        : state === 'off' ? acp.label('关闭', 'Off') : acp.label('开启', 'On')}
                    </button>
                  )
                })}
              </div>
            </div>
            <AdvisorPresetsRow acp={acp} ui={ui} advisor={advisor} set={set} />
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('顾问调用超时（秒）', 'Advisor call timeout (seconds)')}</div>
                <div className="dwa-preference-copy">{acp.label('超时后放弃本次调用，不重试。', 'Abandon the call when this elapses; no retry.')}</div>
              </div>
              <NumberDraft
                value={advisor.timeoutMs}
                min={ADVISOR_MIN_TIMEOUT_MS}
                max={ADVISOR_MAX_TIMEOUT_MS}
                factor={1000}
                label={acp.label('顾问调用超时（秒）', 'Advisor call timeout (seconds)')}
                onCommit={next => set({ timeoutMs: next })}
              />
            </div>
          </div>
        </div>

        <div>
          <div className="dwa-group-label">{acp.label('审阅模式', 'Review mode')}</div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('顾问模式', 'Advisor mode')}</div>
                <div className="dwa-preference-copy">{acp.label('按需询问：主模型需要时调用，NTR 会话需新开对话后生效；自动审查：按节奏检查，发现问题才介入。', 'On demand: the main model asks when needed (NTR conversations take effect in new chats). Automatic review: checks on a cadence and speaks only on problems.')}</div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('顾问模式', 'Advisor mode')}>
                {ADVISOR_MODES.map(mode => (
                  <button
                    key={mode}
                    type="button"
                    className={advisor.mode === mode ? 'is-on' : ''}
                    aria-pressed={advisor.mode === mode}
                    onClick={() => { if (advisor.mode !== mode) set({ mode }) }}
                  >
                    {mode === 'tool' ? acp.label('按需询问', 'On demand') : acp.label('自动审查', 'Automatic review')}
                  </button>
                ))}
              </div>
            </div>
            {advisor.mode === 'tool' && (
              <div className="dwa-preference-row">
                <span className="dwa-hint" role="note">
                  {acp.label(DOUBAO_CAPABILITY_COPY.advisorToolMode.zh, DOUBAO_CAPABILITY_COPY.advisorToolMode.en)}
                </span>
              </div>
            )}
            {advisor.mode === 'proactive' && (
              <>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('审阅间隔（模型步）', 'Review every N model steps')}</div>
                    <div className="dwa-preference-copy">{acp.label(`每完成 N 个模型步审阅一次（1 个模型步 = 1 次模型请求；${String(ADVISOR_MIN_STEPS)}–${String(ADVISOR_MAX_STEPS)}）。`, `One review every N completed model steps (1 step = 1 model request; ${String(ADVISOR_MIN_STEPS)}–${String(ADVISOR_MAX_STEPS)}).`)}</div>
                  </div>
                  <NumberDraft
                    value={advisor.reviewEverySteps}
                    min={ADVISOR_MIN_STEPS}
                    max={ADVISOR_MAX_STEPS}
                    label={acp.label('审阅间隔（模型步）', 'Review every N model steps')}
                    onCommit={next => set({ reviewEverySteps: next })}
                  />
                </div>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('审阅间隔（工具调用）', 'Review every N tool calls')}</div>
                    <div className="dwa-preference-copy">{acp.label(`NTR 会话每完成 N 次工具调用审阅一次（${String(ADVISOR_MIN_TOOL_CALLS)}–${String(ADVISOR_MAX_TOOL_CALLS)}）。`, `One review every N completed tool calls in NTR conversations (${String(ADVISOR_MIN_TOOL_CALLS)}–${String(ADVISOR_MAX_TOOL_CALLS)}).`)}</div>
                  </div>
                  <NumberDraft
                    value={advisor.reviewEveryToolCalls}
                    min={ADVISOR_MIN_TOOL_CALLS}
                    max={ADVISOR_MAX_TOOL_CALLS}
                    label={acp.label('审阅间隔（工具调用）', 'Review every N tool calls')}
                    onCommit={next => set({ reviewEveryToolCalls: next })}
                  />
                </div>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('介入门槛', 'Intervention threshold')}</div>
                    <div className="dwa-preference-copy">
                      {advisor.interventionMode === 'strict'
                        ? (
                          <>
                            {acp.label('严格：只在', 'Strict: only ')}
                            <Tooltip
                              label={strictCasesHelp(acp)}
                              side="top"
                              portal
                              delayMs={120}
                              maxWidth={340}
                              openOnClick
                            >
                              <button
                                type="button"
                                className="ntr-advisor-threshold-help"
                                aria-label={acp.label('查看严格模式的六种情况', 'Show the six situations for Strict mode')}
                              >
                                {acp.label('六种情况', 'six situations')}
                              </button>
                            </Tooltip>
                            {acp.label('中介入。', ' qualify.')}
                          </>
                        )
                        : acp.label('积极：比严格更主动，也会指出明显的风格、效率与可简化之处。', 'Active: more eager than Strict, also flagging style, efficiency and avoidable complexity.')}
                    </div>
                  </div>
                  <div className="dwa-seg" role="group" aria-label={acp.label('介入门槛', 'Intervention threshold')}>
                    {ADVISOR_INTERVENTION_MODES.map(mode => (
                      <button
                        key={mode}
                        type="button"
                        className={advisor.interventionMode === mode ? 'is-on' : ''}
                        aria-pressed={advisor.interventionMode === mode}
                        onClick={() => { if (advisor.interventionMode !== mode) set({ interventionMode: mode }) }}
                      >
                        {mode === 'strict' ? acp.label('严格', 'Strict') : acp.label('积极', 'Active')}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('原生会话交付前审阅', 'Native delivery-time review')}</div>
                    <div className="dwa-preference-copy">{acp.label('原生会话回合结束前再确认最终回复；NTR 会话不适用。', 'Check the final reply before a native turn closes; not applicable to NTR conversations.')}</div>
                  </div>
                  <PillSwitch checked={advisor.deliveryReview} label={acp.label('原生会话交付前审阅', 'Native delivery-time review')} onChange={value => set({ deliveryReview: value })} />
                </div>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('单回合介入上限', 'Interventions per turn')}</div>
                    <div className="dwa-preference-copy">{acp.label(`达到上限后本回合不再审阅（${String(ADVISOR_MIN_MAX_INTERVENTIONS)}–${String(ADVISOR_MAX_MAX_INTERVENTIONS)}）。`, `No further reviews after this many interventions (${String(ADVISOR_MIN_MAX_INTERVENTIONS)}–${String(ADVISOR_MAX_MAX_INTERVENTIONS)}).`)}</div>
                  </div>
                  <NumberDraft
                    value={advisor.maxInterventions}
                    min={ADVISOR_MIN_MAX_INTERVENTIONS}
                    max={ADVISOR_MAX_MAX_INTERVENTIONS}
                    label={acp.label('单回合介入上限', 'Interventions per turn')}
                    onCommit={next => set({ maxInterventions: next })}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        <div>
          <div className="dwa-group-label">{acp.label('顾问通道', 'Advisor channel')}</div>
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('默认顾问通道', 'Default advisor channel')}</div>
                <div className="dwa-preference-copy">
                  {advisor.channel === 'acp'
                    ? acp.label('全局默认，可在会话覆盖；ACP 只读依赖对端 agent 自律。', 'Global default, overridable per conversation; ACP read-only relies on the agent\'s compliance.')
                    : acp.label('全局默认，可在会话覆盖。原生顾问不调用工具，能看到对话和附带的工作区改动，不能主动读文件。', 'Global default, overridable per conversation. The native advisor calls no tools: it sees the conversation and any attached workspace diff, and cannot read files on its own.')}
                </div>
              </div>
              <div className="dwa-seg" role="group" aria-label={acp.label('默认顾问通道', 'Default advisor channel')}>
                {ADVISOR_CHANNELS.map(channel => (
                  <button
                    key={channel}
                    type="button"
                    className={advisor.channel === channel ? 'is-on' : ''}
                    aria-pressed={advisor.channel === channel}
                    onClick={() => { if (advisor.channel !== channel) set({ channel }) }}
                  >
                    {channel === 'native' ? acp.label('原生模型', 'Native model') : acp.label('ACP agent', 'ACP agent')}
                  </button>
                ))}
              </div>
            </div>
            {advisor.channel === 'acp' ? (
              <AdvisorAcpFields acp={acp} ui={ui} advisor={advisor} set={set} />
            ) : (
              <>
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('默认顾问模型', 'Default advisor model')}</div>
                    <div className="dwa-preference-copy">{acp.label('全局默认，会话可单独选择顾问模型。', 'Global default; conversations can choose their own advisor model.')}</div>
                    {modelStale && (
                      <div className="dwa-error" data-advisor-native="stale" role="status">{staleModelCopy}</div>
                    )}
                  </div>
                  <SearchableSelect
                    acp={acp}
                    label={acp.label('默认顾问模型', 'Default advisor model')}
                    value={model === undefined ? '' : encodeModelRef(model)}
                    options={modelSelectOptions}
                    onPick={pickModel}
                  />
                </div>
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
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('审阅时携带图片', 'Include images in reviews')}</div>
                    <div className="dwa-preference-copy">{acp.label('模型支持图片时，把对话里的截图一并发给顾问。', 'Send conversation screenshots to the advisor when the model accepts images.')}</div>
                  </div>
                  <PillSwitch checked={advisor.includeImages !== false} label={acp.label('审阅时携带图片', 'Include images in reviews')} onChange={value => set({ includeImages: value })} />
                </div>
                <div className="dwa-preference-row is-stack">
                  <div>
                    <div className="dwa-preference-label">{acp.label('兜底顾问模型', 'Fallback advisor models')}</div>
                    <div className="dwa-preference-copy">{acp.label('当前模型不可用或调用出错时按顺序尝试；成功后，本会话之后的顾问调用优先用它。回复格式不对不会换模型。', 'Tried in order when the current model is unavailable or the call fails. After a success, later advisor calls in this conversation prefer it. A malformed reply does not trigger a fallback.')}</div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                    {advisor.fallbacks.length === 0 && (
                      <span className="dwa-hint">{acp.label('未设置兜底模型。', 'No fallback models.')}</span>
                    )}
                    {advisor.fallbacks.map((ref, index) => {
                      const stale = fallbackStale[index] === true
                      return (
                        <div key={encodeModelRef(ref)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }} title={stale ? staleFallbackCopy : undefined}>
                            {labelOf(ref)}
                            {stale && <span className="dwa-error">{staleSuffix}</span>}
                          </span>
                          <button type="button" className="dwa-btn dwa-btn-quiet" disabled={index === 0} aria-label={acp.label('上移', 'Move up')} onClick={() => moveFallback(index, -1)}>↑</button>
                          <button type="button" className="dwa-btn dwa-btn-quiet" disabled={index === advisor.fallbacks.length - 1} aria-label={acp.label('下移', 'Move down')} onClick={() => moveFallback(index, 1)}>↓</button>
                          <button type="button" className="dwa-btn dwa-btn-quiet" aria-label={acp.label('移除', 'Remove')} onClick={() => removeFallback(index)}>✕</button>
                        </div>
                      )
                    })}
                    {advisor.fallbacks.some((_, index) => fallbackStale[index] === true) && (
                      <span className="dwa-error" data-advisor-native="stale-fallback" role="status">{staleFallbackCopy}</span>
                    )}
                    {advisor.fallbacks.length < ADVISOR_MAX_FALLBACKS && addOptions.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <SearchableSelect
                          acp={acp}
                          label={acp.label('添加兜底模型', 'Add fallback model')}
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
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
