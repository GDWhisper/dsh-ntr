/**
 * Doubao image-input bridge (host side).
 *
 * Doubao CLI's ACP server (`doubao acp serve`, measured on 2.39.1 and 2.42.1)
 * hardcodes `promptCapabilities: {}` and its `session/prompt` parser accepts
 * only `text` and `resource_link` (the latter reads `file://` as UTF-8 text and
 * rejects NUL bytes), so `image` blocks fail with `-32602 Unsupported prompt
 * content: image`. Doubao's own `Read` tool, however, natively reads local
 * image files (`readFileToTmpUrl` -> media upload -> multimodal attachment)
 * and is allowed outside the session cwd without a permission prompt.
 *
 * So when an agent running the `doubao` program has NOT advertised native
 * `promptCapabilities.image`, NTR materializes each `image` block as a local
 * file under `pluginStateDir()/doubao-images/` and sends a text reference
 * `[Attached image: <name>]\nPath: <absPath>` in its place (the same shape as
 * non-image file fallbacks). Non-Doubao agents are untouched.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ContentBlock, InitializeResponse } from '@agentclientprotocol/sdk'
import {
  AcpError, detectImageMimeFromMagic, downgradeUnsupportedResourceBlocks,
  guessImageMimeType, isAbsolutePath,
  normalizeFileUrlToPath, parseImageDataUrl,
} from '../impl.ts'
import { isDoubaoCommand, type AcpAgentDef } from '../protocol.ts'
import { pluginStateDir } from './state-paths.ts'

export const DOUBAO_IMAGE_DIR_NAME = 'doubao-images'
export const DOUBAO_IMAGE_MAX_REMOTE_BYTES = 32 * 1024 * 1024
export const DOUBAO_IMAGE_FETCH_TIMEOUT_MS = 15_000
export const DOUBAO_IMAGE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const PRUNE_INTERVAL_MS = 60 * 60 * 1000
const lastPruneByDir = new Map<string, number>()

export interface ImageBridgeAgent {
  def: AcpAgentDef
  initResult?: InitializeResponse
}

export interface DoubaoImageBridgeOptions {
  /** Override of `pluginStateDir()` (tests); never required in production. */
  stateDir?: string
  fetcher?: typeof fetch
}

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  // Doubao's Read media branch matches a fixed extension set (`apng` is not in it).
  'image/apng': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
}

/** Extensions in Doubao's `Read` image-media set; anything else falls back to `.png` to trigger it. */
const READ_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg', 'tif', 'tiff', 'heic', 'heif', 'ico'])

/** Map a MIME type (plus optional URI filename hint) to a Doubao `Read`-recognized image extension. */
export function doubaoImageExtension(mimeType: string | undefined, uri?: string): string {
  const mime = mimeType?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (mime !== '' && MIME_TO_EXT[mime] !== undefined) return MIME_TO_EXT[mime]
  if (uri !== undefined && uri !== '') {
    const clean = uri.split('?')[0]?.split('#')[0] ?? ''
    const ext = extname(clean).slice(1).toLowerCase()
    if (ext === 'apng') return 'png'
    if (READ_IMAGE_EXTS.has(ext)) return ext
  }
  return 'png'
}

/** True when `image` blocks can be sent to this agent (native capability, or NTR's Doubao file bridge). */
export function agentAcceptsImagePrompt(agent: ImageBridgeAgent): boolean {
  return agent.initResult?.agentCapabilities?.promptCapabilities?.image === true || isDoubaoCommand(agent.def)
}

function decodeBase64Image(raw: string): Buffer | undefined {
  const clean = raw.replace(/\s+/g, '')
  if (clean === '' || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return undefined
  const bytes = Buffer.from(clean, 'base64')
  return bytes.length > 0 ? bytes : undefined
}

function pruneDoubaoImageCache(dir: string): void {
  const now = Date.now()
  if (now - (lastPruneByDir.get(dir) ?? 0) < PRUNE_INTERVAL_MS) return
  lastPruneByDir.set(dir, now)
  try {
    const cutoff = now - DOUBAO_IMAGE_MAX_AGE_MS
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const full = join(dir, entry.name)
      try {
        if (statSync(full).mtimeMs < cutoff) unlinkSync(full)
      } catch { /* best-effort cache pruning */ }
    }
  } catch { /* directory missing or unreadable: nothing to prune */ }
}

function writeImageToCache(bytes: Buffer, mimeType: string | undefined, uri: string | undefined, stateDir: string | undefined): { name: string; path: string } {
  const effectiveMime = mimeType ?? detectImageMimeFromMagic(bytes)
  const ext = doubaoImageExtension(effectiveMime, uri)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const name = `${hash}.${ext}`
  const dir = join(stateDir ?? pluginStateDir(), DOUBAO_IMAGE_DIR_NAME)
  const target = join(dir, name)
  mkdirSync(dir, { recursive: true })
  if (existsSync(target)) {
    try {
      const now = new Date()
      utimesSync(target, now, now)
    } catch { /* keep existing file */ }
  } else {
    const tmp = join(dir, `.${hash}.${process.pid}.${randomUUID()}.tmp`)
    try {
      writeFileSync(tmp, bytes)
      renameSync(tmp, target)
    } catch (err) {
      try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* already gone */ }
      if (!existsSync(target)) throw err
    }
  }
  pruneDoubaoImageCache(dir)
  return { name, path: target }
}

function localImagePathFromUri(uri: string | undefined): string | undefined {
  if (uri === undefined || uri.trim() === '') return undefined
  const trimmed = uri.trim()
  if (/^file:\/\//i.test(trimmed)) {
    const p = normalizeFileUrlToPath(trimmed)
    return isAbsolutePath(p) ? p : undefined
  }
  return isAbsolutePath(trimmed) ? trimmed : undefined
}

function existingLocalFilePath(uri: string | undefined): string | undefined {
  const localPath = localImagePathFromUri(uri)
  if (localPath === undefined) return undefined
  try {
    if (existsSync(localPath) && statSync(localPath).isFile()) return localPath
  } catch { /* unreadable local file: fall back to inline data */ }
  return undefined
}

async function fetchRemoteImage(uri: string, fetcher: typeof fetch): Promise<{ bytes: Buffer; mimeType?: string }> {
  const response = await fetcher(uri, { signal: AbortSignal.timeout(DOUBAO_IMAGE_FETCH_TIMEOUT_MS), redirect: 'error' })
  if (!response.ok) throw new Error(`image download failed with HTTP ${String(response.status)}`)
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader !== null && Number(lengthHeader) > DOUBAO_IMAGE_MAX_REMOTE_BYTES) {
    throw new Error('remote image exceeds the 32 MiB limit')
  }
  const mimeType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() || undefined
  const chunks: Buffer[] = []
  let total = 0
  if (response.body !== null) {
    const reader = response.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > DOUBAO_IMAGE_MAX_REMOTE_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new Error('remote image exceeds the 32 MiB limit')
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }
  } else {
    const bytes = Buffer.from(await response.arrayBuffer())
    total = bytes.length
    chunks.push(bytes)
  }
  if (total === 0) throw new Error('remote image is empty')
  if (total > DOUBAO_IMAGE_MAX_REMOTE_BYTES) throw new Error('remote image exceeds the 32 MiB limit')
  return { bytes: Buffer.concat(chunks, total), ...(mimeType !== undefined && mimeType.startsWith('image/') ? { mimeType } : {}) }
}

async function materializeOneImage(
  block: { data?: unknown; mimeType?: unknown; uri?: unknown },
  options: DoubaoImageBridgeOptions,
): Promise<{ name: string; path: string }> {
  const uri = typeof block.uri === 'string' && block.uri.trim() !== '' ? block.uri : undefined
  const mimeType = typeof block.mimeType === 'string' && block.mimeType.trim() !== '' ? block.mimeType : undefined
  try {
    const dataText = typeof block.data === 'string' ? block.data.trim() : ''
    if (dataText !== '') {
      if (dataText.startsWith('data:')) {
        const parsed = parseImageDataUrl(dataText)
        const bytes = parsed === undefined ? undefined : decodeBase64Image(parsed.data)
        if (bytes === undefined) throw new Error('invalid data URL in image block')
        return writeImageToCache(bytes, mimeType ?? parsed?.mimeType, uri, options.stateDir)
      }
      const bytes = decodeBase64Image(dataText)
      if (bytes === undefined) throw new Error('invalid base64 payload in image block')
      return writeImageToCache(bytes, mimeType, uri, options.stateDir)
    }

    if (uri !== undefined && uri.startsWith('data:')) {
      const parsed = parseImageDataUrl(uri)
      const bytes = parsed === undefined ? undefined : decodeBase64Image(parsed.data)
      if (bytes === undefined) throw new Error('invalid data URI in image block')
      return writeImageToCache(bytes, mimeType ?? parsed?.mimeType, uri, options.stateDir)
    }
    const local = existingLocalFilePath(uri)
    if (local !== undefined) {
      const ext = extname(local).slice(1).toLowerCase()
      if (READ_IMAGE_EXTS.has(ext)) return { name: basename(local) || 'image', path: local }
      if (statSync(local).size > DOUBAO_IMAGE_MAX_REMOTE_BYTES) throw new Error('local image exceeds the 32 MiB limit')
      const bytes = readFileSync(local)
      if (bytes.length === 0 || bytes.length > DOUBAO_IMAGE_MAX_REMOTE_BYTES) throw new Error('local image is empty or exceeds the 32 MiB limit')
      return writeImageToCache(bytes, mimeType ?? guessImageMimeType(local), local, options.stateDir)
    }
    if (uri !== undefined && /^https?:\/\//i.test(uri)) {
      const fetched = await fetchRemoteImage(uri, options.fetcher ?? fetch)
      return writeImageToCache(fetched.bytes, mimeType ?? fetched.mimeType ?? guessImageMimeType(uri), uri, options.stateDir)
    }
    if (localImagePathFromUri(uri) !== undefined) throw new Error('local image file does not exist')
    throw new Error('image block carries neither base64 data nor a readable local/remote URI')
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new AcpError('image_unsupported', `acp: could not prepare image attachment for Doubao: ${detail}`)
  }
}

/**
 * Replace `image` blocks with `[Attached image: ...]\nPath: ...` text references
 * backed by local files Doubao's `Read` tool can read. Non-image blocks and their
 * relative order are preserved.
 */
export async function materializeDoubaoImageBlocks(
  blocks: readonly ContentBlock[],
  options: DoubaoImageBridgeOptions = {},
): Promise<ContentBlock[]> {
  if (!blocks.some(b => b.type === 'image')) return [...blocks]
  const out: ContentBlock[] = []
  for (const block of blocks) {
    if (block.type !== 'image') {
      out.push(block)
      continue
    }
    const ref = await materializeOneImage(block, options)
    out.push({ type: 'text', text: `[Attached image: ${ref.name.replace(/[\r\n]/g, '_')}]\nPath: ${ref.path}` })
  }
  return out
}

/**
 * Wire-boundary prompt preparation shared by `AgentBridge.runPrompt`:
 * bridges Doubao images (unless the agent natively advertises `image`), applies
 * the existing `embeddedContext` resource downgrade, and enforces
 * `empty_prompt` / `image_unsupported` for agents that genuinely cannot take images.
 */
export async function prepareAgentPromptBlocks(
  agent: ImageBridgeAgent,
  prompt: string | ContentBlock[],
  options: DoubaoImageBridgeOptions = {},
): Promise<ContentBlock[]> {
  const rawBlocks: ContentBlock[] = typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt
  const nativeImage = agent.initResult?.agentCapabilities?.promptCapabilities?.image === true
  const prepared = !nativeImage && isDoubaoCommand(agent.def)
    ? await materializeDoubaoImageBlocks(rawBlocks, options)
    : rawBlocks
  const blocks = downgradeUnsupportedResourceBlocks(
    prepared,
    agent.initResult?.agentCapabilities?.promptCapabilities?.embeddedContext === true,
  ) as ContentBlock[]
  if (blocks.length === 0) {
    throw new AcpError('empty_prompt', 'acp: prompt cannot be empty')
  }
  if (!nativeImage && blocks.some(b => b.type === 'image')) {
    throw new AcpError('image_unsupported', `acp: agent "${agent.def.id}" does not support image input`)
  }
  return blocks
}
