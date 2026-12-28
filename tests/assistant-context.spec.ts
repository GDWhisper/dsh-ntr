import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS,
  ASSISTANT_CONTEXT_DEFAULT_WINDOW,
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
    // 1M window with default 64k soft cap -> soft cap governs.
    const large = computeAssistantContextBudget({ contextWindow: 1_000_000 })
    expect(large.contextWindow).toBe(1_000_000)
    expect(large.compactionThresholdTokens).toBe(ASSISTANT_CONTEXT_DEFAULT_SOFT_CAP_TOKENS)

    // 32k window with 64k soft cap -> model window ratio governs.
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

    // Advance past cache expiry window (10m) -> coldWakePending is true.
    now += 700_000
    expect(port.getContextStatus().coldWakePending).toBe(true)

    // With policy 'auto_summary', next prompt promotes shadow summary cleanly.
    port.startPrompt('after break')
    await vi.waitFor(() => expect(port.isBusy()).toBe(false))
    expect(receivedRolling[receivedRolling.length - 1]).toContain('Compact rolling summary')
    expect(port.getContextStatus().hasRollingSummary).toBe(true)
    expect(port.getContextStatus().hasShadowSummary).toBe(false)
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
})
