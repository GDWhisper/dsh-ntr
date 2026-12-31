// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AssistantPanel } from '../src/client/assistant-panel.tsx'
import { makeFakeStore } from './assistant-ui-harness.ts'

afterEach(() => {
  cleanup()
})

describe('Phase 3 assistant structured message parts UI', () => {
  it('renders collapsible thinking, tool call cards with diff/error, structured error below partial output, and image lightbox', () => {
    const { acp } = makeFakeStore({}, {
      messages: [
        {
          id: 'u-1',
          role: 'user',
          text: '看这张截图',
          createdAt: 1000,
          status: 'done',
          attachments: [
            {
              kind: 'image',
              name: 'bug.png',
              mimeType: 'image/png',
              bytes: 1234,
              thumbnailUrl: '/api/acp/assistant-media?id=AbCdEfGhIjKlMnOpQrSt',
            },
          ],
        },
        {
          id: 'a-1',
          role: 'assistant',
          text: '已经改了一半',
          createdAt: 2000,
          status: 'error',
          reasoning: '先定位渲染路径，再检查样式',
          errorCode: 'rate_limit',
          errorMessage: 'upstream quota exceeded',
          toolCalls: [
            {
              id: 'tc-1',
              title: 'Edit style.ts',
              kind: 'edit',
              status: 'completed',
              inputSummary: '{"path":"style.ts"}',
              diff: '--- style.ts\n+++ style.ts\n-old\n+new',
              outputSummary: 'updated 1 line',
            },
            {
              id: 'tc-2',
              title: 'Run tests',
              kind: 'execute',
              status: 'failed',
              error: '1 test failed',
            },
          ],
        },
      ],
    })

    render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)

    // Thinking starts collapsed and expands on click.
    const thinkToggle = screen.getByRole('button', { name: '思考过程' })
    expect(screen.queryByText('先定位渲染路径，再检查样式')).toBeNull()
    fireEvent.click(thinkToggle)
    expect(screen.getByText('先定位渲染路径，再检查样式')).toBeTruthy()

    // Tool call cards expand to show input, diff, output, and error.
    fireEvent.click(screen.getByRole('button', { name: /Edit style\.ts/ }))
    expect(screen.getByText('{"path":"style.ts"}')).toBeTruthy()
    expect(screen.getByText(/-old/)).toBeTruthy()
    expect(screen.getByText('updated 1 line')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Run tests/ }))
    expect(screen.getByText('1 test failed')).toBeTruthy()

    // Structured error renders below partial output.
    expect(screen.getByText('已经改了一半')).toBeTruthy()
    expect(screen.getByText('rate_limit')).toBeTruthy()
    expect(screen.getByText('upstream quota exceeded')).toBeTruthy()

    // Image thumbnail opens lightbox preview, and falls back to filename chip on error.
    const thumbBtn = screen.getByRole('button', { name: '预览图片 bug.png' })
    fireEvent.click(thumbBtn)
    expect(screen.getByRole('dialog', { name: '图片预览：bug.png' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))
    expect(screen.queryByRole('dialog', { name: '图片预览：bug.png' })).toBeNull()

    fireEvent.error(screen.getByAltText('bug.png'))
    expect(screen.getByText('bug.png')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '预览图片 bug.png' })).toBeNull()
  })

  it('renders errorCode without duplicating error text on pure-error bubbles', () => {
    const { acp } = makeFakeStore({}, {
      messages: [
        {
          id: 'a-err',
          role: 'assistant',
          text: 'compaction failed',
          createdAt: 1000,
          status: 'error',
          errorCode: 'compaction_failed',
          errorMessage: 'compaction failed',
        },
      ],
    })
    render(<AssistantPanel acp={acp} onOpenSession={vi.fn()} />)
    expect(screen.getByText('compaction_failed')).toBeTruthy()
    expect(screen.getAllByText('compaction failed')).toHaveLength(1)
  })
})
