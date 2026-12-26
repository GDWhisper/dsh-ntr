import { describe, expect, it } from 'vitest'
import {
  agyCleanRedirectHome,
  agyConversationsCleanArgs,
  agyDryRunConfirmsSession,
  cleanCliDetail,
  codeBuddyConfigDir,
  hasAgyCleanSkip,
  nativeSessionCanDelete,
  nativeSessionCanList,
  nativeSessionDeleteSource,
  nativeSessionFileIdOk,
  nativeSessionListSource,
  parseCodeBuddyTranscriptLine,
  sameCwdForList,
} from '../../src/impl.ts'
import type { AcpAgentDef } from '../../src/protocol.ts'

const def = (command: string, args: string[]): AcpAgentDef => ({ id: 'a', command, args }) as unknown as AcpAgentDef

describe('native session fallback source selection', () => {
  it('picks ACP first whenever native capabilities are advertised, even for agy/codebuddy', () => {
    const agy = def('agy', ['acp'])
    const cb = def('codebuddy', ['--acp'])
    expect(nativeSessionListSource(cb, { list: true, delete: false })).toBe('acp')
    expect(nativeSessionDeleteSource(agy, { list: true, delete: true })).toBe('acp')
    expect(nativeSessionDeleteSource(cb, { list: false, delete: true })).toBe('acp')
    expect(nativeSessionCanList(cb, { list: true, delete: false })).toBe(true)
    expect(nativeSessionCanDelete(agy, { list: true, delete: true })).toBe(true)
  })

  it('falls back to agy CLI delete (ACP list kept) and CodeBuddy disk list + disk delete when undeclared', () => {
    const agy = def('agy', ['acp'])
    const cb = def('codebuddy', ['--acp'])
    const cbAlias = def('cbc.exe', ['--acp'])
    expect(nativeSessionListSource(agy, { list: true, delete: false })).toBe('acp')
    expect(nativeSessionDeleteSource(agy, { list: true, delete: false })).toBe('cli')
    expect(nativeSessionCanList(agy, undefined)).toBe(false)
    expect(nativeSessionCanDelete(agy, { list: true, delete: false })).toBe(true)

    for (const d of [cb, cbAlias]) {
      expect(nativeSessionListSource(d, undefined)).toBe('disk')
      expect(nativeSessionDeleteSource(d, { list: false, delete: false })).toBe('disk')
      expect(nativeSessionCanList(d, { list: false, delete: false })).toBe(true)
      expect(nativeSessionCanDelete(d, { list: false, delete: false })).toBe(true)
    }
  })

  it('leaves non-fallback agents on plain ACP semantics', () => {
    const other = def('pi', ['--acp'])
    expect(nativeSessionListSource(other, undefined)).toBe('acp')
    expect(nativeSessionDeleteSource(other, { list: true, delete: false })).toBe('acp')
    expect(nativeSessionCanList(other, { list: false, delete: true })).toBe(false)
    expect(nativeSessionCanDelete(other, { list: true, delete: false })).toBe(false)
    // Command must actually be the ACP entry (`--acp` / `acp`), not just the binary name.
    expect(nativeSessionCanDelete(def('codebuddy', []), undefined)).toBe(false)
    expect(nativeSessionCanDelete(def('agy', []), undefined)).toBe(false)
  })
})

describe('nativeSessionFileIdOk', () => {
  it('accepts UUID-shaped ids and refuses traversal, shell/ADS/trailing-dot chars and leading dashes', () => {
    expect(nativeSessionFileIdOk('01a1b181-2f2d-70eb-80ef-893f22fd9434')).toBe(true)
    for (const bad of ['', '.', '..', '-y', '--older-than', '../evil', 'a/b', 'a\\b', 'a\0b', 'a\nb', 'a:b', 'a%b', 'a"b', 'a&b', 'a b', 'a..b', 'a.', 'x'.repeat(300), 42, undefined]) {
      expect(nativeSessionFileIdOk(bad)).toBe(false)
    }
  })
})

describe('agyConversationsCleanArgs', () => {
  it('puts flags strictly before the positional session id', () => {
    expect(agyConversationsCleanArgs('id-1', true)).toEqual(['conversations', 'clean', '--dry-run', 'id-1'])
    expect(agyConversationsCleanArgs('id-1', false)).toEqual(['conversations', 'clean', '--yes', 'id-1'])
    expect(() => agyConversationsCleanArgs('-y', false)).toThrow(expect.objectContaining({ code: 'bad_payload' }))
  })
})

describe('agyCleanRedirectHome', () => {
  it('extracts X from <X>/.gemini/antigravity-cli and refuses every other layout', () => {
    expect(agyCleanRedirectHome('C:\\Users\\Alice\\.gemini\\antigravity-cli\\', true)).toBe('C:\\Users\\Alice')
    expect(agyCleanRedirectHome('/home/alice/.gemini/antigravity-cli', false)).toBe('/home/alice')
    expect(agyCleanRedirectHome('/home/alice/.gemini/antigravity', false)).toBeUndefined()
    expect(agyCleanRedirectHome('/custom/store/antigravity-cli', false)).toBeUndefined()
    expect(agyCleanRedirectHome('/.gemini/antigravity-cli', false)).toBeUndefined()
  })
})

describe('codeBuddyConfigDir & sameCwdForList', () => {
  it('resolves CODEBUDDY_CONFIG_DIR or the home default', () => {
    expect(codeBuddyConfigDir({ CODEBUDDY_CONFIG_DIR: ' D:\\cb-home\\ ' }, 'C:\\Users\\a', true)).toBe('D:\\cb-home')
    expect(codeBuddyConfigDir({}, 'C:\\Users\\a\\', true)).toBe('C:\\Users\\a\\.codebuddy')
    expect(codeBuddyConfigDir({}, '/home/a/', false)).toBe('/home/a/.codebuddy')
    expect(codeBuddyConfigDir({ CODEBUDDY_CONFIG_DIR: 'C:\\' }, 'C:\\Users\\a', true)).toBe('C:\\')
    expect(codeBuddyConfigDir({}, 'C:\\', true)).toBe('C:\\.codebuddy')
    expect(codeBuddyConfigDir({}, '/', false)).toBe('/.codebuddy')
  })

  it('compares paths case-insensitively for Windows-shaped paths and byte-exact on POSIX', () => {
    expect(sameCwdForList('M:\\Coding\\dsh-ntr\\', 'm:\\coding\\DSH-NTR')).toBe(true)
    expect(sameCwdForList('/work/A', '/work/a')).toBe(false)
    expect(sameCwdForList('/work/a', '/work/ab')).toBe(false)
  })
})

describe('parseCodeBuddyTranscriptLine & cleanCliDetail', () => {
  it('extracts cwd, session-meta id and ai-title / title, never tool names', () => {
    expect(parseCodeBuddyTranscriptLine('{"type":"session-meta","sessionId":"s-1"}')).toEqual({ sessionId: 's-1' })
    expect(parseCodeBuddyTranscriptLine('{"type":"message","cwd":"m:\\\\work\\\\x"}')).toEqual({ cwd: 'm:\\work\\x' })
    expect(parseCodeBuddyTranscriptLine('{"type":"ai-title","aiTitle":"  Hello   World  "}')).toEqual({ title: 'Hello World' })
    expect(parseCodeBuddyTranscriptLine('{"type":"function_call","name":"Bash"}')).toEqual({})
    expect(parseCodeBuddyTranscriptLine('not json')).toEqual({})
    expect(parseCodeBuddyTranscriptLine('[]')).toEqual({})
  })

  it('hasAgyCleanSkip matches every measured non-zero skip template and never trips on 0 or deletes', () => {
    const yes = [
      'Skipping 1 conversation(s) open in another process.',
      'Skipped 2 conversation(s) that became active before deletion.',
      'Skipped 1 active conversation(s) currently open in another process.',
      'Skipping 3 active conversation(s) currently open in another process.',
      'Skipping 1 conversation(s) modified in the last 5m.',
    ]
    for (const text of yes) expect(hasAgyCleanSkip(text)).toBe(true)
    expect(hasAgyCleanSkip('Skipped 0 conversation(s). Skipping 0 conversation(s) open in another process.')).toBe(false)
    expect(hasAgyCleanSkip('Deleted 1 conversation(s).')).toBe(false)
  })

  it('agyDryRunConfirmsSession requires an indented data row, not summary prose or a prefix of another id', () => {
    const out = [
      'Matched 1 main conversation(s) and 1 subagent(s) to delete (4.3 MB on disk):',
      '  ID                                       SIZE      MODIFIED    ROLE      TITLE',
      '  771886e4-8090-453f-8961-076f1ca8567a     1.5 MB  2026-11-11  main      Title',
      '  └─ ecfb4b3b-9782-452f-8be9-a624c7cc1073  2.8 MB  2026-11-11  subagent  (untitled)',
      'Dry run only; no changes made.',
      'Matched 1',
    ].join('\n')
    expect(agyDryRunConfirmsSession(out, '771886e4-8090-453f-8961-076f1ca8567a')).toBe(true)
    expect(agyDryRunConfirmsSession(out, 'ecfb4b3b-9782-452f-8be9-a624c7cc1073')).toBe(true)
    expect(agyDryRunConfirmsSession(out, '771886')).toBe(false)
    expect(agyDryRunConfirmsSession(out, 'Dry')).toBe(false)
    expect(agyDryRunConfirmsSession(out, '1')).toBe(false)
    expect(agyDryRunConfirmsSession(out, '')).toBe(false)
  })

  it('prefers stderr, strips ANSI/control characters and bounds length', () => {
    const text = cleanCliDetail('out', '  \u001b[31mError:\u001b[0m bad\u0007 thing\n\n', 20)
    expect(text).toContain('Error: bad thing')
    expect(text.length).toBeLessThanOrEqual(20)
    expect(cleanCliDetail('only stdout', '   ')).toBe('only stdout')
  })
})
