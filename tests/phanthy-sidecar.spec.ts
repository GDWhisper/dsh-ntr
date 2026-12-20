/**
 * Phanthy Code desktop bridge: parsing the sidecar's process/port tables,
 * probing for its proxy, locating PhanthyWork, and deciding whether to inject
 * the proxy baseURL into the agent child's env.
 *
 * Pure/injected unit tests (no test spawns tasklist/netstat/reg or starts the
 * desktop app), so this lives in the unit bucket rather than `tests/bridge/`,
 * which is reserved for real child-process stdio integration specs.
 */
import { describe, expect, it } from 'vitest'
import {
  findPhanthyDesktopExecutable,
  findPhanthyProxyPort,
  hasExplicitPhanthyBaseUrl,
  isPhanthyAgent,
  parseSidecarListenPorts,
  parseSidecarPids,
  preparePhanthyLaunchEnv,
  probeSidecarProxyPort,
  startPhanthyDesktopOnce,
  withPhanthySidecarBaseUrl,
  type ExecFileAsync,
} from '../src/bridge/phanthy-sidecar.ts'

const TASKLIST = [
  '"claude-sidecar.exe","26364","Console","1","274,764 K"',
  '"claude-sidecar.exe","15312","Console","1","250,100 K"',
  '"other.exe","999","Console","1","1,000 K"',
].join('\r\n')

const NETSTAT = [
  '  TCP    0.0.0.0:4876           0.0.0.0:0              LISTENING       26364',
  '  TCP    127.0.0.1:2656         0.0.0.0:0              LISTENING       26364',
  '  TCP    127.0.0.1:2187         0.0.0.0:0              LISTENING       15312',
  '  TCP    127.0.0.1:14594        0.0.0.0:0              LISTENING       999',
  '  TCP    127.0.0.1:3000         127.0.0.1:5000         ESTABLISHED     26364',
].join('\r\n')

describe('sidecar discovery parsing', () => {
  it('collects only claude-sidecar PIDs from tasklist CSV', () => {
    expect(parseSidecarPids(TASKLIST)).toEqual(['26364', '15312'])
    expect(parseSidecarPids('INFO: No tasks are running which match the specified criteria.')).toEqual([])
  })

  it('keeps localhost LISTENING ports owned by the sidecar PIDs only', () => {
    expect(parseSidecarListenPorts(NETSTAT, ['26364', '15312'])).toEqual([2656, 2187])
    // The sidecar's 0.0.0.0 web port is not a proxy candidate.
    expect(parseSidecarListenPorts(NETSTAT, ['26364', '15312'])).not.toContain(4876)
  })

  it('picks the listener that answers /v1/messages with 401', async () => {
    const calls: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url)
      const status = url.includes(':2656') ? 401 : 404
      return new Response('{}', { status })
    }) as typeof fetch
    await expect(probeSidecarProxyPort([4876, 2656], fetchImpl)).resolves.toBe(2656)
    expect(calls).toEqual(['http://127.0.0.1:4876/v1/messages', 'http://127.0.0.1:2656/v1/messages'])
    await expect(probeSidecarProxyPort([4876], fetchImpl)).resolves.toBeUndefined()
  })

  it('treats a failing probe as "not the proxy" and moves on', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      if (String(input).includes(':2187')) throw new Error('ECONNREFUSED')
      return new Response('{}', { status: 401 })
    }) as typeof fetch
    await expect(probeSidecarProxyPort([2187, 14594], fetchImpl)).resolves.toBe(14594)
  })
})

describe('findPhanthyProxyPort', () => {
  it('runs tasklist and netstat asynchronously and returns the probed proxy port', async () => {
    const commands: string[] = []
    const exec: ExecFileAsync = async (file, args) => {
      commands.push(`${file} ${args.join(' ')}`)
      if (file === 'tasklist') return TASKLIST
      if (file === 'netstat') return NETSTAT
      throw new Error(`unexpected ${file}`)
    }
    const fetchImpl = (async (input: string | URL | Request) => {
      return new Response('{}', { status: String(input).includes(':2187') ? 401 : 404 })
    }) as typeof fetch
    await expect(findPhanthyProxyPort(exec, fetchImpl)).resolves.toBe(2187)
    expect(commands).toEqual(['tasklist /FI IMAGENAME eq claude-sidecar.exe /FO CSV /NH', 'netstat -ano -p TCP'])
  })

  it('returns undefined when no sidecar process exists or a helper fails', async () => {
    const noSidecar: ExecFileAsync = async () => 'INFO: No tasks are running which match the specified criteria.'
    await expect(findPhanthyProxyPort(noSidecar, (async () => new Response('{}', { status: 401 })) as typeof fetch)).resolves.toBeUndefined()
    const failing: ExecFileAsync = async () => { throw new Error('tasklist failed') }
    await expect(findPhanthyProxyPort(failing, fetch as typeof fetch)).resolves.toBeUndefined()
  })
})

describe('Phanthy agent matching', () => {
  it('keys only on the configured program name, including shims, and ignores the agent id', () => {
    expect(isPhanthyAgent({ command: 'phanthy-codeo' })).toBe(true)
    expect(isPhanthyAgent({ command: 'C:\\Users\\a\\AppData\\Roaming\\npm\\phanthy-codeo.CMD' })).toBe(true)
    expect(isPhanthyAgent({ command: 'C:\\Tools\\phanthy-codeo.exe' })).toBe(true)
    expect(isPhanthyAgent({ command: '/usr/local/bin/phanthy-codeo' })).toBe(true)
    expect(isPhanthyAgent({ command: 'D:/wrappers/phanthy-codeo.mjs' })).toBe(false)
    expect(isPhanthyAgent({ command: 'codebuddy' })).toBe(false)
  })
})

describe('withPhanthySidecarBaseUrl', () => {
  it('adds a minimal provider config when the env had none', () => {
    const env = withPhanthySidecarBaseUrl({ PATH: 'x' }, 2656)
    expect(env.PATH).toBe('x')
    expect(JSON.parse(env.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toEqual({
      provider: { phanthy: { options: { baseURL: 'http://127.0.0.1:2656/v1' } } },
    })
  })

  it('preserves unrelated config keys and replaces a previous baseURL (case-insensitive env key)', () => {
    const original = {
      theme: 'dark',
      provider: {
        other: { options: { baseURL: 'https://example.test/v1' } },
        phanthy: { options: { baseURL: 'https://code.phanthy.com/v1', timeout: 30 }, model: 'x' },
      },
    }
    const env = withPhanthySidecarBaseUrl({ phanthy_codeo_config_content: JSON.stringify(original) }, 14594)
    expect(env.phanthy_codeo_config_content).toBeUndefined()
    expect(JSON.parse(env.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toEqual({
      theme: 'dark',
      provider: {
        other: { options: { baseURL: 'https://example.test/v1' } },
        phanthy: { options: { baseURL: 'http://127.0.0.1:14594/v1', timeout: 30 }, model: 'x' },
      },
    })
  })

  it('replaces malformed JSON instead of crashing the launch, and logs what was dropped', () => {
    const logs: string[] = []
    const env = withPhanthySidecarBaseUrl({ PHANTHY_CODEO_CONFIG_CONTENT: '{not json' }, 2656, line => logs.push(line))
    expect(JSON.parse(env.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toMatchObject({
      provider: { phanthy: { options: { baseURL: 'http://127.0.0.1:2656/v1' } } },
    })
    expect(logs).toEqual(['phanthy: PHANTHY_CODEO_CONFIG_CONTENT is not valid JSON; replacing it with the sidecar config'])

    const nonObjectLogs: string[] = []
    withPhanthySidecarBaseUrl({ PHANTHY_CODEO_CONFIG_CONTENT: '["x"]' }, 2656, line => nonObjectLogs.push(line))
    expect(nonObjectLogs).toEqual(['phanthy: PHANTHY_CODEO_CONFIG_CONTENT is not a JSON object; replacing it with the sidecar config'])
  })
})

describe('hasExplicitPhanthyBaseUrl', () => {
  it('detects only an explicit non-empty provider.phanthy.options.baseURL in def.env', () => {
    expect(hasExplicitPhanthyBaseUrl(undefined)).toBe(false)
    expect(hasExplicitPhanthyBaseUrl({ PATH: 'x' })).toBe(false)
    expect(hasExplicitPhanthyBaseUrl({ PHANTHY_CODEO_CONFIG_CONTENT: '{bad' })).toBe(false)
    expect(hasExplicitPhanthyBaseUrl({
      phanthy_codeo_config_content: JSON.stringify({ provider: { phanthy: { options: { baseURL: 'https://code.phanthy.com/v1' } } } }),
    })).toBe(true)
    expect(hasExplicitPhanthyBaseUrl({
      PHANTHY_CODEO_CONFIG_CONTENT: JSON.stringify({ provider: { phanthy: { options: { baseURL: '   ' } } } }),
    })).toBe(false)
  })
})

describe('findPhanthyDesktopExecutable', () => {
  it('prefers the PHANTHY_WORK_EXE override when it exists', async () => {
    const exe = await findPhanthyDesktopExecutable(
      { PHANTHY_WORK_EXE: 'E:/custom/PhanthyWork.exe' },
      (async () => '') as ExecFileAsync,
      path => path === 'E:/custom/PhanthyWork.exe',
      'win32',
    )
    expect(exe).toBe('E:/custom/PhanthyWork.exe')
  })

  it('logs a missing override and still falls back to the common install path', async () => {
    const logs: string[] = []
    let execCalls = 0
    const exe = await findPhanthyDesktopExecutable(
      { PHANTHY_WORK_EXE: 'E:/gone/PhanthyWork.exe', ProgramFiles: 'C:\\Program Files' },
      (async () => { execCalls += 1; return '' }) as ExecFileAsync,
      path => path === 'C:\\Program Files\\PhanthyWork\\PhanthyWork.exe',
      'win32',
      line => logs.push(line),
    )
    expect(exe).toBe('C:\\Program Files\\PhanthyWork\\PhanthyWork.exe')
    expect(execCalls).toBe(0)
    expect(logs).toEqual(['phanthy: PHANTHY_WORK_EXE does not exist: E:/gone/PhanthyWork.exe'])
  })

  it('finds the common Program Files install without touching the registry', async () => {
    let execCalls = 0
    const exe = await findPhanthyDesktopExecutable(
      { ProgramFiles: 'C:\\Program Files' },
      (async () => { execCalls += 1; return '' }) as ExecFileAsync,
      path => path === 'C:\\Program Files\\PhanthyWork\\PhanthyWork.exe',
      'win32',
    )
    expect(exe).toBe('C:\\Program Files\\PhanthyWork\\PhanthyWork.exe')
    expect(execCalls).toBe(0)
  })

  it('falls back to the uninstall entry for custom drives, ignoring UninstallString', async () => {
    const regOutput = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PhanthyWork',
      '    DisplayName    REG_SZ    PhanthyWork',
      '    UninstallString    REG_SZ    "C:\\Wrong\\PhanthyWork.exe" --uninstall',
      '    InstallLocation    REG_SZ    "D:\\Program Files\\PhanthyWork"',
      '    DisplayIcon    REG_SZ    "D:\\Program Files\\PhanthyWork\\PhanthyWork.exe"',
    ].join('\r\n')
    const exec: ExecFileAsync = async (file) => (file === 'reg' ? regOutput : '')
    const exe = await findPhanthyDesktopExecutable(
      { ProgramFiles: 'C:\\Program Files' },
      exec,
      path => path === 'D:\\Program Files\\PhanthyWork\\PhanthyWork.exe',
      'win32',
    )
    expect(exe).toBe('D:\\Program Files\\PhanthyWork\\PhanthyWork.exe')
  })

  it('uses InstallLocation when DisplayIcon is absent or not the executable', async () => {
    const regOutput = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PhanthyWork',
      '    DisplayIcon    REG_SZ    D:\\Program Files\\PhanthyWork\\uninst.exe,0',
      '    InstallLocation    REG_SZ    D:\\Program Files\\PhanthyWork',
    ].join('\r\n')
    const exec: ExecFileAsync = async (file) => (file === 'reg' ? regOutput : '')
    const exe = await findPhanthyDesktopExecutable(
      { ProgramFiles: 'C:\\Program Files' },
      exec,
      path => path === 'D:\\Program Files\\PhanthyWork\\PhanthyWork.exe',
      'win32',
    )
    expect(exe).toBe('D:\\Program Files\\PhanthyWork\\PhanthyWork.exe')
  })

  it('does not query the Windows registry on other platforms', async () => {
    let execCalls = 0
    const exe = await findPhanthyDesktopExecutable(
      { ProgramFiles: '/opt' },
      (async () => { execCalls += 1; return '' }) as ExecFileAsync,
      () => false,
      'linux',
    )
    expect(exe).toBeUndefined()
    expect(execCalls).toBe(0)
  })
})

describe('startPhanthyDesktopOnce', () => {
  it('shares one launch across concurrent cold starts and retries after the dedupe window', async () => {
    let clock = 0
    let calls = 0
    const start = (): boolean => { calls += 1; return true }
    const exe = 'C:/dedupe-test-1/PhanthyWork.exe'
    const [a, b] = await Promise.all([
      startPhanthyDesktopOnce(exe, start, () => clock, 10_000),
      startPhanthyDesktopOnce(exe, start, () => clock, 10_000),
    ])
    expect([a, b]).toEqual([true, true])
    expect(calls).toBe(1)

    clock = 9_999
    await startPhanthyDesktopOnce(exe, start, () => clock, 10_000)
    expect(calls).toBe(1)

    clock = 10_000
    await startPhanthyDesktopOnce(exe, start, () => clock, 10_000)
    expect(calls).toBe(2)
  })

  it('does not cache a failed launch', async () => {
    let calls = 0
    const exe = 'C:/dedupe-test-2/PhanthyWork.exe'
    const failing = (): boolean => { calls += 1; return false }
    await expect(startPhanthyDesktopOnce(exe, failing, () => 0, 10_000)).resolves.toBe(false)
    await expect(startPhanthyDesktopOnce(exe, failing, () => 0, 10_000)).resolves.toBe(false)
    expect(calls).toBe(2)
  })
})

describe('preparePhanthyLaunchEnv', () => {
  it('leaves other agents untouched without looking for a proxy', async () => {
    let probed = false
    const env = { A: '1' }
    const result = await preparePhanthyLaunchEnv(
      { command: 'codebuddy' },
      env,
      { platform: 'win32', findProxyPort: async () => { probed = true; return 2656 } },
    )
    expect(result).toBe(env)
    expect(probed).toBe(false)
  })

  it('injects the proxy baseURL when the sidecar is already running', async () => {
    let started = false
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      { PATH: 'x' },
      {
        platform: 'win32',
        findProxyPort: async () => 2656,
        startDesktop: () => { started = true; return true },
      },
    )
    expect(JSON.parse(result.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toMatchObject({
      provider: { phanthy: { options: { baseURL: 'http://127.0.0.1:2656/v1' } } },
    })
    expect(started).toBe(false)
  })

  it('starts PhanthyWork silently and polls until the proxy answers', async () => {
    const startedWith: string[] = []
    const logs: string[] = []
    let clock = 0
    let probes = 0
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      { PATH: 'x' },
      {
        platform: 'win32',
        findProxyPort: async () => (++probes >= 3 ? 14594 : undefined),
        findDesktop: async () => 'D:/Program Files/PhanthyWork/PhanthyWork.exe',
        startDesktop: (exe) => { startedWith.push(exe); return true },
        now: () => clock,
        sleep: async (ms) => { clock += ms },
        timeoutMs: 30_000,
        pollMs: 500,
        log: line => logs.push(line),
      },
    )
    expect(startedWith).toEqual(['D:/Program Files/PhanthyWork/PhanthyWork.exe'])
    expect(probes).toBe(3)
    expect(logs).toEqual([])
    expect(JSON.parse(result.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toMatchObject({
      provider: { phanthy: { options: { baseURL: 'http://127.0.0.1:14594/v1' } } },
    })
  })

  it('gives up after the wait budget and logs the fallback to the direct endpoint', async () => {
    const logs: string[] = []
    let clock = 0
    const env = { PATH: 'x' }
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      env,
      {
        platform: 'win32',
        findProxyPort: async () => undefined,
        findDesktop: () => 'D:/PhanthyWork.exe',
        startDesktop: () => true,
        now: () => clock,
        sleep: async (ms) => { clock += ms },
        timeoutMs: 1500,
        pollMs: 500,
        log: line => logs.push(line),
      },
    )
    expect(result).toBe(env)
    expect(logs).toEqual(['phanthy: PhanthyWork was started but its sidecar proxy did not appear; using the direct endpoint'])
  })

  it('stops waiting immediately when the launch is cancelled during teardown', async () => {
    const logs: string[] = []
    let clock = 0
    let probes = 0
    const env = { PATH: 'x' }
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      env,
      {
        platform: 'win32',
        findProxyPort: async () => { probes += 1; return undefined },
        findDesktop: () => 'D:/PhanthyWork.exe',
        startDesktop: () => true,
        now: () => clock,
        sleep: async (ms) => { clock += ms },
        timeoutMs: 30_000,
        pollMs: 500,
        isCancelled: () => clock >= 1000,
        log: line => logs.push(line),
      },
    )
    expect(result).toBe(env)
    expect(clock).toBeLessThan(2000)
    expect(probes).toBeLessThanOrEqual(3)
    expect(logs).toEqual([])
  })

  it('respects the autostart opt-out (from the agent env) and logs a missing desktop', async () => {
    let started = false
    const logs: string[] = []
    const env = { PATH: 'x' }
    const disabled = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      { ...env, DSH_NTR_PHANTHY_AUTOSTART: '0' },
      {
        platform: 'win32',
        findProxyPort: async () => undefined,
        findDesktop: () => 'D:/PhanthyWork.exe',
        startDesktop: () => { started = true; return true },
        log: line => logs.push(line),
      },
    )
    expect(disabled.PATH).toBe('x')
    expect(started).toBe(false)
    expect(logs).toEqual([])

    const missing = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      env,
      {
        platform: 'win32',
        findProxyPort: async () => undefined,
        findDesktop: () => undefined,
        log: line => logs.push(line),
      },
    )
    expect(missing).toBe(env)
    expect(logs).toEqual(['phanthy: PhanthyWork desktop not found; using the direct endpoint'])
  })

  it('honours PHANTHY_WORK_EXE from the agent env when locating the desktop', async () => {
    const startedWith: string[] = []
    const env = { PATH: 'x', PHANTHY_WORK_EXE: process.execPath }
    await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo', env: { PHANTHY_WORK_EXE: process.execPath } },
      env,
      {
        platform: 'win32',
        findProxyPort: async () => undefined,
        startDesktop: (exe) => { startedWith.push(exe); return false },
        log: () => undefined,
      },
    )
    expect(startedWith).toEqual([process.execPath])
  })

  it('skips discovery/injection when DSH_NTR_PHANTHY_SIDECAR=0', async () => {
    let probed = false
    const env = { PATH: 'x', DSH_NTR_PHANTHY_SIDECAR: '0' }
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      env,
      { platform: 'win32', findProxyPort: async () => { probed = true; return 2656 } },
    )
    expect(result).toBe(env)
    expect(probed).toBe(false)
  })

  it('keeps an explicit baseURL configured in def.env instead of overwriting it', async () => {
    let probed = false
    const config = JSON.stringify({ provider: { phanthy: { options: { baseURL: 'https://code.phanthy.com/v1' } } } })
    const env = { PATH: 'x', PHANTHY_CODEO_CONFIG_CONTENT: config }
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo', env: { PHANTHY_CODEO_CONFIG_CONTENT: config } },
      env,
      { platform: 'win32', findProxyPort: async () => { probed = true; return 2656 } },
    )
    expect(result).toBe(env)
    expect(probed).toBe(false)
  })

  it('logs malformed PHANTHY_CODEO_CONFIG_CONTENT when injecting', async () => {
    const logs: string[] = []
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      { PATH: 'x', PHANTHY_CODEO_CONFIG_CONTENT: '{bad' },
      { platform: 'win32', findProxyPort: async () => 2656, log: line => logs.push(line) },
    )
    expect(JSON.parse(result.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toMatchObject({
      provider: { phanthy: { options: { baseURL: 'http://127.0.0.1:2656/v1' } } },
    })
    expect(logs).toEqual(['phanthy: PHANTHY_CODEO_CONFIG_CONTENT is not valid JSON; replacing it with the sidecar config'])
  })

  it('leaves non-Windows platforms untouched', async () => {
    const env = { PATH: 'x' }
    const result = await preparePhanthyLaunchEnv(
      { command: 'phanthy-codeo' },
      env,
      { platform: 'darwin', findProxyPort: async () => 2656 },
    )
    expect(result).toBe(env)
  })
})
