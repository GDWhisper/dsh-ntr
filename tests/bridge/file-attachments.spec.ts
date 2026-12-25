import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AcpLlmAdapter, BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { GenerateMessage, StreamChunk } from '../../src/protocol.ts'
import { def } from './harness.ts'

function createPromptEchoScript(embeddedContext: boolean): string {
  return [
    '(async () => {',
    "  const { agent, methods, ndJsonStream, PROTOCOL_VERSION } = await import('@agentclientprotocol/sdk')",
    "  const { Writable, Readable } = require('node:stream')",
    "  agent({ name: 'file-echo-fake' })",
    '    .onRequest(methods.agent.initialize, () => ({',
    '      protocolVersion: PROTOCOL_VERSION,',
    `      agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: ${embeddedContext} } },`,
    '      authMethods: [],',
    '    }))',
    "    .onRequest(methods.agent.session.new, () => ({ sessionId: 'file-echo-1' }))",
    '    .onRequest(methods.agent.session.prompt, async ctx => {',
    '      const send = update => ctx.client.notify(methods.client.session.update, { sessionId: ctx.params.sessionId, update })',
    "      await send({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: JSON.stringify(ctx.params.prompt) } })",
    "      return { stopReason: 'end_turn' }",
    '    })',
    '    .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))',
    '})()',
  ].join('\n')
}

async function runTurn(adapter: AcpLlmAdapter, model: string, sessionId: string, messages: GenerateMessage[]): Promise<string> {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream({ provider: 'acp', model, sessionId, messages })) {
    chunks.push(chunk)
  }
  const err = chunks.find(c => c.type === 'finish' && c.reason.kind === 'error')
  if (err && err.type === 'finish' && err.reason.kind === 'error') {
    throw new Error(`unexpected turn error: ${err.reason.failure.code}: ${err.reason.failure.message}`)
  }
  return chunks
    .filter((c): c is Extract<StreamChunk, { type: 'text-delta' }> => c.type === 'text-delta')
    .map(c => c.text)
    .join('')
}

describe('non-image file attachments end-to-end (real mock ACP child)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-files-'))
  const notePath = join(dir, 'notes.md')
  const pdfPath = join(dir, 'report.pdf')
  const noteText = '# Title\nhello from attachment\n'
  writeFileSync(notePath, noteText, 'utf8')
  writeFileSync(pdfPath, Buffer.from('%PDF-1.4\nfake pdf bytes'))

  const filesByName = new Map([
    ['notes.md', notePath],
    ['report.pdf', pdfPath],
  ])
  const attachmentStore = {
    fileHostPath: (ref: { name?: string }) => (ref?.name ? filesByName.get(ref.name) : undefined),
  }

  const hub = new EventHub()
  const manager = new BridgeManager([
    {
      ...def,
      id: 'embed-yes',
      args: ['-e', createPromptEchoScript(true)],
      cwd: process.cwd(),
      allowedCwdRoots: [process.cwd(), dir],
    },
    {
      ...def,
      id: 'embed-no',
      args: ['-e', createPromptEchoScript(false)],
      cwd: process.cwd(),
      allowedCwdRoots: [process.cwd(), dir],
    },
  ], hub, 500)
  manager.setAttachmentResolver(attachmentStore)
  const adapter = new AcpLlmAdapter(manager)

  afterAll(async () => {
    await manager.shutdownAll()
    rmSync(dir, { recursive: true, force: true })
  })

  it('sends embedded resource for small UTF-8 text and path fallback for binary when embeddedContext is declared', async () => {
    const raw = await runTurn(adapter, 'embed-yes', 'dsh-file-yes', [{
      role: 'user',
      source: { kind: 'user' },
      content: [
        { type: 'text', text: 'summarize these' },
        { type: 'file', attachment: { attachmentId: 'sha256:aaaa', name: 'notes.md', bytes: Buffer.byteLength(noteText) } },
        { type: 'file', attachment: { attachmentId: 'sha256:bbbb', name: 'report.pdf', bytes: 24 } },
      ] as never,
    }])

    const prompt = JSON.parse(raw) as Array<Record<string, unknown>>
    expect(prompt).toHaveLength(3)
    expect(prompt[0]).toEqual({ type: 'text', text: 'summarize these' })
    expect(prompt[1]).toMatchObject({
      type: 'resource',
      resource: { mimeType: 'text/markdown', text: noteText },
    })
    expect(String((prompt[1].resource as { uri: string }).uri)).toContain('notes.md')
    expect(prompt[2]).toEqual({
      type: 'text',
      text: `[Attached file: report.pdf (24 B)]\nPath: ${pdfPath}`,
    })
  })

  it('falls back to original filename and host path without dropping or rejecting when embeddedContext is false', async () => {
    const raw = await runTurn(adapter, 'embed-no', 'dsh-file-no', [{
      role: 'user',
      source: { kind: 'user' },
      content: [
        { type: 'file', attachment: { attachmentId: 'sha256:cccc', name: 'notes.md', bytes: Buffer.byteLength(noteText) } },
      ] as never,
    }])

    const prompt = JSON.parse(raw) as Array<Record<string, unknown>>
    expect(prompt).toEqual([{
      type: 'text',
      text: `[Attached file: notes.md (${Buffer.byteLength(noteText)} B)]\nPath: ${notePath}`,
    }])
  })

  it('handles real dsh-llm projected fileHandleText end-to-end on both embeddedContext=true and false', async () => {
    const handle = `[File "notes.md" (${Buffer.byteLength(noteText)} bytes, sha256:12345678): verbatim read-only copy saved at ${JSON.stringify(notePath)}. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it.]`

    const rawYes = await runTurn(adapter, 'embed-yes', 'dsh-file-handle-yes', [{
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: handle }],
    }])
    const promptYes = JSON.parse(rawYes) as Array<Record<string, unknown>>
    expect(promptYes).toHaveLength(1)
    expect(promptYes[0]).toMatchObject({
      type: 'resource',
      resource: { mimeType: 'text/markdown', text: noteText },
    })

    const rawNo = await runTurn(adapter, 'embed-no', 'dsh-file-handle-no', [{
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: handle }],
    }])
    const promptNo = JSON.parse(rawNo) as Array<Record<string, unknown>>
    expect(promptNo).toEqual([{ type: 'text', text: handle }])
  })
})
