import { describe, expect, it } from 'vitest'
import {
  doubaoBrowserCandidates,
  doubaoCookieHeader,
  doubaoCookiesFromHeader,
  hasDoubaoLoginCookie,
  isDoubaoDomain,
  normalizeDoubaoQuota,
} from '../../src/impl.ts'

describe('Doubao cookie helpers', () => {
  it('parses a cookie header (with or without the Cookie: prefix)', () => {
    expect(doubaoCookiesFromHeader('sessionid=abc; sessionid_ss=def')).toEqual([
      { name: 'sessionid', value: 'abc', domain: '.doubao.com', path: '/', expires: 0, secure: true },
      { name: 'sessionid_ss', value: 'def', domain: '.doubao.com', path: '/', expires: 0, secure: true },
    ])
    expect(doubaoCookiesFromHeader("Cookie: a=1; b=2").map(cookie => cookie.name)).toEqual(['a', 'b'])
    expect(doubaoCookiesFromHeader(' ; bad ; =x; ok=1')).toEqual([
      { name: 'ok', value: '1', domain: '.doubao.com', path: '/', expires: 0, secure: true },
    ])
  })

  it('builds a header and detects the login cookie', () => {
    const cookies = doubaoCookiesFromHeader('a=1; sessionid=s; b=2')
    expect(doubaoCookieHeader(cookies)).toBe('a=1; sessionid=s; b=2')
    expect(doubaoCookieHeader([{ name: '', value: 'x' }, { name: 'ok', value: 1 }])).toBe('')
    expect(hasDoubaoLoginCookie(cookies)).toBe(true)
    expect(hasDoubaoLoginCookie(doubaoCookiesFromHeader('sessionid_ss=s'))).toBe(true)
    expect(hasDoubaoLoginCookie(doubaoCookiesFromHeader('sessionid='))).toBe(false)
    expect(hasDoubaoLoginCookie(doubaoCookiesFromHeader('a=1'))).toBe(false)
  })

  it('matches only doubao.com and its subdomains', () => {
    expect(isDoubaoDomain('.doubao.com')).toBe(true)
    expect(isDoubaoDomain('www.doubao.com')).toBe(true)
    expect(isDoubaoDomain('doubao.com')).toBe(true)
    expect(isDoubaoDomain('evil-doubao.com')).toBe(false)
    expect(isDoubaoDomain('doubao.com.evil.test')).toBe(false)
  })
})

describe('normalizeDoubaoQuota', () => {
  const summary = {
    window_limit_section: {
      window_limit_groups: [
        {
          feature_group_name: '豆包',
          window_limits: [
            { window_type: 'daily', used_amount: 20, total_amount: 100, used_percent: 20, end_time: 1767225600 },
          ],
        },
      ],
    },
    incentive_quota_section: {
      window_limit_groups: [
        {
          window_limits: [
            { window_type: 'daily', used_percent: 100, end_time: 1767225600 },
            { window_type: 'weekly', used_percent: 25 },
          ],
        },
      ],
    },
  }
  const overview = {
    current_subscription: { display: { short_name: '豆包工作' }, end_time: 1767225600 },
    is_membership_gift: true,
  }

  it('maps sections, remaining shares and reset times into usage groups', () => {
    const groups = normalizeDoubaoQuota(overview, summary)
    expect(groups).toEqual([
      {
        name: '订阅额度',
        description: '豆包工作（赠送） · 有效期至 2026-01-01',
        buckets: [{
          id: 'doubao-plan-0-0',
          name: '豆包',
          window: 'daily',
          remainingFraction: 0.8,
          remainingAmount: 80,
          usedAmount: 20,
          limitAmount: 100,
          resetTime: '2026-01-01T00:00:00.000Z',
        }],
      },
      {
        name: '活动赠送',
        buckets: [
          {
            id: 'doubao-gift-0-0',
            name: '活动赠送 · 窗口daily',
            window: 'daily',
            remainingFraction: 0,
            resetTime: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'doubao-gift-0-1',
            name: '活动赠送 · 窗口weekly',
            window: 'weekly',
            remainingFraction: 0.75,
          },
        ],
      },
    ])
  })

  it('appends marketing cards to the gift group and keeps unavailable cards disabled', () => {
    const cards = {
      data: {
        cards: [
          {
            source_display_text: '新用户体验',
            card_key: 'TRIAL',
            track_params: { card_balance: 3 },
            expire_time: '2026-02-01T00:00:00Z',
          },
          {
            source_display_text: '活动赠送',
            card_key: 'quota_reset_card',
            track_params: { card_balance: 2 },
          },
          {
            source_display_text: '桌面专属',
            card_key: 'DESKTOP',
            track_params: { card_balance: 1 },
            usable_on_current_device: false,
          },
          // A zero-balance reset card carries no quota number to show.
          { source_display_text: '活动赠送', card_key: 'quota_reset_card', track_params: { card_balance: 0 } },
        ],
      },
    }
    const groups = normalizeDoubaoQuota(overview, summary, cards)
    const gift = groups.find(group => group.name === '活动赠送')
    expect(gift?.buckets.slice(2)).toEqual([
      {
        id: 'doubao-card-0',
        name: '新用户体验 · TRIAL',
        window: 'card',
        remainingAmount: 3,
        resetTime: '2026-02-01T00:00:00.000Z',
      },
      {
        id: 'doubao-card-1',
        name: '活动赠送 · 额度重置卡',
        window: 'card',
        remainingAmount: 2,
      },
      {
        id: 'doubao-card-2',
        name: '桌面专属 · DESKTOP',
        window: 'card',
        remainingAmount: 1,
        disabled: true,
      },
    ])
  })

  it('creates a gift group for cards when no incentive section exists, and returns [] for an empty account', () => {
    const groups = normalizeDoubaoQuota({}, {}, { cards: [{ card_key: 'K', track_params: { card_balance: 2 } }] })
    expect(groups).toEqual([{
      name: '活动赠送',
      buckets: [{ id: 'doubao-card-0', name: '活动赠送 · K', window: 'card', remainingAmount: 2 }],
    }])
    expect(normalizeDoubaoQuota({}, {}, { cards: [{ card_key: 'K', track_params: { card_balance: 0 } }] })).toEqual([])
    expect(normalizeDoubaoQuota({}, {})).toEqual([])
    expect(normalizeDoubaoQuota(undefined, undefined)).toEqual([])
  })

  it('falls back to used_percent when the server omits counts', () => {
    const groups = normalizeDoubaoQuota({}, {
      window_limit_section: {
        window_limit_groups: [{ feature_group_name: '模型', window_limits: [{ used_percent: 150, total_amount: 0 }] }],
      },
    })
    expect(groups[0]?.buckets[0]).toMatchObject({ name: '模型', remainingFraction: 0 })
    expect(groups[0]?.buckets[0]?.usedAmount).toBeUndefined()
    expect(groups[0]?.buckets[0]?.remainingAmount).toBeUndefined()
  })
})

describe('doubaoBrowserCandidates', () => {
  it('lists Chrome before Edge under every Windows program root', () => {
    const candidates = doubaoBrowserCandidates('win32', {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    })
    expect(candidates[0]).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    expect(candidates).toContain('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
    expect(candidates).toContain('C:\\Users\\me\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe')
  })

  it('covers macOS bundles and returns nothing for other platforms', () => {
    const candidates = doubaoBrowserCandidates('darwin', { HOME: '/Users/me' })
    expect(candidates[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    expect(candidates).toContain('/Users/me/Applications/Chromium.app/Contents/MacOS/Chromium')
    expect(doubaoBrowserCandidates('linux', {})).toEqual([])
  })
})
