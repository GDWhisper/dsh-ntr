/**
 * Host-side persistence and ACP content-block conversion for files and images
 * uploaded through the personal assistant composer.
 *
 * Non-image files are saved under `<assistantCwd>/.attachments/` (`0o600`) so
 * the peer agent can inspect them on disk, and small valid UTF-8 text files
 * reuse `src/impl/file-attachments.ts` (`MAX_EMBEDDED_TEXT_BYTES`,
 * `guessFileMimeType`, `resolvePromptContentBlocks`) to emit ACP `resource`
 * blocks (which `AgentBridge.runPrompt` automatically downgrades to file-path
 * text references when the agent does not declare `embeddedContext`).
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ContentBlock } from '@agentclientprotocol/sdk'
import {
  MAX_EMBEDDED_TEXT_BYTES,
  guessFileMimeType,
  isKnownBinaryFile,
  resolvePromptContentBlocks,
  type ForwardContentBlock,
} from '../impl/file-attachments.ts'
import {
  ASSISTANT_ATTACHMENT_MAX_BYTES,
  ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES,
  type AssistantAttachmentInput,
  type AssistantAttachmentView,
} from '../protocol/assistant.ts'

const ATTACHMENTS_DIR_NAME = '.attachments'
/** Leave generous room for `${nowMs}-${8hex}-` prefix under POSIX 255-byte component limits. */
const SAFE_NAME_MAX_BYTES = 180
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_RE = /[<>:"/\\|?*\u0000-\u001f\u007f]/g

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf-8') <= maxBytes) return value
  let out = ''
  let bytes = 0
  for (const ch of Array.from(value)) {
    const chBytes = Buffer.byteLength(ch, 'utf-8')
    if (bytes + chBytes > maxBytes) break
    out += ch
    bytes += chBytes
  }
  return out
}

function sanitizeAttachmentFileName(rawName: string): string {
  const leaf = basename(rawName.replace(/\\/g, '/'))
  const cleaned = leaf
    .replace(UNSAFE_NAME_RE, '_')
    .replace(/\.+/g, '.')
    .trim()
    .replace(/[. ]+$/g, '')
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'attachment'
  if (Buffer.byteLength(cleaned, 'utf-8') <= SAFE_NAME_MAX_BYTES) return cleaned
  const dot = cleaned.lastIndexOf('.')
  if (dot > 0) {
    const ext = cleaned.slice(dot)
    const extBytes = Buffer.byteLength(ext, 'utf-8')
    if (extBytes > 0 && extBytes <= 24) {
      const stem = truncateUtf8(cleaned.slice(0, dot), Math.max(1, SAFE_NAME_MAX_BYTES - extBytes)).replace(/[. ]+$/g, '')
      return `${stem === '' ? 'attachment' : stem}${ext}`
    }
  }
  return truncateUtf8(cleaned, SAFE_NAME_MAX_BYTES).replace(/[. ]+$/g, '') || 'attachment'
}

function decodeEmbeddedText(bytes: Buffer, name: string, mimeType: string | undefined): string | undefined {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_EMBEDDED_TEXT_BYTES) return undefined
  if (isKnownBinaryFile(name, mimeType)) return undefined
  // Reject obvious binary payloads containing NUL bytes.
  if (bytes.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function cleanMimeType(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const base = raw.split(';', 1)[0].trim().toLowerCase()
  return base === '' ? undefined : base
}

function imageMimeTypeOf(att: AssistantAttachmentInput): string {
  const declared = cleanMimeType(att.mimeType)
  if (declared !== undefined && declared.startsWith('image/')) return declared
  const lower = att.name.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  return 'image/png'
}

function removeFilesBestEffort(paths: readonly string[]): void {
  for (const filePath of paths) {
    try { rmSync(filePath, { force: true }) } catch { /* best-effort rollback */ }
  }
}

export interface PreparedAssistantPrompt {
  /** Final ACP `ContentBlock[]` passed to `port.prompt`. */
  blocks: ContentBlock[]
  /** Lightweight metadata kept on `AssistantChatMessage` (no raw base64). */
  views: AssistantAttachmentView[]
  /** Plain fallback text stored on `AssistantChatMessage.text`. */
  displayText: string
  /** Best-effort rollback for files written to `<cwd>/.attachments/` if prompt submission fails. */
  cleanup: () => void
}

/**
 * Convert validated user text + uploaded attachments into ACP `ContentBlock[]`,
 * persisting non-image files under `<workspaceCwd>/.attachments/` (`0o600`).
 */
export function prepareAssistantPromptBlocks(
  text: string,
  attachments: readonly AssistantAttachmentInput[],
  workspaceCwd: string,
  nowMs: number = Date.now(),
): PreparedAssistantPrompt {
  const forwardBlocks: ForwardContentBlock[] = []
  const views: AssistantAttachmentView[] = []
  const writtenPaths: string[] = []
  if (text !== '') forwardBlocks.push({ type: 'text', text })

  let totalBytes = 0
  let dirReady = false
  const dir = join(workspaceCwd, ATTACHMENTS_DIR_NAME)

  try {
    for (const att of attachments) {
      const bytes = att.data === '' ? Buffer.alloc(0) : Buffer.from(att.data, 'base64')
      if (bytes.byteLength > ASSISTANT_ATTACHMENT_MAX_BYTES) {
        throw new Error(`Attachment "${att.name}" exceeds ${String(ASSISTANT_ATTACHMENT_MAX_BYTES)} bytes`)
      }
      totalBytes += bytes.byteLength
      if (totalBytes > ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES) {
        throw new Error(`Total attachment size exceeds ${String(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)} bytes`)
      }

      if (att.kind === 'image') {
        const mimeType = imageMimeTypeOf(att)
        forwardBlocks.push({
          type: 'image',
          data: bytes.toString('base64'),
          mimeType,
        })
        views.push({ kind: 'image', name: att.name, mimeType, bytes: bytes.byteLength })
        continue
      }

      if (!dirReady) {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        dirReady = true
      }
      const safeName = sanitizeAttachmentFileName(att.name)
      const uniquePrefix = `${String(nowMs)}-${randomBytes(4).toString('hex')}`
      const hostPath = join(dir, `${uniquePrefix}-${safeName}`)
      writeFileSync(hostPath, bytes, { mode: 0o600 })
      writtenPaths.push(hostPath)
      const mimeType = cleanMimeType(att.mimeType) ?? guessFileMimeType(att.name)
      const embeddedText = decodeEmbeddedText(bytes, att.name, mimeType)
      forwardBlocks.push({
        type: 'file',
        name: att.name,
        bytes: bytes.byteLength,
        ...(mimeType === undefined ? {} : { mimeType }),
        hostPath,
        ...(embeddedText === undefined ? {} : { embeddedText }),
      })
      views.push({
        kind: 'file',
        name: att.name,
        ...(mimeType === undefined ? {} : { mimeType }),
        bytes: bytes.byteLength,
      })
    }
  } catch (err) {
    removeFilesBestEffort(writtenPaths)
    throw err
  }

  // Emit `resource` blocks for small UTF-8 files; `AgentBridge.runPrompt`
  // downgrades them to plain file-path text references on agents without
  // `promptCapabilities.embeddedContext`.
  const resolved = resolvePromptContentBlocks(forwardBlocks, true) as ContentBlock[]
  return {
    blocks: resolved,
    views,
    displayText: text,
    cleanup: () => { removeFilesBestEffort(writtenPaths) },
  }
}
