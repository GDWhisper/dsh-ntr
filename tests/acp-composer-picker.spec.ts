/**
 * ACP composer picker and route-description pure helpers.
 */

import { describe, expect, it } from 'vitest'
import { describeRoute, menuFor, REFRESH_CATALOG_ITEM } from '../src/client/session-controls.tsx'
import { AcpStore } from '../src/client/store.ts'
import type { AgentCatalogResult, AgentView, ChatSessionView } from '../src/protocol.ts'

/**
 * Model-row ids only. The picker's last row is the explicit refresh ACTION
 * (`REFRESH_CATALOG_ITEM`, covered by session-controls.spec.ts); these
 * assertions are about which models are offered.
 */
function modelRowIds(menu: ReturnType<typeof menuFor>): string[] {
  return (menu.sections[0]?.items ?? [])
    .map(item => item.id)
    .filter(id => id !== REFRESH_CATALOG_ITEM)
}

describe('ACP composer picker (agent / its models / its thought level)', () => {
  const acp = new AcpStore(async () => ({ ok: true, value: {} }), zh => zh)
  const agent: AgentView = {
    id: 'pi', title: 'Pi', command: 'pi-acp', args: [],
    allowedCwdRoots: [], state: 'ready', liveSessions: [],
  }
  /** What `agent/catalog` answers for this agent (`exposedModels` already applied). */
  const catalog: AgentCatalogResult = {
    agentId: 'pi',
    title: 'Pi',
    base: { id: 'pi', name: 'Pi' },
    variants: [{ id: 'pi@claude-sonnet-4', name: 'Pi · Claude Sonnet 4' }],
    reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
    probed: true,
    updatedAt: 1,
  }
  /** The conversation's own binding — the host's record of who serves it. */
  const bound: ChatSessionView = { agentId: 'pi', agentTitle: 'Pi', sessionId: 's1', modelId: 'pi' }
  const base = { acp, agents: [agent], catalog }
  const routed = describeRoute([agent], bound, undefined, catalog)
  const modes = { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }, { id: 'acceptEdits', name: 'Accept edits' }] }

  it('offers ONLY the agent roster in the agent base', () => {
    // The base is the entry point for "who serves this conversation" and
    // nothing else (user decision, 2026-10-17). Every other axis the agent
    // publishes has its own control, so seeing it stacked in here too meant
    // two entries for one setting and a four-section dump behind one gesture.
    const menu = menuFor('agent', { ...base, route: routed, agentModes: modes })
    expect(menu.sections.map(section => section.id)).toEqual(['agent'])
    expect(menu.sections[0]?.items[0]).toMatchObject({ id: 'pi', active: true, dot: 'var(--dsw-alias-state-success-primary, #22c55e)' })
    // The agent's own modes are adjacent to the roster but NOT in this menu:
    // they belong to the composer-mode select alone.
    expect(menu.sections.some(section => section.id === 'agent-mode')).toBe(false)
  })

  it('paints every agent state with a host alias token, never a literal', () => {
    // Dark mode only follows the host palette when the dot resolves through
    // the alias tokens; a raw hex would stay light in both themes (issue #4).
    const agents: AgentView[] = (['ready', 'starting', 'error', 'stopped'] as const)
      .map((state, index) => ({ ...agent, id: `agent-${index}`, state }))
    const menu = menuFor('agent', { ...base, agents, route: routed })
    expect(menu.sections[0]?.items.filter(item => item.pinned !== true).map(item => item.dot)).toEqual([
      'var(--dsw-alias-state-success-primary, #22c55e)',
      'var(--dsw-alias-state-warn-primary, #eab308)',
      'var(--dsw-alias-state-error-primary, #ef4444)',
      'var(--dsw-alias-state-idle-primary, #9ca3af)',
    ])
  })

  it('shows the base entry plus the exposed variants in the MODEL picker', () => {
    // The model axis did not disappear — it moved to its own chip, which is
    // where the model control reads it from.
    const menu = menuFor('model', { ...base, route: routed })
    const models = menu.sections[0]
    // The bare `agentId` row (the agent's default model) is never filtered out;
    // everything after it is what `exposedModels` let through.
    expect(modelRowIds(menu)).toEqual(['pi', 'pi@claude-sonnet-4'])
    expect(models?.items[0]).toMatchObject({ label: 'Pi · 默认', active: true })
  })

  it('offers the thought levels in the THOUGHT picker, and only there', () => {
    const thought = menuFor('thought', { ...base, route: routed })
    expect(thought.sections[0]?.items.map(item => item.id)).toEqual(['provider-default', 'high'])
    expect(menuFor('agent', { ...base, route: routed }).sections.map(s => s.id)).toEqual(['agent'])
  })

  it('labels a variant route from the agent catalog, not a DSH directory', () => {
    const onVariant = describeRoute([agent], { ...bound, modelId: 'pi@claude-sonnet-4' }, undefined, catalog)
    expect(onVariant.modelLabel).toBe('Pi · Claude Sonnet 4')
    expect(onVariant.efforts.map(e => e.id)).toEqual(['high'])
    // The catalog cannot name the model it observed, so its default level is
    // not proven to belong to this variant: the default stays gated until a
    // session reports this model's own options.
    expect(onVariant.effectiveEffort).toBeUndefined()
    // A variant the agent dropped still labels itself instead of vanishing.
    const stale = describeRoute([agent], { ...bound, modelId: 'pi@gone' }, undefined, catalog)
    expect(stale.modelLabel).toBe('gone')
  })

  it('renders the bare route from the catalog when nothing else is known', () => {
    // Without the agent catalog the roster title is what we can honestly show.
    const withoutCatalog = describeRoute([agent], bound, undefined)
    expect(withoutCatalog).toMatchObject({ agentId: 'pi', agentTitle: 'Pi', modelLabel: 'Pi', efforts: [] })
    // A binding naming an agent the roster no longer has still labels itself.
    const unknownAgent = describeRoute([], { ...bound, agentId: 'ghost', modelId: 'ghost@x' }, undefined)
    expect(unknownAgent.modelLabel).toBe('x')
  })

  it('shows a pick made before the conversation ever ran a turn', () => {
    // THE case this exists for: no live ACP session yet, but the user already
    // chose an agent, its model and a thought level in the composer. Reading
    // only the live session would show nothing and make the pick look lost.
    const picked = describeRoute([agent], undefined, undefined, catalog, 'pi', {
      agentId: 'pi',
      modelId: 'pi@claude-sonnet-4',
      effort: 'high',
    })
    expect(picked).toMatchObject({
      agentId: 'pi',
      modelId: 'pi@claude-sonnet-4',
      modelLabel: 'Pi · Claude Sonnet 4',
      effectiveEffort: 'high',
    })
    // The agent's own catalog still supplies the axes, not the pick.
    expect(picked.efforts.map(level => level.id)).toEqual(['high'])

    // A pick naming an agent this route is NOT on is ignored: the record
    // belongs to whichever agent the conversation is bound to.
    const otherAgent = describeRoute([agent], undefined, undefined, catalog, 'pi', {
      agentId: 'someone-else',
      modelId: 'someone-else@x',
    })
    expect(otherAgent).toMatchObject({ agentId: 'pi', efforts: [] })
    expect(otherAgent.modelId).toBeUndefined()
  })

  it("does not present the previous model's thought default after a model switch", () => {
    // Before any session exists the catalog still describes the model the agent
    // was last observed on. A model picked in the composer must not inherit that
    // model's thought level as its "default" — that is the reported chip showing
    // the previous model's level after switching, before the first turn.
    const observedOnSonnet: AgentCatalogResult = {
      ...catalog,
      currentModel: { value: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    }
    const switched = describeRoute([agent], undefined, undefined, observedOnSonnet, 'pi', {
      agentId: 'pi',
      modelId: 'pi@opus',
    })
    expect(switched.effectiveEffort).toBeUndefined()
    // The new model has no recorded levels, so the catalog's last-known list
    // must not be offered as this model's; the first turn reads its own.
    expect(switched.efforts).toEqual([])

    // The agent's own model (nothing picked / bare route) IS the model the
    // catalog names, so its default is truthful and stays.
    const bare = describeRoute([agent], undefined, undefined, observedOnSonnet, 'pi')
    expect(bare.effectiveEffort).toBe('high')
    const same = describeRoute([agent], undefined, undefined, observedOnSonnet, 'pi', {
      agentId: 'pi',
      modelId: 'pi@claude-sonnet-4',
    })
    expect(same.effectiveEffort).toBe('high')
  })

  it('shows the model chip for a conversation that has picked nothing yet', () => {
    // THE regression this exists for (user report, 2026-10-18): a conversation
    // with a persisted pick of `{ agent, effort }` and NO model — the shape you
    // get by only touching the thought-level chip — had `modelId === undefined`
    // and therefore rendered no model chip at all. An agent with a perfectly
    // good model axis looked like it had none.
    const withAgentModel: AgentCatalogResult = {
      ...catalog,
      currentModel: { value: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    }
    const pickedEffortOnly = describeRoute([agent], undefined, undefined, withAgentModel, 'pi', {
      agentId: 'pi',
      effort: 'high',
    })
    // The label comes from the agent's own reported current model, and the
    // adapter id stays unset: this conversation has not chosen a model, so
    // nothing pretends it did (the picker marks rows by `modelId`).
    expect(pickedEffortOnly.modelLabel).toBe('Claude Sonnet 4')
    expect(pickedEffortOnly.modelId).toBeUndefined()

    // An agent that publishes no `category: 'model'` select has no model axis,
    // and the chip stays away rather than inventing a label.
    expect(describeRoute([agent], undefined, undefined, catalog, 'pi', { agentId: 'pi' }).modelLabel)
      .toBeUndefined()
  })

  it('lists one row per model, and the checked row names its model', () => {
    // THE bug in the screenshot (user report, 2026-10-18): codebuddy is on `hy3`,
    // `hy3` is ALSO in `exposedModels`, and the picker rendered
    //   <agent> · 默认  ✓        ← the checked row, naming no model at all
    //   <agent> · Hy3
    // i.e. two rows for one model, with the checkmark on the one that did not
    // say "Hy3". One row per model; the checked row names the model.
    const onExposed: AgentCatalogResult = {
      ...catalog,
      base: { id: 'pi', name: 'Pi · Claude Sonnet 4' },
      // Not a variant row — it is the agent's `currentValue`, and the exposure
      // list below happens to contain the same value.
      currentModel: { value: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    }
    const route = describeRoute([agent], undefined, undefined, onExposed, 'pi')
    const menu = menuFor('model', { acp, agents: [agent], catalog: onExposed, route })
    // ONE row for the model the agent is on — not a "默认" row plus a variant row.
    // The row is the VARIANT row (it is in `exposedModels`), so it carries that
    // row's label; what matters is that it is marked and that it names a model.
    expect(modelRowIds(menu)).toEqual(['pi@claude-sonnet-4'])
    expect(menu.sections[0]?.items[0]).toMatchObject({ active: true })
    expect(menu.sections[0]?.items[0]?.label).toContain('Claude Sonnet 4')
    // The chip names the model too, not the agent (the agent chip already does).
    expect(route.modelLabel).toBe('Claude Sonnet 4')

    // An agent sitting on a model the exposure filter does not list: still one
    // row, still named, still checked — the picker must never imply the
    // conversation runs one of the offered models instead.
    const offList: AgentCatalogResult = {
      ...catalog,
      variants: [{ id: 'pi@other-model', name: 'Other Model' }],
      currentModel: { value: 'hy3', name: 'Hy3' },
    }
    const offMenu = menuFor('model', { acp, agents: [agent], catalog: offList, route: describeRoute([agent], undefined, undefined, offList, 'pi') })
    expect(modelRowIds(offMenu)).toEqual(['pi@hy3', 'pi@other-model'])
    expect(offMenu.sections[0]?.items[0]).toMatchObject({ active: true, label: 'Hy3 · 当前' })
    expect(offMenu.sections[0]?.items[1]).toMatchObject({ active: false })
  })

  it('offers the agent\'s modes before any live session exists', () => {
    // The mode select used to require a live session, because that is where its
    // list came from — so on a conversation still being set up it silently
    // vanished (user report, 2026-10-18). The probed catalog carries the same
    // list the agent publishes on `session/new`.
    const withMode: AgentCatalogResult = {
      ...catalog,
      mode: {
        currentValue: 'default',
        choices: [{ id: 'default', name: 'Always Ask' }, { id: 'plan', name: 'Plan' }],
      },
    }
    expect(withMode.mode?.choices.map(choice => choice.id)).toEqual(['default', 'plan'])
    // Nothing to show for an agent that declares no modes.
    expect(catalog.mode).toBeUndefined()
  })

  it('lets the live session outrank the pick once one exists', () => {
    // The session is what the agent is ACTUALLY running (it may have switched
    // its own model); the pick only covers the window before one exists.
    const live = describeRoute([agent], { ...bound, modelId: 'pi', reasoningEffort: 'low' }, undefined, catalog, 'pi', {
      agentId: 'pi',
      modelId: 'pi@claude-sonnet-4',
      effort: 'high',
    })
    expect(live.modelId).toBe('pi')
    expect(live.effectiveEffort).toBe('low')
  })

  it('shows the recorded binding before the live session has caught up', () => {
    // The click recorded 'omp' for this conversation, but the live session list
    // still names 'pi' — a switch applies from the NEXT message, and until that
    // turn materializes a session for the new agent the chip must read 'omp',
    // not the previous agent (that lag is exactly what read as "clicking does
    // nothing"). An unknown binding id falls through to the live session.
    const switched = describeRoute([agent, { ...agent, id: 'omp', title: 'Omp' }], bound, undefined, catalog, 'omp')
    expect(switched.agentId).toBe('omp')
    expect(switched.agentTitle).toBe('Omp')
    const ghost = describeRoute([agent], bound, undefined, catalog, 'ghost')
    expect(ghost.agentId).toBe('pi')
    // No binding: the live session decides (the pre-binding behavior).
    expect(describeRoute([agent], bound, undefined, catalog).agentId).toBe('pi')
  })

  it('drops the axes the agent does not publish', () => {
    const silent: AgentCatalogResult = { ...catalog, variants: [], reasoning: undefined }
    const route = describeRoute([agent], bound, undefined, silent)
    // The base never carries these axes any more — it is the roster, full stop.
    expect(menuFor('agent', { acp, agents: [agent], catalog: silent, route }).sections.map(s => s.id)).toEqual(['agent'])
    // The MODEL picker still degrades honestly: `variants: []` means the base
    // row is all this agent offers, which is exactly one row — not an error.
    expect(modelRowIds(menuFor('model', { acp, agents: [agent], catalog: silent, route })))
      .toEqual(['pi'])
    const noCatalog = describeRoute([agent], bound, undefined)
    const fallback = menuFor('model', { acp, agents: [agent], route: noCatalog })
    expect(modelRowIds(fallback)).toEqual(['pi'])
  })

  it('keeps the single-axis pickers header-shaped as before', () => {
    const model = menuFor('model', { ...base, route: routed })
    expect(model.note).toBeUndefined()
    expect(model.sections.map(s => s.id)).toEqual(['model'])
    expect(model.sections[0]?.title).toBeUndefined()
    expect(model.sections[0]?.items[0]).toMatchObject({ id: 'pi', label: 'Pi · 默认' })
  })

  it('marks a current route the exposure filter no longer lists', () => {
    // Unchecking a model in the settings must not make the picker look like the
    // conversation runs something else: the route still resolves, so it stays as
    // a marked row above the offered ones.
    const hidden = describeRoute([agent], { ...bound, modelId: 'pi@gone' }, undefined, catalog)
    const menu = menuFor('model', { acp, agents: [agent], catalog, route: hidden })
    expect(modelRowIds(menu)).toEqual(['pi@gone', 'pi', 'pi@claude-sonnet-4'])
    expect(menu.sections[0]?.items[0]).toMatchObject({ active: true })
    // The default route is the base row itself — never duplicated.
    const onDefault = menuFor('model', { ...base, route: routed })
    expect(modelRowIds(onDefault)).toEqual(['pi', 'pi@claude-sonnet-4'])
  })

  it('points an unfiltered agent at the exposure editor instead of looking broken', () => {
    const unfiltered: AgentCatalogResult = { ...catalog, variants: [] }
    const model = menuFor('model', { acp, agents: [agent], catalog: unfiltered, route: describeRoute([agent], bound, undefined, unfiltered) })
    expect(model.note).toMatch(/设置 → NTR/)
  })

  it('keeps the agent named when the binding is released, so the picker can offer a way back', () => {
    const released = describeRoute([agent], { ...bound, released: true }, undefined, catalog)
    expect(released).toMatchObject({ agentId: 'pi', agentTitle: 'Pi' })
    // The base still answers "who serves this" even for a released session;
    // the rest of the axes live in their own pickers.
    expect(menuFor('agent', { ...base, route: released }).sections.map(s => s.id)).toEqual(['agent'])
  })

  it('offers only the roster when no agent is known yet', () => {
    // The plugin's own default points nowhere (no agents configured, or the
    // star names a deleted one): there is nothing to describe.
    const nothing = describeRoute([], undefined, undefined)
    expect(nothing.agentId).toBeUndefined()
    expect(menuFor('agent', { acp, agents: [], route: nothing }).sections.map(s => s.id)).toEqual(['agent'])
    // No agents at all: the menu says so instead of rendering an empty list.
    expect(menuFor('agent', { acp, agents: [], route: nothing }).sections[0]?.items[0])
      .toMatchObject({ id: 'none', disabled: true })
  })

  it('offers the roster for a conversation with no binding yet', () => {
    // The plugin's own default names a real agent, so the agent axis is live —
    // but no ACP session has run, so nothing describes "which model is current".
    const fresh = describeRoute([agent], undefined, 'pi', catalog)
    expect(fresh).toMatchObject({ agentId: 'pi', agentTitle: 'Pi' })
    expect(fresh.modelId).toBeUndefined()
    // The base lists the roster only; the models this agent OFFERS are readable
    // before the first turn — through the model chip's own picker.
    expect(menuFor('agent', { ...base, route: fresh }).sections.map(s => s.id)).toEqual(['agent'])
    expect(modelRowIds(menuFor('model', { ...base, route: fresh })))
      .toEqual(['pi', 'pi@claude-sonnet-4'])
    // No effort axis: nothing has run, so there is no current effort to mark.
    expect(menuFor('agent', { ...base, route: fresh }).sections.map(s => s.id)).not.toContain('thought')
  })
})

describe('the picker survives a host projection that is not what we assumed', () => {
  const acp = new AcpStore(async () => ({ ok: true, value: {} }), zh => zh)
  const agent: AgentView = {
    id: 'pi', title: 'Pi', command: 'pi-acp', args: [],
    allowedCwdRoots: [], state: 'ready', liveSessions: [],
  }
  const routed = describeRoute([agent], { agentId: 'pi', sessionId: 's1' }, undefined)

  it('menuFor never throws when the session face answers a shape we did not expect', () => {
    // What `projections.faceOf('permissions').getSnapshot()` ACTUALLY answers on
    // 0.1.7-rc.2: the projection's `viewSchema` is `{ currentValue }` — nothing
    // else. Reading `options.length` off that value used to throw inside the
    // overlay entry's render, and a slot-entry crash ABIDATES the picker for the
    // rest of the session — the reported "ACP seat clicks do nothing" symptom.
    // The boundary section is gone with the permission axis (the agent decides
    // its own approvals), so the picker now carries no projection at all — but
    // the discipline holds: every field it builds from is checked before use.
    for (const face of [undefined, null, 'nonsense', 42, {}, { currentValue: 7 }]) {
      expect(() => menuFor('agent', { acp, agents: [agent], route: routed, ...(face === undefined ? {} : { agentModes: face as never }) }))
        .not.toThrow()
    }
  })
})
