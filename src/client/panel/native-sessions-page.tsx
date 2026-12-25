/**
 * Top-level 「会话管理」 settings page: pick a configured agent and manage its
 * own saved sessions via `NativeSessionsBlock`.
 *
 * Mounted on first entry and kept mounted while hidden (by `panel.tsx`), so
 * opening Settings on 「智能体」 never calls `agent/session-caps` and switching
 * away keeps the selected agent, cwd draft and listed page intact.
 */
import { useState } from 'react'
import type { AcpStore, UiState } from '../store.ts'
import { NativeSessionsBlock } from './native-sessions-block.tsx'

export interface NativeSessionsAgentItem {
  id: string
  name: string
}

export function NativeSessionsPage({
  acp,
  ui,
  agents,
  active,
  onAddAgent,
}: {
  acp: AcpStore
  ui: UiState
  agents: readonly NativeSessionsAgentItem[]
  /** Whether the top-level tab is currently visible. */
  active: boolean
  onAddAgent: () => void
}) {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const selectedAgent = agents.find(agent => agent.id === selectedId) ?? agents[0]

  return (
    <section className="dwa-section" aria-label={acp.label('会话管理', 'Session management')}>
      <div className="dwa-section-heading">
        <div>
          <h3 className="dwa-section-title">{acp.label('会话管理', 'Session management')}</h3>
          <p className="dwa-section-copy">
            {acp.label(
              '管理各智能体保存的会话；删除不会影响 DSH 对话。',
              'Manage sessions saved by each agent; deleting them does not affect DSH conversations.',
            )}
          </p>
        </div>
      </div>

      {!ui.agentsLoaded && (
        <div className="dwa-empty" role="status">{acp.label('正在读取智能体…', 'Loading agents…')}</div>
      )}
      {ui.agentsLoaded && selectedAgent === undefined && (
        <div className="dwa-empty">
          <h3>{acp.label('暂无已接入的智能体', 'No connected agents yet')}</h3>
          <p className="dwa-section-copy">
            {acp.label('先添加智能体，再管理它保存的会话。', 'Add an agent first to manage the sessions it saved.')}
          </p>
          <button type="button" className="dwa-btn dwa-btn-primary" onClick={onAddAgent}>
            {acp.label('添加智能体', 'Add agent')}
          </button>
        </div>
      )}
      {selectedAgent !== undefined && (
        <div className="dwa-group-stack">
          <div className="dwa-preferences">
            <div className="dwa-preference-row">
              <div>
                <div className="dwa-preference-label">{acp.label('智能体', 'Agent')}</div>
                <div className="dwa-preference-copy">
                  {acp.label('选择要查看和管理原生会话的智能体。', 'Choose which agent’s native sessions to inspect and manage.')}
                </div>
              </div>
              <select
                className="dwa-select"
                aria-label={acp.label('选择智能体', 'Select agent')}
                value={selectedAgent.id}
                onChange={event => setSelectedId(event.target.value)}
              >
                {agents.map(agent => (
                  <option key={agent.id} value={agent.id}>{agent.name}</option>
                ))}
              </select>
            </div>
          </div>
          {/* Keyed by agent id so switching resets local cwd draft / confirm state immediately. */}
          <NativeSessionsBlock
            key={selectedAgent.id}
            acp={acp}
            agentId={selectedAgent.id}
            agentName={selectedAgent.name}
            active={active}
            showHeading={false}
          />
        </div>
      )}
    </section>
  )
}
