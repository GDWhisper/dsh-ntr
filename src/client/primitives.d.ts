/**
 * Type shim for `@deepseek-ai/dsh-client-ui-primitives` — a HOST-provided
 * client module (resolved by the shell's lazy CJS module table at runtime, so
 * it is intentionally absent from devDependencies and listed in
 * tsdown.config.mjs's EXTERNAL + package.json `dsh.client.inject`).
 *
 * Only the members this bundle uses are declared, structurally: the host
 * package is not part of a plugin's dependency closure, and the full surface
 * would be a second copy of types this plugin cannot import anyway. Older
 * hosts may omit newer exports, so consumers resolve optional members via the
 * module namespace with safe runtime fallbacks (`branch-action.tsx`,
 * `acp-tool-view.tsx`).
 */
declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type { ComponentPropsWithoutRef, ComponentType, HTMLAttributes, KeyboardEventHandler, ReactElement, ReactNode, Ref } from 'react'

  export interface IconProps {
    size?: number
    className?: string
  }

  export interface DiffHunk {
    path: string
    oldText: string | null
    newText: string
  }

  export interface CodeToolbarLabels {
    codeLabel: string
    wrapLabel: string
    unwrapLabel: string
  }

  export interface DiffBlockLabels extends CodeToolbarLabels {
    copy: string
    copied: string
    collapseAria: string
    expandAria: (count: number) => string
    collapse: string
    expand: (count: number) => string
  }

  export interface DiffBlockProps {
    diffs: readonly DiffHunk[]
    labels: DiffBlockLabels
    maxLines?: number
    className?: string
  }

  export interface DisclosureRowProps {
    icon: ReactNode
    title: ReactNode
    open: boolean
    expandable: boolean
    onToggle: () => void
    running?: boolean
    expandOnRowClick?: boolean
    previewChevron?: boolean
    keepContentWhenOpen?: boolean
    collapsedContent?: ReactNode
    headerAccessory?: ReactNode
    children?: ReactNode
    className?: string
    rowClassName?: string
    contentClassName?: string
    contentLayoutClassName?: string
    leadingClassName?: string
    chevronClassName?: string
    titleClassName?: string
  }

  export interface TextShimmerProps {
    children: ReactNode
    active?: boolean
    className?: string
    contentClassName?: string
  }

  export type StateDotState = 'done' | 'ongoing' | 'idle' | 'warning' | 'error'

  export interface StateDotProps {
    state: StateDotState
    size?: number
    className?: string
  }

  export const IconBranchOutline16: ComponentType<IconProps> | undefined
  export const IconBranchOutlineRegular: ComponentType<IconProps> | undefined
  export const IconBranchOutlineMedium: ComponentType<IconProps> | undefined
  export const IconApiOutlineRegular: ComponentType<IconProps> | undefined
  export const IconBrowseOutlineRegular: ComponentType<IconProps> | undefined
  export const IconEditOutlineRegular: ComponentType<IconProps> | undefined
  export const IconTrashOutlineRegular: ComponentType<IconProps> | undefined
  export const IconFolderOpenOutlineRegular: ComponentType<IconProps> | undefined
  export const IconSearchOutlineRegular: ComponentType<IconProps> | undefined
  export const IconGlobeOutlineRegular: ComponentType<IconProps> | undefined
  export const IconThinkOutlineRegular: ComponentType<IconProps> | undefined
  export const IconUsersOutlineRegular: ComponentType<IconProps> | undefined
  export const IconChecklistOutlineRegular: ComponentType<IconProps> | undefined
  export const IconSparkleRegular: ComponentType<IconProps> | undefined
  export const IconInspectOutlineRegular: ComponentType<IconProps> | undefined
  // The native select kit draws exactly the glyphs the host's own ModelSelect
  // and PermissionSelect use: chevrons, a check marker and the search clear.
  export const IconChevronDownOutlineRegular: ComponentType<IconProps> | undefined
  export const IconChevronUpOutlineRegular: ComponentType<IconProps> | undefined
  export const IconChevronRightOutlineRegular: ComponentType<IconProps> | undefined
  export const IconCheckOutlineRegular: ComponentType<IconProps> | undefined
  export const IconCloseFillRegular: ComponentType<IconProps> | undefined
  // The native permission selector's four semantic glyphs (read / write /
  // full access / auto review); modes map onto these by vocabulary.
  export const PermissionIconReadOnlyRegular: ComponentType<IconProps> | undefined
  export const PermissionIconWorkspaceWriteRegular: ComponentType<IconProps> | undefined
  export const PermissionIconFullAccessRegular: ComponentType<IconProps> | undefined
  export const PermissionIconAutoReviewRegular: ComponentType<IconProps> | undefined

  export const DisclosureRow: ComponentType<DisclosureRowProps> | undefined
  export const TextShimmer: ComponentType<TextShimmerProps> | undefined
  export const DiffBlock: ComponentType<DiffBlockProps> | undefined
  export const StateDot: ComponentType<StateDotProps> | undefined

  export const Tooltip: ComponentType<{
    label: string | (() => string)
    side?: 'top' | 'bottom' | 'left' | 'right'
    align?: 'center' | 'end'
    shortcutKeys?: readonly string[]
    delayMs?: number
    focusDelayMs?: number
    gap?: number
    disabled?: boolean
    portal?: boolean
    maxWidth?: number
    openOnClick?: boolean
    onlyWhenClipped?: boolean
    children: ReactElement
  }>

  export interface MarkdownCodeLabels {
    copyLabel: string
    copiedLabel: string
    toolbarLabels?: CodeToolbarLabels | undefined
  }

  export interface MarkdownLabels {
    code: MarkdownCodeLabels
    footnotes: string
  }

  export interface MarkdownTextProps {
    text: string
    streaming?: boolean | undefined
    labels: MarkdownLabels
    variant?: 'body' | 'compact' | undefined
    omitHtml?: boolean | undefined
    textInteractionSource?: boolean | undefined
  }

  export interface CodeBlockProps {
    code: string
    lang?: string | undefined
    diff?: boolean | undefined
    streaming?: boolean | undefined
    className?: string | undefined
    contentRef?: Ref<HTMLDivElement> | undefined
    lineNumbers?: boolean | undefined
    showHeader?: boolean | undefined
    copyLabel: string
    copiedLabel: string
    toolbarLabels?: CodeToolbarLabels | undefined
    wrap?: boolean | undefined
  }

  export type UserMessageBubbleProps = ComponentPropsWithoutRef<'div'>

  export interface ImageLightboxLabels {
    dialog: string
    close: string
  }

  export interface ImageLightboxProps {
    src: string
    alt: string
    labels: ImageLightboxLabels
    onClose: () => void
    contextMenuProps?: Pick<HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'tabIndex'> | undefined
  }

  export type ModalProps = {
    open: boolean
    onClose: () => void
    title: string
    tone?: 'warning'
    description?: string
    children?: ReactNode
    footer?: ReactNode
    className?: string
    contentClassName?: string
    shortcutModal?: string
    onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
    backdropBlur?: boolean
  } & (
    | { headless: true; closeLabel?: never }
    | { headless?: false; closeLabel: string }
  )

  export interface JsonBlockProps {
    label: string
    payload: unknown
    defaultOpen?: boolean | undefined
    truncatedLabel: (total: number) => string
  }

  export type RelativeTimeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years'
  export interface RelativeTime {
    unit: RelativeTimeUnit
    n: number
  }

  export interface ClipboardCopyState {
    readonly copied: boolean
    readonly onCopy: () => void
  }

  export const IconRefreshOutlineRegular: ComponentType<IconProps> | undefined
  export const IconSettingsOutlineRegular: ComponentType<IconProps> | undefined
  export const IconCopyOutlineRegular: ComponentType<IconProps> | undefined
  export const IconCloseOutlineRegular: ComponentType<IconProps> | undefined
  export const IconPlusOutlineRegular: ComponentType<IconProps> | undefined
  export const IconSendOutlineRegular: ComponentType<IconProps> | undefined
  export const IconStopFillRegular: ComponentType<IconProps> | undefined
  export const IconFullscreenOutlineRegular: ComponentType<IconProps> | undefined
  export const IconWarningOutlineRegular: ComponentType<IconProps> | undefined
  export const IconInfoOutlineRegular: ComponentType<IconProps> | undefined
  export const IconTerminalOutlineRegular: ComponentType<IconProps> | undefined
  export const IconCodeOutlineRegular: ComponentType<IconProps> | undefined

  export const MarkdownText: ComponentType<MarkdownTextProps> | undefined
  export const CodeBlock: ComponentType<CodeBlockProps> | undefined
  export const UserMessageBubble: ComponentType<UserMessageBubbleProps> | undefined
  export const ImageLightbox: ComponentType<ImageLightboxProps> | undefined
  export const Modal: ComponentType<ModalProps> | undefined
  export const JsonBlock: ComponentType<JsonBlockProps> | undefined
  export const relativeTime: ((at: number, now: number) => RelativeTime) | undefined
  export const useClipboardCopy: ((text: string) => ClipboardCopyState) | undefined
}
