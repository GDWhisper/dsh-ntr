/**
 * Workspace diff executor (R8): real git repo stat + patch + untracked list,
 * non-git / missing cwd skip.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAdvisorWorkspaceDiff, readAdvisorWorkspaceStatus } from '../src/bridge.ts'

const dirs: string[] = []
function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('advisor workspace diff', () => {
  it('captures stat, patch and untracked files in a git workspace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-diff-'))
    dirs.push(dir)
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'one\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'init'])
    writeFileSync(join(dir, 'tracked.txt'), 'two\n')
    writeFileSync(join(dir, 'new-file.txt'), 'hello\n')
    const diff = await readAdvisorWorkspaceDiff(dir)
    expect(diff).toBeDefined()
    expect(diff).toContain('tracked.txt')
    expect(diff).toContain('+two')
    expect(diff).toContain('untracked files:')
    expect(diff).toContain('new-file.txt')
  }, 15_000)

  it('skips non-git directories, missing cwd and already-aborted signals', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-plain-'))
    dirs.push(plain)
    expect(await readAdvisorWorkspaceDiff(plain)).toBeUndefined()
    expect(await readAdvisorWorkspaceDiff(undefined)).toBeUndefined()
    const controller = new AbortController()
    controller.abort()
    expect(await readAdvisorWorkspaceDiff(plain, controller.signal)).toBeUndefined()
  }, 15_000)

  it('captures git status --porcelain for the before/after visibility check (R13)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-status-'))
    dirs.push(dir)
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'one\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'init'])
    expect(await readAdvisorWorkspaceStatus(dir)).toBe('')
    writeFileSync(join(dir, 'tracked.txt'), 'two\n')
    writeFileSync(join(dir, 'new.txt'), 'hi\n')
    const status = await readAdvisorWorkspaceStatus(dir)
    expect(status).toContain(' M tracked.txt')
    expect(status).toContain('?? new.txt')
    const plain = mkdtempSync(join(tmpdir(), 'dsh-ntr-advisor-status-plain-'))
    dirs.push(plain)
    expect(await readAdvisorWorkspaceStatus(plain)).toBeUndefined()
    expect(await readAdvisorWorkspaceStatus(undefined)).toBeUndefined()
  }, 15_000)
})
