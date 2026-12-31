import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ASSISTANT_MEDIA_ROUTE_PATH,
  ASSISTANT_REASONING_MAX_CHARS,
  ASSISTANT_TOOL_CALLS_MAX,
  type AssistantChatMessage,
} from '../src/protocol/assistant.ts'
import {
  parseAssistantUiMessage,
  trimAssistantUiMessagesToBudget,
} from '../src/protocol/assistant-message-parts.ts'
import { applyAcpSessionUpdate } from '../src/bridge/assistant-message-fold.ts'
import { AssistantMediaStore, registerAssistantMediaRoute } from '../src/bridge/assistant-media-store.ts'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-asst-media-'))
  tempDirs.push(dir)
  return dir
}

describe('Phase 3 assistant message parts protocol and folding', () => {
  it('sanitizes persisted messages, converts interrupted running tools to cancelled, and rejects unsafe thumbnailUrls', () => {
    const parsed = parseAssistantUiMessage({
      id: 'a-1',
      role: 'assistant',
      text: 'partial',
      createdAt: 1000,
      status: 'streaming',
      kind: 'notice',
      reasoning: 'x'.repeat(ASSISTANT_REASONING_MAX_CHARS + 50),
      errorCode: 'rate_limit',
      errorMessage: 'too fast',
      attachments: [
        { kind: 'image', name: 'ok.png', mimeType: 'image/png', bytes: 10, thumbnailUrl: `${ASSISTANT_MEDIA_ROUTE_PATH}?id=AbCdEfGhIjKlMnOpQrSt` },
        { kind: 'image', name: 'bad.png', mimeType: 'image/png', bytes: 10, thumbnailUrl: 'javascript:alert(1)' },
      ],
      toolCalls: [
        { id: 't1', title: 'Read', status: 'running', inputSummary: '{"p":"a"}' },
        { id: 't2', title: 'Write', status: 'failed', error: 'ENOENT' },
      ],
    })

    expect(parsed).toBeDefined()
    expect(parsed?.status).toBe('cancelled')
    expect(parsed?.kind).toBe('notice')
    expect(parsed?.reasoning?.length).toBe(ASSISTANT_REASONING_MAX_CHARS)
    expect(parsed?.reasoning?.endsWith('…')).toBe(true)
    expect(parsed?.toolCalls?.[0]?.status).toBe('cancelled')
    expect(parsed?.toolCalls?.[1]?.error).toBe('ENOENT')
    expect(parsed?.attachments?.[0]?.thumbnailUrl).toBe(`${ASSISTANT_MEDIA_ROUTE_PATH}?id=AbCdEfGhIjKlMnOpQrSt`)
    expect(parsed?.attachments?.[1]?.thumbnailUrl).toBeUndefined()
  })

  it('trims oldest messages under total char budget while keeping the latest message', () => {
    const msgs: AssistantChatMessage[] = [
      { id: 'm1', role: 'assistant', text: 'a'.repeat(500), createdAt: 1 },
      { id: 'm2', role: 'assistant', text: 'b'.repeat(500), createdAt: 2 },
      { id: 'm3', role: 'assistant', text: 'c'.repeat(500), createdAt: 3 },
    ]
    const trimmed = trimAssistantUiMessagesToBudget(msgs, 10, 700)
    expect(trimmed.map(m => m.id)).toEqual(['m3'])
    expect(trimAssistantUiMessagesToBudget(msgs, 0, 700)).toEqual([])
    expect(trimAssistantUiMessagesToBudget(msgs, -1, 700)).toEqual([])
    expect(trimAssistantUiMessagesToBudget([], 10, 700)).toEqual([])
  })

  it('folds ACP reasoning, tool calls, diffs, and ignores child session updates', () => {
    const msg: AssistantChatMessage = {
      id: 'a-1',
      role: 'assistant',
      text: '',
      createdAt: 1,
      status: 'streaming',
    }

    expect(applyAcpSessionUpdate(msg, {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: '先检查代码' },
    })).toBe(true)
    expect(msg.reasoning).toBe('先检查代码')
    expect(msg.activity).toBe('thinking')

    // Child updates must be ignored completely.
    expect(applyAcpSessionUpdate(msg, {
      sessionUpdate: 'tool_call',
      toolCallId: 'child-t',
      title: 'Child tool',
      _meta: { 'codebuddy.ai/parentToolCallId': 'parent-1' },
    })).toBe(false)
    expect(msg.toolCalls).toBeUndefined()

    expect(applyAcpSessionUpdate(msg, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      kind: 'edit',
      title: 'Edit foo.ts',
      status: 'in_progress',
      rawInput: { path: 'foo.ts' },
    })).toBe(true)
    expect(msg.activity).toBe('tool')
    expect(msg.activityLabel).toBe('Edit foo.ts')

    expect(applyAcpSessionUpdate(msg, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'completed',
      content: [
        { type: 'diff', path: 'foo.ts', oldText: 'old', newText: 'new' },
        { type: 'content', content: { type: 'text', text: 'applied ok' } },
      ],
    })).toBe(true)
    expect(msg.toolCalls?.[0]?.status).toBe('completed')
    expect(msg.toolCalls?.[0]?.diff).toContain('-old')
    expect(msg.toolCalls?.[0]?.diff).toContain('+new')
    expect(msg.toolCalls?.[0]?.outputSummary).toBe('applied ok')

    const circular: Record<string, unknown> = { label: 'loop' }
    circular.self = circular
    expect(applyAcpSessionUpdate(msg, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-circ',
      status: 'completed',
      content: circular,
    })).toBe(true)
    expect(msg.toolCalls?.find(tc => tc.id === 'tc-circ')?.outputSummary).toBeTruthy()

    // Cap tool call list length.
    for (let i = 0; i < ASSISTANT_TOOL_CALLS_MAX + 5; i++) {
      applyAcpSessionUpdate(msg, {
        sessionUpdate: 'tool_call',
        toolCallId: `cap-${String(i)}`,
        title: `Tool ${String(i)}`,
        status: 'completed',
      })
    }
    expect(msg.toolCalls?.length).toBe(ASSISTANT_TOOL_CALLS_MAX)
  })

  it('stores raster images safely, rejects SVG and traversal IDs, and serves via exact route', async () => {
    const acpDir = makeTempDir()
    const nativeDir = makeTempDir()
    const store = new AssistantMediaStore(acpDir)
    const nativeStore = new AssistantMediaStore(nativeDir)
    const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')

    expect(store.saveImage({ kind: 'image', name: 'evil.svg', mimeType: 'image/svg+xml', bytes: 10, data: pngBase64 })).toBeUndefined()
    // Explicit non-raster MIME must NOT fall through to `.png` filename extension.
    expect(store.saveImage({ kind: 'image', name: 'evil.png', mimeType: 'image/svg+xml', bytes: 10, data: pngBase64 })).toBeUndefined()
    const url = store.saveImage({ kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: 8, data: pngBase64 })
    const nativeUrl = nativeStore.saveImage({ kind: 'image', name: 'nat.png', mimeType: 'image/png', bytes: 8, data: pngBase64 })
    expect(url).toMatch(new RegExp(`^${ASSISTANT_MEDIA_ROUTE_PATH}\\?id=[A-Za-z0-9_-]{16,48}$`))
    expect(nativeUrl).toMatch(new RegExp(`^${ASSISTANT_MEDIA_ROUTE_PATH}\\?id=[A-Za-z0-9_-]{16,48}$`))

    let registered: { kind: string; path: string; auth: string; resource: (req: Request) => Promise<Response> } | undefined
    const fakeCtx = {
      webServer: {
        register: (entry: { kind: string; path: string; auth: string; resource: (req: Request) => Promise<Response> }) => {
          registered = entry
          return () => {}
        },
      },
    }
    registerAssistantMediaRoute(fakeCtx as never, [store, nativeStore])
    expect(registered?.kind).toBe('exact')
    expect(registered?.path).toBe(ASSISTANT_MEDIA_ROUTE_PATH)
    expect(registered?.auth).toBe('required')

    const okRes = await registered!.resource(new Request(`http://localhost${url}`))
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('Content-Type')).toBe('image/png')
    expect(okRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(okRes.headers.get('Cache-Control')).toContain('private')

    const headRes = await registered!.resource(new Request(`http://localhost${nativeUrl}`, { method: 'HEAD' }))
    expect(headRes.status).toBe(200)

    const traversalRes = await registered!.resource(new Request(`http://localhost${ASSISTANT_MEDIA_ROUTE_PATH}?id=../../etc/passwd`))
    expect(traversalRes.status).toBe(404)

    const methodRes = await registered!.resource(new Request(`http://localhost${url}`, { method: 'POST' }))
    expect(methodRes.status).toBe(405)

    // Clearing native channel store must never delete ACP thumbnails.
    nativeStore.clear()
    expect((await registered!.resource(new Request(`http://localhost${nativeUrl}`))).status).toBe(404)
    expect((await registered!.resource(new Request(`http://localhost${url}`))).status).toBe(200)

    store.pruneUnreferenced(new Set())
    expect((await registered!.resource(new Request(`http://localhost${url}`))).status).toBe(404)
  })
})
