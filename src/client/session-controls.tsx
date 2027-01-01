/**
 * The ACP base in the conversation composer's model seat
 * (`conversation.input.model`) and its picker (`conversation.input.overlay`).
 *
 * WHAT IT IS: the base of an ACP conversation. The first level is WHICH agent
 * serves it; hanging off that are the things the agent itself owns — its own
 * permission preset, its own model, its own thought level, and any further
 * config options it publishes (the "advanced" base). All of them come from the
 * agent (`agent/catalog`, the agent's own mode list), never from DSH's model
 * catalog: an ACP agent is not a DSH provider, and DSH's catalog has no
 * per-session seam to filter it with anyway. See
 * docs/acp-convergence.md §2.1.
 *
 * WHERE IT SITS: the composer's model seat — the trailing group of the bar,
 * immediately before the submit button. That is where the host's own base
 * (the model selector) sits, and it is the cell an ACP conversation must not
 * leave to that selector: it lists DSH's providers, none of which this
 * conversation can use, and clicking one writes the process-wide default
 * model. One cell, one occupant. The base is installed there by the ACP-mode
 * gate in `index.tsx` (see `createModelSeatClaim`), which holds it only while
 * the staged conversation runs the ACP preset — so an ordinary chat gets the
 * native selector back and sees no ACP chrome at all.
 *
 * WHAT IT ADDS over a bare model selector: the axes are separate. A native
 * selector would flatten them into one list of "Agent · Model" rows; here
 * "which agent", "which of ITS models", "how hard it thinks" and every extra
 * option the agent publishes are chips of their own. Before the first turn the
 * agent base is the fixed right-hand anchor; the advanced entry sits left of
 * the model, and model / thought sit between them. Once the lock retires the
 * base, model / thought inherit the right edge (user decision, 2026-10-21).
 *
 * ONE CONVERSATION, ONE AGENT (user decision, 2026-10-20): once this
 * conversation's first turn STARTS — its ACP session materializes, before the
 * prompt is sent — the agent base steps aside and the conversation is LOCKED to
 * that agent. The current agent then lives on a small tag that rides the
 * composer card's top edge (`AcpComposerAgentTag`, installed in
 * `conversation.input.overlay`). The identity is read-only; an agy tag also
 * opens the account-usage card. Before that first turn the base stays, so a
 * pick can still be changed before it is committed to a message. See
 * `agentBaseHidden`.
 *
 * The lock is provisional until that first turn delivers something: a turn
 * that ends without any visible block (an error before the first chunk, a
 * silent provider failure, a cancel) is rolled back by the host, the base
 * returns, and the picker works again. The composer learns both transitions
 * from `chat/agent-locked` / `chat/agent-unlocked`, not from a list read.
 *
 * The hand-off is a shatter-and-condense animation (`agent-lock-anim.ts`): the
 * base breaks into debris, then the tag forms from it. The two live in
 * different slots, so they share that module's phase clock rather than trying
 * to animate across slot boundaries.
 *
 * It is deliberately quiet: outside ACP mode the gate never mounts it, and
 * before the host has answered the agent roster it renders nothing. Once the
 * roster is KNOWN to be empty the base stays and its picker carries the
 * "open NTR settings" action — an NTR conversation with nothing configured
 * still has a way forward instead of an empty cell. The ACP view tab remains
 * the entry point for conversations no agent has served.
 */

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
// Type-only: pulls the ui-conversation SlotMap merge into this program.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  AcpChip, AcpShatterParts, buildAcpModelId, closeAcpMenu, ensureAcpStyle,
  openAcpMenu, splitAcpModelId, useAcpMenu, useUi,
} from './acp-ui.tsx'
import type { AcpRootCell } from './acp-menu.tsx'
import { NativeSelectTrigger } from './native-select.tsx'
import { playAgentLockAnim, useAgentLockPhase, usePendingSendLock } from './agent-lock-anim.ts'
import { useTagAffordance } from './agent-tag-affordance.ts'
import type {
  AcpChatInjected, AcpMenuKind, AcpMenuItem, AcpMenuSection, AcpSessionHook,
} from './acp-ui.tsx'
import type { AcpConversationChoice, AcpTagHalo, AgentCatalogResult, AgentView, ChatSessionView, DetectedAgentInfo } from '../protocol.ts'
import { parseCatalogOptions, usableConfigOptions } from '../impl/catalog.ts'
import { displayedChoice, effectiveDefault, reasoningForModel, thoughtLevelsUnknown } from './route-reasoning.ts'
import { configChoiceText, configOptionLabel, formatModelChoiceLabel, programKeyForAgent } from './agent-label-text.ts'
import { FETCH_THOUGHT_ITEM, thoughtChip, thoughtSection } from './thought-card.ts'
import { AgyUsageCard } from './agy-usage-card.tsx'
import { AgentIcon } from './agent-icon.tsx'
import { NTR_GLYPH_PATHS } from './settings-nav-icon.ts'
import { agentTagChip, agentTagIcon, agentTagUsageAgent, agentTagUsageAvailable, agentTagVisible } from './agent-tag-chip.ts'
export { agentTagChip, agentTagIcon, agentTagUsageAgent, agentTagUsageAvailable, agentTagVisible } from './agent-tag-chip.ts'

/**
 * Props every entry in this file receives: the injected face (built in
 * `index.tsx` where the services live) plus the session id the slot frame
 * passes to `inject`.
 */
export interface AcpClusterProps extends AcpChatInjected {
  sessionId: string
  /**
   * The framework's session snapshot hook (`SessionStandardProps.useSession`,
   * see `AcpSessionHook`). The cluster watches `running` alone: a fresh
   * conversation has no ACP binding until its first turn settles, so the binding
   * read is repeated then.
   */
  useSession: AcpSessionHook
}

const STATE_COLORS: Record<AgentView['state'], string> = {
  ready: 'var(--dsw-alias-state-success-primary, #22c55e)',
  starting: 'var(--dsw-alias-state-warn-primary, #eab308)',
  error: 'var(--dsw-alias-state-error-primary, #ef4444)',
  stopped: 'var(--dsw-alias-state-idle-primary, #9ca3af)',
}

function agentStateText(acp: AcpChatInjected['acp'], state: AgentView['state']): string {
  switch (state) {
    case 'ready': return acp.label('已连接', 'connected')
    case 'starting': return acp.label('启动中', 'starting')
    case 'error': return acp.label('错误', 'error')
    default: return acp.label('未启动', 'not running')
  }
}

/** Everything the chips need to describe the current agent binding. */
interface RouteInfo {
  /** The agent serving this conversation. */
  agentId?: string
  agentTitle?: string
  modelId?: string
  modelLabel?: string
  efforts: readonly { id: string; name: string; description?: string }[]
  /** The model whose levels were never observed; absent = known, or no model to name. */
  thoughtUnknown?: string
  /** `current.reasoningEffort` folded over the model's default (native seat semantics). */
  effectiveEffort?: string
  effortLabel?: string
}

/** The live (non-released) ACP session bound to this chat, if any. */
export function boundSession(ui: { chatSessions: ChatSessionView[]; chatSessionsFor?: string }, sessionId: string): ChatSessionView | undefined {
  if (ui.chatSessionsFor !== sessionId) return undefined
  return ui.chatSessions.find(session => !session.released) ?? ui.chatSessions[0]
}

/**
 * The agent serving this conversation: the plugin's own binding first (who
 * serves the NEXT message — the host reports it per chat session), then the
 * agent an ACP session for this conversation is already served by, then the
 * plugin's default — which is what lets a chip offer "use ACP: <agent>" for a
 * conversation that has never been routed, instead of going blank. The binding
 * outranks the live session because a switch applies from the next message:
 * until that turn materializes a session for the new agent, the live list still
 * names the previous one, and the chip must not read as "the click did nothing".
 *
 * `undefined` IS an answer, not a gap: with no binding, no live session and no
 * plugin default the guard's route rewrite has nothing to rewrite with and the
 * turn runs on the deployment default provider (see `boundModelFor` in
 * presets/acp/acp-guard.mjs). This function used to end in `agents[0]?.id`,
 * which put the first configured agent on the chip in exactly that state — a
 * name no message would ever reach (audit finding F5). The honest chip there is
 * the "选择 Agent" entry point, not a borrowed name.
 */
export function routeAgentId(
  boundAgentId: string | undefined,
  bound: ChatSessionView | undefined,
  agents: readonly AgentView[],
  defaultAgent: string | undefined,
): string | undefined {
  if (boundAgentId !== undefined && agents.some(agent => agent.id === boundAgentId)) return boundAgentId
  if (bound?.agentId !== undefined) return bound.agentId
  if (defaultAgent !== undefined && agents.some(agent => agent.id === defaultAgent)) return defaultAgent
  return undefined
}

/**
 * Whether the agent base has anything honest to show.
 *
 * An empty roster has two meanings, and they must not be conflated: before the
 * host answers `agents/list` it means "not read yet" (rendering a setup entry
 * there would accuse a correctly configured deployment on every page load),
 * while after the answer it means "nothing is configured" — exactly the state
 * that must keep the base and offer the way into NTR settings.
 */
export function agentBaseHasData(
  bound: ChatSessionView | undefined,
  agents: readonly AgentView[],
  rosterLoaded: boolean,
): boolean {
  return bound !== undefined || agents.length > 0 || rosterLoaded
}

/**
 * The agent this conversation is LOCKED to, if its first ACP turn has run.
 *
 * The host's `lockedAgentId` is the durable answer: it is written when the
 * first ACP session materializes and it survives restarts, so it is the only
 * source that can still answer after the session is gone. The live/released
 * session is the fallback for a host half from before the lock existed — the
 * moment a session exists, the conversation already has context with it.
 *
 * There is deliberately no roster check: a deleted agent still owns the
 * conversation's context, and pretending the conversation is unbound would
 * bring back a picker the turn path has to refuse. The tag names the id even
 * when no title is left.
 */
export function lockedAgentOf(
  hostLockedAgentId: string | undefined,
  bound: ChatSessionView | undefined,
  pendingAgentId?: string,
): string | undefined {
  return hostLockedAgentId ?? bound?.agentId ?? pendingAgentId
}

/**
 * Whether the composer's agent base has done its job and should step aside.
 *
 * The timing is the product decision (2026-10-20): at the START of this
 * conversation's first turn. A conversation that merely recorded a pick is
 * still being set up; the user may change their mind before sending, and
 * hiding the base there would strand the pick. Once locked, the base only
 * comes back if the host ROLLS THE LOCK BACK — a first turn that delivered
 * nothing, so there is no context to protect. It also stays retired when the
 * locked agent has been deleted from the roster: the conversation's context
 * still belongs to it.
 */
export function agentBaseHidden(lockedTo: string | undefined): boolean {
  return lockedTo !== undefined
}

/**
 * Whether the tagged agent is LIVE: an ACP session serves this conversation
 * right now and it is not released (the process is up, or at least the host
 * has not marked the session suspended). This drives the tag's breathing
 * halo — released must turn it off, and the named agent must be the one the
 * live session actually serves. No session view at all reads as not alive:
 * before the first answer the state says nothing about the process.
 */
export function agentTagAlive(
  bound: ChatSessionView | undefined,
  lockedTo: string | undefined,
): boolean {
  return bound !== undefined && !bound.released && bound.agentId === lockedTo
}

/** One breath cycle per halo speed, in seconds. Settings card offers these three. */
export const TAG_HALO_PERIODS: Record<AcpTagHalo['speed'], string> = {
  slow: '5.2s',
  normal: '3.2s',
  fast: '1.2s',
}

/**
 * The tag's halo presentation for one setting: the extra classes for the tag
 * span (`alive` — the session is live; steady mode replaces the pulse with a
 * constant glow) and the CSS variable the stylesheet reads for the period.
 * The variable is set for breath mode only: in steady mode nothing animates,
 * so a stale variable could never leak into the reduced-motion fallback.
 */
export function agentTagHaloPresentation(
  halo: AcpTagHalo,
  alive: boolean,
): { classes: string; style: CSSProperties } {
  if (!alive) return { classes: '', style: {} }
  if (halo.mode === 'steady') return { classes: ' is-alive is-steady', style: {} }
  return { classes: ' is-alive', style: { '--ntr-halo-period': TAG_HALO_PERIODS[halo.speed] } as CSSProperties }
}

/**
 * Describe this conversation's ACP agent from the binding (the host's record of
 * which agent actually serves it) + the agent roster + the agent's own model
 * surface (`agent/catalog`).
 *
 * An `undefined` agentId means nothing serves this conversation's next message
 * (see `routeAgentId`); every axis then degrades to nothing rather than naming
 * an agent the request path will never use.
 *
 * The model axis reads the ACP catalog, NOT any DSH model directory: an ACP
 * agent's models are the agent's own (see the module header), so there is
 * nothing to look up in DSH's catalog — and reading `current` off a directory
 * was the retired route axis.
 */
export function describeRoute(
  agents: readonly AgentView[],
  bound: ChatSessionView | undefined,
  defaultAgent: string | undefined,
  catalog?: AgentCatalogResult,
  boundAgentId?: string,
  choice?: AcpConversationChoice,
): RouteInfo {
  const agentId = routeAgentId(boundAgentId, bound, agents, defaultAgent)
  if (agentId === undefined) return { efforts: [] }
  const def = agents.find(agent => agent.id === agentId)
  const agentTitle = def?.title ?? bound?.agentTitle ?? catalog?.title ?? agentId
  // The conversation's persisted pick covers the window in which there is no
  // live ACP session yet (nothing has been sent). The live session outranks it
  // — that is what the agent is actually running right now — but without the
  // pick a conversation set up ahead of its first message could not show the
  // model and thought level it is about to use, which is the whole point of
  // choosing them early.
  //
  // A RELEASED row flips the precedence: it only describes what ran when the
  // process was parked, while the pick is what the next resume applies
  // (`applyChatChoice`) — a newer pick must outrank it, or a pre-switch on a
  // parked session looks like a dead control (the chip snaps back to the
  // parked value on every re-read). The parked row still beats nothing, so a
  // conversation that never picked keeps naming what it ran.
  const pick = choice !== undefined && choice.agentId === agentId ? choice : undefined
  const modelId = bound?.released === true
    ? (pick?.modelId ?? bound?.modelId)
    : (bound?.modelId ?? pick?.modelId)
  const effort = bound?.released === true
    ? (pick?.effort ?? bound?.reasoningEffort)
    : (bound?.reasoningEffort ?? pick?.effort)
  const parsed = splitAcpModelId(modelId ?? '')
  const reasoning = reasoningForModel(catalog, parsed.choice)
  // The model the AGENT says it is on, for a conversation nobody has picked a
  // model for yet. Without it the chip has no label and does not render at all,
  // so an agent with a perfectly good model axis looked like it had none (user
  // report, 2026-10-18). An agent publishing no `category: 'model'` select
  // genuinely has no model axis — there `currentModel` is absent and nothing is
  // faked. Display-only: `modelId` stays in the adapter-id space, so the picker
  // keeps marking rows by what this conversation actually chose.
  const agentModel = catalog?.currentModel
  if (bound === undefined && pick === undefined && agentModel === undefined) {
    return { agentId, agentTitle, efforts: [] }
  }
  const variant = catalog?.variants.find(entry => entry.id === modelId)
  // A model the conversation picked may be outside `exposedModels` (the pick
  // outlives the visibility filter). Its NAME is still known from the catalog's
  // `currentModel` when the values agree — show that instead of the raw value.
  const currentName = catalog?.currentModel !== undefined && parsed.choice === catalog.currentModel.value
    ? catalog.currentModel.name
    : undefined
  // The thought levels THIS route's model publishes. A per-model observation
  // answers for another model; the agent-level slot answers for the bare route
  // and the model the catalog names, including its `defaultEffort`. A model
  // nobody has observed yet has no levels here — before the first session the
  // old model's list must not be shown as the new model's. `modelAgrees…`
  // still gates the agent's default: only the model the catalog names may
  // present it.
  const catalogModelValue = catalog?.currentModel?.value
  // A catalog that cannot name its current model proves nothing about an
  // explicitly picked one, so that exemption only covers "no model picked".
  const modelAgreesWithCatalog = parsed.choice === undefined
    || (catalogModelValue !== undefined && parsed.choice === catalogModelValue)
  const effectiveEffort = effort ?? (modelAgreesWithCatalog ? reasoning?.defaultEffort : undefined)
  // Unknown (never observed) is not the same as "observed without the axis";
  // only the former gets the card's fetch button.
  const thoughtModel = parsed.choice ?? catalogModelValue
  const thoughtUnknown = thoughtLevelsUnknown(catalog, thoughtModel) ? thoughtModel : undefined
  // The chip names the MODEL, not the agent (user report, 2026-10-18): the agent
  // is already the chip to its right, so "CodeBuddy Code" beside "ACP · CodeBuddy
  // Code" said nothing about which model was running. A bare `agentId` route
  // means "the agent's own choice", which the catalog resolves to `currentModel`.
  const rawModelLabel = modelId === undefined
    ? agentModel?.name
    : parsed.choice === undefined
      // Bare route: name the model it resolves to. `base.name` already spells out
      // `<agent> · <model>`, so prefer the model half when we have it.
      ? agentModel?.name ?? catalog?.base.name ?? agentTitle
      : variant?.name ?? currentName ?? parsed.choice
  const program = programKeyForAgent(agents, agentId)
  const modelLabel = rawModelLabel === undefined
    ? undefined
    : formatModelChoiceLabel(program, rawModelLabel).inline
  return {
    agentId,
    agentTitle,
    ...(modelId === undefined ? {} : { modelId }),
    ...(modelLabel === undefined ? {} : { modelLabel }),
    efforts: reasoning?.efforts ?? [],
    ...(thoughtUnknown === undefined ? {} : { thoughtUnknown }),
    ...effectiveEffort === undefined ? {} : { effectiveEffort },
    ...effectiveEffort === undefined
      ? {}
      : { effortLabel: reasoning?.efforts.find(level => level.id === effectiveEffort)?.name ?? effectiveEffort },
  }
}

/** One extra config option as the advanced base presents it. */
export interface AdvancedOption {
  configId: string
  name: string
  /** `'boolean'` for an on/off toggle (`value` is `'true'` / `'false'`, no choices). */
  kind?: 'boolean'
  /** The conversation's pick, else the value the agent reports as current. */
  value?: string
  choices: readonly { id: string; name: string; description?: string }[]
}

/** One option reduced to the shape `advancedOptions` maps over (both feeds). */
interface AdvancedSource {
  configId: string
  name: string
  kind?: 'boolean'
  /** The current value the feed reports, in that feed's own spelling. */
  current?: string
  choices: readonly { id: string; name: string; description?: string }[]
}

/**
 * The agent's extra config options for one conversation, with the
 * conversation's own pick folded over the current value.
 *
 * The live session row OUTRANKS the agent-level catalog whenever it reported
 * a usable option set: `catalog.extras` merges shapes across models, so an
 * axis the current model no longer publishes (CodeBuddy's `context_window`
 * on its DeepSeek models) would otherwise render forever against a value the
 * agent rejects. With no row verdict — before the first turn, or a parked row
 * restored from disk — the catalog is the best known truth, and a pick stays
 * recordable there.
 *
 * `choice` only applies when it belongs to the catalog's agent: a stale pick
 * from a previous agent is the previous agent's vocabulary and must not label
 * the new one's menu (same rule as `describeRoute`). Options are whatever the
 * agent publishes beyond model / thought level / mode — those have their own
 * controls, and duplicating them here would present two truths for one axis.
 */
export function advancedOptions(
  catalog: AgentCatalogResult | undefined,
  choice?: AcpConversationChoice,
  row?: ChatSessionView,
 ): AdvancedOption[] {
  // Both feeds normalize to ONE source shape before the pick is folded: the
  // row truth parses through the host-side `parseCatalogOptions`, whose choices
  // are `{value}` where the protocol's are `{id}` — one spelling for every
  // menu section is what keeps `advancedSections` (and the slider) shape-free.
  // The row outranks only ITS OWN agent's catalog: during a transition a
  // foreign-agent row is the previous agent's vocabulary, and the loaded
  // catalog is the one the route (and the write) belongs to.
  const liveTruth = row !== undefined && usableConfigOptions(row.configOptions)
    && (catalog === undefined || row.agentId === catalog.agentId)
  const sources: AdvancedSource[] = liveTruth
    ? (parseCatalogOptions(row.configOptions).extras ?? []).map(option => ({
        configId: option.configId,
        name: option.name,
        ...(option.kind === 'boolean' ? { kind: 'boolean' as const } : {}),
        ...(typeof option.currentValue === 'string' ? { current: option.currentValue } : {}),
        choices: option.choices.map(entry => ({
          id: entry.value,
          name: entry.name,
          ...(entry.description === undefined ? {} : { description: entry.description }),
        })),
      }))
    : (catalog?.extras ?? []).map(option => ({
        configId: option.configId,
        name: option.name,
        ...(option.kind === 'boolean' ? { kind: 'boolean' as const } : {}),
        ...(typeof option.currentValue === 'string' ? { current: option.currentValue } : {}),
        choices: option.choices,
      }))
  if (sources.length === 0) return []
  const ownerAgentId = liveTruth ? row.agentId : catalog?.agentId
  const picked = choice !== undefined && choice.agentId === ownerAgentId ? choice.extraConfigs : undefined
  return sources.map(source => {
    let raw = picked?.[source.configId] ?? source.current
    // Against a live truth a pick only counts while that truth STILL offers
    // it: a model switch can keep an axis but narrow its stops (a smaller
    // context budget), and a value outside the row's choices must not label
    // the control — `applyChatChoice` skips exactly such a pick on resume,
    // so the menu and the slider show what the agent runs instead.
    if (liveTruth && source.kind !== 'boolean' && typeof raw === 'string' && !source.choices.some(entry => entry.id === raw)) raw = source.current
    // A toggle's catalog value is 'true' / 'false'; a conversation pick stores
    // the real boolean. Both collapse to the string form the menu speaks.
    const value = typeof raw === 'boolean' ? (raw ? 'true' : 'false') : raw
    return {
      configId: source.configId,
      name: source.name,
      ...(source.kind === 'boolean' ? { kind: 'boolean' as const } : {}),
      ...(value === undefined ? {} : { value }),
      choices: source.choices,
    }
  })
}

/**
 * The agent base chip's label and tooltip (audit findings F5 and F26).
 *
 * The label names an agent ONLY when one actually serves this conversation:
 * `route.agentId` is the binding, the live session or the plugin default, and
 * each of those is a name the request path uses (see `routeAgentId`). With none
 * of them the chip is the "选择 Agent" entry point and says so — the old
 * `agents[0]` fallback put a stranger's name on a conversation whose next
 * message would run on the deployment default provider.
 *
 * The tooltip claims only what the menu behind the chip does: switch the agent.
 * The agent's models and thought levels have chips of their own (user decision,
 * 2026-10-17), so the previous wording — "switch the agent, its model and the
 * thought level" — promised a menu that holds the roster alone. An EMPTY
 * roster is its own case: the menu cannot switch to anything, it offers the
 * way into NTR settings, so the tooltip says that instead of promising a pick.
 */
export function agentBaseChip(
  route: RouteInfo,
  routed: boolean,
  acp: AcpChatInjected['acp'],
  rosterEmpty = false,
): { label: string; title: string } {
  const label = route.agentTitle === undefined
    ? (routed ? 'NTR' : acp.label('选择 Agent', 'Choose agent'))
    : `NTR · ${route.agentTitle}`
  const title = route.agentId === undefined
    ? rosterEmpty
      ? acp.label(
        '这条会话当前没有 NTR agent；点开可前往 NTR 设置添加',
        'No NTR agent is serving this conversation — open to set one up in NTR settings',
      )
      : acp.label(
        '这条会话当前没有 NTR agent 服务；点开可选择 agent',
        'No NTR agent is serving this conversation right now — open to choose one',
      )
    : acp.label(
      '这条会话由外接 NTR agent 服务；点开可切换 agent',
      'This conversation is served by an external NTR agent — open to switch the agent',
    )
  return { label, title }
}

/** The effort VALUE the native trigger shows beside the model (not the chip label). */
export function effortValue(route: RouteInfo, acp: AcpChatInjected['acp'], program?: string): string {
  if (route.effectiveEffort !== undefined) {
    return configChoiceText(acp, program, 'thought_level', {
      id: route.effectiveEffort,
      name: route.effortLabel ?? route.effectiveEffort,
    }).name
  }
  if (route.thoughtUnknown !== undefined) return acp.label('默认', 'default')
  return route.effortLabel ?? acp.label('默认', 'default')
}

/** Inputs of the one native model selector's display state. */
export interface SelectorViewInput {
  acp: AcpChatInjected['acp']
  route: RouteInfo
  agents: readonly AgentView[]
  /** The resolved agent is still in the roster (a deleted one hides the axes). */
  agentListed: boolean
  /** The conversation's committed agent, if any. */
  lockedTo?: string
  rosterLoaded: boolean
  extras: readonly AdvancedOption[]
  /** Keep the agent base on screen through the lock hand-off's shatter half. */
  keepAgentBase?: boolean
}

/**
 * What the composer's native model selector shows: the trigger's label/caption
 * and the root pane's cells.
 *
 * Pure on purpose: the trigger, the root menu and the tests all read the same
 * decision, so "which axes exist" can never disagree between the closed control
 * and the opened menu. The rules are the pre-existing NTR display logic moved
 * into one function — the agent base retires on the lock, model/effort need a
 * listed agent, advanced needs extras, and an empty roster still keeps the
 * "choose agent" entry point. The native two-level presentation changes WHERE
 * these axes live (one cell each in the root), not WHICH of them exist.
 */
export function selectorView(input: SelectorViewInput): {
  cells: readonly AcpRootCell[]
  label: string
  caption?: string
  title: string
  showAgentBase: boolean
  showModel: boolean
  showThought: boolean
  showAdvanced: boolean
} {
  const { acp, route, agents, agentListed, lockedTo, extras } = input
  const routed = route.agentId !== undefined
  const showAgentBase = !agentBaseHidden(lockedTo) || input.keepAgentBase === true
  const showModel = agentListed && routed && route.modelLabel !== undefined
  const showThought = agentListed && routed && (route.efforts.length > 0 || route.thoughtUnknown !== undefined)
  const showAdvanced = agentListed && routed && extras.length > 0
  const program = programKeyForAgent(agents, route.agentId)
  const agentBase = agentBaseChip(route, routed, acp, agents.length === 0)
  const thought = thoughtChip(route, acp, program)
  const effort = effortValue(route, acp, program)
  const modelTitle = acp.label('agent 自己的模型目录', "the agent's own model directory")
  const advancedNames = extras.map(option => configOptionLabel(acp, program, option.configId, option.name))
  const advancedTitle = acp.label(
    `agent 的额外配置项：${advancedNames.join('、')}`,
    `extra agent config options: ${advancedNames.join(', ')}`,
  )
  const cells: AcpRootCell[] = []
  if (showModel) {
    cells.push({ kind: 'model', label: acp.label('模型', 'Model'), value: route.modelLabel ?? '', title: modelTitle })
  }
  if (showThought) {
    cells.push({ kind: 'thought', label: acp.label('推理等级', 'Effort'), value: effort, title: thought.title })
  }
  if (showAgentBase) {
    cells.push({
      kind: 'agent',
      label: acp.label('智能体', 'Agent'),
      value: route.agentTitle ?? acp.label('选择 Agent', 'Choose agent'),
      title: agentBase.title,
    })
  }
  if (showAdvanced) {
    cells.push({
      kind: 'advanced',
      label: acp.label('高级配置', 'Advanced'),
      value: advancedNames.join(acp.label('、', ', ')),
      title: advancedTitle,
    })
  }
  let label: string
  let title: string
  if (showModel) {
    label = route.modelLabel ?? ''
    title = modelTitle
  } else if (showThought) {
    label = thought.label
    title = thought.title
  } else if (showAgentBase) {
    label = agentBase.label
    title = agentBase.title
  } else {
    label = `${acp.label('高级', 'Advanced')} · ${String(extras.length)}`
    title = advancedTitle
  }
  const caption = showModel && showThought ? effort : undefined
  return {
    cells, label, title, ...caption === undefined ? {} : { caption },
    showAgentBase, showModel, showThought, showAdvanced,
  }
}

/**
 * The agent tag riding the composer card's top edge
 * (`conversation.input.overlay`).
 *
 * The composer's agent base retires when the conversation's first ACP turn
 * starts, and that turn LOCKS the conversation to its agent (user decision,
 * 2026-10-20): a different agent would have none of the context. This tag is
 * therefore a NAMEPLATE for the locked agent: a leading icon (the configured
 * `AcpAgentDef.icon`, else the recognised brand mark, else the monochrome NTR
 * logo) plus the agent's NAME as readable text — `agentTagIcon` /
 * `agentTagChip`. Non-agy tags stay static; an agy tag also opens the
 * read-only account-usage card. Switching agents still requires a new
 * conversation. If the turn delivered nothing, the host rolls the lock back
 * and this tag leaves with it.
 *
 * WHERE IT SITS: the overlay anchor is a zero-height absolute box at the top
 * edge of the composer card, so the tag's wrapper straddles that edge (see
 * `.ntr-acp-tag` in acp-ui.tsx) — half above the card, half inside it, like a
 * small nameplate hung on the box. This is deliberately NOT the session
 * header: the tag belongs to the input it describes, and the header is shared
 * with conversation chrome that is not about the agent.
 *
 * It gates itself: the overlay slot is registered for EVERY conversation, so
 * it must not leak the `NTR` tag into ordinary chats, and it may only appear
 * once the base has actually stood down (see `agentTagVisible`).
 */
export function AcpComposerAgentTag(props: AcpClusterProps) {
  ensureAcpStyle()
  const { acp, sessionId, useSession } = props
  const ui = useUi(acp)
  const running = useSession(snapshot => snapshot.running)
  const [usageAnchor, setUsageAnchor] = useState<HTMLElement>()
  // A configured icon image that failed to load: fall back to the brand mark
  // (or, for an iconless custom agent, to the monochrome NTR logo).
  const [brokenTagIcon, setBrokenTagIcon] = useState<string>()
  useEffect(() => {
    void acp.loadChatSessions(sessionId)
  }, [acp, sessionId, running])
  const bound = boundSession(ui, sessionId)
  const lockedTo = lockedAgentOf(ui.chatLockedAgent[sessionId], bound, ui.chatPendingLock?.[sessionId])
  const reveal = ui.agentLockReveal[sessionId]
  const phase = useAgentLockPhase(sessionId, reveal)
  // Both surfaces start the same clock; whichever effect runs first wins and
  // the other is a no-op (playAgentLockAnim is idempotent per reveal). The
  // lock arrives at the START of the first turn (chat/agent-locked), so the
  // hand-off plays while the turn runs — see agent-lock-anim.ts.
  useEffect(() => {
    if (reveal !== undefined) playAgentLockAnim(sessionId, reveal)
  }, [reveal, sessionId])
  // Hooks must run before the early returns below, so the roster lookup and the
  // clickable verdict (which drives the press affordance) move up here.
  const agent = ui.agents.find(agent => agent.id === lockedTo)
  const usageAvailable = agentTagUsageAvailable(agent)
  const affordance = useTagAffordance(usageAvailable)
  // Opening (or being handed) a visible agy conversation warms its quota in the
  // background: the card then paints instantly instead of spawning on the
  // click. The SNAPSHOT is agent-scoped on purpose (see `UsageService`: one
  // account, so two conversations of the same agent share one entry), but the
  // TRIGGER is per conversation — the host hands this one instance a new
  // `sessionId` when the user switches. Without `sessionId` here, two agy
  // conversations resolve to the same agent id, the effect never re-runs, and a
  // switch onto a conversation whose snapshot has gone stale (or was dropped
  // when the agent's last live session released) would leave the card cold
  // until something else read the quota. Re-running is cheap and spawns
  // nothing while the snapshot is fresh: `loadAgentUsage` returns early then.
  const warmUsage = agentTagUsageAgent(ui.acpMode[sessionId], lockedTo, usageAvailable)
  useEffect(() => { setUsageAnchor(undefined); setBrokenTagIcon(undefined) }, [sessionId, lockedTo, usageAvailable])
  useEffect(() => { if (warmUsage !== undefined) void acp.loadAgentUsage(warmUsage) }, [acp, sessionId, warmUsage])
  // The tag stays away while the base is still breaking apart: the hand-off is
  // base → debris → tag, never both on screen at once.
  if (phase === 'shatter') return null
  if (!agentTagVisible(ui.acpMode[sessionId], lockedTo) || lockedTo === undefined) return null
  const agentTitle = agent?.title ?? bound?.agentTitle ?? lockedTo
  const configuredIcon = agent?.icon?.trim() ?? ''
  const tagIcon = agentTagIcon({
    agentId: lockedTo,
    title: agentTitle,
    icon: configuredIcon !== '' && configuredIcon === brokenTagIcon ? undefined : configuredIcon,
  })
  // The halo rides the settled tag only: while the forming animation owns the
  // chip its `animation` shorthand must not be overridden mid-flight.
  const alive = phase !== 'form' && agentTagAlive(bound, lockedTo)
  const halo = agentTagHaloPresentation(ui.tagHalo, alive)
  return (
    <>
      <span className={`ntr-acp-tag${phase === 'form' ? ' is-forming' : ''}${halo.classes}${usageAvailable ? ' is-clickable' : ''}${usageAnchor !== undefined ? ' is-open' : ''}`} data-dsh-adapt="off" style={halo.style} ref={affordance.ref} onPointerEnter={affordance.onPointerEnter} onPointerDown={affordance.onPointerDown}>
        <AcpChip
          {...agentTagChip(agentTitle, acp, usageAvailable)}
          active={usageAnchor !== undefined}
          popup={usageAvailable ? 'dialog' : undefined}
          onClick={usageAvailable ? trigger => { setUsageAnchor(current => current === undefined ? trigger : undefined) } : undefined}
        >
          <span className="ntr-acp-tag-plate" aria-hidden="true">{phase === 'form' && <AcpShatterParts mode="in" />}</span>
          <span className="ntr-acp-tag-icon" aria-hidden="true">
            {tagIcon.kind === 'brand'
              ? <AgentIcon agentId={tagIcon.agentId} title={tagIcon.title} size={14} />
              : tagIcon.kind === 'ntr'
                ? (
                  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" data-ntr-logo="1" aria-hidden="true">
                    <path d={NTR_GLYPH_PATHS.shell} stroke="currentColor" strokeWidth={2.0} strokeLinecap="round" strokeLinejoin="round" />
                    <path d={NTR_GLYPH_PATHS.n} stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
                    <rect
                      x={NTR_GLYPH_PATHS.core.x}
                      y={NTR_GLYPH_PATHS.core.y}
                      width={NTR_GLYPH_PATHS.core.size}
                      height={NTR_GLYPH_PATHS.core.size}
                      rx={NTR_GLYPH_PATHS.core.rx}
                      transform={`rotate(45 ${NTR_GLYPH_PATHS.core.cx} ${NTR_GLYPH_PATHS.core.cy})`}
                      fill="currentColor"
                    />
                  </svg>
                )
                : (
                  <AgentIcon
                    agentId={lockedTo}
                    title={agentTitle}
                    icon={tagIcon.src}
                    size={14}
                    onIconError={() => { setBrokenTagIcon(tagIcon.src) }}
                  />
                )}
          </span>
        </AcpChip>
      </span>
      {usageAvailable && usageAnchor !== undefined && (
        <AgyUsageCard acp={acp} agentId={lockedTo} agentTitle={agentTitle} anchor={usageAnchor} onClose={() => { setUsageAnchor(undefined) }} />
      )}
    </>
  )
}

/**
 * The composer's native model selector: the one control in the host's
 * `conversation.input.model` seat.
 *
 * The visual contract is the host's own `ModelSelect` (see `native-select.tsx`
 * for the measured rules); the DATA and the display decisions are NTR's,
 * unchanged from the chip version: which axes exist, what they say, when the
 * agent base retires, and every pick action come from the same helpers as
 * before. `selectorView` is the single decision function behind both the
 * closed trigger and the root menu, so the two can never disagree.
 *
 * The root menu is one cell per visible axis — model, effort, agent, advanced.
 * Agent selection therefore lives INSIDE the model selector as requested, and
 * leaves the root with the agent base when the first turn locks the
 * conversation (the composer-edge tag remains the identity from then on).
 */
export function AcpSessionControls(props: AcpClusterProps) {
  ensureAcpStyle()
  const { acp, sessionId, useSession } = props
  const ui = useUi(acp)
  const running = useSession(snapshot => snapshot.running)
  const menu = useAcpMenu()
  useEffect(() => {
    void acp.loadChatSessions(sessionId)
  }, [acp, sessionId, running])
  const bound = boundSession(ui, sessionId)
  const agents = ui.agents
  // The lock is resolved BEFORE the agent route: a locked conversation belongs
  // to its agent even when no session is live, so it must never fall back to
  // the plugin default (that would put another agent's models and thought
  // levels on its bar).
  const lockedTo = lockedAgentOf(ui.chatLockedAgent[sessionId], bound, ui.chatPendingLock?.[sessionId])
  // The lock hand-off (see agent-lock-anim.ts): the tag slot in the overlay
  // starts the same clock from its own effect; either call arms it once.
  const reveal = ui.agentLockReveal[sessionId]
  const lockPhase = useAgentLockPhase(sessionId, reveal)
  useEffect(() => {
    if (reveal !== undefined) playAgentLockAnim(sessionId, reveal)
  }, [reveal, sessionId])
  const agentId = lockedTo ?? routeAgentId(ui.chatBoundAgent[sessionId], bound, agents, effectiveDefault(ui))
  // The pick BOTH this trigger and its popup display: the conversation's own
  // record, else the host's derived first-turn route. Reading it here (rather
  // than the record alone) is what keeps the trigger, the root cells and the
  // drilled panes naming one value. `agentId` is passed in rather than derived
  // again: the host seeds the remembered route for the agent that SERVES this
  // conversation, so a second, hand-copied precedence here would be one more
  // computation free to drift.
  const choice = displayedChoice(ui, sessionId, agentId)
  // The popup can be open when the first turn starts (the send button sits in
  // the composer card, which the picker treats as its own furniture, so pointer
  // dismissal does not fire). A lock retires the agent cell and makes an agent
  // switch impossible, so close the popup instead of leaving a stale root over
  // a locked conversation. Kept above every early return for hook order.
  const lockedBeforeRef = useRef(lockedTo)
  useEffect(() => {
    const previous = lockedBeforeRef.current
    lockedBeforeRef.current = lockedTo
    // Only the unlocked -> locked edge retires an open popup. A conversation
    // that mounts already locked must still be able to open its model/effort
    // axes; keying this on `menu` alone closed the popup the moment it opened.
    if (previous === undefined && lockedTo !== undefined && menu !== null && menu.sessionId === sessionId) closeAcpMenu()
  }, [lockedTo, menu?.sessionId, sessionId])
  // A deleted locked agent has no surface to show: suppress its axes instead
  // of keeping a dead agent's last-known model menu interactive.
  const agentListed = agentId !== undefined && agents.some(agent => agent.id === agentId)
  const catalog = agentListed ? ui.seatCatalogs[agentId] : undefined
  // Read the catalog ONLY for a conversation that actually points at an agent
  // (`routeAgentId`'s answer, which includes the plugin default). The read is
  // memory-only; it never spawns.
  const served = agentId !== undefined
  useEffect(() => {
    if (served && agentListed && agentId !== undefined) void acp.loadAgentCatalog(agentId)
  }, [acp, served, agentListed, agentId])
  const route = describeRoute(
    agents,
    bound,
    // A locked conversation has no default fallback: the lock is the answer.
    lockedTo === undefined ? effectiveDefault(ui) : undefined,
    catalog,
    lockedTo ?? ui.chatBoundAgent[sessionId],
    // Before the first message, a conversation with no pick shows what the HOST
    // will actually run: `default/agent-auto` already carries the catalog-checked
    // model / effort the host seeds into the first turn's pick. Without this the
    // chip would name the catalog's current model while the turn ran the
    // remembered one. An existing pick wins, and so does any record field the
    // user wrote; `choice` is `displayedChoice(ui, sessionId)`, the popup's own
    // reader — the two must never name different levels.
    choice,
  )
  usePendingSendLock({ acp, sessionId, useSession, acpMode: ui.acpMode[sessionId], lockedTo, agentId: route.agentId, hasPendingLock: ui.chatPendingLock?.[sessionId] !== undefined })
  // An empty roster is the SETUP case, not "no story": the base stays and its
  // picker carries the way into NTR settings. Only the window before the host
  // has answered `agents/list` stays blank — `agents: []` there means "not read
  // yet", and the setup entry would accuse a configured deployment.
  if (!agentBaseHasData(bound, agents, ui.agentsLoaded)) return null
  // The gate releases this seat when the conversation leaves ACP mode, and it
  // only installs the claim for a session whose verdict it has already folded
  // as TRUE. A claim held for one more evaluation must never put NTR chrome on
  // an ordinary conversation's bar. Placed AFTER every hook: an early return
  // above a hook would change the hook order between renders.
  if (ui.acpMode[sessionId] !== true) return null
  // Keep the base on screen for the shatter half even though the lock already
  // retired it; the tag waits for the same phase to leave 'shatter'.
  const shattering = lockPhase === 'shatter' && lockedTo !== undefined
  const extras = advancedOptions(catalog, choice, bound)
  const selector = selectorView({
    acp,
    route,
    agents,
    agentListed,
    ...lockedTo === undefined ? {} : { lockedTo },
    rosterLoaded: ui.agentsLoaded,
    extras,
    keepAgentBase: shattering,
  })
  // Nothing left to show: the seat stays claimed (the claim owns it), but this
  // occupant renders nothing rather than a bare wrapper.
  if (selector.cells.length === 0) return null
  const open = menu?.sessionId === sessionId
  // The agent segment is always a mark now. When the agent is the ONLY axis
  // (no catalog / effort / extras yet), the old trigger printed `NTR · <name>`
  // as its label; the mark carries that identity instead, and the tooltip on
  // the icon still names the agent.
  const agentOnly = selector.showAgentBase && route.agentId !== undefined && !selector.showModel && !selector.showThought
  return (
    <NativeSelectTrigger
      kind="model"
      selector="model"
      label={agentOnly ? '' : selector.label}
      {...selector.caption === undefined ? {} : { caption: selector.caption }}
      {...selector.showAgentBase
        ? { prefixIcon: <AgentIcon agentId={route.agentId} title={route.agentTitle} icon={agents.find(agent => agent.id === route.agentId)?.icon} /> }
        : {}}
      title={selector.title}
      {...shattering ? { className: 'ntr-acp-shatter', decoration: <AcpShatterParts mode="out" /> } : {}}
      open={open}
      onClick={(trigger) => {
        // The base is leaving: its pixels must not open a menu that is about to
        // name a different state.
        if (!shattering) openAcpMenu(sessionId, 'root', trigger)
      }}
    />
  )
}

/** Inputs one picker model is built from (kept explicit so the shape stays reviewable). */
export interface MenuContext {
  acp: AcpChatInjected['acp']
  agents: readonly AgentView[]
  /**
   * Configured agents whose launch program the last detection pass did not
   * find (`missingProgramAgents`). Their picker rows stay visible but inert.
   */
  missingPrograms?: ReadonlySet<string>
  route: RouteInfo
  /** The bound agent's own model surface (`agent/catalog`), if it has loaded. */
  catalog?: AgentCatalogResult
  /** The conversation's persisted pick (the advanced menu overlays its extras). */
  choice?: AcpConversationChoice
  /**
   * The conversation's own chat-session row. Its `configOptions` outrank the
   * agent-level catalog union for the advanced base (see `advancedOptions`).
   */
  session?: ChatSessionView
  /** A `agent/probe-models` request for this agent is in flight. */
  probing?: boolean
  error?: string
}

/**
 * The model picker's explicit refresh row. It is an ACTION, not a model: the
 * pick handler intercepts it and probes the agent instead of recording a pick.
 * The id cannot collide with a real row — agent ids match
 * `[a-z0-9][a-z0-9._-]{0,63}` (no underscores) and variant ids always carry
 * `agentId@value`.
 */
export const REFRESH_CATALOG_ITEM = '__refresh-catalog__'

/**
 * The empty roster's setup action. Like the model picker's refresh row it is an
 * ACTION inside the picker, not an agent: agent ids match
 * `[a-z0-9][a-z0-9._-]{0,63}` (no leading underscore), so no real id can
 * collide with it.
 */
export const OPEN_SETTINGS_ITEM = '__open-settings__'

/**
 * Configured agents whose launch program the last host detection pass did not
 * find. Only a real detection entry for a configured agent carries
 * `currentConfig`; the client's preset fallback has none, so an unanswered
 * detection must never grey the whole roster.
 */
export function missingProgramAgents(
  agents: readonly AgentView[],
  detectedAgents: readonly DetectedAgentInfo[],
): ReadonlySet<string> {
  const listed = new Set(agents.map(agent => agent.id))
  const missing = new Set<string>()
  for (const info of detectedAgents) {
    if (info.detected || info.currentConfig === undefined || !listed.has(info.id)) continue
    missing.add(info.id)
  }
  return missing
}

/** The agent roster rows: one row per configured ACP agent, current one marked. */
function agentSection(context: MenuContext): AcpMenuSection {
  const { acp, route } = context
  const missingExplanation = acp.label(
    '未找到启动程序（可能已卸载，或不在 PATH 中）。打开「NTR 设置」查看、重新检测或安装。',
    'Its launch program was not found (uninstalled, or not on PATH). Open NTR settings to check, re-detect, or install it.',
  )
  const items: AcpMenuItem[] = context.agents.map(agent => {
    const missing = context.missingPrograms?.has(agent.id) === true
    return {
      id: agent.id,
      label: agent.title ?? agent.id,
      icon: <AgentIcon agentId={agent.id} title={agent.title} icon={agent.icon} size={16} />,
      detail: missing ? acp.label('未找到程序', 'Program not found') : agentStateText(acp, agent.state),
      dot: missing ? STATE_COLORS.stopped : STATE_COLORS[agent.state],
      active: route.agentId === agent.id,
      // A missing program cannot start a session: keep the row visible but
      // inert, and put the cause + the way to settings on hover.
      ...(missing ? { disabled: true, title: missingExplanation } : {}),
    }
  })
  if (items.length === 0) {
    // The base stays on an empty roster (see `agentBaseHasData`), so this menu
    // is the setup surface: a status row that says what is missing.
    items.push({
      id: 'none',
      label: acp.label('还没有配置 NTR agent', 'No NTR agent configured yet'),
      detail: acp.label('添加并启用一个 agent 后即可开始对话', 'Add and enable an agent to start'),
      disabled: true,
    })
  }
  // Pinned so it rides the action bar, not the selectable rows: Enter must
  // never open settings by accident. Always available — this picker is where
  // a missing or new agent is noticed.
  items.push({
    id: OPEN_SETTINGS_ITEM,
    label: acp.label('打开 NTR 设置', 'Open NTR settings'),
    detail: acp.label('添加或启用 agent', 'Add or enable an agent'),
    pinned: true,
  })
  return {
    id: 'agent',
    items,
  }
}

/**
 * The selected agent's OWN models — `undefined` when no agent is known yet.
 *
 * The rows come from `agent/catalog`, not from any DSH model directory: ACP
 * models are not advertised in DSH's catalog at all, and the exposure filter
 * (`exposedModels`) is applied host-side, so what arrives here is exactly what
 * this agent offers in this conversation.
 *
 * ONE ROW PER MODEL, and the checked row names its model (user report,
 * 2026-10-18). The bare `agentId` route ("let the agent choose") is NOT a model,
 * so it is folded onto the row of the model it currently resolves to: the
 * previous shape listed `<agent> · 默认` AND `<agent> · Hy3` as two entries for
 * one model, and the checked one was the row that did not say "Hy3".
 */
function modelSection(context: MenuContext): AcpMenuSection | undefined {
  const { acp, route, catalog } = context
  if (route.agentId === undefined) return undefined
  // An explicit gesture, not a render side effect: opening the picker stays
  // cache-first (reading must never spawn), and the user asks for a fresh
  // directory by picking this row. The host's `agent/probe-models` may start
  // or reuse that agent's process.
  const refresh: AcpMenuItem = {
    id: REFRESH_CATALOG_ITEM, pinned: true,
    label: context.probing === true
      ? acp.label('正在检测…', 'Detecting…')
      : acp.label('刷新目录', 'Refresh list'),
    detail: acp.label('向 agent 重新读取模型列表', 're-read the model list from the agent'),
    disabled: context.probing === true,
  }
  if (catalog === undefined) {
    // No catalog yet (a fresh conversation, or a host still probing): the
    // current model is the only row we can honestly show — plus the refresh
    // action, which is how a first catalog gets fetched on demand.
    const items: AcpMenuItem[] = route.modelId === undefined
      ? []
      : [{ id: route.modelId, label: route.modelLabel ?? route.modelId, active: true }]
    items.push(refresh)
    return {
      id: 'model',
      title: acp.label(`${route.agentTitle ?? 'agent'} 的模型`, `Models of ${route.agentTitle ?? 'the agent'}`),
      items,
    }
  }
  // Which model is IN FORCE, as a model VALUE (not a route). `route.modelId` is
  // an adapter id: the bare `agentId` means "the agent's own choice", which the
  // catalog resolves to `currentModel.value`. A variant is a specific value.
  const parsed = splitAcpModelId(route.modelId ?? '')
  const pickedChoice = parsed.choice
  const current = catalog.currentModel
  const inForce = pickedChoice ?? current?.value
  // What the agent offers, as model VALUES. `exposedModels` is a filter over what
  // is OFFERED, not over what works, so a model in force outside this set still
  // gets a row — otherwise the picker would imply the conversation runs another.
  const program = programKeyForAgent(context.agents, route.agentId)
  const offered = new Map<string, AcpMenuItem>()
  for (const variant of catalog.variants) {
    const value = splitAcpModelId(variant.id).choice
    if (value === undefined) continue
    const display = formatModelChoiceLabel(program, variant.name)
    offered.set(value, {
      id: variant.id,
      label: display.label,
      ...(display.trailing === undefined ? {} : { trailing: display.trailing }),
      ...(variant.description === undefined ? {} : { detail: variant.description }),
      active: value === inForce,
    })
  }
  // THE BUG IN THE SCREENSHOT (user report, 2026-10-18): the agent is on `hy3`,
  // `hy3` is also exposed, and the list showed `<agent> · 默认 ✓` above
  // `<agent> · Hy3` — two rows for one model, the checkmark on the one that named
  // no model. So: ONE row per model, and the model in force is marked wherever it
  // appears.
  const rows: AcpMenuItem[] = []
  if (inForce !== undefined && !offered.has(inForce)) {
    // Either the agent is on a model its own exposure filter hides, or the
    // conversation picked one that has dropped out of the catalog. Named either
    // way — `route.modelLabel` already resolves the stale-variant case — so the
    // row's detail must name BOTH causes: blaming only the Settings → NTR
    // checkbox sent people looking for a box they had already ticked (audit
    // finding F25). A dropped model is NOT silently replaced: the host refuses
    // the send (`model_unavailable`), so the detail must not promise a fallback.
    const baseDisplay = formatModelChoiceLabel(
      program,
      inForce === current?.value ? current?.name ?? inForce : route.modelLabel ?? inForce,
    )
    rows.push({
      id: buildAcpModelId(route.agentId, inForce),
      label: `${baseDisplay.label} · ${acp.label('当前', 'current')}`,
      ...(baseDisplay.trailing === undefined ? {} : { trailing: baseDisplay.trailing }),
      detail: acp.label(
        '不在此列表列出的模型里：可能在「设置 → NTR」里取消了勾选，也可能已从 agent 的目录掉出；若 agent 已不再提供，发送会被拒绝，请改选或用「刷新目录」重新读取。',
        "Not among the models listed here: it may be unchecked in Settings → NTR, or it may have dropped out of the agent's catalog. If the agent no longer offers it, sending is refused — pick another model or use Refresh list to re-read the directory.",
      ),
      active: true,
    })
  }
  if (current === undefined) {
    // The bare `agentId` route could not be resolved to a model — the agent has
    // never been probed (or publishes no model selector). The bare row is then
    // the only honest description of what this conversation runs, and leaving the
    // picker empty would read as broken rather than as unknown.
    //
    // When the route DOES resolve to a model this row is deliberately absent: it
    // would be a second row for that same model, which is precisely the defect
    // being fixed.
    rows.push({
      id: catalog.base.id,
      label: `${catalog.base.name} · ${acp.label('默认', 'default')}`,
      ...(catalog.base.description === undefined ? {} : { detail: catalog.base.description }),
      active: inForce === undefined,
    })
  }
  rows.push(...offered.values())
  rows.push(refresh)
  return {
    id: 'model',
    title: acp.label(`${route.agentTitle ?? 'agent'} 的模型`, `Models of ${route.agentTitle ?? 'the agent'}`),
    note: catalog.variants.length === 0
      ? acp.label(
        'agent 自己上报的模型目录；当前没有额外可见的模型，可在「设置 → NTR」里调整可见范围。',
        "The agent's own model directory; no additional models are visible — adjust the range in Settings → NTR.",
      )
      : undefined,
    items: rows,
  }
}

/** The advanced base's sections: one per extra config option (ids carry `config:`). */
function advancedSections(context: MenuContext): AcpMenuSection[] {
  const program = programKeyForAgent(context.agents, context.route.agentId)
  return advancedOptions(context.catalog, context.choice, context.session).map(option => {
    const optionName = configOptionLabel(context.acp, program, option.configId, option.name)
    if (option.kind === 'boolean') {
      // A toggle is ONE checkbox row, not an On/Off pair: the row's check is
      // the current value and the pick sends the OPPOSITE, which `onPick`
      // forwards verbatim (the host normalizes 'true' / 'false' to a boolean).
      const checked = option.value === 'true'
      return {
        id: `config:${option.configId}`,
        items: [{ id: checked ? 'false' : 'true', label: optionName, active: checked, checkbox: true }],
      }
    }
    return {
      id: `config:${option.configId}`,
      title: optionName,
      items: option.choices.map(choice => {
        const text = configChoiceText(context.acp, program, option.configId, choice)
        return {
          id: choice.id,
          label: text.name,
          ...(text.description === undefined ? {} : { detail: text.description }),
          active: choice.id === option.value,
        }
      }),
    }
  })
}

/**
 * REMOVED on purpose (2026-10-17): the agent's own `session/set_mode` list used
 * to ride inside the agent base's menu. It has its own control
 * (`AcpComposerMode`, the native permission-seat control), so
 * duplicating it in the base made two entries for one setting and put four
 * unrelated axes behind a control whose only job is "who serves this
 * conversation". Do not reintroduce it here — the editor belongs to
 * composer-mode.tsx.
 */

/** Build the picker model for one kind. */
export function menuFor(kind: AcpMenuKind, context: MenuContext): {
  title: string
  note?: string
  sections: AcpMenuSection[]
  error?: string
  loading?: boolean
} {
  const { acp, route } = context
  const errorField = context.error === undefined ? {} : { error: context.error }

  if (kind === 'agent') {
    // The agent base is ONLY the entry point for starting/replacing the agent
    // (user decision, 2026-10-17). Everything else the agent publishes — its
    // models, its thought levels, its own modes — has a seat of its own and is
    // reached from there, so stacking them in here turned one gesture ("who
    // serves this conversation") into a four-section dump and made the agent
    // list harder to scan. One control, one job.
    //
    // ONE heading, no note (user decision, 2026-10-18): the menu header says it
    // and the section adds no second title. The previous caption spelled out
    // where the other axes live and how switching applies — true, but it read
    // as a manual for a list that is self-explanatory, and it pushed the rows
    // down for no information the user needed at the moment of picking.
    return {
      title: acp.label('选择你的 Agent', 'Choose your agent'),
      sections: [{ ...agentSection(context), title: undefined, note: undefined }], ...errorField,
    }
  }

  if (kind === 'model') {
    const section = modelSection(context)
    if (section === undefined) return { title: acp.label('模型', 'Models'), sections: [] }
    // The single-axis picker keeps the shape it had before: one title + note on
    // the menu header, rows under a header-less section.
    return { title: section.title ?? acp.label('模型', 'Models'), note: section.note, sections: [{ ...section, title: undefined, note: undefined }], ...errorField }
  }

  if (kind === 'thought') {
    const program = programKeyForAgent(context.agents, route.agentId)
    const section = thoughtSection(route, acp, { probing: context.probing, error: context.error }, program)
    return { title: section.title ?? acp.label('思考等级', 'Thought level'), note: section.note, sections: [{ ...section, title: undefined, note: undefined }], ...errorField }
  }

  if (kind === 'advanced') {
    return {
      title: acp.label('高级选项', 'Advanced options'),
      note: acp.label(
        'agent 自己发布的额外配置项；选中只作用于这条会话，下一条消息生效。',
        'Extra config options published by the agent; a pick belongs to this conversation and applies from the next message.',
      ),
      sections: advancedSections(context), ...errorField,
    }
  }

  return { title: acp.label('NTR', 'NTR'), sections: [], ...errorField }
}
