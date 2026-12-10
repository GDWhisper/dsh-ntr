/**
 * The mock agent's shared runtime state and the small helpers every handler
 * uses (cancel waiters, single-session eviction, the published modes).
 *
 * Mutable containers only: `let` counters stay in `mock-agent.mjs` because an
 * imported binding is read-only. Extracted from `mock-agent.mjs` (P5 split).
 */
import { SINGLE_SESSION } from './env.mjs'
export const sessions = new Map()
export const evicted = new Set()
export const cancelled = new Set()
export const cancelWaiters = new Map()
/** sessionId → epoch ms until which the next prompt is swallowed (stale cancel). */
export const cancelCleanupUntil = new Map()
export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function cancelPromise(sessionId) {
  return new Promise(resolve => {
    const list = cancelWaiters.get(sessionId) ?? []
    list.push(resolve)
    cancelWaiters.set(sessionId, list)
  })
}

export function fireCancel(sessionId) {
  for (const resolve of cancelWaiters.get(sessionId) ?? []) resolve()
  cancelWaiters.set(sessionId, [])
}

/**
 * Connection-level single-session eviction: keep the record (so close / config
 * calls stay coherent) but mark it superseded. Returning here instead of
 * deleting the record also keeps the "REPLAYED" replay path of a later
 * `session/load` byte-identical.
 */
export function evictForNewSession(sessionId) {
  if (!SINGLE_SESSION) return
  for (const id of sessions.keys()) {
    if (id !== sessionId) evicted.add(id)
  }
}

export function mockModes(modeId = 'default') {
  if (process.env.MOCK_NO_MODES === '1') return {}
  return {
    modes: {
      currentModeId: modeId,
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'strict', name: 'Strict' },
      ],
    },
  }
}
