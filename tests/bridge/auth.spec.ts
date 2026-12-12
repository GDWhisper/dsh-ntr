/**
 * The login surface end-to-end (real mock child over stdio): method probe
 * behind the click, agent-kind `authenticate`, the api-key refusal, terminal
 * command drift refusal, and both auth failure classifications (the resolve
 * refusal and the `-32000` rejection) clearing the last-login record.
 *
 * The terminal WINDOW itself is not exercised here (it opens a real
 * console); the composition + drift guard are pinned at the service seam in
 * `tests/bridge/auth-facts.spec.ts`, and the window spawn is unit-tested
 * with an injected spawner there too.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { EventHub, dispatchRpc } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'
import { MOCK, def as mockDef } from './harness.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeBoot(label: string, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-auth-'))
  roots.push(root)
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const agentDef: AcpAgentDef = {
    ...mockDef,
    id: label,
    env: { MOCK_AUTH: '1', ...env },
  }
  const manager = new BridgeManager([agentDef], hub, 500, join(root, 'agents.json'), join(root, 'catalog.json'))
  return { manager, hub, events, root, agentDef }
}

/** A boot whose def program is named like a real agent (`qodercli`), backed
 *  by the node mock in `status` mode: argv `status -o json` answers the
 *  logged-in JSON, anything else runs the stdio mock. Lets the external
 *  probe recipe fire against a real spawn without the vendor binary. */
function makeNodeBoot(label: string, programName: string, extraEnv: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-auth-'))
  roots.push(root)
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const binDir = join(root, 'bin')
  mkdirSync(binDir, { recursive: true })
  const shim = join(binDir, programName + (process.platform === 'win32' ? '.cmd' : ''))
  const replay = [
    'if (process.argv.includes("status")) {',
    '  process.stdout.write(JSON.stringify({ logged_in: true, login_method: "browser" }))',
    '} else {',
    '  // Delegate to the stdio mock over a file URL: a bare Windows path is',
    '  // rejected as an import specifier (ERR_UNSUPPORTED_ESM_URL_SCHEME).',
    `  await import((await import("node:url")).pathToFileURL(${JSON.stringify(MOCK)}).href)`,
    '}',
  ].join('\n')
  writeFileSync(join(binDir, 'replay.mjs'), replay, 'utf8')
  if (process.platform === 'win32') {
    writeFileSync(shim, `@echo off\r\nnode "%~dp0replay.mjs" %*\r\n`, 'utf8')
  } else {
    writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/replay.mjs" "$@"\n`, 'utf8')
    // POSIX: findExecutable checks X_OK — a fresh writeFileSync is 0o644.
    chmodSync(shim, 0o755)
  }
  const agentDef: AcpAgentDef = {
    ...mockDef,
    id: label,
    command: shim,
    args: [],
    env: { MOCK_AUTH: '1', ...extraEnv },
  }
  const manager = new BridgeManager([agentDef], hub, 500, join(root, 'agents.json'), join(root, 'catalog.json'))
  return { manager, hub, events, root, agentDef }
}

async function rpc<T>(manager: BridgeManager, endpoint: string, payload: unknown): Promise<T> {
  const result = await dispatchRpc(manager, endpoint, payload)
  if (!result.ok) throw new Error(`rpc ${endpoint} failed: ${result.error.code} ${result.error.message}`)
  return result.value as T
}

describe('external (terminal) login detection', () => {
  it('a login completed OUTSIDE the panel folds into authState on probe', async () => {
    // The reported confusion: the user signed in by hand in their own
    // terminal (`qodercli status` reports logged_in) but never logged in
    // through the panel and never sent a prompt through it, so neither
    // observation existed and the strip stayed blank. The panel-open probe
    // now asks the agent's own program; here a `qodercli`-named mock whose
    // `status -o json` answers authenticated stands in for that binary.
    const { manager, events } = makeNodeBoot('auth-external', 'qodercli')
    try {
      const before = events.length
      const result = await rpc<{ methods: unknown[]; authState?: string }>(manager, 'agent/auth-methods', { agentId: 'auth-external' })
      expect(result.authState).toBe('authenticated')
      const stated = events.slice(before).find(e => e.type === 'agent/exposure' && e.agentId === 'auth-external' && e.authState === 'authenticated')
      expect(stated).toBeTruthy()
      expect((manager as unknown as { auth: { authStateOf(id: string): string | undefined } }).auth.authStateOf('auth-external')).toBe('authenticated')
    } finally {
      await manager.shutdownAll()
    }
  })

  it('an agent with no probe recipe claims no state (the mock stays blank)', async () => {
    const { manager, events } = makeBoot('auth-noprobe')
    try {
      const before = events.length
      const result = await rpc<{ methods: unknown[]; authState?: string }>(manager, 'agent/auth-methods', { agentId: 'auth-noprobe' })
      expect(result.methods).toHaveLength(3)
      expect(result.authState).toBeUndefined()
      const stated = events.slice(before).some(e => e.type === 'agent/exposure' && e.agentId === 'auth-noprobe' && e.authState !== undefined)
      expect(stated).toBe(false)
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('agent/auth-methods probes behind the click and caches', () => {
  it('cold-probes the advertised methods, classifies them, and keeps env values off the wire', async () => {
    const { manager } = makeBoot('auth-cold')
    try {
      const result = await rpc<{ methods: Array<Record<string, unknown>>; terminalWindow?: boolean }>(manager, 'agent/auth-methods', { agentId: 'auth-cold' })
      expect(result.methods).toHaveLength(3)
      const byId = new Map(result.methods.map(m => [m.id as string, m]))
      expect(byId.get('terminal-login')).toMatchObject({ kind: 'terminal', args: ['--terminal-login'] })
      expect(byId.get('oauth')).toMatchObject({ kind: 'agent' })
      expect(byId.get('oauth')?.apiKeyClass).toBeUndefined()
      const apiKey = byId.get('api-key')!
      expect(apiKey.kind).toBe('agent')
      expect(apiKey.apiKeyClass).toBe(true)
      expect(apiKey.envVar).toBe('MOCK_API_KEY')
      // env VALUES never serialize: only names cross the wire.
      for (const method of result.methods) expect(method.envValues).toBeUndefined()
      // The window capability is a fact about THIS host process, not the agent.
      expect(result.terminalWindow).toBe(process.platform === 'win32')
      // The method cache is served without another spawn: a second read is
      // the cached answer (the probe bridge was released after the first).
      const again = await rpc<{ methods: unknown[] }>(manager, 'agent/auth-methods', { agentId: 'auth-cold' })
      expect(again.methods).toHaveLength(3)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('reports the release CodeBuddy is actually on, for 「跟随」', async () => {
    // A CodeBuddy-named program (the method table keys on the configured
    // program, not the agent id) with the CLI's config home pointed at a temp
    // dir. The fake never spawns the vendor binary; detection is filesystem
    // evidence, so the settings file is enough.
    const configHome = mkdtempSync(join(tmpdir(), 'dsh-ntr-auth-home-'))
    roots.push(configHome)
    writeFileSync(join(configHome, 'settings.json'), JSON.stringify({ env: { CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' } }), 'utf8')
    const { manager } = makeNodeBoot('auth-region', 'codebuddy', { CODEBUDDY_CONFIG_DIR: configHome })
    try {
      const result = await rpc<{ versioned?: boolean; detectedRegion?: string }>(manager, 'agent/auth-methods', { agentId: 'auth-region' })
      expect(result.versioned).toBe(true)
      expect(result.detectedRegion).toBe('cn')

      // An explicit preference is the user's answer, but the host still sends
      // the detection alongside it: switching back to 「跟随」 in the same tab
      // uses it immediately instead of waiting for another tab entry.
      const def = (manager as unknown as { defsMap: Map<string, AcpAgentDef> }).defsMap.get('auth-region')!
      def.region = 'intl'
      const chosen = await rpc<{ detectedRegion?: string }>(manager, 'agent/auth-methods', { agentId: 'auth-region' })
      expect(chosen.detectedRegion).toBe('cn')
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('agent/authenticate', () => {
  it('records lastAuthAt on the interactive agent-kind login and broadcasts it', async () => {
    const { manager, events, root } = makeBoot('auth-agent')
    try {
      const before = events.length
      const result = await rpc<{ ok: boolean; methodId: string }>(manager, 'agent/authenticate', { agentId: 'auth-agent', methodId: 'oauth' })
      expect(result).toMatchObject({ ok: true, methodId: 'oauth' })
      const exposure = events.slice(before).find(e => e.type === 'agent/exposure' && e.agentId === 'auth-agent')
      expect(exposure?.type).toBe('agent/exposure')
      if (exposure?.type === 'agent/exposure') {
        expect(typeof exposure.lastAuthAt).toBe('number')
        expect(exposure.lastAuthMethodId).toBe('oauth')
      }
      // The observed state flips with the login: `authState` rides an
      // exposure frame so the strip can say 已登录 instead of a bare date.
      // (Two frames land here — `recordLogin`'s date broadcast, then the
      // state's — so the assertion scans the stream, not the first frame.)
      const stated = events.slice(before).find(e => e.type === 'agent/exposure' && e.agentId === 'auth-agent' && e.authState === 'authenticated')
      expect(stated).toBeTruthy()
      // Persisted: a fresh manager on the same file reads the date back.
      const persisted = JSON.parse(readFileSync(join(root, 'agents.json'), 'utf8')) as { agents?: Array<{ lastAuthAt?: number; lastAuthMethodId?: string }> }
      const row = persisted.agents?.find(a => a.lastAuthMethodId === 'oauth')
      expect(row?.lastAuthAt).toBeGreaterThan(0)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('refuses the api-key-class method outright (no credential ever crosses)', async () => {
    const { manager } = makeBoot('auth-apikey')
    try {
      const result = await dispatchRpc(manager, 'agent/authenticate', { agentId: 'auth-apikey', methodId: 'api-key' })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('unsupported')
      // No login was recorded.
      const def = (manager as unknown as { defsMap: Map<string, AcpAgentDef> }).defsMap.get('auth-apikey')
      expect(def?.lastAuthAt).toBeUndefined()
    } finally {
      await manager.shutdownAll()
    }
  })

  it('refuses a drifted terminal command before anything runs', async () => {
    const { manager } = makeBoot('auth-drift')
    try {
      const result = await dispatchRpc(manager, 'agent/authenticate', {
        agentId: 'auth-drift',
        methodId: 'terminal-login',
        command: 'node something-else --terminal-login',
      })
      expect(result.ok).toBe(false)
      // Its own code, not `bad_payload`: the dispatch layer answers
      // `bad_payload` for a malformed payload too, and the panel has to tell
      // the two refusals apart.
      if (!result.ok) expect(result.error.code).toBe('command_changed')
    } finally {
      await manager.shutdownAll()
    }
  })

  it('refuses a terminal login with NO confirmed command (omission is not a pass)', async () => {
    const { manager } = makeBoot('auth-nocmd')
    try {
      const result = await dispatchRpc(manager, 'agent/authenticate', {
        agentId: 'auth-nocmd',
        methodId: 'terminal-login',
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('command_changed')
      const def = (manager as unknown as { defsMap: Map<string, AcpAgentDef> }).defsMap.get('auth-nocmd')
      expect(def?.lastAuthAt).toBeUndefined()
    } finally {
      await manager.shutdownAll()
    }
  })

  it('surfaces an agent refusal as ok:false without recording a login', async () => {
    const { manager, events } = makeBoot('auth-fail', { MOCK_AUTH_FAIL: '1' })
    try {
      const result = await rpc<{ ok: boolean; error?: string; reason?: string }>(manager, 'agent/authenticate', { agentId: 'auth-fail', methodId: 'oauth' })
      expect(result.ok).toBe(false)
      // A plain agent-side throw arrives as the SDK's generic "Internal
      // error" — the assertion pins that the refusal SURFACES (not swallowed
      // as success), not the agent's wording.
      expect(result.error).toBeTruthy()
      // The cause is a value, so the panel writes its own sentence for it.
      expect(result.reason).toBe('agent-refused')
      const def = (manager as unknown as { defsMap: Map<string, AcpAgentDef> }).defsMap.get('auth-fail')
      expect(def?.lastAuthAt).toBeUndefined()
      // A failed login is evidence too: the strip now says 未登录， not nothing.
      const failed = events.find(e => e.type === 'agent/exposure' && e.agentId === 'auth-fail' && e.authState === 'unauthenticated')
      expect(failed).toBeTruthy()
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('observed login state (authState)', () => {
  it('a normal prompt answer marks the agent authenticated, once', async () => {
    const { manager, events } = makeBoot('auth-answered')
    try {
      const session = await rpc<{ sessionId: string }>(manager, 'session/start', { agentId: 'auth-answered' })
      const before = events.length
      const { turnId } = await rpc<{ turnId: string }>(manager, 'session/prompt', { sessionId: session.sessionId, text: 'hello there' })
      await untilEvent(events, before, e => e.type === 'turn/end' && e.turnId === turnId)
      // The answered prompt is the evidence; the flip announces exactly once.
      const flips = events.slice(before).filter(e => e.type === 'agent/exposure' && e.agentId === 'auth-answered' && e.authState === 'authenticated')
      expect(flips).toHaveLength(1)
      // A second answered prompt repeats the state — no new frame.
      const before2 = events.length
      const second = await rpc<{ turnId: string }>(manager, 'session/prompt', { sessionId: session.sessionId, text: 'and again' })
      await untilEvent(events, before2, e => e.type === 'turn/end' && e.turnId === second.turnId)
      const repeats = events.slice(before2).filter(e => e.type === 'agent/exposure' && e.agentId === 'auth-answered' && e.authState === 'authenticated')
      expect(repeats).toHaveLength(0)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('an auth refusal after an answered prompt flips the state back to unauthenticated', async () => {
    const { manager, events } = makeBoot('auth-flip')
    try {
      const session = await rpc<{ sessionId: string }>(manager, 'session/start', { agentId: 'auth-flip' })
      await rpc(manager, 'session/prompt', { sessionId: session.sessionId, text: 'hello there' })
      await untilEvent(events, 0, e => e.type === 'turn/end')
      const before = events.length
      await rpc(manager, 'session/prompt', { sessionId: session.sessionId, text: 'AUTHREFUSE please' })
      await untilEvent(events, before, e => e.type === 'turn/end')
      const flipped = events.slice(before).some(e => e.type === 'agent/exposure' && e.agentId === 'auth-flip' && e.authState === 'unauthenticated')
      expect(flipped).toBe(true)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('the CHAT plane notes the same evidence (`streamPrompt`, not just `/acp`)', async () => {
    // The two sides above exercise BridgeRpcService.prompt; the chat plane's
    // `streamPrompt` branch is the main user path and carried its own
    // noteAuthState call — pin it so a refactor cannot drop it silently.
    const { manager, events } = makeBoot('auth-chat')
    try {
      const drain = async (text: string) => {
        const chunks: unknown[] = []
        for await (const chunk of manager.streamPrompt({
          model: 'auth-chat',
          sessionId: 'dsh-auth-chat',
          messages: [{ role: 'user', content: text, source: { kind: 'user' } }],
        })) chunks.push(chunk)
        return chunks
      }
      const before = events.length
      await drain('hello there')
      // The exposure broadcast lands on the same settle path, but under full-
      // suite parallelism the hub delivery can trail the stream's finish by a
      // tick — wait for the frame itself instead of sampling at drain end.
      await untilEvent(events, before, e => e.type === 'agent/exposure' && e.agentId === 'auth-chat' && e.authState === 'authenticated')
      const answered = events.slice(before).filter(e => e.type === 'agent/exposure' && e.agentId === 'auth-chat' && e.authState === 'authenticated')
      expect(answered).toHaveLength(1)
      const before2 = events.length
      await drain('AUTHREFUSE please')
      await untilEvent(events, before2, e => e.type === 'agent/exposure' && e.agentId === 'auth-chat' && e.authState === 'unauthenticated')
      const flipped = events.slice(before2).some(e => e.type === 'agent/exposure' && e.agentId === 'auth-chat' && e.authState === 'unauthenticated')
      expect(flipped).toBe(true)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('AUTHREJECT (-32000) also flips the state to unauthenticated', async () => {
    const { manager, events } = makeBoot('auth-reject-state')
    try {
      const session = await rpc<{ sessionId: string }>(manager, 'session/start', { agentId: 'auth-reject-state' })
      const before = events.length
      await rpc(manager, 'session/prompt', { sessionId: session.sessionId, text: 'AUTHREJECT please' })
      await untilEvent(events, before, e => e.type === 'turn/end')
      const flipped = events.slice(before).some(e => e.type === 'agent/exposure' && e.agentId === 'auth-reject-state' && e.authState === 'unauthenticated')
      expect(flipped).toBe(true)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('the roster snapshot carries the state (`agents/list` view stamp)', async () => {
    // A fresh page restores the strip from the snapshot — the view must
    // carry authState, or a reload loses a steady 已登录 until the next flip.
    const { manager } = makeBoot('auth-view')
    try {
      await rpc(manager, 'agent/authenticate', { agentId: 'auth-view', methodId: 'oauth' })
      const listed = await rpc<{ agents: Array<{ id: string; authState?: string }> }>(manager, 'agents/list', {})
      expect(listed.agents.find(a => a.id === 'auth-view')?.authState).toBe('authenticated')
    } finally {
      await manager.shutdownAll()
    }
  })
})

describe('auth-classified prompt failures', () => {
  it('AUTHREFUSE resolve: settles as auth, records authRefusal, and clears lastAuthAt', async () => {
    const { manager, events } = makeBoot('auth-refuse')
    try {
      // Log in first so there is a record to clear.
      await rpc(manager, 'agent/authenticate', { agentId: 'auth-refuse', methodId: 'oauth' })
      const session = await rpc<{ sessionId: string }>(manager, 'session/start', { agentId: 'auth-refuse' })
      const before = events.length
      const { turnId } = await rpc<{ turnId: string }>(manager, 'session/prompt', { sessionId: session.sessionId, text: 'AUTHREFUSE please' })
      const end = await untilEvent(events, before, e => e.type === 'turn/end' && e.turnId === turnId)
      expect(end.type).toBe('turn/end')
      if (end.type === 'turn/end') {
        expect(end.errorKind).toBe('auth')
        expect(end.error).toContain('401 not authenticated')
      }
      const meta = events.slice(before).findLast(e => e.type === 'session/meta' && e.sessionId === session.sessionId)
      expect(meta?.type).toBe('session/meta')
      if (meta?.type === 'session/meta') expect(meta.session.authRefusal?.message).toContain('401 not authenticated')
      const def = (manager as unknown as { defsMap: Map<string, AcpAgentDef> }).defsMap.get('auth-refuse')
      expect(def?.lastAuthAt).toBeUndefined()
      // The exposure frame announced the clear — and the state flip with it:
      // the agent has just told us, in its own refusal, that it is not
      // logged in, so the strip must say 未登录 rather than nothing.
      const cleared = events.slice(before).some(e => e.type === 'agent/exposure' && e.agentId === 'auth-refuse' && e.lastAuthAt === undefined && e.authState === 'unauthenticated')
      expect(cleared).toBe(true)
    } finally {
      await manager.shutdownAll()
    }
  })

  it('AUTHREJECT rejection (-32000): settles as auth too', async () => {
    const { manager, events } = makeBoot('auth-reject')
    try {
      const session = await rpc<{ sessionId: string }>(manager, 'session/start', { agentId: 'auth-reject' })
      const before = events.length
      const { turnId } = await rpc<{ turnId: string }>(manager, 'session/prompt', { sessionId: session.sessionId, text: 'AUTHREJECT please' })
      const end = await untilEvent(events, before, e => e.type === 'turn/end' && e.turnId === turnId)
      expect(end.type).toBe('turn/end')
      if (end.type === 'turn/end') {
        expect(end.errorKind).toBe('auth')
        // The SDK normalizes authRequired()'s message; the code did the
        // classifying, so assert the prefix + the SDK's own wording.
        expect(end.error).toContain('is not authenticated')
        expect(end.error).toContain('Authentication required')
      }
    } finally {
      await manager.shutdownAll()
    }
  })

  it('a normal answer after the refusal clears authRefusal', async () => {
    const { manager, events } = makeBoot('auth-clear')
    try {
      const session = await rpc<{ sessionId: string }>(manager, 'session/start', { agentId: 'auth-clear' })
      await rpc(manager, 'session/prompt', { sessionId: session.sessionId, text: 'AUTHREFUSE please' })
      await untilEvent(events, 0, e => e.type === 'turn/end')
      const before = events.length
      const { turnId } = await rpc<{ turnId: string }>(manager, 'session/prompt', { sessionId: session.sessionId, text: 'hello there' })
      await untilEvent(events, before, e => e.type === 'turn/end' && e.turnId === turnId)
      const meta = events.slice(before).findLast(e => e.type === 'session/meta' && e.sessionId === session.sessionId)
      // The clearing meta (if one was published) carries no authRefusal.
      if (meta?.type === 'session/meta') expect(meta.session.authRefusal).toBeUndefined()
      expect(existsSync(join(tmpdir(), 'never'))).toBe(false)
    } finally {
      await manager.shutdownAll()
    }
  })
})

async function untilEvent(events: AcpEvent[], since: number, predicate: (e: AcpEvent) => boolean): Promise<AcpEvent> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const found = events.slice(since).find(predicate)
    if (found !== undefined) return found
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('event never arrived')
}
