import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareAssistantPromptBlocks } from '../src/bridge/assistant-attachments.ts'
import { MAX_EMBEDDED_TEXT_BYTES } from '../src/impl/file-attachments.ts'
import {
  ASSISTANT_ATTACHMENT_MAX_BYTES,
  ASSISTANT_ATTACHMENTS_MAX,
  ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES,
  validateAssistantAttachments,
} from '../src/protocol/assistant.ts'

describe('assistant attachments', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-asst-att-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('validates base64 payloads, bounds, and names', () => {
    const validImg = {
      kind: 'image',
      name: 'shot.png',
      mimeType: 'image/png',
      data: Buffer.from('png-bytes').toString('base64'),
      bytes: 9,
    }
    expect(validateAssistantAttachments(undefined)).toEqual({ ok: true, attachments: [] })
    expect(validateAssistantAttachments([validImg])).toEqual({
      ok: true,
      attachments: [validImg],
    })

    expect(validateAssistantAttachments('bad').ok).toBe(false)
    expect(validateAssistantAttachments([{ ...validImg, data: 'not-base64!!!' }]).ok).toBe(false)
    expect(validateAssistantAttachments([{ ...validImg, kind: 'audio' }]).ok).toBe(false)
    expect(validateAssistantAttachments([{ ...validImg, name: '\n\t' }]).ok).toBe(false)
    expect(validateAssistantAttachments(Array.from({ length: ASSISTANT_ATTACHMENTS_MAX + 1 }, () => validImg)).ok).toBe(false)
    const oversize = Buffer.alloc(ASSISTANT_ATTACHMENT_MAX_BYTES + 1, 1).toString('base64')
    expect(validateAssistantAttachments([{ ...validImg, data: oversize, bytes: ASSISTANT_ATTACHMENT_MAX_BYTES + 1 }]).ok).toBe(false)
  })

  it('converts images to image blocks, saves text files safely with resource blocks, and downgrades binary/large files', () => {
    const imgBytes = Buffer.from('fake-image')
    const txtBytes = Buffer.from('hello assistant\n', 'utf-8')
    const binBytes = Buffer.from([0x00, 0x01, 0x02, 0x03])
    const bigBytes = Buffer.alloc(MAX_EMBEDDED_TEXT_BYTES + 16, 0x61)

    const prepared = prepareAssistantPromptBlocks(
      'Check these',
      [
        { kind: 'image', name: 'snap.png', mimeType: 'image/png', data: imgBytes.toString('base64'), bytes: imgBytes.byteLength },
        { kind: 'file', name: '../../evil/notes.md', mimeType: 'text/markdown', data: txtBytes.toString('base64'), bytes: txtBytes.byteLength },
        { kind: 'file', name: 'blob.bin', data: binBytes.toString('base64'), bytes: binBytes.byteLength },
        { kind: 'file', name: 'big.txt', mimeType: 'text/plain', data: bigBytes.toString('base64'), bytes: bigBytes.byteLength },
      ],
      dir,
      123456,
    )

    expect(prepared.displayText).toBe('Check these')
    expect(prepared.views).toEqual([
      { kind: 'image', name: 'snap.png', mimeType: 'image/png', bytes: imgBytes.byteLength },
      { kind: 'file', name: '../../evil/notes.md', mimeType: 'text/markdown', bytes: txtBytes.byteLength },
      { kind: 'file', name: 'blob.bin', bytes: binBytes.byteLength },
      { kind: 'file', name: 'big.txt', mimeType: 'text/plain', bytes: bigBytes.byteLength },
    ])

    // Image block carries raw base64 directly; views never do.
    expect(prepared.blocks.some(b => b.type === 'image' && b.mimeType === 'image/png' && b.data === imgBytes.toString('base64'))).toBe(true)
    expect(JSON.stringify(prepared.views)).not.toContain(imgBytes.toString('base64'))

    // Small UTF-8 text file is emitted as an embedded ACP resource block and persisted under .attachments/.
    const resBlock = prepared.blocks.find(b => b.type === 'resource') as { type: 'resource'; resource: { uri: string; text: string } } | undefined
    expect(resBlock?.resource.text).toBe('hello assistant\n')
    expect(resBlock?.resource.uri).toContain('.attachments')
    expect(resBlock?.resource.uri).not.toContain('..')

    // Binary and oversized text files are persisted on disk and referenced by path instead of inlined.
    const textBlocks = prepared.blocks.filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    const blobRef = textBlocks.find(b => b.text.includes('blob.bin'))
    const bigRef = textBlocks.find(b => b.text.includes('big.txt'))
    expect(blobRef?.text).toContain('.attachments')
    expect(bigRef?.text).toContain('.attachments')
    const pathMatch = /Path:\s*(.+)$/m.exec(blobRef!.text)
    expect(pathMatch).not.toBeNull()
    expect(readFileSync(pathMatch![1].trim())).toEqual(binBytes)
  })

  it('allows zero-byte files, truncates long UTF-8 names safely, skips known binaries, and rolls back files on cleanup/failure', () => {
    const emptyFile = { kind: 'file' as const, name: '.gitkeep', data: '', bytes: 0 }
    expect(validateAssistantAttachments([emptyFile])).toEqual({ ok: true, attachments: [emptyFile] })

    // Enforce total cross-file byte limit.
    const fourMb = Buffer.alloc(4 * 1024 * 1024, 0x62).toString('base64')
    expect(validateAssistantAttachments([
      { kind: 'file', name: '1.bin', data: fourMb, bytes: 4 * 1024 * 1024 },
      { kind: 'file', name: '2.bin', data: fourMb, bytes: 4 * 1024 * 1024 },
      { kind: 'file', name: '3.bin', data: fourMb, bytes: 4 * 1024 * 1024 },
      { kind: 'file', name: '4.bin', data: Buffer.from('x').toString('base64'), bytes: 1 },
    ])).toMatchObject({ ok: false, message: expect.stringContaining(String(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)) })

    const longCjk = `${'测试'.repeat(80)}.md`
    const bmpBytes = Buffer.from('BM')
    const sqliteBytes = Buffer.from('ascii-only-sqlite-test')
    const prepared = prepareAssistantPromptBlocks(
      '',
      [
        emptyFile,
        { kind: 'file', name: longCjk, mimeType: 'text/markdown', data: Buffer.from('ok').toString('base64'), bytes: 2 },
        { kind: 'file', name: 'local.sqlite', data: sqliteBytes.toString('base64'), bytes: sqliteBytes.byteLength },
        { kind: 'image', name: 'pic.bmp', data: bmpBytes.toString('base64'), bytes: bmpBytes.byteLength },
        { kind: 'image', name: 'param.png', mimeType: 'image/png; charset=utf-8', data: bmpBytes.toString('base64'), bytes: bmpBytes.byteLength },
      ],
      dir,
      987654,
    )

    // Known binary extensions without mimeType must not be inlined as resource blocks.
    expect(prepared.blocks.filter(b => b.type === 'resource')).toHaveLength(1)
    const imgBlocks = prepared.blocks.filter((b): b is { type: 'image'; mimeType: string; data: string } => b.type === 'image')
    expect(imgBlocks.map(b => b.mimeType)).toEqual(['image/bmp', 'image/png'])

    // Long CJK filename stays well below POSIX 255-byte component limit.
    const cjkRes = prepared.blocks.find(b => b.type === 'resource') as { resource: { uri: string } }
    const leaf = decodeURIComponent(cjkRes.resource.uri.split('/').pop() ?? '')
    expect(Buffer.byteLength(leaf, 'utf-8')).toBeLessThanOrEqual(220)
    expect(leaf.endsWith('.md')).toBe(true)

    // cleanup() removes files written to .attachments/.
    const textBlocks = prepared.blocks.filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    const sqlitePath = /Path:\s*(.+)$/m.exec(textBlocks.find(b => b.text.includes('local.sqlite'))!.text)![1].trim()
    expect(existsSync(sqlitePath)).toBe(true)
    prepared.cleanup()
    expect(existsSync(sqlitePath)).toBe(false)

    // Error during preparation when directory path is blocked fails cleanly.
    const blocked = join(dir, 'blocked-ws')
    writeFileSync(blocked, 'not-a-dir', 'utf-8')
    expect(() => prepareAssistantPromptBlocks('', [emptyFile], blocked, 1)).toThrow()
  })
})
