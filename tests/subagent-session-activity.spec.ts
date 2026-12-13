/**
 * The Session panel activity (DSH 0.3.0+): the plugin's six-state records as
 * the host's items, the snapshot contract the host's `Observation` relies on
 * (value-compared lists, identity-stable click handlers), and the registration
 * seam (a host without the service gets nothing at all).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSubagentSessionActivity,
  installSubagentSessionActivity,
  subagentActivityItems,
  subagentActivityStatus,
  SUBAGENT_ACTIVITY_ID,
  SUBAGENT_ACTIVITY_ORDER,
} from '../src/client/subagent-session-activity.ts'
import type {
  SessionPanelActivity,
  SessionPanelItem,
  SubagentActivityStore,
} from '../src/client/subagent-session-activity.ts'
import { closeSubagentDetail, subagentDetailIsOpen } from '../src/client/acp-ui.tsx'
import type { Translate } from '../src/client/acp-view.tsx'
import { subagentKey } from '../src/client/store.ts'
import type { SubagentRecord, SubagentStatus } from '../src/protocol.ts'

afterEach(() => { closeSubagentDetail() })

/** One plugin lifecycle record, with sane defaults. */
function record(patch: Partial<SubagentRecord> = {}): SubagentRecord {
  return {
    childId: 'acp:a',
    dshSessionId: 'chat-1',
    toolCallId: 'a',
    label: 'worker',
    status: 'running',
    startedAt: 1_000,
    lastActivityAt: 2_000,
    counts: { updates: 1, toolCalls: 3, textChars: 40 },
    ...patch,
  }
}

/** The store's keyed record map. */
function keyed(...records: readonly SubagentRecord[]): Record<string, SubagentRecord> {
  const map: Record<string, SubagentRecord> = {}
  for (const item of records) map[subagentKey(item.dshSessionId, item.childId)] = item
  return map
}

interface FakeAcp {
  acp: SubagentActivityStore
  /** Publish a new store state and notify every subscriber. */
  publish(records: readonly SubagentRecord[]): void
  /** Publish a new state that leaves the record map alone (any unrelated mutation). */
  touch(): void
  /** Switch the label resolver's language and publish a new state. */
  setLocale(english: boolean): void
  /** Publish a state whose record map is not a map at all. */
  breakRecords(): void
  subscriberCount(): number
}

function fakeAcp(records: readonly SubagentRecord[] = [], english = false): FakeAcp {
  let state: { subagents: unknown } = { subagents: keyed(...records) }
  let en = english
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of [...listeners]) listener() }
  return {
    acp: {
      getSnapshot: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      label: (zh: string, enText: string) => (en ? enText : zh),
    } as unknown as SubagentActivityStore,
    publish(next) {
      state = { subagents: keyed(...next) }
      notify()
    },
    touch() {
      state = { ...state }
      notify()
    },
    setLocale(englishNext) {
      en = englishNext
      state = { ...state }
      notify()
    },
    breakRecords() {
      state = { subagents: undefined }
      notify()
    },
    subscriberCount: () => listeners.size,
  }
}

const zh: Translate = (zhText) => zhText

/** One row of a built list, by child id (the list is newest dispatch first, not input order). */
function itemOf(items: readonly SessionPanelItem[], id: string): SessionPanelItem | undefined {
  return items.find(item => item.id === id)
}

/** The `goto` handler of one row, or `undefined` when the row has none. */
function clickOf(items: readonly SessionPanelItem[], id: string): (() => void) | undefined {
  const action = itemOf(items, id)?.action
  return action?.kind === 'goto' ? action.onClick : undefined
}

describe('subagentActivityStatus', () => {
  it('maps every plugin state into the host vocabulary', () => {
    const expected: Record<SubagentStatus, string> = {
      pending: 'waiting',
      running: 'running',
      completed: 'done',
      failed: 'failed',
      cancelled: 'canceled',
      unknown: 'inactive',
    }
    for (const [state, status] of Object.entries(expected)) {
      expect(subagentActivityStatus(state as SubagentStatus), state).toBe(status)
    }
  })

  it('never reads an unrecognized state as a finished one', () => {
    expect(subagentActivityStatus('exploded' as SubagentStatus)).toBe('inactive')
  })
})

describe('subagentActivityItems', () => {
  it('lists this conversation only, newest dispatch first, one row per child id', () => {
    const items = subagentActivityItems([
      record({ childId: 'acp:old', toolCallId: 'old', startedAt: 1_000 }),
      record({ childId: 'acp:new', toolCallId: 'new', startedAt: 5_000 }),
      record({ childId: 'acp:other', toolCallId: 'other', dshSessionId: 'chat-2' }),
      // A second frame for the same worker: the fresher copy wins, once.
      record({
        childId: 'acp:old',
        toolCallId: 'old',
        startedAt: 1_000,
        lastActivityAt: 9_000,
        counts: { updates: 7, toolCalls: 4, textChars: 0 },
      }),
    ], 'chat-1', zh, () => () => {})
    expect(items.map(item => item.id)).toEqual(['acp:new', 'acp:old'])
    expect(items[1]?.details?.description).toEqual(['4 次工具调用'])
  })

  it('strips the routing carrier from the title', () => {
    const [item] = subagentActivityItems([
      record({ type: 'reviewer', label: 'agent-x ⟦m=sonnet&e=high&o=plan⟧: check the diff' }),
    ], 'chat-1', zh, () => () => {})
    expect(item?.text).toBe('reviewer · agent-x: check the diff')
  })

  it('keeps an in-flight row on its dispatch clock and claims no duration', () => {
    const items = subagentActivityItems([
      record({ status: 'running', startedAt: 1_000, lastActivityAt: 8_000 }),
      record({ childId: 'acp:b', toolCallId: 'b', status: 'pending', startedAt: 3_000, lastActivityAt: 3_000 }),
    ], 'chat-1', zh, () => () => {})
    const running = itemOf(items, 'acp:a')
    const pending = itemOf(items, 'acp:b')
    expect(running?.time).toBe(1_000)
    expect(running?.details?.usage).toBeUndefined()
    expect(pending?.status).toBe('waiting')
    expect(pending?.time).toBe(3_000)
    expect(pending?.details?.usage).toBeUndefined()
  })

  it('settles a terminal row on its terminal stamp with the measured duration', () => {
    const items = subagentActivityItems([
      record({ status: 'completed', startedAt: 1_000, endedAt: 4_000, lastActivityAt: 3_900 }),
      record({ childId: 'acp:b', toolCallId: 'b', status: 'failed', startedAt: 2_000, endedAt: 2_500, lastActivityAt: 2_400 }),
    ], 'chat-1', zh, () => () => {})
    const done = itemOf(items, 'acp:a')
    const failed = itemOf(items, 'acp:b')
    expect(done?.status).toBe('done')
    expect(done?.time).toBe(4_000)
    expect(done?.details?.usage).toEqual({ durationMs: 3_000 })
    expect(failed?.status).toBe('failed')
    expect(failed?.details?.usage).toEqual({ durationMs: 500 })
  })

  it('claims no duration for a row whose end was never observed', () => {
    const [unknown] = subagentActivityItems([
      record({ status: 'unknown', startedAt: 1_000, lastActivityAt: 6_000 }),
    ], 'chat-1', zh, () => () => {})
    expect(unknown?.status).toBe('inactive')
    expect(unknown?.time).toBe(6_000)
    expect(unknown?.details?.usage).toBeUndefined()
    expect(unknown?.details?.statusText).toBe('状态未知')
  })

  it('says the state in the plugin\'s own words and opens the detail on click', () => {
    const opened: string[] = []
    const items = subagentActivityItems([record({ status: 'running' })], 'chat-1', zh, childId => () => { opened.push(childId) })
    expect(items[0]?.details?.statusText).toBe('运行中')
    expect(items[0]?.action?.kind).toBe('goto')
    clickOf(items, 'acp:a')?.()
    expect(opened).toEqual(['acp:a'])
  })

  it('skips a record it cannot read and keeps the rest', () => {
    // The store folds wire frames in verbatim: a record from another bridge
    // version must not reach the host's panel as an exception.
    const items = subagentActivityItems([
      record(),
      { ...record({ childId: 'acp:bad-label', toolCallId: 'bad-label' }), label: 7 },
      { ...record({ childId: 'acp:no-counts', toolCallId: 'no-counts' }), counts: undefined },
      { ...record({ childId: 'acp:no-start', toolCallId: 'no-start' }), startedAt: Number.NaN },
      null,
    ] as unknown as SubagentRecord[], 'chat-1', zh, () => () => {})
    expect(items.map(item => item.id)).toEqual(['acp:a'])
  })
})

describe('createSubagentSessionActivity', () => {
  it('names the section and sits right under the host subagents', () => {
    expect(createSubagentSessionActivity(fakeAcp().acp).id).toBe(SUBAGENT_ACTIVITY_ID)
    expect(createSubagentSessionActivity(fakeAcp().acp).order).toBe(SUBAGENT_ACTIVITY_ORDER)
    expect(createSubagentSessionActivity(fakeAcp().acp).title()).toBe('ACP 子智能体')
    expect(createSubagentSessionActivity(fakeAcp([], true).acp).title()).toBe('ACP subagents')
  })

  it('reads one session live and caches until the store publishes', () => {
    const fake = fakeAcp([record()])
    const activity = createSubagentSessionActivity(fake.acp)
    const snapshot = activity.observe('chat-1')
    const first = snapshot.getSnapshot()
    expect(first.map(item => item.id)).toEqual(['acp:a'])
    expect(snapshot.getSnapshot()).toBe(first)
    fake.publish([record(), record({ childId: 'acp:b', toolCallId: 'b', startedAt: 4_000 })])
    const second = snapshot.getSnapshot()
    expect(second).not.toBe(first)
    expect(second.map(item => item.id)).toEqual(['acp:b', 'acp:a'])
    expect(activity.observe('chat-2').getSnapshot()).toEqual([])
  })

  it('keeps a row\'s click handler identical across snapshots', () => {
    const other = record({ childId: 'acp:b', toolCallId: 'b', startedAt: 4_000 })
    const fake = fakeAcp([record(), other])
    const snapshot = createSubagentSessionActivity(fake.acp).observe('chat-1')
    const before = snapshot.getSnapshot()
    fake.publish([record({ counts: { updates: 2, toolCalls: 5, textChars: 0 } }), other])
    const after = snapshot.getSnapshot()
    // The host's `sameAction` compares `onClick` by identity: a fresh closure
    // per snapshot would repaint the whole section on every store change.
    expect(clickOf(after, 'acp:a')).toBe(clickOf(before, 'acp:a'))
    expect(clickOf(after, 'acp:b')).toBe(clickOf(before, 'acp:b'))
    expect(clickOf(after, 'acp:a')).not.toBe(clickOf(after, 'acp:b'))
  })

  it('opens the read-only detail overlay through the plugin seam', () => {
    const snapshot = createSubagentSessionActivity(fakeAcp([record()]).acp).observe('chat-1')
    expect(subagentDetailIsOpen()).toBeNull()
    clickOf(snapshot.getSnapshot(), 'acp:a')?.()
    expect(subagentDetailIsOpen()).toEqual({ dshSessionId: 'chat-1', childId: 'acp:a' })
  })

  it('forwards store notifications and unsubscribes', () => {
    const fake = fakeAcp()
    const snapshot = createSubagentSessionActivity(fake.acp).observe('chat-1')
    const listener = vi.fn()
    const stop = snapshot.subscribe(listener)
    expect(fake.subscriberCount()).toBe(1)
    fake.publish([record()])
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    expect(fake.subscriberCount()).toBe(0)
    fake.publish([])
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('rebuilds only when the records or the language change', () => {
    const fake = fakeAcp([record()])
    const snapshot = createSubagentSessionActivity(fake.acp).observe('chat-1')
    const first = snapshot.getSnapshot()
    // Any unrelated mutation (a transcript chunk, a log line) publishes a new
    // state around the same record map.
    fake.touch()
    expect(snapshot.getSnapshot()).toBe(first)
    fake.setLocale(true)
    const second = snapshot.getSnapshot()
    expect(second).not.toBe(first)
    expect(second[0]?.details?.description).toEqual(['3 tool calls'])
    fake.publish([record(), record({ childId: 'acp:b', toolCallId: 'b', startedAt: 4_000 })])
    expect(snapshot.getSnapshot().map(item => item.id)).toEqual(['acp:b', 'acp:a'])
  })

  it('never throws into the host\'s panel on a store shape it cannot read', () => {
    const lines: string[] = []
    const onDiag = (line: string): void => { lines.push(line) }
    const never = fakeAcp()
    never.breakRecords()
    const cold = createSubagentSessionActivity(never.acp, { onDiag }).observe('chat-1')
    expect(cold.getSnapshot()).toEqual([])
    const fake = fakeAcp([record()])
    const snapshot = createSubagentSessionActivity(fake.acp, { onDiag }).observe('chat-1')
    const good = snapshot.getSnapshot()
    fake.breakRecords()
    expect(snapshot.getSnapshot()).toBe(good)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^session panel activity: items failed \(/)
  })
})

interface FakeHost {
  ctx: unknown
  register: ReturnType<typeof vi.fn>
  /** What the scope's `effect` returned: the registration's disposer. */
  effectResult: unknown
  /** The dependency list `ctx.inject` was called with. */
  deps(): readonly string[] | undefined
  effectLabel(): string | undefined
  /** Run the injected body against the scope this host provides. */
  run(): void
}

function fakeHost(options: {
  /** Omit the service from the scope (a scope that must not register). */
  withoutService?: boolean
  withoutEffect?: boolean
  withoutInject?: boolean
  register?: (activity: SessionPanelActivity) => () => void
} = {}): FakeHost {
  const register = vi.fn(options.register ?? ((_activity: SessionPanelActivity) => () => {}))
  let body: ((scope: unknown) => void) | undefined
  let deps: readonly string[] | undefined
  let effectLabel: string | undefined
  const host: FakeHost = {
    ctx: options.withoutInject === true ? {} : {
      inject(next: readonly string[], callback: (scope: unknown) => void) {
        deps = next
        body = callback
      },
    },
    register,
    effectResult: undefined,
    deps: () => deps,
    effectLabel: () => effectLabel,
    run() {
      body?.({
        ...(options.withoutService === true ? {} : { sessionPanelActivities: { register } }),
        ...(options.withoutEffect === true ? {} : {
          effect: (execute: () => (() => void) | void, label?: string) => {
            effectLabel = label
            host.effectResult = execute()
            return host.effectResult
          },
        }),
      })
    },
  }
  return host
}

describe('installSubagentSessionActivity', () => {
  it('registers once on a host that has the service', () => {
    const fake = fakeAcp([record()])
    const host = fakeHost()
    installSubagentSessionActivity(host.ctx, fake.acp)
    expect(host.deps()).toEqual(['sessionPanelActivities'])
    // Nothing is registered until the host actually provides the service.
    expect(host.register).not.toHaveBeenCalled()
    host.run()
    expect(host.register).toHaveBeenCalledTimes(1)
    const activity = host.register.mock.calls[0]?.[0] as SessionPanelActivity
    expect(activity.id).toBe(SUBAGENT_ACTIVITY_ID)
    expect(activity.observe('chat-1').getSnapshot().map(item => item.id)).toEqual(['acp:a'])
    expect(host.effectLabel()).toBe('dsh-ntr: session panel activity')
  })

  it('registers nothing on a host that never provides the service', () => {
    const host = fakeHost()
    const onDiag = vi.fn()
    installSubagentSessionActivity(host.ctx, fakeAcp().acp, onDiag)
    expect(host.register).not.toHaveBeenCalled()
    expect(onDiag).not.toHaveBeenCalled()
  })

  it('reports a scope without the service and registers nothing', () => {
    const host = fakeHost({ withoutService: true })
    const onDiag = vi.fn()
    installSubagentSessionActivity(host.ctx, fakeAcp().acp, onDiag)
    host.run()
    expect(host.register).not.toHaveBeenCalled()
    expect(onDiag).toHaveBeenCalledWith('session panel activity: the host service has no register')
  })

  it('reports a duplicate id and survives it', () => {
    const host = fakeHost({
      register: () => { throw new Error(`sessionPanelActivities: activity "${SUBAGENT_ACTIVITY_ID}" is already registered`) },
    })
    const onDiag = vi.fn()
    installSubagentSessionActivity(host.ctx, fakeAcp().acp, onDiag)
    expect(() => { host.run() }).not.toThrow()
    expect(onDiag).toHaveBeenCalledWith(
      `session panel activity: register failed (sessionPanelActivities: activity "${SUBAGENT_ACTIVITY_ID}" is already registered)`,
    )
    expect(typeof host.effectResult).toBe('function')
  })

  it('leaves one line and no registration when ctx has no inject', () => {
    const host = fakeHost({ withoutInject: true })
    const onDiag = vi.fn()
    installSubagentSessionActivity(host.ctx, fakeAcp().acp, onDiag)
    expect(onDiag).toHaveBeenCalledWith('session panel activity: ctx.inject is unavailable')
    expect(host.register).not.toHaveBeenCalled()
  })
})
