/**
 * React surface for ACP: the settings configuration section.
 *
 * Scope is deliberately narrow — this is a CONFIGURATION surface. Runtime
 * interaction lives in the conversation: every permission ask with a chat
 * identity is answered on a card above that conversation's composer
 * (`permission-dock.tsx`). The ledger card here is the cross-session mirror —
 * asks whose conversation is not open, or which have no chat identity at all —
 * and is where those are answered (see `permissionLedgerCard`).
 *
 * Each configured agent is one compact row (status + current model + badges)
 * that expands into the full connection form and model catalog. The row stays
 * mounted and the body toggles `display`, so editing a form and collapsing it
 * never loses the in-progress values.
 * All business state lives in the injected AcpStore.
 *
 * This file is the section's entry component and its public surface; the
 * clusters it renders live in `panel/` (styles / shared / form / one file per
 * card), and everything the rest of the bundle imports from `panel.tsx` is
 * re-exported at the bottom so no import site had to move.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { LOG_MAX_ENTRIES } from './store.ts'
import type { AcpStore } from './store.ts'
import type { DetectedAgentInfo } from '../protocol.ts'
import { pluginRepoUrl } from '../protocol.ts'
import { openAcpSettingsDialog } from './acp-ui.tsx'
import type { AcpSettingsPage } from './acp-ui.tsx'
import { AddWizard } from './panel/add-wizard.tsx'
import { AdvisorCard } from './panel/advisor-card.tsx'
import { AssistantSettingsTab } from './assistant-settings-tab.tsx'
import { ApprovalDeadlinesCard } from './panel/approval-deadlines-card.tsx'
import { AgentRow } from './panel/agent-row.tsx'
import { NtrBrandMark } from './panel/brand-mark.tsx'
import { DiagnosticsCard } from './panel/diagnostics-card.tsx'
import { FeedbackDialog } from './panel/feedback-dialog.tsx'
import { ReloadPluginButton } from './panel/reload-plugin-button.tsx'
import { IdleReleaseCard } from './panel/idle-release-card.tsx'
import { NativeSessionsPage } from './panel/native-sessions-page.tsx'
import { PermissionMirrorCard } from './panel/permission-mirror.tsx'
import { PluginUpdateBadge, PluginUpdateCard, updateCardVisible } from './panel/plugin-update.tsx'
import { partitionAgents, streamText, useUi } from './panel/shared.ts'
import { ensureStyle } from './panel/styles.ts'
import { SkillsMcpPreference } from './skills-mcp-preference.tsx'
import { SharedMcpPreference } from './shared-mcp-preference.tsx'
import { SubagentCard } from './panel/subagent-card.tsx'
import { HeroBackdropSettings } from './panel/hero-backdrop-settings.tsx'
import { TitlePrefixSettings } from './panel/title-prefix-settings.tsx'
import { SettingsTabs } from './panel/settings-tabs.tsx'
import type { SettingsTabItem } from './panel/settings-tabs.tsx'

interface WithStore {
  acp: AcpStore
  initialPage?: AcpSettingsPage
  openSession?: (sessionId: string) => void
  /** True when already mounted inside the standalone wide `AcpSettingsDialog`. */
  standalone?: boolean
  /** Return from the expanded dialog back to the host settings panel behind it. */
  onCollapse?: () => void
}

function ExpandIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2.5h4v4" vectorEffect="non-scaling-stroke" />
      <path d="M13.5 2.5l-4.25 4.25" vectorEffect="non-scaling-stroke" />
      <path d="M6.5 13.5h-4v-4" vectorEffect="non-scaling-stroke" />
      <path d="M2.5 13.5l4.25-4.25" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function CollapseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 6.5h-4v-4" vectorEffect="non-scaling-stroke" />
      <path d="M9.5 6.5l4-4" vectorEffect="non-scaling-stroke" />
      <path d="M2.5 9.5h4v4" vectorEffect="non-scaling-stroke" />
      <path d="M6.5 9.5l-4 4" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/**
 * Local wall-clock `HH:MM:SS` for one runtime-log line. Hand-built on purpose:
 * `toLocaleTimeString` may drop seconds or pick a 12-hour clock depending on
 * the browser locale, which makes the column ragged and ambiguous.
 */
function logClock(at: number): string {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0'))
    .join(':')
}

export function AcpSettingsSection(props: WithStore) {
  const acp = props.acp
  ensureStyle()
  const ui = useUi(acp)
  const [page, setPage] = useState<AcpSettingsPage>(props.initialPage ?? 'agents')
  const [sessionsEntered, setSessionsEntered] = useState(props.initialPage === 'sessions')
  const [addOpen, setAddOpen] = useState(props.initialPage === 'add')
  const [updateOpen, setUpdateOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const feedbackButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (props.initialPage !== undefined) {
      setPage(props.initialPage)
      if (props.initialPage === 'sessions') setSessionsEntered(true)
      if (props.initialPage === 'add') setAddOpen(true)
    }
  }, [props.initialPage])
  // A turn changes the derived default (`lastUsedAgent`), and the host pushes no
  // frame for it: re-read it on every mount so the「自动选择」hint and the
  // composer chip describe the agent that NOW serves new NTR sessions.
  useEffect(() => {
    void acp.refreshAutoDefault()
  }, [acp])
  // The store throttles this to one registry read per ten minutes, so every
  // remount (both settings entries mount this section) is cheap.
  useEffect(() => {
    void acp.checkPluginUpdate()
  }, [acp])
  // Opening the log is the read receipt. The store does not mutate at zero,
  // so this cannot loop.
  useEffect(() => {
    if (page === 'logs' && ui.logUnread > 0) acp.markLogsRead()
  }, [acp, page, ui.logUnread])
  useEffect(() => {
    if (page === 'mcp') void acp.refreshSharedMcp?.()
  }, [acp, page])
  const { configured, available } = partitionAgents(ui.detectedAgents, ui.agents)
  // The 技能 page lists the same agents the 智能体 page does, in the same order,
  // under the master switch they are narrowed by. The name follows the roster's
  // own precedence (live title → saved definition → preset), so the two pages
  // never spell one agent two ways.
  const agentCommand = (info: DetectedAgentInfo): string =>
    info.currentConfig?.command ?? ui.agents.find(agent => agent.id === info.id)?.command ?? info.defaultCommand
  const skillsAgents = configured.map(({ info }) => ({
    id: info.id,
    name: ui.agents.find(agent => agent.id === info.id)?.title ?? info.currentConfig?.title ?? info.name,
    enabled: info.currentConfig?.skillsMcpEnabled !== false,
    command: agentCommand(info),
  }))
  const sharedMcpAgents = configured.map(({ info }) => ({
    id: info.id,
    name: ui.agents.find(agent => agent.id === info.id)?.title ?? info.currentConfig?.title ?? info.name,
    enabled: info.currentConfig?.sharedMcpEnabled !== false,
    command: agentCommand(info),
  }))
  const rosterAgents = configured.map(({ info }) => ({
    id: info.id,
    name: ui.agents.find(agent => agent.id === info.id)?.title ?? info.currentConfig?.title ?? info.name,
  }))
  const openAdd = (): void => {
    setAddOpen(true)
    setPage('add')
  }
  // Every close path (Escape, Cancel, ✕, mask, successful submit) hands focus
  // back to the trigger that opened the dialog.
  const closeFeedback = useCallback((): void => {
    setFeedbackOpen(false)
    feedbackButtonRef.current?.focus()
  }, [])
  const presetProblem = ui.preset !== undefined && (!ui.preset.installed || ui.preset.problem !== undefined)
  const update = ui.pluginUpdate
  // A source install cannot be replaced by this browser; the version badge
  // says so on hover. Neutral wording: a checkout may be git or not.
  const versionTitle = update?.status === 'source-install'
    ? acp.label('源码或本地安装，无法通过 registry 更新。', 'Source or local install; update it through its own checkout.')
    : undefined
  // The running version is the update entry: every state with a real install
  // report can open the card, including "up to date" (which offers a re-check).
  const versionOpensUpdate = update !== undefined
    && update.status !== 'unsupported'
    && update.status !== 'not-installed'
  const tabItems: SettingsTabItem[] = [
    { id: 'agents', label: acp.label('智能体', 'Agents') },
    ...(ui.sharedMcp !== undefined ? [{ id: 'mcp' as const, label: 'MCP' }] : []),
    { id: 'skills', label: acp.label('技能', 'Skills') },
    ...(ui.approvalDeadlines !== undefined ? [{ id: 'approvals' as const, label: acp.label('审批时限', 'Approval deadlines') }] : []),
    ...(ui.idleRelease !== undefined ? [{ id: 'processes' as const, label: acp.label('进程管理', 'Processes') }] : []),
    ...(ui.delegate !== undefined ? [{ id: 'subagents' as const, label: acp.label('子智能体', 'Subagents') }] : []),
    ...(ui.advisor !== undefined ? [{ id: 'advisor' as const, label: acp.label('顾问', 'Advisor') }] : []),
    ...((ui.assistant !== undefined || page === 'assistant') ? [{ id: 'assistant' as const, label: acp.label('NTR 助理', 'NTR Assistant') }] : []),
    { id: 'sessions', label: acp.label('会话管理', 'Session management') },
    { id: 'appearance', label: acp.label('对话外观', 'Appearance') },
    { id: 'logs', label: acp.label('日志', 'Logs'), dot: ui.logUnread > 0 },
  ]
  const selectPage = (next: AcpSettingsPage): void => {
    if (next === 'sessions') setSessionsEntered(true)
    setPage(next)
  }
  const canExpand = props.standalone !== true && page !== 'add' && !addOpen
  const canCollapse = props.standalone === true && typeof props.onCollapse === 'function'
  const expandLabel = acp.label('在宽窗口中打开', 'Open in wide view')
  const collapseLabel = acp.label('返回设置面板', 'Back to settings panel')
  const expandToDialog = (): void => {
    openAcpSettingsDialog(page, { fromHost: true })
  }

  return (
    <div className="dwa-root">
      <header className="dwa-page-header">
        <div className="dwa-page-heading">
          <h2 className="dwa-page-title" aria-label={acp.label('NTR 设置', 'NTR settings')}>
            <NtrBrandMark />
            {acp.label('NTR 设置', 'NTR settings')}
            {ui.pluginVersion !== undefined && (
              versionOpensUpdate
                ? (
                  <button
                    type="button"
                    className="dwa-badge dwa-version dwa-version-btn"
                    title={versionTitle}
                    aria-expanded={updateOpen}
                    aria-controls="ntr-plugin-update-card"
                    onClick={() => setUpdateOpen(open => !open)}
                  >
                    {`v${ui.pluginVersion}`}
                  </button>
                )
                : <span className="dwa-badge dwa-version" title={versionTitle}>{`v${ui.pluginVersion}`}</span>
            )}
            {update !== undefined && (
              <PluginUpdateBadge
                acp={acp}
                update={update}
                open={updateOpen}
                onToggle={() => setUpdateOpen(open => !open)}
              />
            )}
          </h2>
          <p className="dwa-page-description">
            {acp.label('连接智能体，设置你的对话偏好。', 'Connect agents and set your conversation preferences.')}
          </p>
        </div>
        {(canExpand || canCollapse || (page === 'agents' && configured.length > 0)) && (
          <div className="dwa-page-actions">
            {canExpand && (
              <Tooltip label={expandLabel} side="bottom" align="end" portal>
                <button
                  type="button"
                  className="dwa-btn dwa-expand-btn"
                  aria-label={expandLabel}
                  onClick={expandToDialog}
                >
                  <ExpandIcon />
                </button>
              </Tooltip>
            )}
            {canCollapse && (
              <Tooltip label={collapseLabel} side="bottom" align="end" portal>
                <button
                  type="button"
                  className="dwa-btn dwa-expand-btn"
                  aria-label={collapseLabel}
                  onClick={props.onCollapse}
                >
                  <CollapseIcon />
                </button>
              </Tooltip>
            )}
            {page === 'agents' && configured.length > 0 && (
              <button type="button" className="dwa-btn dwa-btn-primary" onClick={openAdd}>
                {acp.label('添加智能体', 'Add agent')}
              </button>
            )}
          </div>
        )}
      </header>

      {update !== undefined && updateCardVisible(update, updateOpen) && (
        <PluginUpdateCard acp={acp} update={update} onClose={() => setUpdateOpen(false)} />
      )}
      {/* The cross-session mirror; the dock owns the open conversation's asks. */}
      <PermissionMirrorCard acp={acp} ui={ui} />

      {ui.notice !== undefined && (
        <div className="dwa-card dwa-card-warn" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{ui.notice}</span>
          <button type="button" className="dwa-btn dwa-btn-quiet" aria-label={acp.label('关闭通知', 'Dismiss notice')} onClick={() => acp.clearNotice()}>✕</button>
        </div>
      )}

      {presetProblem && (
        <div className="dwa-card dwa-card-warn dwa-notice" role="status">
          <span>{acp.label('NTR 模式需要检查，当前可能无法开始对话。', 'NTR mode needs attention; new conversations may be unavailable.')}</span>
          <button type="button" className="dwa-btn" onClick={() => setPage('logs')}>{acp.label('查看诊断', 'View diagnostics')}</button>
        </div>
      )}
      <SettingsTabs acp={acp} items={tabItems} activePage={page} onSelect={selectPage} />

      {/* The master switch of the built-in read-only MCP every agent may be
          offered, with the per-agent opt-outs listed under it. Its own page on
          purpose: the agents page manages agents, and this is one
          deployment-wide capability, not one of them. */}
      {page === 'mcp' && <SharedMcpPreference acp={acp} ui={ui} agents={sharedMcpAgents} />}
      {page === 'skills' && <SkillsMcpPreference acp={acp} ui={ui} agents={skillsAgents} />}

      {/* Keep editors mounted so navigation preserves unsaved values. */}
      <section className="dwa-section" hidden={page !== 'agents'} aria-label={acp.label('已接入的智能体', 'Connected agents')}>
        <div className="dwa-section-heading">
          <div>
            <h3 className="dwa-section-title">
              {acp.label('已接入的智能体', 'Connected agents')}
              {ui.agentsLoaded && <span className="dwa-badge">{configured.length}</span>}
            </h3>
          </div>
          {configured.length > 0 && <span className="dwa-hint">{acp.label('默认项用于新的 NTR 会话', 'The default serves new NTR conversations')}</span>}
        </div>

        {!ui.agentsLoaded && <div className="dwa-empty" role="status">{acp.label('正在读取智能体…', 'Loading agents…')}</div>}
        {ui.agentsLoaded && configured.length === 0 && (
          <div className="dwa-empty">
            <h3>{acp.label('接入第一个智能体', 'Connect your first agent')}</h3>
            <p className="dwa-section-copy">{acp.label('选择已有预设，或填写自己的 ACP 启动命令。', 'Choose a preset or enter your own ACP launch command.')}</p>
            <button type="button" className="dwa-btn dwa-btn-primary" onClick={openAdd}>{acp.label('添加智能体', 'Add agent')}</button>
          </div>
        )}

        {/* The roster card only exists when there is a roster: an empty one
            would draw a border-and-radius box with nothing in it, right under
            the empty-state block that already says why it is empty. */}
        {configured.length > 0 && (
          <div className="dwa-agent-list">
            {configured.map(({ info, synthesized }) => {
              const activeAgent = ui.agents.find(a => a.id === info.id)
              return (
                <AgentRow
                  key={info.id}
                  detected={info}
                  activeAgent={activeAgent}
                  acp={acp}
                  isDefault={ui.defaultAgent === info.id}
                  synthesized={synthesized}
                  active={page === 'agents'}
                />
              )
            })}
          </div>
        )}
      </section>

      <section className="dwa-section" hidden={page !== 'add'} aria-label={acp.label('添加智能体', 'Add agent')}>
        <button type="button" className="dwa-btn dwa-btn-quiet dwa-back" onClick={() => setPage('agents')}>{acp.label('返回智能体列表', 'Back to agents')}</button>
        <div className="dwa-section-heading">
          <div>
            <h3 className="dwa-section-title">{acp.label('添加智能体', 'Add agent')}</h3>
            <p className="dwa-section-copy">{acp.label('三步完成：选择 → 安装并连接 → 登录。', 'Three steps: choose → install and connect → log in.')}</p>
          </div>
        </div>
        {/* Mounted on the first click and kept mounted while the page is hidden,
            so a half-filled custom agent survives a trip back to the list. The
            wizard owns the selection, the install chain and the login step; it
            calls `onDone` when the user leaves for good. */}
        {addOpen && (
          <AddWizard
            acp={acp}
            available={available}
            onDone={() => {
              setAddOpen(false)
              setPage('agents')
            }}
          />
        )}
      </section>

      <div hidden={page !== 'approvals'}><ApprovalDeadlinesCard acp={acp} ui={ui} /></div>
      <div hidden={page !== 'processes'}><IdleReleaseCard acp={acp} ui={ui} /></div>
      <div hidden={page !== 'subagents'}><SubagentCard acp={acp} ui={ui} /></div>
      <div hidden={page !== 'advisor'}><AdvisorCard acp={acp} ui={ui} active={page === 'advisor'} /></div>
      {page === 'assistant' && <AssistantSettingsTab acp={acp} ui={ui} />}
      {sessionsEntered && (
        <div hidden={page !== 'sessions'}>
          <NativeSessionsPage
            acp={acp}
            ui={ui}
            agents={rosterAgents}
            active={page === 'sessions'}
            onAddAgent={openAdd}
            onOpenDshSession={props.openSession}
          />
        </div>
      )}

      <section className="dwa-section" hidden={page !== 'appearance'} aria-label={acp.label('对话外观', 'Appearance')}>
        <div className="dwa-section-heading">
          <div>
            <h3 className="dwa-section-title">{acp.label('对话外观', 'Conversation appearance')}</h3>
            <p className="dwa-section-copy">{acp.label('设置 NTR 在对话与侧栏里的可见标识。', 'Choose how NTR marks itself up in the conversation and sidebar.')}</p>
          </div>
        </div>
        <div className="dwa-group-stack">
          <div>
            <div className="dwa-group-label">{acp.label('挂牌光晕', 'Tag halo')}</div>
            <div className="dwa-preferences">
              <div className="dwa-preference-row">
                <div>
                  <div className="dwa-preference-label">{acp.label('模式', 'Mode')}</div>
                  <div className="dwa-preference-copy">{acp.label('呼吸为脉动光，常亮为恒定光。', 'Breathe pulses gently; steady keeps a constant glow.')}</div>
                </div>
                <div className="dwa-seg" role="group" aria-label={acp.label('模式', 'Mode')}>
                  {(['breath', 'steady'] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      className={ui.tagHalo.mode === mode ? 'is-on' : ''}
                      aria-pressed={ui.tagHalo.mode === mode}
                      onClick={() => void acp.setTagHalo({ ...ui.tagHalo, mode })}
                    >
                      {mode === 'breath' ? acp.label('呼吸', 'Breathe') : acp.label('常亮', 'Steady')}
                    </button>
                  ))}
                </div>
              </div>
              {ui.tagHalo.mode === 'breath' && (
                <div className="dwa-preference-row">
                  <div>
                    <div className="dwa-preference-label">{acp.label('呼吸频率', 'Breathing speed')}</div>
                    <div className="dwa-preference-copy">{acp.label('控制光晕的脉动速度。', 'Controls how quickly the halo pulses.')}</div>
                  </div>
                  <div className="dwa-seg" role="group" aria-label={acp.label('呼吸频率', 'Breathing speed')}>
                    {(['slow', 'normal', 'fast'] as const).map(speed => (
                      <button
                        key={speed}
                        type="button"
                        className={ui.tagHalo.speed === speed ? 'is-on' : ''}
                        aria-pressed={ui.tagHalo.speed === speed}
                        onClick={() => void acp.setTagHalo({ ...ui.tagHalo, speed })}
                      >
                        {speed === 'slow' ? acp.label('慢速', 'Slow') : speed === 'normal' ? acp.label('正常', 'Normal') : acp.label('快速', 'Fast')}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
          <TitlePrefixSettings
            acp={acp}
            ui={ui}
            agents={rosterAgents}
          />
          <HeroBackdropSettings acp={acp} ui={ui} />
        </div>
      </section>
      {/* Conditional on purpose: this list can hold 200 rows, and keeping it
          mounted through a `hidden` page would re-render every line on each
          `session/update`. It carries no local state, so remounting is free. */}
      {page === 'logs' && (
        <section className="dwa-section" aria-label={acp.label('运行日志', 'Runtime log')}>
          <div className="dwa-section-heading">
            <div>
              <h3 className="dwa-section-title">{acp.label('运行日志', 'Runtime log')}</h3>
              <p className="dwa-section-copy">
                {acp.label(
                  `agent 运行消息，最多 ${String(LOG_MAX_ENTRIES)} 条。`,
                  `Agent runtime messages, up to ${String(LOG_MAX_ENTRIES)}.`,
                )}
              </p>
            </div>
            {ui.logs.length > 0 && (
              <button type="button" className="dwa-btn dwa-btn-quiet" onClick={() => acp.clearLogs()}>
                {acp.label('清空', 'Clear')}
              </button>
            )}
          </div>
          {ui.logs.length === 0
            ? <div className="dwa-empty" role="status">{acp.label('暂无运行日志。', 'No runtime messages yet.')}</div>
            : (
              <ul className="dwa-log-list">
                {[...ui.logs].reverse().map(entry => (
                  <li key={entry.id} className={`dwa-log-row${entry.level === 'error' ? ' is-error' : ''}${entry.quiet === true ? ' is-quiet' : ''}`}>
                    <span className="dwa-log-time dwa-mono">{logClock(entry.at)}</span>
                    <span className={`dwa-badge dwa-log-level ${entry.level === 'error' ? 'is-error' : 'is-info'}`}>
                      {entry.level === 'error' ? acp.label('错误', 'Error') : acp.label('信息', 'Info')}
                    </span>
                    {entry.agentId !== undefined && <span className="dwa-badge">{entry.agentId}</span>}
                    <span className="dwa-log-text">{entry.text}</span>
                    {entry.advisor !== undefined && (
                      <span className="dwa-hint dwa-advisor-fields">
                        {[
                          entry.advisor.outcome,
                          `${String(entry.advisor.durationMs)}ms`,
                          entry.advisor.model === undefined
                            ? ''
                            : `${entry.advisor.provider === undefined ? '' : `${entry.advisor.provider}/`}${entry.advisor.model}`,
                          entry.advisor.inputTokens === undefined && entry.advisor.outputTokens === undefined
                            ? ''
                            : `${String(entry.advisor.inputTokens ?? '?')}→${String(entry.advisor.outputTokens ?? '?')} tok`,
                        ].filter(part => part !== '').join(' · ')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
        </section>
      )}
      {page === 'logs' && <DiagnosticsCard acp={acp} />}
      {page === 'logs' && (
        <section className="dwa-section">
          <h3 className="dwa-section-title">{acp.label('连接诊断', 'Connection diagnostics')}</h3>
          <div className="dwa-preferences">
            <div className="dwa-preference-row"><span>{acp.label('宿主事件流', 'Host event stream')}</span><span className="dwa-hint">{streamText(ui.stream, acp)}</span></div>
          </div>
          <div className="dwa-row-actions">
            <button type="button" className="dwa-btn" onClick={() => { void acp.resync(); void acp.detectAgents() }} disabled={ui.detecting}>
              {ui.detecting ? acp.label('检测中...', 'Detecting...') : acp.label('重新检测与刷新', 'Re-detect & Refresh')}
            </button>
            {ui.detectSummary !== undefined && <span className="dwa-hint" role="status">{ui.detectSummary}</span>}
          </div>
        </section>
      )}
      {page === 'logs' && ui.preset !== undefined && (
        <div className="dwa-card dwa-mode-banner">
          <div className="dwa-mode-title">
            {acp.label('NTR 模式', 'NTR mode')}
            <span className="dwa-badge">{ui.preset.id}</span>
          </div>
          <span className={`dwa-badge ${ui.preset.installed ? 'dwa-badge-success' : 'dwa-badge-warn'}`}>
            {ui.preset.installed ? acp.label('已就绪', 'Ready') : acp.label('需检查', 'Needs attention')}
          </span>
          <div className="dwa-mode-copy">
            {ui.preset.installed
              ? acp.label('已加入宿主模式列表，新建会话时选择「NTR 模式」即可使用。', 'Added to the harness roster. Pick “NTR mode” when creating a session.')
              : acp.label('宿主模式列表中没有可用的「NTR 模式」，请检查预设声明。', 'The harness roster has no usable “NTR mode”. Check the preset declaration.')}
            <code className="dwa-mode-source dwa-mono">{ui.preset.source}</code>
          </div>
          {ui.preset.problem !== undefined && (
            <div className="dwa-hint" style={{ gridColumn: '1 / -1', color: 'var(--ntr-warn)' }}>
              {acp.label(`宿主报告：${ui.preset.problem}`, `Harness reported: ${ui.preset.problem}`)}
            </div>
          )}
        </div>
      )}
      <footer className="dwa-health">
        <a
          className="dwa-btn dwa-btn-quiet dwa-footer-link"
          href={pluginRepoUrl()}
          target="_blank"
          rel="noreferrer noopener"
          title={acp.label('打开 GitHub 仓库', 'Open the GitHub repository')}
        >
          {acp.label('GitHub · 点个star', 'GitHub · Star it')}
        </a>
        <div className="dwa-row-actions">
          <ReloadPluginButton acp={acp} />
          <button ref={feedbackButtonRef} type="button" className="dwa-btn dwa-btn-quiet" onClick={() => setFeedbackOpen(true)}>
            {acp.label('问题反馈', 'Feedback')}
          </button>
        </div>
      </footer>
      {feedbackOpen && (
        <FeedbackDialog
          acp={acp}
          pluginVersion={ui.pluginVersion}
          onClose={closeFeedback}
        />
      )}
    </div>
  )
}

export { approvalDeadlineFacts, DEADLINE_MIN_WAIT_MS, deadlineSliderIndex, deadlineValueFor } from './panel/approval-deadlines-card.tsx'
export { buildPayload, initialForm, payloadEquals } from './panel/form.ts'
export { agentTestHint, buildAgentTestOutcome, permissionLedgerCard } from './panel/permission-mirror.tsx'
export type { AgentTestAction, AgentTestOutcome } from './panel/permission-mirror.tsx'
