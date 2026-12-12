# 方案：DSH `0.3.0-rc.1` 宿主适配升级（最高优先级）

- 状态：**最高优先级（P0），已完成差异审计并立项，待排期开工实施**。
- 基准基线：本插件当前锁定 `@deepseek-ai/dsh-*` `0.2.2-rc.5` / `0.1.5-rc.1`、`@deepseek-ai/cordis` `4.1.0`；目标宿主为本机已安装的 DSH Desktop `0.3.0-rc.1`（对应上游 `deepseek-harness` 标签 `dsh-v0.3.0-rc.1`，`cordis` `4.2.0`、React 19）。
- 关联文档：[AGENTS.md](../../AGENTS.md)、[AGENTS/host.md](../../AGENTS/host.md)、[AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/ui.md](../../AGENTS/ui.md)、[docs/todo.md](../todo.md)。

---

## §0 新会话接手协议

冷启动或上下文压缩后接手本任务，按以下顺序操作：

1. 先读 [AGENTS/host.md §5](../../AGENTS/host.md) 与本文 **§2 破坏性不兼容清单**、**§5 实施批次与验收**。
2. 动手修改前在本地 `M:\Coding\research\deepseek-harness` 确认当前标签（`dsh-v0.3.0-rc.1` 或更新版本），以及本机安装目录的 `dsh/package.json` 版本。
3. 本方案引用代码位置一律用「文件 + 符号名」，不写行号。

---

## §1 审计范围与总体结论

以 `dsh-v0.2.2-rc.5..dsh-v0.3.0-rc.1` 源码差异及本机 `0.3.0-rc.1` 解包产物为依据，核对结论如下：

- **总体可用性**：普通 NTR 会话的聊天流、模型/mode 底座占座、权限卡、`agent/pre-step` 闸门、`/acp` RPC 与 `/api/acp/stream` SSE 主干仍兼容；但 **`acp_delegate`（含 `acp-local` 与 NTR 工具隔离）、`nativeVisible` 虚拟工具卡以及对话头部子智能体面板会直接失效或退化**。
- **新包冲突核查**：宿主新增的 `@deepseek-ai/dsh-acp` 与 `@deepseek-ai/dsh-acp-app` 仍是无头 stdio ACP 自动化服务端，未注册 `acp` preset、`acp` LLM adapter、`/acp` RPC 通道或任何浏览器端槽位，与 `dsh-ntr` 零冲突。
- **已确认仍兼容的宿主平面**：
  - 服务端接线：`dsh.bundle.patch` 与 `preset-acp`（[presets/acp/acp.patch.yml](../../presets/acp/acp.patch.yml)）、`dsh-ntr/agent-default-model`（[src/agent-default-model.ts](../../src/agent-default-model.ts) · `apply`）、`connection.register` / `connection.fetch.register`（[src/index.ts](../../src/index.ts) · `apply`）、`LlmAdapter`（[src/bridge/adapter.ts](../../src/bridge/adapter.ts) · `AcpLlmAdapter`）、`AgentModel.select` / `current` 与 `agent/pre-step` / `agent/request`（[presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs) · `selectBoundRoute`）、`hmr.reconcileProfile`（[src/hmr-guard.ts](../../src/hmr-guard.ts) · `installHmrReconcileGuard`）、`pluginManager`（[src/update.ts](../../src/update.ts) · `UpdateService`）、归档释放（[src/archive-release.ts](../../src/archive-release.ts) · `ArchiveReleaseTracker`）、`sandboxPolicy`、`sessionPersistence`、`sessionQuery.observeSession`、V4 消息来源校验、`attachments` 与 `session-title`。
  - 浏览器端主干：Composer 模型/权限占座与浮层（`conversation.input.model` / `permission` / `overlay` / `dock`）、`activity` pill（[src/client/activity-pill.tsx](../../src/client/activity-pill.tsx) · `createActivityPillClaim`）、`ContextMeter` DOM 隐藏（[src/client/acp-ui.tsx](../../src/client/acp-ui.tsx)）、`conversation.view`、`tool.call.toolview`（[src/client/acp-tool-view.tsx](../../src/client/acp-tool-view.tsx) · `installAcpToolView`）、`settings.section` 与齿轮图标替换（[src/client/settings-nav-icon.ts](../../src/client/settings-nav-icon.ts) · `installSettingsNavIcon`）、`slash-isolation`（[src/client/slash-isolation.ts](../../src/client/slash-isolation.ts) · `createSlashIsolation`）及本地 `file://` Markdown 链接规则（[src/impl/file-links.ts](../../src/impl/file-links.ts)）。

---

## §2 破坏性不兼容清单与适配方案（P0）

### 2.1 `ctx.tools` 移除步进级 `{ when }` 与 `tools.resolve()`

- **宿主变更**：`packages/core/tools/src/index.ts`（`ToolsService`）删除了 `tools.register(def, { when })` 的条件选项与 `tools.resolve()` / `ResolvedToolSet`，改为通过 `AgentToolRegistry`（从 `@deepseek-ai/dsh-tools/pipeline` 导出）+ `tools.include()` + `ToolStep.capture()` 按 Agent 状态控制可见工具；同时未选中根注册表（`setRoot` 未执行）时调用 `tools.get()` 会直接抛出 `ToolRegistryUnavailableError`，且 `ToolExecutionPipeline.prepare` 会在 `tools/execute` 之前校验 `toolStep.declares(entry)`。
- **插件受影响点与改造方案**：
  1. **非 NTR 预设的虚拟工具卡**（[src/bridge/virtual-tool-registration.ts](../../src/bridge/virtual-tool-registration.ts) · `AcpVirtualToolRegistration.sync`）：现检查 `typeof tools.resolve !== 'function'` 后直接 return，导致 `0.3.0` 上 `standard` 等预设选中 `nativeVisible` ACP 模型时所有 ACP 工具卡报 `UNKNOWN_TOOL`。
     - **方案**：在 `0.3.0`（存在 `tools.include` / 无 `tools.resolve`）改走 `AgentToolRegistry` 模型：创建一个受管虚拟工具注册表并通过 `ctx.tools.include(...)` 挂载（或等效结构包装，无需硬依赖 `@deepseek-ai/dsh-tools/pipeline` 运行时值），在 `agent/inbox/claimed`、`agent/created`、`agent-preset/selected` 及现有活跃 agent 初始化时按 `admitsAcpVirtualTool` 决定该 `Agent` 是否暴露 `dsh_ntr__acp_tool_call`；保留 `typeof tools.resolve === 'function'` 分支以兼容 `0.2.2` 旧宿主（或确认放弃旧宿主时统一收口）。
  2. **委派工具泄漏进 NTR 会话**（[src/bridge/delegate-registration.ts](../../src/bridge/delegate-registration.ts) · `AcpDelegateRegistration.register` / `excludesNtr`）：`tools.register(definition, { when: excludesNtr })` 的 `{ when }` 在 `0.3.0` 被静默忽略，`acp_delegate` 与 `acp_release` 会直接出现在 `acp` 预设会话的请求头里。
     - **方案**：双保险——① 在 [presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs) 挂载时调用 `ctx.tools.restrict({ deny: ['acp_delegate', 'acp_release'] })`（`0.3.0` 允许在尚未有提供方时预先声明 `deny`，且只在 `preset-acp` 作用域生效）；② 若仍需兼容动态切换 preset，在 `AcpDelegateRegistration` 侧同步改用 `AgentToolRegistry` / `tools.include` 按会话 `agentPreset !== 'acp'` 显式管控。
  3. **NTR preset 虚拟工具预留竞态**（[presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs) · `reserveVirtualTool`）：当前先执行 `settled = true` 再调 `tools.get(ACP_TOOL_CALL_NAME)`；若 `preset-acp` 在 `tool-registry-native` 调用 `setRoot` 之前初始化，`tools.get()` 抛出 `ToolRegistryUnavailableError` 被吞掉，`tools.register()` 不执行且不再重试；又因 `ToolStep.capture()` 在 `tools/execute` 前已冻结声明集合，执行期懒注册无法补救。
     - **方案**：`reserveVirtualTool` 监听 `tools/change` 并在 `tools.get()` 抛出时保持未完成状态以便重试；或者直接在不覆盖已有定义的前提下注册（`ToolsService.register` 在作用域层插入定义，不要求 `setRoot` 已完成），若遇冲突再处理。
  4. **Force 档工具遮蔽**（[src/bridge/delegate-force-mask.ts](../../src/bridge/delegate-force-mask.ts) · `AcpDelegateForceMask.maskAgent`）：在 `agent/created` 时调用 `agent.ctx.tools.get(name)` 计算交集，若此时根注册表未就绪会抛 `ToolRegistryUnavailableError` 导致交集为空而跳过遮蔽。
     - **方案**：`0.3.0` 的 `tools.restrict({ deny })` 本身允许传入尚未注册的工具名；对非 NTR 会话可直接按 `DELEGATE_FORCE_DENY_CANDIDATES`（或通过 `tools.getAll` / 延迟到 `tools/change` 重试）施加 `deny`，避免在 `agent/created` 静默漏遮蔽。

### 2.2 `SubagentProvider.prepareContinuable()` 被移除

- **宿主变更**：`packages/subagent/subagent/src/types.ts` 与 `src/index.ts` 删除了 `prepareContinuable`、`ContinuableCreateRequest` 和 `ContinuableCreateSpec`，改为在 `SubagentProvider` 上声明 `readonly continuable?: true`；`SubagentRuntime.registerProvider` 在 `start === undefined && continuable !== true` 时抛 `UNSUPPORTED_CAPABILITY`。
- **插件受影响点**：[src/bridge/acp-local-provider.ts](../../src/bridge/acp-local-provider.ts) · `AcpLocalSubagentProvider`。注册抛出异常会使 [src/index.ts](../../src/index.ts) · `wireSubagentProvider` 捕获错误并回滚 `acp` 与 `acp-local` 两个 provider，`acp_delegate` 完全失效。
- **方案**：将 `AcpLocalSubagentProvider` 更新为 `readonly continuable = true as const`，移除 `prepareContinuable` 及其废弃类型导入；同步更新相关单测与 `SubagentProvider` 结构化类型断言。

### 2.3 `continuable` 子智能体首轮消息来源改为 `agent-message`

- **宿主变更**：`packages/subagent/subagent/src/manager.ts` · `SubagentManager.startLocalNamed` 不再使用 `source: { kind: 'user' }` 发送子会话首条任务，改为调用 `createAgentMessage(...)` 发送 `source: { kind: 'agent-message', form: 'relay', senderSessionId: parent.id }`（文本带 `Agent <senderName> sent a message: ` 前缀）。
- **插件受影响点**：[src/bridge/agent-message-forward.ts](../../src/bridge/agent-message-forward.ts) · `AgentMessageForward.admit` 仅在 `user` 分支设置 `child.hasPrompted = true`，`agent-message` 分支未置位；这会导致后续对忙碌的 `acp-local` 子会话发送 `send_message` 时，`onInboxInserted` 检查 `child.hasPrompted !== true` 后静默放弃 `replaceBusyChild`（降级为排队而非打断重开）。
- **方案**：在 `AgentMessageForward.admit` 的 `agent-message` 分支同样维护 `child.hasPrompted = true`（注意区分首轮来自原始 `parentSessionId` 与后续来自其他 sender 的权限继承边界，核对 [src/bridge/delegate-policy.ts](../../src/bridge/delegate-policy.ts) 的 `AcpChildPolicyService` 不受影响）。同时在真实子会话链路复验 `createAgentMessage` 的文本前缀是否符合预期（`selectForwardPrompt` 已放行 `agent-message`）。

### 2.4 对话头部 `subagent-catalog` 槽位被移除，迁入 Session 侧栏面板

- **宿主变更**：`packages/client/ui-subagent/src/client/index.ts` 删除了 `conversation.session.header.actions` 中的 `id: 'subagent-catalog'` 条目，改为通过 `ctx.sessionPanelActivities.register({ id: 'subagents', ... })` 挂载到新的 `@deepseek-ai/dsh-client-ui-session-panel`（附带 `conversation.session.panel.activity.icon` 与 `conversation.session.panel.activity.item.actions`）；且 `SubagentCatalog.tsx` · `subagentActivities` 将 `mode: 'external'`（即 `dsh-ntr` 写入的 CodeBuddy 后台 worker `acp:*` 行）硬编码为无点击动作的静态 `inactive` 行。
- **插件受影响点**：[src/client/subagent-activity.tsx](../../src/client/subagent-activity.tsx) · `createSubagentCatalogClaim` / `findHostCatalog` 始终返回 `undefined`（`subagent catalog: host entry not available`），[src/client/subagent-panel.tsx](../../src/client/subagent-panel.tsx) · `OwnSubagentCatalog` 与 [src/client/subagent-detail.tsx](../../src/client/subagent-detail.tsx) · `SubagentDetailDialog` 在 `0.3.0` 完全无入口。
- **方案（待与用户拍板交互形态后实施）**：
  - **推荐方案 A（融入 0.3.0 Session 面板）**：探测 `ctx.sessionPanelActivities`（或通过 `conversation.session.panel.activity.item.actions` / 注册 ACP 会话自有的 `subagents` 活动数据源接管或补充），让 `mode: 'external'` 行在 NTR 会话下恢复插件六态状态、实时耗时，并把点击 / 详情按钮连回 `openSubagentDetail`（保留 [src/client/subagent-detail.tsx](../../src/client/subagent-detail.tsx)）；同时保留 `subagent-catalog` claim 作为旧宿主兼容兜底。
  - **备选方案 B（在头部保留独立触发器）**：若要在对话顶部保留独立计数芯片，改为直接注册 `conversation.session.header.actions` 自己的条目（不再依赖寻找宿主 `subagent-catalog` 影子）。

### 2.5 依赖版本墙升级与浏览器 `/client` 子路径迁移

- **宿主变更**：`@deepseek-ai/dsh-*` 全面升至 `0.3.0-rc.1`，`@deepseek-ai/cordis` 升至 `4.2.0`（`cordis-plugin-*` `1.2.0`），客户端运行时升至 React 19；`dsh-client-ui-slots` / `dsh-client-ui-primitives` 等客户端包的真实导出与 `SlotMap` 模块扩充均迁至 `./client` 子路径。
- **方案**：
  - 同步升级 [package.json](../../package.json) 中的 `devDependencies`（遵循 [AGENTS/host.md §5](../../AGENTS/host.md) 类型墙流程与 `legacy-peer-deps=true`，复核 peer 树）。
  - 将 [src/client/index.tsx](../../src/client/index.tsx)、[src/client/plan-dock.tsx](../../src/client/plan-dock.tsx)、[src/client/subagent-activity.tsx](../../src/client/subagent-activity.tsx)、[src/client/acp-tool-view.tsx](../../src/client/acp-tool-view.tsx)、[src/client/primitives.d.ts](../../src/client/primitives.d.ts) 等处的类型导入与 `declare module` 适配至 `@deepseek-ai/dsh-client-ui-slots/client` 与 `@deepseek-ai/dsh-client-ui-primitives/client`；同时核实 [tsdown.config.mjs](../../tsdown.config.mjs) 的 `EXTERNAL` 在 `0.3.0-rc.1` `ClientModuleSystem.resolveModuleId` 下的运行时解析。

---

## §3 次级风险与功能缺口（P1 / P2）

1. **宿主 MCP 同步遗漏 `@deepseek-ai/dsh-mcp-manager/server` 行（P1）**：`0.3.0` 新增每服务器一行的 `@deepseek-ai/dsh-mcp-manager/server` 插件（调用 `ctx.mcpManager.register(serverName, entry)`）；[src/bridge/host-mcp.ts](../../src/bridge/host-mcp.ts) 的 `readLoaderMcpSnapshot` 目前只匹配 `HOST_MCP_CLIENT_PLUGIN`（`@deepseek-ai/dsh-mcp-client`），需补充识别 `@deepseek-ai/dsh-mcp-manager/server` 行（其停用语义看 `row.disabled`，且 schema 禁止 `enabled`），并对带 `oauth` 字段的条目做只读标注或提示。
2. **本地委派父会话缺少模型选择时抛 `MODEL_UNAVAILABLE`（P1）**：`SubagentManager.startLocalNamed` 现调用 `requireInitialModel` 校验 `parent.model.current()`。需确保 NTR 根会话发起 `dsh-acp-subagents` 委派前 `parent.model.current()` 已被 `selectBoundRoute` 写入或具有有效选择，或在报错前给出清晰诊断。
3. **非中英文界面隐藏宿主消息动作按钮失效（P2）**：`ui-chat` 与 `ui-message-feedback` 新增 `ja` / `es` / `fr` / `de` / `ru` / `pt` 本地化串；需补充这 6 种语言的 `aria-label` 到 [src/client/acp-ui.tsx](../../src/client/acp-ui.tsx) 与 [src/client/branch-action.tsx](../../src/client/branch-action.tsx)（或推动更稳定的属性锚点）。
4. **暗色主题令牌与新槽位细节（P2）**：`--dsw-alias-state-error-tertiary` 在 `0.3.0` 主题包仍未定义（限流/未登录横幅暗色模式继续走浅红兜底）；`ui-agent-preset` 在 `conversation.input.left` 新增了 `agent-preset`（仅无 preset 的已开始会话可见）；`conversation.view` 建议根容器视需要加上 `isolation: isolate`。

---

## §4 实施批次与验收标准

### 分批顺序

1. **批次 1 — 类型墙升级与编译基线**：升级 [package.json](../../package.json) `devDependencies` 至 `0.3.0-rc.1` / `cordis` `4.2.0`，迁齐 `/client` 子路径类型导入，跑通 `npm run typecheck` 与 `npm run verify:fast`（暴露所有编译期破坏点）。
2. **批次 2 — 工具注册与 `acp-local` 子代理修复（恢复全部运行时核心通路）**：
   - 修复 [src/bridge/acp-local-provider.ts](../../src/bridge/acp-local-provider.ts)（`continuable: true`）与 [src/bridge/agent-message-forward.ts](../../src/bridge/agent-message-forward.ts)（`agent-message` 首轮置 `hasPrompted = true`）。
   - 修复 `ctx.tools` 四处接线（[src/bridge/virtual-tool-registration.ts](../../src/bridge/virtual-tool-registration.ts)、[src/bridge/delegate-registration.ts](../../src/bridge/delegate-registration.ts)、[src/bridge/delegate-force-mask.ts](../../src/bridge/delegate-force-mask.ts)、[presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs)）。
3. **批次 3 — 子智能体面板迁移与 MCP 同步补全**：
   - 完成 `subagent-catalog` 到 `0.3.0` `ui-session-panel`（或头部自注册）的适配，恢复 `external` 行实时状态与 `SubagentDetailDialog`。
   - 补全 [src/bridge/host-mcp.ts](../../src/bridge/host-mcp.ts) 对 `@deepseek-ai/dsh-mcp-manager/server` 的读取与测试；补充多语言隐藏选择器。
4. **批次 4 — 文档同步与全量回归**：同步更新 [AGENTS/host.md](../../AGENTS/host.md)（§5.1 / §5.2 与类型墙版本）、[AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/ui.md](../../AGENTS/ui.md) 及 [docs/todo.md](../todo.md)。

### 验收标准

- **静态与全量测试**：`npm run verify`（`check:size` + `tsc` + `tsdown` + `vitest run tests`）全绿，新契约均有针对性单测/集成测试覆盖。
- **本机 `0.3.0-rc.1` 真机冒烟**（挂到本地 DSH Desktop `0.3.0-rc.1` 实测）：
  1. 新建 NTR 会话，确认 composer 底座与 mode 控件正常渲染，发首轮消息并触发工具调用，`dsh_ntr__acp_tool_call` 卡片输出正常；请求头不含 `acp_delegate` / `acp_release`。
  2. `standard` 预设选中 `nativeVisible` ACP 模型触发工具调用，不报 `UNKNOWN_TOOL`。
  3. 触发 `acp_delegate`（验证 `acp-local` 创建、运行中 `send_message` 打断重开、子智能体状态与详情打开、以及 `force` 档遮蔽原生委派工具）。
  4. 配置 `@deepseek-ai/dsh-mcp-manager/server` 行，确认 NTR 设置页宿主 MCP 列表可见并同步。

---

## §5 开工前待拍板问题

1. **是否需要保留对 `0.2.2-rc.5` 老宿主的向后兼容**？（若不保留，可大幅简化 `ctx.tools` 与 `subagent-catalog` 双轨代码；若保留，均需结构化特性探测并留两套分支。）
2. **子智能体 UI 在 `0.3.0` 的落点**：优先接入宿主新的 Session 侧栏面板（`sessionPanelActivities`），还是在对话头部保留插件自己的独立按钮入口？
