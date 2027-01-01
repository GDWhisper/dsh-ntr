<div align="center">

<img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/logo-badge.svg" alt="dsh-ntr" width="68" height="68" />

<h1>dsh-ntr</h1>

<p><b>在 DSH 界面里，直连任意 ACP agent</b></p>

<p><sub>DSH 提供界面，agent 提供能力 · NTR = Negotiated Target Routing（协商式目标路由）</sub></p>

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
  <b>简体中文</b> · <a href="./README.en.md">English</a>
</p>

<p>
  <a href="#核心特性">核心特性</a> ·
  <a href="#安装">安装</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#界面与规则">界面与规则</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="./docs/configuration-reference.md">开发文档</a>
</p>

</div>

```bash
dsh plugin --profile web add dsh-ntr@latest
```

<div align="center">
  <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/ntr-mode.jpg" alt="在 DSH 新会话页的输入框上方选择工作区与 NTR 模式" width="100%" />
  <sub>在 DSH 新会话页切换工作区与 NTR 模式，会话壳来自 DSH，模型、思考等级、工具与权限全部由独立进程里的 agent 自治。</sub>
</div>

<details>
<summary><b>查看更多界面截图</b>（添加智能体 / 对话效果）</summary>

<div align="center">
  <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/ntr-agents.jpg" alt="NTR 设置里的「添加智能体」：浏览并选择要接入的 ACP agent" width="100%" />
  <sub>内置对齐官方 ACP Registry 的常见预设，也支持自定义启动命令。</sub>
  <br /><br />
  <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/ntr-session.png" alt="dsh-ntr：在 DSH 里用 NTR 模式与 ACP agent 对话，模型、思考等级与工具活动都留在原生界面里" width="100%" />
  <sub>对话、思考与内联工具活动留在主聊天区；完整输出、计划与 diff 实时同步至只读 NTR 标签页。</sub>
</div>

</details>

---

## 核心特性

在 [DSH（DeepSeek Harness）](https://github.com/deepseek-ai/deepseek-harness) 网页/桌面端里直接接入 CodeBuddy、Pi、Oh My Pi、Claude Code、OpenCode、Qoder 等 ACP agent，**不写入 DSH 全局模型设置**。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/arch-zh-dark.svg" />
    <img src="https://raw.githubusercontent.com/GDWhisper/dsh-ntr/main/docs/images/arch-zh-light.svg" alt="DSH 界面层通过 /acp 与 SSE 经 dsh-ntr 桥接至独立进程中的任意 ACP Agent" width="100%" />
  </picture>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <b>任意 ACP agent</b><br />
      内置常见预设（对齐官方 ACP Registry），任何支持 <code>xxx --acp</code> 的 stdio agent 均可直连。
    </td>
    <td width="50%" valign="top">
      <b>原生流式体验</b><br />
      回复、思考、工具调用（内联到主对话）与计划实时流式呈现；完整输出与 diff 在只读 <b>NTR</b> 标签页查看。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>真实权限与 <code>/</code> 命令</b><br />
      权限模式、审批弹窗与斜杠命令均原样来自对端 agent，不被 DSH 的同名命令或目录拦截。
    </td>
    <td width="50%" valign="top">
      <b>多会话隔离与自动恢复</b><br />
      多会话并发互不干扰；断线自动补齐，声明 <code>session/load</code> 的 agent 崩溃或空闲释放后可自动恢复。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>空闲释放 & Windows 可用</b><br />
      空闲进程默认 30 分钟自动退出释放内存（可调或关闭）；npm 全局安装的 agent 在 Windows 上正常启动与回收。
    </td>
    <td width="50%" valign="top">
      <b>可选原生委派（<code>acp_delegate</code>）</b><br />
      默认关闭；开启后 DSH 原生模型可把独立任务委派给已配置的 ACP agent（<a href="./docs/plan/acp-delegate-subagent.md">设计方案</a>）。
    </td>
  </tr>
</table>

---

## 安装

本插件是 DSH **bundle**，安装后配置补丁与 NTR 模式 preset **自动生效**，无需手动编辑配置文件。

<table>
  <tr>
    <td width="50%" valign="top">
      <b>方式一：官方界面安装（推荐）</b><br /><br />
      打开 DSH 侧边栏 <b>插件 → 添加插件</b>，输入 <code>dsh-ntr</code> 安装并刷新页面。<br /><br />
      <sub>DSH 的 npm 渠道有 24 小时防范期；如需立即安装刚发布的新版，请带版本号，例如 <code>dsh-ntr@0.9.2</code>。</sub>
    </td>
    <td width="50%" valign="top">
      <b>方式二：npm 安装</b><br /><br />
      <code>dsh plugin --profile web add dsh-ntr@latest</code><br /><br />
      <sub>升级重跑同一条命令即可。<b>务必带 <code>@latest</code></b>，否则包管理器会锁住首次版本，之后连 <code>update</code> 也升不上去。</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>其他安装方式</b>（dsh-market 插件市场 / 从源码安装）</summary>

### dsh-market 插件市场

```bash
dsh plugin --profile web add dshmarket
```

重启 `dsh web`，打开**插件 → 插件市场**（旧版在**设置 → 插件市场**），搜索 `dsh-ntr` 一键安装并刷新；官方桌面 App 自带该市场。市场清单来自 [awesome-dsh-plugin](https://awesome-dsh-plugin.com)（每日刷新），暂未搜到时用 npm 方式即可。

### 从源码安装（需 Node.js ≥ 22.12.0）

```bash
git clone https://github.com/GDWhisper/dsh-ntr.git
cd dsh-ntr
npm install && npm run build
dsh plugin --profile web add ./
```

升级只需 `git pull` → `npm run build` → 重启 `dsh web`（`add ./` 使用 `link:` 挂载）。`--profile <name>` 必填；桌面 App 请在 App 插件页管理，勿对它跑 CLI。切回 npm/市场版若遇 `EPERM ... zod`，见下方 FAQ。

</details>

---

## 快速开始

> **前提**：已安装 DSH（Web 或桌面版），以及至少一个支持 ACP 的终端 agent（如 `qodercli`、`codebuddy`、Claude Code、Codex、OpenCode、Gemini CLI 等）。

<table>
  <tr>
    <td width="50%" valign="top">
      <b>1. 接入 agent</b>
      <ol>
        <li>打开 <b>设置 → NTR</b>。</li>
        <li>点「<b>添加智能体</b>」，选预设一键填入，或选「<b>自定义</b>」卡片打开「新建自定义 Agent」填写一整行启动命令（如 <code>codebuddy --acp</code>）。</li>
        <li>点「<b>测试</b>」验证握手（失败会显示 stderr 尾部），通过后保存。</li>
      </ol>
    </td>
    <td width="50%" valign="top">
      <b>2. 开始对话</b>
      <ol>
        <li>新建会话，在模式选择里选「<b>NTR 模式</b>」。</li>
        <li>在输入框行尾的 <b>NTR 底座</b>里选一个 agent。</li>
        <li>直接发消息：对话与内联工具活动在主聊天区展示；后台子代理报告、完整输出、计划与 unified diff 在头部只读的 <b>NTR</b> 标签页查看。</li>
      </ol>
    </td>
  </tr>
</table>

> **Qoder 原生子代理**：在「添加智能体」中另有 **Qoder (ACP v2)** 与 **Qoder CN (ACP v2)** 预置，均使用社区 ACP v2 适配器 [`qoder-agent-acp`](https://github.com/dream2333/qoder-agent-acp)（先执行 `npm install -g qoder-agent-acp`，并分别保持 `qodercli` / `qoderclicn` 已登录；CN 预置默认注入 `QODERCLI_PATH=qoderclicn`，不与国际版共享登录态）。它们把 Qoder 的原生子代理作为独立 ACP v2 子会话上报：子代理过程不混入主对话，进度与明细进入子代理面板。原 **Qoder**（`qodercli --acp`）与 **Qoder CN**（`qoderclicn --acp`）预置保持不变。任何其他只支持 ACP v2 的 agent 也可作为自定义智能体直接添加：NTR 默认按 v1 握手，检测到对方仅支持 v2 时自动重连协商，无需额外设置项。

---

## NTR 助理

侧栏默认提供「NTR 助理」入口；外观、通道与模型、桌面通知、任务派发、上下文与长期记忆都在 **设置 → NTR → NTR 助理**。

- **默认通道是宿主原生模型**：体验最完整（内置会话检索、长期记忆、上下文压缩与任务派发），首次打开只需选一个宿主模型即可开始。
- **ACP 智能体通道**：可选，用专用隐藏 ACP 会话驱动助理；ACP 智能体更适合作为 worker / 项目负责人，由助理派发任务时使用（豆包不支持助理所需的内置工具）。
- 助理派发的任务落在真实会话里，进展、待确认请求与任务回执会在助理面板和「动态」抽屉中呈现。

---

## 界面与规则

| 界面 / 概念 | 作用与行为 |
|---|---|
| **NTR 底座与会话锁定** | 仅在 NTR 模式出现（普通会话保留 DSH 原生选择器）。**一个会话一个 agent**：首轮开始即锁定为输入框顶边只读挂牌（自定义/品牌图标或 NTR logo + `<agent>`），换 agent 请新建会话；首轮零输出就失败/取消时自动回滚。 |
| **模型 / 思考等级 / 高级** | 同一行独立芯片，内容由 agent 自己上报；额外配置项显示在左侧「高级」底座。锁定后仍可随时切换。 |
| **`/` 命令** | 弹出 agent 声明的命令（首轮前即读上次缓存），回车整行发给 agent；DSH 同名命令（`/model`、`/permission` 等）不会截走输入。 |
| **审批与权限模式** | 审批卡片在输入框上方（设置页有跨会话镜像），选项原样来自 agent。权限模式（如 `Always Ask` / `Plan`）由 agent 定义，可在设置页「高级 → 默认权限」固定新对话起点。 |
| **NTR 标签页** | 对话头部只读视图，实时展示计划/待办、完整工具输出（默认折叠）、带 `+N -M` 的 unified diff 及用量。 |
| **设置 → NTR** | 管理智能体、设默认、测握手、配工作区与可见模型（默认全开，菜单无搜索框时可做减法）。「进程管理」调空闲释放窗口；「子智能体」页调 `acp_delegate` 全局引导档与单次时限、对话内 NTR 委派开关（`allowChatDelegate`，独立于 `acp_delegate`）及各智能体默认配置（旧宿主缺 RPC 时隐藏）。 |
| **工作区** | 默认跟随侧栏当前会话目录。对启动时定死目录的 agent，无活动会话时自动重启搬迁，有会话时保持不动以免打断。 |

> **注意**：DSH 自己的「访问模式」（只读 / 工作区写入 / 完全权限）管不到独立进程里的外部 agent；真正生效的是 agent 自己的权限模式与审批弹窗。

---

## 常见问题

<details>
<summary><b>会被平台风控、封号或转发请求吗？</b></summary>

不会转发。插件仅在本地拉起 agent 官方 ACP 入口并通过 ACP 通信，不接触平台 API，模型调用与你在终端直接运行它相同。使用官方渠道与合规范围时通常无风险；若接入第三方渠道或超范围使用，不在本插件支持范围内，不保证不被风控或封号，风险由该配置和使用方式决定。

</details>

<details>
<summary><b>agent 卡住不动，或只回了一个空气泡怎么办？</b></summary>

点停止即可：插件会取消并在必要时强制定稿，长时间无动静也会自动收口；支持 `session/load` 的 agent 下次发消息会自动重启并恢复，不支持的会重置（首轮零输出则回滚锁）。部分 agent 会把认证/计费/配额失败当作「正常结束」，检测到空气泡时插件会自动补一条告警。

</details>

<details>
<summary><b>从源码安装切到 npm / 市场版后报 <code>EPERM ... zod</code>？</b></summary>

这是 `link:` 留下的旧 `node_modules`（报错路径含 `node_modules/dsh-ntr/node_modules/.pnpm/...`）遮蔽了新依赖。在插件管理器卸载 `dsh-ntr`，删除 `~/.dsh/profiles/<profile>/node_modules/dsh-ntr`（或仅删其下 `node_modules`），再重装并重启。桌面 App 请在 App 插件页操作。

</details>

<details>
<summary><b>Auto 权限档下，每张 ACP 工具卡都报错？</b></summary>

宿主 Auto 档会先跑实验性自动审查并调用会话模型判风险，但 NTR 会话不会把内部审查提示转发给外部 agent，因此卡片会被拒绝并报红（agent 工具实际仍已在其进程内跑完）。请改用非 Auto 权限档。

</details>

<details>
<summary><b>会话里出现 <code>Error: unknown tool "xxx"</code> 紧跟「已添加工具」？</b></summary>

这是宿主冻结工具集时的显示层噪音，并非工具失败。插件已在挂载时预注册保留工具名 `dsh_ntr__acp_tool_call` 收敛所有调用，正常路径下不再出现；仅在挂载晚于首次请求组装或回落惰性注册时可能见到一次，真实输出始终在 NTR 标签页。

</details>

<details>
<summary><b>为什么「已完成，用时 …」下面还留着一串中间过程文字？</b></summary>

这是 DSH 默认显示设置所致。打开 <b>设置 → 通用设置 → 收起后显示的回复 → 仅最终回答</b> 即可只留最终答复，过程内容仍可在「已完成」展开区和 NTR 标签页查看。

</details>

<details>
<summary><b>升级到 DSH 0.4.0-alpha.1 后，会话标题没有智能体前缀了？</b></summary>

0.4.0 引入了辅助模型：会话标题默认改由宿主辅助模型（如 `deepseek-account/deepseek-flash`）生成，请求不再经过 NTR 的 ACP 路由，插件的前缀钩子自然没有机会执行。到 <b>设置 → 插件 → 会话标题</b>，把「标题总结模型」改成 <b>使用主模型</b> 即可恢复前缀（该选项不在「设置 → 模型 → 辅助模型」，那里只有「自动」）。改完后 NTR 会话的标题会变回插件取首条用户消息截断的占位标题，而不再是辅助模型生成的摘要。

</details>

---

<div align="center">
  <p>
    <a href="./docs/configuration-reference.md">配置参考与实现要点</a> ·
    <a href="./AGENTS.md">AGENTS.md</a> ·
    <a href="./docs/README.md">文档索引</a> ·
    <a href="./CONTRIBUTING.md">参与贡献</a> ·
    <a href="./LICENSE">Apache 2.0</a>
  </p>
  <sub>Built for <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> · PR 请从 fork 提向 <code>main</code>（分支保护，需至少一个 approval）</sub>
</div>
