/**
 * Browser-half pure helpers: the ACP route codec and the ACP view's diff.
 *
 * Both are logic with no DOM and no host: the codec must stay byte-identical to
 * the host's `splitAdapterModelId` (the one deliberate duplicate — see
 * src/client/acp-ui.tsx), and the diff renderer is what turns an ACP `diff`
 * payload into the only reviewable form the chat plane cannot show.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { ACP_PRESET_ID, acpModeFromPresetEvent, formatCommandLine, isAbsolutePathLike, placeMenu, rowAgentPreset, splitAcpModelId, splitCommandLine, stagedIsAcpMode, stagedSessionOf, tokenizeCommandLine } from '../src/client/acp-ui.tsx'
import { agentLockPhaseOf, FORM_MS, playAgentLockAnim, SHATTER_MS } from '../src/client/agent-lock-anim.ts'
import { branchIconOf, resolveHostFork } from '../src/client/branch-action.tsx'
import { acpEmptyCopy, boundAgentOf, diffRows, historyAwaitsReplay, isNewFileDiff } from '../src/client/acp-view.tsx'
import { agentModeVisible } from '../src/client/composer-mode.tsx'
import { acpMeterUsage, compactTokenCount, contextOccupancy } from '../src/client/context-meter.tsx'
import { agentTestHint, approvalDeadlineFacts, DEADLINE_MIN_WAIT_MS, deadlineSliderIndex, deadlineValueFor } from '../src/client/panel.tsx'
import { boundedDetailEntry, deadlineRemainingLabel, PERMISSION_DEADLINE_EXPIRED, permissionsForSession, subagentToolCallId, SUBAGENT_RAW_MAX, usageFromUpdate } from '../src/client/store.ts'
import type { PendingPermission } from '../src/client/store.ts'
import { ACP_TOOL_RAW_MAX, APPROVAL_DEADLINE_MIN_WAIT_MS, boundSubagentDetailEntry, isAbsolutePath, splitAdapterModelId, splitCommandLine as hostSplitCommandLine, subagentToolCallId as hostSubagentToolCallId, tokenizeCommandLine as hostTokenizeCommandLine } from '../src/impl.ts'
import type { AgentTestResult, AgentView } from '../src/protocol.ts'

describe('splitAcpModelId', () => {
  const samples = [
    'pi',
    'pi@claude-sonnet-4',
    'pi@vendor/model:free',
    'codebuddy@hy3',
    'a.b-c_d@x@y',
    '',
    '@leading',
    'no-choice@',
  ]

  it('stays identical to the host codec it mirrors', () => {
    for (const model of samples) {
      expect(splitAcpModelId(model)).toEqual(splitAdapterModelId(model))
    }
  })

  it('splits on the first @ so a choice may contain one', () => {
    expect(splitAcpModelId('pi@a@b')).toEqual({ agentId: 'pi', choice: 'a@b' })
    expect(splitAcpModelId('pi')).toEqual({ agentId: 'pi' })
  })
})

describe('isAbsolutePathLike', () => {
  const samples = [
    '/work',
    '/work/sub',
    'C:\\work',
    'C:/work',
    'c:/work/sub',
    '\\\\srv\\share',
    '//srv/share',
    '\\\\?\\C:\\x',
    'C:relative',
    'relative',
    'foo\\bar',
    '',
    'C:',
    '/',
    '.',
  ]

  it('agrees with the host isAbsolutePath it mirrors on every sample', () => {
    for (const sample of samples) {
      expect(isAbsolutePathLike(sample)).toBe(isAbsolutePath(sample))
    }
  })

  it('accepts POSIX, drive, and UNC forms and rejects drive-relative or plain-relative ones', () => {
    expect(isAbsolutePathLike('/work')).toBe(true)
    expect(isAbsolutePathLike('C:\\work')).toBe(true)
    expect(isAbsolutePathLike('//srv/share')).toBe(true)
    expect(isAbsolutePathLike('C:work')).toBe(false)
    expect(isAbsolutePathLike('relative')).toBe(false)
    // Extended-length/verbatim: the host's workspace guard cannot interpret it,
    // so the form must not bless a cwd that could never resolve.
    expect(isAbsolutePathLike('\\\\?\\C:\\x')).toBe(false)
    expect(isAbsolutePathLike('//?/C:/x')).toBe(false)
  })
})

/**
 * The subagent detail primitives are deliberate browser ⇄ host hand copies
 * (the browser half must not import the Node half): the `acp:` child-id codec
 * and the per-frame raw bounder. These samples pin the two halves together —
 * a drift would bound live frames differently from the host's history read.
 */
describe('subagent detail primitives (browser ⇄ host hand copy)', () => {
  it('decodes the acp: child id identically on both halves', () => {
    for (const sample of ['acp:call-1', 'acp:', 'acp:a:b', '', 'call-1', 'ACP:x', 'acp: ', 'x-acp:y']) {
      expect(subagentToolCallId(sample)).toBe(hostSubagentToolCallId(sample))
    }
  })

  it('keeps the same raw payload budget as the host', () => {
    expect(SUBAGENT_RAW_MAX).toBe(ACP_TOOL_RAW_MAX)
  })

  it('bounds one live frame exactly like the host bounder (plus the liveSeq mark)', () => {
    const circular: Record<string, unknown> = { sessionUpdate: 'plan' }
    circular.self = circular
    const samples: unknown[] = [
      undefined,
      'plain text',
      42,
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
      { sessionUpdate: 'tool_call_update', content: 'x'.repeat(SUBAGENT_RAW_MAX + 10) },
      { sessionUpdate: 'tool_call_update', content: 'y'.repeat(SUBAGENT_RAW_MAX) },
      circular,
    ]
    for (const update of samples) {
      expect(boundedDetailEntry(7, update, 3)).toEqual({ ...boundSubagentDetailEntry(7, update), liveSeq: 3 })
    }
  })
})

/**
 * The connection form's 命令 field is ONE command line, and the panel parses it
 * to show "程序 / 参数" before saving. The host re-parses the same string in
 * `validateAgentDef`, so a preview that disagrees with the host would be worse
 * than no preview — the samples below are the shared truth.
 */
describe('command-line parsing (browser ⇄ host hand copy)', () => {
  const samples = [
    'codebuddy --acp',
    'omp',
    'pi-acp',
    'npx -y @tencent-ai/codebuddy-code --acp',
    '  omp   acp  ',
    '"C:\\Program Files\\nodejs\\node.exe" --acp',
    "'my agent' --flag value",
    'cmd /c "a b"',
    'say "\\"hi\\""',
    'a "" b',
    '""',
    '"',
    'has space',
    '',
    '   ',
  ]

  it('splits and tokenizes exactly like the host implementation it mirrors', () => {
    for (const sample of samples) {
      expect(splitCommandLine(sample)).toEqual(hostSplitCommandLine(sample))
      expect(tokenizeCommandLine(sample)).toEqual(hostTokenizeCommandLine(sample))
    }
  })

  it('round-trips a stored def through the field, quoting only what needs it', () => {
    expect(formatCommandLine('codebuddy', ['--acp'])).toBe('codebuddy --acp')
    expect(splitCommandLine(formatCommandLine('C:\\Program Files\\x.exe', ['a b']))).toEqual({
      command: 'C:\\Program Files\\x.exe',
      args: ['a b'],
    })
    expect(splitCommandLine(formatCommandLine('omp', ['acp']))).toEqual({ command: 'omp', args: ['acp'] })
  })
})

describe('acpModeFromPresetEvent (the live preset frame)', () => {
  // The `agent-preset/selected` frame is `[sessionId, agentPreset]` and is the
  // ONLY race-free signal: the host's session-log cold read triggered from that
  // same frame still folds the PREVIOUS preset, which is what made the model
  // seat lag one switch behind until a page reload.
  it('takes the verdict off the frame’s own preset field', () => {
    expect(acpModeFromPresetEvent(ACP_PRESET_ID)).toBe(true)
    expect(acpModeFromPresetEvent('standard')).toBe(false)
    expect(acpModeFromPresetEvent('ptc')).toBe(false)
  })

  it('reads a missing or malformed field as "not ACP", never "definitely ACP"', () => {
    expect(acpModeFromPresetEvent(undefined)).toBe(false)
    expect(acpModeFromPresetEvent(null)).toBe(false)
    expect(acpModeFromPresetEvent('')).toBe(false)
    expect(acpModeFromPresetEvent(42)).toBe(false)
    expect(acpModeFromPresetEvent({ agentPreset: ACP_PRESET_ID })).toBe(false)
  })
})

describe('stagedIsAcpMode (does the staged conversation run the ACP preset)', () => {
  const row = (agentPreset?: string): { agentPreset?: string } => (agentPreset === undefined ? {} : { agentPreset })

  it('answers true only for an ACP-preset session', () => {
    const byId = { a: row(ACP_PRESET_ID), b: row('standard'), c: row() }
    expect(stagedIsAcpMode({ current: 'a', byId })).toBe(true)
    expect(stagedIsAcpMode({ current: 'b', byId })).toBe(false)
    // No preset recorded (a deployment without presets) is not ACP mode.
    expect(stagedIsAcpMode({ current: 'c', byId })).toBe(false)
  })

  it('fails open for everything it cannot read', () => {
    expect(stagedIsAcpMode(undefined)).toBe(false)
    expect(stagedIsAcpMode({})).toBe(false)
    expect(stagedIsAcpMode({ current: 'gone', byId: {} })).toBe(false)
    expect(stagedIsAcpMode({ current: 'a', byId: {} })).toBe(false)
    // An old-runtime addressed subagent route is not a conversation this plugin drives.
    expect(stagedIsAcpMode({ current: 'a', byId: { a: row(ACP_PRESET_ID) }, currentAddress: { parent: 'p' } })).toBe(false)
  })

  it('falls back to the host-side report when the session row carries no preset', () => {
    // Older client runtimes ship session rows without `agentPreset` at all
    // (observed on DSH 0.1.5-rc.2: every row undefined) — there the plugin's
    // own host report is the only fact source.
    const silentRow = { a: row() }
    const verdicts: Record<string, boolean | undefined> = { a: true, b: false }
    const ask = (sessionId: string): boolean | undefined => verdicts[sessionId]
    expect(stagedIsAcpMode({ current: 'a', byId: silentRow }, ask)).toBe(true)
    expect(stagedIsAcpMode({ current: 'b', byId: silentRow }, ask)).toBe(false)
    // No verdict held yet (ask still in flight, or an older host half): the
    // fallback reads as "not ACP" — the allowed failure mode.
    expect(stagedIsAcpMode({ current: 'x', byId: silentRow }, ask)).toBe(false)
    expect(stagedIsAcpMode({ current: 'a', byId: silentRow })).toBe(false)
  })

  it('lets an explicit non-ACP row win over the host-side report', () => {
    // The runtime row is the fresher fold (it tracks `agent-preset/selected`);
    // a stale host verdict must not override a row that names another preset.
    const verdicts = (): boolean | undefined => true
    expect(stagedIsAcpMode({ current: 'b', byId: { b: row('standard') } }, verdicts)).toBe(false)
    expect(stagedIsAcpMode({ current: 'b', byId: { b: row(ACP_PRESET_ID) } }, verdicts)).toBe(true)
  })

  it('derives the staged session from the rc.2 list shape (no `current` field)', () => {
    // DSH 0.1.7-rc.2's session controller ships `{ ids, byId, phase }` rows of
    // `{ id, retainedBy, projectionValues, origin }` — the staged session is
    // the row whose main-view retain count is positive, and the preset rides
    // `projectionValues.agentPreset` (verified against the shipped
    // dsh-api-session-controller; the old top-level fields do not exist).
    const rc2Row = (agentPreset?: string, extra: Record<string, unknown> = {}) => ({
      id: 'r1',
      retainedBy: { mainView: 1 },
      ...(agentPreset === undefined ? {} : { projectionValues: { agentPreset } }),
      ...extra,
    })
    expect(stagedIsAcpMode({ byId: { r1: rc2Row(ACP_PRESET_ID) } })).toBe(true)
    expect(stagedIsAcpMode({ byId: { r1: rc2Row('standard') } })).toBe(false)
    // Row silent (projections not folded yet): the host-side fallback answers.
    const ask = (id: string): boolean | undefined => (id === 'r1' ? true : undefined)
    expect(stagedIsAcpMode({ byId: { r1: rc2Row() } }, ask)).toBe(true)
    expect(stagedIsAcpMode({ byId: { r1: rc2Row() } })).toBe(false)
    // No row holds the main view (boot, or the list has not loaded): stand down.
    expect(stagedIsAcpMode({ byId: { r1: rc2Row(ACP_PRESET_ID, { retainedBy: {} }) } })).toBe(false)
    expect(stagedIsAcpMode({ byId: {} })).toBe(false)
    // An rc.2 `origin: 'subagent'` row is a real child conversation: an NTR
    // local child (ACP preset) takes the ACP evidence, while a non-ACP child
    // stays native.
    expect(stagedIsAcpMode({ byId: { r1: rc2Row(ACP_PRESET_ID, { origin: 'subagent' }) } })).toBe(true)
    expect(stagedIsAcpMode({ byId: { r1: rc2Row('standard', { origin: 'subagent' }) } })).toBe(false)
    // Only the main-view row decides; a background ACP session does not leak
    // the verdict onto a staged non-ACP session.
    expect(stagedIsAcpMode({
      byId: {
        r1: { id: 'r1', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } },
        r2: { id: 'r2', retainedBy: {}, projectionValues: { agentPreset: ACP_PRESET_ID } },
      },
    })).toBe(false)
  })

  it('reads the staged session and its preset the same way the surfaces do', () => {
    // stagedSessionOf is the shared derivation (the ask gate in index.tsx uses
    // it too); rowAgentPreset is the preset accessor both spellings fold into.
    expect(stagedSessionOf({ current: 'old', byId: { old: { agentPreset: 'standard' } } }))
      .toEqual({ sessionId: 'old', row: { agentPreset: 'standard' }, subagent: false })
    expect(stagedSessionOf({ current: 'old' })?.sessionId).toBe('old')
    expect(stagedSessionOf({ current: 'old', currentAddress: { parent: 'p' } })?.subagent).toBe(true)
    const rc2 = stagedSessionOf({ byId: { r1: { id: 'r1', retainedBy: { mainView: 2 } } } })
    expect(rc2?.sessionId).toBe('r1')
    // rc.2 subagent-origin rows are child conversations, not undriveable addresses.
    expect(stagedSessionOf({ byId: { r1: { id: 'r1', retainedBy: { mainView: 1 }, origin: 'subagent' } } })?.subagent).toBe(false)
    // The renderer current-selection branch (not just the main-view fallback)
    // reads the same child row by its own preset.
    const childRow = { id: 'child', retainedBy: { mainView: 1 }, origin: 'subagent', projectionValues: { agentPreset: ACP_PRESET_ID } }
    expect(stagedSessionOf({ byId: { child: childRow } }, 'child')?.subagent).toBe(false)
    expect(stagedIsAcpMode({ byId: { child: childRow } }, undefined, 'child')).toBe(true)
    // With several qualifying rows the list's own `ids` order decides (display
    // order, not key insertion order), and a row that omits `id` still resolves
    // through its key.
    expect(stagedSessionOf({
      ids: ['b', 'a'],
      byId: { a: { id: 'a', retainedBy: { mainView: 1 } }, b: { id: 'b', retainedBy: { mainView: 1 } } },
    })?.sessionId).toBe('b')
    expect(stagedSessionOf({ byId: { r9: { retainedBy: { mainView: 1 } } } })?.sessionId).toBe('r9')
    expect(rowAgentPreset({ projectionValues: { agentPreset: ACP_PRESET_ID } })).toBe(ACP_PRESET_ID)
    expect(rowAgentPreset({ agentPreset: 'standard' })).toBe('standard')
    expect(rowAgentPreset(undefined)).toBeUndefined()
    expect(rowAgentPreset({})).toBeUndefined()
  })

  it('prefers the renderer current selection over the list order', () => {
    // The host's own main-view picker prefers its `current` binding; the list
    // can retain more than one row. Without this key the first `ids` row used
    // to win, which kept ACP chrome on screen while an ordinary conversation
    // was selected.
    const both = {
      ids: ['acp', 'standard'],
      byId: {
        acp: { id: 'acp', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: ACP_PRESET_ID } },
        standard: { id: 'standard', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } },
      },
    }
    expect(stagedSessionOf(both, 'standard')?.sessionId).toBe('standard')
    expect(stagedIsAcpMode(both, undefined, 'standard')).toBe(false)
    expect(stagedSessionOf(both, 'acp')?.sessionId).toBe('acp')
    expect(stagedIsAcpMode(both, undefined, 'acp')).toBe(true)
    // The renderer answered, but the list has no row for it yet (or it is an
    // unlisted subagent address): stand down instead of judging another row.
    expect(stagedSessionOf(both, 'missing')).toBeUndefined()
    // No current key (a host without the scope adapter) keeps the old fallback.
    expect(stagedSessionOf(both)?.sessionId).toBe('acp')
  })
})

describe('diffRows (ACP view)', () => {
  const textOf = (rows: ReturnType<typeof diffRows>): string =>
    rows.map(row => `${row.sign}${row.text}`).join('\n')

  it('marks a pure addition and a pure removal', () => {
    expect(diffRows(null, 'a\nb')).toEqual([
      { sign: '+', text: 'a' },
      { sign: '+', text: 'b' },
    ])
    expect(diffRows('a\nb', '')).toEqual([
      { sign: '-', text: 'a' },
      { sign: '-', text: 'b' },
    ])
  })

  it('keeps unchanged context and aligns a one-line edit', () => {
    expect(diffRows('a\nb\nc\n', 'a\nB\nc\n')).toEqual([
      { sign: ' ', text: 'a' },
      { sign: '-', text: 'b' },
      { sign: '+', text: 'B' },
      { sign: ' ', text: 'c' },
    ])
  })

  it('handles an inserted line in the middle', () => {
    expect(textOf(diffRows('one\ntwo', 'one\nmiddle\ntwo'))).toBe(' one\n+middle\n two')
  })

  it('reports identical payloads as context only', () => {
    expect(diffRows('same\n', 'same\n').every(row => row.sign === ' ')).toBe(true)
  })

  it('trims a shared head and tail before diffing the middle', () => {
    const rows = diffRows('keep\nold\nkeep2', 'keep\nnew\nkeep2')
    expect(textOf(rows)).toBe(' keep\n-old\n+new\n keep2')
  })

  it('falls back to remove-then-add past the matrix cap instead of blowing up', () => {
    const before = Array.from({ length: 400 }, (_, index) => `old ${String(index)}`).join('\n')
    const after = Array.from({ length: 400 }, (_, index) => `new ${String(index)}`).join('\n')
    const rows = diffRows(before, after)
    expect(rows.filter(row => row.sign === '-')).toHaveLength(400)
    expect(rows.filter(row => row.sign === '+')).toHaveLength(400)
    // Removals precede the additions: the fallback is a replacement block.
    expect(rows[399]?.sign).toBe('-')
    expect(rows[400]?.sign).toBe('+')
  })
})

describe('isNewFileDiff (the diff footnote)', () => {
  it('calls a file new only when there was no old side', () => {
    // THE rule (audit F8): the footnote used to read `removed === 0`, and an
    // EXISTING file that only gained lines also diffs to zero removals — so a
    // real edit was labelled "new file". The old side decides, never the count.
    expect(isNewFileDiff(null, 'a\nb')).toBe(true)
    expect(isNewFileDiff('', 'a\nb')).toBe(true)
    // Identical payloads: nothing was removed either, and there is no edit to
    // mislabel, so the degenerate case keeps the footnote it always had.
    expect(isNewFileDiff('a\nb', 'a\nb')).toBe(true)

    expect(isNewFileDiff('a\n', 'a\nb\n')).toBe(false)
    expect(isNewFileDiff('a\nb\n', 'a\nB\nb\n')).toBe(false)
    // A pure removal edits an existing file; it is the opposite of a new one.
    expect(isNewFileDiff('a\nb\n', 'a\n')).toBe(false)
  })

  it('is not reachable from the row counts the old rule used', () => {
    // The proof the row count cannot decide it: both of these diffs have zero
    // removals, and only one of them is a new file.
    const grown = diffRows('a\n', 'a\nb\n')
    const created = diffRows(null, 'a\nb\n')
    expect(grown.filter(row => row.sign === '-')).toHaveLength(0)
    expect(created.filter(row => row.sign === '-')).toHaveLength(0)
    expect(isNewFileDiff('a\n', 'a\nb\n')).toBe(false)
    expect(isNewFileDiff(null, 'a\nb\n')).toBe(true)
  })
})

/**
 * The empty state of the conversation's ACP view.
 *
 * Its copy is a pure function (`acpEmptyCopy`) because this bundle has no DOM
 * test, and the copy IS the defect: `chatTranscriptOf` answering `undefined`
 * covers both "no agent has ever served this conversation" and "its ACP session
 * record is gone", and one sentence claimed the first for both.
 */
describe('the ACP view empty state (no transcript to show)', () => {
  const agent: AgentView = {
    id: 'pi', title: 'Pi', command: 'pi-acp', args: [],
    allowedCwdRoots: [], state: 'ready', liveSessions: [],
  }
  /** Read the English side, so the assertions name what a user would read. */
  const en = (_zh: string, text: string): string => text
  const zh = (text: string): string => text

  it('reads the binding the transcript does not carry', () => {
    // THE F6 case: the ACP session was destroyed (`closeSession` →
    // `forgetDshSession` drops the record, so `chatTranscriptOf` answers
    // undefined) while the host binding still names the agent — the composer
    // chip says "NTR · Pi" one row above this view.
    expect(boundAgentOf(undefined, 'pi', undefined, [agent])).toEqual({ id: 'pi', title: 'Pi' })
    // A live or parked session outranks the recorded binding.
    expect(boundAgentOf({ agentId: 'omp', agentTitle: 'Omp', sessionId: 's1' }, 'pi', undefined, [agent]))
      .toEqual({ id: 'omp', title: 'Omp' })
    // The persisted pick covers the window before the first turn.
    expect(boundAgentOf(undefined, undefined, 'pi', [agent])).toEqual({ id: 'pi', title: 'Pi' })
    // Nothing anywhere: this conversation really has no agent.
    expect(boundAgentOf(undefined, undefined, undefined, [agent])).toBeUndefined()
    // An agent the roster no longer has still names itself.
    expect(boundAgentOf(undefined, 'ghost', undefined, [agent])).toEqual({ id: 'ghost', title: 'ghost' })
  })

  it('does not claim "no NTR agent has run" while an agent is bound', () => {
    const copy = acpEmptyCopy({ bound: { id: 'pi', title: 'Pi' }, hasAgents: true, acpMode: true }, en)
    expect(copy.title).not.toMatch(/No NTR agent has run/)
    expect(copy.title).toBe('This conversation has no ACP session to show right now')
    // The next step is a message, not a pick: the agent is already chosen.
    expect(copy.body).toMatch(/Send it a message/)
    expect(copy.hint).toBe('bound to · Pi')
    // The Chinese side says the same thing, not a stale variant of it.
    expect(acpEmptyCopy({ bound: { id: 'pi', title: 'Pi' }, hasAgents: true, acpMode: true }, zh).title)
      .toBe('这个会话当前没有可显示的 ACP 会话')
  })

  it('keeps the honest "nothing has run" title when nothing is bound', () => {
    const copy = acpEmptyCopy({ hasAgents: true, acpMode: true }, en)
    expect(copy.title).toBe('No NTR agent has run in this conversation yet')
    expect(copy.body).toMatch(/Pick a NTR agent/)
  })

  it('points at the composer base only inside an NTR-mode conversation', () => {
    // THE F7 case: the base is installed by the ACP-mode gate alone
    // (`syncAcpMode`), so in an ordinary conversation that cell still holds the
    // host's own model selector and a hint naming the NTR base would send the
    // user to a control that is not there.
    expect(acpEmptyCopy({ hasAgents: true, acpMode: true }, en).hint)
      .toBe('pick one from the NTR base in the composer')
    const ordinary = acpEmptyCopy({ hasAgents: true, acpMode: false }, en)
    expect(ordinary.hint).toBe('This conversation is not in NTR mode · NTR is chosen when a conversation starts')
    expect(ordinary.hint).not.toMatch(/composer/)
    // A host that never answered (older half) gets no line rather than a guess.
    expect(acpEmptyCopy({ hasAgents: true }, en).hint).toBeUndefined()
  })

  it('sends a deployment with no configured agent to the settings page', () => {
    expect(acpEmptyCopy({ hasAgents: false, acpMode: true }, en).hint)
      .toBe('No agent configured · Settings → NTR')
    // No agents means no base to point at either way.
    expect(acpEmptyCopy({ hasAgents: false }, en).hint).toBe('No agent configured · Settings → NTR')
  })

  it('says history replays only when a parked record carries history', () => {
    // A record restored from disk after a host restart: released, and the
    // agent-side session has the turns the empty local buffer cannot show —
    // "还没有消息" to someone whose chat plane shows yesterday's turns is the
    // kind of contradiction this copy rule exists to prevent.
    expect(historyAwaitsReplay({ released: true, hasHistory: true })).toBe(true)
    // A parked session with nothing to show really has nothing.
    expect(historyAwaitsReplay({ released: true })).toBe(false)
    expect(historyAwaitsReplay({ released: true, hasHistory: false })).toBe(false)
    // A live session (mid-replay or not) must not promise a restore.
    expect(historyAwaitsReplay({ hasHistory: true })).toBe(false)
    expect(historyAwaitsReplay({})).toBe(false)
  })
})

describe('placeMenu (the picker docks to the control that opened it)', () => {
  const menu = { width: 360, height: 200 }
  const viewport = { width: 1200, height: 800 }

  it('docks right-aligned above the trigger', () => {
    // The ACP seat sits in the composer's trailing row: the menu's right edge
    // lands on the seat's, floating just above it — NOT at the card's top-left
    // (where the overlay anchor parks it by default).
    expect(placeMenu({ left: 800, right: 900, top: 500, bottom: 530 }, menu, viewport))
      .toEqual({ x: 540, y: 292 })
  })

  it('flips below the trigger when the top has no room', () => {
    expect(placeMenu({ left: 800, right: 900, top: 40, bottom: 70 }, menu, viewport))
      .toEqual({ x: 540, y: 78 })
  })

  it('slides left at the right edge and stops at the left edge', () => {
    expect(placeMenu({ left: 1100, right: 1195, top: 500, bottom: 530 }, menu, viewport).x).toBe(832)
    expect(placeMenu({ left: 5, right: 100, top: 500, bottom: 530 }, menu, viewport).x).toBe(8)
  })

  it('clamps to the viewport when even the flip cannot fit', () => {
    // Short viewport: below the trigger would overflow the bottom, so the menu
    // settles against the bottom edge instead of hanging out of the window.
    expect(placeMenu({ left: 800, right: 900, top: 10, bottom: 40 }, menu, { width: 1200, height: 250 }))
      .toEqual({ x: 540, y: 42 })
  })

  it('hangs the left edge off the trigger for surfaces that grow rightward', () => {
    // The native context meter's card reads `left: anchor(left)`, so its left
    // edge follows the control and the card extends rightward — the opposite
    // edge from the composer's trailing pickers above.
    expect(placeMenu({ left: 300, right: 380, top: 500, bottom: 530 }, menu, viewport, { align: 'start' }))
      .toEqual({ x: 300, y: 292 })
    expect(placeMenu({ left: 1000, right: 1080, top: 500, bottom: 530 }, menu, viewport, { align: 'start' }).x)
      .toBe(832)
    expect(placeMenu({ left: 0, right: 60, top: 500, bottom: 530 }, menu, viewport, { align: 'start' }).x)
      .toBe(8)
  })
})

describe('the agent-lock hand-off clock', () => {
  it('shatters, then forms, then settles — and never replays a consumed reveal', () => {
    vi.useFakeTimers()
    try {
      const session = 'chat-lock-anim-1'
      // The commit that first sees a witnessed lock already renders the base in
      // its shatter phase (no frame with neither surface), even before the
      // effect arms the clock.
      expect(agentLockPhaseOf(session, 1)).toBe('shatter')
      playAgentLockAnim(session, 1)
      expect(agentLockPhaseOf(session, 1)).toBe('shatter')
      vi.advanceTimersByTime(SHATTER_MS - 1)
      expect(agentLockPhaseOf(session, 1)).toBe('shatter')
      vi.advanceTimersByTime(1)
      expect(agentLockPhaseOf(session, 1)).toBe('form')
      vi.advanceTimersByTime(FORM_MS - 1)
      expect(agentLockPhaseOf(session, 1)).toBe('form')
      vi.advanceTimersByTime(1)
      expect(agentLockPhaseOf(session, 1)).toBe('idle')

      // Opening the page again carries no reveal at all; and even an effect
      // re-run with the same serial cannot start a second ceremony.
      expect(agentLockPhaseOf(session)).toBe('idle')
      playAgentLockAnim(session, 1)
      expect(agentLockPhaseOf(session, 1)).toBe('idle')
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a retry after a rolled-back first turn start a fresh ceremony', () => {
    vi.useFakeTimers()
    try {
      const session = 'chat-lock-anim-retry'
      playAgentLockAnim(session, 1)
      vi.advanceTimersByTime(SHATTER_MS)
      expect(agentLockPhaseOf(session, 1)).toBe('form')
      // The host rolled the lock back; the retry witnesses reveal 2 while the
      // old ceremony would still be forming. The new reveal must shatter.
      expect(agentLockPhaseOf(session, 2)).toBe('shatter')
      playAgentLockAnim(session, 2)
      expect(agentLockPhaseOf(session, 2)).toBe('shatter')
      // At t = SHATTER + FORM the OLD form timer fires. If it were not fenced
      // by its epoch it would delete the retry's ceremony; the retry itself
      // moved to form at SHATTER after its start.
      vi.advanceTimersByTime(FORM_MS)
      expect(agentLockPhaseOf(session, 2)).toBe('form')
      vi.advanceTimersByTime(SHATTER_MS)
      expect(agentLockPhaseOf(session, 2)).toBe('idle')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('approvalDeadlineFacts', () => {
  // Each baseline is decided on its own; a reset is honest only when something
  // is actually outranked (an agreeing baseline would be a do-nothing button).
  const base = { permissionTimeoutMs: 300_000, mode: 'abort' as const }
  it('reports no override when the config file says nothing', () => {
    const facts = approvalDeadlineFacts(base)
    expect(facts.baseline).toBeUndefined()
    expect(facts.modeBaseline).toBeUndefined()
    expect(facts.overridden).toBe(false)
  })
  it('reports no override when the config file AGREES with the running value', () => {
    const facts = approvalDeadlineFacts({ ...base, configured: { permissionTimeoutMs: 300_000 } })
    expect(facts.overridden).toBe(false)
    expect(facts.baseline).toBeUndefined()
  })
  it('reports the baseline of the window that is outranked', () => {
    const facts = approvalDeadlineFacts({ ...base, configured: { permissionTimeoutMs: 600_000 } })
    expect(facts.baseline).toBe(600_000)
    expect(facts.overridden).toBe(true)
  })
  it('decides the mode on its own: an agreed mode is not an override', () => {
    const facts = approvalDeadlineFacts({ ...base, configuredMode: 'abort' })
    expect(facts.modeBaseline).toBeUndefined()
    expect(facts.overridden).toBe(false)
  })
  it('reports the independent form-question baseline only when it is outranked', () => {
    expect(approvalDeadlineFacts({ ...base, elicitationTimeoutMs: 0, configured: { elicitationTimeoutMs: 0 } }).overridden).toBe(false)
    expect(approvalDeadlineFacts({ ...base, elicitationTimeoutMs: 0, configured: { elicitationTimeoutMs: 300_000 } })).toMatchObject({ elicitationBaseline: 300_000, overridden: true })
  })
})

describe('agentTestHint (the connection test names the mistake)', () => {
  /** Read the English side, so the assertions name what a user would read. */
  const en = (_zh: string, text: string): string => text
  const zh = (text: string): string => text
  const result = (patch: Partial<AgentTestResult>): AgentTestResult => ({
    ok: false, durationMs: 12, stderr: [], ...patch,
  })

  it('says nothing without a cause from the host', () => {
    // An older host half reports only the SDK sentence; inventing a fix for it
    // would be worse than showing the raw text.
    expect(agentTestHint(result({}), en)).toBeUndefined()
  })

  it('routes a missing program to plain-language install/advanced guidance', () => {
    // THE case this copy exists for: the SDK answers "ACP connection closed"
    // whether the program is absent or the arguments are wrong.
    const hint = agentTestHint(result({ failure: 'not-found', command: 'codebuddy' }), en)
    expect(hint).toMatch(/not installed/i)
    expect(hint).toMatch(/npm package name under Advanced/)
    expect(hint).not.toMatch(/PATH/)
    expect(hint).not.toMatch(/launch command/i)
    expect(agentTestHint(result({ failure: 'not-found', command: 'codebuddy' }), zh))
      .toBe('电脑里还没有安装它，或系统找不到它的位置。请先安装该工具；如果你知道它的 npm 包名，也可以去「高级」填写后自动安装。')
  })

  it('names the npm package when the auto-install already ran', () => {
    const hint = agentTestHint(result({ failure: 'not-found', command: 'codebuddy', installTried: true }), en)
    expect(hint).toMatch(/Auto-install finished/)
    expect(hint).toMatch(/npm package name under Advanced/)
  })

  it('reports a failed npm install as itself, not as a missing program', () => {
    const hint = agentTestHint(result({ failure: 'install-failed', command: 'codebuddy', installTried: true }), en)
    expect(hint).toMatch(/Automatic installation via npm did not succeed/)
  })

  it('routes a program that exists but dies to plain argument/login/config causes', () => {
    const hint = agentTestHint(result({
      failure: 'start-failed', command: 'codebuddy', executablePath: '/usr/local/bin/codebuddy', exit: { code: 3, signal: null },
    }), en)
    expect(hint).toMatch(/exited immediately \(exit code 3\)/)
    expect(hint).toMatch(/View technical details/)
    expect(hint).not.toMatch(/not installed/)
    expect(agentTestHint(result({
      failure: 'start-failed', command: 'codebuddy', executablePath: '/x/codebuddy', exit: { code: 3, signal: null },
    }), zh)).toBe('已找到程序，但刚启动就退出了（退出码 3）。常见原因：启动参数不完整、还没有登录账号，或配置有误。可展开下方「查看技术详情」查看具体报错。')
  })

  it('routes a refused executable to permissions, not to arguments', () => {
    const hint = agentTestHint(result({
      failure: 'start-failed', command: 'codebuddy', spawnError: { code: 'EACCES', message: 'spawn EACCES' },
    }), en)
    expect(hint).toMatch(/lacks permission to run it/)
    expect(hint).not.toMatch(/View technical details/)
  })

  it('says the process failed to start when there is no exit fact', () => {
    const hint = agentTestHint(result({ failure: 'start-failed', command: 'codebuddy' }), en)
    expect(hint).toMatch(/could not start/)
    expect(hint).not.toMatch(/exit code/)
  })

  it('routes a silent or dropped handshake to ACP mode / launch command checks', () => {
    expect(agentTestHint(result({ failure: 'timeout', command: 'codebuddy' }), en))
      .toMatch(/did not respond in time/)
    expect(agentTestHint(result({ failure: 'handshake-failed', command: 'codebuddy' }), en))
      .toMatch(/disconnected before setup finished/)
  })

  it('says nothing for a failure kind this bundle does not know', () => {
    // A newer host can add a kind; inventing a fix for the wrong failure is
    // worse than showing only the host's own text.
    expect(agentTestHint(result({ failure: 'some-future-kind' as never }), en)).toBeUndefined()
  })
})

describe('deadlineSliderIndex', () => {
  it('keeps a rung where it is', () => {
    expect(deadlineSliderIndex(300_000)).toBe(3)
    expect(deadlineSliderIndex(30_000)).toBe(1)
    // 不等待 is the FIRST rung: the slider reads left to right as "wait longer",
    // and not waiting at all is the shortest wait there is.
    expect(deadlineSliderIndex(0)).toBe(0)
  })
  it('parks an off-ladder window on the nearest rung', () => {
    // 45 seconds sits exactly between 30 秒 and 1 分钟 — a tie goes to the
    // SHORTER wait, so the thumb never promises more patience than it has.
    expect(deadlineSliderIndex(45_000)).toBe(1)
    expect(deadlineSliderIndex(200_000)).toBe(3)
    expect(deadlineSliderIndex(400_000)).toBe(3)
  })
  it('parks a window longer than every rung on the longest one', () => {
    expect(deadlineSliderIndex(86_400_000)).toBe(7)
  })
  it('offers 不等待 under 自动推进 only', () => {
    // The auto ladder carries 不等待 as its first rung.
    expect(deadlineSliderIndex(0, 'auto')).toBe(0)
    // The abort ladder does not: refusing every ask the instant it arrives
    // stops the agent at every gate, so the shortest wait it offers is the
    // first REAL one. A zero parks on that rung instead of on a rung that
    // does not exist.
    expect(deadlineSliderIndex(30_000, 'abort')).toBe(0)
    expect(deadlineSliderIndex(300_000, 'abort')).toBe(2)
    expect(deadlineSliderIndex(0, 'abort')).toBe(0)
    expect(deadlineSliderIndex(86_400_000, 'abort')).toBe(6)
  })
})

describe('deadlineValueFor', () => {
  it('drops 不等待 under 超时中止, keeping the shortest real wait', () => {
    // 不等待 answers, so the agent continues — that is the auto mode's deal.
    expect(deadlineValueFor('auto', 0)).toBe(0)
    // 超时中止 refuses. A zero window there would refuse every ask on arrival
    // (the agent stops at every gate), so it floors to the shortest real wait.
    expect(deadlineValueFor('abort', 0)).toBe(30_000)
    expect(deadlineValueFor('abort', 45_000)).toBe(45_000)
    // 一直等待 has no window at all.
    expect(deadlineValueFor('wait', undefined)).toBeUndefined()
  })
  it('keeps the browser floor in step with the host half', () => {
    // The browser half hand-copies the floor (it may not import the host
    // module), so the copy is pinned here instead of drifting.
    expect(DEADLINE_MIN_WAIT_MS).toBe(APPROVAL_DEADLINE_MIN_WAIT_MS)
  })
})

describe('permissionsForSession', () => {
  const ask = (overrides: Partial<PendingPermission>): PendingPermission => ({
    requestId: 'r1',
    sessionId: 'acp-1',
    dshSessionId: 'chat-1',
    toolName: 'Bash',
    options: [],
    timeoutMode: 'wait',
    ...overrides,
  })

  it('keeps only the asks addressed to the conversation', () => {
    const permissions = [
      ask({ requestId: 'mine', dshSessionId: 'chat-1' }),
      ask({ requestId: 'other', dshSessionId: 'chat-2' }),
      ask({ requestId: 'also-mine', dshSessionId: 'chat-1' }),
    ]
    expect(permissionsForSession(permissions, 'chat-1').map(p => p.requestId)).toEqual(['mine', 'also-mine'])
    expect(permissionsForSession(permissions, 'chat-2').map(p => p.requestId)).toEqual(['other'])
    expect(permissionsForSession(permissions, 'chat-3')).toEqual([])
  })

  it('never puts an ask without a chat identity into a conversation', () => {
    // An `/acp` RPC-only ask is pending but has no conversation to render in;
    // it stays on the settings-panel ledger.
    const permissions = [ask({ requestId: 'rpc', dshSessionId: undefined })]
    expect(permissionsForSession(permissions, 'chat-1')).toEqual([])
  })
})

describe('deadlineRemainingLabel', () => {
  const now = 1_700_000_000_000

  it('has no countdown in wait mode, even if a deadline was supplied', () => {
    expect(deadlineRemainingLabel(now + 10_000, now, 'wait')).toBeUndefined()
    expect(deadlineRemainingLabel(undefined, now, 'abort')).toBeUndefined()
    expect(deadlineRemainingLabel(undefined, now, 'auto')).toBeUndefined()
  })

  it('formats the remaining time in seconds (rounding up, so it never reads zero early)', () => {
    expect(deadlineRemainingLabel(now + 12_000, now, 'abort')).toBe('12s')
    expect(deadlineRemainingLabel(now + 1, now, 'auto')).toBe('1s')
    expect(deadlineRemainingLabel(now + 90_000, now, 'abort')).toBe('1m 30s')
    expect(deadlineRemainingLabel(now + 120_000, now, 'auto')).toBe('2m')
  })

  it('reports an expired deadline instead of counting backwards', () => {
    expect(deadlineRemainingLabel(now, now, 'abort')).toBe(PERMISSION_DEADLINE_EXPIRED)
    expect(deadlineRemainingLabel(now - 1, now, 'auto')).toBe(PERMISSION_DEADLINE_EXPIRED)
  })
})

describe('contextOccupancy', () => {
  it('rounds and clamps the agent sample to a bounded percentage', () => {
    expect(contextOccupancy({ used: 280, size: 1000 })).toEqual({ percent: 28, used: 280, size: 1000 })
    expect(contextOccupancy({ used: 0, size: 1000 })).toEqual({ percent: 0, used: 0, size: 1000 })
    // Over-capacity samples (agents may report used > size) must not draw a
    // ring past a full circle.
    expect(contextOccupancy({ used: 2000, size: 1000 })).toEqual({ percent: 100, used: 2000, size: 1000 })
  })

  it('renders nothing for absent or unusable samples instead of a fake 0%', () => {
    expect(contextOccupancy(undefined)).toBeUndefined()
    expect(contextOccupancy({ used: 1, size: 0 })).toBeUndefined()
    expect(contextOccupancy({ used: -1, size: 100 })).toBeUndefined()
    expect(contextOccupancy({ used: Number.NaN, size: 100 })).toBeUndefined()
    expect(contextOccupancy({ used: 1, size: Number.POSITIVE_INFINITY })).toBeUndefined()
  })
})

describe('compactTokenCount', () => {
  it('matches the host meter’s K/M shape', () => {
    expect(compactTokenCount(0)).toBe('0')
    expect(compactTokenCount(999)).toBe('999')
    expect(compactTokenCount(1000)).toBe('1K')
    expect(compactTokenCount(12_345)).toBe('12.3K')
    expect(compactTokenCount(123_456)).toBe('123K')
    expect(compactTokenCount(1_500_000)).toBe('1.5M')
    expect(compactTokenCount(200_000_000)).toBe('200M')
  })
})

describe('usageFromUpdate', () => {
  it('carries a well-formed sample (with cost) and ignores malformed frames', () => {
    expect(usageFromUpdate({ used: 123, size: 1000 })).toEqual({ used: 123, size: 1000 })
    expect(usageFromUpdate({ used: 123, size: 1000, cost: { amount: 0.25, currency: 'USD' } }))
      .toEqual({ used: 123, size: 1000, cost: { amount: 0.25, currency: 'USD' } })
    // A malformed sample must leave the previous reading on screen, not zero it.
    expect(usageFromUpdate({ used: '123', size: 1000 })).toBeUndefined()
    expect(usageFromUpdate({ used: Number.NaN, size: 1000 })).toBeUndefined()
    expect(usageFromUpdate({ used: 123, size: Number.POSITIVE_INFINITY })).toBeUndefined()
    // A partial cost is dropped, the occupancy sample survives.
    expect(usageFromUpdate({ used: 123, size: 1000, cost: { amount: 'x' } })).toEqual({ used: 123, size: 1000 })
  })
})

describe('acpMeterUsage', () => {
  const row = { agentId: 'pi', sessionId: 's1', usage: { used: 28, size: 100 } }

  it('shows the row sample only for the conversation it belongs to', () => {
    expect(acpMeterUsage({ acpMode: { c: true }, chatSessionsFor: 'c', chatSessions: [row] }, 'c'))
      .toEqual({ used: 28, size: 100 })
    expect(acpMeterUsage({ acpMode: {}, chatSessionsFor: 'c', chatSessions: [row] }, 'c'))
      .toEqual({ used: 28, size: 100 })
    // A list read for another conversation must never leak into this one.
    expect(acpMeterUsage({ acpMode: { c: true }, chatSessionsFor: 'other', chatSessions: [row] }, 'c'))
      .toBeUndefined()
    expect(acpMeterUsage({ acpMode: { c: true }, chatSessionsFor: 'c', chatSessions: [] }, 'c'))
      .toBeUndefined()
  })

  it('an explicit non-ACP verdict outranks a lingering session row', () => {
    // Switching a conversation off the NTR preset does not close its ACP
    // session; the ring must leave with the preset, like the agent tag does.
    expect(acpMeterUsage({ acpMode: { c: false }, chatSessionsFor: 'c', chatSessions: [row] }, 'c'))
      .toBeUndefined()
  })

  it('a parked row alone does not prove ACP mode while the verdict is unknown', () => {
    // The row can outlive the preset switch; only a live row is proof on its
    // own. Without the explicit verdict this must not paint an NTR ring on an
    // ordinary conversation during the answer window.
    const parked = { agentId: 'pi', sessionId: 's0', usage: { used: 5, size: 100 }, released: true }
    expect(acpMeterUsage({ acpMode: {}, chatSessionsFor: 'c', chatSessions: [parked] }, 'c'))
      .toBeUndefined()
    // The affirmative verdict restores it (the ring reads the parked sample
    // until a resume republishes the live one).
    expect(acpMeterUsage({ acpMode: { c: true }, chatSessionsFor: 'c', chatSessions: [parked] }, 'c'))
      .toEqual({ used: 5, size: 100 })
  })

  it('prefers the live row over a released one for the same conversation', () => {
    const released = { agentId: 'pi', sessionId: 's0', usage: { used: 5, size: 100 }, released: true }
    expect(acpMeterUsage({ acpMode: { c: true }, chatSessionsFor: 'c', chatSessions: [released, row] }, 'c'))
      .toEqual({ used: 28, size: 100 })
    expect(acpMeterUsage({ acpMode: { c: true }, chatSessionsFor: 'c', chatSessions: [released] }, 'c'))
      .toEqual({ used: 5, size: 100 })
  })
})

/**
 * The NTR message-actions stylesheet (the message-actions plan §D2/D3). STYLE
 * is a module-private constant mounted by `ensureAcpStyle`, so the assertions
 * read the source file itself. These selectors are the feature's fragile half —
 * the host's three icons are hidden by LOCALIZED aria-labels (its button
 * classes are CSS-module hashes and there is no data-* hook), so a host copy
 * change or a new language must fail HERE first, loudly, not silently un-hide
 * the icons.
 */
describe('NTR message-actions stylesheet (acp-style.ts STYLE)', () => {
  const acpUiSource = readFileSync(new URL('../src/client/acp-style.ts', import.meta.url), 'utf8')

  /** The three host icons' localized labels (zh + en); the branch button is OUR own button's label too. */
  const hiddenLabels: Array<{ label: string; own: boolean }> = [
    { label: '在新对话中分支', own: true },
    { label: 'Branch into a new conversation', own: true },
    { label: '好的回答', own: false },
    { label: '有问题的回答', own: false },
    { label: '取消标记', own: false },
    { label: 'Good response', own: false },
    { label: 'Bad response', own: false },
    { label: 'Remove rating', own: false },
  ]

  it('hides every host action button by its localized aria-label, and passes our own branch button through', () => {
    for (const { label, own } of hiddenLabels) {
      // `:not([data-ntr-branch])` is the pass OUR button carries — same label,
      // same row; without it the hide rule would swallow our own entry.
      const pass = own ? ':not([data-ntr-branch])' : ''
      expect(acpUiSource).toContain(`html[data-ntr-acp] [data-turn-tail] button[aria-label="${label}"]${pass}`)
    }
    // NO :has(> button…) wrapper rules, ever: the host's Tooltip clones its
    // child without a wrapper, so a :has rule matches the actions ROW (branch
    // button) or the list slot's shared display:contents anchor (feedback
    // buttons) — hiding the whole row. Verified against the real host package;
    // this assertion keeps the SELECTOR from coming back (the STYLE comment
    // naming the hazard is fine — match the selector prefix, not the prose).
    expect(acpUiSource).not.toContain('[data-turn-tail] :has(> button')
  })

  it('the hide block actually hides, and the copy button is never named', () => {
    // The hide declaration lives inside the one selector list above.
    expect(acpUiSource.match(/display: none !important;/g) ?? []).toHaveLength(1)
    // In NTR mode, the host's native ContextMeter is also hidden so it cannot
    // duplicate AcpContextMeter once `resolveModel` declares a contextWindow.
    expect(acpUiSource).toContain('html[data-ntr-acp] [data-composer-dock] > span:not(.ntr-acp-meter):has(button[aria-haspopup="dialog"]) { display: none; }')
    // The label closest to ours in the DOM (复制 / Copy) must never be hidden:
    // a rule keyed on it would break the one host action NTR keeps.
    expect(acpUiSource).not.toContain('aria-label="复制"')
    expect(acpUiSource).not.toContain('aria-label="Copy"')
  })

  it('styles the plugin branch button like the host icon it replaces', () => {
    expect(acpUiSource).toContain('.ntr-branch-action {')
    expect(acpUiSource).toContain('.ntr-branch-action svg')
    expect(acpUiSource).toContain('.ntr-branch-action:hover')
    // The unavailable state (the six-state machine's gray) and its hover reset.
    expect(acpUiSource).toContain('.ntr-branch-action[data-unavailable]')
    expect(acpUiSource).toContain('.ntr-branch-action[data-unavailable]:hover')
    expect(acpUiSource).toContain('.ntr-branch-action:focus-visible')
    // Colors come from the host's alias tokens (a var() fallback is the only
    // place a literal may appear) — the same discipline the plan copied from
    // the host's `.xzv4MW_action`.
    expect(acpUiSource).toContain('var(--dsw-alias-label-tertiary')
    expect(acpUiSource).toContain('var(--dsh-content-font-delta')
  })
})

describe('branchIconOf (branch-action.tsx)', () => {
  // The icon exports MOVED between shipped hosts: desktop 0.2.1-rc.2 has
  // Regular/Medium but NOT 16, newer packages export 16. A hard import of one
  // name compiles to a plain property read, so the missing export is
  // `undefined` and the entry crashes at render — the slot error boundary
  // abdicates it and the button silently disappears. The picker must prefer
  // the newest name and always degrade, never throw.
  const marker = (name: string) => () => name
  const sixteen = marker('sixteen')
  const regular = marker('regular')
  const medium = marker('medium')

  it('prefers IconBranchOutline16, then Regular, then Medium, and yields undefined when none exist', () => {
    expect(branchIconOf({})).toBeUndefined()
    expect(branchIconOf({ IconBranchOutlineMedium: medium })).toBe(medium)
    expect(branchIconOf({ IconBranchOutlineRegular: regular, IconBranchOutlineMedium: medium })).toBe(regular)
    expect(branchIconOf({
      IconBranchOutline16: sixteen,
      IconBranchOutlineRegular: regular,
      IconBranchOutlineMedium: medium,
    })).toBe(sixteen)
    // The rc.2 shape — what the user's installed host actually exports.
    expect(branchIconOf({ IconBranchOutlineRegular: regular })).toBe(regular)
    // `null` exports (a host stubbing a name out) must not be picked either.
    expect(branchIconOf({ IconBranchOutline16: null, IconBranchOutlineRegular: regular })).toBe(regular)
  })
})

describe('resolveHostFork (branch-action.tsx)', () => {
  it('returns undefined when sessions service is null or undefined or lacks fork', () => {
    expect(resolveHostFork(undefined)).toBeUndefined()
    expect(resolveHostFork(null)).toBeUndefined()
    expect(resolveHostFork({})).toBeUndefined()
    expect(resolveHostFork({ fork: 'not-a-function' })).toBeUndefined()
    expect(resolveHostFork(42)).toBeUndefined()
    expect(resolveHostFork('service')).toBeUndefined()
  })

  it('safely catches throwing getters on sessions service', () => {
    const throwingService = {
      get fork(): never {
        throw new Error('access denied')
      },
    }
    expect(resolveHostFork(throwingService)).toBeUndefined()
  })

  it('binds the host sessions instance so that internal this references work', async () => {
    class MockSessionsService {
      list = {
        getSnapshot() {
          return [{ sessionId: 'parent-1', title: 'Parent' }]
        },
      }

      async fork(options: { sessionId: string; increaseTitle?: boolean }) {
        const snapshot = this.list.getSnapshot()
        if (snapshot[0]?.sessionId !== options.sessionId) {
          throw new Error('session not found in list')
        }
        return `${options.sessionId}-forked`
      }
    }

    const service = new MockSessionsService()
    const face = resolveHostFork(service)
    expect(face).toBeDefined()

    // Invoking face.fork(...) must not throw "Cannot read properties of undefined (reading 'getSnapshot')"
    const childId = await face!.fork({ sessionId: 'parent-1', increaseTitle: true })
    expect(childId).toBe('parent-1-forked')

    // Calling detached fork must also preserve this context
    const { fork } = face!
    const childId2 = await fork({ sessionId: 'parent-1' })
    expect(childId2).toBe('parent-1-forked')
  })

  it('forwards options faithfully to the underlying fork method', async () => {
    const received: unknown[] = []
    const service = {
      async fork(options: { sessionId: string; increaseTitle?: boolean }) {
        received.push(options)
        return 'child-123'
      },
    }

    const face = resolveHostFork(service)
    expect(face).toBeDefined()
    const result = await face!.fork({ sessionId: 'orig-sess', increaseTitle: true })
    expect(result).toBe('child-123')
    expect(received).toEqual([{ sessionId: 'orig-sess', increaseTitle: true }])
  })
})
