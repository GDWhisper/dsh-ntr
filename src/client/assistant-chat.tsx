/**
 * Shared single-column conversation surface for both the full `AssistantPanel`
 * and the compact `AssistantOverlay` quick-chat popover.
 *
 * Keeps the user talking solely to the assistant:
 * - Empty state shows a calm welcome hero + starter prompt chips (full mode).
 * - Tasks dispatched by the assistant appear as quiet read-only receipt cards.
 * - Pending approvals appear inline as relayed confirmation cards unless
 *   suppressed while the slide-over activity drawer renders them.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent } from 'react'
import {
  extractClipboardFiles,
  formatAttachmentBytes,
  readAssistantDraftAttachments,
  revokeDraftAttachmentPreviews,
  type AssistantDraftAttachment,
} from './assistant-attachment-utils.ts'
import { useStickyScroll } from './assistant-chat-hooks.ts'
import {
  AssistantRelayAsks,
  AssistantTaskReceipts,
  summarizeAssistantActivity,
  unreadAssistantTaskDismissals,
} from './assistant-inbox.tsx'
import { AssistantLogo, usePageHidden } from './assistant-logo.tsx'
import { AssistantMessageItem } from './assistant-message.tsx'
import { AssistantSetupCard } from './assistant-setup-card.tsx'
import {
  AssistantIcon,
  AssistantTooltip,
  type AssistantMarkdownLabels,
} from './assistant-primitives.tsx'
import { ensureAssistantStyle } from './assistant-style.ts'
import type { AcpStore, UiState } from './store.ts'
import { assistantLogoStyle, type AssistantAttachmentInput, type AssistantSnapshot } from '../protocol/assistant.ts'
import type { AssistantColdWakeAction } from '../protocol/assistant-context.ts'

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`
  return String(tokens)
}

export interface AssistantChatProps {
  acp: AcpStore
  ui: UiState
  snapshot: AssistantSnapshot | undefined
  onOpenSession: (sessionId: string) => void
  compact?: boolean
  autoFocusInput?: boolean
  showRelayAsks?: boolean
  footerHint?: string
  onOpenActivity?: () => void
  activityLabel?: string
  activityTone?: 'none' | 'running' | 'attention'
  onExpandPanel?: () => void
}

function PlusIcon() {
  return (
    <AssistantIcon
      name="IconPlusOutlineRegular"
      size={16}
      fallback={(
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
      )}
    />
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

function CloseMiniIcon() {
  return (
    <AssistantIcon
      name="IconCloseOutlineRegular"
      size={11}
      fallback={(
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      )}
    />
  )
}

function SendIcon() {
  return (
    <AssistantIcon
      name="IconSendOutlineRegular"
      size={14}
      fallback={(
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 12.5v-9M4.2 7.2 8 3.5l3.8 3.7" />
        </svg>
      )}
    />
  )
}

function StopIcon() {
  return (
    <AssistantIcon
      name="IconStopFillRegular"
      size={12}
      fallback={(
        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <rect x="3.5" y="3.5" width="9" height="9" rx="2" />
        </svg>
      )}
    />
  )
}

function ChevronDownIcon() {
  return (
    <AssistantIcon
      name="IconChevronDownOutlineRegular"
      size={13}
      fallback={(
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 6l4 4 4-4" />
        </svg>
      )}
    />
  )
}

function hasFileTransfer(data: DataTransfer | null | undefined): boolean {
  if (data === null || data === undefined) return false
  return Array.from(data.types ?? []).includes('Files')
}

export function AssistantChat({
  acp,
  ui,
  snapshot,
  onOpenSession,
  compact = false,
  autoFocusInput = false,
  showRelayAsks = true,
  footerHint,
  onOpenActivity,
  activityLabel,
  activityTone = 'none',
  onExpandPanel,
}: AssistantChatProps) {
  ensureAssistantStyle()
  const messages = snapshot?.messages ?? []
  const tasks = snapshot?.tasks ?? []
  const copyLabel = acp.label('复制', 'Copy')
  const copiedLabel = acp.label('已复制', 'Copied')
  const codeLabel = acp.label('代码', 'Code')
  const wrapLabel = acp.label('自动换行', 'Wrap lines')
  const unwrapLabel = acp.label('取消换行', 'Unwrap lines')
  const footnotesLabel = acp.label('脚注', 'Footnotes')
  const markdownLabels = useMemo<AssistantMarkdownLabels>(() => ({
    copy: copyLabel,
    copied: copiedLabel,
    code: codeLabel,
    wrap: wrapLabel,
    unwrap: unwrapLabel,
    footnotes: footnotesLabel,
  }), [copyLabel, copiedLabel, codeLabel, wrapLabel, unwrapLabel, footnotesLabel])
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<AssistantDraftAttachment[]>([])
  const [dragging, setDragging] = useState(false)
  const [readingFiles, setReadingFiles] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [compactNotice, setCompactNotice] = useState<string>()
  const [coldWakeDismissedAt, setColdWakeDismissedAt] = useState<number>()
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [submitError, setSubmitError] = useState<string>()
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dragDepthRef = useRef(0)
  const attachmentsRef = useRef<AssistantDraftAttachment[]>([])
  const pendingRevokeRef = useRef<AssistantDraftAttachment[]>([])
  const readingCountRef = useRef(0)
  const readQueueRef = useRef<Promise<void>>(Promise.resolve())
  const mountedRef = useRef(true)
  const wasFocusedOnSendRef = useRef(false)
  const autoReadKeyRef = useRef('')
  const pageHidden = usePageHidden()

  // Viewing the assistant surface while the page is visible acknowledges
  // settled task results, clearing the sidebar unread badge without an extra click.
  useEffect(() => {
    if (pageHidden || snapshot === undefined) return
    const entries = unreadAssistantTaskDismissals(snapshot)
    if (entries.length === 0) {
      autoReadKeyRef.current = ''
      return
    }
    const key = entries.map(entry => `${entry.sessionId}:${String(entry.cursorAt)}`).join('|')
    if (autoReadKeyRef.current === key) return
    autoReadKeyRef.current = key
    void acp.assistant.clearResults(entries)
  }, [acp, pageHidden, snapshot])
  const prevBusyRef = useRef(false)

  attachmentsRef.current = attachments

  const streaming = messages.some(msg => msg.status === 'streaming')
  const busy = ui.assistantBusy === true || streaming
  const unconfigured = snapshot?.binding?.state === 'unconfigured'
  const contextStatus = snapshot?.contextStatus
  const isNativeChannel = contextStatus?.channel === 'native'
  const showColdWakeBar =
    contextStatus !== undefined
    && contextStatus.coldWakePending
    && contextStatus.coldWakePolicy === 'ask'
    && coldWakeDismissedAt !== contextStatus.lastTurnAt
  const lastMsg = messages.length > 0 ? messages[messages.length - 1] : undefined
  const lastMsgTextLen = lastMsg?.text.length ?? 0
  const lastMsgReasoningLen = lastMsg?.reasoning?.length ?? 0
  const lastMsgToolsKey = (lastMsg?.toolCalls ?? []).map(tc => `${tc.id}:${tc.status}`).join(',')
  const lastMsgActivityKey = `${lastMsg?.id ?? ''}:${lastMsg?.status ?? ''}:${lastMsg?.activity ?? ''}:${lastMsg?.activityLabel ?? ''}:${lastMsg?.errorMessage ?? ''}`
  const attentionCount = summarizeAssistantActivity(ui, snapshot).attentionCount
  const canSend = !busy && !compacting && !readingFiles && !unconfigured && (draft.trim() !== '' || attachments.length > 0)
  const actionDisabled = busy || compacting || readingFiles
  const scrollDepsKey = `${String(messages.length)}:${String(lastMsgTextLen)}:${String(lastMsgReasoningLen)}:${lastMsgToolsKey}:${lastMsgActivityKey}:${String(tasks.length)}:${String(attentionCount)}`
  const { scrollRef, bottomRef, onScroll, showJumpToBottom, scrollToBottom } = useStickyScroll(scrollDepsKey)
  const showSlashCompact =
    isNativeChannel
    && !busy
    && !slashDismissed
    && draft.trimStart().startsWith('/')
    && '/compact'.startsWith(draft.trimStart().toLowerCase())

  const contextRatio = contextStatus !== undefined && contextStatus.compactionThresholdTokens > 0
    ? Math.min(1, Math.max(0, contextStatus.estimatedTokens / contextStatus.compactionThresholdTokens))
    : 0
  const contextFillClass = contextRatio >= 0.92 ? 'is-danger' : contextRatio >= 0.75 ? 'is-warn' : ''

  useEffect(() => {
    if (busy) {
      dragDepthRef.current = 0
      setDragging(false)
    }
  }, [busy])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      revokeDraftAttachmentPreviews(attachmentsRef.current)
      if (pendingRevokeRef.current.length > 0) {
        revokeDraftAttachmentPreviews(pendingRevokeRef.current)
        pendingRevokeRef.current = []
      }
    }
  }, [])

  useEffect(() => {
    if (!autoFocusInput) return
    const isFine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches !== false
    if (isFine) inputRef.current?.focus()
  }, [autoFocusInput])

  // Auto-grow multiline composer height up to the CSS max-height ceiling.
  useEffect(() => {
    const el = inputRef.current
    if (el === null) return
    const ceiling = compact ? 96 : 150
    el.style.height = 'auto'
    el.style.height = `${String(Math.min(ceiling, Math.max(24, el.scrollHeight)))}px`
  }, [draft, compact])

  // Restore focus to the composer on fine pointers after a turn finishes if the user sent from it.
  useEffect(() => {
    if (prevBusyRef.current && !busy && wasFocusedOnSendRef.current) {
      wasFocusedOnSendRef.current = false
      const isFine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches !== false
      if (isFine) inputRef.current?.focus()
    }
    prevBusyRef.current = busy
  }, [busy])

  const addFiles = (files: readonly File[]): Promise<void> => {
    if (files.length === 0) return Promise.resolve()
    if (busy) {
      setSubmitError(acp.label('当前正在回复中，请稍后再添加附件', 'Wait for the current reply to finish before attaching files'))
      return Promise.resolve()
    }
    setSubmitError(undefined)
    readingCountRef.current++
    setReadingFiles(true)
    // Serialize reads so rapid file picks, pastes, or drops always validate
    // against the freshest attachment list and never exceed count/size caps.
    const next = readQueueRef.current.then(async () => {
      try {
        const result = await readAssistantDraftAttachments(files, attachmentsRef.current, acp.label)
        if (!mountedRef.current) {
          revokeDraftAttachmentPreviews(result.added)
          return
        }
        if (result.added.length > 0) {
          const merged = [...attachmentsRef.current, ...result.added]
          attachmentsRef.current = merged
          setAttachments(merged)
        }
        if (result.error !== undefined) {
          setSubmitError(result.error)
        }
      } finally {
        readingCountRef.current = Math.max(0, readingCountRef.current - 1)
        if (mountedRef.current) setReadingFiles(readingCountRef.current > 0)
      }
    })
    readQueueRef.current = next
    return next
  }

  const removeAttachment = (localId: string): void => {
    const current = attachmentsRef.current
    const target = current.find(item => item.localId === localId)
    if (target === undefined) return
    const next = current.filter(item => item.localId !== localId)
    attachmentsRef.current = next
    setAttachments(next)
    revokeDraftAttachmentPreviews([target])
  }

  const runManualCompact = async (): Promise<void> => {
    if (compacting || busy || !isNativeChannel) return
    setCompacting(true)
    setSubmitError(undefined)
    setCompactNotice(undefined)
    try {
      const res = await acp.assistant.compact()
      if (!mountedRef.current) return
      if (!res.ok) setSubmitError(res.message)
      else if (res.compacted) {
        setCompactNotice(acp.label(
          `已压缩上下文（累计 ${String(res.coveredTurns)} 轮，当前约 ${formatTokenCount(res.estimatedTokens)} tokens）`,
          `Compacted context (${String(res.coveredTurns)} turns folded, ~${formatTokenCount(res.estimatedTokens)} tokens now)`,
        ))
      } else {
        setCompactNotice(acp.label('当前轮次较少，无需压缩', 'Too few turns to compact yet'))
      }
    } finally {
      if (mountedRef.current) setCompacting(false)
    }
  }

  const sendText = async (
    text: string,
    clearIfMatches: boolean,
    draftItems: readonly AssistantDraftAttachment[] = [],
    coldWakeAction?: AssistantColdWakeAction,
  ): Promise<boolean> => {
    const trimmed = text.trim()
    if (unconfigured) return false
    if ((trimmed === '' && draftItems.length === 0) || busy || compacting || readingFiles) return false
    if (trimmed.toLowerCase() === '/compact' && draftItems.length === 0 && isNativeChannel) {
      if (clearIfMatches) setDraft('')
      await runManualCompact()
      return true
    }
    if (clearIfMatches && document.activeElement === inputRef.current) {
      wasFocusedOnSendRef.current = true
    }
    setSubmitError(undefined)
    setCompactNotice(undefined)
    setSlashDismissed(false)
    scrollToBottom()
    const sentIds = new Set(draftItems.map(item => item.localId))
    if (clearIfMatches) {
      setDraft(current => (current.trim() === trimmed ? '' : current))
      if (draftItems.length > 0) {
        pendingRevokeRef.current = [...pendingRevokeRef.current, ...draftItems]
        const remaining = attachmentsRef.current.filter(item => !sentIds.has(item.localId))
        attachmentsRef.current = remaining
        setAttachments(remaining)
      }
    }
    const payloadAttachments: AssistantAttachmentInput[] = draftItems.map(item => ({
      kind: item.kind,
      name: item.name,
      ...(item.mimeType === undefined ? {} : { mimeType: item.mimeType }),
      data: item.data,
      bytes: item.bytes,
    }))
    const result = coldWakeAction !== undefined
      ? await acp.assistant.sendPrompt(
          trimmed,
          payloadAttachments.length > 0 ? payloadAttachments : undefined,
          coldWakeAction,
        )
      : payloadAttachments.length > 0
        ? await acp.assistant.sendPrompt(trimmed, payloadAttachments)
        : await acp.assistant.sendPrompt(trimmed)
    if (!mountedRef.current) return false
    if (result.ok) {
      if (clearIfMatches && draftItems.length > 0) {
        const toRevoke = pendingRevokeRef.current.filter(item => sentIds.has(item.localId))
        pendingRevokeRef.current = pendingRevokeRef.current.filter(item => !sentIds.has(item.localId))
        revokeDraftAttachmentPreviews(toRevoke)
      }
      return true
    }
    if (clearIfMatches) {
      setDraft(current => (current === '' ? text : current))
      if (draftItems.length > 0) {
        const restored = pendingRevokeRef.current.filter(item => sentIds.has(item.localId))
        pendingRevokeRef.current = pendingRevokeRef.current.filter(item => !sentIds.has(item.localId))
        if (restored.length > 0) {
          const existingIds = new Set(attachmentsRef.current.map(item => item.localId))
          const merged = [...restored.filter(item => !existingIds.has(item.localId)), ...attachmentsRef.current]
          attachmentsRef.current = merged
          setAttachments(merged)
        }
      }
    }
    setSubmitError(result.message)
    return false
  }

  const onDragEnter = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current++
    if (!busy) setDragging(true)
  }

  const onDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
  }

  const onDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragging(false)
  }

  const onDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragging(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length > 0) void addFiles(dropped)
  }

  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = extractClipboardFiles(event.clipboardData)
    if (pasted.length === 0) return
    event.preventDefault()
    void addFiles(pasted)
  }

  const sendTextRef = useRef(sendText)
  sendTextRef.current = sendText
  const handleRetry = useCallback((prompt: string) => {
    void sendTextRef.current(prompt, false)
  }, [])

  const starters = [
    acp.label('帮我看看现在有哪些任务在跑', 'Check what tasks are running right now'),
    acp.label('总结最近完成的会话进展', 'Summarize recent completed sessions'),
    acp.label('帮我向当前项目派发一个排查任务', 'Dispatch an investigation task to a workspace'),
  ]

  const receiptLimit = compact ? 2 : 3
  const showEmptyHero = messages.length === 0
  // In an empty conversation only in-flight tasks are current work; settled
  // receipts belong to an earlier conversation and stay in the activity drawer.
  const receiptTasks = showEmptyHero ? tasks.filter(task => task.status === 'running') : tasks
  const logoStyle = assistantLogoStyle(snapshot?.settings)

  const attachButton = (
    <AssistantTooltip label={acp.label('添加图片或文件', 'Attach image or file')} side="top" disabled={busy || readingFiles}>
      <button
        type="button"
        className="ntr-asst-attach-btn"
        disabled={busy || readingFiles}
        aria-label={acp.label('添加附件', 'Add attachment')}
        onClick={() => { fileInputRef.current?.click() }}
      >
        <PlusIcon />
      </button>
    </AssistantTooltip>
  )

  const sendButton = busy ? (
    <AssistantTooltip label={acp.label('停止', 'Stop')} side="top">
      <button
        type="button"
        className="ntr-asst-send-btn is-stop"
        aria-label={acp.label('停止', 'Stop')}
        onClick={() => { void acp.assistant.cancel() }}
      >
        <StopIcon />
      </button>
    </AssistantTooltip>
  ) : (
    <AssistantTooltip label={acp.label('发送', 'Send')} side="top" disabled={!canSend}>
      <button
        type="button"
        className="ntr-asst-send-btn"
        disabled={!canSend}
        aria-label={acp.label('发送', 'Send')}
        onClick={() => { void sendText(draft, true, attachments) }}
      >
        <SendIcon />
      </button>
    </AssistantTooltip>
  )

  return (
    <div
      className={`ntr-asst-chat-surface${compact ? ' is-compact' : ''}${dragging ? ' is-dragging' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="ntr-asst-drop-overlay" aria-live="polite">
          <span>{acp.label('松开以添加图片或文件', 'Drop to attach images or files')}</span>
        </div>
      )}

      <div
        ref={scrollRef}
        className="ntr-asst-chat-scroll"
        aria-label={acp.label('助理对话', 'Assistant conversation')}
        onScroll={onScroll}
      >
        <div className="ntr-asst-chat-col">
          {showEmptyHero ? (
            unconfigured ? (
              <AssistantSetupCard acp={acp} ui={ui} snapshot={snapshot} compact={compact} />
            ) : (
            <div className={`ntr-asst-hero${compact ? ' is-compact' : ''}`}>
              <div className={`ntr-asst-avatar${compact ? '' : ' is-hero'}`} aria-hidden="true">
                <AssistantLogo style={logoStyle} />
              </div>
              <h2 className="ntr-asst-hero-title">
                {acp.label('有什么我可以帮你统筹的？', 'How can I help coordinate today?')}
              </h2>
              <p className="ntr-asst-hero-sub">
                {acp.label(
                  '直接告诉我你想做什么，需要改代码或查项目时我会派给对应工作区处理，有进展再告诉你',
                  'Tell me what you need — I will dispatch project work to the right workspace and report back here',
                )}
              </p>
              {!compact && (
                <div className="ntr-asst-starters">
                  {starters.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      className="ntr-asst-starter-chip"
                      disabled={busy}
                      onClick={() => { void sendText(prompt, false) }}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
            </div>
            )
          ) : (
            <div className="ntr-asst-messages">
              {messages.map((msg, idx) => {
                const isLatestAssistantError = msg.role === 'assistant'
                  && msg.status === 'error'
                  && !messages.slice(idx + 1).some(later => later.role === 'user')
                const prevUser = isLatestAssistantError && idx > 0 && messages[idx - 1]?.role === 'user'
                  ? messages[idx - 1]
                  : undefined
                const retryPrompt = prevUser !== undefined && prevUser.text.trim() !== '' ? prevUser.text : undefined
                return (
                  <AssistantMessageItem
                    key={msg.id}
                    acp={acp}
                    msg={msg}
                    logoStyle={logoStyle}
                    markdownLabels={markdownLabels}
                    actionDisabled={actionDisabled}
                    {...(retryPrompt === undefined ? {} : { retryPrompt })}
                    onRetry={handleRetry}
                  />
                )
              })}
            </div>
          )}

          {receiptTasks.length > 0 && (
            <div className={showEmptyHero ? 'ntr-asst-hero-receipts' : undefined}>
              <AssistantTaskReceipts
                acp={acp}
                tasks={receiptTasks}
                onOpenSession={onOpenSession}
                limit={receiptLimit}
                {...(onOpenActivity === undefined ? {} : { onViewAll: onOpenActivity })}
              />
            </div>
          )}

          {showRelayAsks && (
            <AssistantRelayAsks
              acp={acp}
              ui={ui}
              snapshot={snapshot}
              onOpenSession={onOpenSession}
            />
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {showJumpToBottom && (
        <div className="ntr-asst-scroll-anchor">
          <button
            type="button"
            className="ntr-asst-scroll-btn"
            aria-label={acp.label('回到底部', 'Jump to bottom')}
            onClick={scrollToBottom}
          >
            <ChevronDownIcon />
            <span>{acp.label('回到底部', 'Jump to bottom')}</span>
          </button>
        </div>
      )}

      <div className="ntr-asst-composer-wrap">
        <div className="ntr-asst-composer-col">
          {compact && (activityLabel !== undefined || onExpandPanel !== undefined) && (
            <div className="ntr-asst-orb-meta-row">
              {activityLabel !== undefined && onOpenActivity !== undefined ? (
                <button type="button" className="ntr-asst-orb-meta-btn" onClick={onOpenActivity}>
                  <span
                    className={`ntr-asst-dot${activityTone === 'attention' ? ' is-attention' : activityTone === 'running' ? ' is-running' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{activityLabel}</span>
                </button>
              ) : (
                <span />
              )}
              {onExpandPanel !== undefined && (
                <button type="button" className="ntr-asst-receipt-link" onClick={onExpandPanel}>
                  {acp.label('展开完整面板', 'Open full panel')}
                </button>
              )}
            </div>
          )}

          {showColdWakeBar && contextStatus !== undefined && (
            <div className="ntr-asst-detail ntr-asst-cold-wake" role="status">
              <div>
                {contextStatus.channel === 'native'
                  ? acp.label(
                      `已空闲约 ${String(Math.max(1, Math.round((contextStatus.coldWakeIdleMs ?? 0) / 60_000)))} 分钟，当前上下文约 ${formatTokenCount(contextStatus.estimatedTokens)} tokens（缓存可能已失效）：`,
                      `Idle ~${String(Math.max(1, Math.round((contextStatus.coldWakeIdleMs ?? 0) / 60_000)))} min; ~${formatTokenCount(contextStatus.estimatedTokens)} tokens may be cold:`,
                    )
                  : acp.label(
                      `已空闲约 ${String(Math.max(1, Math.round((contextStatus.coldWakeIdleMs ?? 0) / 60_000)))} 分钟，估算上下文约 ${formatTokenCount(contextStatus.estimatedTokens)} tokens。建议先发 /compact 或重置会话（长期记忆会保留）。`,
                      `Idle ~${String(Math.max(1, Math.round((contextStatus.coldWakeIdleMs ?? 0) / 60_000)))} min; ~${formatTokenCount(contextStatus.estimatedTokens)} tokens. Consider /compact or resetting (long-term memory is kept).`,
                    )}
              </div>
              <div className="ntr-asst-cold-wake-actions">
                {contextStatus.channel === 'native' ? (
                  <>
                    {contextStatus.hasShadowSummary && (
                      <button
                        type="button"
                        className="ntr-asst-btn"
                        disabled={busy || compacting || readingFiles}
                        onClick={() => {
                          const hasDraft = draft.trim() !== '' || attachmentsRef.current.length > 0
                          if (hasDraft) {
                            void sendText(draft, true, attachmentsRef.current, 'shadow').then(ok => {
                              if (ok && mountedRef.current) setColdWakeDismissedAt(contextStatus.lastTurnAt)
                            })
                          } else {
                            void acp.assistant.applyShadowSummary().then(res => {
                              if (!mountedRef.current) return
                              if (!res.ok) setSubmitError(res.message)
                              else {
                                setColdWakeDismissedAt(contextStatus.lastTurnAt)
                                setCompactNotice(acp.label(
                                  `已切换至影子摘要（当前约 ${formatTokenCount(res.estimatedTokens)} tokens）`,
                                  `Switched to shadow summary (~${formatTokenCount(res.estimatedTokens)} tokens now)`,
                                ))
                              }
                            })
                          }
                        }}
                      >
                        {acp.label(
                          `用影子摘要继续 (~${formatTokenCount(contextStatus.shadowSummaryTokens ?? 0)})`,
                          `Use shadow summary (~${formatTokenCount(contextStatus.shadowSummaryTokens ?? 0)})`,
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ntr-asst-btn"
                      disabled={busy || compacting || readingFiles}
                      onClick={() => {
                        const hasDraft = draft.trim() !== '' || attachmentsRef.current.length > 0
                        if (hasDraft) {
                          void sendText(draft, true, attachmentsRef.current, 'compact').then(ok => {
                            if (ok && mountedRef.current) setColdWakeDismissedAt(contextStatus.lastTurnAt)
                          })
                        } else {
                          setColdWakeDismissedAt(contextStatus.lastTurnAt)
                          void runManualCompact()
                        }
                      }}
                    >
                      {acp.label('轻量压缩后继续', 'Compact first')}
                    </button>
                    <button
                      type="button"
                      className="ntr-asst-btn"
                      disabled={busy || compacting || readingFiles}
                      onClick={() => {
                        const hasDraft = draft.trim() !== '' || attachmentsRef.current.length > 0
                        if (hasDraft) {
                          void sendText(draft, true, attachmentsRef.current, 'direct').then(ok => {
                            if (ok && mountedRef.current) setColdWakeDismissedAt(contextStatus.lastTurnAt)
                          })
                        } else {
                          setColdWakeDismissedAt(contextStatus.lastTurnAt)
                        }
                      }}
                    >
                      {acp.label('直接继续', 'Continue as-is')}
                    </button>
                    <button
                      type="button"
                      className="ntr-asst-btn"
                      disabled={busy || compacting || readingFiles}
                      onClick={() => {
                        void acp.assistant.reset().then(ok => {
                          if (!mountedRef.current) return
                          if (!ok) setSubmitError(acp.label('重置会话失败，请重试', 'Failed to reset session'))
                          else setColdWakeDismissedAt(contextStatus.lastTurnAt)
                        })
                      }}
                    >
                      {acp.label('开新会话', 'New session')}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ntr-asst-btn"
                      disabled={busy || readingFiles}
                      onClick={() => {
                        void acp.assistant.reset().then(ok => {
                          if (!mountedRef.current) return
                          if (!ok) setSubmitError(acp.label('重置会话失败，请重试', 'Failed to reset session'))
                          else setColdWakeDismissedAt(contextStatus.lastTurnAt)
                        })
                      }}
                    >
                      {acp.label('重置会话', 'Reset session')}
                    </button>
                    <button
                      type="button"
                      className="ntr-asst-btn is-quiet"
                      onClick={() => setColdWakeDismissedAt(contextStatus.lastTurnAt)}
                    >
                      {acp.label('知道了', 'Dismiss')}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {isNativeChannel && contextStatus !== undefined && (contextStatus.estimatedTokens > 0 || contextStatus.hasRollingSummary) && (
            <div className="ntr-asst-detail ntr-asst-context-strip">
              <div className="ntr-asst-context-row">
                <span>
                  {acp.label(
                    `上下文约 ${formatTokenCount(contextStatus.estimatedTokens)} / ${formatTokenCount(contextStatus.compactionThresholdTokens)} tokens${contextStatus.hasRollingSummary ? ` · 已摘要 ${String(contextStatus.rollingSummaryTurns ?? 0)} 轮` : ''}`,
                    `Context ~${formatTokenCount(contextStatus.estimatedTokens)} / ${formatTokenCount(contextStatus.compactionThresholdTokens)} tokens${contextStatus.hasRollingSummary ? ` · ${String(contextStatus.rollingSummaryTurns ?? 0)} turns summarized` : ''}`,
                  )}
                </span>
                <button
                  type="button"
                  className="ntr-asst-receipt-link"
                  disabled={busy || compacting || contextStatus.compacting}
                  onClick={() => { void runManualCompact() }}
                >
                  {compacting || contextStatus.compacting
                    ? acp.label('压缩中…', 'Compacting…')
                    : acp.label('压缩', 'Compact')}
                </button>
              </div>
              {contextStatus.compactionThresholdTokens > 0 && (
                <div className="ntr-asst-context-track" aria-hidden="true">
                  <div
                    className={`ntr-asst-context-fill${contextFillClass === '' ? '' : ` ${contextFillClass}`}`}
                    style={{ width: `${String(Math.round(contextRatio * 100))}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {compactNotice !== undefined && (
            <div className="ntr-asst-detail" role="status">{compactNotice}</div>
          )}

          {submitError !== undefined && (
            <div className="ntr-asst-detail ntr-asst-error-text" role="alert">
              {submitError}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-label={acp.label('选择附件文件', 'Select attachment files')}
            onChange={event => {
              const selected = Array.from(event.target.files ?? [])
              event.target.value = ''
              if (selected.length > 0) void addFiles(selected)
            }}
          />

          {showSlashCompact && (
            <div className="ntr-asst-slash-menu" role="listbox" aria-label={acp.label('可用指令', 'Available commands')}>
              <button
                type="button"
                className="ntr-asst-slash-item"
                role="option"
                aria-selected="true"
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    setSlashDismissed(true)
                    inputRef.current?.focus()
                  }
                }}
                onClick={() => {
                  setDraft('')
                  setSlashDismissed(false)
                  void runManualCompact()
                }}
              >
                <span>/compact</span>
                <span className="ntr-asst-slash-desc">{acp.label('压缩当前对话上下文并保留摘要', 'Compact context and keep a rolling summary')}</span>
              </button>
            </div>
          )}

          <div className={`ntr-asst-composer-box${compact ? ' is-compact' : ''}${dragging ? ' is-dragging' : ''}`}>
            {attachments.length > 0 && (
              <div className="ntr-asst-draft-atts" aria-label={acp.label('待发送附件', 'Pending attachments')}>
                {attachments.map(att => (
                  <span
                    key={att.localId}
                    className={`ntr-asst-draft-att${att.kind === 'image' && att.previewUrl !== undefined ? ' is-image' : ''}`}
                  >
                    {att.kind === 'image' && att.previewUrl !== undefined ? (
                      <img src={att.previewUrl} alt={att.name} className="ntr-asst-draft-att-thumb" />
                    ) : (
                      <FileIcon />
                    )}
                    <span className="ntr-asst-att-name" title={att.name}>{att.name}</span>
                    <span className="ntr-asst-att-size">{formatAttachmentBytes(att.bytes)}</span>
                    <button
                      type="button"
                      className="ntr-asst-draft-att-remove"
                      disabled={busy}
                      aria-label={acp.label(`移除 ${att.name}`, `Remove ${att.name}`)}
                      onClick={() => removeAttachment(att.localId)}
                    >
                      <CloseMiniIcon />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {(() => {
              const composerTextarea = (
                <textarea
                  ref={inputRef}
                  className="ntr-asst-textarea"
                  rows={1}
                  value={draft}
                  aria-label={acp.label('向助理发送消息', 'Message the assistant')}
                  aria-busy={readingFiles || undefined}
                  placeholder={compact
                    ? acp.label('跟助理说一声…', 'Message assistant…')
                    : acp.label('直接吩咐我做事，Shift+Enter 换行', 'Tell the assistant what to do (Shift+Enter for newline)')}
                  onChange={event => {
                    setDraft(event.target.value)
                    setSlashDismissed(false)
                  }}
                  onPaste={onPaste}
                  onKeyDown={event => {
                    if (event.key === 'Escape' && showSlashCompact) {
                      event.preventDefault()
                      setSlashDismissed(true)
                      return
                    }
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      if (showSlashCompact && draft.trim().toLowerCase() !== '/compact') {
                        setDraft('/compact')
                        return
                      }
                      if (!busy && !unconfigured) void sendText(draft, true, attachments)
                    }
                  }}
                />
              )
              return compact ? (
                <div className="ntr-asst-composer-compact-row">
                  {attachButton}
                  {composerTextarea}
                  {sendButton}
                </div>
              ) : (
                <>
                  {composerTextarea}
                  <div className="ntr-asst-composer-foot">
                    <div className="ntr-asst-composer-foot-left">
                      {attachButton}
                      {footerHint !== undefined && footerHint !== '' && (
                        <span className="ntr-asst-composer-hint">{footerHint}</span>
                      )}
                    </div>
                    <div className="ntr-asst-composer-actions">
                      {sendButton}
                    </div>
                  </div>
                </>
              )
            })()}
          </div>
        </div>
      </div>
    </div>
  )
}
