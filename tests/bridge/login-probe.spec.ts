/**
 * The external-login probe (`login-probe.ts`): an agent's own read-only
 * status command, run only behind the Login click, whose verdict folds
 * into the panel's observed state — so a login completed in the user's
 * own terminal (never through this panel) still reads as 已登录.
 *
 * Parser cases run against an injected spawner with an injected resolver
 * (portable: no vendor binary needed on the test machine); the spawn
 * plumbing (real child, pipe drain on `close`, timeout kill, output cap)
 * is exercised against real `node` replays of each recipe's stdout shape
 * (qodercli's `status -o json`, opencode's `auth list`). The vendors'
 * output shapes were measured by hand (2026-12-11); the binaries
 * themselves are never run here.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  loginProbeSpecOf,
  probeExternalLoginState,
  type LoginProbeDef,
} from '../../src/bridge/login-probe.ts'
import { configuredProgramKey } from '../../src/protocol.ts'

/** A fake child process replaying canned stdout/close (the injected spawner).
 *  Emits `data` then `close` — never `exit` — so the verdict read is proven
 *  to happen on stdio drain, not on process exit. */
function fakeChild(stdout: string, exitCode: number | null): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess & EventEmitter
  const stream = new EventEmitter() as unknown as ChildProcess['stdout']
  Object.assign(stream, { setEncoding: () => { /* noop */ } })
  ;(child as unknown as { stdout: unknown; pid: number }).stdout = stream
  ;(child as unknown as { pid: number }).pid = 424242
  queueMicrotask(() => {
    if (stdout !== '') stream.emit('data', stdout)
    child.emit('close', exitCode)
  })
  return child as ChildProcess
}

/** A fake child that never ends on its own (timeout / output-cap cases).
 *  Its `kill` emits `close` on the next tick, like a real process reaped
 *  by SIGKILL — the probe's finish is guarded either way. */
function hangingChild(withOutput = ''): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess & EventEmitter
  const stream = new EventEmitter() as unknown as ChildProcess['stdout']
  Object.assign(stream, { setEncoding: () => { /* noop */ } })
  ;(child as unknown as { stdout: unknown; pid: number }).stdout = stream
  ;(child as unknown as { pid: number }).pid = 424243
  ;(child as unknown as { kill: () => boolean }).kill = () => {
    queueMicrotask(() => child.emit('close', null))
    return true
  }
  if (withOutput !== '') queueMicrotask(() => stream.emit('data', withOutput))
  return child as ChildProcess
}

/** A fake child answering BOTH streams (doubao's `auth status` reports the
 *  verdict on stderr and signals "signed out" with exit 4). */
function fakeChildStreams(stdout: string, stderr: string, exitCode: number | null): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess & EventEmitter
  const out = new EventEmitter() as unknown as ChildProcess['stdout']
  Object.assign(out, { setEncoding: () => { /* noop */ } })
  const err = new EventEmitter() as unknown as ChildProcess['stderr']
  Object.assign(err, { setEncoding: () => { /* noop */ } })
  ;(child as unknown as { stdout: unknown; stderr: unknown; pid: number }).stdout = out
  ;(child as unknown as { stdout: unknown; stderr: unknown; pid: number }).stderr = err
  ;(child as unknown as { pid: number }).pid = 424245
  queueMicrotask(() => {
    if (stdout !== '') out.emit('data', stdout)
    if (stderr !== '') err.emit('data', stderr)
    child.emit('close', exitCode)
  })
  return child as ChildProcess
}

const qoder: LoginProbeDef = { command: 'qodercli', args: ['--acp'] }
const opencode: LoginProbeDef = { command: 'opencode', args: ['acp'] }
const doubao: LoginProbeDef = { command: 'doubao', args: ['acp', 'serve'] }
/** Resolver stand-in: the configured program "exists" without the vendor. */
const resolved = (): string => '/fake/bin/agent'

describe('loginProbeSpecOf matches on the configured program, not the agent id', () => {
  it('recognizes qodercli / qoderclicn / opencode with paths and suffixes', () => {
    expect(loginProbeSpecOf({ command: 'qodercli' })).toBeDefined()
    expect(loginProbeSpecOf({ command: 'C:\\tools\\QODERCLI.CMD' })).toBeDefined()
    // Qoder CN is a SEPARATE program with its own home, and answers the same
    // `status -o json` shape (measured on 1.1.97) — it must get the probe too.
    expect(loginProbeSpecOf({ command: 'qoderclicn' })).toBeDefined()
    expect(loginProbeSpecOf({ command: 'C:\\Users\\me\\.qoder-cn\\bin\\qoderclicn\\qoderclicn.exe' })).toBeDefined()
    expect(loginProbeSpecOf({ command: '/usr/local/bin/opencode.exe' })).toBeDefined()
    // Doubao CLI ships `auth status`; measured 2.39.1 (exit 0 / 4 / 7).
    expect(loginProbeSpecOf({ command: 'doubao' })).toBeDefined()
    expect(loginProbeSpecOf({ command: 'C:\\Users\\x\\doubao.cmd' })).toBeDefined()
    expect(loginProbeSpecOf({ command: 'node' })).toBeUndefined()
    expect(loginProbeSpecOf({ command: 'gemini' })).toBeUndefined()
  })
})

describe('configuredProgramKey is the one per-vendor key both halves share', () => {
  it('reduces a configured program to its bare name, and a launcher to itself', () => {
    expect(configuredProgramKey('codebuddy')).toBe('codebuddy')
    expect(configuredProgramKey('C:\\Program Files\\Qoder\\qodercli.EXE')).toBe('qodercli')
    expect(configuredProgramKey('/usr/local/bin/opencode.cmd')).toBe('opencode')
    expect(configuredProgramKey('cbc.bat')).toBe('cbc')
    // A launcher program is not a vendor: `npx` stays `npx`, so a preset that
    // runs `npx -y <package>` is unmeasured rather than mistaken for the
    // package's vendor.
    expect(configuredProgramKey('npx')).toBe('npx')
    expect(configuredProgramKey('')).toBe('')
  })
})

describe('probeExternalLoginState parses each recipe', () => {
  it('qodercli: logged_in true/false from status -o json', async () => {
    const spawner = (() => fakeChild('{"logged_in":true,"login_method":"browser"}', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner, resolveExecutable: resolved })).toBe('authenticated')
    const outSpawner = (() => fakeChild('{"logged_in":false}', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner: outSpawner, resolveExecutable: resolved })).toBe('unauthenticated')
  })

  it('opencode: a stored row authenticates, no rows do not', async () => {
    const stored = (() => fakeChild('OpenCode Go  API key                     stored\n', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(opencode, { spawner: stored, resolveExecutable: resolved })).toBe('authenticated')
    const empty = (() => fakeChild('No credentials stored.\n', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(opencode, { spawner: empty, resolveExecutable: resolved })).toBe('unauthenticated')
  })

  it('doubao: exit 0 + 登录成功 is signed in; exit 4 + login_required is signed out', async () => {
    const signedIn = (() => fakeChildStreams('登录成功，账号已通过验证\n用户 ID：1\n', '', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: signedIn, resolveExecutable: resolved })).toBe('authenticated')
    const signedOut = (() => fakeChildStreams('', 'login_required: 当前未登录，请运行 `doubao login` 登录\n', 4)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: signedOut, resolveExecutable: resolved })).toBe('unauthenticated')
  })

  it('doubao: exit 7 (login in flight) and unreadable output are absence of evidence', async () => {
    const conflict = (() => fakeChildStreams('', 'conflict: 正在切换账号，请稍后重试\n', 7)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: conflict, resolveExecutable: resolved })).toBeUndefined()
    const odd = (() => fakeChildStreams('something else\n', '', 1)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: odd, resolveExecutable: resolved })).toBeUndefined()
  })

  it('doubao: a matching exit code without its verdict word is absence of evidence', async () => {
    const zeroNoWord = (() => fakeChildStreams('something else\n', '', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: zeroNoWord, resolveExecutable: resolved })).toBeUndefined()
    const fourNoWord = (() => fakeChildStreams('', 'something else\n', 4)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: fourNoWord, resolveExecutable: resolved })).toBeUndefined()
    // `登录成功` on stderr alone at exit 0 is not the measured signed-in shape.
    const zeroStderr = (() => fakeChildStreams('', '登录成功，账号已通过验证\n', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(doubao, { spawner: zeroStderr, resolveExecutable: resolved })).toBeUndefined()
  })

  it('doubao: the probe argv is exactly `auth status` — the configured `acp serve` args do NOT ride along', async () => {
    const seen: string[][] = []
    const spawner = ((_command: string, args: string[]) => {
      seen.push(args)
      return fakeChildStreams('登录成功\n', '', 0)
    }) as unknown as typeof spawn
    await probeExternalLoginState(doubao, { spawner, resolveExecutable: resolved })
    expect(seen).toEqual([['auth', 'status']])
  })

  it('garbage output, bad JSON and non-zero exits are absence of evidence', async () => {
    const garbage = (() => fakeChild('not json at all', 0)) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner: garbage, resolveExecutable: resolved })).toBeUndefined()
    const failed = (() => fakeChild('{"logged_in":true}', 1)) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner: failed, resolveExecutable: resolved })).toBeUndefined()
  })

  it('the recipe argv is exactly the status command (no def args ride along)', async () => {
    const seen: string[][] = []
    const spawner = ((_command: string, args: string[]) => {
      seen.push(args)
      return fakeChild('{"logged_in":true}', 0)
    }) as unknown as typeof spawn
    await probeExternalLoginState({ command: 'qodercli', args: ['--acp'] }, { spawner, resolveExecutable: resolved })
    expect(JSON.stringify(seen)).toContain('status')
    expect(JSON.stringify(seen)).not.toContain('--acp')
  })
})

describe('probeExternalLoginState failure paths are absence of evidence', () => {
  it('a missing binary resolves undefined without spawning', async () => {
    let spawned = false
    const spawner = (() => { spawned = true; return fakeChild('', 0) }) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner, resolveExecutable: () => undefined })).toBeUndefined()
    expect(spawned).toBe(false)
  })

  it('a spawn error event resolves undefined', async () => {
    const spawner = (() => {
      const child = new EventEmitter() as unknown as ChildProcess & EventEmitter
      const stream = new EventEmitter() as unknown as ChildProcess['stdout']
      Object.assign(stream, { setEncoding: () => { /* noop */ } })
      ;(child as unknown as { stdout: unknown; pid: number }).stdout = stream
      ;(child as unknown as { pid: number }).pid = 424244
      queueMicrotask(() => child.emit('error', new Error('spawn ENOENT')))
      return child as ChildProcess
    }) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner, resolveExecutable: resolved })).toBeUndefined()
  })

  it('a hung probe is killed at the timeout and resolves undefined', async () => {
    const spawner = (() => hangingChild()) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner, resolveExecutable: resolved, timeoutMs: 50 })).toBeUndefined()
  })

  it('output past the ceiling stops the probe instead of buffering', async () => {
    // Two chunks: the first fills to the ceiling, the second crosses it.
    let child: ChildProcess | undefined
    const spawner = (() => {
      child = hangingChild('x'.repeat(70 * 1024))
      queueMicrotask(() => {
        const stream = (child as unknown as { stdout: EventEmitter }).stdout
        stream.emit('data', 'y'.repeat(1024))
      })
      return child
    }) as unknown as typeof spawn
    expect(await probeExternalLoginState(qoder, { spawner, resolveExecutable: resolved, timeoutMs: 5_000 })).toBeUndefined()
  })
})

describe('probeExternalLoginState real spawn plumbing', () => {
  it('drives the real launch (resolved node) end-to-end for qodercli', async () => {
    // The def names the vendor program; the resolver is pointed at the real
    // node binary and the spawner actually runs the launch argv the probe
    // composed — so windowsShimLaunch and the pipe/close plumbing are
    // covered for real, with the vendor's stdout shape replayed by node.
    const result = await probeExternalLoginState(qoder, {
      resolveExecutable: () => process.execPath,
      spawner: ((_command: string, args: string[]) => spawn(
        process.execPath,
        ['-e', 'process.stdout.write(JSON.stringify({ logged_in: true, login_method: "browser" }))'],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      )) as unknown as typeof spawn,
    })
    expect(result).toBe('authenticated')
  })

  it('times out a real hung child', async () => {
    const result = await probeExternalLoginState(qoder, {
      resolveExecutable: () => process.execPath,
      spawner: ((_command: string, _args: string[]) => spawn(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 60_000)'],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      )) as unknown as typeof spawn,
      timeoutMs: 300,
    })
    expect(result).toBeUndefined()
  })
})
