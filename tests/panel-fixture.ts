import { AcpStore, DEFAULT_KNOWN_PRESETS, type RpcCall } from '../src/client/store.ts'
import type {
  AcpAdvisorModelInfo,
  AcpAdvisorModelOption,
  AcpAdvisorPresetOption,
  AcpAdvisorSettings,
  AcpAdvisorTestResult,
  AcpAgentDef,
  AcpApprovalDeadlines,
  AcpEvent,
  AcpHeroBackdrop,
  AcpPresetStatus,
  AcpTagHalo,
  AgentCatalogResult,
  AgentExposedModelsPayload,
  AgentProbeModelsResult,
  AgentSavePayload,
  AgentInstallResult,
  AgentSessionArchiveDshResult,
  AgentSessionCapsResult,
  AgentSessionDeleteBatchResult,
  AgentSessionDeleteResult,
  AgentSessionListResult,
  AgentTestResult,
  AgentView,
  SaveGateStatus,
  ApprovalDeadlinesSetPayload,
  AcpIdleRelease,
  DetectedAgentInfo,
  IdleReleaseResult,
  PermissionAnswersInput,
  PermissionOutcome,
  PluginBundleReloadState,
  PluginReleaseNotes,
  PluginUpdateState,
  SessionTitlePrefixSetPayload,
  HeroBackdropSetPayload,
  TagHaloSetPayload,
} from '../src/protocol.ts'
import {
  AGENT_TITLE_SHORT_NAMES,
  DEFAULT_HERO_BACKDROP,
  hasPresetTitleShortName,
  normalizeTitleShortName,
} from '../src/protocol.ts'

export type PanelPermissionRequest = Extract<AcpEvent, { type: 'permission/request' }>
type PanelElicitationRequest = Extract<AcpEvent, { type: 'elicitation/request' }>

export interface PanelRpcCall {
  channel: string
  endpoint: string
  payload: unknown
}

export interface PanelFixtureOptions {
  /** Empty means a loaded host with no configured agents. */
  agents?: AcpAgentDef[]
  /** Per-agent overrides; null represents a host with no cached catalog. */
  catalogs?: Record<string, AgentProbeModelsResult | null>
  defaultAgentId?: string | null
  /** null simulates an older host without the approval RPC. */
  approvalDeadlines?: AcpApprovalDeadlines | null
  /** null simulates an older host without the idle-release RPC. */
  idleRelease?: AcpIdleRelease | null
  preset?: AcpPresetStatus | null
  /** null simulates an older host without the version endpoint. */
  pluginVersion?: string | null
  /** null simulates an older host without the plugin-update RPCs. */
  pluginUpdate?: PluginUpdateState | null
  /** What `plugin/update-apply` answers; defaults to an installed 9.9.9. */
  pluginUpdateApplied?: PluginUpdateState
  /** Reject `plugin/update-apply` with this message (a transport/RPC failure). */
  pluginUpdateApplyError?: string
  /** null simulates an older host without `plugin/release-notes` (the default). */
  pluginReleaseNotes?: PluginReleaseNotes | null
  /** What `plugin/reload-bundle` answers; null (the default) simulates an older host without the endpoint. */
  pluginReloadBundle?: PluginBundleReloadState | null
  /** Hold `plugin/reload-bundle` until this resolves (the in-flight footer state). */
  pluginReloadBundleGate?: Promise<void>
  tagHalo?: AcpTagHalo
  heroBackdrop?: AcpHeroBackdrop
  /** The deployment-wide `dsh-skills` switch; off (the host default) otherwise. */
  skillsMcp?: boolean
  permissions?: PanelPermissionRequest[]
  /** Hold the first agents/list response to preview/test the loading state. */
  initialResyncGate?: Promise<void>
  /** null simulates an older host without the save gate; `undefined` means idle. */
  saveGate?: SaveGateStatus | null
  /** Independent `save/status` response; null simulates an older host endpoint. */
  saveStatus?: SaveGateStatus | null
  /** Reject `save/status` with this message (a transient read failure). */
  saveStatusError?: string
  /** What `save/cancel` answers; 0 = the host cancelled nothing. Default 1. */
  saveCancel?: number
  /** Hold every `save/cancel` answer until this promise resolves. */
  saveCancelGate?: Promise<void>
  /** Make `agent/save` answer `cancelled` (the agent was deleted mid-save). */
  agentSaveCancelled?: boolean
  /** Reject `agent/set-native-visible` with this message (a transport/RPC failure). */
  agentNativeVisibleError?: string
  /** What `agent/test` answers; defaults to a successful handshake. */
  agentTest?: AgentTestResult
  /** `agent/install`'s answer; absent = a fake success echoing the confirmed line. */
  agentInstall?: AgentInstallResult
  /** Per-preset patches on the `agents/detect` answer (an install plan, a detected flag). */
  detectedOverrides?: Record<string, Partial<DetectedAgentInfo>>
  /** Whether a successful install puts the program on PATH (`false` = "ran, still not found"). Default true. */
  agentInstallDetects?: boolean
  /** Hold every `agent/install` answer until the promise this returns resolves. */
  agentInstallGate?: () => Promise<void>
  /** What `agent/auth-methods` answers; absent = one method of each kind. */
  authMethods?: import('../src/protocol.ts').AgentAuthMethodView[]
  /** `true` simulates an older host half without the endpoint (the probe fails; nothing is claimed). */
  agentAuthMethodsUnsupported?: boolean
  /**
   * What the agent's own status probe reports on `agent/auth-methods`
   * (`AgentAuthMethodsResult.authState`); absent = no evidence either way.
   */
  agentAuthMethodsAuthState?: 'authenticated' | 'unauthenticated'
  /**
   * Hold every `agent/auth-methods` answer until the promise this returns
   * resolves. A function (not a promise) so a test can re-arm it for a second
   * entry into the login tab.
   */
  agentAuthMethodsGate?: () => Promise<void>
  /** Whether the fake host can open a login terminal window; absent = yes, `null` = an older half that never answers. */
  authTerminalWindow?: boolean | null
  /**
   * Whether the fake host can tell the agent's service releases apart
   * (`AgentAuthMethodsResult.versioned`); absent = an older half that never
   * answers, so the panel shows no version selector and no grouping.
   */
  agentAuthMethodsVersioned?: boolean
  /**
   * What the fake host detected for the 「跟随」 choice
   * (`AgentAuthMethodsResult.detectedRegion`); absent = no evidence, so the
   * panel lists every method flat.
   */
  agentAuthMethodsDetectedRegion?: 'cn' | 'intl'
  /** What `agent/authenticate` answers; absent = a fake success. */
  agentAuthenticate?: import('../src/protocol.ts').AgentAuthenticateResult
  /**
   * `doubao/login-*` (in-panel QR sign-in) answers. Absent = the default flow:
   * `start` returns a pending status carrying a placeholder PNG, `status`
   * repeats the last answer, `cancel` returns idle. `null` simulates an older
   * host half without the endpoints (`unsupported`).
   */
  doubaoLogin?: null | {
    start?: (payload: { agentId: string }) => import('../src/protocol.ts').DoubaoLoginStatus | Promise<import('../src/protocol.ts').DoubaoLoginStatus>
    status?: () => import('../src/protocol.ts').DoubaoLoginStatus
    cancel?: () => import('../src/protocol.ts').DoubaoLoginStatus
  }
  /**
   * The observed state the fake host announces on the exposure frame after
   * `agent/authenticate`; absent = derived from `ok`, which models the
   * probe-confirmed-signed-out failure. The keep-authenticated case (a closed
   * window on a still-signed-in agent) is modeled by setting this to
   * `'authenticated'` with `ok: false`.
   */
  agentAuthenticateAuthState?: 'authenticated' | 'unauthenticated'
  /** Reject `agent/authenticate` with this protocol error (a refusal: nothing ran). */
  agentAuthenticateError?: { code: string; message: string }
  /** Hold every `agent/authenticate` answer until this promise resolves. */
  agentAuthenticateGate?: Promise<void>
  /** The verified logout entry the fake host advertises per agent (`AgentView.logout`). */
  agentLogoutView?: Record<string, import('../src/protocol.ts').AgentLogoutView>
  /** What `agent/auth-logout` answers; absent = a fake success echoing the advertised kind. */
  agentLogout?: import('../src/protocol.ts').AgentAuthLogoutResult
  /** Reject `agent/auth-logout` with this protocol error (a refusal: nothing ran). */
  agentLogoutError?: { code: string; message: string }
  /** Hold every `agent/auth-logout` answer until this promise resolves. */
  agentLogoutGate?: Promise<void>
  locale?: (zh: string, en: string) => string
  /** Advisor settings in force; absent/null simulates an older host without the endpoint. */
  advisor?: AcpAdvisorSettings | null
  advisorModels?: AcpAdvisorModelOption[]
  /** Whether the fake `ui/advisor-models` read is complete; default true. */
  advisorModelsComplete?: boolean
  /** Discoverable host presets for `ui/advisor-presets`. */
  advisorPresets?: AcpAdvisorPresetOption[]
  /** Whether `ui/advisor-presets` succeeded; default true. */
  advisorPresetsReadable?: boolean
  advisorModelInfo?: Record<string, AcpAdvisorModelInfo>
  /** Answer for the explicit advisor connectivity test; absent = unsupported host. */
  advisorTest?: AcpAdvisorTestResult
  /** `agent/session-caps` answer; `null` simulates an older host without the endpoint. */
  sessionCaps?: AgentSessionCapsResult | null
  /** `agent/session-list` answer; absent = an empty page for the requested cwd. `{ error }` simulates a refused list. */
  sessionList?: (payload: { agentId: string; cwd?: string; allDirectories?: boolean; cursor?: string }) =>
    AgentSessionListResult | { error: { code: string; message: string } } | Promise<AgentSessionListResult | { error: { code: string; message: string } }>
  /** `agent/session-delete` answer; absent = a successful delete. `{ error }` simulates a refused delete. */
  sessionDelete?: (payload: { agentId: string; sessionId: string; allowArchived?: boolean; deleteArchivedDsh?: boolean }) =>
    AgentSessionDeleteResult | { error: { code: string; message: string } } | Promise<AgentSessionDeleteResult | { error: { code: string; message: string } }>
  /** `agent/session-delete-batch` answer; `null` simulates older host (`unsupported`). */
  sessionDeleteBatch?: null | ((payload: { agentId: string; sessionIds: string[]; allowArchived?: boolean; deleteArchivedDsh?: boolean }) =>
    AgentSessionDeleteBatchResult | { error: { code: string; message: string } } | Promise<AgentSessionDeleteBatchResult | { error: { code: string; message: string } }>)
  /** `agent/session-archive-dsh` answer; `null` simulates older host (`unsupported`). */
  sessionArchiveDsh?: null | ((payload: { agentId: string; sessionId: string; dshSessionIds?: string[] }) =>
    AgentSessionArchiveDshResult | { error: { code: string; message: string } } | Promise<AgentSessionArchiveDshResult | { error: { code: string; message: string } }>)
}

export interface PanelFixture {
  store: AcpStore
  rpc: RpcCall
  calls: PanelRpcCall[]
  /** Initial real AcpStore.resync, followed by any seeded permission frames. */
  ready: Promise<void>
  /** Deliver a host frame without opening an EventSource or a network socket. */
  applyEvent(event: AcpEvent): Promise<void>
}

const WORKSPACE = '/workspace/ntr-demo'
// A fixed epoch: the fixture's catalog is a dated snapshot the settings page
// displays by age. Nothing here triggers a probe — freshness is a user gesture.
const CATALOG_TIME = Date.UTC(2026, 9, 28, 10, 30)

const DEFAULT_PLUGIN_UPDATE: PluginUpdateState = {
  status: 'current', current: '0.2.1', installed: '0.2.1', latest: '0.2.1',
}

const EXAMPLE_AGENTS: AcpAgentDef[] = [
  {
    id: 'codebuddy', title: 'CodeBuddy', command: 'codebuddy', args: ['--acp'],
    cwd: WORKSPACE, allowedCwdRoots: [WORKSPACE], exposedModels: ['deepseek-v3'],
  },
  {
    id: 'pi', title: 'pi', command: 'pi-acp', args: [],
    cwd: WORKSPACE, allowedCwdRoots: [WORKSPACE], exposedModels: ['gpt-5'],
  },
]

const EXAMPLE_CATALOGS: Record<string, AgentProbeModelsResult> = {
  codebuddy: {
    agentId: 'codebuddy', updatedAt: CATALOG_TIME,
    catalog: {
      model: {
        configId: 'model', name: 'Model', currentValue: 'deepseek-v3',
        choices: [
          { value: 'deepseek-v3', name: 'DeepSeek V3', description: 'x0.29 credits' },
          { value: 'claude-sonnet-4', name: 'Claude Sonnet 4', description: 'x1 credits' },
        ],
      },
      thought: {
        configId: 'thought_level', name: 'Thinking', currentValue: 'medium',
        choices: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
      },
    },
  },
  pi: {
    agentId: 'pi', updatedAt: CATALOG_TIME,
    catalog: {
      model: {
        configId: 'model', name: 'Model', currentValue: 'gpt-5',
        choices: [
          { value: 'gpt-5', name: 'GPT-5', group: 'OpenAI' },
          { value: 'claude-sonnet-4', name: 'Claude Sonnet 4', group: 'Anthropic' },
        ],
      },
    },
  },
}

export function createPanelFixture(options: PanelFixtureOptions = {}): PanelFixture {
  const definitions = new Map(structuredClone(options.agents ?? EXAMPLE_AGENTS).map(def => [def.id, def]))
  const catalogs = structuredClone({ ...EXAMPLE_CATALOGS, ...options.catalogs })
  let advisor = options.advisor === undefined || options.advisor === null ? undefined : structuredClone(options.advisor)
  const calls: PanelRpcCall[] = []
  const pending = new Map<string, PanelPermissionRequest>()
  const pendingElicitations = new Map<string, PanelElicitationRequest>()
  const states = new Map<string, AgentView['state']>()
  /**
   * What is on PATH in this fake world. Configured agents start installed (the
   * fixture's usual assumption); a preset is detected iff it is in here, so a
   * configured agent whose program is missing stays `detected: false` — the
   * state the roster row's「未找到程序」and the wizard's warnings exist for.
   */
  const installed = new Set<string>(definitions.keys())
  let firstAgentRead = true
  /** Last status the fake `doubao/login-*` host answered (one pending flow at a time). */
  let doubaoLoginStatus: import('../src/protocol.ts').DoubaoLoginStatus = { state: 'idle' }
  let defaultAgentId = options.defaultAgentId === null ? undefined : options.defaultAgentId ?? 'codebuddy'
  let halo = structuredClone<AcpTagHalo>(options.tagHalo ?? { mode: 'breath', speed: 'normal' })
  let heroBackdrop = structuredClone<AcpHeroBackdrop>(options.heroBackdrop ?? DEFAULT_HERO_BACKDROP)
  let titlePrefix = false
  let titlePrefixMode: 'off' | 'ntr' | 'agent' = 'off'
  let titleShortNames: Record<string, string> = {}
  let skillsMcpEnabled = options.skillsMcp === true
  const preset = options.preset === null ? null : structuredClone<AcpPresetStatus>(options.preset ?? {
    id: 'acp', source: 'dsh-ntr/presets/acp/acp.patch.yml', installed: true,
  })
  const initialDeadlines = structuredClone<AcpApprovalDeadlines>(options.approvalDeadlines ?? {
    mode: 'wait', permissionTimeoutMs: 300_000, elicitationTimeoutMs: 300_000, questionTimeoutMode: 'cancel',
  })
  let deadlineMode = initialDeadlines.mode
  let elicitationWindow = initialDeadlines.elicitationTimeoutMs
  let questionTimeoutMode = initialDeadlines.questionTimeoutMode
  const initialIdleRelease = options.idleRelease === null || options.idleRelease === undefined
    ? { idleTimeoutMs: 1_800_000, defaultIdleTimeoutMs: 1_800_000 }
    : structuredClone(options.idleRelease)
  let idleRelease: AcpIdleRelease = structuredClone(initialIdleRelease)
  let deadlineWindow = initialDeadlines.permissionTimeoutMs
  let pluginUpdate = options.pluginUpdate === null
    ? null
    : structuredClone<PluginUpdateState>(options.pluginUpdate ?? DEFAULT_PLUGIN_UPDATE)
  const pluginReleaseNotes = options.pluginReleaseNotes === undefined || options.pluginReleaseNotes === null
    ? null
    : structuredClone<PluginReleaseNotes>(options.pluginReleaseNotes)
  const saveGate = options.saveGate === null
    ? null
    : structuredClone<SaveGateStatus>(options.saveGate ?? {
      canSave: true, gateAvailable: true, activeTurns: 0, activeSessions: [], pending: [], timeoutMs: 600_000,
    })

  function definition(agentId: string): AcpAgentDef {
    const def = definitions.get(agentId)
    if (def === undefined) throw new Error(`Unknown fixture agent: ${agentId}`)
    return def
  }

  function agentView(def: AcpAgentDef): AgentView {
    const logout = options.agentLogoutView?.[def.id]
    return {
      id: def.id, title: def.title ?? def.id, command: def.command, args: def.args ?? [],
      ...(def.icon === undefined ? {} : { icon: def.icon }),
      cwd: def.cwd ?? WORKSPACE, allowedCwdRoots: def.allowedCwdRoots ?? [def.cwd ?? WORKSPACE],
      state: states.get(def.id) ?? 'stopped', liveSessions: [], idleTimeoutMs: def.idleTimeoutMs ?? 1_800_000,
      // Absent = the host advertises no verified logout path (the panel then
      // renders a plain badge, not a control that could only fail).
      ...(logout === undefined ? {} : { logout: structuredClone(logout) }),
    }
  }

  function detectedAgents(): DetectedAgentInfo[] {
    const presets = DEFAULT_KNOWN_PRESETS.map(info => ({
      ...info, detected: installed.has(info.id), currentConfig: definitions.get(info.id),
      ...(options.detectedOverrides?.[info.id] ?? {}),
    }))
    const custom = [...definitions.values()].filter(def => !presets.some(info => info.id === def.id))
    return [...presets, ...custom.map(def => ({
      id: def.id, name: def.title ?? def.id, detected: true,
      defaultCommand: def.command, defaultArgs: def.args ?? [], currentConfig: def,
    }))]
  }

  function agentCatalog(agentId: string): AgentCatalogResult {
    const def = definition(agentId)
    const result = catalogs[agentId]
    const choices = result?.catalog.model?.choices ?? []
    const currentModel = choices.find(choice => choice.value === result?.catalog.model?.currentValue)
    const title = def.title ?? def.id
    const reasoningOf = (option: AgentProbeModelsResult['catalog']['thought'] | null | undefined) => (
      option == null
        ? { efforts: [] }
        : { efforts: option.choices.map(choice => ({ id: choice.value, name: choice.name })) }
    )
    const reasoningByModel: Record<string, { efforts: Array<{ id: string; name: string }> }> = {}
    for (const [value, option] of Object.entries(result?.catalog.thoughtByModel ?? {})) {
      reasoningByModel[value] = reasoningOf(option)
    }
    return {
      agentId, title,
      base: { id: agentId, name: currentModel === undefined ? title : `${title} · ${currentModel.name}` },
      variants: choices.filter(choice => def.exposedModels === undefined || def.exposedModels.includes(choice.value)).map(choice => ({
        id: `${agentId}@${encodeURIComponent(choice.value)}`, name: choice.name, description: choice.description,
      })),
      currentModel, probed: result != null, updatedAt: result?.updatedAt,
      ...(result?.catalog.thought === undefined ? {} : {
        reasoning: { efforts: result.catalog.thought.choices.map(choice => ({ id: choice.value, name: choice.name })) },
      }),
      ...(Object.keys(reasoningByModel).length === 0 ? {} : { reasoningByModel }),
    }
  }

  function approvalDeadlines(): AcpApprovalDeadlines {
    return {
      ...initialDeadlines, mode: deadlineMode,
      // Match the host's effective abort floor without losing the stored window.
      permissionTimeoutMs: deadlineMode === 'abort' && deadlineWindow === 0 ? 30_000 : deadlineWindow,
      ...(elicitationWindow === undefined ? {} : { elicitationTimeoutMs: elicitationWindow }),
      ...(questionTimeoutMode === undefined ? {} : { questionTimeoutMode }),
    }
  }

  let doubaoLoginAnnounced = false
  const setDoubaoLogin = (next: import('../src/protocol.ts').DoubaoLoginStatus): void => {
    doubaoLoginStatus = structuredClone(next)
    if (doubaoLoginStatus.state !== 'done') doubaoLoginAnnounced = false
  }

  /**
   * Mirror the real host's post-login bookkeeping: the flow TRANSITIONING to
   * `done` records the login ONCE and flips the observed state on the exposure
   * frame. Polling an already-`done` snapshot does NOT re-announce — the real
   * host broadcasts only on the change, so a later logout
   * (`unauthenticated`) must not be undone by a stale done read.
   */
  const announceDoubaoLogin = async (): Promise<void> => {
    if (doubaoLoginStatus.state !== 'done' || doubaoLoginStatus.agentId === undefined) return
    if (doubaoLoginAnnounced) return
    doubaoLoginAnnounced = true
    const def = definitions.get(doubaoLoginStatus.agentId)
    if (def === undefined) return
    if (def.lastAuthMethodId === 'doubao-qr' && def.lastAuthAt !== undefined) return
    def.lastAuthAt = Date.now()
    def.lastAuthMethodId = 'doubao-qr'
    await applyEvent({
      type: 'agent/exposure', agentId: def.id,
      autoDiscoverModels: def.autoDiscoverModels !== false,
      skillsMcpEnabled: def.skillsMcpEnabled !== false,
      lastAuthAt: def.lastAuthAt, lastAuthMethodId: 'doubao-qr',
      authState: 'authenticated',
    })
  }

  const applyEvent = async (event: AcpEvent): Promise<void> => {
    if (event.type === 'permission/request') pending.set(event.requestId, structuredClone(event))
    if (event.type === 'permission/resolved') pending.delete(event.requestId)
    if (event.type === 'permission/synced') {
      for (const id of pending.keys()) if (!event.requestIds.includes(id)) pending.delete(id)
    }
    if (event.type === 'elicitation/request') pendingElicitations.set(event.requestId, structuredClone(event))
    if (event.type === 'elicitation/resolved') pendingElicitations.delete(event.requestId)
    if (event.type === 'elicitation/synced') {
      for (const id of pendingElicitations.keys()) if (!event.requestIds.includes(id)) pendingElicitations.delete(id)
    }
    if (event.type === 'agent/status') states.set(event.agentId, event.state)
    if (event.type === 'agent/exposure') {
      const def = definition(event.agentId)
      // Unset is the default-open state: the field is absent, not an empty list.
      if (event.exposedModels === undefined) delete def.exposedModels
      else def.exposedModels = [...event.exposedModels]
      def.autoDiscoverModels = event.autoDiscoverModels
      if (event.skillsMcpEnabled === false) def.skillsMcpEnabled = false
      else delete def.skillsMcpEnabled
      // Only the opt-in is carried; a missing field means "not advertised".
      if (event.nativeVisible === true) def.nativeVisible = true
      else delete def.nativeVisible
      if (event.allowChatDelegate === true) def.allowChatDelegate = true
      else delete def.allowChatDelegate
      if (event.defaultMode === undefined) delete def.defaultMode
      else def.defaultMode = event.defaultMode
    }
    // Exercise the private SSE reducer without opening a real transport.
    await (store as unknown as { applyEvent(event: AcpEvent): Promise<void> }).applyEvent(structuredClone(event))
  }

  const rpc: RpcCall = async (channel, endpoint, payload) => {
    calls.push({ channel, endpoint, payload: structuredClone(payload) })
    const ok = (value: unknown): Awaited<ReturnType<RpcCall>> => ({ ok: true, value: structuredClone(value) })
    const unsupported = (): Awaited<ReturnType<RpcCall>> => ({
      ok: false, error: { code: 'unsupported', message: `unknown endpoint ${endpoint}` },
    })
    if (channel !== '/acp') return unsupported()
    try {
      switch (endpoint) {
        case 'agents/list':
          if (firstAgentRead) {
            firstAgentRead = false
            await options.initialResyncGate
          }
          return ok({ agents: [...definitions.values()].map(agentView) })
        case 'agents/detect': return ok({ agents: detectedAgents() })
        case 'sessions/list': return ok({ sessions: [] })
        case 'preset/status': return ok({ preset })
        case 'plugin/version':
          return options.pluginVersion === null ? unsupported() : ok({ version: options.pluginVersion ?? '0.2.1' })
        case 'plugin/update-check':
          return pluginUpdate === null ? unsupported() : ok(pluginUpdate)
        case 'plugin/update-apply': {
          if (pluginUpdate === null) return unsupported()
          if (options.pluginUpdateApplyError !== undefined) {
            return { ok: false, error: { code: 'fixture_error', message: options.pluginUpdateApplyError } }
          }
          pluginUpdate = structuredClone<PluginUpdateState>(options.pluginUpdateApplied ?? {
            status: 'restart-required', current: '0.2.1', installed: '9.9.9', latest: '9.9.9',
          })
          return ok(pluginUpdate)
        }
        case 'plugin/release-notes':
          return pluginReleaseNotes === null ? unsupported() : ok(pluginReleaseNotes)
        case 'plugin/reload-bundle':
          if (options.pluginReloadBundleGate) await options.pluginReloadBundleGate
          return options.pluginReloadBundle == null ? unsupported() : ok(options.pluginReloadBundle)
        case 'default/agent':
          return ok({ agentId: defaultAgentId !== undefined && definitions.has(defaultAgentId) ? defaultAgentId : undefined })
        // The DERIVED route for a conversation with no explicit default. Mirrors
        // the host: the first configured agent stands in when nothing ran yet.
        case 'default/agent-auto': {
          const agentId = defaultAgentId !== undefined
            ? undefined
            : [...definitions.keys()][0]
          return ok(agentId === undefined ? { auto: { source: 'none' } } : { auto: { agentId, source: 'first-available' } })
        }
        case 'default/agent-set': {
          const { agentId } = payload as { agentId?: string }
          if (agentId !== undefined) definition(agentId)
          defaultAgentId = agentId
          return ok({ done: true })
        }
        case 'save/status':
          if (options.saveStatus === null) return unsupported()
          if (options.saveStatusError !== undefined) {
            return { ok: false, error: { code: 'fixture_error', message: options.saveStatusError } }
          }
          return ok({ status: options.saveStatus ?? saveGate ?? {
            canSave: true, gateAvailable: true, activeTurns: 0, activeSessions: [], pending: [], timeoutMs: 600_000,
          } })
        case 'save/cancel': {
          if (options.saveStatus === null) return unsupported()
          if (options.saveCancelGate !== undefined) await options.saveCancelGate
          const { label } = payload as { label?: string }
          const cancelled = options.saveCancel ?? 1
          // A real host drops the entry; mirror that so a follow-up status read
          // does not resurrect the held state.
          if (cancelled > 0 && label !== undefined && saveGate !== null) {
            saveGate.pending = saveGate.pending.filter(entry => entry.label !== label)
          }
          return ok({ cancelled })
        }
        case 'agent/save': {
          if (options.agentSaveCancelled === true) return ok({ done: false, cancelled: true })
          const def = structuredClone(payload as AgentSavePayload)
          const mode = def.saveMode
          delete def.saveMode
          if (mode === 'defer') return ok({ done: true, deferred: true })
          if (saveGate !== null && saveGate.canSave === false && mode !== 'force') {
            return ok({
              done: false,
              confirmationRequired: true,
              activeSessions: saveGate.activeSessions,
            })
          }
          definitions.set(def.id, { ...def, cwd: def.cwd ?? WORKSPACE, allowedCwdRoots: def.allowedCwdRoots ?? [def.cwd ?? WORKSPACE] })
          states.set(def.id, 'stopped')
          return ok({ done: true })
        }
        case 'agent/delete': {
          const { agentId } = payload as { agentId: string }
          definitions.delete(agentId)
          if (defaultAgentId === agentId) defaultAgentId = undefined
          return ok({ done: true })
        }
        case 'agent/stop': {
          const { agentId } = payload as { agentId: string }
          definition(agentId)
          states.set(agentId, 'stopped')
          return ok({ done: true })
        }
        case 'agent/test':
          return ok(options.agentTest ?? { ok: true, durationMs: 12, stderr: [], agentInfo: { name: (payload as AgentSavePayload).title ?? 'Preview agent' } })
        case 'agent/install': {
          if (options.agentInstallGate !== undefined) await options.agentInstallGate()
          // The row echoes the host verdict, so the fake must answer the same
          // shape the host does (an test can still override the whole result).
          const result = options.agentInstall ?? {
            ok: true,
            command: (payload as { command?: string }).command ?? 'npm install -g fake',
            log: ['fake install finished'],
          }
          // A real installer leaves the program on PATH, so the next detect
          // finds it; `agentInstallDetects: false` models "ran, still not found".
          const { agentId } = payload as { agentId?: string }
          if (result.ok && options.agentInstallDetects !== false && agentId !== undefined) installed.add(agentId)
          return ok(result)
        }
        case 'agent/auth-methods':
          if (options.agentAuthMethodsUnsupported === true) return unsupported()
          if (options.agentAuthMethodsGate !== undefined) await options.agentAuthMethodsGate()
          return ok({
            methods: options.authMethods ?? [
              { id: 'terminal-login', name: 'Terminal login', kind: 'terminal' as const, args: ['--login'] },
              { id: 'oauth', name: 'OAuth', kind: 'agent' as const },
              { id: 'api-key', name: 'API key', kind: 'agent' as const, apiKeyClass: true, envVar: 'FAKE_API_KEY' },
            ],
            // `null` = an older host half that never answers the question;
            // absence must keep the button, not withdraw it.
            ...(options.authTerminalWindow === null ? {} : { terminalWindow: options.authTerminalWindow ?? true }),
            // Absent (an older half) = no selector; only an explicit answer
            // turns the release grouping on.
            ...(options.agentAuthMethodsVersioned === undefined ? {} : { versioned: options.agentAuthMethodsVersioned }),
            ...(options.agentAuthMethodsDetectedRegion === undefined ? {} : { detectedRegion: options.agentAuthMethodsDetectedRegion }),
            ...(options.agentAuthMethodsAuthState === undefined ? {} : { authState: options.agentAuthMethodsAuthState }),
          })
        case 'agent/authenticate': {
          const { agentId, methodId } = payload as { agentId: string; methodId: string }
          const def = definition(agentId)
          if (options.agentAuthenticateError !== undefined) {
            return { ok: false, error: { code: options.agentAuthenticateError.code, message: options.agentAuthenticateError.message } }
          }
          if (options.agentAuthenticateGate !== undefined) await options.agentAuthenticateGate
          const answer = options.agentAuthenticate ?? { ok: true, methodId }
          if (answer.ok) {
            def.lastAuthAt = Date.now()
            def.lastAuthMethodId = methodId
          }
          // The real host announces the observed state on the exposure frame
          // it broadcasts after a login attempt; mirror that here so the
          // strip's 已登录/未登录 line is exercised end-to-end (the client
          // store's own resync alone never carries authState). A failed
          // attempt is NOT automatically unauthenticated host-side — the
          // status probe owns that call (tests/bridge/auth-terminal-login.spec.ts).
          await applyEvent({
            type: 'agent/exposure',
            agentId,
            autoDiscoverModels: def.autoDiscoverModels !== false,
            skillsMcpEnabled: def.skillsMcpEnabled !== false,
            ...(def.lastAuthAt === undefined ? {} : { lastAuthAt: def.lastAuthAt }),
            ...(def.lastAuthMethodId === undefined ? {} : { lastAuthMethodId: def.lastAuthMethodId }),
            authState: options.agentAuthenticateAuthState ?? (answer.ok ? 'authenticated' : 'unauthenticated'),
          })
          return ok(answer)
        }
        case 'agent/auth-logout': {
          const { agentId } = payload as { agentId: string }
          const def = definition(agentId)
          if (options.agentLogoutError !== undefined) {
            return { ok: false, error: { code: options.agentLogoutError.code, message: options.agentLogoutError.message } }
          }
          if (options.agentLogoutGate !== undefined) await options.agentLogoutGate
          const advertised = options.agentLogoutView?.[agentId]
          const answer = options.agentLogout ?? {
            ok: true,
            kind: advertised?.kind ?? 'acp',
            ...(advertised?.command === undefined ? {} : { command: advertised.command }),
          }
          if (answer.ok) {
            // A real logout clears the record AND announces the observed flip
            // on the exposure frame; a failed one moves neither.
            delete def.lastAuthAt
            delete def.lastAuthMethodId
            await applyEvent({
              type: 'agent/exposure',
              agentId,
              autoDiscoverModels: def.autoDiscoverModels !== false,
              skillsMcpEnabled: def.skillsMcpEnabled !== false,
              authState: 'unauthenticated',
            })
          }
          return ok(answer)
        }
        case 'doubao/login-start': {
          if (options.doubaoLogin === null) return unsupported()
          const { agentId } = payload as { agentId: string }
          const handler = options.doubaoLogin?.start
          setDoubaoLogin(handler === undefined
            ? { state: 'pending', agentId, qrDataUrl: 'data:image/png;base64,AAAA' }
            : await handler({ agentId }))
          await announceDoubaoLogin()
          return ok(doubaoLoginStatus)
        }
        case 'doubao/login-status': {
          if (options.doubaoLogin === null) return unsupported()
          const previous = doubaoLoginStatus.state
          setDoubaoLogin(options.doubaoLogin?.status?.() ?? doubaoLoginStatus)
          // Only a real pending→done transition announces (a read of an
          // already-done snapshot is a stale host memory, not a new login).
          if (previous === 'pending') await announceDoubaoLogin()
          return ok(doubaoLoginStatus)
        }
        case 'doubao/login-cancel':
          if (options.doubaoLogin === null) return unsupported()
          setDoubaoLogin(options.doubaoLogin?.cancel?.() ?? { state: 'idle' })
          return ok(doubaoLoginStatus)
        case 'agent/cached-models':
          return ok(catalogs[(payload as { agentId: string }).agentId] ?? null)
        case 'agent/probe-models': {
          // Simulated result only: even explicit refresh/save never starts an agent.
          const { agentId } = payload as { agentId: string }
          definition(agentId)
          catalogs[agentId] ??= { agentId, catalog: {}, updatedAt: CATALOG_TIME }
          return ok(catalogs[agentId])
        }
        case 'agent/catalog': return ok(agentCatalog((payload as { agentId: string }).agentId))
        case 'agent/set-exposed-models': {
          const { agentId, exposedModels } = payload as AgentExposedModelsPayload
          const def = definition(agentId)
          // Unset → default-open (no field); explicit `[]` → nothing listed.
          if (exposedModels === undefined) delete def.exposedModels
          else def.exposedModels = [...exposedModels]
          return ok({ done: true })
        }
        case 'agent/set-auto-discover-models': {
          const { agentId, autoDiscoverModels } = payload as { agentId: string; autoDiscoverModels: boolean }
          const def = definition(agentId)
          if (autoDiscoverModels) delete def.autoDiscoverModels
          else def.autoDiscoverModels = false
          return ok({ done: true })
        }
        case 'agent/set-native-visible': {
          if (options.agentNativeVisibleError !== undefined) {
            return { ok: false, error: { code: 'fixture_error', message: options.agentNativeVisibleError } }
          }
          const { agentId, nativeVisible } = payload as { agentId: string; nativeVisible: boolean }
          const def = definition(agentId)
          // The host stores the opt-in only: `false` clears the key.
          if (nativeVisible) def.nativeVisible = true
          else delete def.nativeVisible
          return ok({ done: true })
        }
        case 'agent/set-chat-delegate': {
          const { agentId, allowChatDelegate } = payload as { agentId: string; allowChatDelegate: boolean }
          const def = definition(agentId)
          if (allowChatDelegate) def.allowChatDelegate = true
          else delete def.allowChatDelegate
          return ok({ done: true })
        }
        case 'agent/set-skills-mcp': {
          const { agentId, skillsMcpEnabled: value } = payload as { agentId: string; skillsMcpEnabled: boolean }
          const def = definition(agentId)
          // The host stores the opt-out only: `true` clears the key.
          if (value) delete def.skillsMcpEnabled
          else def.skillsMcpEnabled = false
          return ok({ done: true })
        }
        case 'agent/set-region': {
          const { agentId, region } = payload as { agentId: string; region?: string }
          const def = definition(agentId)
          // Empty / absent is the explicit "follow" answer (no grouping).
          if (region === undefined || region === '') delete def.region
          else def.region = region as 'cn' | 'intl'
          return ok({ done: true })
        }
        case 'agent/set-default-mode': {
          const { agentId, defaultMode } = payload as { agentId: string; defaultMode?: string }
          const def = definition(agentId)
          // Empty / absent is the explicit "follow the agent" answer.
          if (defaultMode === undefined || defaultMode === '') delete def.defaultMode
          else def.defaultMode = defaultMode
          return ok({ done: true })
        }
        case 'agent/clear-idle-timeout': {
          // The agent's own window goes away: the global window governs it.
          delete definition((payload as { agentId: string }).agentId).idleTimeoutMs
          return ok({ done: true })
        }
        case 'ui/tag-halo': return ok({ halo })
        case 'ui/tag-halo-set':
          halo = structuredClone((payload as TagHaloSetPayload).halo)
          return ok({ done: true })
        case 'ui/hero-backdrop': return ok({ backdrop: heroBackdrop })
        case 'ui/hero-backdrop-set':
          heroBackdrop = structuredClone((payload as HeroBackdropSetPayload).backdrop)
          return ok({ done: true })
        case 'ui/session-title-prefix':
          return ok({
            titlePrefix,
            mode: titlePrefixMode,
            ...(Object.keys(titleShortNames).length === 0 ? {} : { shortNames: { ...titleShortNames } }),
          })
        case 'ui/session-title-prefix-set': {
          const req = payload as SessionTitlePrefixSetPayload
          if (req.mode !== undefined) {
            titlePrefixMode = req.mode
            titlePrefix = req.mode !== 'off'
          } else if (req.titlePrefix !== undefined) {
            titlePrefix = req.titlePrefix === true
            titlePrefixMode = titlePrefix ? 'agent' : 'off'
          }
          if (req.shortNames !== undefined) {
            for (const [id, val] of Object.entries(req.shortNames)) {
              const clean = val === null ? '' : normalizeTitleShortName(val)
              if (clean === '' || (hasPresetTitleShortName(id) && AGENT_TITLE_SHORT_NAMES[id] === clean)) {
                delete titleShortNames[id]
              } else {
                titleShortNames[id] = clean
              }
            }
          }
          return ok({
            titlePrefix,
            mode: titlePrefixMode,
            ...(Object.keys(titleShortNames).length === 0 ? {} : { shortNames: { ...titleShortNames } }),
          })
        }
        case 'ui/skills-mcp': return ok({ skillsMcpEnabled })
        case 'ui/skills-mcp-set':
          skillsMcpEnabled = (payload as { skillsMcpEnabled: boolean }).skillsMcpEnabled === true
          return ok({ skillsMcpEnabled })
        case 'ui/advisor':
          return advisor === undefined ? unsupported() : ok({ advisor })
        case 'ui/advisor-set': {
          if (advisor === undefined) return unsupported()
          const patch = payload as Record<string, unknown>
          const beforeChannel = advisor.channel
          const beforeModel = advisor.model === undefined ? undefined : `${advisor.model.provider}/${advisor.model.model}`
          const beforeAcp = advisor.acp === undefined ? undefined : `${advisor.acp.agentId ?? ''}/${advisor.acp.model ?? ''}`
          for (const key of ['enabled', 'mode', 'channel', 'showNativeControl', 'nativeDefaultEnabled', 'deliveryReview', 'includeImages', 'reviewEverySteps', 'reviewEveryToolCalls', 'interventionMode', 'timeoutMs', 'maxInterventions', 'fallbacks', 'acpFallbacks'] as const) {
            if (patch[key] !== undefined) (advisor as unknown as Record<string, unknown>)[key] = structuredClone(patch[key])
          }
          if (patch.model !== undefined) {
            if (patch.model === null) delete advisor.model
            else advisor.model = structuredClone(patch.model) as AcpAdvisorSettings['model']
          }
          if (patch.acp !== undefined) {
            if (patch.acp === null) delete advisor.acp
            else advisor.acp = structuredClone(patch.acp) as AcpAdvisorSettings['acp']
          }
          if (patch.visiblePresets !== undefined) {
            if (patch.visiblePresets === null) delete advisor.visiblePresets
            else advisor.visiblePresets = structuredClone(patch.visiblePresets) as string[]
          }
          if (patch.reasoningEffort !== undefined) {
            if (patch.reasoningEffort === null) delete advisor.reasoningEffort
            else advisor.reasoningEffort = String(patch.reasoningEffort)
          } else if (advisor.reasoningEffort !== undefined) {
            const afterModel = advisor.model === undefined ? undefined : `${advisor.model.provider}/${advisor.model.model}`
            const afterAcp = advisor.acp === undefined ? undefined : `${advisor.acp.agentId ?? ''}/${advisor.acp.model ?? ''}`
            const routeChanged = beforeChannel !== advisor.channel
              || (advisor.channel === 'native' ? beforeModel !== afterModel : beforeAcp !== afterAcp)
            if (routeChanged) {
              const supported = advisor.channel === 'native'
                ? (advisor.model !== undefined
                  && (options.advisorModelInfo?.[`${advisor.model.provider}/${advisor.model.model}`]?.efforts ?? ['low', 'medium', 'high']).includes(advisor.reasoningEffort))
                : (() => {
                  const agentId = advisor.acp?.agentId
                  const model = advisor.acp?.model
                  if (agentId === undefined || model === undefined) return false
                  const cat = catalogs[agentId]?.catalog
                  if (cat === undefined) return false
                  const perModel = cat.thoughtByModel?.[model]
                  const thought = perModel !== undefined ? perModel : (cat.model?.currentValue === model ? cat.thought : undefined)
                  return thought?.choices.some(choice => choice.value === advisor.reasoningEffort) === true
                })()
              if (!supported) delete advisor.reasoningEffort
            }
          }
          return ok({ advisor })
        }
        case 'ui/advisor-models':
          return ok({
            complete: options.advisorModelsComplete !== false,
            models: options.advisorModels ?? [
              { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4', name: 'DeepSeek V4' },
              { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
            ],
          })
        case 'ui/advisor-presets':
          return ok({
            readable: options.advisorPresetsReadable !== false,
            presets: options.advisorPresets ?? [
              { id: 'standard', name: 'Standard', description: 'Default coding mode', isDefault: true },
              { id: 'chat', name: 'Chat', description: 'Conversational mode' },
              { id: 'acp', name: 'NTR (ACP)', description: 'External ACP agent mode' },
            ],
          })
        case 'ui/advisor-model-info': {
          const { provider, model } = payload as { provider: string; model: string }
          const info = options.advisorModelInfo?.[`${provider}/${model}`] ?? { efforts: ['low', 'medium', 'high'] }
          return ok({ info })
        }
        case 'ui/advisor-test':
          return options.advisorTest === undefined ? unsupported() : ok({ result: options.advisorTest })
        case 'agent/session-caps': {
          if (options.sessionCaps === null) return unsupported()
          const { agentId } = payload as { agentId: string }
          const def = definitions.get(agentId)
          const cwd = def?.cwd ?? WORKSPACE
          return ok(options.sessionCaps ?? {
            agentId,
            known: true,
            canList: true,
            canDelete: true,
            defaultCwd: cwd,
            cwds: [cwd, ...(def?.allowedCwdRoots ?? []).filter(root => root !== cwd)],
          })
        }
        case 'agent/session-list': {
          const request = payload as { agentId: string; cwd?: string; allDirectories?: boolean; cursor?: string }
          if (options.sessionList !== undefined) {
            const answer = await options.sessionList(request)
            return 'error' in answer ? { ok: false, error: answer.error } : ok(answer)
          }
          return ok({ agentId: request.agentId, cwd: request.cwd ?? WORKSPACE, sessions: [], canList: true, canDelete: true })
        }
        case 'agent/session-delete': {
          const request = payload as { agentId: string; sessionId: string; allowArchived?: boolean; deleteArchivedDsh?: boolean }
          if (options.sessionDelete !== undefined) {
            const answer = await options.sessionDelete(request)
            return 'error' in answer ? { ok: false, error: answer.error } : ok(answer)
          }
          return ok({ deleted: true, cleanedOrphan: false })
        }
        case 'agent/session-delete-batch': {
          if (options.sessionDeleteBatch === null) return unsupported()
          const request = payload as { agentId: string; sessionIds: string[]; allowArchived?: boolean; deleteArchivedDsh?: boolean }
          if (options.sessionDeleteBatch !== undefined) {
            const answer = await options.sessionDeleteBatch(request)
            return 'error' in answer ? { ok: false, error: answer.error } : ok(answer)
          }
          return ok({ deleted: [...request.sessionIds], failed: [], cleanedOrphans: 0, unlinkedArchived: 0, deletedArchivedDshCount: 0 })
        }
        case 'agent/session-archive-dsh': {
          if (options.sessionArchiveDsh === null) return unsupported()
          const request = payload as { agentId: string; sessionId: string; dshSessionIds?: string[] }
          if (options.sessionArchiveDsh !== undefined) {
            const answer = await options.sessionArchiveDsh(request)
            return 'error' in answer ? { ok: false, error: answer.error } : ok(answer)
          }
          return ok({ archived: ['dsh-1'], alreadyArchived: [] })
        }
        case 'ui/approval-deadlines':
          return options.approvalDeadlines === null ? unsupported() : ok({ deadlines: approvalDeadlines() })
        case 'ui/approval-deadlines-set': {
          if (options.approvalDeadlines === null) return unsupported()
          const patch = payload as ApprovalDeadlinesSetPayload
          if (patch.reset === true) {
            deadlineMode = initialDeadlines.configuredMode ?? 'wait'
            deadlineWindow = initialDeadlines.configured?.permissionTimeoutMs ?? 300_000
            elicitationWindow = initialDeadlines.configured?.elicitationTimeoutMs ?? initialDeadlines.elicitationTimeoutMs
            questionTimeoutMode = initialDeadlines.questionTimeoutMode === undefined ? undefined : 'cancel'
          } else {
            deadlineMode = patch.mode ?? deadlineMode
            deadlineWindow = patch.permissionTimeoutMs ?? deadlineWindow
            elicitationWindow = patch.elicitationTimeoutMs ?? elicitationWindow
            questionTimeoutMode = patch.questionTimeoutMode ?? questionTimeoutMode
          }
          return ok({ deadlines: approvalDeadlines() })
        }
        case 'ui/idle-release':
          return options.idleRelease === null ? unsupported() : ok({ idleRelease })
        case 'ui/idle-release-set': {
          if (options.idleRelease === null) return unsupported()
          const payload = payload as { idleTimeoutMs?: number; reset?: boolean }
          idleRelease = payload.reset === true
            ? { ...initialIdleRelease }
            : { ...idleRelease, idleTimeoutMs: payload.idleTimeoutMs ?? idleRelease.idleTimeoutMs }
          return ok({ idleRelease })
        }
        case 'permission/respond': {
          const { requestId, optionId, answers } = payload as {
            requestId: string
            optionId?: string
            answers?: PermissionAnswersInput
          }
          const ask = pending.get(requestId)
          if (ask === undefined) return ok({ done: false })
          if (optionId !== undefined && !ask.options.some(option => option.optionId === optionId)) {
            throw new Error(`Unknown fixture permission option: ${optionId}`)
          }
          // A structured answer: the choices are NOT the approval options, so it
          // settles as `answered` and the fixture validates against `questions`.
          if (answers !== undefined) {
            if (ask.questions === undefined) throw new Error('fixture: answers on an ask without questions')
            const outcome: PermissionOutcome = { outcome: 'answered', answers: answers as Record<string, string | string[]> }
            await applyEvent({ type: 'permission/resolved', requestId, sessionId: ask.sessionId, outcome })
            return ok({ done: true })
          }
          const outcome: PermissionOutcome = optionId === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId }
          await applyEvent({ type: 'permission/resolved', requestId, sessionId: ask.sessionId, outcome })
          return ok({ done: true })
        }
        case 'elicitation/respond': {
          const { requestId, action } = payload as { requestId: string; action: 'accept' | 'decline' | 'cancel' }
          const ask = pendingElicitations.get(requestId)
          if (ask === undefined) return ok({ done: false })
          await applyEvent({ type: 'elicitation/resolved', requestId, sessionId: ask.sessionId, action })
          return ok({ done: true })
        }
        default: return unsupported()
      }
    } catch (error) {
      return { ok: false, error: { code: 'fixture_error', message: error instanceof Error ? error.message : String(error) } }
    }
  }

  const store = new AcpStore(rpc, options.locale ?? (zh => zh))
  const ready = store.resync().then(async () => {
    for (const permission of options.permissions ?? []) await applyEvent(permission)
  })
  return { store, rpc, calls, ready, applyEvent }
}
