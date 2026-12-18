/**
 * Advisor reasoning-effort reconciliation specs: verify that switching channel,
 * ACP agent, or model keeps an existing reasoning effort only when the target
 * model advertises it, and clears unsupported or unknown levels on both
 * per-session and global settings writes.
 */
import { describe, expect, it } from 'vitest'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost, AdvisorLlmLike, AdvisorSessionLike } from '../src/bridge.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type {
  AcpAdvisorSessionConfig,
  AcpAdvisorSessionPatch,
  AcpAdvisorSettings,
} from '../src/protocol.ts'

function makeSession(id: string): AdvisorSessionLike {
  return {
    id,
    header: {},
    snapshotEvents: () => [],
    deriveMessages: () => [],
  }
}

function makeLlm(info: Record<string, { efforts?: string[] }>): AdvisorLlmLike {
  return {
    async resolveModelInfo(provider, model) {
      const entry = info[`${provider}/${model}`]
      if (entry === undefined) return {}
      return entry.efforts === undefined
        ? {}
        : { reasoning: { efforts: entry.efforts.map(id => ({ id })) } }
    },
    async *stream() {
      // Unused by config reconciliation specs.
    },
  }
}

function makeHarness(options: {
  settings?: Partial<AcpAdvisorSettings>
  llm?: AdvisorLlmLike
  acp?: AcpAdvisorHost['acp']
  sessions?: Map<string, AdvisorSessionLike>
}) {
  const settings: AcpAdvisorSettings = {
    ...DEFAULT_ADVISOR_SETTINGS,
    enabled: true,
    mode: 'proactive',
    model: { provider: 'p1', model: 'm-no-max' },
    nativeDefaultEnabled: true,
    reviewEverySteps: 3,
    ...options.settings,
  }
  const hub = new EventHub()
  const records: AcpAdvisorSessionPatch[] = []
  let stored: AcpAdvisorSessionConfig | undefined
  const sessions = options.sessions ?? new Map<string, AdvisorSessionLike>()
  const host: AcpAdvisorHost = {
    hub,
    settings: () => settings,
    getLlm: () => options.llm,
    onEvent: () => () => {},
    sessions: () => ({ get: id => sessions.get(id) }),
    ...(options.acp === undefined ? {} : { acp: options.acp }),
    record: {
      read: async () => (stored === undefined ? {} : structuredClone(stored)),
      append: async (_session, patch) => {
        records.push(structuredClone(patch))
        const next: AcpAdvisorSessionConfig = stored === undefined ? {} : structuredClone(stored)
        if (patch.enabled !== undefined) {
          if (patch.enabled === null) delete next.enabled
          else next.enabled = patch.enabled
        }
        if (patch.route !== undefined) {
          if (patch.route === null) delete next.route
          else next.route = structuredClone(patch.route)
        }
        if (patch.reasoningEffort !== undefined) {
          if (patch.reasoningEffort === null) delete next.reasoningEffort
          else next.reasoningEffort = patch.reasoningEffort
        }
        stored = next
        return true
      },
    },
  }
  const service = new AcpAdvisorService(host)
  return { service, records, settings, dispose: () => service.dispose() }
}

describe('AcpAdvisorService reasoning-effort reconciliation on route changes', () => {
  it('clears an unsupported session effort when switching models or channels and keeps a supported one', async () => {
    const session = makeSession('effort-switch')
    const llm = makeLlm({
      'p1/m-max': { efforts: ['low', 'medium', 'high', 'max'] },
      'p1/m-no-max': { efforts: ['low', 'medium', 'high', 'xhigh'] },
      'p1/m-also-max': { efforts: ['low', 'high', 'max'] },
      'p1/m-none': { efforts: [] },
    })
    const acpPort = {
      modelReasoning: (agentId: string, modelValue?: string) => {
        if (agentId === 'cb' && modelValue === 'cb-max') return { efforts: [{ id: 'low' }, { id: 'max' }] }
        if (agentId === 'cb' && modelValue === 'cb-basic') return { efforts: [{ id: 'low' }, { id: 'high' }] }
        if (agentId === 'cb' && modelValue === 'cb-none') return null
        return undefined
      },
    } as NonNullable<AcpAdvisorHost['acp']>
    const harness = makeHarness({
      llm,
      acp: acpPort,
      settings: { model: { provider: 'p1', model: 'm-no-max' }, reasoningEffort: 'xhigh' },
      sessions: new Map([['effort-switch', session]]),
    })

    // Start on an ACP model that supports `max`.
    await harness.service.setSession('effort-switch', true, { channel: 'acp', acp: { agentId: 'cb', model: 'cb-max' } }, 'max')
    expect(await harness.service.sessionState('effort-switch')).toMatchObject({ sessionEffort: 'max', reasoningEffort: 'max' })

    // Switching to another model that ALSO supports `max` preserves the session override.
    await harness.service.setSession('effort-switch', undefined, { channel: 'native', model: { provider: 'p1', model: 'm-also-max' } })
    expect(await harness.service.sessionState('effort-switch')).toMatchObject({ sessionEffort: 'max', reasoningEffort: 'max' })
    expect(harness.records[harness.records.length - 1]).toEqual({
      route: { channel: 'native', model: { provider: 'p1', model: 'm-also-max' } },
    })

    // Switching to a native model without `max` clears the session override (falls back to global `xhigh`).
    await harness.service.setSession('effort-switch', undefined, { channel: 'native', model: { provider: 'p1', model: 'm-no-max' } })
    const afterNativeSwitch = await harness.service.sessionState('effort-switch')
    expect(afterNativeSwitch?.sessionEffort).toBeUndefined()
    expect(afterNativeSwitch?.reasoningEffort).toBe('xhigh')
    expect(harness.records[harness.records.length - 1]).toEqual({
      route: { channel: 'native', model: { provider: 'p1', model: 'm-no-max' } },
      reasoningEffort: null,
    })

    // Set `max` again on `m-max`, then switch to an ACP model that does not support `max`.
    await harness.service.setSession('effort-switch', undefined, { channel: 'native', model: { provider: 'p1', model: 'm-max' } }, 'max')
    expect((await harness.service.sessionState('effort-switch'))?.sessionEffort).toBe('max')
    await harness.service.setSession('effort-switch', undefined, { channel: 'acp', acp: { agentId: 'cb', model: 'cb-basic' } })
    const afterAcpSwitch = await harness.service.sessionState('effort-switch')
    expect(afterAcpSwitch?.sessionEffort).toBeUndefined()
    expect(harness.records[harness.records.length - 1]).toEqual({
      route: { channel: 'acp', acp: { agentId: 'cb', model: 'cb-basic' } },
      reasoningEffort: null,
    })

    // Switching to an unprobed / no-effort ACP model clears the override too.
    await harness.service.setSession('effort-switch', undefined, { channel: 'native', model: { provider: 'p1', model: 'm-max' } }, 'max')
    await harness.service.setSession('effort-switch', undefined, { channel: 'acp', acp: { agentId: 'cb', model: 'cb-unprobed' } })
    expect((await harness.service.sessionState('effort-switch'))?.sessionEffort).toBeUndefined()

    // Switching to an ACP channel without picking a model yet clears the override.
    await harness.service.setSession('effort-switch', undefined, { channel: 'native', model: { provider: 'p1', model: 'm-max' } }, 'max')
    await harness.service.setSession('effort-switch', undefined, { channel: 'acp', acp: { agentId: 'cb' } })
    expect((await harness.service.sessionState('effort-switch'))?.sessionEffort).toBeUndefined()

    // Restoring follow-global (`route: null`) onto a global model that does not support the old override clears it too.
    await harness.service.setSession('effort-switch', undefined, { channel: 'native', model: { provider: 'p1', model: 'm-max' } }, 'max')
    await harness.service.setSession('effort-switch', undefined, null)
    const afterFollowGlobal = await harness.service.sessionState('effort-switch')
    expect(afterFollowGlobal?.sessionRoute).toBeUndefined()
    expect(afterFollowGlobal?.sessionEffort).toBeUndefined()
    expect(afterFollowGlobal?.reasoningEffort).toBe('xhigh')
    harness.dispose()
  })

  it('sanitizes global settings patches by clearing reasoningEffort only when the new route does not offer it', async () => {
    const llm = makeLlm({
      'p1/m-max': { efforts: ['low', 'high', 'max'] },
      'p1/m-no-max': { efforts: ['low', 'high', 'xhigh'] },
    })
    const acpPort = {
      modelReasoning: (agentId: string, modelValue?: string) => (
        agentId === 'cb' && modelValue === 'cb-max'
          ? { efforts: [{ id: 'high' }, { id: 'max' }] }
          : { efforts: [{ id: 'low' }, { id: 'high' }] }
      ),
    } as NonNullable<AcpAdvisorHost['acp']>
    const harness = makeHarness({
      llm,
      acp: acpPort,
      settings: {
        channel: 'native',
        model: { provider: 'p1', model: 'm-max' },
        acp: { agentId: 'cb', model: 'cb-no-max' },
        reasoningEffort: 'max',
      },
    })

    // Switching native model to one without `max` clears `reasoningEffort`.
    expect(await harness.service.sanitizeSettingsPatch({ model: { provider: 'p1', model: 'm-no-max' } }))
      .toEqual({ model: { provider: 'p1', model: 'm-no-max' }, reasoningEffort: null })
    // Clearing the model clears `reasoningEffort`.
    expect(await harness.service.sanitizeSettingsPatch({ model: null }))
      .toEqual({ model: null, reasoningEffort: null })
    // Switching channel to ACP whose saved model lacks `max` clears `reasoningEffort`.
    expect(await harness.service.sanitizeSettingsPatch({ channel: 'acp' }))
      .toEqual({ channel: 'acp', reasoningEffort: null })
    // Switching channel + ACP model to one that DOES support `max` keeps `reasoningEffort`.
    expect(await harness.service.sanitizeSettingsPatch({ channel: 'acp', acp: { agentId: 'cb', model: 'cb-max' } }))
      .toEqual({ channel: 'acp', acp: { agentId: 'cb', model: 'cb-max' } })
    // Editing the inactive channel's model leaves the active route and effort untouched.
    expect(await harness.service.sanitizeSettingsPatch({ acp: { agentId: 'cb', model: 'cb-other' } }))
      .toEqual({ acp: { agentId: 'cb', model: 'cb-other' } })
    // Explicit reasoningEffort in the same patch is never overridden.
    expect(await harness.service.sanitizeSettingsPatch({ model: { provider: 'p1', model: 'm-no-max' }, reasoningEffort: 'xhigh' }))
      .toEqual({ model: { provider: 'p1', model: 'm-no-max' }, reasoningEffort: 'xhigh' })
    harness.dispose()
  })
})
