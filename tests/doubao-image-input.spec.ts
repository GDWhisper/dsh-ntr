import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import type { AcpAgentDef } from '../src/protocol.ts'
import {
  DOUBAO_IMAGE_DIR_NAME,
  agentAcceptsImagePrompt,
  doubaoImageExtension,
  prepareAgentPromptBlocks,
} from '../src/bridge/doubao-image-input.ts'
import { pluginStateDir } from '../src/bridge/state-paths.ts'
import { isolateStateDir } from './state-dir.ts'

const PNG_B64 = Buffer.from('fake-png-bytes-one').toString('base64')
const JPG_B64 = Buffer.from('fake-jpg-bytes-two').toString('base64')

function makeAgent(command: string, id = 'custom-name'): AcpAgentDef {
  return {
    id,
    title: id,
    command,
    args: [],
    env: {},
    cwd: tmpdir(),
    allowedCwdRoots: [tmpdir()],
  }
}

function agentOf(command: string, id = 'doubao', caps: { image?: boolean; embeddedContext?: boolean } = {}) {
  return {
    def: makeAgent(command, id),
    initResult: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, promptCapabilities: caps },
    } as never,
  }
}

function textOfBlocks(blocks: ContentBlock[]): string[] {
  return blocks.filter(b => b.type === 'text').map(b => (b as { type: 'text'; text: string }).text)
}

describe('doubao image-input bridge', () => {
  const roots: string[] = []
  const makeRoot = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-doubao-img-'))
    roots.push(root)
    return root
  }

  afterAll(() => {
    for (const root of roots) {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch { /* best-effort temp cleanup */ }
    }
  })

  it('maps MIME types and URI hints to Doubao Read-recognized image extensions', () => {
    expect(doubaoImageExtension('image/jpeg')).toBe('jpg')
    expect(doubaoImageExtension('image/JPG; charset=binary')).toBe('jpg')
    expect(doubaoImageExtension('image/png')).toBe('png')
    expect(doubaoImageExtension('image/apng')).toBe('png')
    expect(doubaoImageExtension('image/svg+xml')).toBe('svg')
    expect(doubaoImageExtension('image/x-icon')).toBe('ico')
    expect(doubaoImageExtension(undefined, 'https://example.com/a.webp?x=1')).toBe('webp')
    expect(doubaoImageExtension('image/unknown', 'a.apng')).toBe('png')
    expect(doubaoImageExtension('application/octet-stream', 'a.exe')).toBe('png')
    expect(doubaoImageExtension(undefined)).toBe('png')
  })

  it('accepts images on Doubao by program command (never by agent id) or native image capability', () => {
    expect(agentAcceptsImagePrompt(agentOf('doubao', 'anything', {}))).toBe(true)
    expect(agentAcceptsImagePrompt(agentOf('C:\\tools\\doubao.exe', 'renamed', {}))).toBe(true)
    expect(agentAcceptsImagePrompt(agentOf('/usr/local/bin/doubao.cmd', 'renamed', {}))).toBe(true)
    expect(agentAcceptsImagePrompt(agentOf('node', 'doubao', {}))).toBe(false)
    expect(agentAcceptsImagePrompt(agentOf('codebuddy', 'codebuddy', { image: false }))).toBe(false)
    expect(agentAcceptsImagePrompt(agentOf('codebuddy', 'codebuddy', { image: true }))).toBe(true)
  })

  it('keeps native Doubao promptCapabilities.image untouched when ever advertised', async () => {
    const stateDir = join(makeRoot(), 'state')
    const blocks: ContentBlock[] = [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }]
    const out = await prepareAgentPromptBlocks(agentOf('doubao', 'doubao', { image: true }), blocks, { stateDir })
    expect(out).toEqual(blocks)
    expect(existsSync(join(stateDir, DOUBAO_IMAGE_DIR_NAME))).toBe(false)
  })

  it('materializes base64 images into pluginStateDir/doubao-images and emits text path references', async () => {
    const stateDir = makeRoot()
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao', 'doubao', { embeddedContext: false }),
      [
        { type: 'text', text: 'look at these' },
        { type: 'image', data: PNG_B64, mimeType: 'image/png' },
        { type: 'image', data: JPG_B64, mimeType: 'image/jpeg' },
      ],
      { stateDir },
    )
    expect(out).toHaveLength(3)
    expect(out[0]).toEqual({ type: 'text', text: 'look at these' })
    const refs = textOfBlocks(out.slice(1))
    expect(refs[0]).toMatch(/^\[Attached image: [0-9a-f]{64}\.png\]\nPath: /)
    expect(refs[1]).toMatch(/^\[Attached image: [0-9a-f]{64}\.jpg\]\nPath: /)
    const p0 = refs[0].split('Path: ')[1]
    const p1 = refs[1].split('Path: ')[1]
    expect(readFileSync(p0, 'utf8')).toBe('fake-png-bytes-one')
    expect(readFileSync(p1, 'utf8')).toBe('fake-jpg-bytes-two')
  })

  it('dedupes identical image bytes on disk and supports image-only prompts', async () => {
    const stateDir = makeRoot()
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [
        { type: 'image', data: PNG_B64, mimeType: 'image/png' },
        { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      ],
      { stateDir },
    )
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual(out[1])
    const files = readdirSync(join(stateDir, DOUBAO_IMAGE_DIR_NAME))
    expect(files).toHaveLength(1)
  })

  it('references an existing local image file URI directly without copying it', async () => {
    const root = makeRoot()
    const localImg = join(root, 'local-shot.png')
    writeFileSync(localImg, Buffer.from('local-image-bytes'))
    const stateDir = join(root, 'state')
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: '', mimeType: 'image/png', uri: pathToFileURL(localImg).href }],
      { stateDir },
    )
    const ref = textOfBlocks(out)[0]
    expect(ref.startsWith(`[Attached image: local-shot.png]\nPath: `)).toBe(true)
    expect(readFileSync(ref.split('Path: ')[1])).toEqual(Buffer.from('local-image-bytes'))
    expect(existsSync(join(stateDir, DOUBAO_IMAGE_DIR_NAME))).toBe(false)
  })

  it('materializes a data URI carried in uri when data is empty', async () => {
    const stateDir = makeRoot()
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: '', mimeType: '', uri: `data:image/jpeg;base64,${JPG_B64}` }],
      { stateDir },
    )
    const refPath = textOfBlocks(out)[0].split('Path: ')[1]
    expect(basename(refPath)).toMatch(/\.jpg$/)
    expect(readFileSync(refPath, 'utf8')).toBe('fake-jpg-bytes-two')
  })

  it('downloads remote http(s) image URIs when data is empty', async () => {
    const stateDir = makeRoot()
    const bytes = Buffer.from('remote-image-bytes')
    const fetcher = vi.fn(async () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/webp' } })) as unknown as typeof fetch
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: '', mimeType: '', uri: 'https://example.com/pic' }],
      { stateDir, fetcher },
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
    const refPath = textOfBlocks(out)[0].split('Path: ')[1]
    expect(basename(refPath)).toMatch(/\.webp$/)
    expect(readFileSync(refPath)).toEqual(bytes)
  })

  it('rejects with image_unsupported (never silently drops) when an image cannot be materialized', async () => {
    const stateDir = makeRoot()
    const missingUri = pathToFileURL(join(stateDir, 'does-not-exist.png')).href
    await expect(prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'text', text: 'hi' }, { type: 'image', data: '', mimeType: 'image/png', uri: missingUri }],
      { stateDir },
    )).rejects.toMatchObject({ code: 'image_unsupported' })

    await expect(prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: 'not-valid-base64!!!', mimeType: 'image/png' }],
      { stateDir },
    )).rejects.toMatchObject({ code: 'image_unsupported' })

    const failFetch = vi.fn(async () => new Response('boom', { status: 403 })) as unknown as typeof fetch
    await expect(prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: '', mimeType: 'image/png', uri: 'https://example.com/denied.png' }],
      { stateDir, fetcher: failFetch },
    )).rejects.toMatchObject({ code: 'image_unsupported' })
  })

  it('also downgrades resource blocks alongside bridged images when embeddedContext is off', async () => {
    const stateDir = makeRoot()
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [
        { type: 'resource', resource: { uri: 'file:///C:/work/readme.md', text: 'hello text' } },
        { type: 'image', data: PNG_B64, mimeType: 'image/png' },
      ] as ContentBlock[],
      { stateDir },
    )
    expect(out.every(b => b.type === 'text')).toBe(true)
    expect(textOfBlocks(out).some(t => t.startsWith('[Attached file: readme.md]\nPath: '))).toBe(true)
    expect(textOfBlocks(out).some(t => t.startsWith('[Attached image:'))).toBe(true)
  })

  it('defaults to pluginStateDir()/doubao-images when stateDir is omitted', async () => {
    const restore = isolateStateDir()
    try {
      const out = await prepareAgentPromptBlocks(agentOf('doubao'), [{ type: 'image', data: PNG_B64, mimeType: 'image/png' }])
      const refPath = textOfBlocks(out)[0].split('Path: ')[1]
      expect(refPath.startsWith(join(pluginStateDir(), DOUBAO_IMAGE_DIR_NAME))).toBe(true)
      expect(existsSync(refPath)).toBe(true)
    } finally {
      restore()
    }
  })

  it('leaves non-Doubao capability gates and downgrade behavior unchanged', async () => {
    await expect(prepareAgentPromptBlocks(agentOf('node', 'pi', {}), [
      { type: 'image', data: PNG_B64, mimeType: 'image/png' },
    ])).rejects.toMatchObject({
      code: 'image_unsupported',
      message: 'acp: agent "pi" does not support image input',
    })
    await expect(prepareAgentPromptBlocks(agentOf('node', 'pi', {}), [])).rejects.toMatchObject({ code: 'empty_prompt' })
    await expect(prepareAgentPromptBlocks(agentOf('doubao', 'doubao', {}), [])).rejects.toMatchObject({ code: 'empty_prompt' })

    const nonDoubao = await prepareAgentPromptBlocks(agentOf('node', 'pi', {}), [{ type: 'text', text: 'plain' }])
    expect(nonDoubao).toEqual([{ type: 'text', text: 'plain' }])
  })

  it('prefers inline base64 data over a conflicting local file uri', async () => {
    const root = makeRoot()
    const otherTxt = join(root, 'notes.txt')
    writeFileSync(otherTxt, 'not an image at all')
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: PNG_B64, mimeType: 'image/png', uri: pathToFileURL(otherTxt).href }],
      { stateDir: root },
    )
    const refPath = textOfBlocks(out)[0].split('Path: ')[1]
    expect(refPath).not.toBe(otherTxt)
    expect(refPath.startsWith(join(root, DOUBAO_IMAGE_DIR_NAME))).toBe(true)
    expect(readFileSync(refPath, 'utf8')).toBe('fake-png-bytes-one')
  })

  it('copies a local uri image with a non-Read extension into cache with a recognized extension', async () => {
    const root = makeRoot()
    const apng = join(root, 'anim.apng')
    writeFileSync(apng, Buffer.from('fake-png-bytes-one'))
    const out = await prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: '', mimeType: 'image/apng', uri: pathToFileURL(apng).href }],
      { stateDir: join(root, 'state') },
    )
    const refPath = textOfBlocks(out)[0].split('Path: ')[1]
    expect(refPath).not.toBe(apng)
    expect(refPath.endsWith('.png')).toBe(true)
    expect(readFileSync(refPath, 'utf8')).toBe('fake-png-bytes-one')
  })

  it('caps streamed remote image bodies without content-length and disables redirects', async () => {
    const stateDir = makeRoot()
    const chunk = new Uint8Array(4 * 1024 * 1024)
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (cancelled) return
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      },
    })
    let seenInit: RequestInit | undefined
    const fetcher = (async (_url: unknown, init?: RequestInit) => {
      seenInit = init
      return new Response(stream, { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch
    await expect(prepareAgentPromptBlocks(
      agentOf('doubao'),
      [{ type: 'image', data: '', mimeType: 'image/png', uri: 'https://example.com/chunked.png' }],
      { stateDir, fetcher },
    )).rejects.toMatchObject({ code: 'image_unsupported', message: expect.stringContaining('32 MiB') })
    expect(seenInit?.redirect).toBe('error')
    expect(cancelled).toBe(true)
    expect(existsSync(join(stateDir, DOUBAO_IMAGE_DIR_NAME))).toBe(false)
  })

  it('accepts string prompts unchanged on non-Doubao agents', async () => {
    const out = await prepareAgentPromptBlocks(agentOf('codebuddy', 'cb'), 'hello agent')
    expect(out).toEqual([{ type: 'text', text: 'hello agent' }])
  })
})
