/**
 * Host MCP contract with the real host (#41).
 *
 * Two halves:
 *
 * 1. Real-loader reachability. `readLoaderMcpSnapshot` keys on what the host
 *    loader exposes, so the hand-written rows in shared-mcp.spec.ts are only as
 *    good as their shape. Here that shape comes from the real packages —
 *    `@deepseek-ai/cordis` + `cordis-plugin-loader` / `-include`, pinned at the
 *    versions DSH 0.2.2 ships — booted the way `dsh-app-boot` boots a profile: a
 *    Loader service, then a root Include owning the document with the
 *    `cordis.patch.yml` inserts overlaid by the include's own `applyPatches`,
 *    nested groups as loader builtins. Only `@deepseek-ai/dsh-mcp-client` is a
 *    stand-in (the real one would spawn a server per row); its name is all the
 *    reader looks at.
 * 2. Plugin wiring. `wireHostMcp` (src/index.ts) decides whether a reader is
 *    registered at all, so it gets cases of its own.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { Group } from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { readHostMcpSources, type HostMcpLoaderLike, type HostMcpManagedEntryLike, type HostMcpManagerLike } from '../src/bridge/host-mcp.ts'

const CLIENT = '@deepseek-ai/dsh-mcp-client'
const MANAGER_SERVER = '@deepseek-ai/dsh-mcp-manager/server'
const PROBE = 'dsh-ntr-probe'
const PROBE_CONTEXTS = '__dshNtrProbeContexts'

/** The profile's `cordis.patch.yml`: three panel-written rows, one disabled, plus a nested group. */
const PATCH = [{
  insert: [
    {
      id: 'panel-mcp-rea',
      name: CLIENT,
      config: { serverName: 'rea', transport: 'stdio', command: 'node', args: ['rea.mjs', 'mcp'], env: { REA_HOME: '/rea' }, cwd: '/rea' },
    },
    {
      id: 'panel-mcp-seep',
      name: CLIENT,
      disabled: true,
      config: { serverName: 'seep', transport: 'stdio', command: 'python', args: ['seep_mcp_server.py'] },
    },
    {
      id: 'panel-mcp-web',
      name: CLIENT,
      config: { serverName: 'web', transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: { 'X-Test': '1' } },
    },
    {
      id: 'panel-mcp-managed',
      name: MANAGER_SERVER,
      config: { serverName: 'managed', transport: 'streamable-http', url: 'https://managed.example.com/mcp' },
    },
    {
      id: 'panel-mcp-managed-oauth',
      name: MANAGER_SERVER,
      config: { serverName: 'managed-oauth', transport: 'streamable-http', url: 'https://oauth.example.com/mcp', oauth: { credentialKey: 'mcp-client/managed' } },
    },
    {
      id: 'panel-mcp-group',
      name: 'cordis:group',
      group: true,
      config: [{ id: 'nested-mcp', name: CLIENT, config: { serverName: 'nested', transport: 'stdio', command: 'nested-tool' } }],
    },
  ],
}]

const disposals: Array<() => Promise<void> | void> = []
const tempDirs: string[] = []

afterEach(async () => {
  while (disposals.length > 0) await disposals.pop()!()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
  delete (globalThis as Record<string, unknown>)[PROBE_CONTEXTS]
})

/** A throwaway plugin scope: what the loader resolves bare row names against. */
function makeScope(): string {
  const scope = mkdtempSync(join(tmpdir(), 'dsh-ntr-host-mcp-'))
  tempDirs.push(scope)
  writeFileSync(join(scope, 'package.json'), JSON.stringify({ name: 'dsh-ntr-host-mcp-scope', private: true }))
  const writePackage = (name: string, index: string): void => {
    const dir = join(scope, 'node_modules', ...name.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '0.0.0', type: 'module', exports: './index.mjs' }))
    writeFileSync(join(dir, 'index.mjs'), index)
  }
  writePackage(CLIENT, 'export const name = "dsh-mcp-client";\nexport function apply() {}\n')
  writePackage(MANAGER_SERVER, 'export const name = "mcp-manager-server";\nexport function apply() {}\n')
  // Stands in for dsh-ntr itself: records the loader as seen DURING its own apply —
  // the moment `wireHostMcp` (src/index.ts) probes it — plus a late view for comparison.
  writePackage(PROBE, [
    `export const name = ${JSON.stringify(PROBE)};`,
    `export function apply(ctx) { (globalThis.${PROBE_CONTEXTS} ??= []).push({ atApply: ctx.get("loader"), late: () => ctx.get("loader") }); }`,
    '',
  ].join('\n'))
  // The profile's base document: dsh-ntr's own row plus one client row that predates the patch.
  writeFileSync(join(scope, 'cordis.yml'), [
    '- id: probe',
    `  name: ${PROBE}`,
    '- id: base-mcp',
    `  name: '${CLIENT}'`,
    '  config:',
    '    serverName: base',
    '    transport: stdio',
    '    command: base-tool',
    '',
  ].join('\n'))
  return scope
}

async function bootHost(): Promise<Context> {
  const scope = makeScope()
  const ctx = new Context()
  disposals.push(() => ctx.fiber.dispose())
  await ctx.plugin(Loader, { baseUrl: `${pathToFileURL(scope).href}/` })
  // The same builtins dsh-app-boot registers before mounting the profile document.
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.group = Group
  await ctx.loader.create({
    id: 'include',
    name: 'cordis:include',
    config: { path: pathToFileURL(join(scope, 'cordis.yml')).href, patches: structuredClone(PATCH) },
  })
  await ctx.loader.await()
  return ctx
}

/**
 * The loader as a loader-mounted plugin sees it: `atApply` is the view captured
 * DURING the plugin's own apply, and `late` the same lookup once the tree has
 * settled.
 */
function loaderViewsOfPlugin(ctx: Context): { atApply: HostMcpLoaderLike; late: HostMcpLoaderLike } {
  const probes = (globalThis as Record<string, unknown>)[PROBE_CONTEXTS] as Array<{ atApply: unknown; late: () => unknown }> | undefined
  expect(probes).toHaveLength(1)
  const atApply = probes![0]!.atApply as HostMcpLoaderLike | undefined
  const late = probes![0]!.late() as HostMcpLoaderLike
  // Already usable while sibling rows are still loading.
  expect(typeof atApply?.entries).toBe('function')
  // cordis hands every caller a context-bound view of a service, so compare behavior, not identity.
  expect([...late.entries!()].map(row => row.options?.id)).toEqual([...ctx.loader.entries()].map(entry => entry.options.id))
  return { atApply: atApply!, late }
}

describe('host MCP loader source against the real cordis loader', () => {
  it('reaches base, patch-inserted, and nested-group dsh-mcp-client rows from a plugin context', async () => {
    const ctx = await bootHost()
    const { atApply, late } = loaderViewsOfPlugin(ctx)
    const snapshot = readHostMcpSources({ loader: late })
    expect(snapshot.available).toBe(true)
    expect(snapshot.servers).toEqual([
      { name: 'base', transport: 'stdio', command: 'base-tool' },
      { name: 'rea', transport: 'stdio', command: 'node', args: ['rea.mjs', 'mcp'], env: { REA_HOME: '/rea' } },
      { name: 'web', transport: 'http', url: 'https://mcp.example.com/mcp', headers: { 'X-Test': '1' } },
      { name: 'managed', transport: 'http', url: 'https://managed.example.com/mcp' },
      { name: 'nested', transport: 'stdio', command: 'nested-tool' },
    ])
    expect(snapshot.summaries).toEqual([
      { name: 'base', transport: 'stdio', enabled: true, syncable: true },
      { name: 'rea', transport: 'stdio', enabled: true, hasCwd: true, syncable: true },
      { name: 'seep', transport: 'stdio', enabled: false, syncable: false },
      { name: 'web', transport: 'http', enabled: true, syncable: true },
      { name: 'managed', transport: 'http', enabled: true, syncable: true },
      { name: 'managed-oauth', transport: 'http', enabled: true, hasOAuth: true, syncable: false },
      { name: 'nested', transport: 'stdio', enabled: true, syncable: true },
    ])
    // The view captured at wire time is live: read per request, it also sees rows
    // (the nested group's member) that were mounted after the plugin applied.
    expect(readHostMcpSources({ loader: atApply })).toEqual(snapshot)
  })

  it('reports a nested row as disabled once its owning group is disabled after mount', async () => {
    const ctx = await bootHost()
    const group = [...ctx.loader.entries()].find(entry => entry.options.id === 'panel-mcp-group')
    expect(group).toBeDefined()
    // What the loader itself writes to a row's options when that row is unloaded.
    group!.options.disabled = true

    const snapshot = readHostMcpSources({ loader: loaderViewsOfPlugin(ctx).late })
    expect(snapshot.servers.map(server => server.name)).toEqual(['base', 'rea', 'web', 'managed'])
    expect(snapshot.summaries.find(summary => summary.name === 'nested')).toEqual({
      name: 'nested',
      transport: 'stdio',
      enabled: false,
      syncable: false,
    })
  })

  it('stays unavailable on a host whose loader service is absent', () => {
    const ctx = new Context()
    disposals.push(() => ctx.fiber.dispose())
    const loader = ctx.get('loader')
    expect(loader).toBeUndefined()
    expect(readHostMcpSources({ loader: loader as HostMcpLoaderLike | undefined })).toEqual({
      available: false,
      summaries: [],
      servers: [],
    })
  })
})

type RpcHandler = (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>

/**
 * Apply the plugin against the least context its registration needs — the shape
 * tests/register.spec.ts fakes — and answer `ui/shared-mcp` over the channel it
 * registered. `get` is what `wireHostMcp` probes; `inject` collects its
 * late-arrival hooks.
 */
function mountPlugin(get: (key: string) => unknown, inject?: (deps: string[], callback: () => void) => void) {
  let rpcHandler: RpcHandler | undefined
  const ctx = {
    webServer: {},
    connection: {
      rpc: { handle: (_channel: string, handler: RpcHandler) => { rpcHandler = handler; return () => Promise.resolve() } },
      fetch: { register: () => () => Promise.resolve() },
    },
    effect: (fn: unknown) => { if (typeof fn === 'function') (fn as () => void)(); return fn },
    on: () => () => {},
    get,
    ...(inject === undefined ? {} : { inject }),
  }
  apply(ctx as never, { agents: [{ id: 'agent-1', command: 'run' }] })
  return {
    // The unified settings object itself, unwrapped from the RPC envelope.
    sharedMcp: async (): Promise<unknown> =>
      (await rpcHandler!('ui/shared-mcp', {}, new AbortController().signal) as { value: { sharedMcp?: unknown } }).value.sharedMcp,
  }
}

const managerWith = (servers: Record<string, HostMcpManagedEntryLike>): HostMcpManagerLike => ({ config: { servers: { get: () => servers } } })
const MEM = { mem: { transport: 'stdio', command: 'mem', enabled: true } }
const clientRow = (serverName: string) => ({ options: { name: CLIENT, config: { serverName, transport: 'stdio', command: serverName } }, disabled: false })

describe('host MCP plugin wiring', () => {
  it('reads the loader alone on a host without mcpManager, resolving the services afresh on every read', async () => {
    let loader: unknown = { entries: () => [clientRow('rea')] }
    const { sharedMcp } = mountPlugin(key => (key === 'loader' ? loader : undefined))
    expect(await sharedMcp()).toEqual({
      servers: [],
      hostSyncEnabled: false,
      hostAvailable: true,
      hostServers: [{ name: 'rea', transport: 'stdio', enabled: true, syncable: true }],
    })
    // Nothing is captured at wire time: a service replaced after the plugin
    // applied is read as it is now, never through a stale view.
    loader = { entries: () => [clientRow('seep')] }
    expect(await sharedMcp()).toMatchObject({
      hostServers: [{ name: 'seep', transport: 'stdio', enabled: true, syncable: true }],
    })
  })

  it('reads the manager alone, and wires no reader when neither source is readable', async () => {
    expect(await mountPlugin(() => undefined).sharedMcp()).toEqual({
      servers: [],
      hostSyncEnabled: false,
      hostAvailable: false,
    })
    expect(await mountPlugin(key => (key === 'mcpManager' ? managerWith(MEM) : undefined)).sharedMcp()).toEqual({
      servers: [],
      hostSyncEnabled: false,
      hostAvailable: true,
      hostServers: [{ name: 'mem', transport: 'stdio', enabled: true, syncable: true }],
    })
  })

  it('wires a reader once a source arrives after the plugin applied', async () => {
    let manager: unknown
    const pending: Array<{ deps: string[]; callback: () => void }> = []
    const { sharedMcp } = mountPlugin(
      key => (key === 'mcpManager' ? manager : undefined),
      (deps, callback) => { pending.push({ deps, callback }) },
    )
    expect(await sharedMcp()).toEqual({ servers: [], hostSyncEnabled: false, hostAvailable: false })
    // The plugin registers other late-arrival hooks too; both MCP sources must be among them.
    expect(pending.map(entry => entry.deps).filter(deps => deps.some(key => key === 'mcpManager' || key === 'loader')))
      .toEqual([['mcpManager'], ['loader']])

    manager = managerWith(MEM)
    pending.find(entry => entry.deps[0] === 'mcpManager')!.callback()
    expect(await sharedMcp()).toMatchObject({ hostAvailable: true, hostServers: [{ name: 'mem' }] })
  })
})
