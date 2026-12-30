import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { type AcpAgentDef, type StreamChunk } from '../../src/protocol.ts'
import { dispatchRpc, EventHub } from '../../src/impl.ts'
import { def, isolateStateDir, MOCK, settleTranscript } from './harness.ts'

function echoTextOf(transcript: unknown): string {
  return (transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries
    .filter(e => e.update.sessionUpdate === 'agent_message_chunk')
    .map(e => String((e.update.content as { text?: string }).text ?? ''))
    .join('')
}

describe('image input transmission and capability validation (isolated manager)', () => {
  const imageRoot = mkdtempSync(join(tmpdir(), 'dsh-ntr-image-'))
  afterAll(() => {
    try {
      rmSync(imageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {}
  })

  const imageHub = new EventHub()
  const noImageDef: AcpAgentDef = {
    ...def,
    id: 'noimage',
    env: { ...def.env, MOCK_IMAGE: '0' },
  }
  const imageDef: AcpAgentDef = {
    ...def,
    id: 'hasimage',
    env: { ...def.env, MOCK_IMAGE: '1' },
  }

  it('intercepts prompt with image when agent does not support images', async () => {
    const gm = new BridgeManager([noImageDef], imageHub, 500, join(imageRoot, 'noimage-agents.json'))
    try {
      gm.bindChatAgent('dsh-noimage-sess', 'noimage')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'noimage',
        sessionId: 'dsh-noimage-sess',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'describe this' },
              { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
            ],
          },
        ],
      } as never)) {
        chunks.push(chunk)
      }

      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish).toBeDefined()
      expect(finish?.reason).toMatchObject({
        kind: 'error',
        failure: {
          code: 'image_unsupported',
          message: expect.stringContaining('does not support image input'),
        },
      })
      // Provisional first turn lock is rolled back
      expect(gm.lockedAgentFor('dsh-noimage-sess')).toBeUndefined()
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('transmits image and text blocks when agent supports images', async () => {
    const gm = new BridgeManager([imageDef], imageHub, 500, join(imageRoot, 'image-agents.json'))
    try {
      gm.bindChatAgent('dsh-hasimage-sess', 'hasimage')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'hasimage',
        sessionId: 'dsh-hasimage-sess',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'check image' },
              { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
            ],
          },
        ],
      } as never)) {
        chunks.push(chunk)
      }

      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish).toBeDefined()
      expect(finish?.reason.kind).toBe('stop')

      const acpSessionId = gm.chatSessions('dsh-hasimage-sess')[0]?.sessionId
      expect(acpSessionId).toBeDefined()
      await settleTranscript(gm, acpSessionId!)
      const transcript = await dispatchRpc(gm, 'transcript/get', { sessionId: acpSessionId })
      expect(transcript.ok).toBe(true)
      const echoedText = ((transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries)
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      expect(echoedText).toContain('images=1')
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('transmits image-only message (no text blocks) when agent supports images', async () => {
    const gm = new BridgeManager([imageDef], imageHub, 500, join(imageRoot, 'imageonly-agents.json'))
    try {
      gm.bindChatAgent('dsh-imgonly-sess', 'hasimage')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'hasimage',
        sessionId: 'dsh-imgonly-sess',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
            ],
          },
        ],
      } as never)) {
        chunks.push(chunk)
      }

      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish).toBeDefined()
      expect(finish?.reason.kind).toBe('stop')

      const acpSessionId = gm.chatSessions('dsh-imgonly-sess')[0]?.sessionId
      expect(acpSessionId).toBeDefined()
      await settleTranscript(gm, acpSessionId!)
      const transcript = await dispatchRpc(gm, 'transcript/get', { sessionId: acpSessionId })
      expect(transcript.ok).toBe(true)
      const echoedText = ((transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries)
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      expect(echoedText).toContain('images=1')
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('AgentBridge.runPrompt throws image_unsupported directly if agent lacks capability', async () => {
    const gm = new BridgeManager([noImageDef], imageHub, 500, join(imageRoot, 'direct-agents.json'))
    try {
      const { sessionId } = await gm.startSession('noimage', undefined)
      const located = await gm.locateOrResume(sessionId)
      await expect(
        located.bridge.runPrompt(
          located.session,
          [
            { type: 'text', text: 'hello' },
            { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
          ],
          'turn-direct-1',
          located.session.turnSeq,
        ),
      ).rejects.toMatchObject({
        code: 'image_unsupported',
        message: expect.stringContaining('does not support image input'),
      })
      await expect(
        located.bridge.runPrompt(located.session, [], 'turn-direct-empty', located.session.turnSeq),
      ).rejects.toMatchObject({
        code: 'empty_prompt',
      })
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('BridgeManager.prompt supports ContentBlock[] directly and rejects when unsupported', async () => {
    const gmNo = new BridgeManager([noImageDef], imageHub, 500, join(imageRoot, 'gm-no-agents.json'))
    const gmYes = new BridgeManager([imageDef], imageHub, 500, join(imageRoot, 'gm-yes-agents.json'))
    try {
      const sNo = await gmNo.startSession('noimage', undefined)
      await expect(
        gmNo.prompt(sNo.sessionId, [
          { type: 'text', text: 'describe' },
          { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
        ]),
      ).rejects.toMatchObject({
        code: 'image_unsupported',
        message: expect.stringContaining('does not support image input'),
      })

      const sYes = await gmYes.startSession('hasimage', undefined)
      const res = await gmYes.prompt(sYes.sessionId, [
        { type: 'text', text: 'describe' },
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
      ])
      expect(res.turnId).toBeDefined()
      await settleTranscript(gmYes, sYes.sessionId)
      const transcript = await dispatchRpc(gmYes, 'transcript/get', { sessionId: sYes.sessionId })
      expect(transcript.ok).toBe(true)
      const echoedText = ((transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries)
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      expect(echoedText).toContain('images=1')
      await expect(gmYes.prompt(sYes.sessionId, [])).rejects.toMatchObject({
        code: 'empty_prompt',
      })
    } finally {
      await gmNo.shutdownAll()
      await gmYes.shutdownAll()
    }
  }, 30_000)

  it('resolves relative image file path against conversation workspace root', async () => {
    const workDir = mkdtempSync(join(imageRoot, 'work-'))
    writeFileSync(join(workDir, 'chart.png'), 'png-bytes-data')
    const gm = new BridgeManager([imageDef], imageHub, 500, join(imageRoot, 'rel-agents.json'))
    try {
      gm.setSessionWorkspaceResolver(sId => (sId === 'dsh-work-sess' ? { workspaceRoot: workDir } : undefined))
      gm.bindChatAgent('dsh-work-sess', 'hasimage')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'hasimage',
        sessionId: 'dsh-work-sess',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'check chart' },
              { type: 'image', path: './chart.png' },
            ],
          },
        ],
      } as never)) {
        chunks.push(chunk)
      }
      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish).toBeDefined()
      expect(finish?.reason.kind).toBe('stop')

      const acpSessionId = gm.chatSessions('dsh-work-sess')[0]?.sessionId
      expect(acpSessionId).toBeDefined()
      await settleTranscript(gm, acpSessionId!)
      const transcript = await dispatchRpc(gm, 'transcript/get', { sessionId: acpSessionId })
      expect(transcript.ok).toBe(true)
      const echoedText = ((transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries)
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      expect(echoedText).toContain('images=1')
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('resolves attachments through an attachment resolver class with prototype methods', async () => {
    class MockAttachmentService {
      getAttachment(id: string) {
        if (id === 'service-att-1') {
          return { data: 'data:image/png;base64,cHJvdG9pbWFnZQ==' }
        }
        return undefined
      }
    }
    const gm = new BridgeManager([imageDef], imageHub, 500, join(imageRoot, 'proto-agents.json'))
    try {
      gm.setAttachmentResolver(new MockAttachmentService())
      gm.bindChatAgent('dsh-proto-sess', 'hasimage')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'hasimage',
        sessionId: 'dsh-proto-sess',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'describe proto image' },
              { type: 'image', attachmentId: 'service-att-1' },
            ],
          },
        ],
      } as never)) {
        chunks.push(chunk)
      }
      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish?.reason.kind).toBe('stop')

      const acpSessionId = gm.chatSessions('dsh-proto-sess')[0]?.sessionId
      expect(acpSessionId).toBeDefined()
      await settleTranscript(gm, acpSessionId!)
      const transcript = await dispatchRpc(gm, 'transcript/get', { sessionId: acpSessionId })
      expect(transcript.ok).toBe(true)
      const echoedText = ((transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries)
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      expect(echoedText).toContain('images=1')
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('resolves image attachment through a LocalAttachmentStore service requiring this.root and async readImage', async () => {
    const hash = 'ab' + 'd'.repeat(62)
    const objectsDir = join(imageRoot, 'dsh-objects', 'objects', 'ab')
    mkdirSync(objectsDir, { recursive: true })
    writeFileSync(join(objectsDir, hash), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))

    class RealisticAttachmentStore {
      root = join(imageRoot, 'dsh-objects')

      imageHostPath(ref: { attachmentId?: string }) {
        if (!this || this.root !== join(imageRoot, 'dsh-objects')) {
          throw new TypeError("Cannot read properties of undefined (reading 'root')")
        }
        const match = /^sha256:([a-f0-9]{64})$/.exec(String(ref?.attachmentId))
        if (!match) throw new Error('INVALID_ATTACHMENT_REF')
        return join(this.root, 'objects', match[1].slice(0, 2), match[1])
      }

      async readImage(ref: { attachmentId?: string }) {
        if (!this || this.root !== join(imageRoot, 'dsh-objects')) {
          throw new TypeError("Cannot read properties of undefined (reading 'root')")
        }
        throw new Error('ATTACHMENT_NOT_FOUND')
      }
    }

    const gm = new BridgeManager([imageDef], imageHub, 500, join(imageRoot, 'realstore-agents.json'))
    try {
      gm.setAttachmentResolver(new RealisticAttachmentStore())
      gm.bindChatAgent('dsh-realstore-sess', 'hasimage')

      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'hasimage',
        sessionId: 'dsh-realstore-sess',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'describe this attached screenshot' },
              {
                type: 'image',
                attachment: {
                  attachmentId: `sha256:${hash}`,
                  mediaType: 'image/png',
                },
              },
            ],
          },
        ],
      } as never)) {
        chunks.push(chunk)
      }

      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish?.reason.kind).toBe('stop')

      const acpSessionId = gm.chatSessions('dsh-realstore-sess')[0]?.sessionId
      expect(acpSessionId).toBeDefined()
      await settleTranscript(gm, acpSessionId!)
      const transcript = await dispatchRpc(gm, 'transcript/get', { sessionId: acpSessionId })
      expect(transcript.ok).toBe(true)
      const echoedText = ((transcript as { value: { entries: Array<{ update: Record<string, unknown> }> } }).value.entries)
        .filter(entry => entry.update.sessionUpdate === 'agent_message_chunk')
        .map(entry => String((entry.update.content as { text?: string }).text ?? ''))
        .join('')
      expect(echoedText).toContain('images=1')
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)

  it('handles concurrent mixed image and text requests across different agents without interference', async () => {
    const gm = new BridgeManager([noImageDef, imageDef], imageHub, 500, join(imageRoot, 'concurrent-agents.json'))
    try {
      gm.bindChatAgent('dsh-conc-img-yes', 'hasimage')
      gm.bindChatAgent('dsh-conc-img-no', 'noimage')
      gm.bindChatAgent('dsh-conc-txt-no', 'noimage')

      const runTurn = async (sessionId: string, model: string, content: Array<{ type: string; [k: string]: unknown }>) => {
        const chunks: StreamChunk[] = []
        for await (const chunk of gm.streamPrompt({
          model,
          sessionId,
          messages: [{ role: 'user', content }],
        } as never)) {
          chunks.push(chunk)
        }
        return chunks
      }

      const [resImgYes, resImgNo, resTxtNo] = await Promise.all([
        runTurn('dsh-conc-img-yes', 'hasimage', [
          { type: 'text', text: 'image prompt' },
          { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
        ]),
        runTurn('dsh-conc-img-no', 'noimage', [
          { type: 'text', text: 'unsupported image prompt' },
          { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
        ]),
        runTurn('dsh-conc-txt-no', 'noimage', [
          { type: 'text', text: 'plain text only' },
        ]),
      ])

      expect(resImgYes.find(c => c.type === 'finish')?.reason.kind).toBe('stop')
      expect(resImgNo.find(c => c.type === 'finish')?.reason).toMatchObject({
        kind: 'error',
        failure: { code: 'image_unsupported' },
      })
      expect(resTxtNo.find(c => c.type === 'finish')?.reason.kind).toBe('stop')
    } finally {
      await gm.shutdownAll()
    }
  }, 45_000)

  it('bridges Doubao images via local path references on chat and /acp prompt faces', async () => {
    const restoreStateDir = isolateStateDir()
    const stateDir = process.env.DSH_NTR_STATE_DIR!
    const shimDir = join(imageRoot, 'doubao-shim')
    mkdirSync(shimDir, { recursive: true })
    const shim = join(shimDir, process.platform === 'win32' ? 'doubao.cmd' : 'doubao')
    writeFileSync(shim, process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${MOCK}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${MOCK}" "$@"\n`)
    chmodSync(shim, 0o755)
    const promptLog = join(imageRoot, 'doubao-prompts.log')
    const doubaoDef: AcpAgentDef = {
      ...def,
      id: 'doubao-renamed',
      command: shim,
      args: [],
      env: { ...def.env, MOCK_IMAGE: '0', MOCK_PROMPT_LOG: promptLog },
    }
    const gm = new BridgeManager([doubaoDef], new EventHub(), 500, join(imageRoot, 'doubao-agents.json'))
    try {
      gm.bindChatAgent('dsh-doubao-img', 'doubao-renamed')
      const pngB64 = Buffer.from('doubao-bridge-image-bytes').toString('base64')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'doubao-renamed',
        sessionId: 'dsh-doubao-img',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'describe the screenshot' },
            { type: 'image', data: pngB64, mimeType: 'image/png' },
          ],
        }],
      } as never)) {
        chunks.push(chunk)
      }
      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish?.reason.kind).toBe('stop')

      const acpSessionId = gm.chatSessions('dsh-doubao-img')[0]?.sessionId
      expect(acpSessionId).toBeDefined()
      await settleTranscript(gm, acpSessionId!)

      const s = await gm.startSession('doubao-renamed', undefined)
      await gm.prompt(s.sessionId, [{ type: 'image', data: pngB64, mimeType: 'image/png' }])
      await settleTranscript(gm, s.sessionId)

      const logText = readFileSync(promptLog, 'utf8').trim()
      const lines = logText.split(/\r?\n/)
      expect(lines.length).toBeGreaterThanOrEqual(2)
      expect(lines[0]).toContain('describe the screenshot')
      expect(lines[0]).toContain('[Attached image: ')
      expect(lines[0]).toContain(']\\nPath: ')
      expect(lines[1]).toContain('[Attached image: ')

      const cacheDir = join(stateDir, 'doubao-images')
      const cachedFile = join(cacheDir, readdirSync(cacheDir).find(name => name.endsWith('.png')) ?? '')
      expect(readFileSync(cachedFile).toString('base64')).toBe(pngB64)

      const transcripts = await Promise.all([acpSessionId!, s.sessionId].map(id => dispatchRpc(gm, 'transcript/get', { sessionId: id })))
      for (const t of transcripts) {
        const echoed = echoTextOf(t)
        expect(echoed).not.toMatch(/images=\d+/)
      }
      expect(echoTextOf(transcripts[0])).toContain('[Attached image:')
      expect(echoTextOf(transcripts[0])).toContain('describe the screenshot')
    } finally {
      await gm.shutdownAll()
      restoreStateDir()
    }
  }, 30_000)

  it('does not fire session/prompt when cancelled while a Doubao remote image is materializing', async () => {
    const restoreStateDir = isolateStateDir()
    const shimDir = join(imageRoot, 'doubao-cancel-shim')
    mkdirSync(shimDir, { recursive: true })
    const shim = join(shimDir, process.platform === 'win32' ? 'doubao.cmd' : 'doubao')
    writeFileSync(shim, process.platform === 'win32'
      ? `@echo off
"${process.execPath}" "${MOCK}" %*
`
      : `#!/bin/sh
exec "${process.execPath}" "${MOCK}" "$@"
`)
    chmodSync(shim, 0o755)
    const promptLog = join(imageRoot, 'doubao-cancel-prompts.log')
    const doubaoDef: AcpAgentDef = {
      ...def,
      id: 'doubao-cancel',
      command: shim,
      args: [],
      env: { ...def.env, MOCK_IMAGE: '0', MOCK_PROMPT_LOG: promptLog },
    }
    const gm = new BridgeManager([doubaoDef], new EventHub(), 500, join(imageRoot, 'doubao-cancel-agents.json'))
    let releaseFetch: (() => void) | undefined
    let markStarted!: () => void
    const fetchStarted = new Promise<void>(r => { markStarted = r })
    const fetchGate = new Promise<void>(r => { releaseFetch = r })
    vi.stubGlobal('fetch', (async () => {
      markStarted()
      await fetchGate
      return new Response(Buffer.from('fetched-image-bytes'), { status: 200, headers: { 'content-type': 'image/png' } })
    }) as never)
    try {
      const { sessionId } = await gm.startSession('doubao-cancel', undefined)
      const located = await gm.locateOrResume(sessionId)
      const turnGen = located.session.turnSeq
      const pending = located.bridge.runPrompt(
        located.session,
        [{ type: 'image', data: '', mimeType: 'image/png', uri: 'https://example.com/slow.png' }],
        'turn-doubao-cancel',
        turnGen,
      )
      await fetchStarted
      await located.bridge.cancel(located.session)
      releaseFetch?.()
      await expect(pending).resolves.toEqual({ stopReason: 'cancelled' })
      located.session.turnSeq += 1
      expect(existsSync(promptLog)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
      await gm.shutdownAll()
      restoreStateDir()
    }
  }, 30_000)

  it('still rejects image input for an agent merely NAMED doubao when command is not doubao', async () => {
    const namedDoubaoNoBin: AcpAgentDef = {
      ...def,
      id: 'doubao',
      env: { ...def.env, MOCK_IMAGE: '0' },
    }
    const gm = new BridgeManager([namedDoubaoNoBin], new EventHub(), 500, join(imageRoot, 'named-doubao-agents.json'))
    try {
      gm.bindChatAgent('dsh-named-doubao', 'doubao')
      const chunks: StreamChunk[] = []
      for await (const chunk of gm.streamPrompt({
        model: 'doubao',
        sessionId: 'dsh-named-doubao',
        messages: [{ role: 'user', content: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }] }],
      } as never)) {
        chunks.push(chunk)
      }
      const finish = chunks.find(c => c.type === 'finish') as Extract<StreamChunk, { type: 'finish' }> | undefined
      expect(finish?.reason).toMatchObject({ kind: 'error', failure: { code: 'image_unsupported' } })
    } finally {
      await gm.shutdownAll()
    }
  }, 30_000)
})
