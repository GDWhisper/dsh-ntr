/**
 * Pure resolution helpers for the personal assistant's role-based project-lead
 * dispatch roster.
 *
 * Each role assigns a primary lead and an optional backup lead; ACP agents and
 * DSH native sessions are equal citizens in both slots. Explicit targeting
 * (naming an ACP agent or native preset/model directly without `roleId`) is
 * always allowed through without a roster allowlist gate.
 */
import { DELEGATE_DESCRIPTION_MAX } from '../protocol/ui.ts'
import type { AcpDelegateSettings } from '../protocol/ui.ts'
import type { AssistantChannel, AssistantDispatchRequest, AssistantModelRef, AssistantSettings } from '../protocol/assistant.ts'
import {
  ASSISTANT_DISPATCH_ROLES_MAX,
  ASSISTANT_DISPATCH_ROLE_NAME_MAX,
  isAssistantDispatchRoleEnabled,
  slugifyAssistantRoleId,
  type AssistantDispatchAssignee,
  type AssistantDispatchRole,
  type AssistantDispatchRoleView,
  type AssistantDispatchSettings,
  type AssistantDispatchTargetsPayload,
} from '../protocol/assistant-dispatch.ts'
import { delegateAgentDocs } from './delegate-doc.ts'

export interface AssistantDispatchRosterState {
  readonly defaultRoleId?: string
  readonly roles: AssistantDispatchRoleView[]
  readonly rosterText: string
  readonly payload: AssistantDispatchTargetsPayload
}

/** One resolved concrete dispatch attempt (either a direct request, a role primary, or a role backup). */
export interface AssistantDispatchAttempt {
  readonly slot: 'direct' | 'primary' | 'backup'
  readonly label: string
  readonly channel: AssistantChannel
  readonly agentId?: string
  readonly acpModel?: string
  readonly acpEffort?: string
  readonly acpMode?: string
  readonly agentPreset?: string
  readonly nativeModel?: AssistantModelRef
  readonly nativeEffort?: string
}

export type ResolveAssistantDispatchPlanResult =
  | {
      ok: true
      roleId?: string
      roleName?: string
      attempts: AssistantDispatchAttempt[]
    }
  | {
      ok: false
      error: 'agent_unavailable' | 'model_unavailable'
      message: string
    }

function cleanAxis(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** Short human-readable label for an assignee (used in prompts, fallback logs, and UI). */
export function describeDispatchAssignee(assignee: AssistantDispatchAssignee): string {
  if (assignee.channel === 'acp') {
    const parts = [`ACP ${assignee.agentId}`]
    if (assignee.model !== undefined) parts.push(`model=${assignee.model}`)
    if (assignee.effort !== undefined) parts.push(`effort=${assignee.effort}`)
    if (assignee.mode !== undefined) parts.push(`mode=${assignee.mode}`)
    return parts.join(', ')
  }
  const preset = assignee.agentPreset ?? 'standard'
  const parts = [`native ${preset}`]
  if (assignee.model !== undefined) parts.push(`${assignee.model.provider}/${assignee.model.model}`)
  if (assignee.effort !== undefined) parts.push(`effort=${assignee.effort}`)
  return parts.join(', ')
}

/** Build the structured enabled-roles list and tool-schema roster text. */
export function buildAssistantDispatchRoster(
  settings: Pick<AssistantSettings, 'dispatch'>,
): AssistantDispatchRosterState {
  const allRoles = settings.dispatch?.roles ?? []
  const enabledRoles = allRoles.filter(isAssistantDispatchRoleEnabled)
  const configuredDefault = settings.dispatch?.defaultRoleId
  const defaultRoleId = configuredDefault !== undefined && enabledRoles.some(role => role.id === configuredDefault)
    ? configuredDefault
    : undefined
  const roles: AssistantDispatchRoleView[] = enabledRoles.map(role => ({
    id: role.id,
    name: role.name,
    ...(role.description === undefined ? {} : { description: role.description }),
    primary: role.primary,
    ...(role.backup === undefined ? {} : { backup: role.backup }),
    isDefault: role.id === defaultRoleId,
  }))
  const rosterText = roles.length === 0
    ? ''
    : [
        'Configured project-lead roles (ACP and native are equal citizens):',
        ...roles.map(role => {
          const head = `- ${role.id} (${role.name}${role.isDefault ? ', default' : ''}): primary=[${describeDispatchAssignee(role.primary)}]${role.backup === undefined ? '' : `; backup=[${describeDispatchAssignee(role.backup)}]`}`
          return role.description === undefined ? head : `${head} — ${role.description}`
        }),
      ].join('\n')
  const payload: AssistantDispatchTargetsPayload = {
    ...(defaultRoleId === undefined ? {} : { defaultRoleId }),
    roles,
  }
  return {
    ...(defaultRoleId === undefined ? {} : { defaultRoleId }),
    roles,
    rosterText,
    payload,
  }
}

function attemptFromAssignee(
  slot: 'primary' | 'backup',
  assignee: AssistantDispatchAssignee,
  overrides?: AssistantDispatchRequest,
): AssistantDispatchAttempt {
  if (assignee.channel === 'acp') {
    const agentId = cleanAxis(overrides?.agentId) ?? assignee.agentId
    const acpModel = cleanAxis(overrides?.acpModel) ?? assignee.model
    const acpEffort = cleanAxis(overrides?.acpEffort) ?? assignee.effort
    const acpMode = cleanAxis(overrides?.acpMode) ?? assignee.mode
    return {
      slot,
      label: describeDispatchAssignee({
        channel: 'acp',
        agentId,
        ...(acpModel === undefined ? {} : { model: acpModel }),
        ...(acpEffort === undefined ? {} : { effort: acpEffort }),
        ...(acpMode === undefined ? {} : { mode: acpMode }),
      }),
      channel: 'acp',
      agentId,
      ...(acpModel === undefined ? {} : { acpModel }),
      ...(acpEffort === undefined ? {} : { acpEffort }),
      ...(acpMode === undefined ? {} : { acpMode }),
    }
  }
  const agentPreset = cleanAxis(overrides?.agentPreset) ?? assignee.agentPreset ?? 'standard'
  const nativeModel = overrides?.model ?? assignee.model
  const nativeEffort = cleanAxis(overrides?.effort) ?? (overrides?.model === undefined ? assignee.effort : undefined)
  return {
    slot,
    label: describeDispatchAssignee({
      channel: 'native',
      agentPreset,
      ...(nativeModel === undefined ? {} : { model: nativeModel }),
      ...(nativeEffort === undefined ? {} : { effort: nativeEffort }),
    }),
    channel: 'native',
    agentPreset,
    ...(nativeModel === undefined ? {} : { nativeModel }),
    ...(nativeEffort === undefined ? {} : { nativeEffort }),
  }
}

function buildRolePlan(
  role: AssistantDispatchRole,
  req: AssistantDispatchRequest,
): ResolveAssistantDispatchPlanResult {
  const hasAcpOverride =
    req.agentId !== undefined
    || req.acpModel !== undefined
    || req.acpEffort !== undefined
    || req.acpMode !== undefined
  const hasNativeOverride =
    req.agentPreset !== undefined
    || req.model !== undefined
    || req.effort !== undefined
  const requestedChannel = req.channel ?? (hasAcpOverride ? 'acp' : hasNativeOverride ? 'native' : undefined)
  if (requestedChannel !== undefined && requestedChannel !== role.primary.channel) {
    return {
      ok: false,
      error: 'agent_unavailable',
      message: `assistant_dispatch_task: role "${role.id}" primary uses channel "${role.primary.channel}", not "${requestedChannel}". Omit roleId to override the channel directly.`,
    }
  }
  const attempts: AssistantDispatchAttempt[] = [
    attemptFromAssignee('primary', role.primary, req),
  ]
  if (role.backup !== undefined) {
    // Backup always uses its own clean defaults so failed primary overrides do not leak into the fallback.
    attempts.push(attemptFromAssignee('backup', role.backup))
  }
  return {
    ok: true,
    roleId: role.id,
    roleName: role.name,
    attempts,
  }
}

/**
 * Resolve one dispatch request into an ordered list of concrete attempts.
 *
 * Resolution rules:
 * 1. Explicit `roleId`: validates that role exists and is enabled, then returns
 *    `[primary]` or `[primary, backup]` (with matching-channel overrides applied
 *    only to `primary`).
 * 2. Explicit target fields without `roleId`: direct pass-through (equal-citizen
 *    for both ACP and native; NO roster allowlist gate).
 * 3. Bare request (no `roleId`, no `channel`, no target fields): resolves
 *    through `dispatch.defaultRoleId` if configured.
 */
export function resolveAssistantDispatchPlan(input: {
  req: AssistantDispatchRequest
  dispatch: AssistantDispatchSettings | undefined
  defaultAcpAgentId?: string
}): ResolveAssistantDispatchPlanResult {
  const { req, dispatch } = input
  const roles = dispatch?.roles ?? []

  if (req.roleId !== undefined) {
    const role = roles.find(item => item.id === req.roleId)
    if (role === undefined) {
      return {
        ok: false,
        error: 'agent_unavailable',
        message: `assistant_dispatch_task: role "${req.roleId}" is not configured`,
      }
    }
    if (!isAssistantDispatchRoleEnabled(role)) {
      return {
        ok: false,
        error: 'agent_unavailable',
        message: `assistant_dispatch_task: role "${req.roleId}" is disabled`,
      }
    }
    return buildRolePlan(role, req)
  }

  const hasAcpHint =
    req.agentId !== undefined
    || req.acpModel !== undefined
    || req.acpEffort !== undefined
    || req.acpMode !== undefined
  const hasNativeHint =
    req.agentPreset !== undefined
    || req.model !== undefined
    || req.effort !== undefined
  const hasExplicitTarget = req.channel !== undefined || hasAcpHint || hasNativeHint

  if (!hasExplicitTarget) {
    const defaultRoleId = dispatch?.defaultRoleId
    if (defaultRoleId === undefined) {
      const enabledCount = roles.filter(isAssistantDispatchRoleEnabled).length
      return {
        ok: false,
        error: 'agent_unavailable',
        message: enabledCount > 0
          ? 'assistant_dispatch_task: no default role is configured; specify roleId or an explicit ACP/native target'
          : 'assistant_dispatch_task: no default dispatch role is configured; configure a role or specify an explicit ACP/native target',
      }
    }
    const defaultRole = roles.find(item => item.id === defaultRoleId)
    if (defaultRole === undefined) {
      return {
        ok: false,
        error: 'agent_unavailable',
        message: `assistant_dispatch_task: default role "${defaultRoleId}" is not configured`,
      }
    }
    if (!isAssistantDispatchRoleEnabled(defaultRole)) {
      return {
        ok: false,
        error: 'agent_unavailable',
        message: `assistant_dispatch_task: default role "${defaultRoleId}" is disabled`,
      }
    }
    return buildRolePlan(defaultRole, req)
  }

  const channel: AssistantChannel = req.channel ?? (hasNativeHint ? 'native' : 'acp')
  if (channel === 'native') {
    const agentPreset = cleanAxis(req.agentPreset) ?? 'standard'
    const nativeModel = req.model
    const nativeEffort = cleanAxis(req.effort)
    return {
      ok: true,
      attempts: [{
        slot: 'direct',
        label: describeDispatchAssignee({
          channel: 'native',
          agentPreset,
          ...(nativeModel === undefined ? {} : { model: nativeModel }),
          ...(nativeEffort === undefined ? {} : { effort: nativeEffort }),
        }),
        channel: 'native',
        agentPreset,
        ...(nativeModel === undefined ? {} : { nativeModel }),
        ...(nativeEffort === undefined ? {} : { nativeEffort }),
      }],
    }
  }

  const agentId = cleanAxis(req.agentId) ?? input.defaultAcpAgentId
  if (agentId === undefined) {
    return {
      ok: false,
      error: 'agent_unavailable',
      message: 'assistant_dispatch_task: specify agentId for direct ACP dispatch',
    }
  }
  const acpModel = cleanAxis(req.acpModel)
  const acpEffort = cleanAxis(req.acpEffort)
  const acpMode = cleanAxis(req.acpMode)
  return {
    ok: true,
    attempts: [{
      slot: 'direct',
      label: describeDispatchAssignee({
        channel: 'acp',
        agentId,
        ...(acpModel === undefined ? {} : { model: acpModel }),
        ...(acpEffort === undefined ? {} : { effort: acpEffort }),
        ...(acpMode === undefined ? {} : { mode: acpMode }),
      }),
      channel: 'acp',
      agentId,
      ...(acpModel === undefined ? {} : { acpModel }),
      ...(acpEffort === undefined ? {} : { acpEffort }),
      ...(acpMode === undefined ? {} : { acpMode }),
    }],
  }
}

function clampAxis(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  return trimmed.length <= 256 ? trimmed : undefined
}

function clampUtf16Safe(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  let out = ''
  for (const ch of text) {
    if (out.length + ch.length > maxLen) break
    out += ch
  }
  return out
}

/**
 * One-shot import helper: copy enabled `acp_delegate` agents into standalone
 * assistant roles (ACP primary, no backup), skipping agents already present as
 * a primary ACP assignee.
 */
export function buildRolesFromDelegate(
  views: readonly { id: string; title: string }[],
  delegateSettings: Pick<AcpDelegateSettings, 'agentDefaults' | 'agentOrder'> | undefined,
  existingRoles: readonly AssistantDispatchRole[],
): { roles: AssistantDispatchRole[]; importedCount: number } {
  const docs = delegateAgentDocs(views, delegateSettings?.agentDefaults, {
    ...(delegateSettings?.agentOrder === undefined ? {} : { agentOrder: delegateSettings.agentOrder }),
  })
  const existingIds = new Set(existingRoles.map(role => role.id))
  const existingPrimaryAcp = new Set<string>()
  for (const role of existingRoles) {
    if (role.primary.channel === 'acp') existingPrimaryAcp.add(role.primary.agentId)
  }
  const next = [...existingRoles]
  let importedCount = 0
  for (const doc of docs) {
    if (next.length >= ASSISTANT_DISPATCH_ROLES_MAX) break
    if (existingPrimaryAcp.has(doc.id)) continue
    const rawName = (doc.identity ?? doc.title).trim()
    const name = clampUtf16Safe(rawName === '' ? doc.id : rawName, ASSISTANT_DISPATCH_ROLE_NAME_MAX)
    const id = slugifyAssistantRoleId(doc.id, existingIds)
    existingIds.add(id)
    existingPrimaryAcp.add(doc.id)
    const rawDesc = doc.description?.trim()
    const description = rawDesc === undefined || rawDesc === ''
      ? undefined
      : clampUtf16Safe(rawDesc, DELEGATE_DESCRIPTION_MAX)
    const model = clampAxis(doc.model)
    const effort = clampAxis(doc.effort)
    const mode = clampAxis(doc.mode)
    const role: AssistantDispatchRole = {
      id,
      name,
      ...(description === undefined ? {} : { description }),
      primary: {
        channel: 'acp',
        agentId: doc.id,
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(mode === undefined ? {} : { mode }),
      },
    }
    next.push(role)
    importedCount++
  }
  return { roles: next, importedCount }
}
