/** Locked composer tag copy, its visibility gates and agy-usage availability. */

import type { AcpChatInjected } from './acp-ui.tsx'
import type { AgentView } from '../protocol.ts'
import { isAntigravityCommand } from '../protocol.ts'

/**
 * Whether the composer-edge `NTR · <agent>` tag should render.
 *
 * The tag is the locked agent's nameplate: it appears exactly when the base
 * has stood down. The `acpMode` gate matters because the overlay entry is
 * registered for EVERY conversation while `ui.chatSessions` can still carry an
 * ACP session record after a conversation switched back to an ordinary preset:
 * an explicit `false` verdict must win over that lingering record, or the tag
 * would keep advertising an agent the conversation no longer runs. `undefined`
 * is "the host has not answered yet" and falls back to the lock itself, which
 * is proof this conversation was served by an agent.
 */
export function agentTagVisible(
  acpMode: boolean | undefined,
  lockedTo: string | undefined,
): boolean {
  return (acpMode ?? true) && lockedTo !== undefined
}

export function agentTagUsageAvailable(agent: Pick<AgentView, 'command' | 'args'> | undefined): boolean {
  return agent !== undefined && isAntigravityCommand(agent)
}

/**
 * The agent whose quota this conversation warms, or `undefined` when it warms
 * none. Same gate as the tag itself: an entry nobody can see must not keep a
 * process busy, and a conversation with no agy agent owns no quota.
 */
export function agentTagUsageAgent(
  acpMode: boolean | undefined,
  lockedTo: string | undefined,
  usageAvailable: boolean,
): string | undefined {
  return usageAvailable && agentTagVisible(acpMode, lockedTo) ? lockedTo : undefined
}

export function agentTagChip(agentTitle: string, acp: AcpChatInjected['acp'], usageAvailable = false): { label: string; title: string } {
  return {
    label: `NTR · ${agentTitle}`,
    title: usageAvailable
      ? acp.label(
        `这条会话已锁定在 ${agentTitle}；点击查看 agy 账号用量。换 agent 请新建会话。`,
        `This conversation is locked to ${agentTitle}. Click to view agy account usage. Start a new conversation to use another agent.`,
      )
      : acp.label(
        `这条会话已锁定在 ${agentTitle}；首轮开始后不能切换 agent（上下文属于它）。换 agent 请新建会话。`,
        `This conversation is locked to ${agentTitle}. It cannot switch agents once the first turn has started — the context belongs to it. Start a new conversation to use another agent.`,
      ),
  }
}
