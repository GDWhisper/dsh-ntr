import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PANEL_PLAIN_ROLE_WARN,
  REAL_SLEEP_WARN_MS,
  countPlainRoleQueries,
  evaluateTestHygiene,
  hasSequentialAfterAllLoop,
  normalizeRepoPath,
  parseInProcessBridgeSpecs,
  stripComments,
} from '../scripts/check-test-hygiene.mjs'

const temps: string[] = []

function makeWorkspace(inProcessList: readonly string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-test-hygiene-'))
  temps.push(dir)
  mkdirSync(join(dir, 'tests', 'bridge'), { recursive: true })
  mkdirSync(join(dir, 'tests', 'panel'), { recursive: true })
  const entries = inProcessList.map(item => `  ${JSON.stringify(item)},`).join('\n')
  writeFileSync(
    join(dir, 'vitest.config.ts'),
    `const IN_PROCESS_BRIDGE_SPECS: readonly string[] = [\n${entries}\n]\nexport default {}\n`,
    'utf8',
  )
  return dir
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('check-test-hygiene guardrail', () => {
  it('strips line and block comments without corrupting regexes, strings, or nested template literals', () => {
    const code = stripComments([
      '// spawn("ignored")',
      '/* createBridgeHarness() */',
      'const r1 = /https:\\/\\//; const keep1 = 1',
      'const r2 = /\\/*/; const keep2 = 2',
      'const r3 = /"/; // comment after regex quote',
      'const t = `${"a`b"}`; // comment after nested template',
      'const s = "/* keep */ // keep"',
      'const jsx = <div><span>hi</span><span>bye</span></div>; const keep3 = 3',
    ].join('\n'))
    expect(code).not.toContain('spawn')
    expect(code).not.toContain('createBridgeHarness')
    expect(code).not.toContain('comment after regex quote')
    expect(code).not.toContain('comment after nested template')
    expect(code).toContain('const keep1 = 1')
    expect(code).toContain('const keep2 = 2')
    expect(code).toContain('const keep3 = 3')
    expect(code).toContain('"/* keep */ // keep"')
  })

  it('parses typed IN_PROCESS_BRIDGE_SPECS, bracketed names, and normalizes duplicate or relative paths', () => {
    const parsed = parseInProcessBridgeSpecs([
      'const IN_PROCESS_BRIDGE_SPECS: readonly string[] = [',
      '  // "tests/bridge/commented.spec.ts"',
      '  "tests/bridge/[id].spec.ts",',
      '  `tests/bridge/tpl.spec.ts`,',
      ']',
    ].join('\n'))
    expect(parsed).toEqual({
      found: true,
      entries: ['tests/bridge/[id].spec.ts', 'tests/bridge/tpl.spec.ts'],
    })
    expect(normalizeRepoPath('./tests\\bridge\\a.spec.ts')).toBe('tests/bridge/a.spec.ts')

    const root = makeWorkspace([
      'tests/bridge/pure.spec.ts',
      './tests/bridge/pure.spec.ts',
      'tests\\bridge\\bad.spec.ts',
      'tests/bridge/missing.spec.ts',
    ])
    writeFileSync(join(root, 'tests', 'bridge', 'pure.spec.ts'), 'export const ok = 1\n', 'utf8')
    writeFileSync(join(root, 'tests', 'bridge', 'bad.spec.ts'), 'const c = spawn("node", [])\n', 'utf8')

    const result = evaluateTestHygiene(root)
    expect(result.errors.some(e => e.includes('重复条目') && e.includes('tests/bridge/pure.spec.ts'))).toBe(true)
    expect(result.errors.some(e => e.includes('不存在的文件') && e.includes('tests/bridge/missing.spec.ts'))).toBe(true)
    expect(result.errors.some(e => e.includes('tests/bridge/bad.spec.ts') && e.includes('真实子进程启动原语'))).toBe(true)
  })

  it('errors when IN_PROCESS_BRIDGE_SPECS is present in vitest.config.ts but unparseable', () => {
    const root = makeWorkspace([])
    writeFileSync(join(root, 'vitest.config.ts'), 'const IN_PROCESS_BRIDGE_SPECS = computeList()\n', 'utf8')
    const result = evaluateTestHygiene(root)
    expect(result.errors.some(e => e.includes('无法解析 IN_PROCESS_BRIDGE_SPECS'))).toBe(true)
    expect(parseInProcessBridgeSpecs('import { IN_PROCESS_BRIDGE_SPECS } from "./list"\nconst other = ["a.spec.ts"]')).toEqual({ found: false, entries: [] })
  })

  it('ignores member calls like db.exec() or fake.spawn() and comments when checking IN_PROCESS_BRIDGE_SPECS', () => {
    const root = makeWorkspace(['tests/bridge/member-calls.spec.ts'])
    writeFileSync(
      join(root, 'tests', 'bridge', 'member-calls.spec.ts'),
      ['// never calls spawn("node")', 'db.exec("SELECT 1")', 'runner.spawn("fake")', 'function spawn() {}'].join('\n') + '\n',
      'utf8',
    )
    const result = evaluateTestHygiene(root)
    expect(result.errors).toEqual([])
  })

  it('detects sequential afterAll loops accurately without false positives on strings, thunks, or retry counters', () => {
    expect(hasSequentialAfterAllLoop('afterAll(async (): Promise<void> => { const s = "}"; for (const c of list) await c() })')).toBe(true)
    expect(hasSequentialAfterAllLoop('afterAll(async function teardown() { for (const c of list)\n  if (c)\n    await c() })')).toBe(true)
    expect(hasSequentialAfterAllLoop('afterAll(async () => { for await (const c of list) { c() } })')).toBe(true)
    expect(hasSequentialAfterAllLoop('afterAll(async () => { while (cleanups.length > 0) await cleanups.pop()!() })')).toBe(true)

    // Must NOT false-positive on: thunks built for Promise.allSettled, `.of` property, string literals, or `rmSync` retry loops
    expect(hasSequentialAfterAllLoop('afterAll(async () => { const fns = []; for (const x of xs) { fns.push(async () => { await x.close() }) } await Promise.allSettled(fns.map(f => f())) })')).toBe(false)
    expect(hasSequentialAfterAllLoop('afterAll(async () => { for (let i = 0; i < obj.of; i += 1) await new Promise(r => setTimeout(r, 10)) })')).toBe(false)
    expect(hasSequentialAfterAllLoop('afterAll(async () => { const msg = "for (const x of y) await z()"; await Promise.allSettled([]) })')).toBe(false)
    expect(hasSequentialAfterAllLoop('afterAll(async () => { for (let attempt = 0; attempt < 10; attempt += 1) { await new Promise(r => setTimeout(r, 50)) } })')).toBe(false)
    expect(hasSequentialAfterAllLoop('afterAll(async () => {\n  for (const c of list) c.mark()\n  await Promise.allSettled(list.map(c => c.close()))\n})')).toBe(false)
    expect(hasSequentialAfterAllLoop('afterAll(async () => { const helper = async () => { while (q.length) await q.pop()() }; await Promise.allSettled([helper()]) })')).toBe(false)
  })

  it('counts plain { name } role queries including nested within(...), trailing commas, and regex quantifiers', () => {
    const sample = [
      'screen.getByRole("button", { name: "Save", })',
      'within(screen.getByTestId("card")).queryByRole("button", { name: /foo,bar{2,3}/ })',
      'within(nav).findByRole("button", { name: t("a", "b") })',
      // Non-plain options must NOT be counted:
      'screen.getByRole("heading", { level: 3, name: "Title" })',
      'within(nav).getByRole("button", { name: "Go", pressed: true })',
      'screen.getByRole("alertdialog")',
    ].join('\n')
    expect(countPlainRoleQueries(sample)).toBe(3)

    const root = makeWorkspace([])
    const queries = Array.from({ length: PANEL_PLAIN_ROLE_WARN }, (_, i) => `screen.getByRole('button', { name: 'B${i}' })`).join('\n')
    writeFileSync(join(root, 'tests', 'top-level-panel.spec.tsx'), `render(<AcpSettingsSection />)\n${queries}\n`, 'utf8')
    writeFileSync(join(root, 'tests', 'local-mount-helper.spec.tsx'), `async function mountPanel() {}\nawait mountPanel()\n${queries}\n`, 'utf8')
    writeFileSync(join(root, 'tests', 'panel', 'child-only.spec.tsx'), `render(<Child />)\n${queries}\n`, 'utf8')
    const result = evaluateTestHygiene(root)
    expect(result.warnings.some(w => w.includes('tests/top-level-panel.spec.tsx') && w.includes('byRole'))).toBe(true)
    expect(result.warnings.some(w => w.includes('tests/local-mount-helper.spec.tsx'))).toBe(false)
    expect(result.warnings.some(w => w.includes('tests/panel/child-only.spec.tsx'))).toBe(false)
  })

  it('warns on long real-clock sleeps including parenthesized arrow executors unless useFakeTimers() is called', () => {
    const root = makeWorkspace([])
    writeFileSync(
      join(root, 'tests', 'real-sleep.spec.ts'),
      `const useFakeTimers = false\nawait new Promise<void>((resolve) => setTimeout(resolve, ${REAL_SLEEP_WARN_MS}))\n`,
      'utf8',
    )
    writeFileSync(
      join(root, 'tests', 'fake-sleep.spec.ts'),
      `vi.useFakeTimers()\nawait new Promise((resolve) => setTimeout(resolve, ${REAL_SLEEP_WARN_MS + 500}))\n`,
      'utf8',
    )

    const result = evaluateTestHygiene(root)
    expect(result.errors).toEqual([])
    expect(result.warnings.some(w => w.includes('tests/real-sleep.spec.ts') && w.includes('真实 sleep'))).toBe(true)
    expect(result.warnings.some(w => w.includes('tests/fake-sleep.spec.ts'))).toBe(false)
  })

  it('passes cleanly on the current repository both programmatically and as a CLI', () => {
    const result = evaluateTestHygiene()
    expect(result.errors).toEqual([])
    expect(result.scanned).toBeGreaterThan(200)
    const cli = spawnSync(process.execPath, ['scripts/check-test-hygiene.mjs'], { encoding: 'utf8' })
    expect(cli.status).toBe(0)
    expect(cli.stdout).toContain('[test-hygiene] 通过')
  })
})
