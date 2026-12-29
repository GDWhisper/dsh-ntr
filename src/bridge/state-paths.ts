import { existsSync, mkdirSync, realpathSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { AcpAgentDef } from '../protocol.ts'
import { isUnderPath } from '../impl.ts'
import type { SessionWorkspaceResolver } from './types.ts'

/**
 * The DSH chat session's OWN workspace, when one is resolvable: the directory
 * the user selected in the DSH sidebar, which the host reports back as the
 * session policy's `workspaceRoot` (it is the session header cwd). This is what
 * a chat session's ACP cwd must be, so it deliberately outranks the agent's
 * configured `cwd` — that field is the plugin's own sandbox directory, not the
 * place the conversation lives.
 *
 * Never throws: a broken/absent resolver, an unknown session (an `/acp`-RPC
 * session) or a host that reports no root all read as `undefined`, and the
 * caller falls back to the agent's configured cwd.
 */
export function chatWorkspaceRoot(resolver: SessionWorkspaceResolver | undefined, dshSessionId: string | undefined): string | undefined {
  if (resolver === undefined || dshSessionId === undefined) return undefined
  try {
    const root = resolver(dshSessionId)?.workspaceRoot
    return root === undefined || root === '' ? undefined : root
  } catch {
    return undefined
  }
}

/** Canonical spelling of a configured root, or the spelling as-is when it does not exist yet. */
function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * Where the agent process itself starts.
 *
 * `wanted` (a chat session's DSH workspace, see `ensureReady`) wins over the
 * agent's configured `cwd`: some agents derive their ENTIRE notion of "the
 * project" from the directory they were started in — their file fences, the
 * environment block they show the model, their per-project state — so a process
 * started in the plugin's sandbox answers "my workspace is
 * ~/.dsh/dsh-ntr/workspaces" no matter what `session/new` said (observed on
 * codebuddy). `def.cwd` remains the answer for everything that has no DSH
 * session behind it (probes, `/acp`-RPC sessions, the settings-page test).
 */
export function safeSpawnCwd(def: AcpAgentDef, wanted?: string): string {
  const configured = def.cwd ?? ensureDefaultWorkspace()
  for (const candidate of wanted === undefined ? [configured] : [wanted, configured]) {
    try {
      if (statSync(candidate).isDirectory()) return realpathSync(candidate)
    } catch { /* not usable — try the next candidate */ }
  }
  return homedir()
}

/**
 * This plugin's OWN state directory, `~/.dsh/dsh-ntr`.
 *
 * Everything this plugin persists belongs in here — the agent registry, the
 * probed model catalog, and the default ACP execution workspaces. `~/.dsh` is
 * the HOST's shared root: it holds the host's own `sessions/`, `storages/`,
 * `skills/`, `profiles/`, credentials and so on. Dropping a plugin's files
 * loose in there makes them indistinguishable from the host's state, and two
 * unrelated `acp-*.json` names at that level read as host config to anyone
 * (user or agent) looking at the directory. One owner, one subdirectory —
 * same convention `~/.dsh/skills/<owner>` and `~/.dsh/dsh-runtimes/<owner>`
 * already follow.
 *
 * `DSH_NTR_STATE_DIR` overrides the location (tests, and power users with a
 * relocated state root).
 */
export function pluginStateDir(home: string = homedir()): string {
  const override = process.env.DSH_NTR_STATE_DIR
  if (override !== undefined && override !== '') return override
  return join(home, '.dsh', 'dsh-ntr')
}

/**
 * The host's own shared `~/.dsh` root — the parent of this plugin's directory.
 *
 * Derived from {@link pluginStateDir} instead of recomputing `~/.dsh` from
 * `home`, on purpose: when a caller redirects the plugin's directory (tests,
 * a relocated state root), the legacy lookup must stay INSIDE that redirect.
 * Recomputing `~/.dsh` would make an overridden run read — and MIGRATE — the
 * real home directory.
 */
function hostStateDir(home: string = homedir()): string {
  return dirname(pluginStateDir(home))
}

/** True when the plugin's state dir was redirected (tests, relocated state). */
export function stateDirExplicit(): boolean {
  const override = process.env.DSH_NTR_STATE_DIR
  return override !== undefined && override !== ''
}

/**
 * Pre-`~/.dsh/dsh-ntr` locations, kept only to MIGRATE them.
 *
 * These files used to live loose in the host's `~/.dsh` root. They are moved
 * into the plugin's own directory on first boot (see {@link migrateLegacyState})
 * and never written again — the constants stay so the migration keeps working
 * for an installation that has not started the new build yet.
 */
function legacyStatePaths(home: string = homedir()): {
  readonly dir: string
  readonly agentsFile: string
  readonly catalogFile: string
  readonly workspaces: string
} {
  const dir = hostStateDir(home)
  return {
    dir,
    agentsFile: join(dir, 'acp-agents.json'),
    catalogFile: join(dir, 'acp-model-catalog.json'),
    workspaces: join(dir, 'acp-workspaces'),
  }
}

/**
 * Move the state this plugin used to scatter across the host's `~/.dsh` root
 * into {@link pluginStateDir}.
 *
 * Idempotent and one-way: a target that already exists is left alone, so a
 * user who edits the new location never has it overwritten by a stale legacy
 * file. Only files this plugin itself created are touched — nothing else in
 * `~/.dsh` is read, moved or deleted.
 *
 * The workspace DIRECTORY is renamed rather than copied, and an agent's own
 * `cwd` / `allowedCwdRoots` are rewritten afterwards by
 * {@link rewriteLegacyWorkspaceRoots}, because those recorded absolute paths
 * would otherwise point at a directory that no longer exists (the session cwd
 * resolver rejects a missing cwd outright).
 */
export function migrateLegacyState(home: string = homedir()): void {
  const legacy = legacyStatePaths(home)
  const target = pluginStateDir(home)
  try {
    const moves: Array<[string, string]> = [
      [legacy.agentsFile, join(target, 'agents.json')],
      [legacy.catalogFile, join(target, 'model-catalog.json')],
      [legacy.workspaces, join(target, 'workspaces')],
    ]
    for (const [from, to] of moves) {
      if (!existsSync(from) || existsSync(to)) continue
      mkdirSync(target, { recursive: true })
      renameSync(from, to)
    }
  } catch {
    // Best effort: a failed move leaves the legacy location readable, and the
    // readers below fall back to it, so no state is lost either way.
  }
}

/**
 * Legacy location of one plugin state file, consulted only when the new
 * location has nothing. Keeps a half-migrated installation (or a move that
 * failed because a file was momentarily locked) fully functional.
 */
export function legacyFallback(name: 'agents' | 'catalog', home: string = homedir()): string {
  const legacy = legacyStatePaths(home)
  return name === 'agents' ? legacy.agentsFile : legacy.catalogFile
}

/**
 * Rewrite an agent definition's recorded workspace paths onto
 * {@link pluginStateDir} after the migration.
 *
 * `cwd` and `allowedCwdRoots` are absolute, user-visible paths stored verbatim,
 * and `resolveSessionCwd` REJECTS a cwd that does not exist — so moving the
 * directory without rewriting the agents that point into it breaks every saved
 * agent. Returns the definition unchanged when it never named the old root.
 */
export function rewriteLegacyWorkspaceRoots(def: AcpAgentDef, home: string = homedir()): AcpAgentDef {
  const from = legacyStatePaths(home).workspaces
  const to = defaultAgentWorkspace(home)
  const swap = (path: string | undefined): string | undefined => {
    if (path === undefined) return undefined
    if (!isUnderPath(path, from)) return path
    return to + path.slice(from.length)
  }
  const cwd = swap(def.cwd)
  const roots = def.allowedCwdRoots?.map(root => swap(root) ?? root)
  const cwdChanged = cwd !== def.cwd
  const rootsChanged = roots !== undefined && roots.some((root, index) => root !== def.allowedCwdRoots?.[index])
  if (!cwdChanged && !rootsChanged) return def
  return { ...def, ...(cwd === undefined ? {} : { cwd }), ...(roots === undefined ? {} : { allowedCwdRoots: roots }) }
}

/**
 * Plugin-owned default execution workspace, anchored to the plugin state dir
 * (`~/.dsh/dsh-ntr/workspaces`).
 *
 * It deliberately does NOT derive from `process.cwd()`: that is wherever the
 * DSH host happened to be launched from, so the "default workspace" used to
 * move around per launch — and, via the `allowedCwdRoots` fallback, it could
 * widen an agent's sandbox to the entire launch directory (in practice `$HOME`
 * when `dsh web` is started from the home dir).
 */
export function defaultAgentWorkspace(home: string = homedir()): string {
  return join(pluginStateDir(home), 'workspaces')
}

/**
 * Where retained failure reports live (`~/.dsh/dsh-ntr/diagnostics`).
 *
 * Under the plugin's own state dir like every other runtime file (constraint
 * 28), so a redirected `DSH_NTR_STATE_DIR` keeps it beside the rest and a test
 * never writes into the real home. Retention itself is bounded by
 * `DIAGNOSTICS_KEPT_FILES` — this directory is a debugging aid, not an archive.
 */
export function diagnosticsDir(home: string = homedir()): string {
  return join(pluginStateDir(home), 'diagnostics')
}

// ---- ACP-mode agent preset ----

/**
 * Preset id of the ACP-mode composition.
 *
 * THREE places must agree on it (no type system spans them): the declaration's
 * `config.id` in `presets/acp/acp.patch.yml` (the bundle patch the roster row
 * comes from), the browser half's `ACP_PRESET_ID` (`src/client/acp-ui.tsx`), and
 * this constant, which the host's session-log readers compare against.
 */
export const ACP_PRESET_ID = 'acp'

/** Same as {@link defaultAgentWorkspace}, best-effort creating it on disk. */
export function ensureDefaultWorkspace(home: string = homedir()): string {
  const dir = defaultAgentWorkspace(home)
  try {
    mkdirSync(dir, { recursive: true })
  } catch { /* best effort: a missing dir is reported when a session starts */ }
  return dir
}

/**
 * How to install one preset's CLI on a machine that does not have it yet.
 *
 * Only commands that were verified against the vendor's own published
 * installer (or the npm registry: package name AND the binary it exposes) get
 * a recipe. A preset without one is NOT "nothing to install" — it is "we do not
 * know a command we are willing to run", and the settings row must not invent
 * one. Every recipe is shown to the user verbatim before it runs; nothing here
 * executes silently.
 */
export type AgentInstallStep =
  /** `npm install -g <package>`; the package exposes the preset's executable. */
  | { kind: 'npm'; package: string; ignoreScripts?: boolean }
  /**
   * The vendor's own installer script. `windows` is optional because a few
   * vendors only document a POSIX one (goose: bash or MSYS2); on a platform
   * with no command there is no button, never a substitute.
   */
  | { kind: 'script'; posix: string; windows?: string }

export type AgentInstallRecipe =
  | AgentInstallStep
  /**
   * Several commands run in order — for an agent whose own CLI ships no ACP
   * endpoint (pi): first the agent body, then its ACP adapter. If any step has
   * no command for the platform, the whole recipe offers nothing.
   */
  | { kind: 'steps'; steps: readonly AgentInstallStep[] }

export interface AgentPreset {
  id: string
  name: string
  description: string
  /**
   * The vendor's own page for this agent (taken from the ACP Registry entry
   * where that link is still live). It is what makes an install command
   * checkable: [docs/agent-presets.md](../../docs/agent-presets.md) records it
   * beside the command, so a reader can go to the source instead of trusting us.
   */
  homepage: string
  executables: string[]
  defaultCommand: string
  defaultArgs: string[]
  /** Initial env entries seeded when creating this preset (e.g. QODERCLI_PATH for CN). */
  defaultEnv?: Record<string, string>
  /**
   * INTERNAL protocol line for a built-in preset: `'v2'` selects the
   * experimental ACP v2 client facade instead of the v1 connection. Never
   * rendered in the settings form and never written from an `agent/save`
   * payload — the preset id is the single owner of this fact (qoder-agent-acp
   * serves sessions over ACP v2 only, so a v1 handshake cannot run it).
   */
  acpProtocol?: 'v2'
  /** Absent = we do not know a verified install command for this preset. */
  install?: AgentInstallRecipe
}

/**
 * Preset roster the settings page offers.
 *
 * Commands mirror the official ACP Registry
 * (`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`) and
 * are confirmed against each CLI's own help or a live `initialize` handshake
 * where the binary is installable. `executables` drives PATH detection only;
 * `defaultCommand` / `defaultArgs` are what is actually spawned.
 *
 * Keep in sync with the browser fallback in `src/client/store/presets.ts`
 * (constraint 7) — same ids, names, descriptions and commands, same order.
 *
 * `install` records the VENDOR'S OWN recommended way in, and nothing else:
 * an npm package whose published `bin` is exactly the executable this preset
 * detects, or the vendor's documented install script (probed live before it was
 * written down). No managed downloads, no guessed package names — a preset with
 * no verifiable command simply carries no recipe.
 */
export const AGENT_PRESETS: AgentPreset[] = [
  {
    id: 'pi',
    name: 'Pi Coding Agent',
    homepage: 'https://pi.dev',
    description: 'Automata / Pi Coding Agent with native ACP bridge support',
    // pi itself speaks no ACP: the preset runs the `pi-acp` adapter, so the
    // adapter (not the bare `pi` CLI) is what "detected" has to mean.
    executables: ['pi-acp'],
    defaultCommand: 'pi-acp',
    defaultArgs: [],
    install: {
      kind: 'steps',
      steps: [
        // pi's official quickstart npm install line (--ignore-scripts is the
        // vendor's own documented flag), then the ACP adapter. Both land in
        // the npm global bin already on PATH, so the running host sees them
        // without a restart.
        { kind: 'npm', package: '@earendil-works/pi-coding-agent', ignoreScripts: true },
        { kind: 'npm', package: 'pi-acp' },
      ],
    },
  },
  {
    id: 'omp',
    name: 'Oh My Pi',
    homepage: 'https://github.com/can1357/oh-my-pi',
    description: 'Oh My Pi (pi-based coding agent) — run as `omp acp` over stdio',
    executables: ['omp'],
    defaultCommand: 'omp',
    defaultArgs: ['acp'],
    install: { kind: 'npm', package: '@oh-my-pi/cli' },
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy Code',
    homepage: 'https://copilot.tencent.com/',
    description: 'Tencent CodeBuddy Code — run as `codebuddy --acp` over stdio',
    executables: ['codebuddy', 'cbc'],
    defaultCommand: 'codebuddy',
    defaultArgs: ['--acp'],
    install: { kind: 'npm', package: '@tencent-ai/codebuddy-code' },
  },
  {
    id: 'doubao',
    name: 'Doubao CLI',
    homepage: 'https://www.doubao.com/',
    description: 'Doubao CLI — run as `doubao acp serve` over stdio (MCP servers are disabled for compatibility)',
    executables: ['doubao'],
    defaultCommand: 'doubao',
    defaultArgs: ['acp', 'serve'],
    // Official npm package (`@bytedance/doubao-cli`, bin `doubao`); its
    // postinstall downloads the native runtime non-interactively on first
    // install. `DOUBAO_CLI_INSTALL_OPERATION` is left unset so install.cjs
    // runs `operation: 'install'`.
    install: { kind: 'npm', package: '@bytedance/doubao-cli' },
  },
  {
    id: 'claude',
    name: 'Claude Code',
    homepage: 'https://github.com/agentclientprotocol/claude-agent-acp',
    description: 'Claude Agent SDK adapter — run as `npx -y @agentclientprotocol/claude-agent-acp` over stdio',
    executables: ['npx'],
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@agentclientprotocol/claude-agent-acp'],
  },
  {
    id: 'codex',
    name: 'Codex',
    homepage: 'https://github.com/agentclientprotocol/codex-acp',
    description: 'OpenAI Codex adapter — run as `npx -y @agentclientprotocol/codex-acp` over stdio',
    executables: ['npx'],
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@agentclientprotocol/codex-acp'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    homepage: 'https://opencode.ai',
    description: 'OpenCode — run as `opencode acp` over stdio',
    executables: ['opencode'],
    defaultCommand: 'opencode',
    defaultArgs: ['acp'],
    // opencode's docs lead with this installer; the ACP Registry entry ships
    // binaries only. Its npm package (`@opencode/cli`, the v1-era
    // `opencode-ai`) is a secondary tab we deliberately do NOT offer, and
    // Windows has no installer at all — the vendor's own page says package
    // managers are unsupported there, so Windows gets the binary download.
    install: {
      kind: 'script',
      posix: 'curl -fsSL https://opencode.ai/v2/install | bash',
    },
  },
  {
    id: 'cursor',
    name: 'Cursor CLI',
    homepage: 'https://cursor.com/docs/cli/acp',
    description: 'Cursor CLI — run as `agent acp` over stdio (legacy alias `cursor-agent acp`)',
    executables: ['agent', 'cursor-agent'],
    defaultCommand: 'agent',
    defaultArgs: ['acp'],
    install: {
      kind: 'script',
      posix: 'curl https://cursor.com/install -fsS | bash',
      // NOT `install.ps1`: that path serves the marketing HTML page. Cursor's
      // documented PowerShell form is the same installer endpoint with the
      // Windows flag, which really returns the script.
      windows: "irm 'https://cursor.com/install?win32=true' | iex",
    },
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    homepage: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview',
    description: 'Qwen Code — run as `qwen --acp` over stdio',
    executables: ['qwen'],
    defaultCommand: 'qwen',
    defaultArgs: ['--acp'],
    install: { kind: 'npm', package: '@qwen-code/qwen-code' },
  },
  {
    id: 'kiro',
    name: 'Kiro',
    homepage: 'https://kiro.dev/docs/cli/acp/',
    description: 'Kiro CLI — run as `kiro-cli acp` over stdio',
    executables: ['kiro-cli'],
    defaultCommand: 'kiro-cli',
    defaultArgs: ['acp'],
    install: {
      kind: 'script',
      posix: 'curl -fsSL https://cli.kiro.dev/install | bash',
      windows: 'irm https://cli.kiro.dev/install.ps1 | iex',
    },
  },
  {
    id: 'qoder',
    name: 'Qoder',
    homepage: 'https://qoder.com',
    description: 'Qoder CLI — run as `qodercli --acp` over stdio',
    executables: ['qodercli'],
    defaultCommand: 'qodercli',
    defaultArgs: ['--acp'],
    install: { kind: 'npm', package: '@qoder-ai/qodercli' },
  },
  {
    id: 'qoder-cn',
    name: 'Qoder CN',
    homepage: 'https://qoder.com.cn',
    description: 'Qoder CLI (China) — run as `qoderclicn --acp` over stdio',
    executables: ['qoderclicn'],
    defaultCommand: 'qoderclicn',
    defaultArgs: ['--acp'],
  },
  {
    id: 'qoder-acp',
    name: 'Qoder (ACP v2)',
    homepage: 'https://github.com/dream2333/qoder-agent-acp',
    description: 'Qoder via qoder-agent-acp — ACP v2 adapter with native subagent sessions',
    executables: ['qoder-agent-acp'],
    defaultCommand: 'qoder-agent-acp',
    defaultArgs: [],
    install: { kind: 'npm', package: 'qoder-agent-acp' },
    acpProtocol: 'v2',
  },
  {
    id: 'qoder-cn-acp',
    name: 'Qoder CN (ACP v2)',
    homepage: 'https://github.com/dream2333/qoder-agent-acp',
    description: 'Qoder CN via qoder-agent-acp — ACP v2 adapter with QODERCLI_PATH=qoderclicn',
    executables: ['qoder-agent-acp'],
    defaultCommand: 'qoder-agent-acp',
    defaultArgs: [],
    defaultEnv: { QODERCLI_PATH: 'qoderclicn' },
    install: { kind: 'npm', package: 'qoder-agent-acp' },
    acpProtocol: 'v2',
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    homepage: 'https://antigravity.google/docs/ide/extensions',
    description: 'Antigravity — run as `agy acp --dangerously-skip-permissions` over stdio',
    executables: ['agy'],
    defaultCommand: 'agy',
    // Sub-agent permission prompts never reach ACP; without auto-approve the turn hangs.
    defaultArgs: ['acp', '--dangerously-skip-permissions'],
    install: {
      kind: 'script',
      posix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
    },
  },
  {
    id: 'grok',
    name: 'Grok Build',
    homepage: 'https://x.ai/cli',
    description: 'Grok Build — run as `grok agent stdio` over stdio',
    executables: ['grok'],
    defaultCommand: 'grok',
    // `grok` has no `acp` subcommand: the ACP server is `grok agent stdio`.
    defaultArgs: ['agent', 'stdio'],
    // No install recipe on purpose: `@xai-official/grok` exists, but its npm
    // `latest` tag still points at 0.1.4 while the ACP-capable 1.0.x line is
    // unpublished to it — `npm i -g` would install the wrong CLI.
  },
  // Vendor CLIs whose own binary speaks ACP: one preset per agent, command
  // equal to the executable the vendor installs.
  {
    id: 'gemini',
    name: 'Gemini CLI',
    homepage: 'https://geminicli.com',
    description: 'Gemini CLI — run as `gemini --acp` over stdio',
    executables: ['gemini'],
    defaultCommand: 'gemini',
    defaultArgs: ['--acp'],
    install: { kind: 'npm', package: '@google/gemini-cli' },
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    homepage: 'https://github.com/features/copilot/cli/',
    description: 'GitHub Copilot CLI — run as `copilot --acp` over stdio',
    executables: ['copilot'],
    defaultCommand: 'copilot',
    defaultArgs: ['--acp'],
    install: { kind: 'npm', package: '@github/copilot' },
  },
  {
    id: 'cline',
    name: 'Cline',
    homepage: 'https://cline.bot/cli',
    description: 'Cline CLI — run as `cline --acp` over stdio',
    executables: ['cline'],
    defaultCommand: 'cline',
    defaultArgs: ['--acp'],
    // The ACP Registry entry (`cline`) is this npm package, bin `cline`.
    install: { kind: 'npm', package: 'cline' },
  },
  {
    id: 'kilo',
    name: 'Kilo Code',
    homepage: 'https://kilo.ai/',
    description: 'Kilo Code CLI — run as `kilo acp` over stdio',
    executables: ['kilo', 'kilocode'],
    defaultCommand: 'kilo',
    defaultArgs: ['acp'],
    install: { kind: 'npm', package: '@kilocode/cli' },
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    homepage: 'https://moonshotai.github.io/kimi-code/',
    description: 'Kimi Code CLI — run as `kimi acp` over stdio',
    executables: ['kimi'],
    defaultCommand: 'kimi',
    defaultArgs: ['acp'],
    // ACP Registry id `kimi-code`: the npm distribution exposes `kimi`.
    install: { kind: 'npm', package: '@moonshot-ai/kimi-code' },
  },
  {
    id: 'auggie',
    name: 'Auggie CLI',
    homepage: 'https://www.augmentcode.com/',
    description: 'Augment Auggie — run as `auggie --acp` over stdio',
    executables: ['auggie'],
    defaultCommand: 'auggie',
    defaultArgs: ['--acp'],
    install: { kind: 'npm', package: '@augmentcode/auggie' },
  },
  {
    id: 'goose',
    name: 'Goose',
    homepage: 'https://block.github.io/goose/',
    description: 'Block Goose — run as `goose acp` over stdio',
    executables: ['goose'],
    defaultCommand: 'goose',
    defaultArgs: ['acp'],
    // The vendor documents this script for macOS, Linux, and Windows-via-Git-Bash
    // only; there is no PowerShell installer, so Windows gets no button.
    install: {
      kind: 'script',
      posix: 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
    },
  },
  {
    id: 'junie',
    name: 'JetBrains Junie',
    homepage: 'https://junie.jetbrains.com',
    description: 'JetBrains Junie — run as `junie --acp=true` over stdio',
    executables: ['junie'],
    defaultCommand: 'junie',
    defaultArgs: ['--acp=true'],
    install: {
      kind: 'script',
      posix: 'curl -fsSL https://junie.jetbrains.com/install.sh | bash',
      windows: 'irm https://junie.jetbrains.com/install.ps1 | iex',
    },
  },
  {
    id: 'devin',
    name: 'Devin',
    homepage: 'https://docs.devin.ai/cli',
    description: 'Devin CLI — run as `devin acp` over stdio',
    executables: ['devin'],
    defaultCommand: 'devin',
    defaultArgs: ['acp'],
    install: {
      kind: 'script',
      posix: 'curl -fsSL https://cli.devin.ai/install.sh | bash',
      // The CLI docs spell this one out; it is byte-identical to the
      // `cli.devin.ai/install.ps1` alias.
      windows: 'irm https://static.devin.ai/cli/setup.ps1 | iex',
    },
  },
  {
    id: 'vibe',
    name: 'Mistral Vibe',
    homepage: 'https://mistral.ai/products/vibe',
    description: 'Mistral Vibe — run as `vibe-acp` over stdio',
    executables: ['vibe-acp'],
    defaultCommand: 'vibe-acp',
    defaultArgs: [],
    install: {
      kind: 'script',
      // The bash installer installs uv if needed and installs/upgrades
      // `mistral-vibe` (which exports `vibe-acp`). Windows has no single-line
      // installer (`install.ps1` does not exist); official docs list two steps
      // (`uv` then `uv tool install --python 3.14 mistral-vibe`).
      posix: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
    },
  },
  // ACP bridge packages: the npm package itself is the ACP server (same shape
  // as `claude` / `codex` above), so nothing is expected on PATH.
  {
    id: 'glm',
    name: 'GLM Agent',
    homepage: 'https://github.com/stefandevo/glm-acp-agent',
    description: 'GLM Agent ACP bridge — run as `npx -y glm-acp-agent` over stdio',
    executables: ['npx'],
    defaultCommand: 'npx',
    defaultArgs: ['-y', 'glm-acp-agent'],
  },
  {
    id: 'phanthy',
    name: 'Phanthy Code',
    homepage: 'https://code.phanthy.com',
    description: 'Phanthy Code — run as `phanthy-codeo acp` over stdio; routes through the PhanthyWork desktop sidecar (Windows; needs Bun on PATH)',
    executables: ['phanthy-codeo'],
    defaultCommand: 'phanthy-codeo',
    defaultArgs: ['acp'],
    // npm package `bin` is `phanthy-codeo`; its shebang requires Bun on PATH.
    install: { kind: 'npm', package: '@phanthy/phanthy-codeo' },
  },
]
