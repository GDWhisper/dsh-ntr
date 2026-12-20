import type { Context } from '@deepseek-ai/cordis'
import type { ActiveTurnView, PluginReloadActivity, PluginReloadInstallation, PluginReloadStatus } from './protocol.ts'

interface SessionLike { id: string; title?: string }
interface ReloadHost {
  get(name: string): unknown
  waterfall?(name: string, request: { sessionId: string }, next: () => Promise<unknown[]>): Promise<unknown>
}

export interface PluginInstallationReader {
  (): PluginReloadInstallation | undefined
  readonly available: boolean
}

export function installPluginReloadObserver(ctx: Context): PluginInstallationReader {
  let installation: PluginReloadInstallation | undefined
  const events = ctx as unknown as { on?(name: string, listener: (value: unknown) => void): () => void }
  const read = Object.assign(() => installation, { available: typeof events.on === 'function' })
  if (typeof events.on !== 'function') return read
  const on = events.on.bind(ctx)
  ctx.effect(() => on('plugin-manager/operation', value => {
    if (typeof value !== 'object' || value === null) return
    const operation = value as Record<string, unknown>
    if (operation.reason !== 'install' || operation.target !== 'dsh-ntr' || typeof operation.id !== 'string') return
    if (operation.phase === 'started') { installation = undefined; return }
    if (operation.phase !== 'settled' && operation.phase !== 'unknown') return
    const application = operation.phase === 'unknown' ? 'unknown' : operation.application
    if (application !== 'applied' && application !== 'restart-required' && application !== 'failed'
      && application !== 'cancelled' && application !== 'overridden' && application !== 'unknown') return
    let revision: string | undefined
    try {
      const modules = ctx.get('clientModules') as { graph?(): { entries: { id: string; rev: string }[] } } | undefined
      revision = modules?.graph?.().entries.find(row => row.id === 'dsh-ntr')?.rev
    } catch {
      revision = undefined
    }
    installation = {
      operationId: operation.id,
      application,
      ...(typeof operation.version === 'string' ? { version: operation.version } : {}),
      ...(typeof revision === 'string' ? { revision } : {}),
    }
  }), 'dsh-ntr: post-update installation observer')
  return read
}

export async function readPluginReloadStatus(
  ctx: Context, acpTurns: readonly ActiveTurnView[], readInstallation?: PluginInstallationReader,
): Promise<PluginReloadStatus> {
  const host = ctx as unknown as ReloadHost
  const activities = new Map<string, PluginReloadActivity>()
  const add = (activity: PluginReloadActivity): void => {
    activities.set(`${activity.sessionId}\0${activity.kind}`, activity)
  }
  for (const turn of acpTurns) add({ sessionId: turn.dshSessionId ?? turn.sessionId, kind: 'acp', label: turn.agentId, count: 1 })
  let complete = true
  try {
    const sessions = host.get('sessions') as { list?(): SessionLike[] } | undefined
    const workspace = host.get('workspace') as { list?(): { sessionIds: string[] }[] } | undefined
    const agents = host.get('agents') as { list?(): { session: SessionLike; status: string }[] } | undefined
    if (sessions?.list === undefined || workspace?.list === undefined || agents?.list === undefined || host.waterfall === undefined) {
      const installation = readInstallation?.()
      return { activities: [...activities.values()], complete: false,
        ...(readInstallation === undefined ? {} : { installationTracking: readInstallation.available }),
        ...(installation === undefined ? {} : { installation }) }
    }
    const rows = sessions.list()
    const titles = new Map(rows.map(row => [row.id, row.title]))
    const ids = new Set([...rows.map(row => row.id), ...workspace.list().flatMap(row => row.sessionIds), ...acpTurns.map(turn => turn.dshSessionId ?? turn.sessionId)])
    for (const agent of agents.list()) {
      ids.add(agent.session.id)
      if (agent.status === 'running') add({ sessionId: agent.session.id, kind: 'turn', label: agent.session.title, count: 1 })
    }
    const query = async (sessionId: string): Promise<void> => {
      try {
        const result = await host.waterfall!('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
        if (!Array.isArray(result)) { complete = false; return }
        for (const activity of result as { kind: string; items?: { label?: string }[] }[]) {
          if (typeof activity.kind !== 'string') { complete = false; continue }
          add({ sessionId, kind: activity.kind, label: titles.get(sessionId), count: Math.max(1, activity.items?.length ?? 1) })
        }
      } catch {
        complete = false
      }
    }
    const pending = [...ids]
    for (let i = 0; i < pending.length; i += 16) await Promise.all(pending.slice(i, i + 16).map(query))
  } catch {
    complete = false
  }
  const installation = readInstallation?.()
  return { activities: [...activities.values()], complete,
    ...(readInstallation === undefined ? {} : { installationTracking: readInstallation.available }),
    ...(installation === undefined ? {} : { installation }) }
}
