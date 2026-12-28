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

const REVISION_SETTLE_GRACE_MS = 15_000

function readClientRevision(ctx: Context): string | undefined {
  try {
    const modules = ctx.get('clientModules') as { graph?(): { entries?: { id?: string; rev?: string }[] } } | undefined
    const entries = modules?.graph?.()?.entries
    if (!Array.isArray(entries)) return undefined
    const rev = entries.find(row => row?.id === 'dsh-ntr')?.rev
    return typeof rev === 'string' && rev !== '' ? rev : undefined
  } catch {
    return undefined
  }
}

export function installPluginReloadObserver(ctx: Context, now: () => number = Date.now): PluginInstallationReader {
  let installation: PluginReloadInstallation | undefined
  let startedOperationId: string | undefined
  let startedRevision: string | undefined
  let settledFromRevision: string | undefined
  let settledAt: number | undefined
  let revisionLatched = false
  const events = ctx as unknown as { on?(name: string, listener: (value: unknown) => void): () => void }
  const readInstallation = (): PluginReloadInstallation | undefined => {
    if (installation === undefined || revisionLatched || settledAt === undefined) return installation
    if (now() - settledAt > REVISION_SETTLE_GRACE_MS) {
      revisionLatched = true
      return installation
    }
    const canRefresh = installation.revision === undefined
      || (settledFromRevision !== undefined && installation.revision === settledFromRevision)
      || (settledFromRevision === undefined && installation.application === 'applied')
    if (!canRefresh) {
      revisionLatched = true
      return installation
    }
    const nextRevision = readClientRevision(ctx)
    if (nextRevision !== undefined && nextRevision !== installation.revision) {
      installation = { ...installation, revision: nextRevision }
      if (settledFromRevision === undefined || nextRevision !== settledFromRevision) revisionLatched = true
    }
    return installation
  }
  const read = Object.assign(readInstallation, { available: typeof events.on === 'function' })
  if (typeof events.on !== 'function') return read
  const on = events.on.bind(ctx)
  ctx.effect(() => on('plugin-manager/operation', value => {
    if (typeof value !== 'object' || value === null) return
    const operation = value as Record<string, unknown>
    if (operation.reason !== 'install' || operation.target !== 'dsh-ntr' || typeof operation.id !== 'string') return
    if (operation.phase === 'started') {
      installation = undefined
      settledFromRevision = undefined
      settledAt = undefined
      revisionLatched = false
      startedOperationId = operation.id
      startedRevision = readClientRevision(ctx)
      return
    }
    if (operation.phase !== 'settled' && operation.phase !== 'unknown') return
    const application = operation.phase === 'unknown' ? 'unknown' : operation.application
    if (application !== 'applied' && application !== 'restart-required' && application !== 'failed'
      && application !== 'cancelled' && application !== 'overridden' && application !== 'unknown') return
    settledFromRevision = startedOperationId === operation.id ? startedRevision : undefined
    startedOperationId = undefined
    startedRevision = undefined
    const revision = readClientRevision(ctx)
    settledAt = now()
    revisionLatched = revision !== undefined && settledFromRevision !== undefined && revision !== settledFromRevision
    installation = {
      operationId: operation.id,
      application,
      ...(typeof operation.version === 'string' ? { version: operation.version } : {}),
      ...(revision === undefined ? {} : { revision }),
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
    let workspace: { list?(): { sessionIds: string[] }[] } | undefined
    for (const name of ['workspaceRegistry', 'workspace'] as const) {
      let candidate: { list?(): { sessionIds: string[] }[] } | undefined
      try { candidate = host.get(name) as { list?(): { sessionIds: string[] }[] } | undefined } catch { candidate = undefined }
      if (typeof candidate?.list === 'function') { workspace = candidate; break }
    }
    const agents = host.get('agents') as { list?(): { session: SessionLike; status: string }[] } | undefined
    if (sessions?.list === undefined || workspace?.list === undefined || agents?.list === undefined || host.waterfall === undefined) {
      const installation = readInstallation?.()
      return { activities: [...activities.values()], complete: false,
        ...(readInstallation === undefined ? {} : { installationTracking: readInstallation.available }),
        ...(installation === undefined ? {} : { installation }) }
    }
    const rows = sessions.list()
    const titles = new Map(rows.map(row => [row.id, typeof row.title === 'string' && row.title !== '' ? row.title : row.id]))
    const ids = new Set([...rows.map(row => row.id), ...workspace.list().flatMap(row => row.sessionIds), ...acpTurns.map(turn => turn.dshSessionId ?? turn.sessionId)])
    for (const agent of agents.list()) {
      ids.add(agent.session.id)
      const label = typeof agent.session.title === 'string' && agent.session.title !== '' ? agent.session.title : agent.session.id
      if (agent.status === 'running') add({ sessionId: agent.session.id, kind: 'turn', label, count: 1 })
    }
    const query = async (sessionId: string): Promise<void> => {
      try {
        const result = await host.waterfall!('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
        if (!Array.isArray(result)) { complete = false; return }
        for (const activity of result as { kind: string; items?: { label?: string }[] }[]) {
          if (typeof activity.kind !== 'string') { complete = false; continue }
          add({ sessionId, kind: activity.kind, label: titles.get(sessionId) ?? sessionId, count: Math.max(1, activity.items?.length ?? 1) })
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
