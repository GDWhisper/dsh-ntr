/**
 * Browser-side preparation of a custom agent icon: validate the picked file,
 * decode it, downscale it to fit AGENT_ICON_PIXEL_SIZE, and emit a webp data
 * URL (png when the browser cannot encode webp) that satisfies the shared
 * `findAgentIconError` contract.
 *
 * WHY a data URL and not the raw upload: the icon is persisted in `agents.json`
 * and broadcast in every `agent/status` snapshot; a compact, bounded value
 * avoids shipping a multi-megabyte photo through the profile layer. The helper
 * takes a Blob (not a path) because it also runs in the browser bundle, where
 * no filesystem exists. No Node APIs are used.
 */
import { AGENT_ICON_MAX_LENGTH, findAgentIconError } from '../../protocol.ts'

/** Largest raw image accepted from a picker or drop, in bytes (8 MiB). */
export const AGENT_ICON_FILE_MAX_BYTES = 8 * 1024 * 1024

/** Longest edge of the stored icon, in CSS pixels. */
export const AGENT_ICON_PIXEL_SIZE = 128

/** WebP quality used for the canvas encode. */
const AGENT_ICON_QUALITY = 0.9

/**
 * MIME types accepted as picker input. Raster formats only: SVG is absent on
 * purpose because an SVG data URL can carry script and the stored value is
 * rendered inside an `<img>` from a persisted profile value.
 */
export const AGENT_ICON_INPUT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
] as const

const AGENT_ICON_INPUT_TYPE_SET: ReadonlySet<string> = new Set(AGENT_ICON_INPUT_TYPES)

/** Error codes surfaced by {@link imageFileToAgentIcon}; the field localizes them. */
export type AgentIconImageErrorCode =
  | 'unsupported-type'
  | 'too-large'
  | 'decode-failed'
  | 'encode-failed'
  | 'result-too-large'

const AGENT_ICON_IMAGE_ERROR_MESSAGES: Record<AgentIconImageErrorCode, string> = {
  'unsupported-type': 'agent icon must be a png, jpeg, webp, gif, bmp or avif image',
  'too-large': 'agent icon file is larger than 8 MB',
  'decode-failed': 'agent icon image could not be decoded',
  'encode-failed': 'agent icon image could not be encoded',
  'result-too-large': 'agent icon data URL exceeds the shared length limit',
}

/** Typed failure carrying the machine-readable code the field maps to copy. */
export class AgentIconImageError extends Error {
  readonly code: AgentIconImageErrorCode

  constructor(code: AgentIconImageErrorCode, message?: string) {
    super(message ?? AGENT_ICON_IMAGE_ERROR_MESSAGES[code])
    this.name = 'AgentIconImageError'
    this.code = code
  }
}

/** Whether a MIME type names an accepted raster image format (not svg). */
export function isAgentIconFileType(type: string): boolean {
  const normalized = typeof type === 'string' ? type.split(';', 1)[0]?.trim().toLowerCase() ?? '' : ''
  return AGENT_ICON_INPUT_TYPE_SET.has(normalized)
}

/**
 * Fit an image inside a `max` x `max` box, preserving its aspect ratio and
 * never upscaling. Invalid dimensions yield 0 x 0 so the caller can reject
 * the decode before allocating a canvas; `max` falls back to the icon bound
 * when it is not a usable positive number.
 */
export function agentIconTargetSize(
  width: number,
  height: number,
  max: number = AGENT_ICON_PIXEL_SIZE,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 }
  }
  const limit = Number.isFinite(max) && max >= 1 ? Math.floor(max) : AGENT_ICON_PIXEL_SIZE
  const scale = Math.min(1, limit / width, limit / height)
  return {
    width: Math.max(1, Math.min(limit, Math.round(width * scale))),
    height: Math.max(1, Math.min(limit, Math.round(height * scale))),
  }
}

interface DecodedAgentIcon {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

/** Decode the blob, preferring the bitmap API and falling back to an `<img>` object URL. */
async function decodeAgentIcon(file: Blob): Promise<DecodedAgentIcon> {
  if (typeof globalThis.createImageBitmap === 'function') {
    let bitmap: ImageBitmap
    try {
      bitmap = await globalThis.createImageBitmap(file)
    } catch {
      throw new AgentIconImageError('decode-failed')
    }
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => {
        try { bitmap.close() } catch { /* best-effort cleanup; the result is already decoded */ }
      },
    }
  }
  if (
    typeof globalThis.Image !== 'function'
    || typeof globalThis.URL !== 'function'
    || typeof globalThis.URL.createObjectURL !== 'function'
    || typeof globalThis.URL.revokeObjectURL !== 'function'
  ) {
    throw new AgentIconImageError('decode-failed')
  }
  let url: string
  try {
    url = globalThis.URL.createObjectURL(file)
  } catch {
    throw new AgentIconImageError('decode-failed')
  }
  try {
    const image = new globalThis.Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => { resolve() }
      image.onerror = () => { reject(new Error('decode-failed')) }
      image.src = url
    })
    return {
      source: image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      release: () => {
        try { globalThis.URL.revokeObjectURL(url) } catch { /* object URL cleanup is best effort */ }
      },
    }
  } catch {
    try { globalThis.URL.revokeObjectURL(url) } catch { /* object URL cleanup is best effort */ }
    throw new AgentIconImageError('decode-failed')
  }
}

/** Draw the decoded image onto a fresh canvas and encode it (webp first, png fallback). */
function renderAgentIcon(source: CanvasImageSource, target: { width: number; height: number }): string {
  if (typeof document === 'undefined') throw new AgentIconImageError('encode-failed')
  try {
    const canvas = document.createElement('canvas')
    canvas.width = target.width
    canvas.height = target.height
    const context = canvas.getContext('2d')
    if (context === null) throw new AgentIconImageError('encode-failed')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.clearRect(0, 0, target.width, target.height)
    context.drawImage(source, 0, 0, target.width, target.height)
    let encoded = canvas.toDataURL('image/webp', AGENT_ICON_QUALITY)
    // Browsers without a webp encoder silently answer a png data URL from
    // toDataURL('image/webp'); ask explicitly for png so the fallback is clear.
    if (!encoded.startsWith('data:image/webp')) encoded = canvas.toDataURL('image/png')
    return encoded
  } catch (error) {
    if (error instanceof AgentIconImageError) throw error
    throw new AgentIconImageError('encode-failed')
  }
}

/**
 * Turn a picked image file into the compact data URL stored on the agent.
 *
 * Order of checks: input MIME -> input byte cap -> decode -> downscale ->
 * encode -> shared data-URL length/format contract. Every failure is an
 * {@link AgentIconImageError} so the field can show a localized reason. Both
 * the decoded bitmap and the fallback object URL are released in `finally`.
 */
export async function imageFileToAgentIcon(file: Blob): Promise<string> {
  if (!isAgentIconFileType(file.type)) throw new AgentIconImageError('unsupported-type')
  if (file.size > AGENT_ICON_FILE_MAX_BYTES) throw new AgentIconImageError('too-large')
  let decoded: DecodedAgentIcon | undefined
  try {
    decoded = await decodeAgentIcon(file)
    const target = agentIconTargetSize(decoded.width, decoded.height, AGENT_ICON_PIXEL_SIZE)
    if (target.width <= 0 || target.height <= 0) throw new AgentIconImageError('decode-failed')
    const dataUrl = renderAgentIcon(decoded.source, target)
    if (dataUrl.length > AGENT_ICON_MAX_LENGTH) throw new AgentIconImageError('result-too-large')
    if (findAgentIconError(dataUrl) !== undefined) throw new AgentIconImageError('encode-failed')
    return dataUrl
  } finally {
    decoded?.release()
  }
}
