/**
 * Per-manager listener seam for ACP v2 `quota/status_update` push notifications.
 *
 * Keyed by `EventHub` (one instance per `BridgeManager`) so isolated managers
 * in tests never cross-talk and `AgentBridge` needs no extra constructor wiring.
 */

import type { EventHub } from '../impl.ts'

export type AcpV2QuotaListener = (agentId: string, params: unknown) => void

const listeners = new WeakMap<EventHub, AcpV2QuotaListener>()

export function registerAcpV2QuotaListener(hub: EventHub, listener: AcpV2QuotaListener): void {
  listeners.set(hub, listener)
}

export function emitAcpV2Quota(hub: EventHub, agentId: string, params: unknown): void {
  listeners.get(hub)?.(agentId, params)
}
