/**
 * Per-session advisor facts shared by the service and its helpers: the root
 * session kind (native / NTR / ineligible) and the cached per-session config
 * record. Kept out of `advisor-service.ts` so its trigger core stays within the
 * file-size budget.
 */

import type { AcpAdvisorSessionConfig } from '../protocol.ts'
import { ADVISOR_EFFORT_MAX } from '../protocol.ts'
import { parseAdvisorSessionRoute } from '../impl/advisor-settings.ts'
import { sessionAgentPreset } from '../impl.ts'
import { readAdvisorSessionConfig } from './advisor-record.ts'
import { ACP_PRESET_ID } from './state-paths.ts'
import type { AdvisorSessionLike } from './advisor-types.ts'

export type AdvisorSessionKind = 'native' | 'ntr' | 'none'

interface RecordCacheEntry {
  loaded: boolean
  value?: AcpAdvisorSessionConfig
  loading?: Promise<AcpAdvisorSessionConfig>
}

export interface AdvisorSessionCacheHost {
  read?(session: unknown): Promise<AcpAdvisorSessionConfig | undefined>
  /** Deployment default preset id for blank sessions with no recorded selection. */
  defaultPreset?(): string | undefined
}

function normalizeConfig(value: unknown): AcpAdvisorSessionConfig {
  const out: AcpAdvisorSessionConfig = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out
  const body = value as { enabled?: unknown; route?: unknown; reasoningEffort?: unknown }
  if (typeof body.enabled === 'boolean') out.enabled = body.enabled
  const route = parseAdvisorSessionRoute(body.route)
  if (route !== undefined) out.route = route
  if (typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim() !== '' && body.reasoningEffort.length <= ADVISOR_EFFORT_MAX) {
    out.reasoningEffort = body.reasoningEffort.trim()
  }
  return out
}

export class AdvisorSessionCache {
  private readonly records = new WeakMap<object, RecordCacheEntry>()
  private readonly kinds = new WeakMap<object, AdvisorSessionKind>()

  constructor(private readonly host: AdvisorSessionCacheHost = {}) {}

  /** Root native, root NTR (ACP preset) or ineligible (`none`). */
  kindOf(session: AdvisorSessionLike | undefined): AdvisorSessionKind {
    if (session === undefined || session === null || typeof session !== 'object') return 'none'
    const cached = this.kinds.get(session)
    if (cached !== undefined) return cached
    let kind: AdvisorSessionKind = 'none'
    try {
      const header = session.header
      if (header !== null && typeof header === 'object') {
        const depth = typeof header.delegationDepth === 'number' ? header.delegationDepth : 0
        if (header.origin !== 'subagent' && depth <= 0) {
          kind = sessionAgentPreset(session as never) === ACP_PRESET_ID ? 'ntr' : 'native'
        }
      }
    } catch {
      kind = 'none'
    }
    this.kinds.set(session, kind)
    return kind
  }

  /** Forget the cached root kind after a blank-session preset switch. */
  invalidateKind(session: AdvisorSessionLike): void {
    this.kinds.delete(session)
  }

  /**
   * Active host agent preset id for a session: recorded log event over header,
   * falling back to the deployment default preset when a blank session names none.
   */
  presetOf(session: AdvisorSessionLike | undefined): string | undefined {
    if (session === undefined || session === null || typeof session !== 'object') return undefined
    try {
      const recorded = sessionAgentPreset(session as never)
      if (typeof recorded === 'string' && recorded !== '') return recorded
    } catch { /* fall through to default */ }
    try {
      const fallback = this.host.defaultPreset?.()
      return typeof fallback === 'string' && fallback !== '' ? fallback : undefined
    } catch {
      return undefined
    }
  }

  /** Persisted session config (cached per session). */
  record(session: AdvisorSessionLike): Promise<AcpAdvisorSessionConfig> {
    const key = session as object
    let entry = this.records.get(key)
    if (entry === undefined) {
      entry = { loaded: false }
      this.records.set(key, entry)
    }
    if (entry.loaded) return Promise.resolve(entry.value ?? {})
    if (entry.loading === undefined) {
      const read = this.host.read ?? readAdvisorSessionConfig
      const current = entry
      current.loading = Promise.resolve()
        .then(() => read(session))
        .catch(() => undefined)
        .then(value => {
          const config = normalizeConfig(value)
          current.value = config
          current.loaded = true
          current.loading = undefined
          return config
        })
    }
    return entry.loading ?? Promise.resolve(entry.value ?? {})
  }

  recorded(session: AdvisorSessionLike): AcpAdvisorSessionConfig | undefined {
    const entry = this.records.get(session as object)
    return entry !== undefined && entry.loaded ? (entry.value ?? {}) : undefined
  }

  /** Seed the cache after a successful config write (`{}` = follow defaults). */
  setRecord(session: AdvisorSessionLike, value: AcpAdvisorSessionConfig | undefined): void {
    this.records.set(session as object, { loaded: true, value: normalizeConfig(value) })
  }
}
