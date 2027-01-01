import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { cumulativeCreditOf, isAcpV2ProjectedUpdate, modesDuplicateThought, modesFromConfigOptions, usableConfigOptions, type EventHub } from '../impl.ts'
import { isAcpV2Agent } from './acp-v2-identity.ts'
import type { AcpReleaseCause, AgentRefusalDetail, ChatSessionForkInfo, SessionView } from '../protocol.ts'
import { extractPlanFromToolUpdate, normalizePlanEntries } from '../protocol.ts'
import { mergeUsageSample } from '../usage.ts'
import type { PersistedChatSession } from './types.ts'
import { codebuddyMetaOf, permissionToolName } from './turn-facts.ts'
import type { LiveSession } from './turn-stream.ts'
import { isSettling, lifecycleOf } from './session-lifecycle.ts'

/**
 * Why the agent refused a `session/prompt` it ANSWERED, read off the
 * response's `_meta`.
 *
 * CodeBuddy refuses a rate-limited prompt with a RESOLVED response, not a
 * rejection: `stopReason: 'refusal'` and the reason in
 * `_meta["codebuddy.ai/errorMessage"]`, a JSON string of the shape
 * `{ code, message, data: { statusCode, code, category } }`. The SDK's
 * prompt-response schema strips a top-level `errorMessage` field but passes
 * `_meta` through untouched, so this key is the only place the reason still
 * reaches the plugin — and `describeError` never sees it, because there is no
 * error to describe.
 *
 * `meta` is the `_meta` object itself (a prompt response's `meta`), not a
 * `{ _meta }` wrapper. `undefined` means "this response carries no refusal
 * detail", which is the answer for every other agent and for every normal
 * response — never a reason to invent one.
 */
export function agentRefusalDetail(meta: unknown): AgentRefusalDetail | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined
  const raw = (meta as Record<string, unknown>)['codebuddy.ai/errorMessage']
  if (typeof raw !== 'string' || raw === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Not JSON: another agent's key, or a future shape. The text is still the
    // agent's own reason, so report it as a refusal rather than dropping it.
    return { kind: 'refusal', message: raw }
  }
  if (typeof parsed !== 'object' || parsed === null) return { kind: 'refusal', message: raw }
  const row = parsed as Record<string, unknown>
  const message = typeof row.message === 'string' && row.message !== '' ? row.message : raw
  const data = typeof row.data === 'object' && row.data !== null ? row.data as Record<string, unknown> : {}
  const quota = data.category === 'quota' || data.statusCode === 429
  return { kind: quota ? 'quota' : 'refusal', message }
}

/**
 * The one wording both prompt paths use for a rate-limited turn. The chat
 * plane carries it in the turn's error, the `/acp` plane in its `turn/end`;
 * two phrasings for one fact is how a user ends up googling the wrong one.
 */
function rateLimitedTurnError(agentId: string, detail: AgentRefusalDetail): string {
  return `[dsh-ntr] agent "${agentId}" is rate limited: ${detail.message}`
}

/**
 * Record a quota/auth refusal on the session and publish the fresh view —
 * the one write+broadcast pair both prompt paths repeat verbatim. The
 * `session/meta` frame is what the dock banners read, so the field write and
 * the broadcast must never drift apart.
 */
export function noteSessionRefusal(
  hub: EventHub,
  session: LiveSession,
  kind: 'quota' | 'auth',
  message: string,
): void {
  if (kind === 'quota') session.quotaRefusal = { message, at: Date.now() }
  else session.authRefusal = { message, at: Date.now() }
  hub.broadcast({ type: 'session/meta', sessionId: session.sessionId, session: snapshot(session) })
}

/**
 * Drop both refusal records and publish the fresh view — the mirror of
 * {@link noteSessionRefusal} both prompt paths repeat when a later answer
 * disproves the earlier classification. Silent when nothing was recorded
 * (the common case: no frame, no drift).
 */
export function clearSessionRefusals(hub: EventHub, session: LiveSession): void {
  if (session.quotaRefusal === undefined && session.authRefusal === undefined) return
  session.quotaRefusal = undefined
  session.authRefusal = undefined
  hub.broadcast({ type: 'session/meta', sessionId: session.sessionId, session: snapshot(session) })
}

/** Longest reason line the approval card headline carries. */
const APPROVAL_REASON_MAX = 240

/** Input keys that name the operation in one string, most specific first. */
const APPROVAL_REASON_INPUT_KEYS = [
  'command',
  'cmd',
  'path',
  'file_path',
  'filePath',
  'pattern',
  'query',
  'url',
  'description',
] as const

/**
 * One line saying WHAT the permission ask is about.
 *
 * WHY: without it the human only sees the tool's NAME ("Bash") and cannot
 * judge the request; the ACP tool call already declares the missing half — its
 * title and (for execute/edit tools) a short scalar in `rawInput`. Only ONE declared
 * string is used, never a serialized object or a whole file, and the line is
 * capped so a pathological input cannot fill the card or the audit log.
 */
export function permissionAskReason(toolCall: unknown): string {
  const row = (typeof toolCall === 'object' && toolCall !== null ? toolCall : {}) as Record<string, unknown>
  const title = permissionToolName(toolCall)
  const raw = row.rawInput
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : typeof raw === 'string' && raw.length <= APPROVAL_REASON_MAX * 4
      // Some agents send the arguments as a JSON string; read one scalar out
      // of it instead of echoing the blob.
      ? (() => {
          try {
            const parsed: unknown = JSON.parse(raw)
            return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
              ? parsed as Record<string, unknown>
              : undefined
          } catch {
            return undefined
          }
        })()
      : undefined
  const detail = input === undefined
    ? undefined
    : APPROVAL_REASON_INPUT_KEYS
      .map(key => input[key])
      .find((value): value is string => typeof value === 'string' && value !== '')
  const line = detail === undefined || detail === title ? title : `${title} · ${detail}`
  return line.length > APPROVAL_REASON_MAX ? `${line.slice(0, APPROVAL_REASON_MAX - 1)}…` : line
}

/** Longest label the host's subagent catalog row carries for an ACP worker. */
export const SUBAGENT_CATALOG_LABEL_MAX = 160

/** Clip a subagent catalog label to {@link SUBAGENT_CATALOG_LABEL_MAX}. */
export function clipSubagentLabel(line: string): string {
  return line.length > SUBAGENT_CATALOG_LABEL_MAX
    ? `${line.slice(0, SUBAGENT_CATALOG_LABEL_MAX - 1)}…`
    : line
}

/** The structured input object an ACP tool call declared, if any. */
export function rawInputObjectOf(update: Record<string, unknown>): Record<string, unknown> | undefined {
  const raw = update.rawInput ?? update.arguments
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === 'string' && raw.length <= 16_384) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * One line naming a detached CodeBuddy / generic ACP worker in the host's
 * subagent catalog. Observational adapters (`agy`, `opencode`) supply their
 * own `label` verb via {@link SubagentFactAdapter}.
 *
 * The identity is read from what CodeBuddy actually sends, in order: the
 * `_meta` keys on the dispatch call's result frames (`subagentType` /
 * `description` / `memberName` — the FIRST `tool_call` omits `rawInput`, so
 * these are often the only source), then the structured `rawInput`, then the
 * tool title. The prompt body is only used when nothing shorter exists. Capped
 * so a pathological input cannot fill the catalog row.
 */
export function subagentDispatchLabel(update: Record<string, unknown>): string {
  const meta = codebuddyMetaOf(update)
  const input = rawInputObjectOf(update) ?? {}
  const type = meta?.subagentType
    ?? nonEmptyStringOf(input.subagent_type)
    ?? nonEmptyStringOf(input.subagentType)
    ?? permissionToolName(update)
  const detail = meta?.subagentName
    ?? nonEmptyStringOf(input.name)
    ?? meta?.subagentDescription
    ?? nonEmptyStringOf(input.description)
    ?? nonEmptyStringOf(input.prompt)
  const line = detail === undefined || detail === type ? type : `${type} · ${detail}`
  return clipSubagentLabel(line)
}

/**
 * Whether the update declared the worker's IDENTITY (role / task / name)
 * rather than just restating the `Agent` tool. A bare dispatch names the tool
 * as "Agent"; reporting that as the catalog label says nothing, so the report
 * waits for one of these facts (or for the dispatch to complete).
 */
function subagentDispatchDeclaresIdentity(update: Record<string, unknown>): boolean {
  const meta = codebuddyMetaOf(update)
  if (meta?.subagentType !== undefined
    || meta?.subagentDescription !== undefined
    || meta?.subagentName !== undefined) return true
  const input = rawInputObjectOf(update)
  if (input === undefined) return false
  return ['subagent_type', 'subagentType', 'name', 'description', 'prompt']
    .some(key => nonEmptyStringOf(input[key]) !== undefined)
}

export function nonEmptyStringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function snapshot(session: LiveSession): SessionView {
  const lifecycle = lifecycleOf(session)
  return {
    sessionId: session.sessionId,
    agentId: session.agentId,
    acpSessionId: session.acpSessionId,
    ...(session.dshSessionId === undefined ? {} : { dshSessionId: session.dshSessionId }),
    ...(session.hidden === true ? { hidden: true as const } : {}),
    cwd: session.cwd,
    ...(session.title !== undefined ? { title: session.title } : {}),
    ...(session.modes !== undefined ? { modes: session.modes } : {}),
    ...(session.configOptions !== undefined ? { configOptions: session.configOptions } : {}),
    ...(session.availableCommands !== undefined ? { availableCommands: session.availableCommands } : {}),
    ...(session.plan !== undefined ? { plan: session.plan } : {}),
    ...(session.usage !== undefined ? { usage: session.usage } : {}),
    ...(session.burst !== undefined ? { burst: session.burst } : {}),
    running: session.running,
    closed: lifecycle === 'closed',
    ...(isSettling(session) ? { settled: true } : {}),
    ...(lifecycle === 'parked' ? {
      released: true,
      ...(session.releaseCause !== undefined ? { releaseCause: session.releaseCause } : {}),
      ...(session.releaseReason !== undefined ? { releaseReason: session.releaseReason } : {}),
      ...(session.releasedAt !== undefined ? { releasedAt: session.releasedAt } : {}),
    } : {}),
    ...(session.hasHistory === true ? { hasHistory: true } : {}),
    // The agent's own words only: the `at` timestamp is host-side bookkeeping
    // and no browser surface has a use for it.
    ...(session.quotaRefusal !== undefined ? { quotaRefusal: { message: session.quotaRefusal.message } } : {}),
    ...(session.authRefusal !== undefined ? { authRefusal: { message: session.authRefusal.message } } : {}),
    seq: session.transcript.head,
  }
}

/**
 * The `fork` half of one `session/chat-list` row: the host's verdict on
 * forking this session's ACP agent. The capability half is the agent's LAST
 * KNOWN bit (see `canForkNow`); the state half is the session's own, released
 * checked before running (a parked record is never running). The browser
 * renders its branch button from this verdict and never reads a capability
 * bit itself.
 */
function forkRowInfo(session: LiveSession, capability: boolean): { fork: ChatSessionForkInfo } {
  if (!capability) return { fork: { supported: false, reason: 'unsupported' } }
  if (lifecycleOf(session) === 'parked') return { fork: { supported: false, reason: 'released' } }
  if (session.running || isSettling(session)) return { fork: { supported: false, reason: 'busy' } }
  return { fork: { supported: true } }
}

function persistedChatSession(session: LiveSession): PersistedChatSession {
  return {
    sessionId: session.sessionId,
    acpSessionId: session.acpSessionId,
    agentId: session.agentId,
    dshSessionId: session.dshSessionId as string,
    cwd: session.cwd,
    ...(session.delegatedChild === true ? { delegatedChild: true as const } : {}),
    ...(session.title === undefined ? {} : { title: session.title }),
    ...(session.modelId === undefined ? {} : { modelId: session.modelId }),
    ...(session.reasoningEffort === undefined ? {} : { reasoningEffort: session.reasoningEffort }),
    ...(session.modes === undefined ? {} : { modes: session.modes }),
    ...(session.usage === undefined ? {} : { usage: session.usage }),
    ...(session.burst === undefined ? {} : { burst: session.burst }),
    ...(session.creditTotal === undefined ? {} : { creditTotal: session.creditTotal }),
    ...(session.hasHistory === true || session.transcript.since(0).length > 0 ? { hasHistory: true } : {}),
    ...(lifecycleOf(session) === 'parked' ? {
      ...(session.releaseCause === undefined ? {} : { releaseCause: session.releaseCause }),
      ...(session.releaseReason === undefined ? {} : { releaseReason: session.releaseReason }),
      ...(session.releasedAt === undefined ? {} : { releasedAt: session.releasedAt }),
    } : {}),
  }
}

const RELEASE_CAUSES: ReadonlySet<string> = new Set<AcpReleaseCause>([
  'idle', 'manual', 'workspace', 'resume-failed', 'stalled', 'died', 'shutdown', 'archived',
])

/** Tolerant shape check for a persisted release cause read back from disk. */
function isPersistedReleaseCause(value: unknown): value is AcpReleaseCause {
  return typeof value === 'string' && RELEASE_CAUSES.has(value)
}

/** Tolerant shape check for a `modes` value read back from disk. */
function isPersistedModes(value: unknown): value is SessionView['modes'] {
  if (value === null || typeof value !== 'object') return false
  const modes = value as { currentModeId?: unknown; availableModes?: unknown }
  return typeof modes.currentModeId === 'string' && Array.isArray(modes.availableModes)
}

/** Tolerant shape check for a `usage` value read back from disk. */
function isPersistedUsage(value: unknown): value is SessionView['usage'] {
  if (value === null || typeof value !== 'object') return false
  const usage = value as { used?: unknown; size?: unknown }
  // A persisted 0/0 (a cost-only record written before the merge guard) is not
  // a reading: loading it back would hide the ring until the agent speaks again.
  return typeof usage.used === 'number' && usage.used >= 0
    && typeof usage.size === 'number' && usage.size > 0
}

/** Tolerant shape check for a session-cumulative credit total read back from disk. */
function isPersistedCreditTotal(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Tolerant shape check for a `burst` aggregate read back from disk. */
function isPersistedBurst(value: unknown): value is NonNullable<SessionView['burst']> {
  if (value === null || typeof value !== 'object') return false
  const burst = value as { outputTokens?: unknown; burstMs?: unknown }
  return typeof burst.outputTokens === 'number' && burst.outputTokens >= 0
    && typeof burst.burstMs === 'number' && burst.burstMs >= 0
}

/**
 * Apply session-level derived facts (mode, configOptions, availableCommands,
 * plan, usage, title) from a live `session/update` notification onto `session`.
 */
export function applyDerivedSessionUpdate(
  session: LiveSession,
  agentId: string | undefined,
  update: SessionUpdate,
  onCatalog?: (agentId: string, configOptions: unknown, shapeOnly?: boolean, modes?: SessionView['modes'], modesShapeOnly?: boolean) => void,
  onCommands?: (agentId: string, commands: NonNullable<SessionView['availableCommands']>) => void,
): void {
  // Projected ACP v2 child-session frames ride the parent transcript for the
  // subagent detail view only. They must never rewrite the parent's plan /
  // usage / title / commands (see `ACP_V2_PARENT_CALL_META_KEY`).
  if (isAcpV2ProjectedUpdate(update)) return
  switch (update.sessionUpdate) {
    case 'current_mode_update':
      // An update names the current mode only; it never declares a mode list.
      // Without one there is no mode axis to move (and no `modes` object to
      // fabricate — the snapshot would carry a current id with no choices).
      if (session.modes !== undefined) {
        session.modes = { ...session.modes, currentModeId: update.currentModeId }
      }
      break
    case 'config_option_update':
      // Empty answers never overwrite the last known set — see `usableConfigOptions`.
      if (!usableConfigOptions(update.configOptions)) break
      session.configOptions = update.configOptions
      // ACP v2 publishes the permission-mode axis as the `mode` config option;
      // project it onto `session.modes` only for v2 agents so v1 agents that
      // already own an authoritative `modes` list are not rewritten.
      if (agentId !== undefined && isAcpV2Agent({ id: agentId })) {
        const derivedModes = modesFromConfigOptions(update.configOptions)
        if (derivedModes !== undefined && !modesDuplicateThought(derivedModes, update.configOptions)) {
          session.modes = derivedModes
        }
      }
      // Modes that only restate this answer's `thought_level` option are the
      // thought axis, not a permission-mode axis (see `modesDuplicateThought`).
      if (modesDuplicateThought(session.modes, session.configOptions)) delete session.modes
      if (agentId !== undefined) onCatalog?.(agentId, session.configOptions, true)
      break
    case 'available_commands_update': {
      const commands = update.availableCommands.map(c => ({
        ...(c as unknown as Record<string, unknown>),
        ...(c.description !== null && c.description !== undefined ? { description: c.description } : {}),
      })) as NonNullable<SessionView['availableCommands']>
      session.availableCommands = commands
      if (agentId !== undefined) onCommands?.(agentId, commands)
      break
    }
    case 'plan': {
      const raw = update as unknown as Record<string, unknown>
      if (codebuddyMetaOf(raw)?.parentToolCallId !== undefined) break
      session.plan = normalizePlanEntries(update.entries)
      break
    }
    case 'tool_call':
    case 'tool_call_update': {
      const raw = update as unknown as Record<string, unknown>
      if (codebuddyMetaOf(raw)?.parentToolCallId !== undefined) break
      const callId = typeof raw.toolCallId === 'string' ? raw.toolCallId.trim() : ''
      const known = callId !== '' && session.planToolCallIds?.has(callId) === true
      const extracted = extractPlanFromToolUpdate(raw, known)
      if (extracted === undefined) break
      if (callId !== '') (session.planToolCallIds ??= new Set()).add(callId)
      if (extracted.entries !== undefined) session.plan = extracted.entries
      break
    }
    case 'usage_update':
      // A cost-only tick (CodeBuddy's team member) must not erase the reading.
      session.usage = mergeUsageSample(session.usage, update)
      // Qoder's session-cumulative credit ledger baseline advances on every
      // frame, including late/replayed/zero-output ones no turn controller folds.
      const cumulative = cumulativeCreditOf(update as unknown as Record<string, unknown>)
      if (cumulative !== undefined) session.creditTotal = cumulative
      break
    case 'session_info_update':
      if (update.title !== undefined && update.title !== null) session.title = update.title
      break
    default:
      break
  }
}

export {
  forkRowInfo,
  isPersistedBurst,
  isPersistedCreditTotal,
  isPersistedModes,
  isPersistedReleaseCause,
  isPersistedUsage,
  persistedChatSession,
  rateLimitedTurnError,
  snapshot,
  subagentDispatchDeclaresIdentity,
}
