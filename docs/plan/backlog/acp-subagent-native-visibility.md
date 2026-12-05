# 排查：ACP 委派子智能体与 NTR 会话内的子智能体可见性

**日期**：2026-12-05　**状态**：未决策（当前只登记，不修）。**适用范围**：NTR 会话头部 `conversation.session.header.actions` 的 `subagent-catalog` 面板、`UiState.subagents` 记录、宿主 `subagentCatalog` projection。

**一句话**：根 NTR 会话里，用户只能看到经 `dsh-acp-subagents` 委派出去的外部 worker（`agent-1` / `agent-2`），看不到主 ACP agent（OpenCode）自己用内部 `subagent` 工具派出的子代理；用户报告以前能看到后者。本文只记现象、代码事实、待验证假设与排查入口，不拍板修法。

> 现行代码与 [AGENTS.md](../../../AGENTS.md) 才是权威；本文任何「打算改」都不是已改。代码位置一律用「文件 + 符号名」。

---

## 1. 报告

- 环境：DSH 宿主 + dsh-ntr；会话 preset = `acp`（NTR）；根 agent = OpenCode；`allowChatDelegate` 开启；`dsh-acp-subagents` MCP 已注入。
- 现在可见：`agent-1`（此前 codebuddy 只读探测）与 `agent-2`（本次 codebuddy 审核）；两者都是 `delegate_task` 派出的外部 worker。
- 缺失：主 agent 自己的 `subagent` 工具（OpenCode 内部 Task）派出的审核子代理不出现。
- 用户判断：ACP 子智能体「挤占」了 NTR 原有的原生（内部）子智能体可见性；以前能看到。

## 2. 这条面板实际读什么

| 层 | 来源 | 现在能看见谁 |
|---|---|---|
| 头部 trigger（ACP 会话） | `src/client/subagent-activity.tsx` · `SubagentCatalogOccupant` → `src/client/subagent-panel.tsx` · `OwnSubagentCatalog`；非 ACP 才渲染宿主组件 | ACP 会话里**替换**宿主原生 trigger |
| 列表骨架 | 宿主 `subagentCatalog` projection（`projectionsBySession[sessionId].values.subagentCatalog`） | 宿主目录成员 |
| 状态 / 耗时 / 计数 | 插件 `UiState.subagents`（`subagents/record` 帧 + `session/chat-list` 快照 + `agents.json` 的 `subagents` 键） | 插件有记录的行 |
| 明细 | `UiState.subagentDetails`（按需经 `src/client/store.ts` · `loadSubagentDetail` / `SubagentDetailService.loadSubagentDetail` 拉取） | 点开详情时 |
| 目录行生产者 | 宿主自身（`acp-local` / `acp` 委派、宿主原生子代理）与插件 `appendExternalSubagentCatalog` | 见下 |

关键事实：

- `appendExternalSubagentCatalog`（`src/impl/session-log.ts`）为 **CodeBuddy dispatch 与 agy dispatch** 追加 `mode: 'external'` 行（两条来源都经 `SubagentService.reportSubagentCatalog`；agy 侧是 `AgySubagentTracker.reportCatalog`）；`childId = acp:<toolCallId>`。
- 插件记录只来自两条事实源：`SubagentService.trackSessionBackgroundDispatch` 的 `codebuddyMetaOf`（要求 `_meta['codebuddy.ai/toolName']` 为 `Agent` / `Task`），以及 `AgySubagentTracker` 的私有 transcript。没有通用 ACP `task` 识别路径。
- `dsh-acp-subagents.delegate_task`（`src/bridge/interop-mcp-service.ts` · `handleDelegateTask`）走 `ctx.subagents.startActivation({ provider: 'acp-local' })`，由**宿主**写真正的目录行（native child）；这是 `agent-1` / `agent-2` 可见的直接原因。
- `readSubagentCatalogProjection`（`src/client/subagent-panel.tsx`）只接受 `mode: 'external'` 行；目录里一旦出现原生 child（`continuable` / `one-shot`），整个自绘面板 fail-open 到宿主组件。目录是列表骨架，`subagentPanelRows` 也会把只有插件记录、尚未进目录的 child 加进来并标记 `pendingCatalog`（「目录待同步」）。

## 3. 为什么 OpenCode 的内部子代理不出现

- OpenCode 的 `subagent` / `task` 跑在 ACP agent 自己的进程与会话空间里，不是 DSH 的 `ctx.subagents` child；插件只认 `codebuddy.ai/*` 这套 `_meta`，没有「通用 ACP task 识别」路径（OpenCode 的 wire 是否另带 `_meta` 待抓帧，见 §5）。
- `src/client/acp-tool-presentation.ts` · `classifyAcpTool` 只把 `task` / `agent` 的**转录工具卡**分类成「子智能体」；那是 NTR 视图里的工具卡，不是头部面板的目录行。
- 按 `src/bridge/delegate-force-mask.ts` 的现行假设，NTR 会话没有宿主原生 `subagent` / `subagent_fork` / `workflow` 三个工具（注释：「an NTR session has none of the three names and is skipped silently」）。所以「宿主原生子代理」在 NTR 里本来就不存在；非 NTR 默认使用宿主原生面板，ACP 会话在 `readSubagentCatalogProjection` fail-open 时也会渲染宿主组件（见 §2 / §4 H4）。
- 因此当前结构是：**外部 ACP 委派（宿主 child）可见；CodeBuddy / agy 的内部子代理经插件记录可见；未接适配器的 agent（当前 OpenCode）的内部子代理不可见**。它们不是同一个数据源。

## 4. 待验证假设（按优先级）

**H1（最可能）**：以前看到的是 CodeBuddy / agy 的内部子代理（插件有适配器），不是 OpenCode；换根 agent 后自然消失。
验证：查「以前能看到」那条会话的 preset / agentId / 模型；读它的 `subagentCatalog` 行 `mode` 与 wire `_meta`。

**H2**：以前看到的是转录里的 `task` 工具卡（`classifyAcpTool` → 子智能体），不是头部面板。
验证：在旧 transcript 里搜 `tool_call` 的 `title` / `rawInput` 是否含 `task` / `subagent_type`。

**H3**：新 MCP 改变了模型行为：`delegate_task` 可用后，模型更少调用内部 `subagent`，所以内部子代理本身变少。
验证：对比启用 `allowChatDelegate` 前后同一任务的工具选择；统计 transcript 里 `task` 与 `delegate_task` 的比例。

**H4**：面板 fail-open 被触发：目录里有 native child，自绘面板退回宿主组件；宿主组件仍只列 host children，列不到 OpenCode 内部子代理。
验证：看 console 的 `subagent catalog: ...` 诊断（`subagentCatalogDiagIsWorthWarn`）；读 `session_projcache` 的 `subagentCatalog` 行 `mode`。

## 5. 排查入口

- 会话日志 / 投影：`~/.dsh/sessions/.../session.v4.jsonl.zstd` 与 `~/.dsh/storages/session_projcache/sessions/<id>.json`，看 `subagentCatalog` 行的 `mode` / `childId` / `label`。
- 浏览器 store：`UiState.subagents` 是否有该 childId；没有则桥接层没产记录。
- ACP wire：抓 `session/update` 的 `tool_call` / `tool_call_update`，看 OpenCode 是否给 `task` 调用任何 `_meta`（尤其 `codebuddy.ai/*` 或 `parentToolCallId`）。
- 对照实验：同一任务分别用 CodeBuddy 根 agent（其内部 Task 应进面板）与 OpenCode 根 agent（预期不进），确认差异来自 agent 事实源而不是 MCP。
- 控制台：`subagent catalog:` 前缀的诊断行。

## 6. 可选方向（未拍板）

- **A. 给 OpenCode 加第三家适配器**：在 `SubagentService` 识别 `task` 工具调用（`rawInput.subagent_type` / `toolName`），产 `SubagentRecord`，不要求 `codebuddy.ai/*`。代价：需要 wire 证据与误报防护；按 [AGENTS/subagent-adapters.md](../../../AGENTS/subagent-adapters.md) §4 抽五动词接口。
- **B. 维持现状**：明确「NTR 面板只显示宿主目录 child + CodeBuddy/agy 内部子代理」，在文档 / UI 写清 OpenCode 内部子代理不可见。
- **C. 上游上报**：让 OpenCode 把内部子代理上报为 ACP `session/update`，插件再通用识别。
- **D. 分面承诺**：非 NTR 会话用宿主原生面板看宿主原生子代理；NTR 会话只承诺 ACP 侧可见性。

**验收（若做 A）**：OpenCode 根会话的 `task` 调用出现一行，running → completed / failed 六态正确；无重复行；CodeBuddy / agy 用例不变；`npm run verify` 全绿。

## 7. 关联

- [docs/plan/subagent-panel.md](../subagent-panel.md)：自绘面板的数据归属与 fail-open 设计。
- [AGENTS/subagent-adapters.md](../../../AGENTS/subagent-adapters.md)：N=2 事实源、接缝登记与第三家抽取触发器。
- [AGENTS/protocol.md](../../../AGENTS/protocol.md) §6.3：CodeBuddy worker 生命周期。
- [docs/plan/acp-chat-subagent-delegation.md](../acp-chat-subagent-delegation.md)：`dsh-acp-subagents` 与 `acp-local` 委派设计。
