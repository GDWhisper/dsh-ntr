// @vitest-environment jsdom
/**
 * The settings-panel agent icon field: URL editing / clearing / validation,
 * data-URL draft hiding, drag-drop, file picker, per-code file errors, busy and
 * disabled states. imageFileToAgentIcon is mocked (partial module mock) so
 * drop tests never need a canvas backend.
 */
import { useState, type ComponentProps } from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentIconField } from '../../src/client/panel/agent-icon-field.tsx'
import { AGENT_ICON_FIELD_STYLE } from '../../src/client/panel/agent-icon-field-style.ts'
import {
  AGENT_ICON_INPUT_TYPES,
  AgentIconImageError,
  imageFileToAgentIcon,
} from '../../src/client/panel/agent-icon-upload.ts'
import type { AcpStore } from '../../src/client/store.ts'
import { AGENT_ICON_MAX_LENGTH } from '../../src/protocol.ts'

vi.mock('../../src/client/panel/agent-icon-upload.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/panel/agent-icon-upload.ts')>()
  return { ...actual, imageFileToAgentIcon: vi.fn() }
})

const uploadMock = vi.mocked(imageFileToAgentIcon)

beforeEach(() => { uploadMock.mockReset() })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const acpZh = { label: (zh: string) => zh } as unknown as AcpStore
const acpEn = { label: (_zh: string, en: string) => en } as unknown as AcpStore

function pngFile(name = 'icon.png'): File {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })
}

function zoneOf(container: HTMLElement): HTMLElement {
  return container.querySelector('.dwa-icon-field-drop') as HTMLElement
}

function urlInput(name = '图标链接'): HTMLInputElement {
  return screen.getByLabelText(name) as HTMLInputElement
}

/** A tiny controlled parent: the field is controlled, so edits only stick when the caller updates value. */
function renderField(options: { initial?: string; disabled?: boolean; acp?: AcpStore; agentId?: string; title?: string } = {}) {
  const onChange = vi.fn()
  function Controlled() {
    const [value, setValue] = useState(options.initial ?? '')
    return (
      <AgentIconField
        acp={options.acp ?? acpZh}
        agentId={options.agentId ?? 'my-agent'}
        title={options.title ?? 'My Agent'}
        value={value}
        disabled={options.disabled}
        onChange={next => { onChange(next); setValue(next) }}
      />
    )
  }
  const view = render(<Controlled />)
  return { ...view, onChange }
}

describe('AgentIconField: initial render', () => {
  it('renders the label, avatar preview, URL box, picker, hint, and no remove until an icon exists', () => {
    const { container } = renderField()
    expect(screen.getByText('图标（可选）')).toBeTruthy()
    expect(container.querySelector('.dwa-icon-field-preview .dwa-agent-avatar')?.textContent).toBe('MY')
    const input = urlInput()
    expect(input.placeholder).toBe('https://…')
    expect(input.value).toBe('')
    expect(input.getAttribute('aria-label')).toBe('图标链接')
    expect(screen.getByRole('textbox', { name: '图标链接' })).toBe(input)
    expect(screen.getByRole('button', { name: '选择图片' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '移除图标' })).toBeNull()
    expect(container.querySelector('.dwa-icon-field-hint')?.textContent).toContain('图片链接')
    expect(container.querySelector('.dwa-icon-field-hint')?.textContent).toContain('默认图标')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps a stored data URL out of the URL input while still previewing it', () => {
    const dataUrl = 'data:image/png;base64,QUJD'
    const { container } = renderField({ initial: dataUrl })
    expect(urlInput().value).toBe('')
    expect(container.querySelector('.dwa-icon-field-preview img')?.getAttribute('src')).toBe(dataUrl)
    expect(screen.getByRole('button', { name: '移除图标' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('AgentIconField: URL editing', () => {
  it('typing a URL replaces a stored data URL, invalid text shows localized validation, and clearing removes the icon', () => {
    const { container, onChange } = renderField({ initial: 'data:image/png;base64,QUJD' })
    const input = urlInput()
    expect(input.value).toBe('')

    fireEvent.change(input, { target: { value: 'https://example.com/new.png' } })
    expect(onChange).toHaveBeenLastCalledWith('https://example.com/new.png')
    expect(input.value).toBe('https://example.com/new.png')
    expect(container.querySelector('.dwa-icon-field-preview img')?.getAttribute('src')).toBe('https://example.com/new.png')
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
    expect(onChange).toHaveBeenLastCalledWith('javascript:alert(1)')
    expect(screen.getByRole('alert').textContent).toContain('请输入以 http:// 或 https:// 开头的图片链接')
    expect(screen.getByRole('button', { name: '移除图标' })).toBeTruthy()

    fireEvent.change(input, { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(input.value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: '移除图标' })).toBeNull()
    expect(container.querySelector('.dwa-icon-field-preview .dwa-agent-avatar')?.textContent).toBe('MY')
  })

  it('localizes the shared validation for bad data URLs and over-long links', () => {
    const { unmount } = renderField({ initial: 'data:image/svg+xml;base64,PHN2Zz4=' })
    expect(urlInput().value).toBe('')
    expect(screen.getByRole('alert').textContent).toContain('图标 data URL 必须是 base64 编码的 PNG、JPEG、WebP、GIF、BMP 或 AVIF 图片')
    unmount()
    renderField({ initial: `https://example.com/${'a'.repeat(AGENT_ICON_MAX_LENGTH)}` })
    expect(screen.getByRole('alert').textContent).toContain('链接过长')
  })

  it('removes the icon and clears the URL draft', () => {
    const { onChange } = renderField({ initial: 'https://example.com/a.png' })
    expect(urlInput().value).toBe('https://example.com/a.png')
    fireEvent.click(screen.getByRole('button', { name: '移除图标' }))
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(urlInput().value).toBe('')
    expect(screen.queryByRole('button', { name: '移除图标' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('syncs the local draft when the form value or the agent changes externally', () => {
    const props = { acp: acpZh, agentId: 'my-agent', title: 'My Agent', onChange: vi.fn() }
    const { container, rerender } = render(<AgentIconField {...props} value="data:image/png;base64,QUJD" />)
    expect(urlInput().value).toBe('')
    rerender(<AgentIconField {...props} value="https://example.com/a.png" />)
    expect(urlInput().value).toBe('https://example.com/a.png')
    rerender(<AgentIconField {...props} value="data:image/png;base64,QUJD" />)
    expect(urlInput().value).toBe('')
    expect(container.querySelector('.dwa-icon-field-preview img')?.getAttribute('src')).toBe('data:image/png;base64,QUJD')
    rerender(<AgentIconField {...props} agentId="other-agent" title="Other Agent" value="" />)
    expect(urlInput().value).toBe('')
    expect(container.querySelector('.dwa-icon-field-preview .dwa-agent-avatar')?.textContent).toBe('OT')
  })
})

describe('AgentIconField: drag and drop', () => {
  it('highlights on drag, prevents default on dragover, and uploads the first image file on drop', async () => {
    uploadMock.mockResolvedValue('data:image/webp;base64,QUJD')
    const { container, onChange } = renderField({ initial: 'https://example.com/old.png' })
    const zone = zoneOf(container)
    const note = new File(['hello'], 'note.txt', { type: 'text/plain' })
    const first = pngFile('first.png')
    const second = pngFile('second.png')
    fireEvent.dragEnter(zone, { dataTransfer: { files: [note, first, second] } })
    expect(zone.classList.contains('is-dragover')).toBe(true)
    const over = createEvent.dragOver(zone, { dataTransfer: { files: [note, first, second] } })
    fireEvent(zone, over)
    expect(over.defaultPrevented).toBe(true)
    expect(zone.classList.contains('is-dragover')).toBe(true)
    fireEvent.dragLeave(zone, { relatedTarget: null })
    expect(zone.classList.contains('is-dragover')).toBe(false)
    fireEvent.dragEnter(zone, { dataTransfer: { files: [note, first, second] } })
    expect(zone.classList.contains('is-dragover')).toBe(true)
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { files: [note, first, second] } })
    })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('data:image/webp;base64,QUJD'))
    expect(uploadMock).toHaveBeenCalledTimes(1)
    expect(uploadMock.mock.calls[0]?.[0]).toBe(first)
    expect(zone.classList.contains('is-dragover')).toBe(false)
    expect(urlInput().value).toBe('')
  })

  it('falls back to the first dropped file when none is an accepted image so the helper can report the type', async () => {
    uploadMock.mockRejectedValueOnce(new AgentIconImageError('unsupported-type'))
    const { container } = renderField()
    const note = new File(['hello'], 'note.txt', { type: 'text/plain' })
    const other = new File(['x'], 'other.bin', { type: 'application/octet-stream' })
    await act(async () => {
      fireEvent.drop(zoneOf(container), { dataTransfer: { files: [note, other] } })
    })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('不支持这种图片格式'))
    expect(uploadMock.mock.calls[0]?.[0]).toBe(note)
  })
})

describe('AgentIconField: file picker', () => {
  it('opens the hidden raster-only picker and uploads the chosen file', async () => {
    uploadMock.mockResolvedValue('data:image/webp;base64,QUJD')
    const { container, onChange } = renderField()
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeTruthy()
    expect(fileInput.accept).toBe(AGENT_ICON_INPUT_TYPES.join(','))
    expect(fileInput.accept).not.toContain('svg')
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: '选择图片' }))
    expect(clickSpy).toHaveBeenCalledTimes(1)
    const file = pngFile()
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [file] } })
    })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('data:image/webp;base64,QUJD'))
    expect(uploadMock).toHaveBeenCalledTimes(1)
    expect(uploadMock.mock.calls[0]?.[0]).toBe(file)
  })
})

describe('AgentIconField: busy state', () => {
  it('blocks the other controls while preparing a file and then publishes the data URL', async () => {
    let resolve!: (value: string) => void
    uploadMock.mockReturnValueOnce(new Promise<string>(r => { resolve = r }))
    const { container, onChange } = renderField({ initial: 'https://example.com/old.png' })
    const root = container.querySelector('.dwa-icon-field') as HTMLElement
    const zone = zoneOf(container)
    fireEvent.drop(zone, { dataTransfer: { files: [pngFile()] } })
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('正在处理图片…'))
    expect(root.getAttribute('aria-busy')).toBe('true')
    expect(root.classList.contains('is-busy')).toBe(true)
    expect((screen.getByRole('button', { name: '选择图片' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '移除图标' }) as HTMLButtonElement).disabled).toBe(true)
    expect(urlInput().disabled).toBe(true)
    expect(container.querySelector('input[type="file"]')?.hasAttribute('disabled')).toBe(true)
    // A second drop while busy must not start a second read.
    fireEvent.drop(zone, { dataTransfer: { files: [pngFile()] } })
    expect(uploadMock).toHaveBeenCalledTimes(1)
    await act(async () => { resolve('data:image/webp;base64,QUJD') })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('data:image/webp;base64,QUJD'))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(root.getAttribute('aria-busy')).toBeNull()
    expect(root.classList.contains('is-busy')).toBe(false)
    expect((screen.getByRole('button', { name: '选择图片' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: '移除图标' }) as HTMLButtonElement).disabled).toBe(false)
    expect(urlInput().disabled).toBe(false)
    expect(urlInput().value).toBe('')
    expect(container.querySelector('.dwa-icon-field-preview img')?.getAttribute('src')).toBe('data:image/webp;base64,QUJD')
  })

  it('drops an upload that resolves after the field unmounts', async () => {
    let resolve!: (value: string) => void
    uploadMock.mockReturnValueOnce(new Promise<string>(r => { resolve = r }))
    const { container, onChange, unmount } = renderField()
    fireEvent.drop(zoneOf(container), { dataTransfer: { files: [pngFile()] } })
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('正在处理图片…'))
    unmount()
    await act(async () => { resolve('data:image/webp;base64,QUJD') })
    expect(onChange).not.toHaveBeenCalledWith('data:image/webp;base64,QUJD')
  })
})

describe('AgentIconField: file errors', () => {
  it.each([
    ['unsupported-type', '不支持这种图片格式'],
    ['too-large', '图片超过 8 MB'],
    ['decode-failed', '无法读取这张图片'],
    ['encode-failed', '浏览器无法生成图标'],
    ['result-too-large', '缩放后的图标仍然太大'],
  ] as const)('shows localized copy for %s', async (code, text) => {
    uploadMock.mockRejectedValueOnce(new AgentIconImageError(code))
    const { container, onChange } = renderField()
    await act(async () => {
      fireEvent.drop(zoneOf(container), { dataTransfer: { files: [pngFile()] } })
    })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(text))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    expect((screen.getByRole('button', { name: '选择图片' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('shows the generic message for an unclassified failure and clears it on the next edit', async () => {
    uploadMock.mockRejectedValueOnce(new Error('boom'))
    const { container, onChange } = renderField()
    await act(async () => {
      fireEvent.drop(zoneOf(container), { dataTransfer: { files: [pngFile()] } })
    })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('图片处理失败'))
    fireEvent.change(urlInput(), { target: { value: 'https://example.com/next.png' } })
    expect(onChange).toHaveBeenLastCalledWith('https://example.com/next.png')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('AgentIconField: disabled and English locale', () => {
  it('disables every control and ignores drag/drop while disabled', () => {
    const { container } = renderField({ initial: 'https://example.com/a.png', disabled: true })
    expect(urlInput().disabled).toBe(true)
    expect((screen.getByRole('button', { name: '选择图片' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '移除图标' }) as HTMLButtonElement).disabled).toBe(true)
    const zone = zoneOf(container)
    fireEvent.dragEnter(zone, { dataTransfer: { files: [pngFile()] } })
    expect(zone.classList.contains('is-dragover')).toBe(false)
    fireEvent.drop(zone, { dataTransfer: { files: [pngFile()] } })
    expect(uploadMock).not.toHaveBeenCalled()
    expect(container.querySelector('.dwa-icon-field')?.classList.contains('is-disabled')).toBe(true)
  })

  it('takes every visible string from acp.label so English renders too', () => {
    renderField({ acp: acpEn, initial: 'not a url' })
    expect(screen.getByText('Icon (optional)')).toBeTruthy()
    expect(urlInput('Icon URL')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose image' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove icon' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Enter an image URL starting with http:// or https://')
    expect(screen.getByText(/leave empty for the default icon/)).toBeTruthy()
  })
})

describe('AGENT_ICON_FIELD_STYLE', () => {
  it('scopes selectors to .dwa-icon-field* and keeps colors inside alias-token fallbacks', () => {
    expect(AGENT_ICON_FIELD_STYLE).toContain('.dwa-icon-field-drop.is-dragover')
    expect(AGENT_ICON_FIELD_STYLE).toContain('.dwa-icon-field-remove')
    expect(AGENT_ICON_FIELD_STYLE).toContain('var(--dsw-alias-')
    const withoutFallbacks = AGENT_ICON_FIELD_STYLE.replace(/var\([^)]*\)/g, 'VAR')
    expect(withoutFallbacks).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(withoutFallbacks).not.toMatch(/\brgba?\(/)
    const rules = AGENT_ICON_FIELD_STYLE.replace(/\/\*[\s\S]*?\*\//g, '')
      .split('}')
      .map(part => part.split('{')[0]?.trim() ?? '')
      .filter(part => part !== '' && !part.startsWith('@'))
    expect(rules.length).toBeGreaterThan(5)
    for (const rule of rules) {
      for (const selector of rule.split(',')) expect(selector.trim()).toContain('.dwa-icon-field')
    }
  })
})
