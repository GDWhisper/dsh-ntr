import { describe, expect, it } from 'vitest'
import {
  DOUBAO_CHECKIN_CLAIM_PATH,
  DOUBAO_CHECKIN_DETAIL_PATH,
  DOUBAO_CHECKIN_GROUP,
  DOUBAO_CHECKIN_PAGE_URL,
  DOUBAO_CHECKIN_TASK,
  DOUBAO_CHECKIN_UA_MARKER,
  doubaoCampaignGroup,
  doubaoCheckinButtonExpression,
  doubaoCheckinErrorCode,
  doubaoCheckinIdentityExpression,
  isDoubaoCampaignMissingError,
  parseDoubaoCheckinClaim,
  parseDoubaoCheckinDetail,
} from '../../src/impl.ts'

const detailBody = {
  campaign_code: DOUBAO_CHECKIN_GROUP,
  tasks: [
    { campaign_code: 'c2b_guide', task_status: 0 },
    {
      campaign_code: DOUBAO_CHECKIN_TASK,
      campaign_group_code: DOUBAO_CHECKIN_GROUP,
      task_status: 2,
      daily_checkin: {
        checked_in_today: false,
        continuous_days: 42,
        last_checkin_date: '2026-12-29',
        reward: { reward_amount: 200 },
        reward_status: 3,
      },
    },
  ],
}

describe('doubao check-in constants', () => {
  it('pins the measured endpoints, group and compatibility marker', () => {
    expect(DOUBAO_CHECKIN_GROUP).toBe('pc_incentive_task_mvp_v3')
    expect(DOUBAO_CHECKIN_TASK).toBe('daily_signin')
    expect(DOUBAO_CHECKIN_DETAIL_PATH).toBe('/alice/ug/campaign/v3/detail/')
    expect(DOUBAO_CHECKIN_CLAIM_PATH).toBe('/alice/ug/campaign/landing/checkin')
    expect(DOUBAO_CHECKIN_PAGE_URL).toBe('https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry')
    expect(DOUBAO_CHECKIN_UA_MARKER).toBe('SamanthaDoubao/2.38.18')
  })
})

describe('doubaoCampaignGroup', () => {
  it('reads the group from launch and tolerates missing shapes', () => {
    expect(doubaoCampaignGroup({ ug_campaign_info: { campaign_group_code: 'g1' } })).toBe('g1')
    expect(doubaoCampaignGroup({ ug_campaign_info: { campaign_group_code: '' } })).toBeUndefined()
    expect(doubaoCampaignGroup({})).toBeUndefined()
    expect(doubaoCampaignGroup(undefined)).toBeUndefined()
    expect(doubaoCampaignGroup('x')).toBeUndefined()
  })
})

describe('isDoubaoCampaignMissingError', () => {
  it('recognizes the campaign-not-found upstream message', () => {
    expect(isDoubaoCampaignMissingError(new Error('campaign not found'))).toBe(true)
    expect(isDoubaoCampaignMissingError('Campaign Not Found')).toBe(true)
    expect(isDoubaoCampaignMissingError(new Error('other'))).toBe(false)
  })
})

describe('parseDoubaoCheckinDetail', () => {
  it('maps a claimable daily_signin task', () => {
    expect(parseDoubaoCheckinDetail(detailBody)).toEqual({
      group: DOUBAO_CHECKIN_GROUP,
      task: {
        group: DOUBAO_CHECKIN_GROUP,
        taskStatus: 2,
        checkedInToday: false,
        info: { state: 'claimable', rewardAmount: 200, streak: 42, lastDate: '2026-12-29' },
      },
    })
  })

  it('maps checked-in, reward-failed and unavailable states', () => {
    const checked = structuredClone(detailBody)
    const checkedTask = checked.tasks[1]!.daily_checkin
    checkedTask.checked_in_today = true
    checkedTask.reward_status = 3
    expect(parseDoubaoCheckinDetail(checked)?.task?.info).toMatchObject({ state: 'checked', rewardAmount: 200, streak: 42 })
    expect(parseDoubaoCheckinDetail(checked)?.task?.checkedInToday).toBe(true)

    const failed = structuredClone(detailBody)
    failed.tasks[1]!.daily_checkin.reward_status = 4
    expect(parseDoubaoCheckinDetail(failed)?.task?.info).toMatchObject({ state: 'claimable', rewardFailed: true })

    const unavailable = structuredClone(detailBody)
    unavailable.tasks[1]!.task_status = 1
    expect(parseDoubaoCheckinDetail(unavailable)?.task?.info).toMatchObject({ state: 'unavailable' })
  })

  it('returns a group without task when the campaign has no daily_signin task', () => {
    expect(parseDoubaoCheckinDetail({ campaign_code: DOUBAO_CHECKIN_GROUP, tasks: [{ campaign_code: 'other' }] })).toEqual({ group: DOUBAO_CHECKIN_GROUP })
  })

  it('accepts tasks nested under campaign_group and fallback group field', () => {
    const nested = { campaign_group_code: DOUBAO_CHECKIN_GROUP, campaign_group: { tasks: detailBody.tasks } }
    expect(parseDoubaoCheckinDetail(nested)?.task?.info.state).toBe('claimable')
  })

  it('rejects malformed payloads instead of guessing', () => {
    expect(parseDoubaoCheckinDetail(undefined)).toBeUndefined()
    expect(parseDoubaoCheckinDetail({ tasks: [] })).toBeUndefined()
    expect(parseDoubaoCheckinDetail({ campaign_code: DOUBAO_CHECKIN_GROUP })).toBeUndefined()
    expect(parseDoubaoCheckinDetail({ campaign_code: DOUBAO_CHECKIN_GROUP, tasks: ['x'] })).toBeUndefined()
    const badDaily = structuredClone(detailBody)
    ;(badDaily.tasks[1]!.daily_checkin as { checked_in_today?: unknown }).checked_in_today = 'yes'
    expect(parseDoubaoCheckinDetail(badDaily)).toBeUndefined()
    const badGroup = structuredClone(detailBody)
    badGroup.tasks[1]!.campaign_group_code = 'other_group'
    expect(parseDoubaoCheckinDetail(badGroup)).toBeUndefined()
    const noStatus = structuredClone(detailBody)
    delete (noStatus.tasks[1] as { task_status?: unknown }).task_status
    expect(parseDoubaoCheckinDetail(noStatus)).toBeUndefined()
  })
})

describe('parseDoubaoCheckinClaim', () => {
  const ok = { code: 0, data: { checked_in: true, idempotent: false, reward_status: 3, reward_amount: 200 } }

  it('treats explicit success and idempotent replay as proof', () => {
    expect(parseDoubaoCheckinClaim(ok)).toEqual({ kind: 'claimed', rewardAmount: 200 })
    expect(parseDoubaoCheckinClaim({ code: 0, data: { ...ok.data, idempotent: true } })).toEqual({ kind: 'already', rewardAmount: 200 })
  })

  it('maps reward failure, rejection and unconfirmed responses', () => {
    expect(parseDoubaoCheckinClaim({ code: 0, data: { ...ok.data, reward_status: 4 } })).toEqual({ kind: 'reward-failed' })
    expect(parseDoubaoCheckinClaim({ code: 710010702, data: {} })).toEqual({ kind: 'rejected', code: 710010702 })
    expect(parseDoubaoCheckinClaim({ code: 0, data: { ...ok.data, checked_in: false } })).toEqual({ kind: 'unconfirmed' })
    expect(parseDoubaoCheckinClaim({ code: 0, data: { ...ok.data, idempotent: undefined } })).toEqual({ kind: 'unconfirmed' })
    expect(parseDoubaoCheckinClaim({ code: 0, data: { ...ok.data, reward_status: 2 } })).toEqual({ kind: 'unconfirmed' })
    expect(parseDoubaoCheckinClaim(undefined)).toEqual({ kind: 'unconfirmed' })
    expect(doubaoCheckinErrorCode({ code: 710022004 })).toBe(710022004)
    expect(doubaoCheckinErrorCode({ error_code: 13 })).toBe(13)
  })
})

describe('check-in page expression builders', () => {
  it('probe expression checks origin, path, unique visible enabled button and hit target', () => {
    const plain = doubaoCheckinButtonExpression(false)
    expect(plain).toContain('https://www.doubao.com')
    expect(plain).toContain('/pc/agent-explore')
    expect(plain).toContain('立即签到')
    expect(plain).toContain("getAttribute('aria-disabled')!=='true'")
    expect(plain).not.toContain('elementFromPoint')
    const probe = doubaoCheckinButtonExpression(true)
    expect(probe).toContain('elementFromPoint')
    expect(probe).toContain('scrollIntoView')
    expect(probe).toContain('return {count:1,x,y}')
  })

  it('identity expression fetches the account endpoint with credentials', () => {
    const expr = doubaoCheckinIdentityExpression(9_000)
    expect(expr).toContain('/passport/account/info/v2/')
    expect(expr).toContain("credentials:'include'")
    expect(expr).toContain('9000')
  })
})
