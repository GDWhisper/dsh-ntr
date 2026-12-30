/**
 * Pure helpers for Doubao daily check-in.
 *
 * Only two operations exist in Doubao for daily check-in:
 *  - Read status: `POST /alice/ug/campaign/v3/detail/` with `campaign_group_code`.
 *    Safe, side-effect free.
 *  - Claim: two-step `landing/report` + `landing/checkin` carrying a page-SDK
 *    dynamic signature. Calling `landing/checkin` directly fails with
 *    `710010702` and has been observed to CONSUME the day's grant anyway.
 *    Therefore direct API claiming is never used here; claiming runs only in
 *    an owned throwaway browser on the official activity page, clicking the
 *    official button with CDP native mouse events.
 *
 * Ported from `dsh-doubao-dock` (MIT, `Jensen0925/dsh-doubao-dock`, verified
 * 2026-12-02) and `magpie-doubao` (read-only status parsing, MIT).
 *
 * Pure functions only: no Node APIs, no I/O, no credentials.
 */

import type { DoubaoCheckinInfo } from '../protocol.ts'

export const DOUBAO_CHECKIN_GROUP = 'pc_incentive_task_mvp_v3'
export const DOUBAO_CHECKIN_TASK = 'daily_signin'
export const DOUBAO_CHECKIN_DETAIL_PATH = '/alice/ug/campaign/v3/detail/'
export const DOUBAO_CHECKIN_CLAIM_PATH = '/alice/ug/campaign/landing/checkin'
export const DOUBAO_CHECKIN_PAGE_URL = 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry'
export const DOUBAO_CHECKIN_UA_MARKER = 'SamanthaDoubao/2.38.18'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function num(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(typeof value === 'string' ? value.replaceAll(',', '') : value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** Activity group code pushed for this account in `/alice/user/launch` (may be ''). */
export function doubaoCampaignGroup(launch: unknown): string | undefined {
  const info = record(record(launch)?.ug_campaign_info)
  return text(info?.campaign_group_code)
}

/** True when an upstream error payload says this campaign is not offered to the account. */
export function isDoubaoCampaignMissingError(error: unknown): boolean {
  const message = String(error instanceof Error ? error.message : error)
  return /campaign not found/i.test(message)
}

export interface DoubaoDailyTaskSummary {
  group: string
  info: DoubaoCheckinInfo
  /** Raw task_status: 2 = claimable, 1 = not yet eligible / not offered. */
  taskStatus: number
  checkedInToday: boolean
}

/**
 * Parse `data` of `/alice/ug/campaign/v3/detail/`. Returns:
 * - `{ ok: true, group, task }` for a valid activity payload (`task` undefined
 *   when the campaign exists but has no daily_signin task),
 * - `undefined` when the payload is malformed (cannot prove today's state).
 */
export function parseDoubaoCheckinDetail(data: unknown): { group: string; task?: DoubaoDailyTaskSummary } | undefined {
  const root = record(data)
  if (root === undefined) return undefined
  const tasksRaw = root.tasks ?? record(root.campaign_group)?.tasks
  if (!Array.isArray(tasksRaw)) return undefined
  if (!tasksRaw.every(entry => record(entry) !== undefined)) return undefined
  const group = text(root.campaign_group_code) ?? text(root.campaign_code) ?? ''
  if (group === '') return undefined
  const tasks = tasksRaw.map(entry => entry as Record<string, unknown>)
  const task = tasks.find(entry =>
    entry.campaign_code === DOUBAO_CHECKIN_TASK || entry.task_kind === DOUBAO_CHECKIN_TASK)
  if (task === undefined) return { group }
  const scene = text(task.campaign_group_code) ?? group
  const daily = record(task.daily_checkin)
  if (scene !== group || daily === undefined || typeof daily.checked_in_today !== 'boolean') return undefined
  const taskStatus = num(task.task_status)
  if (taskStatus === undefined) return undefined
  const checkedInToday = daily.checked_in_today === true
  const rewardAmount = num(record(daily.reward)?.reward_amount)
  const streak = num(daily.continuous_days)
  const lastDate = text(daily.last_checkin_date)
  const rewardFailed = num(daily.reward_status) === 4
  const info: DoubaoCheckinInfo = {
    state: checkedInToday
      ? 'checked'
      : taskStatus === 2
        ? 'claimable'
        : 'unavailable',
    ...(rewardAmount === undefined ? {} : { rewardAmount }),
    ...(streak === undefined ? {} : { streak }),
    ...(lastDate === undefined ? {} : { lastDate }),
    ...(rewardFailed ? { rewardFailed: true } : {}),
  }
  return { group, task: { group, info, taskStatus, checkedInToday } }
}

export type DoubaoClaimOutcome =
  | { kind: 'claimed' | 'already'; rewardAmount?: number }
  | { kind: 'reward-failed' | 'unconfirmed' | 'rejected'; code?: number }

/**
 * Parse one intercepted `landing/checkin` response envelope (`{code, data}`).
 * Only an explicit acknowledgement plus `idempotent` boolean and `reward_status: 3`
 * proves success (mirrors the verified reference implementation).
 */
export function parseDoubaoCheckinClaim(envelope: unknown): DoubaoClaimOutcome {
  const root = record(envelope)
  if (root === undefined) return { kind: 'unconfirmed' }
  const code = num(root.code ?? root.error_code)
  if (code !== undefined && code !== 0) return { kind: 'rejected', code }
  const data = record(root.data)
  if (data === undefined) return { kind: 'unconfirmed' }
  const rewardStatus = num(data.reward_status)
  if (rewardStatus === 4) return { kind: 'reward-failed' }
  if (data.checked_in !== true || typeof data.idempotent !== 'boolean' || rewardStatus !== 3) {
    return { kind: 'unconfirmed' }
  }
  const rewardAmount = num(data.reward_amount)
  return data.idempotent === true
    ? { kind: 'already', ...(rewardAmount === undefined ? {} : { rewardAmount }) }
    : { kind: 'claimed', ...(rewardAmount === undefined ? {} : { rewardAmount }) }
}

/** Upstream codes the claim / activity envelope may return that need a specific explanation. */
export function doubaoCheckinErrorCode(envelope: unknown): number | undefined {
  return num(record(envelope)?.code ?? record(envelope)?.error_code)
}

/** Pure JS source for `Runtime.evaluate`: locate the single enabled 「立即签到」 button. */
export function doubaoCheckinButtonExpression(probePoint: boolean, pathname = '/pc/agent-explore'): string {
  const originCheck = `location.origin===${JSON.stringify('https://www.doubao.com')}&&location.pathname===${JSON.stringify(pathname)}`
  const point = probePoint
    ? `b[0].scrollIntoView({block:'center',inline:'center',behavior:'instant'});const r=b[0].getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;if(x<0||y<0||x>=innerWidth||y>=innerHeight||!b[0].contains(document.elementFromPoint(x,y)))return {blocked:true};return {count:1,x,y}`
    : `return {count:1}`
  return `(()=>{if(!(${originCheck}))return {wrongOrigin:true};const b=[...document.querySelectorAll('button,[role="button"]')].filter(e=>e.textContent?.replace(/\\s/g,'')==='立即签到'&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none');if(b.length!==1)return {count:b.length};${point}})()`
}

/** Pure JS source for `Runtime.evaluate`: verify page login identity (never logs cookies). */
export function doubaoCheckinIdentityExpression(timeoutMs: number): string {
  return `(async()=>{
if(location.origin!==${JSON.stringify('https://www.doubao.com')}||location.pathname!=='/pc/agent-explore')return {wrongOrigin:true};
const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),${String(timeoutMs)});
try{
  const r=await fetch('/passport/account/info/v2/?account_sdk_source=web&sdk_version=2.2.5',{credentials:'include',redirect:'error',signal:controller.signal});
  const p=await r.json();
  const d=p&&typeof p==='object'&&!Array.isArray(p)?p.data:undefined;
  return {httpStatus:r.status,code:p?.code??p?.error_code??0,userId:d?.user_id_str??d?.user_id??d?.uid??''};
}catch(e){return controller.signal.aborted?{timedOut:true}:{networkError:true}}
finally{clearTimeout(timer)}
})()`
}
