import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ASSISTANT_NATIVE_MAX_TOOL_STEPS,
  DEFAULT_ASSISTANT_SETTINGS,
  applyAssistantSettingsPatch,
  normalizeAssistantSettings,
  validateAssistantDispatchRequest,
  validateAssistantSettingsPatch,
  type AssistantSettings,
} from '../src/protocol/assistant.ts'
import {
  AssistantNativeHistoryStore,
  pruneNativeLlmMessages,
  type StoredNativeLlmMessage,
} from '../src/bridge/assistant-native-store.ts'
import {
  AssistantNativeRunner,
  type AssistantLlmChunk,
  type AssistantLlmLike,
} from '../src/bridge/assistant-native.ts'
import { AssistantNativePort } from '../src/bridge/assistant-native-port.ts'
import { AssistantService, type AssistantAcpPort } from '../src/bridge/assistant-service.ts'
import { AssistantBindingStore } from '../src/bridge/assistant-store.ts'
import { AssistantTaskTracker, type HostSessionControllerLike } from '../src/bridge/assistant-tasks.ts'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-asst-native-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

async function* chunksOf(chunks: readonly AssistantLlmChunk[]): AsyncIterable<AssistantLlmChunk> {
  for (const chunk of chunks) {
    yield chunk
  }
}

function makeStubAcpPort(): AssistantAcpPort {
  return {
    defOf: () => undefined,
    resolvedDefaultAgent: () => undefined,
    startSession: async () => { throw new Error('ACP should not be called on native channel') },
    sessionOptions: () => undefined,
    setConfigOption: async () => { throw new Error('ACP should not be called on native channel') },
    prompt: async () => { throw new Error('ACP should not be called on native channel') },
    cancel: async () => {},
    closeSession: async () => {},
  }
}

describe('assistant native protocol validation', () => {
  it('validates and normalizes native channel settings while rejecting acp provider', () => {
    const good = validateAssistantSettingsPatch({
      channel: 'native',
      nativeModel: { provider: 'openai', model: 'gpt-5' },
      nativeEffort: 'high',
      nativeFallbacks: [{ provider: 'anthropic', model: 'claude-sonnet' }],
    })
    expect(good.ok).toBe(true)
    if (!good.ok) return
    const next = applyAssistantSettingsPatch(DEFAULT_ASSISTANT_SETTINGS, good.patch)
    // Native is the default channel, so the explicit `'native'` patch clears the override key.
    expect(next.channel).toBeUndefined()
    expect(next.nativeModel).toEqual({ provider: 'openai', model: 'gpt-5' })
    expect(next.nativeEffort).toBe('high')
    expect(next.nativeFallbacks).toEqual([{ provider: 'anthropic', model: 'claude-sonnet' }])

    // Only an explicit ACP pick persists `channel: 'acp'`; switching back clears it.
    const acpPicked = applyAssistantSettingsPatch(next, { channel: 'acp' })
    expect(acpPicked.channel).toBe('acp')
    expect(applyAssistantSettingsPatch(acpPicked, { channel: 'native' }).channel).toBeUndefined()
    expect(normalizeAssistantSettings({ channel: 'acp' }).channel).toBe('acp')
    expect(normalizeAssistantSettings({ channel: 'native' }).channel).toBeUndefined()

    const switchedModel = applyAssistantSettingsPatch(next, {
      nativeModel: { provider: 'anthropic', model: 'claude-sonnet' },
    })
    expect(switchedModel.nativeEffort).toBeUndefined()

    expect(validateAssistantSettingsPatch({ nativeModel: { provider: 'acp', model: 'foo' } }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ nativeFallbacks: [{ provider: 'acp', model: 'foo' }] }).ok).toBe(false)
    expect(normalizeAssistantSettings({ nativeModel: { provider: 'acp', model: 'foo' } }).nativeModel).toBeUndefined()

    // Retired global default-channel and standalone native dispatch default fields are ignored cleanly.
    const legacy = validateAssistantSettingsPatch({ defaultDispatchChannel: 'native', defaultDispatchPreset: 'ptc' })
    expect(legacy.ok).toBe(true)
    if (legacy.ok) expect(legacy.patch).toEqual({})
    expect('defaultDispatchChannel' in normalizeAssistantSettings({ defaultDispatchChannel: 'native' })).toBe(false)
    expect('defaultDispatchPreset' in normalizeAssistantSettings({ defaultDispatchPreset: 'ptc' })).toBe(false)
  })

  it('validates native dispatch request fields', () => {
    const ok = validateAssistantDispatchRequest({
      task: 'Refactor parser',
      workspaceId: 'ws-1',
      channel: 'native',
      agentPreset: 'ptc',
      model: { provider: 'openai', model: 'gpt-5' },
      effort: 'medium',
    })
    expect(ok.ok).toBe(true)
    expect(validateAssistantDispatchRequest({ task: 'x', agentPreset: 'acp' }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'x', model: { provider: 'acp', model: 'm' } }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'x', channel: 'acp', agentPreset: 'standard' }).ok).toBe(false)
    expect(validateAssistantDispatchRequest({ task: 'x', channel: 'native', agentId: 'codex' }).ok).toBe(false)
  })
})

describe('AssistantNativeHistoryStore', () => {
  it('prunes only at complete user-turn boundaries and drops all-orphan histories', () => {
    const messages: StoredNativeLlmMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'turn 1' }] },
      { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'tool-call', id: 'c1', name: 't', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'r1' }] },
      { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'text', text: 'done 1' }] },
      { role: 'user', content: [{ type: 'text', text: 'turn 2' }] },
      { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'text', text: 'done 2' }] },
    ]
    const pruned = pruneNativeLlmMessages(messages, 3, 10_000)
    expect(pruned.length).toBe(2)
    expect(pruned[0].role).toBe('user')
    expect((pruned[0].content[0] as { text: string }).text).toBe('turn 2')
    expect(pruneNativeLlmMessages([
      { role: 'assistant', provider: 'p', model: 'm', content: [{ type: 'text', text: 'orphan' }] },
    ])).toEqual([])
  })

  it('drops orphan tool results on load and strips misaligned replayState.blocks', () => {
    const file = join(makeTempDir(), 'orphans.json')
    writeFileSync(file, JSON.stringify({
      version: 1,
      llmMessages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        {
          role: 'assistant',
          provider: 'p',
          model: 'm',
          replayState: { response: { ok: true }, blocks: [{ a: 1 }, { b: 2 }] },
          content: [{ type: 'reasoning', text: 'secret' }, { type: 'text', text: 'answer' }],
        },
        { role: 'tool', toolCallId: 'missing-call', content: [{ type: 'text', text: 'orphan' }] },
      ],
      uiMessages: [],
    }), 'utf8')
    const store = new AssistantNativeHistoryStore(file)
    const loaded = store.load()
    expect(loaded.llmMessages).toHaveLength(2)
    const assistant = loaded.llmMessages[1]
    expect(assistant.role).toBe('assistant')
    if (assistant.role === 'assistant') expect(assistant.replayState).toBeUndefined()
  })

  it('persists, normalizes interrupted streaming messages, and clears cleanly', () => {
    const file = join(makeTempDir(), 'assistant-native-history.json')
    const store = new AssistantNativeHistoryStore(file)
    expect(store.save({
      llmMessages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      uiMessages: [{ id: 'a1', role: 'assistant', text: 'partial', createdAt: 1, status: 'streaming' }],
    }).ok).toBe(true)

    const loaded = store.load()
    expect(loaded.llmMessages).toHaveLength(1)
    expect(loaded.uiMessages[0].status).toBe('cancelled')

    expect(store.clear().ok).toBe(true)
    expect(store.load()).toEqual({ llmMessages: [], uiMessages: [] })
  })

  it('warns once on corrupt history file without throwing', () => {
    const file = join(makeTempDir(), 'corrupt.json')
    writeFileSync(file, '{not json', 'utf8')
    const warn = vi.fn()
    const store = new AssistantNativeHistoryStore(file, warn)
    expect(store.load()).toEqual({ llmMessages: [], uiMessages: [] })
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('AssistantNativeRunner', () => {
  it('runs multi-turn tool loop, strips foreign replayState, and streams text deltas', async () => {
    const seenRequests: Array<Record<string, unknown>> = []
    let callIdx = 0
    const llm: AssistantLlmLike = {
      resolveModelInfo: async () => ({
        inputModalities: ['text', 'image'],
        reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] },
      }),
      stream: options => {
        seenRequests.push(options as unknown as Record<string, unknown>)
        callIdx++
        if (callIdx === 1) {
          return chunksOf([
            { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'assistant_list_workspaces', argumentsDelta: '{}' },
            { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: { sig: 'r1' } } },
          ])
        }
        return chunksOf([
          { type: 'text-delta', index: 0, text: 'Found ' },
          { type: 'text-delta', index: 0, text: 'ws-1.' },
          { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { sig: 'r2' } } },
        ])
      },
    }
    const executeTool = vi.fn(async () => ({ text: JSON.stringify({ workspaces: [{ id: 'ws-1' }] }), isError: false }))
    const runner = new AssistantNativeRunner({ getLlm: () => llm, executeTool })
    const deltas: string[] = []
    const settings: AssistantSettings = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      channel: 'native',
      nativeModel: { provider: 'openai', model: 'gpt-5' },
      nativeEffort: 'medium',
    }
    const history: StoredNativeLlmMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'old' }] },
      { role: 'assistant', provider: 'anthropic', model: 'claude', replayState: { foreign: true }, content: [{ type: 'text', text: 'old reply' }] },
    ]
    const result = await runner.run({
      settings,
      history,
      text: 'List workspaces',
      signal: new AbortController().signal,
      onTextDelta: delta => deltas.push(delta),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.text).toBe('Found ws-1.')
    expect(deltas.join('')).toBe('Found ws-1.')
    expect(executeTool).toHaveBeenCalledWith('assistant_list_workspaces', {}, expect.any(AbortSignal))
    // Foreign replayState from anthropic must be stripped when calling openai.
    const firstReqMessages = seenRequests[0].messages as Array<{ role: string; source?: { replayState?: unknown } }>
    expect(firstReqMessages[1].source?.replayState).toBeUndefined()
    // Same-route replayState is preserved on the second tool-loop step.
    const secondReqMessages = seenRequests[1].messages as Array<{ role: string; source?: { replayState?: unknown } }>
    const lastAssistant = [...secondReqMessages].reverse().find(m => m.role === 'assistant')
    expect(lastAssistant?.source?.replayState).toEqual({ response: { sig: 'r1' } })
  })

  it('handles invalid tool JSON arguments as tool errors instead of crashing', async () => {
    let step = 0
    const llm: AssistantLlmLike = {
      stream: () => {
        step++
        if (step === 1) {
          return chunksOf([
            { type: 'tool-call-delta', index: 0, id: 'bad-1', name: 'assistant_list_sessions', argumentsDelta: '{bad' },
            { type: 'finish', reason: { kind: 'tool-calls' } },
          ])
        }
        return chunksOf([
          { type: 'text-delta', index: 0, text: 'Recovered.' },
          { type: 'finish', reason: { kind: 'stop' } },
        ])
      },
    }
    const executeTool = vi.fn()
    const runner = new AssistantNativeRunner({ getLlm: () => llm, executeTool })
    const res = await runner.run({
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'gpt-5' } },
      history: [],
      text: 'check',
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    expect(executeTool).not.toHaveBeenCalled()
    if (!res.ok) return
    const toolMsg = res.messagesToAppend.find(m => m.role === 'tool')
    expect(toolMsg?.role === 'tool' && toolMsg.isError).toBe(true)
  })

  it('falls back before output but refuses fallback after output started', async () => {
    const called: string[] = []
    const llm: AssistantLlmLike = {
      stream: opts => {
        called.push(`${opts.provider}/${opts.model}`)
        if (opts.model === 'primary') {
          return chunksOf([{ type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } }])
        }
        return chunksOf([{ type: 'text-delta', index: 0, text: 'Fallback ok' }, { type: 'finish', reason: { kind: 'stop' } }])
      },
    }
    const runner = new AssistantNativeRunner({ getLlm: () => llm, executeTool: async () => ({ text: '{}', isError: false }) })
    const res = await runner.run({
      settings: {
        ...DEFAULT_ASSISTANT_SETTINGS,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'primary' },
        nativeFallbacks: [{ provider: 'openai', model: 'backup' }],
      },
      history: [],
      text: 'hi',
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    expect(called).toEqual(['openai/primary', 'openai/backup'])

    const calledAfterStream: string[] = []
    const llmPartial: AssistantLlmLike = {
      stream: opts => {
        calledAfterStream.push(opts.model)
        return chunksOf([
          { type: 'text-delta', index: 0, text: 'partial' },
          { type: 'finish', reason: { kind: 'error', failure: { message: 'mid-stream fail' } } },
        ])
      },
    }
    const runner2 = new AssistantNativeRunner({ getLlm: () => llmPartial, executeTool: async () => ({ text: '{}', isError: false }) })
    const res2 = await runner2.run({
      settings: {
        ...DEFAULT_ASSISTANT_SETTINGS,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'primary' },
        nativeFallbacks: [{ provider: 'openai', model: 'backup' }],
      },
      history: [],
      text: 'hi',
      signal: new AbortController().signal,
    })
    expect(res2.ok).toBe(false)
    expect(calledAfterStream).toEqual(['primary'])
  })

  it('admits image attachments through host store, rejects text-only models, and inlines UTF-8 files', async () => {
    const saveImage = vi.fn(async () => ({ attachmentId: 'att-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }))
    const llmImage: AssistantLlmLike = {
      resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }),
      stream: () => chunksOf([{ type: 'text-delta', index: 0, text: 'saw image' }, { type: 'finish', reason: { kind: 'stop' } }]),
    }
    const runner = new AssistantNativeRunner({
      getLlm: () => llmImage,
      getAttachments: () => ({ saveImage }),
      executeTool: async () => ({ text: '{}', isError: false }),
    })
    const res = await runner.run({
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'gpt-5' } },
      history: [],
      text: 'inspect',
      attachments: [
        { kind: 'image', name: 'pic.png', mimeType: 'image/png', bytes: 3, data: Buffer.from('png').toString('base64') },
        { kind: 'file', name: 'note.txt', mimeType: 'text/plain', bytes: 5, data: Buffer.from('hello').toString('base64') },
      ],
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    expect(saveImage).toHaveBeenCalledTimes(1)
    if (!res.ok) return
    const userContent = res.messagesToAppend[0].content as Array<{ type: string; text?: string }>
    expect(userContent.some(b => b.type === 'image')).toBe(true)
    expect(userContent.some(b => b.type === 'text' && b.text?.includes('hello'))).toBe(true)

    const textOnlyLlm: AssistantLlmLike = {
      resolveModelInfo: async () => ({ inputModalities: ['text'] }),
      stream: () => chunksOf([]),
    }
    const runnerTextOnly = new AssistantNativeRunner({ getLlm: () => textOnlyLlm, executeTool: async () => ({ text: '{}', isError: false }) })
    const resNoImg = await runnerTextOnly.run({
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'text-only' } },
      history: [],
      text: 'inspect',
      attachments: [{ kind: 'image', name: 'pic.png', mimeType: 'image/png', bytes: 3, data: Buffer.from('png').toString('base64') }],
      signal: new AbortController().signal,
    })
    expect(resNoImg.ok).toBe(false)
    if (!resNoImg.ok) expect(resNoImg.error).toBe('image_unsupported')
  })

  it('stops after ASSISTANT_NATIVE_MAX_TOOL_STEPS', async () => {
    const llm: AssistantLlmLike = {
      stream: () => chunksOf([
        { type: 'tool-call-delta', index: 0, id: 'loop', name: 'assistant_list_workspaces', argumentsDelta: '{}' },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ]),
    }
    const executeTool = vi.fn(async () => ({ text: '{}', isError: false }))
    const runner = new AssistantNativeRunner({ getLlm: () => llm, executeTool })
    const res = await runner.run({
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'gpt-5' } },
      history: [],
      text: 'loop forever',
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    expect(executeTool).toHaveBeenCalledTimes(ASSISTANT_NATIVE_MAX_TOOL_STEPS)
  })

  it('drops unexecuted tool-calls on max-tokens/stop and discards misaligned replayState.blocks', async () => {
    const llmMax: AssistantLlmLike = {
      stream: () => chunksOf([
        { type: 'block-end', index: 0, block: { type: 'text', text: 'half' } },
        { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c1', name: 'assistant_list_workspaces', arguments: '{}' } },
        { type: 'finish', reason: { kind: 'max-tokens' }, replayState: { response: {}, blocks: [{}, {}] } },
      ]),
    }
    const runner = new AssistantNativeRunner({ getLlm: () => llmMax, executeTool: async () => ({ text: '{}', isError: false }) })
    const res = await runner.run({
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'gpt-5' } },
      history: [],
      text: 'go',
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      const assistant = res.messagesToAppend[1]
      expect(assistant.role === 'assistant' && assistant.content).toEqual([{ type: 'text', text: 'half' }])
      expect(assistant.role === 'assistant' && assistant.replayState).toBeUndefined()
    }

    const llmStop: AssistantLlmLike = {
      stream: () => chunksOf([
        { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } },
        { type: 'block-end', index: 1, block: { type: 'text', text: 'final' } },
        { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'c2', name: 'assistant_list_sessions', arguments: '{}' } },
        { type: 'finish', reason: { kind: 'stop' }, replayState: { response: {}, blocks: [{}, {}, {}] } },
      ]),
    }
    const runner2 = new AssistantNativeRunner({ getLlm: () => llmStop, executeTool: async () => ({ text: '{}', isError: false }) })
    const res2 = await runner2.run({
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'gpt-5' } },
      history: [],
      text: 'go',
      signal: new AbortController().signal,
    })
    expect(res2.ok).toBe(true)
    if (res2.ok) {
      const assistant = res2.messagesToAppend[1]
      expect(assistant.role === 'assistant' && assistant.content).toEqual([{ type: 'text', text: 'final' }])
      expect(assistant.role === 'assistant' && assistant.replayState).toBeUndefined()
    }
  })

  it('saves image attachments only once across fallback attempts', async () => {
    const saveImage = vi.fn(async () => ({ attachmentId: 'att-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }))
    const llm: AssistantLlmLike = {
      resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }),
      stream: opts => {
        if (opts.model === 'first') return chunksOf([{ type: 'finish', reason: { kind: 'error', failure: { message: 'err' } } }])
        return chunksOf([{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }])
      },
    }
    const runner = new AssistantNativeRunner({
      getLlm: () => llm,
      getAttachments: () => ({ saveImage }),
      executeTool: async () => ({ text: '{}', isError: false }),
    })
    const res = await runner.run({
      settings: {
        ...DEFAULT_ASSISTANT_SETTINGS,
        channel: 'native',
        nativeModel: { provider: 'openai', model: 'first' },
        nativeFallbacks: [{ provider: 'openai', model: 'second' }],
      },
      history: [],
      text: 'img',
      attachments: [{ kind: 'image', name: 'a.png', mimeType: 'image/png', bytes: 3, data: Buffer.from('png').toString('base64') }],
      signal: new AbortController().signal,
    })
    expect(res.ok).toBe(true)
    expect(saveImage).toHaveBeenCalledTimes(1)
  })
})

describe('AssistantService dual-channel routing', () => {
  it('defaults to the native channel when settings omit channel', async () => {
    const dir = makeTempDir()
    const settings: AssistantSettings = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      nativeModel: { provider: 'openai', model: 'gpt-5' },
    }
    expect(settings.channel).toBeUndefined()
    const llm: AssistantLlmLike = {
      stream: () => chunksOf([
        { type: 'text-delta', index: 0, text: 'Default native reply' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    }
    const nativePort = new AssistantNativePort({
      runner: new AssistantNativeRunner({ getLlm: () => llm, executeTool: async () => ({ text: '{}', isError: false }) }),
      historyStore: new AssistantNativeHistoryStore(join(dir, 'assistant-native-history.json')),
      getSettings: () => settings,
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    const svc = new AssistantService({
      port: makeStubAcpPort(),
      bindingStore: new AssistantBindingStore(join(dir, 'assistant-bindings.json')),
      getSettings: () => settings,
      native: nativePort,
    })
    expect(svc.getBindingView()).toMatchObject({ state: 'ready', channel: 'native', provider: 'openai', model: 'gpt-5' })
    expect((await svc.sendPrompt('hi')).ok).toBe(true)
    await vi.waitFor(() => {
      expect(svc.getMessages().map(m => m.text)).toEqual(['hi', 'Default native reply'])
    })
  })

  it('routes native prompts, persists across restart, and clears native history on switch to acp', async () => {
    const dir = makeTempDir()
    const historyFile = join(dir, 'native-history.json')
    const bindingFile = join(dir, 'bindings.json')
    let settings: AssistantSettings = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      channel: 'native',
      nativeModel: { provider: 'openai', model: 'gpt-5' },
    }
    const makeService = () => {
      const llm: AssistantLlmLike = {
        stream: () => chunksOf([
          { type: 'text-delta', index: 0, text: 'Native reply' },
          { type: 'finish', reason: { kind: 'stop' } },
        ]),
      }
      const nativePort = new AssistantNativePort({
        runner: new AssistantNativeRunner({ getLlm: () => llm, executeTool: async () => ({ text: '{}', isError: false }) }),
        historyStore: new AssistantNativeHistoryStore(historyFile),
        getSettings: () => settings,
        onBindingChange: () => {},
        onMessagesChange: () => {},
      })
      return new AssistantService({
        port: makeStubAcpPort(),
        bindingStore: new AssistantBindingStore(bindingFile),
        getSettings: () => settings,
        native: nativePort,
      })
    }

    const svc1 = makeService()
    expect(svc1.getBindingView()).toMatchObject({ state: 'ready', channel: 'native', provider: 'openai', model: 'gpt-5' })
    const res = await svc1.sendPrompt('Hello native')
    expect(res.ok).toBe(true)
    await vi.waitFor(() => {
      expect(svc1.getMessages().map(m => m.text)).toEqual(['Hello native', 'Native reply'])
    })

    // Recreate service to verify restart persistence.
    const svc2 = makeService()
    expect(svc2.getMessages().map(m => m.text)).toEqual(['Hello native', 'Native reply'])

    // Switching channel from native -> acp clears native history per A2.
    settings = { ...settings, channel: 'acp' }
    svc2.syncSettings()
    settings = { ...settings, channel: 'native' }
    svc2.syncSettings()
    expect(svc2.getMessages()).toEqual([])
  })

  it('delivers task notices through an automated native turn without a synthetic user bubble', async () => {
    const dir = makeTempDir()
    const historyFile = join(dir, 'assistant-native-history.json')
    let settings: AssistantSettings = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      channel: 'native',
      nativeModel: { provider: 'openai', model: 'gpt-5' },
    }
    const seenMessages: unknown[][] = []
    const llm: AssistantLlmLike = {
      stream: options => {
        seenMessages.push(options.messages)
        return chunksOf([
          { type: 'text-delta', index: 0, text: 'Task done, report follows' },
          { type: 'finish', reason: { kind: 'stop' } },
        ])
      },
    }
    const nativePort = new AssistantNativePort({
      runner: new AssistantNativeRunner({ getLlm: () => llm, executeTool: async () => ({ text: '{}', isError: false }) }),
      historyStore: new AssistantNativeHistoryStore(historyFile),
      getSettings: () => settings,
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    const svc = new AssistantService({
      port: makeStubAcpPort(),
      bindingStore: new AssistantBindingStore(join(dir, 'assistant-bindings.json')),
      getSettings: () => settings,
      native: nativePort,
    })
    svc.noteTaskNotice('Project task "Release" finished', 'done')
    expect(svc.getMessages().at(-1)).toMatchObject({ kind: 'notice', text: 'Project task "Release" finished' })
    await vi.waitFor(() => {
      expect(svc.getMessages().map(m => m.text)).toEqual(['Project task "Release" finished', 'Task done, report follows'])
    })
    expect(svc.getMessages().every(msg => msg.role === 'assistant')).toBe(true)
    const modelInput = JSON.stringify(seenMessages[0] ?? [])
    expect(modelInput).toContain('<task-notice>')
    expect(JSON.stringify(seenMessages[0] ?? [])).toContain('Project task \\"Release\\" finished')
  })

  it('preserves in-memory native messages when historyStore.clear fails during reset', () => {
    const dir = makeTempDir()
    const historyStore = new AssistantNativeHistoryStore(join(dir, 'h.json'))
    historyStore.save({
      llmMessages: [{ role: 'user', content: [{ type: 'text', text: 'keep me' }] }],
      uiMessages: [{ id: 'u1', role: 'user', text: 'keep me', createdAt: 1, status: 'done' }],
    })
    vi.spyOn(historyStore, 'clear').mockReturnValue({ ok: false, error: 'persist_failed', message: 'disk read-only' })
    const port = new AssistantNativePort({
      runner: new AssistantNativeRunner({ getLlm: () => undefined, executeTool: async () => ({ text: '{}', isError: false }) }),
      historyStore,
      getSettings: () => ({ ...DEFAULT_ASSISTANT_SETTINGS, channel: 'native', nativeModel: { provider: 'openai', model: 'gpt-5' } }),
      onBindingChange: () => {},
      onMessagesChange: () => {},
    })
    expect(port.getMessages()).toHaveLength(1)
    const res = port.reset()
    expect(res.ok).toBe(false)
    expect(port.getMessages()).toHaveLength(1)
    expect(port.getBindingView().state).toBe('error')
  })
})

describe('AssistantTaskTracker native dispatch (A3)', () => {
  it('creates native sessions with preset + model selection and settles on turn/end', async () => {
    const dir = makeTempDir()
    const createdArgs: Array<{ workspaceId?: string; agentPreset?: string }> = []
    const controller: HostSessionControllerLike = {
      create: async req => {
        createdArgs.push(req)
        return { sessionId: 'native-s1', agentPreset: req.agentPreset }
      },
      rename: async () => {},
      prompt: async () => {},
    }
    const selectNativeModel = vi.fn(async () => {})
    const bindChatAgent = vi.fn()
    const settled = vi.fn()
    const tracker = new AssistantTaskTracker({
      filePath: join(dir, 'tasks.json'),
      getSessionController: () => controller,
      listWorkspaces: () => [{ id: 'ws-1', title: 'Repo', path: '/repo' }],
      getDefaultWorkspaceId: () => 'ws-1',
      getDefaultAgentId: () => undefined,
      getDispatchSettings: () => ({
        defaultRoleId: 'auditor',
        roles: [{
          id: 'auditor',
          name: 'Auditor',
          primary: { channel: 'native', agentPreset: 'ptc', model: { provider: 'openai', model: 'gpt-5' }, effort: 'high' },
        }],
      }),
      hasAgent: () => false,
      bindChatAgent,
      selectNativeModel,
      onTaskSettled: settled,
    })

    const res = await tracker.dispatch({ task: 'Audit deps', roleId: 'auditor' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(createdArgs).toEqual([{ workspaceId: 'ws-1', agentPreset: 'ptc' }])
    expect(bindChatAgent).not.toHaveBeenCalled()
    expect(selectNativeModel).toHaveBeenCalledWith('native-s1', { provider: 'openai', model: 'gpt-5' }, 'high')
    expect(res.task.channel).toBe('native')
    expect(res.task.agentPreset).toBe('ptc')
    expect(res.task.provider).toBe('openai')
    expect(res.task.model).toBe('gpt-5')
    expect(tracker.noteTurnEnd('native-s1', 'finished', 'All clean')).toBe(true)
    expect(settled).toHaveBeenCalledTimes(1)
  })
})
