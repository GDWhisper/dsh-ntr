/**
 * The agent form's value model: what `initialForm` seeds, what `buildPayload`
 * writes, and what `payloadEquals` judges.
 *
 * The three live in ONE file on purpose (AGENTS.md 常见任务配方): a config field
 * has to be added to all three. The host only validates what it is sent —
 * `validateAgentDef` never fills a field in — so one missing from
 * `buildPayload` silently disappears on the next save, and one missing from
 * `payloadEquals` leaves the row permanently dirty, which makes every save
 * restart the agent.
 */
import { formatCommandLine, splitCommandLine } from '../acp-ui.tsx'
import type { AcpAgentDef, AcpAuthRegion, AcpMcpServerDef, AgentSavePayload, AgentView, DetectedAgentInfo } from '../../protocol.ts'
import { findAgentIconError, findMcpServersError, isDoubaoProgramCommand } from '../../protocol.ts'
import { canonicalJson, exposureKey, sameStringArray, sameStringMap } from './shared.ts'

/** Everything the connection form edits, in one object (kept in the row). */
export interface AgentForm {
  agentId: string
  title: string
  /** Optional agent icon (http(s) URL or data:image URL); '' = none. */
  icon: string
  /**
   * ONE command line — program first, arguments after, quoting to keep a path
   * with spaces in one piece (`splitCommandLine`). The old split into
   * `command` + `argsStr` invited the single most common misconfiguration
   * there is: pasting `codebuddy --acp` into the program box, which the host
   * then looked for as a file literally named `codebuddy --acp`.
   */
  commandLine: string
  npmPackage: string
  cwd: string
  /** Advanced: edit every allowed root, not just the single workspace dir. */
  rootsOpen: boolean
  roots: string[]
  envRows: Array<{ key: string; value: string }>
  exposed?: string[]
  /** Auto-append models the agent newly publishes to {@link exposed}. */
  autoDiscoverModels: boolean
  /**
   * Whether this agent's models are advertised in DSH's own model catalog.
   * NOT edited here: the 模型 tab's `ModelCatalogBlock` toggles it through the
   * lightweight `agent/set-native-visible` RPC. It rides in the form only so a
   * full save carries the current value instead of wiping it (see
   * `buildPayload`).
   */
  nativeVisible: boolean
  /**
   * Whether root NTR chats on this agent may delegate work to other configured
   * ACP agents via `dsh-acp-subagents`. NOT edited in the agent card: the
   * 「子智能体」page toggles it via `agent/set-chat-delegate`; carried here so a
   * full save preserves it.
   */
  allowChatDelegate: boolean
  /**
   * The agent's default chat mode. Edited through the lightweight
   * `agent/set-default-mode` RPC, not through this form; it rides here only so
   * a full save carries the current value instead of wiping it.
   */
  defaultMode: string
  /** Raw text of the idle-release window in ms ('' = host default, '0' = never). */
  idleStr: string
  /**
   * Raw JSON text of the agent's MCP server list (the plugin's normalized
   * shape — every entry carries a `transport`). '' = no extra MCP servers.
   *
   * Kept as TEXT so a half-typed value survives editing instead of being
   * silently reshaped; it is parsed on the way out.
   */
  mcpText: string
  /**
   * Whether this agent gets the built-in `dsh-skills` MCP server (`false` =
   * opted out). NOT edited here: the agent card toggles it through the
   * lightweight RPC. It rides in the form only so a full save carries the
   * current value instead of wiping it (see `buildPayload`).
   */
  skillsMcpEnabled: boolean
  sharedMcpEnabled: boolean
  writeTextFileMode: 'default' | 'enabled' | 'disabled'
  /**
   * The last panel-driven login (epoch ms + method id). NOT edited in the
   * form: the login panel writes it through `agent/authenticate` /
   * `agent/auth-methods`; carried here so a full save cannot wipe the date
   * (see `buildPayload`).
   */
  lastAuthAt?: number
  lastAuthMethodId?: string
  /**
   * Which release of the agent's own service the login panel prefers
   * (`AcpAgentDef.region`). NOT edited in the form: the login strip's version
   * selector writes it through the lightweight `agent/set-region` RPC. It rides
   * here only so a full save carries the current value instead of clearing it
   * (see `buildPayload`).
   */
  region?: AcpAuthRegion
}

/** The override field's text for a stored window: `''` = no override (follow the global window). */
export function idleText(value: number | undefined): string {
  return value === undefined ? '' : String(value)
}

/** `''` = host default, `0` = never release, otherwise a sane millisecond window. */
export function idleValid(raw: string): boolean {
  const text = raw.trim()
  if (text === '') return true
  if (!/^\d+$/.test(text)) return false
  const value = Number(text)
  return value === 0 || (value >= 1_000 && value <= 86_400_000)
}

/** True when the icon field is neither blank nor a valid icon value. */
export function iconInvalid(value: string): boolean {
  return value.trim() !== '' && findAgentIconError(value) !== undefined
}

/**
 * Canonical comparable form of the MCP server list. Unset and empty mean the
 * same thing host-side (no extra MCP servers), so they share a key — treating
 * them as different would leave a card permanently dirty.
 *
 * The list is compared by CANONICAL JSON (object keys sorted, the servers
 * themselves sorted by name): reformatting the text — reordering keys,
 * re-indenting, listing the servers in another order — is not a change. The
 * ARGV array inside a server keeps its order, because there it is the command
 * line. Schema validation uses the shared `findMcpServersError` contract so
 * malformed entries are caught client-side before clicking Save.
 */
function mcpKey(servers: readonly AcpMcpServerDef[] | undefined): string {
  if (servers === undefined || servers.length === 0) return 'none'
  const canonical = servers
    .map(canonicalJson)
    .sort((a, b) => {
      const nameA = String((a as { name?: unknown }).name ?? '')
      const nameB = String((b as { name?: unknown }).name ?? '')
      return nameA < nameB ? -1 : nameA > nameB ? 1 : 0
    })
  return JSON.stringify(canonical)
}

/**
 * The MCP server list as the form holds it: the raw JSON text the user typed.
 *
 * Parsing happens on the way OUT (`buildPayload`), never on the way in, so a
 * half-typed value never throws inside a render. An unparseable or schema-invalid
 * text yields `undefined`, which the form reports as invalid (`mcpInvalid`) and
 * refuses to save — better than sending a broken list.
 */
export function parseMcpServers(text: string): AcpMcpServerDef[] | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (findMcpServersError(parsed) !== undefined) return undefined
    return parsed as AcpMcpServerDef[]
  } catch {
    return undefined
  }
}

/** Whether the MCP server text is blank or satisfies the shared MCP server schema. */
export function mcpTextValid(text: string): boolean {
  const trimmed = text.trim()
  return trimmed === '' || parseMcpServers(trimmed) !== undefined
}

export function initialForm(detected: DetectedAgentInfo, activeAgent: AgentView | undefined): AgentForm {
  const config = detected.currentConfig
  const roots = [...(activeAgent?.allowedCwdRoots ?? config?.allowedCwdRoots ?? [])]
  return {
    agentId: detected.id,
    title: activeAgent?.title ?? config?.title ?? detected.name,
    icon: activeAgent?.icon ?? config?.icon ?? '',
    commandLine: formatCommandLine(
      activeAgent?.command ?? config?.command ?? detected.defaultCommand,
      activeAgent?.args ?? config?.args ?? detected.defaultArgs,
    ),
    npmPackage: config?.npmPackage ?? '',
    cwd: activeAgent?.cwd ?? config?.cwd ?? '',
    // An agent already carrying more than one root opens in advanced mode:
    // single-root mode narrows the allow-list to `cwd` on save, which must
    // never happen as a side effect of merely opening the form.
    rootsOpen: roots.length > 1,
    roots,
    // Seed `defaultEnv` only when creating an unconfigured preset (neither
    // `currentConfig` nor `activeAgent` exists); during a degraded detect
    // fallback `currentConfig` is absent while `activeAgent` is still present,
    // and seeding there would resurrect a cleared env or overwrite a custom one.
    envRows: Object.entries(config !== undefined || activeAgent !== undefined ? (config?.env ?? {}) : (detected.defaultEnv ?? {})).map(([key, value]) => ({ key, value })),
    exposed: config?.exposedModels === undefined ? undefined : [...config.exposedModels],
    autoDiscoverModels: config?.autoDiscoverModels !== false,
    // Off is the default and the only state the file does not spell out, so an
    // absent field seeds the form as off.
    nativeVisible: config?.nativeVisible === true,
    allowChatDelegate: config?.allowChatDelegate === true,
    defaultMode: config?.defaultMode ?? '',
    // The agent's OWN override only. The host's resolved value is NOT
    // written back here: it would freeze the global window into this
    // agent's definition, and the global slider would then never reach it.
    // An empty field means "follow the global window".
    idleStr: idleText(config?.idleTimeoutMs),
    // The MCP list comes back from the host in its NORMALIZED shape (defaults
    // filled in), so re-serializing it reproduces exactly what is stored —
    // that is what keeps the card from being permanently dirty.
    mcpText: config?.mcpServers === undefined || isDoubaoProgramCommand(
      activeAgent?.command ?? config?.command ?? detected.defaultCommand,
    ) ? '' : JSON.stringify(config.mcpServers, null, 2),
    // On is the default and the only state the file does not spell out, so an
    // absent field seeds the form as on.
    skillsMcpEnabled: config?.skillsMcpEnabled !== false,
    sharedMcpEnabled: config?.sharedMcpEnabled !== false,
    writeTextFileMode: config?.writeTextFileEnabled === true
      ? 'enabled'
      : config?.writeTextFileEnabled === false
        ? 'disabled'
        : 'default',
    ...(config?.lastAuthAt === undefined ? {} : { lastAuthAt: config.lastAuthAt }),
    ...(config?.lastAuthMethodId === undefined ? {} : { lastAuthMethodId: config.lastAuthMethodId }),
    ...(config?.region === undefined ? {} : { region: config.region }),
  }
}

/**
 * Equivalence test between the form payload and what is already persisted.
 * Order-insensitive on purpose: `env` is a map and `args`/`allowedCwdRoots`
 * keep their order, but a reordered allow-list is not a change worth warning
 * about; `exposedModels === undefined` is the default-open state (every
 * published model offered), which is NOT the same as an explicit `[]`
 * (nothing listed) — `buildPayload` keeps that difference.
 */
export function payloadEquals(payload: AgentSavePayload, current: AcpAgentDef): boolean {
  if (payload.command !== current.command) return false
  if ((payload.title ?? payload.id) !== (current.title ?? current.id)) return false
  if ((payload.icon ?? '') !== (current.icon ?? '')) return false
  if (!sameStringArray(payload.args ?? [], current.args ?? [])) return false
  if ((payload.npmPackage ?? '') !== (current.npmPackage ?? '')) return false
  if ((payload.cwd ?? '') !== (current.cwd ?? '')) return false
  if (!sameStringArray(payload.allowedCwdRoots ?? [], current.allowedCwdRoots ?? [])) return false
  if (!sameStringMap(payload.env ?? {}, current.env ?? {})) return false
  if (exposureKey(payload.exposedModels) !== exposureKey(current.exposedModels)) return false
  if (mcpKey(payload.mcpServers) !== mcpKey(current.mcpServers)) return false
  if ((payload.defaultMode ?? '') !== (current.defaultMode ?? '')) return false
  if ((payload.autoDiscoverModels !== false) !== (current.autoDiscoverModels !== false)) return false
  // Compared as an effective boolean: absent and `false` are both "not
  // advertised", so a card that never touched the per-agent switch is not dirty.
  if ((payload.nativeVisible === true) !== (current.nativeVisible === true)) return false
  if ((payload.allowChatDelegate === true) !== (current.allowChatDelegate === true)) return false
  // Compared as an effective boolean: absent and `true` are both "on", so a
  // card that never touched the per-agent switch is not dirty.
  if ((payload.skillsMcpEnabled !== false) !== (current.skillsMcpEnabled !== false)) return false
  if ((payload.sharedMcpEnabled !== false) !== (current.sharedMcpEnabled !== false)) return false
  // The per-agent OVERRIDE, compared as stored: an absent field on both sides
  // means "follow the global window" and is not a change; a field on one
  // side only means the user is adding or dropping an override.
  if (payload.idleTimeoutMs !== current.idleTimeoutMs) return false
  if (payload.writeTextFileEnabled !== current.writeTextFileEnabled) return false
  // Carried, never edited: compared as stored so a login landing mid-edit
  // does not read as a dirty form (and a save never rewrites the date).
  if (payload.lastAuthAt !== current.lastAuthAt) return false
  if ((payload.lastAuthMethodId ?? '') !== (current.lastAuthMethodId ?? '')) return false
  // Carried for the same reason: the version selector moves it through its own
  // RPC, and a card that never touched it must not read as dirty.
  if ((payload.region ?? '') !== (current.region ?? '')) return false
  return true
}

/**
 * Assemble the save/test payload.
 *
 * Workspace rules (P0-1): a non-empty single-root `cwd` also pins
 * `allowedCwdRoots` to exactly that path — an explicit narrowing, so saving
 * from the panel can never silently widen the sandbox. An empty `cwd` sends
 * neither field and the host falls back to `~/.dsh/dsh-ntr/workspaces`. Advanced
 * mode sends the edited roots as-is (deduplicated).
 */

export function buildPayload(form: AgentForm, detected: DetectedAgentInfo, newCustom: boolean): AgentSavePayload {
  const env: Record<string, string> = {}
  for (const row of form.envRows) {
    const key = row.key.trim()
    if (key === '') continue
    env[key] = row.value
  }
  const cwd = form.cwd.trim()
  const idleRaw = form.idleStr.trim()
  // The field is a command line; the host validates it the same way, so what
  // the preview under the input shows is what will actually be spawned.
  const parsed = splitCommandLine(form.commandLine)
  // An unparseable MCP text yields `undefined` here and `mcpInvalid` in the
  // form, which disables saving — so this never throws inside a render.
  const mcpServers = parseMcpServers(form.mcpText)
  // Doubao CLI fails `session/new` on ANY non-empty MCP list (measured on
  // 2.39.1), so its payload never carries MCP servers or MCP-related opt-ins —
  // the host sanitizes the same way, and stripping here keeps a saved Doubao
  // card from immediately reading dirty against the sanitized host record.
  const doubao = isDoubaoProgramCommand(parsed.command)
  const payload: AgentSavePayload = {
    id: newCustom ? form.agentId.trim() : detected.id,
    ...(form.title.trim() === '' ? {} : { title: form.title.trim() }),
    ...(form.icon.trim() === '' ? {} : { icon: form.icon.trim() }),
    command: parsed.command,
    args: parsed.args,
    ...(form.npmPackage.trim() === '' ? {} : { npmPackage: form.npmPackage.trim() }),
    env,
    ...(form.exposed === undefined ? {} : { exposedModels: form.exposed }),
    // Auto-discovery is ON by default: only an unchecked switch records the
    // opt-out, otherwise a full save would silently re-enable it.
    ...(form.autoDiscoverModels ? {} : { autoDiscoverModels: false }),
    // Native-selector visibility is OFF by default: only a checked switch
    // records the opt-in, otherwise a full save would silently hide the agent's
    // models from DSH's own catalog again.
    ...(form.nativeVisible ? { nativeVisible: true } : {}),
    ...(!doubao && form.allowChatDelegate ? { allowChatDelegate: true } : {}),
    // `''` sends nothing: the host then applies its own default.
    ...(idleRaw === '' || !idleValid(idleRaw) ? {} : { idleTimeoutMs: Number(idleRaw) }),
    // The MCP list is OPTIONAL: absent = the agent connects only to the
    // servers it configures for itself.
    ...(doubao || mcpServers === undefined ? {} : { mcpServers }),
    // Carried so a full save cannot clear the value the RPC wrote.
    ...(form.defaultMode.trim() === '' ? {} : { defaultMode: form.defaultMode.trim() }),
    // Carried so a full save cannot silently re-enable the built-in server:
    // the host rebuilds the definition from this payload. On is the default,
    // so only the opt-out is sent (and only that is persisted).
    ...(doubao || !form.skillsMcpEnabled ? { skillsMcpEnabled: false } : {}),
    ...(doubao || !form.sharedMcpEnabled ? { sharedMcpEnabled: false } : {}),
    ...(form.writeTextFileMode === 'enabled'
      ? { writeTextFileEnabled: true }
      : form.writeTextFileMode === 'disabled'
        ? { writeTextFileEnabled: false }
        : {}),
    // Carried so a full save cannot wipe the last-login date the RPC wrote.
    ...(typeof form.lastAuthAt === 'number' ? { lastAuthAt: form.lastAuthAt } : {}),
    ...(form.lastAuthMethodId === undefined || form.lastAuthMethodId === '' ? {} : { lastAuthMethodId: form.lastAuthMethodId }),
    // Carried so a full save cannot clear the release the login strip picked.
    ...(form.region === undefined ? {} : { region: form.region }),
  }
  if (form.rootsOpen) {
    if (cwd !== '') payload.cwd = cwd
    const roots = [...new Set(form.roots.map(root => root.trim()).filter(root => root !== ''))]
    if (roots.length > 0) payload.allowedCwdRoots = roots
    return payload
  }
  if (cwd !== '') {
    payload.cwd = cwd
    payload.allowedCwdRoots = [cwd]
  }
  return payload
}
