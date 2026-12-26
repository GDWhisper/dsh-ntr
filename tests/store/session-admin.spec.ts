/**
 * Browser store for the 「原生会话」 settings tab (`NativeSessionsService`):
 * capability reads with old-host degradation, paged listing with per-session
 * dedupe, generation drops, the in-flight delete filter, delete/retry state and
 * the agent-deletion reset.
 */

import { describe, expect, it } from 'vitest'
import { AcpStore } from '../../src/client/store.ts'
import type {
  AgentSessionCapsResult,
  AgentSessionDeleteResult,
  AgentSessionListResult,
  NativeSessionItemView,
} from '../../src/protocol.ts'

type RpcResult = { ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }

const ok = (value: unknown): RpcResult => ({ ok: true, value })
const fail = (code: string, message: string): RpcResult => ({ ok: false, error: { code, message } })

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const capsOf = (over: Partial<AgentSessionCapsResult> = {}): AgentSessionCapsResult => ({
  agentId: 'codebuddy',
  known: true,
  canList: true,
  canDelete: true,
  defaultCwd: '/work',
  cwds: ['/work', '/alt'],
  ...over,
})

const row = (sessionId: string, over: Partial<NativeSessionItemView> = {}): NativeSessionItemView => ({
  sessionId,
  cwd: '/work',
  deletable: true,
  ...over,
})

const listOf = (sessions: NativeSessionItemView[], nextCursor?: string): AgentSessionListResult => ({
  agentId: 'codebuddy',
  cwd: '/work',
  sessions,
  ...(nextCursor === undefined ? {} : { nextCursor }),
  canList: true,
  canDelete: true,
})

type Handler = (endpoint: string, payload: unknown) => RpcResult | Promise<RpcResult>

function makeStore(handler: Handler): { store: AcpStore; calls: Array<{ endpoint: string; payload: unknown }> } {
  const calls: Array<{ endpoint: string; payload: unknown }> = []
  const store = new AcpStore(async (_channel, endpoint, payload) => {
    calls.push({ endpoint, payload })
    return handler(endpoint, payload)
  }, zh => zh)
  return { store, calls }
}

describe('NativeSessionsService caps', () => {
  it('loads caps and defaults the cwd when none is set yet', async () => {
    const { store, calls } = makeStore(endpoint => {
      if (endpoint === 'agent/session-caps') return ok(capsOf())
      return ok({})
    })
    await store.loadAgentSessionCaps('codebuddy')
    expect(calls).toEqual([{ endpoint: 'agent/session-caps', payload: { agentId: 'codebuddy' } }])
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.caps).toEqual(capsOf())
    expect(entry?.cwd).toBe('/work')
    expect(entry?.supported).toBeUndefined()
  })

  it('keeps an already chosen cwd when caps load again', async () => {
    const { store } = makeStore((endpoint, payload) => {
      if (endpoint === 'agent/session-caps') return ok(capsOf())
      if (endpoint === 'agent/session-list') return ok({ ...listOf([]), cwd: (payload as { cwd?: string }).cwd ?? '/work' })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/custom', reset: true })
    await store.loadAgentSessionCaps('codebuddy')
    expect(store.getSnapshot().agentSessions.codebuddy?.cwd).toBe('/custom')
  })

  it('marks the tab unsupported on unsupported / unknown_endpoint and keeps other errors as page errors', async () => {
    for (const code of ['unsupported', 'unknown_endpoint']) {
      const { store } = makeStore(() => fail(code, 'unknown endpoint agent/session-caps'))
      await store.loadAgentSessionCaps('codebuddy')
      expect(store.getSnapshot().agentSessions.codebuddy?.supported).toBe(false)
      expect(store.getSnapshot().agentSessions.codebuddy?.error).toBeUndefined()
    }
    const { store } = makeStore(() => fail('internal', 'boom'))
    await store.loadAgentSessionCaps('codebuddy')
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.supported).toBeUndefined()
    expect(entry?.error).toBe('boom')
  })

  it('does not let a slow caps read overwrite the authoritative caps a list just wrote', async () => {
    const capsGate = deferred<RpcResult>()
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-caps') return capsGate.promise
      if (endpoint === 'agent/session-list') return ok({ ...listOf([row('a')]), canDelete: false })
      return ok({})
    })
    const slow = store.loadAgentSessionCaps('codebuddy')
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    capsGate.resolve(ok(capsOf({ known: false, canList: false, canDelete: false })))
    await slow
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.caps).toMatchObject({ known: true, canList: true, canDelete: false })
  })

  it('does not let a late caps failure overwrite a newer list-authored caps verdict', async () => {
    const capsGate = deferred<RpcResult>()
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-caps') return capsGate.promise
      if (endpoint === 'agent/session-list') return fail('session_list_unsupported', 'acp: does not advertise session/list')
      return ok({})
    })
    const slow = store.loadAgentSessionCaps('codebuddy')
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    capsGate.resolve(fail('internal', 'caps exploded'))
    await slow
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.caps?.canList).toBe(false)
    expect(entry?.error).toContain('session/list')
  })
})

describe('NativeSessionsService list', () => {
  it('resets, paginates with the stored nextCursor, and dedupes by sessionId', async () => {
    const { store, calls } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        const payload = calls.at(-1)?.payload as { cursor?: string }
        if (payload.cursor === undefined) return ok(listOf([row('a'), row('b')], '2'))
        return ok(listOf([row('b'), row('c')]))
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(calls[0]).toEqual({ endpoint: 'agent/session-list', payload: { agentId: 'codebuddy', cwd: '/work' } })
    let entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['a', 'b'])
    expect(entry?.nextCursor).toBe('2')
    expect(entry?.loaded).toBe(true)
    expect(entry?.loading).toBe(false)
    expect(entry?.caps).toMatchObject({ canList: true, canDelete: true })

    await store.listAgentSessions('codebuddy', { cwd: '/work' })
    expect(calls[1]).toEqual({ endpoint: 'agent/session-list', payload: { agentId: 'codebuddy', cwd: '/work', cursor: '2' } })
    entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['a', 'b', 'c'])
    expect(entry?.nextCursor).toBeUndefined()
    expect(entry?.notice).toBe('已加载 1 条新会话，已全部显示')
  })

  it('reports list/refresh/load-more feedback notices while keeping initial empty lists quiet', async () => {
    let callsCount = 0
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        callsCount += 1
        if (callsCount === 1) return ok(listOf([]))
        if (callsCount === 2) return ok(listOf([]))
        if (callsCount === 3) return ok(listOf([row('a')], '2'))
        if (callsCount === 4) return ok(listOf([row('a')]))
        return ok(listOf([row('a'), row('b')]))
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBeUndefined()

    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已刷新，当前目录没有原生会话')

    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已刷新，已加载 1 条会话（还有更多）')

    await store.listAgentSessions('codebuddy', { cwd: '/work' })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('没有更多新会话')

    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已刷新，共 2 条会话')
  })

  it('clears a stale list notice when load-more fails', async () => {
    let failNext = false
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        if (failNext) return fail('session_list_failed', 'page 2 boom')
        return ok(listOf([row('a')], '2'))
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已加载 1 条会话（还有更多）')
    failNext = true
    await store.listAgentSessions('codebuddy', { cwd: '/work' })
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.error).toBe('page 2 boom')
    expect(entry?.notice).toBeUndefined()
  })

  it('does not let an in-flight load-more overwrite a fresher delete success notice', async () => {
    const page2 = deferred<RpcResult>()
    let listCalls = 0
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        listCalls += 1
        return listCalls === 1 ? ok(listOf([row('a', { title: 'Row A' })], '2')) : page2.promise
      }
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const more = store.listAgentSessions('codebuddy', { cwd: '/work' })
    await store.deleteAgentSession('codebuddy', 'a')
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已从 Agent 会话列表移除「Row A」')
    page2.resolve(ok(listOf([row('a'), row('b')])))
    await more
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['b'])
    expect(entry?.notice).toBe('已从 Agent 会话列表移除「Row A」')
  })

  it('distinguishes an empty page with more cursors from the end of pagination', async () => {
    let calls = 0
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        calls += 1
        if (calls === 1) return ok(listOf([row('a')], '2'))
        if (calls === 2) return ok(listOf([row('a')], '3'))
        return ok(listOf([row('a')]))
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.listAgentSessions('codebuddy', { cwd: '/work' })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('本页没有新会话（还有更多）')
    await store.listAgentSessions('codebuddy', { cwd: '/work' })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('没有更多新会话')
  })

  it('does not let an older in-flight load-more failure clear a fresher delete success notice', async () => {
    const page2 = deferred<RpcResult>()
    let calls = 0
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        calls += 1
        return calls === 1 ? ok(listOf([row('a', { title: 'Row A' })], '2')) : page2.promise
      }
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const more = store.listAgentSessions('codebuddy', { cwd: '/work' })
    await store.deleteAgentSession('codebuddy', 'a')
    page2.reject(new Error('page 2 boom'))
    await more
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.notice).toBe('已从 Agent 会话列表移除「Row A」')
    expect(entry?.error).toBe('page 2 boom')
  })

  it('keeps a dismissal during an in-flight load-more from being overwritten by its completion notice', async () => {
    const page2 = deferred<RpcResult>()
    let calls = 0
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') {
        calls += 1
        return calls === 1 ? ok(listOf([row('a')], '2')) : page2.promise
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已加载 1 条会话（还有更多）')
    const more = store.listAgentSessions('codebuddy', { cwd: '/work' })
    store.clearAgentSessionNotice('codebuddy')
    page2.resolve(ok(listOf([row('b')])))
    await more
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['a', 'b'])
    expect(entry?.notice).toBeUndefined()
  })

  it('marks canList false and writes the page error on session_list_unsupported', async () => {
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') return fail('session_list_unsupported', 'acp: does not advertise session/list')
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.caps?.canList).toBe(false)
    expect(entry?.error).toContain('session/list')
    expect(entry?.loading).toBe(false)
  })

  it('drops an older generation answer after a refresh', async () => {
    const first = deferred<RpcResult>()
    const second = deferred<RpcResult>()
    let count = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') {
        count += 1
        return count === 1 ? first.promise : second.promise
      }
      return ok({})
    })
    const older = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const newer = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    second.resolve(ok(listOf([row('new')])))
    await newer
    first.resolve(ok(listOf([row('old')])))
    await older
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['new'])
  })

  it('clears a previous page-level UiState.notice when re-listing', async () => {
    const { store } = makeStore(endpoint => {
      if (endpoint === 'agent/session-list') return ok(listOf([]))
      if (endpoint === 'agent/session-delete') return fail('session_in_use', 'still in use')
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a')
    expect(store.getSnapshot().notice).toBe('still in use')
    expect(store.getSnapshot().agentSessions.codebuddy?.deleteError).toBe('still in use')
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().notice).toBeUndefined()
    expect(store.getSnapshot().agentSessions.codebuddy?.deleteError).toBeUndefined()
  })

  it('does not let a list refresh interrupt an in-flight delete (success path)', async () => {
    const gate = deferred<RpcResult>()
    let listCalls = 0
    let deletes = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') {
        listCalls += 1
        return listCalls === 1 ? ok(listOf([row('a'), row('b')])) : gate.promise
      }
      if (endpoint === 'agent/session-delete') {
        deletes += 1
        return ok({ deleted: true, cleanedOrphan: false })
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const refresh = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a')
    // The delete settled despite the newer list generation…
    expect(store.getSnapshot().agentSessions.codebuddy?.deletingSessionId).toBeUndefined()
    // …and the late list answer still filters the deleted row.
    gate.resolve(ok(listOf([row('a'), row('b')])))
    await refresh
    expect(store.getSnapshot().agentSessions.codebuddy?.items.map(item => item.sessionId)).toEqual(['b'])
    // A later delete is not silently ignored by a stuck deletingSessionId.
    await store.deleteAgentSession('codebuddy', 'b')
    expect(deletes).toBe(2)
  })

  it('keeps the session title in the delete notice when a concurrent reset list clears items first', async () => {
    const refreshGate = deferred<RpcResult>()
    let listCalls = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') {
        listCalls += 1
        return listCalls === 1 ? ok(listOf([row('a', { title: 'Saved Title' })])) : refreshGate.promise
      }
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const deleteTask = store.deleteAgentSession('codebuddy', 'a')
    const refresh = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await deleteTask
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe('已从 Agent 会话列表移除「Saved Title」')
    refreshGate.resolve(ok(listOf([])))
    await refresh
  })

  it('writes the delete failure even when a list refresh lands during the failed delete', async () => {
    const gate = deferred<RpcResult>()
    let listCalls = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') {
        listCalls += 1
        return listCalls === 1 ? ok(listOf([row('a'), row('b')])) : gate.promise
      }
      if (endpoint === 'agent/session-delete') return fail('session_in_use', 'still in use')
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const refresh = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a')
    expect(store.getSnapshot().agentSessions.codebuddy?.deleteError).toBe('still in use')
    expect(store.getSnapshot().notice).toBe('still in use')
    gate.resolve(ok(listOf([row('a'), row('b')])))
    await refresh
    expect(store.getSnapshot().agentSessions.codebuddy?.deleteError).toBe('still in use')
    expect(store.getSnapshot().agentSessions.codebuddy?.items.map(item => item.sessionId)).toEqual(['a', 'b'])
  })
})

describe('NativeSessionsService delete', () => {
  it('removes the row on success and records it for an in-flight list', async () => {
    const listGate = deferred<RpcResult>()
    let listCalls = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') {
        listCalls += 1
        if (listCalls === 1) return ok(listOf([row('a'), row('b')]))
        return listGate.promise
      }
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false } satisfies AgentSessionDeleteResult)
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    // A refresh is now in flight while the delete lands.
    const inFlight = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a')
    expect(store.getSnapshot().agentSessions.codebuddy?.items.map(item => item.sessionId)).toEqual([])
    listGate.resolve(ok(listOf([row('a'), row('b')])))
    await inFlight
    expect(store.getSnapshot().agentSessions.codebuddy?.items.map(item => item.sessionId)).toEqual(['b'])
  })

  it('keeps deletedDuringList across a reset list started while an older list is still in flight', async () => {
    const older = deferred<RpcResult>()
    const newer = deferred<RpcResult>()
    let listCalls = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') {
        listCalls += 1
        return listCalls === 1 ? older.promise : newer.promise
      }
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false })
      return ok({})
    })
    const oldList = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'gone')
    const newList = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    older.resolve(ok(listOf([row('gone'), row('old')])))
    await oldList
    newer.resolve(ok(listOf([row('gone'), row('fresh')])))
    await newList
    expect(store.getSnapshot().agentSessions.codebuddy?.items.map(item => item.sessionId)).toEqual(['fresh'])
  })

  it('keeps the row and writes inline + page errors on failure, clearing both on retry', async () => {
    let failDelete = true
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a'), row('b')]))
      if (endpoint === 'agent/session-delete') {
        return failDelete ? fail('session_in_use', 'still in use') : ok({ deleted: true, cleanedOrphan: false })
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a')
    let entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['a', 'b'])
    expect(entry?.deleteError).toBe('still in use')
    expect(entry?.deletingSessionId).toBeUndefined()
    expect(store.getSnapshot().notice).toBe('still in use')

    failDelete = false
    await store.deleteAgentSession('codebuddy', 'a')
    entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items.map(item => item.sessionId)).toEqual(['b'])
    expect(entry?.deleteError).toBeUndefined()
    expect(store.getSnapshot().notice).toBeUndefined()
  })

  it('ignores a repeated delete while one is already in flight', async () => {
    const gate = deferred<RpcResult>()
    let deletes = 0
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a')]))
      if (endpoint === 'agent/session-delete') {
        deletes += 1
        return gate.promise
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const first = store.deleteAgentSession('codebuddy', 'a')
    expect(store.getSnapshot().agentSessions.codebuddy?.deletingSessionId).toBe('a')
    await store.deleteAgentSession('codebuddy', 'a')
    expect(deletes).toBe(1)
    gate.resolve(ok({ deleted: true, cleanedOrphan: false }))
    await first
    expect(store.getSnapshot().agentSessions.codebuddy?.items).toEqual([])
  })

  it('writes a local notice when the delete cleaned up orphan records', async () => {
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a')]))
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: true })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a')
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toContain('残留')
  })

  it('always writes a delete success notice naming the session and backend, and supports dismissing it', async () => {
    for (const [source, expected] of [
      ['acp', '已从 Agent 会话列表移除「Plain one」'],
      ['cli', '已通过 agy 官方命令删除会话「Plain one」'],
      ['disk', '已从磁盘删除会话「Plain one」'],
    ] as const) {
      const { store } = makeStore((endpoint) => {
        if (endpoint === 'agent/session-caps') return ok(capsOf({ deleteSource: source }))
        if (endpoint === 'agent/session-list') return ok({ ...listOf([row('a', { title: 'Plain one' })]), deleteSource: source })
        if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false })
        return ok({})
      })
      await store.loadAgentSessionCaps('codebuddy')
      await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
      await store.deleteAgentSession('codebuddy', 'a')
      expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBe(expected)
      store.clearAgentSessionNotice('codebuddy')
      expect(store.getSnapshot().agentSessions.codebuddy?.notice).toBeUndefined()
      // Repeating clear or targeting an unknown agent is a safe no-op.
      store.clearAgentSessionNotice('codebuddy')
      store.clearAgentSessionNotice('missing-agent')
    }
  })

  it('preserves rows and cleanup errors when dismissing the delete notice', async () => {
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a', { title: 'Row A' }), row('b', { title: 'Row B' })]))
      if (endpoint === 'agent/session-delete') {
        return ok({
          deleted: true, cleanedOrphan: false, unlinkedArchived: true,
          deletedArchivedDsh: ['dsh-1'], archivedDshCleanupError: 'archive cleanup failed',
        })
      }
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a', { allowArchived: true, deleteArchivedDsh: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toContain('已从 Agent 会话列表移除「Row A」')
    store.clearAgentSessionNotice('codebuddy')
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.notice).toBeUndefined()
    expect(entry?.deleteError).toContain('archive cleanup failed')
    expect(entry?.items.map(item => item.sessionId)).toEqual(['b'])
  })

  it('forwards allowArchived and writes an unlink notice for archived conversations', async () => {
    const { store, calls } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a')]))
      if (endpoint === 'agent/session-delete') return ok({ deleted: true, cleanedOrphan: false, unlinkedArchived: true })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a', { allowArchived: true })
    expect(calls.find(call => call.endpoint === 'agent/session-delete')?.payload).toEqual({
      agentId: 'codebuddy',
      sessionId: 'a',
      allowArchived: true,
    })
    expect(store.getSnapshot().agentSessions.codebuddy?.notice).toContain('已归档对话')
  })

  it('forwards deleteArchivedDsh and mentions the deleted archived DSH conversations', async () => {
    const { store, calls } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a')]))
      if (endpoint === 'agent/session-delete') return ok({
        deleted: true, cleanedOrphan: false, unlinkedArchived: true, deletedArchivedDsh: ['dsh-1', 'dsh-2'],
      })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a', { allowArchived: true, deleteArchivedDsh: true })
    expect(calls.find(call => call.endpoint === 'agent/session-delete')?.payload).toEqual({
      agentId: 'codebuddy',
      sessionId: 'a',
      allowArchived: true,
      deleteArchivedDsh: true,
    })
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.notice).toContain('已删除 2 个已归档 DSH 对话')
    expect(entry?.items).toEqual([])
  })

  it('shows leftover archived-DSH cleanup problems after the row is removed', async () => {
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return ok(listOf([row('a')]))
      if (endpoint === 'agent/session-delete') return ok({
        deleted: true, cleanedOrphan: false, unlinkedArchived: true,
        deletedArchivedDsh: ['dsh-1'], archivedDshCleanupError: 'dsh-1: archive set: gone',
      })
      return ok({})
    })
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgentSession('codebuddy', 'a', { allowArchived: true, deleteArchivedDsh: true })
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.items).toEqual([])
    expect(entry?.deleteError).toContain('archive set: gone')
  })

  it('keeps canDeleteArchivedDsh when a list answer merges caps', async () => {
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-caps') return ok(capsOf({ canDeleteArchivedDsh: true }))
      if (endpoint === 'agent/session-list') return ok(listOf([row('a')]))
      return ok({})
    })
    await store.loadAgentSessionCaps('codebuddy')
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.caps?.canDeleteArchivedDsh).toBe(true)
  })
})

describe('NativeSessionsService reset on agent deletion', () => {
  it('drops the tab state and discards an in-flight list answer after the agent is deleted', async () => {
    const listGate = deferred<RpcResult>()
    const { store, calls } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-list') return listGate.promise
      if (endpoint === 'agents/list') return ok({ agents: [] })
      if (endpoint === 'sessions/list') return ok({ sessions: [] })
      if (endpoint === 'agents/detect') return ok({ agents: [] })
      if (endpoint === 'preset/status') return ok({ preset: null })
      if (endpoint === 'save/status') return ok({ status: { gateAvailable: true, canSave: true, activeTurns: 0, activeSessions: [], pending: [], timeoutMs: 600_000 } })
      if (endpoint === 'plugin/version') return ok({ version: '1.0.0' })
      if (endpoint === 'pending/list') return ok({ permissions: [], elicitations: [] })
      if (endpoint === 'agent/delete') return ok({ done: true })
      return ok({})
    })
    const inFlight = store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    await store.deleteAgent('codebuddy')
    expect(calls.some(call => call.endpoint === 'agent/delete')).toBe(true)
    expect(store.getSnapshot().agentSessions.codebuddy).toBeUndefined()
    listGate.resolve(ok(listOf([row('late')])))
    await inFlight
    expect(store.getSnapshot().agentSessions.codebuddy).toBeUndefined()
  })
})

describe('NativeSessionsService local fallback source fields', () => {
  it('carries listSource and deleteSource from a list answer into merged caps', async () => {
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-caps') return ok(capsOf({ known: false, canList: true, canDelete: true, listSource: 'disk', deleteSource: 'disk' }))
      if (endpoint === 'agent/session-list') {
        return ok({ ...listOf([row('s-1')]), listSource: 'disk', deleteSource: 'disk' })
      }
      return ok({})
    })
    await store.loadAgentSessionCaps('codebuddy')
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    const entry = store.getSnapshot().agentSessions.codebuddy
    expect(entry?.caps).toMatchObject({ listSource: 'disk', deleteSource: 'disk', canList: true, canDelete: true })
  })
})

describe('NativeSessionsService source contract normalization', () => {
  it('defaults missing source fields to acp instead of retaining a stale disk source, and keeps known on disk list', async () => {
    let omitSources = false
    const { store } = makeStore((endpoint) => {
      if (endpoint === 'agent/session-caps') return ok(capsOf({ known: false, canList: true, canDelete: true, listSource: 'disk', deleteSource: 'disk' }))
      if (endpoint === 'agent/session-list') {
        return ok({
          ...listOf([row('s-1')]),
          ...(omitSources ? {} : { listSource: 'disk', deleteSource: 'disk' }),
        })
      }
      return ok({})
    })
    await store.loadAgentSessionCaps('codebuddy')
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.caps).toMatchObject({ known: false, listSource: 'disk', deleteSource: 'disk' })
    omitSources = true
    await store.listAgentSessions('codebuddy', { cwd: '/work', reset: true })
    expect(store.getSnapshot().agentSessions.codebuddy?.caps).toMatchObject({ known: true, listSource: 'acp', deleteSource: 'acp' })
  })
})
