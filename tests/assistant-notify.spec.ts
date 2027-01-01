// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assistantNotificationPreview,
  normalizeAssistantNotificationSettings,
  resolveAssistantNotificationSettings,
  shouldShowAssistantNotification,
  validateAssistantNotificationSettingsPatch,
  type AssistantNotificationVisibility,
} from '../src/protocol/assistant-notify.ts'
import {
  DEFAULT_ASSISTANT_SETTINGS,
  applyAssistantSettingsPatch,
  normalizeAssistantSettings,
  validateAssistantSettingsPatch,
  type AssistantChatMessage,
} from '../src/protocol/assistant.ts'
import {
  ASSISTANT_OPEN_PANEL_EVENT,
  AssistantCompletionTracker,
  readAssistantNotificationEnvironment,
  readAssistantNotificationPermission,
  requestAssistantNotificationPermission,
  showAssistantCompletionNotification,
  type AssistantNotificationPermission,
} from '../src/client/assistant-desktop-notify.ts'

class FakeNotification {
  static permission: NotificationPermission = 'granted'
  static requestPermission = vi.fn(async () => 'granted' as NotificationPermission)
  static instances: FakeNotification[] = []

  onclick: (() => void) | null = null
  closed = false
  readonly title: string
  readonly options: NotificationOptions | undefined

  constructor(title: string, options?: NotificationOptions) {
    this.title = title
    this.options = options
    FakeNotification.instances.push(this)
  }

  close(): void {
    this.closed = true
  }
}

function stubNotification(permission: NotificationPermission | undefined): void {
  if (permission === undefined) {
    vi.stubGlobal('Notification', undefined)
    return
  }
  FakeNotification.permission = permission
  FakeNotification.requestPermission = vi.fn(async () => {
    FakeNotification.permission = 'granted'
    return 'granted' as NotificationPermission
  })
  vi.stubGlobal('Notification', FakeNotification)
}

function setVisibility(hidden: boolean, focused: boolean): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
}

function visibility(overrides: Partial<AssistantNotificationVisibility>): AssistantNotificationVisibility {
  return { hidden: false, focused: true, permission: 'granted', ...overrides }
}

const assistantMessage = (overrides: Partial<AssistantChatMessage>): AssistantChatMessage => ({
  id: 'a-1',
  role: 'assistant',
  text: 'answer',
  createdAt: 1,
  status: 'done',
  ...overrides,
})

beforeEach(() => {
  FakeNotification.instances = []
})

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('assistant notification settings contract', () => {
  it('resolves defaults (enabled, blur) and normalizes persisted values', () => {
    expect(resolveAssistantNotificationSettings(undefined)).toEqual({ enabled: true, mode: 'blur' })
    expect(resolveAssistantNotificationSettings({ enabled: false, mode: 'hidden' })).toEqual({ enabled: false, mode: 'hidden' })
    expect(normalizeAssistantNotificationSettings({ enabled: 'yes', mode: 'nope' })).toBeUndefined()
    expect(normalizeAssistantNotificationSettings({ mode: 'always' })).toEqual({ mode: 'always' })
    expect(normalizeAssistantSettings({ notifications: { enabled: false, mode: 'hidden' } }).notifications).toEqual({
      enabled: false,
      mode: 'hidden',
    })
  })

  it('validates and merges nested notifications patches through the settings patch pipeline', () => {
    expect(validateAssistantNotificationSettingsPatch({ mode: 'bad' })).toEqual({
      ok: false,
      message: 'notifications.mode must be "always", "blur", "hidden", or null',
    })
    expect(validateAssistantNotificationSettingsPatch({ enabled: 'yes' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ notifications: { enabled: 'yes' } }).ok).toBe(false)

    const parsed = validateAssistantSettingsPatch({ notifications: { enabled: false, mode: 'always' } })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const disabled = applyAssistantSettingsPatch(DEFAULT_ASSISTANT_SETTINGS, parsed.patch)
    expect(disabled.notifications).toEqual({ enabled: false, mode: 'always' })

    const modeOnly = applyAssistantSettingsPatch(disabled, { notifications: { mode: 'hidden' } })
    expect(modeOnly.notifications).toEqual({ enabled: false, mode: 'hidden' })

    const resetEnabled = applyAssistantSettingsPatch(modeOnly, { notifications: { enabled: null } })
    expect(resetEnabled.notifications).toEqual({ mode: 'hidden' })

    const cleared = applyAssistantSettingsPatch(resetEnabled, { notifications: null })
    expect(cleared.notifications).toBeUndefined()
  })

  it('decides timing from enabled, permission, visibility, and focus', () => {
    const always = { notifications: { mode: 'always' } as const }
    const blur = { notifications: { mode: 'blur' } as const }
    const hidden = { notifications: { mode: 'hidden' } as const }

    expect(shouldShowAssistantNotification(undefined, visibility({}))).toBe(false)
    expect(shouldShowAssistantNotification(always, visibility({ permission: 'default' }))).toBe(false)
    expect(shouldShowAssistantNotification(always, visibility({ permission: 'denied' }))).toBe(false)
    expect(shouldShowAssistantNotification(always, visibility({ permission: 'unsupported' }))).toBe(false)
    expect(shouldShowAssistantNotification({ notifications: { enabled: false, mode: 'always' } }, visibility({}))).toBe(false)

    expect(shouldShowAssistantNotification(always, visibility({}))).toBe(true)
    expect(shouldShowAssistantNotification(blur, visibility({}))).toBe(false)
    expect(shouldShowAssistantNotification(blur, visibility({ focused: false }))).toBe(true)
    expect(shouldShowAssistantNotification(blur, visibility({ hidden: true, focused: false }))).toBe(true)
    expect(shouldShowAssistantNotification(blur, visibility({ hidden: true }))).toBe(true)
    expect(shouldShowAssistantNotification(hidden, visibility({ focused: false }))).toBe(false)
    expect(shouldShowAssistantNotification(hidden, visibility({ hidden: true, focused: false }))).toBe(true)
  })

  it('folds reply markdown into a bounded single-line preview', () => {
    expect(assistantNotificationPreview('## Title\n- **bold** item\n`code` [link](https://example.com)')).toBe(
      'Title bold item code link',
    )
    expect(assistantNotificationPreview('   ')).toBe('')
    const long = '一二三四五六七八九十'.repeat(5)
    const preview = assistantNotificationPreview(long, 8)
    expect(preview).toBe('一二三四五六七…')
  })
})

describe('assistant completion tracker', () => {
  it('notifies only when an observed streaming reply completes and never repeats', () => {
    const tracker = new AssistantCompletionTracker()
    expect(tracker.observe([assistantMessage({ id: 'old' })])).toEqual([])

    const streaming = assistantMessage({ id: 'a-1', status: 'streaming', text: '' })
    expect(tracker.observe([streaming])).toEqual([])

    const done = assistantMessage({ id: 'a-1', text: 'finished' })
    const completed = tracker.observe([done])
    expect(completed).toHaveLength(1)
    expect(completed[0]?.id).toBe('a-1')
    expect(tracker.observe([done])).toEqual([])
  })

  it('ignores notice, error, cancelled, user, and unseen history messages', () => {
    const tracker = new AssistantCompletionTracker()
    expect(tracker.observe([
      assistantMessage({ id: 'notice', kind: 'notice', status: 'streaming' }),
      assistantMessage({ id: 'err', status: 'streaming' }),
      assistantMessage({ id: 'cancel', status: 'streaming' }),
      assistantMessage({ id: 'user', role: 'user', status: 'streaming' }),
    ])).toEqual([])
    expect(tracker.observe([
      assistantMessage({ id: 'notice', kind: 'notice', status: 'done' }),
      assistantMessage({ id: 'err', status: 'error' }),
      assistantMessage({ id: 'cancel', status: 'cancelled' }),
      assistantMessage({ id: 'user', role: 'user', status: 'done' }),
      assistantMessage({ id: 'history', status: 'done' }),
    ])).toEqual([])
  })
})

describe('browser notification helpers', () => {
  it('reads permission, requests once, and reports unsupported environments', async () => {
    stubNotification(undefined)
    expect(readAssistantNotificationPermission()).toBe('unsupported')
    expect(await requestAssistantNotificationPermission()).toBe('unsupported')

    stubNotification('default')
    expect(readAssistantNotificationPermission()).toBe('default')
    expect(await requestAssistantNotificationPermission()).toBe('granted')
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    FakeNotification.permission = 'granted'
    await requestAssistantNotificationPermission()
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)

    stubNotification('denied')
    expect(readAssistantNotificationPermission()).toBe('denied')
  })

  it('reads page visibility and focus into the environment snapshot', () => {
    stubNotification('granted')
    setVisibility(false, true)
    expect(readAssistantNotificationEnvironment()).toEqual({
      hidden: false,
      focused: true,
      permission: 'granted',
    })
    setVisibility(true, false)
    expect(readAssistantNotificationEnvironment()).toEqual({
      hidden: true,
      focused: false,
      permission: 'granted',
    })
  })

  it('creates a tagged notification with a display-name title and opens the assistant on click', () => {
    stubNotification('granted')
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {})
    const openListener = vi.fn()
    window.addEventListener(ASSISTANT_OPEN_PANEL_EVENT, openListener)
    try {
      const shown = showAssistantCompletionNotification({
        message: assistantMessage({ text: '最终的 **回答**' }),
        settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false, customName: '小助手' },
      })
      expect(shown).toBe(true)
      expect(FakeNotification.instances).toHaveLength(1)
      const notification = FakeNotification.instances[0]!
      expect(notification.title).toBe('小助手')
      expect(notification.options).toMatchObject({ body: '最终的 回答', tag: 'dsh-ntr-assistant-reply', renotify: true })

      notification.onclick?.()
      expect(notification.closed).toBe(true)
      expect(focusSpy).toHaveBeenCalled()
      expect(openListener).toHaveBeenCalledTimes(1)

      expect(showAssistantCompletionNotification({ message: assistantMessage({ text: '   ' }), settings: undefined })).toBe(false)
      stubNotification('denied')
      expect(showAssistantCompletionNotification({ message: assistantMessage({}), settings: undefined })).toBe(false)
      expect(FakeNotification.instances).toHaveLength(1)
    } finally {
      window.removeEventListener(ASSISTANT_OPEN_PANEL_EVENT, openListener)
    }
  })

  it('requests permission once per page when sending a prompt with notifications enabled', async () => {
    stubNotification('default')
    vi.resetModules()
    const fresh = await import('../src/client/assistant-desktop-notify.ts')
    const permission = fresh.readAssistantNotificationPermission() as AssistantNotificationPermission
    expect(permission).toBe('default')
    fresh.maybeRequestAssistantNotificationPermission({ sidebarPanelEnabled: true, floatingOrbEnabled: false })
    fresh.maybeRequestAssistantNotificationPermission(undefined)
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    await Promise.resolve()
  })

  it('does not auto-request permission when notifications are disabled', async () => {
    stubNotification('default')
    vi.resetModules()
    const fresh = await import('../src/client/assistant-desktop-notify.ts')
    fresh.maybeRequestAssistantNotificationPermission({
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      notifications: { enabled: false },
    })
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })
})
