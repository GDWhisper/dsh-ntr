# dsh-ntr

[English](./README.en.md) | 简体中文

在 [DSH（DeepSeek Harness）](https://github.com/deepseek-ai/deepseek-harness) 的网页/桌面端里，用你习惯的界面，直接和任意一个 **ACP agent**（CodeBuddy、Pi、Oh My Pi、Claude Code、OpenCode、Qoder 等）对话。

**DSH 提供界面，agent 提供能力。** 会话列表、输入框、侧栏、消息展示来自 DSH；推理、工具执行、文件读写、权限判断由独立进程里的 agent 自治完成。模型选择、思考等级和权限模式都是 agent 自己的概念，不写入 DSH 的全局模型设置。

> **NTR = Negotiated Target Routing（协商式目标路由）**：宿主作为 ACP 客户端，与目标 agent 协商能力与权限，把这一轮任务交给它执行。

- **任意 ACP agent**：内置常见预设（对齐官方 ACP Registry），支持任何 `xxx --acp` 启动的 stdio agent。
- **原生流式体验**：回复、思考、工具调用（内联到主对话）与计划实时流式呈现。
- **真实权限与 `/` 命令**：权限模式、审批弹窗与斜杠命令均原样来自对端 agent，不被 DSH 截走。
- **多会话隔离与恢复**：多会话并行互不干扰；断线自动补齐，声明 `session/load` 的 agent 崩溃或空闲释放后可自动恢复。
- **空闲释放与 Windows 可用**：空闲进程默认 30 分钟后自动退出释放内存（可调或关闭）；npm 全局安装的 agent 在 Windows 上可正常启动和回收。
- **可选原生委派（`acp_delegate`）**：默认关闭，开启后 DSH 原生模型可把独立任务委派给已配置的 ACP agent（见 [设计方案](./docs/plan/acp-delegate-subagent.md)）。

![在 DSH 新会话页的输入框上方选择工作区与 NTR 模式](./docs/images/ntr-mode.jpg)

<details>
<summary>查看更多界面截图（添加智能体 / 对话效果）</summary>

![NTR 设置里的「添加智能体」：浏览并选择要接入的 ACP agent](./docs/images/ntr-agents.jpg)

![dsh-ntr：在 DSH 里用 NTR 模式与 ACP agent 对话，模型、思考等级与工具活动都留在原生界面里](./docs/images/ntr-session.png)

</details>

---

## 安装

本插件是 DSH **bundle**，安装后配置补丁与 NTR 模式 preset **自动生效**，无需手动改配置文件。

### 方式一：官方界面安装（推荐）

打开 DSH 侧边栏**插件**页 → **添加插件** → 输入 `dsh-ntr` → 安装并刷新页面。

> DSH 的 npm 渠道有 24 小时防范期：刚发布的版本 24 小时内不算「最新版」。如需立即安装新版，请写明版本号，例如 `dsh-ntr@0.8.4`。

### 方式二：npm 安装

```bash
dsh plugin --profile web add dsh-ntr@latest
```

> 升级重跑同一条命令即可。**务必带 `@latest`**，否则包管理器会锁住首次安装的版本，之后连 `update` 也升不上去。

<details>
<summary>其他安装方式（dsh-market 插件市场 / 从源码安装）</summary>

### 方式三：经 [dsh-market](https://github.com/dsh-market/dsh-market) 插件市场安装

```bash
dsh plugin --profile web add dshmarket
```

重启 `dsh web`，打开**插件 → 插件市场**（旧版在**设置 → 插件市场**），搜索 `dsh-ntr` 一键安装并刷新；官方桌面 App 自带该市场。市场清单来自 [awesome-dsh-plugin](https://awesome-dsh-plugin.com)（每日刷新），搜不到时用方式二即可。

### 方式四：从源码安装（需 Node.js ≥ 22.12.0）

```bash
git clone https://github.com/GDWhisper/dsh-ntr.git
cd dsh-ntr
npm install
npm run build
dsh plugin --profile web add ./
```

升级只需 `git pull` → `npm run build` → 重启 `dsh web`（`add ./` 使用 `link:` 挂载）。`--profile <name>` 必填；桌面 App 请在 App 插件页管理，勿对它跑 CLI。切回 npm/市场版前若遇 `EPERM ... zod`，见下方 FAQ。

</details>

---

## 快速开始

**前提**：已安装 DSH（Web 或桌面版），以及至少一个支持 ACP 的终端 agent（如 `qodercli`、`codebuddy`、Claude Code、Codex、OpenCode、Gemini CLI 等）。

**1. 接入 agent**

1. 打开 **设置 → NTR**。
2. 点「**添加智能体**」，在预设里一键填入，或选「**自定义**」卡片打开「新建自定义 Agent」填写一整行启动命令（如 `codebuddy --acp`）。
3. 点「测试」验证握手（失败时会显示 stderr 尾部），通过后保存。

**2. 开始对话**

1. 新建会话，在模式选择里选「**NTR 模式**」。
2. 在输入框行尾的 **NTR 底座**里选一个 agent。
3. 直接发送消息：对话与内联工具活动在主聊天区展示；后台子代理完成后、或想看完整输出、计划与 unified diff，切到对话头部只读的 **NTR** 标签页。

---

## 核心界面与规则

| 界面 / 概念 | 作用与行为 |
|---|---|
| **NTR 底座与会话锁定** | 仅在 NTR 模式出现，用于选 agent（普通会话仍显示 DSH 原生选择器）。**一个会话一个 agent**：首轮开始即锁定并变成输入框顶边只读挂牌（自定义 agent 可设图标，无图标显示 `NTR · <agent>`），换 agent 请新建会话；首轮零输出就失败/取消时锁定会自动回滚。 |
| **模型 / 思考等级 / 高级** | 同一行各自独立的芯片，内容均由 agent 自己上报；如果 agent 下发了额外配置项，左侧会多出「高级」底座。锁定后这些芯片仍可随时切换。 |
| **`/` 命令** | 弹出的是 agent 声明的命令（首轮前即读上次缓存），回车整行发给 agent；DSH 同名命令（`/model`、`/permission` 等）不会截走输入。 |
| **审批与权限模式** | 审批卡片出现在输入框上方（设置页有跨会话镜像），选项原样来自 agent。权限模式（如 `Always Ask` / `Plan`）也由 agent 定义，可在设置页「高级 → 默认模式」指定新对话起点。 |
| **NTR 标签页** | 对话头部只读视图，实时展示计划/待办、完整工具输出（默认折叠）、带 `+N -M` 的 unified diff 及用量。 |
| **设置 → NTR** | 管理已接入智能体、设为默认、测试握手、配置工作区与可见模型（默认全开，菜单无搜索框时可做减法）。「进程管理」调空闲释放窗口；「子智能体」页调 `acp_delegate` 的全局引导档与单次时限、对话内 NTR 委派开关（`allowChatDelegate`，独立于 `acp_delegate`）及各智能体默认配置（旧宿主缺 RPC 时隐藏）。 |
| **工作区** | 默认使用侧栏为当前会话选中的目录。对启动时定死目录的 agent，无活动会话时会自动重启搬迁，有会话时保持不动以免打断。 |

> **注意**：DSH 自己的「访问模式」（只读 / 工作区写入 / 完全权限）管不到独立进程里的外部 agent；真正生效的是 agent 自己的权限模式与审批弹窗。

---

## 常见问题

**会被平台风控、封号或转发请求吗？**
不会转发。插件仅在本地拉起 agent 官方 ACP 入口并通过 ACP 通信，不接触平台 API，模型调用与你在终端直接运行它相同。使用官方渠道与合规范围时通常无风险；若接入第三方渠道或超范围使用，不在本插件支持范围内，不保证不被风控或封号，风险由该配置和使用方式决定。

**agent 卡住不动，或只回了一个空气泡怎么办？**
点停止即可：插件会取消并在必要时强制定稿，长时间无动静也会自动收口；支持 `session/load` 的 agent 下次发消息会自动重启并恢复，不支持的会重置（首轮零输出则回滚锁）。部分 agent 会把认证/计费/配额失败当作「正常结束」，检测到空气泡时插件会自动补一条告警。

**从源码安装切到 npm / 市场版后报 `EPERM ... zod`？**
这是 `link:` 留下的旧 `node_modules`（报错路径含 `node_modules/dsh-ntr/node_modules/.pnpm/...`）遮蔽了新依赖。在插件管理器卸载 `dsh-ntr`，删除 `~/.dsh/profiles/<profile>/node_modules/dsh-ntr`（或仅删其下 `node_modules`），再重装并重启。桌面 App 请在 App 插件页操作。

**Auto 权限档下，每张 ACP 工具卡都报错？**
宿主 Auto 档会先跑实验性自动审查并调用会话模型判风险，但 NTR 会话不会把内部审查提示转发给外部 agent，因此卡片会被拒绝并报红（agent 工具实际仍已在其进程内跑完）。请改用非 Auto 权限档。

**会话里出现 `Error: unknown tool "xxx"` 紧跟「已添加工具」？**
这是宿主冻结工具集时的显示层噪音，并非工具失败。插件已在挂载时预注册保留工具名 `dsh_ntr__acp_tool_call` 收敛所有调用，正常路径下不再出现；仅在挂载晚于首次请求组装或回落惰性注册时可能见到一次，真实输出始终在 NTR 标签页。

**为什么「已完成，用时 …」下面还留着一串中间过程文字？**
这是 DSH 默认显示设置所致。打开 **设置 → 通用设置 → 收起后显示的回复 → 仅最终回答** 即可只留最终答复，过程内容仍可在「已完成」展开区和 NTR 标签页查看。

---

## 开发者与贡献

- **配置参考与实现要点**：手工 YAML 配置、`mcpServers` 格式、构建测试、git hooks 与实现要点已迁至 [docs/configuration-reference.md](./docs/configuration-reference.md)。
- **规范与设计文档**：硬约束见 [AGENTS.md](./AGENTS.md)，其余设计文档索引见 [docs/README.md](./docs/README.md)。
- **参与贡献**：请从 fork 开分支向 `main` 提 PR（已开启分支保护，需至少一个 approval），规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 开源协议

本项目采用 [Apache 2.0](LICENSE) 许可证开源。
