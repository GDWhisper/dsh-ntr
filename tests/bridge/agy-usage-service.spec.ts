import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AgyUsageService,
  runAgyUsageProcess,
  type AgyUsageProcessResult,
} from '../../src/bridge/agy-usage-service.ts'
import { agyUsageArgs, parseAgyUsageOutput } from '../../src/impl.ts'
import type { AcpAgentDef, AgentUsageResult } from '../../src/protocol.ts'

const agy: AcpAgentDef = { id: 'agy', command: 'agy', args: ['acp', '--dangerously-skip-permissions'], env: {} }
const ok = (): AgyUsageProcessResult => ({
  code: 0,
  timedOut: false,
  stderr: '',
  stdout: JSON.stringify({
    num_turns: 0,
    usage: { total_tokens: 0 },
    command: { data: { groups: [{ name: 'Gemini', buckets: [
      { id: 'gemini-5h', name: 'Five hour', window: '5h', remaining_fraction: 0.5, reset_time: '2026-12-03T15:31:42Z' },
    ] }] } },
  }),
})

const originalStateDir = process.env.DSH_NTR_STATE_DIR
afterEach(() => {
  if (originalStateDir === undefined) delete process.env.DSH_NTR_STATE_DIR
  else process.env.DSH_NTR_STATE_DIR = originalStateDir
})

describe('AgyUsageService', () => {
  it('rejects non-agy and unknown agents without spawning', async () => {
    let calls = 0
    const service = new AgyUsageService({ defOf: id => id === 'agy' ? agy : id === 'pi' ? { id: 'pi', command: 'pi' } : undefined }, async () => {
      calls += 1
      return ok()
    })
    expect((await service.get('pi')).status).toBe('unsupported')
    expect((await service.get('missing')).status).toBe('error')
    expect(calls).toBe(0)
  })

  it('caches per agent and dedupes concurrent reads', async () => {
    let calls = 0
    let release: (() => void) | undefined
    const service = new AgyUsageService({ defOf: () => agy }, async () => {
      calls += 1
      if (calls === 1) await new Promise<void>(resolve => { release = resolve })
      return ok()
    })
    const first = service.get('agy')
    const second = service.get('agy')
    release?.()
    const [a, b] = await Promise.all([first, second])
    expect(calls).toBe(1)
    expect(a.status).toBe('ok')
    expect(b).toBe(a)
    await service.get('agy')
    expect(calls).toBe(1)
    await service.get('agy', true)
    expect(calls).toBe(2)
  })

  it('maps old agy builds to unsupported and keeps the last good snapshot on refresh failure', async () => {
    let mode: 'ok' | 'old' | 'error' = 'ok'
    const service = new AgyUsageService({ defOf: () => agy }, async (): Promise<AgyUsageProcessResult> => {
      if (mode === 'old') return { code: 2, timedOut: false, stderr: 'unknown command "usage"', stdout: '' }
      if (mode === 'error') return { code: 1, timedOut: false, stderr: 'network unavailable', stdout: '' }
      return ok()
    })
    const good = await service.get('agy')
    mode = 'old'
    expect((await service.get('agy', true)).status).toBe('unsupported')
    mode = 'error'
    const failed = await service.get('agy', true)
    expect(failed.status).toBe('error')
    expect(failed.groups).toEqual(good.groups)
    expect(failed.fetchedAt).toBe(good.fetchedAt)
  })

  it('pulls ACP v2 quota, avoids caching transient not-ready, and broadcasts notePush snapshots', async () => {
    const qoderDef: AcpAgentDef = { id: 'qoder-cn-acp', command: 'qoder-agent-acp', args: [], env: { QODERCLI_PATH: 'qoderclicn' } }
    let state: 'not-ready' | 'ok' | 'unsupported' = 'not-ready'
    const pushed: unknown[] = []
    let calls = 0
    const service = new AgyUsageService({
      defOf: id => (id === 'qoder-cn-acp' ? qoderDef : undefined),
      acpV2Quota: async () => {
        calls += 1
        if (state === 'not-ready') return { status: 'not-ready' }
        if (state === 'unsupported') return { status: 'unsupported' }
        return {
          status: 'ok',
          raw: {
            pools: [{ poolId: 'plan', label: 'Plan quota', state: 'available', meters: [{ meterId: 'usage', used: 10, limit: 100, remaining: 90, unit: 'credits' }] }],
          },
        }
      },
      onUsageUpdate: result => { pushed.push(result) },
    })

    const notReady = await service.get('qoder-cn-acp')
    expect(notReady.status).toBe('error')
    expect(notReady.notReady).toBe(true)
    state = 'ok'
    // Transient not-ready must not be pinned in the 60s cache.
    const live = await service.get('qoder-cn-acp')
    expect(calls).toBe(2)
    expect(live.status).toBe('ok')
    expect(live.groups[0]?.buckets[0]).toMatchObject({ remainingFraction: 0.9 })

    // A pushed update refreshes cache immediately and notifies subscribers.
    service.notePush('qoder-cn-acp', {
      pools: [{ poolId: 'plan', label: 'Plan quota', state: 'available', meters: [{ meterId: 'usage', used: 25, limit: 100, remaining: 75, unit: 'credits' }] }],
    })
    expect(pushed).toHaveLength(1)
    expect((await service.get('qoder-cn-acp')).groups[0]?.buckets[0]).toMatchObject({ remainingFraction: 0.75 })
    expect(calls).toBe(2)

    state = 'unsupported'
    const unsupported = await service.get('qoder-cn-acp', true)
    expect(unsupported.status).toBe('unsupported')
    expect(unsupported.groups[0]?.buckets[0]).toMatchObject({ remainingFraction: 0.75 })
  })

  it('does not let an in-flight pull overwrite a newer pushed quota snapshot', async () => {
    const qoderDef: AcpAgentDef = { id: 'qoder-cn-acp', command: 'qoder-agent-acp', args: [] }
    let releasePull!: (value: { status: 'ok'; raw: unknown }) => void
    const service = new AgyUsageService({
      defOf: id => (id === 'qoder-cn-acp' ? qoderDef : undefined),
      acpV2Quota: () => new Promise(resolve => { releasePull = resolve }),
    })
    const pending = service.get('qoder-cn-acp')
    service.notePush('qoder-cn-acp', {
      pools: [{ poolId: 'plan', label: 'Plan quota', state: 'available', meters: [{ meterId: 'usage', used: 50, limit: 100, remaining: 50 }] }],
    })
    releasePull({
      status: 'ok',
      raw: { pools: [{ poolId: 'plan', label: 'Plan quota', state: 'available', meters: [{ meterId: 'usage', used: 10, limit: 100, remaining: 90 }] }] },
    })
    expect((await pending).groups[0]?.buckets[0]).toMatchObject({ remainingFraction: 0.5 })
    expect((await service.get('qoder-cn-acp')).groups[0]?.buckets[0]).toMatchObject({ remainingFraction: 0.5 })
  })
})

describe('runAgyUsageProcess', () => {
  it('runs the official argv with the agent env and rejects oversized output', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ntr-agy-usage-'))
    process.env.DSH_NTR_STATE_DIR = join(root, 'state')
    try {
      const script = join(root, 'fake-agy.mjs')
      writeFileSync(script, `
const args = process.argv.slice(2)
if (!args.includes('usage') || !args.includes('--json') || args.includes('acp')) process.exit(3)
process.stdout.on('error', () => process.exit(0))
if (process.env.USAGE_FIXTURE_MODE === 'huge') {
  process.stdout.end('x'.repeat(1024 * 1024 + 1))
} else if (process.env.USAGE_FIXTURE_MODE === 'old') {
  process.stderr.end('unknown command "usage"', () => process.exit(2))
} else {
  const name = process.env.USAGE_FIXTURE_NAME || 'Default'
  process.stdout.end(JSON.stringify({ num_turns: 0, usage: { total_tokens: 0 }, command: { data: { groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', name, window: '5h', remaining_fraction: 0.25, reset_time: '2026-12-03T15:31:42Z' }] }] } } }))
}
`)
      const command = process.platform === 'win32' ? join(root, 'agy.cmd') : join(root, 'agy')
      if (process.platform === 'win32') {
        writeFileSync(command, `@echo off\r\nnode "%~dp0fake-agy.mjs" %*\r\n`)
      } else {
        writeFileSync(command, `#!/bin/sh\nexec node "$(dirname "$0")/fake-agy.mjs" "$@"\n`)
        chmodSync(command, 0o755)
      }
      const def: AcpAgentDef = { id: 'agy', command, args: ['acp', '--login'], env: { USAGE_FIXTURE_NAME: 'From agent env' } }
      expect(agyUsageArgs(def)).toEqual(['usage', '--json'])
      const result = await runAgyUsageProcess(def)
      expect(result.code).toBe(0)
      expect(parseAgyUsageOutput(result.stdout)?.[0]?.buckets[0]?.name).toBe('From agent env')
      const huge = await runAgyUsageProcess({ ...def, env: { USAGE_FIXTURE_MODE: 'huge' } })
      expect(huge.error).toBe('output-limit')
      const oldDef: AcpAgentDef = { ...def, env: { USAGE_FIXTURE_MODE: 'old' } }
      const service = new AgyUsageService({ defOf: () => oldDef }, runAgyUsageProcess)
      expect((await service.get('agy')).status).toBe('unsupported')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
