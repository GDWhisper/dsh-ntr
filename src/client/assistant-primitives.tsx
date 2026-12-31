/**
 * Defensive adapters around `@deepseek-ai/dsh-client-ui-primitives` for the
 * personal assistant surfaces (`AssistantChat`, `AssistantPanel`,
 * `AssistantOverlay`).
 *
 * Host UI primitives are resolved dynamically through the module namespace so
 * older host generations that omit newer exports (such as `MarkdownText`,
 * `UserMessageBubble`, `Modal`, or `ImageLightbox`) degrade gracefully to
 * compact local fallbacks instead of crashing the panel error boundary.
 */
import { cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, type ComponentType, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  IconProps,
  ImageLightboxProps,
  MarkdownLabels,
  MarkdownTextProps,
  ModalProps,
  RelativeTime,
  TextShimmerProps,
  UserMessageBubbleProps,
} from '@deepseek-ai/dsh-client-ui-primitives'

export type AssistantIconName =
  | 'IconRefreshOutlineRegular'
  | 'IconSettingsOutlineRegular'
  | 'IconCopyOutlineRegular'
  | 'IconCheckOutlineRegular'
  | 'IconCloseOutlineRegular'
  | 'IconPlusOutlineRegular'
  | 'IconSendOutlineRegular'
  | 'IconStopFillRegular'
  | 'IconChevronDownOutlineRegular'
  | 'IconChevronUpOutlineRegular'
  | 'IconChevronRightOutlineRegular'
  | 'IconFullscreenOutlineRegular'
  | 'IconWarningOutlineRegular'
  | 'IconInfoOutlineRegular'
  | 'IconThinkOutlineRegular'
  | 'IconSparkleRegular'
  | 'IconTerminalOutlineRegular'
  | 'IconCodeOutlineRegular'

/**
 * Resolve a runtime primitive export safely. `React.memo(...)` and
 * `forwardRef(...)` components are objects with `$$typeof`, not functions.
 */
export function resolveAssistantPrimitive<P>(name: string): ComponentType<P> | undefined {
  let candidate: unknown
  try {
    candidate = (primitives as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
  if (typeof candidate === 'function') return candidate as ComponentType<P>
  if (typeof candidate === 'object' && candidate !== null && '$$typeof' in candidate) {
    return candidate as ComponentType<P>
  }
  return undefined
}

function resolveAssistantFn<T>(name: string): T | undefined {
  let candidate: unknown
  try {
    candidate = (primitives as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
  return typeof candidate === 'function' ? (candidate as T) : undefined
}

export function AssistantIcon({
  name,
  size = 15,
  className,
  fallback,
}: {
  name: AssistantIconName
  size?: number
  className?: string
  fallback: ReactNode
}) {
  const HostIcon = resolveAssistantPrimitive<IconProps>(name)
  if (HostIcon !== undefined) {
    return <HostIcon size={size} {...(className === undefined ? {} : { className })} />
  }
  return <>{fallback}</>
}

export function AssistantTooltip({
  label,
  side = 'top',
  align = 'center',
  disabled = false,
  children,
}: {
  label: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'center' | 'end'
  disabled?: boolean
  children: ReactElement
}) {
  const HostTooltip = resolveAssistantPrimitive<{
    label: string | (() => string)
    side?: 'top' | 'bottom' | 'left' | 'right'
    align?: 'center' | 'end'
    disabled?: boolean
    portal?: boolean
    children: ReactElement
  }>('Tooltip')
  if (HostTooltip !== undefined) {
    return (
      <HostTooltip label={label} side={side} align={align} portal={true} disabled={disabled}>
        {children}
      </HostTooltip>
    )
  }
  if (!disabled && isValidElement<{ title?: string }>(children) && children.props.title === undefined) {
    return cloneElement(children, { title: label })
  }
  return children
}

export interface AssistantMarkdownLabels {
  copy: string
  copied: string
  code: string
  wrap: string
  unwrap: string
  footnotes: string
}

export function AssistantMarkdown({
  text,
  streaming = false,
  compact = false,
  omitHtml = false,
  labels,
}: {
  text: string
  streaming?: boolean
  compact?: boolean
  omitHtml?: boolean
  labels: AssistantMarkdownLabels
}) {
  const HostMarkdown = resolveAssistantPrimitive<MarkdownTextProps>('MarkdownText')
  // Keep `MarkdownLabels` reference-stable across streaming chunks so the host
  // `StreamingRenderer` keeps its frozen block cache intact.
  const hostLabels = useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: labels.copy,
      copiedLabel: labels.copied,
      toolbarLabels: {
        codeLabel: labels.code,
        wrapLabel: labels.wrap,
        unwrapLabel: labels.unwrap,
      },
    },
    footnotes: labels.footnotes,
  }), [labels.copy, labels.copied, labels.code, labels.wrap, labels.unwrap, labels.footnotes])

  if (HostMarkdown !== undefined) {
    return (
      <div className={`ntr-asst-markdown${compact ? ' is-compact' : ''}`}>
        <HostMarkdown
          text={text}
          streaming={streaming}
          variant={compact ? 'compact' : 'body'}
          omitHtml={omitHtml}
          labels={hostLabels}
        />
      </div>
    )
  }
  return <div className="ntr-asst-markdown-fallback">{text}</div>
}

export function AssistantUserBubble({
  className,
  isError = false,
  children,
}: {
  className: string
  isError?: boolean
  children: ReactNode
}) {
  const HostBubble = resolveAssistantPrimitive<UserMessageBubbleProps>('UserMessageBubble')
  if (HostBubble !== undefined) {
    return (
      <HostBubble className={`ntr-asst-msg-user-host${isError ? ' is-error' : ''}`}>
        {children}
      </HostBubble>
    )
  }
  return <div className={`${className}${isError ? ' is-error' : ''}`}>{children}</div>
}

export function AssistantTextShimmer({
  active = true,
  className,
  children,
}: {
  active?: boolean
  className?: string
  children: ReactNode
}) {
  const HostShimmer = resolveAssistantPrimitive<TextShimmerProps>('TextShimmer')
  if (HostShimmer !== undefined) {
    return (
      <HostShimmer active={active} {...(className === undefined ? {} : { className })}>
        {children}
      </HostShimmer>
    )
  }
  return <span {...(className === undefined ? {} : { className })}>{children}</span>
}

export function AssistantStateDot({
  state,
  size,
  className,
}: {
  state: 'done' | 'ongoing' | 'idle' | 'warning' | 'error'
  size?: number
  className?: string
}) {
  const HostDot = resolveAssistantPrimitive<{
    state: 'done' | 'ongoing' | 'idle' | 'warning' | 'error'
    size?: number
    className?: string
  }>('StateDot')
  if (HostDot !== undefined) {
    return (
      <HostDot
        state={state}
        {...(size === undefined ? {} : { size })}
        {...(className === undefined ? {} : { className })}
      />
    )
  }
  const fallbackTone = state === 'ongoing'
    ? 'is-running'
    : state === 'done'
      ? 'is-finished'
      : state === 'warning'
        ? 'is-attention'
        : state === 'error'
          ? 'is-failed'
          : ''
  return <span className={`ntr-asst-dot ${fallbackTone}${className === undefined ? '' : ` ${className}`}`} aria-hidden="true" />
}

export function formatAssistantRelativeTime(
  timestamp: number,
  label: (zh: string, en: string) => string,
  now: number = Date.now(),
): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const hostRelative = resolveAssistantFn<(at: number, current: number) => RelativeTime>('relativeTime')
  if (hostRelative !== undefined) {
    const rel = hostRelative(timestamp, now)
    switch (rel.unit) {
      case 'now': return label('刚刚', 'Just now')
      case 'minutes': return label(`${String(rel.n)} 分钟前`, `${String(rel.n)}m ago`)
      case 'hours': return label(`${String(rel.n)} 小时前`, `${String(rel.n)}h ago`)
      case 'days': return label(`${String(rel.n)} 天前`, `${String(rel.n)}d ago`)
      case 'months': return label(`${String(rel.n)} 个月前`, `${String(rel.n)}mo ago`)
      case 'years': return label(`${String(rel.n)} 年前`, `${String(rel.n)}y ago`)
    }
  }
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diffSec < 60) return label('刚刚', 'Just now')
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60)
    return label(`${String(mins)} 分钟前`, `${String(mins)}m ago`)
  }
  if (diffSec < 86_400) {
    const hrs = Math.floor(diffSec / 3600)
    return label(`${String(hrs)} 小时前`, `${String(hrs)}h ago`)
  }
  return new Date(timestamp).toLocaleDateString()
}

export interface AssistantResetConfirmModalProps {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
  closeLabel: string
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function AssistantResetConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  closeLabel,
  busy = false,
  onCancel,
  onConfirm,
}: AssistantResetConfirmModalProps) {
  const HostModal = resolveAssistantPrimitive<ModalProps>('Modal')
  const cardRef = useRef<HTMLDivElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  const handleClose = useCallback(() => {
    onCancelRef.current()
  }, [])

  useEffect(() => {
    if (!open || HostModal !== undefined) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        event.stopPropagation()
        onCancelRef.current()
        return
      }
      if (event.key === 'Tab' && cardRef.current !== null) {
        const focusables = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        )
        if (focusables.length === 0) {
          event.preventDefault()
          return
        }
        const first = focusables[0]!
        const last = focusables[focusables.length - 1]!
        const active = document.activeElement
        if (event.shiftKey && (active === first || !cardRef.current.contains(active))) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (active === last || !cardRef.current.contains(active))) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      const prev = restoreRef.current
      restoreRef.current = null
      if (prev !== null && prev.isConnected) prev.focus()
    }
  }, [open, HostModal])

  if (!open) return null

  const footer = (
    <div className="ntr-asst-modal-actions">
      <button
        ref={cancelRef}
        type="button"
        className="ntr-asst-btn is-quiet"
        data-modal-autofocus=""
        onClick={handleClose}
      >
        {cancelLabel}
      </button>
      <button
        type="button"
        className="ntr-asst-btn is-danger-outline"
        disabled={busy}
        onClick={onConfirm}
      >
        {confirmLabel}
      </button>
    </div>
  )

  if (HostModal !== undefined) {
    return (
      <HostModal
        open={open}
        title={title}
        description={description}
        closeLabel={closeLabel}
        tone="warning"
        onClose={handleClose}
        footer={footer}
      />
    )
  }

  const dialog = (
    <div
      className="ntr-asst-modal-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) handleClose()
      }}
    >
      <div ref={cardRef} className="ntr-asst-modal-card" role="dialog" aria-modal="true" aria-label={title}>
        <h3 className="ntr-asst-modal-title">{title}</h3>
        <p className="ntr-asst-modal-desc">{description}</p>
        {footer}
      </div>
    </div>
  )
  return typeof document !== 'undefined' && document.body !== null ? createPortal(dialog, document.body) : dialog
}

export function AssistantLightbox({
  src,
  alt,
  dialogLabel,
  closeLabel,
  onClose,
}: {
  src: string
  alt: string
  dialogLabel: string
  closeLabel: string
  onClose: () => void
}) {
  const HostLightbox = resolveAssistantPrimitive<ImageLightboxProps>('ImageLightbox')
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const stableClose = useCallback(() => {
    onCloseRef.current()
  }, [])

  useEffect(() => {
    if (HostLightbox !== undefined) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        closeRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      const prev = restoreRef.current
      restoreRef.current = null
      if (prev !== null && prev.isConnected) prev.focus()
    }
  }, [HostLightbox])

  if (HostLightbox !== undefined) {
    return (
      <HostLightbox
        src={src}
        alt={alt}
        labels={{ dialog: dialogLabel, close: closeLabel }}
        onClose={stableClose}
      />
    )
  }

  const fallback = (
    <div
      className="ntr-asst-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
      onMouseDown={event => {
        if (event.target === event.currentTarget) stableClose()
      }}
    >
      <button
        ref={closeRef}
        type="button"
        className="ntr-asst-lightbox-close"
        aria-label={closeLabel}
        onClick={stableClose}
      >
        <span aria-hidden="true">×</span>
      </button>
      <img src={src} alt={alt} className="ntr-asst-lightbox-img" />
    </div>
  )
  return typeof document !== 'undefined' && document.body !== null ? createPortal(fallback, document.body) : fallback
}
