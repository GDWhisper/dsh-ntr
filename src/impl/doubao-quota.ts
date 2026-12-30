/**
 * Pure helpers for Doubao web-session account quota.
 *
 * Doubao CLI exposes no quota API (neither over ACP nor as a CLI subcommand):
 * its login is a device session. The plan quota is read from the Doubao
 * website with the user's web `sessionid` cookie, exactly like the measured
 * route in `magpie-plugin-doubao-cli-acp` / `magpie-doubao-work-auth` (MIT).
 *
 * Pure helpers only: no Node APIs, no I/O, no credentials.
 */

import type { AgentUsageBucket, AgentUsageGroup } from '../protocol.ts'

export const DOUBAO_QUOTA_BASE = 'https://www.doubao.com'
export const DOUBAO_WEB_LOGIN_URL = 'https://www.doubao.com/chat/'
export const DOUBAO_QUOTA_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36'

/** Query parameters the Doubao website sends with every `/alice/` request. */
export const DOUBAO_WEB_DESKTOP_PARAMS: Readonly<Record<string, string>> = {
  aid: '497858',
  real_aid: '497858',
  device_platform: 'web',
  doubao_device_platform: 'web',
  version_code: '20800',
  language: 'zh',
  samantha_web: '1',
  'use-olympus-account': '1',
  pkg_type: 'release_version',
  web_platform: 'browser',
}

/** One web cookie, in the shape both the CDP cookie list and the header parser produce. */
export interface DoubaoWebCookie {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  secure: boolean
}

/** `"a=1; b=2"` / `"Cookie: a=1"` → cookie list for the Doubao domain. */
export function doubaoCookiesFromHeader(text: string, domain = '.doubao.com'): DoubaoWebCookie[] {
  const body = String(text ?? '').replace(/^\s*cookie\s*:\s*/i, '')
  const cookies: DoubaoWebCookie[] = []
  for (const part of body.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (name === '') continue
    cookies.push({ name, value, domain, path: '/', expires: 0, secure: true })
  }
  return cookies
}

/** Cookie list → `name=value; …` header value. */
export function doubaoCookieHeader(cookies: readonly { name?: unknown; value?: unknown }[]): string {
  return cookies
    .filter((cookie): cookie is { name: string; value: string } =>
      typeof cookie?.name === 'string' && cookie.name !== '' && typeof cookie?.value === 'string')
    .map(cookie => `${cookie.name}=${cookie.value}`)
    .join('; ')
}

/** Whether the list carries a Doubao web login cookie (`sessionid` or `sessionid_ss`). */
export function hasDoubaoLoginCookie(cookies: readonly { name?: unknown; value?: unknown }[]): boolean {
  return cookies.some(cookie =>
    (cookie?.name === 'sessionid' || cookie?.name === 'sessionid_ss')
    && typeof cookie?.value === 'string' && cookie.value !== '')
}

/** True for `doubao.com` and any subdomain (the CDP cookie domains come with a leading dot). */
export function isDoubaoDomain(domain: string): boolean {
  const host = domain.replace(/^\./, '').toLowerCase()
  return host === 'doubao.com' || host.endsWith('.doubao.com')
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function num(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(typeof value === 'string' ? value.replaceAll(',', '') : value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function isoFromEpoch(value: unknown): string | undefined {
  const n = num(value)
  if (n === undefined || n === 0) return undefined
  const date = new Date(n < 1e12 ? n * 1000 : n)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function isoFromDate(value: unknown): string | undefined {
  if (typeof value === 'number') return isoFromEpoch(value)
  const raw = text(value)
  if (raw === undefined) return undefined
  const at = Date.parse(raw)
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined
}

const SECTIONS = [
  { key: 'window_limit_section', id: 'plan', label: '订阅额度' },
  { key: 'incentive_quota_section', id: 'gift', label: '活动赠送' },
  { key: 'enterprise_window_limit_section', id: 'enterprise', label: '企业额度' },
] as const

function planLabel(overview: Record<string, unknown>, summary: Record<string, unknown>): string | undefined {
  const subscription = record(overview.current_subscription) ?? record(summary.current_subscription)
  if (subscription === undefined) return undefined
  const display = record(subscription.display)
  const base = text(display?.short_name) ?? text(display?.product_name) ?? '豆包工作'
  const gifted = overview.is_membership_gift === true || record(overview.data)?.is_membership_gift === true
  const name = !gifted || base.includes('赠送') ? base : `${base}（赠送）`
  const until = isoFromEpoch(subscription.end_time)
  return until === undefined ? name : `${name} · 有效期至 ${until.slice(0, 10)}`
}

function cardBucketsOf(cards: unknown): AgentUsageBucket[] {
  const root = record(cards)
  const nested = record(root?.data)
  const list = Array.isArray(root?.cards) ? root.cards : Array.isArray(nested?.cards) ? nested.cards : undefined
  if (list === undefined) return []
  const buckets: AgentUsageBucket[] = []
  for (const [index, rawCard] of list.entries()) {
    const card = record(rawCard)
    if (card === undefined) continue
    const track = record(card.track_params) ?? {}
    const remain = num(track.card_balance)
    if (remain === undefined || remain <= 0) continue
    const end = isoFromDate(card.expire_time)
    const label = text(card.source_display_text) ?? '活动赠送'
    const rawKey = text(card.card_key) ?? '额度卡'
    const key = rawKey === 'quota_reset_card' ? '额度重置卡' : rawKey
    const unavailable = card.usable_on_current_device === false
    buckets.push({
      id: `doubao-card-${String(index)}`,
      name: `${label} · ${key}`,
      window: 'card',
      ...(remain === undefined ? {} : { remainingAmount: remain }),
      ...(end === undefined ? {} : { resetTime: end }),
      ...(unavailable ? { disabled: true } : {}),
    })
  }
  return buckets
}

/**
 * Translate the three Doubao web responses (subscription quota summary,
 * subscription overview, marketing cards) into the plugin's usage groups.
 * Identity fields (account name, ids) are never read or returned.
 */
export function normalizeDoubaoQuota(overview: unknown, summary: unknown, cards?: unknown): AgentUsageGroup[] {
  const summaryRecord = record(summary) ?? {}
  const overviewRecord = record(overview) ?? {}
  const plan = planLabel(overviewRecord, summaryRecord)
  const groups: AgentUsageGroup[] = []
  for (const section of SECTIONS) {
    const sectionRecord = record(summaryRecord[section.key])
    const rawGroups = sectionRecord?.window_limit_groups
    if (!Array.isArray(rawGroups)) continue
    const buckets: AgentUsageBucket[] = []
    for (const [groupIndex, rawGroup] of rawGroups.entries()) {
      const group = record(rawGroup)
      if (group === undefined || !Array.isArray(group.window_limits)) continue
      const limits = group.window_limits
      const featureName = text(group.feature_group_name) ?? section.label
      for (const [windowIndex, rawWindow] of limits.entries()) {
        const window = record(rawWindow)
        if (window === undefined) continue
        const used = num(window.used_amount)
        const limit = num(window.total_amount)
        const usedPercent = num(window.used_percent)
        let remainingFraction: number | undefined
        if (limit !== undefined && limit > 0 && used !== undefined) {
          remainingFraction = Math.min(1, Math.max(0, (limit - used) / limit))
        } else if (usedPercent !== undefined) {
          remainingFraction = Math.min(1, Math.max(0, (100 - usedPercent) / 100))
        }
        const remainingAmount = limit !== undefined && used !== undefined
          ? Math.max(0, limit - used)
          : undefined
        const windowType = text(window.window_type)
        const reset = isoFromEpoch(window.end_time)
        buckets.push({
          id: `doubao-${section.id}-${String(groupIndex)}-${String(windowIndex)}`,
          name: `${featureName}${limits.length > 1 ? ` · 窗口${windowType ?? String(windowIndex + 1)}` : ''}`,
          window: windowType ?? section.id,
          ...(remainingFraction === undefined ? {} : { remainingFraction }),
          ...(remainingAmount === undefined ? {} : { remainingAmount }),
          ...(used === undefined ? {} : { usedAmount: used }),
          ...(limit === undefined || used === undefined ? {} : { limitAmount: limit }),
          ...(reset === undefined ? {} : { resetTime: reset }),
        })
      }
    }
    if (buckets.length === 0) continue
    groups.push({
      name: section.label,
      ...(section.key === 'window_limit_section' && plan !== undefined ? { description: plan } : {}),
      buckets,
    })
  }
  const cardBuckets = cardBucketsOf(cards)
  if (cardBuckets.length > 0) {
    const gift = groups.find(group => group.name === '活动赠送')
    if (gift !== undefined) gift.buckets.push(...cardBuckets)
    else groups.push({ name: '活动赠送', buckets: cardBuckets })
  }
  return groups
}

/** Chromium-family browsers the web authorization can drive, in preference order. */
export function doubaoBrowserCandidates(platform: string, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
      .filter((root): root is string => typeof root === 'string' && root !== '')
    const relatives = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'Chromium\\Application\\chrome.exe',
    ]
    const out: string[] = []
    for (const root of roots) for (const relative of relatives) out.push(`${root}\\${relative}`)
    return out
  }
  if (platform === 'darwin') {
    const home = env.HOME
    const roots = ['/Applications', ...(home === undefined || home === '' ? [] : [`${home}/Applications`])]
    const relatives = [
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      'Chromium.app/Contents/MacOS/Chromium',
      'Brave Browser.app/Contents/MacOS/Brave Browser',
    ]
    const out: string[] = []
    for (const root of roots) for (const relative of relatives) out.push(`${root}/${relative}`)
    return out
  }
  return []
}

/** PATH command names looked up on POSIX systems when the fixed locations miss. */
export const DOUBAO_BROWSER_COMMANDS = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'microsoft-edge',
  'brave-browser',
] as const
