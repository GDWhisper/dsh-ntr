/**
 * Shared fake `AcpStore` factory for the personal-assistant UI specs. Kept
 * beside both suites so the badge/relay cases and the panel cases read the
 * same fixture without duplicating it.
 */
import { vi } from 'vitest'
import { type AcpStore, type UiState } from '../src/client/store.ts'
import { createInitialUiState } from '../src/client/store/state.ts'
import type { AssistantSnapshot } from '../src/protocol/assistant.ts'

export function makeFakeStore(uiOverrides: Partial<UiState>, assistantOverrides?: Partial<AssistantSnapshot>) {
  const snapshot: AssistantSnapshot = {
    settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
    binding: { state: 'ready', agentId: 'a1', cwd: '/tmp/assistant' },
    items: [],
    badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
    generatedAt: 1000,
    messages: [],
    assistantPermissions: [],
    workspaces: [{ id: 'ws-1', title: 'Main Repo', path: '/repo/main' }],
    tasks: [],
    ...assistantOverrides,
  }
  const ui: UiState = {
    ...createInitialUiState(),
    assistant: snapshot,
    ...uiOverrides,
  }
  const listeners = new Set<() => void>()
  const acp = {
    label: (zh: string) => zh,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    getSnapshot: () => ui,
    respondPermission: vi.fn(async () => {}),
    respondElicitation: vi.fn(async () => {}),
    assistant: {
      refresh: vi.fn(async () => {}),
      sendPrompt: vi.fn(async () => ({ ok: true as const })),
      cancel: vi.fn(async () => {}),
      reset: vi.fn(async () => true),
      dismiss: vi.fn(async () => {}),
      clearResults: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => true),
      decideSendApproval: vi.fn(async () => ({ ok: true as const })),
      followUpTask: vi.fn(async () => ({ ok: true as const })),
      stopTask: vi.fn(async () => ({ ok: true as const })),
    },
  }
  return { acp: acp as unknown as AcpStore, ui, mocks: acp }
}
