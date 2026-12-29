/**
 * Context compaction, warm-cache shadow summary, and cold-wake cost settings
 * mounted inside `AssistantSettingsTab`. Common knobs stay visible while
 * fine-grained cache/timer thresholds live inside a collapsed `<details>` block.
 */
import { useEffect, useRef, useState } from 'react'
import type { AssistantSettings, AssistantSettingsPatch } from '../protocol/assistant.ts'
import {
  ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS,
  ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS,
  ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO,
  ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS,
  ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO,
  ASSISTANT_CONTEXT_SOFT_CAP_PRESETS,
  resolveAssistantContextSettings,
  type AssistantColdWakePolicy,
  type AssistantContextSettingsPatch,
} from '../protocol/assistant-context.ts'
import type { AcpStore } from './store.ts'

export interface AssistantContextSettingsProps {
  acp: AcpStore
  settings: AssistantSettings
  saving: boolean
  patch: (next: AssistantSettingsPatch) => Promise<boolean>
}

export function AssistantContextSettings({ acp, settings, saving, patch }: AssistantContextSettingsProps) {
  const ctx = resolveAssistantContextSettings(settings.context)
  const [softCapDraft, setSoftCapDraft] = useState(String(ctx.softCapTokens))
  const [ratioPctDraft, setRatioPctDraft] = useState(String(Math.round(ctx.triggerRatio * 100)))
  const [shadowMinDraft, setShadowMinDraft] = useState(String(ctx.shadowSummaryMinTokens))
  const [shadowIdleMinDraft, setShadowIdleMinDraft] = useState(String(Math.round(ctx.shadowSummaryIdleMs / 60_000)))
  const [cacheMinDraft, setCacheMinDraft] = useState(String(Math.round(ctx.cacheWindowMs / 60_000)))
  const lastCommittedRef = useRef<Record<string, number>>({})
  const softCapRef = useRef(ctx.softCapTokens)
  softCapRef.current = ctx.softCapTokens
  const softCapSeqRef = useRef(0)

  const patchCtx = (next: AssistantContextSettingsPatch): Promise<boolean> => patch({ context: next })

  useEffect(() => {
    softCapSeqRef.current += 1
    setSoftCapDraft(String(ctx.softCapTokens))
    lastCommittedRef.current.softCap = ctx.softCapTokens
  }, [ctx.softCapTokens])
  useEffect(() => {
    const pct = Math.round(ctx.triggerRatio * 100)
    setRatioPctDraft(String(pct))
    lastCommittedRef.current.ratioPct = pct
  }, [ctx.triggerRatio])
  useEffect(() => {
    setShadowMinDraft(String(ctx.shadowSummaryMinTokens))
    lastCommittedRef.current.shadowMin = ctx.shadowSummaryMinTokens
  }, [ctx.shadowSummaryMinTokens])
  useEffect(() => {
    const mins = Math.round(ctx.shadowSummaryIdleMs / 60_000)
    setShadowIdleMinDraft(String(mins))
    lastCommittedRef.current.shadowIdleMin = mins
  }, [ctx.shadowSummaryIdleMs])
  useEffect(() => {
    const mins = Math.round(ctx.cacheWindowMs / 60_000)
    setCacheMinDraft(String(mins))
    lastCommittedRef.current.cacheMin = mins
  }, [ctx.cacheWindowMs])

  const commitInt = (
    key: string,
    raw: string,
    min: number,
    max: number,
    fallback: number,
    apply: (value: number) => void,
    reset: (value: string) => void,
    allowZero = false,
  ): void => {
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed)) {
      reset(String(fallback))
      return
    }
    const clamped = allowZero && parsed <= 0 ? 0 : Math.min(max, Math.max(min, parsed))
    reset(String(clamped))
    const prev = lastCommittedRef.current[key] ?? fallback
    if (clamped !== prev) {
      lastCommittedRef.current[key] = clamped
      apply(clamped)
    }
  }

  const applySoftCapPreset = (tokens: number): void => {
    const seq = ++softCapSeqRef.current
    setSoftCapDraft(String(tokens))
    lastCommittedRef.current.softCap = tokens
    if (ctx.softCapTokens !== tokens) {
      void patchCtx({ softCapTokens: tokens }).then(ok => {
        if (!ok && seq === softCapSeqRef.current) {
          setSoftCapDraft(String(softCapRef.current))
          lastCommittedRef.current.softCap = softCapRef.current
        }
      })
    }
  }

  return (
    <div style={{ marginTop: 20 }}>
      <div className="dwa-section-heading" style={{ marginBottom: 8 }}>
        <div>
          <h4 className="dwa-section-title" style={{ fontSize: 14 }}>
            {acp.label('上下文与成本控制', 'Context & cost control')}
          </h4>
          <p className="dwa-section-copy">
            {acp.label(
              '按「模型可用窗口比例」与「单会话成本软上限」双水位压缩，并在缓存过期前打备用影子摘要。',
              'Compacts using min(model window ratio, soft token cap) and prepares warm-cache shadow summaries before expiry.',
            )}
          </p>
        </div>
      </div>

      <div className="dwa-preferences">
        <div className="dwa-preference-row is-stack">
          <div className="ntr-asst-softcap-head">
            <div>
              <div className="dwa-preference-label">{acp.label('单会话成本软上限 (tokens)', 'Session token soft cap')}</div>
              <div className="dwa-preference-copy">
                {acp.label(
                  `默认 ${String(ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS)}（设 0 不限制，或至少 ${String(ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS)}）`,
                  `Default ${String(ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS)} (0 disables cap, or at least ${String(ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS)})`,
                )}
              </div>
            </div>
            <input
              type="number"
              className="ntr-asst-select"
              style={{ width: 120 }}
              aria-label={acp.label('单会话成本软上限', 'Session token soft cap')}
              min={0}
              max={ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS}
              step={1000}
              disabled={saving}
              value={softCapDraft}
              onChange={event => setSoftCapDraft(event.target.value)}
              onBlur={() => commitInt('softCap', softCapDraft, ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS, ctx.softCapTokens, v => { softCapSeqRef.current += 1; void patchCtx({ softCapTokens: v }) }, setSoftCapDraft, true)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitInt('softCap', softCapDraft, ASSISTANT_CONTEXT_MIN_POSITIVE_SOFT_CAP_TOKENS, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS, ctx.softCapTokens, v => { softCapSeqRef.current += 1; void patchCtx({ softCapTokens: v }) }, setSoftCapDraft, true)
                }
              }}
            />
          </div>
          <div className="ntr-asst-preset-row" role="group" aria-label={acp.label('单会话成本软上限预设', 'Session token soft cap presets')}>
            {ASSISTANT_CONTEXT_SOFT_CAP_PRESETS.map(preset => {
              const active = ctx.softCapTokens === preset.tokens
              return (
                <button
                  key={preset.tokens}
                  type="button"
                  className={active ? 'ntr-asst-preset-btn is-on' : 'ntr-asst-preset-btn'}
                  aria-pressed={active}
                  disabled={saving}
                  onMouseDown={event => { event.preventDefault() }}
                  onClick={() => applySoftCapPreset(preset.tokens)}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="dwa-preference-row">
          <div>
            <div className="dwa-preference-label">{acp.label('冷唤醒策略', 'Cold-wake policy')}</div>
            <div className="dwa-preference-copy">
              {acp.label('长对话离开超过缓存窗口后回来发送消息时的默认行为', 'What to do when resuming a long session after prompt cache expires')}
            </div>
          </div>
          <div className="dwa-seg" role="group" aria-label={acp.label('冷唤醒策略', 'Cold-wake policy')}>
            {(
              [
                ['ask', acp.label('先问我', 'Ask me')],
                ['auto_summary', acp.label('自动用摘要', 'Auto summary')],
                ['direct', acp.label('直接继续', 'Direct')],
              ] as ReadonlyArray<[AssistantColdWakePolicy, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={ctx.coldWakePolicy === mode ? 'is-on' : ''}
                aria-pressed={ctx.coldWakePolicy === mode}
                disabled={saving}
                onClick={() => { if (ctx.coldWakePolicy !== mode) void patchCtx({ coldWakePolicy: mode }) }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <details style={{ marginTop: 4 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, opacity: 0.8, padding: '6px 0' }}>
            {acp.label('高级成本与缓存选项', 'Advanced cost & cache options')}
          </summary>
          <div
            style={{
              marginTop: 4,
              paddingLeft: 12,
              borderLeft: '2px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22))',
            }}
          >

          <div className="dwa-preference-row">
            <div>
              <div className="dwa-preference-label">{acp.label('窗口触发比例 (%)', 'Window trigger ratio (%)')}</div>
              <div className="dwa-preference-copy">
                {acp.label('占模型可用预算（扣除预留后）的百分比，默认 80%', 'Percent of available model budget after reserves (default 80%)')}
              </div>
            </div>
            <input
              type="number"
              className="ntr-asst-select"
              style={{ width: 90 }}
              aria-label={acp.label('窗口触发比例 (%)', 'Window trigger ratio (%)')}
              min={Math.round(ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO * 100)}
              max={Math.round(ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO * 100)}
              disabled={saving}
              value={ratioPctDraft}
              onChange={event => setRatioPctDraft(event.target.value)}
              onBlur={() => commitInt(
                'ratioPct',
                ratioPctDraft,
                Math.round(ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO * 100),
                Math.round(ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO * 100),
                Math.round(ctx.triggerRatio * 100),
                v => { void patchCtx({ triggerRatio: v / 100 }) },
                setRatioPctDraft,
              )}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitInt(
                    'ratioPct',
                    ratioPctDraft,
                    Math.round(ASSISTANT_CONTEXT_MIN_TRIGGER_RATIO * 100),
                    Math.round(ASSISTANT_CONTEXT_MAX_TRIGGER_RATIO * 100),
                    Math.round(ctx.triggerRatio * 100),
                    v => { void patchCtx({ triggerRatio: v / 100 }) },
                    setRatioPctDraft,
                  )
                }
              }}
            />
          </div>

          <div className="dwa-preference-row">
            <div>
              <div className="dwa-preference-label">{acp.label('热缓存影子摘要', 'Warm-cache shadow summary')}</div>
              <div className="dwa-preference-copy">
                {acp.label('在缓存过期前提前准备备用摘要，不删热缓存原文（仅原生通道）', 'Pre-builds a backup summary before cache expires without mutating warm history (native channel only)')}
              </div>
            </div>
            <div className="dwa-seg" role="group" aria-label={acp.label('热缓存影子摘要', 'Warm-cache shadow summary')}>
              <button
                type="button"
                className={ctx.shadowSummaryEnabled ? 'is-on' : ''}
                aria-pressed={ctx.shadowSummaryEnabled}
                disabled={saving}
                onClick={() => { if (!ctx.shadowSummaryEnabled) void patchCtx({ shadowSummaryEnabled: true }) }}
              >
                {acp.label('开启', 'On')}
              </button>
              <button
                type="button"
                className={!ctx.shadowSummaryEnabled ? 'is-on' : ''}
                aria-pressed={!ctx.shadowSummaryEnabled}
                disabled={saving}
                onClick={() => { if (ctx.shadowSummaryEnabled) void patchCtx({ shadowSummaryEnabled: false }) }}
              >
                {acp.label('关闭', 'Off')}
              </button>
            </div>
          </div>

          <div className="dwa-preference-row">
            <div>
              <div className="dwa-preference-label">{acp.label('影子摘要触发阈值', 'Shadow summary thresholds')}</div>
              <div className="dwa-preference-copy">
                {acp.label('达到最小 token 数且回合后空闲指定分钟数时生成', 'Generated when history reaches min tokens and stays idle for the configured minutes')}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap' }}>
                <input
                  type="number"
                  className="ntr-asst-select"
                  style={{ width: 96 }}
                  aria-label={acp.label('影子摘要最小 token 数', 'Shadow summary minimum tokens')}
                  min={4_000}
                  max={ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS}
                  step={1000}
                  disabled={saving}
                  value={shadowMinDraft}
                  onChange={event => setShadowMinDraft(event.target.value)}
                  onBlur={() => commitInt('shadowMin', shadowMinDraft, 4_000, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS, ctx.shadowSummaryMinTokens, v => { void patchCtx({ shadowSummaryMinTokens: v }) }, setShadowMinDraft)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitInt('shadowMin', shadowMinDraft, 4_000, ASSISTANT_CONTEXT_MAX_SOFT_CAP_TOKENS, ctx.shadowSummaryMinTokens, v => { void patchCtx({ shadowSummaryMinTokens: v }) }, setShadowMinDraft)
                    }
                  }}
                />
                {acp.label('tokens', 'tokens')}
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap' }}>
                {acp.label('空闲', 'idle')}
                <input
                  type="number"
                  className="ntr-asst-select"
                  style={{ width: 64 }}
                  aria-label={acp.label('影子摘要空闲分钟数', 'Shadow summary idle minutes')}
                  min={1}
                  max={60}
                  disabled={saving}
                  value={shadowIdleMinDraft}
                  onChange={event => setShadowIdleMinDraft(event.target.value)}
                  onBlur={() => commitInt('shadowIdleMin', shadowIdleMinDraft, 1, 60, Math.round(ctx.shadowSummaryIdleMs / 60_000), v => { void patchCtx({ shadowSummaryIdleMs: v * 60_000 }) }, setShadowIdleMinDraft)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitInt('shadowIdleMin', shadowIdleMinDraft, 1, 60, Math.round(ctx.shadowSummaryIdleMs / 60_000), v => { void patchCtx({ shadowSummaryIdleMs: v * 60_000 }) }, setShadowIdleMinDraft)
                    }
                  }}
                />
                {acp.label('分钟', 'min')}
              </label>
            </div>
          </div>

          <div className="dwa-preference-row">
            <div>
              <div className="dwa-preference-label">{acp.label('缓存过期判定 (分钟)', 'Cache expiry window (min)')}</div>
              <div className="dwa-preference-copy">
                {acp.label('默认 10 分钟（使用 1 小时扩展缓存档位时可调大至 60）', 'Default 10 min (raise to 60 if using 1-hour extended cache TTL)')}
              </div>
            </div>
            <input
              type="number"
              className="ntr-asst-select"
              style={{ width: 80 }}
              aria-label={acp.label('缓存过期判定 (分钟)', 'Cache expiry window (min)')}
              min={1}
              max={1440}
              disabled={saving}
              value={cacheMinDraft}
              onChange={event => setCacheMinDraft(event.target.value)}
              onBlur={() => commitInt('cacheMin', cacheMinDraft, 1, 1440, Math.round(ctx.cacheWindowMs / 60_000), v => { void patchCtx({ cacheWindowMs: v * 60_000 }) }, setCacheMinDraft)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitInt('cacheMin', cacheMinDraft, 1, 1440, Math.round(ctx.cacheWindowMs / 60_000), v => { void patchCtx({ cacheWindowMs: v * 60_000 }) }, setCacheMinDraft)
                }
              }}
            />
          </div>
          </div>
        </details>
      </div>
    </div>
  )
}
