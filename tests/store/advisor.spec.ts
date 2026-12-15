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
})
