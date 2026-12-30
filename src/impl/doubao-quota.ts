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

import type { AgentUsageBucket, AgentUsageDetail, AgentUsageGroup } from '../protocol.ts'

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
      ...(end === undefined ? {} : { expiresAt: end }),
      ...(unavailable ? { disabled: true } : {}),
    })
  }
  return buckets
}

function countsBucket(raw: Record<string, unknown>, id: string, name: string, window: string): AgentUsageBucket | undefined {
  const used = num(raw.used_amount)
  const limit = num(raw.total_amount)
  const usedPercent = num(raw.used_percent)
  let remainingFraction: number | undefined
  if (limit !== undefined && limit > 0 && used !== undefined) {
    remainingFraction = Math.min(1, Math.max(0, (limit - used) / limit))
  } else if (usedPercent !== undefined) {
    remainingFraction = Math.min(1, Math.max(0, (100 - usedPercent) / 100))
  }
  const remainingAmount = limit !== undefined && used !== undefined ? Math.max(0, limit - used) : undefined
  if (remainingFraction === undefined && remainingAmount === undefined && used === undefined) return undefined
  return {
    id,
    name,
    window,
    ...(remainingFraction === undefined ? {} : { remainingFraction }),
    ...(remainingAmount === undefined ? {} : { remainingAmount }),
    ...(used === undefined ? {} : { usedAmount: used }),
    ...(limit === undefined || used === undefined ? {} : { limitAmount: limit }),
  }
}

/** `quota_blance_usage` (per-category totals) is the fallback when no window group exists. */
function balanceFallbackBuckets(summary: Record<string, unknown>): AgentUsageBucket[] {
  const raw = summary.quota_blance_usage
  if (!Array.isArray(raw)) return []
  const buckets: AgentUsageBucket[] = []
  for (const [index, entry] of raw.entries()) {
    const row = record(entry)
    if (row === undefined) continue
    const title = text(row.title) ?? '额度'
    const bucket = countsBucket(row, `doubao-balance-${String(index)}`, title, 'balance')
    if (bucket !== undefined) buckets.push(bucket)
  }
  return buckets
}

const EXTRA_PACKAGE_KEYS = ['package_entitlement_groups', 'quota_package_entitlement_groups', 'enterprise_package_entitlement_groups'] as const

function hasExtraPackages(...roots: Record<string, unknown>[]): boolean {
  return roots.some(root => EXTRA_PACKAGE_KEYS.some(key => {
    const value = root[key]
    return Array.isArray(value) && value.length > 0
  }))
}

function safeDetailUrl(value: unknown): string | undefined {
  const raw = text(value)
  if (raw === undefined) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || !isDoubaoDomain(url.hostname)) return undefined
    return url.href
  } catch {
    return undefined
  }
}

export interface DoubaoQuotaSnapshot {
  groups: AgentUsageGroup[]
  /** Advisory note when the account carries entitlement packages we cannot parse yet. */
  note?: string
  /** The Doubao website quota-detail page, when the server returned a safe https URL. */
  detailUrl?: string
  /** Individual credit grants (soonest-expiring first), when the overview lists them. */
  details?: AgentUsageDetail[]
}

const DETAIL_CAP = 100

/** One row per credit grant (`incentive_quota_entitlements`, then `entitlements`). */
function detailEntriesOf(overview: Record<string, unknown>): AgentUsageDetail[] {
  const entries: AgentUsageDetail[] = []
  let seq = 0
  for (const key of ['incentive_quota_entitlements', 'entitlements'] as const) {
    const list = overview[key]
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const entry = record(raw)
      if (entry === undefined) continue
      const display = record(entry.display)
      const name = text(display?.title) ?? text(entry.title) ?? '额度'
      const used = num(entry.used_amount)
      const limit = num(entry.total_amount)
      const usedPercent = num(entry.total_used_percent)
      let remainingFraction: number | undefined
      if (limit !== undefined && limit > 0 && used !== undefined) {
        remainingFraction = Math.min(1, Math.max(0, (limit - used) / limit))
      } else if (usedPercent !== undefined) {
        remainingFraction = Math.min(1, Math.max(0, (100 - usedPercent) / 100))
      }
      if (remainingFraction === undefined && used === undefined && limit === undefined) continue
      const remainingAmount = limit !== undefined && used !== undefined ? Math.max(0, limit - used) : undefined
      // Exhausted grants carry no remaining quota and would otherwise lead the soonest-expiring list.
      if (remainingAmount !== undefined ? remainingAmount <= 0 : remainingFraction !== undefined && remainingFraction <= 0) continue
      const expiresAt = isoFromEpoch(entry.end_time) ?? isoFromEpoch(entry.subscription_end_time)
      entries.push({
        id: `doubao-detail-${String(seq++)}`,
        name,
        ...(remainingFraction === undefined ? {} : { remainingFraction }),
        ...(remainingAmount === undefined ? {} : { remainingAmount }),
        ...(used === undefined ? {} : { usedAmount: used }),
        ...(limit === undefined || used === undefined ? {} : { limitAmount: limit }),
        ...(expiresAt === undefined ? {} : { expiresAt }),
      })
    }
  }
  entries.sort((a, b) => {
    const at = a.expiresAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(a.expiresAt)
    const bt = b.expiresAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(b.expiresAt)
    return at - bt
  })
  return entries.slice(0, DETAIL_CAP)
}

/**
 * Translate the three Doubao web responses (subscription quota summary,
 * subscription overview, marketing cards) into the plugin's usage groups.
 * Identity fields (account name, ids) are never read or returned.
 */
export function normalizeDoubaoQuota(overview: unknown, summary: unknown, cards?: unknown): DoubaoQuotaSnapshot {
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
        const windowType = text(window.window_type)
        const bucket = countsBucket(
          window,
          `doubao-${section.id}-${String(groupIndex)}-${String(windowIndex)}`,
          `${featureName}${limits.length > 1 ? ` · 窗口${windowType ?? String(windowIndex + 1)}` : ''}`,
          windowType ?? section.id,
        )
        if (bucket === undefined) continue
        const end = isoFromEpoch(window.end_time)
        if (end !== undefined) {
          if (section.key === 'incentive_quota_section') bucket.expiresAt = end
          else bucket.resetTime = end
        }
        buckets.push(bucket)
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
  if (groups.length === 0) {
    const fallback = balanceFallbackBuckets(summaryRecord)
    if (fallback.length > 0) groups.push({ name: '额度', buckets: fallback })
  }
  const note = hasExtraPackages(summaryRecord, overviewRecord)
    ? '账号含额外额度包，其字段尚未验证；这里只显示已识别的额度窗口。'
    : undefined
  const detailUrl = safeDetailUrl(summaryRecord.quota_detail_url) ?? safeDetailUrl(overviewRecord.quota_detail_url)
  const details = detailEntriesOf(overviewRecord)
  return {
    groups,
    ...(note === undefined ? {} : { note }),
    ...(detailUrl === undefined ? {} : { detailUrl }),
    ...(details.length === 0 ? {} : { details }),
  }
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
