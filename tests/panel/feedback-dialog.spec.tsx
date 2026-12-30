// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { BUG_AREAS, FEATURE_AREAS, feedbackIssueUrl } from '../../src/client/panel/feedback-dialog.tsx'
import { byRole, click, mountPanel, queryByRole } from './harness.ts'

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

async function openFeedback(): Promise<HTMLElement> {
  await click(byRole('button', '问题反馈'))
  return byRole<HTMLElement>('dialog', '问题反馈')
}

async function change(element: HTMLElement, value: string): Promise<void> {
  await act(async () => { fireEvent.change(element, { target: { value } }) })
}

function setField(name: string, value: string): Promise<void> {
  return change(byRole('textbox', name), value)
}

function selectArea(value: string): Promise<void> {
  return change(byRole<HTMLSelectElement>('combobox', '涉及范围'), value)
}

describe('settings footer and feedback dialog', () => {
  it('replaces the footer status line with GitHub and Feedback entries', async () => {
    await mountPanel()
    const footer = document.querySelector('footer.dwa-health') as HTMLElement
    expect(footer).not.toBeNull()
    expect(footer.textContent).not.toContain('事件流已连接')
    expect(footer.textContent).not.toContain('NTR 模式已就绪')
    expect(queryByRole('button', '查看诊断')).toBeNull()

    const github = byRole<HTMLAnchorElement>('link', 'GitHub · 点个star', footer)
    expect(github.getAttribute('href')).toBe('https://github.com/GDWhisper/dsh-ntr')
    expect(github.getAttribute('target')).toBe('_blank')
    expect(github.getAttribute('rel')).toContain('noreferrer')
    expect(github.getAttribute('rel')).toContain('noopener')
    expect(byRole('button', '问题反馈', footer)).toBeDefined()
  })

  it('validates required fields and opens a prefilled bug report on GitHub', async () => {
    const opened: Array<{ opener: unknown }> = []
    const open = vi.spyOn(window, 'open').mockImplementation(() => {
      const win = { opener: 'still-attached' }
      opened.push(win)
      return win as unknown as Window
    })
    await mountPanel({ pluginVersion: '9.9.9' })
    await openFeedback()

    await click(byRole('button', '提交到 GitHub'))
    expect(open).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('标题')
    expect(alert.textContent).toContain('涉及范围')
    expect(alert.textContent).toContain('使用的 agent')
    expect(alert.textContent).toContain('复现步骤')
    expect(alert.textContent).not.toContain('想解决什么问题')

    const versions = byRole<HTMLInputElement>('textbox', '版本与环境')
    expect(versions.value).toBe('dsh-ntr 9.9.9')
    await setField('标题', '崩溃了')
    await selectArea(BUG_AREAS[3])
    await setField('使用的 agent', 'codebuddy')
    await setField('复现步骤', '1. 打开设置\n2. 点保存')
    await setField('预期行为与实际行为', '保存成功，实际报错')
    await setField('「测试」输出与日志', 'Error: boom')
    await click(byRole('button', '提交到 GitHub'))

    expect(open).toHaveBeenCalledTimes(1)
    const url = new URL(String(open.mock.calls[0][0]))
    expect(url.origin + url.pathname).toBe('https://github.com/GDWhisper/dsh-ntr/issues/new')
    expect(url.searchParams.get('template')).toBe('bug_report.yml')
    expect(url.searchParams.get('title')).toBe('[Bug] 崩溃了')
    expect(url.searchParams.get('area')).toBe(BUG_AREAS[3])
    expect(url.searchParams.get('agent')).toBe('codebuddy')
    expect(url.searchParams.get('versions')).toBe('dsh-ntr 9.9.9')
    expect(url.searchParams.get('steps')).toBe('1. 打开设置\n2. 点保存')
    expect(url.searchParams.get('behavior')).toBe('保存成功，实际报错')
    expect(url.searchParams.get('logs')).toBe('Error: boom')
    expect(url.searchParams.has('extra')).toBe(false)
    expect(opened[0].opener).toBeNull()
    // Opening the tab closes the dialog.
    expect(queryByRole('dialog', '问题反馈')).toBeNull()
  })

  it('explains missing fields again after switching to a feature request', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await mountPanel()
    await openFeedback()
    await selectArea(BUG_AREAS[0])
    await click(byRole('button', '功能建议'))
    expect((byRole<HTMLSelectElement>('combobox', '涉及范围')).value).toBe('')
    expect(queryByRole('textbox', '复现步骤')).toBeNull()
    expect(byRole('textbox', '想解决什么问题')).toBeDefined()
    expect(byRole('textbox', '期望的行为或方案')).toBeDefined()

    await setField('标题', '[Feature] 加一个按钮')
    await selectArea(FEATURE_AREAS[0])
    await setField('想解决什么问题', '现在太麻烦')
    await setField('期望的行为或方案', '一键完成')
    await click(byRole('button', '提交到 GitHub'))

    expect(open).toHaveBeenCalledTimes(1)
    const url = new URL(String(open.mock.calls[0][0]))
    expect(url.searchParams.get('template')).toBe('feature_request.yml')
    expect(url.searchParams.get('title')).toBe('[Feature] 加一个按钮')
    expect(url.searchParams.get('area')).toBe(FEATURE_AREAS[0])
    expect(url.searchParams.get('problem')).toBe('现在太麻烦')
    expect(url.searchParams.get('proposal')).toBe('一键完成')
    expect(url.searchParams.has('steps')).toBe(false)
  })

  it('keeps the dialog open with a fallback link when the new tab is blocked', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    await mountPanel()
    await openFeedback()
    await setField('标题', '崩溃了')
    await selectArea(BUG_AREAS[0])
    await setField('使用的 agent', 'codebuddy')
    await setField('复现步骤', 'steps')
    await setField('预期行为与实际行为', 'behavior')
    await setField('「测试」输出与日志', 'logs')
    await click(byRole('button', '提交到 GitHub'))

    expect(queryByRole('dialog', '问题反馈')).not.toBeNull()
    const link = byRole<HTMLAnchorElement>('link', '点此前往 GitHub')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer noopener')
    const url = new URL(link.href)
    expect(url.searchParams.get('template')).toBe('bug_report.yml')
    expect(url.searchParams.get('title')).toBe('[Bug] 崩溃了')
  })

  it('swallows pasted images and points at the GitHub page for uploads', async () => {
    await mountPanel()
    await openFeedback()
    expect(byRole('textbox', '补充信息（可选）')).toBeDefined()
    const steps = byRole('textbox', '复现步骤')
    const paste = (items: Array<{ kind: string; type: string }>): Event => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { items } })
      fireEvent(steps, event)
      return event
    }
    let event!: Event
    await act(async () => { event = paste([{ kind: 'file', type: 'image/png' }]) })
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getByRole('status').textContent).toContain('这里不能粘贴图片')

    await act(async () => { event = paste([{ kind: 'string', type: 'text/plain' }]) })
    expect(event.defaultPrevented).toBe(false)
  })

  it('closes on Escape, Cancel, the close button, and the mask; composing Escape is ignored', async () => {
    await mountPanel()
    const trigger = byRole<HTMLButtonElement>('button', '问题反馈')
    await click(trigger)
    const dialog = byRole<HTMLElement>('dialog', '问题反馈')
    const title = byRole<HTMLInputElement>('textbox', '标题', dialog)
    const close = byRole<HTMLButtonElement>('button', '关闭问题反馈', dialog)
    const submit = byRole<HTMLButtonElement>('button', '提交到 GitHub', dialog)
    expect(document.activeElement).toBe(title)
    // aria-modal: Tab wraps inside the dialog instead of walking behind the mask.
    submit.focus()
    fireEvent.keyDown(submit, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(submit)

    await act(async () => { fireEvent.keyDown(document, { key: 'Escape', isComposing: true }) })
    expect(queryByRole('dialog', '问题反馈')).not.toBeNull()
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(queryByRole('dialog', '问题反馈')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await click(trigger)
    await click(byRole('button', '取消'))
    expect(queryByRole('dialog', '问题反馈')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await click(trigger)
    await click(byRole('button', '关闭问题反馈'))
    expect(queryByRole('dialog', '问题反馈')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await click(trigger)
    await click(document.querySelector('.dwa-feedback-mask') as HTMLElement)
    expect(queryByRole('dialog', '问题反馈')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('prefixes the title only once and drops blank optional fields', () => {
    const url = new URL(feedbackIssueUrl({
      kind: 'bug',
      title: '  [bug] already prefixed  ',
      area: ' 其他 / Other ',
      agent: ' codebuddy ',
      versions: ' v1 ',
      steps: ' s ',
      behavior: ' b ',
      logs: ' l ',
      extra: '   ',
    }))
    expect(url.searchParams.get('title')).toBe('[bug] already prefixed')
    expect(url.searchParams.get('area')).toBe('其他 / Other')
    expect(url.searchParams.has('extra')).toBe(false)
    const feature = new URL(feedbackIssueUrl({
      kind: 'feature',
      title: 'new idea',
      area: ' 其他 / Other ',
      problem: ' p ',
      proposal: ' q ',
      alternatives: ' alt ',
    }))
    expect(feature.searchParams.get('title')).toBe('[Feature] new idea')
    expect(feature.searchParams.get('alternatives')).toBe('alt')
  })
})
