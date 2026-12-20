// @vitest-environment jsdom
/**
 * Pure logic and error paths of the agent icon upload helper. Bitmap decode,
 * the 2d context and toDataURL are stubbed per case: jsdom has no canvas
 * backend and no image is fetched. Both decode paths (createImageBitmap and
 * the object-URL <img> fallback) are covered, including their cleanup.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_ICON_FILE_MAX_BYTES,
  AGENT_ICON_INPUT_TYPES,
  AGENT_ICON_PIXEL_SIZE,
  AgentIconImageError,
  agentIconTargetSize,
  imageFileToAgentIcon,
  isAgentIconFileType,
  type AgentIconImageErrorCode,
} from '../../src/client/panel/agent-icon-upload.ts'
import { AGENT_ICON_MAX_LENGTH } from '../../src/protocol.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function pngFile(bytes = 16): File {
  return new File([new Uint8Array(bytes)], 'icon.png', { type: 'image/png' })
}

async function rejection(promise: Promise<unknown>): Promise<AgentIconImageError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AgentIconImageError)
    return error as AgentIconImageError
  }
  throw new Error('expected imageFileToAgentIcon to reject')
}

function stubBitmap(width: number, height: number) {
  const close = vi.fn()
  const create = vi.fn(async () => ({ width, height, close }))
  vi.stubGlobal('createImageBitmap', create)
  return { close, create }
}

function stubContext() {
  const context = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    clearRect: vi.fn(),
    drawImage: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  return context
}

describe('agent icon upload constants and file types', () => {
  it('pins the documented bounds', () => {
    expect(AGENT_ICON_FILE_MAX_BYTES).toBe(8 * 1024 * 1024)
    expect(AGENT_ICON_PIXEL_SIZE).toBe(128)
    expect(AGENT_ICON_MAX_LENGTH).toBe(200_000)
  })

  it('accepts only the six supported raster MIME types, never svg', () => {
    expect([...AGENT_ICON_INPUT_TYPES]).toEqual(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'])
    for (const type of AGENT_ICON_INPUT_TYPES) expect(isAgentIconFileType(type)).toBe(true)
    expect(isAgentIconFileType('IMAGE/PNG')).toBe(true)
    expect(isAgentIconFileType('image/jpeg; charset=binary')).toBe(true)
    for (const type of ['', 'image/svg+xml', 'image/svg', 'image/x-icon', 'image/vnd.microsoft.icon', 'text/plain', 'application/octet-stream']) {
      expect(isAgentIconFileType(type)).toBe(false)
    }
  })
})

describe('agentIconTargetSize', () => {
  it('fits inside the box, preserves the aspect ratio, and never upscales', () => {
    expect(agentIconTargetSize(512, 256)).toEqual({ width: 128, height: 64 })
    expect(agentIconTargetSize(256, 512)).toEqual({ width: 64, height: 128 })
    expect(agentIconTargetSize(64, 32)).toEqual({ width: 64, height: 32 })
    expect(agentIconTargetSize(128, 128)).toEqual({ width: 128, height: 128 })
    expect(agentIconTargetSize(300, 300, 64)).toEqual({ width: 64, height: 64 })
    expect(agentIconTargetSize(333, 222)).toEqual({ width: 128, height: 85 })
  })

  it('returns 0 x 0 for unusable dimensions so the caller can reject the decode', () => {
    for (const [width, height] of [[0, 10], [10, 0], [-1, 5], [Number.NaN, 10], [10, Number.POSITIVE_INFINITY]] as const) {
      expect(agentIconTargetSize(width, height)).toEqual({ width: 0, height: 0 })
    }
  })
})

describe('AgentIconImageError', () => {
  it('carries a stable name, code and default message', () => {
    const code: AgentIconImageErrorCode = 'too-large'
    const error = new AgentIconImageError(code)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('AgentIconImageError')
    expect(error.code).toBe('too-large')
    expect(error.message).toContain('8 MB')
  })
})

describe('imageFileToAgentIcon: encoding', () => {
  it('draws a downscaled bitmap onto the canvas and returns webp at quality 0.9', async () => {
    const { close, create } = stubBitmap(512, 256)
    const context = stubContext()
    let drawn: HTMLCanvasElement | undefined
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, type?: string) {
      drawn = this
      return type === 'image/webp' ? 'data:image/webp;base64,QUJD' : 'data:image/png;base64,QUJD'
    })
    const file = pngFile()
    const result = await imageFileToAgentIcon(file)
    expect(result).toBe('data:image/webp;base64,QUJD')
    expect(create).toHaveBeenCalledWith(file)
    expect(drawn?.width).toBe(128)
    expect(drawn?.height).toBe(64)
    expect(context.imageSmoothingEnabled).toBe(true)
    expect(context.imageSmoothingQuality).toBe('high')
    expect(context.clearRect).toHaveBeenCalledWith(0, 0, 128, 64)
    expect(context.drawImage).toHaveBeenCalledWith(expect.objectContaining({ width: 512, height: 256 }), 0, 0, 128, 64)
    expect(toDataURL).toHaveBeenNthCalledWith(1, 'image/webp', 0.9)
    expect(toDataURL).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('falls back to png when the browser cannot produce webp', async () => {
    stubBitmap(100, 50)
    stubContext()
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValueOnce('data:,')
      .mockReturnValueOnce('data:image/png;base64,QUJD')
    await expect(imageFileToAgentIcon(pngFile())).resolves.toBe('data:image/png;base64,QUJD')
    expect(toDataURL).toHaveBeenNthCalledWith(1, 'image/webp', 0.9)
    expect(toDataURL).toHaveBeenNthCalledWith(2, 'image/png')
  })
})

describe('imageFileToAgentIcon: rejections', () => {
  it('rejects unsupported input types before decoding', async () => {
    const create = vi.fn()
    vi.stubGlobal('createImageBitmap', create)
    for (const type of ['image/svg+xml', 'image/x-icon', 'text/plain', '']) {
      const error = await rejection(imageFileToAgentIcon(new File(['x'], 'x', { type })))
      expect(error.name).toBe('AgentIconImageError')
      expect(error.code).toBe('unsupported-type')
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('rejects files over the 8 MB cap; the exact cap still reaches decoding', async () => {
    const tooBig = { type: 'image/png', size: AGENT_ICON_FILE_MAX_BYTES + 1 } as Blob
    expect((await rejection(imageFileToAgentIcon(tooBig))).code).toBe('too-large')
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('not an image') }))
    const atCap = { type: 'image/png', size: AGENT_ICON_FILE_MAX_BYTES } as Blob
    expect((await rejection(imageFileToAgentIcon(atCap))).code).toBe('decode-failed')
  })

  it('maps a failed bitmap decode to decode-failed', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('broken') }))
    expect((await rejection(imageFileToAgentIcon(pngFile()))).code).toBe('decode-failed')
  })

  it('maps a missing 2d context to encode-failed and still closes the bitmap', async () => {
    const { close } = stubBitmap(64, 64)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    expect((await rejection(imageFileToAgentIcon(pngFile()))).code).toBe('encode-failed')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('maps a throwing toDataURL to encode-failed', async () => {
    const { close } = stubBitmap(64, 64)
    stubContext()
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => { throw new Error('tainted') })
    expect((await rejection(imageFileToAgentIcon(pngFile()))).code).toBe('encode-failed')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('rejects an encoded result over the shared length limit', async () => {
    const { close } = stubBitmap(64, 64)
    stubContext()
    const huge = `data:image/webp;base64,${'A'.repeat(AGENT_ICON_MAX_LENGTH)}`
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(huge)
    expect((await rejection(imageFileToAgentIcon(pngFile()))).code).toBe('result-too-large')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('rejects an encoded result that is not an accepted icon data URL', async () => {
    stubBitmap(64, 64)
    stubContext()
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/svg+xml;base64,QUJD')
    expect((await rejection(imageFileToAgentIcon(pngFile()))).code).toBe('encode-failed')
  })
})

describe('imageFileToAgentIcon: object URL fallback', () => {
  function stubImageLoader(shouldFail: boolean) {
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      naturalWidth = 96
      naturalHeight = 48
      width = 96
      height = 48
      private current = ''
      get src(): string { return this.current }
      set src(value: string) {
        this.current = value
        queueMicrotask(() => { if (shouldFail) this.onerror?.(); else this.onload?.() })
      }
    }
    vi.stubGlobal('Image', FakeImage)
  }

  function stubObjectUrl() {
    const createObjectURL = vi.fn(() => 'blob:icon')
    const revokeObjectURL = vi.fn()
    class MockURL extends URL {}
    Object.defineProperty(MockURL, 'createObjectURL', { value: createObjectURL })
    Object.defineProperty(MockURL, 'revokeObjectURL', { value: revokeObjectURL })
    vi.stubGlobal('URL', MockURL)
    return { createObjectURL, revokeObjectURL }
  }

  it('falls back to an Image object URL when createImageBitmap is unavailable and revokes it after drawing', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    stubImageLoader(false)
    const { createObjectURL, revokeObjectURL } = stubObjectUrl()
    const context = stubContext()
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,QUJD')
    const file = pngFile()
    const result = await imageFileToAgentIcon(file)
    expect(result).toBe('data:image/webp;base64,QUJD')
    expect(createObjectURL).toHaveBeenCalledWith(file)
    expect(context.drawImage).toHaveBeenCalledWith(expect.objectContaining({ naturalWidth: 96 }), 0, 0, 96, 48)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:icon')
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('revokes the object URL when the img decode fails', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    stubImageLoader(true)
    const { revokeObjectURL } = stubObjectUrl()
    const error = await rejection(imageFileToAgentIcon(pngFile()))
    expect(error.code).toBe('decode-failed')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:icon')
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
  })
})
