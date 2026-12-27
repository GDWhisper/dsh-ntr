/**
 * Non-image file attachment resolution and hybrid ACP prompt rendering.
 *
 * When the target ACP agent declares `promptCapabilities.embeddedContext`, small
 * UTF-8 text files are embedded directly as ACP `resource` content blocks.
 * Otherwise — and for binary, oversized, or unreadable files — the block is
 * never dropped or rejected: it degrades to a clear text reference carrying the
 * original filename and the resolved host file path.
 *
 * Pure logic only: no Node imports and no ACP SDK runtime values.
 */

import { isAbsolutePath } from './paths.ts'
import { normalizeFileUrlToPath, readImageFileFromContext } from './attachments.ts'
import type { PromptContentBlock, PromptImageContent, PromptTextContent } from './image.ts'

/** Maximum byte size for inlining a UTF-8 text file as an ACP `resource` block. */
export const MAX_EMBEDDED_TEXT_BYTES = 256 * 1024

export interface PromptFileContent {
  type: 'file'
  name: string
  attachmentId?: string
  bytes?: number
  mimeType?: string
  /** Resolved local filesystem path (from `store.fileHostPath`, explicit path, or disk fallback). */
  hostPath?: string
  /** Decoded UTF-8 text when small, readable, and non-binary (eligible for ACP `resource`). */
  embeddedText?: string
  /** Original host-projected handle text (e.g. `dsh-llm` `fileHandleText`), preserved verbatim on downgrade. */
  fallbackText?: string
}

export type ForwardContentBlock = PromptTextContent | PromptImageContent | PromptFileContent

export interface AcpEmbeddedResourceBlock {
  type: 'resource'
  resource: {
    uri: string
    mimeType?: string
    text: string
  }
}

export type ResolvedAcpPromptBlock = PromptContentBlock | AcpEmbeddedResourceBlock

const FILE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.toml': 'application/toml',
  '.ini': 'text/plain',
  '.env': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.scss': 'text/x-scss',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.jsx': 'text/javascript',
  '.ts': 'text/typescript',
  '.mts': 'text/typescript',
  '.cts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.py': 'text/x-python',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.java': 'text/x-java',
  '.kt': 'text/x-kotlin',
  '.c': 'text/x-c',
  '.h': 'text/x-c',
  '.cc': 'text/x-c++',
  '.cpp': 'text/x-c++',
  '.hpp': 'text/x-c++',
  '.cs': 'text/x-csharp',
  '.rb': 'text/x-ruby',
  '.php': 'text/x-php',
  '.sh': 'text/x-shellscript',
  '.bash': 'text/x-shellscript',
  '.zsh': 'text/x-shellscript',
  '.ps1': 'text/plain',
  '.sql': 'application/sql',
  '.diff': 'text/x-diff',
  '.patch': 'text/x-diff',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
}

const KNOWN_BINARY_EXTS = new Set([
  '.pdf', '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.pyc', '.class', '.jar',
  '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac',
  '.mp4', '.mov', '.avi', '.mkv', '.webm',
  '.sqlite', '.sqlite3', '.db', '.woff', '.woff2', '.ttf', '.otf',
])

function extOf(nameOrPath: string): string {
  const clean = nameOrPath.split('?')[0].split('#')[0]
  const leaf = baseNameOf(clean)
  const dot = leaf.lastIndexOf('.')
  return dot > 0 ? leaf.slice(dot).toLowerCase() : ''
}

function baseNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function isSafeLeafName(name: string): boolean {
  return name !== ''
    && name !== '.'
    && name !== '..'
    && !name.includes('/')
    && !name.includes('\\')
    && !name.includes('\0')
}

export function guessFileMimeType(nameOrPath?: string): string | undefined {
  if (!nameOrPath) return undefined
  return FILE_MIME_BY_EXT[extOf(nameOrPath)]
}

export function isKnownBinaryFile(name: string, mimeType: string | undefined): boolean {
  if (KNOWN_BINARY_EXTS.has(extOf(name))) return true
  if (mimeType === undefined) return false
  const lower = mimeType.split(';', 1)[0].trim().toLowerCase()
  if (lower.startsWith('text/')) return false
  if (lower === 'application/json'
    || lower === 'application/xml'
    || lower === 'application/yaml'
    || lower === 'application/x-yaml'
    || lower === 'application/toml'
    || lower === 'application/sql'
    || lower === 'application/x-ndjson'
    || lower === 'application/javascript'
    || lower === 'application/x-javascript'
    || lower === 'application/ecmascript'
    || lower === 'application/typescript'
    || lower === 'application/x-sh'
    || lower.endsWith('+json')
    || lower.endsWith('+xml')) {
    return false
  }
  return lower.startsWith('audio/')
    || lower.startsWith('video/')
    || lower.startsWith('font/')
    || lower.startsWith('image/')
    || lower.startsWith('application/')
}

function builtinFs(): { existsSync?: (p: string) => boolean; statSync?: (p: string) => { size: number } } | null {
  if (typeof process === 'undefined') return null
  const getter = (process as unknown as { getBuiltinModule?: (m: string) => unknown }).getBuiltinModule
  if (typeof getter !== 'function') return null
  return getter('fs') as { existsSync?: (p: string) => boolean; statSync?: (p: string) => { size: number } } | null
}

function checkFileExists(filePath: string, context?: unknown): boolean {
  if (context && typeof (context as { fileExists?: unknown }).fileExists === 'function') {
    try {
      return (context as { fileExists: (p: string) => unknown }).fileExists(filePath) === true
    } catch {
      return false
    }
  }
  const fs = builtinFs()
  if (fs && typeof fs.existsSync === 'function') {
    try {
      return fs.existsSync(filePath)
    } catch {
      return false
    }
  }
  return false
}

function checkFileSize(filePath: string, context?: unknown): number | undefined {
  if (context && typeof (context as { fileSize?: unknown }).fileSize === 'function') {
    try {
      const size = (context as { fileSize: (p: string) => unknown }).fileSize(filePath)
      if (typeof size === 'number' && Number.isFinite(size) && size >= 0) return size
    } catch {}
  }
  const fs = builtinFs()
  if (fs && typeof fs.statSync === 'function') {
    try {
      const stat = fs.statSync(filePath)
      if (typeof stat?.size === 'number' && Number.isFinite(stat.size) && stat.size >= 0) return stat.size
    } catch {}
  }
  return undefined
}

function callStoreFileHostPath(store: Record<string, unknown>, candidates: readonly unknown[]): string | undefined {
  if (typeof store.fileHostPath !== 'function') return undefined
  const fn = store.fileHostPath as (ref: unknown) => unknown
  const cordisOriginal = Reflect.get(store, Symbol.for('cordis.original')) as Record<string, unknown> | undefined
  for (const cand of candidates) {
    if (cand === undefined) continue
    try {
      let hostPath: unknown
      try {
        hostPath = fn.call(store, cand)
      } catch {
        if (cordisOriginal && typeof cordisOriginal.fileHostPath === 'function') {
          hostPath = (cordisOriginal.fileHostPath as (ref: unknown) => unknown).call(cordisOriginal, cand)
        }
      }
      if (hostPath && typeof (hostPath as Promise<unknown>).then === 'function') {
        if (typeof (hostPath as Promise<unknown>).catch === 'function') {
          (hostPath as Promise<unknown>).catch(() => {})
        }
        continue
      }
      if (typeof hostPath === 'string' && hostPath.trim() !== '') return normalizeFileUrlToPath(hostPath.trim())
    } catch {}
  }
  return undefined
}

function lookupFileHostPathInContext(
  candidates: readonly unknown[],
  context?: unknown,
  visited = new Set<object>(),
): string | undefined {
  if (!context || typeof context !== 'object') return undefined
  if (visited.has(context)) return undefined
  visited.add(context)
  const record = context as Record<string, unknown>

  const direct = callStoreFileHostPath(record, candidates)
  if (direct !== undefined) return direct

  if (typeof record.get === 'function') {
    try {
      const svc = (record.get as (name: string) => unknown)('attachments')
        ?? (record.get as (name: string) => unknown)('attachmentService')
      const res = lookupFileHostPathInContext(candidates, svc, visited)
      if (res !== undefined) return res
    } catch {}
  }

  for (const key of ['attachmentService', 'attachments'] as const) {
    try {
      const res = lookupFileHostPathInContext(candidates, record[key], visited)
      if (res !== undefined) return res
    } catch {}
  }
  return undefined
}

function tryStoreFreeDiskFilePath(
  attachmentId: string | undefined,
  name: string | undefined,
  context?: unknown,
): string | undefined {
  if (!attachmentId) return undefined
  const trimmed = attachmentId.trim()
  const rawHash = trimmed.startsWith('sha256:')
    ? trimmed.slice('sha256:'.length)
    : trimmed
  if (!/^[0-9a-f]{64}$/i.test(rawHash)) return undefined
  const hash = rawHash.toLowerCase()
  const prefix = hash.slice(0, 2)
  const safeLeaf = name !== undefined && isSafeLeafName(name) ? name : undefined
  const relPaths = [
    ...(safeLeaf !== undefined ? [`attachments/v1/file-objects/${prefix}/${hash}/${safeLeaf}`] : []),
    `attachments/v1/file-objects/${prefix}/${hash}`,
  ]

  const roots: string[] = []
  if (typeof process !== 'undefined' && process.env) {
    const env = process.env
    if (env.DSH_NTR_STATE_DIR) {
      const stateDir = env.DSH_NTR_STATE_DIR.replaceAll('\\', '/').replace(/\/+$/, '')
      roots.push(stateDir.endsWith('/dsh-ntr') ? stateDir.slice(0, -'/dsh-ntr'.length) : stateDir)
    }
    if (env.DSH_DIR) roots.push(env.DSH_DIR.replaceAll('\\', '/').replace(/\/+$/, ''))
    const home = env.HOME || env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : undefined)
    if (home) roots.push(`${home.replaceAll('\\', '/').replace(/\/+$/, '')}/.dsh`)
  }
  for (const root of roots) {
    for (const rel of relPaths) {
      const candidate = `${root}/${rel}`
      if (checkFileExists(candidate, context)) return candidate
    }
  }
  return undefined
}

function decodeUtf8Text(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === 'string') {
    if (raw.includes('\0')) return undefined
    const encoded = new TextEncoder().encode(raw)
    return encoded.byteLength <= MAX_EMBEDDED_TEXT_BYTES ? raw : undefined
  }
  const isBuffer = typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)
  if (!(raw instanceof Uint8Array) && !isBuffer) return undefined
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as Buffer)
  if (bytes.byteLength > MAX_EMBEDDED_TEXT_BYTES) return undefined
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0) return undefined
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

/**
 * Matches the deterministic handle text emitted by `@deepseek-ai/dsh-llm`
 * (`fileHandleText` in `projectFilesToText`) before adapters see a prompt.
 */
const DSH_FILE_HANDLE_RE = /^\[File ("(?:\\.|[^"\\])*") \((\d+) bytes, sha256:([0-9a-f]{8})\): verbatim read-only copy saved at ("(?:\\.|[^"\\])*")\. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it\. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it\.\]$/

function readEmbeddedTextIfEligible(
  hostPath: string | undefined,
  name: string,
  mimeType: string | undefined,
  rawBytes: number | undefined,
  context?: unknown,
): { bytes: number | undefined; embeddedText: string | undefined } {
  const hasFileSizeFn = Boolean(context && typeof (context as { fileSize?: unknown }).fileSize === 'function')
  const diskSize = hostPath !== undefined ? checkFileSize(hostPath, context) : undefined
  const bytes = rawBytes ?? diskSize
  if (hostPath === undefined || isKnownBinaryFile(name, mimeType)) {
    return { bytes, embeddedText: undefined }
  }
  // Never trust an understated `rawBytes` when disk size is known, and never
  // read blindly when a real `fileSize` check could not stat the path.
  const canRead = diskSize !== undefined
    ? diskSize <= MAX_EMBEDDED_TEXT_BYTES
    : (!hasFileSizeFn && (bytes === undefined || bytes <= MAX_EMBEDDED_TEXT_BYTES))
  if (!canRead) return { bytes, embeddedText: undefined }
  return {
    bytes,
    embeddedText: decodeUtf8Text(readImageFileFromContext(hostPath, context)),
  }
}

/**
 * Parse a `dsh-llm` `fileHandleText` block back into a {@link PromptFileContent}
 * so agents declaring `embeddedContext` still receive small UTF-8 text files
 * as ACP `resource` blocks while every other case preserves the original handle
 * text verbatim.
 */
export function resolveProjectedFileHandleText(text: string, context?: unknown): PromptFileContent | undefined {
  const match = DSH_FILE_HANDLE_RE.exec(text.trim())
  if (match === null) return undefined
  let name: string
  let rawPath: string
  try {
    const parsedName = JSON.parse(match[1]) as unknown
    const parsedPath = JSON.parse(match[4]) as unknown
    if (typeof parsedName !== 'string' || typeof parsedPath !== 'string' || parsedName === '' || parsedPath === '') return undefined
    name = parsedName
    rawPath = parsedPath
  } catch {
    return undefined
  }
  const rawBytes = Number(match[2])
  if (!Number.isSafeInteger(rawBytes) || rawBytes < 0) return undefined
  const hostPath = normalizeFileUrlToPath(rawPath)
  const mimeType = guessFileMimeType(name) ?? guessFileMimeType(hostPath)
  const { bytes, embeddedText } = readEmbeddedTextIfEligible(hostPath, name, mimeType, rawBytes, context)
  return {
    type: 'file',
    name,
    ...(bytes !== undefined ? { bytes } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    hostPath,
    ...(embeddedText !== undefined ? { embeddedText } : {}),
    fallbackText: text,
  }
}

function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment)
}

export function pathToFileUrl(filePath: string): string {
  if (/^file:\/\//i.test(filePath)) return filePath
  if (filePath.startsWith('\\\\') || filePath.startsWith('//')) {
    const rest = filePath.replace(/^[\\/]+/, '').split(/[\\/]+/).map(encodePathSegment).join('/')
    return `file://${rest}`
  }
  if (/^[a-zA-Z]:[\\/]/.test(filePath)) {
    const drive = filePath.slice(0, 2)
    const rest = filePath.slice(3).split(/[\\/]+/).filter(Boolean).map(encodePathSegment).join('/')
    return `file:///${drive}/${rest}`
  }
  const normalized = filePath.replace(/\\/g, '/')
  const parts = normalized.split('/').map((part, idx) => (idx === 0 && part === '' ? '' : encodePathSegment(part)))
  return `file://${parts.join('/')}`
}

function uriEndsWithFileName(uri: string, name: string): boolean {
  const clean = uri.split('?')[0].split('#')[0]
  const rawLeaf = baseNameOf(clean)
  if (rawLeaf === name) return true
  try {
    return decodeURIComponent(rawLeaf) === name
  } catch {
    return false
  }
}

export function formatFileBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatFileReferenceText(file: Pick<PromptFileContent, 'name' | 'bytes' | 'hostPath' | 'attachmentId'>): string {
  const size = file.bytes !== undefined ? ` (${formatFileBytes(file.bytes)})` : ''
  const header = `[Attached file: ${file.name}${size}]`
  if (file.hostPath !== undefined) return `${header}\nPath: ${file.hostPath}`
  if (file.attachmentId !== undefined) return `${header}\nPath: unavailable (attachmentId: ${file.attachmentId})`
  return `${header}\nPath: unavailable`
}

/**
 * Resolve one non-image file block from a host message into metadata plus
 * optional embedded UTF-8 text (bounded by {@link MAX_EMBEDDED_TEXT_BYTES}).
 */
export function resolveFileAttachment(block: unknown, context?: unknown): PromptFileContent | undefined {
  if (!block || typeof block !== 'object') return undefined
  const b = block as Record<string, unknown>
  const attRecord = b.attachment && typeof b.attachment === 'object'
    ? (b.attachment as Record<string, unknown>)
    : undefined

  const isExplicitFile = b.type === 'file'
  const rawDeclaredMime = (typeof attRecord?.mediaType === 'string' && attRecord.mediaType.trim().toLowerCase())
    || (typeof attRecord?.mimeType === 'string' && attRecord.mimeType.trim().toLowerCase())
    || (typeof b.mediaType === 'string' && b.mediaType.trim().toLowerCase())
    || (typeof b.mimeType === 'string' && b.mimeType.trim().toLowerCase())
    || (typeof b.contentType === 'string' && b.contentType.trim().toLowerCase())
    || ''
  const isAttachmentWithFileMeta = b.type === 'attachment' && !rawDeclaredMime.startsWith('image/') && (
    (typeof attRecord?.attachmentId === 'string' && attRecord.attachmentId.trim() !== '')
    || (typeof b.attachmentId === 'string' && b.attachmentId.trim() !== '')
    || (typeof attRecord?.name === 'string' && attRecord.name.trim() !== '')
    || (typeof b.name === 'string' && b.name.trim() !== '')
    || (typeof b.path === 'string' && b.path.trim() !== '')
    || (typeof b.filePath === 'string' && b.filePath.trim() !== '')
  )
  if (!isExplicitFile && !isAttachmentWithFileMeta) return undefined

  const attachmentId = (typeof attRecord?.attachmentId === 'string' && attRecord.attachmentId.trim() !== '' && attRecord.attachmentId.trim())
    || (typeof b.attachmentId === 'string' && b.attachmentId.trim() !== '' && b.attachmentId.trim())
    || (typeof attRecord?.id === 'string' && attRecord.id.trim() !== '' && attRecord.id.trim())
    || (typeof b.id === 'string' && b.id.trim() !== '' && b.id.trim())
    || undefined

  const declaredName = (typeof attRecord?.name === 'string' && attRecord.name.trim() !== '' && attRecord.name.trim())
    || (typeof b.name === 'string' && b.name.trim() !== '' && b.name.trim())
    || undefined

  const rawBytes = typeof attRecord?.bytes === 'number' && Number.isFinite(attRecord.bytes) && attRecord.bytes >= 0
    ? attRecord.bytes
    : (typeof b.bytes === 'number' && Number.isFinite(b.bytes) && b.bytes >= 0 ? b.bytes : undefined)

  const explicitPath = (typeof b.path === 'string' && b.path.trim() !== '' && normalizeFileUrlToPath(b.path.trim()))
    || (typeof b.filePath === 'string' && b.filePath.trim() !== '' && normalizeFileUrlToPath(b.filePath.trim()))
    || (typeof attRecord?.path === 'string' && attRecord.path.trim() !== '' && normalizeFileUrlToPath(attRecord.path.trim()))
    || (typeof attRecord?.filePath === 'string' && attRecord.filePath.trim() !== '' && normalizeFileUrlToPath(attRecord.filePath.trim()))
    || undefined

  // Pass the original `attachment` ref object FIRST so DSH's
  // `LocalAttachmentStore.fileHostPath(ref)` sees `attachmentId`, `name`, and `bytes`.
  const refCandidates: unknown[] = []
  if (attRecord !== undefined) refCandidates.push(attRecord)
  if (attachmentId !== undefined) {
    const withPrefix = attachmentId.startsWith('sha256:') ? attachmentId : `sha256:${attachmentId}`
    const withoutPrefix = attachmentId.startsWith('sha256:') ? attachmentId.slice('sha256:'.length) : undefined
    refCandidates.push({ attachmentId: withPrefix, ...(declaredName ? { name: declaredName } : {}), ...(rawBytes !== undefined ? { bytes: rawBytes } : {}) })
    if (withoutPrefix !== undefined) refCandidates.push({ attachmentId: withoutPrefix })
    refCandidates.push({ attachmentId: withPrefix }, { attachmentId }, attachmentId)
  }

  const hostPath = explicitPath
    ?? lookupFileHostPathInContext(refCandidates, context)
    ?? tryStoreFreeDiskFilePath(attachmentId, declaredName, context)

  const name = declaredName
    ?? (hostPath !== undefined ? baseNameOf(hostPath) : undefined)
    ?? attachmentId
    ?? 'file'

  const mimeType = (typeof attRecord?.mediaType === 'string' && attRecord.mediaType.trim() !== '' && attRecord.mediaType.trim().toLowerCase())
    || (typeof attRecord?.mimeType === 'string' && attRecord.mimeType.trim() !== '' && attRecord.mimeType.trim().toLowerCase())
    || (typeof b.mediaType === 'string' && b.mediaType.trim() !== '' && b.mediaType.trim().toLowerCase())
    || (typeof b.mimeType === 'string' && b.mimeType.trim() !== '' && b.mimeType.trim().toLowerCase())
    || (typeof b.contentType === 'string' && b.contentType.trim() !== '' && b.contentType.trim().toLowerCase())
    || guessFileMimeType(name)
    || (hostPath !== undefined ? guessFileMimeType(hostPath) : undefined)

  const { bytes, embeddedText } = readEmbeddedTextIfEligible(hostPath, name, mimeType, rawBytes, context)

  return {
    type: 'file',
    name,
    ...(attachmentId !== undefined ? { attachmentId } : {}),
    ...(bytes !== undefined ? { bytes } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(hostPath !== undefined ? { hostPath } : {}),
    ...(embeddedText !== undefined ? { embeddedText } : {}),
  }
}

/**
 * Convert intermediate prompt blocks into final ACP `ContentBlock`s according
 * to whether the agent declared `promptCapabilities.embeddedContext`.
 */
export function resolvePromptContentBlocks(
  blocks: readonly ForwardContentBlock[],
  supportsEmbeddedContext: boolean,
): ResolvedAcpPromptBlock[] {
  const out: ResolvedAcpPromptBlock[] = []
  for (const block of blocks) {
    if (block.type !== 'file') {
      out.push(block)
      continue
    }
    if (supportsEmbeddedContext && block.embeddedText !== undefined) {
      const uri = block.hostPath !== undefined
        ? pathToFileUrl(block.hostPath)
        : (block.attachmentId !== undefined ? `attachment://${block.attachmentId}` : `file:///${encodePathSegment(block.name)}`)
      // Preserve the original filename & host path when the URI itself doesn't carry it.
      if (!uriEndsWithFileName(uri, block.name)) {
        out.push({ type: 'text', text: block.fallbackText ?? formatFileReferenceText(block) })
      }
      out.push({
        type: 'resource',
        resource: {
          uri,
          ...(block.mimeType !== undefined ? { mimeType: block.mimeType } : {}),
          text: block.embeddedText,
        },
      })
      continue
    }
    out.push({ type: 'text', text: block.fallbackText ?? formatFileReferenceText(block) })
  }
  return out
}

/**
 * Safety net at the wire boundary: when an agent does not declare
 * `promptCapabilities.embeddedContext`, downgrade any `resource` block into a
 * plain text reference carrying the filename and local path/URI instead of
 * dropping or rejecting it.
 */
export function downgradeUnsupportedResourceBlocks<T extends { type: string }>(
  blocks: readonly T[],
  supportsEmbeddedContext: boolean,
): Array<T | PromptTextContent> {
  if (supportsEmbeddedContext) return blocks as Array<T | PromptTextContent>
  let changed = false
  const out = blocks.map((block): T | PromptTextContent => {
    if (block.type !== 'resource') return block
    changed = true
    const resource = (block as unknown as { resource?: { uri?: unknown; text?: unknown } }).resource
    const uri = typeof resource?.uri === 'string' && resource.uri !== '' ? resource.uri : undefined
    const inlineText = typeof resource?.text === 'string' && resource.text !== '' ? resource.text : undefined
    const isFileUri = uri !== undefined && /^file:\/\//i.test(uri)
    const hostPath = uri !== undefined && (isFileUri || isAbsolutePath(uri))
      ? normalizeFileUrlToPath(uri)
      : undefined
    const name = hostPath !== undefined
      ? (baseNameOf(hostPath) || 'file')
      : (uri !== undefined ? (baseNameOf(uri) || 'file') : 'file')
    if (hostPath !== undefined) {
      return { type: 'text', text: formatFileReferenceText({ name, hostPath }) }
    }
    const header = uri !== undefined ? `[Attached file: ${name}]\nURI: ${uri}` : `[Attached file: ${name}]\nPath: unavailable`
    return {
      type: 'text',
      text: inlineText !== undefined ? `${header}\n\n${inlineText}` : header,
    }
  })
  return changed ? out : (blocks as Array<T | PromptTextContent>)
}
