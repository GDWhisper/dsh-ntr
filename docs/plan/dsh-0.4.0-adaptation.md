# 方案：DSH `0.4.0` 前瞻性宿主适配（向后兼容旧版）

- 状态：**批次 A + 批次 B 已实施，批次 C 留待 `0.4.0` RC/正式版**；全量 `npm run verify` 通过（284 个测试文件、3,874 条测试通过，另 1 个文件 / 5 条测试跳过），收尾定向回归 113 条通过；隔离 `dsh web`（`0.3.0-rc.4`）已验证模型警告的开关与窄屏换行、Mock NTR 对话、统计弹窗及新旧俄语分支隐藏。`0.4.0` 真实宿主运行验证仍待对应版本环境。
- 适配立场：**前瞻性多代兼容**。当前 `deepseek-harness` 最新标签为开发版 `dsh-v0.4.0-alpha.1`（`cordis` `4.2.2-alpha.3`），大量用户仍停留在 `0.3.0-rc.x` / `0.2.2-rc.5`。本方案要求**同一份发布包同时兼容 `0.2.2-rc.5`、`0.3.0-rc.x` 与 `0.4.0-alpha.1`+**，禁止只迁新不顾旧；且在 `0.4.0` 正式版/RC 发布前，**不提前把 `package.json` 的类型墙绑死在 `0.4.0-alpha.1` 开发版上**。
- 审计基线：对比 `M:\Coding\research\deepseek-harness` 标签 `dsh-v0.3.0-rc.1..dsh-v0.4.0-alpha.1`（提交 `e018ed8b99`）的升级指南与源码差异，对照本仓当前 `0.3.0-rc.1` 类型墙及全部宿主植入点。
- 关联文档：[AGENTS.md](../../AGENTS.md)、[AGENTS/host.md](../../AGENTS/host.md)、[docs/plan/dsh-0.3.0-adaptation.md](./dsh-0.3.0-adaptation.md)、[docs/todo.md](../todo.md)。

---

## §0 新会话接手协议

冷启动或上下文压缩后接手本任务，按以下顺序操作：

1. 先读 [AGENTS/host.md §5](../../AGENTS/host.md) 与本文 **§2（前瞻期即可落地的运行时兼容）**、**§3（留待 0.4.0 稳定后再切的类型墙收口）**、**§5（实施批次）**。
2. 动手修改前检查 `M:\Coding\research\deepseek-harness` 是否已有更新标签（如 `0.4.0-rc.x` 或 `0.4.0`），若距 `dsh-v0.4.0-alpha.1` 有新提交，先用 `git diff dsh-v0.4.0-alpha.1..HEAD` 补差。
3. 本方案引用代码位置一律用「文件 + 符号名」，不写行号。

---

## §1 审计范围与总体结论

以 `dsh-v0.3.0-rc.1..dsh-v0.4.0-alpha.1`（覆盖 `0.3.0-rc.2` / `rc.3` / `rc.4` / `rc.5` / `0.4.0-alpha.1` 五个版本跨度）源码差异为依据，核对结论如下：

- **总体可用性**：与 `0.3.0` 那轮工具/子代理大改不同，`0.4.0-alpha.1` 对 `dsh-ntr` 的**主干运行面完全兼容**——普通 NTR 对话、模型/mode 底座、审批与表单提问、`/acp` RPC、`/api/acp/stream` SSE、原生子代理（`acp` / `acp-local`）、Session 侧栏子智能体活动栏、顾问模式、归档释放与内置更新在 `0.4.0-alpha.1` 上均无需破坏性重写即可工作。
- **已确认零命中 / 无需改动的破坏性变更**：
  - **Cordis 4.2.2**：`ctx.on` / `ctx.once` 移除布尔第三参数（全仓无调用）；关联服务键名 `.` → `:`（`remote:*` / `connection:authentication` / `uiSession:*`，全仓仅使用属性访问，无带点服务键名）。
  - **Agent / AgentLoop**：`agentCarrier` 移除、`ctx.agents.register` 迁至 testkit、`AgentFactory.start` 统一、`agent/request-error` 改名为 `agent/request-finish`、`Agent.wake()` 新增（本仓无手写 `Agent` 实现类，测试全走 `dsh-agent-loop-testkit`）。
  - **Subagent**：`parentAgentOptionsForDelegation` 移除（未使用）；`settleRunResult`（`tests/impl/delegate-label.spec.ts`）保留且签名未变。
  - **Session / Persistence / Fork**：`session/page` 移除、`session.fork({ origin })` 移除、`SessionPersistence` 新增删除抽象成员、`ReadonlySessionData.fork` / `parentSource.continuation` 变更（本仓只读调用 `open`/`read`/`close` 且未继承 `SessionPersistence`；宿主 API 层尚未暴露会话删除事件）。
  - **Workspace v3**：`Workspace.path` / `Workspace.status()` 移除、`IWorkspaces` / `workspace/follow` 扩展、编辑工作区对话框替换重命名对话框（本仓不读写 `Workspace.path`、`workspace/follow` 或 `workspace.rename` 菜单项；`workspace` 存储域的 `archivedSessionIds` 仍在 `table === ''` 全局 state 上，`workspace/session-activity` 与 `workspace/session-stop` 契约不变）。仅核心接线零破坏；多目录附加根对 ACP `fs/*` 围栏的影响与可选适配见 §4。
  - **Session Environment（0.4.0 新增）**：`packages/session/session-environment` 的 `agent/pre-step` 仅刷新目录授权并透传 `next()`，不改 `decision.messages`，不触发 `acp-guard.mjs` 闸门。
  - **Tools / Jobs / Client Directories**：`@deepseek-ai/dsh-agent-tool-presentation` 移除、`JobRegistry.detach()`、`/client/directories` 移除（均未使用）。`workflow` 工具移除后，[src/bridge/delegate-force-mask.ts](../../src/bridge/delegate-force-mask.ts) · `DELEGATE_FORCE_DENY_CANDIDATES` 保留 `'workflow'` 在 `0.3.0+/0.4.0`（registry plane 允许未知名字）和 `0.2.2`（按交集过滤）上都安全，保留以继续兼容旧宿主。
  - **核心接线与 DOM 标记**：`webServer.register` exact SSE、`connection.register`、`hmr.reconcileProfile`、`pluginManager`、`plugin-manager/operation`、`clientModules.graph`、`contextMenus`（`session` target）、`sessionPanelActivities`、`dsh-mcp-manager` / `dsh-mcp-client` / `/server`、`dsh-session-store` · `appendPluginRecord`、全部客户端槽位、`data-conversation-scroll` / `data-conversation-content` / `data-conversation-session`、`data-turn-tail` / `data-actions-reveal` / `data-unavailable`、`dsh-client-ui-primitives` 导出及 `glow.ts` 均保持兼容。

---

## §2 前瞻期即可落地的运行时兼容改动（批次 A，不升类型墙）

这一组改动**不依赖升级 `package.json` 中的 `@deepseek-ai/*` 版本**，合并后即可同时覆盖 `0.2.2` / `0.3.0-rc.x` / `0.4.0-alpha.1`：

### 2.1 俄语 `message.branch` aria-label 双串共存（P1）

- **宿主变更**：`@deepseek-ai/dsh-client-ui-chat` 将俄语 `message.branch` 从 `'Перейти к новому разговору'` 改为 `'Ответвить в новый диалог'`（其余 7 种语言及 `@deepseek-ai/dsh-client-ui-message-feedback` 的 like / dislike / Active 文案未变）。
- **影响**：俄语界面在 `0.4.0` 宿主上会同时露出宿主原生分支按钮与 NTR 分支按钮，且 `tailReadyFor` 无法定位原生按钮的 `data-unavailable` 属性。
- **双代兼容方案**：**保留旧俄语串并追加新俄语串**（而非替换），两代宿主均命中：
  1. [src/client/branch-action.tsx](../../src/client/branch-action.tsx) · `HOST_BRANCH_LABELS`：追加 `'Ответвить в новый диалог'`，保留 `'Перейти к новому разговору'`（注释注明后者为 `0.3.0-rc.1~rc.x` 旧串、前者为 `0.4.0+` 新串）。
  2. [src/client/acp-style.ts](../../src/client/acp-style.ts) · `html[data-ntr-acp] [data-turn-tail] button[aria-label=...]` 规则块：同步追加 `button[aria-label="Ответвить в новый диалог"]:not([data-ntr-branch])`。
  3. 核查 [src/client/index.tsx](../../src/client/index.tsx) · `probeHostActionLabels` 与 [tests/branch-action.spec.tsx](../../tests/branch-action.spec.tsx)：确认测试没有硬断言 `HOST_BRANCH_LABELS.length === 8`，并补充新俄语串在 `data-unavailable` 联动与 CSS 规则覆盖上的断言。

### 2.2 `ActivityPill` 契约收敛（P2）

- **宿主变更**：`@deepseek-ai/dsh-client-ui-chat` 移除了 `ChatSnapshot.legacy` 与 `StatPillProps.useChat`（`ActivityPill` 只读 `useProjection('sessionStats')`、`usePerformanceUsage` 与 `t`）。
- **现状**：[src/client/activity-pill.tsx](../../src/client/activity-pill.tsx) · `ActivityPillOccupant` 从未读 `legacy`，仅把 `useChat` 透传给宿主组件，在 `0.4.0` 运行时已兼容。
- **双代兼容方案**：将 `ActivityPillHostProps.useChat` 改为可选（`useChat?: unknown`），并在透传给 `Host` 时按 `props.useChat === undefined ? {} : { useChat: props.useChat }` 条件携带，既避免向 `0.4.0` 宿主组件传入多余的 `useChat: undefined`，又完整保留 `0.3.0-rc.1` 等旧宿主所需的 `useChat` 透传；同步在 [tests/activity-pill.spec.tsx](../../tests/activity-pill.spec.tsx) 补充 `useChat` 缺席时不被透传 `useChat: undefined` 的单测。

### 2.3 `nativeVisible` 文案补充 `0.4.0` 辅助模型提示（P2）

- **宿主变更**：`0.4.0` 新增 `@deepseek-ai/dsh-auxiliary-model`，在「设置 → 模型」提供统一的辅助模型选择（会话标题、时间线报告、翻译、自动审查；默认 `automatic` 优先 `deepseek-account` / `deepseek-official` 的 `deepseek-flash`，均不可用时回落 `primary`）。
  - **会话标题行为变化**：`session-title` 默认绑定到 `auxiliary`——只要用户登录了 DeepSeek 账号或配置了 DeepSeek API Key，NTR 会话的首轮标题将直接由 DeepSeek Flash 生成，不再进入 [src/bridge/manager-prompt-helpers.ts](../../src/bridge/manager-prompt-helpers.ts) · `localPurposeChunks`（也不带 `[NTR]` 占位前缀）；仅在无可用 Flash 候选或用户显式将 `session-title` 设为 `primary` 时，才继续由 `localPurposeChunks` 返回占位标题。
  - **辅助模型误选拒绝**：开启 `nativeVisible` 的 ACP 模型会进入全局 `ctx.llm.listModels()`，从而出现在宿主的辅助模型下拉列表中。`auto-review`、`timeline-report` 与 `translation` 均携带 `purpose`，若用户手动选中某个 NTR 模型作为上述任务的辅助模型，调用会被 `localPurposeChunks` 的 `purpose` 闸门拒绝（`unsupported_purpose`）。
- **双代兼容方案**：在 [src/client/panel/model-catalog-block.tsx](../../src/client/panel/model-catalog-block.tsx) 的 `nativeVisible` 提示文案中精简补充一句（中英双语，注意遵守 [AGENTS.md](../../AGENTS.md) 约束 33 的设置页文案预算）：不要在宿主设置中将其选作翻译、时间线或自动审查等辅助模型（会被拒绝）。改动前保持 [tests/panel/editing.spec.ts](../../tests/panel/editing.spec.ts) 对 `/实验性兼容限制：仅提供基础对话与审批/` 的既有断言通过，并补充新提示词断言。

### 2.4 顺带修复 `readPluginReloadStatus` 的工作区服务名探测（既有隐性缺陷，双键兼容）

- **问题**：[src/reload-status.ts](../../src/reload-status.ts) · `readPluginReloadStatus` 使用 `host.get('workspace')` 读取工作区列表，而宿主 `@deepseek-ai/dsh-workspace` 实际注册的服务键名一直是 `workspaceRegistry`（`0.2.2` / `0.3.0` / `0.4.0` 皆同），导致生产环境中 `complete` 始终回落 `false`；同时 [tests/plugin-reload.spec.tsx](../../tests/plugin-reload.spec.tsx) 的主 `host()` 夹具也写成了 `workspace`，掩盖了该缺陷。
- **双代兼容方案**：先探测 `host.get('workspaceRegistry')`，仅当其具备 `typeof candidate.list === 'function'` 时采用，否则回落 `host.get('workspace')`（避免异常对象短路回落，同时兼容旧测试替身或自定义宿主）；在 [tests/plugin-reload.spec.tsx](../../tests/plugin-reload.spec.tsx) 将主 `host()` 夹具改为真实服务名 `workspaceRegistry`，并另补一条旧键 `workspace` 回落的兼容用例。

---

## §3 延后至 `0.4.0` 稳定/RC 阶段执行的类型墙与声明收口（批次 C）

以下两项涉及 `package.json` 的 `@deepseek-ai/*` devDependencies 锁定版本。前瞻阶段**保持 `0.3.0-rc.1` 类型墙不动**，原因与运行时安全性已逐项核实：

### 3.1 `SubagentCapabilities.outputSchema` 的双代运行时安全性

- **宿主变更**：`0.3.0-rc.4` / `0.4.0-alpha.1` 移除了 `SubagentCapabilities.outputSchema`、`SubagentStartRequest.outputSchema` 与 `SubagentResult.structured`。
- **源码实证（三代宿主均已核对）**：
  - `dsh-v0.2.2-rc.5`、`dsh-v0.3.0-rc.1`、`dsh-v0.4.0-alpha.1` 的 `SubagentRuntime.registerProvider` **均不校验 `provider.capabilities` 的键集合**，既不拒绝多余属性，也不在注册期检查 `outputSchema` 字段是否存在。
  - `dsh-v0.2.2-rc.5` 与 `dsh-v0.3.0-rc.1` 的 `SubagentRuntime.assertCapabilities` 判定逻辑为 `if (when && !provider.capabilities[cap]) throw ...`：
    - **现状（前瞻期，保留 `outputSchema: false`）**：`0.2.2` / `0.3.0-rc.1~rc.3` 读到 `false` 正常拒绝；`0.3.0-rc.4` / `0.4.0-alpha.1` 不再读该键，**运行时完全安全**；同时本仓在 `0.3.0-rc.1` 类型墙下 `tsc` 保持通过。
    - **未来（切 `0.4.0` 类型墙时，删除 `outputSchema: false`）**：`0.4.0` 匹配新类型；在旧宿主 `0.2.2` / `0.3.0-rc.1~rc.3` 上 `!undefined === true`，对 `outputSchema` 请求同样拒绝，**向后兼容不退化**。
- **切墙时改动清单**：
  - [src/bridge/acp-local-provider.ts](../../src/bridge/acp-local-provider.ts) · `AcpLocalSubagentProvider.capabilities` 移除 `outputSchema: false`
  - [src/bridge/delegate-provider.ts](../../src/bridge/delegate-provider.ts) · `AcpSubagentProvider.capabilities` 移除 `outputSchema: false`
  - [tests/bridge/continuable-harness.ts](../../tests/bridge/continuable-harness.ts) 移除 `outputSchema` 选项与透传
  - [tests/bridge/acp-local-provider.spec.ts](../../tests/bridge/acp-local-provider.spec.ts)、[tests/delegate-provider.spec.ts](../../tests/delegate-provider.spec.ts)、[tests/delegate-native.spec.ts](../../tests/delegate-native.spec.ts) 同步更新 capabilities 断言

### 3.2 `package.json` 类型墙升级与 peer 树复核

- 待宿主发布 `0.4.0-rc.x` 或 `0.4.0` 正式版（且 npm registry 完整同步 `dsh-agent-loop-testkit` 等测试包）后统一执行：
  - 将 [package.json](../../package.json) 的全部 `@deepseek-ai/dsh-*` devDep 精确升级到目标 `0.4.0` 版本，`@deepseek-ai/cordis` 升至 `4.2.2`（或同版正式号），`@deepseek-ai/cordis-plugin-*` 升至 `1.2.2`。
  - 在 `.npmrc` 维持 `legacy-peer-deps=true` 下，跑 `npm run verify` 核实测试服务图运行时直接 import 的新增依赖：对照 `0.4.0-alpha.1` 源码，`@deepseek-ai/dsh-session-persistence` 新增的 `@deepseek-ai/dsh-timeout` 位于 `peerDependencies`（`legacy-peer-deps=true` 下不会自动安装，**必须**显式补进 `devDependencies`）；`@deepseek-ai/dsh-agent-loop-testkit` 新增的 `dsh-session-data-persisted` / `dsh-tool-registry-native` / `dsh-tool-registry-ptc` 位于 `dependencies`（会自动安装，按需核对版本对齐即可）；`@deepseek-ai/dsh-subagent` 新增直接依赖 `zod@4.6.6`（使用 `.exactOptional()`），切墙时留意 lockfile 中的 `zod` 解析。
  - 同步更新 [AGENTS/host.md §5](../../AGENTS/host.md) 中的类型墙版本与 §5.1 / §5.2 植入点与症状表。

---

## §4 可选增强：多目录工作区（Workspace Environment v3）适配（批次 B）

- **宿主变更**：`0.4.0` 起工作区拥有一个多目录环境（主目录 + 多个附加目录），`@deepseek-ai/dsh-session-environment` 在 `agent/created`（日志已有 `environment/change` 时）与每轮 `agent/pre-step`（`step === 1`）从 `workspaceRegistry` 重列目录并通过 `ctx.sandboxPolicy.registerWritableRoot(session, dir)` 注入 `sandboxPolicy.resolve({ session }).additionalWritableRoots`（进行中的回合保持该轮开头的目录快照）。
- **插件现状**：
  - [src/index.ts](../../src/index.ts) · `wireWorkspace` 仅读取 `sandboxPolicy.resolve({ session }).workspaceRoot`（对应主目录）。
  - [src/bridge/agent-bridge-limits.ts](../../src/bridge/agent-bridge-limits.ts) · `guardBridgeFsPath` 仅允许 `def.allowedCwdRoots` 与 `session.cwd`，且 `handleBridgeFsRead` / `handleBridgeFsWrite` 与调用方 [src/bridge/bridge-session-ops.ts](../../src/bridge/bridge-session-ops.ts) · `buildAcpClient` / `AcpClientHost` 当前都未接入 `sessionWorkspace` 回调；ACP agent 通过 `fs/read_text_file` / `fs/write_text_file` 访问工作区附加目录会被 fs 围栏拒绝（agent 进程自研工具不走 ACP fs 回调则不受影响，但依赖 ACP fs 的 agent 会受阻）。
- **设计要点与安全边界**：
  - **数据流改造**：
    1. 扩展 `SessionWorkspaceResolver`（[src/bridge/types.ts](../../src/bridge/types.ts)）返回可选字段 `additionalRoots?: readonly string[]`（由 `wireWorkspace` 从 `sandboxPolicy.resolve({ session }).additionalWritableRoots` 读取）。
    2. 将 `AgentBridge` 已持有的 `sessionWorkspace` 回调经 [src/bridge/bridge-session-ops.ts](../../src/bridge/bridge-session-ops.ts) · `AcpClientHost` / `buildAcpClient` 传入 [src/bridge/agent-bridge-limits.ts](../../src/bridge/agent-bridge-limits.ts) · `handleBridgeFsRead` / `handleBridgeFsWrite` → `guardBridgeFsPath`，按 `session.dshSessionId` 动态查询附加根并去重并入允许根列表。
    3. 若同步放行 `acp_delegate` 显式传入附加目录作为 `cwd`，除 [src/bridge/delegate-provider.ts](../../src/bridge/delegate-provider.ts) · `delegateCwdFence` 外，还需扩展 [src/bridge/delegate-service.ts](../../src/bridge/delegate-service.ts) · `sessionWorkspaceOf` / `AcpDelegateHost`（当前只读 `exec.agent.session.header.cwd`），将调用方会话的 `additionalRoots` 一并透传进 `extraRoots`。
  - **关键风险与时序边界**：`sandboxPolicy.resolve({ session }).additionalWritableRoots` 合并了**部署级静态配置**与**会话级注册目录**（后者含 `session-environment` 注册的工作区附加目录）。若直接把 `additionalWritableRoots` 全部放进 `guardBridgeFsPath`：
    - 优点：结构最简、零宿主版本判断、与宿主 `sandboxPolicy` 边界完全对齐；用户在 `0.4.0` 编辑工作区增删文件夹后，**下一轮开始（`step === 1` 宿主刷新 `sandboxPolicy`）即自动生效，无需重启 agent**（进行中的当前回合按宿主语义保持开局快照）。
    - 需确认的取舍：部署级静态配置的 `additionalWritableRoots`（含旧宿主 `0.3.0`）也会同步对 ACP `fs/*` 回调生效——是否符合「NTR 会话的 fs 围栏跟随宿主 `sandboxPolicy` 的工作区写边界」这一设计预期？
  - 向后兼容：旧宿主若不返回 `additionalWritableRoots` 或为空数组，行为与现网完全一致；仅在非空绝对路径数组时去重追加到 `guardBridgeFsPath` 的允许根列表（并覆盖附加目录在运行期已失效/不存在时的容错单测）。

---

## §5 实施批次与验收标准

### 分批顺序

1. **批次 A（前瞻期立即可做，类型墙保持 `0.3.0-rc.1`）**：
   - 落地 §2.1（俄语 `message.branch` 双串共存）、§2.2（`ActivityPillHostProps.useChat?`）、§2.3（`nativeVisible` 辅助模型提示文案）、§2.4（`readPluginReloadStatus` 双键探测 `workspaceRegistry` / `workspace`）。
   - 补充/更新对应单测，跑 `npm run verify:fast` + 命中 spec，收尾跑 `npm run verify`。
2. **批次 B（按 §6 拍板结果决定是否纳入前瞻期）**：
   - 若拍板支持多目录工作区 fs 围栏扩展，落地 §4，并补 `guardBridgeFsPath` 动态读取附加目录与旧宿主缺席回落的单测。
3. **批次 C（待 DSH `0.4.0` RC / 正式版发布后）**：
   - 落地 §3.1（移除两处 provider 及测试中的 `outputSchema`）与 §3.2（`package.json` 类型墙升级 + peer 树复核 + [AGENTS/host.md](../../AGENTS/host.md) 同步）。

### 验收标准

- **静态与自动化回归**：
  - 批次 A 完成后：`npm run verify`（`check:size` + `tsc` + `tsdown` + 全量 `vitest run tests`）在 `0.3.0-rc.1` 类型墙下全绿。
  - 批次 C 完成后：`npm run verify` 在 `0.4.0` 类型墙下全绿。
- **双代宿主真机冒烟**（分别在旧版 `0.3.0-rc.x` 与新版 `0.4.0-alpha.1` / `0.4.0` 上按 [AGENTS/host.md §5 / §6](../../AGENTS/host.md) 隔离 `dsh web` 验证）：
  1. 切换语言至俄语，打开 NTR 对话完成一轮回复：宿主原生分支按钮被正确隐藏，仅保留 NTR 分支按钮，且非末尾轮次的禁用状态（`data-unavailable` 联动）正常。
  2. 打开 `0.4.0` 的「设置 → 模型 → 辅助模型」：分别验证默认 `automatic`（有 DeepSeek Flash 时由宿主直接生成标题）与回落 `primary`（无 Flash 或手动将「会话标题」设为 `primary` 时经 `localPurposeChunks` 生成 `[NTR]` 占位标题，且 `prepareCall` 不触发 `UNSUPPORTED_REASONING_EFFORT`）；开启 `nativeVisible` 时设置页提示文案清晰。
  3. 确认 NTR 对话下 composer `activity` pill、模型/mode 底座、权限卡、Session 侧栏 `ntr-acp-workers`、右键「释放 ACP 进程」与归档释放均正常。
  4. （若实施批次 B）在 `0.4.0` 中给工作区添加第二个文件夹，确认 ACP agent 的 `fs/read_text_file` 在附加目录中放行、目录外仍拒绝。

---

## §6 已拍板结论

1. **批次 A（§2.1–§2.4）**：**立即纳入并实施**（类型墙保持 `0.3.0-rc.1`，全部改动 100% 向后兼容 `0.2.2` / `0.3.0-rc.x`）。
2. **多目录工作区（批次 B，§4）**：**纳入本轮实施**，复用宿主 `sandboxPolicy.resolve({ session }).additionalWritableRoots`，主对话 `guardBridgeFsPath` 与 `acp_delegate` 委派 cwd 围栏两边同步放行。
3. **类型墙（批次 C，§3）**：**等 `0.4.0` RC 或正式版发布后再切**，当前分支保持 `0.3.0-rc.1` 类型墙，不锁 alpha 开发版。
