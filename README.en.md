# dsh-ntr

English | [简体中文](./README.md)

Chat with any **ACP agent** (CodeBuddy, Pi, Oh My Pi, Claude Code, OpenCode, Qoder, …) right inside the web/desktop app of [DSH (DeepSeek Harness)](https://github.com/deepseek-ai/deepseek-harness), using the interface you already know.

**DSH provides the interface; the agent provides the capability.** The conversation list, composer, side panel, and message rendering come from DSH; reasoning, tool execution, file access, and permission decisions run autonomously inside the agent's own process. Model selection, thinking level, and permission modes belong to the agent and are never written to DSH's global model settings.

> **NTR = Negotiated Target Routing**: the host acts as an ACP client, negotiates capabilities and permissions with the target agent, and hands each turn over to it.

- **Any ACP agent**: ships with presets aligned to the official ACP Registry and works with any stdio agent launched as `xxx --acp`.
- **Native streaming UX**: replies, thinking, tool calls (inlined in the main chat), and plans stream live.
- **Verbatim permissions & `/` commands**: permission modes, approval prompts, and slash commands come straight from the agent without DSH intercepting them.
- **Isolated & resumable sessions**: run multiple conversations concurrently; reconnect backfills history, and agents declaring `session/load` resume automatically after crashes or idle release.
- **Idle release & Windows ready**: idle processes exit after 30 minutes by default (configurable or off); globally installed npm agents launch and shut down cleanly on Windows.
- **Optional native delegation (`acp_delegate`)**: off by default; when enabled, DSH native models can delegate standalone tasks to configured ACP agents (see [design plan](./docs/plan/acp-delegate-subagent.md)).

![Choose the workspace and NTR mode above the composer on the DSH new-session screen](./docs/images/ntr-mode.jpg)

<details>
<summary>More screenshots (add agent / conversation view)</summary>

![The "Add agent" wizard in NTR settings: browse and choose an ACP agent to connect](./docs/images/ntr-agents.jpg)

![dsh-ntr: an NTR conversation with an ACP agent inside DSH, with models, thinking level, and tool activity in the native UI](./docs/images/ntr-session.png)

</details>

---

## Installation

This plugin is a DSH **bundle**: its config patch and NTR-mode preset take effect **automatically** after installation, with no manual config editing.

### Option 1: from the official UI (recommended)

Open **Plugins** in DSH's sidebar → **Add plugin** → enter `dsh-ntr` → install and refresh the page.

> DSH keeps a 24-hour safety window on npm: releases published within 24 hours are not treated as latest. Include an explicit version to get a new release immediately, e.g. `dsh-ntr@0.8.4`.

### Option 2: from npm

```bash
dsh plugin --profile web add dsh-ntr@latest
```

> Run the same command to upgrade. **Always pass `@latest`**, or the package manager keeps pinning the initial version and `update` won't unpin it afterwards.

<details>
<summary>Other install options (dsh-market / from source)</summary>

### Option 3: via the [dsh-market](https://github.com/dsh-market/dsh-market) plugin market

```bash
dsh plugin --profile web add dshmarket
```

Restart `dsh web`, open **Plugins → Plugin Market** (**Settings → Plugin Market** on older hosts), search for `dsh-ntr`, install in one click, and refresh; DSH Desktop ships with this market built in. Its catalog comes from [awesome-dsh-plugin](https://awesome-dsh-plugin.com) (refreshed daily) — use Option 2 if not listed yet.

### Option 4: from source (requires Node.js ≥ 22.12.0)

```bash
git clone https://github.com/GDWhisper/dsh-ntr.git
cd dsh-ntr
npm install
npm run build
dsh plugin --profile web add ./
```

To upgrade: `git pull` → `npm run build` → restart `dsh web` (`add ./` installs via `link:`). `--profile <name>` is required; manage DSH Desktop from its own Plugins page rather than the CLI. If switching back to npm/market triggers `EPERM ... zod`, see the FAQ below.

</details>

---

## Quick start

**Prerequisites**: DSH (web or desktop) and at least one ACP-capable terminal agent (e.g. `qodercli`, `codebuddy`, Claude Code, Codex, OpenCode, Gemini CLI).

**1. Connect an agent**

1. Open **Settings → NTR**.
2. Click **Add agent**, pick a preset, or choose the **Custom** card to open **New Custom Agent** and enter a single-line launch command (e.g. `codebuddy --acp`).
3. Click **Test** to verify the handshake (stderr tail is shown on failure), then save.

**2. Start talking**

1. Create a conversation and select **NTR mode**.
2. Pick an agent in the **NTR base** at the end of the composer.
3. Send a message: conversation and inline tool activity appear in the main chat; switch to the read-only **NTR** tab in the header for background subagent reports, full outputs, plans, and unified diffs.

---

## Core UI & rules

| UI / Concept | Behavior |
|---|---|
| **NTR base & session lock** | Shown only in NTR mode (normal chats keep DSH's native selector). **One conversation, one agent**: the first turn locks the agent into a read-only tag on the composer's top edge (custom icon or `NTR · <agent>`); start a new chat to switch agents. Empty failed/cancelled first turns roll back the lock. |
| **Model / thinking / Advanced** | Independent chips populated directly by the agent; extra config options appear under an **Advanced** base on the left. All remain switchable after locking. |
| **`/` commands** | Pops the agent's own declared commands (cached before the first turn) and sends the full line verbatim; DSH's same-named commands (`/model`, `/permission`, etc.) are not intercepted. |
| **Approvals & permission modes** | Approval cards appear above the composer (mirrored in Settings) with the agent's exact options. Permission modes (e.g. `Always Ask` / `Plan`) are agent-defined; set a starting point under the agent's **Advanced → Default Mode**. |
| **NTR tab** | Read-only header tab streaming plans/todos, full tool outputs (collapsed by default), unified diffs with `+N -M` counts, and usage. |
| **Settings → NTR** | Manage agents, set default, test handshake, configure workspaces and visible models (all on by default; trim long lists here). **Processes** tunes idle release; **Subagents** sets `acp_delegate` global guidance and time limit, per-agent in-chat NTR delegation switches (`allowChatDelegate`, separate from `acp_delegate`), and worker defaults (hidden if the host lacks the RPC). |
| **Workspace** | Follows the directory selected in the DSH sidebar. Agents that pin cwd at startup are relocated when idle; live conversations are never interrupted. |

> **Note**: DSH's own "Access mode" (read-only / workspace write / full) cannot control external agent processes; only the agent's permission mode and approval prompts apply.

---

## FAQ

**Will this trigger platform risk controls, bans, or forward my requests?**
No forwarding occurs. The plugin only starts the agent's local ACP entry point and communicates over ACP without touching platform APIs — the same as running the agent directly in a terminal. Official channels within platform terms are normally fine; third-party endpoints or out-of-scope use are outside support and at your own risk.

**Agent stuck, or replied with an empty bubble?**
Click Stop: the plugin cancels and force-finalizes if needed, and silent stalls are finalized too. Agents declaring `session/load` auto-restart and resume on the next message; others reset (empty first turns roll back the lock). Some agents treat auth/billing/quota errors as normal completion, so the plugin appends a warning on empty replies.

**`EPERM ... zod` after switching from source install to npm / market?**
Stale `node_modules` left by `link:` (failing path contains `node_modules/dsh-ntr/node_modules/.pnpm/...`) shadows the new dependencies. Uninstall `dsh-ntr` in the plugin manager, delete `~/.dsh/profiles/<profile>/node_modules/dsh-ntr` (or just its nested `node_modules`), then reinstall and restart. On Desktop, use the app's Plugins page.

**Every ACP tool card fails under the Auto permission preset?**
Under Auto, the host runs an experimental auto-review that prompts the session model, which an NTR session will not forward to the external agent — so cards fail in red even though the agent's tools still ran in its own process. Switch to a non-Auto permission preset.

**`Error: unknown tool "xxx"` followed by "Tool added"?**
Host display-layer noise from tool-set freezing, not a failed tool call. The plugin pre-registers `dsh_ntr__acp_tool_call` at mount to fold all calls under one name, so normal paths no longer show it; it may still appear once if mounting happened after the first request assembly or fell back to lazy registration. Real output stays in the NTR tab.

**Why does intermediate narration remain below "Completed in …"?**
Default DSH display setting. Open **Settings → General → Replies After Collapse → Final answer only** to keep only the final reply visible; intermediate text stays in the "Completed" disclosure and the NTR tab.

---

## Development & contributing

- **Configuration reference & implementation notes**: manual YAML config, `mcpServers` format, build/test commands, git hooks, and implementation notes live in [docs/configuration-reference.md](./docs/configuration-reference.md).
- **Rules & design docs**: hard constraints are in [AGENTS.md](./AGENTS.md); additional design docs are indexed in [docs/README.md](./docs/README.md).
- **Contributing**: open PRs from a fork targeting `main` (branch-protected, at least one approval required); see [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

This project is licensed under the [Apache 2.0 License](LICENSE).
