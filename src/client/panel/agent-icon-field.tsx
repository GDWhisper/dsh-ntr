/**
 * The settings form's optional agent icon field: preview, drag/drop or file
 * picker, URL input, and removal. It owns no persistence — the parent form
 * owns `value` and saves it. Edits flow through `onChange` as typed, including
 * invalid text, so the form's save gate (`iconInvalid` in form.ts) can block a
 * bad value while this control explains the problem beside the input.
 *
 * WHY the URL box keeps a local draft: a stored icon is usually a 100 KB+
 * base64 data URL. Echoing it into a text input would make the field look
 * broken and invite edits to opaque bytes, so a data: value renders only the
 * preview; the draft is re-synced whenever the form value or the agent changes.
 */
import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react'
import { AGENT_ICON_MAX_LENGTH, findAgentIconError } from '../../protocol.ts'
import type { AcpStore } from '../store.ts'
import { AgentAvatar } from './agent-avatar.tsx'
import {
  AGENT_ICON_FILE_MAX_BYTES,
  AGENT_ICON_INPUT_TYPES,
  AgentIconImageError,
  imageFileToAgentIcon,
  isAgentIconFileType,
  type AgentIconImageErrorCode,
} from './agent-icon-upload.ts'

export interface AgentIconFieldProps {
  acp: AcpStore
  agentId: string
  title: string
  /** The form's current icon: '' = none, http(s) URL, or a data:image URL. */
  value: string
  /** Receives the raw URL draft, '' on clear/remove, or the uploaded data URL. */
  onChange: (value: string) => void
  disabled?: boolean
}

type IconFileError = AgentIconImageErrorCode | 'unknown'

const FILE_LIMIT_MB = Math.round(AGENT_ICON_FILE_MAX_BYTES / (1024 * 1024))
const FILE_ERROR_CODES: readonly string[] = [
  'unsupported-type',
  'too-large',
  'decode-failed',
  'encode-failed',
  'result-too-large',
]

/** What the URL box shows for a stored icon: base64 data URLs stay out of it. */
function draftFor(value: string): string {
  return /^\s*data:/i.test(value) ? '' : value
}

/** Localized explanation for text the shared icon contract rejects. */
function urlErrorFor(acp: AcpStore, raw: string): string | undefined {
  const value = raw.trim()
  if (value === '' || findAgentIconError(value) === undefined) return undefined
  if (value.length > AGENT_ICON_MAX_LENGTH) {
    return acp.label(
      `链接过长（最多 ${String(AGENT_ICON_MAX_LENGTH)} 个字符）。`,
      `The link is too long (at most ${String(AGENT_ICON_MAX_LENGTH)} characters).`,
    )
  }
  if (/^data:/i.test(value)) {
    return acp.label(
      '图标 data URL 必须是 base64 编码的 PNG、JPEG、WebP、GIF、BMP 或 AVIF 图片。',
      'The icon data URL must be a base64 PNG, JPEG, WebP, GIF, BMP or AVIF image.',
    )
  }
  return acp.label(
    '请输入以 http:// 或 https:// 开头的图片链接。',
    'Enter an image URL starting with http:// or https://.',
  )
}

/** One localized sentence per upload failure code, never the raw Error message. */
function fileErrorText(acp: AcpStore, code: IconFileError): string {
  switch (code) {
    case 'unsupported-type':
      return acp.label(
        '不支持这种图片格式；请用 PNG、JPEG、WebP、GIF、BMP 或 AVIF。',
        'Unsupported image type; use PNG, JPEG, WebP, GIF, BMP or AVIF.',
      )
    case 'too-large':
      return acp.label(
        `图片超过 ${String(FILE_LIMIT_MB)} MB，请压缩后再试。`,
        `The image is over ${String(FILE_LIMIT_MB)} MB; compress it and try again.`,
      )
    case 'decode-failed':
      return acp.label('无法读取这张图片，请确认文件完整后重试。', 'Could not read this image; check the file and try again.')
    case 'encode-failed':
      return acp.label('浏览器无法生成图标，请换一张图片重试。', 'The browser could not create the icon; try another image.')
    case 'result-too-large':
      return acp.label('缩放后的图标仍然太大，请用更简单的图片。', 'The resized icon is still too large; use a simpler image.')
    default:
      return acp.label('图片处理失败，请重试。', 'Could not process the image; try again.')
  }
}

function errorCodeOf(error: unknown): IconFileError {
  const raw = error instanceof AgentIconImageError ? error.code : (error as { code?: unknown } | null)?.code
  return typeof raw === 'string' && FILE_ERROR_CODES.includes(raw) ? (raw as AgentIconImageErrorCode) : 'unknown'
}

export function AgentIconField(props: AgentIconFieldProps): ReactNode {
  const { acp, agentId, title, value, onChange, disabled = false } = props
  const [draft, setDraft] = useState(() => draftFor(value))
  const [fileError, setFileError] = useState<IconFileError | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const inputId = useId()
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  /** Bumped on every new upload, unmount, and external value/agent change. */
  const generation = useRef(0)
  /** Synchronous busy guard so two quick drops cannot both publish. */
  const busyRef = useRef(false)

  // Re-sync the draft from the form value, including when another agent is
  // selected while this field stays mounted. A pending read belongs to the
  // previous value / agent / freeze, so it is abandoned rather than applied
  // later to whatever is now on screen.
  useEffect(() => {
    generation.current += 1
    busyRef.current = false
    setBusy(false)
    setDragOver(false)
    setFileError(null)
    setDraft(draftFor(value))
  }, [value, agentId, disabled])

  useEffect(() => () => { generation.current += 1 }, [])

  const locked = disabled || busy
  const hasValue = value.trim() !== ''
  // A blank draft with a data URL in the form still validates the stored value
  // (the data URL itself is hidden from the input).
  const validationRaw = draft !== '' ? draft : (/^\s*data:/i.test(value) ? value : '')
  const urlError = urlErrorFor(acp, validationRaw)
  const errorText = fileError !== null ? fileErrorText(acp, fileError) : urlError

  const uploadFile = async (file: File): Promise<void> => {
    if (disabled || busyRef.current) return
    const token = ++generation.current
    busyRef.current = true
    setBusy(true)
    setFileError(null)
    try {
      const dataUrl = await imageFileToAgentIcon(file)
      if (token !== generation.current) return
      // The encoded value replaces whatever URL draft was showing.
      setDraft('')
      onChange(dataUrl)
    } catch (error) {
      if (token !== generation.current) return
      setFileError(errorCodeOf(error))
    } finally {
      if (token === generation.current) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }

  const changeUrl = (next: string): void => {
    setDraft(next)
    setFileError(null)
    onChange(next.trim() === '' ? '' : next)
  }

  const remove = (): void => {
    setDraft('')
    setFileError(null)
    onChange('')
  }

  const pickFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.currentTarget.files?.[0]
    // Clear the picker so choosing the same file again still fires `change`.
    event.currentTarget.value = ''
    if (file === undefined) return
    void uploadFile(file)
  }

  const onDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    if (!locked) setDragOver(true)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const transfer = event.dataTransfer as DataTransfer | null | undefined
    if (transfer) transfer.dropEffect = locked ? 'none' : 'copy'
    if (!locked) setDragOver(true)
  }

  const onDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget
    if (related instanceof Node && event.currentTarget.contains(related)) return
    setDragOver(false)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragOver(false)
    if (disabled || busyRef.current) return
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length === 0) return
    // Accept the first usable IMAGE among the dropped files; if none is usable,
    // pass the first file through so the helper reports unsupported-type.
    const file = files.find(entry => isAgentIconFileType(entry.type)) ?? files[0]
    if (file !== undefined) void uploadFile(file)
  }

  return (
    <div className={`dwa-icon-field${disabled ? ' is-disabled' : ''}${busy ? ' is-busy' : ''}`} aria-busy={busy || undefined}>
      <label className="dwa-form-label dwa-icon-field-label" htmlFor={inputId}>
        {acp.label('图标（可选）', 'Icon (optional)')}
      </label>
      <div className="dwa-icon-field-main">
        <span className="dwa-icon-field-preview">
          <AgentAvatar agentId={agentId} title={title} icon={value} />
        </span>
        <div
          className={`dwa-icon-field-drop${dragOver ? ' is-dragover' : ''}`}
          role="group"
          aria-label={acp.label('图标图片', 'Icon image')}
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <span className="dwa-icon-field-drop-copy">
            {acp.label('把图片拖到这里，或', 'Drop an image here, or')}
          </span>
          <button
            type="button"
            className="dwa-btn dwa-icon-field-choose"
            disabled={locked}
            onClick={() => fileInputRef.current?.click()}
          >
            {acp.label('选择图片', 'Choose image')}
          </button>
          <input
            ref={fileInputRef}
            className="dwa-icon-field-file"
            type="file"
            accept={AGENT_ICON_INPUT_TYPES.join(',')}
            hidden
            disabled={locked}
            onChange={pickFile}
          />
          {busy && (
            <span className="dwa-icon-field-busy" role="status">
              {acp.label('正在处理图片…', 'Processing image…')}
            </span>
          )}
        </div>
      </div>
      <div className="dwa-icon-field-urlrow">
        <input
          id={inputId}
          className="dwa-input dwa-icon-field-url"
          type="url"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          aria-label={acp.label('图标链接', 'Icon URL')}
          placeholder="https://…"
          aria-invalid={urlError !== undefined ? true : undefined}
          aria-describedby={errorText !== undefined ? `${hintId} ${errorId}` : hintId}
          value={draft}
          disabled={locked}
          onChange={event => { changeUrl(event.target.value) }}
        />
        {hasValue && (
          <button
            type="button"
            className="dwa-btn dwa-btn-quiet dwa-icon-field-remove"
            disabled={locked}
            onClick={remove}
          >
            {acp.label('移除图标', 'Remove icon')}
          </button>
        )}
      </div>
      {/* One-line copy budget (AGENTS.md constraint 33): the accepted formats,
          byte cap and resize bound live in the error copy and code comments,
          not in a manual under the control. */}
      <span id={hintId} className="dwa-hint dwa-icon-field-hint">
        {acp.label(
          '可填图片链接，或拖入 / 选择图片；留空使用默认图标。',
          'Paste an image link, or drop / choose an image; leave empty for the default icon.',
        )}
      </span>
      {errorText !== undefined && (
        <span id={errorId} className="dwa-error dwa-icon-field-error" role="alert">{errorText}</span>
      )}
    </div>
  )
}
