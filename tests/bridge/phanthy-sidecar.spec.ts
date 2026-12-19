/**
 * Phanthy Code desktop bridge: parsing the sidecar's process/port tables,
 * probing for its proxy, locating PhanthyWork, and deciding whether to inject
 * the proxy baseURL into the agent child's env.
 *
 * Everything here is pure or injected: no test spawns tasklist/netstat/reg or
 * starts the desktop app.
 */
import { describe, expect, it } from 'vitest'
import {
  findPhanthyDesktopExecutable,
  isPhanthyAgent,
  parseSidecarListenPorts,
  parseSidecarPids,
  preparePhanthyLaunchEnv,
  probeSidecarProxyPort,
  withPhanthySidecarBaseUrl,
} from '../../src/bridge/phanthy-sidecar.ts'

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

describe('Phanthy agent matching', () => {
  it('matches the preset id and the CLI command name, including shims and wrappers', () => {
    expect(isPhanthyAgent({ id: 'phanthy', command: 'anything' })).toBe(true)
    expect(isPhanthyAgent({ id: 'custom', command: 'phanthy-codeo' })).toBe(true)
    expect(isPhanthyAgent({ id: 'custom', command: 'C:\\Users\\a\\AppData\\Roaming\\npm\\phanthy-codeo.CMD' })).toBe(true)
    expect(isPhanthyAgent({ id: 'custom', command: '/usr/local/bin/phanthy-codeo' })).toBe(true)
    expect(isPhanthyAgent({ id: 'custom', command: 'D:/wrappers/phanthy-codeo.mjs' })).toBe(false)
    expect(isPhanthyAgent({ id: 'codebuddy', command: 'codebuddy' })).toBe(false)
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

  it('replaces malformed JSON instead of crashing the launch', () => {
    const env = withPhanthySidecarBaseUrl({ PHANTHY_CODEO_CONFIG_CONTENT: '{not json' }, 2656)
    expect(JSON.parse(env.PHANTHY_CODEO_CONFIG_CONTENT ?? '')).toMatchObject({
      provider: { phanthy: { options: { baseURL: 'http://127.0.0.1:2656/v1' } } },
    })
  })
})

describe('findPhanthyDesktopExecutable', () => {
  it('prefers the PHANTHY_WORK_EXE override when it exists', () => {
    const exe = findPhanthyDesktopExecutable({ PHANTHY_WORK_EXE: 'E:/custom/PhanthyWork.exe' }, (() => '') as never, path => path === 'E:/custom/PhanthyWork.exe', 'win32')
    expect(exe).toBe('E:/custom/PhanthyWork.exe')
  })

  it('finds the common Program Files install without touching the registry', () => {
    let execCalls = 0
    const exe = findPhanthyDesktopExecutable(
      { ProgramFiles: 'C:\\Program Files' },
      (() => { execCalls += 1; return '' }) as never,
      path => path === 'C:\\Program Files\\PhanthyWork\\PhanthyWork.exe',
      'win32',
    )
    expect(exe).toBe('C:\\Program Files\\PhanthyWork\\PhanthyWork.exe')
    expect(execCalls).toBe(0)
  })

  it('falls back to the uninstall entry for custom drives', () => {
    const regOutput = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PhanthyWork',
      '    DisplayName    REG_SZ    PhanthyWork',
      '    InstallLocation    REG_SZ    "D:\\Program Files\\PhanthyWork"',
      '    DisplayIcon    REG_SZ    "D:\\Program Files\\PhanthyWork\\PhanthyWork.exe"',
    ].join('\r\n')
    const exec = ((file: string) => (file === 'reg' ? regOutput : '')) as never
    const exe = findPhanthyDesktopExecutable(
      { ProgramFiles: 'C:\\Program Files' },
      exec,
      path => path === 'D:\\Program Files\\PhanthyWork\\PhanthyWork.exe',
      'win32',
    )
    expect(exe).toBe('D:\\Program Files\\PhanthyWork\\PhanthyWork.exe')
  })

  it('does not query the Windows registry on other platforms', () => {
    let execCalls = 0
    const exe = findPhanthyDesktopExecutable(
      { ProgramFiles: '/opt' },
      (() => { execCalls += 1; return '' }) as never,
      () => false,
      'linux',
    )
    expect(exe).toBeUndefined()
    expect(execCalls).toBe(0)
  })
})

describe('preparePhanthyLaunchEnv', () => {
  it('leaves other agents untouched without looking for a proxy', async () => {
    let probed = false
    const env = { A: '1' }
    const result = await preparePhanthyLaunchEnv(
      { id: 'codebuddy', command: 'codebuddy' },
      env,
      { platform: 'win32', findProxyPort: async () => { probed = true; return 2656 } },
    )
    expect(result).toBe(env)
    expect(probed).toBe(false)
  })

  it('injects the proxy baseURL when the sidecar is already running', async () => {
    let started = false
    const result = await preparePhanthyLaunchEnv(
      { id: 'phanthy', command: 'phanthy-codeo' },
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
      { id: 'phanthy', command: 'phanthy-codeo' },
      { PATH: 'x' },
      {
        platform: 'win32',
        env: {},
        findProxyPort: async () => (++probes >= 3 ? 14594 : undefined),
        findDesktop: () => 'D:/Program Files/PhanthyWork/PhanthyWork.exe',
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
      { id: 'phanthy', command: 'phanthy-codeo' },
      env,
      {
        platform: 'win32',
        env: {},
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

  it('respects the autostart opt-out and the missing desktop', async () => {
    let started = false
    const logs: string[] = []
    const env = { PATH: 'x' }
    const disabled = await preparePhanthyLaunchEnv(
      { id: 'phanthy', command: 'phanthy-codeo' },
      env,
      {
        platform: 'win32',
        env: { DSH_NTR_PHANTHY_AUTOSTART: '0' },
        findProxyPort: async () => undefined,
        findDesktop: () => 'D:/PhanthyWork.exe',
        startDesktop: () => { started = true; return true },
        log: line => logs.push(line),
      },
    )
    expect(disabled).toBe(env)
    expect(started).toBe(false)
    expect(logs).toEqual([])

    const missing = await preparePhanthyLaunchEnv(
      { id: 'phanthy', command: 'phanthy-codeo' },
      env,
      {
        platform: 'win32',
        env: {},
        findProxyPort: async () => undefined,
        findDesktop: () => undefined,
        log: line => logs.push(line),
      },
    )
    expect(missing).toBe(env)
    expect(logs).toEqual(['phanthy: PhanthyWork desktop not found; using the direct endpoint'])
  })

  it('leaves non-Windows platforms untouched', async () => {
    const env = { PATH: 'x' }
    const result = await preparePhanthyLaunchEnv(
      { id: 'phanthy', command: 'phanthy-codeo' },
      env,
      { platform: 'darwin', findProxyPort: async () => 2656 },
    )
    expect(result).toBe(env)
  })
})
