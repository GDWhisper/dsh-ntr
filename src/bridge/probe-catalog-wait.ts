import type { SessionNotification } from '@agentclientprotocol/sdk'
import { parseCatalogOptions, usableConfigOptions } from '../impl.ts'

/** Total window after `session/new` to let a late `config_option_update` arrive. */
export const PROBE_CATALOG_UPDATE_MAX_WAIT_MS = 4_000
/** Quiet gap after the latest update before treating the catalog push as settled. */
export const PROBE_CATALOG_UPDATE_QUIET_MS = 250

/** Bound on remembered unregistered sessions that published before `session/new` resolved. */
const MAX_BUFFERED_SESSIONS = 16

interface BufferedUpdate {
  readonly revision: number
  readonly configOptions: unknown[]
}

type UpdateListener = (configOptions: unknown[]) => void

/**
 * Observes `config_option_update` for probe sessions, which are deliberately
 * absent from `acpIndex` (and therefore dropped by normal session routing).
 *
 * Keeping the buffer bounded and separate means a probe sees pushes that raced
 * its `session/new` response without registering a fake live session or
 * broadcasting probe traffic to the browser.
 */
export class ProbeConfigUpdateHub {
  private revision = 0
  private readonly latest = new Map<string, BufferedUpdate>()
  private readonly listeners = new Map<string, Set<UpdateListener>>()

  currentRevision(): number {
    return this.revision
  }

  notify(params: SessionNotification): void {
    if (params.update.sessionUpdate !== 'config_option_update') return
    const configOptions = (params.update as { configOptions?: unknown }).configOptions
    if (!usableConfigOptions(configOptions)) return
    const revision = ++this.revision
    if (!this.latest.has(params.sessionId) && this.latest.size >= MAX_BUFFERED_SESSIONS) {
      const oldest = this.latest.keys().next().value
      if (oldest !== undefined) this.latest.delete(oldest)
    }
    this.latest.set(params.sessionId, { revision, configOptions })
    for (const listener of [...(this.listeners.get(params.sessionId) ?? [])]) {
      try {
        listener(configOptions)
      } catch {
        // A probe observer must never break normal session-update routing.
      }
    }
  }

  /**
   * Resolve to the merged `configOptions` for `sessionId` once model updates go
   * quiet, or after `maxWaitMs` with whatever has been accumulated so far. Only
   * a change to the `model` slot (`configId`/`choices`) opens the quiet window;
   * unchanged and pre-model non-model frames accumulate without settling early,
   * while distinct follow-up frames debounce an already-open quiet window. Also
   * settles immediately when `signal` aborts (e.g. the probe connection closed).
   * Never rejects.
   */
  waitForUpdate(
    sessionId: string,
    initialOptions: unknown[],
    sinceRevision: number,
    timing: { maxWaitMs?: number; quietMs?: number } = {},
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    const maxWaitMs = timing.maxWaitMs ?? PROBE_CATALOG_UPDATE_MAX_WAIT_MS
    const quietMs = timing.quietMs ?? PROBE_CATALOG_UPDATE_QUIET_MS
    return new Promise(resolve => {
      if (signal?.aborted) {
        resolve(initialOptions)
        return
      }
      let current = initialOptions
      let deadline: ReturnType<typeof setTimeout> | undefined
      let quiet: ReturnType<typeof setTimeout> | undefined
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        if (deadline !== undefined) clearTimeout(deadline)
        if (quiet !== undefined) clearTimeout(quiet)
        signal?.removeEventListener('abort', finish)
        const set = this.listeners.get(sessionId)
        set?.delete(onUpdate)
        if (set?.size === 0) this.listeners.delete(sessionId)
        this.latest.delete(sessionId)
        resolve(current)
      }
      const onUpdate = (configOptions: unknown[]): void => {
        const prev = current
        const next = mergeProbeConfigOptions(prev, configOptions)
        const modelChanged = modelCatalogSignature(prev) !== modelCatalogSignature(next)
        current = next
        // Unchanged frames (e.g. a duplicate pushed just before `session/new` returns)
        // and pre-model non-model frames only accumulate into `current` so they cannot
        // start the quiet timer before the remote model refresh arrives. Once `model`
        // has started `quiet`, non-duplicate follow-up frames debounce it.
        if (modelChanged || (quiet !== undefined && catalogSignature(prev) !== catalogSignature(next))) {
          if (quiet !== undefined) clearTimeout(quiet)
          quiet = setTimeout(finish, quietMs)
        }
      }
      let set = this.listeners.get(sessionId)
      if (set === undefined) {
        set = new Set()
        this.listeners.set(sessionId, set)
      }
      set.add(onUpdate)
      signal?.addEventListener('abort', finish, { once: true })
      deadline = setTimeout(finish, maxWaitMs)
      const buffered = this.latest.get(sessionId)
      if (buffered !== undefined && buffered.revision > sinceRevision) onUpdate(buffered.configOptions)
    })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Signature of the model slot (`configId` + `choices`). Deliberately omits
 * `currentValue` so a value-only change cannot trigger early quiet settling.
 */
function modelCatalogSignature(options: unknown[]): string {
  const model = parseCatalogOptions(options).model
  return model === undefined ? '' : JSON.stringify({ configId: model.configId, choices: model.choices })
}

function catalogSignature(options: unknown[]): string {
  return JSON.stringify(parseCatalogOptions(options))
}

function optionKey(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const key = value.configId ?? value.id
  return typeof key === 'string' || typeof key === 'number' ? String(key) : undefined
}

function choiceValues(options: unknown): Set<string> {
  const values = new Set<string>()
  if (!Array.isArray(options)) return values
  for (const entry of options) {
    if (!isRecord(entry)) continue
    if (typeof entry.value === 'string') values.add(entry.value)
    if (Array.isArray(entry.options)) {
      for (const inner of entry.options) if (isRecord(inner) && typeof inner.value === 'string') values.add(inner.value)
    }
  }
  return values
}

/** Same rule as `mergeCatalogShape`: keep the earlier `currentValue` only while the new shape offers it. */
function keptCurrentValue(base: Record<string, unknown> | undefined, next: Record<string, unknown>): unknown {
  if (base === undefined || !('currentValue' in base)) return null
  const kept = base.currentValue
  if (next.type === 'boolean' || typeof kept === 'boolean') return kept
  if (typeof kept !== 'string' || kept === '') return null
  const values = choiceValues(next.options)
  return values.size === 0 || values.has(kept) ? kept : null
}

/**
 * Take refreshed slots and choices from `config_option_update`, with the same
 * rules as `mergeCatalogShape`: session-level `currentValue`s never promote, a
 * value no longer offered falls back to `null`, and a thought vocabulary naming
 * another model never replaces the slot anchored to the session/new model.
 */
export function mergeProbeConfigOptions(initial: unknown[], updated: unknown[]): unknown[] {
  const initialByKey = new Map<string, Record<string, unknown>>()
  for (const item of initial) {
    const key = optionKey(item)
    if (key !== undefined) initialByKey.set(key, item as Record<string, unknown>)
  }
  const initialParsed = parseCatalogOptions(initial)
  const initialModel = initialParsed.model
  const updatedParsed = parseCatalogOptions(updated)
  const updatedModelKey = updatedParsed.model?.configId
  const updatedModelRaw = updatedModelKey === undefined ? undefined : updated.slice().reverse().find(item => optionKey(item) === updatedModelKey)
  const updatedModelBase = updatedModelRaw === undefined ? undefined : initialByKey.get(optionKey(updatedModelRaw) ?? '')
  const mergedModelValue = updatedParsed.model === undefined
    ? initialModel?.currentValue ?? null
    : updatedModelRaw === undefined ? updatedParsed.model.currentValue
      : keptCurrentValue(updatedModelBase, updatedModelRaw as Record<string, unknown>) as string | null
  const observedModel = updatedParsed.model?.currentValue
  const namesModel = observedModel !== undefined && observedModel !== null && observedModel !== ''
  const thoughtIsAgentWide = namesModel && (
    mergedModelValue === undefined || mergedModelValue === null || mergedModelValue === '' || mergedModelValue === observedModel
  )

  const merged: unknown[] = []
  const seen = new Set<string>()
  for (const item of updated) {
    const key = optionKey(item)
    if (key === undefined) {
      merged.push(item)
      continue
    }
    seen.add(key)
    const base = initialByKey.get(key)
    if (key === updatedParsed.thought?.configId && base !== undefined && !thoughtIsAgentWide) {
      merged.push(base)
      continue
    }
    merged.push({ ...(item as Record<string, unknown>), currentValue: keptCurrentValue(base, item as Record<string, unknown>) })
  }
  const initialThoughtKey = initialParsed.thought?.configId
  for (const item of initial) {
    const key = optionKey(item)
    if (key === undefined || seen.has(key)) continue
    // Thought was refreshed under a different configId: do not re-add the old slot as an extra.
    if (key === initialThoughtKey && updatedParsed.thought !== undefined) continue
    merged.push(item)
  }
  return merged
}
