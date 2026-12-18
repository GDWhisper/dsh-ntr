/**
 * The ACP model catalog's browser half (split plan P3b): the cached/persisted
 * panes, the explicit probe, the seat surface cache, the exposure filter writes
 * and the host's `catalog/updated` / `agent/exposure` invalidations.
 *
 * Part of the `tests/store.spec.ts` mirror: cases lifted verbatim out of
 * `AcpStore agent management` (same describe title, same case count for this
 * cluster); `tests/store.spec.ts` keeps the rest of that describe.
 */

import { describe, expect, it, vi } from 'vitest'
import { AcpStore } from '../../src/client/store.ts'

describe('AcpStore agent management', () => {
  it('setExposedModels uses the lightweight endpoint and resyncs afterwards', async () => {
    const endpoints: string[] = []
    const payloads: Array<Record<string, unknown>> = []
    const store = new AcpStore(
      async (_channel, endpoint, payload) => {
        endpoints.push(endpoint)
        payloads.push(payload as Record<string, unknown>)
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        return { ok: true, value: { done: true } }
      },
      (zh) => zh,
    )

    await store.setExposedModels('pi', ['model-a', 'model-b'])
    expect(endpoints).toContain('agent/set-exposed-models')
    expect(endpoints).toContain('agents/list') // resync refreshes currentConfig
    const sent = payloads[endpoints.indexOf('agent/set-exposed-models')]
    expect(sent).toEqual({ agentId: 'pi', exposedModels: ['model-a', 'model-b'] })

    endpoints.length = 0
    payloads.length = 0
    await store.setExposedModels('pi', undefined)
    const cleared = payloads[endpoints.indexOf('agent/set-exposed-models')]
    expect(cleared).toEqual({ agentId: 'pi' })
  })

  it('loadAgentCatalog caches per agent and dedups concurrent reads', async () => {
    const endpoints: string[] = []
    let resolveRead: ((value: unknown) => void) | undefined
    const store = new AcpStore(
      async (_channel, endpoint) => {
        endpoints.push(endpoint)
        if (endpoint !== 'agent/catalog') return { ok: true, value: {} }
        // Hold the first read open so the second caller overlaps it.
        await new Promise<void>(resolve => { resolveRead = () => { resolve() } })
        return {
          ok: true,
          value: { agentId: 'pi', title: 'Pi', base: { id: 'pi', name: 'Pi' }, variants: [], probed: true },
        }
      },
      (zh) => zh,
    )

    const first = store.loadAgentCatalog('pi')
    const second = store.loadAgentCatalog('pi')
    resolveRead?.()
    await Promise.all([first, second])
    // Two concurrent mounts, one round-trip (the seat asks on every mount).
    expect(endpoints.filter(endpoint => endpoint === 'agent/catalog')).toHaveLength(1)
    expect(store.getSnapshot().seatCatalogs.pi).toMatchObject({ title: 'Pi', probed: true })

    // Cached: a later mount reads nothing at all.
    await store.loadAgentCatalog('pi')
    expect(endpoints.filter(endpoint => endpoint === 'agent/catalog')).toHaveLength(1)
  })

  it('drops the cached seat catalog when the host announces a new one', async () => {
    let reads = 0
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint !== 'agent/catalog') return { ok: true, value: {} }
        reads += 1
        return {
          ok: true,
          value: {
            agentId: 'pi',
            title: 'Pi',
            base: { id: 'pi', name: 'Pi' },
            variants: [],
            probed: true,
            currentModel: { value: `m${String(reads)}`, name: `M${String(reads)}` },
          },
        }
      },
      (zh) => zh,
    )

    await store.loadAgentCatalog('pi')
    expect(reads).toBe(1)
    expect(store.getSnapshot().seatCatalogs.pi?.currentModel?.value).toBe('m1')

    // A real session on the host learned a new catalog: the cached projection
    // must be dropped and re-read, or the open conversation renders yesterday's
    // list until the user presses "detect models".
    await (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent({
      type: 'catalog/updated',
      agentId: 'pi',
      updatedAt: 2,
    })
    expect(reads).toBe(2)
    expect(store.getSnapshot().seatCatalogs.pi?.currentModel?.value).toBe('m2')

    // And the freshly read surface is cached again (no frame-storm re-reads).
    await store.loadAgentCatalog('pi')
    expect(reads).toBe(2)
  })

  it('re-reads the settings-card catalog snapshot when the host announces a change', async () => {
    // The card compares `exposedModels` against this snapshot to tell "checked
    // and withdrawn" apart from "checked and published". Auto-discovery appends
    // on the HOST, so a snapshot that is never refreshed makes every newly
    // appended model read as 「已下架」 — with a one-click delete under it.
    let snapshotReads = 0
    let published = ['a']
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agent/cached-models') {
          snapshotReads += 1
          return {
            ok: true,
            value: {
              agentId: 'pi', updatedAt: 1,
              catalog: { model: { configId: 'model', name: 'Model', currentValue: 'a', choices: published.map(value => ({ value, name: value })) } },
            },
          }
        }
        if (endpoint === 'agent/catalog') return { ok: true, value: {} }
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.loadCachedModels('pi')
    expect(snapshotReads).toBe(1)
    expect(store.getSnapshot().modelCatalogs.pi?.catalog.model?.choices.map(choice => choice.value)).toEqual(['a'])

    // The agent published `b` on a real session and auto-discovery appended it:
    // the frame that says so must also refresh the snapshot.
    published = ['a', 'b']
    await (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent({
      type: 'catalog/updated',
      agentId: 'pi',
      updatedAt: 2,
    })
    await vi.waitFor(() => expect(snapshotReads).toBe(2))
    await vi.waitFor(() => expect(
      store.getSnapshot().modelCatalogs.pi?.catalog.model?.choices.map(choice => choice.value),
    ).toEqual(['a', 'b']))
  })

  it('takes a host-side exposure change without a save, and re-reads the seat surface', async () => {
    // Auto-discovery appends models on the HOST while a session runs. The
    // settings card must hear about it (its checks are the selection) and
    // the composer must drop its cached seat list (the variants are a
    // projection of the same filter) — without an `agent/save`.
    let reads = 0
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agent/catalog') {
          reads += 1
          return {
            ok: true,
            value: { agentId: 'pi', title: 'Pi', base: { id: 'pi', name: 'Pi' }, variants: [], probed: true },
          }
        }
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') {
          return {
            ok: true,
            value: {
              agents: [{
                id: 'pi',
                name: 'Pi',
                detected: true,
                defaultCommand: 'pi-acp',
                defaultArgs: [],
                currentConfig: { id: 'pi', command: 'pi-acp', exposedModels: ['a'], autoDiscoverModels: true },
              }],
            },
          }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.resync()
    expect(store.getSnapshot().detectedAgents.find(info => info.id === 'pi')?.currentConfig?.exposedModels).toEqual(['a'])

    await (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent({
      type: 'agent/exposure',
      agentId: 'pi',
      exposedModels: ['a', 'b'],
      autoDiscoverModels: true,
    })

    expect(store.getSnapshot().detectedAgents.find(info => info.id === 'pi')?.currentConfig).toMatchObject({
      exposedModels: ['a', 'b'],
      autoDiscoverModels: true,
    })
    expect(reads).toBe(1)

    // An ABSENT field is the default-open state and must CLEAR the explicit
    // filter — the object spread must not keep the previous array.
    await (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent({
      type: 'agent/exposure',
      agentId: 'pi',
      autoDiscoverModels: true,
    })
    expect(store.getSnapshot().detectedAgents.find(info => info.id === 'pi')?.currentConfig?.exposedModels).toBeUndefined()
    expect(reads).toBe(2)
  })

  it('keeps an observed authState across frames that omit it, and folds explicit values', async () => {
    // `authState` rides only the frames where the host observed a flip; an
    // older host sends none at all. Absence must NOT read as
    // `unauthenticated` — only an explicit value overwrites (the strip
    // would otherwise flip to 未登录 on every unrelated exposure frame).
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [{ id: 'pi', title: 'Pi', command: 'pi-acp', args: [], allowedCwdRoots: [], state: 'stopped', liveSessions: [] }] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') {
          return {
            ok: true,
            value: {
              agents: [{
                id: 'pi', name: 'Pi', detected: true, defaultCommand: 'pi-acp', defaultArgs: [],
                currentConfig: { id: 'pi', command: 'pi-acp' },
              }],
            },
          }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.resync()
    expect(store.getSnapshot().authStates).toEqual({})

    const apply = (event: unknown): Promise<void> =>
      (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)

    await apply({ type: 'agent/exposure', agentId: 'pi', autoDiscoverModels: true, authState: 'authenticated' })
    expect(store.getSnapshot().authStates.pi).toBe('authenticated')

    // An older-host frame (no authState field): the observation survives.
    await apply({ type: 'agent/exposure', agentId: 'pi', autoDiscoverModels: true })
    expect(store.getSnapshot().authStates.pi).toBe('authenticated')

    // An explicit flip overwrites.
    await apply({ type: 'agent/exposure', agentId: 'pi', autoDiscoverModels: true, authState: 'unauthenticated' })
    expect(store.getSnapshot().authStates.pi).toBe('unauthenticated')
  })

  it('folds the agent\'s own idle window: a number sets it, `null` clears it, absence keeps it', async () => {
    // A full save DROPS a window the form omits, so an older host's frame (no
    // field) must not read as "cleared" — that would erase a real window the
    // moment the user saved the card for an unrelated reason.
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [{ id: 'pi', title: 'Pi', command: 'pi-acp', args: [], allowedCwdRoots: [], state: 'stopped', liveSessions: [] }] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') {
          return {
            ok: true,
            value: {
              agents: [{
                id: 'pi', name: 'Pi', detected: true, defaultCommand: 'pi-acp', defaultArgs: [],
                currentConfig: { id: 'pi', command: 'pi-acp', idleTimeoutMs: 1_800_000 },
              }],
            },
          }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.resync()
    const own = (): number | undefined => store.getSnapshot().detectedAgents.find(info => info.id === 'pi')?.currentConfig?.idleTimeoutMs
    const apply = (event: unknown): Promise<void> =>
      (store as unknown as { applyEvent(event: unknown): Promise<void> }).applyEvent(event)

    await apply({ type: 'agent/exposure', agentId: 'pi', autoDiscoverModels: true })
    expect(own()).toBe(1_800_000)
    await apply({ type: 'agent/exposure', agentId: 'pi', autoDiscoverModels: true, idleTimeoutMs: 600_000 })
    expect(own()).toBe(600_000)
    await apply({ type: 'agent/exposure', agentId: 'pi', autoDiscoverModels: true, idleTimeoutMs: null })
    expect(own()).toBeUndefined()
  })

  it('resync restores authState from the roster snapshot (fresh page / reconnect)', async () => {
    // The host broadcasts only on CHANGE; a page that loads after the flip
    // restores the state from its `agents/list` snapshot instead.
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/list') {
          return {
            ok: true,
            value: {
              agents: [
                { id: 'pi', title: 'Pi', command: 'pi-acp', args: [], allowedCwdRoots: [], state: 'stopped', liveSessions: [], authState: 'authenticated' },
                { id: 'agy', title: 'AGY', command: 'agy', args: ['acp'], allowedCwdRoots: [], state: 'stopped', liveSessions: [] },
              ],
            },
          }
        }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.resync()
    // pi carries the snapshot value; agy (no field) stays unobserved, and
    // the pre-existing map is not wiped by a snapshot that omits an agent.
    expect(store.getSnapshot().authStates).toEqual({ pi: 'authenticated' })
  })

  it('loadAuthMethods re-probes every open and folds the host status verdict', async () => {
    // The reported confusion in client form: open the panel (probe says
    // unauthenticated, cached), sign in by hand in a terminal, reopen —
    // a cached methods answer would pin the stale verdict forever. Every
    // open must round-trip the host; its `authState` folds in like an
    // exposure flip, and its ABSENCE (no probe recipe) leaves state alone.
    let verdict: string | undefined = 'unauthenticated'
    let probes = 0
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        if (endpoint === 'agent/auth-methods') {
          probes += 1
          return {
            ok: true,
            value: {
              methods: [{ id: 'm', name: 'M', kind: 'terminal' }],
              ...(verdict === undefined ? {} : { authState: verdict }),
            },
          }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.loadAuthMethods('pi')
    expect(store.getSnapshot().authStates.pi).toBe('unauthenticated')

    // The user signs in outside the panel; reopening must re-probe.
    verdict = 'authenticated'
    await store.loadAuthMethods('pi')
    expect(probes).toBe(2)
    expect(store.getSnapshot().authStates.pi).toBe('authenticated')

    // A host answer without a verdict (no recipe) must not clear it.
    verdict = undefined
    await store.loadAuthMethods('pi')
    expect(probes).toBe(3)
    expect(store.getSnapshot().authStates.pi).toBe('authenticated')
  })

  it('loadAuthMethods replaces the detected release on every read', async () => {
    // 「跟随」 groups by this value. It is evidence, not a user choice: a host
    // that reconfigures the agent and now answers "nothing detected" must not
    // leave the browser grouping by the old release.
    let detected: 'cn' | 'intl' | undefined = 'cn'
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        if (endpoint === 'agent/auth-methods') {
          return {
            ok: true,
            value: {
              methods: [{ id: 'm', name: 'M', kind: 'agent' }],
              ...(detected === undefined ? {} : { detectedRegion: detected }),
            },
          }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.loadAuthMethods('pi')
    expect(store.getSnapshot().authDetectedRegions).toEqual({ pi: 'cn' })

    detected = 'intl'
    await store.loadAuthMethods('pi')
    expect(store.getSnapshot().authDetectedRegions).toEqual({ pi: 'intl' })

    detected = undefined
    await store.loadAuthMethods('pi')
    expect(store.getSnapshot().authDetectedRegions).toEqual({})
  })

  it('only the newest auth-methods read may write state', async () => {
    // The settings tab and the conversation card can probe the same agent at
    // once. An older response landing last must not overwrite the newer
    // methods / detected release, clear its loading flag, or publish its error.
    const pending: Array<{ resolve: (value: unknown) => void; reject: (reason?: unknown) => void }> = []
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        if (endpoint === 'agent/auth-methods') {
          return await new Promise((resolve, reject) => { pending.push({ resolve, reject }) })
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    const older = store.loadAuthMethods('pi')
    const newer = store.loadAuthMethods('pi')
    expect(pending).toHaveLength(2)

    pending[1]!.resolve({
      ok: true,
      value: { methods: [{ id: 'new', name: 'New', kind: 'agent' }], detectedRegion: 'intl' },
    })
    await newer
    expect(store.getSnapshot().authMethods.pi?.map(method => method.id)).toEqual(['new'])
    expect(store.getSnapshot().authDetectedRegions.pi).toBe('intl')
    expect(store.getSnapshot().loadingAuthMethods.pi).toBe(false)

    pending[0]!.resolve({
      ok: true,
      value: { methods: [{ id: 'old', name: 'Old', kind: 'agent' }], detectedRegion: 'cn' },
    })
    await older
    expect(store.getSnapshot().authMethods.pi?.map(method => method.id)).toEqual(['new'])
    expect(store.getSnapshot().authDetectedRegions.pi).toBe('intl')
    expect(store.getSnapshot().loadingAuthMethods.pi).toBe(false)

    // A stale REJECTION is equally silent: it must not publish an error into
    // the strip the newest request already refreshed.
    const staleFailure = store.loadAuthMethods('pi')
    const winner = store.loadAuthMethods('pi')
    expect(pending).toHaveLength(4)
    pending[3]!.resolve({ ok: true, value: { methods: [{ id: 'winner', name: 'Winner', kind: 'agent' }] } })
    await winner
    pending[2]!.reject(new Error('older request failed'))
    await staleFailure
    expect(store.getSnapshot().authErrors.pi).toBeUndefined()
    expect(store.getSnapshot().authMethods.pi?.map(method => method.id)).toEqual(['winner'])
    expect(store.getSnapshot().loadingAuthMethods.pi).toBe(false)
  })

  it('loadAgentCatalog stays quiet when the host has no catalog surface', async () => {
    const store = new AcpStore(
      async () => ({ ok: false, error: { code: 'unknown_endpoint', message: 'nope' } }),
      (zh) => zh,
    )
    await store.loadAgentCatalog('pi')
    // No entry and no notice: the seats fall back to the agent's own title.
    expect(store.getSnapshot().seatCatalogs.pi).toBeUndefined()
    expect(store.getSnapshot().notice).toBeUndefined()
  })

  it('setExposedModels surfaces host errors as a notice and rethrows', async () => {
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agent/set-exposed-models') {
          return { ok: false, error: { code: 'unknown_agent', message: 'acp: agent "pi" is not configured' } }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await expect(store.setExposedModels('pi', ['a'])).rejects.toThrow(/not configured/)
    expect(store.getSnapshot().notice).toMatch(/not configured/)
  })

  it('probeModels reports a failure both inline and as a notice, then clears it on retry', async () => {
    let failing = true
    const store = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint !== 'agent/probe-models') return { ok: true, value: {} }
        if (failing) return { ok: false, error: { code: 'bad_cwd', message: 'acp: cwd does not exist: /nope' } }
        return {
          ok: true,
          value: {
            agentId: 'codebuddy',
            catalog: { model: { configId: 'model', name: 'Model', currentValue: 'm', choices: [{ value: 'm', name: 'M' }] } },
            updatedAt: 1,
          },
        }
      },
      (zh) => zh,
    )

    await store.probeModels('codebuddy')
    // A failed probe must be visible where the user clicked, not only in the
    // panel-top notice that may be scrolled out of view.
    expect(store.getSnapshot().probingModels.codebuddy).toBe(false)
    expect(store.getSnapshot().probeErrors.codebuddy).toContain('cwd does not exist')
    expect(store.getSnapshot().notice).toContain('cwd does not exist')
    // A failed settings action stays on the notice banner; the agent runtime
    // log is for agent-side messages only.
    expect(store.getSnapshot().logs).toHaveLength(0)

    failing = false
    await store.probeModels('codebuddy')
    const state = store.getSnapshot()
    expect(state.probeErrors.codebuddy).toBeUndefined()
    expect(state.modelCatalogs.codebuddy?.catalog.model?.choices).toHaveLength(1)
    // The stale failure must not stay pinned at the top of the panel.
    expect(state.notice).toBeUndefined()
  })

  it('loadCachedModels fills the panes from the persisted catalog, once per agent', async () => {
    const endpoints: string[] = []
    const store = new AcpStore(
      async (_channel, endpoint) => {
        endpoints.push(endpoint)
        if (endpoint !== 'agent/cached-models') return { ok: true, value: {} }
        return {
          ok: true,
          value: {
            agentId: 'codebuddy',
            catalog: {
              model: {
                configId: 'model',
                name: 'Model',
                currentValue: 'a',
                choices: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }],
              },
            },
            updatedAt: 7,
          },
        }
      },
      (zh) => zh,
    )

    await store.loadCachedModels('codebuddy')
    // This is the whole point of the read: the list is there before any probe,
    // so a configured selection is visible on open instead of after a click.
    expect(store.getSnapshot().modelCatalogs.codebuddy?.catalog.model?.choices.map(c => c.value)).toEqual(['a', 'b'])
    // A probe never ran.
    expect(endpoints).not.toContain('agent/probe-models')

    // Collapse/expand and the next panel open mount the card again; the read is
    // memory-only but still deduped by the cached entry.
    await store.loadCachedModels('codebuddy')
    expect(endpoints.filter(endpoint => endpoint === 'agent/cached-models')).toHaveLength(1)
  })

  it('loadCachedModels never overwrites a probe and tolerates null or an older host', async () => {
    const probed = new AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agent/probe-models') {
          return {
            ok: true,
            value: {
              agentId: 'pi',
              catalog: { model: { configId: 'model', name: 'Model', choices: [{ value: 'fresh', name: 'Fresh' }] } },
              updatedAt: 2,
            },
          }
        }
        if (endpoint === 'agent/cached-models') {
          return {
            ok: true,
            value: {
              agentId: 'pi',
              catalog: { model: { configId: 'model', name: 'Model', choices: [{ value: 'stale', name: 'Stale' }] } },
              updatedAt: 1,
            },
          }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await probed.probeModels('pi')
    await probed.loadCachedModels('pi')
    expect(probed.getSnapshot().modelCatalogs.pi?.catalog.model?.choices.map(c => c.value)).toEqual(['fresh'])

    // `null` = the agent has never published a catalog; an `unknown_endpoint`
    // error = an older host half. Neither may surface as a failure.
    const empty = new AcpStore(
      async (_channel, endpoint) => (endpoint === 'agent/cached-models'
        ? { ok: true, value: null }
        : { ok: true, value: {} }),
      (zh) => zh,
    )
    await empty.loadCachedModels('pi')
    expect(empty.getSnapshot().modelCatalogs.pi).toBeUndefined()

    const older = new AcpStore(
      async (_channel, endpoint) => (endpoint === 'agent/cached-models'
        ? { ok: false, error: { code: 'unknown_endpoint', message: 'acp: unknown endpoint agent/cached-models' } }
        : { ok: true, value: {} }),
      (zh) => zh,
    )
    await expect(older.loadCachedModels('pi')).resolves.toBeUndefined()
    expect(older.getSnapshot().notice).toBeUndefined()
  })
})
