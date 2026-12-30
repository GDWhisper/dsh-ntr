/** Official agy / ACP v2 account-quota card opened from the locked composer tag. */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentUsageBucket, AgentUsageDetail, DoubaoCheckinInfo, DoubaoQuotaAuthStatus } from '../protocol.ts'
import { placeMenu } from './acp-menu.tsx'
import { useUi } from './acp-ui.tsx'
import type { AcpStore } from './store.ts'
import type { DoubaoQuotaAuthClient } from './store/doubao-quota.ts'

/** Poll cadence while the host waits for the browser sign-in to finish. */
export const DOUBAO_AUTH_POLL_MS = 1_000
/** Official Doubao activity page; the claim itself is limited to the PC client / this page. */
const DOUBAO_CHECKIN_PAGE_URL = 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry'

let styleMounted = false

function ensureStyle(): void {
  if (styleMounted || typeof document === 'undefined') return
  styleMounted = true
  const style = document.createElement('style')
  style.textContent = `
.ntr-acp-usage-card { position: fixed; z-index: 120; width: min(336px, calc(100vw - 16px)); max-height: min(460px, 60dvh); display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18); color: inherit; font-size: 12px; }
.ntr-acp-usage-head { display: flex; align-items: flex-start; gap: 8px; padding: 10px 10px 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l3, #e5e7eb); }
.ntr-acp-usage-title { flex: 1; min-width: 0; font-weight: 600; font-size: 13px; }
.ntr-acp-usage-agent { display: block; margin-top: 2px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-usage-close { flex: none; border: none; background: none; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; font: inherit; line-height: 1; padding: 2px 4px; border-radius: 4px; }
.ntr-acp-usage-close:hover { background: var(--dsw-alias-interactive-bg-active, #0000000d); color: inherit; }
.ntr-acp-usage-body { min-height: 0; overflow: auto; padding: 8px 12px 4px; }
.ntr-acp-usage-group + .ntr-acp-usage-group { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb); }
.ntr-acp-usage-group-name { font-weight: 600; margin-bottom: 6px; }
.ntr-acp-usage-group-desc { margin: -3px 0 7px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; line-height: 1.45; }
.ntr-acp-usage-bucket + .ntr-acp-usage-bucket { margin-top: 9px; }
.ntr-acp-usage-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.ntr-acp-usage-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-usage-value { flex: none; font-variant-numeric: tabular-nums; font-weight: 600; }
.ntr-acp-usage-value-prefix, .ntr-acp-usage-value-suffix, .ntr-acp-usage-value-frac { font-size: 0.85em; font-weight: 400; color: var(--dsw-alias-label-secondary, #6b7280); }
.ntr-acp-usage-track { height: 4px; margin-top: 5px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-3, #e5e7eb); }
.ntr-acp-usage-fill { height: 100%; border-radius: inherit; background: var(--dsw-alias-state-success-primary, #22c55e); }
.ntr-acp-usage-bucket.is-warn .ntr-acp-usage-fill { background: var(--dsw-alias-state-warn-primary, #eab308); }
.ntr-acp-usage-bucket.is-danger .ntr-acp-usage-fill { background: var(--dsw-alias-state-error-primary, #ef4444); }
.ntr-acp-usage-reset { margin-top: 3px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 10px; }
.ntr-acp-usage-empty, .ntr-acp-usage-error { padding: 14px 4px; color: var(--dsw-alias-label-secondary, #6b7280); line-height: 1.5; }
.ntr-acp-usage-error { color: var(--dsw-alias-state-error-primary, #b91c1c); }
.ntr-acp-usage-note { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb); color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; line-height: 1.5; }
.ntr-acp-usage-details { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb); }
.ntr-acp-usage-details-toggle { display: flex; align-items: center; justify-content: space-between; width: 100%; border: none; background: none; padding: 2px 0; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; font: inherit; font-size: 11px; }
.ntr-acp-usage-details-toggle:hover { color: inherit; }
.ntr-acp-usage-details-caret { margin-left: 6px; }
.ntr-acp-usage-details-caption { margin-bottom: 4px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; }
.ntr-acp-usage-detail-list { margin-top: 6px; display: flex; flex-direction: column; gap: 4px; }
.ntr-acp-usage-detail-row { padding: 4px 0; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb); }
.ntr-acp-usage-detail-row:first-child { border-top: none; padding-top: 0; }
.ntr-acp-usage-detail-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.ntr-acp-usage-detail-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntr-acp-usage-detail-expiry { margin-top: 2px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; }
.ntr-acp-usage-checkin { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb); }
.ntr-acp-usage-checkin-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 2px; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; }
.ntr-acp-usage-foot { display: flex; align-items: center; gap: 8px; padding: 7px 10px 8px 12px; border-top: 1px solid var(--dsw-alias-border-l3, #e5e7eb); }
.ntr-acp-usage-updated { flex: 1; min-width: 0; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 10px; }
.ntr-acp-usage-refresh { flex: none; font: inherit; font-size: 11px; padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: 6px; background: none; color: inherit; cursor: pointer; }
.ntr-acp-usage-refresh:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, #0000000d); }
.ntr-acp-usage-refresh:disabled { opacity: 0.45; cursor: default; }
.ntr-acp-usage-webauth { padding: 10px 0 4px; }
.ntr-acp-usage-webauth-note { line-height: 1.5; }
.ntr-acp-usage-webauth-status { margin-top: 8px; color: var(--dsw-alias-label-secondary, #6b7280); line-height: 1.5; }
.ntr-acp-usage-webauth-actions { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.ntr-acp-usage-link { flex: none; border: none; background: none; padding: 3px 2px; font: inherit; font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; text-decoration: underline; }
.ntr-acp-usage-link:hover { color: inherit; }
.ntr-acp-usage-paste { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.ntr-acp-usage-paste-input { width: 100%; box-sizing: border-box; resize: vertical; min-height: 44px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l2, #d1d5db); border-radius: 6px; background: transparent; color: inherit; font: inherit; font-size: 11px; }
.ntr-acp-usage-paste-input::placeholder { color: var(--dsw-alias-label-secondary, #6b7280); }
`
  document.head.appendChild(style)
}

type Phrase = { zh: string; en: string }

const GROUP_NAME_LABELS: Record<string, Phrase> = {
  'Plan quota': { zh: '套餐额度', en: 'Plan quota' },
  'Add-on quota': { zh: '加量包额度', en: 'Add-on quota' },
  'Organization package': { zh: '组织资源包', en: 'Organization package' },
  'This session': { zh: '当前会话', en: 'This session' },
  'Gemini Models': { zh: 'Gemini 模型', en: 'Gemini Models' },
  Credits: { zh: '积分', en: 'Credits' },
}

const GROUP_DESC_LABELS: Record<string, Phrase> = {
  Exhausted: { zh: '已耗尽', en: 'Exhausted' },
  'Shared quota': { zh: '共享额度', en: 'Shared quota' },
}

const BUCKET_NAME_LABELS: Record<string, Phrase> = {
  'Weekly Limit Remaining': { zh: '每周额度', en: 'Weekly Limit' },
  'Five Hour Limit Remaining': { zh: '5 小时额度', en: 'Five Hour Limit' },
  'AI Credits': { zh: 'AI 积分', en: 'AI Credits' },
  credits: { zh: '积分', en: 'credits' },
  quota: { zh: '额度', en: 'quota' },
}

const MODELS_IN_GROUP_RE = /^Models within this group:\s*(.+)$/
const CREDITS_AMOUNT_RE = /^(\d[\d,.\u00a0\u202f]*(?:\s*\/\s*\d[\d,.\u00a0\u202f]*)?)\s+credits$/

function ownPhrase(table: Record<string, Phrase>, key: string): Phrase | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/** Display-time localization for known Qoder / Antigravity quota group titles. */
export function usageGroupName(raw: string, label: (zh: string, en: string) => string): string {
  const phrase = ownPhrase(GROUP_NAME_LABELS, raw)
  return phrase === undefined ? raw : label(phrase.zh, phrase.en)
}

/** Display-time localization for known Qoder / Antigravity quota group notes. */
export function usageGroupDesc(raw: string, label: (zh: string, en: string) => string): string {
  const phrase = ownPhrase(GROUP_DESC_LABELS, raw)
  if (phrase !== undefined) return label(phrase.zh, phrase.en)
  const models = MODELS_IN_GROUP_RE.exec(raw)
  if (models !== null) return label(`本组模型：${models[1]}`, raw)
  return raw
}

/** Display-time localization for known Qoder / Antigravity quota bucket labels. */
export function usageBucketName(raw: string, label: (zh: string, en: string) => string): string {
  const phrase = ownPhrase(BUCKET_NAME_LABELS, raw)
  if (phrase !== undefined) return label(phrase.zh, phrase.en)
  const credits = CREDITS_AMOUNT_RE.exec(raw)
  if (credits !== null) return label(`${credits[1]} 积分`, raw)
  return raw
}

export function usageBucketTone(bucket: AgentUsageBucket): '' | 'is-warn' | 'is-danger' {
  if (bucket.disabled === true || bucket.remainingFraction === undefined) return ''
  if (bucket.remainingFraction < 0.1) return 'is-danger'
  if (bucket.remainingFraction < 0.3) return 'is-warn'
  return ''
}

export function splitLocaleNumber(value: number, locale?: string): { whole: string; fraction?: string } {
  const parts = new Intl.NumberFormat(locale).formatToParts(value)
  const decimalIndex = parts.findIndex(part => part.type === 'decimal')
  if (decimalIndex === -1) return { whole: parts.map(part => part.value).join('') }
  return {
    whole: parts.slice(0, decimalIndex).map(part => part.value).join(''),
    fraction: parts.slice(decimalIndex).map(part => part.value).join(''),
  }
}

function formattedNumberNode(value: number): ReactNode {
  const { whole, fraction } = splitLocaleNumber(value)
  if (fraction === undefined) return whole
  return (
    <>
      {whole}
      <span className="ntr-acp-usage-value-frac">{fraction}</span>
    </>
  )
}

type UsageValue = Pick<AgentUsageBucket, 'disabled' | 'remainingFraction' | 'remainingAmount' | 'usedAmount' | 'limitAmount'>

export function usageBucketValueNode(bucket: UsageValue, label: (zh: string, en: string) => string): ReactNode {
  if (bucket.disabled === true) return label('已禁用', 'Disabled')
  if (bucket.usedAmount !== undefined && bucket.limitAmount !== undefined) {
    const prefix = label('已用 ', '')
    const separator = label(' / 上限 ', ' / ')
    const suffix = label('', ' used')
    return (
      <>
        {prefix !== '' && <span className="ntr-acp-usage-value-prefix">{prefix}</span>}
        {formattedNumberNode(bucket.usedAmount)}
        <span className="ntr-acp-usage-value-prefix">{separator}</span>
        {formattedNumberNode(bucket.limitAmount)}
        {suffix !== '' && <span className="ntr-acp-usage-value-suffix">{suffix}</span>}
      </>
    )
  }
  if (bucket.remainingFraction !== undefined) {
    const pct = `${String(Math.round(bucket.remainingFraction * 100))}%`
    const prefix = label('剩余 ', '')
    const suffix = label('', ' left')
    return (
      <>
        {prefix !== '' && <span className="ntr-acp-usage-value-prefix">{prefix}</span>}
        {pct}
        {suffix !== '' && <span className="ntr-acp-usage-value-suffix">{suffix}</span>}
      </>
    )
  }
  if (bucket.remainingAmount !== undefined) return formattedNumberNode(bucket.remainingAmount)
  if (bucket.usedAmount !== undefined) {
    const prefix = label('已用 ', '')
    const suffix = label('', ' used')
    return (
      <>
        {prefix !== '' && <span className="ntr-acp-usage-value-prefix">{prefix}</span>}
        {formattedNumberNode(bucket.usedAmount)}
        {suffix !== '' && <span className="ntr-acp-usage-value-suffix">{suffix}</span>}
      </>
    )
  }
  return '—'
}

export function usageBucketValue(bucket: UsageValue, label: (zh: string, en: string) => string): string {
  if (bucket.disabled === true) return label('已禁用', 'Disabled')
  if (bucket.usedAmount !== undefined && bucket.limitAmount !== undefined) {
    return label(
      `已用 ${bucket.usedAmount.toLocaleString()} / 上限 ${bucket.limitAmount.toLocaleString()}`,
      `${bucket.usedAmount.toLocaleString()} / ${bucket.limitAmount.toLocaleString()} used`,
    )
  }
  if (bucket.remainingFraction !== undefined) {
    const pct = `${String(Math.round(bucket.remainingFraction * 100))}%`
    return label(`剩余 ${pct}`, `${pct} left`)
  }
  if (bucket.remainingAmount !== undefined) return bucket.remainingAmount.toLocaleString()
  if (bucket.usedAmount !== undefined) return label(`已用 ${bucket.usedAmount.toLocaleString()}`, `${bucket.usedAmount.toLocaleString()} used`)
  return '—'
}

export function usageResetText(resetTime: string | undefined, label: (zh: string, en: string) => string): string | undefined {
  if (resetTime === undefined) return undefined
  const at = Date.parse(resetTime)
  if (!Number.isFinite(at)) return undefined
  return label(`重置于 ${new Date(at).toLocaleString()}`, `Resets ${new Date(at).toLocaleString()}`)
}

/** Expiry wording (`earliest` for an aggregated window that ends at its soonest entry). */
export function usageExpiryText(expiresAt: string | undefined, label: (zh: string, en: string) => string, earliest = false): string | undefined {
  if (expiresAt === undefined) return undefined
  const at = Date.parse(expiresAt)
  if (!Number.isFinite(at)) return undefined
  const stamp = new Date(at).toLocaleString()
  return earliest
    ? label(`最早到期 ${stamp}`, `Earliest expiry ${stamp}`)
    : label(`到期 ${stamp}`, `Expires ${stamp}`)
}

/** One per-grant row (name, value, expiry), reused by the preview and the expanded list. */
export function usageDetailRow(entry: AgentUsageDetail, label: (zh: string, en: string) => string): ReactNode {
  const expiry = usageExpiryText(entry.expiresAt, label)
  const valueText = usageBucketValue(entry, label)
  return (
    <div className="ntr-acp-usage-detail-row" key={entry.id}>
      <div className="ntr-acp-usage-detail-head">
        <span className="ntr-acp-usage-detail-name">{entry.name}</span>
        <span className="ntr-acp-usage-value" title={valueText}>{usageBucketValueNode(entry, label)}</span>
      </div>
      {expiry !== undefined && <div className="ntr-acp-usage-detail-expiry">{expiry}</div>}
    </div>
  )
}

/** Short check-in state word shown beside the 每日签到 row. */
export function usageCheckinState(checkin: DoubaoCheckinInfo, label: (zh: string, en: string) => string): string {
  if (checkin.rewardFailed === true) return label('奖励异常', 'Reward failed')
  if (checkin.state === 'checked') return label('已签到', 'Checked in')
  if (checkin.state === 'claimable') return label('今日未签', 'Not yet')
  if (checkin.state === 'inactive') return label('未开放', 'Inactive')
  return label('暂不可领', 'Unavailable')
}

/** Sub-line with streak / reward / reason details for the check-in row. */
export function usageCheckinSummary(checkin: DoubaoCheckinInfo, label: (zh: string, en: string) => string): string {
  const parts: string[] = []
  if (checkin.streak !== undefined) parts.push(label(`连续 ${String(checkin.streak)} 天`, `${String(checkin.streak)}-day streak`))
  if (checkin.rewardAmount !== undefined && checkin.rewardFailed !== true) {
    parts.push(label(`+${String(checkin.rewardAmount)} 额度`, `+${String(checkin.rewardAmount)} credits`))
  }
  if (checkin.rewardFailed === true) {
    parts.push(label('签到奖励发放异常，请到官方页查看', 'Reward failed; check the official page'))
  } else if (checkin.state === 'unavailable') {
    parts.push(label('按账号投放或未满足领取条件', 'Not offered or not eligible'))
  }
  if (checkin.state === 'inactive') parts.push(label('当前账号未投放每日签到活动', 'No daily check-in for this account'))
  return parts.join(' · ')
}

export interface AgyUsageCardProps {
  acp: AcpStore
  agentId: string
  agentTitle: string
  anchor: HTMLElement
  onClose(): void
}

export function AgyUsageCard({ acp, agentId, agentTitle, anchor, onClose }: AgyUsageCardProps) {
  ensureStyle()
  const ui = useUi(acp)
  const cardRef = useRef<HTMLDivElement>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [placement, setPlacement] = useState<{ x: number; y: number }>()
  const result = ui.agentUsage[agentId]
  const details = result?.details ?? []
  const loading = ui.loadingAgentUsage[agentId] === true
  const needsWebAuth = result?.webAuth === 'doubao'
  const [webAuth, setWebAuth] = useState<DoubaoQuotaAuthStatus>()
  const [authBusy, setAuthBusy] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteValue, setPasteValue] = useState('')
  const [checkinBusy, setCheckinBusy] = useState(false)
  const [checkinMsg, setCheckinMsg] = useState<string>()

  useEffect(() => { void acp.loadAgentUsage(agentId) }, [acp, agentId])

  // Opening the card with an unbound / expired web cookie asks the host whether
  // a flow is already pending (or was already verified) before offering buttons.
  useEffect(() => {
    if (!needsWebAuth) return
    const client = acp.doubaoQuota as DoubaoQuotaAuthClient | undefined
    if (client === undefined) return
    let cancelled = false
    void client.status().then(next => {
      if (cancelled) return
      // `verified` is terminal: the credential is on disk, so let the fresh
      // usage read decide. Keeping the marker would strand an expired cookie
      // behind a "reading quota" note with no way to re-authorize.
      if (next.state === 'verified') {
        setWebAuth({ state: 'idle' })
        void acp.loadAgentUsage(agentId, true)
        return
      }
      setWebAuth(next)
    }).catch(() => { /* older host: keep the explanation, no buttons to wire */ })
    return () => { cancelled = true }
  }, [acp, agentId, needsWebAuth])

  const authPending = webAuth?.state === 'pending'
  useEffect(() => {
    if (!authPending) return
    const client = acp.doubaoQuota as DoubaoQuotaAuthClient | undefined
    if (client === undefined) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      let next: DoubaoQuotaAuthStatus | undefined
      try { next = await client.status() } catch { next = undefined }
      if (cancelled) return
      if (next !== undefined) {
        if (next.state === 'verified') {
          setWebAuth({ state: 'idle' })
          void acp.loadAgentUsage(agentId, true)
          return
        }
        setWebAuth(next)
        if (next.state !== 'pending') return
      }
      timer = setTimeout(() => { void poll() }, DOUBAO_AUTH_POLL_MS)
    }
    timer = setTimeout(() => { void poll() }, DOUBAO_AUTH_POLL_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [acp, agentId, authPending])

  const startWebAuth = async (): Promise<void> => {
    const client = acp.doubaoQuota as DoubaoQuotaAuthClient | undefined
    if (client === undefined) return
    setAuthBusy(true)
    try {
      setWebAuth(await client.start())
    } catch (error) {
      setWebAuth({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setAuthBusy(false)
    }
  }

  const cancelWebAuth = async (): Promise<void> => {
    const client = acp.doubaoQuota as DoubaoQuotaAuthClient | undefined
    if (client === undefined) return
    try { setWebAuth(await client.cancel()) } catch { setWebAuth({ state: 'idle' }) }
  }

  const submitCheckin = async (): Promise<void> => {
    const client = acp.doubaoQuota as DoubaoQuotaAuthClient | undefined
    if (client === undefined || typeof client.checkin !== 'function' || checkinBusy) return
    setCheckinBusy(true)
    setCheckinMsg(undefined)
    try {
      const next = await client.checkin()
      setCheckinMsg(next.message ?? (next.state === 'claimed'
        ? acp.label(`签到成功${next.rewardAmount === undefined ? '' : `，+${String(next.rewardAmount)} 额度`}`, `Checked in${next.rewardAmount === undefined ? '' : `, +${String(next.rewardAmount)} credits`}`)
        : next.state === 'already'
          ? acp.label('今天已经签到过了。', 'Already checked in today.')
          : acp.label('未执行签到，请到官方页查看。', 'Not checked in; see the official page.')))
    } catch (error) {
      setCheckinMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setCheckinBusy(false)
      void acp.loadAgentUsage(agentId, true)
    }
  }

  const submitPaste = async (): Promise<void> => {
    const client = acp.doubaoQuota as DoubaoQuotaAuthClient | undefined
    const cookie = pasteValue.trim()
    if (client === undefined || cookie === '') return
    setAuthBusy(true)
    try {
      const next = await client.paste(cookie)
      if (next.state === 'verified') {
        setWebAuth({ state: 'idle' })
        setPasteOpen(false)
        setPasteValue('')
        void acp.loadAgentUsage(agentId, true)
      } else {
        setWebAuth(next)
      }
    } catch (error) {
      setWebAuth({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setAuthBusy(false)
    }
  }

  useLayoutEffect(() => {
    const place = (): void => {
      const node = cardRef.current
      if (node === null || !anchor.isConnected) return
      const vv = window.visualViewport
      const next = placeMenu(anchor.getBoundingClientRect(), node.getBoundingClientRect(), {
        width: vv?.width ?? window.innerWidth,
        height: vv?.height ?? window.innerHeight,
        offsetLeft: vv?.offsetLeft ?? 0,
        offsetTop: vv?.offsetTop ?? 0,
      })
      setPlacement(next)
    }
    place()
    const observed = cardRef.current
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    if (observed !== null && observer !== undefined) observer.observe(observed)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [anchor, result, loading])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (cardRef.current?.contains(event.target) === true || anchor.contains(event.target)) return
      onClose()
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [anchor, onClose])

  const updated = result?.fetchedAt === undefined
    ? undefined
    : acp.label(`更新于 ${new Date(result.fetchedAt).toLocaleTimeString()}`, `Updated ${new Date(result.fetchedAt).toLocaleTimeString()}`)
  const detailHref = ((): string | undefined => {
    const raw = result?.detailUrl
    if (raw === undefined) return undefined
    try {
      const url = new URL(raw)
      return url.protocol === 'https:' ? url.href : undefined
    } catch {
      return undefined
    }
  })()

  return createPortal(
    <div
      ref={cardRef}
      className="ntr-acp-usage-card"
      role="dialog"
      aria-label={acp.label('账号用量', 'Account usage')}
      data-dsh-adapt="off"
      style={placement === undefined ? { visibility: 'hidden' } : { left: placement.x, top: placement.y }}
    >
      <div className="ntr-acp-usage-head">
        <div className="ntr-acp-usage-title">
          {acp.label('账号用量', 'Account usage')}
          <span className="ntr-acp-usage-agent">{agentTitle}</span>
        </div>
        <button type="button" className="ntr-acp-usage-close" aria-label={acp.label('关闭用量卡片', 'Close usage card')} onClick={onClose}>✕</button>
      </div>
      <div className="ntr-acp-usage-body">
        {result === undefined && (
          <div className="ntr-acp-usage-empty">{loading ? acp.label(`正在读取 ${agentTitle} 用量…`, `Reading ${agentTitle} usage…`) : acp.label('尚未读取用量。', 'No usage read yet.')}</div>
        )}
        {result?.status === 'ok' && result.groups.length === 0 && (
          <div className="ntr-acp-usage-empty">{acp.label(`${agentTitle} 没有返回可显示的配额。`, `${agentTitle} returned no displayable quota.`)}</div>
        )}
        {result?.status === 'error' && result.webAuth !== 'doubao' && (
          <div className="ntr-acp-usage-error" role="alert">{result.message ?? acp.label('用量查询失败。', 'Usage query failed.')}</div>
        )}
        {result?.status === 'unsupported' && result.webAuth !== 'doubao' && (
          <div className="ntr-acp-usage-empty">{result.message ?? acp.label(`当前 ${agentTitle} 不支持用量查询。`, `This ${agentTitle} build does not support usage queries.`)}</div>
        )}
        {needsWebAuth && (
          <div className="ntr-acp-usage-webauth">
            <div className="ntr-acp-usage-webauth-note">
              {result?.status === 'error'
                ? acp.label('豆包网页授权已失效，请重新授权。', 'Doubao web authorization expired. Authorize again.')
                : acp.label('豆包官方未提供额度接口，可通过网页授权查询。', 'Doubao exposes no quota API. Authorize on the Doubao website to read your plan usage.')}
            </div>
            {webAuth?.state === 'pending' ? (
              <>
                <div className="ntr-acp-usage-webauth-status">{acp.label('请在浏览器窗口中完成豆包登录，完成后会自动读取额度。', 'Sign in to Doubao in the browser window; quota loads automatically once done.')}</div>
                <div className="ntr-acp-usage-webauth-actions">
                  <button type="button" className="ntr-acp-usage-refresh" onClick={() => { void cancelWebAuth() }}>{acp.label('取消授权', 'Cancel')}</button>
                </div>
              </>
            ) : (
              <>
                {(webAuth?.state === 'failed' || webAuth?.state === 'browser-missing') && webAuth.message !== undefined && (
                  <div className="ntr-acp-usage-error" role="alert">{webAuth.message}</div>
                )}
                <div className="ntr-acp-usage-webauth-actions">
                  <button type="button" className="ntr-acp-usage-refresh" disabled={authBusy} onClick={() => { void startWebAuth() }}>
                    {authBusy ? acp.label('正在准备…', 'Preparing…') : acp.label('网页授权', 'Authorize on web')}
                  </button>
                  <button type="button" className="ntr-acp-usage-link" onClick={() => { setPasteOpen(open => !open) }}>
                    {pasteOpen ? acp.label('收起粘贴', 'Hide paste') : acp.label('粘贴 Cookie', 'Paste cookie')}
                  </button>
                </div>
                {pasteOpen && (
                  <div className="ntr-acp-usage-paste">
                    <textarea
                      className="ntr-acp-usage-paste-input"
                      rows={2}
                      spellCheck={false}
                      placeholder="sessionid=…"
                      aria-label={acp.label('豆包网页 Cookie', 'Doubao web cookie')}
                      value={pasteValue}
                      onChange={event => { setPasteValue(event.target.value) }}
                    />
                    <button type="button" className="ntr-acp-usage-refresh" disabled={authBusy || pasteValue.trim() === ''} onClick={() => { void submitPaste() }}>
                      {acp.label('验证并保存', 'Verify and save')}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {result !== undefined && result.groups.length > 0 && result.groups.map((group, gIndex) => (
          <div className="ntr-acp-usage-group" key={`${group.name}-${String(gIndex)}`}>
            <div className="ntr-acp-usage-group-name">{usageGroupName(group.name, acp.label)}</div>
            {group.description !== undefined && <div className="ntr-acp-usage-group-desc">{usageGroupDesc(group.description, acp.label)}</div>}
            {group.buckets.map(bucket => {
              const reset = usageResetText(bucket.resetTime, acp.label)
              const expires = usageExpiryText(bucket.expiresAt, acp.label, bucket.window !== 'card')
              const valueText = usageBucketValue(bucket, acp.label)
              return (
                <div className={`ntr-acp-usage-bucket ${usageBucketTone(bucket)}`} key={bucket.id}>
                  <div className="ntr-acp-usage-row">
                    <span className="ntr-acp-usage-name">{usageBucketName(bucket.name, acp.label)}</span>
                    <span className="ntr-acp-usage-value" title={valueText}>{usageBucketValueNode(bucket, acp.label)}</span>
                  </div>
                  {bucket.remainingFraction !== undefined && bucket.disabled !== true && (
                    <div className="ntr-acp-usage-track" aria-hidden>
                      <div className="ntr-acp-usage-fill" style={{ width: `${String(Math.max(0, Math.min(100, bucket.remainingFraction * 100)))}%` }} />
                    </div>
                  )}
                  {reset !== undefined && <div className="ntr-acp-usage-reset">{reset}</div>}
                  {expires !== undefined && <div className="ntr-acp-usage-reset">{expires}</div>}
                </div>
              )
            })}
          </div>
        ))}
        {details.length > 0 && (
          <div className="ntr-acp-usage-details">
            {!detailsOpen && details[0] !== undefined && (
              <>
                <div className="ntr-acp-usage-details-caption">{acp.label('最近到期', 'Expires soonest')}</div>
                {usageDetailRow(details[0], acp.label)}
              </>
            )}
            <button
              type="button"
              className="ntr-acp-usage-details-toggle"
              aria-expanded={detailsOpen}
              onClick={() => { setDetailsOpen(open => !open) }}
            >
              <span>{acp.label(`逐笔明细（${String(details.length)} 笔）`, `Entries (${String(details.length)})`)}</span>
              <span className="ntr-acp-usage-details-caret" aria-hidden>{detailsOpen ? '▾' : '▸'}</span>
            </button>
            {detailsOpen && (
              <div className="ntr-acp-usage-detail-list">
                {details.map(entry => usageDetailRow(entry, acp.label))}
              </div>
            )}
          </div>
        )}

        {result?.status === 'ok' && result.checkin !== undefined && (() => {
          const checkin = result.checkin
          const summary = usageCheckinSummary(checkin, acp.label)
          return (
            <div className="ntr-acp-usage-checkin">
              <div className="ntr-acp-usage-row">
                <span className="ntr-acp-usage-name">{acp.label('每日签到', 'Daily check-in')}</span>
                {checkin.state === 'claimable' && checkin.rewardFailed !== true ? (
                  <button type="button" className="ntr-acp-usage-refresh" disabled={checkinBusy} onClick={() => { void submitCheckin() }}>
                    {checkinBusy ? acp.label('签到中…', 'Checking in…') : acp.label('立即签到', 'Check in')}
                  </button>
                ) : (
                  <span className="ntr-acp-usage-value">{usageCheckinState(checkin, acp.label)}</span>
                )}
              </div>
              <div className="ntr-acp-usage-checkin-foot">
                <span>{summary === '' ? acp.label('按账号投放', 'Offered per account') : summary}</span>
                <a className="ntr-acp-usage-link" href={DOUBAO_CHECKIN_PAGE_URL} target="_blank" rel="noreferrer noopener">{acp.label('官方页', 'Official page')}</a>
              </div>
              {checkinMsg !== undefined && checkinMsg !== '' && <div className="ntr-acp-usage-note">{checkinMsg}</div>}
            </div>
          )
        })()}
        {result?.status === 'ok' && result.message !== undefined && result.message !== '' && (
          <div className="ntr-acp-usage-note">{result.message}</div>
        )}
      </div>
      <div className="ntr-acp-usage-foot">
        <span className="ntr-acp-usage-updated">{updated ?? (loading ? acp.label('正在刷新…', 'Refreshing…') : '—')}</span>
        {detailHref !== undefined && (
          <a className="ntr-acp-usage-link" href={detailHref} target="_blank" rel="noreferrer noopener">{acp.label('额度明细', 'Quota details')}</a>
        )}
        <button type="button" className="ntr-acp-usage-refresh" disabled={loading} onClick={() => { void acp.loadAgentUsage(agentId, true) }}>
          {loading ? acp.label('刷新中…', 'Refreshing…') : acp.label('刷新', 'Refresh')}
        </button>
      </div>
    </div>,
    document.body,
  )
}
