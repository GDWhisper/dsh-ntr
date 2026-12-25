import { appendFileSync } from 'node:fs'
import { mockConfigOptions } from './env.mjs'
import { sessions } from './state.mjs'

/**
 * Opt-in simulation of CodeBuddy answering `session/new` from a stale disk cache
 * and pushing the refreshed catalog later (knobs default OFF):
 *
 *  - `MOCK_LATE_CATALOG_DELAY_MS=<ms>` → push `config_option_update` after this
 *    pause unless the session was closed first. The pushed model slot names
 *    `mock-model-b` as `currentValue` and adds `mock-model-late` to its choices
 *    (while thought options still describe the session's model), so tests can
 *    prove choices refresh without overwriting the session/new model default
 *    or mixing another model's thought vocabulary onto it.
 *  - `MOCK_LATE_CATALOG_ECHO_FIRST=1` → immediately push an unchanged
 *    `config_option_update` matching `session/new` before scheduling the late
 *    model update (reproducing CodeBuddy echoing its initial snapshot just
 *    before `session/new` returns).
 *  - `MOCK_LATE_CATALOG_LOG=<path>` → append `{ event, sessionId }` JSON lines
 *    for each pushed update and each `session/close` request.
 */

function logEvent(event, sessionId) {
  const path = process.env.MOCK_LATE_CATALOG_LOG
  if (path === undefined || path === '') return
  appendFileSync(path, `${JSON.stringify({ event, sessionId })}\n`)
}

function wireConfigOptions(session) {
  const rawOptions = mockConfigOptions(session)
  // Wire spec uses `id` (and a real boolean for boolean slots); `configId` in
  // an array would be stripped by the SDK's notification schema.
  return rawOptions.map(option => {
    const { configId, ...rest } = option
    return option.type === 'boolean'
      ? { ...rest, id: configId, currentValue: rest.currentValue === true || rest.currentValue === 'true' }
      : { ...rest, id: configId }
  })
}

export function scheduleLateCatalogUpdate(ctx, sessionId) {
  if (process.env.MOCK_LATE_CATALOG_DELAY_MS === undefined) return
  if (process.env.MOCK_LATE_CATALOG_ECHO_FIRST === '1') {
    const echoOptions = wireConfigOptions(sessions.get(sessionId))
    logEvent('echo', sessionId)
    void ctx.client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'config_option_update', configOptions: echoOptions },
    }).catch(error => logEvent(`send-error:${String(error?.message ?? error)}`, sessionId))
  }
  const delayMs = Math.max(0, Number(process.env.MOCK_LATE_CATALOG_DELAY_MS) || 0)
  setTimeout(() => {
    if (!sessions.has(sessionId)) return
    const configOptions = wireConfigOptions(sessions.get(sessionId))
    const model = configOptions.find(option => option.id === 'model')
    if (model !== undefined) {
      model.currentValue = 'mock-model-b'
      model.options.push({ value: 'mock-model-late', name: 'Mock Model Late' })
    }
    logEvent('update', sessionId)
    void ctx.client.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'config_option_update', configOptions },
    }).catch(error => logEvent(`send-error:${String(error?.message ?? error)}`, sessionId))
  }, delayMs)
}

export function logProbeCatalogClose(sessionId) {
  logEvent('close', sessionId)
}
