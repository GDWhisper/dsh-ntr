/**
 * Which thought levels ONE model publishes, resolved from the agent catalog.
 *
 * `AgentCatalogResult.reasoning` is the agent-level snapshot — the option set
 * the agent was last observed with. That set is model-dependent on some agents
 * (opencode publishes `effort` only for models with variants), so the catalog
 * also carries per-model observations. This module is the single read rule for
 * the composer and the optimistic pick mirror, so the two cannot disagree
 * about which levels a conversation's selected model offers.
 *
 * Pure: no store, no clock, no I/O.
 */
import type { AcpConversationChoice, AgentCatalogResult, LlmModelReasoningInfo } from '../protocol.ts'

/**
 * The levels `modelValue` publishes, `undefined` when that is unknown.
 *
 * 1. No model picked (bare route / the agent's own choice): the agent-level
 *    slot IS the default model's vocabulary, including its `defaultEffort`.
 * 2. The picked model is the one the catalog names: same answer, same reason.
 * 3. Another model with a recorded observation: that record, even an empty one
 *    (`{ efforts: [] }` means the model was observed WITHOUT a level axis).
 * 4. A catalog from an older host that names no current model: its slot is the
 *    only vocabulary there is.
 * 5. Otherwise unknown. Another model's levels must not be shown as this one's.
 */
export function reasoningForModel(
  catalog: AgentCatalogResult | undefined,
  modelValue: string | undefined,
): LlmModelReasoningInfo | undefined {
  if (catalog === undefined) return undefined
  const current = catalog.currentModel?.value
  if (modelValue === undefined || (current !== undefined && current === modelValue)) return catalog.reasoning
  if (catalog.reasoningByModel !== undefined
    && Object.prototype.hasOwnProperty.call(catalog.reasoningByModel, modelValue)) {
    return catalog.reasoningByModel[modelValue]
  }
  if (catalog.reasoningByModel === undefined && current === undefined) return catalog.reasoning
  return undefined
}

/**
 * Whether `effort` may survive a switch to `modelValue`: true only when that
 * model's own levels are known and include it. Unknown counts as "no" — the
 * host clears the pick in the same situation, and keeping the old level here
 * would name a value the new model may not offer.
 */
export function modelOffersEffort(
  catalog: AgentCatalogResult | undefined,
  modelValue: string | undefined,
  effort: string | undefined,
): boolean {
  if (effort === undefined) return false
  return reasoningForModel(catalog, modelValue)?.efforts.some(level => level.id === effort) ?? false
}

/**
 * The default agent this page should route by: the user's EXPLICIT pick when one
 * is set, otherwise the host's derived answer (the last-used agent, else the
 * first configured one — see `AutoDefaultService`).
 *
 * Both halves come from the host, so the composer chip and the turn agree. Lives
 * here (not in `session-controls.tsx`) because the store's own services need it
 * too and must not import a component module. An older host half reports no
 * derived answer, and this is then exactly `defaultAgent` — the previous
 * behaviour of showing「选择 Agent」.
 */
export function effectiveDefault(
  ui: { defaultAgent?: string; autoDefault?: { agentId?: string } },
): string | undefined {
  return ui.defaultAgent ?? ui.autoDefault?.agentId
}

/**
 * The pick the composer should DISPLAY for a conversation that has not picked
 * anything yet, derived from the host's auto-default answer.
 *
 * The host seeds exactly these values into the first turn, and the answer it
 * publishes is ALREADY the seeded one: `AutoDefaultService.autoDefault` reports
 * the output of `autoDisplayedDefaults`, catalog-validated, not the raw
 * remembered record. So this function deliberately does no validating and no
 * inventing of its own — a second computation of the same truth is exactly how
 * the chip and the turn came to disagree. It only decides whether the answer
 * applies to this route at all.
 *
 * It applies when the ROUTE resolves to the same agent the values were
 * remembered for — including the case where that agent is the user's EXPLICIT
 * default. An explicit default names which agent new conversations use; it says
 * nothing about the model or level within that agent, and the host seeds the
 * remembered ones regardless of it. Suppressing them there (the old rule: any
 * explicit default means "nothing carried over") showed the catalog's default
 * level while the turn ran the remembered one.
 *
 * `forAgentId` is the agent serving THIS conversation, not the page's default:
 * the host seeds `autoDisplayedDefaults(agentId)` for whichever agent creates
 * the session, so a conversation the user switched to the remembered agent
 * carries its values even while the global default names someone else.
 *
 * Returns `undefined` when the answer belongs to another agent, carries neither
 * a model nor a level, or there is no answer at all — then the catalog speaks.
 */
export function autoChoice(
  ui: {
    defaultAgent?: string
    autoDefault?: { agentId?: string; modelId?: string; effort?: string }
  },
  forAgentId: string | undefined = effectiveDefault(ui),
): { agentId: string; modelId?: string; effort?: string } | undefined {
  const auto = ui.autoDefault
  if (auto?.agentId === undefined) return undefined
  // Only the agent serving this route may carry the values: a remembered
  // `pi@sonnet`/`high` says nothing about a codebuddy route, whose own catalog
  // is the only vocabulary that applies.
  if (forAgentId !== auto.agentId) return undefined
  if (auto.modelId === undefined && auto.effort === undefined) return undefined
  return {
    agentId: auto.agentId,
    ...(auto.modelId === undefined ? {} : { modelId: auto.modelId }),
    ...(auto.effort === undefined ? {} : { effort: auto.effort }),
  }
}

/**
 * The pick the composer DISPLAYS for one conversation: its own record, with
 * the host's derived first-turn route ({@link autoChoice}) filling the fields
 * the record does not name.
 *
 * Every surface that names a model or a thought level must read THIS. The
 * trigger and its popup are two separate mounts (the trigger belongs to the
 * model seat, the popup to the composer overlay), and they used to compute the
 * displayed pick independently: the trigger folded in `autoChoice(ui)` while
 * the popup read `chatChoice` alone. On a conversation that has not picked yet
 * with no explicit default — exactly the state right after sending — the
 * trigger named the remembered level (`lastUsedAgent.effort`, e.g. `xhigh` /
 * `Extra`) while the open card named the catalog's own default (`high` /
 * `High`), and the card's checked row disagreed with the control that opened
 * it. The two inputs cannot drift if there is one function reading them.
 *
 * The merge is PER FIELD, and that is not a refinement — it is the same rule
 * the host applies. A record is created the moment any one axis is written
 * (picking a mode, toggling an advanced option, or re-binding the same agent
 * all land as `{ agentId, mode }`), and `seedChatChoiceFromCatalog` on the host
 * fills each EMPTY field separately from `overlayDisplayed`, so the first turn
 * still runs the remembered level. Spreading the record over the derived route
 * wholesale — `record ?? derived`, the shape both surfaces used — would let
 * such a partial record blank the remembered level on screen while the turn ran
 * it: the same display/run split, just moved.
 *
 * `undefined` means "neither recorded nor derived": the caller then shows the
 * catalog's own current values, exactly as before.
 */
export function displayedChoice(
  ui: {
    chatChoice: Record<string, AcpConversationChoice>
    defaultAgent?: string
    autoDefault?: { agentId?: string; modelId?: string; effort?: string }
    chatSessions?: readonly { released?: boolean }[]
    chatSessionsFor?: string
  },
  sessionId: string,
  servingAgentId: string | undefined = effectiveDefault(ui),
): AcpConversationChoice | undefined {
  const record = ui.chatChoice[sessionId]
  // The derived route is only ever SEEDED while this conversation's first ACP
  // session is being created (`SessionBootService.getOrCreateDshSession` →
  // `seedChatChoiceFromCatalog`); once a row exists, the turn applies the record
  // as it stands and nothing fills its empty fields. Filling them here would
  // name a value that turn does not run — the record's silence is the user's
  // own choice ("agent default"), not a gap for history to fill.
  const derived = sessionExists(ui, sessionId) ? undefined : autoChoice(ui, servingAgentId)
  if (record === undefined) return derived
  if (derived === undefined) return record
  // A record belonging to ANOTHER agent is that agent's vocabulary: borrowing
  // this agent's remembered route onto it would name a model the record's own
  // agent may not offer. `describeRoute` discards such a pick wholesale anyway.
  if (record.agentId !== derived.agentId) return record
  const modelId = record.modelId ?? derived.modelId
  // A thought level belongs to ONE model. Mirrors the host's rule exactly
  // (`seedChatChoiceFromCatalog`'s `effortAppliesToDisplayedModel`): the derived
  // level applies when the record names NO model (it then rides the derived
  // one), or when it names the very model the level was seeded against. A
  // record naming a model with no derived model to compare against is the
  // host's "cannot prove they agree" case — it drops the level there, so
  // showing it would promise a value the first turn will not run.
  const effortApplies = record.modelId === undefined
    || (derived.modelId !== undefined && derived.modelId === record.modelId)
  const effort = record.effort ?? (effortApplies ? derived.effort : undefined)
  const out: AcpConversationChoice = { ...derived, ...record }
  if (modelId === undefined) delete out.modelId
  else out.modelId = modelId
  if (effort === undefined) delete out.effort
  else out.effort = effort
  return out
}

/**
 * Whether this conversation already has an ACP session row (live or released).
 *
 * Same test as `boundSession` in `session-controls.tsx`, kept here so the merge
 * above can stay pure without importing a component module back.
 */
function sessionExists(
  ui: { chatSessions?: readonly { released?: boolean }[]; chatSessionsFor?: string },
  sessionId: string,
): boolean {
  if (ui.chatSessionsFor !== sessionId) return false
  return (ui.chatSessions ?? []).length > 0
}

/** The choice half of an adapter model id (`agentId@choice`), or `undefined`. */
export function modelValueOf(adapterModelId: string | undefined): string | undefined {
  if (adapterModelId === undefined) return undefined
  const at = adapterModelId.indexOf('@')
  if (at <= 0) return undefined
  const value = adapterModelId.slice(at + 1)
  return value === '' ? undefined : value
}

/**
 * Whether `modelValue`'s levels are UNKNOWN (never observed) rather than
 * "observed without the axis".
 *
 * `reasoningForModel` answers `undefined` in both cases; only the per-model map
 * can tell them apart, and the composer must not offer a fetch for a model it
 * already knows publishes no levels. `false` also covers "no catalog / no model
 * to name" and the catalog's OWN current model, whose agent-level slot is its
 * answer — an absent slot there means "no axis", not "unknown".
 */
export function thoughtLevelsUnknown(
  catalog: AgentCatalogResult | undefined,
  modelValue: string | undefined,
): boolean {
  if (catalog === undefined || modelValue === undefined || reasoningForModel(catalog, modelValue) !== undefined) return false
  if (Object.prototype.hasOwnProperty.call(catalog.reasoningByModel ?? {}, modelValue)) return false
  return catalog.currentModel?.value !== modelValue
}
