import { describe, expect, it, vi } from 'vitest'
import { EventHub } from '../src/impl.ts'
import { createAcpSseStreamController } from '../src/sse-stream.ts'
import type { PendingElicitationView } from '../src/protocol.ts'
import type { PendingPermissionView } from '../src/impl.ts'

function readAllChunks(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string[]> {
  const decoder = new TextDecoder()
  const out: string[] = []
  return (async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      out.push(decoder.decode(value))
    }
    return out
  })()
}

describe('createAcpSseStreamController', () => {
  it('closes active SSE streams and unsubscribes on closeAll()', async () => {
    const hub = new EventHub()
    const controller = createAcpSseStreamController({
      hub,
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
      isHmrDeferred: () => false,
      keepaliveMs: 60_000,
    })

    const abort = new AbortController()
    const response = await controller.fetch({ signal: abort.signal })
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    expect(controller.activeCount()).toBe(1)

    const chunksPromise = readAllChunks(reader)
    // Wait a tick for initial replay frames, then tear down as Cordis dispose does.
    await Promise.resolve()
    controller.closeAll()

    const chunks = await chunksPromise
    expect(controller.activeCount()).toBe(0)
    const frames = chunks
      .join('')
      .split('\n\n')
      .filter(Boolean)
      .map(block => JSON.parse(block.replace(/^data: /, '')))
    expect(frames[0]).toEqual({ type: 'stream/open' })
    expect(frames.at(-1)).toEqual({ type: 'stream/epoch', epoch: controller.epoch })

    // Retired hub must no longer hold a sink or throw after teardown.
    expect(() => hub.broadcast({ type: 'hmr/settled' })).not.toThrow()
  })

  it('suppresses frames the host marks hidden (temporary ACP advisor sessions)', async () => {
    const hub = new EventHub()
    const controller = createAcpSseStreamController({
      hub,
      pendingPermissionViews: () => [],
      pendingElicitationViews: () => [],
      isHmrDeferred: () => false,
      keepaliveMs: 60_000,
      suppress: event => (event as { sessionId?: string }).sessionId === 'temp-1',
    })
    const response = await controller.fetch({})
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const chunksPromise = readAllChunks(reader)
    await Promise.resolve()
    hub.broadcast({ type: 'session/created', sessionId: 'temp-1', session: {} as never })
    hub.broadcast({ type: 'session/update', sessionId: 'temp-1', seq: 1, update: {} as never })
    hub.broadcast({ type: 'turn/end', sessionId: 'temp-1', turnId: 't' })
    hub.broadcast({ type: 'agent/notice', agentId: 'advisor', level: 'info', text: 'kept' })
    controller.closeAll()
    const frames = (await chunksPromise)
      .join('')
      .split('\n\n')
      .filter(Boolean)
      .map(block => JSON.parse(block.replace(/^data: /, '')))
    expect(frames.some(frame => frame.type === 'agent/notice' && frame.text === 'kept')).toBe(true)
    expect(frames.some(frame => frame.sessionId === 'temp-1')).toBe(false)
  })

  it('filters hidden sessions out of pending-request replays', async () => {
    const hub = new EventHub()
    const permission = (requestId: string, sessionId: string): PendingPermissionView => ({
      requestId,
      sessionId,
      toolCall: { toolCallId: `call-${requestId}`, title: 'bash' },
      toolName: 'bash',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      timeoutMode: 'wait',
    })
    const elicitation = (requestId: string, sessionId: string): PendingElicitationView => ({
      requestId,
      sessionId,
      message: 'Pick one',
      fields: [],
    })
    const controller = createAcpSseStreamController({
      hub,
      pendingPermissionViews: () => [
        permission('perm-vis', 'sess-1'),
        permission('perm-hidden', 'temp-1'),
      ],
      pendingElicitationViews: () => [
        elicitation('elic-vis', 'sess-1'),
        elicitation('elic-hidden', 'temp-1'),
      ],
      isHmrDeferred: () => false,
      isSessionHidden: sessionId => sessionId === 'temp-1',
      suppress: event => (event as { sessionId?: string }).sessionId === 'temp-1',
    })
    const response = await controller.fetch({})
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    controller.closeAll()
    const chunks = await readAllChunks(reader)
    const frames = chunks.join('').split('\n\n').filter(Boolean).map(block => JSON.parse(block.replace(/^data: /, '')))
    expect(frames.find(frame => frame.type === 'permission/synced')).toEqual({
      type: 'permission/synced',
      requestIds: ['perm-vis'],
    })
    expect(frames.find(frame => frame.type === 'elicitation/synced')).toEqual({
      type: 'elicitation/synced',
      requestIds: ['elic-vis'],
    })
    expect(JSON.stringify(frames)).not.toContain('hidden')
  })

  it('replays pending permissions and elicitations alongside stream/epoch', async () => {
    const hub = new EventHub()
    const permission: PendingPermissionView = {
      requestId: 'perm-1',
      sessionId: 'sess-1',
      dshSessionId: 'dsh-1',
      toolCall: { toolCallId: 'call-p1', title: 'bash' },
      toolName: 'bash',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      timeoutMode: 'wait',
    }
    const elicitation: PendingElicitationView = {
      requestId: 'elic-1',
      sessionId: 'sess-1',
      dshSessionId: 'dsh-1',
      toolCallId: 'call-q1',
      message: 'Pick one',
      fields: [],
    }
    const controller = createAcpSseStreamController({
      hub,
      pendingPermissionViews: () => [permission],
      pendingElicitationViews: () => [elicitation],
      isHmrDeferred: () => true,
    })

    const response = await controller.fetch({})
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    controller.closeAll()
    const chunks = await readAllChunks(reader)
    const frames = chunks.join('').split('\n\n').filter(Boolean).map(b => JSON.parse(b.replace(/^data: /, '')))

    expect(frames).toEqual([
      { type: 'stream/open' },
      expect.objectContaining({ type: 'permission/request', requestId: 'perm-1' }),
      { type: 'permission/synced', requestIds: ['perm-1'] },
      expect.objectContaining({ type: 'elicitation/request', requestId: 'elic-1' }),
      { type: 'elicitation/synced', requestIds: ['elic-1'] },
      { type: 'stream/epoch', epoch: controller.epoch },
    ])
  })

  it('does not leak keepalive timers or subscriptions for pre-aborted requests or reader.cancel()', async () => {
    vi.useFakeTimers()
    try {
      const hub = new EventHub()
      const spySubscribe = vi.spyOn(hub, 'subscribe')
      const controller = createAcpSseStreamController({
        hub,
        pendingPermissionViews: () => [],
        pendingElicitationViews: () => [],
        isHmrDeferred: () => false,
        keepaliveMs: 100,
      })

      const preAborted = new AbortController()
      preAborted.abort()
      await controller.fetch({ signal: preAborted.signal })
      expect(controller.activeCount()).toBe(0)
      expect(spySubscribe).not.toHaveBeenCalled()

      const response = await controller.fetch({})
      expect(controller.activeCount()).toBe(1)
      const reader = (response.body as ReadableStream<Uint8Array>).getReader()
      await reader.cancel()
      expect(controller.activeCount()).toBe(0)

      // Advancing past keepalive interval must not throw or keep anything active.
      vi.advanceTimersByTime(500)
      expect(controller.activeCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts an open stream via request.signal, emits keepalive, and delivers live hub broadcasts', async () => {
    vi.useFakeTimers()
    try {
      const hub = new EventHub()
      const controller = createAcpSseStreamController({
        hub,
        pendingPermissionViews: () => [],
        pendingElicitationViews: () => [],
        isHmrDeferred: () => true,
        keepaliveMs: 100,
      })

      const abort = new AbortController()
      const response = await controller.fetch({ signal: abort.signal })
      const reader = (response.body as ReadableStream<Uint8Array>).getReader()
      const decoder = new TextDecoder()

      // Drain initial stream/open + replay frames.
      const first = decoder.decode((await reader.read()).value)
      expect(first).toContain('stream/open')
      await reader.read() // permission/synced
      await reader.read() // elicitation/synced
      await reader.read() // stream/epoch

      // Live hub broadcast arrives immediately.
      hub.broadcast({ type: 'hmr/settled' })
      const liveText = decoder.decode((await reader.read()).value)
      expect(JSON.parse(liveText.replace(/^data: /, '').trim())).toEqual({ type: 'hmr/settled' })

      // Keepalive comment fires on timer tick.
      vi.advanceTimersByTime(100)
      const keepaliveText = decoder.decode((await reader.read()).value)
      expect(keepaliveText).toBe(': keepalive\n\n')

      // Aborting request.signal closes stream and clears active count / timer.
      abort.abort()
      const closed = await reader.read()
      expect(closed.done).toBe(true)
      expect(controller.activeCount()).toBe(0)
      vi.advanceTimersByTime(500)
      expect(controller.activeCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses new streams after closeAll() and cleans up if snapshot getters throw', async () => {
    vi.useFakeTimers()
    try {
      const hub = new EventHub()
      const broken = createAcpSseStreamController({
        hub,
        pendingPermissionViews: () => { throw new Error('boom') },
        pendingElicitationViews: () => [],
        isHmrDeferred: () => false,
        keepaliveMs: 100,
      })

      await expect(broken.fetch({})).rejects.toThrow('boom')
      expect(broken.activeCount()).toBe(0)
      // Advancing timers after failed open must not trigger an uncleaned keepalive.
      vi.advanceTimersByTime(500)

      broken.closeAll()
      const afterTeardown = await broken.fetch({})
      expect(afterTeardown.status).toBe(503)
    } finally {
      vi.useRealTimers()
    }
  })
})
