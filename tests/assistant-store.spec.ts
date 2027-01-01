import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ASSISTANT_CUSTOM_NAME_MAX_CHARS,
  ASSISTANT_DISMISSALS_MAX,
  ASSISTANT_TERMINALS_MAX,
  DEFAULT_ASSISTANT_SETTINGS,
  applyAssistantSettingsPatch,
  assistantDisplayName,
  assistantLogoStyle,
  compareAssistantItems,
  computeAssistantBadge,
  normalizeAssistantSettings,
  validateAssistantSettingsPatch,
  type AssistantSessionItem,
} from '../src/protocol/assistant.ts'
import {
  AssistantBindingStore,
  AssistantStateStore,
  assistantGeneralWorkspaceDir,
  assistantWorkspaceDir,
  isSameDirectoryPath,
  type StoredAssistantBinding,
} from '../src/bridge/assistant-store.ts'
import { ASSISTANT_ACTIVITY_EVENTS_MAX } from '../src/protocol/assistant-activity.ts'

describe('assistant protocol helpers', () => {
  it('validates and applies settings patches including override clearing', () => {
    expect(validateAssistantSettingsPatch(null)).toEqual({ ok: false, message: 'settings patch must be an object' })
    expect(validateAssistantSettingsPatch({ floatingOrbEnabled: 'yes' }).ok).toBe(false)

    const parsed = validateAssistantSettingsPatch({
      floatingOrbEnabled: true,
      overrideAgentId: '  claude  ',
      overrideModel: 'model-a',
      overrideEffort: 'high',
      defaultDispatchWorkspaceId: 'ws-1',
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const updated = applyAssistantSettingsPatch(DEFAULT_ASSISTANT_SETTINGS, parsed.patch)
    expect(updated).toEqual({
      sidebarPanelEnabled: true,
      floatingOrbEnabled: true,
      overrideAgentId: 'claude',
      overrideModel: 'model-a',
      overrideEffort: 'high',
      defaultDispatchWorkspaceId: 'ws-1',
    })

    // Switching agents without re-supplying model/effort clears the stale pair.
    const switched = applyAssistantSettingsPatch(updated, { overrideAgentId: 'codex' })
    expect(switched.overrideAgentId).toBe('codex')
    expect(switched.overrideModel).toBeUndefined()
    expect(switched.overrideEffort).toBeUndefined()

    // Clearing agent clears model/effort as well.
    const cleared = applyAssistantSettingsPatch(updated, { overrideAgentId: null, defaultDispatchWorkspaceId: '   ' })
    expect(cleared.overrideAgentId).toBeUndefined()
    expect(cleared.overrideModel).toBeUndefined()
    expect(cleared.overrideEffort).toBeUndefined()
    expect(cleared.defaultDispatchWorkspaceId).toBeUndefined()

    // Fallback workspace ask-only flag is mutually exclusive with custom defaultDispatchWorkspaceId.
    expect(validateAssistantSettingsPatch({ dispatchFallbackAskOnly: 'yes' }).ok).toBe(false)
    const askParsed = validateAssistantSettingsPatch({ dispatchFallbackAskOnly: true })
    expect(askParsed.ok).toBe(true)
    if (!askParsed.ok) return
    const askOnly = applyAssistantSettingsPatch(updated, askParsed.patch)
    expect(askOnly.dispatchFallbackAskOnly).toBe(true)
    expect(askOnly.defaultDispatchWorkspaceId).toBeUndefined()
    const restoredCustom = applyAssistantSettingsPatch(askOnly, { defaultDispatchWorkspaceId: 'ws-2' })
    expect(restoredCustom.defaultDispatchWorkspaceId).toBe('ws-2')
    expect(restoredCustom.dispatchFallbackAskOnly).toBeUndefined()
    const backToGeneral = applyAssistantSettingsPatch(askOnly, { dispatchFallbackAskOnly: null })
    expect(backToGeneral.dispatchFallbackAskOnly).toBeUndefined()
    expect(backToGeneral.defaultDispatchWorkspaceId).toBeUndefined()
    expect(normalizeAssistantSettings({ defaultDispatchWorkspaceId: 'ws-1', dispatchFallbackAskOnly: true })).toEqual({
      sidebarPanelEnabled: true,
      floatingOrbEnabled: false,
      defaultDispatchWorkspaceId: 'ws-1',
    })
    expect(normalizeAssistantSettings({ dispatchFallbackAskOnly: true }).dispatchFallbackAskOnly).toBe(true)
    expect(assistantGeneralWorkspaceDir('/tmp/home')).toContain('general')
    expect(assistantGeneralWorkspaceDir('/tmp/home')).not.toBe(assistantWorkspaceDir('/tmp/home'))
    expect(isSameDirectoryPath(join(tmpdir(), 'general'), `${join(tmpdir(), 'general')}/`)).toBe(true)
  })

  it('validates, normalizes, and clears customName while falling back to NTR Assistant', () => {
    const label = (zh: string, _en: string) => zh
    expect(assistantDisplayName(undefined, label)).toBe('NTR 助理')
    expect(assistantDisplayName({ customName: '   ' }, label)).toBe('NTR 助理')
    expect(assistantDisplayName({ customName: '  小鲸鱼  ' }, label)).toBe('小鲸鱼')
    expect(assistantDisplayName(undefined, (_zh, en) => en)).toBe('NTR Assistant')

    expect(validateAssistantSettingsPatch({ customName: 123 }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ customName: 'line1\nline2' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ customName: 'bad\u0000name' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ customName: 'line1\u2028line2' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ customName: 'a'.repeat(ASSISTANT_CUSTOM_NAME_MAX_CHARS + 1) }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ customName: 'a'.repeat(ASSISTANT_CUSTOM_NAME_MAX_CHARS * 4 + 1) }).ok).toBe(false)

    const valid = validateAssistantSettingsPatch({ customName: '  NTR  小助手  ' })
    expect(valid).toEqual({ ok: true, patch: { customName: '  NTR  小助手  ' } })
    if (!valid.ok) return

    const applied = applyAssistantSettingsPatch(DEFAULT_ASSISTANT_SETTINGS, valid.patch)
    expect(applied.customName).toBe('NTR 小助手')

    expect(applyAssistantSettingsPatch(applied, { customName: '   ' }).customName).toBeUndefined()
    expect(applyAssistantSettingsPatch(applied, { customName: null }).customName).toBeUndefined()

    const normalized = normalizeAssistantSettings({
      customName: `  ${'x'.repeat(ASSISTANT_CUSTOM_NAME_MAX_CHARS + 10)}  `,
    })
    expect(normalized.customName).toBe('x'.repeat(ASSISTANT_CUSTOM_NAME_MAX_CHARS))

    // Truncating at code-point boundaries never splits a trailing emoji into a lone surrogate.
    const emojiNormalized = normalizeAssistantSettings({
      customName: `${'a'.repeat(ASSISTANT_CUSTOM_NAME_MAX_CHARS - 1)}🚀extra`,
    })
    expect(emojiNormalized.customName).toBe(`${'a'.repeat(ASSISTANT_CUSTOM_NAME_MAX_CHARS - 1)}🚀`)

    // Control characters and Unicode line separators in persisted files are collapsed.
    const ctrlNormalized = normalizeAssistantSettings({ customName: 'NTR\u0007\u2028助手' })
    expect(ctrlNormalized.customName).toBe('NTR 助手')

    // Full disk persistence roundtrip via AssistantStateStore.
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-custom-name-'))
    try {
      const store = new AssistantStateStore(join(dir, 'assistant-state.json'))
      expect(store.updateSettings({ customName: '值班管家' }).ok).toBe(true)
      expect(store.getSettings().customName).toBe('值班管家')
      expect(store.updateSettings({ customName: null }).ok).toBe(true)
      expect(store.getSettings().customName).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates, normalizes, and persists logoStyle defaulting to animated', () => {
    expect(assistantLogoStyle(undefined)).toBe('animated')
    expect(assistantLogoStyle({ logoStyle: 'minimal' })).toBe('minimal')
    expect(validateAssistantSettingsPatch({ logoStyle: 'rainbow' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ logoStyle: 123 }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ logoStyle: '' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ logoStyle: 'MINIMAL' }).ok).toBe(false)
    expect(validateAssistantSettingsPatch({ logoStyle: 'minimal' })).toEqual({ ok: true, patch: { logoStyle: 'minimal' } })
    expect(validateAssistantSettingsPatch({ logoStyle: 'animated' })).toEqual({ ok: true, patch: { logoStyle: 'animated' } })
    expect(validateAssistantSettingsPatch({ logoStyle: null })).toEqual({ ok: true, patch: { logoStyle: null } })

    const minimal = applyAssistantSettingsPatch(DEFAULT_ASSISTANT_SETTINGS, { logoStyle: 'minimal' })
    expect(minimal.logoStyle).toBe('minimal')
    expect(applyAssistantSettingsPatch(minimal, { logoStyle: 'animated' }).logoStyle).toBeUndefined()
    expect(applyAssistantSettingsPatch(minimal, { logoStyle: null }).logoStyle).toBeUndefined()

    expect(normalizeAssistantSettings({ logoStyle: 'minimal' }).logoStyle).toBe('minimal')
    expect(normalizeAssistantSettings({ logoStyle: 'animated' }).logoStyle).toBeUndefined()
    expect(normalizeAssistantSettings({ logoStyle: 'invalid' }).logoStyle).toBeUndefined()
    expect(normalizeAssistantSettings({ logoStyle: 'MINIMAL' }).logoStyle).toBeUndefined()

    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-logo-style-'))
    try {
      const stateFile = join(dir, 'assistant-state.json')
      const store = new AssistantStateStore(stateFile)
      expect(store.updateSettings({ logoStyle: 'minimal' }).ok).toBe(true)
      expect(store.getSettings().logoStyle).toBe('minimal')
      expect(store.updateSettings({ logoStyle: 'animated' }).ok).toBe(true)
      expect(store.getSettings().logoStyle).toBeUndefined()
      const persisted = JSON.parse(readFileSync(stateFile, 'utf-8')) as { settings: Record<string, unknown> }
      expect('logoStyle' in persisted.settings).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('orders sessions and computes badge priority strictly', () => {
    const mk = (overrides: Partial<AssistantSessionItem>): AssistantSessionItem => ({
      sessionId: 's',
      source: 'acp',
      kind: 'chat',
      title: 't',
      status: 'idle',
      updatedAt: 100,
      unread: false,
      canDecideInline: false,
      archived: false,
      ...overrides,
    })

    const items: AssistantSessionItem[] = [
      mk({ sessionId: 'archived', status: 'attention', archived: true, updatedAt: 999 }),
      mk({ sessionId: 'idle', status: 'idle', updatedAt: 500 }),
      mk({ sessionId: 'read-done', status: 'finished', unread: false, updatedAt: 600 }),
      mk({ sessionId: 'unread-done', status: 'finished', unread: true, updatedAt: 200 }),
      mk({ sessionId: 'running', status: 'running', updatedAt: 150 }),
      mk({ sessionId: 'attention', status: 'attention', unread: true, updatedAt: 100 }),
    ]

    expect(items.slice().sort(compareAssistantItems).map(i => i.sessionId)).toEqual([
      'attention',
      'running',
      'unread-done',
      'read-done',
      'idle',
      'archived',
    ])

    // Ordinary sessions (attention included) never light up the assistant badge.
    expect(computeAssistantBadge(items)).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })
    expect(computeAssistantBadge([mk({ sessionId: 'other', status: 'attention', unread: true }), mk({ sessionId: 'other-run', status: 'running' })])).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'none',
      count: 0,
    })

    // Only explicitly assistantTracked items count, including their attention state.
    const trackedItems = items.map(item =>
      item.sessionId === 'running' || item.sessionId === 'unread-done' || item.sessionId === 'attention'
        ? { ...item, assistantTracked: true }
        : item,
    )
    expect(computeAssistantBadge(trackedItems)).toEqual({
      attention: 1,
      failedUnread: 0,
      finishedUnread: 1,
      running: 1,
      tone: 'attention',
      count: 1,
    })
    expect(computeAssistantBadge([mk({ sessionId: 'task-1', status: 'failed', unread: true, assistantTracked: true }), mk({ sessionId: 'task-2', status: 'running', assistantTracked: true })])).toEqual({
      attention: 0,
      failedUnread: 1,
      finishedUnread: 0,
      running: 1,
      tone: 'failed',
      count: 1,
    })
    expect(computeAssistantBadge([mk({ sessionId: 'task-1', status: 'finished', unread: true, assistantTracked: true })])).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 1,
      running: 0,
      tone: 'finished',
      count: 1,
    })
    expect(computeAssistantBadge([mk({ sessionId: 'task-2', status: 'running', assistantTracked: true })])).toEqual({
      attention: 0,
      failedUnread: 0,
      finishedUnread: 0,
      running: 1,
      tone: 'running',
      count: 0,
    })
    expect(computeAssistantBadge([mk({ sessionId: 'task-1', status: 'finished', unread: true, archived: true, assistantTracked: true })]).tone).toBe('none')
    expect(computeAssistantBadge([mk({ status: 'idle' })]).tone).toBe('none')
    // Attention counts pending requests (not sessions) so the badge matches the
    // panel's activity count when one tracked session holds several asks.
    expect(computeAssistantBadge([
      mk({
        sessionId: 'task-many',
        status: 'attention',
        unread: true,
        assistantTracked: true,
        pendingRequestIds: ['ask-1', 'ask-2'],
      }),
    ])).toEqual({
      attention: 2,
      failedUnread: 0,
      finishedUnread: 0,
      running: 0,
      tone: 'attention',
      count: 2,
    })
  })
})

describe('assistant durable stores', () => {
  let dir: string
  let prevStateDir: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-assistant-store-'))
    prevStateDir = process.env.DSH_NTR_STATE_DIR
    process.env.DSH_NTR_STATE_DIR = dir
  })

  afterEach(() => {
    if (prevStateDir === undefined) delete process.env.DSH_NTR_STATE_DIR
    else process.env.DSH_NTR_STATE_DIR = prevStateDir
    rmSync(dir, { recursive: true, force: true })
  })

  it('anchors assistant workspace under DSH_NTR_STATE_DIR/workspaces/assistant', () => {
    expect(assistantWorkspaceDir()).toBe(join(dir, 'workspaces', 'assistant'))
  })

  it('persists, deletes, and fail-closes binding ownership inspection', () => {
    const file = join(dir, 'assistant-bindings.json')
    const store = new AssistantBindingStore(file)
    expect(store.get()).toBeUndefined()
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('none')

    const binding: StoredAssistantBinding = {
      sessionId: 'host-1',
      acpSessionId: 'acp-1',
      agentId: 'a1',
      model: 'm1',
      effort: null,
      cwd: assistantWorkspaceDir(),
      fingerprint: 'fp-1',
      updatedAt: 1234,
    }
    expect(store.save(binding)).toEqual({ ok: true })
    expect(store.get()).toEqual(binding)
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('owned')
    expect(store.inspectByAcpSessionId('a1', 'other')).toBe('none')

    expect(store.delete()).toEqual({ ok: true })
    expect(store.get()).toBeUndefined()
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('none')

    // Corrupt JSON must fail-closed as 'unverified'.
    writeFileSync(file, '{not-json', 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('unverified')

    // Wrong version also fails closed.
    writeFileSync(file, JSON.stringify({ version: 99, binding }), 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('unverified')

    // Missing `binding` key or malformed non-matching object also fails closed.
    writeFileSync(file, JSON.stringify({ version: 1 }), 'utf-8')
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('unverified')
    writeFileSync(file, JSON.stringify({ version: 1, binding: { agentId: 123 } }), 'utf-8')
    expect(store.inspectByAcpSessionId('a1', 'acp-1')).toBe('unverified')
  })

  it('refuses destructive writes over corrupt or newer-version state and preserves surviving dismissal cursors', () => {
    const file = join(dir, 'assistant-state.json')
    const store = new AssistantStateStore(file)

    // Seed an older terminal record + its dismissal cursor.
    expect(store.recordTerminal({ sessionId: 'old-term', source: 'acp', status: 'finished', updatedAt: 1 })).toEqual({ ok: true })
    expect(store.dismiss('old-term', 1)).toEqual({ ok: true })

    // Invalid NaN terminal write must not poison the record.
    expect(store.recordTerminal({ sessionId: 'old-term', source: 'acp', status: 'failed', updatedAt: Number.NaN })).toEqual({ ok: true })
    expect(store.load().terminals['old-term']?.updatedAt).toBe(1)

    // Flooding orphaned dismissals must evict orphans before old-term's cursor.
    const orphans = Array.from({ length: ASSISTANT_DISMISSALS_MAX + 5 }, (_, i) => ({
      sessionId: `orphan-${String(i)}`,
      cursorAt: 1000 + i,
    }))
    expect(store.dismissMany(orphans)).toEqual({ ok: true })
    const afterFlood = store.load().dismissals
    expect(Object.keys(afterFlood)).toHaveLength(ASSISTANT_DISMISSALS_MAX)
    expect(afterFlood['old-term']?.cursorAt).toBe(1)

    // Corrupt file must stay untouched on automatic or user writes.
    const corrupt = '{corrupt'
    writeFileSync(file, corrupt, 'utf-8')
    expect(store.updateSettings({ floatingOrbEnabled: true }).ok).toBe(false)
    expect(store.recordTerminal({ sessionId: 'x', source: 'acp', status: 'finished', updatedAt: 5 }).ok).toBe(false)
    expect(readFileSync(file, 'utf-8')).toBe(corrupt)

    // Newer schema version must also stay untouched.
    const future = JSON.stringify({ version: 99, settings: { floatingOrbEnabled: true }, terminals: {}, dismissals: {} })
    writeFileSync(file, future, 'utf-8')
    expect(store.dismiss('x', 5).ok).toBe(false)
    expect(readFileSync(file, 'utf-8')).toBe(future)
  })

  it('persists settings strictly, caps terminals/dismissals by recency, and reports write errors', () => {
    const file = join(dir, 'assistant-state.json')
    const store = new AssistantStateStore(file)
    expect(store.load()).toEqual({
      settings: DEFAULT_ASSISTANT_SETTINGS,
      terminals: {},
      dismissals: {},
      approvedSessions: {},
      activityEvents: [],
    })

    const saved = store.updateSettings({ floatingOrbEnabled: true, overrideAgentId: 'a1', overrideModel: 'm1' })
    expect(saved.ok).toBe(true)
    expect(store.getSettings().floatingOrbEnabled).toBe(true)
    expect(store.getSettings().overrideModel).toBe('m1')

    expect(store.recordTerminal({ sessionId: 's1', source: 'acp', status: 'finished', updatedAt: 200, summary: 'done' })).toEqual({ ok: true })
    // Older terminal event must not regress newer record.
    expect(store.recordTerminal({ sessionId: 's1', source: 'acp', status: 'failed', updatedAt: 100, summary: 'stale' })).toEqual({ ok: true })
    expect(store.load().terminals.s1?.status).toBe('finished')

    expect(store.dismiss('s1', 300)).toEqual({ ok: true })
    expect(store.dismiss('s1', 100)).toEqual({ ok: true })
    expect(store.load().dismissals.s1?.cursorAt).toBe(300)

    const manyDismissals = Array.from({ length: ASSISTANT_DISMISSALS_MAX + 5 }, (_, i) => ({
      sessionId: `d-${String(i)}`,
      cursorAt: i + 1,
    }))
    expect(store.dismissMany(manyDismissals)).toEqual({ ok: true })
    const loadedDismissals = store.load().dismissals
    expect(Object.keys(loadedDismissals)).toHaveLength(ASSISTANT_DISMISSALS_MAX)
    expect(loadedDismissals['d-0']).toBeUndefined()
    expect(loadedDismissals[`d-${String(ASSISTANT_DISMISSALS_MAX + 4)}`]?.cursorAt).toBe(ASSISTANT_DISMISSALS_MAX + 5)

    // Pre-populate over cap on disk to verify read-side pruning too.
    const overTerminals: Record<string, unknown> = {}
    for (let i = 0; i < ASSISTANT_TERMINALS_MAX + 3; i++) {
      overTerminals[`t-${String(i)}`] = { sessionId: `t-${String(i)}`, source: 'native', status: 'failed', updatedAt: i + 1 }
    }
    writeFileSync(file, JSON.stringify({ version: 1, settings: DEFAULT_ASSISTANT_SETTINGS, terminals: overTerminals, dismissals: {} }), 'utf-8')
    const pruned = store.load().terminals
    expect(Object.keys(pruned)).toHaveLength(ASSISTANT_TERMINALS_MAX)
    expect(pruned['t-0']).toBeUndefined()
    expect(pruned[`t-${String(ASSISTANT_TERMINALS_MAX + 2)}`]).toBeDefined()

    // Write failure surfaces as persist_failed instead of succeeding silently.
    const badPath = join(dir, 'as-file-blocker')
    writeFileSync(badPath, 'not-a-dir', 'utf-8')
    const badStore = new AssistantStateStore(join(badPath, 'assistant-state.json'))
    const failed = badStore.updateSettings({ floatingOrbEnabled: true })
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toBe('persist_failed')

    // Confirm raw file is readable valid JSON.
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { version: number }
    expect(raw.version).toBe(1)
  })

  it('emits a deduplicated warning when assistant-bindings.json is corrupt or unsupported', () => {
    const warnings: string[] = []
    const file = join(dir, 'corrupt-bindings.json')
    const store = new AssistantBindingStore(file, msg => { warnings.push(msg) })

    // Missing file and explicit null binding stay quiet.
    expect(store.get()).toBeUndefined()
    writeFileSync(file, JSON.stringify({ version: 1, binding: null }), 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(warnings).toHaveLength(0)

    writeFileSync(file, '{not-json', 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(store.get()).toBeUndefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('corrupt')

    writeFileSync(file, JSON.stringify({ version: 99, binding: null }), 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain('unsupported')

    writeFileSync(file, JSON.stringify({ version: 1, binding: { agentId: 123 } }), 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(warnings).toHaveLength(3)
    expect(warnings[2]).toContain('invalid')

    // Valid binding resets the deduplication latch so a later corruption warns again.
    expect(store.save({
      sessionId: 'host-1',
      acpSessionId: 'acp-1',
      agentId: 'a1',
      model: null,
      effort: null,
      cwd: assistantWorkspaceDir(),
      fingerprint: 'fp-1',
      updatedAt: 1000,
    })).toEqual({ ok: true })
    expect(store.get()?.sessionId).toBe('host-1')
    writeFileSync(file, '{not-json', 'utf-8')
    expect(store.get()).toBeUndefined()
    expect(warnings).toHaveLength(4)

    // Non-ENOENT read error (e.g. pointing at a directory) also warns once.
    const dirWarnings: string[] = []
    const dirStore = new AssistantBindingStore(dir, msg => { dirWarnings.push(msg) })
    expect(dirStore.get()).toBeUndefined()
    expect(dirStore.get()).toBeUndefined()
    expect(dirWarnings).toHaveLength(1)
    expect(dirWarnings[0]).toContain('unable to read bindings file')
  })

  it('emits a deduplicated warning when assistant-state.json is corrupt or unsupported', () => {
    const warnings: string[] = []
    const file = join(dir, 'corrupt-state.json')
    writeFileSync(file, '{not-json', 'utf-8')
    const store = new AssistantStateStore(file, msg => { warnings.push(msg) })
    store.load()
    store.load()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('corrupt')

    writeFileSync(file, JSON.stringify({ version: 99, settings: DEFAULT_ASSISTANT_SETTINGS, terminals: {}, dismissals: {} }), 'utf-8')
    store.load()
    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain('unsupported')

    // Valid load resets the deduplication latch so a subsequent corruption warns again.
    writeFileSync(file, JSON.stringify({ version: 1, settings: DEFAULT_ASSISTANT_SETTINGS, terminals: {}, dismissals: {} }), 'utf-8')
    store.load()
    writeFileSync(file, JSON.stringify({ version: 99, settings: DEFAULT_ASSISTANT_SETTINGS, terminals: {}, dismissals: {} }), 'utf-8')
    store.load()
    expect(warnings).toHaveLength(3)
  })

  it('persists a bounded activity log, dedupes ids, and ignores invalid persisted rows', () => {
    const file = join(dir, 'assistant-state.json')
    const store = new AssistantStateStore(file)
    const first = store.appendActivityEvent({ kind: 'task-dispatched', at: 10, taskId: 't1', title: 'Build' })
    expect(first).toMatchObject({ kind: 'task-dispatched', at: 10, taskId: 't1', title: 'Build' })
    expect(first?.id).toMatch(/^evt-/)
    expect(store.listActivityEvents().map(event => event.id)).toEqual([first?.id])

    // Survives reload from disk.
    const reloaded = new AssistantStateStore(file)
    expect(reloaded.listActivityEvents()).toEqual([first])

    // Duplicate id does not grow the log.
    const duplicate = reloaded.appendActivityEvent({
      id: first!.id,
      kind: 'task-dispatched',
      at: 10,
      taskId: 't1',
      title: 'Build',
    })
    expect(duplicate?.id).toBe(first?.id)
    expect(reloaded.listActivityEvents()).toHaveLength(1)

    // Bounded by ASSISTANT_ACTIVITY_EVENTS_MAX, newest first.
    for (let i = 0; i < ASSISTANT_ACTIVITY_EVENTS_MAX + 3; i++) {
      reloaded.appendActivityEvent({ id: `e${String(i)}`, kind: 'memory-updated', at: 100 + i, scope: 'global' })
    }
    const bounded = reloaded.listActivityEvents()
    expect(bounded).toHaveLength(ASSISTANT_ACTIVITY_EVENTS_MAX)
    expect(bounded[0]?.id).toBe(`e${String(ASSISTANT_ACTIVITY_EVENTS_MAX + 2)}`)
    expect(bounded.some(event => event.id === 'e0')).toBe(false)

    // Invalid persisted rows are dropped on load.
    writeFileSync(file, JSON.stringify({
      version: 1,
      settings: DEFAULT_ASSISTANT_SETTINGS,
      terminals: {},
      dismissals: {},
      activityEvents: [
        { id: 'ok', kind: 'summary-updated', at: 5, turns: 2 },
        { id: 'bad', kind: 'nope', at: 1 },
        42,
      ],
    }), 'utf-8')
    expect(new AssistantStateStore(file).listActivityEvents()).toEqual([
      { id: 'ok', kind: 'summary-updated', at: 5, turns: 2 },
    ])

    // Unwritable state path returns undefined instead of throwing.
    const blocker = join(dir, 'state-blocker')
    writeFileSync(blocker, 'x', 'utf-8')
    const unwritable = new AssistantStateStore(join(blocker, 'assistant-state.json'))
    expect(unwritable.appendActivityEvent({ kind: 'memory-updated', at: 1 })).toBeUndefined()
  })
})
