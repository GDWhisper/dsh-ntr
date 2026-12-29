# Agent presets: official sites and install commands

Every preset in `AGENT_PRESETS` (`src/bridge/state-paths.ts`) records the
vendor's **own** recommended way in — nothing we made up — plus the official
page it came from. That page is what makes the settings page's "一键安装"
checkable: the command it shows is the one below, for the platform that has it.

- **npm** rows name a package whose published `bin` is exactly the executable
  the preset detects, and whose agent still ships an `npx` entry in the
  [ACP Registry](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json).
  Where a vendor has stopped leading with npm (opencode), it is **not** offered.
- **脚本** rows are the vendor's own installer. Each URL was fetched and its
  response checked (a `200` that is an HTML page is not an installer — Cursor's
  `install.ps1` is exactly that trap). A vendor that documents only one platform
  (goose) shows `—` on the other; we never substitute a command.
- **多步** rows run several verified commands in order — currently only pi,
  whose own CLI ships no ACP endpoint: the agent body first, then its `pi-acp`
  adapter. Each step is one of the two kinds above; if any step has no command
  for the platform, the whole row shows `—`. pi's body step is the exact npm
  line from pi's official quickstart (`npm install -g --ignore-scripts
  @earendil-works/pi-coding-agent`, where the docs also state a normal npm
  install needs no dependency lifecycle scripts); the adapter is `pi-acp` from
  the npm registry (repository `svkozak/pi-acp`, bin `pi-acp`).
- **—** means no verified command exists. The preset still works if the CLI is
  already installed; it just has no install button.

The table is kept in step with the code by `tests/bridge/install-plan.spec.ts`,
which compares every cell (including both platforms) against the resolver.

| Agent | id | 官网 | 安装（macOS / Linux） | 安装（Windows） | 依据 |
|---|---|---|---|---|---|
| Pi Coding Agent | `pi` | https://pi.dev | `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`<br>`npm install -g pi-acp` | `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`<br>`npm install -g pi-acp` | 官网 quickstart 的 npm 安装行 + ACP 适配器 `pi-acp`（`pi` 本体不自带 ACP） |
| Oh My Pi | `omp` | https://github.com/can1357/oh-my-pi | `npm install -g @oh-my-pi/cli` | `npm install -g @oh-my-pi/cli` | npm 包 `bin` = `omp` |
| CodeBuddy Code | `codebuddy` | https://copilot.tencent.com/ | `npm install -g @tencent-ai/codebuddy-code` | `npm install -g @tencent-ai/codebuddy-code` | Registry `codebuddy-code`（npx） |
| Claude Code | `claude` | https://github.com/agentclientprotocol/claude-agent-acp | — | — | Registry `claude-acp`（npx），无需安装 |
| Codex | `codex` | https://github.com/agentclientprotocol/codex-acp | — | — | Registry `codex-acp`（npx），无需安装 |
| OpenCode | `opencode` | https://opencode.ai | `curl -fsSL https://opencode.ai/v2/install \| bash` | — | 官网安装页；npm 已非首选，Windows 走官网二进制包 |
| Cursor CLI | `cursor` | https://cursor.com/docs/cli/acp | `curl https://cursor.com/install -fsS \| bash` | `irm 'https://cursor.com/install?win32=true' \| iex` | 官网安装脚本（`install.ps1` 实为 HTML，不用） |
| Qwen Code | `qwen` | https://qwenlm.github.io/qwen-code-docs/en/users/overview | `npm install -g @qwen-code/qwen-code` | `npm install -g @qwen-code/qwen-code` | Registry `qwen-code`（npx） |
| Kiro | `kiro` | https://kiro.dev/docs/cli/acp/ | `curl -fsSL https://cli.kiro.dev/install \| bash` | `irm https://cli.kiro.dev/install.ps1 \| iex` | 官网安装文档 |
| Qoder | `qoder` | https://qoder.com | `npm install -g @qoder-ai/qodercli` | `npm install -g @qoder-ai/qodercli` | Registry `qoder`（npx） |
| Qoder CN | `qoder-cn` | https://qoder.com.cn | — | — | 未找到 CN 版发布包 |
| Qoder (ACP v2) | `qoder-acp` | https://github.com/dream2333/qoder-agent-acp | `npm install -g qoder-agent-acp` | `npm install -g qoder-agent-acp` | 社区 ACP v2 适配器（非 Qoder 官方）；支持原生子代理会话 |
| Antigravity CLI | `agy` | https://antigravity.google/docs/ide/extensions | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `irm https://antigravity.google/cli/install.ps1 \| iex` | 官网安装脚本 |
| Grok Build | `grok` | https://x.ai/cli | — | — | npm 包 `latest` 仍指向 0.1.4，会装错版本 |
| Gemini CLI | `gemini` | https://geminicli.com | `npm install -g @google/gemini-cli` | `npm install -g @google/gemini-cli` | Registry `gemini`（npx） |
| GitHub Copilot | `copilot` | https://github.com/features/copilot/cli/ | `npm install -g @github/copilot` | `npm install -g @github/copilot` | Registry `github-copilot-cli`（npx） |
| Cline | `cline` | https://cline.bot/cli | `npm install -g cline` | `npm install -g cline` | Registry `cline`（npx） |
| Kilo Code | `kilo` | https://kilo.ai/ | `npm install -g @kilocode/cli` | `npm install -g @kilocode/cli` | Registry `kilo`（npx） |
| Kimi Code | `kimi` | https://moonshotai.github.io/kimi-code/ | `npm install -g @moonshot-ai/kimi-code` | `npm install -g @moonshot-ai/kimi-code` | Registry `kimi-code`（npx） |
| Auggie CLI | `auggie` | https://www.augmentcode.com/ | `npm install -g @augmentcode/auggie` | `npm install -g @augmentcode/auggie` | Registry `auggie`（npx） |
| Goose | `goose` | https://block.github.io/goose/ | `curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh \| CONFIGURE=false bash` | — | 官网安装页；官方未提供 PowerShell 安装器 |
| JetBrains Junie | `junie` | https://junie.jetbrains.com | `curl -fsSL https://junie.jetbrains.com/install.sh \| bash` | `irm https://junie.jetbrains.com/install.ps1 \| iex` | 官网安装脚本 |
| Devin | `devin` | https://docs.devin.ai/cli | `curl -fsSL https://cli.devin.ai/install.sh \| bash` | `irm https://static.devin.ai/cli/setup.ps1 \| iex` | 官网安装文档 |
| Mistral Vibe | `vibe` | https://mistral.ai/products/vibe | `curl -LsSf https://mistral.ai/vibe/install.sh \| bash` | — | 官网安装脚本；`pyproject.toml` 已导出 `vibe-acp`，官方未提供 PowerShell 安装器（Windows 需先装 `uv` 再 `uv tool install --python 3.14 mistral-vibe`） |
| GLM Agent | `glm` | https://github.com/stefandevo/glm-acp-agent | — | — | Registry `glm-acp-agent`（npx），无需安装 |
| Phanthy Code | `phanthy` | https://code.phanthy.com | `npm install -g @phanthy/phanthy-codeo` | `npm install -g @phanthy/phanthy-codeo` | npm 包 `bin` = `phanthy-codeo`（shebang 需要 Bun 在 PATH） |

## Phanthy Code: the PhanthyWork sidecar

`phanthy-codeo acp` speaks ACP on stdio, but the upstream API only authorizes
inference through the PhanthyWork desktop app: the app runs a `claude-sidecar`
child exposing a localhost `/v1/messages` proxy, and the CLI's provider is
pointed at it with `provider.phanthy.options.baseURL` inside
`PHANTHY_CODEO_CONFIG_CONTENT`. Without it the CLI is rejected (standalone
requests get `request_not_authorized`, or “free users cannot use the CLI” on a
free plan).

The host resolves this for any agent whose configured program name
(`configuredProgramKey(def.command)`) is `phanthy-codeo` — the preset id alone
is not enough, so a custom agent named `phanthy` that runs another binary is
never touched (Windows only, `src/bridge/phanthy-sidecar.ts`):

1. find the `claude-sidecar` process, list its localhost LISTENING ports, and
   pick the one that answers `POST /v1/messages` with `401` (async `tasklist` /
   `netstat` calls, so the host event loop is never blocked);
2. if no proxy is listening, locate `PhanthyWork.exe` (common install paths or
   the uninstall entry's `DisplayIcon` / `InstallLocation`) and start it
   silently in the tray with `--autostart` (concurrent cold starts of the same
   executable share one launch), then poll for up to 30 seconds — a teardown
   of the starting agent cancels the wait immediately;
3. inject the proxy `baseURL` into the child env, preserving the rest of the
   user's `PHANTHY_CODEO_CONFIG_CONTENT` (malformed JSON is logged before it
   is replaced).

If the desktop app is not installed the agent is still launched against the
direct endpoint, so paid plans that allow standalone CLI keep working; the
fallback is written to the agent's stderr log. Environment variables are read
from the host env and the agent's own `env` (settings panel) with `def.env`
winning:

- `PHANTHY_WORK_EXE` — override the desktop executable path (a missing path is
  logged);
- `DSH_NTR_PHANTHY_AUTOSTART=0` — never start the desktop automatically;
- `DSH_NTR_PHANTHY_SIDECAR=0` — disable the whole discovery/injection path;
- an explicit `provider.phanthy.options.baseURL` in the agent's
  `PHANTHY_CODEO_CONFIG_CONTENT` is kept as-is (e.g. a paid plan pointing at
  the direct endpoint) instead of being overwritten.

The desktop app must stay running (tray is enough; closing its window does not
quit it) for the sidecar proxy to exist.
