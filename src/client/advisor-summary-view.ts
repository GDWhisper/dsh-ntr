/**
 * Pure view-model helpers for the advisor: the effective on/off status, the
 * one-line channel/model summary shown in the conversation card, and the ACP
 * model projection every advisor picker renders (name + the agent's own
 * description). Kept out of the React cards so their files stay inside the
 * size budget.
 */
import type { AcpAdvisorSessionState, AcpAdvisorSettings, AgentCatalogResult } from '../protocol.ts'
import {
  advisorChannelConfigured,
  advisorModelStale,
  advisorSessionEnabled,
  advisorSessionSettings,
  advisorSessionVisible,
} from '../protocol.ts'
import { splitAcpModelId } from './acp-ui.tsx'
import { formatModelChoiceLabel, programKeyForAgent } from './agent-label-text.ts'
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
  const masterEnabled = advisorSessionVisible(state, live)
  // The host reports `onDemandLocked` for Doubao conversations (on-demand review
  // would inject an advisor MCP tool Doubao cannot accept): the switch is
  // locked off regardless of the recorded per-session value.
  const locked = state.onDemandLocked === true
  const enabled = !locked && advisorSessionEnabled(state, live)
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

/** One ACP model choice as every ACP picker shows it: formatted name, optional trailing badge, and description. */
export interface AdvisorAcpChoice {
  model: string
  label: string
  trailing?: string
  detail?: string
}

/**
 * The agent's selectable models, deduped by choice, formatted per program
 * (e.g. `qoder-agent-acp` source/multiplier split), and carrying the
 * `description` the agent published (the credit multiplier above all). One
 * helper for the conversation picker, the advisor card, assistant settings,
 * and card summaries, so they cannot drift apart on what a model row says.
 */
export function advisorAcpChoices(
  catalog: AgentCatalogResult | undefined,
  program?: string,
): AdvisorAcpChoice[] {
  const out: AdvisorAcpChoice[] = []
  const seen = new Set<string>()
  for (const variant of catalog?.variants ?? []) {
    const choice = splitAcpModelId(variant.id).choice
    if (choice === undefined || choice === '' || seen.has(choice)) continue
    seen.add(choice)
    const description = variant.description?.trim()
    const display = formatModelChoiceLabel(program, variant.name)
    const hasDescription = description !== undefined && description !== '' && description !== display.trailing
    out.push({
      model: choice,
      label: hasDescription ? display.inline : display.label,
      ...(!hasDescription && display.trailing !== undefined ? { trailing: display.trailing } : {}),
      ...(hasDescription ? { detail: description } : {}),
    })
  }
  return out
}

function variantModelSummary(
  catalog: AgentCatalogResult | undefined,
  model: string,
  program?: string,
): string | undefined {
  const choice = advisorAcpChoices(catalog, program).find(entry => entry.model === model)
  if (choice === undefined) return undefined
  const parts = [choice.label]
  if (choice.trailing !== undefined && choice.trailing !== '') parts.push(choice.trailing)
  if (choice.detail !== undefined && choice.detail !== '' && choice.detail !== choice.trailing) {
    parts.push(choice.detail)
  }
  return parts.join(' · ')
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
      agentId === undefined || model === undefined
        ? undefined
        : variantModelSummary(ui.seatCatalogs[agentId], model, programKeyForAgent(ui.agents, agentId))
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
