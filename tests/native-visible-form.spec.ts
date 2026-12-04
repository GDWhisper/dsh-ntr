/**
 * The native-selector visibility switch and the settings FORM.
 *
 * The agent card toggles it through the lightweight `agent/set-native-visible`
 * RPC, never by editing a draft — but a full save must still carry the current
 * value: `agent/save` rebuilds the definition from the payload, so a field
 * missing from `buildPayload` would silently hide an agent's models again. The
 * same field in `payloadEquals` keeps the card from being permanently dirty
 * (which would make every save restart the agent).
 *
 * The mirror image of the `dsh-skills` switch: OFF is the default here, so only
 * the opt-in is ever stored.
 *
 * Spec: docs/plan/acp-native-model-exposure.md §3.3 / §5 step 1.
 */
import { describe, expect, it } from 'vitest'
import { buildPayload, initialForm, payloadEquals } from '../src/client/panel/form.ts'
import { validateAgentDef } from '../src/impl/validate.ts'
import type { AcpAgentDef, DetectedAgentInfo } from '../src/protocol.ts'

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

describe('the native-selector visibility switch in the agent form', () => {
  it('seeds an agent that never opted in as OFF, and an opted-in one as ON', () => {
    expect(initialForm(detected(configWith()), undefined).nativeVisible).toBe(false)
    expect(initialForm(detected(configWith({ nativeVisible: true })), undefined).nativeVisible).toBe(true)
    // A new / custom agent has no stored config at all: the default is off, the
    // same answer the host gives for the absent field.
    expect(initialForm(detected(undefined), undefined).nativeVisible).toBe(false)
  })

  it('carries the opt-in into agent/save so a full save cannot hide it again', () => {
    const config = configWith({ nativeVisible: true })
    const payload = buildPayload(initialForm(detected(config), undefined), detected(config), false)
    expect(payload.nativeVisible).toBe(true)
    // The host validates the payload and REBUILDS the definition from it: that
    // round trip is what `agent/save` writes, so it is what must keep the field.
    expect(validateAgentDef(payload).nativeVisible).toBe(true)
  })

  it('sends no key for an agent that is off (the file stores only the opt-in)', () => {
    const config = configWith()
    const payload = buildPayload(initialForm(detected(config), undefined), detected(config), false)
    expect('nativeVisible' in payload).toBe(false)
    expect('nativeVisible' in validateAgentDef(payload)).toBe(false)
  })

  it('is not dirty on either side of the switch', () => {
    for (const extra of [{}, { nativeVisible: true }]) {
      const config = configWith(extra)
      const form = initialForm(detected(config), undefined)
      expect(payloadEquals(buildPayload(form, detected(config), false), config)).toBe(true)
    }
    // A real flip IS a change: the RPC already wrote it, so a stale form (one
    // seeded before the toggle landed) must be caught rather than saved back.
    const offConfig = configWith()
    const onConfig = configWith({ nativeVisible: true })
    expect(payloadEquals(buildPayload(initialForm(detected(offConfig), undefined), detected(offConfig), false), onConfig)).toBe(false)
    expect(payloadEquals(buildPayload(initialForm(detected(onConfig), undefined), detected(onConfig), false), offConfig)).toBe(false)
  })

  it('keeps allowChatDelegate in sync across initialForm, buildPayload, payloadEquals, and validateAgentDef', () => {
    expect(initialForm(detected(configWith()), undefined).allowChatDelegate).toBe(false)
    expect(initialForm(detected(configWith({ allowChatDelegate: true })), undefined).allowChatDelegate).toBe(true)

    const onConfig = configWith({ allowChatDelegate: true })
    const onPayload = buildPayload(initialForm(detected(onConfig), undefined), detected(onConfig), false)
    expect(onPayload.allowChatDelegate).toBe(true)
    expect(validateAgentDef(onPayload).allowChatDelegate).toBe(true)
    expect(payloadEquals(onPayload, onConfig)).toBe(true)
    expect(payloadEquals(onPayload, configWith())).toBe(false)

    const offPayload = buildPayload(initialForm(detected(configWith()), undefined), detected(configWith()), false)
    expect('allowChatDelegate' in offPayload).toBe(false)
    expect('allowChatDelegate' in validateAgentDef(offPayload)).toBe(false)
  })
})
