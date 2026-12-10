/**
 * What an NTR conversation runs on when the user never chose a default agent.
 * The explicit default (`agents.json` · `defaultAgentId`, the panel's ★ gesture)
 * answers only half the question. Once it exists, a new conversation starts on
 * that agent. Without one — the fresh install, or after the user clicks the
 * 「默认」badge to clear it — the composer used to show「选择 Agent」and the first
 * turn ran on the deployment's own default provider, i.e. NOT an ACP agent at
 * all. Two entry-level gestures were the only way out, and the user had no way
 * to learn that from the screen.
 *
 * This service answers the empty case in the order the user asked for:
 *
 * 1. the agent that served the most recent ACP conversation, together with the
 *    model and thought level it last ran — "carry on where I left off";
 * 2. otherwise the first agent in roster order — a fresh install has to land
 *    somewhere, and roster order is the order the user sees in the panel.
 *
 * Deliberately NOT part of `SettingsService`: the explicit default and the
 * derived default are different facts with different lifetimes (one is a stored
 * decision, the other is recomputed from history), and conflating them is how a
 * "cleared" default would come back as if the user had chosen auto-agent #3.
 *
 * The record is BEST EFFORT and never a source of truth about the roster: an id
 * that is no longer configured is skipped, never resurrected. Nothing here
 * writes a pick — routing reads it exactly like `defaultAgent`, so clearing the
 * badge stays a one-field change.
 */

import type { AcpAutoDefaultAnswer } from '../protocol.ts'
import type { DisplayedChatDefaults } from './types.ts'

/** The most recent ACP conversation's route, as remembered across restarts. */
export interface LastUsedAgent {
  agentId: string
  /**
   * The adapter model id (`agentId` or `agentId@choice`) the conversation last
   * ran on. Absent when the conversation never pinned a model.
   */
  modelId?: string
  /** The thought level it last ran at, when one was pinned. */
  effort?: string
}

/** What the composer and the route rewrite need to answer "no explicit default". */
export type AutoDefaultAnswer = AcpAutoDefaultAnswer

/** What this service needs from the manager, injected. */
export interface AutoDefaultHost {
  /**
   * The configured agent ids in roster order — the same order the settings page
   * lists. A thunk, not a snapshot: the roster changes at runtime (add / delete
   * agent) and a cached list would propose a deleted agent until restart.
   */
  roster(): readonly string[]
  /** The agent's last-known catalog, for the "still offered?" checks. */
  catalogFor(agentId: string): AutoCatalog | undefined
  /** The catalog-derived composer defaults, before the overlay. */
  displayedDefaults(agentId: string): DisplayedChatDefaults | undefined
  /**
   * The levels one model publishes, from the host's per-model observation.
   * `undefined` = never observed, `null` = observed WITHOUT a level slot.
   */
  modelReasoning(agentId: string, modelValue: string | undefined):
    { efforts: readonly { id: string }[] } | null | undefined
  /** Write the last-used record back to `agents.json`. */
  persistAgents(): void
  /** The route a never-bound conversation starts on (explicit ?? derived). */
  resolvedDefaultAgent(): string | undefined
}

/** The slice of an agent's catalog this service reads (choice value lists). */
export interface AutoCatalog {
  model?: { choices: readonly { value: string }[] }
  thought?: { choices: readonly { value: string }[] }
}

/**
 * A catalog's choice values, or `undefined` when the agent publishes no list for
 * that slot — in which case nothing can be vetoed and the remembered value
 * stands (the send-time gate still covers it).
 */
export function catalogOffers(
  catalog: AutoCatalog | undefined,
  slot: 'model' | 'thought',
  value: string,
): boolean {
  const choices = catalog?.[slot]?.choices
  return choices === undefined || choices.length === 0 || choices.some(entry => entry.value === value)
}

export class AutoDefaultService {
  private lastUsed: LastUsedAgent | undefined

  /**
   * `onRecorded` republishes the never-bound route to the guard after a write:
   * the record can BECOME that answer the moment it lands (the first turn of a
   * deployment with no explicit default), and the manager owns that one write.
   */
  constructor(
    private readonly host: AutoDefaultHost,
    private readonly onRecorded?: () => void,
  ) {}

  /**
   * Remember the route a conversation just ran on, then republish the derived
   * default when this record IS that answer.
   *
   * Called with the SETTLED route (the session's `modelId` / `reasoningEffort`
   * after catalog seeding and config alignment), never at session creation —
   * both fields are unset there. `onRecorded` is the manager's single
   * `defaultModel` writer: the record can become the never-bound route the
   * moment it is written (the first turn of a deployment with no explicit
   * default), and the guard must learn that in the same step.
   */
  noteUsed(agentId: string, modelId: string | undefined, effort: string | undefined): void {
    if (!this.host.roster().includes(agentId)) return
    const previous = this.lastUsed
    const sameAgent = previous?.agentId === agentId
    // A thought level belongs to the MODEL it was recorded against, so it is only
    // inherited when THIS turn names no model at all. As soon as a turn names a
    // model, that model's own level is the only truth: carrying the previous one
    // over would pair `pi@opus` with the level recorded on `pi@sonnet` (a value
    // opus may not offer), and a turn that deliberately cleared the level would
    // silently re-pin the old one.
    const inheritsModel = modelId === undefined || modelId === ''
    const next: LastUsedAgent = {
      agentId,
      ...(inheritsModel && sameAgent && previous?.modelId !== undefined ? { modelId: previous.modelId } : modelId !== undefined && modelId !== '' ? { modelId } : {}),
      ...(effort !== undefined && effort !== ''
        ? { effort }
        : inheritsModel && sameAgent && previous?.effort !== undefined ? { effort: previous.effort } : {}),
    }
    const unchanged = previous !== undefined && previous.agentId === next.agentId
      && previous.modelId === next.modelId && previous.effort === next.effort
    // Nothing changed: skip the disk write. Turns are the hottest path here and
    // `persistAgents` rewrites the whole registry file.
    if (!unchanged) {
      this.lastUsed = next
      this.host.persistAgents()
    }
    // Republished even when the record did not change: the roster may have moved
    // the answer since the last publish.
    this.onRecorded?.()
  }

  /** The remembered route, filtered against the live roster. */
  lastUsedAgent(): LastUsedAgent | undefined {
    const record = this.lastUsed
    if (record === undefined) return undefined
    // A deleted agent is not an answer. Keeping the record itself (rather than
    // clearing it) means re-adding the agent restores the memory.
    if (!this.host.roster().includes(record.agentId)) return undefined
    return record
  }

  /**
   * Resolve the fallback route for a conversation with no explicit default.
   *
   * `explicit` is checked by the caller, not here: this service only knows the
   * derived answers, and a stored default must keep outranking them.
   *
   * The `modelId` / `effort` it reports are what {@link autoDisplayedDefaults}
   * produces — the SAME seeded values the first turn runs, already validated
   * against the live catalog — never the raw `lastUsedAgent` fields. The record
   * keeps a model or a level the agent has since DROPPED until a later turn
   * rewrites it, so reporting it raw would hand every reader a value this very
   * service would veto: a chip built from it would name a level the turn can
   * never run. Reporting the displayed answer is also what makes the browser
   * half a pure reader — it must not re-derive a route of its own, because two
   * computations of one truth drift (see `AGENTS/ui.md §3`).
   */
  autoDefault(): AutoDefaultAnswer {
    const remembered = this.lastUsedAgent()
    if (remembered === undefined) {
      // Nothing was ever recorded, so there is no history to carry over: the
      // first configured agent starts on its own catalog defaults, and the
      // browser reads those from the catalog itself.
      const first = this.firstAvailable()
      return first === undefined ? { source: 'none' } : { agentId: first, source: 'first-available' }
    }
    const displayed = this.autoDisplayedDefaults(remembered.agentId)
    return {
      agentId: remembered.agentId,
      source: 'last-used',
      ...(displayed?.modelId === undefined ? {} : { modelId: displayed.modelId }),
      ...(displayed?.effort === undefined ? {} : { effort: displayed.effort }),
    }
  }

  /**
   * The agent the derived answer names, WITHOUT resolving its model / effort.
   *
   * `SettingsService.resolvedDefaultAgent()` asks this on every route rewrite,
   * and a rewrite needs the agent only — going through {@link autoDefault} would
   * read the catalog (and the per-model observation) on every turn just to throw
   * those values away.
   */
  derivedAgentId(): string | undefined {
    return this.lastUsedAgent()?.agentId ?? this.firstAvailable()
  }

  /** The route a never-bound conversation starts on. */
  resolvedDefaultAgent(): string | undefined {
    return this.host.resolvedDefaultAgent()
  }

  /** The first configured agent in roster order. */
  private firstAvailable(): string | undefined {
    for (const agentId of this.host.roster()) {
      if (agentId !== '') return agentId
    }
    return undefined
  }

  /**
   * The model / thought level a NEW conversation should start on, when that
   * agent is the one this record remembers.
   *
   * Only the `last-used` branch has an answer: the first-available fallback has
   * no history to carry over, so it keeps the agent's own catalog defaults. The
   * caller seeds these into an EMPTY pick only — a value the user chose in the
   * composer must never be replaced by remembered history.
   *
   * Returns `undefined` for another agent, or when nothing was ever recorded, so
   * the caller can keep the catalog-derived defaults unchanged.
   */
  seedFor(agentId: string): { modelId?: string; effort?: string } | undefined {
    const record = this.lastUsedAgent()
    if (record === undefined || record.agentId !== agentId) return undefined
    if (record.modelId === undefined && record.effort === undefined) return undefined
    return {
      ...(record.modelId === undefined ? {} : { modelId: record.modelId }),
      ...(record.effort === undefined ? {} : { effort: record.effort }),
    }
  }

  /**
   * Overlay the remembered route onto a freshly computed `DisplayedChatDefaults`.
   *
   * Applied where the composer's displayed values are CAPTURED (before
   * `session/new`), so the carried-over model / effort is what the user is
   * shown AND what the first turn runs — the two can never disagree.
   *
   * The remembered model is only adopted when it still parses to this agent (an
   * adapter id names its agent) AND the agent still offers it; a model the
   * agent has dropped would fail the turn with `model_unavailable` — the
   * opposite of the convenience this feature is for. `offersModel` answers that
   * against the live catalog, so an unread catalog cannot veto a valid pick.
   */
  overlayDisplayed(
    agentId: string,
    displayed: { modelId?: string; effort?: string; mode?: string } | undefined,
    offersModel: (choice: string) => boolean,
    offersEffort: (effort: string) => boolean,
  ): { modelId?: string; effort?: string; mode?: string } | undefined {
    const seed = this.seedFor(agentId)
    if (seed === undefined) return displayed
    const out = { ...(displayed ?? {}) }
    // The remembered id is either a bare agent (`'pi'`) or a variant
    // (`'pi@sonnet'`). A bare id names no model to validate; ONLY the agent's own
    // id counts as bare — anything else (a stale or hand-edited `other@x`) is not
    // this agent's vocabulary and is dropped rather than adopted.
    const bare = seed.modelId === agentId
    const variant = seed.modelId?.startsWith(`${agentId}@`) === true
      ? seed.modelId.slice(agentId.length + 1)
      : undefined
    const modelAdopted = seed.modelId !== undefined
      && (bare || (variant !== undefined && variant !== '' && offersModel(variant)))
    if (modelAdopted) out.modelId = seed.modelId
    // A thought level belongs to ONE model. Swapping the model in REPLACES the
    // level wholesale: the displayed level was the level of the model we just
    // discarded, so keeping it (when no remembered level exists or the agent no
    // longer offers it) would send `pi@opus` a value recorded for `pi@sonnet`.
    const swapped = modelAdopted && seed.modelId !== displayed?.modelId
    if (swapped) delete out.effort
    if (modelAdopted && seed.effort !== undefined && offersEffort(seed.effort)) out.effort = seed.effort
    return Object.keys(out).length === 0 ? undefined : out
  }

  /**
   * `overlayDisplayed` wired to the live catalog: this is what
   * `SessionBootService` reads through the manager.
   *
   * A catalog with no choice list cannot veto a remembered value (an agent that
   * publishes no explicit model / thought option, or one never read yet) —
   * `session/new`'s own `configOptions` remain the authority and
   * `seedChatChoiceFromCatalog` skips anything the fresh session does not offer.
   */
  autoDisplayedDefaults(agentId: string): DisplayedChatDefaults | undefined {
    const catalog = this.host.catalogFor(agentId)
    const seed = this.seedFor(agentId)
    // The effort probe is asked about the MODEL that will be in force, not the
    // agent's latest global `thought` slot: a thought level is a per-model
    // vocabulary (OpenCode publishes `thought_level` only for models with
    // variants), so the agent-wide slot can belong to a different model entirely.
    const effortModel = seed?.modelId?.startsWith(`${agentId}@`) === true
      ? seed.modelId.slice(agentId.length + 1)
      : undefined
    return this.overlayDisplayed(
      agentId,
      this.host.displayedDefaults(agentId),
      choice => catalogOffers(catalog, 'model', choice),
      effort => this.effortOffered(agentId, effortModel, effort),
    )
  }

  /**
   * Whether `effort` may ride on `modelValue`, per that MODEL's own observation.
   *
   * Three answers, and the middle one is the subtle one: never observed
   * (`undefined`) cannot veto a valid pick, but observed WITHOUT a level slot
   * (`null`) must — that model has no levels at all, so showing one would
   * promise a value the turn cannot run.
   */
  private effortOffered(agentId: string, modelValue: string | undefined, effort: string): boolean {
    const known = this.host.modelReasoning(agentId, modelValue)
    return known === undefined || (known !== null && known.efforts.some(level => level.id === effort))
  }

  // ---- Persistence (the `agents.json` payload owns the shape) ----

  /**
   * Restore the record from `agents.json`.
   *
   * Tolerant on purpose, like every other persisted reader: a malformed or
   * partially written entry must not fail the boot, and it must not silently
   * erase what the user had either. An id naming an agent this boot did not
   * load is KEPT — the roster may simply be unreadable right now, and
   * `lastUsedAgent()` already filters on read.
   */
  loadPersistedLastUsed(raw: unknown): void {
    if (raw === undefined || raw === null || typeof raw !== 'object') return
    const record = raw as Record<string, unknown>
    const agentId = record.agentId
    if (typeof agentId !== 'string' || agentId === '') return
    const modelId = typeof record.modelId === 'string' && record.modelId !== '' ? record.modelId : undefined
    const effort = typeof record.effort === 'string' && record.effort !== '' ? record.effort : undefined
    this.lastUsed = { agentId, ...(modelId === undefined ? {} : { modelId }), ...(effort === undefined ? {} : { effort }) }
  }

  /** The record as it goes into `agents.json`; `undefined` = omit the key. */
  persistedLastUsed(): LastUsedAgent | undefined {
    return this.lastUsed === undefined ? undefined : { ...this.lastUsed }
  }
}
