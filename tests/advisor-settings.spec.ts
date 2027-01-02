/**
 * Advisor settings at the settings-service layer: patch merge, strict persist
 * rollback, persisted payload shape and tolerant boot load.
 */
import { describe, expect, it } from 'vitest'
import { SettingsService, type SettingsHost } from '../src/bridge/settings-service.ts'
import { DEFAULT_TUNING } from '../src/bridge/tuning.ts'
import type { BridgeTuning } from '../src/bridge/types.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'

function fakeHost() {
  const calls = { strict: 0 }
  let tuning: Required<BridgeTuning> = { ...DEFAULT_TUNING }
  let failStrict = false
  const host: SettingsHost = {
    hasAgent: () => true,
    bridges: () => [],
    currentTuning: () => tuning,
    replaceTuning: next => { tuning = next },
    persistAgents: () => {},
    persistAgentsStrict: () => {
      calls.strict += 1
      if (failStrict) throw new Error('disk full')
    },
  }
  return { host, calls, setFailStrict: (value: boolean) => { failStrict = value } }
}

describe('advisor settings (settings layer)', () => {
  it('starts from the documented defaults and merges partial patches', async () => {
    const { host, calls } = fakeHost()
    const settings = new SettingsService(host)
    expect(settings.advisorSettings()).toEqual(DEFAULT_ADVISOR_SETTINGS)
    await settings.setAdvisorSettings({ enabled: true, model: { provider: 'p', model: 'm' }, reviewEverySteps: 12, reviewEveryToolCalls: 14 })
    expect(settings.advisorSettings()).toMatchObject({
      enabled: true,
      model: { provider: 'p', model: 'm' },
      reviewEverySteps: 12,
      reviewEveryToolCalls: 14,
      timeoutMs: 300_000,
      deliveryReview: true,
      interventionMode: 'strict',
    })
    await settings.setAdvisorSettings({ reasoningEffort: 'high', fallbacks: [{ provider: 'p', model: 'f' }] })
    expect(settings.advisorSettings().reasoningEffort).toBe('high')
    expect(settings.advisorSettings().fallbacks).toEqual([{ provider: 'p', model: 'f' }])
    await settings.setAdvisorSettings({ model: null, reasoningEffort: null })
    expect(settings.advisorSettings().model).toBeUndefined()
    expect(settings.advisorSettings().reasoningEffort).toBeUndefined()
    await settings.setAdvisorSettings({
      channel: 'acp',
      acp: { agentId: 'cb' },
      acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
    })
    expect(settings.advisorSettings()).toMatchObject({
      channel: 'acp',
      acp: { agentId: 'cb' },
      acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
    })
    await settings.setAdvisorSettings({ acp: { agentId: 'cb', model: 'm1' } })
    expect(settings.advisorSettings().acp).toEqual({ agentId: 'cb', model: 'm1' })
    await settings.setAdvisorSettings({ acp: null })
    expect(settings.advisorSettings().acp).toBeUndefined()
    expect(calls.strict).toBe(6)
  })

  it('rolls the override back when the strict persist fails', async () => {
    const { host, calls, setFailStrict } = fakeHost()
    const settings = new SettingsService(host)
    await settings.setAdvisorSettings({ enabled: true })
    expect(settings.advisorSettings().enabled).toBe(true)
    setFailStrict(true)
    await expect(settings.setAdvisorSettings({ enabled: false })).rejects.toThrow('disk full')
    expect(settings.advisorSettings().enabled).toBe(true)
    expect(calls.strict).toBe(2)
  })

  it('omits the advisor block from persisted settings until written, then round-trips', () => {
    const { host } = fakeHost()
    const settings = new SettingsService(host)
    expect(settings.persistedSettings()).not.toHaveProperty('advisor')
    settings.loadPersistedSettings({ advisor: { enabled: true, model: { provider: 'p', model: 'm' }, reviewEverySteps: 25, reviewEveryToolCalls: 15 } })
    expect(settings.advisorSettings()).toMatchObject({
      enabled: true,
      model: { provider: 'p', model: 'm' },
      reviewEverySteps: 25,
      reviewEveryToolCalls: 15,
      timeoutMs: DEFAULT_ADVISOR_SETTINGS.timeoutMs,
    })
    expect(settings.persistedSettings().advisor).toEqual(settings.advisorSettings())
    // Tolerant load: unreadable keys are dropped, absent block returns to defaults.
    settings.loadPersistedSettings({
      advisor: { enabled: 'yes', model: { provider: '', model: 'm' }, reviewEverySteps: 500, reviewEveryToolCalls: 500, timeoutMs: 60_000, interventionMode: 'active' },
    })
    expect(settings.advisorSettings()).toMatchObject({
      enabled: true,
      mode: 'tool',
      reviewEverySteps: 15,
      reviewEveryToolCalls: 20,
      timeoutMs: 60_000,
      interventionMode: 'active',
    })
    expect(settings.advisorSettings().model).toBeUndefined()
    settings.loadPersistedSettings({})
    expect(settings.advisorSettings()).toEqual(DEFAULT_ADVISOR_SETTINGS)
    settings.loadPersistedSettings({
      advisor: {
        channel: 'acp',
        acp: { agentId: 'cb', model: 'm1' },
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
    })
    expect(settings.advisorSettings()).toMatchObject({
      channel: 'acp',
      acp: { agentId: 'cb', model: 'm1' },
      acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
    })
    expect(settings.persistedSettings().advisor?.acpFallbacks).toEqual([{ agentId: 'cb2', model: 'm2' }])
  })

  it('merges, clears, persists and tolerantly loads visiblePresets', async () => {
    const { host } = fakeHost()
    const settings = new SettingsService(host)
    expect(settings.advisorSettings().visiblePresets).toBeUndefined()
    await settings.setAdvisorSettings({ visiblePresets: ['standard', 'acp'] })
    expect(settings.advisorSettings().visiblePresets).toEqual(['standard', 'acp'])
    expect(settings.persistedSettings().advisor?.visiblePresets).toEqual(['standard', 'acp'])
    await settings.setAdvisorSettings({ visiblePresets: [] })
    expect(settings.advisorSettings().visiblePresets).toEqual([])
    await settings.setAdvisorSettings({ visiblePresets: null })
    expect(settings.advisorSettings().visiblePresets).toBeUndefined()
    settings.loadPersistedSettings({ advisor: { enabled: true, visiblePresets: ['chat', 99] } })
    expect(settings.advisorSettings().enabled).toBe(true)
    expect(settings.advisorSettings().visiblePresets).toBeUndefined()
    settings.loadPersistedSettings({ advisor: { visiblePresets: ['minimal'] } })
    expect(settings.advisorSettings().visiblePresets).toEqual(['minimal'])
  })

  it('merges, persists and loads the includeImages switch', async () => {
    const { host } = fakeHost()
    const settings = new SettingsService(host)
    expect(settings.advisorSettings().includeImages).toBe(true)
    await settings.setAdvisorSettings({ includeImages: false })
    expect(settings.advisorSettings().includeImages).toBe(false)
    expect(settings.persistedSettings().advisor?.includeImages).toBe(false)
    await settings.setAdvisorSettings({ includeImages: true })
    expect(settings.advisorSettings().includeImages).toBe(true)
    settings.loadPersistedSettings({ advisor: { includeImages: false } })
    expect(settings.advisorSettings().includeImages).toBe(false)
    settings.loadPersistedSettings({ advisor: { includeImages: 'nope' } })
    expect(settings.advisorSettings()).toEqual(DEFAULT_ADVISOR_SETTINGS)
  })

  it('reads discoverable host presets with default and broken flags', async () => {
    const { host } = fakeHost()
    const settings = new SettingsService(host)
    expect(await settings.presetOptions()).toEqual({ presets: [], readable: false })
    settings.setPresetDefaultReader(() => 'standard')
    settings.setPresetRosterReader(async () => [
      { id: 'standard', name: 'Standard', description: 'Default mode' },
      { id: 'standard', name: 'Duplicate Standard' },
      { id: 'broken-mode', broken: 'missing plugin' },
    ])
    expect(await settings.presetOptions()).toEqual({
      readable: true,
      presets: [
        { id: 'standard', name: 'Standard', description: 'Default mode', isDefault: true },
        { id: 'broken-mode', broken: 'missing plugin' },
      ],
    })
    settings.setPresetRosterReader(async () => { throw new Error('boom') })
    expect(await settings.presetOptions()).toEqual({ presets: [], readable: false })
  })
})
