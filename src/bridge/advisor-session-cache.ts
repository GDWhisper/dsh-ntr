/**
 * Per-session advisor facts shared by the service and its helpers: the root
 * session kind (native / NTR / ineligible) and the cached per-session switch
 * record. Kept out of `advisor-service.ts` so its trigger core stays within the
 * file-size budget.
 */

import { sessionAgentPreset } from '../impl.ts'
import { readAdvisorSessionSwitch } from './advisor-record.ts'
import { ACP_PRESET_ID } from './state-paths.ts'
import type { AdvisorSessionLike } from './advisor-types.ts'

export type AdvisorSessionKind = 'native' | 'ntr' | 'none'

interface RecordCacheEntry {
  loaded: boolean
  value?: boolean
  loading?: Promise<boolean | undefined>
}

export interface AdvisorSessionCacheHost {
  read?(session: unknown): Promise<boolean | undefined>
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

  /** Persisted session switch (cached per session). */
  record(session: AdvisorSessionLike): Promise<boolean | undefined> {
    const key = session as object
    let entry = this.records.get(key)
    if (entry === undefined) {
      entry = { loaded: false }
      this.records.set(key, entry)
    }
    if (entry.loaded) return Promise.resolve(entry.value)
    if (entry.loading === undefined) {
      const read = this.host.read ?? readAdvisorSessionSwitch
      const current = entry
      current.loading = Promise.resolve()
        .then(() => read(session))
        .catch(() => undefined)
        .then(value => {
          current.value = value
          current.loaded = true
          current.loading = undefined
          return value
        })
    }
    return entry.loading ?? Promise.resolve(entry.value)
  }

  recorded(session: AdvisorSessionLike): boolean | undefined {
    const entry = this.records.get(session as object)
    return entry !== undefined && entry.loaded ? entry.value : undefined
  }

  /** Seed the cache after a successful switch write (`undefined` = follow default). */
  setRecord(session: AdvisorSessionLike, value: boolean | undefined): void {
    this.records.set(session as object, value === undefined ? { loaded: true } : { loaded: true, value })
  }
}
