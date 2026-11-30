# `dsh-Go` 原生槽位与工具卡适配（`ctx.dshGo`）

状态：**未决策**（先观察第一阶段「网页模式窄屏 / WebView 孤岛排版适配」与 `nativeVisible` 在实机上的反馈，再决定是否投入维护双端原生协议代码。）

> 本文基于 2026-11-30 对 `dsh-Go`（`578b0432b`：`docs/plugins/slots.md`、`components.md`、`hosts.md`、`slot_catalog.dart`、`tunnel_carrier.dart`）及 GitHub [Issue #20](https://github.com/GDWhisper/dsh-ntr/issues/20) 的实码核实。

---

## 1. 背景与待解决的痛点

在 `dsh-Go` 原生界面模式（`UiMode.native`）下：

1. **核心底座被禁止替换**：`conversation.input.model`、`conversation.hero.agentPreset`、`conversation.input.permission`、`conversation.composer` 等槽位在 `slot_catalog.dart` 均标为 `SeatPolicy.never`（`replacesShippedUi: true`），插件无法接管原生的 `ComposerModelPill` 模型选择钮。
2. **辅助槽位被收进「插件」弹窗（Issue #20）**：`conversation.composer.dock`（`AcpContextMeter`）、`conversation.input.left`（`AcpComposerMode`）、`conversation.input.overlay`、`conversation.input.dock`（审批卡 / 提问卡 / 挂牌）等 7 个槽位被打包在输入栏上方的「插件」胶囊内，通过 `dsh-go.chat` WebView 孤岛展开，导致原生聊天页既看不到当前 ACP 上下文进度条，也看不到对话内待答审批卡。
3. **跨进程控制协议限制**：公网 Relay 隧道（`harnessRemoteAllowlist`）不转发 `/acp/*` 与 `/dsh-go/*`；同时 `dsh-Go` 自己的 `hosts.md` 标明 SSH 主机桥接处于 Phase 2，目前仅 **手机本地引擎（On-device）** 自带 `dsh-go-bridge`。

---

## 2. 候选方案范围

若决定为 `dsh-Go` 原生模式专门适配，可在不改动 `dsh-ntr` 桌面 Web 架构、且不增加顶层 `inject` 强依赖的前提下，分两层推进：

### A. `package.json` 声明 `dshGo` 清单 + `src/index.ts` 可选探测 `ctx.dshGo`

- **探针纪律**：严禁写入 `src/index.ts` 的 `export const inject`（必须用 `ctx.get('dshGo')` / `ctx.inject(['dshGo'], ...)`，缺失桥接时静默降级）。
- **`composer.strip`（输入框上方原生状态条）**：仅在 `sessionAgentPreset === 'acp'` 且绑定或已配置 ACP Agent 的会话推动：`NTR · <agent> · <model> · <effort/mode> · <上下文%>`（如有待决审批则在前标提示）；点按打开 `chat.panel` 面板。
- **`panels`（`placement: ["chat.panel"]`, `presentation: "sheet"`）**：
  - 用 `dsh-Go` v2 原生组件树（`stack`、`keyValue`、`options`、`actions`、`callout`、`confirm`）提供：
    1. 未锁会话切换默认/当前会话 Agent；
    2. 切换模型、思考等级、Agent Mode（写回插件现有 `chat-choice` / `session` RPC 状态，遵循 [state.md §3](../../AGENTS/state.md)）；
    3. 原生查看并应答该会话的未决权限审批与表单提问（复接 `PermissionLedger`）。
- **`turn.note`**（可选）：每轮结束后附简短 ACP 状态/上下文尾注（注意 16 字上限与降级规则）。

### B. 工具卡 `presentationMeta`（跨连接生效，含公网 Relay）

- 在 `presets/acp/acp-guard.mjs` 虚拟工具 `dsh_ntr__acp_tool_call`（或桥接输出转换）中评估是否附加只读 `presentationMeta` 结构化摘要，使工具结果卡片在 `dsh-Go` 原生消息流与公网 Relay 下以更整洁的卡片形态呈现（按钮在工具卡第 0 期仍只读不可点）。

---

## 3. 已知硬约束（决策前必看）

1. **公网 Relay 下不会生效**：`dsh-Go` 文档明写 Relay 不转发 `/dsh-go/*`，所有 `ctx.dshGo` 状态条、胶囊与原生面板在 Relay 连电脑场景下全部被客户端隐藏；目前只有 **手机本地引擎（On-device）** 开箱可用。
2. **维护双份 UI 成本**：新增的 `dshGo` JSON 视图树与交互动作回调会与 `src/client/` 的 React 底座长期并行，每次新增或修改会话控制轴（模型 / 等级 / Mode / 审批形态）需两处同步。
3. **无法替代 `nativeVisible`**：在 Relay + 原生模式下，`nativeVisible` 依然是唯一能通过官方 `session/modelCatalog` 选择 ACP 模型的入口。

---

## 4. 何时值得从 Backlog 提上日程

满足以下任一条件即可启动实施：
1. `dsh-Go` 隧道或 `dsh-go-bridge` 正式支持 **SSH 与公网 Relay 转发 `/dsh-go/*`**；或
2. 明确观察到大量 **手机本地引擎 + 原生模式** 用户（如 Issue #20 反馈者）不愿切到 `dsh-Go` 网页模式，急需在原生输入栏上方直接展示上下文进度、选模型/Mode 与审批权限。
