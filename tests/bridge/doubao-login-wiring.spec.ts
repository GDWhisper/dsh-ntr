/**
 * Wiring tests for Doubao's in-panel QR sign-in: the AuthService bookkeeping
 * the host runs when the CLI reports success (`noteLoginCompleted`) and the
 * BridgeManager side of the `doubao/login-*` surface (getter, dispatch, and
 * shutdown disposal). No real `doubao` binary is ever spawned: the agent's
 * command is a program that does not exist, so `start` fails cleanly before
 * spawning.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AuthService, type AuthServiceHost } from '../../src/bridge/auth-service.ts'
import { BridgeManager } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Seam {
  service: AuthService
  def: { id: string; command: string; args?: string[]; env?: Record<string, string>; lastAuthAt?: number; lastAuthMethodId?: string }
  persists: number
  published: string[]
}

function makeSeam(options: { failPersist?: boolean } = {}): Seam {
  const def: Seam['def'] = { id: 'doubao', command: 'doubao', args: ['acp', 'serve'], env: {} }
  const seam: Seam = { service: undefined as unknown as AuthService, def, persists: 0, published: [] }
  const host: AuthServiceHost = {
    defOf: id => (id === 'doubao' ? def : undefined),
    bridgesOf: () => [],
    bridgeForProbe: () => { throw new Error('noteLoginCompleted must not probe a bridge') },
    releaseProbe: () => { /* never used here */ },
    persistAgents: strict => {
      seam.persists += 1
      if (options.failPersist === true && strict === true) throw new Error('disk full')
    },
    publishCatalog: agentId => { seam.published.push(agentId) },
    runInWindow: async () => { throw new Error('not used') },
    probeLoginState: async () => undefined,
  }
  seam.service = new AuthService(host)
  return seam
}

describe('AuthService.noteLoginCompleted (Doubao QR login bookkeeping)', () => {
  it('records lastAuthAt + the doubao-qr method id, persists and flips the state', () => {
    const seam = makeSeam()
    seam.service.noteLoginCompleted('doubao', 'doubao-qr')
    expect(seam.def.lastAuthAt).toBeTypeOf('number')
    expect(seam.def.lastAuthMethodId).toBe('doubao-qr')
    expect(seam.service.authStateOf('doubao')).toBe('authenticated')
    expect(seam.persists).toBe(1)
    expect(seam.published).toContain('doubao')
  })

  it('a persistence failure keeps the login recorded-in-memory but rolls the fields back', () => {
    const seam = makeSeam({ failPersist: true })
    seam.service.noteLoginCompleted('doubao', 'doubao-qr')
    // recordLogin rolls the durable fields back on a failed write...
    expect(seam.def.lastAuthAt).toBeUndefined()
    expect(seam.def.lastAuthMethodId).toBeUndefined()
    // ...but the observed state still reflects the login that really happened.
    expect(seam.service.authStateOf('doubao')).toBe('authenticated')
  })

  it('an already-authenticated state repeats silently (no extra state publish)', () => {
    const seam = makeSeam()
    seam.service.noteLoginCompleted('doubao', 'doubao-qr')
    const publishedBefore = seam.published.length
    seam.service.noteLoginCompleted('doubao', 'doubao-qr')
    // Only recordLogin's own publish happens; the unchanged authState is silent.
    expect(seam.published.length).toBe(publishedBefore + 1)
  })

  it('an unknown agent is a no-op (nothing recorded, nothing thrown)', () => {
    const seam = makeSeam()
    seam.service.noteLoginCompleted('ghost', 'doubao-qr')
    expect(seam.def.lastAuthAt).toBeUndefined()
    expect(seam.persists).toBe(0)
  })
})

describe('BridgeManager doubao/login-* wiring', () => {
  function boot(): { manager: BridgeManager; events: AcpEvent[]; root: string } {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-doubao-login-'))
    roots.push(root)
    const hub = new EventHub()
    const events: AcpEvent[] = []
    hub.subscribe(event => { events.push(event) })
    const def: AcpAgentDef = {
      id: 'doubao', title: 'Doubao CLI', command: 'definitely-not-a-real-doubao-binary',
      args: ['acp', 'serve'], cwd: root, allowedCwdRoots: [root],
    }
    const manager = new BridgeManager([def], hub, 500, join(root, 'agents.json'), join(root, 'catalog.json'))
    return { manager, events, root }
  }

  it('status and cancel start idle; an uninstalled doubao fails cleanly without spawning', async () => {
    const { manager } = boot()
    try {
      expect(manager.doubaoLoginAuth).toBeDefined()
      await expect(dispatchRpc(manager, 'doubao/login-status', {}))
        .resolves.toMatchObject({ ok: true, value: { state: 'idle' } })
      await expect(dispatchRpc(manager, 'doubao/login-cancel', {}))
        .resolves.toMatchObject({ ok: true, value: { state: 'idle' } })
      const started = await dispatchRpc(manager, 'doubao/login-start', { agentId: 'doubao' })
      expect(started).toMatchObject({ ok: true, value: { state: 'failed' } })
      if (started.ok) expect((started.value as { error?: string }).error).toContain('definitely-not-a-real-doubao-binary')
      await expect(dispatchRpc(manager, 'doubao/login-start', { agentId: 'ghost' }))
        .resolves.toMatchObject({ ok: true, value: { state: 'failed' } })
    } finally {
      await manager.shutdownAll()
    }
  })
})
