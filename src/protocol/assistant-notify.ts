/**
 * Pure protocol contract, defaults, validators, and presentation helpers for
 * NTR assistant desktop notifications (the browser client raises a system
 * notification through the Web Notification API when the assistant's own
 * reply completes).
 *
 * Pure module: no Node APIs, no browser globals, no ACP SDK runtime values.
 */

/** When a completed assistant reply raises a desktop notification. */
export type AssistantNotificationMode = 'always' | 'blur' | 'hidden'

export const ASSISTANT_NOTIFICATION_DEFAULT_MODE: AssistantNotificationMode = 'blur'
export const ASSISTANT_NOTIFICATION_PREVIEW_MAX_CHARS = 120

/** Durable desktop-notification preferences nested under `AssistantSettings.notifications`. */
export interface AssistantNotificationSettings {
  /** Master switch; omitted means enabled (default true). */
  enabled?: boolean
  /** Timing mode; omitted follows `'blur'` (window unfocused or page hidden). */
  mode?: AssistantNotificationMode
}

export type AssistantNotificationSettingsPatch = {
  enabled?: boolean | null
  mode?: AssistantNotificationMode | null
}

export interface ResolvedAssistantNotificationSettings {
  enabled: boolean
  mode: AssistantNotificationMode
}

export const DEFAULT_ASSISTANT_NOTIFICATION_SETTINGS: ResolvedAssistantNotificationSettings = {
  enabled: true,
  mode: ASSISTANT_NOTIFICATION_DEFAULT_MODE,
}

export type AssistantNotificationPermission = 'default' | 'denied' | 'granted' | 'unsupported'

/** Page visibility/focus and browser permission snapshot read by the client. */
export interface AssistantNotificationVisibility {
  hidden: boolean
  focused: boolean
  permission: AssistantNotificationPermission
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNotificationMode(value: unknown): value is AssistantNotificationMode {
  return value === 'always' || value === 'blur' || value === 'hidden'
}

/** Resolve optional persisted notification settings with explicit defaults. */
export function resolveAssistantNotificationSettings(
  raw: AssistantNotificationSettings | undefined,
): ResolvedAssistantNotificationSettings {
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_ASSISTANT_NOTIFICATION_SETTINGS.enabled,
    mode: isNotificationMode(raw?.mode) ? raw.mode : DEFAULT_ASSISTANT_NOTIFICATION_SETTINGS.mode,
  }
}

/** Normalize raw persisted settings into a valid optional nested object. */
export function normalizeAssistantNotificationSettings(raw: unknown): AssistantNotificationSettings | undefined {
  if (!isRecord(raw)) return undefined
  const out: AssistantNotificationSettings = {}
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled
  if (isNotificationMode(raw.mode)) out.mode = raw.mode
  return Object.keys(out).length === 0 ? undefined : out
}

/** Apply a partial patch to `AssistantNotificationSettings`; `null` clears a key back to default. */
export function applyAssistantNotificationSettingsPatch(
  current: AssistantNotificationSettings | undefined,
  patch: AssistantNotificationSettingsPatch,
): AssistantNotificationSettings | undefined {
  const next: AssistantNotificationSettings = { ...(current ?? {}) }
  if (patch.enabled === null) delete next.enabled
  else if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  if (patch.mode === null) delete next.mode
  else if (isNotificationMode(patch.mode)) next.mode = patch.mode
  return Object.keys(next).length === 0 ? undefined : next
}

/** Validate a nested `notifications` patch received over `assistant/settings-set`. */
export function validateAssistantNotificationSettingsPatch(
  raw: unknown,
): { ok: true; patch: AssistantNotificationSettingsPatch | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, patch: null }
  if (!isRecord(raw)) return { ok: false, message: 'notifications must be an object or null' }
  const patch: AssistantNotificationSettingsPatch = {}
  if (raw.enabled !== undefined) {
    if (raw.enabled !== null && typeof raw.enabled !== 'boolean') {
      return { ok: false, message: 'notifications.enabled must be a boolean or null' }
    }
    patch.enabled = raw.enabled
  }
  if (raw.mode !== undefined) {
    if (raw.mode !== null && !isNotificationMode(raw.mode)) {
      return { ok: false, message: 'notifications.mode must be "always", "blur", "hidden", or null' }
    }
    patch.mode = raw.mode
  }
  return { ok: true, patch }
}

/**
 * Whether a completed assistant reply should raise a desktop notification in
 * the current page/permission state.
 */
export function shouldShowAssistantNotification(
  rawSettings: { notifications?: AssistantNotificationSettings } | undefined,
  visibility: AssistantNotificationVisibility,
): boolean {
  const settings = resolveAssistantNotificationSettings(rawSettings?.notifications)
  if (!settings.enabled) return false
  if (visibility.permission !== 'granted') return false
  switch (settings.mode) {
    case 'always':
      return true
    case 'hidden':
      return visibility.hidden
    case 'blur':
    default:
      return visibility.hidden || !visibility.focused
  }
}

/**
 * Fold assistant reply markdown into a single-line notification preview.
 * Returns an empty string when nothing readable remains.
 */
export function assistantNotificationPreview(
  text: string,
  maxChars: number = ASSISTANT_NOTIFICATION_PREVIEW_MAX_CHARS,
): string {
  if (typeof text !== 'string' || text === '') return ''
  const plain = text
    .replace(/```[a-zA-Z0-9_-]*\n?/g, ' ')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/\*\*|__|~~/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain === '') return ''
  const chars = Array.from(plain)
  const limit = Math.max(4, Math.floor(maxChars))
  if (chars.length <= limit) return plain
  return `${chars.slice(0, limit - 1).join('').trimEnd()}…`
}
