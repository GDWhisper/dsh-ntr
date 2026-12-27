/**
 * Browser-side helpers for reading, validating, and formatting files/images
 * attached in the personal assistant composer (button, drag-and-drop, paste).
 */
import {
  ASSISTANT_ATTACHMENT_MAX_BYTES,
  ASSISTANT_ATTACHMENTS_MAX,
  ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES,
  type AssistantAttachmentInput,
} from '../protocol/assistant.ts'

export interface AssistantDraftAttachment extends AssistantAttachmentInput {
  /** Local key for React rendering and removal before send. */
  localId: string
  /** Optional `blob:` URL created for image thumbnail previews (revoked on removal/unmount). */
  previewUrl?: string
}

let localAttachmentSeq = 0

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${String(Math.max(0, Math.round(bytes)))} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function isImageFile(file: File): boolean {
  const mime = file.type.split(';', 1)[0].trim().toLowerCase()
  // Treat SVG as a text file so agents can read its source and vision-only image checks do not reject it.
  if (mime === 'image/svg+xml' || /\.svg$/i.test(file.name)) return false
  if (mime.startsWith('image/')) return true
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)
}

function fallbackName(file: File, kind: 'image' | 'file'): string {
  const trimmed = file.name.trim()
  if (trimmed !== '') return trimmed
  if (kind === 'image') {
    const ext = file.type.toLowerCase().split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'png'
    return `image-${String(localAttachmentSeq + 1)}.${ext}`
  }
  return `file-${String(localAttachmentSeq + 1)}`
}

export function extractClipboardFiles(data: DataTransfer | null | undefined): File[] {
  if (data === null || data === undefined) return []
  const files: File[] = []
  if (data.items !== undefined && data.items.length > 0) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file !== null) files.push(file)
    }
    if (files.length > 0) return files
  }
  if (data.files !== undefined && data.files.length > 0) {
    return Array.from(data.files)
  }
  return []
}

export async function readAssistantDraftAttachments(
  files: readonly File[],
  existing: readonly AssistantDraftAttachment[],
  label: (zh: string, en: string) => string,
): Promise<{ added: AssistantDraftAttachment[]; error?: string }> {
  const added: AssistantDraftAttachment[] = []
  let totalBytes = existing.reduce((sum, item) => sum + item.bytes, 0)
  let error: string | undefined

  for (const file of files) {
    if (existing.length + added.length >= ASSISTANT_ATTACHMENTS_MAX) {
      error = label(
        `单条消息最多添加 ${String(ASSISTANT_ATTACHMENTS_MAX)} 个附件`,
        `Up to ${String(ASSISTANT_ATTACHMENTS_MAX)} attachments per message`,
      )
      break
    }
    const kind = isImageFile(file) ? 'image' : 'file'
    const name = fallbackName(file, kind)
    if (file.size > ASSISTANT_ATTACHMENT_MAX_BYTES) {
      error = label(
        `「${name}」超过 ${formatAttachmentBytes(ASSISTANT_ATTACHMENT_MAX_BYTES)} 上限`,
        `"${name}" exceeds the ${formatAttachmentBytes(ASSISTANT_ATTACHMENT_MAX_BYTES)} limit`,
      )
      continue
    }
    if (totalBytes + file.size > ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES) {
      error = label(
        `附件总大小超过 ${formatAttachmentBytes(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)} 上限`,
        `Total attachment size exceeds the ${formatAttachmentBytes(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)} limit`,
      )
      continue
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer())
      if (buf.byteLength > ASSISTANT_ATTACHMENT_MAX_BYTES) {
        error = label(
          `「${name}」超过 ${formatAttachmentBytes(ASSISTANT_ATTACHMENT_MAX_BYTES)} 上限`,
          `"${name}" exceeds the ${formatAttachmentBytes(ASSISTANT_ATTACHMENT_MAX_BYTES)} limit`,
        )
        continue
      }
      if (totalBytes + buf.byteLength > ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES) {
        error = label(
          `附件总大小超过 ${formatAttachmentBytes(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)} 上限`,
          `Total attachment size exceeds the ${formatAttachmentBytes(ASSISTANT_ATTACHMENTS_TOTAL_MAX_BYTES)} limit`,
        )
        continue
      }
      totalBytes += buf.byteLength
      const localId = `att-${String(++localAttachmentSeq)}`
      const mimeType = file.type.trim().toLowerCase() || undefined
      const previewUrl =
        kind === 'image' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file)
          : undefined
      added.push({
        localId,
        kind,
        name,
        ...(mimeType === undefined ? {} : { mimeType }),
        data: bytesToBase64(buf),
        bytes: buf.byteLength,
        ...(previewUrl === undefined ? {} : { previewUrl }),
      })
    } catch {
      error = label(`读取附件「${name}」失败`, `Failed to read attachment "${name}"`)
    }
  }

  return { added, ...(error === undefined ? {} : { error }) }
}

export function revokeDraftAttachmentPreviews(items: readonly AssistantDraftAttachment[]): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
  for (const item of items) {
    if (item.previewUrl !== undefined) URL.revokeObjectURL(item.previewUrl)
  }
}
