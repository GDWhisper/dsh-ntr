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
- **—** means no verified command exists. The preset still works if the CLI is
  already installed; it just has no install button.

The table is kept in step with the code by `tests/bridge/install-plan.spec.ts`,
which compares every cell (including both platforms) against the resolver.

| Agent | id | 官网 | 安装（macOS / Linux） | 安装（Windows） | 依据 |
|---|---|---|---|---|---|
| Pi Coding Agent | `pi` | https://pi.dev | — | — | `pi-acp` 只是适配器，需先有 `pi` 本体 |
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
| Mistral Vibe | `vibe` | https://mistral.ai/products/vibe | — | — | PyPI 包未确认会提供 `vibe-acp` |
| GLM Agent | `glm` | https://github.com/stefandevo/glm-acp-agent | — | — | Registry `glm-acp-agent`（npx），无需安装 |
