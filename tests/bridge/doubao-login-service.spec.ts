/**
 * Doubao QR sign-in service (`src/bridge/doubao-login-service.ts`), driven
 * through an injected spawner + injected PNG reader so no console ever opens
 * and no vendor binary runs.
 *
 * Measured host facts pinned here (Doubao CLI 2.39.1):
 * - `login --qr=png` prints `QR_IMAGE=<abs path>` then waits; the PNG at that
 *   path is the scannable QR (`state: 'pending'` + data URL);
 * - a clean exit after the user confirms flips the flow to `done` and fires
 *   `onAuthenticated` exactly once;
 * - an already-signed-in run exits 0 with NO QR line — `done`, and the panel
 *   never showed a QR;
 * - a non-zero exit before any QR carries the CLI's own message;
 * - a non-zero exit AFTER the QR (scan failed / Ctrl+C) must leave `failed`
 *   with no dangling dead QR;
 * - `cancel`/`dispose` kills the child and drops the QR; timeout does too;
 * - an unreadable PNG releases the single-flight slot immediately (a retry
 *   spawns a new process at once and a late `close(0)` never flips it to `done`);
 * - late output from a cancelled child never resurrects its QR or disturbs a
 *   replacement flow (identity guard);
 * - `QR_IMAGE=` is only read once newline-terminated;
 * - another agent's `start` while a flow is pending is refused without
 *   disturbing the flow in progress.
 */

import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOUBAO_LOGIN_TIMEOUT_MS, DoubaoLoginService, takeQrImagePath } from '../../src/bridge/doubao-login-service.ts'
import type { spawn } from 'node:child_process'
import type { DoubaoLoginDef } from '../../src/bridge/doubao-login-service.ts'

const dirs: string[] = []
/** Every fake child built here, so afterEach can retire its fake pid from `trackAgentChild`. */
const fakeChildren: FakeChild[] = []
afterEach(() => {
  // `trackAgentChild` remembers each spawned pid until the child emits
  // `exit`/`close`; a test that never closes its fake child would leave a
  // fake pid in the module-level reap list, and `reapLiveChildren` (on a
  // normal worker exit) would send a REAL kill to whatever process now owns
  // that pid. Emitting `exit` forgets the pid without firing the service's
  // `close` listener (no late state flip / callback after the assertions).
  for (const child of fakeChildren.splice(0)) child.emit('exit', 0)
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A controllable fake child: stdout/stderr are EventEmitters, close is emitted on demand. */
interface FakeChild extends EventEmitter {
  stdout: EventEmitter & { setEncoding: (enc: string) => void }
  stderr: EventEmitter & { setEncoding: (enc: string) => void }
  kill: (signal?: NodeJS.Signals) => boolean
  pid: number
  killed: boolean
}

function fakeChild(pid = 424242): FakeChild {
  const child = new EventEmitter() as unknown as FakeChild
  const stdout = new EventEmitter() as unknown as FakeChild['stdout']
  Object.assign(stdout, { setEncoding: () => {} })
  const stderr = new EventEmitter() as unknown as FakeChild['stderr']
  Object.assign(stderr, { setEncoding: () => {} })
  child.stdout = stdout
  child.stderr = stderr
  child.pid = pid
  child.killed = false
  child.kill = () => { child.killed = true; return true }
  fakeChildren.push(child)
  return child
}

interface ServiceOverrides {
  timeoutMs?: number
  png?: Buffer
  fileMissing?: boolean
  failPngRead?: boolean
  platform?: NodeJS.Platform
  defs?: Record<string, DoubaoLoginDef>
}

function makeService(
  children: FakeChild | FakeChild[],
  overrides: ServiceOverrides = {},
) {
  const authEvents: string[] = []
  const spawnCalls: Array<{ command: string; args: string[] }> = []
  const png = overrides.png ?? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  let index = 0
  const pool = Array.isArray(children) ? children : [children]
  const service = new DoubaoLoginService({
    defOf: id => (overrides.defs ?? { doubao: { id: 'doubao', command: 'doubao', env: {} } })[id],
    onAuthenticated: id => { authEvents.push(id) },
    resolveExecutable: () => 'C:\\tools\\doubao.exe',
    spawner: ((command: string, args: string[]) => {
      spawnCalls.push({ command, args })
      const next = pool[Math.min(index, pool.length - 1)]
      index += 1
      return next as unknown as ChildProcess
    }) as unknown as typeof spawn,
    platform: overrides.platform ?? 'linux',
    ...(overrides.timeoutMs === undefined ? {} : { timeoutMs: overrides.timeoutMs }),
    readFile: () => {
      if (overrides.failPngRead === true) throw new Error('EACCES')
      if (overrides.fileMissing === true) return Buffer.alloc(0)
      return png
    },
  })
  return { service, authEvents, spawnCalls }
}

const QR_LINE = 'QR_IMAGE=/tmp/does-not-matter/qrcode.png\n'
const HINT = '请使用豆包移动端扫码并在手机上确认；按 Ctrl+C 可取消\n'

describe('takeQrImagePath', () => {
  it('reads the first complete QR_IMAGE line and ignores other output', () => {
    expect(takeQrImagePath(`正在获取登录二维码...\n${QR_LINE}${HINT}`)).toBe('/tmp/does-not-matter/qrcode.png')
    expect(takeQrImagePath(HINT)).toBeUndefined()
    expect(takeQrImagePath('QR_IMAGE=\n')).toBeUndefined()
    // A path with spaces is kept whole (the CLI prints it unquoted).
    expect(takeQrImagePath('QR_IMAGE=C:\\Users\\A B\\qrcode.png\r\n')).toBe('C:\\Users\\A B\\qrcode.png')
  })

  it('ignores a partial final line until its newline arrives (split stdout chunks)', () => {
    expect(takeQrImagePath('QR_IMAGE=/tmp/part')).toBeUndefined()
    expect(takeQrImagePath('QR_IMAGE=/tmp/part' + 'ial.png')).toBeUndefined()
    expect(takeQrImagePath('QR_IMAGE=/tmp/part' + 'ial.png\n')).toBe('/tmp/partial.png')
  })
})

describe('DoubaoLoginService start → pending → done', () => {
  it('runs `login --qr=png`, returns the PNG as a data URL, then completes on a clean exit', async () => {
    const child = fakeChild()
    const { service, authEvents, spawnCalls } = makeService(child)

    const starting = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    child.stdout.emit('data', HINT)
    const pending = await starting
    expect(pending.state).toBe('pending')
    expect(pending.agentId).toBe('doubao')
    expect(pending.qrDataUrl).toBe(`data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')}`)
    expect(pending.error).toBeUndefined()
    // The argv is the login invocation, NOT the configured `acp serve` args.
    expect(spawnCalls).toEqual([{ command: 'C:\\tools\\doubao.exe', args: ['login', '--qr=png'] }])
    expect(service.status()).toEqual(pending)
    expect(authEvents).toEqual([])

    child.emit('close', 0)
    const done = service.status()
    expect(done.state).toBe('done')
    expect(done.qrDataUrl).toBeUndefined()
    expect(authEvents).toEqual(['doubao'])
  })

  it('a second start for the SAME agent while pending is single-flight: no second process', async () => {
    const child = fakeChild()
    const { service, spawnCalls } = makeService(child)
    const first = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    await first
    const again = await service.start('doubao')
    expect(again.state).toBe('pending')
    expect(spawnCalls).toHaveLength(1)
    child.emit('close', 0)
  })

  it('a start for ANOTHER agent while one is pending is refused and leaves the current flow alone', async () => {
    const defs = {
      doubao: { id: 'doubao', command: 'doubao', env: {} },
      doubao2: { id: 'doubao2', command: 'doubao', env: {} },
    }
    const child = fakeChild()
    const { service, spawnCalls } = makeService(child, { defs })
    const first = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    await first

    const other = await service.start('doubao2')
    expect(other.state).toBe('failed')
    expect(other.agentId).toBe('doubao2')
    expect(other.qrDataUrl).toBeUndefined()
    expect(spawnCalls).toHaveLength(1)
    // The first flow is still pending and owns status().
    expect(service.status().state).toBe('pending')
    expect(service.status().agentId).toBe('doubao')
    child.emit('close', 1)
    service.dispose()
  })

  it('an already-signed-in run (exit 0 without a QR line) is done, not pending', async () => {
    const child = fakeChild()
    const { service, authEvents } = makeService(child)
    const starting = service.start('doubao')
    child.stdout.emit('data', '登录成功，账号已通过验证\n')
    child.emit('close', 0)
    const result = await starting
    expect(result.state).toBe('done')
    expect(result.qrDataUrl).toBeUndefined()
    expect(authEvents).toEqual(['doubao'])
  })
})

describe('DoubaoLoginService failures', () => {
  it('a non-zero exit after the QR leaves failed with no QR and reports the CLI stderr', async () => {
    const child = fakeChild()
    const { service, authEvents } = makeService(child)
    const starting = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    await starting
    child.stderr.emit('data', '等待扫码确认超时，请运行 `doubao login` 重试\n')
    child.emit('close', 1)
    const failed = service.status()
    expect(failed.state).toBe('failed')
    expect(failed.qrDataUrl).toBeUndefined()
    expect(failed.error).toContain('超时')
    expect(authEvents).toEqual([])
  })

  it('an early non-zero exit without any QR reports its message', async () => {
    const child = fakeChild()
    const { service } = makeService(child)
    const starting = service.start('doubao')
    child.stderr.emit('data', '当前输出无法交互显示二维码，请使用 `doubao login --qr=png` 输出临时二维码图片路径。\n')
    child.emit('close', 3)
    const failed = await starting
    expect(failed.state).toBe('failed')
    expect(failed.error).toContain('无法交互显示二维码')
  })

  it('an early exit without any message falls back to the exit code', async () => {
    const child = fakeChild()
    const { service } = makeService(child)
    const starting = service.start('doubao')
    child.emit('close', 9)
    const failed = await starting
    expect(failed.state).toBe('failed')
    expect(failed.error).toContain('9')
  })

  it('a missing/unreadable PNG fails immediately, frees single-flight and ignores a late close(0)', async () => {
    const firstChild = fakeChild(111)
    const secondChild = fakeChild(222)
    const authEvents: string[] = []
    let spawned = 0
    let reads = 0
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const service = new DoubaoLoginService({
      defOf: () => ({ id: 'doubao', command: 'doubao' }),
      onAuthenticated: id => { authEvents.push(id) },
      resolveExecutable: () => '/fake/doubao',
      spawner: (() => (spawned++ === 0 ? firstChild : secondChild) as unknown as ChildProcess) as unknown as typeof spawn,
      platform: 'linux',
      readFile: () => {
        reads += 1
        return reads === 1 ? Buffer.alloc(0) : Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2])
      },
    })
    const starting = service.start('doubao')
    firstChild.stdout.emit('data', QR_LINE)
    const failed = await starting
    expect(failed.state).toBe('failed')
    expect(failed.qrDataUrl).toBeUndefined()
    expect(groupKill).toHaveBeenCalledWith(-111, 'SIGKILL')

    // A late close(0) from the failed child must NEVER turn the failure into done.
    firstChild.emit('close', 0)
    expect(service.status().state).toBe('failed')
    expect(authEvents).toEqual([])

    // An immediate retry spawns a new process and succeeds.
    const retry = service.start('doubao')
    expect(spawned).toBe(2)
    secondChild.stdout.emit('data', QR_LINE)
    expect((await retry).state).toBe('pending')
    expect(service.status().qrDataUrl).toBeTruthy()
    service.dispose()
  })

  it('readFile throwing is also released immediately and reports the cause', async () => {
    const child = fakeChild()
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const { service } = makeService(child, { failPngRead: true })
    const starting = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    const failed = await starting
    expect(failed.state).toBe('failed')
    expect(failed.error).toContain('EACCES')
    expect(groupKill).toHaveBeenCalledWith(-child.pid, 'SIGKILL')
    expect(child.killed).toBe(false)
    groupKill.mockRestore()
  })

  it('a missing executable fails without spawning', async () => {
    const child = fakeChild()
    const authEvents: string[] = []
    let spawned = false
    const service = new DoubaoLoginService({
      defOf: () => ({ id: 'doubao', command: 'doubao' }),
      onAuthenticated: id => { authEvents.push(id) },
      resolveExecutable: () => undefined,
      spawner: (() => { spawned = true; return child as unknown as ChildProcess }) as unknown as typeof spawn,
      platform: 'linux',
    })
    const failed = await service.start('doubao')
    expect(spawned).toBe(false)
    expect(failed.state).toBe('failed')
    expect(failed.error).toContain('doubao')
    expect(authEvents).toEqual([])
  })

  it('a spawn error listener fires: failed, slot released, late close cannot flip it', async () => {
    const child = fakeChild(12345)
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const { service, authEvents, spawnCalls } = makeService([child, fakeChild(12346)])
    const starting = service.start('doubao')
    child.emit('error', new Error('spawn ENOENT'))
    const failed = await starting
    expect(failed.state).toBe('failed')
    expect(failed.error).toContain('ENOENT')
    expect(groupKill).toHaveBeenCalledWith(-12345, 'SIGKILL')
    child.emit('close', 0)
    expect(service.status().state).toBe('failed')
    expect(authEvents).toEqual([])
    // The slot was freed: a new start spawns a second process at once.
    const next = service.start('doubao')
    expect(spawnCalls).toHaveLength(2)
    void next
    service.dispose()
    groupKill.mockRestore()
  })

  it('an unknown agent id is refused without spawning', async () => {
    const child = fakeChild()
    let spawned = false
    const service = new DoubaoLoginService({
      defOf: () => undefined,
      resolveExecutable: () => '/fake/bin/doubao',
      spawner: (() => { spawned = true; return child as unknown as ChildProcess }) as unknown as typeof spawn,
      platform: 'linux',
    })
    const failed = await service.start('ghost')
    expect(spawned).toBe(false)
    expect(failed.state).toBe('failed')
  })
})

describe('DoubaoLoginService identity guards on late events', () => {
  it('late QR_IMAGE output after cancel never resurrects the cancelled QR or spawns a ghost flow', async () => {
    const child = fakeChild(1001)
    const { service } = makeService(child)
    // Cancel before the first chunk arrived (or output still in flight after kill).
    const starting = service.start('doubao')
    void starting
    const cancelled = service.cancel()
    expect(cancelled.state).toBe('idle')

    child.stdout.emit('data', QR_LINE)
    expect(service.status()).toEqual({ state: 'idle' })
    service.dispose()
  })

  it('a cancelled child cannot overwrite a NEW flow started right after it', async () => {
    const oldChild = fakeChild(2001)
    const newChild = fakeChild(2002)
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const { service, authEvents } = makeService([oldChild, newChild])

    const first = service.start('doubao')
    oldChild.stdout.emit('data', QR_LINE)
    expect((await first).state).toBe('pending')
    service.cancel()
    expect(service.status().state).toBe('idle')

    const second = service.start('doubao')
    newChild.stdout.emit('data', 'QR_IMAGE=/tmp/new-qr.png\n')
    expect((await second).state).toBe('pending')

    // Late events from the old (cancelled) child arrive AFTER the new QR is on screen:
    oldChild.stdout.emit('data', 'QR_IMAGE=/tmp/old-evil-qr.png\n')
    oldChild.emit('error', new Error('old process died'))
    oldChild.emit('close', 0)
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(service.status().qrDataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`)
    expect(service.status().state).toBe('pending')
    expect(authEvents).toEqual([])

    service.cancel()
    newChild.emit('close', 1)
    groupKill.mockRestore()
  })
})

describe('DoubaoLoginService cancel / timeout / dispose', () => {
  it('cancel kills the child process group on POSIX and clears a pending flow', async () => {
    const child = fakeChild(8888)
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const { service, authEvents } = makeService(child)
    const starting = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    await starting
    const cancelled = service.cancel()
    expect(cancelled.state).toBe('idle')
    expect(cancelled.qrDataUrl).toBeUndefined()
    expect(groupKill).toHaveBeenCalledWith(-8888, 'SIGKILL')
    child.emit('close', 1)
    expect(service.status().state).toBe('idle')
    expect(authEvents).toEqual([])
    groupKill.mockRestore()
  })

  it('cancel with nothing pending is a no-op idle snapshot', () => {
    const child = fakeChild()
    const { service } = makeService(child)
    expect(service.cancel()).toEqual({ state: 'idle' })
  })

  it('a timeout kills the child, releases the slot and fails the pending flow', async () => {
    const child = fakeChild(5555)
    const nextChild = fakeChild(5556)
    const { service } = makeService([child, nextChild], { timeoutMs: 20 })
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const starting = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    await starting
    await new Promise(resolve => setTimeout(resolve, 60))
    const failed = service.status()
    expect(failed.state).toBe('failed')
    expect(failed.qrDataUrl).toBeUndefined()
    expect(failed.error).toContain('过期')
    expect(groupKill).toHaveBeenCalledWith(-5555, 'SIGKILL')
    child.emit('close', 1)
    expect(service.status().state).toBe('failed')

    // Slot was released even before close(): a new start spawns immediately.
    const next = service.start('doubao')
    nextChild.stdout.emit('data', QR_LINE)
    expect((await next).state).toBe('pending')
    service.dispose()
    groupKill.mockRestore()
  })

  it('dispose cancels the flow and refuses new starts', async () => {
    const child = fakeChild(6666)
    const { service, spawnCalls } = makeService(child)
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const starting = service.start('doubao')
    child.stdout.emit('data', QR_LINE)
    await starting
    service.dispose()
    expect(groupKill).toHaveBeenCalledWith(-6666, 'SIGKILL')
    expect(service.status().state).toBe('idle')
    const after = await service.start('doubao')
    expect(after.state).toBe('failed')
    expect(spawnCalls).toHaveLength(1)
  })

  it('DOUBAO_LOGIN_TIMEOUT_MS is a bounded wait (3 minutes)', () => {
    expect(DOUBAO_LOGIN_TIMEOUT_MS).toBe(180_000)
  })
})

describe('DoubaoLoginService real PNG through the default reader', () => {
  it('reads the PNG from disk and embeds it verbatim', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'doubao-login-'))
    dirs.push(dir)
    const pngPath = join(dir, 'qrcode.png')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    writeFileSync(pngPath, png)
    expect(existsSync(pngPath)).toBe(true)
    expect(readFileSync(pngPath).equals(png)).toBe(true)

    const child = fakeChild(7777)
    const service = new DoubaoLoginService({
      defOf: () => ({ id: 'doubao', command: 'doubao' }),
      resolveExecutable: () => 'C:\\tools\\doubao.exe',
      spawner: (() => child as unknown as ChildProcess) as unknown as typeof spawn,
      platform: 'linux',
    })
    const starting = service.start('doubao')
    child.stdout.emit('data', `QR_IMAGE=${pngPath}\n${HINT}`)
    const pending = await starting
    expect(pending.state).toBe('pending')
    expect(pending.qrDataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`)
    child.emit('close', 0)
    expect(service.status().state).toBe('done')
  })
})
