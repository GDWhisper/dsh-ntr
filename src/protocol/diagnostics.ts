/**
 * Failure diagnostics: ONE bounded, copy-pasteable snapshot a user can hand to
 * a maintainer when something goes wrong.
 *
 * WHY THIS EXISTS
 * A turn can end with a message that names no cause — the stall watchdog's
 * "sent no activity for 600s" is the canonical case, because silence is all it
 * ever observed. Everything that WOULD explain it was already on the host
 * (the agent's stderr, the raw ACP frames, the session's timing) and none of it
 * was reachable from the browser, so the only thing a user could report was the
 * sentence that was already on screen.
 *
 * DESIGN CONSTRAINTS
 * - Bounded: every list here is capped by a constant in this file. A diagnostic
 *   that can grow without limit eventually fails to paste anywhere.
 * - Redacted: {@link AcpAgentDiagnostics.envKeys} carries NAMES ONLY. Values are
 *   never part of the snapshot — an agent's env is arbitrary user configuration
 *   and routinely holds API keys (see `AcpAgentDef.env`).
 * - Browser-safe: pure types and pure constants, no Node APIs.
 */

/** How many trailing stderr lines one agent's diagnostic carries. */
export const DIAGNOSTICS_STDERR_LINES = 40

/** How many recent ACP transcript frames the per-session diagnostic summarizes. */
export const DIAGNOSTICS_TRANSCRIPT_FRAMES = 12

/** How many sessions one snapshot describes (the busiest first). */
export const DIAGNOSTICS_MAX_SESSIONS = 12

/** How long one summarized frame's preview text may be. */
export const DIAGNOSTICS_FRAME_PREVIEW_CHARS = 240

/** How many stored failure reports `diagnostics/list` returns. */
export const DIAGNOSTICS_MAX_STORED = 20

/** Retained on-disk failure reports; older ones are pruned on write. */
export const DIAGNOSTICS_KEPT_FILES = 20

/**
 * One summarized ACP frame from the session's transcript ring.
 *
 * A frame is summarized, never replayed: the raw `session/update` payload is
 * the agent's own data and can be arbitrarily large, so the snapshot keeps what
 * identifies the frame (`kind`, `toolCallId`) plus a capped preview.
 */
export interface AcpTranscriptFrameSummary {
  seq: number
  /** The `sessionUpdate` discriminator, or `'(none)'` for a shapeless payload. */
  kind: string
  /** Epoch ms the host folded the frame. */
  at?: number
  toolCallId?: string
  toolStatus?: string
  /** Capped, single-line preview of the frame's own text. */
  preview?: string
}

/** One pending permission or elicitation ask waiting on a human. */
export interface AcpPendingAskDiagnostics {
  kind: 'permission' | 'elicitation'
  requestId: string
  toolCallId?: string
  label: string
  askKind?: 'approval' | 'question'
  fieldCount?: number
  deadlineAt?: number
}

/** What one live (or parked) ACP session reports about itself. */
export interface AcpSessionDiagnostics {
  sessionId: string
  agentId: string
  acpSessionId: string
  cwd: string
  title?: string
  /** The lifecycle the session is in right now. */
  lifecycle: 'live' | 'released' | 'closed'
  running: boolean
  /** The agent has not settled its `session/prompt` yet. */
  settling: boolean
  /** Chat sessions carry the DSH conversation id; `/acp` sessions do not. */
  dshSessionId?: string
  modelId?: string
  reasoningEffort?: string
  currentModeId?: string
  /**
   * Silence, as the stall watchdog measures it: `msSinceAgentActivity` counts
   * from the last sign of life (any `session/update`, an ask arriving or being
   * answered, a turn start). This is the number that explains an
   * `INACTIVITY_TIMEOUT` — the raw fact the turn error never carried.
   */
  msSinceAgentActivity?: number
  /** When that last sign of life landed (epoch ms). */
  lastAgentActivityAt?: number
  /** Tool calls the agent announced and never finished, by `toolCallId`. */
  activeToolCalls: string[]
  /** Who or what cancelled this turn, when a cancel is on record. */
  releaseCause?: string
  releaseReason?: string
  /** Turn generation; a force-finalized turn leaves its mark on this. */
  turnSeq?: number
  /** The turn the watchdog force-finalized, if any (see `LiveSession.orphanPromptTurnSeq`). */
  orphanPromptTurnSeq?: number
  /** Transcript frames behind the turn's failure, newest last. */
  recentFrames: AcpTranscriptFrameSummary[]
  /** How many frames the session's transcript ring currently holds. */
  transcriptFrames: number
  /** Outstanding permission or elicitation asks holding the stall watchdog off. */
  pendingAsks?: AcpPendingAskDiagnostics[]
}

/** One configured agent process, as the diagnostic reports it. */
export interface AcpAgentDiagnostics {
  id: string
  title?: string
  state: string
  /** The full launch command line, as configured (needed to reproduce a launch). */
  command: string
  args: string[]
  cwd?: string
  /**
   * The agent's OWN stderr tail, newest last.
   *
   * Kept unconditionally here — unlike `AgentView.stderrTail`, which only rides
   * along while the process state is `error`. A force-finalized turn leaves a
   * perfectly healthy process behind, so that field is empty in exactly the
   * case this snapshot exists for.
   */
  stderrTail: string[]
  /** Environment variable NAMES only. Values are never captured. */
  envKeys: string[]
  agentInfo?: { name?: string; title?: string; version?: string }
  /** Whether the agent declared `session/load` (decides what the next message does). */
  loadSession?: boolean
  /** Live session ids this process is serving. */
  liveSessions: string[]
  lastError?: string
  /** Seconds of silence before the watchdog fires; `0` = the watchdog is off. */
  turnStallMs: number
  turnStallToolMs: number
}

/** The whole snapshot `diagnostics/snapshot` answers. */
export interface AcpDiagnosticsSnapshot {
  /** Epoch ms the snapshot was taken. */
  at: number
  /** The installed plugin version, when the host half reports one. */
  version?: string
  /** Host platform facts — the first thing a bug report needs. */
  platform: { platform: string; arch: string; node: string }
  /** The tuning the stall watchdog is running under right now. */
  tuning: { turnStallMs: number; turnStallToolMs: number; idleTimeoutMs: number }
  agents: AcpAgentDiagnostics[]
  sessions: AcpSessionDiagnostics[]
  /** The failure that triggered this snapshot, when it was written automatically. */
  trigger?: AcpDiagnosticsTrigger
  /** Non-fatal problems met WHILE collecting (a file that could not be read). */
  notes: string[]
  /** The human-readable report: exactly what the copy button puts on the clipboard. */
  text: string
}

/**
 * What ended a turn badly enough to auto-write a report.
 *
 * Deliberately a closed set of the failures a maintainer actually needs
 * evidence for: a stalled turn, a crashed process, or a failed start. A normal
 * refusal or a user cancel is not a defect and must not litter the directory.
 */
export type AcpDiagnosticsTriggerKind =
  | 'inactivity_timeout'
  | 'agent_crashed'
  | 'start_failed'

export interface AcpDiagnosticsTrigger {
  kind: AcpDiagnosticsTriggerKind
  agentId: string
  /**
   * The conversations this failure took down, if any.
   *
   * A SET rather than one id because a crash is one event with many victims: a
   * shared process serves every chat of its agent, and a report that named only
   * one of them would hide the tool calls and silence facts of the rest.
   */
  sessionIds?: readonly string[]
  /** The turn's error text, exactly as the conversation showed it. */
  message: string
  /** The conversation's plug-in code, when one was carried (`INACTIVITY_TIMEOUT`). */
  code?: string
}

/** `diagnostics/snapshot` payload: scoped to one agent, or the whole deployment. */
export interface DiagnosticsSnapshotPayload {
  agentId?: string
  sessionId?: string
}

/** `diagnostics/snapshot` result. */
export type DiagnosticsSnapshotResult = AcpDiagnosticsSnapshot

/** One auto-written failure report, as `diagnostics/list` describes it. */
export interface DiagnosticsReportFile {
  /** File name inside the plugin's `diagnostics/` directory. */
  name: string
  /** Epoch ms the report was written. */
  at: number
  bytes: number
  kind: AcpDiagnosticsTriggerKind | 'manual'
  agentId?: string
  message?: string
}

/** `diagnostics/list` result. */
export type DiagnosticsListResult = { reports: DiagnosticsReportFile[] }

/** `diagnostics/read` payload / result. */
export interface DiagnosticsReadPayload {
  name: string
}

export type DiagnosticsReadResult = { name: string; text: string }
