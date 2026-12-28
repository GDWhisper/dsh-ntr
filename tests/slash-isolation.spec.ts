/**
 * Slash isolation: while a conversation runs the ACP preset, the host's `/`
 * sources must not answer for it. The wrappers are per CALL — the source
 * objects are shared by every conversation — so every hook is exercised twice,
 * once as an ACP session and once as an ordinary one.
 */

import { describe, expect, it, vi } from 'vitest'
import { commandCandidates, createSlashIsolation, skillCandidates, slashAcpVerdict } from '../src/client/slash-isolation.ts'
import type { CommandUiContribution, CommandUiLike, SlashIsolationOptions, SlashSource } from '../src/client/slash-isolation.ts'
import type { AgentCommand } from '../src/client/store.ts'
import type { AgentSkillEntry } from '../src/protocol.ts'

interface HostSource extends SlashSource {
  calls: string[]
}

/** The host `command` source, narrowed to what isolation touches. */
function hostSource(): HostSource {
  const calls: string[] = []
  const source: HostSource = {
    trigger: '/',
    name: 'command',
    calls,
    candidates: async () => {
      calls.push('candidates')
      return [{ name: 'model', description: 'host model picker' }]
    },
    matchEnter: async () => {
      calls.push('matchEnter')
      return 'handled'
    },
    matchSpace: () => {
      calls.push('matchSpace')
      return { claim: { name: 'model' } }
    },
    onPick: () => {
      calls.push('onPick')
      return 'handled'
    },
    warm: () => { calls.push('warm') },
    lexicon: () => {
      calls.push('lexicon')
      return ['model']
    },
  }
  return source
}

function harness(overrides: Partial<SlashIsolationOptions> = {}, source = hostSource()) {
  const diags: string[] = []
  const options: SlashIsolationOptions = {
    sources: () => [source],
    verdict: sessionId => sessionId === ACP.sessionId,
    ensureVerdict: async sessionId => sessionId === ACP.sessionId,
    commands: () => [
      { name: 'model', description: 'switch the model', input: { hint: '<name>' } },
      { name: 'compact', description: 'compress the context' },
    ],
    skills: async () => undefined,
    skillInsertion: () => undefined,
    refresh: vi.fn(),
    onDiag: (line) => diags.push(line),
    ...overrides,
  }
  return { source, options, diags, isolation: createSlashIsolation(options) }
}

const ACP = { sessionId: 'chat-1' }
const ORDINARY = { sessionId: 'chat-2' }

describe('commandCandidates', () => {
  const commands: AgentCommand[] = [
    { name: 'model', description: 'switch the model', input: { hint: '<name>' } },
    { name: 'compact', description: 'compress the context' },
    { name: 'model', description: 'duplicate row' },
    { name: '', description: 'nameless' },
  ]

  it('keeps the agent order and maps name, description and the input hint', () => {
    expect(commandCandidates(commands, '')).toEqual([
      { name: 'model', description: 'switch the model', hint: '<name>' },
      { name: 'compact', description: 'compress the context' },
    ])
  })

  it('matches case-insensitive subsequences of the name, like the host ranker', () => {
    expect(commandCandidates(commands, 'COMP')).toEqual([{ name: 'compact', description: 'compress the context' }])
    // Subsequence, not substring: c…m…p is found in `compact`.
    expect(commandCandidates(commands, 'cmp')).toEqual([{ name: 'compact', description: 'compress the context' }])
    // Descriptions are not search keys — the host ranks names only.
    expect(commandCandidates(commands, 'context')).toEqual([])
    expect(commandCandidates(commands, 'nope')).toEqual([])
  })

  it('puts prefix hits first, then alignment score, then the agent order', () => {
    // The reported case: CodeBuddy declares these three, and `/compac` used to
    // list them in declaration order (`autocompact` first). The host's ranker
    // leads with the prefix hit, so the row the user almost certainly meant
    // comes first.
    const codebuddy: AgentCommand[] = [
      { name: 'autocompact' },
      { name: 'compact' },
      { name: '_compact' },
    ]
    const ranked = commandCandidates(codebuddy, 'compac')
    expect(ranked.map(row => row.name)).toEqual(['compact', '_compact', 'autocompact'])
    // An empty query keeps the agent's own order untouched.
    expect(commandCandidates(codebuddy, '').map(row => row.name))
      .toEqual(['autocompact', 'compact', '_compact'])
  })

  it('survives malformed command rows instead of dropping the whole menu', () => {
    const malformed = [null, 'model', { name: 42 }, { name: 'ok' }] as unknown as AgentCommand[]
    expect(commandCandidates(malformed, '')).toEqual([{ name: 'ok' }])
  })
})

describe('slashAcpVerdict', () => {
  it('trusts the staged row when it names a preset', () => {
    const snapshot = { current: 'chat-1', byId: { 'chat-1': { agentPreset: 'acp' } } }
    expect(slashAcpVerdict(snapshot, 'chat-1', () => false)).toBe(true)
    expect(slashAcpVerdict({ ...snapshot, byId: { 'chat-1': { agentPreset: 'standard' } } }, 'chat-1', () => true)).toBe(false)
  })

  it('reads the renderer current selection, not the first retained row', () => {
    const snapshot = {
      ids: ['acp', 'standard'],
      byId: {
        acp: { id: 'acp', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'acp' } },
        standard: { id: 'standard', retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } },
      },
    }
    expect(slashAcpVerdict(snapshot, 'standard', () => true, 'standard')).toBe(false)
    expect(slashAcpVerdict(snapshot, 'acp', () => false, 'acp')).toBe(true)
  })

  it('falls back to the host verdict while the row is silent, and answers undefined without one', () => {
    const snapshot = { current: 'chat-1', byId: { 'chat-1': {} } }
    expect(slashAcpVerdict(snapshot, 'chat-1', () => true)).toBe(true)
    expect(slashAcpVerdict(snapshot, 'chat-1', () => undefined)).toBeUndefined()
    // A session that is not the staged one can only be answered by its verdict.
    expect(slashAcpVerdict(snapshot, 'chat-9', id => (id === 'chat-9' ? false : true))).toBe(false)
  })
})

describe('createSlashIsolation', () => {
  it('serves the agent commands and never lets the host claim Enter in ACP mode', async () => {
    const { source, options, isolation } = harness()
    isolation.sync()

    expect(await source.candidates!(ACP, { query: '' })).toEqual([
      { name: 'model', description: 'switch the model', hint: '<name>' },
      { name: 'compact', description: 'compress the context' },
    ])
    expect(await source.candidates!(ACP, { query: 'MOD' })).toEqual([
      { name: 'model', description: 'switch the model', hint: '<name>' },
    ])
    expect(await source.matchEnter!(ACP, '/model', new AbortController().signal, { attachments: 0 })).toBeUndefined()
    expect(source.matchSpace!(ACP, '/model')).toBeUndefined()
    expect(source.onPick!({ candidate: { name: 'model' }, session: ACP })).toEqual({ text: '/model ' })
    source.warm!(ACP)
    expect(source.lexicon!(ACP)).toBeUndefined()

    // The host side was never consulted — not even its candidates.
    expect(source.calls).toEqual([])
    expect(options.refresh).not.toHaveBeenCalled()
  })

  it('serves the commands from ONE menu group, whichever order the sources registered in', async () => {
    // Both host sources bind `/` (the command catalog and the skill catalog).
    // Returning the agent list from each would draw it twice, so the command
    // group carries it and every other group is silenced.
    const skill: HostSource = {
      trigger: '/',
      name: 'skill',
      calls: [],
      candidates: async () => {
        skill.calls.push('candidates')
        return [{ name: 'dsh-skill' }]
      },
      onPick: () => 'handled',
    }
    const command = hostSource()
    const { isolation } = harness({ sources: () => [skill, command] })
    isolation.sync()

    expect(await command.candidates!(ACP, { query: '' })).toHaveLength(2)
    expect(await skill.candidates!(ACP, { query: '' })).toEqual([])
    expect(skill.calls).toEqual([])
    expect(command.calls).toEqual([])
    // An ordinary conversation still gets BOTH host groups.
    expect(await skill.candidates!(ORDINARY, { query: '' })).toEqual([{ name: 'dsh-skill' }])
  })

  it('awaits a command source that has to read the cache first', async () => {
    const { source, isolation } = harness({
      commands: async () => {
        await Promise.resolve()
        return [{ name: 'deferred', description: 'arrives later' }]
      },
    })
    isolation.sync()
    expect(await source.candidates!(ACP, { query: '' })).toEqual([{ name: 'deferred', description: 'arrives later' }])
  })

  it('hides argument-taking commands inside running text, like the host menu does', async () => {
    const { source, isolation } = harness()
    isolation.sync()
    expect(await source.candidates!(ACP, { query: '', position: 'inline' })).toEqual([
      { name: 'compact', description: 'compress the context' },
    ])
  })

  it('leaves ordinary conversations exactly as the host registered them', async () => {
    const { source, isolation } = harness({ verdict: () => false })
    isolation.sync()

    expect(await source.candidates!(ORDINARY, { query: '' })).toEqual([{ name: 'model', description: 'host model picker' }])
    expect(await source.matchEnter!(ORDINARY, '/model', new AbortController().signal, { attachments: 0 })).toBe('handled')
    expect(source.matchSpace!(ORDINARY, '/model')).toEqual({ claim: { name: 'model' } })
    expect(source.onPick!({ candidate: { name: 'model' }, session: ORDINARY })).toBe('handled')
    source.warm!(ORDINARY)
    expect(source.lexicon!(ORDINARY)).toEqual(['model'])
    expect(source.calls).toEqual(['candidates', 'matchEnter', 'matchSpace', 'onPick', 'warm', 'lexicon'])
  })

  it('asks the host once when no verdict is held, then shows nothing until an answer arrives', async () => {
    let answer: boolean | undefined
    const refresh = vi.fn()
    const ensureVerdict = vi.fn(async () => {
      answer = true
      return answer
    })
    const { source, isolation } = harness({ verdict: () => answer, ensureVerdict, refresh, commands: () => undefined })
    isolation.sync()

    // No verdict yet, no commands yet: the ask goes out and the menu stays
    // empty — it never falls back to the host catalog in the meantime.
    expect(await source.candidates!(ACP, { query: '' })).toEqual([])
    expect(ensureVerdict).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith('chat-1')

    // The verdict is held now, so no second ask — but commands are still
    // unknown, so the read is kicked again.
    await source.candidates!(ACP, { query: 'm' })
    expect(ensureVerdict).toHaveBeenCalledTimes(1)
  })

  it('throttles the host ask so ordinary typing cannot turn into RPC traffic', async () => {
    const ensureVerdict = vi.fn(async () => undefined)
    const { source, isolation } = harness({ verdict: () => undefined, ensureVerdict })
    isolation.sync()

    await source.candidates!(ACP, { query: '' })
    await source.candidates!(ACP, { query: 'm' })
    await source.candidates!(ACP, { query: 'mo' })
    expect(ensureVerdict).toHaveBeenCalledTimes(1)
  })

  it('does not add a hook the source never implemented', async () => {
    const bare: HostSource = { trigger: '/', name: 'skill', calls: [], candidates: async () => [] }
    const { isolation } = harness({}, bare)
    isolation.sync()

    expect(bare.matchEnter).toBeUndefined()
    expect(bare.matchSpace).toBeUndefined()
    expect(bare.matchClaim).toBeUndefined()
    expect(bare.warm).toBeUndefined()
  })

  it('leaves non-slash sources alone', async () => {
    const reference: HostSource = {
      trigger: '@',
      name: 'reference',
      calls: [],
      candidates: async () => {
        reference.calls.push('candidates')
        return [{ name: 'file' }]
      },
    }
    const { isolation } = harness({ sources: () => [reference] })
    isolation.sync()
    expect(await reference.candidates!(ACP, { query: '' })).toEqual([{ name: 'file' }])
    expect(reference.calls).toEqual(['candidates'])
  })

  it('wraps once across repeated syncs, and restores the host on dispose', async () => {
    const { source, isolation } = harness({ verdict: () => false })
    const candidates = source.candidates
    const matchEnter = source.matchEnter
    isolation.sync()
    isolation.sync()

    expect(await source.matchEnter!(ORDINARY, '/model', new AbortController().signal, { attachments: 0 })).toBe('handled')
    expect(source.calls).toEqual(['matchEnter'])

    isolation.dispose()
    expect(source.candidates).toBe(candidates)
    expect(source.matchEnter).toBe(matchEnter)
    expect(source.matchSpace).toBeDefined()
    // Disposing twice is a no-op, not a crash.
    isolation.dispose()
  })

  it('replaces a wrapper left by a previous instance (a plugin reload keeps the live sources)', async () => {
    const source = hostSource()
    const first = harness({ verdict: () => false }, source)
    first.isolation.sync()
    expect(await source.matchEnter!(ORDINARY, '/model', new AbortController().signal, { attachments: 0 })).toBe('handled')

    const second = harness({ verdict: () => true }, source)
    second.isolation.sync()
    // The second instance's verdict is the one that answers now.
    expect(await source.matchEnter!(ORDINARY, '/model', new AbortController().signal, { attachments: 0 })).toBeUndefined()

    // The first instance no longer owns the properties: its dispose must not
    // resurrect the host's hooks under the second instance.
    first.isolation.dispose()
    expect(await source.matchEnter!(ORDINARY, '/model', new AbortController().signal, { attachments: 0 })).toBeUndefined()
    second.isolation.dispose()
    expect(await source.matchEnter!(ORDINARY, '/model', new AbortController().signal, { attachments: 0 })).toBe('handled')
  })

  it('fails open when the registry is missing, and reports it once', () => {
    const diags: string[] = []
    const isolation = createSlashIsolation({
      sources: () => { throw new Error('no service') },
      verdict: () => undefined,
      ensureVerdict: async () => undefined,
      commands: () => undefined,
      skills: async () => undefined,
      skillInsertion: () => undefined,
      refresh: () => {},
      onDiag: line => diags.push(line),
    })
    expect(() => isolation.sync()).not.toThrow()
    isolation.sync()
    expect(diags).toEqual(['the slash registry is unavailable; host slash commands stay in charge'])
  })

  it('fails open on an unrecognized source shape, and still wraps the healthy one', async () => {
    const broken = { trigger: '/', name: 'weird', candidates: undefined } as unknown as HostSource
    const source = hostSource()
    const { isolation, diags } = harness({ sources: () => [broken, source] })
    isolation.sync()
    expect(diags).toContain('slash source "weird" has no candidates hook; left alone')
    expect(await source.candidates!(ACP, { query: '' })).toHaveLength(2)
  })

  it('reports idle again once the seam is in force after a failure', () => {
    let registry: SlashSource[] | undefined
    const diags: string[] = []
    const isolation = createSlashIsolation({
      sources: () => registry,
      verdict: () => true,
      ensureVerdict: async () => true,
      commands: () => [],
      skills: async () => undefined,
      skillInsertion: () => undefined,
      refresh: () => {},
      onDiag: line => diags.push(line),
    })
    isolation.sync()
    registry = [hostSource()]
    isolation.sync()
    expect(diags).toEqual([
      'the slash registry is unavailable; host slash commands stay in charge',
      'idle',
    ])
  })
})

describe('skillCandidates', () => {
  const rows: AgentSkillEntry[] = [
    { token: 'code-review', name: 'Code Review', description: 'review the diff', scope: 'project', folder: 'code-review', insertion: 'x' },
    { token: 'review-older', name: 'older', scope: 'global', folder: 'deep/review-older', insertion: 'x' },
    { token: 'unrelated', name: 'unrelated', scope: 'system', folder: 'elsewhere', insertion: 'x' },
  ]

  it('lists everything by token on an empty query', () => {
    expect(skillCandidates(rows, '').map(row => row.name)).toEqual(['code-review', 'review-older', 'unrelated'])
    expect(skillCandidates(rows, '')).toEqual([
      { name: 'code-review', description: 'review the diff', hint: 'project' },
      { name: 'review-older', description: 'older', hint: 'global' },
      { name: 'unrelated', description: 'unrelated', hint: 'system' },
    ])
  })

  it('scores three tiers ascending: prefix beats contain beats folder, misses drop', () => {
    // 'review' prefixes token `review-older` (0) and is contained in
    // `code-review` (1) and its name (1); the folder tier (2) only rescues
    // folder matches; `unrelated` matches nothing and drops.
    expect(skillCandidates(rows, 'review').map(row => row.name)).toEqual(['review-older', 'code-review'])
    expect(skillCandidates(rows, 'CODE').map(row => row.name)).toEqual(['code-review'])
    // Folder-only hit lands in the last tier.
    expect(skillCandidates(rows, 'deep').map(row => row.name)).toEqual(['review-older'])
    expect(skillCandidates(rows, 'nowhere')).toEqual([])
  })

  it('breaks score ties by token, and falls back to the name when no description exists', () => {
    const tied: AgentSkillEntry[] = [
      { token: 'b-row', name: 'same', scope: 'project', folder: 'b', insertion: 'x' },
      { token: 'a-row', name: 'same', scope: 'global', folder: 'a', insertion: 'x' },
    ]
    expect(skillCandidates(tied, '').map(row => row.name)).toEqual(['a-row', 'b-row'])
    expect(skillCandidates(tied, 'same')).toEqual([
      { name: 'a-row', description: 'same', hint: 'global' },
      { name: 'b-row', description: 'same', hint: 'project' },
    ])
  })

  it('survives malformed skill rows instead of dropping the whole menu', () => {
    const malformed = [null, 3, { token: '' }, { token: 'ok', name: 'ok', scope: 'project', folder: 'ok', insertion: 'x' }] as unknown as AgentSkillEntry[]
    expect(skillCandidates(malformed, '')).toEqual([{ name: 'ok', description: 'ok', hint: 'project' }])
  })
})

describe('createSlashIsolation skills', () => {
  /** The host `skill` source, narrowed to what isolation touches. */
  function skillHostSource(): HostSource {
    const calls: string[] = []
    return {
      trigger: '/',
      name: 'skill',
      calls,
      candidates: async () => {
        calls.push('candidates')
        return [{ name: 'dsh-skill', description: 'the host skill catalog' }]
      },
      onPick: () => {
        calls.push('onPick')
        return 'handled'
      },
    }
  }

  const SKILL_ROWS: AgentSkillEntry[] = [
    { token: 'code-review', name: 'Code Review', description: 'review it', scope: 'project', folder: 'code-review', insertion: 'use /code-review [Skill Path](.claude/skills/code-review)' },
    { token: 'release', name: 'release', scope: 'global', folder: 'release', insertion: 'use /release [Skill Path](/home/u/.claude/skills/release)' },
  ]

  it('gives the skill source the agent rows and keeps every other group silent, in either registration order', async () => {
    for (const skillFirst of [true, false]) {
      const skill = skillHostSource()
      const command = hostSource()
      const skills = vi.fn(async () => SKILL_ROWS)
      const isolation = createSlashIsolation({
        sources: () => (skillFirst ? [skill, command] : [command, skill]),
        verdict: () => true,
        ensureVerdict: async () => true,
        commands: () => [{ name: 'model', description: 'switch the model' }],
        skills,
        skillInsertion: () => undefined,
        refresh: () => {},
      })
      isolation.sync()

      expect(await skill.candidates!(ACP, { query: '' })).toEqual([
        { name: 'code-review', description: 'review it', hint: 'project' },
        { name: 'release', description: 'release', hint: 'global' },
      ])
      expect(await command.candidates!(ACP, { query: '' })).toEqual([{ name: 'model', description: 'switch the model' }])
      // The host side was never consulted on either source.
      expect(skill.calls).toEqual([])
      expect(command.calls).toEqual([])
      expect(skills).toHaveBeenCalledWith('chat-1')
      isolation.dispose()
    }
  })

  it('keeps a third `/` source silent in ACP mode', async () => {
    const third: HostSource = {
      trigger: '/',
      name: 'other',
      calls: [],
      candidates: async () => [{ name: 'host-native' }],
    }
    const { source, isolation } = harness({ sources: () => [hostSource(), skillHostSource(), third] })
    isolation.sync()
    expect(await third.candidates!(ACP, { query: '' })).toEqual([])
    expect(await source.candidates!(ORDINARY, { query: '' })).toEqual([{ name: 'model', description: 'host model picker' }])
  })

  it('leaves ordinary conversations on the skill source exactly as the host registered them', async () => {
    const skill = skillHostSource()
    const { isolation } = harness({
      sources: () => [skill],
      verdict: () => false,
      skills: async () => SKILL_ROWS,
      skillInsertion: () => 'nope',
    })
    isolation.sync()
    expect(await skill.candidates!(ORDINARY, { query: '' })).toEqual([{ name: 'dsh-skill', description: 'the host skill catalog' }])
    expect(skill.onPick!({ candidate: { name: 'dsh-skill' }, session: ORDINARY })).toBe('handled')
    expect(skill.calls).toEqual(['candidates', 'onPick'])
  })

  it('inserts the resolved draft text on a skill pick, and nothing when the token is not the current agent\'s', async () => {
    const skill = skillHostSource()
    const command = hostSource()
    const { isolation } = harness({
      sources: () => [command, skill],
      skills: async () => SKILL_ROWS,
      skillInsertion: (_sessionId, token) => (token === 'code-review' ? 'use /code-review [Skill Path](.claude/skills/code-review)' : undefined),
    })
    isolation.sync()
    expect(skill.onPick!({ candidate: { name: 'code-review' }, session: ACP })).toEqual({
      text: 'use /code-review [Skill Path](.claude/skills/code-review)',
    })
    // Unknown token (the binding moved): fail-closed, nothing inserted.
    expect(skill.onPick!({ candidate: { name: 'release' }, session: ACP })).toBeUndefined()
    // The command role is untouched by the skill pick path.
    expect(command.onPick!({ candidate: { name: 'model' }, session: ACP })).toEqual({ text: '/model ' })
  })

  it('answers an empty menu when the skills read fails instead of failing the menu', async () => {
    const skill = skillHostSource()
    const { isolation } = harness({
      sources: () => [hostSource(), skill],
      skills: async () => { throw new Error('rpc down') },
    })
    isolation.sync()
    expect(await skill.candidates!(ACP, { query: '' })).toEqual([])
    expect(await skill.candidates!(ORDINARY, { query: '' })).toEqual([{ name: 'dsh-skill', description: 'the host skill catalog' }])
  })

  it('carries the command fallback and the skill role side by side when no command source exists', async () => {
    // No `command`-named source: the fallback hands the command role to the
    // first `/` source (`other`), and the skill role still works on its own.
    const other: HostSource = {
      trigger: '/',
      name: 'other',
      calls: [],
      candidates: async () => [{ name: 'host-native' }],
      onPick: () => 'handled',
    }
    const skill = skillHostSource()
    const { isolation } = harness({
      // `other` registers FIRST so the command fallback (the first `/` source)
      // lands on it; the skill role stays name-only.
      sources: () => [other, skill],
      commands: () => [{ name: 'agent-cmd', description: 'the agent command' }],
      skills: async () => SKILL_ROWS,
      skillInsertion: () => 'use /code-review [Skill Path](x)',
    })
    isolation.sync()
    expect(await other.candidates!(ACP, { query: '' })).toEqual([{ name: 'agent-cmd', description: 'the agent command' }])
    expect(await skill.candidates!(ACP, { query: '' })).toEqual([
      { name: 'code-review', description: 'review it', hint: 'project' },
      { name: 'release', description: 'release', hint: 'global' },
    ])
  })

  it('keeps the command role when the fallback IS the skill source: commands win, skills stay silent', async () => {
    // A single `/` source named `skill`: the command fallback lands on it, so
    // it answers the agent COMMANDS; the skill rows never appear (the
    // same-source conflict rule — commands are the existing contract).
    const skill = skillHostSource()
    const { isolation } = harness({
      sources: () => [skill],
      commands: () => [{ name: 'agent-cmd', description: 'the agent command' }],
      skills: async () => SKILL_ROWS,
      skillInsertion: () => 'use /code-review [Skill Path](x)',
    })
    isolation.sync()
    expect(await skill.candidates!(ACP, { query: '' })).toEqual([{ name: 'agent-cmd', description: 'the agent command' }])
    // Its pick follows the command role, not the skill insertion.
    expect(skill.onPick!({ candidate: { name: 'agent-cmd' }, session: ACP })).toEqual({ text: '/agent-cmd ' })
  })

  it('preserves the host file action inside the command menu without reading the host command catalog', async () => {
    const icon = { name: 'paperclip' }
    const fileContribution: CommandUiContribution = {
      name: 'file',
      label: () => '文件',
      icon,
      available: session => session.sessionId === ACP.sessionId,
      ui: { kind: 'action' },
    }
    const commandUi: CommandUiLike = {
      live: { contributions: new Map([['file', fileContribution], ['goal', { name: 'goal', available: () => true, ui: { kind: 'action' } }]]) },
      t: key => (key === 'section.add' ? '添加' : key === 'section.commands' ? '指令' : key),
    }
    const source = hostSource()
    const { isolation } = harness({
      commandUi: () => commandUi,
      commands: () => [
        { name: 'file', description: 'agent file command' },
        { name: 'compact', description: 'compress the context' },
      ],
    }, source)
    isolation.sync()

    const rows = await source.candidates!(ACP, { query: '' })
    expect(rows).toEqual([
      { name: 'file', label: '文件', icon, section: '添加' },
      { name: 'file', description: 'agent file command', section: '指令' },
      { name: 'compact', description: 'compress the context', section: '指令' },
    ])
    // Host catalog was never queried.
    expect(source.calls).toEqual([])

    // Picking the preserved host row delegates to originals.onPick.
    expect(source.onPick!({ candidate: rows[0], session: ACP })).toBe('handled')
    expect(source.calls).toEqual(['onPick'])

    // Picking the agent's own `/file` command still inserts draft text.
    expect(source.onPick!({ candidate: rows[1], session: ACP })).toEqual({ text: '/file ' })
    expect(source.calls).toEqual(['onPick'])

    // Blind Enter on `/file` stays agent-owned (never claimed by the host).
    expect(await source.matchEnter!(ACP, '/file', new AbortController().signal, { attachments: 0 })).toBeUndefined()

    // Inline `+` click keeps the file action; search matches name or label and drops section headers.
    expect(await source.candidates!(ACP, { query: '', position: 'inline' })).toEqual([
      { name: 'file', label: '文件', icon, section: '添加' },
      { name: 'file', description: 'agent file command', section: '指令' },
      { name: 'compact', description: 'compress the context', section: '指令' },
    ])
    expect(await source.candidates!(ACP, { query: '文件' })).toEqual([
      { name: 'file', label: '文件', icon },
    ])
    expect(await source.candidates!(ACP, { query: 'fi' })).toEqual([
      { name: 'file', label: '文件', icon },
      { name: 'file', description: 'agent file command' },
    ])
    expect(await source.candidates!(ACP, { query: 'comp' })).toEqual([
      { name: 'compact', description: 'compress the context' },
    ])
  })

  it('keeps the file action visible before agent commands load, and still triggers a throttled refresh', async () => {
    const refresh = vi.fn()
    const commandUi: CommandUiLike = {
      live: {
        contributions: new Map([['file', { name: 'file', label: () => 'File', available: () => true, ui: { kind: 'action' } }]]),
      },
    }
    const source = hostSource()
    const { isolation } = harness({
      commandUi: () => commandUi,
      commands: () => undefined,
      refresh,
      sectionLabels: () => ({ add: 'Add', commands: 'Commands' }),
    }, source)
    isolation.sync()

    expect(await source.candidates!(ACP, { query: '' })).toEqual([
      { name: 'file', label: 'File', section: 'Add' },
    ])
    expect(refresh).toHaveBeenCalledWith(ACP.sessionId)
    expect(source.calls).toEqual([])
  })

  it('omits the file action when unavailable, throwing, non-action, or on a non-command fallback source', async () => {
    const source = hostSource()
    const unavailableUi: CommandUiLike = {
      live: {
        contributions: new Map([['file', { name: 'file', available: () => false, ui: { kind: 'action' } }]]),
      },
    }
    const throwingUi: CommandUiLike = {
      live: {
        contributions: new Map([['file', { name: 'file', available: () => { throw new Error('boom') }, ui: { kind: 'action' } }]]),
      },
    }
    const popupUi: CommandUiLike = {
      live: {
        contributions: new Map([['file', { name: 'file', available: () => true, ui: { kind: 'popup' } }]]),
      },
    }
    const okUi: CommandUiLike = {
      live: {
        contributions: new Map([['file', { name: 'file', label: () => 'File', available: () => true, ui: { kind: 'action' } }]]),
      },
    }

    for (const ui of [unavailableUi, throwingUi, popupUi]) {
      const { source: s, isolation } = harness({ commandUi: () => ui })
      isolation.sync()
      expect(await s.candidates!(ACP, { query: '' })).toEqual([
        { name: 'model', description: 'switch the model', hint: '<name>' },
        { name: 'compact', description: 'compress the context' },
      ])
      isolation.dispose()
    }

    // Fallback non-command source must never receive host commandUi actions.
    const fallback: HostSource = {
      trigger: '/',
      name: 'other',
      calls: [],
      candidates: async () => [],
      onPick: () => 'handled',
    }
    const { isolation } = harness({ sources: () => [fallback], commandUi: () => okUi })
    isolation.sync()
    expect(await fallback.candidates!(ACP, { query: '' })).toEqual([
      { name: 'model', description: 'switch the model', hint: '<name>' },
      { name: 'compact', description: 'compress the context' },
    ])
    expect(fallback.onPick!({ candidate: { name: 'file' }, session: ACP })).toEqual({ text: '/file ' })
    expect(source.calls).toEqual([])
  })

  it('handles empty agent commands, non-ACP sessions, and defensive commandUi fallbacks', async () => {
    const okUi: CommandUiLike = {
      live: {
        contributions: new Map([['file', {
          name: 'file',
          label: () => { throw new Error('label boom') },
          description: () => { throw new Error('desc boom') },
          available: () => true,
          ui: { kind: 'action' },
        }]]),
      },
      t: key => (key === 'section.add' ? 'command.section.add' : (() => { throw new Error('t boom') })()),
    }
    const source = hostSource()
    const { isolation } = harness({
      commandUi: () => okUi,
      commands: () => [],
      sectionLabels: () => ({ add: '添加', commands: '指令' }),
    }, source)
    isolation.sync()

    // Empty agent commands: only the `file` row under the fallback Add section, no dangling Commands row.
    expect(await source.candidates!(ACP, { query: '' })).toEqual([
      { name: 'file', section: '添加' },
    ])
    // Non-ACP session delegates directly without duplication.
    expect(await source.candidates!(ORDINARY, { query: '' })).toEqual([
      { name: 'model', description: 'host model picker' },
    ])
    expect(source.calls).toEqual(['candidates'])

    // Throwing `commandUi()` or missing `live` degrades cleanly to agent commands only.
    for (const badUi of [
      () => { throw new Error('svc boom') },
      () => ({}),
    ]) {
      const s = hostSource()
      const h = harness({ commandUi: badUi }, s)
      h.isolation.sync()
      expect(await s.candidates!(ACP, { query: '' })).toEqual([
        { name: 'model', description: 'switch the model', hint: '<name>' },
        { name: 'compact', description: 'compress the context' },
      ])
      h.isolation.dispose()
    }
  })

  it('preserves /file from the 0.4.0 top-level commandUi.contributions Map and falls back from a non-Map one', async () => {
    const fileContribution: CommandUiContribution = {
      name: 'file',
      label: () => 'File',
      available: () => true,
      ui: { kind: 'action' },
    }
    const topLevel: CommandUiLike = { contributions: new Map([['file', fileContribution]]) }
    const { source: s1, isolation: i1 } = harness({ commandUi: () => topLevel })
    i1.sync()
    const rows1 = await s1.candidates!(ACP, { query: '' })
    expect(rows1.some(r => r.name === 'file' && r.label === 'File')).toBe(true)
    expect(s1.onPick!({ candidate: rows1[0], session: ACP })).toBe('handled')
    i1.dispose()

    const fallbackUi: CommandUiLike = {
      contributions: {} as never,
      live: { contributions: new Map([['file', fileContribution]]) },
    }
    const { source: s2, isolation: i2 } = harness({ commandUi: () => fallbackUi })
    i2.sync()
    const rows2 = await s2.candidates!(ACP, { query: '' })
    expect(rows2.some(r => r.name === 'file' && r.label === 'File')).toBe(true)
    i2.dispose()
  })

  it('silences matchClaim for ACP sessions, passes it through for ordinary ones, and restores it on dispose', async () => {
    const hostClaim = { token: '/goal', submit: vi.fn() }
    const matchClaim = vi.fn(async (_session: { sessionId: string }, _token: string, _signal: AbortSignal) => hostClaim)
    const source: HostSource = { ...hostSource(), matchClaim }
    const { isolation } = harness({}, source)
    isolation.sync()
    expect(source.matchClaim).not.toBe(matchClaim)

    const signal = new AbortController().signal
    expect(await source.matchClaim!(ACP, '/goal', signal)).toBeUndefined()
    expect(matchClaim).not.toHaveBeenCalled()

    const receiverChecks: unknown[] = []
    matchClaim.mockImplementation(function (this: unknown, _session, _token, _signal) {
      receiverChecks.push(this)
      return Promise.resolve(hostClaim)
    })
    expect(await source.matchClaim!(ORDINARY, '/goal', signal)).toBe(hostClaim)
    expect(matchClaim).toHaveBeenCalledWith(ORDINARY, '/goal', signal)
    expect(receiverChecks).toEqual([source])

    isolation.dispose()
    expect(source.matchClaim).toBe(matchClaim)
    expect(await source.matchClaim!(ACP, '/goal', signal)).toBe(hostClaim)
  })
})
