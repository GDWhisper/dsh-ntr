/** Locked composer tag copy and agy-usage availability. */

import type { AcpChatInjected } from './acp-ui.tsx'
import type { AgentView } from '../protocol.ts'
import { isAntigravityCommand } from '../protocol.ts'

export function agentTagUsageAvailable(agent: Pick<AgentView, 'command' | 'args'> | undefined): boolean {
  return agent !== undefined && isAntigravityCommand(agent)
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
