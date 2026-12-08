import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { bridgeKey, shouldIsolateScope } from '../src/bridge/identity.ts'
import { acpModeFromPresetEvent, stagedIsAcpMode, stagedSessionVerdict } from '../src/client/acp-ui.tsx'
import {
  ACP_CREATOR_PRESET_ID,
  ACP_PRESET_ID,
  ACP_PRESET_NATIVE_TOOLS,
  NATIVE_TOOLS_PRESET_IDS,
  isAcpPreset,
  isNativeToolsPresetId,
  nativeToolsForAcpPreset,
  nativeToolsMcpServerName,
} from '../src/protocol.ts'

describe('NTR Creator Mode (acp-cordis) preset declaration & client/protocol helpers', () => {
  it('recognizes both acp and acp-cordis across protocol and browser UI helpers without matching standard/cordis', () => {
    expect(ACP_PRESET_ID).toBe('acp')
    expect(ACP_CREATOR_PRESET_ID).toBe('acp-cordis')
    expect(NATIVE_TOOLS_PRESET_IDS).toEqual(['cordis'])
    expect(ACP_PRESET_NATIVE_TOOLS).toEqual({ 'acp-cordis': ['cordis'] })
    expect(isNativeToolsPresetId('cordis')).toBe(true)
    expect(isNativeToolsPresetId('other')).toBe(false)
    expect(nativeToolsMcpServerName('cordis')).toBe('dsh-preset-cordis')

    expect(isAcpPreset('acp')).toBe(true)
    expect(isAcpPreset('acp-cordis')).toBe(true)
    expect(isAcpPreset('standard')).toBe(false)
    expect(isAcpPreset('cordis')).toBe(false)
    expect(isAcpPreset(undefined)).toBe(false)
    expect(isAcpPreset('toString')).toBe(false)

    expect(nativeToolsForAcpPreset('acp-cordis')).toEqual(['cordis'])
    expect(nativeToolsForAcpPreset('acp')).toEqual([])
    expect(nativeToolsForAcpPreset('cordis')).toEqual([])
    expect(nativeToolsForAcpPreset('toString')).toEqual([])

    // Browser UI verdict & event helpers treat `acp-cordis` identically to `acp`.
    expect(acpModeFromPresetEvent('acp-cordis')).toBe(true)
    expect(acpModeFromPresetEvent('acp')).toBe(true)
    expect(acpModeFromPresetEvent('cordis')).toBe(false)
    const creatorSnap = { byId: { c1: { id: 'c1', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'acp-cordis' } } } }
    expect(stagedIsAcpMode(creatorSnap)).toBe(true)
    expect(stagedSessionVerdict(creatorSnap)).toEqual({ sessionId: 'c1', isAcp: true })
    const cordisSnap = { byId: { c2: { id: 'c2', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'cordis' } } } }
    expect(stagedIsAcpMode(cordisSnap)).toBe(false)
    expect(stagedSessionVerdict(cordisSnap)).toEqual({ sessionId: 'c2', isAcp: false })
  })

  it('ships preset-acp-cordis ("NTR 创造模式") with identical persona & acp-guard in acp.patch.yml', () => {
    const yml = readFileSync(fileURLToPath(new URL('../presets/acp/acp.patch.yml', import.meta.url)), 'utf8').replaceAll('\r\n', '\n')
    const creator = /- id: preset-acp-cordis[\s\S]*$/.exec(yml)?.[0]
    expect(creator).toBeTruthy()
    expect(creator).toMatch(/^[ \t]+id: acp-cordis$/m)
    expect(creator).toMatch(/^[ \t]+name: NTR 创造模式$/m)
    expect(creator).toMatch(/^[ \t]+complete: true$/m)
    expect(creator).toMatch(/^[ \t]+includeRuntimeContext: false$/m)
    expect(creator).toMatch(/^[ \t]+name: dsh-ntr\/acp-guard$/m)
  })
})

describe('creator chat scope isolation', () => {
  it('isolates an acp-cordis root chat (process per conversation) without touching normal acp chats', () => {
    expect(shouldIsolateScope({ id: 'opencode' }, { kind: 'chat', dshSessionId: 's-normal' })).toBe(false)
    expect(bridgeKey({ id: 'opencode' }, { kind: 'chat', dshSessionId: 's-normal' })).toBe('opencode')
    expect(shouldIsolateScope({ id: 'opencode' }, { kind: 'chat', dshSessionId: 's-creator', nativeTools: ['cordis'] })).toBe(true)
    expect(bridgeKey({ id: 'opencode' }, { kind: 'chat', dshSessionId: 's-creator', nativeTools: ['cordis'] })).toBe('opencode\u0000chat:s-creator')
    expect(bridgeKey('opencode', { kind: 'chat', dshSessionId: 's-creator', nativeTools: ['cordis'] })).toBe('opencode\u0000chat:s-creator')
  })
})
