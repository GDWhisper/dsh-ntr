/**
 * Pure host-side logic for dsh-ntr: config validation, workspace guard,
 * child env assembly, agent-skill flavor matching and frontmatter parsing,
 * capped transcript, event hub, and the RPC dispatcher. No Node imports, no
 * SDK imports — everything here is testable with plain fakes.
 *
 * This file is the BARREL only: it declares nothing and re-exports the clusters
 * under `src/impl/`, so every existing `../impl.ts` import keeps resolving
 * unchanged.
 */

import { randomUUID } from './ids.ts'

export { randomUUID }

export { AcpError } from './impl/errors.ts'

// ---- Config validation ----

export {
  APPROVAL_DEADLINE_MAX_MS,
  APPROVAL_DEADLINE_MIN_WAIT_MS,
  normalizeApprovalWindow,
  normalizeExposedModels,
  parsePersistedApprovalDeadlines,
  parsePersistedDisabledMcpNames,
  validateAgentDef,
  validateApprovalDeadlineMs,
  validateApprovalDeadlines,
  validateConfig,
  validateDelegateConfig,
  validateDelegateContinuable,
  validateDelegateGuidance,
  validateDelegateMs,
  validateDelegateSettings,
  validateIdleReleaseMs,
  validateDisabledMcpNames,
  validateMcpServers,
  validatePermissionTimeoutMode,
  validateQuestionTimeoutMode,
  validateHeroBackdrop,
  validateTagHalo,
} from './impl/validate.ts'

// ---- Command lines ----

export { quoteCommandToken, splitCommandLine, tokenizeCommandLine } from './impl/command-line.ts'

// ---- Native delegation label routing + diagnostic bounding ----

export type { DelegateLabelChoices } from './impl/delegate-label.ts'
export {
  DELEGATE_LABEL_SUMMARY_MAX,
  DELEGATE_NOTES_RESERVE_BYTES,
  DIAGNOSTIC_TRUNCATION_SUFFIX,
  MAX_DELEGATE_DIAGNOSTIC_BYTES,
  agentIdFromDelegateLabel,
  delegateChoicesFromLabel,
  delegateLabel,
  displayDelegateLabel,
  mergeDelegateDiagnostic,
  truncateDelegateDiagnostic,
} from './impl/delegate-label.ts'

// ---- Native delegation choice planning (pure; live session/new is the authority) ----

export type { DelegateChoiceSet, DelegateChoiceWrite, DelegateLiveOptions } from './impl/delegate-choices.ts'
export { planDelegateEffort, planDelegateModeAndModel } from './impl/delegate-choices.ts'

// ---- Delegation roster text (pure; rendered into the tool schema) ----

export type { DelegateAgentDoc, DelegateRosterOptions, DelegateRosterSettings, ResolveDelegateAgentInput, ResolveDelegateAgentResult } from './impl/delegate-doc.ts'
export { delegateAgentDoc, delegateAgentDocs, delegateAgentDocLine, delegateRosterDigest, delegateRosterDocs, delegateRosterText, orderDelegateAgentViews, resolveDelegateAgentTarget } from './impl/delegate-doc.ts'

// ---- Workspace guard ----

export type { LocalFileUrlHead } from './impl/paths.ts'
export { canonicalizeFsPath, classifyLocalFileUrlHead, isAbsolutePath, isUnderPath, resolveFsPath, resolveSessionAdminCwd, resolveSessionCwd } from './impl/paths.ts'

// ---- Child environment ----

export { childEnv } from './impl/env.ts'

// ---- Model catalog ----

export {
  MAX_CONFIG_OPTIONS_BYTES,
  buildAdapterModelId,
  hasUnambiguousModelSelector,
  mergeCatalogShape,
  modesDuplicateThought,
  modesFromConfigOptions,
  modeOptionFromModes,
  modesRestateThoughtOption,
  parseCatalogOptions,
  splitAdapterModelId,
  usableConfigOptions,
} from './impl/catalog.ts'

// ---- ACP tool-call notifications ----

// ---- ACP v2 wire normalization ----

export { parseAcpV2QuotaPools } from './impl/acp-v2-quota.ts'
export type {
  AcpProtocolPhase,
  AcpV2IdleResolution,
  AcpV2InitializeSummary,
  AcpV2LaunchInfo,
  AcpV2NormalizedUpdate,
  AcpV2PermissionRequest,
  AcpV2SessionResult,
} from './impl/acp-v2.ts'
export {
  acpV2ContentText,
  acpV2IdleOutcome,
  acpV2LaunchInfoOf,
  isAcpV2OnlyFailure,
  normalizeAcpV2Initialize,
  normalizeAcpV2PermissionRequest,
  normalizeAcpV2SessionResult,
  normalizeAcpV2Update,
  toAcpV2McpServers,
  withAcpV2ChildMarker,
  withAcpV2ChildSessionMarker,
} from './impl/acp-v2.ts'

export type { AcpContentRow, AcpDiffPayload, AcpToolCallDelta, AcpToolCallSnapshot } from './impl/content.ts'
export {
  ACP_V2_CHILD_SESSION_META_KEY,
  ACP_V2_PARENT_CALL_META_KEY,
  ACP_TOOL_CALL_NAME,
  BOOKKEEPING_UPDATES,
  USER_ECHO_UPDATES,
  acpV2ChildSessionIdOf,
  acpContentRows,
  acpToolCallArgsOf,
  acpToolCallDelta,
  acpToolCallFromUpdate,
  describeUnhandledUpdate,
  dumpJson,
  formatAcpDiff,
  isAcpToolContinuation,
  isAcpV2ProjectedUpdate,
  isChildSessionUpdate,
  isFinalToolCallStatus,
  subagentParentToolCallIdOf,
  updateContentToText,
} from './impl/content.ts'

// ---- Context compaction helpers ----

export {
  CompactionEnvelopeFilter,
  compactCompletionLine,
  compactionContentText,
  compactionDisplayText,
  formatCompactionNotification,
  isCompactCommand,
  stripCompactionEnvelope,
} from './impl/compaction.ts'

// ---- Prompt images and the forwarded prompt ----

export type { PromptContentBlock, PromptImageContent, PromptTextContent } from './impl/image.ts'
export {
  detectImageMimeFromMagic,
  guessImageMimeType,
  isLocalFilePath,
  parseImageDataUrl,
  resolveImageContent,
} from './impl/image.ts'
export { normalizeFileUrlToPath, resolveImageAttachmentFromContext } from './impl/attachments.ts'
export type { AcpEmbeddedResourceBlock, ForwardContentBlock, PromptFileContent, ResolvedAcpPromptBlock } from './impl/file-attachments.ts'
export {
  MAX_EMBEDDED_TEXT_BYTES,
  downgradeUnsupportedResourceBlocks,
  formatFileBytes,
  formatFileReferenceText,
  guessFileMimeType,
  pathToFileUrl,
  resolveFileAttachment,
  resolveProjectedFileHandleText,
  resolvePromptContentBlocks,
} from './impl/file-attachments.ts'
export { MarkdownFileLinkRewriter, normalizeMarkdownFileLinks, rewriteStreamFileLinks } from './impl/file-links.ts'

export type { ForwardPromptSelection } from './impl/forward.ts'
export { SESSION_TITLE_PLACEHOLDER_MAX, extractSessionTitlePlaceholder, selectForwardPrompt } from './impl/forward.ts'

export type { ForkHandoffBlockLike, ForkHandoffMessageLike, ForkHandoffOptions } from './impl/fork-handoff.ts'
export { DEFAULT_FORK_HANDOFF_MAX_CHARS, buildForkHandoffPrefix, prependHandoffToPrompt } from './impl/fork-handoff.ts'

// ---- Phase 1 ACP local-continuable interop contracts ----

export type { ChildPromptAdmission, InteropMessageKind, InteropMessageSource, LocalChildIdentity } from './impl/interop-contract.ts'
export { BROWSER_PROMPT_SENDER, interopMessageAllowed, promptSourceOf } from './impl/interop-contract.ts'

// ---- Local continuable cancel-and-reopen handoff ----

export { LOCAL_REPROMPT_HANDOFF_MAX, composeLocalReprompt, localRepromptHandoff } from './impl/local-reprompt.ts'

// ---- Permission vocabulary ----

export type { PendingPermissionFields, PendingPermissionView } from './impl/permission.ts'
export {
  AGY_QUESTION_TOOL_CALL_PREFIX,
  AGY_SECURITY_WARNING_META_KEY,
  AUTO_OPTION_KIND_PRIORITY,
  DELEGATE_AUTO_KIND_PRIORITY,
  SECURITY_WARNING_MAX_CHARS,
  permissionAskKind,
  permissionOptionWarning,
  permissionReplayFrames,
  permissionRequestFrame,
  permissionToolKind,
  permissionToolPaths,
  isReadOnlyToolKind,
  pickAutoOption,
  pickQuestionDefault,
} from './impl/permission.ts'

// ---- CodeBuddy questions (answered over a private extension, not `optionId`) ----

export {
  CODEBUDDY_META_NAMESPACE,
  CODEBUDDY_QUESTION_LIMITS,
  CODEBUDDY_QUESTION_TOOL,
  CODEBUDDY_RESOLVE_METHOD,
  CODEBUDDY_TOOL_NAME_META_KEY,
  codebuddyAnswersFor,
  codebuddyAskKindOf,
  codebuddyQuestionsOf,
  normalizeCodebuddyAnswers,
  parseCodebuddyAnswers,
  pickCodebuddyDefault,
} from './impl/codebuddy-ask.ts'

// ---- CodeBuddy login state (private ACP extension) ----

export type { CodebuddyAuthState } from './impl/codebuddy-auth.ts'
export {
  CODEBUDDY_USER_INFO_METHOD,
  CODEBUDDY_USER_INFO_TIMEOUT_MS,
  codebuddyAuthStateOf,
} from './impl/codebuddy-auth.ts'

// ---- Shared pending human-input ledger ----

export type { PendingRequestEntry, PendingRequestLedgerOptions } from './impl/pending-request.ts'
export { PendingRequestLedger, pendingReplayFrames } from './impl/pending-request.ts'

// ---- ACP form elicitation ----

export type { ParsedElicitationForm, PendingElicitationEntry } from './impl/elicitation.ts'
export {
  ElicitationLedger,
  elicitationReplayFrames,
  elicitationRequestFrame,
  parseElicitationForm,
  validateElicitationOutcome,
} from './impl/elicitation.ts'

// ---- Agent skills (pure half) ----

export type { SkillDirTable, SkillFlavor } from './impl/skills.ts'
export {
  GENERIC_SKILL_DIRS,
  SKILL_DIRS_BY_FLAVOR,
  SKILL_SCAN_LIMITS,
  formatSkillMentionPrompt,
  formatSkillPathDestination,
  parseSkillFrontmatter,
  skillFlavorOf,
  skillMentionToken,
  skillMetadata,
} from './impl/skills.ts'

// ---- The agent preset a session runs ----

export type { RosterPresetRow, SessionCatalogLike, SessionLogLike } from './impl/session-log.ts'
export {
  ACP_PRESET_SOURCE,
  acpPresetStatusFromRoster,
  appendExternalSubagentCatalog,
  sessionAgentPreset,
  sessionAgentPresetFromLog,
} from './impl/session-log.ts'

// ---- Worker lifecycle records (pure half; persistence lives in `src/bridge/`) ----

export {
  ACP_TOOL_RAW_MAX,
  boundSubagentDetailEntry,
  capSubagentRecords,
  normalizeSubagentRecord,
  normalizeSubagentRecordMap,
  subagentToolCallId,
} from './subagent-records.ts'

// ---- Advisor mode (pure half) ----

export type { AdvisorVerdict } from './impl/advisor-verdict.ts'
export { ADVISOR_NO_CONCERNS, parseAdvisorVerdict, stripAdvisorMarkers } from './impl/advisor-verdict.ts'

export {
  parsePersistedAdvisor,
  resolveAdvisorEffort,
  validateAdvisorAcpConfig,
  validateAdvisorAcpRef,
  validateAdvisorModelRef,
  validateAdvisorPatch,
  validateAdvisorSessionRoute,
} from './impl/advisor-settings.ts'

export type { AdvisorAccess, AdvisorRelayMessage, AdvisorReviewKind, AdvisorRunKind, AdvisorToolFailure } from './impl/advisor-prompt.ts'
export {
  ADVISOR_SOURCE_FORM,
  ADVISOR_SOURCE_KIND,
  ADVISOR_TOOL_DESCRIPTION,
  ADVISOR_TOOL_GUIDANCE,
  ADVISOR_TOOL_MCP_DESCRIPTION,
  ADVISOR_TOOL_NAME,
  advisorAcpSystemPrompt,
  ADVISOR_ACP_CONTINUATION_NOTE,
  advisorConsultNote,
  advisorRelayPreamble,
  advisorReviewNote,
  advisorSystemPrompt,
  advisorToolFailureText,
  advisorToolSystemPrompt,
  buildAdvisorRelayMessage,
  buildAdvisorRelayText,
  escapeAdvisorAdvice,
  isAdvisorRelaySource,
} from './impl/advisor-prompt.ts'

export {
  ADVISOR_WORKSPACE_FILES_MAX,
  ADVISOR_WORKSPACE_SUMMARY_MAX_CHARS,
  summarizeAdvisorWorkspaceStatusChange,
} from './impl/advisor-workspace.ts'

export type {
  AdvisorBlockLike,
  AdvisorDiffParts,
  AdvisorMessageLike,
  AdvisorMessageSourceLike,
  AdvisorTranscriptInput,
  AdvisorTranscriptResult,
} from './impl/advisor-transcript.ts'
export {
  ADVISOR_DEFAULT_CONTEXT_WINDOW,
  ADVISOR_DIFF_MAX_CHARS,
  ADVISOR_IMAGE_BUDGET_RATIO,
  ADVISOR_IMAGE_MAX_BYTES,
  ADVISOR_IMAGE_OMITTED,
  ADVISOR_IMAGE_TOKEN_ESTIMATE,
  ADVISOR_OMITTED_MARKER,
  ADVISOR_OUTPUT_RESERVE_TOKENS,
  ADVISOR_REQUEST_MAX_BYTES,
  ADVISOR_SAFETY_MIN_TOKENS,
  ADVISOR_SAFETY_RATIO,
  ADVISOR_TOOL_RESULT_MAX_CHARS,
  ADVISOR_TRANSCRIPT_INTRO,
  advisorContextBudgetTokens,
  advisorImageBase64Bytes,
  buildAdvisorTranscript,
  escapeAdvisorTranscriptText,
  estimateAdvisorTokens,
  formatAdvisorWorkspaceDiff,
  utf8ByteLength,
} from './impl/advisor-transcript.ts'

export type {
  AdvisorDeltaCursor,
  AdvisorDeltaInput,
  AdvisorDeltaPlan,
  AdvisorDeltaStats,
} from './impl/advisor-delta.ts'
export {
  ADVISOR_DELTA_DIFF_CLEARED,
  ADVISOR_DELTA_PREFACE,
  advanceAdvisorDeltaCursor,
  advisorAnchorOf,
  advisorMessageId,
  advisorMessageSignature,
  initialAdvisorDeltaCursor,
  prepareAdvisorDelta,
} from './impl/advisor-delta.ts'

// ---- Runtime: transcript, event hub, permission ledger ----

export type { PendingPermission } from './impl/runtime.ts'
export { EventHub, PermissionLedger, Transcript } from './impl/runtime.ts'

// ---- Turn token usage ----

export type { AcpTurnUsage } from './impl/turn-usage.ts'
export { extractCodebuddyUsage, normalizePromptUsage } from './impl/turn-usage.ts'
export { TurnCreditsAccumulator, cumulativeCreditOf } from './impl/turn-credits.ts'

// ---- Antigravity account usage (pure half) ----

export { agyUsageArgs, parseAgyUsageOutput } from './impl/agy-usage.ts'

// ---- Doubao web-session account usage (pure half) ----

export {
  DOUBAO_BROWSER_COMMANDS,
  DOUBAO_QUOTA_BASE,
  DOUBAO_QUOTA_USER_AGENT,
  DOUBAO_WEB_DESKTOP_PARAMS,
  DOUBAO_WEB_LOGIN_URL,
  doubaoBrowserCandidates,
  doubaoCookieHeader,
  doubaoCookiesFromHeader,
  hasDoubaoLoginCookie,
  isDoubaoDomain,
  normalizeDoubaoQuota,
} from './impl/doubao-quota.ts'
export type { DoubaoQuotaSnapshot, DoubaoWebCookie } from './impl/doubao-quota.ts'
export {
  DOUBAO_MODEL_RATE_LABEL_MAX_CHARS,
  DOUBAO_MODEL_RATE_TAG_MAX_CHARS,
  DOUBAO_MODEL_RATES_MAX_MODELS,
  doubaoModelRateText,
  parseDoubaoDeviceId,
  parseDoubaoModelRates,
} from './impl/doubao-model-rates.ts'
export {
  DOUBAO_CHECKIN_CLAIM_PATH,
  DOUBAO_CHECKIN_DETAIL_PATH,
  DOUBAO_CHECKIN_GROUP,
  DOUBAO_CHECKIN_PAGE_URL,
  DOUBAO_CHECKIN_TASK,
  DOUBAO_CHECKIN_UA_MARKER,
  doubaoCampaignGroup,
  doubaoCheckinButtonExpression,
  doubaoCheckinErrorCode,
  doubaoCheckinIdentityExpression,
  isDoubaoCampaignMissingError,
  parseDoubaoCheckinClaim,
  parseDoubaoCheckinDetail,
} from './impl/doubao-checkin.ts'
export type { DoubaoDailyTaskSummary } from './impl/doubao-checkin.ts'

// ---- Native session local fallbacks (pure half) ----

export {
  AGY_CLEAN_MAX_OUTPUT_BYTES,
  AGY_CLEAN_TIMEOUT_MS,
  CODEBUDDY_DISK_PROJECTS_MAX,
  CODEBUDDY_DISK_SCAN_CANDIDATES_MAX,
  CODEBUDDY_DISK_SCAN_FILES_MAX,
  CODEBUDDY_HEADER_BYTES_MAX,
  CODEBUDDY_HEADER_LINES_MAX,
  CODEBUDDY_HEARTBEAT_FILES_MAX,
  CODEBUDDY_OWNED_ENTRIES_MAX,
  agyCleanRedirectHome,
  agyConversationsCleanArgs,
  agyDryRunConfirmsSession,
  cleanCliDetail,
  codeBuddyConfigDir,
  hasAgyCleanSkip,
  nativeSessionCanDelete,
  nativeSessionCanList,
  nativeSessionDeleteSource,
  nativeSessionFileIdOk,
  nativeSessionListSource,
  parseCodeBuddyTranscriptLine,
  sameCwdForList,
} from './impl/native-session-fallback.ts'

// ---- RPC surface ----

export type { AcpManager } from './impl/dispatch.ts'
export { agentSaveAction, dispatchRpc, emptySaveGateStatus } from './impl/dispatch.ts'
