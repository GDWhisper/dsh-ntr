import { describe, expect, it, vi } from 'vitest'
import {
  EXCERPT_TOOL_ARGS_MAX_CHARS,
  EXCERPT_TOOL_RESULT_MAX_CHARS,
  MAX_SESSION_EXCERPT_MAX_CHARS,
  MAX_SESSION_EXCERPT_TURNS,
  normalizeExcerptLimits,
  renderSessionExcerpt,
  stripInternalEnvelopes,
  type SessionExcerptEventLike,
} from '../src/impl/assistant-session-excerpt.ts'
import { executeAssistantTool, type AssistantToolDeps } from '../src/bridge/assistant-tools.ts'

/** Matches real DSH `SessionEventMap['user/message']`: `data` IS the `UserMessage` directly. */
function userEv(content: string | unknown[], sourceKind: string | null = 'user'): SessionExcerptEventLike {
  return {
    type: 'user/message',
    data: {
      role: 'user',
      content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
      ...(sourceKind === null ? {} : { source: { kind: sourceKind } }),
    },
  }
}

function assistantEv(content: unknown, interrupted = false): SessionExcerptEventLike {
  return {
    type: 'assistant/message',
    data: {
      message: { role: 'assistant', content },
      ...(interrupted ? { interrupted: true } : {}),
    },
  }
}

function toolResultEv(text: string, isError = false, error?: { name?: string; code?: string; reason?: string }): SessionExcerptEventLike {
  return {
    type: 'tool/result',
    data: {
      message: { role: 'tool', isError, content: text === '' ? [] : [{ type: 'text', text }] },
      ...(error === undefined ? {} : { error }),
    },
  }
}

describe('stripInternalEnvelopes & renderSessionExcerpt', () => {
  it('handles nested, mismatched, attributed, and unclosed internal envelopes cleanly', () => {
    expect(stripInternalEnvelopes('<assistant-memory>outer <assistant-memory>inner</assistant-memory> leak</assistant-memory>KEEP')).toBe('KEEP')
    expect(stripInternalEnvelopes('<assistant-memory>a</assistant-memory>SAFE<memory-update >unclosed')).toBe('SAFE')
    expect(stripInternalEnvelopes('SAFE<assistant-memory>a</conversation-summary>unclosed')).toBe('SAFE')
    expect(stripInternalEnvelopes('before <conversation-summary>hidden</conversation-summary> after')).toBe('before  after')
  })

  it('parses real DSH user/message shape, requires source.kind === user, handles files, interrupted, and error fallbacks', () => {
    const events: SessionExcerptEventLike[] = [
      { type: 'system/message', data: { message: { role: 'system', content: 'secret sys' } } },
      { type: 'developer/message', data: { message: { role: 'developer', content: 'dev msg' } } },
      userEv('missing source', null),
      userEv('remembered profile', 'dsh-mnemon'),
      userEv('AGENTS.md rules', 'agent-instructions'),
      userEv('<assistant-memory>\nGlobal: foo\n</assistant-memory>\nReal goal: fix login'),
      assistantEv([
        { type: 'text', text: 'Checking files.' },
        { type: 'tool-call', name: 'read_file', arguments: JSON.stringify({ path: 'a'.repeat(400) }) },
      ], true),
      toolResultEv('<memory-update>secret</memory-update>' + 'X'.repeat(800), true),
      toolResultEv('', true, { code: 'ENOENT', reason: 'missing file' }),
      userEv([{ type: 'file', attachment: { name: 'notes.md' } }]),
    ]
    const res = renderSessionExcerpt(events)
    expect(res.totalTurns).toBe(2)
    expect(res.includedTurns).toBe(2)
    expect(res.text).toContain('Real goal: fix login')
    expect(res.text).toContain('[interrupted]')
    expect(res.text).toContain('ENOENT: missing file')
    expect(res.text).toContain('[file: notes.md]')
    expect(res.text).not.toContain('missing source')
    expect(res.text).not.toContain('secret sys')
    expect(res.text).not.toContain('dev msg')
    expect(res.text).not.toContain('remembered profile')
    expect(res.text).not.toContain('AGENTS.md rules')
    expect(res.text).not.toContain('<assistant-memory>')
    expect(res.text).not.toContain('<memory-update>')
    expect(res.text.length).toBeLessThan(EXCERPT_TOOL_ARGS_MAX_CHARS + EXCERPT_TOOL_RESULT_MAX_CHARS + 300)
  })

  it('preserves Turn 1 + most recent turns with omission marker when exceeding maxTurns', () => {
    const events: SessionExcerptEventLike[] = []
    for (let i = 1; i <= 10; i++) {
      events.push(userEv(`Goal ${String(i)}`))
      events.push(assistantEv([{ type: 'text', text: `Answer ${String(i)}` }]))
    }
    const res = renderSessionExcerpt(events, { maxTurns: 3, maxChars: 12_000 })
    expect(res.totalTurns).toBe(10)
    expect(res.includedTurns).toBe(4)
    expect(res.omittedTurns).toBe(6)
    expect(res.truncated).toBe(true)
    expect(res.text).toContain('### Turn 1')
    expect(res.text).toContain('[省略 6 轮]')
    expect(res.text).toContain('### Turn 8')
    expect(res.text).toContain('### Turn 10')
    expect(res.text).not.toContain('### Turn 4')
  })

  it('keeps both opening and final conclusion when a single oversized turn exceeds maxChars', () => {
    const events: SessionExcerptEventLike[] = [
      userEv(`START_GOAL ${'x'.repeat(2_000)} END_CONCLUSION`),
    ]
    const res = renderSessionExcerpt(events, { maxTurns: 1, maxChars: 500 })
    expect(res.truncated).toBe(true)
    expect(res.text).toContain('START_GOAL')
    expect(res.text).toContain('END_CONCLUSION')
    expect(res.text.length).toBeLessThanOrEqual(500)
  })

  it('clamps untrusted maxTurns and maxChars limits safely', () => {
    expect(normalizeExcerptLimits({ maxTurns: 999, maxChars: 999_999 })).toEqual({
      maxTurns: MAX_SESSION_EXCERPT_TURNS,
      maxChars: MAX_SESSION_EXCERPT_MAX_CHARS,
    })
    expect(normalizeExcerptLimits({ maxTurns: -5, maxChars: 10 })).toEqual({
      maxTurns: 1,
      maxChars: 500,
    })
  })
})

describe('assistant_read_session_summary with includeRecentTurns', () => {
  const makeDeps = (overrides?: Partial<AssistantToolDeps>): AssistantToolDeps => ({
    listWorkspaces: () => [],
    getDefaultWorkspaceId: () => undefined,
    getSnapshot: async () => ({
      settings: { sidebarPanelEnabled: true, floatingOrbEnabled: false },
      binding: { state: 'ready' },
      items: [
        {
          sessionId: 's-1',
          source: 'native',
          kind: 'native',
          title: 'Bug hunt',
          status: 'finished',
          updatedAt: 100,
          unread: false,
          canDecideInline: false,
          archived: true,
        },
      ],
      badge: { attention: 0, failedUnread: 0, finishedUnread: 0, running: 0, tone: 'none', count: 0 },
      generatedAt: 100,
    }),
    dispatchTask: async () => ({ ok: false, error: 'disabled', message: 'no' }),
    dismissNotification: () => ({ ok: true }),
    ...overrides,
  })

  it('does not read surface events when includeRecentTurns is omitted or false', async () => {
    const readSessionSurface = vi.fn(async () => [userEv('hi')])
    const res = await executeAssistantTool(makeDeps({ readSessionSurface }), 'assistant_read_session_summary', { sessionId: 's-1' })
    expect(res.isError).toBe(false)
    expect(readSessionSurface).not.toHaveBeenCalled()
    expect(JSON.parse(res.text).recentTurns).toBeUndefined()
    expect(JSON.parse(res.text).archived).toBe(true)
  })

  it('returns bounded recentTurns when includeRecentTurns is true and refuses hidden sessions', async () => {
    const readSessionSurface = vi.fn(async () => [
      userEv('First question'),
      assistantEv([{ type: 'text', text: 'First answer' }]),
    ])
    const okRes = await executeAssistantTool(
      makeDeps({ readSessionSurface, isSessionHidden: id => id === 'secret' }),
      'assistant_read_session_summary',
      { sessionId: 's-1', includeRecentTurns: true, maxTurns: 99, maxChars: 999_999 },
    )
    expect(okRes.isError).toBe(false)
    const parsed = JSON.parse(okRes.text)
    expect(parsed.recentTurns.includedTurns).toBe(1)
    expect(parsed.recentTurns.text).toContain('First question')

    const hiddenRes = await executeAssistantTool(
      makeDeps({ readSessionSurface, isSessionHidden: id => id === 'secret' }),
      'assistant_read_session_summary',
      { sessionId: 'secret', includeRecentTurns: true },
    )
    expect(hiddenRes.isError).toBe(true)
    expect(readSessionSurface).toHaveBeenCalledTimes(1)
  })
})
