/**
 * Structured assistant message part renderers (Phase 3):
 * - Collapsible thinking/reasoning block (`DisclosureRow` + `TextShimmer`)
 * - Tool-call timeline cards (`DisclosureRow` + `StateDot` + `CodeBlock`)
 * - Structured error card (`errorCode` + `errorMessage`)
 * - Sent image thumbnails with `AssistantLightbox` preview and chip fallback
 */
import { useState } from 'react'
import type { CodeBlockProps, DisclosureRowProps } from '@deepseek-ai/dsh-client-ui-primitives'
import { formatAttachmentBytes } from './assistant-attachment-utils.ts'
import {
  AssistantIcon,
  AssistantLightbox,
  AssistantStateDot,
  AssistantTextShimmer,
  resolveAssistantPrimitive,
  type AssistantMarkdownLabels,
} from './assistant-primitives.tsx'
import type { AcpStore } from './store.ts'
import type { AssistantAttachmentView, AssistantToolCallView } from '../protocol/assistant.ts'

function ThinkIcon() {
  return (
    <AssistantIcon
      name="IconThinkOutlineRegular"
      size={12}
      fallback={(
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2a4 4 0 0 0-2.5 7.1V11h5V9.1A4 4 0 0 0 8 2Z" />
          <path d="M6.2 13h3.6" />
        </svg>
      )}
    />
  )
}

function ToolIcon({ kind }: { kind?: string }) {
  const iconName = kind === 'execute'
    ? 'IconTerminalOutlineRegular'
    : kind === 'edit'
      ? 'IconCodeOutlineRegular'
      : 'IconSparkleRegular'
  return (
    <AssistantIcon
      name={iconName}
      size={13}
      fallback={(
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m4.5 5 3 3-3 3M8.5 11h3" />
        </svg>
      )}
    />
  )
}

function WarningIcon() {
  return (
    <AssistantIcon
      name="IconWarningOutlineRegular"
      size={14}
      fallback={(
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2.2 14 13H2L8 2.2Z" />
          <path d="M8 6.5v3M8 11.4h.01" />
        </svg>
      )}
    />
  )
}

function ImageIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
      <circle cx="5.5" cy="6" r="1.1" />
      <path d="M2.5 11.5 6 8l2.5 2.5 2-2 3 3" />
    </svg>
  )
}

function FileIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z" />
      <path d="M9.5 2v3.5H13" />
    </svg>
  )
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <AssistantIcon
      name={open ? 'IconChevronDownOutlineRegular' : 'IconChevronRightOutlineRegular'}
      size={12}
      fallback={(
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'} />
        </svg>
      )}
    />
  )
}

function AssistantCodeSnippet({
  code,
  lang,
  diff = false,
  labels,
}: {
  code: string
  lang?: string
  diff?: boolean
  labels: AssistantMarkdownLabels
}) {
  const HostCodeBlock = resolveAssistantPrimitive<CodeBlockProps>('CodeBlock')
  if (HostCodeBlock !== undefined) {
    return (
      <HostCodeBlock
        code={code}
        {...(lang === undefined ? {} : { lang })}
        diff={diff}
        showHeader={false}
        copyLabel={labels.copy}
        copiedLabel={labels.copied}
      />
    )
  }
  return <pre className="ntr-asst-tool-pre">{code}</pre>
}

export function AssistantReasoningBlock({
  acp,
  reasoning,
  streaming,
}: {
  acp: AcpStore
  reasoning: string
  streaming: boolean
}) {
  const [open, setOpen] = useState(false)
  const HostDisclosure = resolveAssistantPrimitive<DisclosureRowProps>('DisclosureRow')
  const title = streaming
    ? acp.label('思考中…', 'Thinking…')
    : acp.label('思考过程', 'Thought process')

  if (HostDisclosure !== undefined) {
    return (
      <div className="ntr-asst-reasoning">
        <HostDisclosure
          icon={<ThinkIcon />}
          title={title}
          open={open}
          expandable={true}
          running={streaming}
          expandOnRowClick={true}
          onToggle={() => setOpen(prev => !prev)}
          className="ntr-asst-reasoning-disclosure"
          rowClassName="ntr-asst-reasoning-row"
          leadingClassName="ntr-asst-reasoning-leading"
          titleClassName="ntr-asst-reasoning-title"
        >
          <div className="ntr-asst-reasoning-body">{reasoning}</div>
        </HostDisclosure>
      </div>
    )
  }

  return (
    <div className="ntr-asst-reasoning">
      <button
        type="button"
        className="ntr-asst-reasoning-row"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <ThinkIcon />
        <span className="ntr-asst-reasoning-title">
          {streaming ? <AssistantTextShimmer active={true}>{title}</AssistantTextShimmer> : title}
        </span>
        <ChevronIcon open={open} />
      </button>
      {open && <div className="ntr-asst-reasoning-body">{reasoning}</div>}
    </div>
  )
}

function toolStateDot(status: AssistantToolCallView['status']): 'done' | 'ongoing' | 'idle' | 'warning' | 'error' {
  if (status === 'running') return 'ongoing'
  if (status === 'failed') return 'error'
  if (status === 'cancelled') return 'warning'
  return 'done'
}

function AssistantToolCard({
  acp,
  tool,
  markdownLabels,
}: {
  acp: AcpStore
  tool: AssistantToolCallView
  markdownLabels: AssistantMarkdownLabels
}) {
  const [open, setOpen] = useState(false)
  const HostDisclosure = resolveAssistantPrimitive<DisclosureRowProps>('DisclosureRow')
  const hasDetails =
    tool.inputSummary !== undefined
    || tool.outputSummary !== undefined
    || tool.error !== undefined
    || tool.diff !== undefined
  const statusText = tool.status === 'running'
    ? acp.label('运行中', 'Running')
    : tool.status === 'failed'
      ? acp.label('失败', 'Failed')
      : tool.status === 'cancelled'
        ? acp.label('已取消', 'Cancelled')
        : acp.label('完成', 'Done')

  const inputTrimmed = tool.inputSummary?.trimStart() ?? ''
  const inputIsJson = inputTrimmed.startsWith('{') || inputTrimmed.startsWith('[')
  const details = hasDetails ? (
    <div className="ntr-asst-disclosure-body">
      {tool.inputSummary !== undefined && (
        <div className="ntr-asst-tool-section">
          <span className="ntr-asst-tool-label">{acp.label('参数', 'Input')}</span>
          <AssistantCodeSnippet
            code={tool.inputSummary}
            {...(inputIsJson ? { lang: 'json' } : {})}
            labels={markdownLabels}
          />
        </div>
      )}
      {tool.diff !== undefined && (
        <div className="ntr-asst-tool-section">
          <span className="ntr-asst-tool-label">{acp.label('变更预览', 'Diff')}</span>
          <AssistantCodeSnippet code={tool.diff} lang="diff" diff={true} labels={markdownLabels} />
        </div>
      )}
      {tool.outputSummary !== undefined && (
        <div className="ntr-asst-tool-section">
          <span className="ntr-asst-tool-label">{acp.label('输出', 'Output')}</span>
          <pre className="ntr-asst-tool-pre">{tool.outputSummary}</pre>
        </div>
      )}
      {tool.error !== undefined && (
        <div className="ntr-asst-tool-section">
          <span className="ntr-asst-tool-label">{acp.label('错误', 'Error')}</span>
          <pre className="ntr-asst-tool-pre ntr-asst-tool-error">{tool.error}</pre>
        </div>
      )}
    </div>
  ) : null

  if (HostDisclosure !== undefined) {
    return (
      <div className="ntr-asst-part-box">
        <HostDisclosure
          icon={<ToolIcon {...(tool.kind === undefined ? {} : { kind: tool.kind })} />}
          title={tool.title}
          open={open}
          expandable={hasDetails}
          running={tool.status === 'running'}
          expandOnRowClick={hasDetails}
          headerAccessory={(
            <span className="ntr-asst-tool-accessory">
              <span className="ntr-asst-msg-time">{statusText}</span>
              <AssistantStateDot state={toolStateDot(tool.status)} size={8} />
            </span>
          )}
          onToggle={() => { if (hasDetails) setOpen(prev => !prev) }}
          className="ntr-asst-part-disclosure"
          rowClassName="ntr-asst-disclosure-row"
        >
          {details}
        </HostDisclosure>
      </div>
    )
  }

  return (
    <div className="ntr-asst-part-box">
      <button
        type="button"
        className="ntr-asst-part-toggle"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? open : undefined}
        onClick={() => { if (hasDetails) setOpen(prev => !prev) }}
      >
        <ToolIcon {...(tool.kind === undefined ? {} : { kind: tool.kind })} />
        <span className="ntr-asst-part-toggle-title">{tool.title}</span>
        <span className="ntr-asst-msg-time">{statusText}</span>
        <AssistantStateDot state={toolStateDot(tool.status)} size={8} />
        {hasDetails && <ChevronIcon open={open} />}
      </button>
      {open && details}
    </div>
  )
}

export function AssistantToolCallsBlock({
  acp,
  toolCalls,
  markdownLabels,
}: {
  acp: AcpStore
  toolCalls: readonly AssistantToolCallView[]
  markdownLabels: AssistantMarkdownLabels
}) {
  if (toolCalls.length === 0) return null
  return (
    <div className="ntr-asst-tools-list" aria-label={acp.label('工具调用记录', 'Tool calls')}>
      {toolCalls.map(tool => (
        <AssistantToolCard key={tool.id} acp={acp} tool={tool} markdownLabels={markdownLabels} />
      ))}
    </div>
  )
}

export function AssistantErrorCard({
  acp,
  errorCode,
  errorMessage,
}: {
  acp: AcpStore
  errorCode?: string
  errorMessage: string
}) {
  return (
    <div className="ntr-asst-error-card" role="alert" aria-label={acp.label('回复错误详情', 'Response error details')}>
      <WarningIcon />
      <div className="ntr-asst-error-card-body">
        {errorCode !== undefined && errorCode !== '' && (
          <span className="ntr-asst-error-code">{errorCode}</span>
        )}
        <span>{errorMessage}</span>
      </div>
    </div>
  )
}

export function AssistantAttachmentPreviewList({
  acp,
  msgId,
  attachments,
}: {
  acp: AcpStore
  msgId: string
  attachments: readonly AssistantAttachmentView[]
}) {
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set())
  const [preview, setPreview] = useState<{ src: string; alt: string } | undefined>(undefined)

  if (attachments.length === 0) return null

  return (
    <>
      <div className="ntr-asst-msg-attachments">
        {attachments.map((att, idx) => {
          const canShowThumb = att.kind === 'image' && att.thumbnailUrl !== undefined && !failedUrls.has(att.thumbnailUrl)
          if (canShowThumb) {
            const url = att.thumbnailUrl!
            return (
              <button
                key={`${msgId}-att-${String(idx)}`}
                type="button"
                className="ntr-asst-msg-thumb-btn"
                aria-label={acp.label(`预览图片 ${att.name}`, `Preview image ${att.name}`)}
                onClick={() => setPreview({ src: url, alt: att.name })}
              >
                <img
                  src={url}
                  alt={att.name}
                  className="ntr-asst-msg-thumb-img"
                  onError={() => {
                    setFailedUrls(prev => {
                      const next = new Set(prev)
                      next.add(url)
                      return next
                    })
                  }}
                />
              </button>
            )
          }
          return (
            <span key={`${msgId}-att-${String(idx)}`} className="ntr-asst-msg-att-chip" title={att.name}>
              {att.kind === 'image' ? <ImageIcon /> : <FileIcon />}
              <span className="ntr-asst-att-name">{att.name}</span>
              <span className="ntr-asst-att-size">{formatAttachmentBytes(att.bytes)}</span>
            </span>
          )
        })}
      </div>

      {preview !== undefined && (
        <AssistantLightbox
          src={preview.src}
          alt={preview.alt}
          dialogLabel={acp.label(`图片预览：${preview.alt}`, `Image preview: ${preview.alt}`)}
          closeLabel={acp.label('关闭预览', 'Close preview')}
          onClose={() => setPreview(undefined)}
        />
      )}
    </>
  )
}
