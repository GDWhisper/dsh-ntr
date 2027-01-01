/**
 * Pure ACP route resolution and binding-view projection for the hosted personal
 * assistant, extracted from `AssistantService` to keep it composable.
 */
import {
  normalizeAssistantSettings,
  type AssistantBindingErrorCode,
  type AssistantBindingView,
  type AssistantSettings,
} from '../protocol/assistant.ts'
import { DOUBAO_CAPABILITY_COPY, isDoubaoCommand } from '../protocol/doubao-capability.ts'
import { parseCatalogOptions } from '../impl.ts'
import type { AssistantSimpleResult } from './assistant-service.ts'
import type { StoredAssistantBinding } from './assistant-store.ts'
import type { DelegateLiveOptions } from '../impl.ts'

export type AssistantRouteErrorCode = 'unconfigured' | 'agent_unavailable' | 'agent_unsupported' | 'model_unavailable' | 'effort_unavailable'
export type AssistantRouteResolveErrorCode = 'unconfigured' | 'agent_unavailable' | 'agent_unsupported'

export interface AssistantAcpPortLike {
  defOf(agentId: string): { id: string; command?: string } | undefined
  resolvedDefaultAgent(): string | undefined
  sessionOptions(sessionId: string): DelegateLiveOptions | undefined
  setConfigOption(sessionId: string, configId: string, value: string): Promise<void>
}

export interface ResolvedRoute {
  agentId: string
  command?: string
  model: string | null
  effort: string | null
  cwd: string
  fingerprint: string
}

function buildFingerprint(
  agentId: string,
  command: string | undefined,
  model: string | null,
  effort: string | null,
  cwd: string,
): string {
  return JSON.stringify([agentId, command ?? null, model, effort, cwd])
}

export function resolveAssistantRoute(
  port: Pick<AssistantAcpPortLike, 'defOf' | 'resolvedDefaultAgent'>,
  settings: AssistantSettings,
  cwd: string,
): { ok: true; route: ResolvedRoute } | { ok: false; error: AssistantRouteResolveErrorCode; message: string } {
  const normalized = normalizeAssistantSettings(settings)
  const overrideAgent = normalized.overrideAgentId
  if (overrideAgent !== undefined) {
    const def = port.defOf(overrideAgent)
    if (def === undefined) {
      return { ok: false, error: 'agent_unavailable', message: `Configured assistant agent "${overrideAgent}" is not available` }
    }
    if (isDoubaoCommand(def)) {
      return { ok: false, error: 'agent_unsupported', message: `Assistant agent "${overrideAgent}" is a Doubao CLI agent: ${DOUBAO_CAPABILITY_COPY.assistantOverride.en}` }
    }
    const model = normalized.overrideModel ?? null
    const effort = normalized.overrideEffort ?? null
    return {
      ok: true,
      route: {
        agentId: overrideAgent,
        command: def.command,
        model,
        effort,
        cwd,
        fingerprint: buildFingerprint(overrideAgent, def.command, model, effort, cwd),
      },
    }
  }
  const fallback = port.resolvedDefaultAgent()
  if (fallback === undefined) {
    return { ok: false, error: 'unconfigured', message: 'No ACP agent is configured for the assistant' }
  }
  const def = port.defOf(fallback)
  if (def === undefined) {
    return { ok: false, error: 'agent_unavailable', message: `Default agent "${fallback}" is not available` }
  }
  if (isDoubaoCommand(def)) {
    return { ok: false, error: 'agent_unsupported', message: `Default agent "${fallback}" is a Doubao CLI agent: ${DOUBAO_CAPABILITY_COPY.assistantOverride.en}` }
  }
  return {
    ok: true,
    route: {
      agentId: fallback,
      command: def.command,
      model: null,
      effort: null,
      cwd,
      fingerprint: buildFingerprint(fallback, def.command, null, null, cwd),
    },
  }
}

export function buildAcpBindingView(input: {
  binding: StoredAssistantBinding | undefined
  route: ReturnType<typeof resolveAssistantRoute>
  scopedError: { message: string; code?: AssistantBindingErrorCode } | undefined
  live: boolean
  preparing: boolean
}): AssistantBindingView {
  const { binding, route, scopedError, live, preparing } = input
  if (!route.ok) {
    if (scopedError !== undefined) {
      return {
        state: 'error',
        message: scopedError.message,
        ...(scopedError.code === undefined ? {} : { code: scopedError.code }),
      }
    }
    if (route.error === 'unconfigured') {
      return { state: 'unconfigured', message: route.message, code: 'unconfigured' }
    }
    return {
      state: 'error',
      code: route.error,
      ...(binding === undefined
        ? {}
        : {
            agentId: binding.agentId,
            ...(binding.model === null ? {} : { model: binding.model }),
            effort: binding.effort,
            cwd: binding.cwd,
            updatedAt: binding.updatedAt,
          }),
      message: route.message,
    }
  }
  if (scopedError !== undefined) {
    return {
      state: 'error',
      ...(scopedError.code === undefined ? {} : { code: scopedError.code }),
      agentId: route.route.agentId,
      ...(route.route.model === null ? {} : { model: route.route.model }),
      effort: route.route.effort,
      cwd: route.route.cwd,
      ...(binding === undefined ? {} : { updatedAt: binding.updatedAt }),
      message: scopedError.message,
    }
  }
  if (binding !== undefined && binding.fingerprint === route.route.fingerprint) {
    return {
      state: live ? 'ready' : preparing ? 'waking' : 'released',
      agentId: binding.agentId,
      ...(binding.model === null ? {} : { model: binding.model }),
      effort: binding.effort,
      cwd: binding.cwd,
      updatedAt: binding.updatedAt,
    }
  }
  return {
    state: preparing ? 'waking' : 'ready',
    agentId: route.route.agentId,
    ...(route.route.model === null ? {} : { model: route.route.model }),
    effort: route.route.effort,
    cwd: route.route.cwd,
  }
}

export async function applyAssistantRouteOverrides(
  port: Pick<AssistantAcpPortLike, 'sessionOptions' | 'setConfigOption'>,
  sessionId: string,
  route: ResolvedRoute,
): Promise<AssistantSimpleResult> {
  if (route.model !== null) {
    const modelSelector = parseCatalogOptions(port.sessionOptions(sessionId)?.configOptions).model
    if (modelSelector === undefined) {
      return { ok: false, error: 'model_unavailable', message: `Agent "${route.agentId}" does not publish model selection` }
    }
    if (modelSelector.choices.length > 0 && !modelSelector.choices.some(choice => choice.value === route.model)) {
      return { ok: false, error: 'model_unavailable', message: `Agent "${route.agentId}" does not offer model "${route.model}"` }
    }
    if (modelSelector.currentValue !== route.model) {
      await port.setConfigOption(sessionId, modelSelector.configId, route.model)
    }
  }
  if (route.effort !== null) {
    const thoughtSelector = parseCatalogOptions(port.sessionOptions(sessionId)?.configOptions).thought
    if (thoughtSelector === undefined) {
      return { ok: false, error: 'effort_unavailable', message: `Agent "${route.agentId}" does not publish reasoning effort selection` }
    }
    if (thoughtSelector.choices.length > 0 && !thoughtSelector.choices.some(choice => choice.value === route.effort)) {
      return { ok: false, error: 'effort_unavailable', message: `Reasoning effort "${route.effort}" is not offered for the active model` }
    }
    if (thoughtSelector.currentValue !== route.effort) {
      await port.setConfigOption(sessionId, thoughtSelector.configId, route.effort)
    }
  }
  return { ok: true }
}
