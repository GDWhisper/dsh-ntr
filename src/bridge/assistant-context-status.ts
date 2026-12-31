/**
 * Pure ACP context-status projection (token estimate and cold-wake hint) for
 * the hosted personal assistant.
 */
import type { AssistantChatMessage, AssistantSettings } from '../protocol/assistant.ts'
import {
  estimateAssistantTokens,
  resolveAssistantContextSettings,
  type AssistantContextStatusView,
} from '../protocol/assistant-context.ts'

export function buildAcpContextStatus(
  messages: readonly AssistantChatMessage[],
  settings: AssistantSettings,
  now: number,
): AssistantContextStatusView {
  const ctxSettings = resolveAssistantContextSettings(settings.context)
  const lastTurnAt = messages.length > 0 ? messages[messages.length - 1]!.createdAt : undefined
  const idleMs = lastTurnAt === undefined ? undefined : Math.max(0, now - lastTurnAt)
  const approxText = messages.map(m => m.text).join('\n')
  const estimatedTokens = estimateAssistantTokens(approxText)
  const coldWakePending =
    messages.length > 0
    && estimatedTokens >= ctxSettings.shadowSummaryMinTokens
    && idleMs !== undefined
    && idleMs >= ctxSettings.cacheWindowMs
  return {
    channel: 'acp',
    estimatedTokens,
    contextWindow: 0,
    availableBudgetTokens: 0,
    compactionThresholdTokens: ctxSettings.softCapTokens,
    hasRollingSummary: false,
    hasShadowSummary: false,
    compacting: false,
    ...(lastTurnAt === undefined ? {} : { lastTurnAt }),
    coldWakePending,
    ...(idleMs === undefined ? {} : { coldWakeIdleMs: idleMs }),
    coldWakePolicy: ctxSettings.coldWakePolicy,
  }
}
