/**
 * The `diagnostics/` RPC face: ONE object the manager hands to dispatch.
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM `DiagnosticsService`: `manager.ts` and
 * `store.ts` are under the repo's line-count ratchet, which only ever shrinks.
 * A feature that needs four RPC methods must therefore not be four methods wide
 * in the manager — it is one accessor plus this module, so the wiring cost stays
 * fixed no matter how the report grows.
 *
 * The facade turns the manager's raw tables into the fact shapes
 * `DiagnosticsService` consumes. Every table arrives as a closure, so this
 * module never imports `manager.ts` or a bridge implementation.
 */
import type { PendingPermissionView } from '../impl.ts'
import type {
  AcpAgentDef,
  AcpDiagnosticsSnapshot,
  AcpPendingAskDiagnostics,
  DiagnosticsListResult,
  PendingElicitationView,
} from '../protocol.ts'
import { DiagnosticsService, sessionFactsOf, type DiagnosticsAgentFacts, type DiagnosticsSessionFacts, type LiveSessionLike } from './diagnostics-service.ts'
import { diagnosticsText, triggerForFailure } from './diagnostics.ts'
import { diagnosticsDir } from './state-paths.ts'
import { DEFAULT_TUNING } from './tuning.ts'

/** The slice of `AgentView` the facade reads. */
export interface DiagnosticsAgentView {
  state: string
  agentInfo?: { name?: string; title?: string; version?: string }
  agentCapabilities?: unknown
  liveSessions: string[]
}

/** The slice of `AgentBridge` the facade reads. */
export interface DiagnosticsBridge {
  view(): DiagnosticsAgentView
  readonly stderrTail: readonly string[]
  readonly errorText?: string
  readonly permissions?: { pendingViews(): readonly PendingPermissionView[] }
  readonly elicitations?: { pendingViews(): readonly PendingElicitationView[] }
}

/** The manager's raw tables, read lazily so a snapshot sees current state. */
export interface DiagnosticsWiringHost {
  /** Every configured definition, in registry order. */
  defs(): Iterable<AcpAgentDef>
  /**
   * The bridge owning ONE session, when a process is up.
   *
   * WHY BY SESSION, not by agent: an isolated agent (`child` / `probe`, and
   * `chat` under `allowChatDelegate`) runs one PROCESS PER SCOPE, so one agent
   * id can map to several bridges at once. Reporting the first bridge's
   * `stderrTail` / `state` next to a failed session served by a different
   * process would attach another conversation's evidence to this failure.
   */
  bridgeOwning(session: DiagnosticsBridgeOwner): DiagnosticsBridge | undefined
  /** Every live / parked session record. */
  sessions(): Iterable<LiveSessionLike>
  /** The tuning in force right now (the manager's live object, defaults applied). */
  tuning?(): { turnStallMs: number; turnStallToolMs: number; idleTimeoutMs: number }
  /** The installed plugin version, when the host half reports one. */
  version?(): string | undefined
}

/** What {@link DiagnosticsWiringHost.bridgeOwning} needs to find the owner. */
export interface DiagnosticsBridgeOwner {
  agentId: string
  sessionId: string
}

/**
 * The four RPC entry points, backed by one service.
 *
 * `snapshot` and `recordFailure` share the collection path; the only difference
 * is that the second one writes its result to disk before returning.
 */
export class DiagnosticsFacade {
  private readonly service: DiagnosticsService
  /**
   * Notes from work that happened OUTSIDE a snapshot (a report file that could
   * not be written). Held here rather than in the manager so the wiring stays
   * one line; drained into the next snapshot so the fact still reaches whoever
   * reads the report. Bounded: a host that fails to write every report for a
   * week must not grow an unbounded array in memory, and the newest failures
   * are the ones still worth mentioning.
   */
  private pendingNotes: string[] = []

  /** The most pending notes kept between snapshots. */
  private static readonly MAX_PENDING_NOTES = 20
  /** Notes raised during the snapshot currently being taken. */
  private collecting: string[] | undefined

  constructor(private readonly host: DiagnosticsWiringHost) {
    this.service = new DiagnosticsService({
      agentFacts: () => this.agentFacts(),
      sessionFacts: () => this.sessionFacts(),
      transcriptOf: sessionId => {
        for (const session of this.host.sessions()) {
          if (session.sessionId === sessionId) return session.transcript.since(0)
        }
        return []
      },
      stderrTailOf: (agentId, sessionId) => this.stderrTailOf(agentId, sessionId),
      pendingAsksOf: (agentId, sessionId) => this.pendingAsksOf(agentId, sessionId),
      ...(host.version === undefined ? {} : { version: () => host.version?.() }),
      tuning: () => this.tuning(),
      diagnosticsDir: () => this.dir(),
      note: message => {
        if (this.collecting !== undefined) { this.collecting.push(message); return }
        // Outside a snapshot (a `list` on an unreadable directory, a `read` that
        // failed): park it so the next snapshot still reports it. `notePending`
        // applies the same bound as every other path.
        this.notePending([message])
      },
    })
  }

  /** The tuning in force, with the plugin's defaults applied. */
  private tuning(): { turnStallMs: number; turnStallToolMs: number; idleTimeoutMs: number } {
    const current = this.host.tuning?.()
    if (current !== undefined) return current
    return {
      turnStallMs: DEFAULT_TUNING.turnStallMs,
      turnStallToolMs: DEFAULT_TUNING.turnStallToolMs,
      idleTimeoutMs: DEFAULT_TUNING.idleTimeoutMs,
    }
  }

  /** The retained-report directory: the plugin's own state dir (constraint 28). */
  private dir(): string {
    return diagnosticsDir()
  }

  snapshot(options: { agentId?: string; sessionId?: string } = {}): AcpDiagnosticsSnapshot {
    const carried = this.pendingNotes
    this.pendingNotes = []
    const notes: string[] = []
    this.collecting = notes
    let snapshot: AcpDiagnosticsSnapshot
    try {
      snapshot = this.service.snapshot({
        ...(options.agentId === undefined ? {} : { agentIds: [options.agentId] }),
        ...(options.sessionId === undefined ? {} : { sessionIds: [options.sessionId] }),
      })
    } finally {
      this.collecting = undefined
    }
    const all = [...carried, ...notes]
    if (all.length === 0) return snapshot
    const merged = { ...snapshot, notes: all }
    // Re-render: the copy button sends `text`, so a note that only lives in the
    // structured half is invisible to the person receiving the report.
    return { ...merged, text: diagnosticsText(merged) }
  }

  /** Persist the evidence behind a failure worth keeping (see `triggerForFailure`). */
  recordFailure(input: { agentId: string; sessionIds?: readonly string[]; message: string; code?: string }): string | undefined {
    const trigger = triggerForFailure(input)
    if (trigger === undefined) return undefined
    const notes: string[] = []
    this.collecting = notes
    let name: string | undefined
    let threw = false
    try {
      name = this.service.recordFailure(trigger)
    } catch (error) {
      // `DiagnosticsService.recordFailure` is written never to throw, so this is
      // the second line of defence: it runs on the turn-failure path, where an
      // exception would escape into the watchdog's scan loop.
      threw = true
      notes.push(`could not write diagnostics report: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.collecting = undefined
      // A write that failed is reported on the NEXT snapshot instead of this
      // one: the file the user would have read does not exist.
      this.notePending(notes)
    }
    if (name === undefined && !threw && notes.length === 0) {
      this.notePending(['a diagnostics report could not be written to disk'])
    }
    return name
  }

  /** Append notes, keeping only the newest {@link DiagnosticsFacade.MAX_PENDING_NOTES}. */
  private notePending(notes: readonly string[]): void {
    if (notes.length === 0) return
    this.pendingNotes.push(...notes)
    if (this.pendingNotes.length > DiagnosticsFacade.MAX_PENDING_NOTES) {
      this.pendingNotes.splice(0, this.pendingNotes.length - DiagnosticsFacade.MAX_PENDING_NOTES)
    }
  }

  list(): DiagnosticsListResult {
    return this.service.list(this.dir())
  }

  read(name: string): string | undefined {
    return this.service.read(this.dir(), name)
  }

  /**
   * Every agent's diagnostic facts, read off the live process table.
   *
   * An agent served by SEVERAL processes (isolated `child` / `probe` scopes)
   * reports the AGGREGATE, because one agent line per process would be noise in
   * a report a human reads. The precedence is deliberate: a process in `error`,
   * then any process that is not `stopped`, then the first one. Picking "the
   * first bridge" would report a healthy sibling's state while the failed
   * process sat right there — the one fact the report must not get wrong.
   */
  private agentFacts(): DiagnosticsAgentFacts[] {
    const tuning = this.tuning()
    const sessions = [...this.host.sessions()]
    return [...this.host.defs()].map(def => {
      const owned = sessions.filter(session => session.agentId === def.id)
      const bridges = owned
        .map(session => this.host.bridgeOwning({ agentId: def.id, sessionId: session.sessionId }))
        .filter((bridge): bridge is DiagnosticsBridge => bridge !== undefined)
      const views = bridges.map(bridge => bridge.view())
      const errored = views.find(view => view.state === 'error')
      const alive = views.find(view => view.state !== 'stopped')
      const view = errored ?? alive ?? views[0]
      const capabilities = view?.agentCapabilities as { loadSession?: boolean } | undefined
      const liveSessions = new Set<string>()
      for (const current of views) for (const id of current.liveSessions) liveSessions.add(id)
      // The FIRST error text across the agent's processes: an error on any
      // sibling is the explanation a maintainer is looking for.
      const lastError = bridges.map(bridge => bridge.errorText).find(text => text !== undefined)
      return {
        id: def.id,
        ...(def.title === undefined ? {} : { title: def.title }),
        state: view?.state ?? 'stopped',
        command: def.command,
        args: [...(def.args ?? [])],
        ...(def.cwd === undefined ? {} : { cwd: def.cwd }),
        ...(def.env === undefined ? {} : { env: def.env }),
        ...(view?.agentInfo === undefined ? {} : { agentInfo: view.agentInfo }),
        ...(capabilities?.loadSession === undefined ? {} : { loadSession: capabilities.loadSession }),
        liveSessions: [...liveSessions],
        ...(lastError === undefined ? {} : { lastError }),
        turnStallMs: tuning.turnStallMs,
        turnStallToolMs: tuning.turnStallToolMs,
      }
    })
  }

  /**
   * The stderr tail of the process serving a specific session.
   *
   * With one process per agent this is simply that process. With isolated scopes
   * (`child` / `probe`, and `chat` under `allowChatDelegate`) one agent can own
   * several processes at once, and answering with a sibling's tail would attach
   * another conversation's evidence to this failure.
   *
   * When no session is named (the on-demand snapshot), fall back to the first
   * live session of that agent: there is no single right answer then, but a
   * real tail from that agent still beats nothing.
   */
  private stderrTailOf(agentId: string, sessionId: string | undefined): readonly string[] {
    if (sessionId !== undefined) {
      const bridge = this.host.bridgeOwning({ agentId, sessionId })
      if (bridge !== undefined) return bridge.stderrTail
    }
    for (const session of this.host.sessions()) {
      if (session.agentId !== agentId) continue
      const bridge = this.host.bridgeOwning({ agentId, sessionId: session.sessionId })
      if (bridge !== undefined) return bridge.stderrTail
    }
    return []
  }

  private pendingAsksOf(agentId: string, sessionId: string): AcpPendingAskDiagnostics[] {
    const bridge = this.host.bridgeOwning({ agentId, sessionId })
    if (bridge === undefined) return []
    const asks: AcpPendingAskDiagnostics[] = []
    for (const p of bridge.permissions?.pendingViews() ?? []) {
      if (p.sessionId !== sessionId) continue
      asks.push({
        kind: 'permission',
        requestId: p.requestId,
        label: p.reason ?? p.toolName,
        ...(p.askKind === undefined ? {} : { askKind: p.askKind }),
        ...(p.deadlineAt === undefined ? {} : { deadlineAt: p.deadlineAt }),
      })
    }
    for (const e of bridge.elicitations?.pendingViews() ?? []) {
      if (e.sessionId !== sessionId) continue
      const title = e.title !== undefined && e.title.trim() !== '' ? e.title : undefined
      asks.push({
        kind: 'elicitation',
        requestId: e.requestId,
        ...(e.toolCallId === undefined ? {} : { toolCallId: e.toolCallId }),
        label: title ?? (e.message !== '' ? e.message : 'form'),
        fieldCount: e.fields.length,
        ...(e.deadlineAt === undefined ? {} : { deadlineAt: e.deadlineAt }),
      })
    }
    return asks
  }

  /** Every live session's diagnostic facts, read off the registry's records. */
  private sessionFacts(): DiagnosticsSessionFacts[] {
    const facts: DiagnosticsSessionFacts[] = []
    for (const session of this.host.sessions()) facts.push(sessionFactsOf(session))
    return facts
  }
}
