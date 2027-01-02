/**
 * dsh-ntr shared contracts (browser-safe: pure types, constants and pure
 * string helpers — no side effects, no Node APIs, no SDK runtime values).
 *
 * This file is the BARREL: it declares nothing itself and only re-exports the
 * contract clusters under `src/protocol/`, so every existing `../protocol.ts`
 * import keeps resolving unchanged.
 *
 * Two planes:
 * - `AcpEvent`: host → browser, one JSON frame per `session/update` fold,
 *   permission round-trip, agent process status, and turn lifecycle.
 * - RPC payloads: browser → host unary calls on the `/acp` Connection channel.
 *
 * Security invariants encoded here (enforced host-side in impl.ts):
 * - A SESSION never names a program to spawn: `session/start` and the
 *   conversation↔agent binding only select a configured agent id and a cwd
 *   that must resolve inside the agent's allowed roots. Naming a program is
 *   a CONFIGURATION act instead — the browser may do it through `agent/save`
 *   / `agent/test`, both of which run the command through `validateAgentDef`
 *   (a command line, not a bare path) and both of which really spawn.
 * - Agent environment variables flow config → child process only.
 */

export type {
  AcpAgentDef,
  AcpAuthRegion,
  AcpDelegateConfig,
  AcpMcpServerDef,
  AcpMcpTransport,
  AcpPluginConfig,
} from './protocol/agent-def.ts'
export {
  AGENT_ICON_MAX_LENGTH,
  MCP_SERVER_NAME_MAX,
  MCP_SERVERS_MAX,
  configuredProgramKey,
  effectiveWriteTextFileEnabled,
  findAgentIconError,
  findMcpServersError,
  isAntigravityCommand,
  isCodeBuddyCommand,
  isOpenCodeCommand,
  isPiCommand,
} from './protocol/agent-def.ts'

export type {
  DoubaoCapabilities,
  DoubaoCapabilityText,
  DoubaoPromptInput,
} from './protocol/doubao-capability.ts'
export type {
  DoubaoLoginState,
  DoubaoLoginStatus,
  DoubaoLoginSurface,
} from './protocol/doubao-login.ts'
export {
  DOUBAO_CAPABILITIES,
  DOUBAO_CAPABILITY_COPY,
  DOUBAO_CAPABILITY_ERROR_CODE,
  DOUBAO_PROGRAM_KEY,
  doubaoToolAdvisorBlocked,
  isDoubaoCommand,
  isDoubaoProgramCommand,
  sanitizeDoubaoAgentDef,
} from './protocol/doubao-capability.ts'

export type {
  AcpPresetStatus,
  AcpReleaseCause,
  ActiveTurnView,
  AgentLogoutView,
  AgentProcessState,
  AgentRefusalDetail,
  AgentView,
  SessionBurst,
  SessionView,
} from './protocol/views.ts'

export type {
  SaveGateCancelPayload,
  SaveGateCancelResult,
  SaveGateFlushResult,
  SaveGateOutcome,
  SaveGateOutcomeView,
  SaveGatePendingView,
  SaveGateRetryPayload,
  SaveGateRetryResult,
  SaveGateStatus,
} from './protocol/save-gate.ts'

export { DEFAULT_SAVE_GATE_TIMEOUT_MS } from './protocol/save-gate.ts'

// ---- External subagent lifecycle (the plugin's own record) ----

export type {
  SubagentDetailEntry,
  SubagentDetailPayload,
  SubagentDetailResult,
  SubagentRecord,
  SubagentStatus,
} from './protocol-subagent.ts'
export { MAX_SUBAGENT_DETAIL_ENTRIES, MAX_SUBAGENT_RECORDS } from './protocol-subagent.ts'

export type {
  AgentSkillEntry,
  AgentSkillScope,
  AgentSkillsPayload,
  AgentSkillsResult,
} from './protocol/skills.ts'

export type {
  AcpEvent,
  PermissionAnswerCustom,
  PermissionAnswerInput,
  PermissionAnswers,
  PermissionAnswersInput,
  PermissionAskKind,
  PermissionOptionView,
  PermissionOutcome,
  PermissionQuestionOptionView,
  PermissionQuestionView,
} from './protocol/events.ts'

export type {
  ElicitationContentValue,
  ElicitationFieldKind,
  ElicitationFieldView,
  ElicitationOption,
  ElicitationOutcome,
  ElicitationRespondPayload,
  PendingElicitationFields,
  PendingElicitationView,
} from './protocol/elicitation.ts'
export {
  MAX_ELICITATION_DESC_CHARS,
  MAX_ELICITATION_FIELD_NAME_CHARS,
  MAX_ELICITATION_FIELDS,
  MAX_ELICITATION_MESSAGE_CHARS,
  MAX_ELICITATION_OPTION_LABEL_CHARS,
  MAX_ELICITATION_OPTION_VALUE_CHARS,
  MAX_ELICITATION_OPTIONS,
  MAX_ELICITATION_TITLE_CHARS,
} from './protocol/elicitation.ts'

export type {
  AgentAuthenticateReason,
  AgentAuthenticateResult,
  AgentAuthLogoutReason,
  AgentAuthLogoutResult,
  AgentAuthMethodsResult,
  AgentAuthMethodView,
  AgentDetectResult,
  AgentExposedModelsPayload,
  AgentIdPayload,
  AgentInstallPlan,
  AgentInstallResult,
  AgentSaveMode,
  AgentSavePayload,
  AgentSaveResult,
  AgentTestFailureKind,
  AgentTestResult,
  AgentsListResult,
  DefaultAgentResult,
  DefaultAgentSetPayload,
  DetectedAgentInfo,
  PermissionRespondPayload,
  PluginVersionResult,
  RpcResult,
  SessionConfigSetPayload,
  SessionIdPayload,
  SessionModeSetPayload,
  SessionPromptPayload,
  SessionPromptResult,
  SessionStartPayload,
  SessionsListResult,
  TranscriptGetPayload,
  TranscriptResult,
} from './protocol/rpc.ts'

export type {
  AcpAgentLastChoice,
  AcpConversationChoice,
  ChatBindPayload,
  ChatConfigSetPayload,
  ChatEffortSetPayload,
  ChatForkAdoptPayload,
  ChatForkAdoptResult,
  ForkHandoffReason,
  PendingForkHandoff,
  ChatModelSetPayload,
  ChatReleasePayload,
  ChatReleaseResult,
  ChatReleaseStatus,
  ChatSessionForkInfo,
  ChatSessionListResult,
  ChatSessionView,
  ChatSessionsListResult,
  ChatTranscriptPayload,
  ChatTranscriptResult,
  ChatTranscriptView,
} from './protocol/chat.ts'

export type {
  PluginBundleReloadState,
  PluginBundleReloadStatus,
  PluginReleaseNotes,
  PluginReloadActivity,
  PluginReloadInstallation,
  PluginReloadStatus,
  PluginUpdateState,
  PluginUpdateStatus,
} from './protocol/update.ts'

export { PLUGIN_REPO, pluginReleaseUrl, pluginRepoUrl } from './protocol/update.ts'

export type {
  AcpDelegateActivationOutput,
  AcpDelegateAsyncOutput,
  AcpDelegateErrorOutput,
} from './protocol/delegate.ts'

// ---- Advisor mode (native and NTR sessions × native model / ACP agent advisor) ----

export type {
  AcpAdvisorAcpConfig,
  AcpAdvisorAcpRef,
  AcpAdvisorActivity,
  AcpAdvisorCallLog,
  AcpAdvisorChannel,
  AcpAdvisorDefaultState,
  AcpAdvisorSessionConfig,
  AcpAdvisorSessionPatch,
  AcpAdvisorSessionRoute,
  AcpAdvisorDeliveryStatus,
  AcpAdvisorDeliveryTiming,
  AcpAdvisorInterventionMode,
  AcpAdvisorModelInfo,
  AcpAdvisorModelInfoPayload,
  AcpAdvisorModelInfoResult,
  AcpAdvisorModelOption,
  AcpAdvisorModelRef,
  AcpAdvisorModelsResult,
  AcpAdvisorPresetOption,
  AcpAdvisorPresetsResult,
  AcpAdvisorMode,
  AcpAdvisorOutcome,
  AcpAdvisorPatch,
  AcpAdvisorResult,
  AcpAdvisorReviewPhase,
  AcpAdvisorRpcFace,
  AcpAdvisorSessionResult,
  AcpAdvisorSessionSetPayload,
  AcpAdvisorSessionState,
  AcpAdvisorSetPayload,
  AcpAdvisorSettings,
  AcpAdvisorTestResult,
  AcpAdvisorTrigger,
} from './protocol/advisor.ts'
export {
  ADVISOR_CHANNELS,
  ADVISOR_DEFAULT_STATES,
  ADVISOR_DEFAULT_DELIVERY_REVIEW,
  ADVISOR_DEFAULT_MAX_INTERVENTIONS,
  ADVISOR_DEFAULT_NATIVE_ENABLED,
  ADVISOR_DEFAULT_SHOW_CONTROL,
  ADVISOR_DEFAULT_TIMEOUT_MS,
  ADVISOR_EFFORT_MAX,
  ADVISOR_INTERVENTION_MODES,
  ADVISOR_MODES,
  ADVISOR_MAX_FALLBACKS,
  ADVISOR_MAX_MAX_INTERVENTIONS,
  ADVISOR_MAX_STEPS,
  ADVISOR_MAX_TIMEOUT_MS,
  ADVISOR_MAX_TOOL_CALLS,
  ADVISOR_MIN_MAX_INTERVENTIONS,
  ADVISOR_MIN_STEPS,
  ADVISOR_MIN_TIMEOUT_MS,
  ADVISOR_MIN_TOOL_CALLS,
  DEFAULT_ADVISOR_MODE,
  DEFAULT_ADVISOR_STEPS,
  DEFAULT_ADVISOR_SETTINGS,
  DEFAULT_ADVISOR_TOOL_CALLS,
  advisorAcpKey,
  advisorAvailable,
  advisorChannelConfigured,
  advisorDefaultPatch,
  advisorDefaultState,
  advisorSessionSettings,
  advisorMasterEnabled,
  advisorModelKey,
  advisorModelStale,
  advisorPresetAllowed,
  advisorSessionEnabled,
  advisorSessionVisible,
  advisorToolActive,
  advisorToolAvailable,
} from './protocol/advisor.ts'

export type {
  AcpApprovalDeadlines,
  AcpAutoDefaultAnswer,
  AcpDelegateAgentDefaults,
  AcpDelegatePolicy,
  AcpDelegateSettings,
  AcpIdleRelease,
  AcpStartSessionOpts,
  AcpHeroBackdrop,
  AcpHeroBackdropDensity,
  AcpHeroBackdropMotion,
  AcpHeroBackdropSize,
  AcpHeroBackdropStyle,
  AcpTagHalo,
  HeroBackdropResult,
  HeroBackdropSetPayload,
  ApprovalDeadlineKey,
  ApprovalDeadlinePatch,
  ApprovalDeadlinesResult,
  ApprovalDeadlinesSetPayload,
  AutoDefaultResult,
  DelegateGuidance,
  DelegateResult,
  DelegateSetPayload,
  DelegateSettingKey,
  IdleReleaseResult,
  IdleReleaseSetPayload,
  PermissionTimeoutMode,
  QuestionTimeoutMode,
  SessionTitlePrefixMode,
  SessionTitlePrefixResult,
  SessionTitlePrefixSetPayload,
  AcpHostMcpServerSummary,
  AcpSharedMcpSettings,
  SharedMcpResult,
  SharedMcpSetPayload,
  SkillsMcpResult,
  SkillsMcpSetPayload,
  TagHaloResult,
  TagHaloSetPayload,
} from './protocol/ui.ts'

export {
  DEFAULT_DELEGATE_CONTINUABLE,
  DEFAULT_DELEGATE_GUIDANCE,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_MODE_MAX,
  AGENT_TITLE_SHORT_NAMES,
  DEFAULT_SESSION_TITLE_PREFIX,
  DEFAULT_SESSION_TITLE_PREFIX_MODE,
  SESSION_TITLE_PREFIX_MODES,
  SESSION_TITLE_SHORT_NAME_MAX,
  hasPresetTitleShortName,
  isValidTitleShortNameKey,
  normalizeSessionTitlePrefixMode,
  normalizeTitleShortName,
  normalizeTitleShortNames,
  presetTitleShortName,
  resolveSessionTitlePrefix,
  resolveTitlePrefixMode,
  DEFAULT_HERO_BACKDROP,
  DEFAULT_TAG_HALO,
  normalizeHeroBackdrop,
  DELEGATE_GUIDANCE,
  DELEGATE_DESCRIPTION_MAX,
  DELEGATE_IDENTITY_MAX,
  DELEGATE_TIMEOUT_MAX_MS,
  DELEGATE_TIMEOUT_MIN_MS,
  IDLE_RELEASE_MS,
  SESSION_TITLE_PREFIX,
} from './protocol/ui.ts'

export type {
  AcpAgentCatalog,
  AcpCatalogChoice,
  AcpCatalogOption,
  AgentCatalogExtraOption,
  AgentCatalogResult,
  AgentProbeModelsResult,
  AgentProbeThoughtSummary,
} from './protocol/catalog.ts'

export { effectiveExposedModels } from './protocol/catalog.ts'

export type {
  AgentSessionCapsResult,
  AgentSessionArchiveDshPayload,
  AgentSessionArchiveDshResult,
  AgentSessionDeleteBatchFailure,
  AgentSessionDeleteBatchPayload,
  AgentSessionDeleteBatchResult,
  AgentSessionDeletePayload,
  AgentSessionDeleteResult,
  AgentSessionListPayload,
  AgentSessionListResult,
  NativeSessionDeleteSource,
  NativeSessionItemView,
  NativeSessionLinkedDshView,
  NativeSessionListPage,
  NativeSessionListSource,
  NativeSessionOwnerView,
  NativeSessionRow,
} from './protocol/session-admin.ts'
export {
  SESSION_ADMIN_BATCH_DELETE_MAX,
  SESSION_ADMIN_CURSOR_MAX,
  SESSION_ADMIN_CWDS_MAX,
  SESSION_ADMIN_CWD_MAX,
  SESSION_ADMIN_DIRS_MAX,
  SESSION_ADMIN_ID_MAX,
  SESSION_ADMIN_LIST_MAX,
  SESSION_ADMIN_PREVIEW_MAX,
  SESSION_ADMIN_TITLE_MAX,
  SESSION_ADMIN_UPDATED_MAX,
} from './protocol/session-admin.ts'

export type {
  AgentUsageBucket,
  AgentUsageDetail,
  AgentUsageGroup,
  AgentUsagePayload,
  AgentUsageResult,
  AgentUsageStatus,
  AgentUsageWebAuth,
  DoubaoCheckinActionResult,
  DoubaoCheckinActionState,
  DoubaoCheckinInfo,
  DoubaoCheckinState,
  DoubaoQuotaAuthState,
  DoubaoQuotaAuthStatus,
  DoubaoQuotaAuthSurface,
} from './protocol/usage.ts'

export type {
  AcpAgentDiagnostics,
  AcpDiagnosticsSnapshot,
  AcpDiagnosticsTrigger,
  AcpDiagnosticsTriggerKind,
  AcpPendingAskDiagnostics,
  AcpSessionDiagnostics,
  AcpTranscriptFrameSummary,
  DiagnosticsListResult,
  DiagnosticsReadPayload,
  DiagnosticsReadResult,
  DiagnosticsReportFile,
  DiagnosticsSnapshotPayload,
  DiagnosticsSnapshotResult,
} from './protocol/diagnostics.ts'

export {
  DIAGNOSTICS_FRAME_PREVIEW_CHARS,
  DIAGNOSTICS_KEPT_FILES,
  DIAGNOSTICS_MAX_SESSIONS,
  DIAGNOSTICS_MAX_STORED,
  DIAGNOSTICS_STDERR_LINES,
  DIAGNOSTICS_TRANSCRIPT_FRAMES,
} from './protocol/diagnostics.ts'

export type {
  GenerateMessage,
  GenerateMessageSource,
  GenerateOptions,
  LlmAdapterLike,
  LlmImageRequestInput,
  LlmImageRequestTarget,
  LlmModelInfo,
  LlmModelReasoningInfo,
  LlmProviderInfo,
  LlmReasoningEffortInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  StreamChunk,
} from './protocol/llm.ts'

export type {
  AcpPlanEntry,
  AcpPlanRawStatus,
  AcpPlanStatus,
} from './protocol/plan.ts'
export {
  extractPlanFromToolUpdate,
  isPlanToolName,
  normalizePlanEntries,
  normalizePlanStatus,
  planToolNameOf,
} from './protocol/plan.ts'
