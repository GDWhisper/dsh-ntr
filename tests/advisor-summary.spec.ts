// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { advisorAcpChoices, advisorControlState, advisorChannelSummary } from '../src/client/advisor-summary-view.ts'
import type {
  AcpAdvisorSessionState,
  AcpAdvisorSettings,
  AgentCatalogResult,
  AgentView,
} from '../src/protocol.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'

const BASE_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  model: { provider: 'p', model: 'm' },
  showNativeControl: true,
}

const ON_DEFAULT: AcpAdvisorSettings = { ...BASE_SETTINGS, nativeDefaultEnabled: true }
const OFF_DEFAULT: AcpAdvisorSettings = { ...BASE_SETTINGS, nativeDefaultEnabled: false }
const NO_MODEL_SETTINGS: AcpAdvisorSettings = {
  ...DEFAULT_ADVISOR_SETTINGS,
  enabled: true,
  showNativeControl: true,
}

function session(overrides: Partial<AcpAdvisorSessionState> = {}): AcpAdvisorSessionState {
  return { eligible: true, visible: true, enabled: true, configured: true, ...overrides }
}

describe('advisorControlState', () => {
  it('resolves configured from the session route rather than the global model', () => {
    const noModel: AcpAdvisorSettings = { ...NO_MODEL_SETTINGS, nativeDefaultEnabled: false }
    expect(advisorControlState(session({ enabled: true, recorded: true, sessionEnabled: true, configured: false }), noModel)).toEqual({
      configured: false, masterEnabled: true, enabled: true, status: 'unconfigured',
    })
    expect(advisorControlState(
      session({
        enabled: true,
        recorded: true,
        sessionEnabled: true,
        configured: true,
        sessionRoute: { channel: 'native', model: { provider: 'a', model: 'b' } },
      }),
      noModel,
    )).toEqual({ configured: true, masterEnabled: true, enabled: true, status: 'on' })
    expect(advisorControlState(
      session({ enabled: true, recorded: true, sessionEnabled: true, configured: true }),
      noModel,
    ).status).toBe('unconfigured')
    // Live settings win over the cached session answer; without live settings
    // the cached master flag decides hidden.
    expect(advisorControlState(session({ masterEnabled: false }), undefined).status).toBe('hidden')
    expect(advisorControlState(session({ masterEnabled: false }), OFF_DEFAULT).status).toBe('off')
    expect(advisorControlState(session({ masterEnabled: false }), { ...ON_DEFAULT, enabled: false }).status).toBe('hidden')
    expect(advisorControlState(session({ preset: 'minimal', visible: true }), { ...ON_DEFAULT, visiblePresets: ['standard', 'acp'] }).status).toBe('hidden')
    expect(advisorControlState(session({ preset: 'standard', visible: false }), { ...ON_DEFAULT, visiblePresets: ['standard'] }).status).toBe('on')
  })
})

describe('advisorChannelSummary', () => {
  const label = (zh: string): string => zh

  it('summarizes the native channel with a loaded model name and fallback count', () => {
    const summary = advisorChannelSummary(
      label,
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        model: { provider: 'p', model: 'm' },
        fallbacks: [{ provider: 'p2', model: 'm2' }],
      },
      {
        agents: [],
        seatCatalogs: {},
        advisorModels: [
          { provider: 'p', model: 'm', name: 'Model M' },
          { provider: 'p2', model: 'm2', name: 'Model M2' },
        ],
      },
    )
    expect(summary).toEqual({ channel: '原生模型', model: 'Model M', fallback: '另有 1 个兜底' })
  })

  it('marks a native model and fallbacks missing from a loaded catalog as stale', () => {
    const summary = advisorChannelSummary(
      label,
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        model: { provider: 'gone', model: 'lost' },
        fallbacks: [
          { provider: 'p2', model: 'm2' },
          { provider: 'gone2', model: 'lost2' },
        ],
      },
      {
        agents: [],
        seatCatalogs: {},
        advisorModels: [{ provider: 'p2', model: 'm2', name: 'Model M2' }],
      },
    )
    expect(summary).toEqual({
      channel: '原生模型',
      model: 'gone / lost',
      fallback: '另有 2 个兜底',
      stale: true,
      staleFallbacks: 1,
    })
    // An unread or incomplete catalog is no staleness evidence: the saved ref stays plain.
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'gone', model: 'lost' } },
      { agents: [], seatCatalogs: {}, advisorModels: undefined },
    )).toEqual({ channel: '原生模型', model: 'gone / lost' })
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'gone', model: 'lost' } },
      {
        agents: [],
        seatCatalogs: {},
        advisorModels: [{ provider: 'p2', model: 'm2', name: 'Model M2' }],
        advisorModelsComplete: false,
      },
    )).toEqual({ channel: '原生模型', model: 'gone / lost' })
  })

  it('summarizes the ACP channel with the agent title, catalog variant name and description', () => {
    const agent = { id: 'cb', title: 'CodeBuddy' } as AgentView
    const catalog = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [{ id: 'cb@m1', name: 'DeepSeek V3', description: 'x0.29 credits' }],
      probed: true,
      updatedAt: 1,
    } as AgentCatalogResult
    const summary = advisorChannelSummary(
      label,
      {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        channel: 'acp',
        acp: { agentId: 'cb', model: 'm1' },
        acpFallbacks: [{ agentId: 'cb2', model: 'm2' }],
      },
      { agents: [agent], seatCatalogs: { cb: catalog }, advisorModels: [] },
    )
    expect(summary).toEqual({ channel: 'ACP · CodeBuddy', model: 'DeepSeek V3 · x0.29 credits', fallback: '另有 1 个兜底' })
  })

  it('projects each ACP choice once, trimming descriptions and dropping blanks', () => {
    const catalog = {
      agentId: 'cb',
      title: 'CodeBuddy',
      base: { id: 'cb', name: 'CodeBuddy' },
      variants: [
        { id: 'cb@hy4flash', name: 'Hy4 flash', description: ' x0.03 credits ' },
        { id: 'cb@hy4flash', name: 'Hy4 flash', description: 'x9 credits' },
        { id: 'cb@hy4free', name: 'Hy4 flash', description: '  ' },
        { id: 'cb@plain', name: 'Plain' },
      ],
      probed: true,
    } as AgentCatalogResult
    expect(advisorAcpChoices(catalog)).toEqual([
      { model: 'hy4flash', label: 'Hy4 flash', detail: 'x0.03 credits' },
      { model: 'hy4free', label: 'Hy4 flash' },
      { model: 'plain', label: 'Plain' },
    ])
  })

  it('falls back to raw IDs when catalogs are not loaded and handles partial selections', () => {
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, model: { provider: 'p', model: 'm' } },
      { agents: [], seatCatalogs: {}, advisorModels: undefined },
    )).toEqual({ channel: '原生模型', model: 'p / m' })
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, channel: 'acp', acp: { agentId: 'cb', model: 'm1' } },
      { agents: [], seatCatalogs: {}, advisorModels: [] },
    )).toEqual({ channel: 'ACP · cb', model: 'm1' })
    expect(advisorChannelSummary(
      label,
      { ...DEFAULT_ADVISOR_SETTINGS, enabled: true, channel: 'acp', acp: { agentId: 'cb' } },
      { agents: [], seatCatalogs: {}, advisorModels: [] },
    )).toEqual({ channel: 'ACP · cb' })
  })
})
