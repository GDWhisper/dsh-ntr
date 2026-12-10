/**
 * The conversation's ACP plan / task-list dock (`conversation.input.dock`),
 * rendering standard ACP `plan` entries as well as Antigravity `update_steps`
 * normalized on the bridge/store into a collapsible strip matching DSH's
 * native `TodoPanel`.
 */

import { useEffect, useState, type ComponentType } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import type { IconProps, StateDotProps, StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SlotComponent } from '@deepseek-ai/dsh-client-ui-slots'
import type { AcpPlanEntry } from '../protocol.ts'
import { ensureAcpStyle, useUi } from './acp-ui.tsx'
import type { AcpStore, UiState } from './store.ts'

export interface AcpPlanDockProps {
  acp: AcpStore
  sessionId: string
}

function resolvePrimitive<P>(name: string): ComponentType<P> | undefined {
  let candidate: unknown
  try {
    candidate = (primitives as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
  if (typeof candidate === 'function') return candidate as ComponentType<P>
  if (typeof candidate === 'object' && candidate !== null && '$$typeof' in candidate) {
    return candidate as ComponentType<P>
  }
  return undefined
}

/**
 * Resolve the conversation's active plan list, or `undefined` when nothing
 * should render. Self-gated on `acpMode` and `chatSessionsFor` so non-NTR
 * conversations and stale session lists never render an ACP plan panel.
 */
export function acpPlanEntries(
  ui: Pick<UiState, 'acpMode' | 'chatSessions' | 'chatSessionsFor' | 'sessions'>,
  dshSessionId: string,
): readonly AcpPlanEntry[] | undefined {
  if (ui.acpMode[dshSessionId] === false) return undefined
  if (ui.chatSessionsFor !== dshSessionId) return undefined
  // Prefer live rows over parked rows when a conversation has multiple ACP rows.
  const ordered = [
    ...ui.chatSessions.filter(row => row.released !== true),
    ...ui.chatSessions.filter(row => row.released === true),
  ]
  for (const row of ordered) {
    const live = ui.sessions.find(s => s.sessionId === row.sessionId && !s.closed)
    const plan = live?.plan ?? row.plan
    if (plan !== undefined && plan.length > 0) return plan
  }
  return undefined
}

function dotStateOf(entry: AcpPlanEntry): StateDotState {
  if (entry.rawStatus === 'failed') return 'error'
  if (entry.rawStatus === 'skipped') return 'idle'
  switch (entry.status) {
    case 'completed': return 'done'
    case 'in_progress': return 'ongoing'
    default: return 'idle'
  }
}

function statusLabel(entry: AcpPlanEntry, acp: AcpStore): string {
  if (entry.rawStatus === 'failed') return acp.label('失败', 'Failed')
  if (entry.rawStatus === 'skipped') return acp.label('已跳过', 'Skipped')
  switch (entry.status) {
    case 'completed': return acp.label('已完成', 'Completed')
    case 'in_progress': return acp.label('进行中', 'In progress')
    default: return acp.label('待处理', 'Pending')
  }
}

function progressLabel(entries: readonly AcpPlanEntry[], acp: AcpStore): string {
  const failed = entries.filter(e => e.rawStatus === 'failed').length
  const done = entries.filter(e => e.status === 'completed').length
  const active = entries.filter(e => e.status === 'in_progress').length
  const pending = entries.length - done - active - failed
  const parts: string[] = []
  if (done > 0) parts.push(acp.label(`${String(done)} 已完成`, `${String(done)} completed`))
  if (active > 0) parts.push(acp.label(`${String(active)} 进行中`, `${String(active)} in progress`))
  if (pending > 0) parts.push(acp.label(`${String(pending)} 待处理`, `${String(pending)} pending`))
  if (failed > 0) parts.push(acp.label(`${String(failed)} 失败`, `${String(failed)} failed`))
  return parts.join('\u2002·\u2002')
}

function FallbackChecklistIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.5l1.5 1.5 2.5-2.5M8.5 5h5M2.5 9.5l1.5 1.5 2.5-2.5M8.5 10h5M2.5 13.5h11" />
    </svg>
  )
}

function FallbackChevronIcon({ up }: { up: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} />
    </svg>
  )
}

function PlanStatusGlyph({ entry }: { entry: AcpPlanEntry }) {
  const dotState = dotStateOf(entry)
  const HostStateDot = resolvePrimitive<StateDotProps>('StateDot')
  if (HostStateDot !== undefined) return <HostStateDot state={dotState} />
  return <span className={`ntr-plan-dot is-${dotState}`} aria-hidden="true" />
}

export function AcpPlanDock({ acp, sessionId }: AcpPlanDockProps) {
  ensureAcpStyle()
  const ui = useUi(acp)
  const dshSessionId = String(sessionId)
  const [collapsed, setCollapsed] = useState(true)

  useEffect(() => {
    void acp.loadChatSessions(dshSessionId)
  }, [acp, dshSessionId])

  const entries = acpPlanEntries(ui, dshSessionId)
  if (entries === undefined || entries.length === 0) return null

  const title = acp.label('任务', 'To-dos')
  const ChecklistIcon = resolvePrimitive<IconProps>('IconChecklistOutlineRegular')
  const ChevronUpIcon = resolvePrimitive<IconProps>('IconChevronUpOutlineRegular')
  const ChevronDownIcon = resolvePrimitive<IconProps>('IconChevronDownOutlineRegular')

  return (
    <section className="ntr-plan-dock" data-testid="acp-plan-dock" aria-label={title}>
      <div className="ntr-plan-body">
        <button
          type="button"
          className="ntr-plan-header"
          aria-expanded={!collapsed}
          onClick={() => { setCollapsed(v => !v) }}
        >
          <span className="ntr-plan-lead" aria-hidden="true">
            {ChecklistIcon !== undefined ? <ChecklistIcon size={16} /> : <FallbackChecklistIcon />}
          </span>
          <span className="ntr-plan-title">{title}</span>
          <span className="ntr-plan-progress">{progressLabel(entries, acp)}</span>
          <span className="ntr-plan-chevron" aria-hidden="true">
            {collapsed
              ? (ChevronUpIcon !== undefined ? <ChevronUpIcon size={16} /> : <FallbackChevronIcon up />)
              : (ChevronDownIcon !== undefined ? <ChevronDownIcon size={16} /> : <FallbackChevronIcon up={false} />)}
          </span>
        </button>
        {!collapsed && (
          <ul className="ntr-plan-list">
            {entries.map((entry, index) => (
              <li key={`${String(index)}-${entry.content}`} className="ntr-plan-item" data-status={entry.rawStatus ?? entry.status}>
                <span className="ntr-plan-glyph" role="img" aria-label={statusLabel(entry, acp)}>
                  <PlanStatusGlyph entry={entry} />
                </span>
                <span className="ntr-plan-content" title={entry.content}>{entry.content}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

/** Register {@link AcpPlanDock} in `conversation.input.dock` (order 0, matching native `TodoDock`). */
export function installAcpPlanDock(
  ctx: Context,
  chatFace: (sessionId: unknown) => { acp: AcpStore; sessionId: string },
): () => void {
  return ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'acp-plan',
    order: 0,
    inject: (sessionId: unknown) => chatFace(sessionId),
  }, AcpPlanDock as unknown as SlotComponent<any>)), 'dsh-ntr: conversation plan dock')
}
