/**
 * The delegation roster as the CALLER reads it: one compact line per configured
 * agent inside `acp_delegate`'s `agent` parameter description (plus a stable
 * digest for the registration signature).
 *
 * Why the roster lives in the tool schema: the main agent picks a delegate
 * BEFORE any process exists, so the only facts it can act on are the ones the
 * host already holds — the display title, the identity tag, the user-written
 * description and the persisted delegation defaults. Probing every agent on
 * every turn would spawn processes just to answer "who can do this", which is
 * exactly what the catalog gestures exist to avoid.
 *
 * Pure logic only — no Node APIs, no SDK. Tests pin the line grammar
 * (`tests/impl/delegate-doc.spec.ts`); the host validator owns the length caps.
 */
import type { AcpDelegateAgentDefaults } from '../protocol.ts'

/** One configured agent as the tool schema should describe it. */
export interface DelegateAgentDoc {
  id: string
  title: string
  /** True for the agent the runtime picks when the caller omits `agent`. */
  isDefault?: boolean
  /** A short classification tag the caller can compare across rows. */
  identity?: string
  /** The user-written "good at" line, already trimmed and capped by validation. */
  description?: string
  model?: string
  effort?: string
  mode?: string
}

/** The axis defaults a per-agent entry may carry, narrowed for the doc row. */
export function delegateAgentDoc(agentId: string, title: string, entry: AcpDelegateAgentDefaults | undefined): DelegateAgentDoc {
  const doc: DelegateAgentDoc = { id: agentId, title }
  if (entry?.identity !== undefined) doc.identity = entry.identity
  if (entry?.description !== undefined) doc.description = entry.description
  if (entry?.model !== undefined) doc.model = entry.model
  if (entry?.effort !== undefined) doc.effort = entry.effort
  if (entry?.mode !== undefined) doc.mode = entry.mode
  return doc
}

/**
 * Order a roster by the persisted delegation order: listed ids first, in that
 * order; ids the order does not name (including unknown/deleted ids it may
 * carry) keep their live registry order after them. Never mutates the input.
 */
export function orderDelegateAgentViews<T extends { id: string }>(
  views: readonly T[],
  agentOrder: readonly string[] | undefined,
): T[] {
  if (agentOrder === undefined || agentOrder.length === 0) return [...views]
  const byId = new Map(views.map(view => [view.id, view]))
  const ordered: T[] = []
  const seen = new Set<string>()
  for (const id of agentOrder) {
    if (seen.has(id)) continue
    const view = byId.get(id)
    if (view === undefined) continue
    seen.add(id)
    ordered.push(view)
  }
  for (const view of views) {
    if (!seen.has(view.id)) ordered.push(view)
  }
  return ordered
}

export interface DelegateRosterOptions {
  /** Caller agent omitted from the list (chat delegation cannot target itself). */
  excludeAgentId?: string
  /** Persisted roster order (`delegate.agentOrder`); absent = live views order. */
  agentOrder?: readonly string[]
  /** The agent the runtime resolves when `agent` is omitted; gets the marker. */
  defaultAgentId?: string
}

/**
 * The whole roster: every enabled configured agent plus its persisted
 * delegation profile (agents explicitly marked `enabled: false`, or equal to
 * `excludeAgentId`, are omitted from the caller's choice list). Order follows
 * the persisted delegation order first; unlisted agents keep the live order.
 * Only the agent actually reachable as the default carries `isDefault`.
 */
export function delegateAgentDocs(
  views: readonly { id: string; title: string }[],
  defaults: Record<string, AcpDelegateAgentDefaults> | undefined,
  options: DelegateRosterOptions = {},
): DelegateAgentDoc[] {
  return orderDelegateAgentViews(views, options.agentOrder)
    .filter(view => view.id !== options.excludeAgentId && defaults?.[view.id]?.enabled !== false)
    .map(view => {
      const doc = delegateAgentDoc(view.id, view.title, defaults?.[view.id])
      if (options.defaultAgentId === view.id) doc.isDefault = true
      return doc
    })
}

export interface ResolveDelegateAgentInput {
  readonly configured: readonly { id: string; title: string }[]
  readonly agentDefaults: Record<string, AcpDelegateAgentDefaults> | undefined
  readonly delegateDefault: string | undefined
  readonly globalDefault: string | undefined
  readonly agentArg?: string
  readonly excludeAgentId?: string
}

export type ResolveDelegateAgentResult =
  | { ok: true; agentId: string; notes: string[] }
  | { ok: false; error: string }

/**
 * Pure agent resolution shared between `AcpDelegateService.resolveAgent` and
 * `InteropMcpService.listTools` so schema defaults and runtime validation
 * never diverge (nor fall back onto `excludeAgentId`).
 */
export function resolveDelegateAgentTarget(input: ResolveDelegateAgentInput): ResolveDelegateAgentResult {
  const { configured, agentDefaults, delegateDefault, globalDefault: fallback, agentArg, excludeAgentId } = input
  const isEnabled = (id: string): boolean => agentDefaults?.[id]?.enabled !== false
  const isExcluded = (id: string): boolean => excludeAgentId !== undefined && id === excludeAgentId
  const isConfigured = (id: string): boolean => configured.some(agent => agent.id === id)
  const eligible = configured.filter(agent => !isExcluded(agent.id) && isEnabled(agent.id))
  const ids = eligible.map(agent => agent.id).join(', ')
  const nonEmptyIds = ids === '' ? 'none' : ids
  const listedIds = excludeAgentId !== undefined ? nonEmptyIds : ids

  if (agentArg !== undefined) {
    if (!isConfigured(agentArg)) {
      return { ok: false, error: `acp_delegate: unknown agent "${agentArg}" (configured: ${listedIds})` }
    }
    if (isExcluded(agentArg)) {
      return { ok: false, error: `acp_delegate: agent "${agentArg}" cannot delegate to itself (available: ${nonEmptyIds})` }
    }
    if (!isEnabled(agentArg)) {
      return { ok: false, error: `acp_delegate: agent "${agentArg}" is disabled for delegation (enabled: ${nonEmptyIds})` }
    }
    return { ok: true, agentId: agentArg, notes: [] }
  }

  if (delegateDefault !== undefined && isConfigured(delegateDefault) && !isExcluded(delegateDefault) && isEnabled(delegateDefault)) {
    return { ok: true, agentId: delegateDefault, notes: [] }
  }
  if (fallback !== undefined && isConfigured(fallback) && !isExcluded(fallback) && isEnabled(fallback)) {
    const reason = delegateDefault !== undefined && isExcluded(delegateDefault)
      ? 'is the caller agent itself'
      : delegateDefault !== undefined && isConfigured(delegateDefault)
        ? 'is disabled'
        : 'no longer exists'
    return {
      ok: true,
      agentId: fallback,
      notes: delegateDefault === undefined ? [] : [`default agent "${delegateDefault}" ${reason}; using the global default "${fallback}"`],
    }
  }

  if (excludeAgentId !== undefined) {
    if (eligible.length === 0) {
      const hasOtherConfigured = configured.some(agent => !isExcluded(agent.id))
      return {
        ok: false,
        error: hasOtherConfigured
          ? 'acp_delegate: all other configured agents are disabled for delegation'
          : 'acp_delegate: no other configured agents are available for delegation',
      }
    }
    if (delegateDefault !== undefined && isExcluded(delegateDefault)) {
      return { ok: false, error: `acp_delegate: default agent "${delegateDefault}" cannot self-delegate; name another enabled agent explicitly (enabled: ${ids})` }
    }
    if (delegateDefault !== undefined && isConfigured(delegateDefault) && !isEnabled(delegateDefault)) {
      return { ok: false, error: `acp_delegate: default agent "${delegateDefault}" is disabled for delegation; name an enabled one explicitly (enabled: ${ids})` }
    }
    if (fallback !== undefined && isExcluded(fallback)) {
      return { ok: false, error: `acp_delegate: default agent "${fallback}" cannot self-delegate; name another enabled agent explicitly (enabled: ${ids})` }
    }
    if (fallback !== undefined && isConfigured(fallback) && !isEnabled(fallback)) {
      return { ok: false, error: `acp_delegate: default agent "${fallback}" is disabled for delegation; name an enabled one explicitly (enabled: ${ids})` }
    }
    return { ok: false, error: `acp_delegate: no default agent configured; name another agent explicitly (configured: ${ids})` }
  }

  if (eligible.length === 0 && configured.length > 0) {
    return { ok: false, error: 'acp_delegate: all configured agents are disabled for delegation' }
  }
  if (delegateDefault !== undefined && isConfigured(delegateDefault) && !isEnabled(delegateDefault)) {
    return { ok: false, error: `acp_delegate: default agent "${delegateDefault}" is disabled for delegation; name an enabled one explicitly (enabled: ${ids})` }
  }
  if (fallback !== undefined && isConfigured(fallback) && !isEnabled(fallback)) {
    return { ok: false, error: `acp_delegate: default agent "${fallback}" is disabled for delegation; name an enabled one explicitly (enabled: ${ids})` }
  }
  return { ok: false, error: `acp_delegate: no default agent configured; name one explicitly (configured: ${ids})` }
}

/** The delegation facts the model-facing roster depends on. */
export interface DelegateRosterSettings {
  agentDefaults?: Record<string, AcpDelegateAgentDefaults>
  defaultAgent?: string
  globalDefaultAgent?: string
  agentOrder?: readonly string[]
}

/**
 * The model-facing roster for one live view list plus the delegation settings:
 * applies the persisted order, omits disabled/excluded agents and marks only
 * the agent the runtime would actually pick when `agent` is omitted (the same
 * resolution `resolveDelegateAgentTarget` uses). One function shared by the
 * `acp_delegate` schema and the chat-delegation tool schema so neither copy can
 * drift from the runtime default.
 */
export function delegateRosterDocs(
  views: readonly { id: string; title: string }[],
  settings: DelegateRosterSettings | undefined,
  excludeAgentId?: string,
): DelegateAgentDoc[] {
  const target = resolveDelegateAgentTarget({
    configured: views,
    agentDefaults: settings?.agentDefaults,
    delegateDefault: settings?.defaultAgent,
    globalDefault: settings?.globalDefaultAgent,
    ...(excludeAgentId === undefined ? {} : { excludeAgentId }),
  })
  return delegateAgentDocs(views, settings?.agentDefaults, {
    ...(excludeAgentId === undefined ? {} : { excludeAgentId }),
    ...(settings?.agentOrder === undefined ? {} : { agentOrder: settings.agentOrder }),
    ...(target.ok ? { defaultAgentId: target.agentId } : {}),
  })
}

/**
 * The fragment must stay ONE line (the schema is a bulleted roster), and its
 * trailing sentence punctuation is dropped so the joined row never doubles it.
 * A hand-edited config file can carry newlines / runs of spaces; folding them
 * here is what keeps "one agent per line" true for every input.
 */
function oneLineFragment(raw: string): string {
  return raw.replace(/\s+/gu, ' ').replace(/[。．.；;，,！？!?]+$/u, '').trim()
}

/**
 * The identity tag's own fold: the roster row separates its segments with
 * `; `, so a tag carrying one would split its own row and make the row's
 * segment count a lie. A tag is a classification, not prose — folding its
 * semicolons to commas costs nothing and keeps the grammar unambiguous. Used
 * by the row AND the digest, so an edit that only rewrites a `;` renders (and
 * hashes) identically instead of churning the tool list.
 */
function oneLineTag(raw: string): string {
  return oneLineFragment(raw).replace(/;/g, ',')
}

/**
 * ONE roster row: `- codebuddy (CodeBuddy): identity: Code review; <description>; defaults: model X, level Y, mode Z`.
 * The identity leads when present: it is the coarsest fact about the agent and
 * the one the caller can compare ACROSS rows, so it reads before the prose. The
 * parenthetical appears only when the display title differs from the id
 * (otherwise the id alone is the shortest true name). The defaults sentence is
 * ALWAYS present: "follow the process itself" is a fact the caller needs, not
 * an absence it should guess at.
 */
export function delegateAgentDocLine(doc: DelegateAgentDoc): string {
  const title = doc.title.trim()
  const name = title === '' || title === doc.id ? doc.id : `${doc.id} (${title})`
  const marker = doc.isDefault === true ? ' (default)' : ''
  const parts: string[] = []
  const identity = doc.identity === undefined ? '' : oneLineTag(doc.identity)
  if (identity !== '') parts.push(`identity: ${identity}`)
  const description = doc.description === undefined ? '' : oneLineFragment(doc.description)
  if (description !== '') parts.push(description)
  const defaults: string[] = []
  if (doc.model !== undefined) defaults.push(`model ${doc.model}`)
  if (doc.effort !== undefined) defaults.push(`level ${doc.effort}`)
  if (doc.mode !== undefined) defaults.push(`mode ${doc.mode}`)
  parts.push(defaults.length === 0 ? 'defaults: follow the process itself' : `defaults: ${defaults.join(', ')}`)
  return `- ${name}${marker}: ${parts.join('; ')}`
}

/**
 * The whole block ('' when no agent is configured). One line per agent, in the
 * order the caller supplied (already ordered by `agentOrder` upstream) —
 * never re-sorted here, so the settings page and the schema agree on what
 * "first" means.
 *
 * The header only promises a choice when the caller actually HAS grounds to
 * choose: "pick by capability" with every description blank would invite a
 * blind pick among rows that differ only in their defaults, so it names that
 * fact instead and lets the caller fall back to the omitted-`agent` path. An
 * identity tag is a weaker ground than prose but still a real one, so rows
 * carrying tags get their own header rather than the "nothing known" one.
 */
export function delegateRosterText(docs: readonly DelegateAgentDoc[]): string {
  if (docs.length === 0) return ''
  const described = docs.some(doc => doc.description !== undefined && oneLineFragment(doc.description) !== '')
  if (described) return ['Pick by capability:', ...docs.map(doc => delegateAgentDocLine(doc))].join('\n')
  const tagged = docs.some(doc => doc.identity !== undefined && oneLineFragment(doc.identity) !== '')
  const head = tagged ? 'Configured agents (identity tags only):' : 'Configured agents (none has a "good at" line):'
  return [head, ...docs.map(doc => delegateAgentDocLine(doc))].join('\n')
}

/**
 * A stable digest of everything the schema renders. The registration compares
 * it to decide re-registration: a description edit must reach the NEXT request
 * header, while an unrelated settings write must not churn the tool list.
 * Fields are joined with separators that cannot appear in agent ids; missing
 * axes read as '' so "unset" and "explicitly empty" (impossible after
 * validation) cannot hash differently. The description is hashed FOLDED, the
 * same value the row renders — a whitespace-only or punctuation-only edit
 * renders identically, so it must not trigger a re-registration either.
 */
export function delegateRosterDigest(docs: readonly DelegateAgentDoc[]): string {
  return docs.map(doc => [
    doc.id,
    doc.title,
    doc.isDefault === true ? 'default' : '',
    doc.identity === undefined ? '' : oneLineTag(doc.identity),
    doc.description === undefined ? '' : oneLineFragment(doc.description),
    doc.model ?? '',
    doc.effort ?? '',
    doc.mode ?? '',
  ].join('\u0001')).join('\u0002')
}
