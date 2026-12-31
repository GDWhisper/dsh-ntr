// @vitest-environment jsdom
/**
 * The login panel's Doubao QR sign-in block (`DoubaoLoginPanel`): one click
 * starts the host flow and shows the PNG the CLI wrote as a real image; the
 * panel polls until the CLI reports success (the host's own exposure frame
 * then flips it to 已登录); 取消 stops a pending flow; a failure shows the
 * CLI's own words with a retry button; an older host half gets the localized
 * restart-or-terminal hint instead of a raw English unknown-endpoint error;
 * a flow for a DIFFERENT agent id is never shown here.
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoginMethods } from '../src/client/login-panel.tsx'
import { DOUBAO_CAPABILITY_COPY, type DoubaoLoginStatus } from '../src/protocol.ts'
import { createPanelFixture, type PanelFixtureOptions } from './panel-fixture.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const DOUBAO = [{
  id: 'doubao', title: 'Doubao CLI', command: 'doubao', args: ['acp', 'serve'],
  cwd: '/work', allowedCwdRoots: ['/work'],
}]

const QR: DoubaoLoginStatus = {
  state: 'pending', agentId: 'doubao', qrDataUrl: 'data:image/png;base64,AAAA',
}

const qrImg = (): HTMLElement | null => screen.queryByRole('img', { name: '豆包登录二维码' })

async function mount(options: PanelFixtureOptions = {}, agentId = 'doubao') {
  const fixture = createPanelFixture({ agents: DOUBAO, authMethods: [], ...options })
  await fixture.ready
  render(createElement(LoginMethods, { acp: fixture.store, agentId, variant: 'strip' }))
  await act(async () => { await fixture.store.loadAuthMethods(agentId) })
  return fixture
}

describe('Doubao QR sign-in in the login panel', () => {
  it('shows the QR image after one click and polls until the CLI reports success', async () => {
    vi.useFakeTimers()
    let started = false
    let polls = 0
    const fixture = await mount({
      doubaoLogin: {
        start: () => { started = true; return QR },
        status: () => {
          if (!started) return { state: 'idle' }
          polls += 1
          return polls >= 2 ? { state: 'done', agentId: 'doubao' } : QR
        },
      },
    })
    expect(qrImg()).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    const img = screen.getByRole('img', { name: '豆包登录二维码' }) as HTMLImageElement
    expect(img.getAttribute('src')).toBe(QR.qrDataUrl)
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
    expect(fixture.calls.some(call => call.endpoint === 'doubao/login-start'
      && (call.payload as { agentId: string }).agentId === 'doubao')).toBe(true)

    // First poll: still waiting for the phone.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(qrImg()).not.toBeNull()

    // Second poll: the CLI reported success; the fixture also sends the
    // exposure frame the real host broadcasts after recording the login.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(qrImg()).toBeNull()
    expect(screen.getByText('已登录。')).toBeTruthy()
  })

  it('取消 stops the pending flow and returns to the start button', async () => {
    let cancels = 0
    const fixture = await mount({
      doubaoLogin: {
        start: () => QR,
        cancel: () => { cancels += 1; return { state: 'idle' } },
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    expect(qrImg()).not.toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '取消' }))
      await Promise.resolve()
    })
    expect(cancels).toBe(1)
    expect(qrImg()).toBeNull()
    expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
    expect(fixture.calls.some(call => call.endpoint === 'doubao/login-cancel')).toBe(true)
  })

  it('shows the CLI error with a retry button on a failed attempt', async () => {
    let attempts = 0
    await mount({
      doubaoLogin: {
        start: ({ agentId }) => {
          attempts += 1
          return attempts === 1
            ? { state: 'failed', agentId, error: '登录二维码已过期，请重新获取。' }
            : QR
        },
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    expect(screen.getByRole('alert').textContent).toContain('登录二维码已过期')
    expect(qrImg()).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新获取二维码' }))
      await Promise.resolve()
    })
    expect(attempts).toBe(2)
    expect(qrImg()).not.toBeNull()
  })

  it('resumes a flow the host already has pending for THIS agent when the panel mounts', async () => {
    vi.useFakeTimers()
    await mount({ doubaoLogin: { status: () => QR } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(qrImg()).not.toBeNull()
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
  })

  it('after a completed login a remount does not resurrect a stale host done', async () => {
    vi.useFakeTimers()
    await mount({ doubaoLogin: { status: () => ({ state: 'done', agentId: 'doubao' }) } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    // The observed state (absent here) owns 已登录, not a remount's status read.
    expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
  })

  it('ignores a pending flow that belongs to a DIFFERENT agent id', async () => {
    vi.useFakeTimers()
    await mount({ doubaoLogin: { status: () => ({ ...QR, agentId: 'doubao-other' }) } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(qrImg()).toBeNull()
    expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
  })

  it("does not show another agent's QR returned by start() and does not poll it", async () => {
    vi.useFakeTimers()
    const fixture = await mount({
      doubaoLogin: {
        start: () => ({ ...QR, agentId: 'doubao-other' }),
        status: () => ({ ...QR, agentId: 'doubao-other' }),
      },
    })
    const statusBefore = fixture.calls.filter(call => call.endpoint === 'doubao/login-status').length
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    expect(qrImg()).toBeNull()
    expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
    // No poll is scheduled for a snapshot that belongs to another agent.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(fixture.calls.filter(call => call.endpoint === 'doubao/login-status').length).toBe(statusBefore)
  })

  it('a pending poll snapshot for ANOTHER agent stops the poll instead of switching to it', async () => {
    vi.useFakeTimers()
    let started = false
    const otherQr = { ...QR, agentId: 'doubao-other', qrDataUrl: 'data:image/png;base64,BBBB' }
    const fixture = await mount({
      doubaoLogin: {
        start: () => { started = true; return QR },
        status: () => (started ? otherQr : { state: 'idle' }),
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    expect((qrImg() as HTMLImageElement).getAttribute('src')).toBe(QR.qrDataUrl)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    // The poll saw the other agent's pending snapshot: it must NOT adopt it
    // (our own QR stays on screen) and must stop polling it.
    expect((qrImg() as HTMLImageElement).getAttribute('src')).toBe(QR.qrDataUrl)
    const callsAfterFirstPoll = fixture.calls.filter(call => call.endpoint === 'doubao/login-status').length
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(fixture.calls.filter(call => call.endpoint === 'doubao/login-status').length).toBe(callsAfterFirstPoll)
  })

  it('an older host half gets the localized hint instead of a raw unknown-endpoint error', async () => {
    const fixture = await mount({ doubaoLogin: null })
    const hint = DOUBAO_CAPABILITY_COPY.loginCli.zh
    expect(await screen.findByText(hint)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '扫码登录' })).toBeNull()
    expect(screen.queryByRole('button', { name: '重新获取二维码' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    // The probe's own refusal surfaced only after a successful read of methods (empty list);
    // the unsupported doubao/login-status call is what flips the block to the hint.
    expect(fixture.calls.some(call => call.endpoint === 'doubao/login-status')).toBe(true)
  })

  it('stops polling once the panel unmounts', async () => {
    vi.useFakeTimers()
    let started = false
    const status = vi.fn(() => (started ? QR : { state: 'idle' as const }))
    const fixture = createPanelFixture({
      agents: DOUBAO, authMethods: [],
      doubaoLogin: { start: () => { started = true; return QR }, status },
    })
    await fixture.ready
    const view = render(createElement(LoginMethods, { acp: fixture.store, agentId: 'doubao', variant: 'strip' }))
    await act(async () => { await fixture.store.loadAuthMethods('doubao') })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    expect(qrImg()).not.toBeNull()
    view.unmount()
    const callsAtUnmount = fixture.calls.filter(call => call.endpoint === 'doubao/login-status').length
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(fixture.calls.filter(call => call.endpoint === 'doubao/login-status').length).toBe(callsAtUnmount)
  })

  it('a later logout (observed state flips to unauthenticated) retires the stale done flow', async () => {
    let started = false
    const fixture = await mount({
      doubaoLogin: {
        start: () => { started = true; return { state: 'done', agentId: 'doubao' } },
        status: () => ({ state: 'done', agentId: 'doubao' }),
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
      await Promise.resolve()
    })
    expect(started).toBe(true)
    expect(screen.getByText('已登录。')).toBeTruthy()
    // Host reports the agent is signed out again (a logout happened):
    await act(async () => {
      await fixture.applyEvent({
        type: 'agent/exposure',
        agentId: 'doubao',
        autoDiscoverModels: true,
        skillsMcpEnabled: true,
        authState: 'unauthenticated',
      })
    })
    expect(screen.queryByText('已登录。')).toBeNull()
    expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
  })

  it('shows 已登录 without a start button when the host already observed a login', async () => {
    await mount({ agentAuthMethodsAuthState: 'authenticated' })
    expect(screen.getByText('已登录。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '扫码登录' })).toBeNull()
  })
})
