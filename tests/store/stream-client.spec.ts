import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AcpStore } from '../../src/client/store.ts'
import { AcpStreamClient } from '../../src/client/store/stream-client.ts'
import type { AcpEvent, PendingElicitationView } from '../../src/protocol.ts'

class MockEventSource {
  static instances: MockEventSource[] = []
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2

  readyState = MockEventSource.CONNECTING
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  closed = false

  constructor(public readonly url: string) {
    MockEventSource.instances.push(this)
  }

  emitOpen(): void {
    this.readyState = MockEventSource.OPEN
    this.onopen?.()
  }

  emitEvent(event: AcpEvent | { type: 'stream/open' }): void {
    this.onmessage?.({ data: JSON.stringify(event) })
  }

  emitClosedError(): void {
    this.readyState = MockEventSource.CLOSED
    this.onerror?.()
  }

  close(): void {
    this.closed = true
    this.readyState = MockEventSource.CLOSED
  }
}

describe('AcpStreamClient reconnect recovery', () => {
  const originalEventSource = globalThis.EventSource

  beforeEach(() => {
    MockEventSource.instances = []
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = MockEventSource
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = originalEventSource
  })

  it('automatically rebuilds EventSource with backoff after CLOSED errors and stops on dispose()', () => {
    const opens: number[] = []
    const downs: number[] = []
    const client = new AcpStreamClient({
      onOpen: () => opens.push(MockEventSource.instances.length),
      onDown: () => downs.push(MockEventSource.instances.length),
      onEvent: () => {},
    })

    client.start()
    expect(MockEventSource.instances).toHaveLength(1)

    // Plugin reload hits a transient 404/fallback -> browser puts EventSource in CLOSED.
    MockEventSource.instances[0]!.emitClosedError()
    expect(downs).toEqual([1])
    expect(MockEventSource.instances[0]!.closed).toBe(true)
    expect(client.isClosed()).toBe(true)

    vi.advanceTimersByTime(999)
    expect(MockEventSource.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(MockEventSource.instances).toHaveLength(2)

    MockEventSource.instances[1]!.emitOpen()
    expect(opens).toEqual([2])
    expect(client.isClosed()).toBe(false)

    // Backoff resets on open; another CLOSED schedules after 1000ms, cancelled by dispose().
    MockEventSource.instances[1]!.emitClosedError()
    client.dispose()
    vi.advanceTimersByTime(10_000)
    expect(MockEventSource.instances).toHaveLength(2)
  })

  it('applies capped exponential backoff (1s -> 2s -> 4s -> 8s -> 10s) and handles EventSource without static CLOSED', () => {
    class MinimalEventSource {
      static instances: MinimalEventSource[] = []
      readyState = 0
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      constructor(public readonly url: string) { MinimalEventSource.instances.push(this) }
      close(): void { this.readyState = 2 }
    }
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = MinimalEventSource

    const client = new AcpStreamClient({ onOpen: () => {}, onDown: () => {}, onEvent: () => {} })
    client.start()
    const delays = [1000, 2000, 4000, 8000, 10_000, 10_000]
    for (let i = 0; i < delays.length; i += 1) {
      const current = MinimalEventSource.instances[i]!
      current.readyState = 2
      current.onerror?.()
      expect(client.isClosed()).toBe(true)
      vi.advanceTimersByTime(delays[i]! - 1)
      expect(MinimalEventSource.instances).toHaveLength(i + 1)
      vi.advanceTimersByTime(1)
      expect(MinimalEventSource.instances).toHaveLength(i + 2)
    }
    client.dispose()
  })
})

describe('AcpStore pending/list sync and zombie epoch detection', () => {
  const originalEventSource = globalThis.EventSource

  beforeEach(() => {
    MockEventSource.instances = []
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = MockEventSource
  })

  afterEach(() => {
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = originalEventSource
  })

  it('reconciles pending asks via pending/list and reconnects when SSE epoch lags behind RPC', async () => {
    const elicitation: PendingElicitationView = {
      requestId: 'elic-1',
      sessionId: 'sess-1',
      dshSessionId: 'dsh-1',
      message: 'Choose option',
      fields: [],
    }
    let currentEpoch = 'epoch-1'
    const store = new AcpStore(async (_ch, endpoint) => {
      if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
      if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
      if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
      if (endpoint === 'pending/list') {
        return {
          ok: true,
          value: {
            permissions: [],
            elicitations: currentEpoch === 'epoch-2' ? [elicitation] : [],
            epoch: currentEpoch,
          },
        }
      }
      return { ok: true, value: {} }
    }, zh => zh)

    store.start()
    const first = MockEventSource.instances[0]!
    first.emitOpen()
    first.emitEvent({ type: 'stream/epoch', epoch: 'epoch-1' })
    await Promise.resolve()

    // Host reloaded without closing first SSE: RPC advances to epoch-2 while SSE is still on epoch-1.
    currentEpoch = 'epoch-2'
    await store.resync()

    expect(store.getSnapshot().elicitations).toEqual([elicitation])
    expect(first.closed).toBe(true)
    expect(MockEventSource.instances).toHaveLength(2)

    store.dispose()
  })

  it('ignores stale pending/list snapshots when a newer SSE pending event arrived in flight', async () => {
    const elicitation: PendingElicitationView = {
      requestId: 'elic-stale',
      sessionId: 'sess-1',
      dshSessionId: 'dsh-1',
      message: 'Old ask',
      fields: [],
    }
    let resolvePending!: (res: { ok: true; value: unknown }) => void
    const pendingGate = new Promise<{ ok: true; value: unknown }>(resolve => {
      resolvePending = resolve
    })

    const store = new AcpStore(async (_ch, endpoint) => {
      if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
      if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
      if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
      if (endpoint === 'pending/list') return pendingGate
      return { ok: true, value: {} }
    }, zh => zh)

    store.start()
    const source = MockEventSource.instances[0]!
    source.emitOpen()

    // SSE delivers the ask and then resolves it BEFORE pending/list RPC returns.
    source.emitEvent({ type: 'elicitation/request', ...elicitation })
    source.emitEvent({ type: 'elicitation/resolved', requestId: 'elic-stale', sessionId: 'sess-1', action: 'accept' })
    expect(store.getSnapshot().elicitations).toEqual([])

    // Now the stale pending/list RPC returns containing `elic-stale`; must not resurrect it.
    resolvePending({ ok: true, value: { permissions: [], elicitations: [elicitation], epoch: 'e1' } })
    await Promise.resolve()
    await Promise.resolve()

    expect(store.getSnapshot().elicitations).toEqual([])
    store.dispose()
  })

  it('reconnects a CLOSED stream on resync(), ignores null/empty epoch, and skips stale superseded resyncs', async () => {
    const firstAsk: PendingElicitationView = {
      requestId: 'e-resync',
      sessionId: 's1',
      dshSessionId: 'd1',
      message: 'Need input',
      fields: [],
    }
    let resolveSlowAgents!: (res: { ok: true; value: unknown }) => void
    let callCount = 0
    const store = new AcpStore(async (_ch, endpoint) => {
      if (endpoint === 'agents/list') {
        callCount += 1
        if (callCount === 1) {
          return new Promise(resolve => { resolveSlowAgents = resolve })
        }
        return { ok: true, value: { agents: [] } }
      }
      if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
      if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
      if (endpoint === 'pending/list') {
        return callCount === 1
          ? { ok: true, value: { permissions: [], elicitations: [], epoch: 'old-epoch' } }
          : { ok: true, value: { permissions: [], elicitations: [firstAsk], epoch: '' } }
      }
      return { ok: true, value: {} }
    }, zh => zh)

    store.start()
    const first = MockEventSource.instances[0]!
    first.emitOpen()
    first.emitEvent({ type: 'stream/epoch', epoch: 'old-epoch' })

    // Resync #1 is still in flight on slow agents/list.
    const slowResync = store.resync()
    // Meanwhile SSE enters CLOSED -> Resync #2 reconnects and settles on new state.
    first.emitClosedError()
    await store.resync()
    expect(MockEventSource.instances).toHaveLength(2)
    const second = MockEventSource.instances[1]!
    second.emitOpen()
    second.emitEvent({ type: 'stream/epoch', epoch: 'new-epoch' })
    await Promise.resolve()
    // Empty epoch on pending/list must NOT trigger reconnect loop.
    expect(second.closed).toBe(false)
    expect(MockEventSource.instances).toHaveLength(2)
    expect(store.getSnapshot().elicitations).toEqual([firstAsk])

    // Now Resync #1 resolves with old-epoch and empty elicitations: must be ignored completely.
    resolveSlowAgents({ ok: true, value: { agents: [] } })
    await slowResync
    expect(second.closed).toBe(false)
    expect(store.getSnapshot().elicitations).toEqual([firstAsk])

    // Dispose drops any subsequent resync cleanly without mutating.
    store.dispose()
    await store.resync()
    expect(second.closed).toBe(true)
  })
})
