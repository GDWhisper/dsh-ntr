// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelCatalogBlock } from '../../src/client/panel/model-catalog-block.tsx'
import type { AcpStore, UiState } from '../../src/client/store.ts'
import type { DetectedAgentInfo } from '../../src/protocol.ts'

afterEach(() => {
  cleanup()
})

function makeStore(command: string): AcpStore {
  const state = {
    defaultAgent: undefined,
    autoDefault: undefined,
    agents: [{
      id: 'qoder',
      title: 'Qoder',
      command,
      args: [],
      allowedCwdRoots: [],
      state: 'ready',
      liveSessions: [],
    }],
    probingModels: {},
    probeErrors: {},
    modelCatalogs: {
      qoder: {
        agentId: 'qoder',
        catalog: {
          model: {
            configId: 'model',
            name: 'Model',
            currentValue: 'auto',
            choices: [
              { value: 'auto', name: 'Auto · system · 0.3×' },
              { value: 'blank-desc', name: 'Fast · system · 0.6×', description: '   ' },
              { value: 'with-desc', name: 'Ultimate · system · 2×', description: 'Best quality' },
              { value: 'grouped', name: 'Efficient · system · 0.1×', group: 'Core', description: 'Core' },
              { value: 'Auto · system · 0.3×', name: 'Auto · system · 0.3×' },
            ],
          },
        },
        updatedAt: Date.now(),
      },
    },
  } as unknown as UiState

  return {
    getSnapshot: () => state,
    subscribe: () => () => undefined,
    label: (zh: string) => zh,
    loadCachedModels: vi.fn(async () => undefined),
    setExposedModels: vi.fn(async () => undefined),
  } as unknown as AcpStore
}

describe('ModelCatalogBlock qoder-agent-acp display formatting', () => {
  it('hides system and right-aligns multiplier using ui.agents fallback when currentConfig is missing', () => {
    const detected = {
      id: 'qoder',
      name: 'Qoder',
      detected: false,
      description: 'Qoder via qoder-agent-acp',
    } as DetectedAgentInfo

    const { container } = render(
      <ModelCatalogBlock
        agentId="qoder"
        detected={detected}
        acp={makeStore('C:\\bin\\qoder-agent-acp.cmd')}
        active
        exposed={undefined}
        onExposedChange={vi.fn()}
        autoDiscover={false}
        onAutoDiscoverChange={vi.fn()}
        nativeVisible={false}
        onNativeVisibleChange={vi.fn()}
        isDefault={false}
      />,
    )

    const rows = Array.from(container.querySelectorAll<HTMLElement>('.dwa-model-row'))
    expect(rows).toHaveLength(5)

    // Standard qoder row
    expect(rows[0]?.querySelector('.dwa-model-row-name')?.textContent).toBe('Auto')
    expect(rows[0]?.querySelector('.dwa-model-row-desc')?.textContent).toBe('0.3×')

    // Whitespace-only description does not suppress trailing multiplier or render blank desc
    expect(rows[1]?.querySelector('.dwa-model-row-name')?.textContent).toBe('Fast')
    expect(rows[1]?.querySelector('.dwa-model-row-desc')?.textContent).toBe('0.6×')

    // Real description keeps inline multiplier in name (system still hidden) and description on the right
    expect(rows[2]?.querySelector('.dwa-model-row-name')?.textContent).toBe('Ultimate · 2×')
    expect(rows[2]?.querySelector('.dwa-model-row-desc')?.textContent).toBe('Best quality')

    // Description equal to group is treated as no extra description, so multiplier moves right
    expect(rows[3]?.querySelector('.dwa-model-row-name')?.textContent).toBe('Core · Efficient')
    expect(rows[3]?.querySelector('.dwa-model-row-desc')?.textContent).toBe('0.1×')

    // value === name omits id span and still right-aligns multiplier
    expect(rows[4]?.querySelector('.dwa-model-row-name')?.textContent).toBe('Auto')
    expect(rows[4]?.querySelector('.dwa-model-row-value')).toBeNull()
    expect(rows[4]?.querySelector('.dwa-model-row-desc')?.textContent).toBe('0.3×')
  })

  it('keeps non-qoder-agent-acp labels verbatim', () => {
    const detected = {
      id: 'qoder',
      name: 'Qoder',
      detected: true,
      description: 'Qoder',
      currentConfig: { id: 'qoder', command: 'qodercli', args: [] },
    } as unknown as DetectedAgentInfo

    const { container } = render(
      <ModelCatalogBlock
        agentId="qoder"
        detected={detected}
        acp={makeStore('qodercli')}
        active
        exposed={undefined}
        onExposedChange={vi.fn()}
        autoDiscover={false}
        onAutoDiscoverChange={vi.fn()}
        nativeVisible={false}
        onNativeVisibleChange={vi.fn()}
        isDefault={false}
      />,
    )

    const firstRow = container.querySelector<HTMLElement>('.dwa-model-row')
    expect(firstRow?.querySelector('.dwa-model-row-name')?.textContent).toBe('Auto · system · 0.3×')
    expect(firstRow?.querySelector('.dwa-model-row-desc')).toBeNull()
  })
})
