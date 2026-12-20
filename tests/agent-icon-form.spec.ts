/**
 * The optional per-agent icon: its shared validator, the settings form
 * round-trip (initialForm / buildPayload / payloadEquals), and the AgentView
 * projection the composer tag reads.
 */
import { describe, expect, it } from 'vitest'
import { AGENT_ICON_MAX_LENGTH, findAgentIconError } from '../src/protocol.ts'
import { validateAgentDef } from '../src/impl/validate.ts'
import { buildPayload, iconInvalid, initialForm, payloadEquals } from '../src/client/panel/form.ts'
import { persistedDef } from '../src/client/panel/shared.ts'
import { buildAgentView } from '../src/bridge/bridge-session-ops.ts'
import type { AcpAgentDef, AgentView, DetectedAgentInfo } from '../src/protocol.ts'

const DATA_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function detected(config: AcpAgentDef | undefined): DetectedAgentInfo {
  return {
    id: 'pi',
    name: 'pi',
    detected: true,
    defaultCommand: 'pi-acp',
    defaultArgs: [],
    currentConfig: config,
  }
}

function configWith(extra: Partial<AcpAgentDef> = {}): AcpAgentDef {
  return { id: 'pi', title: 'pi', command: 'pi-acp', args: [], env: {}, allowedCwdRoots: [], ...extra }
}

describe('findAgentIconError', () => {
  it('accepts blank, http(s) links and base64 raster data URLs', () => {
    expect(findAgentIconError(undefined)).toBeUndefined()
    expect(findAgentIconError('')).toBeUndefined()
    expect(findAgentIconError('   ')).toBeUndefined()
    expect(findAgentIconError('https://example.com/icon.png')).toBeUndefined()
    expect(findAgentIconError('http://localhost:8080/a.webp?size=64')).toBeUndefined()
    expect(findAgentIconError(DATA_ICON)).toBeUndefined()
    expect(findAgentIconError('data:image/jpeg;base64,/9j/4AAQ')).toBeUndefined()
    expect(findAgentIconError('DATA:IMAGE/PNG;BASE64,iVBORw0KGgo=')).toBeUndefined()
    expect(findAgentIconError(`  ${DATA_ICON}  `)).toBeUndefined()
  })

  it('rejects other schemes, malformed URLs and non-raster data URLs', () => {
    for (const bad of [
      'javascript:alert(1)',
      'file:///C:/icon.png',
      'ftp://example.com/icon.png',
      'https://example.com/has space.png',
      'https://',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/html;base64,PHNjcmlwdD4=',
      'data:image/png;base64,not base64!',
      42,
      null,
      {},
    ]) {
      expect(findAgentIconError(bad), JSON.stringify(bad)).toBeDefined()
    }
  })

  it('refuses a value beyond the size cap', () => {
    expect(findAgentIconError(`https://example.com/${'x'.repeat(AGENT_ICON_MAX_LENGTH)}`)).toMatch(/exceeds/)
    expect(findAgentIconError('x'.repeat(AGENT_ICON_MAX_LENGTH + 1))).toBeDefined()
  })
})

describe('validateAgentDef icon', () => {
  it('keeps a trimmed valid icon and omits a blank one', () => {
    expect(validateAgentDef({ id: 'pi', command: 'x', icon: ` ${DATA_ICON} ` }).icon).toBe(DATA_ICON)
    expect(validateAgentDef({ id: 'pi', command: 'x', icon: 'https://example.com/a.png' }).icon).toBe('https://example.com/a.png')
    expect('icon' in validateAgentDef({ id: 'pi', command: 'x' })).toBe(false)
    expect('icon' in validateAgentDef({ id: 'pi', command: 'x', icon: '   ' })).toBe(false)
  })

  it('fails loudly on an invalid icon instead of silently dropping it', () => {
    expect(() => validateAgentDef({ id: 'pi', command: 'x', icon: 'javascript:alert(1)' })).toThrow(/icon/)
    expect(() => validateAgentDef({ id: 'pi', command: 'x', icon: 5 })).toThrow(/icon/)
  })
})

describe('the agent icon in the settings form', () => {
  it('seeds the stored icon and seeds blank when there is none', () => {
    expect(initialForm(detected(configWith({ icon: DATA_ICON })), undefined).icon).toBe(DATA_ICON)
    expect(initialForm(detected(configWith()), undefined).icon).toBe('')
    expect(initialForm(detected(undefined), undefined).icon).toBe('')
    // The live view is the fallback when detection has no currentConfig yet.
    const active = { id: 'pi', title: 'pi', icon: DATA_ICON } as AgentView
    expect(initialForm(detected(undefined), active).icon).toBe(DATA_ICON)
  })

  it('carries the icon into agent/save and validates back', () => {
    for (const icon of ['https://example.com/icon.png', DATA_ICON]) {
      const config = configWith({ icon })
      const payload = buildPayload(initialForm(detected(config), undefined), detected(config), false)
      expect(payload.icon).toBe(icon)
      expect(validateAgentDef(payload).icon).toBe(icon)
      expect(payloadEquals(payload, config)).toBe(true)
    }
  })

  it('omits the key when no icon is set and clears an existing icon on save', () => {
    const config = configWith()
    const payload = buildPayload(initialForm(detected(config), undefined), detected(config), false)
    expect('icon' in payload).toBe(false)
    expect('icon' in validateAgentDef(payload)).toBe(false)
    const withIcon = configWith({ icon: DATA_ICON })
    const cleared = buildPayload({ ...initialForm(detected(withIcon), undefined), icon: '' }, detected(withIcon), false)
    expect('icon' in cleared).toBe(false)
    expect(payloadEquals(cleared, withIcon)).toBe(false)
    expect(payloadEquals(buildPayload(initialForm(detected(withIcon), undefined), detected(withIcon), false), config)).toBe(false)
  })

  it('flags only a non-blank invalid value as invalid', () => {
    expect(iconInvalid('')).toBe(false)
    expect(iconInvalid('   ')).toBe(false)
    expect(iconInvalid(DATA_ICON)).toBe(false)
    expect(iconInvalid('https://example.com/a.png')).toBe(false)
    expect(iconInvalid('javascript:alert(1)')).toBe(true)
    expect(iconInvalid('https://example.com/has space.png')).toBe(true)
  })
})

describe('AgentView carries the icon', () => {
  const view = (def: AcpAgentDef): AgentView => buildAgentView(def, 'stopped', [], undefined, [], 60_000)

  it('projects the definition icon onto the browser-facing view', () => {
    expect(view(configWith({ icon: DATA_ICON })).icon).toBe(DATA_ICON)
    expect('icon' in view(configWith())).toBe(false)
  })

  it('keeps the icon on a synthesized roster entry so it is not permanently dirty', () => {
    const active = { id: 'my-agent', title: 'My Agent', command: 'my-acp', args: [], allowedCwdRoots: [], state: 'stopped', liveSessions: [], icon: DATA_ICON } as AgentView
    const detectedNoConfig: DetectedAgentInfo = { id: 'my-agent', name: 'My Agent', detected: false, defaultCommand: 'my-acp', defaultArgs: [] }
    expect(persistedDef(detectedNoConfig, active)?.icon).toBe(DATA_ICON)
    expect('icon' in (persistedDef(detectedNoConfig, { ...active, icon: undefined }) ?? {})).toBe(false)
  })
})
