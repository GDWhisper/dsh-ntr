/**
 * The login window against a REAL cmd.exe (the mechanism is Windows-only by
 * design — POSIX fails loudly instead of pretending): the wrapper line must
 * run the login, write the delayed-expansion marker, and propagate the
 * login's own exit code for both a plain program and a `.cmd` shim (the
 * opencode-on-Windows headline case, where the old nested-quote line never
 * started the login at all — measured exit 1, no marker).
 */

import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runLoginInWindow, windowsLoginLine } from '../../src/bridge/login-terminal.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const isWindows = process.platform === 'win32'
const describeWindows = isWindows ? describe : describe.skip

describeWindows('runLoginInWindow (real cmd.exe)', () => {
  it('plain program: the marker carries the login\'s own exit code', async () => {
    const result = await runLoginInWindow({
      program: 'cmd.exe',
      args: ['/v:on', '/c', 'exit /b 7'],
      env: {},
      platform: 'win32',
    })
    expect(result.exitCode).toBe(7)
  })

  it('shim program: the nested .cmd runs and its code propagates (no quoting mangling)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-login-shim-'))
    roots.push(root)
    const shim = join(root, 'probe-shim.cmd')
    writeFileSync(shim, '@echo off\r\nexit /b 3\r\n')
    const result = await runLoginInWindow({
      program: shim,
      args: ['acp', '--login'],
      env: {},
      platform: 'win32',
    })
    expect(result.exitCode).toBe(3)
  })

  it('successful login exits 0', async () => {
    const result = await runLoginInWindow({
      program: 'cmd.exe',
      args: ['/v:on', '/c', 'exit /b 0'],
      env: {},
      platform: 'win32',
    })
    expect(result.exitCode).toBe(0)
  })
})

describe('windowsLoginLine shape', () => {
  it('uses delayed expansion for both reads and never nests a quoted shim launch', () => {
    const line = windowsLoginLine({ program: 'C:\\tools\\opencode.CMD', args: ['acp', '--login'], resultFile: 'C:\\tmp\\r.txt' })
    expect(line).toContain('!DNTR_LOG!')
    expect(line).not.toContain('%DNTR_LOG%')
    expect(line).not.toContain('/s')
    expect(line).toContain('C:\\tools\\opencode.CMD acp --login')
    expect(line).toContain('__DNTR_LOGIN_EXIT__:!DNTR_LOG!')
    expect(line).toContain('exit /b !DNTR_LOG!')
  })

  it('quotes tokens with spaces or metacharacters', () => {
    const line = windowsLoginLine({ program: 'my agent', args: ['a b'], resultFile: 'C:\\tmp\\r.txt' })
    expect(line).toContain('"my agent" "a b"')
  })
})

describe('spawn argv passed to the spawner', () => {
  it('spawns the wrapper verbatim (windowsVerbatimArguments) with delayed expansion on', async () => {
    const captured: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = []
    const fakeSpawn = ((file: string, args: string[], options: Record<string, unknown>) => {
      captured.push({ file, args, options })
      // A stand-in child, not a real `cmd.exe`: this case pins the argv the
      // host composes, and the only cmd.exe that could answer it lives on
      // Windows (the real-wrapper cases above are gated on that). Exiting 0
      // with no result file exercises the wrapper's own code path.
      const child = new EventEmitter() as EventEmitter & { pid?: number; kill: () => void }
      child.kill = () => { /* never signalled here */ }
      setTimeout(() => child.emit('exit', 0), 0)
      return child as unknown as ChildProcess
    }) as unknown as typeof import('node:child_process').spawn
    const result = await runLoginInWindow({
      program: 'opencode',
      args: ['acp', '--login'],
      env: {},
      platform: 'win32',
      spawner: fakeSpawn,
    })
    expect(result.exitCode).toBe(0)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.file).toContain('cmd')
    expect(captured[0]!.args.slice(0, 3)).toEqual(['/v:on', '/d', '/c'])
    expect(captured[0]!.options.windowsVerbatimArguments).toBe(true)
  })
})
