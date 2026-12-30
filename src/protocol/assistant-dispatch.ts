/**
 * Pure protocol contract for the personal assistant's ACP dispatch roster.
 *
 * The assistant can either mirror the existing delegation roster
 * (`'follow-delegate'`, the default) or maintain an independent allowlist and
 * per-agent profile map (`'custom'`). Entry shapes reuse
 * {@link AcpDelegateAgentDefaults} so the assistant roster and `acp_delegate`
 * stay structurally consistent.
 *
 * Pure module: types, constants, and side-effect-free helpers only — no Node
 * APIs, no browser globals, no ACP SDK runtime values.
 */
import {
  DELEGATE_DESCRIPTION_MAX,
  DELEGATE_IDENTITY_MAX,
  type AcpDelegateAgentDefaults,
} from './ui.ts'

/** Whether the assistant's ACP dispatch roster mirrors `acp_delegate` or owns a separate list. */
export type AssistantDispatchRosterMode = 'follow-delegate' | 'custom'

export const DEFAULT_ASSISTANT_DISPATCH_ROSTER_MODE: AssistantDispatchRosterMode = 'follow-delegate'

/** Same legal agent id shape as `src/impl/validate.ts` and `src/client/agent-id.ts`. */
const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Durable per-assistant dispatch roster preferences stored inside `AssistantSettings`. */
export interface AssistantDispatchSettings {
  /** `'follow-delegate'` (default/omitted) mirrors `delegateSettings`; `'custom'` uses the fields below. */
  mode?: AssistantDispatchRosterMode
  /** Optional explicit default ACP agent id when `mode === 'custom'`. */
  defaultAgent?: string
  /** Optional per-agent allowlist and defaults when `mode === 'custom'` (absent entry = enabled). */
  agentDefaults?: Record<string, AcpDelegateAgentDefaults>
}

export interface AssistantDispatchSettingsPatch {
  mode?: AssistantDispatchRosterMode | null
  defaultAgent?: string | null
  agentDefaults?: Record<string, AcpDelegateAgentDefaults | null> | null
}

/** One enabled ACP dispatch target returned by `assistant_list_dispatch_targets`. */
export interface AssistantDispatchTargetView {
  id: string
  title: string
  identity?: string
  description?: string
  model?: string
  effort?: string
  mode?: string
  isDefault: boolean
}

/** Structured payload returned by `assistant_list_dispatch_targets`. */
export interface AssistantDispatchTargetsPayload {
  mode: AssistantDispatchRosterMode
  defaultAgentId?: string
  globalDefaultAgentId?: string
  targets: AssistantDispatchTargetView[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanEntry(raw: unknown): AcpDelegateAgentDefaults | undefined {
  if (!isRecord(raw)) return undefined
  const out: AcpDelegateAgentDefaults = {}
  if (raw.enabled === false) out.enabled = false
  for (const key of ['model', 'effort', 'mode'] as const) {
    const value = raw[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed !== '') out[key] = trimmed
    }
  }
  if (typeof raw.description === 'string') {
    const trimmed = raw.description.trim()
    if (trimmed !== '') {
      out.description = trimmed.length <= DELEGATE_DESCRIPTION_MAX
        ? trimmed
        : trimmed.slice(0, DELEGATE_DESCRIPTION_MAX)
    }
  }
  if (typeof raw.identity === 'string') {
    const trimmed = raw.identity.trim()
    if (trimmed !== '') {
      out.identity = trimmed.length <= DELEGATE_IDENTITY_MAX
        ? trimmed
        : trimmed.slice(0, DELEGATE_IDENTITY_MAX)
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

function cleanDefaultsMap(raw: unknown): Record<string, AcpDelegateAgentDefaults> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Record<string, AcpDelegateAgentDefaults> = {}
  for (const [agentId, entry] of Object.entries(raw)) {
    if (!AGENT_ID_PATTERN.test(agentId)) continue
    const cleaned = cleanEntry(entry)
    if (cleaned !== undefined) out[agentId] = cleaned
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** Normalize persisted `dispatch` settings; returns `undefined` when entirely default. */
export function normalizeAssistantDispatchSettings(raw: unknown): AssistantDispatchSettings | undefined {
  if (!isRecord(raw)) return undefined
  const out: AssistantDispatchSettings = {}
  if (raw.mode === 'custom') out.mode = 'custom'
  if (typeof raw.defaultAgent === 'string' && AGENT_ID_PATTERN.test(raw.defaultAgent)) {
    out.defaultAgent = raw.defaultAgent
  }
  const agentDefaults = cleanDefaultsMap(raw.agentDefaults)
  if (agentDefaults !== undefined) out.agentDefaults = agentDefaults
  return Object.keys(out).length === 0 ? undefined : out
}

/** Resolve the effective roster mode (defaults to `'follow-delegate'`). */
export function assistantDispatchRosterMode(
  dispatch: AssistantDispatchSettings | undefined,
): AssistantDispatchRosterMode {
  return dispatch?.mode === 'custom' ? 'custom' : DEFAULT_ASSISTANT_DISPATCH_ROSTER_MODE
}

function validateEntry(
  raw: unknown,
  context: string,
): { ok: true; entry: AcpDelegateAgentDefaults } | { ok: false; message: string } {
  if (!isRecord(raw)) {
    return { ok: false, message: `${context} must be an object` }
  }
  const out: AcpDelegateAgentDefaults = {}
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      return { ok: false, message: `${context}.enabled must be a boolean` }
    }
    if (raw.enabled === false) out.enabled = false
  }
  for (const key of ['model', 'effort', 'mode'] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value !== 'string') {
      return { ok: false, message: `${context}.${key} must be a non-empty string` }
    }
    const trimmed = value.trim()
    if (trimmed === '' || trimmed.length > 256) {
      return { ok: false, message: `${context}.${key} must be a non-empty string` }
    }
    out[key] = trimmed
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      return { ok: false, message: `${context}.description must be a string` }
    }
    const trimmed = raw.description.trim()
    if (trimmed.length > DELEGATE_DESCRIPTION_MAX) {
      return { ok: false, message: `${context}.description must be at most ${String(DELEGATE_DESCRIPTION_MAX)} characters` }
    }
    if (trimmed !== '') out.description = trimmed
  }
  if (raw.identity !== undefined) {
    if (typeof raw.identity !== 'string') {
      return { ok: false, message: `${context}.identity must be a string` }
    }
    const trimmed = raw.identity.trim()
    if (trimmed.length > DELEGATE_IDENTITY_MAX) {
      return { ok: false, message: `${context}.identity must be at most ${String(DELEGATE_IDENTITY_MAX)} characters` }
    }
    if (trimmed !== '') out.identity = trimmed
  }
  return { ok: true, entry: out }
}

/** Validate an untrusted `settings.dispatch` patch object from RPC. */
export function validateAssistantDispatchSettingsPatch(
  raw: unknown,
): { ok: true; patch: AssistantDispatchSettingsPatch | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, patch: null }
  if (!isRecord(raw)) return { ok: false, message: 'dispatch must be an object or null' }
  const patch: AssistantDispatchSettingsPatch = {}
  if (raw.mode !== undefined) {
    if (raw.mode === null || raw.mode === 'follow-delegate' || raw.mode === 'custom') {
      patch.mode = raw.mode
    } else {
      return { ok: false, message: 'dispatch.mode must be "follow-delegate", "custom", or null' }
    }
  }
  if (raw.defaultAgent !== undefined) {
    if (raw.defaultAgent === null) {
      patch.defaultAgent = null
    } else if (typeof raw.defaultAgent === 'string') {
      const trimmed = raw.defaultAgent.trim()
      if (trimmed === '') {
        patch.defaultAgent = null
      } else if (!AGENT_ID_PATTERN.test(trimmed)) {
        return { ok: false, message: 'dispatch.defaultAgent must be a legal agent id' }
      } else {
        patch.defaultAgent = trimmed
      }
    } else {
      return { ok: false, message: 'dispatch.defaultAgent must be a string or null' }
    }
  }
  if (raw.agentDefaults !== undefined) {
    if (raw.agentDefaults === null) {
      patch.agentDefaults = null
    } else if (!isRecord(raw.agentDefaults)) {
      return { ok: false, message: 'dispatch.agentDefaults must be an object or null' }
    } else {
      const map: Record<string, AcpDelegateAgentDefaults | null> = {}
      for (const [agentId, entry] of Object.entries(raw.agentDefaults)) {
        if (!AGENT_ID_PATTERN.test(agentId)) {
          return { ok: false, message: `dispatch.agentDefaults key "${agentId}" is not a legal agent id` }
        }
        if (entry === null) {
          map[agentId] = null
          continue
        }
        const parsed = validateEntry(entry, `dispatch.agentDefaults["${agentId}"]`)
        if (!parsed.ok) return parsed
        map[agentId] = parsed.entry
      }
      patch.agentDefaults = map
    }
  }
  return { ok: true, patch }
}

/** Merge a validated patch onto existing `dispatch` settings; returns `undefined` when empty/default. */
export function applyAssistantDispatchSettingsPatch(
  current: AssistantDispatchSettings | undefined,
  patch: AssistantDispatchSettingsPatch,
): AssistantDispatchSettings | undefined {
  const next: AssistantDispatchSettings = {
    ...(current ?? {}),
    ...(current?.agentDefaults === undefined ? {} : { agentDefaults: { ...current.agentDefaults } }),
  }
  if (patch.mode !== undefined) {
    if (patch.mode === 'custom') next.mode = 'custom'
    else delete next.mode
  }
  if (patch.defaultAgent !== undefined) {
    if (patch.defaultAgent === null) delete next.defaultAgent
    else next.defaultAgent = patch.defaultAgent
  }
  if (patch.agentDefaults !== undefined) {
    if (patch.agentDefaults === null) {
      delete next.agentDefaults
    } else {
      const map: Record<string, AcpDelegateAgentDefaults> = { ...(next.agentDefaults ?? {}) }
      for (const [agentId, entry] of Object.entries(patch.agentDefaults)) {
        if (entry === null || Object.keys(entry).length === 0) {
          delete map[agentId]
        } else {
          map[agentId] = { ...entry }
        }
      }
      if (Object.keys(map).length === 0) delete next.agentDefaults
      else next.agentDefaults = map
    }
  }
  return normalizeAssistantDispatchSettings(next)
}
