/**
 * Pure protocol contract for the personal assistant's role-based project-lead
 * dispatch roster.
 *
 * Unlike `acp_delegate` (a worker agent's own subagent toolbox), the personal
 * assistant picks a project lead by *role*. Each role names a primary assignee
 * and an optional backup assignee, and ACP agents and DSH native sessions are
 * equal citizens in both slots.
 *
 * Pure module: types, constants, and side-effect-free helpers only — no Node
 * APIs, no browser globals, no ACP SDK runtime values.
 */
import { DELEGATE_DESCRIPTION_MAX } from './ui.ts'

/** Maximum number of dispatch roles persisted per assistant. */
export const ASSISTANT_DISPATCH_ROLES_MAX = 32

/** Maximum character length for a role display name. */
export const ASSISTANT_DISPATCH_ROLE_NAME_MAX = 64

/** Same legal identifier shape used for agents and roles. */
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Native DSH provider/model reference (kept local so this module has no circular imports). */
export interface AssistantDispatchModelRef {
  provider: string
  model: string
}

/** One ACP-backed project-lead configuration inside a role slot. */
export interface AssistantDispatchAcpAssignee {
  channel: 'acp'
  agentId: string
  model?: string
  effort?: string
  mode?: string
}

/** One native-DSH project-lead configuration inside a role slot. */
export interface AssistantDispatchNativeAssignee {
  channel: 'native'
  agentPreset?: string
  model?: AssistantDispatchModelRef
  effort?: string
}

/** Equal-citizen assignee union used for both `primary` and `backup` role slots. */
export type AssistantDispatchAssignee =
  | AssistantDispatchAcpAssignee
  | AssistantDispatchNativeAssignee

/** One project-lead role owned by the personal assistant. */
export interface AssistantDispatchRole {
  id: string
  name: string
  description?: string
  /** Omitted means enabled; only explicit `false` is persisted. */
  enabled?: boolean
  primary: AssistantDispatchAssignee
  backup?: AssistantDispatchAssignee
}

/** Durable role-based dispatch roster preferences stored inside `AssistantSettings`. */
export interface AssistantDispatchSettings {
  /** Optional default role id used when dispatch omits both `roleId` and explicit targets. */
  defaultRoleId?: string
  /** Ordered list of project-lead roles. */
  roles?: AssistantDispatchRole[]
}

export interface AssistantDispatchSettingsPatch {
  defaultRoleId?: string | null
  roles?: AssistantDispatchRole[] | null
}

/** Public view of one enabled role returned by `assistant_list_dispatch_targets`. */
export interface AssistantDispatchRoleView {
  id: string
  name: string
  description?: string
  primary: AssistantDispatchAssignee
  backup?: AssistantDispatchAssignee
  isDefault: boolean
}

/** Structured payload returned by `assistant_list_dispatch_targets`. */
export interface AssistantDispatchTargetsPayload {
  defaultRoleId?: string
  roles: AssistantDispatchRoleView[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > maxLen) return undefined
  return trimmed
}

function cleanModelRef(value: unknown): AssistantDispatchModelRef | undefined {
  if (!isRecord(value)) return undefined
  const provider = cleanString(value.provider, 128)
  const model = cleanString(value.model, 256)
  if (provider === undefined || model === undefined || provider === 'acp') return undefined
  return { provider, model }
}

function cleanAssignee(raw: unknown): AssistantDispatchAssignee | undefined {
  if (!isRecord(raw)) return undefined
  if (raw.channel === 'acp') {
    const agentId = cleanString(raw.agentId, 64)
    if (agentId === undefined || !ID_PATTERN.test(agentId)) return undefined
    const out: AssistantDispatchAcpAssignee = { channel: 'acp', agentId }
    const model = cleanString(raw.model, 256)
    const effort = cleanString(raw.effort, 256)
    const mode = cleanString(raw.mode, 256)
    if (model !== undefined) out.model = model
    if (effort !== undefined) out.effort = effort
    if (mode !== undefined) out.mode = mode
    return out
  }
  if (raw.channel === 'native') {
    const out: AssistantDispatchNativeAssignee = { channel: 'native' }
    const agentPreset = cleanString(raw.agentPreset, 128)
    if (agentPreset !== undefined && agentPreset !== 'acp') out.agentPreset = agentPreset
    const model = cleanModelRef(raw.model)
    if (model !== undefined) out.model = model
    const effort = cleanString(raw.effort, 128)
    if (effort !== undefined && model !== undefined) out.effort = effort
    return out
  }
  return undefined
}

function cleanRole(raw: unknown): AssistantDispatchRole | undefined {
  if (!isRecord(raw)) return undefined
  const id = cleanString(raw.id, 64)
  if (id === undefined || !ID_PATTERN.test(id)) return undefined
  const name = cleanString(raw.name, ASSISTANT_DISPATCH_ROLE_NAME_MAX)
  if (name === undefined) return undefined
  const primary = cleanAssignee(raw.primary)
  if (primary === undefined) return undefined
  const out: AssistantDispatchRole = { id, name, primary }
  if (raw.enabled === false) out.enabled = false
  if (typeof raw.description === 'string') {
    const trimmed = raw.description.trim()
    if (trimmed !== '') {
      out.description = trimmed.length <= DELEGATE_DESCRIPTION_MAX
        ? trimmed
        : trimmed.slice(0, DELEGATE_DESCRIPTION_MAX)
    }
  }
  const backup = cleanAssignee(raw.backup)
  if (backup !== undefined) out.backup = backup
  return out
}

/** Normalize persisted `dispatch` settings; returns `undefined` when entirely empty. */
export function normalizeAssistantDispatchSettings(raw: unknown): AssistantDispatchSettings | undefined {
  if (!isRecord(raw)) return undefined
  const out: AssistantDispatchSettings = {}
  const defaultRoleId = cleanString(raw.defaultRoleId, 64)
  if (defaultRoleId !== undefined && ID_PATTERN.test(defaultRoleId)) {
    out.defaultRoleId = defaultRoleId
  }
  if (Array.isArray(raw.roles)) {
    const roles: AssistantDispatchRole[] = []
    const seen = new Set<string>()
    for (const item of raw.roles) {
      const cleaned = cleanRole(item)
      if (cleaned === undefined || seen.has(cleaned.id)) continue
      seen.add(cleaned.id)
      roles.push(cleaned)
      if (roles.length >= ASSISTANT_DISPATCH_ROLES_MAX) break
    }
    if (roles.length > 0) out.roles = roles
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** Return true when a role is enabled (`enabled !== false`). */
export function isAssistantDispatchRoleEnabled(role: Pick<AssistantDispatchRole, 'enabled'>): boolean {
  return role.enabled !== false
}

/** Convert a free-form label into a legal, unique role id. */
export function slugifyAssistantRoleId(label: string, existingIds: ReadonlySet<string>): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/g, '')
    .slice(0, 48) || 'role'
  if (!existingIds.has(base)) return base
  for (let i = 2; i < 1000; i++) {
    const suffix = `-${String(i)}`
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`
    if (!existingIds.has(candidate)) return candidate
  }
  return `${base.slice(0, 50)}-${String(Date.now()).slice(-8)}`
}

function validateModelRef(
  raw: unknown,
  context: string,
): { ok: true; ref: AssistantDispatchModelRef } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: `${context} must be an object with provider and model` }
  if (typeof raw.provider !== 'string' || typeof raw.model !== 'string') {
    return { ok: false, message: `${context} requires string provider and model` }
  }
  const provider = raw.provider.trim()
  const model = raw.model.trim()
  if (provider === '' || model === '') {
    return { ok: false, message: `${context} requires non-empty provider and model` }
  }
  if (provider === 'acp') {
    return { ok: false, message: `${context} must reference a native DSH provider, not "acp"` }
  }
  if (provider.length > 128 || model.length > 256) {
    return { ok: false, message: `${context} is too long` }
  }
  return { ok: true, ref: { provider, model } }
}

function validateAssignee(
  raw: unknown,
  context: string,
): { ok: true; assignee: AssistantDispatchAssignee } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: `${context} must be an object` }
  if (raw.channel === 'acp') {
    if (typeof raw.agentId !== 'string') {
      return { ok: false, message: `${context}.agentId must be a string` }
    }
    const agentId = raw.agentId.trim()
    if (!ID_PATTERN.test(agentId)) {
      return { ok: false, message: `${context}.agentId must be a legal agent id` }
    }
    const out: AssistantDispatchAcpAssignee = { channel: 'acp', agentId }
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
    return { ok: true, assignee: out }
  }
  if (raw.channel === 'native') {
    const out: AssistantDispatchNativeAssignee = { channel: 'native' }
    if (raw.agentPreset !== undefined) {
      if (typeof raw.agentPreset !== 'string') {
        return { ok: false, message: `${context}.agentPreset must be a string` }
      }
      const preset = raw.agentPreset.trim()
      if (preset === '' || preset.length > 128) {
        return { ok: false, message: `${context}.agentPreset must be a non-empty string` }
      }
      if (preset === 'acp') {
        return { ok: false, message: `${context}.agentPreset must not be "acp"` }
      }
      out.agentPreset = preset
    }
    if (raw.model !== undefined) {
      const parsedModel = validateModelRef(raw.model, `${context}.model`)
      if (!parsedModel.ok) return parsedModel
      out.model = parsedModel.ref
    }
    if (raw.effort !== undefined) {
      if (typeof raw.effort !== 'string') {
        return { ok: false, message: `${context}.effort must be a string` }
      }
      const effort = raw.effort.trim()
      if (effort === '' || effort.length > 128) {
        return { ok: false, message: `${context}.effort must be a non-empty string` }
      }
      if (out.model === undefined) {
        return { ok: false, message: `${context}.effort requires ${context}.model` }
      }
      out.effort = effort
    }
    return { ok: true, assignee: out }
  }
  return { ok: false, message: `${context}.channel must be "acp" or "native"` }
}

function validateRole(
  raw: unknown,
  context: string,
): { ok: true; role: AssistantDispatchRole } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: `${context} must be an object` }
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id.trim())) {
    return { ok: false, message: `${context}.id must be a legal role id` }
  }
  const id = raw.id.trim()
  if (typeof raw.name !== 'string') {
    return { ok: false, message: `${context}.name must be a non-empty string` }
  }
  const name = raw.name.trim()
  if (name === '' || name.length > ASSISTANT_DISPATCH_ROLE_NAME_MAX) {
    return { ok: false, message: `${context}.name must be 1-${String(ASSISTANT_DISPATCH_ROLE_NAME_MAX)} characters` }
  }
  const primary = validateAssignee(raw.primary, `${context}.primary`)
  if (!primary.ok) return primary
  const out: AssistantDispatchRole = { id, name, primary: primary.assignee }
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      return { ok: false, message: `${context}.enabled must be a boolean` }
    }
    if (raw.enabled === false) out.enabled = false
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
  if (raw.backup !== undefined) {
    const backup = validateAssignee(raw.backup, `${context}.backup`)
    if (!backup.ok) return backup
    out.backup = backup.assignee
  }
  return { ok: true, role: out }
}

/** Validate an untrusted `settings.dispatch` patch object from RPC. */
export function validateAssistantDispatchSettingsPatch(
  raw: unknown,
): { ok: true; patch: AssistantDispatchSettingsPatch | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, patch: null }
  if (!isRecord(raw)) return { ok: false, message: 'dispatch must be an object or null' }
  const patch: AssistantDispatchSettingsPatch = {}
  if (raw.defaultRoleId !== undefined) {
    if (raw.defaultRoleId === null) {
      patch.defaultRoleId = null
    } else if (typeof raw.defaultRoleId === 'string') {
      const trimmed = raw.defaultRoleId.trim()
      if (trimmed === '') {
        patch.defaultRoleId = null
      } else if (!ID_PATTERN.test(trimmed)) {
        return { ok: false, message: 'dispatch.defaultRoleId must be a legal role id' }
      } else {
        patch.defaultRoleId = trimmed
      }
    } else {
      return { ok: false, message: 'dispatch.defaultRoleId must be a string or null' }
    }
  }
  if (raw.roles !== undefined) {
    if (raw.roles === null) {
      patch.roles = null
    } else if (!Array.isArray(raw.roles)) {
      return { ok: false, message: 'dispatch.roles must be an array or null' }
    } else if (raw.roles.length > ASSISTANT_DISPATCH_ROLES_MAX) {
      return { ok: false, message: `dispatch.roles exceeds ${String(ASSISTANT_DISPATCH_ROLES_MAX)} entries` }
    } else {
      const roles: AssistantDispatchRole[] = []
      const seen = new Set<string>()
      for (let i = 0; i < raw.roles.length; i++) {
        const parsed = validateRole(raw.roles[i], `dispatch.roles[${String(i)}]`)
        if (!parsed.ok) return parsed
        if (seen.has(parsed.role.id)) {
          return { ok: false, message: `dispatch.roles contains duplicate id "${parsed.role.id}"` }
        }
        seen.add(parsed.role.id)
        roles.push(parsed.role)
      }
      patch.roles = roles
    }
  }
  return { ok: true, patch }
}

function cloneAssignee(assignee: AssistantDispatchAssignee): AssistantDispatchAssignee {
  if (assignee.channel === 'acp') return { ...assignee }
  return {
    ...assignee,
    ...(assignee.model === undefined ? {} : { model: { ...assignee.model } }),
  }
}

/** Merge a validated patch onto existing `dispatch` settings; returns `undefined` when empty. */
export function applyAssistantDispatchSettingsPatch(
  current: AssistantDispatchSettings | undefined,
  patch: AssistantDispatchSettingsPatch,
): AssistantDispatchSettings | undefined {
  const next: AssistantDispatchSettings = { ...(current ?? {}) }
  if (patch.defaultRoleId !== undefined) {
    if (patch.defaultRoleId === null) delete next.defaultRoleId
    else next.defaultRoleId = patch.defaultRoleId
  }
  if (patch.roles !== undefined) {
    if (patch.roles === null || patch.roles.length === 0) delete next.roles
    else {
      next.roles = patch.roles.map(role => ({
        ...role,
        primary: cloneAssignee(role.primary),
        ...(role.backup === undefined ? {} : { backup: cloneAssignee(role.backup) }),
      }))
    }
  }
  return normalizeAssistantDispatchSettings(next)
}
