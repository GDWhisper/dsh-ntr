/** DSH residency lifecycle without conflating it with ACP session lifetime. */
import { localChildRegistry } from './registries.ts'

export interface AcpChildLifecycleHost {
  ctx: {
    on(event: string, listener: (payload: unknown) => unknown): unknown
  }
  reportAudit?(childId: string): void
}

/**
 * Normal DSH disposal releases host capacity but deliberately leaves NTR's
 * released ACP session intact for `session/load`. Only the existing explicit
 * close/delete/shutdown paths may close that ACP session.
 */
export class AcpChildLifecycle {
  private readonly disposers: Array<() => void> = []

  constructor(private readonly host: AcpChildLifecycleHost) {
    this.listen('agent/disposed', payload => this.disposed(payload))
    this.listen('subagent/end', payload => this.ended(payload))
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) {
      try { dispose() } catch { /* event disposers are idempotent */ }
    }
  }

  private listen(event: string, listener: (payload: unknown) => unknown): void {
    const outcome = this.host.ctx.on(event, listener)
    if (typeof outcome === 'function') this.disposers.push(outcome as () => void)
  }

  private disposed(payload: unknown): void {
    const row = typeof payload === 'object' && payload !== null ? payload as { agent?: unknown } : undefined
    const agent = row?.agent as { id?: unknown; session?: { id?: unknown } } | undefined
    const childId = agent?.session?.id
    if (typeof childId !== 'string') return
    const child = localChildRegistry().get(childId)
    if (child !== undefined && child.agent === agent) {
      child.residency = 'disposed'
      child.agent = undefined
    }
  }

  private ended(payload: unknown): void {
    const row = typeof payload === 'object' && payload !== null ? payload as { id?: unknown; runId?: unknown } : undefined
    if (typeof row?.id !== 'string') return
    const child = localChildRegistry().get(row.id)
    if (child !== undefined && typeof row.runId === 'string' && child.runId !== undefined && child.runId !== row.runId) return
    if (child !== undefined) {
      child.residency = 'disposed'
      child.agent = undefined
    }
    this.host.reportAudit?.(row.id)
  }
}
