# ACP 主会话委派 ACP 子智能体设计方案

- 状态：**已落地并真机验收通过**（阶段 1–4 代码、测试与文档完成；`opencode` / `agy` 真机覆盖 `wait`、异步返回与续接，`codebuddy` 经用户确认免检）
- 适用范围：打通 **ACP 主会话（根 NTR 聊天会话）→ 内置窄域 MCP → DSH `SubagentRuntime` (`acp-local`) → ACP 子智能体（worker）** 的异步可续聊与短等待协同链路。
- 关联文档：[AGENTS.md](../../AGENTS.md)、[AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/protocol.md](../../AGENTS/protocol.md)、[AGENTS/state.md](../../AGENTS/state.md)、[docs/plan/acp-delegate-native-subagent.md](./acp-delegate-native-subagent.md)、[docs/plan/dsh-skills-mcp.md](./dsh-skills-mcp.md)。

---

## §0 新会话接手协议（压缩后 / 冷启动必读）

> 本文件是唯一执行依据。新会话或上下文压缩后的会话无需依赖任何历史对话，按以下步骤即可接手实施：

1. **读完本文件全文**（不要只读单个阶段），并依次核对 [AGENTS.md](../../AGENTS.md)、[AGENTS/architecture.md](../../AGENTS/architecture.md) §5、[AGENTS/protocol.md](../../AGENTS/protocol.md) §1–§2 与 [scripts/file-size-baseline.json](../../scripts/file-size-baseline.json)。
2. **确认当前仓库与阶段进度**：
   - 运行 `git status --short` 保留他人未提交工作（`docs/research/` 被 `.gitignore` 排除属于预期）；
   - 运行 `git log --oneline -20` 并对照文末 **§10.3 阶段进度检查表**，从第一个 `[ ]` 未完成阶段继续，不要跳阶段。
3. **开工红线**：
   - 先核实待改动文件的当前行数与基线余量，超限文件先提炼后接线（净增 ≤ 0）；
   - 对外可见的代码、注释与文档中**严禁**出现未批准外部项目内部代号；
   - 不手改或提交 `lib/`，不改写 `CHANGELOG.md`（约束 35）。
4. **每阶段收尾门禁**：
   - 阶段结束运行 `npm run verify`（行数门禁 + typecheck + vitest + build）；
   - 派独立上下文审查子代理核查当前阶段 `git diff` 并清零必修项；
   - 勾选 §10.3 对应阶段并填写 commit hash，按英文 Conventional Commits（不带 AI 工具署名）仅暂存本阶段相关文件提交。

---

## 0.1 硬约束与基线纪律

实施者开始编码前必须确认以下约束：

1. **行数棘轮门禁**：`scripts/file-size-baseline.json` 已锁定 `src/bridge/agent-bridge.ts`（2209，余 5 行）、`src/bridge/manager.ts`（1903，余 1 行）、`src/bridge/turn-stream.ts`（2541，余 1 行）、`src/client/store.ts`（1597，余 0 行）、`tests/mock-agent.mjs`（1759，余 5 行）等存量超限文件。**上述文件绝不允许净增行数**，新功能主体必须拆入独立新模块（单文件 ≤ 1000 行）；改动 `store.ts` / `manager.ts` / `agent-bridge.ts` 前必须先把等量或更多存量逻辑提炼到 `src/client/store/` 或新模块中，测试也应拆入独立 `tests/bridge/interop-*.spec.ts` 而非扩写 `tests/mock-agent.mjs`。
2. **宿主接入原则**：继续使用 `0.2.2-rc.5` 宿主类型包做 `type-only` import，运行时服务一律经 `ctx.get(...)` / `ctx.on(...)` 探针取得，不破坏无可选服务的老宿主兼容。
3. **不变的架构红线**：
   - DSH `SessionStore` / `subagentCatalog` / `TeamService` 仍是唯一持久目录事实源，插件严禁自建平行任务板或 `subagents/record`（约束 40）。
   - 权限单一管线归插件 `PermissionLedger`（约束 13），严禁走 `ctx.approval`。
   - 四个建会话点（`createSession` / `probeConfigOptions` / `doResumeSession` / `forkSession`）必须经同一入口 `AgentBridge.mcpServersForSession` → `resolveSessionMcp`（约束 32）。
   - 不得转发通用宿主工具箱 `ctx.tools`，也不得新增第三种按空闲计时的强制定稿路径（约束 23、32）。

---

## 1. 目标与核心产品裁决

### 1.1 目标

1. **让配置启用了互调能力的 ACP 主会话（根 NTR 聊天会话）能像原生 DSH 主会话一样，把子任务委派给其他在 NTR 中配置好的 ACP 智能体作为 worker。**
2. **被调起的 ACP 子智能体是一等 `acp-local` 成员**：进入宿主 `list_agents` 与侧栏、支持主会话后续 `send_message`（含空闲冷恢复与可替换忙碌取消重开）和 `interrupt_agent`，也允许人在浏览器里随时点开追问与审批。
3. **默认省内存**：平时普通 NTR 对话维持现行共享进程行为，**仅在必要位置按需隔离进程**。
4. **不打断主会话当前推理流**：提供「短等待模式（`wait`）」在 MCP 工具调用内直接等回结果；超时或异步派发时，若主会话仍在运行，把完成通知延后到主会话本轮自然结束后自动唤醒，**不在工具卡片切换间隙中途 `session/cancel` 打断主会话**。

### 1.2 已拍板的产品决策

| 决策项 | 裁决结果 | 说明 |
|---|---|---|
| 调用方向与深度 | **仅根 NTR 主会话 → ACP 子代理（深度 = 1）** | 被委派出来的 `acp-local` 子代理**不注入**互调 MCP 工具，禁止 `B -> C` 嵌套委派与自递归。 |
| 开启方式 | **per-agent 开关（默认关闭）** | 设置页字段名 `allowChatDelegate?: boolean`，文案：**「允许在对话中委派 ACP 子智能体」**，说明：**「允许该智能体调用其他在 NTR 中配置好的智能体作为 worker」**。 |
| 进程隔离边界 | **调用方开关隔离 + 被调用子代理强制隔离** | ① 开启 `allowChatDelegate` 的智能体的聊天与探测会话使用每会话独立进程；② **所有**作为 `acp-local` 子代理被调起的会话强制使用每会话独立进程；③ 其余普通对话维持默认（除 `codebuddy` 外继续共享单进程）。 |
| 结果回流语义 | **`wait` 短等优先，异步完成转 `next-turn`** | `delegate_task` 支持 `wait` 参数（默认 `false`）及独立 `wait_task` 工具；同步等待有短超时（默认 45s、上限 120s），超时不取消子代理而是转异步。异步结算到达正在运行的 NTR 根会话时，从 `next-step` 转入 `next-turn`，等主会话当前整轮跑完后再自动喂入。 |

---

## 2. 非目标

本期明确不做以下事项：

- **不做子代理再调用子代理（`B -> C`）**：规避中间父提前 `finishDisposal` 丢失孙代结算、嵌套 `workspaceOverride` 错位以及多级深度失控问题。
- **不做子代理主动向根 NTR 主会话发起 `send_message`**：本期通信形态为「主会话派发/追问/等待/打断子代理 + 子代理结算自动回流主会话」，保持 `interopMessageAllowed` 对 `agent-message` 仅认 `localChildren` 的现有安全边界。
- **不做 `session_read` 读取宿主任意会话历史或跨会话 `context-handoff`**：主会话通过委派参数 `task` 显式交代背景。
- **不做 `/acp` RPC 匿名/无 DSH 会话身份路径的互调**：`SubagentRuntime.startActivation` 强依赖活 DSH `Agent` 树根；没有 `dshSessionId` 的 `/acp` 会话不注入互调 MCP。
- **不做持久化排队队列（Durable Busy Queue）**：继续沿用 Phase 1 的 `send_message` 忙碌取消重开，但在 MCP 入口补齐忙碌前置准入检查。

---

## 3. 进程隔离解耦：从单维 `isPerSessionAgent` 拆出正交边界

### 3.1 为什么要拆

当前 `src/bridge/identity.ts` 把「进程隔离」与「CodeBuddy 专属行为」绑在同一个 `isPerSessionAgent(agentId)`（`PER_SESSION_AGENT_IDS = new Set(['codebuddy'])`）上：

- `perSessionLaunchArgs` / `perSessionLaunchEnv` 会剥离 `--port` 与 `SERVER__PORT` / `SERVER__HOST`；
- `AgentBridge.forkSession`、`ModelCatalogService.noteForkCapability` / `canForkNow`、`SessionRegistryService.adoptForkedSession` 会对所有 `isPerSessionAgent` 一刀切返回 `fork_unsupported`；
- `AcpDelegateService.autoPolicyFor` 对非 A1 强制 `preferOnce: true`；
- `AcpDelegateService.begin` 对非 A1 走每 agent 串行 `queues`；
- `BridgeRegistryService.pruneBridge` 对 `!isPerSessionAgent` 直接跳过回收。

如果不拆开，给 `opencode` / `agy` 或被委派子代理开启独立进程时，就会误伤环境变量、误关 `session/fork` 或导致独立进程永远无法 `pruneBridge`。

### 3.2 拆分设计

在 `src/bridge/identity.ts` 将概念明确拆为两层：

1. **固有单会话协议限制（保留 CodeBuddy 专属）**：
   - `isSingleSessionProtocolAgent(agentId)`（即现 `PER_SESSION_AGENT_IDS`）：仅用于 `perSessionLaunchArgs`、`perSessionLaunchEnv`、`autoPolicyFor`（`preferOnce`），以及 `AcpDelegateService.begin` 的串行队列开关；
   - **关于 `session/fork` 与独立进程的边界**：`AgentBridge.forkSession` 是在父 `AgentBridge` 上直接调用 `session/fork` 并把子会话塞回同一个 bridge。对开启了 `allowChatDelegate` 的隔离 `chat` 进程而言，如果允许同进程分叉，会导致分叉后的两个对话共享同一子进程与同一份 `caller-token`（既破坏进程隔离又引发权限串台）。因此本期将 `canForkNow` / `adoptForkedSession` 的禁用条件设为「`isSingleSessionProtocolAgent(agentId) || def.allowChatDelegate === true`」（未开启开关的代理分叉能力完全不受影响；后续若需支持，可再通过 `session/load` 跨进程迁移接手）。
2. **动态作用域隔离判定（决定是否分进程）**：
   - `BridgeScope` 扩展为：
     - `{ kind: 'agent' }`（共享默认槽）
     - `{ kind: 'chat'; dshSessionId: string }`
     - `{ kind: 'child'; dshSessionId: string }`（`acp-local` 委派子会话专用，永远隔离）
     - `{ kind: 'ephemeral'; token: string }`
     - `{ kind: 'probe' }`
   - 隔离判定纯函数 `shouldIsolateScope(def, scope)`：
     - 若 `isSingleSessionProtocolAgent(def.id)` 为真 → 全部隔离（`agent` / `chat` / `child` / `ephemeral` / `probe` 保持现有键值语义）；
     - 若 `scope.kind === 'child'` → **永远隔离**（键值 `${agentId}\u0000child:${dshSessionId}`）；
     - 若 `def.allowChatDelegate === true` 且 `scope.kind === 'chat' | 'probe'` → **隔离**（键值分别为 `${agentId}\u0000chat:${dshSessionId}`、`${agentId}\u0000probe`）；
     - 其余情况 → 折叠回共享键 `agentId`。
   - **让 `AgentBridge` 自身持有 `scope`**：`BridgeRegistryService.bridgeFor` 通过 `makeBridge` 把当前解析出的 `BridgeScope` 传入 `AgentBridge` 实例，使 `openSession` / `probeConfigOptions` / `doResumeSession` / `forkSession` 都能直接校验自己所在进程的作用域，而无需猜测或只看 `def`。

### 3.3 配套接线调整

1. **`BridgeRegistryService.pruneBridge`（`src/bridge/bridge-registry-service.ts`）**：
   - 判定改为：只保留共享槽 `key === agentId && !isSingleSessionProtocolAgent(bridge.def.id)` 不回收；所有带独立作用域的 bridge（`child` / `chat` / `probe` / `ephemeral`）只要 `bridge.isDiscardable()` 就允许回收并 `stop`。
2. **fork 查表耦合修复（`src/bridge/manager.ts` · `BridgeManager` 构造器）**：
   - `liveForkCapability` 不能只查 `this.bridges.get(agentId)`，应扫描 `bridgesOf(agentId)`（取活 bridge 的 `initResult` 能力位），`forkSession` 回调通过 `bridgeRegistry.bridgeForSession(parent)` 查找父进程，避免底层出现隔离进程后查不到既有桥接。
3. **`AcpDelegateService` 与 `autoPolicyFor`（`src/bridge/delegate-service.ts`）**：
   - `acp_delegate` external one-shot 的每 agent 串行队列继续沿用 `isSingleSessionProtocolAgent`；`autoPolicyFor` 的 `preferOnce` 同样保持 `!isSingleSessionProtocolAgent(agentId)`（external 仍跑在共享槽，保守不保留 `allow_always`），external 行为保持完全不变。
4. **`allowChatDelegate` 热切换的在途会话过渡（防跨会话 token 泄漏）**：
   - 与 `dsh-skills` 同语义：开启或关闭 `allowChatDelegate` 不杀既有进程、不中断在跑回合。
   - 既有已在共享 `{ kind: 'agent' }` 进程上建立或 parked 的聊天记录，仍由 `BridgeRegistryService.bridgeForSession` 通过 `bridgeOwning` 优先路由回原共享进程，直到进程重启或重建会话。
   - **严禁向共享进程泄漏 token**：`doResumeSession` / `openSession` 仅当当前 `AgentBridge` 自身作用域为 `scope.kind === 'chat'` 时才签发并注入 `dsh-acp-subagents`；若会话被路由回 `{ kind: 'agent' }` 共享进程（热开启前遗留的旧会话），**绝不**注入专属 token，以免污染同进程的其他会话。
5. **跨重启与挂起态的 `child` 作用域完整恢复（三处同步）**：
   - `BridgeManager.applyPersistedChatSessions`（重启后把持久化 `chatSessions` 放回 `released` 时）、`BridgeRegistryService.bridgeForSession`（未命中 `bridgeOwning` 时的回落定位）以及 `SessionBootService.getOrCreateDshSession` / `resumeChatSession` 这三处**必须一致**：只要 `session.delegatedChild === true`（或 `localChildRegistry().get(dshSessionId)` 存在），就使用 `{ kind: 'child', dshSessionId }`，否则使用 `{ kind: 'chat', dshSessionId }`。确保 `acp-local` 子代理在重启、空闲释放与看门狗善后恢复后始终落入独立 `child` 进程。

---

## 4. MCP 传输与内置服务架构

### 4.1 为什么采用「进程内回环 HTTP + 零依赖 stdio 桥接兜底」

对照宿主组件边界：

- `ctx.connection.fetch.register`（`dsh-client-connection`）强制 `BrowserAuth` cookie / 启动 token 鉴权且仅支持 `GET | HEAD | POST`，不支持 Streamable HTTP MCP 所需的 `DELETE` 与第三方子进程直连。
- `ctx.webServer.register`（`dsh-host-webserver`）在 Electron 桌面端不存在真实 HTTP 监听端口。

因此采用最稳妥的双层传输结构：

1. **NTR 宿主侧回环 HTTP MCP 端点（新增模块 `src/bridge/interop-mcp-http.ts`）**：
   - 在 `src/index.ts` 的 `ctx.effect` 生命周期内按需懒启动（或随插件启动）一个仅监听 `127.0.0.1:0`（ephemeral 端口）的 `node:http` Server，插件卸载时随 `shutdownAll` 一并 `close()`。
   - 完整实现无状态 Streamable HTTP JSON-RPC 端点（路径 `/mcp`，鉴权读取 `Authorization: Bearer <token>`，非回环或缺失/无效 token 返回 `401`）：
     - `POST /mcp`：处理 JSON-RPC 请求并返回 `200 application/json`；对于 JSON-RPC notification（如 `notifications/initialized`，无 `id`），返回 **`202 Accepted` 与空响应体**；
     - `GET /mcp` / `DELETE /mcp`：无状态服务端明确返回 **`405 Method Not Allowed`（带 `Allow: POST`）**，避免标准 SDK 客户端探测 SSE/清理会话时收到 `404` 报错；
     - 协议版本协商与 `mcp/skills-server.mjs` 对齐 `SUPPORTED_PROTOCOL_VERSIONS`（`2025-06-18` / `2025-03-26` / `2024-11-05`）。
2. **传输自动协商（由 `AgentBridge` 的 `initResult` 能力位决定）**：
   - **优先原生 HTTP**：当 `initResult.agentCapabilities?.mcpCapabilities?.http === true` 时，直接下发：
     ```ts
     {
       name: 'dsh-acp-subagents',
       transport: 'http',
       url: `http://127.0.0.1:${port}/mcp`,
       headers: { Authorization: `Bearer ${token}` },
     }
     ```
   - **兜底 stdio 桥接脚本（新增 `mcp/interop-bridge.mjs`）**：当 agent 未声明 `mcpCapabilities.http === true` 时，仿照 `mcp/skills-server.mjs` 编写零第三方依赖的 stdio-to-HTTP 转发脚本，通过 `process.execPath` 启动（无 `type` 字段，符合约束 32），经 `env` 传入：
     - `DSH_NTR_INTEROP_URL`: `http://127.0.0.1:${port}/mcp`
     - `DSH_NTR_INTEROP_TOKEN`: `<token>`
     - `ELECTRON_RUN_AS_NODE`: `'1'`（兼容 Electron 宿主中 `process.execPath` 指向 Electron 二进制的情况）
     该脚本仅负责把 stdin 的换行分隔 JSON-RPC 2.0 帧转发给本地 HTTP 端点并将响应写回 stdout（**收到 `202 Accepted` 空响应体时不向 stdout 写内容、不尝试 `JSON.parse`**），所有诊断信息写 stderr。

### 4.2 与约束 32 的对齐及 `session/new` 时序修复

四个建会话点（`openSession`、`probeConfigOptions`、`doResumeSession`、`forkSession`）继续全部通过 `AgentBridge.mcpServersForSession` → `resolveSessionMcp` 组装 MCP 列表，并严格遵守注入边界：

| 作用域 | 是否注入 `dsh-acp-subagents` | 理由 |
|---|---|---|
| `{ kind: 'probe' }` | **绝不注入** | 模型探测不能获得委派能力；由于开启 `allowChatDelegate` 的 agent 探测独占 `probe` 进程，也不会顶掉聊天会话的 MCP。 |
| `{ kind: 'child', dshSessionId }` | **绝不注入** | 强制保证深度 = 1，子代理无法再次委派或调用父树控制面。 |
| `{ kind: 'ephemeral' }` / `{ kind: 'agent' }` | **绝不注入** | 无 DSH 会话身份或共享进程，禁止透传 token。 |
| `{ kind: 'chat', dshSessionId }` 且 `def.allowChatDelegate === true` 且非 `delegatedChild` | **注入专属 `token`** | 独占独立 `chat` 进程，四个建会话点均能拿到与该 `dshSessionId` + `bridge` 世代绑定的同一份配置。 |

**关键时序修复（`createSession` 阶段拿到 `dshSessionId` 与 `scope`）**：
现状中 `SessionBootService.getOrCreateDshSession` 是在 `await bridge.createSession(...)` **返回后**才赋值 `session.dshSessionId = dshSessionId`。若不调整，`openSession` 发 `session/new` 时还不知道 `dshSessionId`，也就无法签发绑定 `callerDshSessionId` 的 token。
因此需为 `createSession` 补充可选 `dshSessionId`（与 `delegatedChild` 标记），在 `getOrCreateDshSession` 的 create 路径**发 `session/new` 之前**即已知 `dshSessionId`；同时由 `AgentBridge` 自身持有的 `scope`（必须严格等于 `kind === 'chat'` 且 `!delegatedChild` 且 `def.allowChatDelegate === true`）决定是否签发 `caller-token` 并写入 `mcpServers`。注意：`AGENTS.md` 约束 32 需在实施时同步修订，为独立进程作用域下的 `dsh-acp-subagents` 列出明确豁免，同时严格保证共享 `{ kind: 'agent' }` 进程四个建会话点列表完全不变。

---

## 5. Caller Token 生命周期与访问控制

新增模块：`src/bridge/interop-mcp-tokens.ts` 与 `src/bridge/interop-mcp-access.ts`。

### 5.1 Token 数据模型与威胁边界

每条有效凭证记录于内存 `Map<string, InteropCallerBinding>`（key 为 `sha256(rawToken)`，**原始 token 永不落盘、永不写入日志、永不回显到错误信息或工具返回中**）：

```ts
export interface InteropCallerBinding {
  readonly tokenHash: string
  readonly callerDshSessionId: string
  readonly agentId: string
  /** 随进程/会话新建或恢复递增，防止旧进程残留桥接越权复用。 */
  readonly generation: number
  readonly revoked: boolean
}
```

**签发、轮换与吊销时机**：
- **签发 / 轮换**：在 `openSession`（`chat` 根会话）、`doResumeSession`（冷恢复重建新进程时）、`forkSession`（为分叉出的新子聊天会话单独签发，若其同样是根会话且开启开关）之前生成 32 字节随机 hex token，并吊销同一 `callerDshSessionId` 的上一代 token。
- **立即吊销**：以下任一事件发生时立即将对应绑定标记吊销并从活索引清理：
  - `AgentBridge.releaseAll`（进程崩溃 / 空闲释放 / 归档释放）
  - `AgentBridge.closeSession` / `forceReset`
  - `BridgeRegistryService.stopAgent` / `shutdownAll`
  - 用户在设置页关闭该 agent 的 `allowChatDelegate`（实时吊销该 agent 名下所有现有 token）

### 5.2 每次调用的实时鉴权门禁（`interop-mcp-access.ts`）

每次收到 MCP `tools/call` 时不信任静态缓存，全部实时重新校验：

1. **凭证校验**：`Bearer token` 经 `sha256` 匹配，存在且未吊销；同时核对配置 `def.allowChatDelegate === true`。
2. **宿主活体校验**：从 `ctx.agents.get(callerDshSessionId)` 取得实时 `Agent` 实例，要求：
   - 实例存在且未处于销毁中；
   - `callerAgent.session.header.origin !== 'subagent'`（二次兜底确保深度 = 1）；
   - `callerAgent.session.header.agentPreset === ACP_PRESET_ID`；
   - 对会改变状态/发起激活的操作，核验 `subagents.rootOf(callerAgent) === callerAgent`（与 `SubagentRuntime` 同源校验）。
3. **目标子代理校验（`send_message` / `interrupt_agent` / `wait_task`）**：
   - 通过 `ctx.subagents.resolveName(callerAgent, targetName, signal)` 解析目标 `targetId`（必须传入 `signal`）；
   - 核验目标确实是归属 `callerAgent` 树下的已委派子代理，越权或跨会话树一律以 `isError: true` 拒绝。

---

## 6. 窄域 MCP 工具集与同步 `wait` 模式

新增模块：`src/bridge/interop-mcp-service.ts`（定义工具 schema 与业务调度，依赖经 DI 接口注入，不直接 import `manager.ts`）。

### 6.1 工具清单（共 5 个）

所有工具名称清晰语义化，参数形状与描述尽量对齐宿主原生子智能体控制面：

#### 1. `delegate_task`
- **用途**：委派一个可续聊的 ACP 子智能体 worker 执行任务。
- **输入参数**：
  - `task: string`（必填）：任务描述（子代理看不到主会话历史，需在 `task` 中自包含必要上下文）。
  - `agent?: string`（可选）：目标 NTR agent ID；省略时按现行 `resolveAgent` 链（`delegateConfig().defaultAgent` → 全局默认 agent）解析；列表说明同步使用 `delegateRosterText` 展示可用 agent 及其描述/默认配置。
  - `cwd?: string`（可选）：工作目录；省略则继承调用方主会话工作区，显式传入需通过 `validateLocalCwd` 围栏（越界返回 `cwd_denied`）。
  - `model?: string` / `effort?: string` / `mode?: string`（可选）：四轴显式覆盖。
  - `wait?: boolean`（可选，默认 `false`）：是否等待子代理完成当前轮后直接返回结果。
  - `waitTimeoutMs?: number`（可选，默认 `45_000`，范围 `[1_000, 120_000]`）：仅 `wait: true` 时生效的本次等待超时毫秒数。
- **执行流程**：
  1. 若宿主缺少 `ctx.subagents`、`sessionPersistence` 或 `sessionQuery`（无法提供 `acp-local` 可续接子代理），直接返回 `isError: true` 的明确错误提示（不静默降级为无目录的旧一次性委派）。
  2. 复用 `AcpDelegateService.resolve` + `validateLocalCwd` 预校验 `task` / `agent` / `cwd` 合法性（校验失败拦截在 `startActivation` 之前，不写目录行）。
  3. 构造 `delegateLabel(agentId, task, explicitChoices)`，调用 `ctx.subagents.startActivation({ provider: ACP_LOCAL_SUBAGENT_PROVIDER, label, prompt: [{ type: 'text', text: task }], parent: callerAgent, signal: callAbortSignal, delivery: 'parent', agentPreset: ACP_PRESET_ID, ...(effectiveCwd === undefined ? {} : { cwd: effectiveCwd }) })`（必须显式传 `agentPreset: ACP_PRESET_ID`，并在未指定时省略 `cwd`，与 `acpDelegateActivationExecute` 保持一致）。
  4. **统一生命周期追踪（遵循约束 17 单一显式状态联合，不依赖调用点独占登记）**：
     - 追踪服务订阅宿主 `subagent/start`（`SubagentRunInfo`：`{ runId, provider, parentSessionId, id, local }`）与 `subagent/end`（`SubagentRunEndInfo`：`{ ...runInfo, stopReason, lastAssistantMessage }`），并结合 `delegate_task` 登记的 `childId -> ActiveChildRun` 映射；不仅覆盖初次 `delegate_task`，也覆盖后续经 `send_message`（返回 `MessageId`）唤醒空闲/已回收子代理时新触发的 `runId`。
     - 每次运行的状态收敛为单一显式字符串联合：`state: 'active' | 'waiting' | 'consumed-by-wait' | 'timed-out-async' | 'settled-async'`（严禁拆成多个互斥布尔）。
  5. **返回分支**：
     - `wait === false`：立即返回 `{ status: 'started', agent: activation.name, childId, targetAgent: resolved.agentId, note: '子代理已在后台运行；你可以继续当前工作，或使用 wait_task 等待其完成。' }`。
     - `wait === true`：在等待开始**前**先把该次运行状态切为 `'waiting'`，再执行下面的「同步等待与去重逻辑」；超时前落定时返回 `{ status: 'settled', agent: activation.name, childId, stopReason, text, diagnostic? }`。

#### 2. `wait_task`
- **用途**：主智能体在已异步派发了一个或多个子代理后，于本轮自己的“工具间隙”阻塞等待某个子代理完成并直接取回结果。
- **输入参数**：
  - `agent: string`（必填）：子代理名称（`list_agents` 或 `delegate_task` 返回的 `name`）或 `childId`。
  - `timeoutMs?: number`（可选，默认 `45_000`，范围 `[1_000, 120_000]`）。
- **执行流程**：
  1. 经 `resolveName(callerAgent, args.agent, signal)` 解析出 `childId`。
  2. **先查同轮已延后通知**：若 `callerAgent.inbox.nextTurn` 里已经存着该 `childId` 尚未被主会话消费的 `subagent-settled` 消息（说明它在本轮稍早之前就已结算，只是被 §7 暂存在 `nextTurn` 等本轮结束），立即从 `nextTurn` 移除该消息、将状态置为 `'consumed-by-wait'`，并直接返回该结果。
  3. **若当前运行仍活跃**（无论是 `delegate_task` 还是后续 `send_message` 触发的新一轮运行）：先将追踪状态置为 `'waiting'`，再等待其 `settledPromise` 与超时竞赛。
  4. **若该子代理已处于已结算历史态且无待投递通知**：通过 `resolveName` / 会话查询返回明确的已完成/当前空闲状态说明，避免永久干等。

#### 3. `send_message`
- **用途**：向已创建的可续聊子代理继续追问或补充指令（支持空闲冷恢复与可替换的忙碌取消重开）。
- **输入参数**：`agent: string`、`message: string`。
- **关键防绕过检查（必补）**：
  - 因为 MCP 调用不经过 DSH 的 `tools/pre-execute`，不会触发 `AgentMessageForward.beforeTool`。
  - 所以 MCP 处理器在调用 `ctx.subagents.sendMessage` 之前，**必须主动检查**：若目标子代理 `childTurnBusy(targetId, targetAgentId)` 为真且 `!canReplaceLocalChildTurn(targetId, targetAgentId)`（例如子代理首轮尚无任何可见产出，或已有替换在途），直接返回 `isError: true`（`turn_in_flight`），禁止把消息放进队列。
  - 若空闲或可替换忙碌，调用 `ctx.subagents.sendMessage(callerAgent, targetId, [{ type: 'text', text: message }], { signal })`（必须传入第 4 参数 `{ signal }`），由现行 `AgentMessageForward` 接管唤醒或取消重开，并在宿主触发新 `subagent/start` 时刷新追踪表中的当前 `runId`。

#### 4. `list_agents`
- **用途**：查看当前主会话派发的所有可续聊子代理及其状态。
- **实现**：调用 `ctx.subagents.listDescendants(callerAgent.id, signal)`，经 `agentIdFromDelegateLabel(entry.label)` 解析目标 agent id，返回结构化列表（名称、目标 ACP agent、当前状态）。

#### 5. `interrupt_agent`
- **用途**：中止正在运行的子代理当前回合（不销毁会话，之后仍可 `send_message` 继续）。
- **实现**：`resolveName(callerAgent, args.agent, signal)` 后调用 `ctx.subagents.interrupt(targetId, { kind: 'ancestor', agent: callerAgent })`。

---

### 6.2 `wait` 模式的两个关键细节（消除时序竞态 + 超时不杀子代理）

1. **严格消除 `notifySettlement` 先于 `activation.result` 落定的同步竞态**：
   - `SubagentManager.finishDisposal`（`node_modules/@deepseek-ai/dsh-subagent`）在 `delivery: 'parent'` 模式下，**按顺序先调用 `notifySettlement`（同步插 inbox 触发 `agent/inbox/inserted`），随后才 resolve `activation.result`**。
   - **正因为有这个先后顺序，必须在进入等待前先把状态设为 `'waiting'`**，整个流转只走上述状态机：
     - `agent/inbox/inserted` 看到 `state === 'waiting'` 时，**当场**把状态转成 `'consumed-by-wait'`、记录本次 `SubagentResult`/消息摘要，并立刻 `agent.inbox.remove(message.id)` 吞掉该条 `subagent-settled`；
     - 哪怕超时定时器在同一次微任务窗口触发，只要状态已是 `'consumed-by-wait'`，`wait` 就直接返回已消费的结算结果而非 `timeout_async`，彻底消除「消息被吞却返回超时」或「返回结果又重复唤醒」的双重竞态。
2. **超时或用户点停止时的语义**：
   - 若到达 `waitTimeoutMs` 时状态仍为 `'waiting'`（子代理 B 还没跑完）：**绝不调用 `interrupt` 或 `dispose` 去杀掉 B**。把状态转为 `'timed-out-async'`，向 MCP 返回 `{ status: 'timeout_async', ... }`，告诉主智能体“超时未完成，已转为后台异步执行，完成后会自动通知你”。B 后续真正跑完时，`agent/inbox/inserted` 看到状态不是 `'waiting'`，正常按 §7 异步回流唤醒 A。
   - 若用户在等待期间点了主会话 A 的“停止”按钮：MCP 请求的 `signal` 只把等待状态改为 `'timed-out-async'` 并结束工具等待，**绝不透传去中止可独立存活的 `startActivation`**（除非宿主整体 `drainDescendants` 级联中止了整棵树）。

---

## 7. 异步结算不打断主会话 A（`next-step` → `next-turn` 迁移）

### 7.1 根因回顾

当子代理 B 在异步模式下完成，而主会话 A 自己正在跑本轮剩余工作（`A.status === 'running'`）：
- 宿主 `SubagentManager.notifySettlement` 会调用 `A.steer(message)`，把 `subagent-settled` 插入 `A.inbox.nextStep`。
- 在 ACP 模式下，主会话 A 正在自己的进程里跑着同一条 `session/prompt`，界面上的工具卡切段只是一次显示切分；如果 `subagent-settled` 留在 `next-step`，`ReactLoopAgent.turn` 会在下一个显示切段处取走它，导致 [isAcpToolContinuation](../../src/impl/content.ts) 返回 `false`，触发 `reclaimChatPrompt` 发出 `session/cancel` **直接打断 A 的当前任务**。

### 7.2 方案：在 `agent/inbox/inserted` 将在飞根会话的 `subagent-settled` 迁至 `next-turn`

在 `src/bridge/agent-message-forward.ts`（或独立的根会话回流协调器）监听 `agent/inbox/inserted`：

1. **触发条件**（全部满足才动作）：
   - `target === 'next-step'`（即非已处于 `next-turn` 的消息，防重入死循环）；
   - 消息 `source?.kind === 'subagent-settled'` 且目标会话不是 `localChildren` 中的子代理（而是根 NTR 会话 A，且 `localChildRegistry().get(source.senderSessionId)?.parentSessionId === sessionId`）；
   - 若当前追踪状态处于 `'waiting'`：将状态转为 `'consumed-by-wait'` 并直接 `agent.inbox.remove(message.id)` 消费丢弃（不再转入 `next-turn`）；
   - 否则检查主会话 A 当前的宿主回合是否仍在运行中：**使用 `!controller.closedTurn`（或 `session.running`）而非 `!controller.hasSettled`**——因为在 `TurnStreamController.settle` 把 `settled` 置为 `true` 到 `setImmediate` 宏任务调用 `closeTurn()` 之间，`A.status` 仍是 `'running'` 且驱动器尚未退出，如果放过这个窗口，消息会留在 `next-step` 里被当成第 1 轮的下一步而非第 2 轮。
2. **迁移动作**：
   - 调用 `agent.inbox.remove(message.id)` 从 `next-step` 取出；
   - 调用 `agent.send(message, 'next-turn', true)` 放入 `next-turn` 队列（已实测 `dsh-agent-loop/src/agent.ts` · `ReactLoopAgent.send`：当 A 处于正常 `running` 时，`wakeDriver(false)` 为安全空操作，不会打断当前回合；当 A 当前 `session/prompt` 正常完成、`turn()` 退出到 `while (await this.turn()) {}` 时，`this.inbox.hasPending` 为真，会自动开启下一轮把 `subagent-settled` 喂给 A；若恰好在微秒窗口撞上 A 被中止，`wakingAfterAbort` 也会自动 latch 唤醒）。
3. **兜底收益与已知限制**：
   - **主会话 A 正常跑完当前这轮**（含它自己的所有工具调用），零中断；
   - **当前轮一结束立刻无缝接上下一轮处理 B 的报告**，用户无需手动催促。
   - **若 A 在 B 完成时已经处于 `idle`**：宿主原本就调 `A.followup` 直接进 `next-turn` 拉起新一轮，天然兼容。
   - **长会话 200 条淘汰边界**：现有 `localChildRegistry()`（`src/bridge/registries.ts`）上限保留 200 条历史记录（超限优先淘汰 `disposed` 行），属于 Phase 1 既有边界；超长会话中应保持合理派发规模。

---

## 8. 设置页 UI、配置协议与热生效

### 8.1 协议与验证层

- `src/protocol/agent-def.ts` · `AcpAgentDef` 新增：
  ```ts
  /** Allow root NTR chats on this agent to delegate work to other configured ACP agents via built-in MCP. Opt-in; only `true` is persisted. */
  allowChatDelegate?: boolean
  ```
- `src/impl/validate.ts` · `validateAgentDef`：保留可选布尔 `allowChatDelegate`（仅 `=== true` 保留）。
- `src/protocol/rpc.ts` / `src/impl/dispatch.ts`：新增轻量 RPC `agent/set-chat-delegate`（请求 `{ agentId: string, allowChatDelegate: boolean }`），镜像 `agent/set-native-visible`（约束 9）。
- `src/protocol/events.ts` / `AgentExposure`：随 `agent/exposure` 广播 `allowChatDelegate?: true`（仅显式开启时携带）。

### 8.2 宿主持久化与热开关

- `src/bridge/agent-admin-service.ts` · `setChatDelegate(agentId, allowChatDelegate)`：
  - 原地改写 `def.allowChatDelegate`（`true` 写入、`false` 删除键）；
  - 严格落盘 `persistAgents(true)`，失败即原地回滚并抛 `persist_failed`；
  - 吊销动作：若切为 `false`，立即吊销该 agent 名下所有现有 `InteropCallerBinding`；
  - 广播 `publishCatalog(agentId, true)` 更新前端状态。

### 8.3 设置页控件（`src/client/panel/agent-details.tsx` + `agent-row.tsx` + `form.ts`）

- 在 `AgentDetails` 的「高级」页签放置开关（该位置后被「子智能体」页集中开关取代，见 [AGENTS/ui-panel.md](../../AGENTS/ui-panel.md) §8）：
  - **标题**：`允许在对话中委派 ACP 子智能体`（English: `Allow delegating ACP subagents in chat`）
  - **说明**（遵循约束 33，一行讲清）：`允许该智能体调用其他在 NTR 中配置好的智能体作为 worker（开启后该智能体的对话与被调起的子代理均使用独立进程，新会话生效）`
- 遵循 `nativeVisible` 同款表单同步纪律：`AgentRow` 通过 `useEffect` 同步服务端的 `allowChatDelegate` 到 `AgentForm`，`buildPayload` / `payloadEquals` 三处同步，保证后续点「保存」不会把刚切的开关覆盖回去；`src/client/store.ts` 的 `agent/exposure` 处理分支也必须显式重置 `currentConfig.allowChatDelegate = event.allowChatDelegate === true ? true : undefined`，避免关闭开关后前端残留旧值。
- 在 `cordis.patch.yml` 的注释示例补入 `# allowChatDelegate: true`（该文件为 YAML 配置模板，无机器校验 schema）。

---

## 9. 权限、看门狗、安全与边界

1. **权限与审批隔离**：
   - 主会话 A 仍遵循聊天会话既有审批方式（`PermissionDock` / 设置页镜像）。
   - 被委派的 ACP 子代理 B 首轮按父级自动代答（`AcpChildPolicyService`：`auto` + `0`），后续人在浏览器直连插话走 `wait` 弹卡。
2. **看门狗与超时配合**：
   - 主会话 A 阻塞在 `delegate_task(wait=true)` 或 `wait_task` 期间，A 进程内该 MCP 工具调用处于未闭合工具态（`activeToolCalls > 0`），`TurnWatchdogService` 使用 `turnStallToolMs`（默认 30 分钟，见 `src/bridge/tuning.ts`），远高于 `wait` 上限（120 秒），不会误判卡死。
   - 子代理 B 仍由 `AcpChildTurnWatchdog` 按 `delegateConfig().timeoutMs` 静默窗与 24 小时绝对预算守护。
3. **父会话提前关闭 / 销毁边界**：
   - 若用户关闭或清理了主会话 A 的宿主 `Agent`（未走 `drainDescendants`），则后续 B 完成时 `SubagentManager.notifySettlement` 找不到活着的根 `Agent` 会静默丢弃唤醒，这是宿主既有契约；文档与报错如实对齐，不自造第二套离线投递存储。
4. **Token 安全**：
   - 不进 `agents.json`、不进 `model-catalog.json`、不进 `agent/notice` 或 `stderr`；仅随独立子进程 `env` 或 HTTP `Authorization` 头传输；若宿主或 agent 的子进程执行恶意脚本读取自身环境变量，该风险与现有 `childEnv` 继承环境变量（约束「子进程环境按同级 agent 处理」）同级，通过「仅根开启开关才下发 + 按 generation 随停随废 + 每次调用实时校验宿主活体树血缘」把权限面收敛到最小。

---

## 10. 模块规划与实施分期

### 10.1 文件与模块预算

| 文件 | 变更类型 | 职责 | 行数预算 |
|---|---|---|---|
| `src/bridge/identity.ts` | 修改 | 拆分 `isSingleSessionProtocolAgent` 与 `shouldIsolateScope`、`{ kind: 'child' }` | < 200 行 |
| `src/bridge/interop-mcp-tokens.ts` | 新增 | caller token 签发、hash 索引、generation 轮换与吊销 | ≤ 200 行 |
| `src/bridge/interop-mcp-access.ts` | 新增 | 实时鉴权门禁（token + `allowChatDelegate` + 根 `Agent` + 树归属） | ≤ 250 行 |
| `src/bridge/interop-mcp-service.ts` | 新增 | 5 个窄域工具实现、`wait` 等待追踪、`subagent-settled` 去重与 `send_message` 忙碌前检 | ≤ 450 行 |
| `src/bridge/interop-mcp-http.ts` | 新增 | `127.0.0.1:0` 进程内 Streamable HTTP MCP 服务端 | ≤ 250 行 |
| `mcp/interop-bridge.mjs` | 新增 | 零依赖 stdio-to-HTTP MCP 转发脚本（`ELECTRON_RUN_AS_NODE=1` 兼容） | ≤ 250 行 |
| `src/bridge/settlement-deferral.ts` | 新增 | 监听 `agent/inbox/inserted`：消费已 `wait` 通知 + 将在飞根会话的 `subagent-settled` 转入 `next-turn` | ≤ 180 行 |
| `src/bridge/mcp.ts` | 修改 | `resolveSessionMcp` / `sessionMcpServers` 按作用域接入可选 `dsh-acp-subagents` 条目（`http` / `stdio` 桥切换） | < 250 行 |
| `src/bridge/bridge-registry-service.ts` | 修改 | `pruneBridge` 允许回收所有独立 scope；接入 `child` 隔离判定 | < 550 行 |
| `src/bridge/session-boot-service.ts` | 修改 | `getOrCreateDshSession` / `resumeChatSession` 传入 `dshSessionId` 与 `child` 作用域 | < 400 行 |
| `src/bridge/agent-admin-service.ts` | 修改 | 新增 `setChatDelegate` 轻量 RPC 与吊销钩子 | < 680 行 |
| `src/bridge/agent-bridge.ts` / `manager.ts` | **先提炼再接线（净增 ≤ 0）** | 传入 `scope`、暴露 `createSession` 传 `dshSessionId` 接缝、修复 `applyPersistedChatSessions` / `liveForkCapability` / `forkSession`，从存量文件抽离辅助逻辑确保总行数只减不增 | 严守基线 |
| `src/protocol/agent-def.ts` / `rpc.ts` / `events.ts` / `src/impl/*` | 修改 | `allowChatDelegate` 字段校验、`agent/set-chat-delegate` RPC 路由、暴露广播 | 按簇控制 |
| `src/client/panel/*` & `src/client/store/*` | 修改 | 先把 `store.ts` 存量代理设置转发或 `agent/exposure` 补丁抽入 `store/agent-admin.ts` 腾出行数余量，再加 `allowChatDelegate` 接线 | 严守基线（`store.ts` 0 余量） |
| `tests/bridge/interop-*.spec.ts` | 新增 | 独立集成测试（不撑大 `tests/mock-agent.mjs`） | 严守基线 |
| `src/index.ts` | 修改 | 挂接回环 HTTP MCP、注入 `InteropMcpService` 与 `SettlementDeferral`、`effect` 清理 | < 980 行 |

### 10.2 分期实施顺序

1. **阶段 1：进程隔离解耦与 `child` 作用域（纯桥接层改造）**
   - 拆分 `identity.ts`，打通 `{ kind: 'child' }` 强制独立进程、`allowChatDelegate` 开关的 `chat`/`probe` 独立进程、`pruneBridge` 回收及 `liveForkCapability`/`forkSession` 查表修复；
   - 补齐 `createSession` 提前知晓 `dshSessionId` 的接线。
   - **阶段验证**：非 A1 代理默认仍单进程；`delegatedChild` 独占进程且可正常 `pruneBridge`；开启 `allowChatDelegate` 后两路聊天会话分属两进程并显式禁用 `fork`（`fork_unsupported`），关闭开关的普通代理 `fork` 能力与环境变量保持完全不变。
2. **阶段 2：回环 HTTP MCP + stdio 桥接 + Token / Access 层**
   - 实现 `interop-mcp-http.ts`、`mcp/interop-bridge.mjs`、`interop-mcp-tokens.ts`、`interop-mcp-access.ts`；
   - 接入 `mcp.ts` 按 `mcpCapabilities.http` 自动选直连或 stdio 桥接，且严格排除 `probe` / `child` / 共享进程；
   - **阶段验证**：HTTP 直连与 stdio 桥接双路径单元测试 + 真实子进程集成测试（覆盖 token 吊销、冷恢复轮换、`probe` 无凭证、越权拒绝）。
3. **阶段 3：5 个工具内核、`wait` 模式去重与异步结算不打断主会话**
   - 实现 `interop-mcp-service.ts` 与 `settlement-deferral.ts`；
   - **阶段验证**（真实 `SubagentRuntime` + `ReactLoopAgent` + `mock-agent.mjs` 集成测试）：
     1. 根 NTR 会话调 `delegate_task(wait=false)` 立即返回，子代理完成后若主会话正在跑工具卡，不触发 `session/cancel`，等主会话本轮收尾后自动拉起下一轮喂入 `subagent-settled`；
     2. 根 NTR 会话调 `delegate_task(wait=true)` / `wait_task` 在超时前拿到结果直接返回，且**不重复**触发 `subagent-settled` 二次唤醒；
     3. `wait` 超时不杀死子代理，子代理随后完成正常异步回流；
     4. 根 NTR 会话调 `send_message` 覆盖空闲冷恢复、可替换忙碌取消重开，以及首轮空输出 `turn_in_flight` 拒绝；
     5. 子代理 `child` 进程拿不到 `dsh-acp-subagents` 工具，无法嵌套派发；
     6. `allowChatDelegate` 关闭时主会话维持单进程与旧行为零回归。
4. **阶段 4：设置页 UI、文档同步与真机验收**
   - 接入 `agent/set-chat-delegate` 与设置页高级开关，补齐单测；
   - 同步更新 `AGENTS.md`（约束 9 新增 `agent/set-chat-delegate` 与 `allowChatDelegate`、约束 17 状态联合纪律、约束 32 隔离进程作用域的 `dsh-acp-subagents` 例外、约束 40 与 NTR 端互调入口）、`AGENTS/architecture.md`、`AGENTS/protocol.md`、`AGENTS/state.md`、`AGENTS/ui-panel.md`；
   - 运行 `npm run verify`（行数门禁 + typecheck + 全量单测/集成测试 + build），并在真实代理（`codebuddy` / `opencode` / `agy`）验证：
     - 开启开关后 `opencode` → `codebuddy` 与 `codebuddy` → `opencode` 的 `wait` 与 `async` 双模式闭环；
     - 确认异步模式下主代理手头工具链不被打断、本轮结束后自动续接子代理产出；
     - 确认普通未开开关的代理仍维持单进程默认。

### 10.3 阶段进度检查表（每完成一阶段即勾选并填 Commit）

- [x] 阶段 1：进程隔离解耦与 `child` 作用域（commit: `ef8931d`）
- [x] 阶段 2：回环 HTTP MCP + stdio 桥接 + Token / Access 层（commit: `dd191f6`）
- [x] 阶段 3：5 个工具内核、`wait` 模式去重与异步结算不打断主会话（commit: `4c0b116`）
- [x] 阶段 4：设置页 UI、文档同步与真机验收（commit: `ed16a2b`；真机验收已通过：`opencode` 覆盖 `wait`、异步返回与同会话续接，`agy` 覆盖 `wait`（思考等级 low）与续接，`codebuddy` 经用户确认免检；跨回合异步回流未单独观察，用户据此确认整体验收通过）
