/**
 * Pure resolution helpers for the personal assistant's ACP dispatch roster.
 *
 * Reuses `delegateAgentDocs`, `delegateRosterText`, and
 * `resolveDelegateAgentTarget` so `'follow-delegate'` matches `acp_delegate`
 * exactly and `'custom'` enforces the same allowlist semantics over the
 * assistant's own `dispatch` preferences.
 */
import type { AcpDelegateAgentDefaults, AcpDelegateSettings } from '../protocol/ui.ts'
import type { AssistantSettings } from '../protocol/assistant.ts'
import {
  assistantDispatchRosterMode,
  type AssistantDispatchRosterMode,
  type AssistantDispatchTargetsPayload,
  type AssistantDispatchTargetView,
} from '../protocol/assistant-dispatch.ts'
import {
  delegateAgentDocs,
  delegateRosterText,
  resolveDelegateAgentTarget,
} from './delegate-doc.ts'

export interface AssistantDispatchRosterSource {
  readonly mode: AssistantDispatchRosterMode
  readonly agentDefaults: Record<string, AcpDelegateAgentDefaults> | undefined
  readonly delegateDefault: string | undefined
  readonly globalDefault: string | undefined
}

export interface AssistantDispatchRosterState {
  readonly mode: AssistantDispatchRosterMode
  readonly defaultAgentId?: string
  readonly globalDefaultAgentId?: string
  readonly rosterText: string
  readonly targets: AssistantDispatchTargetView[]
  readonly payload: AssistantDispatchTargetsPayload
}

export type ResolveAssistantAcpDispatchResult =
  | {
      ok: true
      agentId: string
      model?: string
      effort?: string
      mode?: string
    }
  | {
      ok: false
      error: 'agent_unavailable'
      message: string
    }

/** Pick the active roster source: custom assistant list or live `acp_delegate` settings. */
export function resolveAssistantDispatchRosterSource(
  settings: Pick<AssistantSettings, 'dispatch'>,
  delegateSettings: Pick<AcpDelegateSettings, 'defaultAgent' | 'globalDefaultAgent' | 'agentDefaults'> | undefined,
): AssistantDispatchRosterSource {
  const mode = assistantDispatchRosterMode(settings.dispatch)
  if (mode === 'custom') {
    return {
      mode,
      agentDefaults: settings.dispatch?.agentDefaults,
      delegateDefault: settings.dispatch?.defaultAgent,
      globalDefault: delegateSettings?.globalDefaultAgent,
    }
  }
  return {
    mode,
    agentDefaults: delegateSettings?.agentDefaults,
    delegateDefault: delegateSettings?.defaultAgent,
    globalDefault: delegateSettings?.globalDefaultAgent,
  }
}

/** Build the structured targets list and schema roster text for the active dispatch mode. */
export function buildAssistantDispatchRoster(
  views: readonly { id: string; title: string }[],
  settings: Pick<AssistantSettings, 'dispatch'>,
  delegateSettings: Pick<AcpDelegateSettings, 'defaultAgent' | 'globalDefaultAgent' | 'agentDefaults'> | undefined,
): AssistantDispatchRosterState {
  const source = resolveAssistantDispatchRosterSource(settings, delegateSettings)
  const docs = delegateAgentDocs(views, source.agentDefaults)
  const defaultResolved = resolveDelegateAgentTarget({
    configured: views,
    agentDefaults: source.agentDefaults,
    delegateDefault: source.delegateDefault,
    globalDefault: source.globalDefault,
  })
  const defaultAgentId = defaultResolved.ok ? defaultResolved.agentId : undefined
  const targets: AssistantDispatchTargetView[] = docs.map(doc => ({
    id: doc.id,
    title: doc.title,
    ...(doc.identity === undefined ? {} : { identity: doc.identity }),
    ...(doc.description === undefined ? {} : { description: doc.description }),
    ...(doc.model === undefined ? {} : { model: doc.model }),
    ...(doc.effort === undefined ? {} : { effort: doc.effort }),
    ...(doc.mode === undefined ? {} : { mode: doc.mode }),
    isDefault: doc.id === defaultAgentId,
  }))
  const rosterText = delegateRosterText(docs)
  const payload: AssistantDispatchTargetsPayload = {
    mode: source.mode,
    ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
    ...(source.globalDefault === undefined ? {} : { globalDefaultAgentId: source.globalDefault }),
    targets,
  }
  return {
    mode: source.mode,
    ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
    ...(source.globalDefault === undefined ? {} : { globalDefaultAgentId: source.globalDefault }),
    rosterText,
    targets,
    payload,
  }
}

/**
 * Strictly resolve an ACP dispatch target and its per-axis defaults against the
 * active roster (`follow-delegate` or `custom`).
 *
 * Unlike the assistant's own brain route, this NEVER falls back to
 * `settings.overrideAgentId`, `lastUsedAgent`, or the first roster entry.
 */
export function resolveAssistantAcpDispatchTarget(input: {
  views: readonly { id: string; title: string }[]
  settings: Pick<AssistantSettings, 'dispatch'>
  delegateSettings: Pick<AcpDelegateSettings, 'defaultAgent' | 'globalDefaultAgent' | 'agentDefaults'> | undefined
  agentId?: string
  acpModel?: string
  acpEffort?: string
  acpMode?: string
}): ResolveAssistantAcpDispatchResult {
  const source = resolveAssistantDispatchRosterSource(input.settings, input.delegateSettings)
  const resolved = resolveDelegateAgentTarget({
    configured: input.views,
    agentDefaults: source.agentDefaults,
    delegateDefault: source.delegateDefault,
    globalDefault: source.globalDefault,
    ...(input.agentId === undefined ? {} : { agentArg: input.agentId }),
  })
  if (!resolved.ok) {
    return {
      ok: false,
      error: 'agent_unavailable',
      message: resolved.error.replace(/^acp_delegate:\s*/u, 'assistant_dispatch_task: '),
    }
  }
  const entry = source.agentDefaults?.[resolved.agentId]
  const model = cleanAxis(input.acpModel) ?? entry?.model
  const effort = cleanAxis(input.acpEffort) ?? entry?.effort
  const mode = cleanAxis(input.acpMode) ?? entry?.mode
  return {
    ok: true,
    agentId: resolved.agentId,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(mode === undefined ? {} : { mode }),
  }
}

function cleanAxis(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}
