/**
 * Diagnostics collection + retention (host half).
 *
 * Two entry points, ONE snapshot shape:
 * - `snapshot()` builds a report on demand (`diagnostics/snapshot`), and is
 *   what the settings page's copy button calls.
 * - `recordFailure()` builds the same report when a turn ends BADLY, and writes
 *   it to the plugin's `diagnostics/` directory so it survives a page refresh,
 *   a host restart and the user's own forgetfulness. A user who only thinks of
 *   reporting a problem the next day can still hand over the evidence.
 *
 * Retention is bounded on purpose (see `pruneReports`): this directory is a
 * debugging aid, not an archive.
 *
 * Every capability arrives through {@link DiagnosticsHost}, so this module never
 * imports `manager.ts` and stays testable without spawning an agent.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AcpDiagnosticsSnapshot,
  AcpDiagnosticsTrigger,
  AcpPendingAskDiagnostics,
  AcpSessionDiagnostics,
  DiagnosticsListResult,
  DiagnosticsReportFile,
} from '../protocol.ts'
import {
  DIAGNOSTICS_KEPT_FILES,
  DIAGNOSTICS_MAX_SESSIONS,
  DIAGNOSTICS_MAX_STORED,
} from '../protocol.ts'
import { buildAgentDiagnostics, buildSessionDiagnostics, compareReportNames, diagnosticsFileName, diagnosticsText, pruneReports } from './diagnostics.ts'
import { isSettling, lifecycleOf, type SessionLifecycle, type TurnSlot } from './session-lifecycle.ts'

/**
 * A retained report's file name.
 *
 * The kind alternation is a CLOSED set (matching `AcpDiagnosticsTriggerKind`
 * plus nothing else), so parsing can anchor on it and keep the rest as the agent
 * half. A disambiguation suffix (`-<n>`, added when two sessions of one agent
 * fail in the same millisecond) is stripped only when it is purely numeric and
 * would otherwise be the whole tail — see {@link agentIdFromReportName}.
 */
const REPORT_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(inactivity_timeout|agent_crashed|start_failed)-([^/\\]+)\.txt$/

/**
 * The agent id inside a report name.
 *
 * A name is `<iso>-<kind>-<agent>[-<n>]`, where `-<n>` is only added when two
 * reports of the same agent would otherwise collide in the same millisecond.
 * The tail therefore cannot be split by inspection alone: `codebuddy-2` is a
 * plausible agent id AND a plausible suffixed `codebuddy`.
 *
 * Rather than guess, the caller supplies the names it actually holds, and a
 * trailing `-<n>` is stripped only when this report's OWN unsuffixed sibling is
 * present. Two reports colliding is precisely the case that mints a suffix, so
 * the sibling exists exactly then and not otherwise. Anything else keeps its
 * tail verbatim — a suffix that is not needed is never invented by the writer,
 * so a missing sibling means we are looking at a literal agent id.
 */
function agentIdFromReportName(tail: string, names: ReadonlySet<string>, self: string): string {
  if (!/-\d+$/.test(tail)) return tail
  // Build the sibling's name from SELF, not from `tail`: relying on a second
  // `.replace(tail, …)` is both redundant and wrong when the tail occurs twice.
  const sibling = self.slice(0, self.length - '.txt'.length).replace(/-\d+$/, '') + '.txt'
  return sibling !== self && names.has(sibling) ? tail.replace(/-\d+$/, '') : tail
}

/** One live session's read-only facts, as the collector needs them. */
export interface DiagnosticsSessionFacts {
  sessionId: string
  agentId: string
  acpSessionId: string
  cwd: string
  title?: string
  /** The WIRE vocabulary: the protocol says `released` where the record says `parked`. */
  lifecycle: 'live' | 'released' | 'closed'
  running: boolean
  settling: boolean
  dshSessionId?: string
  modelId?: string
  reasoningEffort?: string
  currentModeId?: string
  lastAgentActivityAt?: number
  activeToolCalls: string[]
  releaseCause?: string
  releaseReason?: string
  turnSeq?: number
  orphanPromptTurnSeq?: number
  pendingAsks?: AcpPendingAskDiagnostics[]
}

/** One agent process's read-only facts. */
export interface DiagnosticsAgentFacts {
  id: string
  title?: string
  state: string
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
  agentInfo?: { name?: string; title?: string; version?: string }
  loadSession?: boolean
  liveSessions: string[]
  lastError?: string
  turnStallMs: number
  turnStallToolMs: number
}

/** What the collector needs from the manager, injected. */
export interface DiagnosticsHost {
  /** The configured agent definition, for the launch command + env KEY names. */
  agentFacts(): DiagnosticsAgentFacts[]
  /** Every live / parked session, in registry order. */
  sessionFacts(): DiagnosticsSessionFacts[]
  /** A session's transcript ring, newest last (bounded here before rendering). */
  transcriptOf(sessionId: string): Array<{ seq: number; update: unknown }>
  /**
   * The raw stderr tail of the process serving ONE session, if that process is up.
   *
   * Takes the session, not just the agent, because an isolated agent (`child` /
   * `probe`, and `chat` under `allowChatDelegate`) runs one process per scope:
   * answering with a sibling process's stderr would attach another
   * conversation's evidence to this failure.
   */
  stderrTailOf(agentId: string, sessionId: string | undefined): readonly string[] | undefined
  /** Pending permission and elicitation asks waiting on a human for one session. */
  pendingAsksOf?(agentId: string, sessionId: string): AcpPendingAskDiagnostics[]
  /** The installed plugin version, when the host half reports one. */
  version?(): string | undefined
  /** The tuning in force right now. */
  tuning(): { turnStallMs: number; turnStallToolMs: number; idleTimeoutMs: number }
  /** Where retained reports live; `undefined` disables retention. */
  diagnosticsDir?(): string | undefined
  /** Non-fatal problems to surface (a file that could not be read, etc.). */
  note(message: string): void
}

/** Everything the collector reads off one `LiveSession`, without importing its type. */
export interface LiveSessionLike {
  sessionId: string
  agentId: string
  acpSessionId: string
  cwd: string
  title?: string
  dshSessionId?: string
  modelId?: string
  reasoningEffort?: string
  running: boolean
  lastAgentActivityAt: number
  activeToolCalls: Set<string>
  releaseCause?: string
  releaseReason?: string
  turnSeq: number
  orphanPromptTurnSeq?: number
  modes?: { currentModeId?: string }
  transcript: { since(afterSeq: number): Array<{ seq: number; update: unknown }> }
  /** The lifecycle record; `parked` is the protocol's `released`. */
  lifecycle?: SessionLifecycle
  /** The claimed settle gate, when a turn has not settled yet. */
  turnSlot?: TurnSlot
}

/**
 * The record's lifecycle in the PROTOCOL's vocabulary.
 *
 * The session record says `parked` (its own word for "agent process released,
 * record resumable"); every wire surface — `SessionView.released`, the docs —
 * says `released`. A diagnostic that echoed the internal word would send a
 * maintainer looking for a state the public contract does not have.
 */
export function wireLifecycle(lifecycle: SessionLifecycle): 'live' | 'released' | 'closed' {
  return lifecycle === 'parked' ? 'released' : lifecycle
}

/**
 * Project a live session into the collector's fact shape.
 *
 * Kept next to the service (not in `manager.ts`) so the one place that knows
 * which fields a diagnostic may read is this file: adding a field to the report
 * is a deliberate act, not a side effect of a session record growing one.
 */
export function sessionFactsOf(session: LiveSessionLike): DiagnosticsSessionFacts {
  return {
    sessionId: session.sessionId,
    agentId: session.agentId,
    acpSessionId: session.acpSessionId,
    cwd: session.cwd,
    ...(session.title === undefined ? {} : { title: session.title }),
    lifecycle: wireLifecycle(lifecycleOf(session)),
    running: session.running,
    // The CONTRACT is "the agent has not settled its `session/prompt` yet", not
    // "the prompt slot is still held": a cancelled turn releases the slot
    // immediately while the settle gate stays closed until the agent answers.
    // `isSettling` is the same projection `SessionView.settled` uses, so the
    // report cannot disagree with the composer.
    settling: isSettling(session),
    ...(session.dshSessionId === undefined ? {} : { dshSessionId: session.dshSessionId }),
    ...(session.modelId === undefined ? {} : { modelId: session.modelId }),
    ...(session.reasoningEffort === undefined ? {} : { reasoningEffort: session.reasoningEffort }),
    ...(session.modes?.currentModeId === undefined ? {} : { currentModeId: session.modes.currentModeId }),
    lastAgentActivityAt: session.lastAgentActivityAt,
    activeToolCalls: [...session.activeToolCalls],
    ...(session.releaseCause === undefined ? {} : { releaseCause: session.releaseCause }),
    ...(session.releaseReason === undefined ? {} : { releaseReason: session.releaseReason }),
    turnSeq: session.turnSeq,
    ...(session.orphanPromptTurnSeq === undefined ? {} : { orphanPromptTurnSeq: session.orphanPromptTurnSeq }),
  }
}

export class DiagnosticsService {
  constructor(private readonly host: DiagnosticsHost) {}

  /**
   * Build one snapshot.
   *
   * `agentIds` narrows the report to the agents a failure involved; omitting it
   * describes the whole deployment (what the copy button wants, since an
   * unexplained failure often spans a restart or two agents).
   *
   * `sessionIds` narrows to a SET of conversations. The automatic failure report
   * uses it: a report is about one failure, and carrying the deployment's other
   * conversations into a file the user pastes in public is a privacy leak that
   * buys nothing — the agent's own block already supplies the process context.
   * A crash is exactly why this is a set: one dead process takes every chat it
   * served down with it. An EMPTY array means "no conversation was involved"
   * (a start that never reached a session) and must not be read as "all".
   */
  snapshot(options: { agentIds?: readonly string[]; sessionIds?: readonly string[]; trigger?: AcpDiagnosticsTrigger } = {}): AcpDiagnosticsSnapshot {
    const at = Date.now()
    const scope = options.agentIds === undefined ? undefined : new Set(options.agentIds)
    const sessionScope = options.sessionIds === undefined ? undefined : new Set(options.sessionIds)
    const allSessions = this.host.sessionFacts()
    const sessions = allSessions.filter(facts => {
      if (scope !== undefined && !scope.has(facts.agentId)) return false
      if (sessionScope !== undefined && !sessionScope.has(facts.sessionId)) return false
      return true
    })
    // Busiest first: a running session is the one a report is usually about.
    // Every TARGET session is pinned to the front, so the cap can never push one
    // out — a report about session X that omits X is worse than useless, and a
    // crash names several.
    const orderedSessions = [...sessions]
      .sort((a, b) => {
        if (sessionScope !== undefined) {
          const pinned = Number(sessionScope.has(b.sessionId)) - Number(sessionScope.has(a.sessionId))
          if (pinned !== 0) return pinned
        }
        return Number(b.running) - Number(a.running)
      })
      .slice(0, DIAGNOSTICS_MAX_SESSIONS)

    const agents = this.host.agentFacts()
      .filter(facts => scope === undefined || scope.has(facts.id))
      .map(facts => buildAgentDiagnostics(
        {
          id: facts.id,
          ...(facts.title === undefined ? {} : { title: facts.title }),
          state: facts.state,
          command: facts.command,
          args: facts.args,
          ...(facts.cwd === undefined ? {} : { cwd: facts.cwd }),
          ...(facts.agentInfo === undefined ? {} : { agentInfo: facts.agentInfo }),
          ...(facts.loadSession === undefined ? {} : { loadSession: facts.loadSession }),
          liveSessions: facts.liveSessions,
          ...(facts.lastError === undefined ? {} : { lastError: facts.lastError }),
          turnStallMs: facts.turnStallMs,
          turnStallToolMs: facts.turnStallToolMs,
        },
        // Pass the report's first target session (when there is one) so the
        // stderr comes from the PROCESS that served the failure, not a sibling.
        // Any of the target ids resolves to the same process: a crash scopes to
        // every conversation of one bridge.
        this.host.stderrTailOf(facts.id, options.sessionIds?.[0]) ?? [],
        facts.env,
      ))

    const version = this.host.version?.()
    // Notes raised WHILE collecting (an unreadable transcript) belong to THIS
    // snapshot: the host's `note` hook is a sink the caller may or may not
    // forward, so they are collected here and rendered below rather than being
    // assumed to arrive somewhere else.
    const collected: string[] = []
    const note = (message: string): void => {
      collected.push(message)
      this.host.note(message)
    }
    const snapshot: AcpDiagnosticsSnapshot = {
      at,
      ...(version === undefined ? {} : { version }),
      platform: { platform: process.platform, arch: process.arch, node: process.versions.node },
      tuning: this.host.tuning(),
      agents,
      sessions: orderedSessions.map(facts => this.sessionDiagnostics(facts, at, note)),
      ...(options.trigger === undefined ? {} : { trigger: options.trigger }),
      notes: collected,
      text: '',
    }
    // `text` is rendered once, at the end, from the FINAL snapshot: it is what
    // the copy button and the retained file both carry, so it must never lag
    // the structured half.
    snapshot.text = diagnosticsText(snapshot)
    return snapshot
  }

  private sessionDiagnostics(
    facts: DiagnosticsSessionFacts,
    at: number,
    note: (message: string) => void,
  ): AcpSessionDiagnostics {
    let frames: Array<{ seq: number; update: unknown }> = []
    try {
      frames = this.host.transcriptOf(facts.sessionId)
    } catch (error) {
      note(`could not read transcript of ${facts.sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    }
    let pendingAsks = facts.pendingAsks
    if (pendingAsks === undefined && this.host.pendingAsksOf !== undefined) {
      try {
        pendingAsks = this.host.pendingAsksOf(facts.agentId, facts.sessionId)
      } catch (error) {
        note(`could not read pending asks of ${facts.sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return buildSessionDiagnostics(
      {
        sessionId: facts.sessionId,
        agentId: facts.agentId,
        acpSessionId: facts.acpSessionId,
        cwd: facts.cwd,
        ...(facts.title === undefined ? {} : { title: facts.title }),
        lifecycle: facts.lifecycle,
        running: facts.running,
        settling: facts.settling,
        ...(facts.dshSessionId === undefined ? {} : { dshSessionId: facts.dshSessionId }),
        ...(facts.modelId === undefined ? {} : { modelId: facts.modelId }),
        ...(facts.reasoningEffort === undefined ? {} : { reasoningEffort: facts.reasoningEffort }),
        ...(facts.currentModeId === undefined ? {} : { currentModeId: facts.currentModeId }),
        ...(facts.lastAgentActivityAt === undefined ? {} : {
          lastAgentActivityAt: facts.lastAgentActivityAt,
          msSinceAgentActivity: Math.max(0, at - facts.lastAgentActivityAt),
        }),
        activeToolCalls: facts.activeToolCalls,
        ...(facts.releaseCause === undefined ? {} : { releaseCause: facts.releaseCause }),
        ...(facts.releaseReason === undefined ? {} : { releaseReason: facts.releaseReason }),
        turnSeq: facts.turnSeq,
        ...(facts.orphanPromptTurnSeq === undefined ? {} : { orphanPromptTurnSeq: facts.orphanPromptTurnSeq }),
        ...(pendingAsks === undefined ? {} : { pendingAsks }),
      },
      frames,
    )
  }

  /**
   * Write one report for a failure worth keeping, then prune the directory.
   *
   * NEVER throws: this runs on the failure path of an already-broken turn, and
   * a diagnostic that turns a bad turn into a crashed host is worse than no
   * diagnostic. A failed write is reported as a note, not an exception.
   */
  recordFailure(trigger: AcpDiagnosticsTrigger): string | undefined {
    try {
      const dir = this.host.diagnosticsDir?.()
      if (dir === undefined || dir === '') return undefined
      mkdirSync(dir, { recursive: true })
      const snapshot = this.snapshot({
        trigger,
        // Narrow to the agent the failure happened on: a report about one
        // failure must not carry OTHER agents' command lines and cwds into a
        // file the user is about to paste in public.
        agentIds: [trigger.agentId],
        // Narrow further to the conversations this failure actually affected.
        // `trigger.sessionIds` is absent when none were involved (a start that
        // never reached a session), which correctly widens to the whole agent.
        ...(trigger.sessionIds === undefined ? {} : { sessionIds: trigger.sessionIds }),
      })
      // Two sessions of the SAME agent can stall within one scan tick, i.e. the
      // same millisecond. Bump a suffix until the name is free: overwriting the
      // first report would destroy exactly the evidence one of them needed.
      const name = this.freeName(dir, snapshot.at, trigger)
      writeFileSync(join(dir, name), snapshot.text, 'utf-8')
      this.prune(dir)
      return name
    } catch (error) {
      this.host.note(`could not write diagnostics report: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** The first file name at or above this timestamp that does not exist yet. */
  private freeName(dir: string, at: number, trigger: AcpDiagnosticsTrigger): string {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const candidate = diagnosticsFileName(at, trigger, attempt)
      if (!existsSync(join(dir, candidate))) return candidate
    }
    // Pathological: a hundred reports in one millisecond. Fall back to a name
    // that is still unique by construction rather than overwriting anything.
    return diagnosticsFileName(at + 1, trigger)
  }

  /** Drop everything past {@link DIAGNOSTICS_KEPT_FILES}, oldest first. */
  private prune(dir: string): void {
    try {
      pruneReports(this.listReports(dir), DIAGNOSTICS_KEPT_FILES).forEach(name => {
        try { rmSync(join(dir, name), { force: true }) } catch { /* best effort */ }
      })
    } catch {
      // A directory we cannot read is not a reason to fail the write we just made.
    }
  }

  /**
   * The retained reports, newest first (bounded for the wire).
   *
   * Ordered by NAME through the same {@link compareReportNames} retention uses,
   * NOT by mtime. The name carries the stamp the writer took, so it stays
   * correct on filesystems whose mtime is coarser than a millisecond (every
   * report of one scan tick would tie, and an `at`-keyed sort then falls back to
   * arbitrary `readdir` order). Sharing the comparator is the point: a list and
   * a retention pass that disagree would show one report and delete another.
   *
   * The whole name set goes in with it, so an agent id that itself ends in
   * `-<digits>` is not mistaken for a collision suffix.
   */
  list(dir: string): DiagnosticsListResult {
    const files = this.listReports(dir)
    const present = new Set(files.map(file => file.name))
    return {
      reports: files
        .sort((a, b) => compareReportNames(b.name, a.name, present))
        .slice(0, DIAGNOSTICS_MAX_STORED),
    }
  }

  private listReports(dir: string): DiagnosticsReportFile[] {
    const reports: DiagnosticsReportFile[] = []
    let names: string[]
    try {
      if (!existsSync(dir)) return []
      names = readdirSync(dir)
    } catch (error) {
      // `diagnostics/` exists but is not a readable directory (a file where the
      // folder should be, a permission problem). Listing is a READ path: it
      // answers "nothing to show" and records why, instead of failing the RPC.
      this.host.note(`could not list diagnostics reports: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
    const present = new Set(names)
    for (const name of names) {
      if (!name.endsWith('.txt')) continue
      const full = join(dir, name)
      let bytes: number
      let at: number
      try {
        const stats = statSync(full)
        if (!stats.isFile()) continue
        bytes = stats.size
        at = stats.mtimeMs
      } catch { continue }
      const match = REPORT_NAME.exec(name)
      const kind = match?.[1]
      const tail = match?.[2]
      reports.push({
        name,
        at: Math.round(at),
        bytes,
        kind: kind === 'inactivity_timeout' || kind === 'agent_crashed' || kind === 'start_failed' ? kind : 'manual',
        ...(tail === undefined ? {} : { agentId: agentIdFromReportName(tail, present, name) }),
      })
    }
    return reports
  }

  /** One report's text, by file name (validated to stay inside the directory). */
  read(dir: string, name: string): string | undefined {
    // Reject a PATH, not a substring: an agent id may legally contain `..`
    // (`AGENT_ID_PATTERN` allows runs of dots), and refusing `a..b` would make
    // that agent's reports list but never open. `/` and `\` are the real
    // separators on the platforms this runs on, and a bare `.` / `..` is the
    // only name that would escape the directory without one.
    if (name === '' || name === '.' || name === '..') return undefined
    if (/[/\\]/.test(name)) return undefined
    const full = join(dir, name)
    try {
      if (!statSync(full).isFile()) return undefined
      return readFileSync(full, 'utf-8')
    } catch {
      return undefined
    }
  }
}
