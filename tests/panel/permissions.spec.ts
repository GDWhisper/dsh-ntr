// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { category, click, mountPanel, payloads, permission } from './harness.ts'

afterEach(cleanup)

describe('AcpSettingsSection permissions', () => {
  it.each(['智能体', '审批时限', '对话外观', '添加智能体'])('answers verbatim permission options and cancels independently from %s', async page => {
    const fixture = await mountPanel()
    if (page === '添加智能体') await click(screen.getByRole('button', { name: page }))
    else await category(page)
    await act(async () => { await fixture.applyEvent(permission()) })
    expect(screen.getByText('Edit project file')).toBeDefined()
    const optionNames = screen.getAllByRole('button').map(button => button.textContent)
      .filter(name => ['Allow once', 'Always Allow', 'Reject once'].includes(name ?? ''))
    expect(optionNames).toEqual(['Allow once', 'Always Allow', 'Reject once'])
    await click(screen.getByRole('button', { name: 'Always Allow' }))
    expect(payloads(fixture, 'permission/respond')).toEqual([{ requestId: 'ask-edit', optionId: 'always' }])
    expect(screen.queryByRole('button', { name: 'Always Allow' })).toBeNull()

    // An RPC-only ask has no conversation identity, but must still be answerable.
    await act(async () => { await fixture.applyEvent(permission({ requestId: 'ask-cancel', dshSessionId: undefined })) })
    await category(page === '对话外观' ? '智能体' : '对话外观')
    expect(screen.getByRole('button', { name: 'Reject once' })).toBeDefined()
    // Independent cancellation must not select the agent's rejection option.
    await click(screen.getByRole('button', { name: '取消' }))
    expect(payloads(fixture, 'permission/respond')).toEqual([
      { requestId: 'ask-edit', optionId: 'always' }, { requestId: 'ask-cancel' },
    ])
    expect(screen.queryByText('待处理权限与提问')).toBeNull()
  })

  it('mirrors pending elicitation forms in Settings and submits answers', async () => {
    const fixture = await mountPanel()
    await category('智能体')
    await act(async () => {
      await fixture.applyEvent({
        type: 'elicitation/request',
        requestId: 'elicit-mirror-1',
        sessionId: 'acp-preview',
        dshSessionId: 'other-chat',
        message: 'Select deploy target',
        fields: [
          {
            name: 'target',
            kind: 'single-select',
            title: 'Target',
            required: true,
            options: [{ value: 'staging', label: 'Staging' }],
          },
        ],
      })
    })
    expect(screen.getByText('待处理权限与提问')).toBeDefined()
    await click(screen.getByRole('radio', { name: 'Staging' }))
    await click(screen.getByRole('button', { name: '提交' }))
    expect(payloads(fixture, 'elicitation/respond')).toEqual([
      { requestId: 'elicit-mirror-1', action: 'accept', content: { target: 'staging' } },
    ])
    expect(screen.queryByText('待处理权限与提问')).toBeNull()
  })

  it('draws no slider for default wait, offers zero for auto, and starts abort at a real wait', async () => {
    const fixture = await mountPanel()
    await category('审批时限')
    expect(screen.getByRole('button', { name: '一直等待' })).toBeDefined()
    expect(screen.queryByRole('slider', { name: '等待时长', hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()
    expect(payloads(fixture, 'ui/approval-deadlines-set')).toEqual([])

    await click(screen.getByRole('button', { name: '自动推进' }))
    let slider = screen.getByRole('slider', { name: '等待时长' }) as HTMLInputElement
    await act(async () => { fireEvent.change(slider, { target: { value: slider.min } }) })
    expect(payloads(fixture, 'ui/approval-deadlines-set')).toEqual([{ mode: 'auto' }, { permissionTimeoutMs: 0 }])
    expect(screen.getAllByText('不等待').length).toBeGreaterThan(0)
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ mode: 'auto', permissionTimeoutMs: 0 })

    await click(screen.getByRole('button', { name: '超时中止' }))
    expect(screen.queryByText('不等待')).toBeNull()
    slider = screen.getByRole('slider', { name: '等待时长' }) as HTMLInputElement
    expect(slider.value).toBe(slider.min)
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ mode: 'abort', permissionTimeoutMs: 30_000 })
    // Tick labels sit on the exact rung fractions (abort ladder: 7 rungs).
    expect(screen.getAllByText('15 分钟', { selector: '.dwa-deadline-ticks span' }).map(el => el.style.left)).toContain('50%')
    // Switching back must restore the ZERO, not keep the abort floor: a mode
    // write carries no window, and the host keeps the user's raw pick.
    await click(screen.getByRole('button', { name: '自动推进' }))
    expect(screen.getAllByText('不等待').length).toBeGreaterThan(0)
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ mode: 'auto', permissionTimeoutMs: 0 })
    // The first four writes are plain actions: the two mode switches carry no
    // duration, and the slider write carries no mode.
    expect(payloads(fixture, 'ui/approval-deadlines-set').slice(0, 4)).toEqual([
      { mode: 'auto' }, { permissionTimeoutMs: 0 }, { mode: 'abort' }, { mode: 'auto' },
    ])
    // Move away and back to exercise the abort ladder's first selectable value.
    await click(screen.getByRole('button', { name: '超时中止' }))
    slider = screen.getByRole('slider', { name: '等待时长' }) as HTMLInputElement
    await act(async () => { fireEvent.change(slider, { target: { value: slider.max } }) })
    await act(async () => { fireEvent.change(slider, { target: { value: slider.min } }) })
    expect(payloads(fixture, 'ui/approval-deadlines-set').slice(4)).toEqual([
      { mode: 'abort' }, { permissionTimeoutMs: 21_600_000 }, { permissionTimeoutMs: 30_000 },
    ])
    await click(screen.getByRole('button', { name: '一直等待' }))
    expect(screen.queryByRole('slider', { name: '等待时长', hidden: true })).toBeNull()
    expect(payloads(fixture, 'ui/approval-deadlines-set').at(-1)).toEqual({ mode: 'wait' })
  })

  it('edits the independent form-question deadline, with zero meaning no deadline', async () => {
    const fixture = await mountPanel({ approvalDeadlines: {
      mode: 'wait', permissionTimeoutMs: 300_000, elicitationTimeoutMs: 900_000,
      configured: { elicitationTimeoutMs: 300_000 },
    } })
    await category('审批时限')
    const slider = screen.getByRole('slider', { name: '表单提问时限' }) as HTMLInputElement
    expect(screen.getByText(/配置文件（cordis.patch.yml）设为 5 分钟/)).toBeDefined()
    await act(async () => { fireEvent.change(slider, { target: { value: '0' } }) })
    expect(payloads(fixture, 'ui/approval-deadlines-set')).toEqual([{ elicitationTimeoutMs: 0 }])
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ elicitationTimeoutMs: 0 })
    expect(screen.getAllByText('不设限').length).toBeGreaterThan(0)
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ mode: 'wait', permissionTimeoutMs: 300_000 })

    await click(screen.getByRole('button', { name: '恢复配置文件的值' }))
    expect(payloads(fixture, 'ui/approval-deadlines-set').at(-1)).toEqual({ reset: true })
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ elicitationTimeoutMs: 300_000 })
  })

  it('hides the form-question deadline block when the host does not report it', async () => {
    const fixture = await mountPanel({ approvalDeadlines: { mode: 'wait', permissionTimeoutMs: 300_000 } })
    await category('审批时限')
    expect(screen.getByRole('button', { name: '一直等待' })).toBeDefined()
    expect(screen.queryByRole('slider', { name: '表单提问时限', hidden: true })).toBeNull()
    expect(screen.queryByText('表单提问时限')).toBeNull()
  })

  it('resets a real approval override to the host baseline', async () => {
    const fixture = await mountPanel({ approvalDeadlines: {
      mode: 'auto', permissionTimeoutMs: 0, configuredMode: 'wait', configured: { permissionTimeoutMs: 300_000 },
    } })
    await category('审批时限')
    await click(screen.getByRole('button', { name: '恢复配置文件的值' }))
    expect(payloads(fixture, 'ui/approval-deadlines-set')).toEqual([{ reset: true }])
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()
    expect(screen.queryByRole('slider', { name: '等待时长', hidden: true })).toBeNull()
    await act(async () => { await fixture.store.resync() })
    expect(fixture.store.getSnapshot().approvalDeadlines).toMatchObject({ mode: 'wait', permissionTimeoutMs: 300_000 })
  })

  it('edits questionTimeoutMode, warns at no-limit, resets `first` back to `cancel`, and hides on older hosts', async () => {
    const fixture = await mountPanel()
    await category('审批时限')
    expect(screen.getByText('提问到期处理')).toBeDefined()
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()

    await click(screen.getByRole('button', { name: '自动选第一项' }))
    expect(payloads(fixture, 'ui/approval-deadlines-set')).toEqual([{ questionTimeoutMode: 'first' }])
    expect(fixture.store.getSnapshot().approvalDeadlines?.questionTimeoutMode).toBe('first')
    // Switching `questionTimeoutMode` to `first` alone must reveal the reset button.
    expect(screen.getByRole('button', { name: '恢复配置文件的值' })).toBeDefined()

    const slider = screen.getByRole('slider', { name: '表单提问时限' }) as HTMLInputElement
    await act(async () => { fireEvent.change(slider, { target: { value: '0' } }) })
    expect(screen.getByText('时限为「不设限」，自动选择不会触发。')).toBeDefined()

    await click(screen.getByRole('button', { name: '恢复配置文件的值' }))
    expect(fixture.store.getSnapshot().approvalDeadlines?.questionTimeoutMode).toBe('cancel')
    expect(screen.queryByRole('button', { name: '恢复配置文件的值' })).toBeNull()

    cleanup()
    await mountPanel({ approvalDeadlines: { mode: 'wait', permissionTimeoutMs: 300_000, elicitationTimeoutMs: 300_000 } })
    await category('审批时限')
    expect(screen.getByRole('slider', { name: '表单提问时限' })).toBeDefined()
    expect(screen.queryByText('提问到期处理')).toBeNull()
  })

  it('mirrors question asks in Settings with question title and expiry notice', async () => {
    const fixture = await mountPanel()
    await category('智能体')
    await act(async () => {
      await fixture.applyEvent(permission({
        requestId: 'q-mirror-1',
        toolCall: { toolCallId: 'interaction_1', title: 'Pick strategy' },
        toolName: 'Pick strategy',
        reason: 'Which rollout plan should we take?',
        askKind: 'question',
        questionTimeoutMode: 'first',
        autoOptionName: 'Allow once',
        deadlineAt: Date.now() + 60_000,
      }))
    })
    expect(screen.getByText('Which rollout plan should we take?')).toBeDefined()
    expect(screen.queryByText('Pick strategy')).toBeNull()
    expect(screen.getByText('到期将自动选择「Allow once」')).toBeDefined()
  })

  it('mirrors a STRUCTURED question as a form, not as approval options', async () => {
    // A CodeBuddy question's approval options are Allow / Always Allow / Reject,
    // and none of them is an answer. The settings card is the ONLY answer surface
    // for an ask whose conversation is not open, so it must render the form.
    const fixture = await mountPanel()
    await category('智能体')
    await act(async () => {
      await fixture.applyEvent(permission({
        requestId: 'q-structured-1',
        toolCall: { toolCallId: 'call_00_abc' },
        toolName: 'AskUserQuestion',
        reason: 'Which bug should I fix first?',
        askKind: 'question',
        questions: [{
          question: 'Which bug should I fix first?',
          header: 'Priority',
          options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
        }],
      }))
    })
    // The real choices are on screen; the approval vocabulary is not.
    expect(screen.getByRole('button', { name: /Crash on save/ })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Always Allow' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    // A lone single-select question answers on click, like the dock card.
    await click(screen.getByRole('button', { name: /Slow list/ }))
    expect(payloads(fixture, 'permission/respond')).toEqual([
      { requestId: 'q-structured-1', answers: { q_0: 'Slow list' } },
    ])
    expect(screen.queryByText('待处理权限与提问')).toBeNull()
  })

  it('mirrors a multi-question STRUCTURED form and submits all answers at once', async () => {
    const fixture = await mountPanel()
    await category('智能体')
    await act(async () => {
      await fixture.applyEvent(permission({
        requestId: 'q-structured-2',
        toolCall: { toolCallId: 'call_00_xyz' },
        toolName: 'AskUserQuestion',
        reason: 'First?',
        askKind: 'question',
        questions: [
          { question: 'First?', options: [{ label: 'A' }, { label: 'B' }] },
          { question: 'Second?', options: [{ label: 'C' }, { label: 'D' }] },
        ],
      }))
    })
    expect(screen.getByText('2 个问题')).toBeDefined()
    expect(screen.getByText('第 1 / 2 题')).toBeDefined()
    const submit = screen.getByRole('button', { name: '提交' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await click(screen.getByRole('button', { name: 'B' }))
    // One click answers nothing: a partial form is not a smaller answer.
    expect(payloads(fixture, 'permission/respond')).toEqual([])
    expect(submit.disabled).toBe(true)
    await click(screen.getByRole('button', { name: 'C' }))
    expect(submit.disabled).toBe(false)
    await click(submit)
    expect(payloads(fixture, 'permission/respond')).toEqual([
      { requestId: 'q-structured-2', answers: { q_0: 'B', q_1: 'C' } },
    ])
  })
})
