import { describe, expect, it } from 'vitest'
import { AutoDefaultService, catalogOffers } from '../src/bridge/auto-default-service.ts'

/**
 * The fallback route for a conversation with NO explicit default: the agent (and
 * model / effort) the newest ACP turn used, else the first configured agent.
 *
 * These pin the two properties that matter to a user: a cleared default still
 * runs on a real ACP agent, and a remembered value never survives as a ghost or
 * overrides something the user picked.
 */
function service(roster: string[], onPersist: () => void = () => {}) {
  return new AutoDefaultService({
    roster: () => roster,
    catalogFor: () => undefined,
    displayedDefaults: () => undefined,
    // No observation from this harness: "never observed" must never veto.
    modelReasoning: () => undefined,
    persistAgents: onPersist,
    resolvedDefaultAgent: () => undefined,
  })
}

describe('AutoDefaultService', () => {
  it('answers the agent half without touching the catalog', () => {
    // `SettingsService` asks this on every route rewrite; it must equal
    // `autoDefault().agentId` while reading nothing but the record and roster.
    let catalogReads = 0
    const auto = new AutoDefaultService({
      roster: () => ['codebuddy', 'pi'],
      catalogFor: () => { catalogReads++; return undefined },
      displayedDefaults: () => { catalogReads++; return undefined },
      modelReasoning: () => { catalogReads++; return undefined },
      persistAgents: () => {},
      resolvedDefaultAgent: () => undefined,
    })
    expect(auto.derivedAgentId()).toBe('codebuddy')
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    expect(auto.derivedAgentId()).toBe('pi')
    expect(catalogReads).toBe(0)
    // ...and it agrees with the full answer, which does read the catalog.
    expect(auto.derivedAgentId()).toBe(auto.autoDefault().agentId)
    expect(catalogReads).toBeGreaterThan(0)
  })

  it('falls back to the first configured agent while nothing has ever run', () => {
    expect(service(['codebuddy', 'pi']).autoDefault()).toEqual({ agentId: 'codebuddy', source: 'first-available' })
  })

  it('answers "none" for an empty roster instead of inventing an id', () => {
    expect(service([]).autoDefault()).toEqual({ source: 'none' })
  })

  it('remembers the last-used agent with its model and thought level', () => {
    const auto = service(['codebuddy', 'pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    expect(auto.autoDefault()).toEqual({ agentId: 'pi', source: 'last-used', modelId: 'pi@sonnet', effort: 'high' })
  })

  it('reports the SEEDED route, not the raw remembered one, for the browser', () => {
    // The published answer is what the composer draws its chip from, so it must
    // be the value `session/new` will actually run — the same `overlayDisplayed`
    // output — never the record's untouched fields. Here the agent no longer
    // offers the remembered model, so only the catalog's own values can run.
    const auto = new AutoDefaultService({
      roster: () => ['pi'],
      catalogFor: () => ({ model: { choices: [{ value: 'opus' }] }, thought: { choices: [{ value: 'low' }] } }),
      displayedDefaults: () => ({ modelId: 'pi@opus', effort: 'low' }),
      modelReasoning: () => ({ efforts: [{ id: 'low' }] }),
      persistAgents: () => {},
      resolvedDefaultAgent: () => undefined,
    })
    auto.noteUsed('pi', 'pi@sonnet', 'xhigh')
    // The stored record still names sonnet/xhigh (only a later turn rewrites it),
    // but neither is offered any more, so the answer carries the displayed pair.
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', modelId: 'pi@sonnet', effort: 'xhigh' })
    expect(auto.autoDefault()).toEqual({ agentId: 'pi', source: 'last-used', modelId: 'pi@opus', effort: 'low' })
  })

  it('drops a remembered level the model no longer publishes, for the browser too', () => {
    const auto = new AutoDefaultService({
      roster: () => ['pi'],
      catalogFor: () => undefined,
      displayedDefaults: () => ({ modelId: 'pi@sonnet' }),
      modelReasoning: () => ({ efforts: [{ id: 'low' }] }),
      persistAgents: () => {},
      resolvedDefaultAgent: () => undefined,
    })
    auto.noteUsed('pi', 'pi@sonnet', 'xhigh')
    // The catalog would veto `xhigh`; publishing it anyway is what made a chip
    // name a level the turn could never run.
    expect(auto.autoDefault()).toEqual({ agentId: 'pi', source: 'last-used', modelId: 'pi@sonnet' })
  })

  it('skips a deleted agent on read but restores the memory when it returns', () => {
    const roster = ['codebuddy', 'pi']
    const auto = new AutoDefaultService({
      roster: () => roster,
      catalogFor: () => undefined,
      displayedDefaults: () => undefined,
      // `autoDefault` publishes the SEEDED route, so it asks the per-model
      // observation the same way `autoDisplayedDefaults` does.
      modelReasoning: () => undefined,
      persistAgents: () => {},
      resolvedDefaultAgent: () => undefined,
    })
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    roster.splice(1, 1)
    // A ghost is never proposed; the first configured agent stands in.
    expect(auto.autoDefault()).toEqual({ agentId: 'codebuddy', source: 'first-available' })
    roster.push('pi')
    expect(auto.autoDefault()).toMatchObject({ agentId: 'pi', source: 'last-used', modelId: 'pi@sonnet' })
  })

  it('ignores an agent the roster does not know when recording', () => {
    const auto = service(['codebuddy'])
    auto.noteUsed('ghost', 'ghost@x', 'high')
    expect(auto.autoDefault()).toEqual({ agentId: 'codebuddy', source: 'first-available' })
  })

  it('keeps a pinned model when a later turn names none', () => {
    const auto = service(['pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    // An agent that publishes no model must not erase the one another turn pinned.
    auto.noteUsed('pi', undefined, undefined)
    expect(auto.autoDefault()).toMatchObject({ modelId: 'pi@sonnet', effort: 'high' })
  })

  it('persists once per real change, never on an identical turn', () => {
    let writes = 0
    const auto = service(['pi'], () => { writes++ })
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    expect(writes).toBe(1)
    auto.noteUsed('pi', 'pi@opus', 'high')
    expect(writes).toBe(2)
  })

  it('seeds the remembered model and effort only for the agent it names', () => {
    const auto = service(['codebuddy', 'pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    expect(auto.seedFor('pi')).toEqual({ modelId: 'pi@sonnet', effort: 'high' })
    expect(auto.seedFor('codebuddy')).toBeUndefined()
  })

  it('overlays a remembered model the agent still offers and drops one it does not', () => {
    const auto = service(['pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    const offered = auto.overlayDisplayed('pi', { modelId: 'pi@haiku', mode: 'ask' },
      () => true, () => true)
    expect(offered).toEqual({ modelId: 'pi@sonnet', effort: 'high', mode: 'ask' })
    // A model the agent dropped must NOT be shown: the first turn would fail
    // with `model_unavailable`, the opposite of the convenience this is for.
    const dropped = auto.overlayDisplayed('pi', { modelId: 'pi@haiku', mode: 'ask' },
      () => false, () => true)
    expect(dropped).toEqual({ modelId: 'pi@haiku', mode: 'ask' })
  })

  it('adopts the remembered effort only alongside the remembered model', () => {
    const auto = service(['pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    // The model was rejected, so its level is the WRONG vocabulary here.
    const kept = auto.overlayDisplayed('pi', { modelId: 'pi@haiku', effort: 'low' }, () => false, () => true)
    expect(kept).toEqual({ modelId: 'pi@haiku', effort: 'low' })
  })

  it('adopts a bare agent id, which names no model to validate', () => {
    const auto = service(['pi'])
    // `noteUsed` can record the bare route (an agent publishing no model axis).
    // It must still be carried over, and its level with it, instead of being
    // dropped because it does not parse as `agentId@choice`.
    auto.noteUsed('pi', 'pi', 'high')
    expect(auto.overlayDisplayed('pi', { modelId: 'pi@haiku' }, () => false, () => true))
      .toEqual({ modelId: 'pi', effort: 'high' })
  })

  it('clears a stale effort when a later turn pins no level', () => {
    const auto = service(['pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    // Naming a DIFFERENT model replaces the level wholesale: the old one was
    // recorded against `pi@sonnet` and may not exist on `pi@opus` at all.
    auto.noteUsed('pi', 'pi@opus', undefined)
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', modelId: 'pi@opus' })
    // The catalog's level for the discarded model must NOT survive the swap.
    expect(auto.overlayDisplayed('pi', { modelId: 'pi@haiku', effort: 'low' }, () => true, () => false))
      .toEqual({ modelId: 'pi@opus' })
  })

  it('keeps a pinned level when a later turn names no model at all', () => {
    const auto = service(['pi'])
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    // A turn that names neither model nor level (an agent publishing no select)
    // must not erase what another turn pinned.
    auto.noteUsed('pi', undefined, undefined)
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', modelId: 'pi@sonnet', effort: 'high' })
  })

  it('restores a persisted record, tolerating a malformed one', () => {
    const auto = service(['pi'])
    auto.loadPersistedLastUsed({ agentId: 'pi', modelId: 'pi@sonnet', effort: 'high' })
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', modelId: 'pi@sonnet', effort: 'high' })
    auto.loadPersistedLastUsed({ modelId: 'pi@sonnet' })
    // A record with no agent names nothing; the good one is untouched.
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', modelId: 'pi@sonnet', effort: 'high' })
    auto.loadPersistedLastUsed('nonsense')
    auto.loadPersistedLastUsed(null)
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', modelId: 'pi@sonnet', effort: 'high' })
  })

  it('keeps a record naming an agent this boot did not load, so a reread can use it', () => {
    const auto = service([])
    auto.loadPersistedLastUsed({ agentId: 'pi', effort: 'high' })
    // Unreadable roster: not proposed, but NOT destroyed either.
    expect(auto.autoDefault()).toEqual({ source: 'none' })
    expect(auto.persistedLastUsed()).toEqual({ agentId: 'pi', effort: 'high' })
  })

  it('omits the persisted key entirely while nothing ran', () => {
    expect(service(['pi']).persistedLastUsed()).toBeUndefined()
  })
})

describe('catalogOffers', () => {  it('vetoes only against a published choice list', () => {
    const catalog = { model: { choices: [{ value: 'sonnet' }] } }
    expect(catalogOffers(catalog, 'model', 'sonnet')).toBe(true)
    expect(catalogOffers(catalog, 'model', 'opus')).toBe(false)
    // No list for the slot → unvalidatable, so nothing is refused.
    expect(catalogOffers(catalog, 'thought', 'high')).toBe(true)
    expect(catalogOffers(undefined, 'model', 'sonnet')).toBe(true)
    expect(catalogOffers({ model: { choices: [] } }, 'model', 'sonnet')).toBe(true)
  })
})

describe('per-model level resolution', () => {
  function withLevels(known: { efforts: { id: string }[] } | null | undefined) {
    return new AutoDefaultService({
      roster: () => ['pi'],
      catalogFor: () => undefined,
      displayedDefaults: () => ({ modelId: 'pi@haiku', effort: 'low' }),
      modelReasoning: () => known,
      persistAgents: () => {},
      resolvedDefaultAgent: () => undefined,
    })
  }

  it('cannot veto a level on a model it never observed', () => {
    const auto = withLevels(undefined)
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    expect(auto.autoDisplayedDefaults('pi')).toMatchObject({ modelId: 'pi@sonnet', effort: 'high' })
  })

  it('vetoes a level for a model known to have no level axis', () => {
    // `null` = observed WITHOUT the slot. Adopting the remembered level here
    // would show a value the turn cannot run.
    const auto = withLevels(null)
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    const displayed = auto.autoDisplayedDefaults('pi')
    expect(displayed?.modelId).toBe('pi@sonnet')
    expect(displayed?.effort).toBeUndefined()
  })

  it('keeps the level only when that model publishes it', () => {
    const auto = withLevels({ efforts: [{ id: 'low' }] })
    auto.noteUsed('pi', 'pi@sonnet', 'high')
    expect(auto.autoDisplayedDefaults('pi')?.effort).toBeUndefined()
  })
})
