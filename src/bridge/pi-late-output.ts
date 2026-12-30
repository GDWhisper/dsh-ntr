/**
 * Deliver Pi (`pi-acp` + `pi-subagents`) post-turn background completion
 * notifications by tailing the parent session JSONL read-only.
 *
 * `pi-acp` does not forward Pi's `custom_message` (`customType:
 * "subagent-notify"`) frames over ACP. When a detached subagent finishes after
 * the parent turn closed without `subagent_wait`, the completion text lands
 * only in the parent session JSONL. This watcher reads newly appended complete
 * lines from the byte offset captured at `arm()`, skips
 * `subagent-notify-pending` duplicates, dedupes by entry `id`, and wakes the
 * chat via `deliverLateReport` / `deliverLateFailure` (`echoGuard: false`).
 *
 * Strictly read-only and non-controlling: never closes a turn, sends a prompt,
 * kills a process, or writes to Pi's files.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { isPiCommand, type AcpAgentDef } from '../protocol.ts'
import { findPiParentSessionFile } from './pi-subagents-files.ts'
import { PI_ADAPTER_ID } from './pi-subagent-poll.ts'
import { factDispatchesOf } from './subagent-adapter.ts'
import { dispatchWithinWindows } from './turn-facts.ts'
import { lifecycleOf } from './session-lifecycle.ts'
import type { LiveSession } from './turn-stream.ts'
import type { BridgeTuning } from './types.ts'

const MAX_TAIL_BYTES = 2 * 1024 * 1024
const MAX_SEEN_IDS = 256
const FALLBACK_SILENCE_MS = 2_400_000
const FALLBACK_OPEN_TOOL_CEILING_MS = 7_200_000

interface PiLateWatch {
  readonly session: LiveSession
  readonly filePath: string
  offset: number
  skippingLine: boolean
  seenIds: Set<string>
  pollTimer?: ReturnType<typeof setInterval>
  deadlineTimer?: ReturnType<typeof setTimeout>
  ceilingTimer?: ReturnType<typeof setTimeout>
  finished: boolean
  stop: () => void
}

/** What {@link PiLateOutputService} needs from the bridge manager, injected. */
export interface PiLateOutputDeps {
  /** Override whether an agent definition is Pi (test seam; defaults to `isPiCommand`). */
  isAgent?(def: AcpAgentDef): boolean
  /** Resolve Pi's agent root directory for `def`. */
  agentDir(def: AcpAgentDef): string | undefined
  /** Live tuning object (reuses `agyLateOutput*` bounds). */
  tuning(): Required<BridgeTuning>
  /** Shared dispatch silence windows so stuck dispatches cannot pin this watch forever. */
  silenceWindows?(): { silenceMs: number; openToolCeilingMs: number }
  host: {
    defOf(agentId: string): AcpAgentDef | undefined
    isBusy(session: LiveSession): boolean
    deliver(session: LiveSession, text: string, failure?: boolean): boolean
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function extractNotifyContent(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return ''
  const parts: string[] = []
  for (const item of value) {
    const rec = asRecord(item)
    if (rec?.type === 'text' && typeof rec.text === 'string' && rec.text !== '') parts.push(rec.text)
  }
  return parts.join('\n').trim()
}

function hasPendingPiDispatch(
  session: LiveSession,
  silenceWindows: { silenceMs: number; openToolCeilingMs: number },
  now: number,
): boolean {
  const dispatches = factDispatchesOf(session, PI_ADAPTER_ID)
  if (dispatches === undefined) return false
  for (const dispatch of dispatches.values()) {
    if (dispatch.terminal !== undefined) continue
    if (dispatchWithinWindows(dispatch, silenceWindows.silenceMs, silenceWindows.openToolCeilingMs, now)) {
      return true
    }
  }
  return false
}

function recordSeen(set: Set<string>, id: string): void {
  set.add(id)
  if (set.size > MAX_SEEN_IDS) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

export class PiLateOutputService {
  private readonly watches = new Map<string, PiLateWatch>()

  constructor(private readonly deps: PiLateOutputDeps) {}

  get armedCount(): number {
    return this.watches.size
  }

  /** Whether this session currently has an active Pi parent-JSONL watch. */
  isWatching(session: LiveSession): boolean {
    return this.watches.has(session.sessionId)
  }

  /** Arm a read-only tail watch after a Pi chat turn closed cleanly. */
  arm(session: LiveSession, _closedAt: number): void {
    const tuning = this.deps.tuning()
    if (!tuning.agyLateOutput) return
    if (tuning.agyLateOutputMaxMs <= 0) return
    if (session.dshSessionId === undefined) return
    if (lifecycleOf(session) !== 'live') return
    const def = this.deps.host.defOf(session.agentId)
    if (def === undefined || !this.matchesAgent(def)) return
    const agentDir = this.deps.agentDir(def)
    if (agentDir === undefined || agentDir === '') return
    const filePath = findPiParentSessionFile(agentDir, session.acpSessionId)
    if (filePath === undefined) return

    let offset = 0
    try {
      const info = statSync(filePath)
      if (!info.isFile()) return
      offset = info.size
    } catch {
      return
    }

    this.disarm(session)

    const watch: PiLateWatch = {
      session,
      filePath,
      offset,
      skippingLine: false,
      seenIds: new Set(),
      finished: false,
      stop: () => { this.disarmWatch(watch) },
    }
    const pollMs = Math.max(1, tuning.agyLateOutputPollMs)
    const pollTimer = setInterval(() => { this.poll(watch) }, pollMs)
    pollTimer.unref?.()
    watch.pollTimer = pollTimer
    this.armIdleDeadline(watch)

    const ceilingMs = tuning.agyLateOutputCeilingMs
    if (ceilingMs > 0) {
      const ceilingTimer = setTimeout(() => { this.disarmWatch(watch) }, Math.max(1, ceilingMs))
      ceilingTimer.unref?.()
      watch.ceilingTimer = ceilingTimer
    }

    this.watches.set(session.sessionId, watch)
    session.stopLateWatch = watch.stop
  }

  /** Stop this session's watch, if any. Idempotent. */
  disarm(session: LiveSession): void {
    const watch = this.watches.get(session.sessionId)
    if (watch !== undefined) this.disarmWatch(watch)
    else if (session.stopLateWatch !== undefined) session.stopLateWatch = undefined
  }

  private matchesAgent(def: AcpAgentDef): boolean {
    return this.deps.isAgent === undefined ? isPiCommand(def) : this.deps.isAgent(def)
  }

  private poll(watch: PiLateWatch): void {
    if (watch.finished) return
    const session = watch.session
    if (lifecycleOf(session) !== 'live' || this.deps.host.isBusy(session)) {
      this.disarmWatch(watch)
      return
    }

    let size: number
    try {
      const info = statSync(watch.filePath)
      if (!info.isFile()) return
      size = info.size
    } catch {
      return
    }
    if (size < watch.offset) {
      watch.offset = size
      watch.skippingLine = false
      return
    }
    if (size === watch.offset) return

    const toRead = Math.min(size - watch.offset, MAX_TAIL_BYTES)
    let chunk: Buffer
    let fd: number | undefined
    try {
      fd = openSync(watch.filePath, 'r')
      const buf = Buffer.allocUnsafe(toRead)
      let read = 0
      while (read < toRead) {
        const n = readSync(fd, buf, read, toRead - read, watch.offset + read)
        if (n <= 0) break
        read += n
      }
      chunk = buf.subarray(0, read)
    } catch {
      return
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch { /* ignore */ }
      }
    }
    if (chunk.length === 0) return

    if (watch.skippingLine) {
      const firstNewline = chunk.indexOf(0x0a)
      if (firstNewline < 0) {
        watch.offset += chunk.length
        this.armIdleDeadline(watch)
        return
      }
      watch.offset += firstNewline + 1
      watch.skippingLine = false
      chunk = chunk.subarray(firstNewline + 1)
      if (chunk.length === 0) {
        this.armIdleDeadline(watch)
        return
      }
    }

    const lastNewline = chunk.lastIndexOf(0x0a)
    if (lastNewline < 0) {
      if (chunk.length >= MAX_TAIL_BYTES) {
        // Oversized single JSONL line: skip forward to its newline instead of
        // re-reading the same 2 MiB prefix forever and blocking later notifies.
        watch.offset += chunk.length
        watch.skippingLine = true
        this.armIdleDeadline(watch)
      }
      return
    }
    const completeBytes = chunk.subarray(0, lastNewline + 1)
    watch.offset += completeBytes.length
    this.armIdleDeadline(watch)

    const lines = completeBytes.toString('utf8').split('\n')
    for (const rawLine of lines) {
      if (watch.finished) return
      const line = rawLine.trim()
      if (line === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      const obj = asRecord(parsed)
      if (obj === undefined) continue
      if (obj.type !== 'custom_message' || obj.customType !== 'subagent-notify') continue
      const id = typeof obj.id === 'string' && obj.id !== '' ? obj.id : undefined
      if (id !== undefined) {
        if (watch.seenIds.has(id)) continue
        recordSeen(watch.seenIds, id)
      }
      const content = extractNotifyContent(obj.content)
      if (content === '') continue
      const failure = /^Background task failed\b/i.test(content)
      try {
        this.deps.host.deliver(session, content, failure)
      } catch {
        // Fail-open: timer callbacks must never throw.
      }
    }
  }

  private windows(): { silenceMs: number; openToolCeilingMs: number } {
    return this.deps.silenceWindows?.() ?? {
      silenceMs: FALLBACK_SILENCE_MS,
      openToolCeilingMs: FALLBACK_OPEN_TOOL_CEILING_MS,
    }
  }

  private armIdleDeadline(watch: PiLateWatch): void {
    if (watch.deadlineTimer !== undefined) clearTimeout(watch.deadlineTimer)
    const timer = setTimeout(() => {
      watch.deadlineTimer = undefined
      if (!watch.finished && hasPendingPiDispatch(watch.session, this.windows(), Date.now())) {
        this.armIdleDeadline(watch)
        return
      }
      this.disarmWatch(watch)
    }, Math.max(1, this.deps.tuning().agyLateOutputMaxMs))
    timer.unref?.()
    watch.deadlineTimer = timer
  }

  private disarmWatch(watch: PiLateWatch): void {
    if (watch.finished) return
    watch.finished = true
    if (watch.pollTimer !== undefined) clearInterval(watch.pollTimer)
    if (watch.deadlineTimer !== undefined) clearTimeout(watch.deadlineTimer)
    if (watch.ceilingTimer !== undefined) clearTimeout(watch.ceilingTimer)
    const key = watch.session.sessionId
    if (this.watches.get(key) === watch) this.watches.delete(key)
    if (watch.session.stopLateWatch === watch.stop) watch.session.stopLateWatch = undefined
  }
}
