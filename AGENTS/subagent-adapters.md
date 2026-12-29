# 子代理适配：per-agent 事实源与共享接缝

**何时读**：给新 agent 接子代理事实源时；或要判断 per-agent 专属代码还能进哪些共享文件。
**状态**：N=4（CodeBuddy / agy / OpenCode / ACP v2）已触发抽取五动词接口（`src/bridge/subagent-adapter.ts` · `SubagentFactAdapter`），5 处接缝已按表收敛。

## 1. 四种事实源，一份面板契约

面板契约共享：`SubagentRecord` 六态（`childId = acp:<toolCallId>`）、catalog external 行、明细条目、`agents.json` 的 `subagents` 键。事实源按 agent 分：

- **CodeBuddy**：wire `_meta`（`codebuddy.ai/toolName` / `isBackground` / `parentToolCallId`）驱动识别 / hold / 收口——**回合耦合**（约束 23 的 dispatches / ambient 家族：`turn-stream.ts` 的门面 + `background-hold.ts` / `ambient-wait.ts` 的状态机）。
- **agy**：wire 无任何生命周期帧（1.5.5 的创建结果帧甚至不带 content），私有 brain transcript 是事实源——**纯观察**（detached，永不 hold 回合）。`conversationId` 由父 transcript 的 GENERIC 创建步恢复（`parseAgyCreation`，时间窗认领：以创建步的 `Completed At` 对照 dispatch `startedAt`，缺失或不可读时才回落 `created_at`——`created_at` / `Created At` 是 agy 开始建子会话的时刻，串行批量可早十余秒）；完成认 `sender=<childId>` 报告，失败认 `sender=system` 的 `encountered an error` 报告（`agySystemFailureText`）→ `failed` + 一条 error notice；late-output watch 无答案时把失败投递成对话 wake（`deliverLateFailure`，不挂回声守卫）。同一 child 被 agy 原生 `send_message` 再唤醒时（只认该调用的 `tool_call` 开场帧；rawInput `Message` + `Recipient` = `childConversationId`，`agySendMessageRecipient`），`AgySubagentTracker` 把已终态的行清 `terminal` / `endedAt` / `error` 回 `running` 并记 `reactivatedAt`（`SubagentRecord` 同字段：客户端 `isSubagentDowngrade` 只认更新的 `reactivatedAt` 才放行回退；counts 继续累加）；每行有界的 `reactivationCallIds`（随记录落盘；重建时回填 Set）+ `knownToolCalls` 挡住重放。内存里没有该行时（宿主重启 / 行被淘汰）用 `recordForChild` 从持久记录经 `agyDispatchFromRecord` 重建。新 watch 对该行 `baseline()` 子 tail，并用 `reportFloorStepIndex` 忽略父 transcript 里上一次的完成报告；`agyReportTimestampMs` 早于 `reactivatedAt`（1s 整秒容差）的迟到旧报告也不收口。下一次新报告 / DONE 兜底才再次收口；`send_message` 不是新派发，不新建行。
- **OpenCode**：wire 的 `subagent` 工具在启动子会话后立即返回 `"working in the background (sessionID: ses_...)"` 并随后在流里带出 `ses_<id>:<callId>` 工具帧；父回合完成后子代理仍可在后台跑，真实生命周期与步骤存储在本地只读 SQLite 库 `~/.local/share/opencode/opencode.db`（`session_v2` / `session_message` / `session_part`）——**纯观察**（detached，永不 hold 回合）。同步 `task` 工具无 `ses_` 时直接按 wire `completed`/`failed` 收口；后台 `subagent` 缺 `sessionID` 时由 `OpenCodeSubagentPollService` 按 `parent_id` + 时间窗从 `session_v2` 认领。
- **ACP v2 / qoder-agent-acp**（`qoder-acp` / `qoder-cn-acp` 预置）：原生子代理走标准 ACP v2 协议——父会话收到 `subagent_update`（子会话 id / title / state）与 `session_message`（委派与镜像回复），子会话的 `session/update` 以独立 `sessionId` 到达。ACP v2 facade（`src/bridge/acp-v2-client.ts`）把父会话控制帧交给事实接缝，把子会话的 `agent_message_chunk` / `agent_thought_chunk` / `tool_call` / `tool_call_update` 按 `dsh-ntr/parentToolCallId` + `dsh-ntr/childSessionId` 标记投影进父会话 transcript（主聊天 `isChildSessionUpdate` 排除、NTR 视图可读、子代理明细直接复用 transcript 读取）；`src/bridge/acp-v2-subagents.ts` 的适配器据这些事件维护 `SubagentRecord`（`childId = acp:<launch toolCallId>`；不写 `childConversationId`，否则会被浏览器当成 agy 步骤流），并在子会话已流式输出的文本不以镜像回复结尾时，把 root 的回复镜像 `session_message` 投影成一条带同 marker 的 `agent_message_chunk` 明细帧（中间进度文本不抑制最终回复）。后台子代理的 launch 完成 ack（`status: 'completed'` 且无 content）不立即收口，等子会话自己的 `state_update` / `subagent_update` 终态；**纯观察**，不 hold 回合，但非终态 dispatch 仍经 `activeWork` 参与空闲释放计数。

两者与观测家族不对称：统一接口**不得**把 CodeBuddy 的回合语义拖进观察型适配器。行为契约见 [protocol.md §6.3 / §6.4](./protocol.md)、落盘见 [state.md §1](./state.md)、明细 UI 见 [ui.md §4.3](./ui.md)。

**边界：`acp_delegate` 与 `dsh-acp-subagents` 不属本家族**。宿主工具 / MCP 委派走原生子代理链：provider 只由**宿主能力**决定——`continuableAvailable`（`sessionPersistence` + `sessionQuery` 在场）为真时走 `acp-local` local child，为假才回落 `acp` external leaf；`continuable` 参数与 `defaultContinuable` 设置均已退役，调用方无法切换形态（[architecture.md §5](./architecture.md)）（`src/bridge/acp-local-provider.ts` / `subagent-route-binder.ts` / `delegate-policy.ts` / `acp-child-lifecycle.ts` / `agent-message-forward.ts` / `acp-child-watchdog.ts`，[architecture.md §5](./architecture.md)）。两者都不写 `subagents/record`、不进下方接缝表；local 的目录/Team/结算归宿主，NTR 只写 conversation binding、会话级 policy、prompt 预算与运行期 child 验证视图（workspace/admission/audit），不建第二 catalog。其中「该会话是委派子会话」这一位会随 chat 记录落盘成 `chatSessions.delegatedChild`（冷恢复要按它选进程目录；目录不另存，`cwd` 即是），其余仍只在运行期。原生子代理在混用会话中由 `OwnSubagentCatalog` 与 `external` 行同屏展示，但仍走宿主 `openChild` / `openChildAside` / `useSessionStatus`。

## 2. 现行纪律（保持）

- **专属逻辑进专属模块**：`agy-subagents.ts` · `AgySubagentTracker` / `createAgySubagentAdapter`、`agy-subagent-poll.ts` · `AgySubagentPollService`、`agy-subagent-detail.ts` · `readAgyChildDetail`、`subagent-detail-agy.tsx` · `AgyStepStream`、`agy-transcript.ts`；`opencode-subagents.ts` · `OpenCodeSubagentTracker` / `createOpenCodeSubagentAdapter`、`opencode-subagent-poll.ts` · `OpenCodeSubagentPollService`、`opencode-db.ts` · `readOpenCodeChildDetail` / `readOpenCodeChildSnapshot`、`subagent-detail-opencode.tsx` · `OpenCodeStepStream`；`acp-v2-subagents.ts` · `createAcpV2SubagentAdapter`（v2 子代理记录；明细复用父 transcript，无单独 detail 适配器）。
- **闭包 / deps 注入组合**：适配器模块绝不反向 import manager；共享代码只经 `SubagentAdapterContext` / `SubagentFactAdapter` 到达适配器。
- **三层门**：`SubagentService.trackFactDispatch` 按 `adapter.matchesAgent(def)` 路由帧；`LiveSession.subagentFacts` 与 `LiveSession.stopFactPolls` 按 `adapter.id` 键控懒创建；浏览器明细门禁认 `SubagentDetailEntry.source` 与 `SubagentDetailResult.refreshable`。CodeBuddy 路径在 `codebuddyMetaOf` 为 undefined 时逐字不变。

## 3. 已收敛接缝（五动词落地）

| # | 共享文件 · 符号 | 收敛后形状 |
|---|---|---|
| 1 | `live-session.ts` · `LiveSession.subagentFacts` / `stopFactPolls` | 单一 `Map<adapterId, Map<toolCallId, BackgroundDispatch>>` 与 `Map<adapterId, () => void>` |
| 2 | `turn-facts.ts` · `hasPendingBackgroundWork` / `clearAmbientState` | 遍历 `session.subagentFacts?.values()`（复用 `dispatchWithinWindows`）与 `session.stopFactPolls` |
| 3 | `subagent-service.ts` · `registerAdapter` / `trackFactDispatch` / `subagentsDetail` / `terminalizeSessionDispatches` / `disarmFactPolls` | 统一遍历 `SubagentFactAdapter[]`（`recognize` / `observe` / `detail` / `terminalize` / `prune` / `disarm`）；`SubagentService` 构造器注册 agy + opencode + ACP v2 |
| 4 | `shape.ts` · `subagentDispatchLabel` / `clipSubagentLabel` | 各适配器通过 `label` 动词自持识别与命名；`shape.ts` 仅留 CodeBuddy 路径与共用截断工具 |
| 5 | 浏览器：`protocol-subagent.ts` · `SubagentDetailResult.refreshable`、`store/subagent-detail.ts` · `loadSubagentDetail`、`subagent-detail.tsx` · `SubagentDetailDialog` | 通用 `refreshable`（+ `source` / `childConversationId`）控制重拉；步骤视图按 `source` 分流（`AgyStepStream` / `OpenCodeStepStream`） |

记录往返接缝（`dispatch-shape.ts` · `dispatchRecord`、`src/subagent-records.ts` · `normalizeSubagentRecord`）携带可选字段 `childConversationId`（agy 与 OpenCode 共用）：新字段必须可选、不搞迁移（约束 28）。拆除终态走共享的 `terminalizeSessionDispatches` + `terminalizeFactDispatches`，新适配器必须被它覆盖——绝不永久 running。

## 4. 抽取结果（五动词接口）

`src/bridge/subagent-adapter.ts` · `SubagentFactAdapter` 收敛为五个动词：`label`（身份）、`recognize`（wire→记录）、`observe`（生命周期→状态 / 活动 / 后台轮询）、`activeWork`（空闲释放贡献）、`detail`（按需读），外加共享 `terminalize` / `prune` / `disarm` 清理接缝。

- **OpenCode 父会话后段输出、后台 shell 与子会话隔离**：① `parseOpenCodeShellId` 把后台 `bash`/`shell` 返回的 `sh_...` 记入 `LiveSession.backgroundShells` 钉住空闲释放，直到 `opencode.db` 合成消息或 `clearAmbientState` 清除；② `src/impl/content.ts` · `isChildSessionUpdate` 统一识别 `_meta["opencode/child-session"]` 与 `<ses_...>:` 前缀帧（以及 CodeBuddy `parentToolCallId`），由主对话流、`LiveToolCallIndex` 及通用空闲 collect 共同排除，避免子代理内部调用混入主气泡/卡片；③ `OpenCodeLateOutputService`（`src/bridge/opencode-late-output.ts`）通过 `readOpenCodeParentBaseline` / `readOpenCodeParentUpdates` 只读跟踪父会话后续唤醒，逐轮即时投递并保持 armed、`echoGuard: false`、`time_busy > time_idle` 时由 `LiveSession.backgroundBusyAt` 保活；DB 缺失时 `SubagentHost.isExternalLateOutputWatching` 放行，回落 `SubagentService.trackGenericIdleUpdate` 通用空闲 wire 兜底。
- **ACP v2 子代理投影与镜像回复**：子会话的 `agent_message_chunk` / `agent_thought_chunk` / `tool_call` / `tool_call_update` 在 facade 里打上 `dsh-ntr/parentToolCallId`（launch toolCallId）与 `dsh-ntr/childSessionId` 后并入父会话 transcript；`isChildSessionUpdate` 同识别这把 neutral key，主聊天 / live 工具卡与 CodeBuddy 判定不受影响。`subagentsDetail` 默认路径按父 marker 匹配，明细即父 transcript 中该 launch 的投影帧；facade 只在 child 已流式文本不以 reply 镜像结尾时，把 root 的 reply 镜像 `session_message` 合成一条带同 marker 的 `agent_message_chunk`（child 中间进度文本不会抑制最终回复；若 row 已因 child idle 收口，晚到的文本只累加 counts / 落盘，不重开记录）。后台 launch ack（`completed` 且无 content）只把 dispatch 标成 `detached` 并保持运行，等 child 自己的终态；`openWorkerToolCalls` 只认 `pending` / `in_progress` 或开场 `tool_call`，无状态的 `tool_call_update`（terminal 快照、content chunk 等）不会把已完成工具重新挂起。投影帧不写父 `activeToolCalls`（`AgentBridge.handleSessionUpdate` 跳过），也不进浏览器 `planOfBatch` / `LiveToolCallIndex`（共用 `isChildSessionUpdate`）；`parentToolCallIdOf` 同时识别 `codebuddy.ai/…` 与 `dsh-ntr/…`。

相关：[docs/plan/implicit-state-machines.md](../docs/plan/implicit-state-machines.md) 系统治理隐式状态积累；[docs/plan/archive/antigravity-subagent-panel.md](../docs/plan/archive/antigravity-subagent-panel.md) 是 agy 事实源的设计与证据；[docs/plan/backlog/acp-subagent-native-visibility.md](../docs/plan/backlog/acp-subagent-native-visibility.md) 记录 OpenCode 适配与混合目录同屏。
