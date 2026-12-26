/**
 * One-click install: the preset recipe → the exact command line the row shows →
 * the run that `agent/install` performs.
 *
 * Kept beside the other bridge-door tests because the plan is resolved by the
 * host from `AGENT_PRESETS`; nothing here spawns an agent, and the runner is
 * always injected so a test can never reach npm or a vendor script.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AgentAdminService, type AgentAdminHost } from '../../src/bridge/agent-admin-service.ts'
import { detectHostAgents, installPlanForAgent, resolveInstallPlan } from '../../src/bridge/process.ts'
import { AGENT_PRESETS } from '../../src/bridge/state-paths.ts'
import { DEFAULT_KNOWN_PRESETS } from '../../src/client/store/presets.ts'
import { validateAgentDef } from '../../src/impl.ts'

/**
 * The service under test only reads definitions through its host and asks
 * whether a process slot exists; nothing else is exercised here.
 */
const hostStub = (running = false) => ({
  defOf: () => undefined,
  defs: () => [],
  hasBridge: () => running,
}) as unknown as AgentAdminHost

describe('install plan resolution', () => {
  it('turns an npm recipe into the global install line and keeps the package host-side', () => {
    expect(resolveInstallPlan({ kind: 'npm', package: '@google/gemini-cli' }, 'linux')).toEqual({
      kind: 'npm',
      command: 'npm install -g @google/gemini-cli',
      package: '@google/gemini-cli',
    })
  })

  it('picks the vendor script for the platform actually running', () => {
    const recipe = { kind: 'script' as const, posix: 'curl -fsSL https://x/install.sh | sh', windows: 'irm https://x/install.ps1 | iex' }
    expect(resolveInstallPlan(recipe, 'win32')).toEqual({ kind: 'script', command: 'irm https://x/install.ps1 | iex' })
    expect(resolveInstallPlan(recipe, 'linux')).toEqual({ kind: 'script', command: 'curl -fsSL https://x/install.sh | sh' })
    expect(resolveInstallPlan(recipe, 'darwin')).toEqual({ kind: 'script', command: 'curl -fsSL https://x/install.sh | sh' })
  })

  it('offers nothing rather than a guessed command', () => {
    expect(resolveInstallPlan(undefined)).toBeUndefined()
    // grok ships no verified installer because npm `latest` points at the wrong line.
    expect(installPlanForAgent('grok', undefined, 'linux')).toBeUndefined()
    expect(installPlanForAgent('custom-agent', undefined, 'linux')).toBeUndefined()
  })

  it('lets a configured npmPackage win over the preset recipe', () => {
    expect(installPlanForAgent('gemini', { npmPackage: '@scope/custom-agent' }, 'linux')).toEqual({
      kind: 'npm',
      command: 'npm install -g @scope/custom-agent',
      package: '@scope/custom-agent',
    })
    // An empty field is "unset", not a plan with an empty package.
    expect(installPlanForAgent('gemini', { npmPackage: '   ' }, 'linux'))
      .toMatchObject({ command: 'npm install -g @google/gemini-cli' })
  })

  it('exposes only the decided command on the detect row', () => {
    const rows = detectHostAgents([])
    const gemini = rows.find(entry => entry.id === 'gemini')
    expect(gemini?.install).toEqual({ kind: 'npm', command: 'npm install -g @google/gemini-cli' })
    // The npm package name is host-side bookkeeping; the browser gets the line.
    expect(gemini?.install).not.toHaveProperty('package')
    expect(rows.find(entry => entry.id === 'grok')?.install).toBeUndefined()
    expect(rows.find(entry => entry.id === 'agy')?.install).toMatchObject({ kind: 'script' })
  })

  it('offers the configured npmPackage for a custom agent too', () => {
    const custom = { id: 'my-agent', command: 'my-agent', args: [], npmPackage: '@scope/my-agent' }
    const row = detectHostAgents([custom]).find(entry => entry.id === 'my-agent')
    expect(row?.install).toEqual({ kind: 'npm', command: 'npm install -g @scope/my-agent' })
  })
})

describe('installAgent', () => {
  it('runs the resolved plan through the injected runner and keeps the output tail', async () => {
    const service = new AgentAdminService(hostStub())
    let seen = ''
    const result = await service.installAgent('gemini', undefined, async (plan, log) => {
      seen = plan.command
      for (let i = 0; i < 50; i += 1) log(`line ${String(i)}`)
    })
    expect(seen).toBe('npm install -g @google/gemini-cli')
    expect(result).toMatchObject({ ok: true, command: 'npm install -g @google/gemini-cli' })
    expect(result.log).toHaveLength(40)
    expect(result.log.at(-1)).toBe('line 49')
  })

  it('reports a failed install as data, with the installer’s own last words', async () => {
    const service = new AgentAdminService(hostStub())
    const result = await service.installAgent('gemini', undefined, async (_plan, log) => {
      log('npm ERR! 404 Not Found')
      throw new Error('npm exploded')
    })
    expect(result.ok).toBe(false)
    expect(result.command).toBe('npm install -g @google/gemini-cli')
    expect(result.log).toEqual(['npm ERR! 404 Not Found'])
    expect(result.error).toContain('npm exploded')
  })

  it('refuses an agent with no verified recipe instead of guessing a command', async () => {
    const service = new AgentAdminService(hostStub())
    await expect(service.installAgent('grok', undefined, async () => {})).rejects.toThrow(/no verified install command/)
    await expect(service.installAgent('custom-agent', undefined, async () => {})).rejects.toThrow(/no verified install command/)
  })

  it('refuses to run a command other than the one the user confirmed', async () => {
    const service = new AgentAdminService(hostStub())
    let ran = false
    await expect(service.installAgent('gemini', 'npm install -g something-else', async () => { ran = true }))
      .rejects.toThrow(/changed since it was shown/)
    expect(ran).toBe(false)
    // The confirmed line itself is accepted.
    await expect(service.installAgent('gemini', 'npm install -g @google/gemini-cli', async () => {})).resolves.toMatchObject({ ok: true })
  })

  it('refuses while the agent still has a live process', async () => {
    const service = new AgentAdminService(hostStub(true))
    let ran = false
    await expect(service.installAgent('gemini', undefined, async () => { ran = true }))
      .rejects.toThrow(/is running; stop it before installing/)
    expect(ran).toBe(false)
  })
})

describe('preset install recipes', () => {
  it('only carries npm packages the real validator accepts', () => {
    for (const preset of AGENT_PRESETS) {
      const recipe = preset.install
      if (recipe?.kind !== 'npm') continue
      // Same gate `agent/save` and `loadPersistedAgents` apply: no whitespace,
      // no shell metacharacters. A recipe that cannot survive it is a bug.
      expect(() => validateAgentDef({ id: preset.id, command: preset.defaultCommand, npmPackage: recipe.package })).not.toThrow()
    }
  })

  it('spells out a vendor script per platform, and lets a POSIX-only vendor stay silent on Windows', () => {
    for (const preset of AGENT_PRESETS) {
      const recipe = preset.install
      if (recipe?.kind !== 'script') continue
      expect(recipe.posix.trim()).not.toBe('')
      if (recipe.windows !== undefined) {
        expect(recipe.windows.trim()).not.toBe('')
        expect(recipe.posix).not.toBe(recipe.windows)
      }
    }
    // goose documents only the bash installer (Git Bash/MSYS2 on Windows), so
    // the Windows row must offer nothing instead of a substitute.
    expect(resolveInstallPlan({ kind: 'script', posix: 'curl -fsSL https://x/install.sh | bash' }, 'win32'))
      .toBeUndefined()
    expect(resolveInstallPlan({ kind: 'script', posix: 'curl -fsSL https://x/install.sh | bash' }, 'linux'))
      .toEqual({ kind: 'script', command: 'curl -fsSL https://x/install.sh | bash' })
    expect(installPlanForAgent('goose', undefined, 'linux')).toMatchObject({ kind: 'script' })
    expect(installPlanForAgent('goose', undefined, 'win32')).toBeUndefined()
    expect(installPlanForAgent('vibe', undefined, 'linux')).toEqual({
      kind: 'script',
      command: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
    })
    expect(installPlanForAgent('vibe', undefined, 'win32')).toBeUndefined()
  })

  it('keeps recipes host-only: the browser fallback table carries none', () => {
    expect(DEFAULT_KNOWN_PRESETS.every(entry => entry.install === undefined)).toBe(true)
  })

  it('keeps docs/agent-presets.md in step with the table, cell by cell', () => {
    // The doc is where a reader checks us: every row must name the preset's
    // official page and BOTH platform commands. Cells are compared exactly (not
    // as substrings), and the row set must match, so a stray row or a suffix
    // appended to a command cannot slip through.
    const doc = readFileSync(new URL('../../docs/agent-presets.md', import.meta.url), 'utf8')
    const rows = doc.split('\n')
      .filter(line => line.startsWith('|') && !line.startsWith('| Agent') && !line.startsWith('|---'))
      // A command contains `\|` inside its cell; only unescaped pipes split.
      .map(line => line.split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|')))
      .filter(cells => cells.length === 8 && /^`[a-z0-9-]+`$/u.test(cells[2] ?? ''))
    const byId = new Map(rows.map(cells => [cells[2]!.replaceAll('`', ''), cells]))
    // Neither missing nor extra rows. The count catches a DUPLICATE id, which
    // the map alone would collapse silently.
    expect(rows).toHaveLength(AGENT_PRESETS.length)
    expect([...byId.keys()].sort()).toEqual(AGENT_PRESETS.map(preset => preset.id).sort())
    for (const preset of AGENT_PRESETS) {
      const cells = byId.get(preset.id)
      expect(cells?.[3], preset.id).toBe(preset.homepage)
      const posix = resolveInstallPlan(preset.install, 'linux')
      const win = resolveInstallPlan(preset.install, 'win32')
      expect(cells?.[4], `${preset.id} (macOS/Linux)`).toBe(posix === undefined ? '—' : `\`${posix.command}\``)
      expect(cells?.[5], `${preset.id} (Windows)`).toBe(win === undefined ? '—' : `\`${win.command}\``)
    }
  })
})
