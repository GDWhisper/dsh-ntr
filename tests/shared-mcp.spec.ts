import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BridgeManager,
  mergeHostMcpSnapshots,
  readHostMcpSnapshot,
  readHostMcpSources,
  readLoaderMcpSnapshot,
  type HostMcpLoaderEntryLike,
  type HostMcpLoaderLike,
  type HostMcpManagedEntryLike,
  type HostMcpManagerLike,
} from '../src/bridge.ts'
import { DSH_SKILLS_MCP_NAME, resolveSessionMcp, sessionMcpServers } from '../src/bridge/mcp.ts'
import { EventHub, dispatchRpc } from '../src/impl.ts'
import { buildPayload, initialForm, mcpTextValid, parseMcpServers, payloadEquals } from '../src/client/panel/form.ts'
import { MCP_SERVERS_MAX, type AcpAgentDef, type AcpEvent, type AcpMcpServerDef } from '../src/protocol.ts'

const tempDirs: string[] = []
function makeTempConfigPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ntr-shared-mcp-'))
  tempDirs.push(dir)
  return join(dir, 'agents.json')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

const SAMPLE_AGENT: AcpAgentDef = {
  id: 'agent-a',
  title: 'Agent A',
  command: 'echo',
  args: ['--acp'],
  cwd: tmpdir(),
  allowedCwdRoots: [tmpdir()],
}

const STDIO_A: AcpMcpServerDef = { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha', args: ['--mcp'] }
const HTTP_B: AcpMcpServerDef = { name: 'beta', transport: 'http', url: 'https://mcp.example.com/beta' }

describe('readHostMcpSnapshot', () => {
  it('degrades cleanly when host mcpManager is absent or throws', () => {
    expect(readHostMcpSnapshot(undefined)).toEqual({ available: false, summaries: [], servers: [] })
    const broken: HostMcpManagerLike = { config: { servers: { get: () => { throw new Error('boom') } } } }
    expect(readHostMcpSnapshot(broken)).toEqual({ available: false, summaries: [], servers: [] })
    // Even the property chain up to the getter may throw on a foreign service object.
    const throwing: HostMcpManagerLike = {}
    Object.defineProperty(throwing, 'config', { get(): never { throw new Error('boom') } })
    expect(readHostMcpSnapshot(throwing)).toEqual({ available: false, summaries: [], servers: [] })
  })

  it('maps stdio, http, streamable-http, and sse, flags cwd, skips disabled/${credential:...}/malformed entries strictly', () => {
    const oversizedName = 'n'.repeat(65)
    const host: HostMcpManagerLike = {
      config: {
        servers: {
          get: () => ({
            mem: { transport: 'stdio', command: 'memorix', args: ['--stdio'], env: { FOO: 'bar' }, cwd: '/tmp/work', enabled: true },
            remoteHttp: { transport: 'http', url: 'https://mcp.example.com/http', headers: { 'X-Http': '1' }, enabled: true },
            remoteStreamable: { transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: { 'X-Test': '1' }, enabled: true },
            remoteSse: { transport: 'sse', url: 'https://mcp.example.com/sse', headers: { 'X-Sse': '1' }, enabled: true },
            secretStdio: { transport: 'stdio', command: 'npx', args: ['-y', 'gh'], env: { GITHUB_TOKEN: '${credential:GITHUB_TOKEN}' }, enabled: true },
            secretHttp: { transport: 'streamable-http', url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer ${credential:TOKEN}' }, enabled: true },
            oauthHttp: { transport: 'streamable-http', url: 'https://oauth.example.com/mcp', oauth: { credentialKey: 'mcp-client/oauth' }, enabled: true },
            oauthFalse: { transport: 'streamable-http', url: 'https://oauth-false.example.com/mcp', oauth: false, enabled: true },
            oauthNull: { transport: 'streamable-http', url: 'https://oauth-null.example.com/mcp', oauth: null, enabled: true },
            oauthEmpty: { transport: 'streamable-http', url: 'https://oauth-empty.example.com/mcp', oauth: {}, enabled: true },
            oauthAndSecret: { transport: 'streamable-http', url: 'https://both.example.com/mcp', headers: { Authorization: 'Bearer ${credential:TOKEN}' }, oauth: { credentialKey: 'mcp-client/both' }, enabled: true },
            oauthStdio: { transport: 'stdio', command: 'oauth-tool', oauth: { credentialKey: 'mcp-client/stdio' }, enabled: true },
            badArgs: { transport: 'stdio', command: 'npx', args: ['-y', 123], enabled: true },
            badEnv: { transport: 'stdio', command: 'npx', env: { KEY: 42 }, enabled: true },
            badHeaders: { transport: 'sse', url: 'https://bad.example/sse', headers: { Auth: null }, enabled: true },
            [oversizedName]: { transport: 'stdio', command: 'tool', enabled: true },
            paused: { transport: 'stdio', command: 'engram', enabled: false },
          }),
        },
      },
    }
    const snap = readHostMcpSnapshot(host)
    expect(snap.available).toBe(true)
    expect(snap.servers).toEqual([
      { name: 'mem', transport: 'stdio', command: 'memorix', args: ['--stdio'], env: { FOO: 'bar' } },
      { name: 'remoteHttp', transport: 'http', url: 'https://mcp.example.com/http', headers: { 'X-Http': '1' } },
      { name: 'remoteStreamable', transport: 'http', url: 'https://mcp.example.com/mcp', headers: { 'X-Test': '1' } },
      { name: 'remoteSse', transport: 'sse', url: 'https://mcp.example.com/sse', headers: { 'X-Sse': '1' } },
      { name: 'oauthFalse', transport: 'http', url: 'https://oauth-false.example.com/mcp' },
      { name: 'oauthNull', transport: 'http', url: 'https://oauth-null.example.com/mcp' },
    ])
    expect(snap.summaries).toEqual([
      { name: 'mem', transport: 'stdio', enabled: true, hasCwd: true, syncable: true },
      { name: 'remoteHttp', transport: 'http', enabled: true, syncable: true },
      { name: 'remoteStreamable', transport: 'http', enabled: true, syncable: true },
      { name: 'remoteSse', transport: 'sse', enabled: true, syncable: true },
      { name: 'secretStdio', transport: 'stdio', enabled: true, hasCredentialTemplate: true, syncable: false },
      { name: 'secretHttp', transport: 'http', enabled: true, hasCredentialTemplate: true, syncable: false },
      { name: 'oauthHttp', transport: 'http', enabled: true, hasOAuth: true, syncable: false },
      { name: 'oauthFalse', transport: 'http', enabled: true, syncable: true },
      { name: 'oauthNull', transport: 'http', enabled: true, syncable: true },
      { name: 'oauthEmpty', transport: 'http', enabled: true, hasOAuth: true, syncable: false },
      { name: 'oauthAndSecret', transport: 'http', enabled: true, hasCredentialTemplate: true, hasOAuth: true, syncable: false },
      { name: 'oauthStdio', transport: 'stdio', enabled: true, hasOAuth: true, syncable: false },
      { name: 'paused', transport: 'stdio', enabled: false, syncable: false },
    ])
  })
})

/** One loader row as `ctx.loader.entries()` yields it; the plugin name is pinned on purpose. */
function clientRow(config: unknown, extra: { disabled?: boolean; name?: string } = {}): HostMcpLoaderEntryLike {
  return { options: { name: extra.name ?? '@deepseek-ai/dsh-mcp-client', config }, disabled: extra.disabled ?? false }
}

describe('readLoaderMcpSnapshot', () => {
  it('degrades cleanly when the host loader is absent or throws', () => {
    expect(readLoaderMcpSnapshot(undefined)).toEqual({ available: false, summaries: [], servers: [] })
    expect(readLoaderMcpSnapshot({})).toEqual({ available: false, summaries: [], servers: [] })
    expect(readLoaderMcpSnapshot({ entries: () => { throw new Error('boom') } })).toEqual({ available: false, summaries: [], servers: [] })
    const throwing: HostMcpLoaderLike = {}
    Object.defineProperty(throwing, 'entries', { get(): never { throw new Error('boom') } })
    expect(readLoaderMcpSnapshot(throwing)).toEqual({ available: false, summaries: [], servers: [] })
  })

  it('reads client rows by serverName: stdio and streamable-http, disabled through the entry, templates skipped', () => {
    const loader: HostMcpLoaderLike = {
      entries: () => [
        { options: { id: 'mcp-manager', name: '@deepseek-ai/dsh-mcp-manager', config: { servers: {} } } },
        clientRow({ serverName: 'rea', transport: 'stdio', command: ' C:\\develop\\nodejs\\node.exe ', args: ['rea.mjs', 'mcp'], env: { REA_HOME: 'D:\\rea' }, cwd: 'D:\\rea' }),
        clientRow({ serverName: 'seep', transport: 'stdio', command: 'python', args: ['seep_mcp_server.py'] }, { disabled: true }),
        // A mounted row needs no disabled state of its own: absent means enabled.
        { options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'web', transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: { 'X-Test': '1' } } } },
        // Templated rows are listed but never synced, whether or not the host expands them.
        clientRow({ serverName: 'expanded', transport: 'stdio', command: 'npx', args: ['-y', 'gh'], env: { GITHUB_TOKEN: '${credential:GITHUB_TOKEN}' }, expandTemplates: true }),
        clientRow({ serverName: 'literal', transport: 'stdio', command: 'npx', env: { KEY: '${credential:KEY}' } }),
        // Not mountable client rows, or not client rows at all.
        clientRow({ serverName: 'legacySse', transport: 'sse', url: 'https://mcp.example.com/sse' }),
        clientRow({ serverName: 'badArgs', transport: 'stdio', command: 'npx', args: ['-y', 123] }),
        clientRow({ serverName: '', transport: 'stdio', command: 'npx' }),
        clientRow({ serverName: 'n'.repeat(65), transport: 'stdio', command: 'npx' }),
        clientRow({ transport: 'stdio', command: 'npx' }),
        clientRow(null),
        { options: { id: 'no-config', name: '@deepseek-ai/dsh-mcp-client' }, disabled: false },
        // A serverName seen twice (isolated scopes may reuse one) keeps its first row.
        clientRow({ serverName: 'rea', transport: 'stdio', command: 'another' }),
        // DSH 0.3.0+ per-server managed registration rows (ctx.mcpManager.register()).
        clientRow({ serverName: 'managed', transport: 'streamable-http', url: 'https://managed.example.com/mcp' }, { name: '@deepseek-ai/dsh-mcp-manager/server' }),
        clientRow({ serverName: 'managedPaused', transport: 'stdio', command: 'tool' }, { name: '@deepseek-ai/dsh-mcp-manager/server', disabled: true }),
        clientRow({ serverName: 'managedOAuth', transport: 'streamable-http', url: 'https://oauth.example.com/mcp', oauth: { credentialKey: 'mcp-client/managed' } }, { name: '@deepseek-ai/dsh-mcp-manager/server' }),
        clientRow({ serverName: 'managedWithEnabled', transport: 'stdio', command: 'tool', enabled: false }, { name: '@deepseek-ai/dsh-mcp-manager/server' }),
        clientRow({ serverName: 'managedSse', transport: 'sse', url: 'https://managed.example.com/sse' }, { name: '@deepseek-ai/dsh-mcp-manager/server' }),
        clientRow({ serverName: 'rea', transport: 'stdio', command: 'managed-dup' }, { name: '@deepseek-ai/dsh-mcp-manager/server' }),
        clientRow({ serverName: 'foreign', transport: 'stdio', command: 'tool' }, { name: 'some-other-plugin' }),
      ],
    }
    expect(readLoaderMcpSnapshot(loader)).toEqual({
      available: true,
      servers: [
        { name: 'rea', transport: 'stdio', command: 'C:\\develop\\nodejs\\node.exe', args: ['rea.mjs', 'mcp'], env: { REA_HOME: 'D:\\rea' } },
        { name: 'web', transport: 'http', url: 'https://mcp.example.com/mcp', headers: { 'X-Test': '1' } },
        { name: 'managed', transport: 'http', url: 'https://managed.example.com/mcp' },
      ],
      summaries: [
        { name: 'rea', transport: 'stdio', enabled: true, hasCwd: true, syncable: true },
        { name: 'seep', transport: 'stdio', enabled: false, syncable: false },
        { name: 'web', transport: 'http', enabled: true, syncable: true },
        { name: 'expanded', transport: 'stdio', enabled: true, hasCredentialTemplate: true, syncable: false },
        { name: 'literal', transport: 'stdio', enabled: true, hasCredentialTemplate: true, syncable: false },
        { name: 'managed', transport: 'http', enabled: true, syncable: true },
        { name: 'managedPaused', transport: 'stdio', enabled: false, syncable: false },
        { name: 'managedOAuth', transport: 'http', enabled: true, hasOAuth: true, syncable: false },
      ],
    })
  })

  it('keeps the rows collected before the iterator or a disabled getter throws', () => {
    function* rows(): Generator<HostMcpLoaderEntryLike> {
      yield clientRow({ serverName: 'ok', transport: 'stdio', command: 'tool' })
      yield {
        options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'broken', transport: 'stdio', command: 'tool' } },
        // A `!!js` expression the host cannot evaluate.
        get disabled(): boolean { throw new Error('evaluation failed') },
      }
      yield clientRow({ serverName: 'last', transport: 'stdio', command: 'tool' })
      throw new Error('boom')
    }
    expect(readLoaderMcpSnapshot({ entries: rows })).toEqual({
      available: true,
      summaries: [
        { name: 'ok', transport: 'stdio', enabled: true, syncable: true },
        { name: 'last', transport: 'stdio', enabled: true, syncable: true },
      ],
      servers: [
        { name: 'ok', transport: 'stdio', command: 'tool' },
        { name: 'last', transport: 'stdio', command: 'tool' },
      ],
    })
  })
})

describe('readHostMcpSources', () => {
  const managerWith = (servers: Record<string, HostMcpManagedEntryLike>): HostMcpManagerLike => ({ config: { servers: { get: () => servers } } })
  const loaderWith = (...rows: HostMcpLoaderEntryLike[]): HostMcpLoaderLike => ({ entries: () => rows })
  const fill = (count: number, prefix: string): Record<string, HostMcpManagedEntryLike> =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i}`, { transport: 'stdio', command: `${prefix}${i}`, enabled: true }]))

  it('is unavailable when neither source is readable', () => {
    expect(readHostMcpSources({})).toEqual({ available: false, summaries: [], servers: [] })
    expect(readHostMcpSources({ mcpManager: {}, loader: {} })).toEqual({ available: false, summaries: [], servers: [] })
  })

  it('reads either source alone — an empty but readable loader still counts as available', () => {
    expect(readHostMcpSources({ loader: loaderWith(clientRow({ serverName: 'rea', transport: 'stdio', command: 'node' })) })).toEqual({
      available: true,
      summaries: [{ name: 'rea', transport: 'stdio', enabled: true, syncable: true }],
      servers: [{ name: 'rea', transport: 'stdio', command: 'node' }],
    })
    expect(readHostMcpSources({ loader: loaderWith() })).toEqual({ available: true, summaries: [], servers: [] })
    expect(readHostMcpSources({ mcpManager: managerWith({ mem: { transport: 'stdio', command: 'mem', enabled: true } }) })).toEqual({
      available: true,
      summaries: [{ name: 'mem', transport: 'stdio', enabled: true, syncable: true }],
      servers: [{ name: 'mem', transport: 'stdio', command: 'mem' }],
    })
  })

  it('unions both sources — manager entries first, then loader rows — without sharing arrays with either', () => {
    const manager = readHostMcpSnapshot(managerWith(fill(2, 'm')))
    const loader = readLoaderMcpSnapshot(loaderWith(...Array.from({ length: 2 }, (_, i) => clientRow({ serverName: `l${i}`, transport: 'stdio', command: `l${i}` }))))
    const managerBefore = structuredClone(manager)
    const loaderBefore = structuredClone(loader)

    const merged = mergeHostMcpSnapshots(manager, loader)
    expect(merged.available).toBe(true)
    expect(merged.summaries.map(summary => summary.name)).toEqual(['m0', 'm1', 'l0', 'l1'])
    expect(merged.servers.map(server => server.name)).toEqual(['m0', 'm1', 'l0', 'l1'])

    merged.summaries.length = 0
    merged.servers.length = 0
    expect(manager).toEqual(managerBefore)
    expect(loader).toEqual(loaderBefore)
  })

  it('lets the manager entry win a name clash with a loader row', () => {
    const merged = readHostMcpSources({
      mcpManager: managerWith({ rea: { transport: 'stdio', command: 'manager-rea', enabled: false } }),
      loader: loaderWith(clientRow({ serverName: 'rea', transport: 'stdio', command: 'row-rea' })),
    })
    expect(merged.summaries).toEqual([{ name: 'rea', transport: 'stdio', enabled: false, syncable: false }])
    expect(merged.servers).toEqual([])
  })

  it('keeps the merged syncable list within MCP_SERVERS_MAX and marks the overflow not syncable', () => {
    const merged = readHostMcpSources({
      mcpManager: managerWith(fill(MCP_SERVERS_MAX - 2, 'm')),
      loader: loaderWith(...Array.from({ length: 5 }, (_, i) => clientRow({ serverName: `l${i}`, transport: 'stdio', command: `l${i}` }))),
    })
    expect(merged.servers).toHaveLength(MCP_SERVERS_MAX)
    expect(merged.servers.slice(-2).map(server => server.name)).toEqual(['l0', 'l1'])
    // Every row stays listed; a summary says syncable exactly when its definition was kept.
    expect(merged.summaries).toHaveLength(MCP_SERVERS_MAX + 3)
    expect(merged.summaries.filter(summary => summary.syncable)).toHaveLength(MCP_SERVERS_MAX)
    expect(merged.summaries.slice(-3).map(summary => summary.syncable)).toEqual([false, false, false])
  })

  it('excludes user-disabled host servers before applying MCP_SERVERS_MAX so slots are freed', () => {
    const excluded = new Set(['m0', 'm1', 'l0'])
    const merged = readHostMcpSources({
      mcpManager: managerWith(fill(MCP_SERVERS_MAX - 2, 'm')),
      loader: loaderWith(...Array.from({ length: 5 }, (_, i) => clientRow({ serverName: `l${i}`, transport: 'stdio', command: `l${i}` }))),
    }, excluded)
    expect(merged.servers).toHaveLength(MCP_SERVERS_MAX)
    expect(merged.servers.some(server => excluded.has(server.name))).toBe(false)
    expect(merged.servers.slice(-4).map(server => server.name)).toEqual(['l1', 'l2', 'l3', 'l4'])
    expect(merged.summaries.filter(summary => summary.syncable)).toHaveLength(MCP_SERVERS_MAX)
    for (const name of excluded) {
      expect(merged.summaries.find(summary => summary.name === name)?.syncable).toBe(false)
    }
  })

  it('prevents a loader row from bypassing a manager exclusion of the same name and frees slots per single source', () => {
    const excluded = new Set(['dup'])
    const merged = readHostMcpSources({
      mcpManager: managerWith({ dup: { transport: 'stdio', command: 'manager-dup', enabled: true } }),
      loader: loaderWith(clientRow({ serverName: 'dup', transport: 'stdio', command: 'loader-dup' })),
    }, excluded)
    expect(merged.summaries).toEqual([{ name: 'dup', transport: 'stdio', enabled: true, syncable: false }])
    expect(merged.servers).toEqual([])

    const singleManager = readHostMcpSnapshot(managerWith(fill(MCP_SERVERS_MAX + 2, 'm')), new Set(['m0', 'm1']))
    expect(singleManager.servers).toHaveLength(MCP_SERVERS_MAX)
    expect(singleManager.servers.some(server => server.name === 'm0' || server.name === 'm1')).toBe(false)

    const singleLoader = readLoaderMcpSnapshot(
      loaderWith(...Array.from({ length: MCP_SERVERS_MAX + 2 }, (_, i) => clientRow({ serverName: `l${i}`, transport: 'stdio', command: `l${i}` }))),
      new Set(['l0', 'l1']),
    )
    expect(singleLoader.servers).toHaveLength(MCP_SERVERS_MAX)
    expect(singleLoader.servers.some(server => server.name === 'l0' || server.name === 'l1')).toBe(false)
  })
})

describe('sessionMcpServers and resolveSessionMcp precedence', () => {
  it('merges in strict order: agent-private > plugin-shared > host-synced > built-in dsh-skills', () => {
    const agentPrivate: AcpMcpServerDef[] = [
      { name: 'dup', transport: 'stdio', command: '/private/dup' },
    ]
    const shared: AcpMcpServerDef[] = [
      { name: 'dup', transport: 'stdio', command: '/shared/dup' },
      { name: 'shared-only', transport: 'http', url: 'https://shared.example.com' },
      { name: 'shared-vs-host', transport: 'stdio', command: '/shared/win' },
    ]
    const host: AcpMcpServerDef[] = [
      { name: 'shared-vs-host', transport: 'stdio', command: '/host/lose' },
      { name: 'host-only', transport: 'http', url: 'https://host.example.com' },
      { name: DSH_SKILLS_MCP_NAME, transport: 'stdio', command: '/host/skills' },
    ]
    const merged = sessionMcpServers(agentPrivate, true, undefined, shared, host)
    expect(merged.map(s => [s.name, s.transport === 'stdio' ? s.command : s.url])).toEqual([
      ['dup', '/private/dup'],
      ['shared-only', 'https://shared.example.com'],
      ['shared-vs-host', '/shared/win'],
      ['host-only', 'https://host.example.com'],
      [DSH_SKILLS_MCP_NAME, '/host/skills'],
    ])
    // Input arrays remain untouched.
    expect(agentPrivate).toHaveLength(1)
  })

  it('honors per-agent sharedMcpEnabled=false while keeping agent-private and dsh-skills', () => {
    const list = resolveSessionMcp(
      { mcpServers: [STDIO_A], skillsMcpEnabled: true, sharedMcpEnabled: false },
      { skills: true, shared: [HTTP_B], host: [{ name: 'host-one', transport: 'stdio', command: '/bin/h' }] },
    )
    expect(list.map(s => s.name)).toEqual(['alpha', DSH_SKILLS_MCP_NAME])
  })
})

describe('shared MCP persistence, RPC validation, and per-agent opt-out', () => {
  it('persists sharedMcpServers, hostMcpSyncEnabled, and per-agent opt-out across restarts', async () => {
    const storagePath = makeTempConfigPath()
    const host: HostMcpManagerLike = {
      config: {
        servers: {
          get: () => ({
            hostMem: { transport: 'stdio', command: '/usr/bin/mem', enabled: true },
          }),
        },
      },
    }
    const events: AcpEvent[] = []
    const hub = new EventHub()
    hub.subscribe(event => events.push(event))
    const mgr1 = new BridgeManager([SAMPLE_AGENT], hub, 200, storagePath, undefined, false)
    mgr1.setHostMcpReader(() => readHostMcpSnapshot(host))

    const initial = await dispatchRpc(mgr1, 'ui/shared-mcp', {})
    expect(initial.ok).toBe(true)
    if (initial.ok) {
      expect(initial.value).toEqual({
        sharedMcp: {
          servers: [],
          hostSyncEnabled: false,
          hostAvailable: true,
          hostServers: [{ name: 'hostMem', transport: 'stdio', enabled: true, syncable: true }],
        },
      })
    }

    const updated = await dispatchRpc(mgr1, 'ui/shared-mcp-set', {
      servers: [STDIO_A, HTTP_B],
      hostSyncEnabled: true,
    })
    expect(updated.ok).toBe(true)

    const optOut = await dispatchRpc(mgr1, 'agent/set-shared-mcp', {
      agentId: 'agent-a',
      sharedMcpEnabled: false,
    })
    expect(optOut.ok).toBe(true)
    expect(events.find(e => e.type === 'agent/exposure')).toMatchObject({
      type: 'agent/exposure',
      agentId: 'agent-a',
      sharedMcpEnabled: false,
    })

    // Omitting sharedMcpEnabled in agent/save preserves the live opt-out.
    const saved = await dispatchRpc(mgr1, 'agent/save', {
      id: 'agent-a',
      title: 'Agent A Updated',
      command: 'echo',
      args: ['--acp'],
      cwd: tmpdir(),
      allowedCwdRoots: [tmpdir()],
    })
    expect(saved.ok).toBe(true)
    const detectedAfterSave = await mgr1.detectAgents()
    expect(detectedAfterSave.find(d => d.id === 'agent-a')?.currentConfig?.sharedMcpEnabled).toBe(false)

    // Reload from disk into a fresh manager.
    const mgr2 = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, storagePath, undefined, false)
    mgr2.setHostMcpReader(() => readHostMcpSnapshot(host))
    const reloaded = mgr2.sharedMcp()
    expect(reloaded.servers).toEqual([STDIO_A, HTTP_B])
    expect(reloaded.hostSyncEnabled).toBe(true)
    expect(mgr2.agentViews().find(a => a.id === 'agent-a')).toBeTruthy()
    const detected = await mgr2.detectAgents()
    expect(detected.find(d => d.id === 'agent-a')?.currentConfig?.sharedMcpEnabled).toBe(false)

    // Reloading persisted settings without sharedMcpServers clears stale in-memory shared servers.
    ;(mgr2 as unknown as { settings: { loadPersistedSettings(parsed: Record<string, unknown>): void } }).settings.loadPersistedSettings({})
    expect(mgr2.sharedMcp().servers).toEqual([])
    expect(mgr2.sharedMcp().hostSyncEnabled).toBe(false)
  })

  it('serves loader-mounted client rows on a host without mcpManager, syncing them only once the switch is on', async () => {
    const storagePath = makeTempConfigPath()
    const mgr = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, storagePath, undefined, false)
    const rea: HostMcpLoaderEntryLike = {
      options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'rea', transport: 'stdio', command: 'node', args: ['rea.mjs', 'mcp'] } },
      disabled: false,
    }
    mgr.setHostMcpReader(() => readHostMcpSources({ loader: { entries: () => [rea] } }))
    const sessionHost = () => (mgr as unknown as { settings: { sessionMcpContext(): { host?: AcpMcpServerDef[] } } }).settings.sessionMcpContext().host

    const listed = await dispatchRpc(mgr, 'ui/shared-mcp', {})
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      expect(listed.value.sharedMcp).toEqual({
        servers: [],
        hostSyncEnabled: false,
        hostAvailable: true,
        hostServers: [{ name: 'rea', transport: 'stdio', enabled: true, syncable: true }],
      })
    }
    // Opt-in: listed, but nothing reaches a session until the switch is on.
    expect(sessionHost()).toBeUndefined()

    const enabled = await dispatchRpc(mgr, 'ui/shared-mcp-set', { hostSyncEnabled: true })
    expect(enabled.ok).toBe(true)
    expect(sessionHost()).toEqual([{ name: 'rea', transport: 'stdio', command: 'node', args: ['rea.mjs', 'mcp'] }])
  })

  it('persists disabledSharedServers and disabledHostServers, filters legacy 0-arg readers, and prunes only removed shared servers', async () => {
    const storagePath = makeTempConfigPath()
    const host: HostMcpManagerLike = {
      config: {
        servers: {
          get: () => ({
            hostA: { transport: 'stdio', command: '/usr/bin/a', enabled: true },
            hostB: { transport: 'http', url: 'https://b.example/mcp', enabled: true },
          }),
        },
      },
    }
    const mgr1 = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, storagePath, undefined, false)
    // Intentionally wire a 0-arg reader that ignores `excluded` to verify fallback filtering.
    mgr1.setHostMcpReader(() => readHostMcpSnapshot(host))
    const sessionCtx = (mgr: BridgeManager) =>
      (mgr as unknown as { settings: { sessionMcpContext(): { shared?: AcpMcpServerDef[]; host?: AcpMcpServerDef[] } } }).settings.sessionMcpContext()

    expect((await dispatchRpc(mgr1, 'ui/shared-mcp-set', {
      servers: [STDIO_A, HTTP_B],
      hostSyncEnabled: true,
      disabledSharedServers: ['alpha'],
      disabledHostServers: ['hostA', 'absent-host'],
    })).ok).toBe(true)

    expect(mgr1.sharedMcp()).toMatchObject({
      disabledSharedServers: ['alpha'],
      disabledHostServers: ['hostA', 'absent-host'],
      hostServers: [
        { name: 'hostA', transport: 'stdio', enabled: true, syncable: false },
        { name: 'hostB', transport: 'http', enabled: true, syncable: true },
      ],
    })
    expect(sessionCtx(mgr1).shared?.map(s => s.name)).toEqual(['beta'])
    expect(sessionCtx(mgr1).host?.map(s => s.name)).toEqual(['hostB'])

    // Saving a new shared list prunes removed shared names, while host opt-outs stay intact.
    expect((await dispatchRpc(mgr1, 'ui/shared-mcp-set', { servers: [HTTP_B] })).ok).toBe(true)
    expect(mgr1.sharedMcp().disabledSharedServers).toBeUndefined()
    expect(mgr1.sharedMcp().disabledHostServers).toEqual(['hostA', 'absent-host'])

    // Re-add alpha and disable beta, then verify reload across restart.
    expect((await dispatchRpc(mgr1, 'ui/shared-mcp-set', {
      servers: [STDIO_A, HTTP_B],
      disabledSharedServers: ['beta', 'beta'],
    })).ok).toBe(true)
    expect(mgr1.sharedMcp().disabledSharedServers).toEqual(['beta'])

    const mgr2 = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, storagePath, undefined, false)
    mgr2.setHostMcpReader(excluded => readHostMcpSnapshot(host, excluded))
    expect(mgr2.sharedMcp().disabledSharedServers).toEqual(['beta'])
    expect(mgr2.sharedMcp().disabledHostServers).toEqual(['hostA', 'absent-host'])
    expect(sessionCtx(mgr2).shared?.map(s => s.name)).toEqual(['alpha'])
    expect(sessionCtx(mgr2).host?.map(s => s.name)).toEqual(['hostB'])

    // Boot loader tolerantly drops bad/duplicate entries and prunes orphan shared names only.
    ;(mgr2 as unknown as { settings: { loadPersistedSettings(parsed: Record<string, unknown>): void } }).settings.loadPersistedSettings({
      sharedMcpServers: [STDIO_A],
      hostMcpSyncEnabled: true,
      disabledSharedMcpServers: ['alpha', 'orphan-shared', '', 123, 'n'.repeat(65), 'alpha'],
      disabledHostMcpServers: ['hostB', 'offline-host', '  ', null, 'hostB'],
    })
    expect(mgr2.sharedMcp().disabledSharedServers).toEqual(['alpha'])
    expect(mgr2.sharedMcp().disabledHostServers).toEqual(['hostB', 'offline-host'])

    // Disabling a shared server falls through to an enabled same-name host server (per-source disable).
    const mgr3 = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, makeTempConfigPath(), undefined, false)
    mgr3.setHostMcpReader(excluded => readHostMcpSnapshot({
      config: { servers: { get: () => ({ alpha: { transport: 'http', url: 'https://host-alpha.example/mcp', enabled: true } }) } },
    }, excluded))
    expect((await dispatchRpc(mgr3, 'ui/shared-mcp-set', {
      servers: [STDIO_A],
      hostSyncEnabled: true,
      disabledSharedServers: ['alpha'],
    })).ok).toBe(true)
    const fallbackCtx = sessionCtx(mgr3)
    expect(fallbackCtx.shared).toBeUndefined()
    expect(fallbackCtx.host).toEqual([{ name: 'alpha', transport: 'http', url: 'https://host-alpha.example/mcp' }])
  })

  it('rolls back earlier mutated fields when a later field in setSharedMcp fails validation', async () => {
    const storagePath = makeTempConfigPath()
    const mgr = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, storagePath, undefined, false)
    expect((await dispatchRpc(mgr, 'ui/shared-mcp-set', {
      servers: [STDIO_A],
      hostSyncEnabled: true,
    })).ok).toBe(true)

    await expect(mgr.setSharedMcp({
      servers: [HTTP_B],
      disabledSharedServers: ['beta'],
      disabledHostServers: ['  '],
    })).rejects.toThrow()
    expect(mgr.sharedMcp().servers).toEqual([STDIO_A])
    expect(mgr.sharedMcp().hostSyncEnabled).toBe(true)
    expect(mgr.sharedMcp().disabledSharedServers).toBeUndefined()
    expect(mgr.sharedMcp().disabledHostServers).toBeUndefined()
  })

  it('rejects malformed payloads and rolls back when strict persistence has no writable path', async () => {
    const mgr = new BridgeManager([SAMPLE_AGENT], new EventHub(), 200, undefined, undefined, false)
    const bad1 = await dispatchRpc(mgr, 'ui/shared-mcp-set', {})
    expect(bad1.ok).toBe(false)
    const bad2 = await dispatchRpc(mgr, 'ui/shared-mcp-set', { hostSyncEnabled: 'yes' })
    expect(bad2.ok).toBe(false)
    const bad3 = await dispatchRpc(mgr, 'agent/set-shared-mcp', { agentId: 'agent-a', sharedMcpEnabled: 'no' })
    expect(bad3.ok).toBe(false)
    const bad4 = await dispatchRpc(mgr, 'ui/shared-mcp-set', { disabledSharedServers: 'alpha' })
    expect(bad4.ok).toBe(false)
    const bad5 = await dispatchRpc(mgr, 'ui/shared-mcp-set', { disabledSharedServers: ['  '] })
    expect(bad5.ok).toBe(false)
    const bad6 = await dispatchRpc(mgr, 'ui/shared-mcp-set', { disabledHostServers: ['n'.repeat(65)] })
    expect(bad6.ok).toBe(false)
    const bad7 = await dispatchRpc(mgr, 'ui/shared-mcp-set', {
      disabledHostServers: Array.from({ length: 257 }, (_, i) => `s${i}`),
    })
    expect(bad7.ok).toBe(false)

    // No writable path under VITEST → strict persist fails and rolls back cleanly.
    const failPersist = await dispatchRpc(mgr, 'ui/shared-mcp-set', {
      servers: [STDIO_A],
      hostSyncEnabled: true,
      disabledSharedServers: ['alpha'],
      disabledHostServers: ['hostA'],
    })
    expect(failPersist.ok).toBe(false)
    expect(mgr.sharedMcp().servers).toEqual([])
    expect(mgr.sharedMcp().hostSyncEnabled).toBe(false)
    expect(mgr.sharedMcp().disabledSharedServers).toBeUndefined()
    expect(mgr.sharedMcp().disabledHostServers).toBeUndefined()
  })

  it('validates client form MCP JSON identically to the host validator', () => {
    expect(mcpTextValid('')).toBe(true)
    expect(parseMcpServers('')).toBeUndefined()
    expect(mcpTextValid('[]')).toBe(true)
    expect(parseMcpServers('[]')).toEqual([])
    expect(mcpTextValid(JSON.stringify([STDIO_A, HTTP_B]))).toBe(true)

    for (const invalid of [
      'not-json',
      '{}',
      '[{}]',
      JSON.stringify([{ name: 'a', transport: 'stdio' }]),
      JSON.stringify([{ name: 'a', transport: 'stdio', command: 'x', args: [1] }]),
      JSON.stringify([{ name: 'a', transport: 'http' }]),
      JSON.stringify([{ name: 'a', transport: 'acp', command: 'x' }]),
      JSON.stringify([{ name: 'dup', transport: 'stdio', command: 'x' }, { name: 'dup', transport: 'sse', url: 'https://x' }]),
    ]) {
      expect(mcpTextValid(invalid)).toBe(false)
      expect(parseMcpServers(invalid)).toBeUndefined()
    }
  })

  it('preserves sharedMcpEnabled=false through agent card form round-trip without false dirtying', () => {
    const def: AcpAgentDef = { ...SAMPLE_AGENT, sharedMcpEnabled: false }
    const detected = {
      id: def.id,
      name: def.title ?? def.id,
      detected: true,
      defaultCommand: def.command,
      defaultArgs: def.args ?? [],
      currentConfig: def,
    }
    const form = initialForm(detected, undefined)
    const payload = buildPayload(form, detected, false)
    expect(payload.sharedMcpEnabled).toBe(false)
    expect(payloadEquals(payload, def)).toBe(true)
  })
})
