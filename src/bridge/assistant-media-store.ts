/**
 * Safe file-backed media store for sent personal-assistant image attachments.
 *
 * Keeps raw image bytes off SSE frames and history JSON: only a short
 * authenticated route (`/api/acp/assistant-media?id=<id>`) is stored on
 * `AssistantAttachmentView.thumbnailUrl`. Strictly allows raster formats
 * (`png` / `jpeg` / `webp` / `gif`) and rejects SVG to prevent script execution.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { AssistantAttachmentInput } from '../protocol/assistant.ts'
import {
  ASSISTANT_MEDIA_ID_RE,
  ASSISTANT_MEDIA_ROUTE_PATH,
  assistantMediaIdFromUrl,
} from '../protocol/assistant-message-parts.ts'

const MAX_STORE_BYTES = 40 * 1024 * 1024
const MIME_TO_EXT = new Map<string, string>([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
])
const EXT_TO_MIME = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

function resolveSafeImageMime(att: AssistantAttachmentInput): { mime: string; ext: string } | undefined {
  const declared = att.mimeType?.split(';', 1)[0]?.trim().toLowerCase()
  if (declared !== undefined && declared !== '') {
    const ext = MIME_TO_EXT.get(declared)
    return ext === undefined ? undefined : { mime: declared, ext }
  }
  const lower = att.name.toLowerCase()
  if (lower.endsWith('.png')) return { mime: 'image/png', ext: '.png' }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return { mime: 'image/jpeg', ext: '.jpg' }
  if (lower.endsWith('.webp')) return { mime: 'image/webp', ext: '.webp' }
  if (lower.endsWith('.gif')) return { mime: 'image/gif', ext: '.gif' }
  return undefined
}

export class AssistantMediaStore {
  constructor(private readonly dirPath: string) {}

  saveImage(att: AssistantAttachmentInput): string | undefined {
    if (att.kind !== 'image') return undefined
    const info = resolveSafeImageMime(att)
    if (info === undefined) return undefined
    let bytes: Buffer
    try {
      bytes = Buffer.from(att.data, 'base64')
    } catch {
      return undefined
    }
    if (bytes.byteLength === 0) return undefined
    const id = randomBytes(16).toString('base64url')
    try {
      mkdirSync(this.dirPath, { recursive: true })
      writeFileSync(join(this.dirPath, `${id}${info.ext}`), bytes, { mode: 0o600 })
      this.evictOverBudget()
      return `${ASSISTANT_MEDIA_ROUTE_PATH}?id=${id}`
    } catch {
      return undefined
    }
  }

  readById(id: string): { bytes: Buffer; contentType: string } | undefined {
    if (!ASSISTANT_MEDIA_ID_RE.test(id) || !existsSync(this.dirPath)) return undefined
    for (const [ext, contentType] of EXT_TO_MIME) {
      const target = join(this.dirPath, `${id}${ext}`)
      if (!existsSync(target)) continue
      try {
        return { bytes: readFileSync(target), contentType }
      } catch {
        return undefined
      }
    }
    return undefined
  }

  deleteUrls(urls: readonly string[]): void {
    if (urls.length === 0 || !existsSync(this.dirPath)) return
    for (const url of urls) {
      const id = assistantMediaIdFromUrl(url)
      if (id === undefined) continue
      for (const ext of EXT_TO_MIME.keys()) {
        try { rmSync(join(this.dirPath, `${id}${ext}`), { force: true }) } catch { /* best effort */ }
      }
    }
  }

  pruneUnreferenced(keepUrls: ReadonlySet<string>): void {
    if (!existsSync(this.dirPath)) return
    const keepIds = new Set<string>()
    for (const url of keepUrls) {
      const id = assistantMediaIdFromUrl(url)
      if (id !== undefined) keepIds.add(id)
    }
    try {
      for (const name of readdirSync(this.dirPath)) {
        const dot = name.lastIndexOf('.')
        if (dot <= 0) continue
        const id = name.slice(0, dot)
        const ext = name.slice(dot)
        if (!EXT_TO_MIME.has(ext) || !ASSISTANT_MEDIA_ID_RE.test(id)) continue
        if (!keepIds.has(id)) {
          try { rmSync(join(this.dirPath, name), { force: true }) } catch { /* best effort */ }
        }
      }
    } catch { /* best effort */ }
  }

  clear(): void {
    try { rmSync(this.dirPath, { recursive: true, force: true }) } catch { /* best effort */ }
  }

  private evictOverBudget(): void {
    try {
      const entries: { path: string; size: number; mtimeMs: number }[] = []
      let total = 0
      for (const name of readdirSync(this.dirPath)) {
        const full = join(this.dirPath, name)
        try {
          const st = statSync(full)
          if (!st.isFile()) continue
          entries.push({ path: full, size: st.size, mtimeMs: st.mtimeMs })
          total += st.size
        } catch { /* skip raced file */ }
      }
      if (total <= MAX_STORE_BYTES) return
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
      for (const entry of entries) {
        if (total <= MAX_STORE_BYTES) break
        try {
          rmSync(entry.path, { force: true })
          total -= entry.size
        } catch { /* best effort */ }
      }
    } catch { /* best effort */ }
  }
}

export function registerAssistantMediaRoute(
  ctx: Context,
  storeOrStores: AssistantMediaStore | readonly AssistantMediaStore[],
): () => void {
  const stores = Array.isArray(storeOrStores) ? storeOrStores : [storeOrStores]
  const handle = async (request: Request): Promise<Response> => {
    let id: string | null = null
    try {
      const url = new URL(request.url, 'http://localhost')
      id = url.searchParams.get('id')
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 })
    }
    if (id === null || !ASSISTANT_MEDIA_ID_RE.test(id)) {
      return new Response('Not Found', { status: 404 })
    }
    let found: { bytes: Buffer; contentType: string } | undefined
    for (const store of stores) {
      found = store.readById(id)
      if (found !== undefined) break
    }
    if (found === undefined) {
      return new Response('Not Found', { status: 404 })
    }
    const headers = {
      'Content-Type': found.contentType,
      'Content-Length': String(found.bytes.byteLength),
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    }
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(found.bytes), { status: 200, headers })
  }

  try {
    const unregister = ctx.webServer.register({
      kind: 'exact',
      path: ASSISTANT_MEDIA_ROUTE_PATH,
      auth: 'required',
      resource: handle,
    })
    return () => {
      if (typeof unregister === 'function') unregister()
    }
  } catch (err) {
    try {
      ctx.logger?.warn(`dsh-ntr: ${ASSISTANT_MEDIA_ROUTE_PATH} exact route unavailable (${err instanceof Error ? err.message : String(err)})`)
    } catch { /* logging must never break mount */ }
    return () => {}
  }
}
