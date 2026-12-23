/**
 * Advisor browser store cluster: resync refresh, transient frames, quiet log
 * lines, optimistic settings writes and the per-session switch cache.
 */
import { describe, expect, it } from 'vitest'
import { makeStore } from './harness.ts'
import type { AcpAdvisorSessionState, AcpAdvisorSettings } from '../../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../../src/protocol.ts'

const base: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  nativeDefaultEnabled: true,
  model: { provider: 'p', model: 'm' },
}

describe('advisor store service', () => {
  it('refreshes the settings snapshot through ui/advisor', async () => {
    const { store, calls } = makeStore(async endpoint => (
      endpoint === 'ui/advisor' ? { ok: true, value: { advisor: base } } : { ok: true, value: {} }
    ))
    expect(store.getSnapshot().advisor).toBeUndefined()
    await store.advisor.refresh()
    expect(calls.some(entry => entry.endpoint === 'ui/advisor')).toBe(true)
    expect(store.getSnapshot().advisor).toEqual(base)
  })

  it('folds advisor/reviewing and advisor/notice frames and dismisses a notice', async () => {
    const { store, apply } = makeStore()
    await apply({ type: 'advisor/reviewing', active: true, startedAt: 1234 })
    expect(store.getSnapshot().advisorReview).toEqual({ active: true, startedAt: 1234 })
    await apply({ type: 'advisor/reviewing', active: false })
    expect(store.getSnapshot().advisorReview).toBeUndefined()
    await apply({ type: 'advisor/notice', kind: 'chain_failed', at: 555 })
    expect(store.getSnapshot().advisorNotice).toEqual({ kind: 'chain_failed', at: 555 })
    store.advisor.dismissNotice(1)
    expect(store.getSnapshot().advisorNotice).toBeDefined()
    store.advisor.dismissNotice(555)
    expect(store.getSnapshot().advisorNotice).toBeUndefined()
  })

  it('keeps quiet advisor log lines out of the unread count and stores structured fields', async () => {
    const { store, apply } = makeStore()
    await apply({
      type: 'agent/notice', agentId: 'advisor', level: 'info', text: 'advisor: no_concerns',
      quiet: true, advisor: { outcome: 'no_concerns', durationMs: 42, inputTokens: 10, outputTokens: 2, model: 'm' },
    })
    expect(store.getSnapshot().logUnread).toBe(0)
    const quiet = store.getSnapshot().logs[0]
    expect(quiet.quiet).toBe(true)
    expect(quiet.advisor).toEqual({ outcome: 'no_concerns', durationMs: 42, inputTokens: 10, outputTokens: 2, model: 'm' })
    await apply({ type: 'agent/notice', agentId: 'advisor', level: 'error', text: 'advisor: timed_out', advisor: { outcome: 'timed_out', durationMs: 99 } })
    expect(store.getSnapshot().logUnread).toBe(1)
  })

  it('keeps the advisor model catalog unknown/unchanged when a refresh fails', async () => {
    let fail = true
    let complete = true
    const { store } = makeStore(async endpoint => {
      if (endpoint !== 'ui/advisor-models') return { ok: true, value: {} }
      if (fail) return { ok: false, error: { code: 'boom', message: 'no' } }
      return { ok: true, value: { models: [{ provider: 'p', model: 'm', name: 'M' }], complete } }
    })
    await store.advisor.refreshModels()
    expect(store.getSnapshot().advisorModels).toBeUndefined()
    expect(store.getSnapshot().advisorModelsComplete).toBeUndefined()
    fail = false
    await store.advisor.refreshModels()
    expect(store.getSnapshot().advisorModels).toEqual([{ provider: 'p', model: 'm', name: 'M' }])
    expect(store.getSnapshot().advisorModelsComplete).toBe(true)
    fail = true
    await store.advisor.refreshModels()
    expect(store.getSnapshot().advisorModels).toEqual([{ provider: 'p', model: 'm', name: 'M' }])
    complete = false
    fail = false
    await store.advisor.refreshModels()
    expect(store.getSnapshot().advisorModelsComplete).toBe(false)
  })

  it('writes settings optimistically, commits the host answer and rolls back on failure', async () => {
    let hostState: AcpAdvisorSettings = structuredClone(base)
    let fail = false
    const { store, calls } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: hostState } }
      if (endpoint === 'ui/advisor-set') {
        if (fail) return { ok: false, error: { code: 'persist_failed', message: 'disk full' } }
        const patch = payload as Record<string, unknown>
        hostState = structuredClone(hostState)
        if (patch.reviewEverySteps !== undefined) hostState.reviewEverySteps = patch.reviewEverySteps as number
        if (patch.enabled !== undefined) hostState.enabled = patch.enabled as boolean
        if (patch.channel !== undefined) hostState.channel = patch.channel as AcpAdvisorSettings['channel']
        if (patch.model === null) delete hostState.model
        if (patch.acp === null) delete hostState.acp
        else if (patch.acp !== undefined) hostState.acp = structuredClone(patch.acp) as AcpAdvisorSettings['acp']
        if (patch.acpFallbacks !== undefined) hostState.acpFallbacks = structuredClone(patch.acpFallbacks) as AcpAdvisorSettings['acpFallbacks']
        if (patch.reasoningEffort === null) delete hostState.reasoningEffort
        return { ok: true, value: { advisor: hostState } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.setSettings({ reviewEverySteps: 12 })
    expect(store.getSnapshot().advisor?.reviewEverySteps).toBe(12)
    expect(calls.filter(entry => entry.endpoint === 'ui/advisor-set')).toHaveLength(1)
    fail = true
    await store.advisor.setSettings({ enabled: false })
    expect(store.getSnapshot().advisor?.enabled).toBe(true)
    expect(store.getSnapshot().notice).toContain('disk full')
    // Clearing model / effort with null is applied optimistically too.
    fail = false
    await store.advisor.setSettings({ model: null, reasoningEffort: null })
    expect(store.getSnapshot().advisor?.model).toBeUndefined()
    expect(store.getSnapshot().advisor?.reasoningEffort).toBeUndefined()
    // ACP channel selection and fallback pairs are applied optimistically.
    await store.advisor.setSettings({ channel: 'acp', acp: { agentId: 'cb' } })
    expect(store.getSnapshot().advisor).toMatchObject({ channel: 'acp', acp: { agentId: 'cb' } })
    await store.advisor.setSettings({ acp: { agentId: 'cb', model: 'm1' }, acpFallbacks: [{ agentId: 'cb2', model: 'm2' }] })
    expect(store.getSnapshot().advisor?.acp).toEqual({ agentId: 'cb', model: 'm1' })
    expect(store.getSnapshot().advisor?.acpFallbacks).toEqual([{ agentId: 'cb2', model: 'm2' }])
    await store.advisor.setSettings({ acp: null })
    expect(store.getSnapshot().advisor?.acp).toBeUndefined()
  })

  it('refreshes only the changed conversation from an advisor activity event', async () => {
    const states: Record<string, AcpAdvisorSessionState> = {
      first: { eligible: true, visible: true, enabled: true, configured: true },
      second: { eligible: true, visible: true, enabled: false, configured: true },
    }
    const { store, calls, apply } = makeStore(async (endpoint, payload) => {
      const id = (payload as { dshSessionId?: string } | undefined)?.dshSessionId
      return { ok: true, value: endpoint === 'session/advisor' ? { advisor: states[id ?? ''] } : {} }
    })
    await store.advisor.loadSession('first')
    await store.advisor.loadSession('second')
    states.first = { ...states.first, review: { reviewId: 'r1', startedAt: 10, phase: 'consult', trigger: 'tool-request', step: 4 } }
    await apply({ type: 'advisor/session-updated', dshSessionId: 'first' })
    await expect.poll(() => store.getSnapshot().advisorSessions.first?.review?.step).toBe(4)
    expect(store.getSnapshot().advisorSessions.second?.review).toBeUndefined()
    expect(calls.filter(call => call.endpoint === 'session/advisor' && (call.payload as { dshSessionId: string }).dshSessionId === 'first')).toHaveLength(2)
  })

  it('writes a conversation route without changing its switch or global selection', async () => {
    const route = { channel: 'native' as const, model: { provider: 'other', model: 'chosen' } }
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, recorded: true, sessionEnabled: true, configured: true }
    const { store, calls } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: base } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') return { ok: true, value: { advisor: { ...state, sessionRoute: (payload as { route: unknown }).route, route } } }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    await store.advisor.setSession('chat-1', undefined, route)
    expect(calls.find(call => call.endpoint === 'session/advisor-set')?.payload).toEqual({ dshSessionId: 'chat-1', route })
    expect(store.getSnapshot().advisorSessions['chat-1']).toMatchObject({ enabled: true, sessionEnabled: true, sessionRoute: route, route })
    expect(store.getSnapshot().advisor).toEqual(base)
  })

  it('restores only the model default and preserves the explicit conversation switch', async () => {
    const route = { channel: 'acp' as const, acp: { agentId: 'agent', model: 'chosen' } }
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, recorded: true, sessionEnabled: true, configured: true, sessionRoute: route, route }
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: base } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    await store.advisor.setSession('chat-1', undefined, null)
    expect(store.getSnapshot().advisorSessions['chat-1']).toMatchObject({ enabled: true, recorded: true, sessionEnabled: true, route: { channel: 'native', model: base.model }, configured: true })
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionRoute).toBeUndefined()
  })

  it('keeps independent route and switch writes when their responses arrive out of order', async () => {
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: false, configured: true }
    const route = { channel: 'native' as const, model: { provider: 'other', model: 'chosen' } }
    const releases: Array<(value: { ok: true; value: unknown }) => void> = []
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: base } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') return await new Promise(resolve => { releases.push(resolve) })
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    const picking = store.advisor.setSession('chat-1', undefined, route)
    const enabling = store.advisor.setSession('chat-1', true)
    releases[1]({ ok: true, value: { advisor: { ...state, enabled: true, recorded: true, sessionEnabled: true } } })
    await enabling
    releases[0]({ ok: true, value: { advisor: { ...state, sessionRoute: route, route } } })
    await picking
    expect(store.getSnapshot().advisorSessions['chat-1']).toMatchObject({ enabled: true, sessionEnabled: true, sessionRoute: route, route })
  })

  it('rolls back a failed route write without rolling back a newer successful switch', async () => {
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: false, configured: true, route: { channel: 'native', model: base.model } }
    let failRoute!: (value: { ok: false; error: { code: string; message: string } }) => void
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: base } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set' && (payload as { route?: unknown }).route !== undefined) return await new Promise(resolve => { failRoute = resolve })
      if (endpoint === 'session/advisor-set') return { ok: true, value: { advisor: { ...state, enabled: true, recorded: true, sessionEnabled: true } } }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    const picking = store.advisor.setSession('chat-1', undefined, { channel: 'acp', acp: { agentId: 'a', model: 'b' } })
    const rejected = expect(picking).rejects.toMatchObject({ message: 'disk full' })
    await store.advisor.setSession('chat-1', true)
    failRoute({ ok: false, error: { code: 'persist_failed', message: 'disk full' } })
    await rejected
    expect(store.getSnapshot().advisorSessions['chat-1']).toMatchObject({ enabled: true, sessionEnabled: true, route: state.route })
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionRoute).toBeUndefined()
  })

  it('preserves a newer review snapshot when a route write rolls back', async () => {
    let state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, configured: true, route: { channel: 'native', model: base.model } }
    let rejectWrite!: (value: { ok: false; error: { code: string; message: string } }) => void
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: base } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') return await new Promise(resolve => { rejectWrite = resolve })
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    const writing = store.advisor.setSession('chat-1', undefined, { channel: 'acp' })
    const rejected = expect(writing).rejects.toMatchObject({ message: 'disk full' })
    state = { ...state, review: { reviewId: 'latest', startedAt: 20, phase: 'mid', trigger: 'step-cadence', step: 10 } }
    await store.advisor.loadSession('chat-1', true)
    rejectWrite({ ok: false, error: { code: 'persist_failed', message: 'disk full' } })
    await rejected
    expect(store.getSnapshot().advisorSessions['chat-1']?.review?.reviewId).toBe('latest')
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionRoute).toBeUndefined()
    expect(store.getSnapshot().advisorSessions['chat-1']?.route).toEqual(state.route)
  })

  it('caches per-session state and writes the session switch through session/advisor-set', async () => {
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, configured: true }
    const { store, calls } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') {
        const enabled = (payload as { enabled: boolean }).enabled
        return { ok: true, value: { advisor: { ...state, enabled, recorded: true } } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    expect(store.getSnapshot().advisorSessions['chat-1']).toEqual(state)
    await store.advisor.setSession('chat-1', false)
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(false)
    expect(calls.filter(entry => entry.endpoint === 'session/advisor')).toHaveLength(1)
    // A second load for the same session hits the cache.
    await store.advisor.loadSession('chat-1')
    expect(calls.filter(entry => entry.endpoint === 'session/advisor')).toHaveLength(1)
  })

  it('applies a settings refresh after an earlier settings write completed', async () => {
    let hostState: AcpAdvisorSettings = structuredClone(base)
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: hostState } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as { enabled?: boolean }
        if (patch.enabled !== undefined) hostState = { ...hostState, enabled: patch.enabled }
        return { ok: true, value: { advisor: hostState } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.setSettings({ enabled: false })
    expect(store.getSnapshot().advisor?.enabled).toBe(false)
    // Another window changed the host settings; the refresh after the write
    // must still land instead of being discarded forever.
    hostState = { ...hostState, enabled: true, reviewEverySteps: 17 }
    await store.advisor.refresh()
    expect(store.getSnapshot().advisor).toMatchObject({ enabled: true, reviewEverySteps: 17 })
  })

  it('applies a refresh started while an earlier settings write was still in flight', async () => {
    let releaseWrite!: (value: { ok: true; value: unknown }) => void
    let releaseRead!: (value: { ok: true; value: unknown }) => void
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor-set') return await new Promise(resolve => { releaseWrite = resolve })
      if (endpoint === 'ui/advisor') return await new Promise(resolve => { releaseRead = resolve })
      return { ok: true, value: {} }
    })
    const writing = store.advisor.setSettings({ enabled: false })
    const reading = store.advisor.refresh()
    const snapshot = { ...base, enabled: false, reviewEverySteps: 21 }
    releaseRead({ ok: true, value: { advisor: snapshot } })
    await reading
    releaseWrite({ ok: true, value: { advisor: snapshot } })
    await writing
    expect(store.getSnapshot().advisor).toMatchObject({ enabled: false, reviewEverySteps: 21 })
  })

  it('applies a forced session reload after an earlier switch write completed', async () => {
    let hostState: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, configured: true }
    const { store, calls } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: hostState } }
      if (endpoint === 'session/advisor-set') {
        const enabled = (payload as { enabled: boolean | null }).enabled
        hostState = enabled === null
          ? { ...hostState, enabled: true }
          : { ...hostState, enabled, recorded: true, sessionEnabled: enabled }
        return { ok: true, value: { advisor: hostState } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    await store.advisor.setSession('chat-1', false)
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(false)
    // A new review pending confirmation arrives after the switch; the forced
    // reload must replace the cached snapshot instead of being dropped.
    hostState = {
      ...hostState,
      activity: [{
        id: 'act-1', reviewId: '7', sessionId: 'chat-1', at: 100,
        outcome: 'advice', durationMs: 5, phase: 'final', trigger: 'tool-cadence',
        sessionKind: 'ntr', delivery: 'pending_confirmation', advice: 'Check the count.',
      }],
    }
    await store.advisor.loadSession('chat-1', true)
    expect(calls.filter(entry => entry.endpoint === 'session/advisor')).toHaveLength(2)
    expect(store.getSnapshot().advisorSessions['chat-1']?.activity).toHaveLength(1)
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(false)
  })

  it('lets a forced session reload supersede an in-flight read', async () => {
    let releaseFirst!: (value: { ok: true; value: unknown }) => void
    let releaseSecond!: (value: { ok: true; value: unknown }) => void
    let reads = 0
    const { store, calls } = makeStore(async endpoint => {
      if (endpoint !== 'session/advisor') return { ok: true, value: {} }
      reads += 1
      if (reads === 1) return await new Promise(resolve => { releaseFirst = resolve })
      return await new Promise(resolve => { releaseSecond = resolve })
    })
    const first = store.advisor.loadSession('chat-1')
    const second = store.advisor.loadSession('chat-1', true)
    await Promise.resolve()
    expect(calls.filter(entry => entry.endpoint === 'session/advisor')).toHaveLength(2)
    releaseSecond({ ok: true, value: { advisor: { eligible: true, visible: true, enabled: false, configured: true } } })
    await second
    releaseFirst({ ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true } } })
    await first
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(false)
  })

  it('clears the in-flight load lock when a review action supersedes the read', async () => {
    let releaseLoad!: (value: { ok: true; value: unknown }) => void
    let loads = 0
    const { store, calls } = makeStore(async endpoint => {
      if (endpoint === 'session/advisor') {
        loads += 1
        if (loads === 1) return await new Promise(resolve => { releaseLoad = resolve })
        return { ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, configured: true } } }
      }
      if (endpoint === 'session/advisor-stop') return { ok: true, value: {} }
      return { ok: true, value: {} }
    })
    const loading = store.advisor.loadSession('chat-1')
    await store.advisor.stopReview('chat-1')
    releaseLoad({ ok: true, value: { advisor: { eligible: true, visible: true, enabled: false, configured: true } } })
    await loading
    await store.advisor.loadSession('chat-1')
    expect(calls.filter(entry => entry.endpoint === 'session/advisor')).toHaveLength(2)
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(true)
  })

  it('rolls back a failed settings write to the refreshed host value', async () => {
    let hostState: AcpAdvisorSettings = structuredClone(base)
    let failNext = false
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: hostState } }
      if (endpoint === 'ui/advisor-set') {
        if (failNext) return { ok: false, error: { code: 'persist_failed', message: 'no disk' } }
        const patch = payload as { enabled?: boolean }
        if (patch.enabled !== undefined) hostState = { ...hostState, enabled: patch.enabled }
        return { ok: true, value: { advisor: hostState } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.setSettings({ enabled: true })
    // Another window turned the advisor off; refresh adopts that snapshot.
    hostState = { ...hostState, enabled: false }
    await store.advisor.refresh()
    expect(store.getSnapshot().advisor?.enabled).toBe(false)
    // A later failed write rolls back to the refreshed value, not the stale
    // value confirmed by the earlier successful write.
    failNext = true
    await store.advisor.setSettings({ enabled: true })
    expect(store.getSnapshot().advisor?.enabled).toBe(false)
  })

  it('rolls back a failed session switch to the reloaded host value', async () => {
    let hostState: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, configured: true }
    let failNext = false
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: hostState } }
      if (endpoint === 'session/advisor-set') {
        if (failNext) return { ok: false, error: { code: 'persist_failed', message: 'no disk' } }
        const enabled = (payload as { enabled: boolean | null }).enabled
        hostState = enabled === null
          ? { ...hostState, enabled: true, recorded: true, sessionEnabled: true }
          : { ...hostState, enabled, recorded: true, sessionEnabled: enabled }
        return { ok: true, value: { advisor: hostState } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    await store.advisor.setSession('chat-1', false)
    // Another window switched it back on; the forced reload adopts that.
    hostState = { ...hostState, enabled: true, recorded: true, sessionEnabled: true }
    await store.advisor.loadSession('chat-1', true)
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(true)
    failNext = true
    await expect(store.advisor.setSession('chat-1', false)).rejects.toMatchObject({ message: 'no disk' })
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(true)
  })

  it('does not let an older session read overwrite a newer switch', async () => {
    let releaseRead!: (value: { ok: true; value: unknown }) => void
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'session/advisor') return await new Promise(resolve => { releaseRead = resolve })
      if (endpoint === 'session/advisor-set') return { ok: true, value: { advisor: { eligible: true, visible: true, enabled: (payload as { enabled: boolean }).enabled, sessionEnabled: (payload as { enabled: boolean }).enabled, recorded: true, configured: true } } }
      return { ok: true, value: {} }
    })
    const reading = store.advisor.loadSession('chat-1', true)
    await store.advisor.setSession('chat-1', false)
    releaseRead({ ok: true, value: { advisor: { eligible: true, visible: true, enabled: true, recorded: true, configured: true } } })
    await reading
    expect(store.getSnapshot().advisorSessions['chat-1']?.enabled).toBe(false)
  })

  it('does not let an older settings refresh overwrite a pending change', async () => {
    let releaseRead!: (value: { ok: true; value: unknown }) => void
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor') return await new Promise(resolve => { releaseRead = resolve })
      if (endpoint === 'ui/advisor-set') return { ok: true, value: { advisor: { ...base, enabled: false } } }
      return { ok: true, value: {} }
    })
    const reading = store.advisor.refresh()
    await store.advisor.setSettings({ enabled: false })
    releaseRead({ ok: true, value: { advisor: base } })
    await reading
    expect(store.getSnapshot().advisor?.enabled).toBe(false)
  })

  it('adopts a host-cleared global reasoningEffort when a model or channel write drops an unsupported level', async () => {
    let hostState: AcpAdvisorSettings = { ...structuredClone(base), reasoningEffort: 'max' }
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: hostState } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as { model?: { provider: string; model: string } }
        hostState = { ...structuredClone(hostState), ...(patch.model === undefined ? {} : { model: patch.model }) }
        delete hostState.reasoningEffort
        return { ok: true, value: { advisor: hostState } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    expect(store.getSnapshot().advisor?.reasoningEffort).toBe('max')
    await store.advisor.setSettings({ model: { provider: 'p', model: 'no-max' } })
    expect(store.getSnapshot().advisor?.model).toEqual({ provider: 'p', model: 'no-max' })
    expect(store.getSnapshot().advisor?.reasoningEffort).toBeUndefined()
  })

  it('does not let a stale route write overwrite a newer reasoningEffort write', async () => {
    let releaseModel!: (value: { ok: true; value: unknown }) => void
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: { ...base, reasoningEffort: 'max' } } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as { model?: { provider: string; model: string }; reasoningEffort?: string }
        if (patch.model !== undefined) return await new Promise(resolve => { releaseModel = resolve })
        return { ok: true, value: { advisor: { ...base, model: { provider: 'p', model: 'no-max' }, reasoningEffort: patch.reasoningEffort } } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    const slowRoute = store.advisor.setSettings({ model: { provider: 'p', model: 'no-max' } })
    await store.advisor.setSettings({ reasoningEffort: 'xhigh' })
    releaseModel({ ok: true, value: { advisor: { ...base, model: { provider: 'p', model: 'no-max' } } } })
    await slowRoute
    expect(store.getSnapshot().advisor?.reasoningEffort).toBe('xhigh')
  })

  it('does not let an unrelated or out-of-order write overwrite a pending reasoningEffort write', async () => {
    let releaseEffort!: (value: { ok: true; value: unknown }) => void
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: { ...base, reasoningEffort: 'max' } } }
      if (endpoint === 'ui/advisor-set') {
        const patch = payload as { enabled?: boolean; reasoningEffort?: string }
        if (patch.reasoningEffort !== undefined) return await new Promise(resolve => { releaseEffort = resolve })
        // Fast unrelated write completes while effort write is still pending.
        return { ok: true, value: { advisor: { ...base, enabled: patch.enabled ?? true, reasoningEffort: 'max' } } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    const slowEffort = store.advisor.setSettings({ reasoningEffort: 'high' })
    await store.advisor.setSettings({ enabled: false })
    expect(store.getSnapshot().advisor?.reasoningEffort).toBe('high')
    releaseEffort({ ok: true, value: { advisor: { ...base, enabled: false, reasoningEffort: 'high' } } })
    await slowEffort
    expect(store.getSnapshot().advisor?.reasoningEffort).toBe('high')
  })

  it('does not let a route write clobber an older pending session effort write', async () => {
    let releaseEffort!: (value: { ok: true; value: unknown }) => void
    const state: AcpAdvisorSessionState = {
      eligible: true,
      visible: true,
      enabled: true,
      configured: true,
      sessionRoute: { channel: 'native', model: { provider: 'p', model: 'm1' } },
      route: { channel: 'native', model: { provider: 'p', model: 'm1' } },
    }
    const nextRoute = { channel: 'native' as const, model: { provider: 'p', model: 'm2' } }
    const { store } = makeStore(async (endpoint, payload) => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: base } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') {
        const body = payload as { route?: AcpAdvisorSessionRoute; reasoningEffort?: string }
        if (body.reasoningEffort !== undefined) return await new Promise(resolve => { releaseEffort = resolve })
        return { ok: true, value: { advisor: { ...state, sessionRoute: nextRoute, route: nextRoute } } }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    const slowEffort = store.advisor.setSession('chat-1', undefined, undefined, 'high')
    await store.advisor.setSession('chat-1', undefined, nextRoute)
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionEffort).toBe('high')
    releaseEffort({
      ok: true,
      value: { advisor: { ...state, sessionRoute: nextRoute, route: nextRoute, sessionEffort: 'high', reasoningEffort: 'high' } },
    })
    await slowEffort
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionEffort).toBe('high')
  })

  it('adopts a host-cleared sessionEffort when a route write drops an unsupported level', async () => {
    const state: AcpAdvisorSessionState = {
      eligible: true,
      visible: true,
      enabled: true,
      configured: true,
      sessionRoute: { channel: 'acp', acp: { agentId: 'cb', model: 'm-max' } },
      route: { channel: 'acp', acp: { agentId: 'cb', model: 'm-max' } },
      sessionEffort: 'max',
      reasoningEffort: 'max',
    }
    const nextRoute = { channel: 'native' as const, model: { provider: 'p', model: 'm-no-max' } }
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: { ...base, reasoningEffort: 'xhigh' } } }
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') {
        return {
          ok: true,
          value: {
            advisor: {
              ...state,
              sessionRoute: nextRoute,
              route: nextRoute,
              sessionEffort: undefined,
              reasoningEffort: 'xhigh',
            },
          },
        }
      }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.loadSession('chat-1')
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionEffort).toBe('max')
    await store.advisor.setSession('chat-1', undefined, nextRoute)
    expect(store.getSnapshot().advisorSessions['chat-1']?.sessionEffort).toBeUndefined()
    expect(store.getSnapshot().advisorSessions['chat-1']?.reasoningEffort).toBe('xhigh')
  })

  it('rolls back and rejects when the session switch write fails', async () => {
    const state: AcpAdvisorSessionState = { eligible: true, visible: true, enabled: true, configured: true }
    const { store } = makeStore(async (endpoint) => {
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'session/advisor-set') return { ok: false, error: { code: 'persist_failed', message: 'no disk' } }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    await expect(store.advisor.setSession('chat-1', false)).rejects.toMatchObject({ message: 'no disk' })
    expect(store.getSnapshot().advisorSessions['chat-1']).toEqual(state)
    expect(store.getSnapshot().notice).toBe('no disk')
  })

  it('re-reads the staged session on resync so a review ended during an outage does not stick', async () => {
    let state: AcpAdvisorSessionState = {
      eligible: true,
      visible: true,
      enabled: true,
      configured: true,
      review: { reviewId: 'r1', startedAt: 10, phase: 'mid', trigger: 'step-cadence' },
    }
    const { store, calls } = makeStore(async (endpoint) => {
      if (endpoint === 'session/advisor') return { ok: true, value: { advisor: state } }
      if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
      if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
      if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
      return { ok: true, value: {} }
    })
    await store.advisor.loadSession('chat-1')
    store.noteStagedSession({ sessionId: 'chat-1', isAcp: false })
    expect(store.getSnapshot().advisorSessions['chat-1']?.review?.reviewId).toBe('r1')

    state = { eligible: true, visible: true, enabled: true, configured: true }
    await store.resync()
    await expect.poll(() => store.getSnapshot().advisorSessions['chat-1']?.review).toBeUndefined()
    expect(calls.filter(call => call.endpoint === 'session/advisor').at(-1)?.payload).toEqual({ dshSessionId: 'chat-1' })
  })

  it('guards refreshPresets against out-of-order responses and falls back on first failure', async () => {
    let releaseFirst!: (value: { ok: true; value: unknown }) => void
    let callCount = 0
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor-presets') {
        callCount += 1
        if (callCount === 1) return await new Promise(resolve => { releaseFirst = resolve })
        return { ok: true, value: { readable: true, presets: [{ id: 'fresh', name: 'Fresh' }] } }
      }
      return { ok: true, value: {} }
    })
    const first = store.advisor.refreshPresets()
    const second = store.advisor.refreshPresets()
    await second
    releaseFirst({ ok: true, value: { readable: true, presets: [{ id: 'stale', name: 'Stale' }] } })
    await first
    expect(store.getSnapshot().advisorPresets).toEqual([{ id: 'fresh', name: 'Fresh' }])
    expect(store.getSnapshot().advisorPresetsReadable).toBe(true)

    const failing = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor-presets') return { ok: false, error: { code: 'unsupported', message: 'nope' } }
      return { ok: true, value: {} }
    })
    await failing.store.advisor.refreshPresets()
    expect(failing.store.getSnapshot().advisorPresets).toEqual([])
    expect(failing.store.getSnapshot().advisorPresetsReadable).toBe(false)
  })

  it('rolls back visiblePresets on write failure', async () => {
    const initial = { ...base, visiblePresets: ['standard'] }
    const { store } = makeStore(async endpoint => {
      if (endpoint === 'ui/advisor') return { ok: true, value: { advisor: initial } }
      if (endpoint === 'ui/advisor-set') return { ok: false, error: { code: 'persist_failed', message: 'disk full' } }
      return { ok: true, value: {} }
    })
    await store.advisor.refresh()
    await store.advisor.setSettings({ visiblePresets: null })
    expect(store.getSnapshot().advisor?.visiblePresets).toEqual(['standard'])
    await store.advisor.setSettings({ visiblePresets: [] })
    expect(store.getSnapshot().advisor?.visiblePresets).toEqual(['standard'])
  })
})
