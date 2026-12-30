/**
 * Shared pure helpers for model refs, ACP `(agentId, model)` pairs, agent
 * labels, and per-model ACP reasoning-effort choices across settings panels,
 * assistant settings, and the advisor popover.
 */
import type { AcpAdvisorModelOption, AcpAdvisorModelRef, AgentCatalogResult, AgentView } from '../protocol.ts'
import { configChoiceText, type LabelSource } from './agent-label-text.ts'
import { reasoningForModel } from './route-reasoning.ts'

export interface EffortChoice {
  id: string
  label: string
  description?: string
}

export function encodeModelRef(ref: AcpAdvisorModelRef): string {
  return JSON.stringify([ref.provider, ref.model])
}

export function modelOptionGroup(option: AcpAdvisorModelOption): string {
  return option.providerName ?? option.provider
}

export function modelOptionLabel(option: AcpAdvisorModelOption): string {
  return `${option.name} (${option.provider}/${option.model})`
}

export function encodeAcpPair(agentId: string, model: string): string {
  return JSON.stringify([agentId, model])
}

export function acpPairKey(agentId: string, model: string): string {
  return `${agentId}\u0000${model}`
}

export function acpAgentLabel(agent: Pick<AgentView, 'id' | 'title'>): string {
  const title = agent.title ?? agent.id
  return title === agent.id ? agent.id : `${title} (${agent.id})`
}

/**
 * Resolve localized reasoning-effort options for one ACP model using the
 * shared `reasoningForModel` read rule (including `currentModel` fallback and
 * own-property guard) and `configChoiceText` display wording.
 */
export function acpEffortChoices(
  acp: LabelSource,
  program: string | undefined,
  catalog: AgentCatalogResult | undefined,
  model: string | undefined,
): EffortChoice[] {
  const reasoning = reasoningForModel(catalog, model)
  return (reasoning?.efforts ?? []).map(effort => {
    const text = configChoiceText(acp, program, 'thought_level', {
      id: effort.id,
      name: effort.name === '' ? effort.id : effort.name,
      ...(effort.description === undefined ? {} : { description: effort.description }),
    })
    return {
      id: effort.id,
      label: text.name === '' ? effort.id : text.name,
      ...(text.description === undefined ? {} : { description: text.description }),
    }
  })
}
