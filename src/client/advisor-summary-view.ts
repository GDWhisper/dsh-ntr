/**
 * Pure view-model helpers behind the composer advisor control: the effective
 * on/off status and the one-line channel/model summary shown in the card.
 * Kept out of `advisor-popover.tsx` so the React card stays inside the
 * file-size budget.
 */
import type { AcpAdvisorSessionState, AcpAdvisorSettings, AgentCatalogResult } from '../protocol.ts'
import {
  advisorChannelConfigured,
  advisorMasterEnabled,
  advisorModelStale,
  advisorSessionEnabled,
  advisorSessionSettings,
} from '../protocol.ts'
import { splitAcpModelId } from './acp-ui.tsx'
import type { UiState } from './store.ts'

/** The states the composer trigger and the card's header name. `hidden` is never rendered by the control. */
export type AdvisorStatus = 'hidden' | 'on' | 'off' | 'unconfigured'

/** Effective advisor state derived from the live settings + the session answer. */
export interface AdvisorControlState {
  configured: boolean
  masterEnabled: boolean
  enabled: boolean
  status: AdvisorStatus
}

export function advisorControlState(
  state: AcpAdvisorSessionState,
  live: AcpAdvisorSettings | undefined,
): AdvisorControlState {
  // A session route replaces the global selection, even when it has no model.
  const effective = live === undefined ? undefined : advisorSessionSettings(live, state.sessionRoute, state.sessionEffort)
  const configured = effective !== undefined ? advisorChannelConfigured(effective) : state.configured
  const masterEnabled = advisorMasterEnabled(state, live)
  const enabled = advisorSessionEnabled(state, live)
  return {
    configured,
    masterEnabled,
    enabled,
    status: !masterEnabled ? 'hidden' : !configured ? 'unconfigured' : enabled ? 'on' : 'off',
  }
}

/** What the card says about the active channel and its primary model. */
export interface AdvisorChannelSummary {
  channel: string
  model?: string
  fallback?: string
  /** Native primary model absent from a loaded host model catalog. */
  stale?: true
  /** Native fallback models absent from a loaded host model catalog. */
  staleFallbacks?: number
}

export type AdvisorSummarySettings = Pick<
  AcpAdvisorSettings,
  'channel' | 'model' | 'acp' | 'fallbacks' | 'acpFallbacks'
>

function variantModelName(catalog: AgentCatalogResult | undefined, model: string): string | undefined {
  for (const variant of catalog?.variants ?? []) {
    if (splitAcpModelId(variant.id).choice === model) return variant.name
  }
  return undefined
}

export function advisorChannelSummary(
  label: (zh: string, en: string) => string,
  live: AdvisorSummarySettings,
  ui: Pick<UiState, 'agents' | 'seatCatalogs' | 'advisorModels' | 'advisorModelsComplete'>,
): AdvisorChannelSummary {
  if (live.channel === 'acp') {
    const agentId = live.acp?.agentId
    const model = live.acp?.model
    const agent = agentId === undefined ? undefined : ui.agents.find(entry => entry.id === agentId)
    const agentTitle = agent?.title ?? agentId
    const channel = agentTitle === undefined ? 'ACP' : label(`ACP · ${agentTitle}`, `ACP · ${agentTitle}`)
    const modelName =
      agentId === undefined || model === undefined ? undefined : variantModelName(ui.seatCatalogs[agentId], model)
    return {
      channel,
      ...(model === undefined ? {} : { model: modelName ?? model }),
      ...(live.acpFallbacks.length > 0
        ? {
            fallback: label(
              `另有 ${String(live.acpFallbacks.length)} 个兜底`,
              `${String(live.acpFallbacks.length)} fallback(s)`,
            ),
          }
        : {}),
    }
  }
  const ref = live.model
  const option =
    ref === undefined
      ? undefined
      : ui.advisorModels?.find(entry => entry.provider === ref.provider && entry.model === ref.model)
  const stale = ref !== undefined && advisorModelStale(ref, ui.advisorModels, ui.advisorModelsComplete)
  const staleFallbacks = live.fallbacks.filter(entry =>
    advisorModelStale(entry, ui.advisorModels, ui.advisorModelsComplete),
  ).length
  return {
    channel: label('原生模型', 'Native model'),
    ...(ref === undefined ? {} : { model: option?.name ?? `${ref.provider} / ${ref.model}` }),
    ...(stale ? { stale: true as const } : {}),
    ...(live.fallbacks.length > 0
      ? {
          fallback: label(
            `另有 ${String(live.fallbacks.length)} 个兜底`,
            `${String(live.fallbacks.length)} fallback(s)`,
          ),
        }
      : {}),
    ...(staleFallbacks > 0 ? { staleFallbacks } : {}),
  }
}
