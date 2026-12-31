// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement, memo, type ReactElement, type ReactNode } from 'react'

afterEach(() => {
  cleanup()
  vi.resetModules()
  vi.doUnmock('@deepseek-ai/dsh-client-ui-primitives')
  document.head.querySelectorAll('style[data-dsh-ntr-style]').forEach(node => node.remove())
})

describe('assistant-primitives host integration and fallbacks', () => {
  it('falls back cleanly with focus restore, Escape capture, Tab trap, and non-disabled Cancel', async () => {
    vi.doMock('@deepseek-ai/dsh-client-ui-primitives', () => ({}))
    const mod = await import('../src/client/assistant-primitives.tsx')
    const { ensureAssistantStyle } = await import('../src/client/assistant-style.ts')
    ensureAssistantStyle()
    const msgStyle = document.head.querySelector('style[data-dsh-ntr-style="assistant-msg"]')
    expect(msgStyle?.textContent).toContain('white-space: normal;')

    const onCancel = vi.fn()
    const onConfirm = vi.fn()
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()

    const { rerender, unmount } = render(
      <>
        <mod.AssistantMarkdown
          text="**hello**"
          streaming={true}
          compact={false}
          labels={{ copy: 'Copy', copied: 'Copied', code: 'Code', wrap: 'Wrap', unwrap: 'Unwrap', footnotes: 'Notes' }}
        />
        <mod.AssistantUserBubble className="u-cls" isError={true}>hi</mod.AssistantUserBubble>
        <mod.AssistantTextShimmer active={true}>thinking</mod.AssistantTextShimmer>
        <mod.AssistantTooltip label="Reset hint">
          <button type="button">Reset</button>
        </mod.AssistantTooltip>
        <mod.AssistantResetConfirmModal
          open={true}
          title="Reset?"
          description="Keep memory"
          confirmLabel="Confirm"
          cancelLabel="Cancel"
          closeLabel="Close"
          busy={true}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </>,
    )

    expect(screen.getByText('**hello**').className).toBe('ntr-asst-markdown-fallback')
    expect(screen.getByText('hi').className).toBe('u-cls is-error')
    expect(screen.getByText('thinking')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reset' }).getAttribute('title')).toBe('Reset hint')
    expect(screen.getByRole('dialog', { name: 'Reset?' })).toBeTruthy()

    const cancelBtn = screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
    const confirmBtn = screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement
    // Focus starts on Cancel (safer default for destructive reset); Cancel stays enabled even while busy.
    expect(document.activeElement).toBe(cancelBtn)
    expect(cancelBtn.disabled).toBe(false)
    expect(confirmBtn.disabled).toBe(true)

    // Switch busy off, Tab to the newly mounted confirmBtn, then re-render with a fresh inline onCancel — focus must NOT be stolen back.
    rerender(
      <mod.AssistantResetConfirmModal
        open={true}
        title="Reset?"
        description="Keep memory"
        confirmLabel="Confirm"
        cancelLabel="Cancel"
        closeLabel="Close"
        busy={false}
        onCancel={() => onCancel()}
        onConfirm={onConfirm}
      />,
    )
    const activeCancelBtn = screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
    const activeConfirmBtn = screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement
    activeConfirmBtn.focus()
    expect(document.activeElement).toBe(activeConfirmBtn)
    rerender(
      <mod.AssistantResetConfirmModal
        open={true}
        title="Reset?"
        description="Keep memory"
        confirmLabel="Confirm"
        cancelLabel="Cancel"
        closeLabel="Close"
        busy={false}
        onCancel={() => onCancel()}
        onConfirm={onConfirm}
      />,
    )
    expect(document.activeElement).toBe(activeConfirmBtn)

    // Tab wraps back to Cancel inside dialog.
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(activeCancelBtn)

    // Escape closes in capture phase.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)

    // Closing restores focus to the trigger.
    rerender(
      <mod.AssistantResetConfirmModal
        open={false}
        title="Reset?"
        description="Keep memory"
        confirmLabel="Confirm"
        cancelLabel="Cancel"
        closeLabel="Close"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )
    expect(document.activeElement).toBe(trigger)

    // Lightbox fallback closes on Escape and restores focus.
    rerender(
      <mod.AssistantLightbox
        src="/api/acp/assistant-media?id=abc"
        alt="shot.png"
        dialogLabel="Preview"
        closeLabel="Close preview"
        onClose={onCancel}
      />,
    )
    expect(screen.getByRole('dialog', { name: 'Preview' })).toBeTruthy()
    expect(screen.getByAltText('shot.png').getAttribute('src')).toBe('/api/acp/assistant-media?id=abc')
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
    expect(onCancel).toHaveBeenCalledTimes(2)
    unmount()
    trigger.remove()
  })

  it('uses host primitives stably: omitHtml=false, stable labels, and Tooltip does not remount on disabled flip', async () => {
    const seenLabels: unknown[] = []
    const MarkdownText = memo((props: { text: string; streaming?: boolean; variant?: string; omitHtml?: boolean; labels: unknown }) => {
      seenLabels.push(props.labels)
      return createElement('div', {
        'data-testid': 'host-md',
        'data-streaming': String(props.streaming),
        'data-variant': props.variant,
        'data-omit-html': String(props.omitHtml),
      }, props.text)
    })
    const Tooltip = (props: { label: string; disabled?: boolean; portal?: boolean; children: ReactElement }) =>
      createElement('span', { 'data-testid': 'host-tooltip', 'data-disabled': String(Boolean(props.disabled)) }, props.children)
    const UserMessageBubble = (props: { className?: string; children?: ReactNode }) =>
      createElement('div', { 'data-testid': 'host-bubble', className: props.className }, props.children)
    const TextShimmer = memo((props: { active?: boolean; children?: ReactNode }) =>
      createElement('span', { 'data-testid': 'host-shimmer', 'data-active': String(props.active) }, props.children))
    const Modal = (props: { open: boolean; title: string; description?: string; footer?: ReactNode }) =>
      props.open ? createElement('div', { 'data-testid': 'host-modal', role: 'dialog', 'aria-label': props.title }, props.description, props.footer) : null
    const ImageLightbox = (props: { src: string; alt: string; labels: { dialog: string; close: string }; onClose: () => void }) =>
      createElement('div', { 'data-testid': 'host-lightbox', role: 'dialog', 'aria-label': props.labels.dialog }, props.src)

    vi.doMock('@deepseek-ai/dsh-client-ui-primitives', () => ({
      MarkdownText,
      Tooltip,
      UserMessageBubble,
      TextShimmer,
      Modal,
      ImageLightbox,
    }))

    const mod = await import('../src/client/assistant-primitives.tsx')
    const { rerender } = render(
      <>
        <mod.AssistantMarkdown
          text="part 1"
          streaming={true}
          compact={true}
          labels={{ copy: 'Copy', copied: 'Copied', code: 'Code', wrap: 'Wrap', unwrap: 'Unwrap', footnotes: 'Notes' }}
        />
        <mod.AssistantTooltip label="Send hint" disabled={true}>
          <button type="button" data-testid="send-btn" disabled={true}>Send</button>
        </mod.AssistantTooltip>
        <mod.AssistantUserBubble className="u">hello</mod.AssistantUserBubble>
        <mod.AssistantTextShimmer active={true}>working</mod.AssistantTextShimmer>
        <mod.AssistantResetConfirmModal
          open={true}
          title="Confirm Reset"
          description="desc"
          confirmLabel="Go"
          cancelLabel="No"
          closeLabel="X"
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
        <mod.AssistantLightbox
          src="/img.png"
          alt="img"
          dialogLabel="Image dialog"
          closeLabel="Close"
          onClose={vi.fn()}
        />
      </>,
    )

    const btnBefore = screen.getByTestId('send-btn')
    expect(screen.getByTestId('host-tooltip').getAttribute('data-disabled')).toBe('true')
    expect(screen.getByTestId('host-bubble').className).toBe('ntr-asst-msg-user-host')
    expect(screen.getByTestId('host-shimmer').getAttribute('data-active')).toBe('true')
    expect(screen.getByTestId('host-modal')).toBeTruthy()
    expect(screen.getByTestId('host-lightbox').getAttribute('aria-label')).toBe('Image dialog')

    act(() => {
      rerender(
        <>
          <mod.AssistantMarkdown
            text="part 1 part 2"
            streaming={true}
            compact={true}
            labels={{ copy: 'Copy', copied: 'Copied', code: 'Code', wrap: 'Wrap', unwrap: 'Unwrap', footnotes: 'Notes' }}
          />
          <mod.AssistantTooltip label="Send hint" disabled={false}>
            <button type="button" data-testid="send-btn" disabled={false}>Send</button>
          </mod.AssistantTooltip>
        </>,
      )
    })

    // Same button DOM instance preserved when Tooltip disabled flips.
    expect(screen.getByTestId('send-btn')).toBe(btnBefore)
    expect(screen.getByTestId('host-tooltip').getAttribute('data-disabled')).toBe('false')

    const md = screen.getByTestId('host-md')
    expect(md.getAttribute('data-streaming')).toBe('true')
    expect(md.getAttribute('data-variant')).toBe('compact')
    expect(md.getAttribute('data-omit-html')).toBe('false')
    expect(seenLabels.length).toBe(2)
    expect(seenLabels[0]).toBe(seenLabels[1])
  })
})
