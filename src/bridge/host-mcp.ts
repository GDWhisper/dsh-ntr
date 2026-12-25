/**
 * Structural adapters for the host's MCP configuration, read-only.
 *
 * DSH mounts MCP servers one of two ways, and `readHostMcpSources` unions both:
 *
 *  - `@deepseek-ai/dsh-mcp-manager` (`ctx.mcpManager`, DSH 0.2.2+): one plugin
 *    owning a `servers` table. It mounts each entry as a `dsh-mcp-client` child
 *    of its own fiber, which never becomes a loader row.
 *  - Loader rows named `@deepseek-ai/dsh-mcp-client` or
 *    `@deepseek-ai/dsh-mcp-manager/server` (`ctx.get('loader')`): one plugin
 *    row per server in `cordis.yml` / `cordis.patch.yml`. `dsh-mcp-client` is
 *    the pre-0.2.2 assembly and the one third-party MCP panels write;
 *    `dsh-mcp-manager/server` (0.3.0+) calls `ctx.mcpManager.register()`,
 *    which writes to a private runtime map rather than `config.servers.get()`.
 *    Reading `ctx.mcpManager.config.servers` alone misses both (#41).
 *
 * Both services are probed optionally — never a required `inject` dependency —
 * so older hosts keep loading `dsh-ntr` normally.
 *
 * Security boundary: host entries may carry `${credential:REF}` templates in
 * `command`, `args`, `env`, `cwd`, `url`, or `headers`, or declare `oauth`
 * (whose tokens live in the host's `mcp-client/*` credential store). External
 * ACP agents cannot expand those templates or read those tokens, and expanding
 * secrets here would hand plaintext credentials over stdio JSON-RPC to
 * third-party agent processes. Such entries are therefore skipped from sync
 * and flagged (`hasCredentialTemplate: true` / `hasOAuth: true`) in the
 * read-only UI summary.
 */

import type { AcpHostMcpServerSummary, AcpMcpServerDef, AcpMcpTransport } from '../protocol.ts'
import { MCP_SERVER_NAME_MAX, MCP_SERVERS_MAX } from '../protocol.ts'

/** Loader-row plugin name of the host's per-server MCP client. */
export const HOST_MCP_CLIENT_PLUGIN = '@deepseek-ai/dsh-mcp-client'

/**
 * Loader-row plugin name of the host's per-server managed MCP registration
 * (`ctx.mcpManager.register()`, DSH 0.3.0+).
 */
export const HOST_MCP_MANAGER_SERVER_PLUGIN = '@deepseek-ai/dsh-mcp-manager/server'

/** Endpoint fields shared by a manager entry, a `dsh-mcp-client` row, and a `dsh-mcp-manager/server` row config. */
interface HostMcpEndpointLike {
  transport?: unknown
  command?: unknown
  args?: unknown
  env?: unknown
  cwd?: unknown
  url?: unknown
  headers?: unknown
  oauth?: unknown
}

/** Minimal structural shape of one `dsh-mcp-manager` server entry. */
export interface HostMcpManagedEntryLike extends HostMcpEndpointLike {
  enabled?: unknown
}

/** Minimal structural shape of one `@deepseek-ai/dsh-mcp-client` row config. */
export interface HostMcpClientConfigLike extends HostMcpEndpointLike {
  serverName?: unknown
}

/** Minimal structural shape of `@deepseek-ai/dsh-mcp-manager` (`ctx.mcpManager`). */
export interface HostMcpManagerLike {
  config?: {
    servers?: {
      get?: () => Record<string, HostMcpManagedEntryLike>
    }
  }
}

/** Minimal structural shape of one host loader row (an item of `ctx.loader.entries()`). */
export interface HostMcpLoaderEntryLike {
  options?: { name?: unknown; config?: unknown }
  /** Effective disabled state: the host getter folds in owning groups and `!!js` expressions. */
  disabled?: unknown
}

/** Minimal structural shape of the host loader service (`ctx.get('loader')`). */
export interface HostMcpLoaderLike {
  entries?: () => Iterable<HostMcpLoaderEntryLike>
}

/** The optional host services `readHostMcpSources` reads; either may be absent. */
export interface HostMcpSources {
  mcpManager?: HostMcpManagerLike | undefined
  loader?: HostMcpLoaderLike | undefined
}

/** Snapshot returned by {@link readHostMcpSnapshot} / {@link readLoaderMcpSnapshot}. */
export interface HostMcpSnapshot {
  /** Whether the source this snapshot was read from is readable. */
  available: boolean
  /** Read-only summaries of every recognized entry (including disabled / skipped). */
  summaries: AcpHostMcpServerSummary[]
  /** Syncable entries converted into the plugin's normalized `AcpMcpServerDef` shape. */
  servers: AcpMcpServerDef[]
}

const TEMPLATE_TOKEN = /\$\{[^}]*\}/

function hasTemplate(value: string): boolean {
  return TEMPLATE_TOKEN.test(value)
}

function parseStringArray(raw: unknown): string[] | undefined {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some(item => typeof item !== 'string')) return undefined
  return raw as string[]
}

function parseStringRecord(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') return undefined
    out[k] = v
  }
  return out
}

function collectStrings(raw: unknown): string[] {
  if (typeof raw === 'string') return [raw]
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string')
  if (raw !== null && typeof raw === 'object') {
    return Object.values(raw as Record<string, unknown>).filter((item): item is string => typeof item === 'string')
  }
  return []
}

function entryHasTemplate(entry: HostMcpEndpointLike): boolean {
  if (entry.transport === 'stdio') {
    const command = typeof entry.command === 'string' ? entry.command : ''
    const cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
    return hasTemplate(command)
      || collectStrings(entry.args).some(hasTemplate)
      || collectStrings(entry.env).some(hasTemplate)
      || hasTemplate(cwd)
  }
  const url = typeof entry.url === 'string' ? entry.url : ''
  return hasTemplate(url) || collectStrings(entry.headers).some(hasTemplate)
}

function unavailable(): HostMcpSnapshot {
  return { available: false, summaries: [], servers: [] }
}

interface SnapshotCollector {
  summaries: AcpHostMcpServerSummary[]
  servers: AcpMcpServerDef[]
}

/**
 * Append one recognized entry: its summary always, its normalized definition
 * only while it is enabled, template-free, and under the `MCP_SERVERS_MAX`
 * budget. Malformed entries (empty command / url, non-string args / env /
 * headers) are skipped without filling in defaults.
 */
function appendEntry(
  out: SnapshotCollector,
  name: string,
  entry: HostMcpEndpointLike,
  transport: AcpMcpTransport,
  enabled: boolean,
  excluded?: ReadonlySet<string>,
): void {
  const hasCredentialTemplate = entryHasTemplate(entry)
  const hasOAuth = entry.oauth !== undefined && entry.oauth !== null && entry.oauth !== false
  let server: AcpMcpServerDef
  let summary: AcpHostMcpServerSummary
  if (transport === 'stdio') {
    const command = typeof entry.command === 'string' ? entry.command.trim() : ''
    const args = parseStringArray(entry.args)
    const env = parseStringRecord(entry.env)
    if (command === '' || args === undefined || env === undefined) return
    const hasCwd = typeof entry.cwd === 'string' && entry.cwd.trim() !== ''
    server = {
      name,
      transport,
      command,
      ...(args.length > 0 ? { args } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
    }
    summary = {
      name,
      transport,
      enabled,
      ...(hasCredentialTemplate ? { hasCredentialTemplate: true } : {}),
      ...(hasOAuth ? { hasOAuth: true } : {}),
      ...(hasCwd ? { hasCwd: true } : {}),
      syncable: false,
    }
  } else {
    const url = typeof entry.url === 'string' ? entry.url.trim() : ''
    const headers = parseStringRecord(entry.headers)
    if (url === '' || headers === undefined) return
    server = { name, transport, url, ...(Object.keys(headers).length > 0 ? { headers } : {}) }
    summary = {
      name,
      transport,
      enabled,
      ...(hasCredentialTemplate ? { hasCredentialTemplate: true } : {}),
      ...(hasOAuth ? { hasOAuth: true } : {}),
      syncable: false,
    }
  }
  const syncable = enabled
    && !hasCredentialTemplate
    && !hasOAuth
    && excluded?.has(name) !== true
    && out.servers.length < MCP_SERVERS_MAX
  out.summaries.push({ ...summary, syncable })
  if (syncable) out.servers.push(server)
}

/**
 * Read the host `dsh-mcp-manager` configured servers (`config.servers.get()`).
 *
 * Plugin-registered entries (`mcpManager.register()`) are private to the host
 * manager and intentionally outside this snapshot. Never throws: an unreadable
 * or misbehaving host service degrades to `{ available: false, summaries: [], servers: [] }`.
 */
export function readHostMcpSnapshot(
  manager: HostMcpManagerLike | undefined,
  excluded?: ReadonlySet<string>,
): HostMcpSnapshot {
  let rawEntries: Record<string, HostMcpManagedEntryLike> | undefined
  try {
    const getter = manager?.config?.servers?.get
    if (typeof getter !== 'function') return unavailable()
    rawEntries = getter.call(manager?.config?.servers)
  } catch {
    return unavailable()
  }
  if (rawEntries === null || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) {
    return { available: true, summaries: [], servers: [] }
  }

  const out: SnapshotCollector = { summaries: [], servers: [] }
  for (const [name, entry] of Object.entries(rawEntries)) {
    if (name.trim() === '' || name.length > MCP_SERVER_NAME_MAX || entry === null || typeof entry !== 'object') continue
    const enabled = entry.enabled !== false
    if (entry.transport === 'stdio') appendEntry(out, name, entry, 'stdio', enabled, excluded)
    else if (entry.transport === 'streamable-http' || entry.transport === 'http') appendEntry(out, name, entry, 'http', enabled, excluded)
    else if (entry.transport === 'sse') appendEntry(out, name, entry, 'sse', enabled, excluded)
  }
  return { available: true, summaries: out.summaries, servers: out.servers }
}

/** The parts of one loader row this reader keys on, or `undefined` when the row is not a usable client row. */
interface LoaderMcpRow {
  name: string
  config: HostMcpClientConfigLike
  enabled: boolean
}

function loaderRowOf(row: HostMcpLoaderEntryLike | undefined): LoaderMcpRow | undefined {
  try {
    if (row === undefined) return undefined
    const options = row.options
    if (options === undefined) return undefined
    const pluginName = options.name
    if (pluginName !== HOST_MCP_CLIENT_PLUGIN && pluginName !== HOST_MCP_MANAGER_SERVER_PLUGIN) return undefined
    const config = options.config
    if (config === null || typeof config !== 'object' || Array.isArray(config)) return undefined
    // `dsh-mcp-manager/server` forbids `config.enabled` (`z.never()`) so a copied
    // `enabled: false` cannot silently start the server; skip misconfigured rows.
    if (pluginName === HOST_MCP_MANAGER_SERVER_PLUGIN && (config as Record<string, unknown>).enabled !== undefined) {
      return undefined
    }
    const client = config as HostMcpClientConfigLike
    const name = client.serverName
    if (typeof name !== 'string' || name.trim() === '' || name.length > MCP_SERVER_NAME_MAX) return undefined
    return { name, config: client, enabled: row.disabled !== true }
  } catch {
    return undefined
  }
}

/**
 * Read the servers mounted as `@deepseek-ai/dsh-mcp-client` or
 * `@deepseek-ai/dsh-mcp-manager/server` loader rows — the former is the form
 * `dsh-doc` and third-party panels write into `cordis.patch.yml`, and the
 * latter (DSH 0.3.0+) calls `ctx.mcpManager.register()`, which keeps entries
 * in a private runtime map invisible to `config.servers.get()`. Plugin names
 * are matched exactly.
 *
 * `ctx.loader.entries()` yields every configured plugin row of the profile —
 * base document, patch inserts, and nested groups / includes alike. A row is
 * keyed by its `config.serverName` (the `mcp__<name>__<tool>` namespace), not
 * by the row id, and a `serverName` seen twice (isolated scopes may reuse one)
 * keeps its first row only. Both plugins accept just `stdio` and
 * `streamable-http`, so any other transport is not a mountable row and is
 * skipped; `/server` rows forbid `config.enabled` and are toggled exclusively
 * via the loader row's `disabled` field. Same secret boundary as the manager:
 * templated or OAuth entries are listed, never synced. Never throws. The
 * contract with the real loader — that patch-inserted and nested rows are
 * reachable from a plugin's own context — is pinned by `tests/host-mcp.spec.ts`,
 * which boots the real packages.
 */
export function readLoaderMcpSnapshot(
  loader: HostMcpLoaderLike | undefined,
  excluded?: ReadonlySet<string>,
): HostMcpSnapshot {
  let rows: Iterable<HostMcpLoaderEntryLike>
  try {
    const iterate = loader?.entries
    if (typeof iterate !== 'function') return unavailable()
    rows = iterate.call(loader)
  } catch {
    return unavailable()
  }

  const out: SnapshotCollector = { summaries: [], servers: [] }
  const seen = new Set<string>()
  try {
    for (const row of rows) {
      const client = loaderRowOf(row)
      if (client === undefined || seen.has(client.name)) continue
      seen.add(client.name)
      if (client.config.transport === 'stdio') appendEntry(out, client.name, client.config, 'stdio', client.enabled, excluded)
      else if (client.config.transport === 'streamable-http') appendEntry(out, client.name, client.config, 'http', client.enabled, excluded)
    }
  } catch {
    // A misbehaving iterator keeps every row collected so far.
  }
  return { available: true, summaries: out.summaries, servers: out.servers }
}

/**
 * Union of the two sources: manager entries first, loader rows after them in
 * loader order. The sources cannot overlap in practice — manager children are
 * not loader rows, and the host rejects a `serverName` mounted twice in one
 * scope — so a name clash (isolated scopes only) lets the manager entry win.
 * Neither input is mutated, and the merged syncable list stays within
 * `MCP_SERVERS_MAX`.
 */
export function mergeHostMcpSnapshots(manager: HostMcpSnapshot, loader: HostMcpSnapshot): HostMcpSnapshot {
  if (!loader.available) return manager
  if (!manager.available) return loader
  const taken = new Set(manager.summaries.map(summary => summary.name))
  const loaderServers = new Map(loader.servers.map(server => [server.name, server]))
  const summaries = [...manager.summaries]
  const servers = [...manager.servers]
  for (const summary of loader.summaries) {
    if (taken.has(summary.name)) continue
    taken.add(summary.name)
    // A summary says `syncable` exactly when its snapshot holds the definition, so the
    // budget is applied to both or neither — never a "syncable" row that is not synced.
    const server = summary.syncable ? loaderServers.get(summary.name) : undefined
    const syncable = server !== undefined && servers.length < MCP_SERVERS_MAX
    summaries.push(syncable === summary.syncable ? summary : { ...summary, syncable })
    if (server !== undefined && syncable) servers.push(server)
  }
  return { available: true, summaries, servers }
}

/** The reader handed to `BridgeManager.setHostMcpReader`: one snapshot across every readable host source. */
export function readHostMcpSources(sources: HostMcpSources, excluded?: ReadonlySet<string>): HostMcpSnapshot {
  return mergeHostMcpSnapshots(
    readHostMcpSnapshot(sources.mcpManager, excluded),
    readLoaderMcpSnapshot(sources.loader, excluded),
  )
}
