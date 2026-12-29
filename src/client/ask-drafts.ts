/**
 * In-memory form state (draft values + current page) for the pending human-input
 * cards: structured questions (`PermissionQuestionCard`), their settings
 * mirror (`MirrorQuestionForm`) and form elicitations (`ElicitationAskCard`).
 *
 * WHY this exists: the conversation dock lives inside the host's session-scoped
 * slot, which remounts the whole tree whenever the staged conversation changes
 * (`StrictSessionEntry` keys on the session scope). Component-local `useState`
 * therefore threw away the picked options, typed custom answer and page
 * position on every session switch. Keeping the form in a per-store cache keyed
 * by the request id restores them when the user comes back.
 *
 * Memory-only on purpose: never written to `agents.json` or localStorage, so a
 * page refresh starts clean. Entries are pruned once the store's pending lists
 * no longer carry the ask AND no mounted card still reads it — never merely on
 * card unmount, because switching conversations unmounts the card while the
 * ask is still waiting for an answer. The pending lists include the assistant
 * snapshot's hidden-session asks (`assistantPermissions` /
 * `assistantElicitations`), which never appear in `ui.permissions` /
 * `ui.elicitations`.
 */

import { useCallback, useState, useSyncExternalStore } from 'react'
import type { AssistantSnapshot } from '../protocol/assistant.ts'

/** One ask's retained form state. */
export interface AskFormState<T> {
  draft: T
  step: number
}

export interface AskFormControls<T> {
  draft: T
  step: number
  /** Write the draft (updater receives the latest cached draft) and return the new value. */
  setDraft: (next: T | ((previous: T) => T)) => T
  setStep: (step: number) => number
}

/** Narrow structural slice of `AcpStore` the cache observes (never required). */
interface AskFormStoreLike {
  subscribe?: (listener: () => void) => () => void
  getSnapshot?: () => {
    permissions?: readonly { requestId: string }[]
    elicitations?: readonly { requestId: string }[]
    assistant?: Partial<Pick<AssistantSnapshot, 'assistantPermissions' | 'assistantElicitations'>>
  } | null
}

interface AskFormBucket {
  forms: Map<string, AskFormState<unknown>>
  /** Live listeners per request id, so a write notifies only the cards showing that ask. */
  listeners: Map<string, Set<() => void>>
  /** Latest pending-request id set read from the store; `undefined` = store cannot tell. */
  liveIds?: Set<string>
  observedStore: boolean
}

const buckets = new WeakMap<AskFormStoreLike, AskFormBucket>()

function pendingIdsOf(store: AskFormStoreLike): Set<string> | undefined {
  if (typeof store.getSnapshot !== 'function') return undefined
  let snapshot: ReturnType<NonNullable<AskFormStoreLike['getSnapshot']>>
  try {
    snapshot = store.getSnapshot()
  } catch {
    return undefined
  }
  if (snapshot === undefined || snapshot === null) return undefined
  const assistant = snapshot.assistant
  if (
    !Array.isArray(snapshot.permissions)
    && !Array.isArray(snapshot.elicitations)
    && assistant === undefined
  ) return undefined
  const live = new Set<string>()
  for (const item of snapshot.permissions ?? []) live.add(item.requestId)
  for (const item of snapshot.elicitations ?? []) live.add(item.requestId)
  for (const item of assistant?.assistantPermissions ?? []) live.add(item.requestId)
  for (const item of assistant?.assistantElicitations ?? []) live.add(item.requestId)
  return live
}

/** Drop entries the store no longer lists, except ones a mounted card still reads. */
function pruneBucketForms(bucket: AskFormBucket): void {
  const live = bucket.liveIds
  if (live === undefined || bucket.forms.size === 0) return
  for (const id of [...bucket.forms.keys()]) {
    if (!live.has(id) && !bucket.listeners.has(id)) bucket.forms.delete(id)
  }
}

function bucketOf(store: AskFormStoreLike): AskFormBucket {
  let bucket = buckets.get(store)
  if (bucket === undefined) {
    bucket = { forms: new Map(), listeners: new Map(), observedStore: false }
    buckets.set(store, bucket)
  }
  return bucket
}

/**
 * Observe the store once per store from a subscription effect (never during
 * render, and never per mount/unmount): asking the store for truth is what
 * distinguishes "user switched chats" (ask still pending → keep draft) from
 * "ask resolved or session closed" (ask gone → drop draft).
 */
function observeStore(store: AskFormStoreLike, bucket: AskFormBucket): void {
  if (bucket.observedStore || typeof store.subscribe !== 'function') return
  bucket.observedStore = true
  bucket.liveIds = pendingIdsOf(store)
  store.subscribe(() => {
    const live = pendingIdsOf(store)
    if (live === undefined) return
    bucket.liveIds = live
    pruneBucketForms(bucket)
  })
}

function writeForm<T>(bucket: AskFormBucket, requestId: string, next: AskFormState<T>): void {
  bucket.forms.set(requestId, next as AskFormState<unknown>)
  const listeners = bucket.listeners.get(requestId)
  if (listeners === undefined) return
  for (const listener of [...listeners]) listener()
}

/**
 * Subscribe one card to its form state, shared with every other surface that
 * renders the same request. Unmounting the card leaves the draft untouched.
 */
export function useAskForm<T>(
  acp: AskFormStoreLike,
  requestId: string,
  initDraft: () => T,
): AskFormControls<T> {
  // Defaults are computed once per mount (schema defaults do not change while
  // the same ask is waiting) — no render-time writes into the shared cache.
  const [fallback] = useState<T>(initDraft)
  const subscribe = useCallback((listener: () => void) => {
    const bucket = bucketOf(acp)
    observeStore(acp, bucket)
    let listeners = bucket.listeners.get(requestId)
    if (listeners === undefined) {
      listeners = new Set()
      bucket.listeners.set(requestId, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size > 0) return
      bucket.listeners.delete(requestId)
      pruneBucketForms(bucket)
    }
  }, [acp, requestId])
  // Pure read: the stored entry object is replaced on write, so its identity is
  // stable between writes and React can compare snapshots safely.
  const getSnapshot = useCallback(
    () => bucketOf(acp).forms.get(requestId) as AskFormState<T> | undefined,
    [acp, requestId],
  )
  const form = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const draft = form === undefined ? fallback : form.draft
  const step = form === undefined ? 0 : form.step
  const setDraft = useCallback((next: T | ((previous: T) => T)) => {
    const bucket = bucketOf(acp)
    const current = (bucket.forms.get(requestId) as AskFormState<T> | undefined) ?? { draft: fallback, step: 0 }
    const draftNext = typeof next === 'function'
      ? (next as (previous: T) => T)(current.draft)
      : next
    if (!Object.is(draftNext, current.draft)) writeForm(bucket, requestId, { ...current, draft: draftNext })
    return draftNext
  }, [acp, requestId, fallback])
  const setStep = useCallback((stepNext: number) => {
    const bucket = bucketOf(acp)
    const current = (bucket.forms.get(requestId) as AskFormState<T> | undefined) ?? { draft: fallback, step: 0 }
    if (current.step !== stepNext) writeForm(bucket, requestId, { ...current, step: stepNext })
    return stepNext
  }, [acp, requestId, fallback])
  return { draft, step, setDraft, setStep }
}
