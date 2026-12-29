/**
 * The subagent card: the `acp_delegate` tool's deployment-wide parameters —
 * one guidance rung that doubles as the registration switch, and one
 * single-delegation silence window (activity renews it; only silence aborts).
 * The delegation's session permission policy
 * is always auto-answer (there is no knob for it here); the main conversation's
 * approval settings are untouched.
 *
 * The guidance rung is a shared ladder ({@link DELEGATE_GUIDANCE}): every rung
 * the slider offers is a value the host runs. The timeout is a hand-filled
 * MINUTE input (no ladder): the readout prints the exact window in force — an
 * off-grid value is never rounded to a lie — and a commit writes
 * `round(minutes * 60000)` only within [1000, 86400000] ms. Its reset button
 * mirrors the IdleReleaseCard rule: it appears only when the window really
 * overrides the host-reported `defaultTimeoutMs` — an older host half that
 * reports no baseline gets no reset (nothing to invent one from).
 *
 * Writes are immediate RPCs (never an `agent/save` form): the store moves the
 * picked key optimistically, adopts the host answer as the authority, and
 * reverts on a failure. Each row carries its own override fact.
 * The guidance row's hint is per-rung ({@link guidanceHint}): off and on a
 * banner in the warn-box shape (neutral primary-label fact / success-green
 * confirmation); enhanced/force only their own warn boxes.
 *
 * Colors follow constraint 34 through host alias tokens. The host theme has
 * no `state-warning-*` / `state-danger-*` family (verified against the shipped
 * theme): the warning rung uses `state-warn-primary` on `state-warn-tertiary`,
 * the force rung `state-error-primary` on `interactive-bg-hover-danger` — the
 * host's own danger background. Literals sit only in `var()` fallbacks.
 */
import { useEffect, useRef, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { DELEGATE_GUIDANCE, DELEGATE_TIMEOUT_MAX_MS, DELEGATE_TIMEOUT_MIN_MS } from '../../protocol.ts'
import type { AcpDelegateSettings, DelegateGuidance, DelegateSettingKey } from '../../protocol.ts'
import { PillSwitch } from '../skills-mcp-preference.tsx'
import { DOUBAO_CAPABILITY_COPY, isDoubaoCommand } from '../../protocol.ts'
import type { AcpStore, UiState } from '../store.ts'
import { partitionAgents, tickLeft } from './shared.ts'
import { SubagentDefaults } from './subagent-defaults.tsx'
import { BetaBadge } from '../beta-badge.tsx'

/** The guidance rung's label — one formatter, so readout, ticks and notes agree. */
function guidanceText(guidance: DelegateGuidance, acp: AcpStore): string {
  if (guidance === 'off') return acp.label('关闭', 'Off')
  if (guidance === 'on') return acp.label('开启', 'On')
  if (guidance === 'enhanced') return acp.label('引导增强', 'Enhanced')
  return acp.label('强制模式', 'Force')
}

/**
 * The delegation-mode readout for a host that canNOT back a delegation with a
 * real child Session. This is the REMAINING use of the wording: the mode is a
 * host capability fact now (there is no switch to flip), so the only place a
 * user meets it is this degradation notice.
 */
function externalOnlyText(acp: AcpStore): string {
  return acp.label(
    '当前运行环境不支持子会话，委派将以单次任务执行：不显示状态，也无法查看过程。',
    'This environment cannot persist child sessions, so delegations run as one-shot tasks: no status is shown and their progress cannot be opened.',
  )
}

/**
 * `40 分钟` / `1 小时` / `45 秒` — the exact readout, one formatter. Exact at
 * every value: an off-grid window prints its real number (down to the second)
 * instead of rounding to a value it is not.
 */
function delegateTimeoutText(ms: number, acp: AcpStore): string {
  if (ms % 3_600_000 === 0) return acp.label(`${String(ms / 3_600_000)} 小时`, `${String(ms / 3_600_000)}h`)
  if (ms % 60_000 === 0) return acp.label(`${String(ms / 60_000)} 分钟`, `${String(ms / 60_000)}m`)
  return acp.label(`${String(ms / 1000)} 秒`, `${String(ms / 1000)}s`)
}

/**
 * The minute input's display value: `ms / 60000` exactly, with no trailing
 * zeros (JS number-to-string strips them). An off-grid window keeps its exact
 * fractional minutes rather than rounding to a lie.
 */
function minutesText(ms: number): string {
  return String(ms / 60_000)
}

/**
 * The config-file fact worth saying on a row: only when the deployment named
 * a value AND the running value outranks it — otherwise the file's value IS
 * what runs, and naming it would claim a win nobody claimed.
 */
function delegateOverrideNote<K extends DelegateSettingKey>(
  delegate: AcpDelegateSettings,
  key: K,
  text: (value: AcpDelegateSettings[K]) => string,
  acp: AcpStore,
): string | undefined {
  const configured = delegate.configured?.[key]
  if (configured === undefined || configured === delegate[key]) return undefined
  return acp.label(`配置文件要求：${text(configured)}`, `The config file asks for ${text(configured)}.`)
}

/**
 * The guidance row's hint, per rung. `off` and `on` render as the same box
 * shape the per-rung warnings use (`.dwa-deadline-warn`): off a neutral fact
 * in the primary label color on a layer background, on a success-green
 * confirmation that the tool registers next turn. enhanced / force return
 * undefined — their own boxes below are the only note. The TONE is a class
 * (`is-neutral` / `is-success`), not an inline style: the ink pair lives in the
 * stylesheet with every other color (constraint 34).
 */
function guidanceHint(guidance: DelegateGuidance, acp: AcpStore): {
  text: string
  tone: 'neutral' | 'success'
} | undefined {
  if (guidance === 'off') return {
    text: acp.label(
      '子智能体功能关闭，当前NTR不作为原生dsh的子智能体工具',
      'Subagents are off; NTR does not act as a native DSH subagent tool.',
    ),
    tone: 'neutral',
  }
  if (guidance === 'on') return {
    text: acp.label(
      'NTR将作为子智能体工具注册进原生dsh会话中，下一轮对话生效',
      'NTR registers as a subagent tool in native DSH sessions, effective next turn.',
    ),
    tone: 'success',
  }
  return undefined
}

/**
 * The single-delegation silence window as a hand-filled MINUTE input. The display value
 * is the exact `ms / 60000` (no trailing zeros); a commit (blur or Enter) writes
 * `round(minutes * 60000)` only when it lands in [1000, 86400000] ms — an
 * empty, non-numeric or out-of-range draft snaps back to the value in force.
 * The draft re-syncs whenever the authoritative window changes (host answer /
 * reset), so the input never claims a number that is not running.
 */
function DelegateTimeoutInput(props: { ms: number; name: string; onCommit: (ms: number) => void }) {
  const { ms, name, onCommit } = props
  const [draft, setDraft] = useState(() => minutesText(ms))
  useEffect(() => { setDraft(minutesText(ms)) }, [ms])
  const commit = () => {
    const minutes = Number(draft)
    if (draft.trim() === '' || !Number.isFinite(minutes)) { setDraft(minutesText(ms)); return }
    const next = Math.round(minutes * 60_000)
    if (next < DELEGATE_TIMEOUT_MIN_MS || next > DELEGATE_TIMEOUT_MAX_MS || next === ms) { setDraft(minutesText(ms)); return }
    onCommit(next)
  }
  return (
    <input
      className="dwa-input dwa-input-short"
      type="number"
      step="any"
      value={draft}
      aria-label={name}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') commit() }}
    />
  )
}

/**
 * The subagent card. Two rows, one sentence each; the guidance rung carries
 * its per-rung note (enhanced warns, force warns harder) and the availability
 * facts the host reported, so a switch that cannot take effect says so instead
 * of pretending the request header changed. The timeout row offers a reset
 * only when the window really overrides the baseline.
 */
export function SubagentCard(props: { acp: AcpStore; ui: UiState }) {
  const { acp, ui } = props
  const delegate = ui.delegate
  // Older host half: no card rather than a number this browser invented.
  if (delegate === undefined) return null
  const guidanceNote = delegateOverrideNote(delegate, 'guidance', value => guidanceText(value, acp), acp)
  const timeoutNote = delegateOverrideNote(delegate, 'timeoutMs', value => delegateTimeoutText(value, acp), acp)
  const hint = guidanceHint(delegate.guidance, acp)
  // A reset is only honest when something is actually being overridden — the
  // same rule the idle-release card keeps (baseline = host defaultTimeoutMs).
  // An older host half reports no defaultTimeoutMs: there is no baseline to
  // compare against, so no reset appears rather than a fabricated one.
  const overridden = delegate.defaultTimeoutMs !== undefined && delegate.timeoutMs !== delegate.defaultTimeoutMs
  const resetLabel = delegate.configured?.timeoutMs === undefined
    ? acp.label('恢复默认值', 'Restore default')
    : acp.label('恢复配置文件的值', 'Use config file value')
  return (
    <section className="dwa-section">
      <div className="dwa-section-heading">
        <div>
          <h3 className="dwa-section-title">
            {acp.label('子智能体', 'Subagents')}
            <BetaBadge acp={acp} />
          </h3>
          <p className="dwa-section-copy">
            {acp.label('让原生 DSH 会话与 NTR 对话把任务委派给已接入的 ACP agent。', 'Let native DSH sessions and NTR chats delegate tasks to your connected ACP agents.')}
          </p>
        </div>
      </div>
      <div className="dwa-preferences">
        <div className="dwa-preference-block">
          <div className="dwa-preference-label">
            {acp.label('子智能体委派', 'Delegation')}
            <span className="dwa-deadline-value">{guidanceText(delegate.guidance, acp)}</span>
          </div>
          <input
            className="dwa-deadline-range"
            type="range"
            min={0}
            max={DELEGATE_GUIDANCE.length - 1}
            step={1}
            value={DELEGATE_GUIDANCE.indexOf(delegate.guidance)}
            aria-label={acp.label('子智能体委派', 'Delegation')}
            onChange={event => {
              const next = DELEGATE_GUIDANCE[Number(event.target.value)]
              if (next !== undefined && next !== delegate.guidance) void acp.setDelegateSettings({ guidance: next })
            }}
          />
          <div className="dwa-deadline-ticks">
            {DELEGATE_GUIDANCE.map((rung, i) => (
              <span key={rung} style={{ left: tickLeft(i, DELEGATE_GUIDANCE.length) }}>{guidanceText(rung, acp)}</span>
            ))}
          </div>
          {hint !== undefined && (
            <div className={`dwa-deadline-warn is-${hint.tone}`}>{hint.text}</div>
          )}
          {delegate.guidance === 'enhanced' && (
            <div className="dwa-deadline-warn">
              {acp.label(
                '该档位会增强工具描述，引导大模型优先使用本工具；原生 DSH 与 ACP 侧均生效。',
                'This rung strengthens the tool description, steering the model to prefer this tool on both native DSH and ACP surfaces.',
              )}
            </div>
          )}
          {delegate.guidance === 'force' && (
            <div className="dwa-deadline-warn is-danger">
              {acp.label(
                '强制模式会屏蔽 DSH 的原生 subagent 能力；ACP 侧只能增强描述，无法遮蔽对端工具。',
                'Force mode masks DSH’s native subagent tools; on ACP surfaces it can only strengthen the description, not mask the other agent’s tools.',
              )}
            </div>
          )}
          {!delegate.toolAvailable && (
            <div className="dwa-deadline-flag">⚠ {acp.label('宿主未提供工具服务，原生 DSH 侧此开关暂不生效', 'The host offers no tool service; this switch has no effect on the native DSH side yet.')}</div>
          )}
          {!delegate.restrictAvailable && delegate.guidance === 'force' && (
            <div className="dwa-deadline-flag">⚠ {acp.label('宿主未提供工具遮蔽服务，强制模式暂按引导增强生效', 'The host offers no tool masking; force mode acts as enhanced for now.')}</div>
          )}
          {guidanceNote !== undefined && <div className="dwa-deadline-flag">⚠ {guidanceNote}</div>}
          {/*
            The delegation MODE is not a setting: it is decided by host
            capability (session persistence + query), so the card never offers
            a choice here. All that remains visible is the degradation fact —
            on a host without those seams every delegation is the inert
            one-shot shape, and saying so is the only honest thing to print.
          */}
          {delegate.continuableAvailable === false && (
            <div className="dwa-deadline-flag">⚠ {externalOnlyText(acp)}</div>
          )}
        </div>
        <div className="dwa-preference-block">
          {/* Label and value on one line, the hand-filled box opposite it: the
              row reads as "this setting = this value" before the sentence that
              explains when it fires. */}
          <div className="dwa-row-split is-keep-row">
            <div className="dwa-row-main">
              <div className="dwa-preference-label">
                {acp.label('单次时限', 'Time limit')}
                <span className="dwa-deadline-value">{delegateTimeoutText(delegate.timeoutMs, acp)}</span>
              </div>
              <div className="dwa-preference-copy">
                {acp.label(
                  '持续无新产出达到该时长即中止并报错；默认跟随全局，可手填覆盖。',
                  'Aborts and errors after this much silence with no new output; defaults to the global window, hand-fill to override.',
                )}
              </div>
            </div>
            <div className="dwa-row-side">
              <DelegateTimeoutInput
                ms={delegate.timeoutMs}
                name={acp.label('单次时限', 'Time limit')}
                onCommit={ms => void acp.setDelegateSettings({ timeoutMs: ms })}
              />
              <span className="dwa-hint">{acp.label('分钟', 'min')}</span>
            </div>
          </div>
          {timeoutNote !== undefined && <div className="dwa-deadline-flag">⚠ {timeoutNote}</div>}
          {overridden && (
            <div className="dwa-deadline-reset">
              <button type="button" className="dwa-btn dwa-btn-secondary" onClick={() => void acp.resetDelegateSetting('timeoutMs')}>
                {resetLabel}
              </button>
            </div>
          )}
        </div>
      </div>
      {/* In-chat NTR delegation (`dsh-acp-subagents`): per-agent opt-in switches. */}
      <ChatDelegateSection acp={acp} ui={ui} />
      {/* Delegation-only defaults (default agent + per-agent model/effort/mode). */}
      <SubagentDefaults acp={acp} ui={ui} />
    </section>
  )
}

/**
 * Per-agent `allowChatDelegate` switches (`agent/set-chat-delegate`, default off).
 *
 * Lives on the 「子智能体」page beside the worker profiles (`SubagentDefaults`)
 * that `dsh-acp-subagents` consumes, reusing the single-row `PillSwitch` list of
 * 「技能」/「MCP」. Listed in the same order and naming precedence as the 智能体
 * page; hidden when no configured agents exist.
 */
function ChatDelegateSection(props: { acp: AcpStore; ui: UiState }) {
  const { acp, ui } = props
  const inFlightRef = useRef(new Set<string>())
  const { configured } = partitionAgents(ui.detectedAgents, ui.agents)
  const agents = configured.map(({ info }) => ({
    id: info.id,
    name: ui.agents.find(agent => agent.id === info.id)?.title ?? info.currentConfig?.title ?? info.name,
    enabled: info.currentConfig?.allowChatDelegate === true,
    command: info.currentConfig?.command ?? ui.agents.find(agent => agent.id === info.id)?.command ?? info.defaultCommand,
  }))
  if (agents.length === 0) return null

  const toggleAgent = async (agentId: string, checked: boolean): Promise<void> => {
    if (inFlightRef.current.has(agentId)) return
    inFlightRef.current.add(agentId)
    try {
      await acp.setAgentChatDelegate(agentId, checked)
    } catch {
      // The store already rolled back the optimistic value and surfaced `ui.notice`.
    } finally {
      inFlightRef.current.delete(agentId)
    }
  }

  return (
    <div className="dwa-mcp-agents" style={{ marginTop: 28 }}>
      <div className="dwa-section-heading">
        <div style={{ flex: '1 1 0%', minWidth: 0 }}>
          <h4 className="dwa-section-title dwa-subsection-title">
            {acp.label('对话内 ACP 委派', 'In-chat ACP delegation')}
          </h4>
          <p className="dwa-section-copy">
            {acp.label('开启后，可在 NTR 对话中', 'When enabled, the agent can ')}
            <strong>{acp.label('调用其他智能体作为 worker', 'delegate work to other configured agents')}</strong>
            {acp.label('（使用独立进程）。插件会向对应智能体注入名为 dsh-acp-subagents 的 MCP 服务。委派工具随对话建立下发，已在进行的对话不会生效，需新开对话。', ' in NTR chats (isolated processes). The plugin injects the built-in dsh-acp-subagents MCP server into the agent. Delegation tools ship when a chat is created — open chats are not upgraded, start a new one.')}
          </p>
        </div>
        <Tooltip
          label={acp.label(
            '独立于上方的原生 DSH 委派开关，仅作用于 NTR 对话。开启后该智能体的新会话与子智能体均运行在独立进程中，且不支持分支分叉；插件会在对话建立时通过 MCP 清单注入 dsh-acp-subagents（delegate_task / wait_task / send_message / list_agents / interrupt_agent），进程已启动就不会中途补发（重开对话即可）。worker 配置取自下方「子智能体委派配置」。',
            'Independent of the native DSH delegation switch above; applies to NTR chats only. Enabled agents use isolated processes for new chats and spawned subagents (forking is disabled). At chat creation the plugin injects dsh-acp-subagents into the MCP list (delegate_task / wait_task / send_message / list_agents / interrupt_agent); an already-running process never gains it mid-chat (reopen the chat instead). Worker profiles come from "Agent delegation" below.',
          )}
          side="top"
        >
          <button
            type="button"
            className="dwa-info-btn"
            aria-label={acp.label('关于对话内 ACP 委派', 'About in-chat ACP delegation')}
          >
            i
          </button>
        </Tooltip>
      </div>
      <div className="dwa-skills-agents">
        {agents.map(agent => {
          // In-chat delegation injects the `dsh-acp-subagents` MCP server;
          // Doubao fails `session/new` on any non-empty MCP list, so its
          // switch is locked off and explained inline.
          const locked = isDoubaoCommand({ command: agent.command })
          return (
            <div key={agent.id} className="dwa-preference-row">
              <span className="dwa-preference-label" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {agent.name}
                {locked && (
                  <span className="dwa-lock-note" title={acp.label(DOUBAO_CAPABILITY_COPY.chatDelegate.zh, DOUBAO_CAPABILITY_COPY.chatDelegate.en)}>
                    {acp.label(DOUBAO_CAPABILITY_COPY.chatDelegate.zh, DOUBAO_CAPABILITY_COPY.chatDelegate.en)}
                  </span>
                )}
              </span>
              <span className="dwa-skills-row-control">
                <PillSwitch
                  checked={locked ? false : agent.enabled}
                  disabled={locked}
                  title={locked ? acp.label(DOUBAO_CAPABILITY_COPY.chatDelegate.zh, DOUBAO_CAPABILITY_COPY.chatDelegate.en) : undefined}
                  label={acp.label(
                    `允许 ${agent.name} 在对话中委派子智能体`,
                    `Allow ${agent.name} to delegate subagents in chat`,
                  )}
                  onChange={checked => void toggleAgent(agent.id, checked)}
                />
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
