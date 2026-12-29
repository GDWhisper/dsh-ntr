<div align="center">

<img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/logo-badge.svg" alt="dsh-ntr" width="68" height="68" />

<h1>dsh-ntr</h1>

<p><b>Chat with any ACP agent right inside DSH</b></p>

<p><sub>DSH provides the interface; the agent provides the capability · NTR = Negotiated Target Routing</sub></p>

<p>
  <a href="https://www.npmjs.com/package/dsh-ntr"><img alt="npm" src="https://img.shields.io/npm/v/dsh-ntr?style=flat-square&color=4d6bfe" /></a>
  <a href="https://www.npmjs.com/package/dsh-ntr"><img alt="npm monthly downloads" src="https://img.shields.io/npm/dm/dsh-ntr?style=flat-square&color=10b981" /></a>
  <a href="https://www.npmjs.com/package/dsh-ntr"><img alt="npm total downloads" src="https://img.shields.io/npm/dt/dsh-ntr?style=flat-square&color=0ea5e9" /></a>
  <a href="./LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" /></a>
  <img alt="Node 22.12+" src="https://img.shields.io/badge/node-%E2%89%A522.12-339933?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" />
  <img alt="Protocol: ACP" src="https://img.shields.io/badge/protocol-ACP-7c3aed?style=flat-square" />
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748b?style=flat-square" />
</p>

<p>
  <a href="./README.md">简体中文</a> · <b>English</b>
</p>

<p>
  <a href="#features">Features</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#ui--rules">UI & rules</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="./docs/configuration-reference.md">Dev docs</a>
</p>

</div>

```bash
dsh plugin --profile web add dsh-ntr@latest
```

<div align="center">
  <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/ntr-mode.jpg" alt="Choose the workspace and NTR mode above the composer on the DSH new-session screen" width="100%" />
  <sub>Pick a workspace and NTR mode on the DSH new-session screen — UI comes from DSH, while models, thinking, tools, and permissions run autonomously inside the agent's own process.</sub>
</div>

<details>
<summary><b>More screenshots</b> (add agent / conversation view)</summary>

<div align="center">
  <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/ntr-agents.jpg" alt="The Add agent wizard in NTR settings: browse and choose an ACP agent to connect" width="100%" />
  <sub>Ships with presets aligned to the official ACP Registry, plus custom launch commands.</sub>
  <br /><br />
  <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/ntr-session.png" alt="dsh-ntr: an NTR conversation with an ACP agent inside DSH, with models, thinking level, and tool activity in the native UI" width="100%" />
  <sub>Replies, thinking, and inline tool activity stay in the main chat; full outputs, plans, and diffs stream live to the read-only NTR tab.</sub>
</div>

</details>

---

## Features

Connect CodeBuddy, Pi, Oh My Pi, Claude Code, OpenCode, Qoder, and other ACP agents inside the [DSH (DeepSeek Harness)](https://github.com/deepseek-ai/deepseek-harness) web/desktop app — **never touching DSH's global model settings**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/arch-en-dark.svg" />
    <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/arch-en-light.svg" alt="DSH UI shell connects via /acp and SSE through dsh-ntr to any autonomous ACP agent process" width="100%" />
  </picture>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Any ACP agent</b><br />
      Common presets aligned to the official ACP Registry, plus any stdio agent launched as <code>xxx --acp</code>.
    </td>
    <td width="50%" valign="top">
      <b>Native streaming UX</b><br />
      Replies, thinking, tool calls (inlined in the main chat), and plans stream live; full outputs and diffs live in the read-only <b>NTR</b> tab.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>Verbatim permissions & <code>/</code> commands</b><br />
      Permission modes, approval prompts, and slash commands come straight from the agent without DSH intercepting them.
    </td>
    <td width="50%" valign="top">
      <b>Isolated & resumable sessions</b><br />
      Concurrent chats stay isolated; reconnect backfills history, and <code>session/load</code> agents resume after crashes or idle release.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>Idle release & Windows ready</b><br />
      Idle processes exit after 30 minutes by default (configurable or off); globally installed npm agents launch and shut down cleanly on Windows.
    </td>
    <td width="50%" valign="top">
      <b>Optional native delegation (<code>acp_delegate</code>)</b><br />
      Off by default; when enabled, DSH native models can delegate standalone tasks to configured ACP agents (<a href="./docs/plan/acp-delegate-subagent.md">design plan</a>).
    </td>
  </tr>
</table>

---

## Installation

This plugin is a DSH **bundle**: its config patch and NTR-mode preset take effect **automatically** after installation, with no manual config editing.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Option 1: official UI (recommended)</b><br /><br />
      Open <b>Plugins → Add plugin</b> in DSH's sidebar, enter <code>dsh-ntr</code>, install, and refresh.<br /><br />
      <sub>DSH keeps a 24-hour safety window on npm; pass an explicit version to get a just-published release immediately, e.g. <code>dsh-ntr@0.8.9</code>.</sub>
    </td>
    <td width="50%" valign="top">
      <b>Option 2: npm</b><br /><br />
      <code>dsh plugin --profile web add dsh-ntr@latest</code><br /><br />
      <sub>Run the same command to upgrade. <b>Always pass <code>@latest</code></b>, or the package manager pins the initial version and <code>update</code> won't unpin it.</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>Other install options</b> (dsh-market / from source)</summary>

### dsh-market plugin market

```bash
dsh plugin --profile web add dshmarket
```

Restart `dsh web`, open **Plugins → Plugin Market** (**Settings → Plugin Market** on older hosts), search `dsh-ntr`, install in one click, and refresh; DSH Desktop ships with this market built in. Its catalog comes from [awesome-dsh-plugin](https://awesome-dsh-plugin.com) (refreshed daily) — use npm if not listed yet.

### From source (requires Node.js ≥ 22.12.0)

```bash
git clone https://github.com/GDWhisper/dsh-ntr.git
cd dsh-ntr
npm install && npm run build
dsh plugin --profile web add ./
```

To upgrade: `git pull` → `npm run build` → restart `dsh web` (`add ./` installs via `link:`). `--profile <name>` is required; manage DSH Desktop from its own Plugins page rather than the CLI. If switching back to npm/market triggers `EPERM ... zod`, see the FAQ below.

</details>

---

## Quick start

> **Prerequisites**: DSH (web or desktop) and at least one ACP-capable terminal agent (e.g. `qodercli`, `codebuddy`, Claude Code, Codex, OpenCode, Gemini CLI).

<table>
  <tr>
    <td width="50%" valign="top">
      <b>1. Connect an agent</b>
      <ol>
        <li>Open <b>Settings → NTR</b>.</li>
        <li>Click <b>Add agent</b>, pick a preset, or choose the <b>Custom</b> card to open <b>New Custom Agent</b> and enter a launch command (e.g. <code>codebuddy --acp</code>).</li>
        <li>Click <b>Test</b> to verify the handshake (stderr tail is shown on failure), then save.</li>
      </ol>
    </td>
    <td width="50%" valign="top">
      <b>2. Start talking</b>
      <ol>
        <li>Create a conversation and select <b>NTR mode</b>.</li>
        <li>Pick an agent in the <b>NTR base</b> at the end of the composer.</li>
        <li>Send a message: chat and inline tool activity appear in the main view; background subagent reports, full outputs, plans, and unified diffs live in the read-only <b>NTR</b> tab.</li>
      </ol>
    </td>
  </tr>
</table>

> **Qoder native subagents**: the agent picker also offers **Qoder (ACP v2)** and **Qoder CN (ACP v2)** presets backed by the community ACP v2 adapter [`qoder-agent-acp`](https://github.com/dream2333/qoder-agent-acp) (install it with `npm install -g qoder-agent-acp` and keep `qodercli` / `qoderclicn` signed in; the CN preset seeds `QODERCLI_PATH=qoderclicn` so it keeps its own `~/.qoder-cn` login). They report Qoder's native subagents as separate ACP v2 child sessions, so their steps stay out of the main chat and appear in the subagent panel with full detail. The original **Qoder** (`qodercli --acp`) and **Qoder CN** (`qoderclicn --acp`) presets are unchanged. Any other ACP v2-only agent can also be added as a custom agent directly: NTR starts on v1, detects when the agent supports v2 only, and reconnects with ACP v2 automatically — no extra setting is required.

---

## UI & rules

| UI / Concept | Behavior |
|---|---|
| **NTR base & session lock** | Shown only in NTR mode (normal chats keep DSH's native selector). **One conversation, one agent**: the first turn locks the agent into a read-only tag on the composer's top edge (custom/brand icon or NTR logo + `<agent>`); start a new chat to switch agents. Empty failed/cancelled first turns roll back the lock. |
| **Model / thinking / Advanced** | Independent chips populated directly by the agent; extra config options appear under an **Advanced** base on the left. All remain switchable after locking. |
| **`/` commands** | Pops the agent's own declared commands (cached before the first turn) and sends the full line verbatim; DSH's same-named commands (`/model`, `/permission`, etc.) are not intercepted. |
| **Approvals & permission modes** | Approval cards appear above the composer (mirrored in Settings) with the agent's exact options. Permission modes (e.g. `Always Ask` / `Plan`) are agent-defined; set a starting point under Settings **Advanced → Default Mode**. |
| **NTR tab** | Read-only header tab streaming plans/todos, full tool outputs (collapsed by default), unified diffs with `+N -M` counts, and usage. |
| **Settings → NTR** | Manage agents, set default, test handshake, configure workspaces and visible models (all on by default; trim long lists here). **Processes** tunes idle release; **Subagents** sets `acp_delegate` global guidance and time limit, per-agent in-chat NTR delegation switches (`allowChatDelegate`, separate from `acp_delegate`), and worker defaults (hidden if the host lacks the RPC). |
| **Workspace** | Follows the directory selected in the DSH sidebar. Agents that pin cwd at startup are relocated when idle; live conversations are never interrupted. |

> **Note**: DSH's own "Access mode" (read-only / workspace write / full) cannot control external agent processes; only the agent's permission mode and approval prompts apply.

---

## FAQ

<details>
<summary><b>Will this trigger platform risk controls, bans, or forward my requests?</b></summary>

No forwarding occurs. The plugin only starts the agent's local ACP entry point and communicates over ACP without touching platform APIs — the same as running the agent directly in a terminal. Official channels within platform terms are normally fine; third-party endpoints or out-of-scope use are outside support and at your own risk.

</details>

<details>
<summary><b>Agent stuck, or replied with an empty bubble?</b></summary>

Click Stop: the plugin cancels and force-finalizes if needed, and silent stalls are finalized too. Agents declaring `session/load` auto-restart and resume on the next message; others reset (empty first turns roll back the lock). Some agents treat auth/billing/quota errors as normal completion, so the plugin appends a warning on empty replies.

</details>

<details>
<summary><b><code>EPERM ... zod</code> after switching from source install to npm / market?</b></summary>

Stale `node_modules` left by `link:` (failing path contains `node_modules/dsh-ntr/node_modules/.pnpm/...`) shadows the new dependencies. Uninstall `dsh-ntr` in the plugin manager, delete `~/.dsh/profiles/<profile>/node_modules/dsh-ntr` (or just its nested `node_modules`), then reinstall and restart. On Desktop, use the app's Plugins page.

</details>

<details>
<summary><b>Every ACP tool card fails under the Auto permission preset?</b></summary>

Under Auto, the host runs an experimental auto-review that prompts the session model, which an NTR session will not forward to the external agent — so cards fail in red even though the agent's tools still ran in its own process. Switch to a non-Auto permission preset.

</details>

<details>
<summary><b><code>Error: unknown tool "xxx"</code> followed by "Tool added"?</b></summary>

Host display-layer noise from tool-set freezing, not a failed tool call. The plugin pre-registers `dsh_ntr__acp_tool_call` at mount to fold all calls under one name, so normal paths no longer show it; it may still appear once if mounting happened after the first request assembly or fell back to lazy registration. Real output stays in the NTR tab.

</details>

<details>
<summary><b>Why does intermediate narration remain below "Completed in …"?</b></summary>

Default DSH display setting. Open <b>Settings → General → Replies After Collapse → Final answer only</b> to keep only the final reply visible; intermediate text stays in the "Completed" disclosure and the NTR tab.

</details>

<details>
<summary><b>After upgrading to DSH 0.4.0-alpha.1, session titles no longer carry the agent prefix?</b></summary>

0.4.0 introduced auxiliary models: session titles are now generated by the host's auxiliary model (e.g. `deepseek-account/deepseek-flash`) by default, so the request no longer travels through NTR's ACP route and the plugin's prefix hook never runs. Go to <b>Settings → Plugins → Session titles</b> and set the title-summary model to <b>Use primary model</b> to restore the prefix (this option is not under Settings → Models → Auxiliary models, which only offers Automatic for the shared default). With Use primary model, NTR session titles revert to the plugin's truncated-first-message placeholder instead of an auxiliary-model summary.

</details>

---

<div align="center">
  <p>
    <a href="./docs/configuration-reference.md">Config & implementation notes</a> ·
    <a href="./AGENTS.md">AGENTS.md</a> ·
    <a href="./docs/README.md">Docs index</a> ·
    <a href="./CONTRIBUTING.md">Contributing</a> ·
    <a href="./LICENSE">Apache 2.0</a>
  </p>
  <sub>Built for <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> · Open PRs from a fork targeting <code>main</code> (branch-protected, at least one approval required)</sub>
</div>
