/** Browser half of the official agy account-usage read. */

import type { AgentUsageResult } from '../../protocol.ts'
import type { UiState } from './state.ts'

export interface UsageHost {
  call<T>(endpoint: string, payload?: unknown): Promise<T>
  mutate(patch: Partial<UiState>): void
  state(): UiState
  label(zh: string, en: string): string
}

/** Per-agent in-flight dedupe; the host owns the actual cache and process. */
export class UsageService {
  private readonly reads = new Set<string>()

  constructor(private readonly host: UsageHost) {}

  async loadAgentUsage(agentId: string, refresh = false): Promise<void> {
    if (this.reads.has(agentId)) return
    this.reads.add(agentId)
    this.host.mutate({ loadingAgentUsage: { ...this.host.state().loadingAgentUsage, [agentId]: true } })
    try {
      const result = await this.host.call<AgentUsageResult>('agent/usage', { agentId, ...(refresh ? { refresh: true } : {}) })
      this.host.mutate({ agentUsage: { ...this.host.state().agentUsage, [agentId]: result } })
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      const message = raw.includes('unknown endpoint agent/usage')
        ? this.host.label('宿主服务运行着旧版本代码，请重启 dsh web 以启用用量查询。', 'Host running older code. Restart dsh web to enable usage queries.')
        : this.host.label('用量查询失败，请稍后重试。', 'Usage query failed. Please try again.')
      const previous = this.host.state().agentUsage[agentId]
      this.host.mutate({
        agentUsage: {
          ...this.host.state().agentUsage,
          [agentId]: {
            agentId,
            status: 'error',
            groups: previous?.groups ?? [],
            ...(previous?.fetchedAt === undefined ? {} : { fetchedAt: previous.fetchedAt }),
            message,
          },
        },
      })
    } finally {
      this.reads.delete(agentId)
      this.host.mutate({ loadingAgentUsage: { ...this.host.state().loadingAgentUsage, [agentId]: false } })
    }
  }
}
