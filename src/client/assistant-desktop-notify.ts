/**
 * Browser-side desktop notifications for completed NTR assistant replies.
 *
 * Uses the Web Notification API so the browser (or DSH desktop shell) routes
 * the alert to the operating system's native notification center. Clicking a
 * notification focuses the window and asks the assistant surface to open its
 * panel through `ASSISTANT_OPEN_PANEL_EVENT`.
 */
import {
  assistantDisplayName,
  type AssistantChatMessage,
  type AssistantSettings,
} from '../protocol/assistant.ts'
import {
  assistantNotificationPreview,
  type AssistantNotificationPermission,
  type AssistantNotificationVisibility,
} from '../protocol/assistant-notify.ts'

export type { AssistantNotificationPermission, AssistantNotificationVisibility }

/** Window event dispatched when a notification click should open the assistant panel. */
export const ASSISTANT_OPEN_PANEL_EVENT = 'dsh-ntr:open-assistant-panel'

const NOTIFICATION_TAG = 'dsh-ntr-assistant-reply'
const MAX_REMEMBERED_IDS = 256

interface AssistantNotificationOptions extends NotificationOptions {
  /** Re-alert when a newer reply replaces an on-screen notification (Chromium/Firefox). */
  renotify?: boolean
}

interface NotificationCtorLike {
  new (title: string, options?: AssistantNotificationOptions): Notification
  permission: NotificationPermission
  requestPermission?: (
    callback?: (permission: NotificationPermission) => void,
  ) => Promise<NotificationPermission> | void
}

function notificationCtor(): NotificationCtorLike | undefined {
  try {
    const ctor = (globalThis as { Notification?: unknown }).Notification
    return typeof ctor === 'function' ? (ctor as NotificationCtorLike) : undefined
  } catch {
    return undefined
  }
}

function normalizePermission(value: unknown): AssistantNotificationPermission {
  return value === 'granted' || value === 'denied' || value === 'default' ? value : 'unsupported'
}

/** Read the current browser notification permission without prompting. */
export function readAssistantNotificationPermission(): AssistantNotificationPermission {
  const ctor = notificationCtor()
  if (ctor === undefined) return 'unsupported'
  try {
    return normalizePermission(ctor.permission)
  } catch {
    return 'unsupported'
  }
}

/** Ask the browser for notification permission (call from a user gesture). */
export function requestAssistantNotificationPermission(): Promise<AssistantNotificationPermission> {
  const ctor = notificationCtor()
  if (ctor === undefined) return Promise.resolve('unsupported')
  const current = readAssistantNotificationPermission()
  if (current !== 'default') return Promise.resolve(current)
  const request = ctor.requestPermission
  if (typeof request !== 'function') return Promise.resolve(current)
  return new Promise(resolve => {
    let settled = false
    const done = (value: unknown): void => {
      if (settled) return
      settled = true
      const next = normalizePermission(value)
      resolve(next === 'unsupported' ? readAssistantNotificationPermission() : next)
    }
    try {
      const maybe = request.call(ctor, (value: NotificationPermission) => done(value))
      if (maybe !== undefined && typeof (maybe as Promise<unknown>).then === 'function') {
        (maybe as Promise<unknown>).then(done, () => done(readAssistantNotificationPermission()))
      }
    } catch {
      done(readAssistantNotificationPermission())
    }
  })
}

let autoPermissionRequested = false

/** Request permission once per page when a prompt is sent with notifications enabled and a reply already completed. */
export function maybeRequestAssistantNotificationPermission(
  settings: AssistantSettings | undefined,
): void {
  if (autoPermissionRequested || settings === undefined) return
  if (settings.notifications?.enabled === false) return
  const permission = readAssistantNotificationPermission()
  if (permission !== 'default') {
    if (permission !== 'unsupported') autoPermissionRequested = true
    return
  }
  autoPermissionRequested = true
  void requestAssistantNotificationPermission()
}

/** Snapshot page visibility, window focus, permission, and API support. */
export function readAssistantNotificationEnvironment(): AssistantNotificationVisibility {
  const permission = readAssistantNotificationPermission()
  let hidden = false
  let focused = true
  try {
    if (typeof document !== 'undefined') {
      hidden = document.hidden === true || document.visibilityState === 'hidden'
      focused = typeof document.hasFocus === 'function' ? document.hasFocus() : !hidden
    }
  } catch {
    // Visible + focused defaults keep the default `blur` mode quiet.
  }
  return { hidden, focused, permission }
}

/**
 * Detects assistant replies that finished while this page was connected.
 * A reply counts only after the same page observed it as `streaming`, so
 * loading persisted history or reconnecting never re-announces old answers.
 */
export class AssistantCompletionTracker {
  private readonly streaming = new Set<string>()
  private readonly notified = new Set<string>()
  private readonly maxRemembered: number

  constructor(maxRemembered: number = MAX_REMEMBERED_IDS) {
    this.maxRemembered = Math.max(16, Math.floor(maxRemembered))
  }

  /** Record the latest message list and return assistant replies that just completed. */
  observe(messages: readonly AssistantChatMessage[] | undefined): AssistantChatMessage[] {
    const completed: AssistantChatMessage[] = []
    if (!Array.isArray(messages)) return completed
    for (const message of messages) {
      if (message === null || typeof message !== 'object') continue
      if (message.role !== 'assistant' || message.kind === 'notice') continue
      if (typeof message.id !== 'string' || message.id === '') continue
      if (message.status === 'streaming') {
        this.remember(this.streaming, message.id)
      } else if (message.status === 'done') {
        if (!this.streaming.delete(message.id) || this.notified.has(message.id)) continue
        this.remember(this.notified, message.id)
        completed.push(message)
      } else {
        this.streaming.delete(message.id)
      }
    }
    return completed
  }

  private remember(set: Set<string>, id: string): void {
    if (set.has(id)) return
    set.add(id)
    while (set.size > this.maxRemembered) {
      const oldest = set.values().next().value
      if (oldest === undefined) break
      set.delete(oldest)
    }
  }
}

export interface AssistantCompletionNotificationOptions {
  message: AssistantChatMessage
  settings: AssistantSettings | undefined
  label?: (zh: string, en: string) => string
}

/** Raise one system notification for a completed assistant reply; returns whether one was created. */
export function showAssistantCompletionNotification(
  options: AssistantCompletionNotificationOptions,
): boolean {
  if (readAssistantNotificationPermission() !== 'granted') return false
  const ctor = notificationCtor()
  if (ctor === undefined) return false
  const body = assistantNotificationPreview(options.message.text ?? '')
  if (body === '') return false
  const label = options.label ?? ((zh: string, _en: string): string => zh)
  let notification: Notification
  try {
    notification = new ctor(assistantDisplayName(options.settings, label), {
      body,
      tag: NOTIFICATION_TAG,
      renotify: true,
    })
  } catch {
    return false
  }
  notification.onclick = (): void => {
    try { notification.close() } catch { /* already closed */ }
    try {
      if (typeof window !== 'undefined') window.focus()
    } catch { /* focus may be blocked outside a user gesture */ }
    try {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(ASSISTANT_OPEN_PANEL_EVENT))
    } catch { /* no listener available */ }
  }
  return true
}
