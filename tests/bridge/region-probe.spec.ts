/**
 * The 「跟随」 release probe: which service release is this CodeBuddy install
 * actually on? The ACP handshake carries no release field, so the host reads
 * the CLI's own evidence — settings `env`, the launch environment, and the
 * `CodeBuddy-Environment-Cache` file. Every read is fail-open; a test that
 * asserts `undefined` is asserting "no evidence", never "the default".
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { codebuddyHomeOf, detectCodebuddyRegion, environmentCachePath } from '../../src/bridge/region-probe.ts'

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-region-'))
  roots.push(dir)
  return dir
}

function writeSettings(dir: string, env: Record<string, string>): void {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env }), 'utf8')
}

function writeCache(dir: string, value: unknown): void {
  const file = environmentCachePath(dir)
  mkdirSync(join(dir, 'local_storage'), { recursive: true })
  writeFileSync(file, JSON.stringify(value), 'utf8')
}

describe('detectCodebuddyRegion', () => {
  it('reads settings.json env first — the CLI\'s own highest precedence', async () => {
    const dir = home()
    writeSettings(dir, { CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' })
    // The launch env (and even a stale cache) must not override settings.
    writeCache(dir, 'external')
    await expect(detectCodebuddyRegion(
      { command: 'codebuddy' },
      { home: dir, env: { CODEBUDDY_INTERNET_ENVIRONMENT: 'external' } },
    )).resolves.toBe('cn')
  })

  it('accepts the historical misspelling and the product-env alias', async () => {
    const misspelled = home()
    writeSettings(misspelled, { CODEBUDDY_INTERNET_ENVIROMENT: 'external' })
    await expect(detectCodebuddyRegion({ command: 'cbc' }, { home: misspelled, env: {} })).resolves.toBe('intl')

    const alias = home()
    writeSettings(alias, { CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'internal' })
    await expect(detectCodebuddyRegion({ command: 'cbc' }, { home: alias, env: {} })).resolves.toBe('cn')
  })

  it('a higher-priority enterprise/unknown value stops the fallback to a stale cache', async () => {
    // settings.json says selfhosted: the CLI would run the enterprise
    // deployment, so a leftover public-cloud cache must NOT be read as proof
    // of cn/intl (that would fold a login method the user actually needs).
    const fromSettings = home()
    writeSettings(fromSettings, { CODEBUDDY_INTERNET_ENVIRONMENT: 'selfhosted' })
    writeCache(fromSettings, 'external')
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: fromSettings, env: {} }))
      .resolves.toBeUndefined()

    // Same rule for the launch environment.
    const fromProcess = home()
    writeCache(fromProcess, 'internal')
    await expect(detectCodebuddyRegion(
      { command: 'codebuddy' },
      { home: fromProcess, env: { CODEBUDDY_INTERNET_ENVIRONMENT: 'selfhosted' } },
    )).resolves.toBeUndefined()
  })

  it('keeps the CLI\'s key order when the host and the agent set different aliases', async () => {
    // Both keys exist in the child env; the CLI checks the canonical name
    // first, so the host's canonical value wins over the def's alias.
    await expect(detectCodebuddyRegion(
      { command: 'codebuddy', env: { CODEBUDDY_INTERNET_ENVIROMENT: 'internal' } },
      { home: home(), env: { CODEBUDDY_INTERNET_ENVIRONMENT: 'external' } },
    )).resolves.toBe('intl')
  })

  it('matches Windows case-insensitive env keys, and stays exact elsewhere', async () => {
    const dir = home()
    await expect(detectCodebuddyRegion(
      { command: 'codebuddy' },
      { home: dir, env: { codebuddy_internet_environment: 'external' }, platform: 'win32' },
    )).resolves.toBe('intl')
    // POSIX env keys are case-sensitive: the lowercase name the CLI would not
    // read is no evidence here either.
    await expect(detectCodebuddyRegion(
      { command: 'codebuddy' },
      { home: dir, env: { codebuddy_internet_environment: 'external' }, platform: 'linux' },
    )).resolves.toBeUndefined()
  })

  it('uses the agent\'s own env, which overrides the host\'s for the child', async () => {
    const dir = home()
    await expect(detectCodebuddyRegion(
      { command: 'codebuddy', env: { CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' } },
      { home: dir, env: { CODEBUDDY_INTERNET_ENVIRONMENT: 'external' } },
    )).resolves.toBe('cn')
  })

  it('falls back to the CLI\'s environment cache (a login-selected release)', async () => {
    const dir = home()
    writeCache(dir, 'internal')
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: dir, env: {} })).resolves.toBe('cn')
  })

  it('reads the cache even when it was written with iOA spelling', async () => {
    const dir = home()
    writeCache(dir, 'iOA')
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: dir, env: {} })).resolves.toBe('cn')
  })

  it('answers no evidence for enterprise deployments, unknown values and missing files', async () => {
    const enterprise = home()
    writeCache(enterprise, 'selfhosted')
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: enterprise, env: {} })).resolves.toBeUndefined()

    const unknown = home()
    writeCache(unknown, 'something-else')
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: unknown, env: {} })).resolves.toBeUndefined()

    // No settings and no cache: absence of evidence, not a default release.
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: home(), env: {} })).resolves.toBeUndefined()
  })

  it('fails open on a malformed settings file but rejects a non-string cache', async () => {
    const broken = home()
    writeFileSync(join(broken, 'settings.json'), '{not json', 'utf8')
    writeCache(broken, 'internal')
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: broken, env: {} })).resolves.toBe('cn')

    // A well-formed cache that is not a string (null / object) is not a token;
    // its textual form must not be fed to the release mapper.
    const wrongShape = home()
    writeCache(wrongShape, {})
    await expect(detectCodebuddyRegion({ command: 'codebuddy' }, { home: wrongShape, env: {} })).resolves.toBeUndefined()
  })

  it('never probes an unrelated program, even with a readable CodeBuddy home', async () => {
    const dir = home()
    writeSettings(dir, { CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' })
    await expect(detectCodebuddyRegion({ command: 'opencode' }, { home: dir, env: {} })).resolves.toBeUndefined()
    // Same two-name rule as the method table: a path / `.cmd` still matches.
    await expect(detectCodebuddyRegion({ command: 'C:/tools/codebuddy.cmd' }, { home: dir, env: {} })).resolves.toBe('cn')
  })

  it('resolves the config home from the agent env, then the host env, then ~/.codebuddy', () => {
    expect(codebuddyHomeOf({ command: 'codebuddy', env: { CODEBUDDY_CONFIG_DIR: 'D:/own' } }, { CODEBUDDY_CONFIG_DIR: 'D:/host' }))
      .toBe('D:/own')
    expect(codebuddyHomeOf({ command: 'codebuddy' }, { CODEBUDDY_CONFIG_DIR: 'D:/host' })).toBe('D:/host')
    expect(codebuddyHomeOf({ command: 'codebuddy' }, {})).toMatch(/[\\/]\.codebuddy$/)
  })

  it('an explicitly empty config-home override falls back to ~/.codebuddy, not the host dir', () => {
    // childEnv passes the empty override through, so the child sees no config
    // dir and uses its own default. Reading the host-level dir here would make
    // the probe inspect a different installation than the one it launches.
    expect(codebuddyHomeOf(
      { command: 'codebuddy', env: { CODEBUDDY_CONFIG_DIR: '' } },
      { CODEBUDDY_CONFIG_DIR: 'D:/host' },
    )).toMatch(/[\\/]\.codebuddy$/)
  })

  it('matches a Windows-style lowercase config-home key', () => {
    expect(codebuddyHomeOf(
      { command: 'codebuddy', env: { codebuddy_config_dir: 'D:/own' } },
      { CODEBUDDY_CONFIG_DIR: 'D:/host' },
      'win32',
    )).toBe('D:/own')
  })
})
