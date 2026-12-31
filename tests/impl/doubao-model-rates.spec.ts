import { describe, expect, it } from 'vitest'
import {
  DOUBAO_MODEL_RATE_LABEL_MAX_CHARS,
  DOUBAO_MODEL_RATE_TAG_MAX_CHARS,
  doubaoModelRateText,
  parseDoubaoDeviceId,
  parseDoubaoModelRates,
} from '../../src/impl.ts'

describe('doubaoModelRateText', () => {
  it('joins the model row tag_list into one display suffix', () => {
    expect(doubaoModelRateText([{ text: '0.47x' }])).toBe('0.47x')
    expect(doubaoModelRateText(['限时优惠 0.01x'])).toBe('限时优惠 0.01x')
    expect(doubaoModelRateText([{ text: '新上线 0.08x' }, '  '])).toBe('新上线 0.08x')
    expect(doubaoModelRateText([{ text: '0.1x' }, { text: '限时' }])).toBe('0.1x · 限时')
  })

  it('dedupes identical tags and skips blank / unreadable entries', () => {
    expect(doubaoModelRateText([{ text: '0.1x' }, { text: '0.1x' }])).toBe('0.1x')
    expect(doubaoModelRateText([{ text: '' }, { text: '   ' }, null, 7])).toBeUndefined()
    expect(doubaoModelRateText([])).toBeUndefined()
    expect(doubaoModelRateText(undefined)).toBeUndefined()
    expect(doubaoModelRateText('0.47x')).toBeUndefined()
  })

  it('caps the tag and the joined label', () => {
    const longTag = 'x'.repeat(DOUBAO_MODEL_RATE_TAG_MAX_CHARS + 10)
    expect(doubaoModelRateText([longTag])).toHaveLength(DOUBAO_MODEL_RATE_TAG_MAX_CHARS)
    const many = Array.from({ length: 10 }, (_, i) => `${String(i)}x`)
    expect(doubaoModelRateText(many)?.length).toBeLessThanOrEqual(DOUBAO_MODEL_RATE_LABEL_MAX_CHARS)
  })
})

describe('parseDoubaoModelRates', () => {
  const brief = {
    code: 0,
    data: {
      entry_list: [
        { action_bar_key: 'coco_instruction', action_type: 7, name: '图片生成' },
        {
          action_bar_key: 'coco_deep_thinking',
          action_type: 11,
          name: 'Deep Think',
          active_switch_conf: {
            use_menu_conf_v2: true,
            menu_conf_v2: {
              use_mode_model_list: true,
              mode_list: {
                item_list: [
                  {
                    mode_id: '1',
                    default_conversation_mode: 'chat',
                    agent_mode: 2,
                    model_list: {
                      item_list: [
                        { model_item_key: '0', name: '快速' },
                        { model_item_key: '3', name: '专家', tag_list: [{ text: '即将升级到工作模式' }] },
                      ],
                    },
                  },
                  {
                    mode_id: '3',
                    default_conversation_mode: 'office',
                    agent_mode: 1,
                    model_list: {
                      item_list: [
                        { model_item_key: '9', name: '自动', tag_list: [{ text: '小额免费' }] },
                        { model_item_key: 'person-qwen4-max', name: 'Qwen 4 Max', tag_list: [{ text: '0.47x' }] },
                        { model_item_key: 'person-glm-5-3-261111', name: 'GLM 5.3', tag_list: ['0.80x'] },
                        { model_item_key: 'person-step-5', name: 'Step 5' },
                        { name: '无 key 的行', tag_list: [{ text: '0.1x' }] },
                      ],
                    },
                  },
                ],
              },
              model_list: {
                item_list: [
                  { model_item_key: 'seed-lite-7b', name: '豆包 2.1 Lite', tag_list: [{ text: '限时优惠 0.01x' }] },
                  { model_item_key: '0', name: '快速', tag_list: [{ text: 'chat 行不应混入' }] },
                ],
              },
            },
            menu_conf: {
              item_list: [{ model_item_key: '5', name: '豆包 2.1 Pro', tag_list: [{ text: '即将下线 0.65x' }] }],
            },
          },
        },
      ],
    },
  }

  it('reads the office-mode model rows with their rate tags, not the chat rows', () => {
    expect(parseDoubaoModelRates(brief)).toEqual({
      '9': '小额免费',
      'person-qwen4-max': '0.47x',
      'person-glm-5-3-261111': '0.80x',
    })
  })

  it('accepts the payload without the data envelope and ignores entries without a switch conf', () => {
    expect(parseDoubaoModelRates(brief.data)).toEqual(parseDoubaoModelRates(brief))
    expect(parseDoubaoModelRates({ entry_list: [{ action_type: 7 }] })).toEqual({})
    expect(parseDoubaoModelRates(undefined)).toEqual({})
  })

  it('falls back to the flat model list when no mode carries models', () => {
    const flat = {
      data: {
        entry_list: [{
          action_type: 11,
          active_switch_conf: {
            menu_conf_v2: {
              mode_list: { item_list: [{ mode_id: '3', default_conversation_mode: 'office' }] },
              model_list: { item_list: [{ model_item_key: '9', name: '自动', tag_list: [{ text: '小额免费' }] }] },
            },
          },
        }],
      },
    }
    expect(parseDoubaoModelRates(flat)).toEqual({ '9': '小额免费' })
  })

  it('falls back to the legacy menu_conf list when menu_conf_v2 is absent', () => {
    const legacy = {
      data: {
        entry_list: [{
          action_type: 11,
          active_switch_conf: {
            menu_conf: {
              item_list: [
                { model_item_key: 'person-kimi-k3-1-pro-261111', name: 'Kimi K3.1 Pro', tag_list: [{ text: '0.95x' }] },
                { model_item_key: 'seed-2-2-preview', name: '豆包 2.2 Turbo' },
              ],
            },
          },
        }],
      },
    }
    expect(parseDoubaoModelRates(legacy)).toEqual({ 'person-kimi-k3-1-pro-261111': '0.95x' })
  })

  it('does not read chat-mode rows as rates and skips prototype-looking keys', () => {
    const chatOnly = {
      data: {
        entry_list: [{
          action_type: 11,
          active_switch_conf: {
            menu_conf_v2: {
              mode_list: { item_list: [{ mode_id: '1', default_conversation_mode: 'chat', model_list: { item_list: [{ model_item_key: '3', tag_list: [{ text: '即将升级到工作模式' }] }] } }] },
              model_list: { item_list: [] },
            },
          },
        }],
      },
    }
    expect(parseDoubaoModelRates(chatOnly)).toEqual({})

    const weird = {
      data: {
        entry_list: [{
          action_type: 11,
          active_switch_conf: {
            menu_conf_v2: {
              mode_list: { item_list: [{ default_conversation_mode: 'office', model_list: { item_list: [
                { model_item_key: '__proto__', tag_list: [{ text: '0.1x' }] },
                { model_item_key: 'constructor', tag_list: [{ text: '0.2x' }] },
                { model_item_key: 'ok-model', tag_list: [{ text: '0.3x' }] },
              ] } }] },
            },
          },
        }],
      },
    }
    expect(parseDoubaoModelRates(weird)).toEqual({ 'ok-model': '0.3x' })
  })
})

describe('parseDoubaoDeviceId', () => {
  it('reads the CLI device id out of `doubao auth status` output', () => {
    const text = '登录成功，账号已通过验证\n用户 ID：3270421414161499\n设备 ID：823950516957227\n'
    expect(parseDoubaoDeviceId(text)).toBe('823950516957227')
    expect(parseDoubaoDeviceId('Device ID: 123456789')).toBe('123456789')
    expect(parseDoubaoDeviceId('设备ID: 42')).toBe('42')
  })

  it('returns undefined when the output carries no device line', () => {
    expect(parseDoubaoDeviceId('login_required: 未登录')).toBeUndefined()
    expect(parseDoubaoDeviceId('')).toBeUndefined()
  })
})
