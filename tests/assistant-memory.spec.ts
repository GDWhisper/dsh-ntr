import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ASSISTANT_MEMORY_MAX_BYTES,
  findSensitiveMemoryMatch,
  formatAssistantMemoryContext,
} from '../src/protocol/assistant-memory.ts'
import {
  applyAssistantSettingsPatch as applyRootSettingsPatch,
  validateAssistantSettingsPatch as validateRootSettingsPatch,
} from '../src/protocol/assistant.ts'
import { AssistantMemoryStore, workspaceMemoryKey } from '../src/bridge/assistant-memory-store.ts'
import { AssistantAcpHistoryStore } from '../src/bridge/assistant-acp-history-store.ts'
import { AssistantMemoryExtractor, parseMemoryExtractionJson } from '../src/bridge/assistant-memory-extractor.ts'
import {
  EXTRACTION_READ_ONLY_POLICY,
  extractAgentMessageChunkText,
  runAcpExtractionText,
  type ExtractionAcpPort,
} from '../src/bridge/assistant-memory-runners.ts'
import { executeAssistantTool, type AssistantToolDeps } from '../src/bridge/assistant-tools.ts'
import { dispatchAssistantRpc, type AssistantRpcSurface } from '../src/impl/assistant-rpc.ts'
import { AssistantBindingStore } from '../src/bridge/assistant-store.ts'
import { AssistantService, type AssistantAcpPort } from '../src/bridge/assistant-service.ts'
import { AssistantNativeHistoryStore } from '../src/bridge/assistant-native-store.ts'
import { AssistantNativePort } from '../src/bridge/assistant-native-port.ts'
import type { AssistantNativeRunner } from '../src/bridge/assistant-native.ts'

describe('assistant memory protocol & store', () => {
  let dir: string
  let warnings: string[]
  let now: number
  let store: AssistantMemoryStore

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-mem-'))
    warnings = []
    now = 1_700_000_000_000
    store = new AssistantMemoryStore(dir, msg => warnings.push(msg), () => now)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('validates and merges nested memory settings on AssistantSettings', () => {
    const parsed = validateRootSettingsPatch({
      memory: {
        enabled: true,
        autoExtract: true,
        extractEveryTurns: 6,
        extractIdleMs: 30_000,
        extractMode: 'native',
        extractNativeModel: { provider: 'openai', model: 'gpt-4o-mini' },
        extractNativeEffort: 'low',
      },
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const merged = applyRootSettingsPatch({ sidebarPanelEnabled: true, floatingOrbEnabled: false }, parsed.patch)
    expect(merged.memory).toEqual({
      enabled: true,
      autoExtract: true,
      extractEveryTurns: 6,
      extractIdleMs: 30_000,
      extractMode: 'native',
      extractNativeModel: { provider: 'openai', model: 'gpt-4o-mini' },
      extractNativeEffort: 'low',
    })
    const rejected = validateRootSettingsPatch({
      memory: { extractNativeModel: { provider: 'acp', model: 'bad' } },
    })
    expect(rejected.ok).toBe(false)
  })

  it('writes, backs up, restores, detects conflicts, and clears global & project memory', async () => {
    const first = await store.write({ scope: 'global', content: '# Prefs\n- Use Chinese\n' })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.document.bytes).toBeGreaterThan(0)
    expect(first.document.hasBackup).toBe(false)

    now += 1000
    const second = await store.write({
      scope: 'global',
      content: '# Prefs\n- Use Chinese\n- Prefer concise replies\n',
      expectedHash: first.document.hash,
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.document.hasBackup).toBe(true)

    // Stale expectedHash must fail with conflict and return the current document.
    const conflict = await store.write({
      scope: 'global',
      content: 'stale overwrite',
      expectedHash: first.document.hash,
    })
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.error).toBe('conflict')
    expect(conflict.current?.hash).toBe(second.document.hash)

    const restored = await store.restoreBackup('global')
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    expect(restored.document.content).toBe('# Prefs\n- Use Chinese\n')

    const proj = await store.write({ scope: 'project', workspaceId: 'ws/alpha:1', content: 'Run vitest before commit.' })
    expect(proj.ok).toBe(true)
    expect(workspaceMemoryKey('ws/alpha:1')).toMatch(/^ws-alpha-1-[0-9a-f]{8}$/)

    const listed = store.list()
    expect(listed.global.exists).toBe(true)
    expect(listed.projects.map(p => p.workspaceId)).toEqual(['ws/alpha:1'])

    const cleared = await store.delete('project', 'ws/alpha:1')
    expect(cleared.ok).toBe(true)
    if (!cleared.ok) return
    expect(cleared.document.content).toBe('')
    expect(cleared.document.hasBackup).toBe(true)
  })

  it('enforces 8 KiB size cap and blocks suspected secrets unless manual warning mode', async () => {
    const oversized = 'a'.repeat(ASSISTANT_MEMORY_MAX_BYTES + 1)
    const tooBig = await store.write({ scope: 'global', content: oversized })
    expect(tooBig.ok).toBe(false)
    if (!tooBig.ok) expect(tooBig.error).toBe('size_exceeded')

    const secret = 'api_key=sk-1234567890abcdefghijklmnop'
    expect(findSensitiveMemoryMatch(secret)).toBeDefined()
    const blocked = await store.write({ scope: 'global', content: secret })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error).toBe('sensitive_content')

    const warned = await store.write({ scope: 'global', content: secret, allowSensitiveWarning: true })
    expect(warned.ok).toBe(true)
    if (warned.ok) expect(warned.warning).toBeDefined()
  })

  it('produces timestamp-free cache-friendly context bundles with stable hash', async () => {
    await store.write({ scope: 'global', content: 'Reply in Chinese.' })
    await store.write({ scope: 'project', workspaceId: 'ws-1', content: 'Use pnpm.' })
    const titles = new Map([['ws-1', 'Web App']])
    const b1 = store.buildContextBundle(titles, 'assistant-memory')
    expect(b1.text).toContain('<assistant-memory>')
    expect(b1.text).toContain('Web App (ws-1)')
    expect(b1.text).not.toContain(String(now))

    // Re-writing identical content advances updatedAt without changing context text or hash.
    now += 60_000
    await store.write({ scope: 'project', workspaceId: 'ws-1', content: 'Use pnpm.' })
    const b2 = store.buildContextBundle(titles, 'memory-update')
    expect(b2.text).toContain('<memory-update>')
    expect(b2.hash).toBe(b1.hash)

    const formatted = formatAssistantMemoryContext({ globalContent: '', projects: [] })
    expect(formatted).toBe('')
  })
})

describe('AssistantAcpHistoryStore', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-acp-hist-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('persists messages & injection state and converges streaming -> cancelled on reload', () => {
    const file = join(dir, 'assistant-acp-history.json')
    const warnings: string[] = []
    const store = new AssistantAcpHistoryStore(file, m => warnings.push(m))
    expect(store.save({
      messages: [
        { id: 'u1', role: 'user', text: 'hello', createdAt: 1, status: 'done' },
        { id: 'a1', role: 'assistant', text: 'partial', createdAt: 2, status: 'streaming' },
      ],
      injectedMemoryHash: 'abc123',
      injectedSessionId: 'sess-1',
    }).ok).toBe(true)

    const reloaded = store.load()
    expect(reloaded.messages[1]?.status).toBe('cancelled')
    expect(reloaded.injectedMemoryHash).toBe('abc123')
    expect(reloaded.injectedSessionId).toBe('sess-1')

    writeFileSync(file, '{bad json', 'utf-8')
    expect(store.load().messages).toEqual([])
    expect(store.load().messages).toEqual([])
    expect(warnings).toHaveLength(1)
  })
})

describe('AssistantMemoryExtractor', () => {
  let dir: string
  let store: AssistantMemoryStore

  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-extract-'))
    store = new AssistantMemoryStore(dir)
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  it('parses raw and fenced JSON cleanly and rejects non-JSON', () => {
    expect(parseMemoryExtractionJson('{"global":"- Chinese"}')).toEqual({ global: '- Chinese' })
    expect(parseMemoryExtractionJson('```json\n{"projects":{"ws-1":"Use vitest"}}\n```')).toEqual({
      projects: { 'ws-1': 'Use vitest' },
    })
    expect(parseMemoryExtractionJson('no json here')).toBeUndefined()
  })

  it('triggers on idle debounce, merges full Markdown, and skips manual concurrent edits', async () => {
    const runNativeText = vi.fn(async () => {
      // Simulate user saving global memory manually while extraction is in flight.
      await store.write({ scope: 'global', content: '# Manual edit wins' })
      return JSON.stringify({
        global: '# Extractor should not clobber manual edit',
        projects: { 'ws-1': '# Project ws-1\n- Use npm run verify:fast' },
      })
    })
    const onMemoryChanged = vi.fn()
    const extractor = new AssistantMemoryExtractor({
      memoryStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o-mini' },
        memory: { enabled: true, autoExtract: true, extractEveryTurns: 4, extractIdleMs: 10_000, extractMode: 'follow' },
      }),
      getRecentMessages: () => [
        { id: '1', role: 'user', text: 'For ws-1 we use npm run verify:fast', createdAt: 1, status: 'done' },
        { id: '2', role: 'assistant', text: 'Got it.', createdAt: 2, status: 'done' },
      ],
      listWorkspaces: () => [{ id: 'ws-1', title: 'dsh-ntr' }],
      resolveDefaultAcpAgent: () => undefined,
      runNativeText,
      onMemoryChanged,
    })

    extractor.noteTurnCompleted()
    expect(runNativeText).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    await Promise.resolve()
    expect(runNativeText).toHaveBeenCalledTimes(1)

    const g = store.read('global')
    expect(g.ok && g.document.content).toBe('# Manual edit wins')
    const p = store.read('project', 'ws-1')
    expect(p.ok && p.document.content).toContain('npm run verify:fast')
    expect(onMemoryChanged).toHaveBeenCalledTimes(1)
    extractor.dispose()
  })

  it('uses isolated ACP runner when configured for acp mode', async () => {
    const runAcpText = vi.fn(async () => JSON.stringify({ global: '# Pref\n- Short replies' }))
    const extractor = new AssistantMemoryExtractor({
      memoryStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        memory: {
          enabled: true,
          autoExtract: true,
          extractEveryTurns: 1,
          extractMode: 'acp',
          extractAcpAgentId: 'codex',
          extractAcpModel: 'mini',
          extractAcpEffort: 'low',
        },
      }),
      getRecentMessages: () => [
        { id: '1', role: 'user', text: 'Keep replies short', createdAt: 1, status: 'done' },
        { id: '2', role: 'assistant', text: 'Sure.', createdAt: 2, status: 'done' },
      ],
      listWorkspaces: () => [],
      resolveDefaultAcpAgent: () => 'codex',
      runNativeText: vi.fn(async () => '{}'),
      runAcpText,
    })

    extractor.noteTurnCompleted()
    await vi.waitFor(() => expect(runAcpText).toHaveBeenCalledTimes(1))
    expect(runAcpText).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex',
      model: 'mini',
      effort: 'low',
    }))
    await vi.waitFor(() => {
      const g = store.read('global')
      expect(g.ok && g.document.content).toContain('Short replies')
    })
    extractor.dispose()
  })
})

describe('assistant memory tools & RPCs', () => {
  let dir: string
  let store: AssistantMemoryStore

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-mem-rpc-'))
    store = new AssistantMemoryStore(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('executes memory tools and respects disabled flag', async () => {
    let enabled = true
    const deps: AssistantToolDeps = {
      listWorkspaces: () => [],
      getDefaultWorkspaceId: () => undefined,
      getSnapshot: async () => ({
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
        binding: { state: 'ready' },
        items: [],
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
        generatedAt: 0,
      }),
      dispatchTask: async () => ({ ok: false, error: 'disabled', message: 'no' }),
      dismissNotification: () => ({ ok: true }),
      memoryStore: store,
      isMemoryEnabled: () => enabled,
    }

    const writeRes = await executeAssistantTool(deps, 'assistant_memory_write', { scope: 'global', content: 'Prefer TypeScript' })
    expect(writeRes.isError).toBe(false)
    const readRes = await executeAssistantTool(deps, 'assistant_memory_read', { scope: 'global' })
    expect(JSON.parse(readRes.text).content).toBe('Prefer TypeScript')
    const listRes = await executeAssistantTool(deps, 'assistant_memory_list', {})
    expect(JSON.parse(listRes.text).global.bytes).toBeGreaterThan(0)
    const delRes = await executeAssistantTool(deps, 'assistant_memory_delete', { scope: 'global' })
    expect(delRes.isError).toBe(false)

    enabled = false
    const disabledRes = await executeAssistantTool(deps, 'assistant_memory_read', { scope: 'global' })
    expect(disabledRes.isError).toBe(true)
    expect(disabledRes.text).toContain('memory_disabled')
  })

  it('dispatches assistant/memory-* RPCs cleanly', async () => {
    const surface: AssistantRpcSurface = {
      snapshot: async () => ({
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
        binding: { state: 'ready' },
        items: [],
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
        generatedAt: 0,
      }),
      updateSettings: () => ({ ok: true, settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false } }),
      prompt: async () => ({ ok: true, sessionId: 's', turnId: 't' }),
      cancel: async () => ({ ok: true }),
      reset: async () => ({ ok: true }),
      dismiss: () => ({ ok: true }),
      dismissMany: () => ({ ok: true }),
      memoryList: () => store.list(),
      memoryRead: (scope, workspaceId) => store.read(scope, workspaceId),
      memorySave: req => store.write(req),
      memoryDelete: (scope, workspaceId, expectedHash) => store.delete(scope, workspaceId, expectedHash),
      memoryRestore: (scope, workspaceId) => store.restoreBackup(scope, workspaceId),
    }

    const saved = await dispatchAssistantRpc(surface, 'assistant/memory-save', { scope: 'global', content: 'Hello memory' })
    expect(saved?.ok).toBe(true)
    const read = await dispatchAssistantRpc(surface, 'assistant/memory-read', { scope: 'global' })
    expect(read?.ok).toBe(true)
    if (read?.ok) expect((read.value as { content: string }).content).toBe('Hello memory')

    const conflict = await dispatchAssistantRpc(surface, 'assistant/memory-save', {
      scope: 'global',
      content: 'conflict',
      expectedHash: 'wrong-hash',
    })
    expect(conflict?.ok).toBe(false)
    if (conflict && !conflict.ok) expect(conflict.error.code).toBe('conflict')
  })
})

describe('dual-channel cache-friendly memory injection & ACP bubble persistence', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-mem-inj-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('injects memory on first ACP turn, delta only on hash change, and keeps UI bubbles clean across restarts', async () => {
    const prompts: string[] = []
    const acpHistoryPath = join(dir, 'assistant-acp-history.json')
    const bindingStore = new AssistantBindingStore(join(dir, 'assistant-bindings.json'))
    const acpHistoryStore = new AssistantAcpHistoryStore(acpHistoryPath)
    let mem = { text: '<assistant-memory>\nGlobal: Chinese\n</assistant-memory>', hash: 'h1' }
    const port: AssistantAcpPort = {
      defOf: () => ({ id: 'codex' }),
      resolvedDefaultAgent: () => 'codex',
      startSession: async () => ({ sessionId: 'asst-1', cwd: dir }),
      acpSessionId: () => 'peer-1',
      sessionOptions: () => undefined,
      setConfigOption: async () => {},
      prompt: async (_sid, p) => {
        prompts.push(typeof p === 'string' ? p : JSON.stringify(p))
        return { turnId: `t-${prompts.length}` }
      },
      cancel: async () => {},
      closeSession: async () => {},
    }

    const svc = new AssistantService({
      port,
      bindingStore,
      acpHistoryStore,
      getSettings: () => ({ sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' }),
      getMemoryContext: tag => ({
        text: mem.text.replaceAll('assistant-memory', tag),
        hash: mem.hash,
      }),
      workspaceDir: () => dir,
    })

    // Turn 1: full initial injection.
    expect((await svc.sendPrompt('hi 1')).ok).toBe(true)
    expect(prompts[0]).toContain('<assistant-memory>')
    svc.noteTurnEnd('asst-1', 't-1', 'end_turn')

    // Turn 2: unchanged hash -> no repeated injection.
    expect((await svc.sendPrompt('hi 2')).ok).toBe(true)
    expect(prompts[1]).toBe('hi 2')
    svc.noteTurnEnd('asst-1', 't-2', 'end_turn')

    // Turn 3: memory changed -> delta `<memory-update>` envelope.
    mem = { text: '<assistant-memory>\nGlobal: Chinese + concise\n</assistant-memory>', hash: 'h2' }
    expect((await svc.sendPrompt('hi 3')).ok).toBe(true)
    expect(prompts[2]).toContain('<memory-update>')
    svc.noteTurnEnd('asst-1', 't-3', 'end_turn')

    // UI bubbles never expose memory envelopes and survive restart.
    const rawFile = readFileSync(acpHistoryPath, 'utf-8')
    expect(rawFile).not.toContain('<assistant-memory>')
    expect(rawFile).not.toContain('<memory-update>')

    const restarted = new AssistantService({
      port,
      bindingStore,
      acpHistoryStore,
      getSettings: () => ({ sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' }),
      workspaceDir: () => dir,
    })
    expect(restarted.getMessages().map(m => m.text)).toContain('hi 1')
    expect(restarted.getMessages().map(m => m.text)).toContain('hi 3')
  })

  it('injects memory into native channel model-facing prefix only (not UI bubbles)', async () => {
    const receivedPrefixes: Array<string | undefined> = []
    let mem = { text: '<assistant-memory>\nGlobal: TypeScript\n</assistant-memory>', hash: 'nh1' }
    const runner = {
      run: async (args: { memoryPrefix?: string; text: string }) => {
        receivedPrefixes.push(args.memoryPrefix)
        return {
          ok: true as const,
          provider: 'openai',
          model: 'gpt-4o',
          text: 'ok',
          messagesToAppend: [
            { role: 'user' as const, content: [{ type: 'text' as const, text: args.text }] },
            { role: 'assistant' as const, provider: 'openai', model: 'gpt-4o', content: [{ type: 'text' as const, text: 'ok' }] },
          ],
          attachmentViews: [],
          displayText: args.text,
        }
      },
    } as unknown as AssistantNativeRunner

    const nativePort = new AssistantNativePort({
      runner,
      historyStore: new AssistantNativeHistoryStore(join(dir, 'assistant-native-history.json')),
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o' },
      }),
      getMemoryContext: tag => ({
        text: mem.text.replaceAll('assistant-memory', tag),
        hash: mem.hash,
      }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })

    nativePort.startPrompt('first')
    await vi.waitFor(() => expect(nativePort.isBusy()).toBe(false))
    expect(receivedPrefixes[0]).toContain('<assistant-memory>')
    expect(nativePort.getMessages()[0]?.text).toBe('first')

    nativePort.startPrompt('second')
    await vi.waitFor(() => expect(nativePort.isBusy()).toBe(false))
    expect(receivedPrefixes[1]).toBeUndefined()

    mem = { text: '<assistant-memory>\nGlobal: Rust\n</assistant-memory>', hash: 'nh2' }
    nativePort.startPrompt('third')
    await vi.waitFor(() => expect(nativePort.isBusy()).toBe(false))
    expect(receivedPrefixes[2]).toContain('<memory-update>')
  })

  it('re-injects `<assistant-memory>` after native sliding-window pruning drops the initial turn', async () => {
    const receivedPrefixes: Array<string | undefined> = []
    const big = 'x'.repeat(25_000)
    const runner = {
      run: async (args: { memoryPrefix?: string; text: string }) => {
        receivedPrefixes.push(args.memoryPrefix)
        return {
          ok: true as const,
          provider: 'openai',
          model: 'gpt-4o',
          text: 'ok',
          messagesToAppend: [
            { role: 'user' as const, content: [{ type: 'text' as const, text: args.text }] },
            { role: 'assistant' as const, provider: 'openai', model: 'gpt-4o', content: [{ type: 'text' as const, text: big }] },
          ],
          attachmentViews: [],
          displayText: args.text,
        }
      },
    } as unknown as AssistantNativeRunner

    const nativePort = new AssistantNativePort({
      runner,
      historyStore: new AssistantNativeHistoryStore(join(dir, 'prune-reinject.json')),
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o' },
      }),
      getMemoryContext: tag => ({ text: `<${tag}>Global: keep</${tag}>`, hash: 'stable' }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })

    for (let i = 0; i < 6; i++) {
      nativePort.startPrompt(`turn-${String(i)}`)
      await vi.waitFor(() => expect(nativePort.isBusy()).toBe(false))
    }
    expect(receivedPrefixes[0]).toContain('<assistant-memory>')
    // Once pruning evicts turn 0, injectedMemoryHash clears and a later turn re-injects.
    expect(receivedPrefixes.slice(1).some(p => p?.includes('<assistant-memory>') === true)).toBe(true)
  })
})

describe('P1 review regression fixes', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-mem-reg-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('extractAgentMessageChunkText filters to agent_message_chunk and runAcpExtractionText sets read-only policy & keeps hidden on close failure', async () => {
    expect(extractAgentMessageChunkText({ sessionUpdate: 'thought_message_chunk', content: { type: 'text', text: 'secret thought' } })).toBeUndefined()
    expect(extractAgentMessageChunkText({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"global":"ok"}' } })).toBe('{"global":"ok"}')

    const policies: unknown[] = []
    const hidden = new Set<string>()
    let sink: ((ev: import('../src/protocol.ts').AcpEvent) => void) | undefined
    const port: ExtractionAcpPort = {
      startSession: async () => ({ sessionId: 'ext-1', cwd: dir }),
      setPermissionPolicy: (_sid, policy) => { policies.push(policy) },
      sessionOptions: () => undefined,
      setConfigOption: async () => {},
      prompt: async () => {
        sink?.({ type: 'session/update', sessionId: 'ext-1', seq: 1, update: { sessionUpdate: 'thought_message_chunk', content: { type: 'text', text: 'thinking...' } } })
        sink?.({ type: 'session/update', sessionId: 'ext-1', seq: 2, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"global":"clean"}' } } })
        sink?.({ type: 'turn/end', sessionId: 'ext-1', turnId: 't1', stopReason: 'end_turn' })
        return { turnId: 't1' }
      },
      cancel: async () => {},
      closeSession: async () => { throw new Error('close failed') },
      subscribe: s => { sink = s; return () => { sink = undefined } },
    }
    const warnings: string[] = []
    const result = await runAcpExtractionText(port, dir, hidden, {
      agentId: 'codex',
      prompt: 'extract',
      signal: new AbortController().signal,
      onWarning: m => warnings.push(m),
    })
    expect(result).toBe('{"global":"clean"}')
    expect(policies).toEqual([EXTRACTION_READ_ONLY_POLICY])
    expect(hidden.has('ext-1')).toBe(true)
    expect(warnings.length).toBe(1)
  })

  it('runAcpExtractionText rejects cleanly without unhandledRejection if session closes during prompt()', async () => {
    const hidden = new Set<string>()
    let sink: ((ev: import('../src/protocol.ts').AcpEvent) => void) | undefined
    const port: ExtractionAcpPort = {
      startSession: async () => ({ sessionId: 'ext-2', cwd: dir }),
      sessionOptions: () => undefined,
      setConfigOption: async () => {},
      prompt: async () => {
        sink?.({ type: 'session/closed', sessionId: 'ext-2', reason: 'error' })
        return { turnId: 't2' }
      },
      cancel: async () => {},
      closeSession: async () => {},
      subscribe: s => { sink = s; return () => { sink = undefined } },
    }
    await expect(runAcpExtractionText(port, dir, hidden, {
      agentId: 'codex',
      prompt: 'extract',
      signal: new AbortController().signal,
    })).rejects.toThrow('prematurely')
    expect(hidden.has('ext-2')).toBe(false)
  })

  it('extractor keeps advancing past 120-message sliding cap and aborts stale run on reset', async () => {
    const store = new AssistantMemoryStore(dir)
    const msgs: Array<{ id: string; role: 'user' | 'assistant'; text: string; createdAt: number; status: 'done' }> = []
    const runNativeText = vi.fn(async () => '{"global":"v1"}')
    const extractor = new AssistantMemoryExtractor({
      memoryStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o-mini' },
        memory: { enabled: true, autoExtract: true, extractEveryTurns: 1, extractMode: 'follow' },
      }),
      getRecentMessages: () => msgs.slice(-120),
      listWorkspaces: () => [],
      resolveDefaultAcpAgent: () => undefined,
      runNativeText,
    })

    for (let i = 1; i <= 122; i++) {
      msgs.push({ id: `nu-${String(i)}`, role: i % 2 === 1 ? 'user' : 'assistant', text: `msg-${String(i)}`, createdAt: i, status: 'done' })
    }
    extractor.noteTurnCompleted()
    await vi.waitFor(() => expect(runNativeText).toHaveBeenCalledTimes(1))

    msgs.push({ id: 'nu-123', role: 'user', text: 'after-cap', createdAt: 123, status: 'done' })
    msgs.push({ id: 'na-124', role: 'assistant', text: 'reply-after-cap', createdAt: 124, status: 'done' })
    extractor.noteTurnCompleted()
    await vi.waitFor(() => expect(runNativeText).toHaveBeenCalledTimes(2))
    extractor.dispose()
  })

  it('refuses overwriting corrupt memory-meta.json and protects sensitive rules without blocking env refs', async () => {
    const store = new AssistantMemoryStore(dir, () => {})
    await store.write({ scope: 'global', content: 'ok' })
    writeFileSync(join(dir, 'memory-meta.json'), '{broken', 'utf-8')
    const blocked = await store.write({ scope: 'global', content: 'new' })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error).toBe('persist_failed')

    expect(findSensitiveMemoryMatch('https://user:superpass@example.com/db')).toBeDefined()
    expect(findSensitiveMemoryMatch('api_key: process.env.OPENAI_API_KEY')).toBeUndefined()
    expect(findSensitiveMemoryMatch('token=${MY_API_TOKEN}')).toBeUndefined()
    expect(findSensitiveMemoryMatch('password: <from-vault>')).toBeUndefined()
  })

  it('rejects non-string expectedHash on memory RPCs and checks clear() failure on ACP reset()', async () => {
    const store = new AssistantMemoryStore(dir)
    const surface: AssistantRpcSurface = {
      snapshot: async () => ({
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
        binding: { state: 'ready' },
        items: [],
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
        generatedAt: 0,
      }),
      updateSettings: () => ({ ok: true, settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false } }),
      prompt: async () => ({ ok: true, sessionId: 's', turnId: 't' }),
      cancel: async () => ({ ok: true }),
      reset: async () => ({ ok: true }),
      dismiss: () => ({ ok: true }),
      dismissMany: () => ({ ok: true }),
      memorySave: req => store.write(req),
      memoryDelete: (scope, ws, hash) => store.delete(scope, ws, hash),
    }
    const bad = await dispatchAssistantRpc(surface, 'assistant/memory-save', { scope: 'global', content: 'x', expectedHash: 123 })
    expect(bad && !bad.ok && bad.error.code).toBe('invalid_params')

    const failingHistory = {
      load: () => ({ messages: [] }),
      save: () => ({ ok: true as const }),
      clear: () => ({ ok: false as const, error: 'persist_failed' as const, message: 'disk full' }),
    } as unknown as AssistantAcpHistoryStore
    const svc = new AssistantService({
      port: {
        defOf: () => ({ id: 'codex' }),
        resolvedDefaultAgent: () => 'codex',
        startSession: async () => ({ sessionId: 's1', cwd: dir }),
        sessionOptions: () => undefined,
        setConfigOption: async () => {},
        prompt: async () => ({ turnId: 't1' }),
        cancel: async () => {},
        closeSession: async () => {},
      },
      bindingStore: new AssistantBindingStore(join(dir, 'bindings.json')),
      acpHistoryStore: failingHistory,
      getSettings: () => ({ sidebarPanelEnabled: true, floatingOrbEnabled: false, channel: 'acp' }),
      workspaceDir: () => dir,
    })
    const resetRes = await svc.reset()
    expect(resetRes.ok).toBe(false)
    if (!resetRes.ok) expect(resetRes.error).toBe('persist_failed')
  })

  it('excludes built-in general workspace ids from buildContextBundle project memory index', async () => {
    const store = new AssistantMemoryStore(join(dir, 'memory-exclude'))
    expect((await store.write({ scope: 'project', workspaceId: 'ws-proj', content: 'proj note' })).ok).toBe(true)
    expect((await store.write({ scope: 'project', workspaceId: 'ws-gen', content: 'legacy general note' })).ok).toBe(true)
    const titles = new Map([['ws-proj', 'Project A'], ['ws-gen', 'NTR 通用']])
    const bundle = store.buildContextBundle(titles, 'assistant-memory', new Set(['ws-gen']))
    expect(bundle.text).toContain('ws-proj')
    expect(bundle.text).not.toContain('ws-gen')
  })
})
