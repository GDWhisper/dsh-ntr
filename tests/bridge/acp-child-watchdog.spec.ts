import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpChildTurnWatchdog } from '../../src/bridge.ts'
import type { AcpEvent } from '../../src/protocol.ts'
import { DELEGATE_TIMEOUT_MAX_MS } from '../../src/protocol.ts'
import type { LiveSession } from '../../src/bridge/live-session.ts'

afterEach(() => { vi.useRealTimers() })

describe('AcpChildTurnWatchdog', () => {
  it('keeps the absolute budget even when activity renews the silence window', () => {
    vi.useFakeTimers()
    let sink!: (event: AcpEvent) => void
    const cancel = vi.fn()
    const watchdog = new AcpChildTurnWatchdog({
      hub: { subscribe: listener => { sink = listener; return () => {} } },
      timeoutMs: () => DELEGATE_TIMEOUT_MAX_MS,
      cancel,
    })
    const onTimeout = vi.fn()
    const stop = watchdog.start({ sessionId: 'acp-session' } as LiveSession, onTimeout)
    vi.advanceTimersByTime(DELEGATE_TIMEOUT_MAX_MS - 1)
    sink({ type: 'session/update', sessionId: 'acp-session', seq: 1, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'still active' } } })
    vi.advanceTimersByTime(1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(onTimeout).toHaveBeenCalledWith(`acp-local: timed out after ${String(DELEGATE_TIMEOUT_MAX_MS)}ms absolute budget`, 'delegate_timeout')
    stop()
    watchdog.dispose()
  })

  it('stops both budgets when the ACP prompt settles', () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const watchdog = new AcpChildTurnWatchdog({
      hub: { subscribe: () => () => {} },
      timeoutMs: () => 1_000,
      cancel,
    })
    const onTimeout = vi.fn()
    watchdog.start({ sessionId: 'acp-session' } as LiveSession, onTimeout)()
    vi.advanceTimersByTime(DELEGATE_TIMEOUT_MAX_MS + 1_000)
    expect(cancel).not.toHaveBeenCalled()
    expect(onTimeout).not.toHaveBeenCalled()
    watchdog.dispose()
  })
})
