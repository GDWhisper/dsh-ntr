/**
 * ACP client bridge: one child process per configured agent definition,
 * multiplexing any number of ACP sessions over the stdio connection.
 *
 * The browser NEVER reaches this layer directly; it goes through the `/acp`
 * Connection RPC channel (authenticated) into `BridgeManager`, which is the
 * only object allowed to spawn a configured command.
 */

export {
  PLUGIN_VERSION,
  SINGLE_SESSION_PROGRAMS,
  isPerSessionAgent,
  isSingleSessionProgram,
  isSingleSessionProtocolAgent,
  shouldIsolateScope,
  bridgeKey,
  perSessionLaunchArgs,
  perSessionLaunchEnv,
} from './bridge/identity.ts'
export type { BridgeScope, SingleSessionAgentRef } from './bridge/identity.ts'
export type { AcpModeResolver, BridgeTuning, DshAgentLike, SessionWorkspaceResolver, StartAttempt, SubagentCatalogReporter, BridgeReleaseReport, BridgeReleasedEntry, BridgeReleaseSkipReason, BridgeSkippedEntry } from './bridge/types.ts'
export { ACP_PRESET_ID, AGENT_PRESETS, defaultAgentWorkspace, ensureDefaultWorkspace, pluginStateDir, rewriteLegacyWorkspaceRoots } from './bridge/state-paths.ts'
export type { AgentPreset } from './bridge/state-paths.ts'
export { detectHostAgents, ensureAgentExecutable, findExecutable, killProcessTree, npmInstallGlobal, windowsShimLaunch } from './bridge/process.ts'
export type { ExecutableResolution, ShimLaunch } from './bridge/process.ts'
export { ACP_ROUTE_BINDING_KEY, BACKGROUND_FAILURE_WAKE_TEXT, BACKGROUND_REPORT_FORM, BACKGROUND_REPORT_LOST_TEXT, BACKGROUND_REPORT_SOURCE, backgroundReportOf, localChildRegistry, recordAcpToolOutput, releaseAllToolOutputWaiters, rememberLocalChild, routeBindingRegistry, waitForToolOutput } from './bridge/registries.ts'
export type { AcpLocalChildRuntime, AcpRouteBindingRegistry, BackgroundWake } from './bridge/registries.ts'
export { AsyncQueue } from './bridge/async-queue.ts'
export { permissionToolName } from './bridge/turn-facts.ts'
export { agentRefusalDetail, permissionAskReason, subagentDispatchLabel } from './bridge/shape.ts'
export { AgyTranscriptTail, agyStoreRoot, agyTranscriptPaths, isAntigravityAgent, lateAnswerText, parseAgyConversationId, parseTranscriptStep } from './bridge/agy-transcript.ts'
export type { TranscriptStep } from './bridge/agy-transcript.ts'
export { AgyLateOutputService } from './bridge/agy-late-output.ts'
export { AgentBridge } from './bridge/agent-bridge.ts'
export { classifyTestFailure } from './bridge/test-failure.ts'
export { BridgeManager } from './bridge/manager.ts'
export { AcpLlmAdapter } from './bridge/adapter.ts'
export { NTR_LLM_DEFAULT_TIMEOUT_MS, NtrLlmService } from './bridge/ntr-llm-service.ts'
export type { NtrLlmAgentInfo, NtrLlmContentPart, NtrLlmHost, NtrLlmModelInfo, NtrLlmServiceApi, NtrLlmStreamChunk, NtrLlmStreamRequest } from './bridge/ntr-llm-service.ts'
export { AcpDelegateService, acpDelegateToolDefinition, autoPolicyFor } from './bridge/delegate-service.ts'
export { AcpAdvisorService } from './bridge/advisor-service.ts'
export type { AcpAdvisorHost, AdvisorAgentLike, AdvisorLlmChunk, AdvisorLlmLike, AdvisorLlmModelInfoLike, AdvisorNtrPort, AdvisorSessionLike, AdvisorSessionStoreLike } from './bridge/advisor-service.ts'
export { AcpAdvisorBindingStore } from './bridge/advisor-acp-store.ts'
export type { StoredAdvisorAcpBinding } from './bridge/advisor-acp-store.ts'
export type { AdvisorAcpPort } from './bridge/advisor-acp.ts'
export { commitNtrAdvisorTail, notifyNtrAdvisorToolCompleted, ntrAdvisorMessages, resetNtrAdvisorTail, setNtrAdvisorToolObserver } from './bridge/advisor-ntr.ts'
export { readAdvisorWorkspaceDiff, readAdvisorWorkspaceStatus } from './bridge/advisor-diff.ts'
export { appendAdvisorSessionConfig, appendAdvisorSessionRecord, readAdvisorSessionConfig, readAdvisorSessionRecord } from './bridge/advisor-record.ts'
export { AcpAdvisorToolRegistration, advisorToolDefinition } from './bridge/advisor-tool.ts'
export type { AdvisorToolExecLike, AdvisorToolHost, AdvisorToolRegistrationCtx, AdvisorToolRegistrationDeps } from './bridge/advisor-tool.ts'
export { AdvisorConsultSurface } from './bridge/advisor-consult.ts'
export type { AcpDelegateHost, AcpDelegatePolicy, AcpDelegateResult, AcpDelegateExecute, AcpDelegateActivationExecute, AcpDelegateExecContext, AcpDelegateResolved, AcpDelegateRunHandle, AcpDelegateSettlement } from './bridge/delegate-service.ts'
export { ACP_SUBAGENT_PROVIDER, AcpSubagentProvider, acpDelegateActivationExecute, delegateCwdFence } from './bridge/delegate-provider.ts'
export type { DelegateSubagentsLike } from './bridge/delegate-provider.ts'
export { ACP_LOCAL_SUBAGENT_PROVIDER, AcpLocalSubagentProvider, acpLocalDelegateLabel } from './bridge/acp-local-provider.ts'
export { SubagentRouteBinder } from './bridge/subagent-route-binder.ts'
export type { SubagentRouteBinderHost } from './bridge/subagent-route-binder.ts'
export { AcpChildPolicyService } from './bridge/delegate-policy.ts'
export type { AcpChildPolicyAudit, AcpChildPolicyHost } from './bridge/delegate-policy.ts'
export { AcpChildLifecycle } from './bridge/acp-child-lifecycle.ts'
export type { AcpChildLifecycleHost } from './bridge/acp-child-lifecycle.ts'
export { AgentMessageForward } from './bridge/agent-message-forward.ts'
export type { AgentMessageForwardHost, PreToolDecisionLike, SendMessageExecutionLike } from './bridge/agent-message-forward.ts'
export { AcpChildTurnWatchdog } from './bridge/acp-child-watchdog.ts'
export type { AcpChildTurnWatchdogHost } from './bridge/acp-child-watchdog.ts'
export { AcpDelegateRegistration } from './bridge/delegate-registration.ts'
export type { DelegateRegistrationCtx } from './bridge/delegate-registration.ts'
export { acpReleaseToolDefinition } from './bridge/release-tool.ts'
export type { AcpReleaseHost, AcpReleaseOutput } from './bridge/release-tool.ts'
export { AcpDelegateForceMask, DELEGATE_FORCE_DENY_CANDIDATES } from './bridge/delegate-force-mask.ts'
export type { DelegateForceMaskCtx } from './bridge/delegate-force-mask.ts'
export { AcpVirtualToolRegistration, acpVirtualToolDefinition, admitsAcpVirtualTool } from './bridge/virtual-tool-registration.ts'
export type { VirtualToolRegistrationCtx, VirtualToolSource, VirtualToolWhenContext } from './bridge/virtual-tool-registration.ts'
export {
  HOST_MCP_CLIENT_PLUGIN,
  HOST_MCP_MANAGER_SERVER_PLUGIN,
  mergeHostMcpSnapshots,
  readHostMcpSnapshot,
  readHostMcpSources,
  readLoaderMcpSnapshot,
  type HostMcpLoaderEntryLike,
  type HostMcpLoaderLike,
  type HostMcpManagerLike,
  type HostMcpSnapshot,
  type HostMcpSources,
} from './bridge/host-mcp.ts'
export { DSH_ACP_SUBAGENTS_MCP_NAME, dshInteropMcpServer, type InteropMcpLiveTarget } from './bridge/mcp.ts'
export { InteropTokenStore, createInteropBridgeSeam, type InteropCallerBinding, type InteropMcpBridgeSeam } from './bridge/interop-mcp-tokens.ts'
export { InteropMcpAccessGate, createInteropAccessGate, type InteropAccessContextHost, type InteropAgentInboxLike, type InteropCallerAgentLike, type InteropDescendantEntry, type InteropInboxMessageLike, type InteropMcpAccessHost, type InteropAccessResult } from './bridge/interop-mcp-access.ts'
export { INTEROP_SUPPORTED_PROTOCOL_VERSIONS, InteropMcpHttpServer, type InteropMcpHttpHandler, type InteropMcpToolResult } from './bridge/interop-mcp-http.ts'
export { InteropMcpService, type InteropChildRunState, type InteropMcpServiceHost } from './bridge/interop-mcp-service.ts'
export { createInteropMcpRuntime, type InteropRuntimeDeps } from './bridge/interop-mcp-runtime.ts'
export { SettlementDeferral, extractSettledContent, type SettlementDeferralHost } from './bridge/settlement-deferral.ts'
