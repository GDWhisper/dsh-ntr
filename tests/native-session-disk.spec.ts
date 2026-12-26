/**
 * Filesystem + runner behavior of the agy / CodeBuddy native session
 * fallbacks. Uses ONLY temporary directories and a stubbed agy CLI runner —
 * never touches the real `~/.codebuddy` or `~/.gemini` and never runs real `agy`.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AcpAgentDef } from '../src/protocol.ts'
import { deleteCodeBuddySessionOnDisk, listCodeBuddySessionsOnDisk } from '../src/bridge/codebuddy-session-disk.ts'
import { deleteAgySessionViaClean, type AgyCleanProcessResult } from '../src/bridge/agy-session-clean.ts'

const tempDirs: string[] = []
function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), label))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

const cbDef = (configDir: string, extraEnv: Record<string, string> = {}): AcpAgentDef => ({
  id: 'cb',
  command: 'codebuddy',
  args: ['--acp'],
  env: { CODEBUDDY_CONFIG_DIR: configDir, ...extraEnv },
}) as unknown as AcpAgentDef

function makeDirLink(target: string, linkPath: string): boolean {
  try { symlinkSync(target, linkPath, 'dir'); return true } catch { /* try junction */ }
  try { symlinkSync(target, linkPath, 'junction'); return true } catch { return false }
}

/** Write one CodeBuddy-shaped transcript set (jsonl + optional sidecars/dir). */
function seedCbSession(configDir: string, projectKey: string, id: string, cwd: string, lines: unknown[], withSidecars = true): string {
  const dir = join(configDir, 'projects', projectKey)
  mkdirSync(dir, { recursive: true })
  const jsonl = join(dir, `${id}.jsonl`)
  const body = lines.map(line => JSON.stringify(line)).join('\n') + '\n'
  writeFileSync(jsonl, body, 'utf8')
  if (withSidecars) {
    writeFileSync(join(dir, `${id}.meta.json`), '{"v":1}', 'utf8')
    writeFileSync(join(dir, `${id}.file-rollback.ndjson`), '{"r":1}\n', 'utf8')
    mkdirSync(join(dir, id, 'subagents'), { recursive: true })
    writeFileSync(join(dir, id, 'subagents', 'sub-1.jsonl'), '{}\n', 'utf8')
    mkdirSync(join(dir, id, 'tool-results'), { recursive: true })
    writeFileSync(join(dir, id, 'tool-results', 't1.txt'), 'out', 'utf8')
  }
  return jsonl
}

describe('listCodeBuddySessionsOnDisk', () => {
  it('lists newest-first for the matching cwd with title/updatedAt and skips other cwds and malformed files', async () => {
    const configDir = tempDir('ntr-cb-list-')
    const work = join(tempDir('ntr-cb-ws-'), 'work')
    mkdirSync(work, { recursive: true })
    const cwd = realpathSync(work)
    seedCbSession(configDir, 'p1', 's-old', cwd, [
      { type: 'session-meta', sessionId: 's-old' },
      { type: 'message', cwd },
      { type: 'function_call', name: 'Bash' },
    ])
    seedCbSession(configDir, 'p2', 's-new', cwd, [
      { type: 'message', cwd },
      { type: 'ai-title', aiTitle: '  Newest   Session  ' },
      { type: 'session-meta', sessionId: 's-new' },
    ])
    // Put s-new's mtime strictly after s-old's.
    const future = new Date(Date.now() + 60_000)
    const old = new Date(Date.now() - 60_000)
    requireFsUtimes(configDir, 's-old', old)
    requireFsUtimes(configDir, 's-new', future)
    seedCbSession(configDir, 'p1', 's-other-cwd', join(work, 'elsewhere'), [{ type: 'message', cwd: join(work, 'elsewhere') }])
    seedCbSession(configDir, 'p1', '-dash-id', cwd, [{ type: 'message', cwd }])
    // Transcript claiming another sessionId in session-meta is dropped.
    seedCbSession(configDir, 'p1', 's-mismatch', cwd, [{ type: 'session-meta', sessionId: 'someone-else' }, { type: 'message', cwd }])
    // Malformed JSON lines do not throw; a file without cwd is skipped.
    seedCbSession(configDir, 'p1', 's-no-cwd', cwd, [{ type: 'ai-title', aiTitle: 'No cwd' }])
    writeFileSync(join(configDir, 'projects', 'p1', 'notes.txt'), 'ignore', 'utf8')

    const page = await listCodeBuddySessionsOnDisk(cbDef(configDir), cwd)
    expect(page.sessions.map(row => row.sessionId)).toEqual(['s-new', 's-old'])
    expect(page.sessions[0]?.title).toBe('Newest Session')
    expect(page.sessions[0]?.updatedAt).toBe(future.toISOString())
    expect(page.nextCursor).toBeUndefined()
  })

  it('returns an empty list when projects directory does not exist', async () => {
    const configDir = tempDir('ntr-cb-empty-')
    await expect(listCodeBuddySessionsOnDisk(cbDef(configDir), configDir)).resolves.toEqual({ sessions: [] })
  })
})

function requireFsUtimes(configDir: string, id: string, date: Date): void {
  for (const p of readdirSync(join(configDir, 'projects'))) {
    const full = join(configDir, 'projects', p, `${id}.jsonl`)
    if (existsSync(full)) utimesSync(full, date, date)
  }
}

describe('deleteCodeBuddySessionOnDisk', () => {
  it('removes transcript, tombstone sidecars, owned dir and file rollback, and nothing else', async () => {
    const configDir = tempDir('ntr-cb-del-')
    const work = join(tempDir('ntr-cb-delws-'), 'w')
    mkdirSync(work, { recursive: true })
    const cwd = realpathSync(work)
    seedCbSession(configDir, 'p1', 's-target', cwd, [{ type: 'message', cwd }])
    seedCbSession(configDir, 'p1', 's-keep', cwd, [{ type: 'message', cwd }])
    mkdirSync(join(configDir, 'file-history'), { recursive: true })
    writeFileSync(join(configDir, 'history.jsonl'), 'keep-history', 'utf8')

    await deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-target')
    const projDir = join(configDir, 'projects', 'p1')
    for (const suffix of ['.jsonl', '.delete-tombstone', '.meta.json', '.file-rollback.ndjson']) {
      expect(existsSync(join(projDir, `s-target${suffix}`))).toBe(false)
    }
    expect(existsSync(join(projDir, 's-target'))).toBe(false)
    // Neighbouring session and shared app files untouched.
    expect(existsSync(join(projDir, 's-keep.jsonl'))).toBe(true)
    expect(existsSync(join(projDir, 's-keep', 'subagents', 'sub-1.jsonl'))).toBe(true)
    expect(existsSync(join(configDir, 'history.jsonl'))).toBe(true)
  })

  it('finishes a partially completed delete from the tombstone alone', async () => {
    const configDir = tempDir('ntr-cb-tomb-')
    const projDir = join(configDir, 'projects', 'p1')
    mkdirSync(join(projDir, 's-half'), { recursive: true })
    writeFileSync(join(projDir, 's-half.delete-tombstone'), 'x', 'utf8')
    await deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-half')
    expect(existsSync(join(projDir, 's-half.delete-tombstone'))).toBe(false)
    expect(existsSync(join(projDir, 's-half'))).toBe(false)
  })

  it('cleans sidecar-only residue (owned dir + meta without .jsonl or tombstone) without ENOENT on tombstone', async () => {
    const configDir = tempDir('ntr-cb-residue-')
    const projDir = join(configDir, 'projects', 'p1')
    mkdirSync(join(projDir, 's-side'), { recursive: true })
    writeFileSync(join(projDir, 's-side', 'leftover.txt'), 'x', 'utf8')
    writeFileSync(join(projDir, 's-side.meta.json'), '{}', 'utf8')
    await deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-side')
    expect(existsSync(join(projDir, 's-side'))).toBe(false)
    expect(existsSync(join(projDir, 's-side.meta.json'))).toBe(false)
  })

  it('refuses a symlink/junction projectDir without touching the external target', async () => {
    const configDir = tempDir('ntr-cb-projlink-')
    const outsideProj = tempDir('ntr-cb-extproj-')
    seedCbSession(configDir, 'tmp-seed', 's-ext', configDir, [])
    // Move the seeded files out into outsideProj so only the external dir holds them.
    const seedDir = join(configDir, 'projects', 'tmp-seed')
    for (const name of readdirSync(seedDir)) {
      renameSync(join(seedDir, name), join(outsideProj, name))
    }
    rmSync(seedDir, { recursive: true, force: true })
    const linkPath = join(configDir, 'projects', 'linked-p')
    expect(makeDirLink(outsideProj, linkPath)).toBe(true)

    await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-ext')).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(existsSync(join(outsideProj, 's-ext.jsonl'))).toBe(true)
    expect(existsSync(join(outsideProj, 's-ext', 'subagents', 'sub-1.jsonl'))).toBe(true)
  })

  it('preflights ALL matching project dirs before deleting any (no partial delete on later failure)', async () => {
    const configDir = tempDir('ntr-cb-allpre-')
    seedCbSession(configDir, 'a-good', 's-multi', configDir, [])
    seedCbSession(configDir, 'z-bad', 's-multi', configDir, [])
    writeFileSync(join(configDir, 'projects', 'z-bad', 's-multi.delete-tombstone'), 't', 'utf8')

    await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-multi')).rejects.toMatchObject({ code: 'session_delete_failed' })
    // a-good sorts before z-bad, so an interleaved build+execute loop would already have deleted a-good.
    expect(existsSync(join(configDir, 'projects', 'a-good', 's-multi.jsonl'))).toBe(true)
    expect(existsSync(join(configDir, 'projects', 'a-good', 's-multi.delete-tombstone'))).toBe(false)
    expect(existsSync(join(configDir, 'projects', 'a-good', 's-multi', 'subagents', 'sub-1.jsonl'))).toBe(true)
  })

  it('rejects a relative CODEBUDDY_CONFIG_DIR instead of resolving against host process.cwd()', async () => {
    const configDir = tempDir('ntr-cb-relcfg-')
    seedCbSession(configDir, 'p1', 's-a', configDir, [])
    const relDef = cbDef('relative-cb-dir')
    await expect(listCodeBuddySessionsOnDisk(relDef, configDir)).rejects.toMatchObject({ code: 'bad_payload' })
    await expect(deleteCodeBuddySessionOnDisk(relDef, 's-a')).rejects.toMatchObject({ code: 'bad_payload' })
    expect(existsSync(join(configDir, 'projects', 'p1', 's-a.jsonl'))).toBe(true)
  })

  it('refuses before touching anything when a symlink sits inside <id>/ or when tombstone+history conflict', async () => {
    const configDir = tempDir('ntr-cb-safe-')
    const outside = tempDir('ntr-cb-outside-')
    writeFileSync(join(outside, 'secret.txt'), 'do not touch', 'utf8')
    seedCbSession(configDir, 'p1', 's-link', configDir, [])
    if (makeDirLink(outside, join(configDir, 'projects', 'p1', 's-link', 'link-dir'))) {
      await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-link')).rejects.toMatchObject({ code: 'session_delete_failed' })
      expect(existsSync(join(outside, 'secret.txt'))).toBe(true)
      expect(existsSync(join(configDir, 'projects', 'p1', 's-link.jsonl'))).toBe(true)
    }
    seedCbSession(configDir, 'p1', 's-both', configDir, [])
    writeFileSync(join(configDir, 'projects', 'p1', 's-both.delete-tombstone'), 't', 'utf8')
    await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-both')).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(existsSync(join(configDir, 'projects', 'p1', 's-both.jsonl'))).toBe(true)
  })

  it('refuses a session claimed by a live process heartbeat, and ignores dead-pid heartbeats', async () => {
    const configDir = tempDir('ntr-cb-hb-')
    seedCbSession(configDir, 'p1', 's-live', configDir, [])
    const sessDir = join(configDir, 'sessions')
    mkdirSync(sessDir, { recursive: true })
    writeFileSync(join(sessDir, `${String(process.pid)}.json`), JSON.stringify({ pid: process.pid, sessionId: 's-live', lastHeartbeat: Date.now() }), 'utf8')
    await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-live')).rejects.toMatchObject({ code: 'session_in_use' })
    expect(existsSync(join(configDir, 'projects', 'p1', 's-live.jsonl'))).toBe(true)

    seedCbSession(configDir, 'p1', 's-dead', configDir, [])
    writeFileSync(join(sessDir, '99999999.json'), JSON.stringify({ pid: 99_999_999, sessionId: 's-dead' }), 'utf8')
    await deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-dead')
    expect(existsSync(join(configDir, 'projects', 'p1', 's-dead.jsonl'))).toBe(false)
  })

  it('scans EVERY heartbeat file without lexical truncation and ignores malformed / mismatched / foreign-host records', async () => {
    const configDir = tempDir('ntr-cb-hbmany-')
    const sessDir = join(configDir, 'sessions')
    mkdirSync(sessDir, { recursive: true })
    // 210 dead-pid distractors that sort BEFORE a target file named `zzzz-target.json`.
    for (let i = 1; i <= 210; i += 1) {
      writeFileSync(join(sessDir, `${String(i)}.json`), JSON.stringify({ pid: 99_000_000 + i, sessionId: `other-${String(i)}` }), 'utf8')
    }
    seedCbSession(configDir, 'p1', 's-tail-live', configDir, [])
    writeFileSync(join(sessDir, 'zzzz-target.json'), JSON.stringify({ pid: process.pid, sessionId: 's-tail-live', hostname: hostname() }), 'utf8')
    await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-tail-live')).rejects.toMatchObject({ code: 'session_in_use' })
    expect(existsSync(join(configDir, 'projects', 'p1', 's-tail-live.jsonl'))).toBe(true)

    // Noise records: corrupt JSON, numeric filename != row.pid, foreign hostname, missing sessionId match.
    seedCbSession(configDir, 'p1', 's-noise', configDir, [])
    writeFileSync(join(sessDir, '88888881.json'), '{broken json', 'utf8')
    writeFileSync(join(sessDir, '88888882.json'), JSON.stringify({ pid: process.pid, sessionId: 's-noise' }), 'utf8')
    writeFileSync(join(sessDir, '88888883.json'), JSON.stringify({ pid: process.pid, sessionId: 's-noise', hostname: 'foreign-host.invalid' }), 'utf8')
    await deleteCodeBuddySessionOnDisk(cbDef(configDir), 's-noise')
    expect(existsSync(join(configDir, 'projects', 'p1', 's-noise.jsonl'))).toBe(false)
  })

  it('rejects traversal / flag-like ids and reports missing sessions without side effects', async () => {
    const configDir = tempDir('ntr-cb-badid-')
    seedCbSession(configDir, 'p1', 's-a', configDir, [])
    for (const bad of ['../s-a', '-rf', 'a\\b', '..']) {
      await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), bad)).rejects.toMatchObject({ code: 'bad_payload' })
    }
    await expect(deleteCodeBuddySessionOnDisk(cbDef(configDir), 'missing')).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(existsSync(join(configDir, 'projects', 'p1', 's-a.jsonl'))).toBe(true)
  })
})

function agyDef(home: string, extraArgs: string[] = []): AcpAgentDef {
  return {
    id: 'agy',
    command: 'agy',
    args: ['acp', ...extraArgs],
    env: { USERPROFILE: home, HOME: home },
  } as unknown as AcpAgentDef
}

function okOut(over: Partial<AgyCleanProcessResult> = {}): AgyCleanProcessResult {
  return { stdout: '', stderr: '', code: 0, timedOut: false, ...over }
}

describe('deleteAgySessionViaClean', () => {
  it('runs dry-run then real clean with flags before id and redirected user home env', async () => {
    const home = tempDir('ntr-agy-home-')
    const storeRoot = join(realpathSync(home), '.gemini', 'antigravity-cli')
    mkdirSync(join(storeRoot, 'conversations'), { recursive: true })
    const id = '9b484bb8-d075-40e4-8457-332ece1c6745'
    writeFileSync(join(storeRoot, 'conversations', `${id}.db`), 'db', 'utf8')

    const calls: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = []
    const runner = async (_def: AcpAgentDef, args: readonly string[], env: NodeJS.ProcessEnv): Promise<AgyCleanProcessResult> => {
      calls.push({ args, env })
      if (args.includes('--dry-run')) return okOut({ stdout: `Matched 1 main conversation(s):\n  ${id}  10 KB\nDry run only; no changes made.\n` })
      rmSync(join(storeRoot, 'conversations', `${id}.db`))
      return okOut({ stdout: 'Deleted 1 conversation(s).\n' })
    }
    await deleteAgySessionViaClean(agyDef(home), id, runner)
    expect(calls).toHaveLength(2)
    expect(calls[0]?.args).toEqual(['conversations', 'clean', '--dry-run', id])
    expect(calls[1]?.args).toEqual(['conversations', 'clean', '--yes', id])
    const expectedHome = realpathSync(home)
    expect(calls[1]?.env.USERPROFILE).toBe(expectedHome)
    expect(calls[1]?.env.HOME).toBe(expectedHome)
    expect(existsSync(join(storeRoot, 'conversations', `${id}.db`))).toBe(false)
  })

  it('never reports success when exit code is 0 but agy skipped the conversation or .db remains', async () => {
    const home = tempDir('ntr-agy-skip-')
    const storeRoot = join(realpathSync(home), '.gemini', 'antigravity-cli')
    mkdirSync(join(storeRoot, 'conversations'), { recursive: true })
    const id = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
    writeFileSync(join(storeRoot, 'conversations', `${id}.db`), 'db', 'utf8')

    // Case 1: .db remains (e.g. skipped silently or by another message).
    const keepRunner = async (_d: AcpAgentDef, args: readonly string[]) =>
      okOut({ stdout: args.includes('--dry-run') ? `Matched 1 main conversation(s):\n  ${id}  1 KB\nDry run only; no changes made.\n` : 'Skipping 1 conversation(s) open in another process.' })
    await expect(deleteAgySessionViaClean(agyDef(home), id, keepRunner)).rejects.toMatchObject({ code: 'session_in_use' })
    expect(existsSync(join(storeRoot, 'conversations', `${id}.db`))).toBe(true)

    // Case 2: the runner REALLY deletes the root `.db` (so leftoverDb is false) but
    // agy printed a skip message (e.g. a subagent was skipped). Only `skipped` catches it.
    const mixedRunner = async (_d: AcpAgentDef, args: readonly string[]) => {
      if (args.includes('--dry-run')) return okOut({ stdout: `Matched 1 main conversation(s):\n  ${id}  1 KB\nDry run only; no changes made.\n` })
      rmSync(join(storeRoot, 'conversations', `${id}.db`), { force: true })
      return okOut({ stdout: 'Skipped 1 active conversation(s) currently open in another process.' })
    }
    let caught: unknown
    try {
      await deleteAgySessionViaClean(agyDef(home), id, mixedRunner)
    } catch (error) { caught = error }
    expect(caught).toMatchObject({ code: 'session_in_use' })
    expect((caught as Error).message).not.toContain('its session database is still on disk')
    expect(existsSync(join(storeRoot, 'conversations', `${id}.db`))).toBe(false)

    // Case 3: `Skipped 0 ...` with the .db gone is NOT a failure.
    const zeroRunner = async (_d: AcpAgentDef, args: readonly string[]) => {
      if (args.includes('--dry-run')) return okOut({ stdout: `Matched 1 main conversation(s):\n  ${id}  1 KB\n` })
      rmSync(join(storeRoot, 'conversations', `${id}.db`), { force: true })
      return okOut({ stdout: 'Deleted 1 conversation(s). Skipped 0 conversation(s).' })
    }
    await expect(deleteAgySessionViaClean(agyDef(home), id, zeroRunner)).resolves.toBeUndefined()
  })

  it('stops before real deletion when dry-run misses, exits non-zero, or prints an unrelated id', async () => {
    const home = tempDir('ntr-agy-dryfail-')
    const storeRoot = join(realpathSync(home), '.gemini', 'antigravity-cli')
    mkdirSync(join(storeRoot, 'conversations'), { recursive: true })
    const id = 'bbbbbbbb-1111-4222-8333-cccccccccccc'

    let realCalls = 0
    const missRunner = async (_d: AcpAgentDef, args: readonly string[]) => {
      if (!args.includes('--dry-run')) realCalls += 1
      return { code: 1, stdout: '', stderr: `Error: conversation "${id}" not found\n`, timedOut: false }
    }
    await expect(deleteAgySessionViaClean(agyDef(home), id, missRunner)).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(realCalls).toBe(0)

    const wrongOutRunner = async (_d: AcpAgentDef) => okOut({ stdout: `Matched 1\n  some-other-id  1 KB\n` })
    await expect(deleteAgySessionViaClean(agyDef(home), id, wrongOutRunner)).rejects.toMatchObject({ code: 'session_delete_failed' })

    // Short id must not confirm itself out of summary prose or size tokens.
    const proseRunner = async (_d: AcpAgentDef, args: readonly string[]) => {
      if (!args.includes('--dry-run')) realCalls += 1
      return okOut({ stdout: 'Dry run only; no changes made. Size 1 KB\n' })
    }
    await expect(deleteAgySessionViaClean(agyDef(home), 'Dry', proseRunner)).rejects.toMatchObject({ code: 'session_delete_failed' })
    await expect(deleteAgySessionViaClean(agyDef(home), '1', proseRunner)).rejects.toMatchObject({ code: 'session_delete_failed' })
    expect(realCalls).toBe(0)

    const oldAgyRunner = async () => ({ code: 1, stdout: '', stderr: 'Error: unknown conversation subcommand "clean"', timedOut: false })
    await expect(deleteAgySessionViaClean(agyDef(home), id, oldAgyRunner)).rejects.toMatchObject({ code: 'session_delete_unsupported' })
  })

  it('refuses non-standard store layouts and flag-like session ids before spawning anything', async () => {
    const home = tempDir('ntr-agy-layout-')
    mkdirSync(join(realpathSync(home), '.gemini', 'custom-app', 'conversations'), { recursive: true })
    let calls = 0
    const runner = async (): Promise<AgyCleanProcessResult> => { calls += 1; return okOut() }
    await expect(deleteAgySessionViaClean(agyDef(home, ['--app-data-dir', 'custom-app']), 'valid-id', runner))
      .rejects.toMatchObject({ code: 'session_delete_unsupported' })
    await expect(deleteAgySessionViaClean(agyDef(home), '--keep-recent=0', runner))
      .rejects.toMatchObject({ code: 'bad_payload' })
    expect(calls).toBe(0)
  })
})
