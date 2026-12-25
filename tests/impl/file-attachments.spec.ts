import { describe, expect, it, vi } from 'vitest'
import {
  MAX_EMBEDDED_TEXT_BYTES,
  downgradeUnsupportedResourceBlocks,
  formatFileBytes,
  formatFileReferenceText,
  guessFileMimeType,
  pathToFileUrl,
  prependHandoffToPrompt,
  resolveFileAttachment,
  resolveProjectedFileHandleText,
  resolvePromptContentBlocks,
  selectForwardPrompt,
} from '../../src/impl.ts'

describe('file attachments (hybrid embeddedContext / path fallback)', () => {
  it('resolves a small UTF-8 DSH file attachment using store.fileHostPath with full ref', () => {
    const content = '# Hello\nnotes body\n'
    const buf = Buffer.from(content, 'utf8')
    const receivedRefs: unknown[] = []
    const attachment = {
      attachmentId: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      name: 'notes.md',
      bytes: buf.byteLength,
    }
    const ctx = {
      fileHostPath: (ref: unknown) => {
        receivedRefs.push(ref)
        if (typeof ref === 'object' && ref !== null && 'name' in ref && 'bytes' in ref) {
          return '/dsh/attachments/v1/file-objects/aa/aaaa/notes.md'
        }
        return undefined
      },
      readFile: (p: string) => (p === '/dsh/attachments/v1/file-objects/aa/aaaa/notes.md' ? buf : undefined),
    }

    const picked = selectForwardPrompt([{ role: 'user', content: [{ type: 'file', attachment }] }], ctx)
    expect(receivedRefs[0]).toBe(attachment)
    expect(picked).toEqual({
      kind: 'prompt',
      text: '',
      files: [{
        type: 'file',
        name: 'notes.md',
        attachmentId: attachment.attachmentId,
        bytes: buf.byteLength,
        mimeType: 'text/markdown',
        hostPath: '/dsh/attachments/v1/file-objects/aa/aaaa/notes.md',
        embeddedText: content,
      }],
      content: [{
        type: 'file',
        name: 'notes.md',
        attachmentId: attachment.attachmentId,
        bytes: buf.byteLength,
        mimeType: 'text/markdown',
        hostPath: '/dsh/attachments/v1/file-objects/aa/aaaa/notes.md',
        embeddedText: content,
      }],
    })

    // Agent declaring embeddedContext gets an ACP `resource` block directly.
    expect(resolvePromptContentBlocks(picked.kind === 'prompt' ? picked.content! : [], true)).toEqual([
      {
        type: 'resource',
        resource: {
          uri: 'file:///dsh/attachments/v1/file-objects/aa/aaaa/notes.md',
          mimeType: 'text/markdown',
          text: content,
        },
      },
    ])

    // Agent without embeddedContext gets filename + host path text (never dropped/rejected).
    expect(resolvePromptContentBlocks(picked.kind === 'prompt' ? picked.content! : [], false)).toEqual([
      {
        type: 'text',
        text: `[Attached file: notes.md (${formatFileBytes(buf.byteLength)})]\nPath: /dsh/attachments/v1/file-objects/aa/aaaa/notes.md`,
      },
    ])
  })

  it('prepends filename + host path before embedded resource when stored URI lacks the original filename', () => {
    const file = {
      type: 'file' as const,
      name: 'report.txt',
      bytes: 12,
      mimeType: 'text/plain',
      hostPath: '/dsh/attachments/v1/file-objects/bb/bbbb',
      embeddedText: 'hello world!',
    }
    expect(resolvePromptContentBlocks([file], true)).toEqual([
      {
        type: 'text',
        text: '[Attached file: report.txt (12 B)]\nPath: /dsh/attachments/v1/file-objects/bb/bbbb',
      },
      {
        type: 'resource',
        resource: {
          uri: 'file:///dsh/attachments/v1/file-objects/bb/bbbb',
          mimeType: 'text/plain',
          text: 'hello world!',
        },
      },
    ])
  })

  it('skips reading bytes for binary extensions and oversized files', () => {
    const readFile = vi.fn(() => Buffer.from('should not be read'))
    const ctx = {
      fileHostPath: (ref: { name?: string }) => `/store/${ref.name ?? 'unknown'}`,
      readFile,
      fileSize: (p: string) => (p.endsWith('huge.log') ? MAX_EMBEDDED_TEXT_BYTES + 1 : 1024),
    }

    const pdf = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:1111', name: 'spec.pdf', bytes: 2048 },
    }, ctx)
    const huge = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:2222', name: 'huge.log', bytes: MAX_EMBEDDED_TEXT_BYTES + 1 },
    }, ctx)
    const hugeNoBytes = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:3333', name: 'huge.log' },
    }, ctx)

    expect(readFile).not.toHaveBeenCalled()
    expect(pdf?.embeddedText).toBeUndefined()
    expect(huge?.embeddedText).toBeUndefined()
    expect(hugeNoBytes?.embeddedText).toBeUndefined()

    // Even when embeddedContext is true, binary/oversized files fall back to filename + path.
    expect(resolvePromptContentBlocks([pdf!, huge!], true)).toEqual([
      { type: 'text', text: '[Attached file: spec.pdf (2.0 KB)]\nPath: /store/spec.pdf' },
      { type: 'text', text: `[Attached file: huge.log (${formatFileBytes(MAX_EMBEDDED_TEXT_BYTES + 1)})]\nPath: /store/huge.log` },
    ])
  })

  it('falls back to filename + path when file bytes contain NUL bytes or invalid UTF-8', () => {
    const ctx = {
      fileHostPath: () => '/store/mystery.dat',
      readFile: () => Buffer.from([0x61, 0x00, 0x62]),
    }
    const nulFile = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:4444', name: 'mystery.dat', bytes: 3 },
    }, ctx)
    expect(nulFile?.embeddedText).toBeUndefined()
    expect(resolvePromptContentBlocks([nulFile!], true)).toEqual([
      { type: 'text', text: '[Attached file: mystery.dat (3 B)]\nPath: /store/mystery.dat' },
    ])

    const badUtf8Ctx = {
      fileHostPath: () => '/store/latin1.txt',
      readFile: () => Buffer.from([0xff, 0xfe, 0xfd]),
    }
    const badUtf8 = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:5555', name: 'latin1.txt', bytes: 3 },
    }, badUtf8Ctx)
    expect(badUtf8?.embeddedText).toBeUndefined()
  })

  it('never drops a file attachment when no host path can be resolved', () => {
    const file = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:deadbeef', name: 'orphan.csv', bytes: 512 },
    }, {})
    expect(file).toEqual({
      type: 'file',
      name: 'orphan.csv',
      attachmentId: 'sha256:deadbeef',
      bytes: 512,
      mimeType: 'text/csv',
    })
    expect(resolvePromptContentBlocks([file!], false)).toEqual([
      { type: 'text', text: '[Attached file: orphan.csv (512 B)]\nPath: unavailable (attachmentId: sha256:deadbeef)' },
    ])
  })

  it('preserves file blocks alongside text and advisor relays in selectForwardPrompt', () => {
    const ctx = {
      fileHostPath: () => '/store/data.json',
      readFile: () => Buffer.from('{"ok":true}'),
    }
    const merged = selectForwardPrompt([
      { role: 'assistant', content: [{ type: 'text', text: 'prev' }] },
      { role: 'user', source: { kind: 'user' }, content: [
        { type: 'text', text: 'check this' },
        { type: 'file', attachment: { attachmentId: 'sha256:7777', name: 'data.json', bytes: 11 } },
      ] },
      { role: 'user', source: { kind: 'dsh-ntr', form: 'relay' }, content: [{ type: 'text', text: 'ADVICE' }] },
    ], ctx)
    expect(merged.kind).toBe('prompt')
    if (merged.kind !== 'prompt') return
    expect(merged.files).toHaveLength(1)
    expect(merged.files?.[0]?.name).toBe('data.json')
    expect(merged.content?.some(b => b.type === 'file')).toBe(true)
    expect(merged.text).toBe('check this\n\nADVICE')
  })

  it('guards store-free disk fallback against path traversal in leaf filenames', () => {
    const hash = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'
    const checked: string[] = []
    const ctx = {
      fileExists: (p: string) => {
        checked.push(p)
        return false
      },
    }
    resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: `sha256:${hash}`, name: '../../etc/passwd', bytes: 10 },
    }, ctx)
    expect(checked.some(p => p.includes('..'))).toBe(false)
    expect(checked.some(p => p.endsWith(`/file-objects/ab/${hash}`))).toBe(true)

    // Traversal in `attachmentId` itself must be rejected before probing disk.
    checked.length = 0
    resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:../../../../etc/passwd', name: 'safe.txt', bytes: 10 },
    }, ctx)
    expect(checked).toEqual([])
  })

  it('guards file:// store paths against understated rawBytes and rejects non-byte readFile returns', () => {
    const readFile = vi.fn(() => Buffer.from('too big'))
    const bigCtx = {
      fileHostPath: () => 'file:///store/huge%20file.log',
      fileSize: (p: string) => (p === '/store/huge file.log' ? MAX_EMBEDDED_TEXT_BYTES + 1 : undefined),
      readFile,
    }
    const big = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:1234', name: 'huge file.log', bytes: 10 },
    }, bigCtx)
    expect(readFile).not.toHaveBeenCalled()
    expect(big?.hostPath).toBe('/store/huge file.log')
    expect(big?.embeddedText).toBeUndefined()

    const badRead = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:5678', name: 'notes.txt', bytes: 5 },
    }, {
      fileHostPath: () => '/store/notes.txt',
      readFile: () => ({ not: 'bytes' }),
    })
    expect(badRead?.embeddedText).toBeUndefined()

    // Empty UTF-8 text file is valid and inlines as empty string (never dropped).
    const emptyFile = resolveFileAttachment({
      type: 'file',
      attachment: { attachmentId: 'sha256:9999', name: 'empty.txt', bytes: 0 },
    }, {
      fileHostPath: () => '/store/empty.txt',
      fileSize: () => 0,
      readFile: () => Buffer.alloc(0),
    })
    expect(resolvePromptContentBlocks([emptyFile!], true)).toEqual([{
      type: 'resource',
      resource: { uri: 'file:///store/empty.txt', mimeType: 'text/plain', text: '' },
    }])

    // Unreadable `type: 'attachment'` with image MIME is not misclassified as a generic file.
    expect(resolveFileAttachment({
      type: 'attachment',
      attachment: { attachmentId: 'sha256:abcd', name: 'broken.png', mediaType: 'image/png' },
    }, {})).toBeUndefined()
  })

  it('upgrades dsh-llm projected fileHandleText on embeddedContext agents and preserves it verbatim otherwise', () => {
    const notePath = '/dsh/attachments/v1/file-objects/ab/abcdef/notes.md'
    const handle = `[File "notes.md" (14 bytes, sha256:abcdef01): verbatim read-only copy saved at ${JSON.stringify(notePath)}. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it.]`
    const noteText = '# Hi\nfrom dsh\n'
    const ctx = {
      fileSize: (p: string) => (p === notePath ? Buffer.byteLength(noteText) : undefined),
      readFile: (p: string) => (p === notePath ? Buffer.from(noteText, 'utf8') : undefined),
    }

    const parsed = resolveProjectedFileHandleText(handle, ctx)
    expect(parsed?.embeddedText).toBe(noteText)
    expect(parsed?.fallbackText).toBe(handle)

    const picked = selectForwardPrompt([{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: handle }] }], ctx)
    expect(picked.kind).toBe('prompt')
    if (picked.kind !== 'prompt') return
    expect(resolvePromptContentBlocks(picked.content!, true)).toEqual([{
      type: 'resource',
      resource: { uri: `file://${notePath}`, mimeType: 'text/markdown', text: noteText },
    }])
    expect(resolvePromptContentBlocks(picked.content!, false)).toEqual([{
      type: 'text',
      text: handle,
    }])

    // Fork handoff prefix keeps file blocks intact.
    const withHandoff = prependHandoffToPrompt('<history/>', '', picked.content)
    expect(withHandoff.content).toHaveLength(2)
    expect(withHandoff.content?.[1]?.type).toBe('file')
  })

  it('downgrades raw ACP resource blocks when embeddedContext is unsupported', () => {
    const blocks = [
      { type: 'text', text: 'hi' },
      {
        type: 'resource',
        resource: { uri: 'file:///C:/work/my%20notes.md', mimeType: 'text/markdown', text: '# hi' },
      },
      {
        type: 'resource',
        resource: { uri: 'file:///', mimeType: 'text/plain', text: 'root' },
      },
      {
        type: 'resource',
        resource: { uri: 'attachment://sha256:9999', mimeType: 'text/plain', text: 'abc' },
      },
      {
        type: 'resource',
        resource: { uri: 'attachment://sha256:8888', mimeType: 'application/octet-stream', blob: 'AAEC' },
      },
    ]
    expect(downgradeUnsupportedResourceBlocks(blocks, true)).toBe(blocks)
    expect(downgradeUnsupportedResourceBlocks(blocks, false)).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'text', text: formatFileReferenceText({ name: 'my notes.md', hostPath: 'C:/work/my notes.md' }) },
      { type: 'text', text: formatFileReferenceText({ name: 'file', hostPath: '/' }) },
      { type: 'text', text: '[Attached file: sha256:9999]\nURI: attachment://sha256:9999\n\nabc' },
      { type: 'text', text: '[Attached file: sha256:8888]\nURI: attachment://sha256:8888' },
    ])
  })

  it('formats file:// URLs and guesses common MIME types cross-platform', () => {
    expect(pathToFileUrl('C:\\Users\\demo dir\\中文.md')).toBe('file:///C:/Users/demo%20dir/%E4%B8%AD%E6%96%87.md')
    expect(pathToFileUrl('/tmp/my file.txt')).toBe('file:///tmp/my%20file.txt')
    expect(pathToFileUrl('\\\\server\\share\\a b.pdf')).toBe('file://server/share/a%20b.pdf')
    expect(guessFileMimeType('app.ts')).toBe('text/typescript')
    expect(guessFileMimeType('doc.PDF')).toBe('application/pdf')
  })
})
