/** Locked composer tag copy, its visibility gates and agy-usage availability. */

import type { AcpChatInjected } from './acp-ui.tsx'
import type { AgentView } from '../protocol.ts'
import { findAgentIconError, isAntigravityCommand } from '../protocol.ts'
import { resolveAgentBrand } from './agent-icon.tsx'

/**
 * Whether the composer-edge agent tag should render.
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

/** A nameplate's leading mark: a configured image, or the built-in brand mark. */
export type AgentTagIcon =
  | { kind: 'image'; src: string }
  | { kind: 'brand'; agentId: string; title: string }

/**
 * Decide whether the locked composer nameplate leads with an icon and which
 * one. An explicit, valid `icon` wins; otherwise a recognised agent family
 * gets its brand mark. A custom agent with neither returns `undefined`, which
 * keeps the legacy text-only `NTR · <name>` nameplate — the fallback the user
 * asked to preserve for iconless custom agents.
 *
 * A custom roster entry whose id/title matches a known brand family DOES have
 * a mark (the same `resolveAgentBrand` read as `AgentAvatar`), so it is not
 * iconless and drops the `NTR · ` prefix as well; only an entry with neither a
 * configured icon nor a recognised family stays text-only.
 */
export function agentTagIcon(subject: { agentId: string; title: string; icon?: string }): AgentTagIcon | undefined {
  const icon = subject.icon?.trim() ?? ''
  if (icon !== '' && findAgentIconError(icon) === undefined) return { kind: 'image', src: icon }
  if (resolveAgentBrand(subject.agentId, subject.title) !== 'generic') {
    return { kind: 'brand', agentId: subject.agentId, title: subject.title }
  }
  return undefined
}

export function agentTagChip(
  agentTitle: string,
  acp: AcpChatInjected['acp'],
  usageAvailable = false,
  icon: AgentTagIcon | undefined = undefined,
): { label: string; title: string } {
  return {
    // With an icon the mark carries the identity and the name stands alone;
    // without one (custom agent, no icon) the legacy `NTR · <name>` stays.
    label: icon === undefined ? `NTR · ${agentTitle}` : agentTitle,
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
