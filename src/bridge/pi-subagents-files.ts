/**
 * Pure filesystem discovery and wire/artifact parsers for `pi-acp` +
 * `pi-subagents` (see AGENTS/subagent-adapters.md).
 *
 * No manager imports and no state mutations — every helper is fail-open and
 * bounded so callers can safely run them from poll timers or detail reads.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import type { AcpAgentDef } from '../protocol.ts'
import { updateContentToText } from '../impl.ts'

export const PI_CHILD_PREFIX = 'pi:'

const MAX_STATUS_BYTES = 4 * 1024 * 1024
const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ASYNC_LAUNCH_RE = /\bAsync:\s*([^\r\n\[]+?)\s*\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i
const RESUME_FROM_RE = /\bRevived\s+(async|foreground)\s+subagent\s+from\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\./i
const RESUME_RUN_RE = /^\s*Revived\s+run:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/im
const RESUME_AGENT_RE = /^\s*Agent:\s*(.+?)\s*$/im
const RESUME_SESSION_RE = /^\s*Session:\s*(.+?)\s*$/im
const RESUME_ASYNC_DIR_RE = /^\s*Async\s+dir:\s*(.+?)\s*$/im
const WAIT_DONE_RE = /\bWaited\b.*?\bfor\s+run\s+"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";\s*done\.\s*Outcome:\s*([^\r\n]+)/i

export type PiSubagentToolName = 'subagent' | 'subagent_resume' | 'subagent_wait'

export interface PiAsyncLaunch {
  agent: string
  runId: string
}

export interface PiResumeInfo {
  mode: 'async' | 'foreground'
  fromRunId: string
  runId: string
  agent?: string
  sessionFile?: string
  asyncDir?: string
}

export interface PiWaitOutcome {
  runId: string
  outcome: string
  terminal?: 'completed' | 'failed' | 'cancelled'
}

export interface PiRunSnapshot {
  runId: string
  revivedFrom?: string
  toolCallId?: string
  parentSessionFile?: string
  sessionFile?: string
  agent?: string
  label?: string
  state: string
  isRunning: boolean
  terminal?: 'completed' | 'failed' | 'cancelled'
  error?: string
  startedAt?: number
  endedAt?: number
  lastActivityAt?: number
  turnCount: number
  toolCount: number
  processObserved: boolean
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseTimestamp(value: unknown): number | undefined {
  const numeric = finiteNumber(value)
  if (numeric !== undefined) return numeric
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** Whether `value` is a safe UUID-shaped pi-subagents run id (blocks path traversal). */
export function isPiRunId(value: string): boolean {
  return RUN_ID_PATTERN.test(value)
}

/** Strip `pi:` prefix from a persisted `childConversationId`. */
export function stripPiChildPrefix(childConversationId: string): string | undefined {
  if (!childConversationId.startsWith(PI_CHILD_PREFIX)) return undefined
  const id = childConversationId.slice(PI_CHILD_PREFIX.length)
  return isPiRunId(id) ? id : undefined
}

/** Resolve Pi's agent root directory (`PI_CODING_AGENT_DIR` or `~/.pi/agent`). */
export function piAgentDir(def?: Pick<AcpAgentDef, 'env'>): string {
  const fromDef = def?.env?.PI_CODING_AGENT_DIR
  if (typeof fromDef === 'string' && fromDef.trim() !== '') return resolve(fromDef.trim())
  const fromEnv = process.env.PI_CODING_AGENT_DIR
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return resolve(fromEnv.trim())
  return join(homedir(), '.pi', 'agent')
}

/** Candidate temp directories where `pi-subagents` keeps `pi-subagents-user-*`. */
export function piAsyncTempRoots(): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const candidate of [tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR]) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue
    const normalized = resolve(candidate.trim())
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(normalized)
  }
  return out
}

function readJsonBounded(filePath: string): Record<string, unknown> | undefined {
  try {
    const info = statSync(filePath)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_STATUS_BYTES) return undefined
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return asRecord(parsed)
  } catch {
    return undefined
  }
}

/** Identify which `pi-subagents` tool a wire `tool_call` / `tool_call_update` belongs to. */
export function parsePiToolName(raw: Record<string, unknown>): PiSubagentToolName | undefined {
  const candidates: unknown[] = [raw.name, raw.title]
  const meta = asRecord(raw._meta)
  if (meta !== undefined) {
    for (const [key, value] of Object.entries(meta)) {
      if (key.endsWith('/toolName') && typeof value === 'string') candidates.push(value)
      const nested = asRecord(value)
      if (nested !== undefined && typeof nested.toolName === 'string') candidates.push(nested.toolName)
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const name = candidate.trim().toLowerCase()
    if (name === 'subagent' || name === 'subagent_resume' || name === 'subagent_wait') return name
  }
  return undefined
}

/** Extract readable text from a wire update's `content` or `rawOutput`. */
export function piUpdateText(raw: Record<string, unknown>): string {
  if (raw.content !== undefined) {
    const text = typeof raw.content === 'string' ? raw.content : updateContentToText(raw.content)
    if (text.trim() !== '') return text
  }
  if (typeof raw.rawOutput === 'string' && raw.rawOutput.trim() !== '') return raw.rawOutput
  const output = asRecord(raw.rawOutput)
  if (output !== undefined && output.content !== undefined) {
    const text = typeof output.content === 'string' ? output.content : updateContentToText(output.content)
    if (text.trim() !== '') return text
  }
  return ''
}

/** Parse an async launch result (`Async: reviewer [<uuid>]`). */
export function parsePiSubagentAsyncLaunch(text: string): PiAsyncLaunch | undefined {
  const match = ASYNC_LAUNCH_RE.exec(text)
  if (match === null) return undefined
  const agent = match[1]!.trim()
  const runId = match[2]!
  if (agent === '' || !isPiRunId(runId)) return undefined
  return { agent, runId }
}

/** Parse a `subagent_resume` result block. */
export function parsePiSubagentResume(text: string): PiResumeInfo | undefined {
  const fromMatch = RESUME_FROM_RE.exec(text)
  const runMatch = RESUME_RUN_RE.exec(text)
  if (fromMatch === null || runMatch === null) return undefined
  const mode = fromMatch[1]!.toLowerCase() === 'foreground' ? 'foreground' : 'async'
  const fromRunId = fromMatch[2]!
  const runId = runMatch[1]!
  const agent = RESUME_AGENT_RE.exec(text)?.[1]?.trim()
  const sessionFile = RESUME_SESSION_RE.exec(text)?.[1]?.trim()
  const asyncDir = RESUME_ASYNC_DIR_RE.exec(text)?.[1]?.trim()
  return {
    mode,
    fromRunId,
    runId,
    ...(agent ? { agent } : {}),
    ...(sessionFile ? { sessionFile } : {}),
    ...(asyncDir ? { asyncDir } : {}),
  }
}

/** Parse a `subagent_wait` completion line. */
export function parsePiSubagentWait(text: string): PiWaitOutcome | undefined {
  const match = WAIT_DONE_RE.exec(text)
  if (match === null) return undefined
  const runId = match[1]!
  const outcome = match[2]!.trim()
  const lower = outcome.toLowerCase()
  const withoutZeroErrors = lower.replace(/\b0\s+(?:failed|errors?)\b/g, '')
  let terminal: PiWaitOutcome['terminal']
  if (/\b[1-9]\d*\s+(?:failed|errors?)\b/.test(lower) || /\bfailed\b|\berror\b/.test(withoutZeroErrors)) {
    terminal = 'failed'
  } else if (/\bcancell?ed\b|\baborted\b/.test(withoutZeroErrors)) {
    terminal = 'cancelled'
  } else if (/\bcomplete(?:d)?\b/.test(lower)) {
    terminal = 'completed'
  }
  return { runId, outcome, ...(terminal === undefined ? {} : { terminal }) }
}

/** Extract agent / label / id hints from a `tool_call` `rawInput`. */
export function parsePiSubagentRawInput(rawInput: unknown): { agent?: string; label?: string; id?: string } {
  const rec = asRecord(rawInput)
  if (rec === undefined) return {}
  const agent = nonEmptyString(rec.agent)
  const label = nonEmptyString(rec.label) ?? nonEmptyString(rec.description)
  const id = nonEmptyString(rec.id)
  return {
    ...(agent === undefined ? {} : { agent }),
    ...(label === undefined ? {} : { label }),
    ...(id === undefined ? {} : { id }),
  }
}

function currentUserBucketName(): string | undefined {
  try {
    const name = userInfo().username
    if (name !== '') return `pi-subagents-user-${name}`
  } catch {
    // Fall back to scanning temp roots.
  }
  return undefined
}

/** Locate an async run directory containing `status.json` for `runId`. */
export function findPiAsyncRunDir(
  runId: string,
  options?: { explicitDir?: string; tempRoots?: readonly string[] },
): string | undefined {
  if (options?.explicitDir !== undefined && options.explicitDir !== '') {
    if (existsSync(join(options.explicitDir, 'status.json'))) return options.explicitDir
  }
  if (!isPiRunId(runId)) return undefined
  const roots = options?.tempRoots ?? piAsyncTempRoots()
  const preferred = currentUserBucketName()
  for (const root of roots) {
    if (preferred !== undefined) {
      const direct = join(root, preferred, 'async-subagent-runs', runId)
      if (existsSync(join(direct, 'status.json'))) return direct
    }
    let entries: string[]
    try {
      entries = readdirSync(root)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.startsWith('pi-subagents-user-') || entry === preferred) continue
      const candidate = join(root, entry, 'async-subagent-runs', runId)
      if (existsSync(join(candidate, 'status.json'))) return candidate
    }
  }
  return undefined
}

/** Locate the parent Pi session JSONL file for `acpSessionId` under `<agentDir>/sessions`. */
export function findPiParentSessionFile(agentDir: string, acpSessionId: string): string | undefined {
  if (acpSessionId.trim() === '' || /[\\/]/.test(acpSessionId)) return undefined
  const sessionsRoot = join(agentDir, 'sessions')
  const suffix = `_${acpSessionId}.jsonl`
  let projects: string[]
  try {
    projects = readdirSync(sessionsRoot)
  } catch {
    return undefined
  }
  for (const project of projects) {
    const projectDir = join(sessionsRoot, project)
    let items: string[]
    try {
      items = readdirSync(projectDir)
    } catch {
      continue
    }
    for (const item of items) {
      if (item.endsWith(suffix)) {
        const full = join(projectDir, item)
        try {
          if (statSync(full).isFile()) return full
        } catch {
          continue
        }
      }
    }
  }
  return undefined
}

/** Locate a child subagent's `run-0/session.jsonl` from its parent ACP session id and run id. */
export function findPiChildSessionFile(
  agentDir: string,
  acpSessionId: string,
  childRunId: string,
): string | undefined {
  if (!isPiRunId(childRunId)) return undefined
  const parentFile = findPiParentSessionFile(agentDir, acpSessionId)
  if (parentFile === undefined || !parentFile.endsWith('.jsonl')) return undefined
  const parentDir = parentFile.slice(0, -'.jsonl'.length)
  const candidate = join(parentDir, childRunId, 'run-0', 'session.jsonl')
  try {
    return statSync(candidate).isFile() ? candidate : undefined
  } catch {
    return undefined
  }
}

/** Read and normalize one `pi-subagents` async run directory (`status.json` + `process-terminal.json`). */
export function readPiRunSnapshot(runDir: string): PiRunSnapshot | undefined {
  const status = readJsonBounded(join(runDir, 'status.json'))
  if (status === undefined) return undefined
  const runId = nonEmptyString(status.runId)
  if (runId === undefined) return undefined
  const proc = readJsonBounded(join(runDir, 'process-terminal.json'))
  const steps = Array.isArray(status.steps) ? status.steps : []
  const step0 = steps.length > 0 ? asRecord(steps[0]) : undefined
  const rawState = (nonEmptyString(status.state) ?? nonEmptyString(step0?.status) ?? 'unknown').toLowerCase()
  const processObserved = proc?.state === 'observed'
  const procExitCode = Array.isArray(proc?.instances) && proc.instances.length > 0
    ? finiteNumber(asRecord(proc.instances[0])?.exitCode)
    : undefined

  let terminal: PiRunSnapshot['terminal']
  if (rawState === 'complete' || rawState === 'completed') terminal = 'completed'
  else if (rawState === 'failed' || rawState === 'error') terminal = 'failed'
  else if (rawState === 'cancelled' || rawState === 'canceled' || rawState === 'aborted') terminal = 'cancelled'
  else if (processObserved && rawState !== 'running' && procExitCode !== undefined) {
    terminal = procExitCode === 0 ? 'completed' : 'failed'
  }

  const rawError = nonEmptyString(status.error) ?? nonEmptyString(step0?.error)
  const agent = nonEmptyString(step0?.agent)
  const label = nonEmptyString(step0?.label) ?? nonEmptyString(step0?.description) ?? nonEmptyString(step0?.sessionName)
  const sessionFile = nonEmptyString(step0?.sessionFile) ?? nonEmptyString(status.sessionFile)
  const toolCallId = nonEmptyString(status.toolCallId)
  const revivedFrom = nonEmptyString(status.revivedFrom)
  const parentSessionFile = nonEmptyString(status.sessionId)
  const startedAt = parseTimestamp(status.startedAt) ?? parseTimestamp(step0?.startedAt)
  const endedAt = parseTimestamp(status.endedAt) ?? parseTimestamp(step0?.endedAt)
  const lastActivityAt = parseTimestamp(status.lastActivityAt) ?? parseTimestamp(step0?.lastActivityAt) ?? endedAt ?? startedAt
  const turnCount = Math.max(0, Math.floor(finiteNumber(status.turnCount) ?? finiteNumber(step0?.turnCount) ?? 0))
  const toolCount = Math.max(0, Math.floor(finiteNumber(status.toolCount) ?? finiteNumber(step0?.toolCount) ?? 0))

  return {
    runId,
    ...(revivedFrom === undefined ? {} : { revivedFrom }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
    ...(parentSessionFile === undefined ? {} : { parentSessionFile }),
    ...(sessionFile === undefined ? {} : { sessionFile }),
    ...(agent === undefined ? {} : { agent }),
    ...(label === undefined ? {} : { label }),
    state: rawState,
    isRunning: terminal === undefined && rawState === 'running',
    ...(terminal === undefined ? {} : { terminal }),
    ...(rawError === undefined ? {} : { error: rawError }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    turnCount,
    toolCount,
    processObserved,
  }
}
