# 方案：DSH `0.3.0-rc.1` 宿主适配升级（最高优先级）

- 状态：**全部代码与自动化回归已落地（批次 1–4 收口）；真机冒烟清单保留在 §4 供宿主实测核对**。
- 基准基线：批次 1 已把全部 `@deepseek-ai/dsh-*` devDep 精确锁到 `0.3.0-rc.1`（`@deepseek-ai/cordis` `4.2.0`、`cordis-plugin-*` `1.2.0`），并补齐测试服务图运行时 import 的四个 peer（`dsh-session-data` / `dsh-session-store` / `dsh-working-directory-context` / `dsh-ptc-runtime`）；升级前是 `0.2.2-rc.5` / `0.1.5-rc.1` + `cordis` `4.1.0`。目标宿主是 `deepseek-harness` 标签 `dsh-v0.3.0-rc.1`（`cordis` `4.2.0`、React 19）。本机 **web profile 仍是 `0.2.2-rc.5`、Desktop 已是 `0.3.0-rc.1`**，所以保留双轨兼容；装依赖要显式走 `--registry=https://registry.npmjs.org/`（镜像缺 `dsh-agent-loop-testkit@0.3.0-rc.1`）。
- 关联文档：[AGENTS.md](../../AGENTS.md)、[AGENTS/host.md](../../AGENTS/host.md)、[AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/ui.md](../../AGENTS/ui.md)、[docs/todo.md](../todo.md)。

---

## §0 新会话接手协议

冷启动或上下文压缩后接手本任务，按以下顺序操作：

1. 先读 [AGENTS/host.md §5](../../AGENTS/host.md) 与本文 **§2 破坏性不兼容清单**、**§5 实施批次与验收**。
2. 动手修改前在本地 `M:\Coding\research\deepseek-harness` 确认当前标签（`dsh-v0.3.0-rc.1` 或更新版本），以及本机安装目录的 `dsh/package.json` 版本。注（2026-12-13）：该仓工作区检出停在 `dsh-v0.2.3-alpha.3`，但 `dsh-v0.3.0-rc.1` 标签对象已在本地——用 `git show dsh-v0.3.0-rc.1:<path>` / `git grep <pattern> dsh-v0.3.0-rc.1 -- <path>` 只读核对即可，不必切分支。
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
     - **批次 2 实施**：`AcpVirtualToolRegistration.sync` 在 registry plane（`tools.include` 在场、`tools.resolve` 缺席，判定集中在 [src/bridge/tools-plane.ts](../../src/bridge/tools-plane.ts) · `isRegistryToolsPlane`）改走 `tools.include(acpVirtualToolSource(definition))`——一个按 Agent 准入的源（宿主 `AgentToolRegistry` 的结构等价物，手写、不引宿主运行时值）。准入在**查询时**算：读 `agent.model.current()`，正是 `preStep` 在 `ToolStep.capture` 前一刻捕获的那份选择，所以换模型在下一步生效；整个判定包在 try/catch 里（读会话日志也会抛，抛出去会连带整步失败）。NTR preset 与 `provider: 'acp'` 的 Agent 拿到**同一个定义对象**（`ToolStep.declares` 按身份比对），无 scope 的视图照常列出它（`include()` 的冲突检查与 `restrict({ allow })` 依赖）。不再探测 `tools.get()`（根未选定时会抛）；名字冲突由 `include()` 自己抛 `ToolCompositionError`，捕获后只通知一次。0.2.2 的 `{ when }` 分支原样保留。
     - **与 `when` 的一处差异**：dispatch 时宿主会重新解析一次并要求 `toolStep.declares(entry)`，所以步中把模型从 ACP 换走会让本步**尚未开始**的卡片按 `UNKNOWN_TOOL` 失败（宿主对 `AgentToolRegistry` 撤回工具的既定语义）；`when` 的结果则在整步内冻结。
  2. **委派工具泄漏进 NTR 会话**（[src/bridge/delegate-registration.ts](../../src/bridge/delegate-registration.ts) · `AcpDelegateRegistration.register` / `excludesNtr`）：`tools.register(definition, { when: excludesNtr })` 的 `{ when }` 在 `0.3.0` 被静默忽略，`acp_delegate` 与 `acp_release` 会直接出现在 `acp` 预设会话的请求头里。
     - **方案**：双保险——① 在 [presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs) 挂载时调用 `ctx.tools.restrict({ deny: ['acp_delegate', 'acp_release'] })`（`0.3.0` 允许在尚未有提供方时预先声明 `deny`，且只在 `preset-acp` 作用域生效）；② 若仍需兼容动态切换 preset，在 `AcpDelegateRegistration` 侧同步改用 `AgentToolRegistry` / `tools.include` 按会话 `agentPreset !== 'acp'` 显式管控。
     - **批次 2 实施**：只做①——`acp-guard.mjs` · `denyDelegateTools` 在挂载时对 preset scope 调 `ctx.tools.restrict({ deny: ['acp_delegate', 'acp_release'] })`（仅 registry plane；0.2.2 仍由 `when` 负责，硬编码 deny 在那边会抛 `unknown tool`）。它与预注册共用同一条 `ctx.inject(['tools'])` 晚到接缝，重复投递不叠加第二份限制。②未实施：NTR 会话的定义就是「Agent 绑在 `acp` preset 这一代的 scope 上」，换 preset 走 recompose（新一代 scope 会重新挂 guard），注册侧不需要再算一遍。
  3. **NTR preset 虚拟工具预留竞态**（[presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs) · `reserveVirtualTool`）：当前先执行 `settled = true` 再调 `tools.get(ACP_TOOL_CALL_NAME)`；若 `preset-acp` 在 `tool-registry-native` 调用 `setRoot` 之前初始化，`tools.get()` 抛出 `ToolRegistryUnavailableError` 被吞掉，`tools.register()` 不执行且不再重试；又因 `ToolStep.capture()` 在 `tools/execute` 前已冻结声明集合，执行期懒注册无法补救。
     - **方案**：`reserveVirtualTool` 监听 `tools/change` 并在 `tools.get()` 抛出时保持未完成状态以便重试；或者直接在不覆盖已有定义的前提下注册（`ToolsService.register` 在作用域层插入定义，不要求 `setRoot` 已完成），若遇冲突再处理。
     - **批次 2 实施**：`reserveVirtualTool` 只有在 `tools.get()` 成功返回后才 settle；抛错（根注册表未选定）时保持未完成并挂 `ctx.on('tools/change')` 重试，落定即退订。监听器自身不抛——宿主会把抛错的 observer 聚合成 `AggregateError` 并回滚触发它的那次贡献。registry plane 下还有一条：即使无 scope 探测看到的是**插件自己的全局 `tools.include()` 源**（按 schema 指纹认出），也仍在本 preset scope 注册自己的定义——NTR 不依赖全局 include 是否落定；真实宿主工具（指纹不符）依旧不遮蔽。0.2.2 保持「看到任何条目就不注册」。
  4. **Force 档工具遮蔽**（[src/bridge/delegate-force-mask.ts](../../src/bridge/delegate-force-mask.ts) · `AcpDelegateForceMask.maskAgent`）：在 `agent/created` 时调用 `agent.ctx.tools.get(name)` 计算交集，若此时根注册表未就绪会抛 `ToolRegistryUnavailableError` 导致交集为空而跳过遮蔽。
     - **方案**：`0.3.0` 的 `tools.restrict({ deny })` 本身允许传入尚未注册的工具名；对非 NTR 会话可直接按 `DELEGATE_FORCE_DENY_CANDIDATES`（或通过 `tools.getAll` / 延迟到 `tools/change` 重试）施加 `deny`，避免在 `agent/created` 静默漏遮蔽。
     - **批次 2 实施**：`AcpDelegateForceMask.denyListFor` 在 registry plane 直接 deny 全部 `DELEGATE_FORCE_DENY_CANDIDATES`（不再 `tools.get` 探测，NTR 形状的 Agent 也照 deny——那边不存在的名字被 deny 是空操作）；plane 先读该 Agent 自己的 `ctx.tools`、再回落全局服务。0.2.2 保持求交。

### 2.2 `SubagentProvider.prepareContinuable()` 被移除

- **宿主变更**：`packages/subagent/subagent/src/types.ts` 与 `src/index.ts` 删除了 `prepareContinuable`、`ContinuableCreateRequest` 和 `ContinuableCreateSpec`，改为在 `SubagentProvider` 上声明 `readonly continuable?: true`；`SubagentRuntime.registerProvider` 在 `start === undefined && continuable !== true` 时抛 `UNSUPPORTED_CAPABILITY`。
- **插件受影响点**：[src/bridge/acp-local-provider.ts](../../src/bridge/acp-local-provider.ts) · `AcpLocalSubagentProvider`。注册抛出异常会使 [src/index.ts](../../src/index.ts) · `wireSubagentProvider` 捕获错误并回滚 `acp` 与 `acp-local` 两个 provider，`acp_delegate` 完全失效。
- **方案**：将 `AcpLocalSubagentProvider` 更新为 `readonly continuable = true as const`，移除 `prepareContinuable` 及其废弃类型导入；同步更新相关单测与 `SubagentProvider` 结构化类型断言。
- **批次 2 实施**：`AcpLocalSubagentProvider` 声明 `readonly continuable = true as const`（0.3.0 的 `registerProvider` 对既无 `start` 又无该声明的 provider 抛 `UNSUPPORTED_CAPABILITY`，会让 `wireSubagentProvider` 把两个 provider 一起回滚）；`prepareContinuable` 与两个手抄的 0.2.2 类型保留给老宿主。

### 2.3 `continuable` 子智能体首轮消息来源改为 `agent-message`

- **宿主变更**：`packages/subagent/subagent/src/manager.ts` · `SubagentManager.startLocalNamed` 不再使用 `source: { kind: 'user' }` 发送子会话首条任务，改为调用 `createAgentMessage(...)` 发送 `source: { kind: 'agent-message', form: 'relay', senderSessionId: parent.id }`（文本带 `Agent <senderName> sent a message: ` 前缀）。
- **插件受影响点**：[src/bridge/agent-message-forward.ts](../../src/bridge/agent-message-forward.ts) · `AgentMessageForward.admit` 仅在 `user` 分支设置 `child.hasPrompted = true`，`agent-message` 分支未置位；这会导致后续对忙碌的 `acp-local` 子会话发送 `send_message` 时，`onInboxInserted` 检查 `child.hasPrompted !== true` 后静默放弃 `replaceBusyChild`（降级为排队而非打断重开）。
- **方案**：在 `AgentMessageForward.admit` 的 `agent-message` 分支同样维护 `child.hasPrompted = true`（注意区分首轮来自原始 `parentSessionId` 与后续来自其他 sender 的权限继承边界，核对 [src/bridge/delegate-policy.ts](../../src/bridge/delegate-policy.ts) 的 `AcpChildPolicyService` 不受影响）。同时在真实子会话链路复验 `createAgentMessage` 的文本前缀是否符合预期（`selectForwardPrompt` 已放行 `agent-message`）。
- **批次 2 实施**：`AgentMessageForward.admit` 的 `agent-message` 分支置 `child.hasPrompted = true`；权限继承仍由 `AcpChildPolicyService` 按 `senderSessionId === parentSessionId` 判定，不受影响。**复验结论（与预期不同）**：0.3.0 的首轮任务经 `createAgentMessage` 带 `Agent <sender> sent a message: ` 前缀，parent 投递再追加结果投递指引（`withResultDeliveryGuidance`），`send_message` 跟进同样带前缀；ACP 子会话收到的因此不再是裸任务。插件按消息内容原样转发、**不剥离**（不耦合宿主措辞），相关断言改为「任务文本仍在」。若要让子会话只看到裸任务，需要另立一项「按宿主措辞剥离」的改动。

### 2.4 对话头部 `subagent-catalog` 槽位被移除，迁入 Session 侧栏面板

- **宿主变更**：`packages/client/ui-subagent/src/client/index.ts` 删除了 `conversation.session.header.actions` 中的 `id: 'subagent-catalog'` 条目，改为通过 `ctx.sessionPanelActivities.register({ id: 'subagents', ... })` 挂载到新的 `@deepseek-ai/dsh-client-ui-session-panel`（附带 `conversation.session.panel.activity.icon` 与 `conversation.session.panel.activity.item.actions`）；且 `SubagentCatalog.tsx` · `subagentActivities` 将 `mode: 'external'`（即 `dsh-ntr` 写入的 CodeBuddy 后台 worker `acp:*` 行）硬编码为无点击动作的静态 `inactive` 行。
- **插件受影响点**：[src/client/subagent-activity.tsx](../../src/client/subagent-activity.tsx) · `createSubagentCatalogClaim` / `findHostCatalog` 始终返回 `undefined`（`subagent catalog: host entry not available`），[src/client/subagent-panel.tsx](../../src/client/subagent-panel.tsx) · `OwnSubagentCatalog` 与 [src/client/subagent-detail.tsx](../../src/client/subagent-detail.tsx) · `SubagentDetailDialog` 在 `0.3.0` 完全无入口。
- **方案（待与用户拍板交互形态后实施）**：
  - **推荐方案 A（融入 0.3.0 Session 面板）**：探测 `ctx.sessionPanelActivities`（或通过 `conversation.session.panel.activity.item.actions` / 注册 ACP 会话自有的 `subagents` 活动数据源接管或补充），让 `mode: 'external'` 行在 NTR 会话下恢复插件六态状态、实时耗时，并把点击 / 详情按钮连回 `openSubagentDetail`（保留 [src/client/subagent-detail.tsx](../../src/client/subagent-detail.tsx)）；同时保留 `subagent-catalog` claim 作为旧宿主兼容兜底。
  - **备选方案 B（在头部保留独立触发器）**：若要在对话顶部保留独立计数芯片，改为直接注册 `conversation.session.header.actions` 自己的条目（不再依赖寻找宿主 `subagent-catalog` 影子）。
- **已拍板：方案 A（2026-12-13，用户确认）**；B 只在 A 的接口核实不过时兜底，未启用。
- **批次 3 实施（方案 A，经 `dsh-v0.3.0-rc.1` 标签源码核实后落地）**：
  - **核实结论**：`sessionPanelActivities.register({ id, title, order, observe })` 对重复 id 直接抛错、且活动只能列自己的 item，**无法接管宿主的 `subagents` 栏**；实际形态是**侧栏里插件自己的一栏**（id `ntr-acp-workers`、order 210，紧跟宿主 `subagents` 200），宿主那栏的 `external` 灰行原样保留。宿主 item 契约：`{ id, status, text, time?, action?, details? }`；`observe` 返回 `{ getSnapshot, subscribe }`；宿主按值比对列表、`action.onClick` 按身份比对；空活动不渲染。
  - **落点**：新增 [src/client/subagent-session-activity.ts](../../src/client/subagent-session-activity.ts) · `subagentActivityStatus` / `subagentActivityItems` / `createSubagentSessionActivity` / `installSubagentSessionActivity`；[src/client/index.tsx](../../src/client/index.tsx) · `createSessionActivityDiagSink` 与注册处。六态映射 `pending→waiting` / `running→running` / `completed→done` / `failed→failed` / `cancelled→canceled` / `unknown→inactive`（**绝不画成完成**，悬停卡用 `details.statusText` 说插件自己的话）；`time` 在飞给 `startedAt`、终态给 `endedAt ?? lastActivityAt`；`action: goto` 打开同一个只读详情浮层 `openSubagentDetail`；`unknown` 不给时长（宿主按值比对 `details`，会动的数字会整栏重绘）；`onClick` 每个 `childId` 只发一次；只读、不给 `onStop`。
  - **双轨**：注册走 `ctx.inject(['sessionPanelActivities'], …)`（宿主 `ui-subagent` 同一接缝），老宿主没有该服务 → body 永不执行，头部 claim 仍是唯一入口；宿主契约是手抄的结构化类型，不引宿主运行时值、不新增依赖。
  - **不向宿主抛错**：宿主在自己的 Session 面板 effect 里调 `observe` / `getSnapshot`，抛错会连累所有已持有会话——读不懂的记录（store 原样折进 wire 帧）跳过、重建失败保留上一份好列表并留一条诊断；缓存键是记录映射的身份 + 语言，无关的 store 变化不重建。
  - **验证**：`npm run verify:fast` 全绿；全量 `npm run verify` 全绿（3036 例通过，另 5 例按既有条件跳过）；unit 桶 2208 例全过（另 2 例按既有条件跳过），其中 [tests/subagent-session-activity.spec.ts](../../tests/subagent-session-activity.spec.ts) 21 例；五处变异（`unknown→done`、每次新造 `onClick`、去掉不可读记录过滤、去掉 `getSnapshot` 的兜底、反转缓存键）各自转红。独立上下文审核（对照 `dsh-v0.3.0-rc.1` 源码）提出两条必修——异常记录抛进宿主 effect、`register` 的 catch 过宽——均已处理（前者按上条加固；后者保留 catch 并写明理由：修完后插件侧唯一能触发的只剩「重复 id」，宿主在改动任何状态之前就抛）。**真机冒烟（验收 3 的子智能体状态与详情打开）尚未做。**

### 2.5 依赖版本墙升级与浏览器 `/client` 子路径迁移

- **宿主变更**：`@deepseek-ai/dsh-*` 全面升至 `0.3.0-rc.1`，`@deepseek-ai/cordis` 升至 `4.2.0`（`cordis-plugin-*` `1.2.0`），客户端运行时升至 React 19；`dsh-client-ui-slots` / `dsh-client-ui-primitives` 等客户端包的真实导出与 `SlotMap` 模块扩充均迁至 `./client` 子路径。
- **方案**：
  - 同步升级 [package.json](../../package.json) 中的 `devDependencies`（遵循 [AGENTS/host.md §5](../../AGENTS/host.md) 类型墙流程与 `legacy-peer-deps=true`，复核 peer 树）。
  - 将 [src/client/index.tsx](../../src/client/index.tsx)、[src/client/plan-dock.tsx](../../src/client/plan-dock.tsx)、[src/client/subagent-activity.tsx](../../src/client/subagent-activity.tsx)、[src/client/acp-tool-view.tsx](../../src/client/acp-tool-view.tsx)、[src/client/primitives.d.ts](../../src/client/primitives.d.ts) 等处的类型导入与 `declare module` 适配至 `@deepseek-ai/dsh-client-ui-slots/client` 与 `@deepseek-ai/dsh-client-ui-primitives/client`；同时核实 [tsdown.config.mjs](../../tsdown.config.mjs) 的 `EXTERNAL` 在 `0.3.0-rc.1` `ClientModuleSystem.resolveModuleId` 下的运行时解析。
  - **批次 1 核实结论（双轨下不迁移）**：`0.3.0-rc.1` 的 `packages/client/modules/src/client/system.ts` · `resolveModuleId` 对已注册的裸 id 原样返回、否则剥 `/client` 后缀；`BootModuleRow.id` 就是包名（模块表键）；`0.2.2-rc.5` 的加载器同样对 `request` / `specifier` 调 `stripClientSuffix`。因此 bundle 现有的裸名 `require('@deepseek-ai/dsh-client-ui-primitives')` 在两代宿主都能解析；类型侧 `0.3.0-rc.1` 的 `ui-slots` / `ui-primitives` 根导出 `types` 已指向 `lib/types/client/index.d.ts`，typecheck 直接通过。结论：本插件**不需要**把导入与 `declare module` 改到 `/client`，[tsdown.config.mjs](../../tsdown.config.mjs) 的 `EXTERNAL` 也不必改。若将来要对齐宿主写法（宿主自身 864 处导入全用 `/client`），须同时改值导入、`primitives.d.ts` 与 `EXTERNAL`，并在 web（`0.2.2`）与 Desktop（`0.3.0`）两代宿主上各冒烟一次。

---

## §3 次级风险与功能缺口（P1 / P2）

1. **宿主 MCP 同步遗漏 `@deepseek-ai/dsh-mcp-manager/server` 行（P1）**：`0.3.0` 新增每服务器一行的 `@deepseek-ai/dsh-mcp-manager/server` 插件（调用 `ctx.mcpManager.register(serverName, entry)`）；[src/bridge/host-mcp.ts](../../src/bridge/host-mcp.ts) 的 `readLoaderMcpSnapshot` 目前只匹配 `HOST_MCP_CLIENT_PLUGIN`（`@deepseek-ai/dsh-mcp-client`），需补充识别 `@deepseek-ai/dsh-mcp-manager/server` 行（其停用语义看 `row.disabled`，且 schema 禁止 `enabled`），并对带 `oauth` 字段的条目做只读标注或提示。
2. **本地委派父会话缺少模型选择时抛 `MODEL_UNAVAILABLE`（P1）**：`SubagentManager.startLocalNamed` 现调用 `requireInitialModel` 校验 `parent.model.current()`。需确保 NTR 根会话发起 `dsh-acp-subagents` 委派前 `parent.model.current()` 已被 `selectBoundRoute` 写入或具有有效选择，或在报错前给出清晰诊断。
3. **非中英文界面隐藏宿主消息动作按钮失效（P2）**：`ui-chat` 与 `ui-message-feedback` 新增 `ja` / `es` / `fr` / `de` / `ru` / `pt` 本地化串；需补充这 6 种语言的 `aria-label` 到 [src/client/acp-ui.tsx](../../src/client/acp-ui.tsx) 与 [src/client/branch-action.tsx](../../src/client/branch-action.tsx)（或推动更稳定的属性锚点）。
4. **暗色主题令牌与新槽位细节（P2）**：`--dsw-alias-state-error-tertiary` 在 `0.3.0` 主题包仍未定义（限流/未登录横幅暗色模式继续走浅红兜底）；`ui-agent-preset` 在 `conversation.input.left` 新增了 `agent-preset`（仅无 preset 的已开始会话可见）；`conversation.view` 建议根容器视需要加上 `isolation: isolate`。

---

## §4 实施批次与验收标准

### 分批顺序

1. **批次 1 — 类型墙升级与编译基线（已落地，已审核）**：升级 [package.json](../../package.json) `devDependencies` 至 `0.3.0-rc.1` / `cordis` `4.2.0`、补齐四个运行时 peer；`/client` 子路径经核实无需迁移（见 §2.5 批次 1 核实结论）；`npm run typecheck` 与 `npm run verify:fast` 全绿、unit 桶 2181 例全通过，bridge 桶按预期停在 `acp-local` provider 注册（批次 2 第一项）。
2. **批次 2 — 工具注册与 `acp-local` 子代理修复（已实施，已过独立审核）**：
   - 修复 [src/bridge/acp-local-provider.ts](../../src/bridge/acp-local-provider.ts)（`continuable: true`）与 [src/bridge/agent-message-forward.ts](../../src/bridge/agent-message-forward.ts)（`agent-message` 首轮置 `hasPrompted = true`）。
   - 修复 `ctx.tools` 四处接线（[src/bridge/virtual-tool-registration.ts](../../src/bridge/virtual-tool-registration.ts)、[src/bridge/delegate-registration.ts](../../src/bridge/delegate-registration.ts) 的说明、[src/bridge/delegate-force-mask.ts](../../src/bridge/delegate-force-mask.ts)、[presets/acp/acp-guard.mjs](../../presets/acp/acp-guard.mjs)），判定集中在新增的 [src/bridge/tools-plane.ts](../../src/bridge/tools-plane.ts)；实施细节见 §2.1–§2.3 的「批次 2 实施」。
   - **全量回归顺带修的三处（都不在原清单里）**：
     - `InteropMcpService.awaitRunSettlement` 的等待归属：被中止的旧 `wait_task` 若在新等待接手同一 run 之后才送达 abort，会把共享状态改成 `timed-out-async`，结算通知因此不被消费、父会话被多唤醒一次。改为「只有最新一次等待能改 run 状态」；被接管的旧等待到自己的期限后只为自己超时，不再无限挂着。这是既有的竞态，0.3.0 的时序把它暴露出来。
     - `tests/bridge/a1-per-session.spec.ts` 的启动失败文案断言补上 `EPIPE`（Windows shim 下 `cmd.exe` 先退出、握手首写失败的合法结果；该用例与本批次无代码交集，单独跑也约五成概率失败）。
     - 独立审核后补的加固：guard 在 registry plane 下不再因看到插件自己的全局源而放弃 preset scope 注册；`admitsAgentScope` 整段不抛；force mask 的 plane 先读 Agent 自己的 `ctx.tools`。
   - 验证：`npm run verify:fast` 全绿；`npm run verify` 全绿（3014 例通过，另 5 例按既有条件跳过）；每处修复都做了变异验证（撤掉修复 → 对应用例转红）。真机冒烟（下方验收 1–3）**尚未做**。
3. **批次 3 — 子智能体面板迁移、MCP 同步补全与多语言隐藏选择器（已实施）**：
   - 子智能体面板：**已按方案 A 实施**（见 §2.4 批次 3 实施）——0.3.0 侧栏里插件自有的 `ntr-acp-workers` 活动恢复实时状态、计时与 `SubagentDetailDialog` 入口；宿主那栏的 `external` 灰行按宿主语义保留。
   - **MCP 同步与 OAuth 跳过（已实施）**：经核实 `dsh-v0.3.0-rc.1` / `rc.2` 的 `dsh-mcp-manager/src/server-row.ts` 与 `entry.ts`，`@deepseek-ai/dsh-mcp-manager/server` 经 `ctx.mcpManager.register(serverName, entry)` 写入私有 `registrations` 表（不进 `config.servers.get()`），且禁止 `config.enabled`、开关只看 loader 行的 `disabled`。[src/bridge/host-mcp.ts](../../src/bridge/host-mcp.ts) · `HOST_MCP_MANAGER_SERVER_PLUGIN` / `loaderRowOf` 已纳入读取，并对 `oauth` 条目（含 `dsh-mcp-manager` 表与 `/server` 行）标 `hasOAuth: true`、`syncable: false` 跳过同步；[src/protocol/ui.ts](../../src/protocol/ui.ts) 与 [src/client/shared-mcp-preference.tsx](../../src/client/shared-mcp-preference.tsx) 已补齐徽标与说明。
   - **多语言消息动作选择器（已实施）**：逐字拷贝 `dsh-client-ui-chat` 与 `dsh-client-ui-message-feedback`（`0.3.0-rc.1` / `rc.2` 零差异）全部 8 种语言（`zh` / `en` / `ja` / `es` / `fr` / `de` / `ru` / `pt`，含 `es` 原文小写 `buena respuesta`），同步更新 [src/client/acp-ui.tsx](../../src/client/acp-ui.tsx) 的 32 条隐藏规则、[src/client/branch-action.tsx](../../src/client/branch-action.tsx) 的 `HOST_BRANCH_LABELS` / `HOST_LIKE_LABELS` 与 [src/client/index.tsx](../../src/client/index.tsx) 的 `probeHostActionLabels`；同步修正 [tests/branch-action.spec.tsx](../../tests/branch-action.spec.tsx) 因 React 19 `createRoot` 清空容器导致宿主按钮丢失的问题，并补上非中英 `data-unavailable` 联动测试与 8 语言一致性断言。
   - **`requireInitialModel` / `MODEL_UNAVAILABLE` 核实（无需改码）**：`delegate-provider.ts` 与 `interop-mcp-service.ts` 均不传 `spec.agentOptions`，跳过 `validateModelSelection`；正常根会话下 `acp-guard.mjs` 在 `agent/inbox/inserted` 与 `agent/inbox/claimed` 调用 `selectBoundRoute` 写入 `model/selection`，`parent.model.current()` 有值。
4. **批次 4 — 文档同步与全量回归（已实施）**：已同步更新 [AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/protocol.md](../../AGENTS/protocol.md)、[AGENTS/state.md](../../AGENTS/state.md)、[AGENTS/ui.md](../../AGENTS/ui.md)、[AGENTS/host.md](../../AGENTS/host.md) 及 [docs/todo.md](../todo.md)（P0 条目已移出）。

### 验收标准

- **静态与全量测试**：`npm run verify`（`check:size` + `tsc` + `tsdown` + `vitest run tests`）全绿，新契约均有针对性单测/集成测试覆盖。
- **本机 `0.3.0-rc.1` 真机冒烟**（挂到本地 DSH Desktop `0.3.0-rc.1` 实测）：
  1. 新建 NTR 会话，确认 composer 底座与 mode 控件正常渲染，发首轮消息并触发工具调用，`dsh_ntr__acp_tool_call` 卡片输出正常；请求头不含 `acp_delegate` / `acp_release`。
  2. `standard` 预设选中 `nativeVisible` ACP 模型触发工具调用，不报 `UNKNOWN_TOOL`。
  3. 触发 `acp_delegate`（验证 `acp-local` 创建、运行中 `send_message` 打断重开、子智能体状态与详情打开、以及 `force` 档遮蔽原生委派工具）。
  4. 配置 `@deepseek-ai/dsh-mcp-manager/server` 行，确认 NTR 设置页宿主 MCP 列表可见并同步。

---

## §5 开工前待拍板问题

1. ~~**是否需要保留对 `0.2.2-rc.5` 老宿主的向后兼容？**~~ **已定：保留双轨**（本机 web profile 仍是 `0.2.2-rc.5`、Desktop 已是 `0.3.0-rc.1`）。批次 2 的所有分叉都是结构化特性探测（`isRegistryToolsPlane` / guard 里的 `include`·`resolve` 探测），没有版本号判断。
2. ~~**子智能体 UI 在 `0.3.0` 的落点**~~ **已定（2026-12-13）：方案 A——接入宿主 Session 侧栏**（经 `dsh-v0.3.0-rc.1` 标签源码核实后实施；B「头部自注册」只在 A 的接口核实不过时兜底，未启用）。实施细节见 §2.4。
3. ~~**ACP 子会话首轮是否应剥掉宿主的 `Agent <sender> sent a message: ` 前缀与结果投递指引？**~~ **已定（2026-12-13）：不剥，保持原样转发**——没有证据表明这两段英文造成实际问题，剥壳要耦合宿主文案，与仓库「不耦合宿主措辞」的立场相悖。若日后实测到子 agent 因此跑偏，再另立「只剥开头那一块文本块」的最小改动（结尾指引对「把结果写进最终答复」有用，留着）。
