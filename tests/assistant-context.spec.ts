import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS,
  ASSISTANT_CONTEXT_DEFAULT_WINDOW,
  ASSISTANT_CONTEXT_SOFT_CAP_PRESETS,
  ASSISTANT_SUMMARY_VIEW_MAX_CHARS,
  capAssistantSummaryView,
  computeAssistantContextBudget,
  estimateAssistantTokens,
} from '../src/protocol/assistant-context.ts'
import {
  applyAssistantSettingsPatch,
  validateAssistantSettingsPatch,
} from '../src/protocol/assistant.ts'
import {
  AssistantNativeHistoryStore,
  NATIVE_HISTORY_SCHEMA_VERSION,
  foldOldToolOutputs,
  splitTurnsForCompaction,
  type StoredNativeLlmMessage,
} from '../src/bridge/assistant-native-store.ts'
import { AssistantNativePort } from '../src/bridge/assistant-native-port.ts'
import {
  ASSISTANT_SYSTEM_PROMPT,
  AssistantNativeRunner,
  NATIVE_TOOL_SCHEMAS,
  toNativeRequestMessages,
  type AssistantLlmLike,
} from '../src/bridge/assistant-native.ts'
import { dispatchAssistantRpc, type AssistantRpcSurface } from '../src/impl/assistant-rpc.ts'

function turnPair(index: number, text: string): StoredNativeLlmMessage[] {
  return [
    { role: 'user', content: [{ type: 'text', text: `u-${String(index)} ${text}` }] },
    { role: 'assistant', provider: 'openai', model: 'gpt-4o', content: [{ type: 'text', text: `a-${String(index)} ${text}` }] },
  ]
}

describe('assistant context budget & protocol validation', () => {
  it('computes dual-watermark threshold as min(available * ratio, softCap)', () => {
    // Default soft cap is 128k with expected presets.
    expect(ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS).toBe(128_000)
    expect(ASSISTANT_CONTEXT_SOFT_CAP_PRESETS.map(p => [p.label, p.tokens])).toEqual([
      ['64k', 64_000],
      ['128k', 128_000],
      ['160k', 160_000],
      ['200k', 200_000],
      ['256k', 256_000],
      ['300k', 300_000],
      ['400k', 400_000],
      ['512k', 512_000],
      ['600k', 600_000],
      ['1m', 1_000_000],
    ])

    // 1M window with default 128k soft cap -> soft cap governs.
    const large = computeAssistantContextBudget({ contextWindow: 1_000_000 })
    expect(large.contextWindow).toBe(1_000_000)
    expect(large.compactionThresholdTokens).toBe(ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS)

    // 32k window with 128k soft cap -> model window ratio governs.
    const small = computeAssistantContextBudget({ contextWindow: 32_000 })
    expect(small.contextWindow).toBe(32_000)
    expect(small.compactionThresholdTokens).toBeLessThan(32_000)
    expect(small.compactionThresholdTokens).toBeLessThan(large.compactionThresholdTokens)

    // softCapTokens = 0 disables cap and follows model window fully.
    const uncapped = computeAssistantContextBudget({ contextWindow: 200_000, settings: { softCapTokens: 0 } })
    expect(uncapped.compactionThresholdTokens).toBeGreaterThan(100_000)

    // Missing window falls back conservatively to 64k.
    const fallback = computeAssistantContextBudget({})
    expect(fallback.contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)
    expect(estimateAssistantTokens('中文abcd')).toBe(3)
  })

  it('validates and merges nested context settings', () => {
    const parsed = validateAssistantSettingsPatch({
      context: {
        triggerRatio: 0.75,
        softCapTokens: 80_000,
        shadowSummaryEnabled: true,
        shadowSummaryMinTokens: 20_000,
        shadowSummaryIdleMs: 120_000,
        cacheWindowMs: 3_600_000,
        coldWakePolicy: 'auto_summary',
      },
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const merged = applyAssistantSettingsPatch({ sidebarPanelEnabled: true, floatingOrbEnabled: false }, parsed.patch)
    expect(merged.context).toEqual({
      triggerRatio: 0.75,
      softCapTokens: 80_000,
      shadowSummaryEnabled: true,
      shadowSummaryMinTokens: 20_000,
      shadowSummaryIdleMs: 120_000,
      cacheWindowMs: 3_600_000,
      coldWakePolicy: 'auto_summary',
    })

    const bad = validateAssistantSettingsPatch({ context: { coldWakePolicy: 'invalid' } })
    expect(bad.ok).toBe(false)
  })

  it('bounds auto-summary text carried on snapshot context status', () => {
    expect(capAssistantSummaryView(undefined)).toBeUndefined()
    expect(capAssistantSummaryView('   ')).toBeUndefined()
    expect(capAssistantSummaryView('  summary text  ')).toBe('summary text')
    const exact = 'y'.repeat(ASSISTANT_SUMMARY_VIEW_MAX_CHARS)
    expect(capAssistantSummaryView(exact)).toBe(exact)
    const boundary = 'z'.repeat(ASSISTANT_SUMMARY_VIEW_MAX_CHARS + 1)
    expect(capAssistantSummaryView(boundary)?.length).toBe(ASSISTANT_SUMMARY_VIEW_MAX_CHARS)
    const long = 'x'.repeat(ASSISTANT_SUMMARY_VIEW_MAX_CHARS + 50)
    const capped = capAssistantSummaryView(long)
    expect(capped?.length).toBe(ASSISTANT_SUMMARY_VIEW_MAX_CHARS)
    expect(capped?.endsWith('…')).toBe(true)
    const emoji = `${'a'.repeat(ASSISTANT_SUMMARY_VIEW_MAX_CHARS - 2)}😀tail`
    const cappedEmoji = capAssistantSummaryView(emoji)
    expect(cappedEmoji?.endsWith('…')).toBe(true)
    expect(/[\uD800-\uDBFF]…$/.test(cappedEmoji ?? '')).toBe(false)
  })
})

describe('foldOldToolOutputs, splitTurnsForCompaction, and v2 history store', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-ctx-store-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('folds bulky tool outputs older than afterTurns while preserving recent turns and error flags', () => {
    const messages: StoredNativeLlmMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'turn 1' }] },
      { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'tool-call', id: 'c1', name: 'list', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'E'.repeat(1_200) }] },
      ...turnPair(2, 'ok'),
      ...turnPair(3, 'ok'),
      ...turnPair(4, 'ok'),
      ...turnPair(5, 'ok'),
      { role: 'user', content: [{ type: 'text', text: 'turn 6' }] },
      { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'tool-call', id: 'c6', name: 'read', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c6', content: [{ type: 'text', text: 'R'.repeat(1_200) }] },
    ]
    const folded = foldOldToolOutputs(messages, 4, 800)
    const oldTool = folded[2]
    expect(oldTool?.role).toBe('tool')
    if (oldTool?.role === 'tool') {
      expect(oldTool.isError).toBe(true)
      expect(oldTool.content[0]?.text).toContain('[folded error tool output; original 1200 chars]')
    }
    const recentTool = folded[folded.length - 1]
    expect(recentTool?.role).toBe('tool')
    if (recentTool?.role === 'tool') {
      expect(recentTool.content[0]?.text.length).toBe(1_200)
    }
  })

  it('splits at complete user-turn boundaries and keeps minKeepTurns intact', () => {
    const messages: StoredNativeLlmMessage[] = []
    for (let i = 1; i <= 6; i++) messages.push(...turnPair(i, 'x'.repeat(200)))
    const split = splitTurnsForCompaction(messages, 500, 2, 6)
    expect(split).toBeDefined()
    expect(split!.tail[0]?.role).toBe('user')
    expect(split!.headTurns).toBeGreaterThanOrEqual(2)
    expect(split!.head.length + split!.tail.length).toBe(messages.length)
  })

  it('loads v1 history files transparently and persists v2 rollingSummary / shadowSummary / lastTurnAt', () => {
    const file = join(dir, 'assistant-native-history.json')
    writeFileSync(file, JSON.stringify({
      version: 1,
      llmMessages: turnPair(1, 'legacy'),
      uiMessages: [{ id: 'u1', role: 'user', text: 'legacy', createdAt: 1, status: 'done' }],
    }), 'utf-8')
    const store = new AssistantNativeHistoryStore(file)
    const loadedV1 = store.load()
    expect(loadedV1.llmMessages.length).toBe(2)

    expect(store.save({
      ...loadedV1,
      llmMessages: [...loadedV1.llmMessages, ...turnPair(2, 'follow-up')],
      rollingSummary: { text: 'summary v2', updatedAt: 10, coveredTurns: 3 },
      shadowSummary: { text: 'shadow v2', coveredMessageCount: 2, modelKey: 'openai\u0000gpt-4o', createdAt: 20, estimatedTokens: 40 },
      lastTurnAt: 30,
      lastInputTokens: 500,
    }).ok).toBe(true)

    const reloaded = store.load()
    expect(NATIVE_HISTORY_SCHEMA_VERSION).toBe(2)
    expect(reloaded.rollingSummary?.text).toBe('summary v2')
    expect(reloaded.shadowSummary?.text).toBe('shadow v2')
    expect(reloaded.lastTurnAt).toBe(30)
    expect(reloaded.lastInputTokens).toBe(500)
  })
})

describe('AssistantNativePort compaction, warm-cache shadow summary, and cold-wake flow', () => {
  let dir: string
  let now: number

  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-ctx-port-'))
    now = 1_700_000_000_000
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  it('builds a shadow summary after idle delay reusing warm prefix without mutating raw history, then applies it on cold wake', async () => {
    const summaryCalls: Array<{ system?: string; tools?: unknown; messages: Array<Record<string, unknown>> }> = []
    const llm: AssistantLlmLike = {
      stream: async function* (opts) {
        summaryCalls.push({ system: opts.system, tools: opts.tools, messages: opts.messages })
        yield { type: 'text-delta', text: 'Compact rolling summary of earlier turns.' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }
    const receivedRolling: Array<string | undefined> = []
    const runner = {
      run: async (args: { text: string; rollingSummary?: string }) => {
        receivedRolling.push(args.rollingSummary)
        return {
          ok: true as const,
          provider: 'openai',
          model: 'gpt-4o',
          text: 'reply',
          messagesToAppend: [
            { role: 'user' as const, content: [{ type: 'text' as const, text: args.text }] },
            { role: 'assistant' as const, provider: 'openai', model: 'gpt-4o', content: [{ type: 'text' as const, text: '中'.repeat(2_000) }] },
          ],
          attachmentViews: [],
          displayText: args.text,
          contextWindow: 128_000,
        }
      },
    } as unknown as AssistantNativeRunner

    const port = new AssistantNativePort({
      runner,
      historyStore: new AssistantNativeHistoryStore(join(dir, 'hist.json')),
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o' },
        context: {
          softCapTokens: 64_000,
          shadowSummaryEnabled: true,
          shadowSummaryMinTokens: 4_000,
          shadowSummaryIdleMs: 60_000,
          cacheWindowMs: 600_000,
          coldWakePolicy: 'auto_summary',
        },
      }),
      getLlm: () => llm,
      onBindingChange: () => {},
      onMessagesChange: () => {},
      now: () => now,
    })

    for (let i = 1; i <= 4; i++) {
      now += 1_000
      port.startPrompt(`q-${String(i)}`)
      await vi.waitFor(() => expect(port.isBusy()).toBe(false))
    }
    expect(port.getContextStatus().hasShadowSummary).toBe(false)

    // After idle 60s, shadow summary is prepared in the background reusing warm prefix.
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(summaryCalls).toHaveLength(1))
    expect(summaryCalls[0]?.system).toBe(ASSISTANT_SYSTEM_PROMPT)
    expect(summaryCalls[0]?.tools).toBe(NATIVE_TOOL_SCHEMAS)
    expect(summaryCalls[0]?.messages.length).toBeGreaterThanOrEqual(3)
    await vi.waitFor(() => expect(port.getContextStatus().hasShadowSummary).toBe(true))
    expect(port.getContextStatus().hasRollingSummary).toBe(false)
    expect(port.getContextStatus().shadowSummaryText).toBe('Compact rolling summary of earlier turns.')

    // Advance past cache expiry window (10m) -> coldWakePending is true.
    now += 700_000
    expect(port.getContextStatus().coldWakePending).toBe(true)

    // With policy 'auto_summary', next prompt promotes shadow summary cleanly.
    port.startPrompt('after break')
    await vi.waitFor(() => expect(port.isBusy()).toBe(false))
    expect(receivedRolling[receivedRolling.length - 1]).toContain('Compact rolling summary')
    const afterApply = port.getContextStatus()
    expect(afterApply.hasRollingSummary).toBe(true)
    expect(afterApply.hasShadowSummary).toBe(false)
    expect(afterApply.rollingSummaryText).toBe('Compact rolling summary of earlier turns.')
    expect(afterApply.rollingSummaryUpdatedAt).toBe(now)
    expect(afterApply.shadowSummaryText).toBeUndefined()
  })

  it('dispatches assistant/compact and validates coldWakeAction on assistant/prompt', async () => {
    const surface: AssistantRpcSurface = {
      snapshot: async () => ({
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
        binding: { state: 'ready' },
        items: [],
        badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
        generatedAt: 0,
      }),
      updateSettings: () => ({ ok: true, settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false } }),
      prompt: async () => ({ ok: true, sessionId: 'native', turnId: 't1' }),
      cancel: async () => ({ ok: true }),
      reset: async () => ({ ok: true }),
      compact: async () => ({ ok: true, compacted: true, estimatedTokens: 1200, coveredTurns: 4 }),
      applyShadowSummary: () => ({ ok: true, applied: true, estimatedTokens: 900 }),
      dismiss: () => ({ ok: true }),
      dismissMany: () => ({ ok: true }),
    }

    const compacted = await dispatchAssistantRpc(surface, 'assistant/compact', {})
    expect(compacted?.ok).toBe(true)
    const applied = await dispatchAssistantRpc(surface, 'assistant/apply-shadow-summary', {})
    expect(applied?.ok).toBe(true)
    const badWake = await dispatchAssistantRpc(surface, 'assistant/prompt', { text: 'hi', coldWakeAction: 'bogus' })
    expect(badWake && !badWake.ok && badWake.error.code).toBe('invalid_params')
  })
})

describe('P2 review regression fixes', () => {
  let dir: string

  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-ctx-reg-'))
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  it('merges rollingSummary into the first user message (strict alternation, image-safe)', () => {
    const req = toNativeRequestMessages(
      [
        { role: 'user', content: [{ type: 'image', attachment: { id: 'img-1' } }] },
        { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'text', text: 'nice' }] },
      ],
      { provider: 'p', model: 'm' },
      'Earlier summary text',
    )
    expect(req).toHaveLength(2)
    expect(req[0]?.role).toBe('user')
    expect(req[1]?.role).toBe('assistant')
    const blocks = req[0]?.content as Array<{ type: string; text?: string }>
    expect(blocks[0]?.type).toBe('text')
    expect(blocks[0]?.text).toContain('<conversation-summary>')
    expect(blocks[1]?.type).toBe('image')
  })

  it('rejects small positive softCapTokens (1..3999) to prevent infinite compaction loops', () => {
    expect(validateAssistantSettingsPatch({ context: { softCapTokens: 500 } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ context: { softCapTokens: 0 } }).ok).toBe(true)
    expect(validateAssistantSettingsPatch({ context: { softCapTokens: 4_000 } }).ok).toBe(true)
  })

  it('drops misaligned shadowSummary and stale lastInputTokens on load() corruption or non-integer counts', () => {
    const file = join(dir, 'corrupt-shadow.json')
    writeFileSync(file, JSON.stringify({
      version: 2,
      llmMessages: [
        ...turnPair(1, 'ok'),
        { role: 'tool', toolCallId: 'orphan', content: [{ type: 'text', text: 'bad' }] },
        ...turnPair(2, 'ok'),
      ],
      uiMessages: [],
      shadowSummary: { text: 'stale', coveredMessageCount: 2, modelKey: 'openai\u0000gpt-4o', createdAt: 1, estimatedTokens: 10 },
      lastInputTokens: 99_999,
    }), 'utf-8')
    const loaded = new AssistantNativeHistoryStore(file).load()
    expect(loaded.shadowSummary).toBeUndefined()
    expect(loaded.lastInputTokens).toBeUndefined()

    const file2 = join(dir, 'bad-count.json')
    writeFileSync(file2, JSON.stringify({
      version: 2,
      llmMessages: [...turnPair(1, 'ok'), ...turnPair(2, 'ok')],
      uiMessages: [],
      shadowSummary: { text: 'bad', coveredMessageCount: 1.5, modelKey: 'openai\u0000gpt-4o', createdAt: 1, estimatedTokens: 10 },
    }), 'utf-8')
    expect(new AssistantNativeHistoryStore(file2).load().shadowSummary).toBeUndefined()
  })

  it('aborts cold-wake compact turn on error instead of silently sending full cold context', async () => {
    const runnerCalled = vi.fn(async () => ({
      ok: true as const,
      provider: 'openai',
      model: 'gpt-4o',
      text: 'should not run',
      messagesToAppend: [],
      attachmentViews: [],
      displayText: 'hi',
    }))
    const failingLlm: AssistantLlmLike = {
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } }
      },
    }
    const store = new AssistantNativeHistoryStore(join(dir, 'cold-fail.json'))
    store.save({
      llmMessages: [...turnPair(1, '中'.repeat(1_000)), ...turnPair(2, '中'.repeat(1_000)), ...turnPair(3, '中'.repeat(1_000))],
      uiMessages: [],
    })
    const port = new AssistantNativePort({
      runner: { run: runnerCalled } as unknown as AssistantNativeRunner,
      historyStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o' },
      }),
      getLlm: () => failingLlm,
      onBindingChange: () => {},
      onMessagesChange: () => {},
      onWarning: () => {},
    })
    port.startPrompt('continue', undefined, 'compact')
    await vi.waitFor(() => expect(port.isBusy()).toBe(false))
    expect(runnerCalled).not.toHaveBeenCalled()
    expect(port.getMessages().at(-1)?.status).toBe('error')
    expect(port.getMessages().at(-1)?.text).toContain('Cold-wake compaction failed')
  })

  it('does not reschedule shadow timers after dispose()', async () => {
    let resolveRun!: () => void
    const runner = {
      run: async (args: { text: string }) => {
        await new Promise<void>(r => { resolveRun = r })
        return {
          ok: true as const,
          provider: 'openai',
          model: 'gpt-4o',
          text: 'late reply',
          messagesToAppend: [
            { role: 'user' as const, content: [{ type: 'text' as const, text: args.text }] },
            { role: 'assistant' as const, provider: 'openai', model: 'gpt-4o', content: [{ type: 'text' as const, text: '中'.repeat(5_000) }] },
          ],
          attachmentViews: [],
          displayText: args.text,
        }
      },
    } as unknown as AssistantNativeRunner
    const llmStream = vi.fn(async function* () {
      yield { type: 'text-delta', text: 'summary' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const port = new AssistantNativePort({
      runner,
      historyStore: new AssistantNativeHistoryStore(join(dir, 'dispose.json')),
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'gpt-4o' },
        context: { shadowSummaryEnabled: true, shadowSummaryMinTokens: 4_000, shadowSummaryIdleMs: 60_000 },
      }),
      getLlm: () => ({ stream: llmStream }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    port.startPrompt('hello')
    port.dispose()
    resolveRun()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(llmStream).not.toHaveBeenCalled()
  })

  it('captures disjoint DSH TokenUsage chunks (input + cacheRead + cacheWrite)', async () => {
    const runner = new AssistantNativeRunner({
      getLlm: () => ({
        resolveModelInfo: async () => ({ context: { contextWindow: 128_000 } }),
        stream: async function* () {
          yield { type: 'text-delta', text: 'ok' }
          yield {
            type: 'usage',
            usage: { inputTokens: 1_200, cacheReadTokens: 8_000, cacheWriteTokens: 300 },
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
      executeTool: async () => ({ text: '{}', isError: false }),
    })
    const res = await runner.run({
      settings: {
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'm' },
      },
      history: [],
      text: 'hi',
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.contextWindow).toBe(128_000)
      expect(res.inputTokens).toBe(9_500)
    }
  })

  it('persists and restores contextWindow scoped by model key across restarts, ignoring stale/malformed entries', () => {
    const file = join(dir, 'ctx-window.json')
    const store = new AssistantNativeHistoryStore(file)
    expect(store.save({
      llmMessages: [],
      uiMessages: [],
      contextWindow: 1_000_000,
      contextWindowModelKey: 'magpie\u0000model-a',
    }).ok).toBe(true)

    const loaded = store.load()
    expect(loaded.contextWindow).toBe(1_000_000)
    expect(loaded.contextWindowModelKey).toBe('magpie\u0000model-a')

    // Missing model key or non-positive window must be dropped safely.
    const badFile = join(dir, 'ctx-window-bad.json')
    writeFileSync(badFile, JSON.stringify({
      version: 2,
      llmMessages: [],
      uiMessages: [],
      contextWindow: 128_000,
    }), 'utf-8')
    const badLoaded = new AssistantNativeHistoryStore(badFile).load()
    expect(badLoaded.contextWindow).toBeUndefined()
    expect(badLoaded.contextWindowModelKey).toBeUndefined()

    // Mismatched model key must not leak model-a's window onto model-b.
    const portOther = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'model-b' },
      }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    expect(portOther.getContextStatus().contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)

    // Matching model key restores immediately without waiting for a turn.
    const portSame = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'model-a' },
      }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    expect(portSame.getContextStatus().contextWindow).toBe(1_000_000)
  })

  it('proactively probes contextWindow once per model key, retries after late llm mount, and persists updates', async () => {
    const file = join(dir, 'ctx-probe.json')
    const store = new AssistantNativeHistoryStore(file)
    let llm: AssistantLlmLike | undefined
    const resolveModelInfo = vi.fn(async (_p: string, _m: string) => ({ context: { contextWindow: 1_000_000 } }))
    const onBindingChange = vi.fn()
    const port = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'model-1m' },
      }),
      getLlm: () => llm,
      onBindingChange,
      onMessagesChange: () => {},
    })

    // Before host llm service mounts, fall back gracefully without latching probeKey.
    expect(port.getContextStatus().contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)
    llm = {
      stream: async function* () {},
      resolveModelInfo,
    }
    port.getContextStatus()
    port.getContextStatus()
    await vi.waitFor(() => expect(port.getContextStatus().contextWindow).toBe(1_000_000))
    expect(resolveModelInfo).toHaveBeenCalledTimes(1)
    expect(onBindingChange).toHaveBeenCalledTimes(1)
    expect(store.load().contextWindow).toBe(1_000_000)
    expect(store.load().contextWindowModelKey).toBe('magpie\u0000model-1m')

    // Resetting history keeps the active model's known contextWindow in memory.
    expect(port.reset().ok).toBe(true)
    expect(port.getContextStatus().contextWindow).toBe(1_000_000)
  })

  it('drops stale in-flight contextWindow probes on model switch and dispose, and keeps binding healthy on probe error', async () => {
    const file = join(dir, 'ctx-race.json')
    const store = new AssistantNativeHistoryStore(file)
    let activeModel = 'model-a'
    const resolvers = new Map<string, (value: { context?: { contextWindow?: number } }) => void>()
    const onBindingChange = vi.fn()
    const port = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: store,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: activeModel },
      }),
      getLlm: () => ({
        stream: async function* () {},
        resolveModelInfo: async (_p, m) => new Promise(resolve => {
          resolvers.set(m, resolve)
        }),
      }),
      onBindingChange,
      onMessagesChange: () => {},
    })

    port.refreshContextWindow()
    expect(resolvers.has('model-a')).toBe(true)
    activeModel = 'model-b'
    port.refreshContextWindow()
    expect(resolvers.has('model-b')).toBe(true)

    // model-a resolves late with 1M -> must be ignored for model-b.
    resolvers.get('model-a')!({ context: { contextWindow: 1_000_000 } })
    await Promise.resolve()
    await Promise.resolve()
    expect(port.getContextStatus().contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)

    resolvers.get('model-b')!({ context: { contextWindow: 200_000 } })
    await vi.waitFor(() => expect(port.getContextStatus().contextWindow).toBe(200_000))
    expect(store.load().contextWindowModelKey).toBe('magpie\u0000model-b')

    // Dispose cancels any subsequent late probe writes.
    activeModel = 'model-c'
    port.refreshContextWindow()
    const changesBeforeDispose = onBindingChange.mock.calls.length
    port.dispose()
    resolvers.get('model-c')!({ context: { contextWindow: 500_000 } })
    await Promise.resolve()
    await Promise.resolve()
    expect(onBindingChange.mock.calls.length).toBe(changesBeforeDispose)
    expect(store.load().contextWindow).toBe(200_000)

    // Probe error does not turn binding state into error, does not storm on polling,
    // and can be retried explicitly on settings sync.
    let shouldFail = true
    const errResolve = vi.fn(async () => {
      if (shouldFail) throw new Error('network down')
      return { context: { contextWindow: 256_000 } }
    })
    const errPort = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: new AssistantNativeHistoryStore(join(dir, 'ctx-err.json')),
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'flaky' },
      }),
      getLlm: () => ({
        stream: async function* () {},
        resolveModelInfo: errResolve,
      }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    errPort.refreshContextWindow()
    await Promise.resolve()
    await Promise.resolve()
    expect(errPort.getBindingView().state).toBe('ready')
    expect(errPort.getContextStatus().contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)
    errPort.getContextStatus()
    expect(errResolve).toHaveBeenCalledTimes(1)

    shouldFail = false
    errPort.refreshContextWindow({ retryOnPreviousError: true })
    await vi.waitFor(() => expect(errPort.getContextStatus().contextWindow).toBe(256_000))
    expect(errResolve).toHaveBeenCalledTimes(2)
  })

  it('ignores old turn contextWindow on mid-turn model switch, rejects fractional windows, and aborts probes on reset', async () => {
    // 1. Fractional window (0.5) must never floor to 0 and pass validation.
    const fracFile = join(dir, 'ctx-frac.json')
    const fracStore = new AssistantNativeHistoryStore(fracFile)
    expect(fracStore.save({
      llmMessages: [],
      uiMessages: [],
      contextWindow: 0.5,
      contextWindowModelKey: 'magpie\u0000model-x',
    }).ok).toBe(true)
    expect(fracStore.load().contextWindow).toBeUndefined()
    expect(fracStore.load().contextWindowModelKey).toBeUndefined()

    // 2. Mid-turn model switch must not let model-a's response overwrite model-b's cache.
    const switchFile = join(dir, 'ctx-switch.json')
    const switchStore = new AssistantNativeHistoryStore(switchFile)
    let currentModel = 'model-a'
    let resolveTurn!: () => void
    const switchPort = new AssistantNativePort({
      runner: {
        run: async () => {
          await new Promise<void>(r => { resolveTurn = r })
          return {
            ok: true as const,
            provider: 'magpie',
            model: 'model-a',
            text: 'ok',
            messagesToAppend: [
              { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] },
              { role: 'assistant' as const, provider: 'magpie', model: 'model-a', content: [{ type: 'text' as const, text: 'ok' }] },
            ],
            attachmentViews: [],
            displayText: 'hi',
            contextWindow: 1_000_000,
          }
        },
      } as unknown as AssistantNativeRunner,
      historyStore: switchStore,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: currentModel },
      }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    switchPort.startPrompt('hi')
    currentModel = 'model-b'
    expect(switchPort.getContextStatus().contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)
    resolveTurn()
    await vi.waitFor(() => expect(switchPort.isBusy()).toBe(false))
    expect(switchPort.getContextStatus().contextWindow).toBe(ASSISTANT_CONTEXT_DEFAULT_WINDOW)
    expect(switchStore.load().contextWindow).toBeUndefined()

    // 3. Channel leave (reset with abortInFlight) aborts in-flight probe and never rewrites cleared file.
    const leaveFile = join(dir, 'ctx-leave.json')
    const leaveStore = new AssistantNativeHistoryStore(leaveFile)
    leaveStore.save({ llmMessages: [], uiMessages: [], contextWindow: 128_000, contextWindowModelKey: 'magpie\u0000model-a' })
    let channel: 'native' | 'acp' = 'native'
    let resolveProbe!: (value: { context?: { contextWindow?: number } }) => void
    const leaveNotify = vi.fn()
    const leavePort = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: leaveStore,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel,
        nativeModel: { provider: 'magpie', model: 'model-a' },
      }),
      getLlm: () => ({
        stream: async function* () {},
        resolveModelInfo: async () => new Promise(resolve => { resolveProbe = resolve }),
      }),
      onBindingChange: leaveNotify,
      onMessagesChange: () => {},
    })
    leavePort.refreshContextWindow()
    channel = 'acp'
    expect(leavePort.reset({ abortInFlight: true }).ok).toBe(true)
    const callsAfterReset = leaveNotify.mock.calls.length
    resolveProbe({ context: { contextWindow: 1_000_000 } })
    await Promise.resolve()
    await Promise.resolve()
    expect(leaveNotify.mock.calls.length).toBe(callsAfterReset)
    expect(leaveStore.load().contextWindow).toBeUndefined()

    // 4. Switching back to native re-probes cleanly.
    channel = 'native'
    leavePort.refreshContextWindow()
    resolveProbe({ context: { contextWindow: 512_000 } })
    await vi.waitFor(() => expect(leavePort.getContextStatus().contextWindow).toBe(512_000))
    expect(leaveStore.load().contextWindow).toBe(512_000)

    // 5. Same probed value as disk cache triggers no extra save or broadcast.
    const saveSpy = vi.spyOn(leaveStore, 'save')
    const sameNotify = vi.fn()
    const samePort = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: leaveStore,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'model-a' },
      }),
      getLlm: () => ({
        stream: async function* () {},
        resolveModelInfo: async () => ({ context: { contextWindow: 512_000 } }),
      }),
      onBindingChange: sameNotify,
      onMessagesChange: () => {},
    })
    samePort.refreshContextWindow()
    await Promise.resolve()
    await Promise.resolve()
    expect(saveSpy).not.toHaveBeenCalled()
    expect(sameNotify).not.toHaveBeenCalled()

    // 6. Silent persist error during metadata probe does not flip binding to error.
    saveSpy.mockReturnValue({ ok: false, error: 'persist_failed', message: 'read-only' })
    const roPort = new AssistantNativePort({
      runner: { run: async () => ({ ok: false as const, error: 'cancelled' as const, message: 'unused' }) } as unknown as AssistantNativeRunner,
      historyStore: leaveStore,
      getSettings: () => ({
        sidebarPanelEnabled: true,
        floatingOrbEnabled: false,
        channel: 'native',
        nativeModel: { provider: 'magpie', model: 'model-ro' },
      }),
      getLlm: () => ({
        stream: async function* () {},
        resolveModelInfo: async () => ({ context: { contextWindow: 200_000 } }),
      }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    roPort.refreshContextWindow()
    await vi.waitFor(() => expect(roPort.getContextStatus().contextWindow).toBe(200_000))
    expect(roPort.getBindingView().state).toBe('ready')
  })
})
