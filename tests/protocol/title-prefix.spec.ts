import { describe, expect, it } from 'vitest'
import { AGENT_PRESETS } from '../../src/bridge/state-paths.ts'
import {
  AGENT_TITLE_SHORT_NAMES,
  SESSION_TITLE_PREFIX,
  SESSION_TITLE_SHORT_NAME_MAX,
  hasPresetTitleShortName,
  isValidTitleShortNameKey,
  normalizeSessionTitlePrefixMode,
  normalizeTitleShortName,
  normalizeTitleShortNames,
  presetTitleShortName,
  resolveSessionTitlePrefix,
  resolveTitlePrefixMode,
} from '../../src/protocol.ts'

describe('session title prefix helpers', () => {
  it('keeps AGENT_TITLE_SHORT_NAMES in exact sync with AGENT_PRESETS', () => {
    expect(Object.keys(AGENT_TITLE_SHORT_NAMES)).toEqual(AGENT_PRESETS.map(p => p.id))
    for (const [id, shortName] of Object.entries(AGENT_TITLE_SHORT_NAMES)) {
      expect(isValidTitleShortNameKey(id)).toBe(true)
      expect(normalizeTitleShortName(shortName)).toBe(shortName)
      expect(shortName.length).toBeGreaterThan(0)
      expect(Array.from(shortName).length).toBeLessThanOrEqual(SESSION_TITLE_SHORT_NAME_MAX)
    }
  })

  it('strips control, C1, zero-width, and bidi chars in normalizeTitleShortName', () => {
    expect(normalizeTitleShortName('  CB\u200b\u202e\n\tCode\u0085\ufeff  ')).toBe('CB Code')
    expect(normalizeTitleShortName('\u200b\u200c\u2066\u2069   ')).toBe('')
  })

  it('filters reserved prototype keys, blank keys, and overlong values', () => {
    expect(isValidTitleShortNameKey('')).toBe(false)
    expect(isValidTitleShortNameKey('   ')).toBe(false)
    expect(isValidTitleShortNameKey(' pi')).toBe(false)
    expect(isValidTitleShortNameKey('__proto__')).toBe(false)
    expect(isValidTitleShortNameKey('constructor')).toBe(false)
    expect(isValidTitleShortNameKey('toString')).toBe(false)
    expect(isValidTitleShortNameKey('codebuddy')).toBe(true)

    const raw = JSON.parse('{"__proto__":"bad","constructor":"bad","toString":"bad"," ":"bad","ok":"Buddy","long":"' + '😀'.repeat(25) + '","exact":"' + '😀'.repeat(24) + '"}')
    expect(normalizeTitleShortNames(raw)).toEqual({
      ok: 'Buddy',
      exact: '😀'.repeat(24),
    })
  })

  it('caps non-preset fallback titles to SESSION_TITLE_SHORT_NAME_MAX code points', () => {
    expect(hasPresetTitleShortName('codebuddy')).toBe(true)
    expect(presetTitleShortName('codebuddy', 'CodeBuddy Code')).toBe('CB')
    expect(hasPresetTitleShortName('my-agent')).toBe(false)
    expect(presetTitleShortName('my-agent', 'My Custom Agent')).toBe('My Custom Agent')
    expect(presetTitleShortName('my-agent', '')).toBe('my-agent')
    const longTitle = '🤖'.repeat(30)
    expect(Array.from(presetTitleShortName('my-agent', longTitle)).length).toBe(SESSION_TITLE_SHORT_NAME_MAX)
  })

  it('resolves mode and formatted prefixes consistently', () => {
    expect(normalizeSessionTitlePrefixMode('off')).toBe('off')
    expect(normalizeSessionTitlePrefixMode('ntr')).toBe('ntr')
    expect(normalizeSessionTitlePrefixMode('agent')).toBe('agent')
    expect(normalizeSessionTitlePrefixMode(true)).toBe('agent')
    expect(normalizeSessionTitlePrefixMode(false)).toBe('off')
    expect(normalizeSessionTitlePrefixMode('invalid')).toBe('agent')
    expect(resolveTitlePrefixMode('bogus', false)).toBe('off')
    expect(resolveTitlePrefixMode('ntr', true)).toBe('ntr')
    expect(resolveTitlePrefixMode('agent', false)).toBe('agent')

    expect(resolveSessionTitlePrefix('off', 'codebuddy', 'CodeBuddy')).toBe('')
    expect(resolveSessionTitlePrefix('ntr', 'codebuddy', 'CodeBuddy')).toBe(SESSION_TITLE_PREFIX)
    expect(resolveSessionTitlePrefix('agent', 'codebuddy', 'CodeBuddy')).toBe('[CB] ')
    expect(resolveSessionTitlePrefix('agent', 'codebuddy', 'CodeBuddy', { codebuddy: 'Buddy' })).toBe('[Buddy] ')
    expect(resolveSessionTitlePrefix('agent', 'custom', 'My Agent')).toBe('[My Agent] ')
    expect(resolveSessionTitlePrefix('agent', '', '')).toBe(SESSION_TITLE_PREFIX)
  })
})
