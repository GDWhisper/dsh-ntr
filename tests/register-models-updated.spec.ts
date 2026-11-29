import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'

describe('host plugin llm/models-updated event', () => {
  it('emits llm/models-updated when exposure changes and stops on effect teardown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-models-updated-'))
    const previousStateDir = process.env.DSH_NTR_STATE_DIR
    process.env.DSH_NTR_STATE_DIR = dir
    try {
      const emit = vi.fn()
      const disposers: Array<() => unknown> = []
      let rpcHandler: ((endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>) | undefined
      const unregister = vi.fn()

      const ctx = {
        webServer: {},
        connection: {
          rpc: {
            handle: vi.fn((_channel: string, handler: unknown) => {
              rpcHandler = handler as typeof rpcHandler
              return () => Promise.resolve()
            }),
          },
          fetch: { register: vi.fn(() => () => Promise.resolve()) },
        },
        effect: vi.fn((fn: unknown) => {
          if (typeof fn === 'function') {
            const res = (fn as () => unknown)()
            if (typeof res === 'function') disposers.push(res as () => unknown)
          }
          return fn
        }),
        on: vi.fn(() => () => {}),
        get: vi.fn((key: string) => (key === 'llm' ? { registerAdapter: () => unregister } : undefined)),
        emit,
      }

      apply(ctx as never, { agents: [{ id: 'a', command: 'x' }] })
      await expect(rpcHandler!('agent/set-native-visible', { agentId: 'a', nativeVisible: true }, new AbortController().signal))
        .resolves.toEqual({ ok: true, value: { done: true } })
      expect(emit).toHaveBeenCalledWith('llm/models-updated', 'acp')

      emit.mockClear()
      for (const d of disposers) await d()
      expect(unregister).toHaveBeenCalled()
      await expect(rpcHandler!('agent/set-native-visible', { agentId: 'a', nativeVisible: false }, new AbortController().signal))
        .resolves.toEqual({ ok: true, value: { done: true } })
      expect(emit).not.toHaveBeenCalled()
    } finally {
      if (previousStateDir === undefined) delete process.env.DSH_NTR_STATE_DIR
      else process.env.DSH_NTR_STATE_DIR = previousStateDir
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
