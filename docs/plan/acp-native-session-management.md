# 方案：ACP 原生会话管理（session/list + session/delete）

- 状态：已实施（宿主 / RPC / 浏览器 store / 设置页 UI；第 1–9 步完成）
- 适用仓库：`dsh-ntr`
- 范围：在设置页按 agent 列出并删除 ACP agent 自己保存的原生会话
- 依赖事实：`@agentclientprotocol/sdk` 1.4.0 已导出 `methods.agent.session.list` / `methods.agent.session.delete`，初始化响应里有 `agentCapabilities.sessionCapabilities.list` / `.delete`；本插件目前零调用

## 0. 背景与现状

1. **归档/释放只停进程，不删 agent 侧会话**：`src/bridge/archive-release-service.ts` · `releaseArchivedSession` 走 `AgentBridge.releaseAll(..., 'archived')` → `parkSessions`，把 live 会话记成 released 并落 `agents.json` 的 `chatSessions`，随后杀子进程；既不发 `session/close`，也不发 `session/delete`。
2. **删除 DSH 会话没有接主聊天桥**：主桥不监听宿主的 `session/disposed` / `agent/disposed`（只有 `AcpAdvisorService.attach` 用它们撤销顾问审阅）；`AcpChildLifecycle.disposed` 也只更新本地 child residency。删掉一个归档过的 DSH 对话后，插件里的 released 记录和 agent 侧会话历史都还在。
3. **协议面补齐但未接入**：ACP 的 `session/list` 返回 agent 自己保存的会话（`sessionId` / `cwd` / `title?` / `updatedAt?`，支持可选的 `cwd` 过滤和 `cursor` 翻页；SDK `ListSessionsRequest.cwd` 可选，响应 `SessionInfo.cwd` 必填）；`session/delete` 按 `sessionId` 从 agent 的会话列表里删除。能力位分别是 `sessionCapabilities.list` 与 `sessionCapabilities.delete`，未声明时不能盲发。
4. **可复用的现有设施**：
   - probe 作用域：`BridgeRegistryService.bridgeFor(agentId, { kind: 'probe' })` / `pruneProbeBridge(agentId)`，模型探测与登录探测已在用；A1/隔离 agent（含 `allowChatDelegate === true` 或顾问工具激活）有自己的 probe 子进程，普通 agent 折到共享连接上。
   - 最后已知能力缓存：`ModelCatalogService` 的 `forkCaps` 已把 `sessionCapabilities.fork` 随 `model-catalog.json` 持久化（`noteForkCapability` / `canForkNow` / `forgetAgent`）。
   - 本地会话归属：`SessionRegistryService.sessions()`（live + parked 的 `LiveSession`，含 `acpSessionId` / `dshSessionId`）、各 bridge 的 `sessionList` / `releasedList`（含 `hidden: true` 的顾问会话与 `/acp` 临时会话）、`AcpAdvisorBindingStore`（持久化的顾问绑定带 `acpSessionId`；当前在 `src/index.ts` 构造，不在 `BridgeManager` / `manager-wiring.ts` 内）。另注：存量 `BridgeRpcService.closeSession` 在 `released` 分支只调 `dropReleased` 未调 `forgetDshSession`，所以可能存在「registry 有行、bridge 无 released」的不对称。
   - 宿主会话存在性：`ctx.sessions.get(id)`（live）、`ctx.sessionQuery.listSessions()`（live + persisted，无分页、不抛 `SESSION_QUERY_SESSION_NOT_FOUND`；注意若 `sessionPersistence` 未注入则会静默只返 live）、`ctx.sessionPersistence.stat(id)`（单 id 存在性快照，不开句柄、不读日志）。
   - RPC 与面板：`src/impl/dispatch.ts` · `dispatchRpc` 的端点 switch、`AcpManager` 可选方法（旧宿主回 `unsupported`）、`src/client/panel/agent-row.tsx` 的 agent 详情 tabs（模型 / 连接 / 登录 / 高级）。

## 1. 目标与非目标

### 1.1 目标

1. 设置页每个已配置 agent 的详情里新增「原生会话」页：按 `cwd` 列出该 agent 通过 `session/list` 报出的原生会话，支持翻页、刷新、单条删除。
2. 能力位严格 gate：`list` 未声明 → `session_list_unsupported`；`delete` 未声明 → `session_delete_unsupported`。能力位来自真实的 `initialize` 响应，并把最后已知值持久化，进程停着时也能决定 UI 状态且不为了读能力而拉起进程。（后续增补：CodeBuddy / agy 的原生能力缺失时改走本地兜底，见 §10。）
3. 删除只在用户显式二次确认后发出一次 ACP `session/delete`；**绝不**在归档 DSH 会话、删除 DSH 会话、空闲释放时自动调用。
4. 本地所有权保护：仍被一个存在中的 DSH 对话（live 或 persisted，含归档状态）引用的原生会话不可删除；引用它的 DSH 对话已确认不存在时，删除成功后顺带清掉插件里对应的孤儿记录。
5. 并发与竞态可预期：同一 agent 的列表/删除操作串行；UI 的旧列表响应不能把刚删掉的会话重新带回列表。
6. 全部读写走 probe 作用域的连接，不创建/加载 ACP 会话，不打断运行中的聊天；插件启动、面板打开与进入 tab 都不会 spawn 进程（进入 tab 的 `agent/session-caps` 是纯内存读），只有用户点击「列出会话」「读取并列出」或确认删除才可能拉起 agent 进程。

### 1.2 非目标

- 不实现按 DSH 会话删除事件自动删除 agent 侧会话（包括归档、删除 DSH 对话、宿主退出）。
- 不实现 `session/load` / `session/resume` 导入已有原生会话为 NTR 对话；本期只是列表与删除。
- 不实现 ACP 的 `session/archive` / `session/unarchive`（`sessionCapabilities.archive` 未接入）。
- 不做跨 agent 聚合历史、全文搜索、批量删除、后台轮询或定时刷新。
- 不改变现有 `releaseAll` / `parkSessions` / 归档释放语义，不把 `session/close` 当作删除。
- 不承诺删除的物理范围：`session/delete` 是软删还是硬删由对端 agent 决定，插件文案只写「从 Agent 会话列表移除」。

## 2. 最终行为

### 2.1 入口与交互

- `agent-row.tsx` 的 agent 详情 tabs 增加 `sessions`（中文「原生会话」，英文 `Native sessions`），仅对 **已配置** 的 agent 显示。
- 进入该 tab 时调用 `agent/session-caps`（纯内存读取，不 spawn）：
  - `known === false`（这个进程从未见过该 agent 的 `initialize`）：展示「列出会话」按钮，点击后才会走 probe 握手并刷新能力位。
  - `canList === false`：展示「该 Agent 未声明 session/list 能力」，不提供列出按钮。
  - `canList === true`：展示 cwd 输入/候选与「列出会话」/「刷新」按钮；`canDelete === true` 时每条会话才有删除入口。
- 列表行显示：标题（缺省显示 sessionId）、sessionId（等宽、可复制文本）、`cwd`、`updatedAt`（有则显示）；如被本地引用则显示归属徽标（「正在使用」「已被已释放对话引用」「可清理残留」）。
- 删除交互：点击「删除」展开行内确认条（不弹浏览器原生 `confirm`），文案精简（约束 33，一个控件一行说明），只承诺「从 Agent 会话列表移除，不会删除 DSH 对话，范围由 Agent 决定」。确认按钮进入 `aria-busy` 状态，请求完成前禁用重复点击；Escape 或「取消」收起确认条。
- 空状态、加载中、失败状态都有独立文案；失败信息放在该页内部的 `role="alert"` 区域。与 §4.1 统一：`list` 失败只写页内 `error`，`deleteSession` 失败同时写页内 `deleteError` 并经 `flashError` 推到 `UiState.notice`（重试/重新列出时主动清除旧 `UiState.notice`，以免常驻设置页顶部）；后台 `agent/notice` 事件仍只进 `UiState.logs`（约束 38），不进 `UiState.notice`。

### 2.2 列表语义

- `ListSessionsRequest.cwd` 在 ACP SDK 1.4.0 中是**可选字段**；本方案出于交互可控性选择默认带上 `cwd`（产品策略，非 ACP 协议强制）。UI 默认填 `agent/session-caps` 返回的 `defaultCwd`；候选来自该 agent 的本地 `chatSessions` / released 记录的 `cwd`、`def.cwd`、`allowedCwdRoots`（去重，受上限约束）。用户可在输入框改成任意绝对路径。
- **不对 `cwd` 做 `allowedCwdRoots` 包含性检查**：DSH 聊天会话的工作区来自侧栏 workspace（`chatWorkspaceRoot`），通常不在 agent 的允许根里，而 `session/list` 是只读查询。只校验：非空字符串、长度上限（4096）、绝对路径（使用跨平台 `isAbsolutePath`，遵守约束 24）、存在时经 `realpath` 折叠分隔符；不存在时保留规范化后的绝对路径交给 agent 判断。省略 `cwd`（或传 `""`，`dispatch.ts` 的 `optionalStr` 会将其归一为 `undefined` 而非报 `bad_cwd`）时默认 `def.cwd`（没有则取 `cwds[0]`，仍没有则 `no_cwd`）。
- 请求只发 `session/list { cwd, cursor? }`；**严禁**在此路径发 `session/new` / `session/load` / `session/resume`，不注册任何本地 `LiveSession`、不改 `chatSessions`。
- 结果映射：`sessionId`、`cwd`、`title?`、`updatedAt?`、`additionalDirectories?` 做有界清洗（见 §3.1）；`nextCursor` 由 UI 保留，点「加载更多」时带上；追加时按 `sessionId` 去重。
- 翻页/切换 cwd/关闭面板用世代号丢弃过期响应；同一 agent 的操作由宿主串行化，UI 再保留一次「在途列表期间成功删除的 id 集合」过滤，防止迟到的旧列表把刚删掉的会话带回来。
- 列表不自动刷新，不暴露「导入」「打开」「恢复」按钮。

### 2.3 删除语义与所有权矩阵

删除请求只含 `{ agentId, sessionId }`。宿主在锁内依次做：校验 payload → 校验 agent 存在且未被删除 → 校验能力位 → 重新计算所有权 → 发 `session/delete` → 成功后更新本地孤儿记录。任何一步失败都不改本地状态。

所有权来自所有本地引用，按 `acpSessionId` + `agentId` 匹配：

| 本地状态 | 宿主会话存在性 | 删除判定 |
|---|---|---|
| `live`（bridge 的 `sessionList` 里有该 `acpSessionId`，含隐藏顾问会话、`/acp` 临时会话、`delegatedChild`） | 任意 | 拒绝 `session_in_use` |
| `parked` 顾问会话（`releasedList` 中 `hidden: true` 且 `dshSessionId === undefined`，即使磁盘缓存缺失） | — | 拒绝 `session_in_use`（顾问会话仍驻留） |
| `parked`（`releasedList` 或 `dshSessionMap` 里的 records；对应 DSH 对话仍在） | `present` | 拒绝 `session_in_use`（提示先删除对应 DSH 对话） |
| `parked`，`dshSessionId` 已不在宿主语料中 | `absent` | 允许删除；成功后清理该孤儿记录 |
| `parked`，宿主无法判定存在性 | `unknown` | 拒绝 `session_owner_unverified`（fail-closed） |
| 持久化顾问绑定（`advisor-bindings.json` 中同 `agentId` + `acpSessionId`）且无 live 记录 | — | 拒绝 `session_in_use`（顾问会话仍持有检查点） |
| 持久化顾问绑定文件读取/解析失败（文件存在但损坏或 IO 异常） | — | 拒绝 `session_owner_unverified`（fail-closed，不沿用缓存读空兜底） |
| 无任何本地引用 | — | 允许删除 |

**多引用合并优先级**：同一个 `acpSessionId` 命中多条本地记录时，取最保守结论——任一引用命中 `live` / `advisor`（含 `parked` 顾问会话）/ `present` → 拒绝 `session_in_use`；否则任一引用命中 `unknown` 或顾问绑定读取失败 → 拒绝 `session_owner_unverified`；仅当全部引用均为 `parked` + `absent`（或无引用）时才允许删除。

补充规则：

- **归档中的 DSH 对话仍算存在**：归档不改宿主会话语料，所以归档后的 NTR 对话对应的原生会话仍被阻止删除；用户必须先真正删除该 DSH 对话。之后宿主语料里查不到该 `dshSessionId`，再次点删除即可成功并清掉插件残留。
- **删除成功后清理孤儿**：仅清理被宿主存在性检查返回 `absent`（DSH 对话已确认不存在）的记录。清理内容包括：`SessionRegistryService` 的 `chatSessions` 行（走 `forgetDshSession` 既有收尾：子代理记录、拒绝记录、持久化）、对应 `chatAgentIntent` pick 与 `routeBindingRegistry().conversations` 路由项（**必须守卫 `!stillOwned`**：仅当已无其他非 `closed` 的 ACP 会话引用该 `dshSessionId` 时才删除对话级 pick / route / subagents）、以及任意 bridge 上仍持有的 `released` 记录（即使 `dshSessionMap` 里已无行也要调 `dropReleased` + `pruneBridge`）；顾问检查点只在异常残留时按 agent 侧 `acpSessionId` 兜底失效（新增 `invalidateByAcpSessionId`，现有 `invalidateBySessionId` 匹配的是插件 `sessionId`，不能直接复用；删除失败由 `settleStoreDelete` 记 tombstone）。清理失败不回滚已成功的 agent 侧删除，但在结果里如实报告 `cleanedOrphan: false` 并写一条 `agent/notice`。
- **不清理仍有对话引用的记录**：所有权不满足时整个删除被拒绝，不做任何删除尝试；`session_in_use` 的错误消息要写清楚占用状态（正在使用 / 已释放但对话仍在 / 无法确认对话是否已删除），方便用户下一步操作。
- 删除成功的本地响应为 `{ deleted: true, cleanedOrphan: boolean }`；UI 立即从当前列表移除该行，并记入「在途列表过滤集合」。

## 3. 协议与宿主端设计

### 3.1 新协议类型（`src/protocol/session-admin.ts`，经 `src/protocol.ts` 桶导出）

```ts
export interface AgentSessionCapsResult {
  agentId: string
  known: boolean
  canList: boolean
  canDelete: boolean
  defaultCwd?: string
  /** 该 agent 本地记录/配置里见过的 cwd，去重且有界 */
  cwds: string[]
}

export interface AgentSessionListPayload {
  agentId: string
  cwd?: string
  cursor?: string
}

export interface NativeSessionOwnerView {
  kind: 'chat' | 'child' | 'advisor' | 'ephemeral'
  state: 'live' | 'parked'
  /** 仅 chat/child 且 state === 'parked' 时出现 */
  hostSession?: 'present' | 'absent' | 'unknown'
}

export interface NativeSessionItemView {
  sessionId: string
  cwd: string
  title?: string
  updatedAt?: string
  additionalDirectories?: string[]
  owner?: NativeSessionOwnerView
  /** 宿主算好的结论，浏览器不再自己推导 */
  deletable: boolean
  deleteBlockReason?: 'session_in_use' | 'owner_present' | 'owner_unverified'
}

export interface AgentSessionListResult {
  agentId: string
  cwd: string
  sessions: NativeSessionItemView[]
  nextCursor?: string
  canList: boolean
  canDelete: boolean
}

export interface AgentSessionDeletePayload {
  agentId: string
  sessionId: string
}

export interface AgentSessionDeleteResult {
  deleted: true
  cleanedOrphan: boolean
}
```

有界清洗常量（同文件导出，宿主与测试共用）：

- `sessionId` 非空、≤ 256 字符；`cwd` ≤ 4096；`title` ≤ 1024（超长截断）；`updatedAt` ≤ 128；`additionalDirectories` 最多 32 项、每项 ≤ 4096；`cursor` ≤ 4096。
- 列表结果最多保留 500 条；字段形状不合法的条目丢弃而不是让整页失败；响应缺 `sessions` 数组或类型不对 → `session_list_failed`。
- 错误码：`session_list_unsupported`、`session_delete_unsupported`、`session_list_failed`、`session_delete_failed`、`session_admin_timeout`、`session_in_use`（live / 顾问绑定 / parked 且 DSH 对话仍存在都归它，message 写明具体占用状态）、`session_owner_unverified`、`bad_cwd`、`no_cwd`、`unknown_agent`、`agent_stopping`、`bad_payload`；旧宿主可选方法缺席时回 `unsupported`。列表条目的 `deleteBlockReason` 是给 UI 的细分（`session_in_use` / `owner_present` / `owner_unverified`），与错误码同源但更细。

### 3.2 能力位采集与持久化

- `src/bridge/agent-bridge.ts` · `AgentBridge` 构造器**末尾**新增可选回调 `onSessionCapabilities?: (agentId: string, caps: { list: boolean; delete: boolean }) => void`（不移动既有位置参数）；`spawnAndConnect` 在写入 `this.initResult = init` 后，与 `onForkCapability` 同一位置调用：
  ```ts
  this.onSessionCapabilities?.(this.def.id, {
    list: init.agentCapabilities?.sessionCapabilities?.list != null,
    delete: init.agentCapabilities?.sessionCapabilities?.delete != null,
  })
  ```
  每次真实 `initialize`（聊天进程、probe 进程）都会刷新它。
- `src/bridge/manager.ts` · `makeBridge` 构造 `AgentBridge` 时传入 `(agentId, caps) => this.catalog.noteSessionCapabilities(agentId, caps)`（不必改 `BridgeRegistryService` 的 host 接口签名）。
- `src/bridge/catalog-service.ts` · `ModelCatalogService`：
  - 新增 `private readonly sessionCaps = new Map<string, { list: boolean; delete: boolean }>()`；
  - `loadPersistedCatalogs` 容错读取每行可选 `sessionCaps`（只认两个字段都是 boolean）；`persistCatalogs` 写出同名字段；不 bump `CATALOG_SCHEMA`（只增可选字段，不影响目录解析）；
  - `noteSessionCapabilities(agentId, caps)`：自行检查 `defOf(agentId) === undefined || isAgentDeleted(agentId)` 并直接忽略（参照 `absorbCatalog` / `absorbCatalogShape`，防幽灵；注意 `noteForkCapability` 本身没有此守卫且对 A1 单会话 agent 强制 `false`，`noteSessionCapabilities` **不要**照抄强制 `false`）；值变化才落盘，不广播；
  - `sessionCapsOf(agentId): { list: boolean; delete: boolean } | undefined`；
  - `forgetAgent(agentId)` 同步删 `sessionCaps` 并触发落盘（已有 `dropped*` 汇总）。
- 实时优先：`SessionAdminService` 的 caps 读取先扫 `bridgeRegistry.bridgesOf(agentId)` 里任意 `initResult !== undefined` 的 bridge，取其 `sessionCapabilities` 布尔值（活进程回答优先）；没有活进程才回落 `catalog.sessionCapsOf(agentId)`（最后已知缓存）；都没有则 `known: false`。
- `agent/session-caps` 同时返回 `defaultCwd`（改用与 §2.2 一致的 `resolveSessionAdminCwd(def.cwd, realpath)`，不做 `allowedCwdRoots` / 磁盘存在性过滤；缺失或非法则省略）与 `cwds`：`def.cwd`、`allowedCwdRoots`、`registry.sessions()` 里该 agent 非 closed 记录的 `cwd`，去重后最多 20 条（最近使用的优先）。

### 3.3 AgentBridge 线调用（probe 作用域）

- 新建 `src/bridge/session-admin-ops.ts` 放纯逻辑与线调用体，控制 `agent-bridge.ts` 的有效行数（当前已 964 有效行，距 1000 硬限仅剩 36 行，只加薄方法）：
  - `runListAgentSessions(host, input)`：`ensureReady()` → 校验 `initResult.agentCapabilities?.sessionCapabilities?.list != null`，否则 `AcpError('session_list_unsupported', …)` → `conn.agent.request(methods.agent.session.list, { cwd, ...(cursor ? { cursor } : {}) })` → 用纯函数 `sanitizeSessionListResult` 清洗。
  - `runDeleteAgentSession(host, sessionId)`：同样的能力位检查（`delete`）→ `conn.agent.request(methods.agent.session.delete, { sessionId })`。
  - **超时**：不复用 `withStartupTimeout`（它在超时时会 `killChild`，普通 agent 的 probe 折在共享聊天连接上，会误杀活跃会话）。新增独立的 `withSessionAdminTimeout(request, what)`（约 30s，常量放在 `agent-bridge-limits.ts`）：`Promise.race` 超时后以 `AcpError('session_admin_timeout', …)` 拒绝，且**必须**给败者 promise 挂 `.catch(() => {})`（参照 `bridge-session-ops.ts` · `raceStartupTimeout`），防止断连/错误触发 unhandled rejection。超时放弃等待但不杀连接；`finally` 递减 `pendingProbes` 后由服务层调 `releaseProbe(agentId)`：
    - 对**隔离的 probe bridge**（`isSingleSessionProtocolAgent` / `allowChatDelegate === true` / `advisorToolActive === true`），`pruneProbeBridge` 见到 `isDiscardable()` 后会**立即**调用 `bridge.stop('agent-stopped')`（不等 `probeIdleTimeoutMs`）；
    - 对**共享 `{ kind: 'agent' }` bridge**，`pruneProbeBridge` 直接 return；若该连接从未托管过真实会话（`hosted === false`），按 `probeIdleTimeoutMs`（5 分钟）空闲释放；一旦 `hosted === true`，按 `idleTimeoutMs`（默认 30 分钟 / per-agent 覆盖 / `0` = 永不释放）释放。
- `AgentBridge` 新增两个薄方法 `listAgentSessions(input)` / `deleteAgentSession(sessionId)`：必须在 `await this.ensureReady()` **之前**执行 `this.pendingProbes += 1`（复用 `probeConfigOptions` 的做法，防 `ensureReady` 完成到请求发出之间的空窗被空闲释放/prune），请求结束在 `finally` 里 `this.pendingProbes -= 1` 并 `this.touch()`；失败/成功都让调用方在 `finally` 调 `releaseProbe(agentId)`。
- 全部调用走 `methods.agent.session.list` / `methods.agent.session.delete`（SDK 常量），不手写方法字符串。

### 3.4 `SessionAdminService`（`src/bridge/session-admin-service.ts`）

新增服务类，遵循现有模块边界（不 import `manager.ts`，依赖全用闭包注入）；per-agent 串行使用本模块内的小型 promise-chain 锁 helper（**不要**使用 `src/bridge/async-queue.ts` 的 `AsyncQueue`，它是流式迭代器队列而非互斥锁）：

```ts
export type DshSessionExistsProbe = (dshSessionId: string) => Promise<'present' | 'absent' | 'unknown'>

export interface SessionAdminHost {
  defOf(agentId: string): AcpAgentDef | undefined
  isAgentDeleted(agentId: string): boolean
  liveBridgeCaps(agentId: string): { list: boolean; delete: boolean } | undefined
  cachedBridgeCaps(agentId: string): { list: boolean; delete: boolean } | undefined
  probeBridge(agentId: string): AgentBridge
  releaseProbe(agentId: string): void
  localSessions(): Iterable<LiveSession>          // registry + 所有 bridge 的 live/released
  advisorOwnership(agentId: string, acpSessionId: string): 'owned' | 'none' | 'unverified'
  beginDshSessionExistenceCheck(): DshSessionExistsProbe
  knownCwds(agentId: string): string[]
  pruneOrphanRecords(agentId: string, acpSessionId: string, goneDshSessionIds: ReadonlySet<string>): number
  invalidateAdvisorBinding(acpSessionId: string): void
  hub: EventHub
}
```

方法：

- `caps(agentId)`：按 §3.2 汇总，返回 `AgentSessionCapsResult`；未知 agent → `unknown_agent`。
- `list(agentId, input)`：校验 agent → 解析 cwd（§2.2 + `src/impl/paths.ts` 新纯函数 `resolveSessionAdminCwd`）→ 在 per-agent promise-chain 锁内：取 probe bridge，调用 `listAgentSessions`，`finally` 释放 probe → 调用一次 `beginDshSessionExistenceCheck()` 生成本次请求级探针（避免有 N 个 parked 会话时重复 N 次全量 `listSessions()`），逐条按 §2.3 多引用合并优先级计算所有权注解（`describeOwner`）→ 返回 `AgentSessionListResult`，`canList`/`canDelete` 用本次握手后的真实能力位。
- `delete(agentId, sessionId)`：校验 agent/sessionId → 在同一个 per-agent 锁内（锁内再查一次所有权并建本次请求级存在性探针，防列表读到删除之间的状态变化）→ 取 probe bridge，调用 `deleteAgentSession` → 成功后：
  1. 若存在 `parked` 且 `hostSession === 'absent'` 的归属，收集这些 `dshSessionId` 为 `goneDshSessionIds`，调用 `pruneOrphanRecords(agentId, acpSessionId, goneDshSessionIds)` 并设置 `cleanedOrphan = true`（即使 `dshSessionMap` 已无行，仍尝试清 `released` holder）；
  2. 调 `invalidateAdvisorBinding(acpSessionId)`（best-effort 兜底，无绑定为 no-op；失败由 `settleStoreDelete` 记 tombstone）；
  3. 返回 `{ deleted: true, cleanedOrphan }`；
  4. 任何清理失败只发一条 `agent/notice`（quiet）并让 `cleanedOrphan: false`，不把已成功的 agent 删除报成失败。
  失败时错误经 `AcpError` 抛出，由 `dispatchRpc` 转成 `{ ok:false, error }`；agent 原生的请求错误保留 message（可按 `describeError` 拼 detail），不吞成泛化失败。
- `knownCwds` 的实现与 `caps` 共用同一收集函数，保证两边一致。

### 3.5 归属与 DSH 会话存在性

- 本地归属集合：`registry.sessions()` + 每个 bridge 的 `sessionList`/`releasedList`（按 `sessionId` 去重）；每条记录用 `acpSessionId` 与 `session.agentId` 匹配。live = 在任一 bridge 的 `sessionList`；parked = 在 `releasedList` 或 registry 的 `lifecycleOf(session) === 'parked'`；`kind` 由 `hidden`、`delegatedChild`、`dshSessionId` 与 bridge scope 推出（`hidden → advisor`、`delegatedChild → child`、`dshSessionId !== undefined → chat`、否则 `ephemeral`）。其中 `parked` + `hidden: true` + `dshSessionId === undefined` 明确归为 `advisor` → `session_in_use`（即使磁盘缓存缺失也不放行）。
- 持久顾问绑定（fail-closed）：给 `AcpAdvisorBindingStore` 新增 `inspectByAcpSessionId(agentId, acpSessionId): 'owned' | 'none' | 'unverified'`（文件不存在视为 `'none'`，文件存在但读取/JSON 解析失败返回 `'unverified'`，不沿用 `load()` 静默吞错为 `{}` 的缓存兜底）。由于 `AcpAdvisorBindingStore` 在 `src/index.ts` 构造，需经 `BridgeManager` 新增的 setter（或 `manager.advisor` 门面）把该只读查询与 `invalidateByAcpSessionId` 注入给 `SessionAdminService`，不要在 `manager-wiring.ts` 直接假定持有 store。成功删除后的兜底失效调用新增 `AcpAdvisorAcpRunner.invalidateByAcpSessionId(acpSessionId)` → `AdvisorAcpSessions.dropByAcpSessionId` + `AcpAdvisorBindingStore.deleteByAcpSessionId`（同步维护 `invalidated` tombstone，复用 `settleStoreDelete`，支持多个 `reviewedSessionId` 共享同一个 `acpSessionId`；现有 `invalidateBySessionId` 按插件 `sessionId` 匹配，不用于这里）。
- 宿主会话存在性解析器：`src/bridge/types.ts` 新增 `DshSessionExistsScopeFactory = () => DshSessionExistsProbe`（或 `DshSessionExistsResolver` 同 pattern）；`BridgeManager` 增加 `setDshSessionExistsResolver`（与 `setAcpModeResolver` 同 pattern）。`src/index.ts` 在 `apply` 里**无条件**挂载 `wireDshSessionExistence()`（**不要**用 `ctx.inject(['sessions', 'sessionQuery', 'sessionPersistence'], ...)`，Cordis 要求三服务同时存在才触发；改为参照 `UpdateService` 在解析器内每次按需 `ctx.get(...)`）：
  1. `ctx.get('sessions')?.get(id) !== undefined` → `present`（live store 中存在该 id）；
  2. 否则若 `ctx.get('sessionQuery')?.listSessions` **且 `ctx.get('sessionPersistence') !== undefined`**：在单次 `list` / `delete` 请求内只调用一次 `listSessions()` 构建 `Set<string>`（`record.header.id`），命中 `present`、未命中 `absent`；若抛错则 `unknown`（**关键守卫**：缺少 `sessionPersistence` 时 `SessionCorpus.listSessions()` 会静默只返 live 而不抛错，绝不能信任其未命中结果）；
  3. 否则若 `ctx.get('sessionPersistence')?.stat`：调用只读 `stat(id)`（不开句柄、不读事件日志），返回快照对象为 `present`、返回 `undefined` 为 `absent`、抛错为 `unknown`（**严禁**用 `open(id, 'read')` 代替，否则会读完整日志并泄漏 `AsyncDisposable` 句柄）；
  4. 以上条件均不满足 → `unknown`。
  由 `SessionAdminService` 在删除/列表时按需调用，不在启动或空闲时轮询。
- 孤儿清理入口：在 `SessionRegistryService` 增加 `forgetConfirmedGoneAcpSession(agentId, acpSessionId, goneDshSessionIds): number`：
  - 只处理 `agentId` + `acpSessionId` 且 `dshSessionId ∈ goneDshSessionIds` 的记录；
  - 对每条匹配记录的插件 `sessionId` 走既有 `forgetDshSession(sessionId)`（`persistAgents()` 为 best-effort，不抛错），并在**确认 `!stillOwned`**（`dshSessionMap` 中再无其他非 `closed` 的 ACP 会话引用同一 `dshSessionId`）时才删除 `chatAgentIntent` 里对应 `dshSessionId` 的 pick 与 `routeBindingRegistry().conversations` 项（避免误清同一 DSH 对话下另一条存活的 ACP 会话）；
  - 无论 `dshSessionMap` 里是否仍有对应行，都通过 `BridgeRegistryService` 查找仍持有该 `released` 记录（按 `acpSessionId` + `agentId`）的 holder，调 `dropReleased` + `pruneBridge`。
  - `goneDshSessionIds` 为空或记录不在集合里时什么都不做（绝不因为一次删除误清仍有对话引用的行）。

### 3.6 接线

- `src/bridge/manager-wiring.ts` · `wireManagerServices`：实例化 `SessionAdminService` 并加入返回的 `ManagerServices`（依赖闭包：`defOf`、`admin.isAgentDeleted`、`bridgeRegistry.bridgesOf`、由 `bridgeRegistry.bridgeFor(agentId, { kind: 'probe' })` / `pruneProbeBridge` 适配的 probe 对、`registry.sessions()` + 所有 bridge 会话列表、manager 注入的顾问只读查询与失效回调、manager 注入的存在性探针工厂、`catalog.sessionCapsOf`、`registry` 孤儿清理、`hub`）。
- `src/bridge/manager.ts`：持有 `sessionAdmin`；新增薄委托 `agentSessionCaps(agentId)`、`listAgentSessions(agentId, input)`、`deleteAgentSession(agentId, sessionId)`；新增 `setDshSessionExistsResolver(resolver?)` 与 `setAdvisorSessionHooks(hooks?)`（供 `src/index.ts` 接入 `AcpAdvisorBindingStore` / `AcpAdvisorService`），并在传给 `wireManagerServices` 的 host 闭包里暴露。
- `src/impl/dispatch.ts` · `AcpManager` 增加三个可选方法 `agentSessionCaps?(agentId)`、`listAgentSessions?(agentId, input)`、`deleteAgentSession?(agentId, sessionId)`；switch 新增：
  - `case 'agent/session-caps'`：`str(body, 'agentId', 64)`，方法缺席回 `unsupported`；
  - `case 'agent/session-list'`：`agentId`、`optionalStr(body, 'cwd', 4096)`（注意 `""` 会归一为 `undefined` 而非报 `bad_cwd`）、`optionalStr(body, 'cursor', 4096)`，以方法调用保持 receiver；
  - `case 'agent/session-delete'`：`agentId`、`str(body, 'sessionId', 256)`，以方法调用。
- `src/index.ts`：`wireDshSessionExistence()` 在 `apply` 时无条件接入 `manager.setDshSessionExistsResolver`（无需改 `inject` 顶层声明，回调内按需 `ctx.get`）；同步接入 `manager.setAdvisorSessionHooks(...)` 暴露 `bindingStore.inspectByAcpSessionId` 与 `advisor.invalidateByAcpSessionId`。

## 4. 浏览器端设计

### 4.1 Store（`src/client/store/session-admin.ts` + 薄接线）

- 新增 `NativeSessionsService`（名字与宿主 `SessionAdminService` 区分），host 接口沿用现有模式：`call`、`mutate`、`state`、`label`、`flashError`。
- `src/client/store/state.ts` · `UiState` 增加 `agentSessions: Record<string, AgentSessionsUiState>`（纯内存、不落盘），每项：
  ```ts
  interface AgentSessionsUiState {
    /** 旧宿主无端点 / 明确 unsupported 时为 false；缺省 = 宿主较新但本页尚未读过 */
    supported?: boolean
    caps?: AgentSessionCapsResult
    cwd: string
    items: NativeSessionItemView[]
    nextCursor?: string
    loaded: boolean
    loading: boolean
    loadingMore: boolean
    error?: string
    deletingSessionId?: string
    deleteError?: string
    notice?: string
  }
  ```
- `NativeSessionsService` 方法：
  - `loadCaps(agentId)`：调 `agent/session-caps`；错误码 `unsupported` / `unknown_endpoint` → 标 `supported: false`，其余错误写 `error`；成功写 `caps`、`cwd` 默认值（若当前无 cwd）。
  - `list(agentId, opts?: { cwd?: string; cursor?: string; reset?: boolean })`：`reset`（刷新/换 cwd）时清空 `items`/`nextCursor`/`error` 并递增 generation，且若此前存在旧 `UiState.notice` 一并清除；新 cwd 写入 state；`loading`/`loadingMore` 分开；翻页未显式传 `cursor` 时取 state 里的 `nextCursor`；请求成功按世代丢弃旧结果，按 `sessionId` 去重合并，过滤仍生效的 `deletedDuringList` id；`session_list_unsupported` 时把 caps 更新为 `{ canList: false }`。注意：**不要**在 `reset: true` 时无条件清空 `deletedDuringList`，应按世代/在途列表计数保留到先发请求落定后再清。
  - `deleteSession(agentId, sessionId)`：置 `deletingSessionId` 并清空 `deleteError`；调 `agent/session-delete`；成功后从 `items` 移除、记录到该 agent 的 `deletedDuringList`（有在途列表时生效）、清空 `deletingSessionId`，如 `cleanedOrphan` 写一条本地 notice；失败保留行并写 `deleteError` + `flashError`（`UiState.notice`）。同一 agent 正在删除时重复调用直接忽略。
  - `reset(agentId)`：递增该 agent 的 generation 并清空 `ui.agentSessions[agentId]`（防止在途请求在删除 agent 后写回）；不触发 RPC。
- `src/client/store/agent-admin.ts` · `AgentAdminHost` 新增 `resetAgentSessions(agentId)`（仿照 `invalidateSeatCatalog`），由 `AgentAdminService.deleteAgent` 调用，并在 `src/client/store.ts` 接入 `NativeSessionsService.reset`。
- `src/client/store.ts` 构造器里实例化并挂 `loadAgentSessionCaps` / `listAgentSessions` / `deleteAgentSession` 三个一行委托（注意 `store.ts` 有效行数已达 936，距 1000 硬限仅剩 64 行，逻辑全放新文件）。

### 4.2 设置页 UI（`src/client/panel/native-sessions-block.tsx`）

- 新组件 `NativeSessionsBlock`，props `{ acp, agentId, agentName, active }`：
  - `active` 变为 true 时调用 `loadAgentSessionCaps(agentId)`（纯内存、不 spawn；每次进入 tab 或重新展开行时刷新，避免别处聊天已初始化后仍停在旧的 `known: false`）。
  - 头部：标题「原生会话」+ 一行简短说明（约束 33）：「管理该 Agent 保存的会话；删除不会影响 DSH 对话。」
  - `supported === false`：显示一行「当前宿主版本不支持原生会话管理。」；`caps.known && !caps.canList`：显示「该 Agent 未声明 session/list 能力。」；两种情况都不显示列出/删除按钮。
  - `canList` 或 `known === false`：cwd 行（输入框 + 候选下拉：`caps.cwds`，默认填 `caps.defaultCwd ?? caps.cwds[0] ?? ''`；改动后清空上页结果）+ 主按钮「列出会话」/「刷新」（`known === false` 时文案可写「读取并列出」）。`loading` 时按钮 disabled 并显示 `aria-busy`。
  - 列表区：`loaded && items.length === 0` 的空状态；每行标题/sessionId（等宽用 `--ds-font-family-code`）/cwd/updatedAt；归属徽标按 `owner` 与 `hostSession` 显示；每行恒渲染一个删除按钮，`canDelete === false` 或 `item.deletable === false` 时置灰并仅在 hover `title` 说明原因（`canDelete === false` 提示未声明 `session/delete` 能力，否则按 `deleteBlockReason`）（`session_in_use` = 仍被 NTR 对话使用；`owner_present` = 对应 DSH 对话仍存在，先删除该对话；`owner_unverified` = 无法确认对应 DSH 对话是否已删除）。
  - 行内确认：确认条使用现有 `dwa-card` / `dwa-btn` 样式与宿主别名颜色 token（不引入硬编码色值，遵守约束 34），确认按钮 `aria-busy`，Escape 收起；确认文案简短且区分 `owner?.hostSession === 'absent'` 的残留清理场景（「同时清理已失效的本地残留记录」）。
  - 分页：`nextCursor !== undefined` 时显示「加载更多」，调 `listAgentSessions(agentId, { cwd })`（从 state 读 `nextCursor`，置 `loadingMore`），追加去重。
  - 所有可见文案都走 `acp.label(zh, en)`，并补全 `aria-label` / `role="status"` / `role="alert"`。
- `src/client/panel/agent-row.tsx` 集成：
  - `detailPage` 联合类型加 `'sessions'`；
  - 详情 tab 行在「模型 / 连接 / 登录 / 高级」旁增加「原生会话」按钮（仅 `configured` 显示，`aria-pressed` 同步）；
  - 包裹 `AgentDetails` 的 `<section className="dwa-subsection">` 隐藏条件改为 `hidden={detailPage === 'models' || detailPage === 'login' || detailPage === 'sessions'}`，避免「连接」表单和新页同时出现；
  - `AgentRow.handleTest` 的切换条件改为 `if (detailPage === 'models' || detailPage === 'login' || detailPage === 'sessions') setDetailPage('connection')`，否则在错误行停留在「原生会话」tab 时点「测试」看不到 `testResult`；
  - 增加 `<section className="dwa-subsection" hidden={detailPage !== 'sessions'}>` 挂载 `NativeSessionsBlock`（`active={active && open && detailPage === 'sessions'}`）；与现有 tab 一样保持挂载，切换不丢列表状态。

### 4.3 降级与竞态

- 旧宿主（无新端点）：`agent/session-caps` 回 `unsupported` / `unknown_endpoint` → 页面显示「当前宿主版本不支持」并隐藏操作；`src/impl/dispatch.ts` 的 `AcpManager` 可选方法也让旧浏览器/新宿主组合安全降级。
- 能力未知但实际支持：用户点「读取并列出」→ `agent/session-list` 走 probe 握手，成功后 caps 被 `noteSessionCapabilities` 刷新，响应里的 `canList`/`canDelete` 直接更新 UI；若不支持 → `session_list_unsupported` 并把 caps 标为 `canList: false`。
- 列表/删除竞态：宿主同 agent 串行；浏览器 generation + `deletedDuringList` 集合双保险；刷新/换 cwd 期间到达的旧响应直接丢弃；翻页响应只 append，不覆盖已删除行。
- 取消/卸载：panel 关闭或切换 agent 不取消宿主在途请求（请求有 30s 超时），但组件卸载后 store 的 generation 递增，迟到响应不再写入 UI 状态。

## 5. 改动文件清单

| 文件 | 改动 |
|---|---|
| `src/protocol/session-admin.ts`（新） | 新 payload/result/view 类型、清洗常量；经 `src/protocol.ts` 导出 |
| `src/impl/paths.ts` | 新增 `resolveSessionAdminCwd`（绝对路径/长度/realpath 规范化，不做 roots 限制） |
| `src/bridge/session-admin-ops.ts`（新） | `sanitizeSessionListResult`、`runListAgentSessions`、`runDeleteAgentSession` 纯逻辑与线调用 |
| `src/bridge/session-admin-service.ts`（新） | `SessionAdminService`：caps、list、delete、所有权、孤儿清理编排 |
| `src/bridge/agent-bridge.ts` | 构造器末尾 `onSessionCapabilities` 回调 + initialize 调用；两个薄方法 `listAgentSessions`/`deleteAgentSession`（`pendingProbes`/`touch`） |
| `src/bridge/agent-bridge-limits.ts` | 新增 `SESSION_ADMIN_TIMEOUT_MS` |
| `src/bridge/catalog-service.ts` | `sessionCaps` 内存缓存、`model-catalog.json` 持久化、`noteSessionCapabilities`/`sessionCapsOf`、`forgetAgent` 清理 |
| `src/bridge/types.ts` | `DshSessionExistsProbe` / `DshSessionExistsResolver` 与顾问只读/失效钩子类型 |
| `src/bridge/manager.ts` / `manager-wiring.ts` | `SessionAdminService` 接线、三个 manager 委托、`setDshSessionExistsResolver`、`setAdvisorSessionHooks` |
| `src/bridge/session-registry-service.ts` | `forgetConfirmedGoneAcpSession`（带 `!stillOwned` 守卫，只清已确认消失的对话）与 pick/route 清理 |
| `src/bridge/bridge-registry-service.ts` | `snapshotSessions()`（或等价查询）供归属扫描；`dropReleased` 清理协同（若需要薄 helper） |
| `src/bridge/advisor-acp-store.ts` / `advisor-acp-session.ts` / `advisor-acp.ts` / `advisor-service.ts` | `inspectByAcpSessionId`（文件损坏/读失败返回 `'unverified'`）；按 agent 侧 `acpSessionId` 的失效入口 `invalidateByAcpSessionId` / `dropByAcpSessionId`（复用 `settleStoreDelete` 记 tombstone）/ `deleteByAcpSessionId`；注意 `advisor-service.ts` 已达 979 eff（距硬限仅 21 行），只留薄委托 |
| `src/impl/dispatch.ts` | 三个新端点 case 与 `AcpManager` 可选方法 |
| `src/index.ts` | `wireDshSessionExistence()` 无条件挂载（按需 `ctx.get` 探测 `sessions` / `sessionQuery` / `sessionPersistence`）；接入 `manager.setAdvisorSessionHooks` |
| `src/client/store/state.ts` | `UiState.agentSessions` 类型与初始值 |
| `src/client/store/session-admin.ts`（新） | `NativeSessionsService`（caps/list/delete/reset/generation 与在途删除过滤保护） |
| `src/client/store/agent-admin.ts` | `AgentAdminHost.resetAgentSessions` 回调，`deleteAgent` 成功后调用 |
| `src/client/store.ts` | 实例化服务 + 三个薄门面方法 + `resetAgentSessions` 接线 |
| `src/client/panel/native-sessions-block.tsx`（新） | 原生会话页 UI（cwd、列表、翻页、归属、确认删除、降级） |
| `src/client/panel/agent-row.tsx` | 新 detail tab `sessions`、包裹 `AgentDetails` 的 `<section>` 隐藏条件、`handleTest` 切换条件 |
| `tests/mock-agent/session-admin.mjs`（新） + `tests/mock-agent.mjs` | 仿照现有分片结构放新开关逻辑：`MOCK_SESSION_LIST=1` / `MOCK_SESSION_DELETE=1`（声明 `sessionCapabilities.list/delete` 并处理 `session/list`、`session/delete`），可选的列表日志/游标/错误/挂起开关 |
| `tests/bridge/session-admin.spec.ts`（新） | 能力采集与持久化、list/delete 全链路、所有权、孤儿清理、超时与 probe 释放 |
| `tests/store/session-admin.spec.ts`（新） | 浏览器 store：caps 读取、分页去重、世代丢弃、删除成功移除、在途列表过滤、旧宿主降级 |
| `tests/panel/native-sessions.spec.tsx`（新） | 设置页 UI：tab 切换、能力未知/不支持、cwd、列表/翻页、归属徽标、确认删除、错误状态 |
| `tests/panel-fixture.ts` | `default:` 分支已返回 `unsupported`，仅需为新测试补充可配置响应 |
| `tests/bridge/harness.ts` | 必要时扩展 `createBridgeHarness` 支持自定义 def/env |
| `docs/README.md` | 已有本方案索引条目；实施时只更新状态 |
| `AGENTS/protocol.md` | 新端点/类型/错误码/能力缓存/所有权规则/超时说明 |
| `AGENTS/state.md` | `model-catalog.json` 的 `sessionCaps` 字段、孤儿清理语义 |
| `AGENTS/ui-panel.md` | 新 tab、文案、禁用规则、竞态保护、降级状态 |
| `AGENTS/architecture.md` | 服务清单/接线图补 `SessionAdminService`（如该文档列了服务边界） |
| `docs/acp-omniterm-backlog.md` | 把 `session/list` / `session/delete` 未接入条目改为已接入（注明第 1 条关于 `session/list` 能力 gate 的有意偏差，并修正过期 SDK 版本号 `1.9.0` → `1.4.0`） |

## 6. 实施步骤（每步可独立验证）

1. **协议与纯函数**：新增 `src/protocol/session-admin.ts`、`resolveSessionAdminCwd`、`sanitizeSessionListResult`；补 `tests/impl/paths.spec.ts` 与新纯函数单测。结果：类型通过，边界/截断/坏响应有测试。
2. **能力位采集与持久化**：`AgentBridge` 回调 + `ModelCatalogService` 的 `sessionCaps` 存取/清理；更新 mock agent 只在 `MOCK_SESSION_LIST/DELETE=1` 时声明能力位。验证：`model-catalog.json` 落盘/读回、`forgetAgent` 清除、旧缓存文件容错；已有测试不因默认 mock 改能力而变化。
3. **宿主线调用与超时**：`session-admin-ops.ts` + `AgentBridge` 两个薄方法（`pendingProbes += 1` 置于 `ensureReady()` 前、`Promise.race` 败者挂 `.catch(() => {})`）+ `touch` + 独立超时；单测挂起 agent、能力缺失、正常 list/delete、隔离 probe 立即 `stop` 与共享 `hosted === true` 连接保活。结果：能对 mock agent 发 `session/list` / `session/delete`，超时不误杀共享连接。
4. **归属扫描与宿主存在性**：`DshSessionExistsResolver`（单请求快照 + `sessionPersistence` 缺失守卫 + `stat` 回落）+ `src/index.ts` 无条件接线 + `SessionRegistryService.forgetConfirmedGoneAcpSession`（带 `!stillOwned` 与无行 `dropReleased`）+ 顾问绑定 `inspectByAcpSessionId`（fail-closed）与 `invalidateByAcpSessionId`；补归属矩阵与多引用合并单测。结果：live/parked-advisor/parked-present/parked-absent/parked-unknown/advisor-store-corrupt 分支各有确定结果。
5. **`SessionAdminService` + manager 接线**：实现 caps/list/delete 与 per-agent promise-chain 串行锁；在 `manager-wiring.ts` 组装、`manager.ts` 暴露委托与 setter。结果：纯桥接测试能执行三类调用并观察孤儿清理。
6. **RPC 端点**：`dispatch.ts` 三个 case 与 `AcpManager` 可选方法；`tests/impl/dispatch.spec.ts` 补校验（含 `cwd: ""` 归一为 `undefined`）/旧宿主 `unsupported`/方法 receiver 保留。结果：RPC 返回与错误码契约稳定。
7. **浏览器 store**：`session-admin.ts` 服务、`UiState.agentSessions`、`agent-admin.ts` 删除回调、`store.ts` 门面与接线；补 store 测试（含慢列表 + 删除竞态、删除 agent 后 generation 丢弃）。结果：UI 数据层可独立测试。
8. **设置页 UI**：`native-sessions-block.tsx` + `agent-row.tsx` tab / 隐藏条件 / `handleTest` 集成；补面板测试。结果：jsdom 下走通「打开 tab → 列会话 → 翻页 → 确认删除 → 移除行」。
9. **文档与全量验证**：同步更新 `AGENTS/*`、backlog、`docs/README.md` 状态；跑定向测试与 `npm run verify`；如条件允许，用真实支持 `session/list` + `session/delete` 的本地 agent 做一次人工验收（创建临时会话→列出→删除→确认 agent 侧消失）。

## 7. 测试计划

### 7.1 宿主 / 桥接（`tests/bridge/session-admin.spec.ts`）

- 能力位：mock agent 声明 list/delete → `initialize` 后 `agent/session-caps` 为 true 且 `model-catalog.json` 写入；停进程后仍从缓存读 true；重新以不支持能力的 mock 启动后刷新为 false；`deleteAgent` 清缓存且不复活；A1 单会话 agent 不会被强制覆盖为 false。
- 列表：`session/list` 只带 `cwd`/`cursor`，不出现 `session/new` / `session/load`（mock 记录请求日志）；默认 cwd（`resolveSessionAdminCwd`）、候选 cwds、非法 cwd（相对路径/超长）报 `bad_cwd`；分页 cursor 透传与 `nextCursor` 返回；坏条目被丢弃、不合法响应报 `session_list_failed`；能力缺失报 `session_list_unsupported`；多个 parked 会话时 `sessionQuery.listSessions()` 单次请求只调一次。
- 删除：能力缺失报 `session_delete_unsupported`；live 归属报 `session_in_use`；`parked` 顾问会话（`hidden: true` + 无 `dshSessionId`）报 `session_in_use`；parked + DSH 对话存在报 `session_in_use`；parked + absent 成功且清理 `chatSessions` / pick / route / `subagents` 并落盘；parked + unknown 报 `session_owner_unverified`；`sessionQuery` 缺 `sessionPersistence` 时不误判 `absent`（返回 `unknown` → `session_owner_unverified`）；`sessionPersistence.stat` 分支（对象 `present` / `undefined` `absent` / 抛错 `unknown`）；顾问绑定归属报 `session_in_use`、`advisor-bindings.json` 损坏/读失败报 `session_owner_unverified`；多引用合并优先级（`absent` + `live`/`present`/`unknown`）；无归属成功；agent 返回错误透传 `session_delete_failed`；无孤儿时不误清记录。
- 进程/超时：probe 调用结束 `pruneProbeBridge` 对隔离 probe 立即 `stop`；mock 挂起列表请求时在 `SESSION_ADMIN_TIMEOUT_MS` 后报 `session_admin_timeout`，共享 `hosted === true` 连接仍可服务其他会话且无 unhandled rejection；并发同 agent 两次删除串行（第二次看到 agent 的 not-found/错误）。
- 孤儿清理：只删 `dshSessionId` 被宿主存在性检查判为 `absent` 的行；仍有另一条非 `closed` 的 ACP 会话引用同一 DSH 对话时不清对话级 pick/route/subagents；仅剩 `closed` 行时不阻止清理；`dshSessionMap` 已无行但 bridge 仍有 `released` holder 时仍清掉。

### 7.2 浏览器 store（`tests/store/session-admin.spec.ts`）

- `loadCaps` 成功 / `unsupported` / `unknown_endpoint` 三种降级；列表重置/翻页/按 sessionId 去重；旧世代响应（切换 cwd 或刷新后）被丢弃；列表在途时删除成功，迟到响应不含被删行；`list(..., { reset: true })` 不抹掉先发在途列表的 `deletedDuringList`；删除 agent 触发 `reset` 并递增 generation 丢弃在途响应；删除失败保留行并写错误（重试时清除）；重复点击删除只发一次 RPC；`cleanedOrphan` 的提示。

### 7.3 面板 UI（`tests/panel/native-sessions.spec.tsx`）

- 已配置 agent 显示「原生会话」tab，未配置不显示；打开 tab 每次只发 `agent/session-caps`，不自动调 `agent/session-list`；能力未知时显示「读取并列出」；`known && !canList` 显示不支持；`canDelete=false` 时删除按钮置灰且 hover 给出原因；cwd 默认值与候选；渲染 title/sessionId/cwd/updatedAt/归属徽标；`deletable=false` 按钮禁用且 hover 给出原因；行内确认（确认→调 `agent/session-delete` 并移除行、取消不调 RPC、Escape 收起）；错误行在「原生会话」tab 点「测试」会切回「连接」页；翻页按钮带 cursor；加载/空/错误状态可访问；旧宿主 `supported=false` 显示降级文案。

### 7.4 既有回归

- 默认 mock agent 不声明 list/delete，现有 bridge/panel 测试应保持不变；如默认 fixture 遇到新端点，显式回 `unsupported` 并确认旧测试断言不变。

## 8. 验证命令

- 迭代期间：`npm run verify:fast`（`prepack` = 体积门禁 + 双端 build，含类型墙）。
- 定向测试：
  - `npx vitest run tests/impl/paths.spec.ts`
  - `npx vitest run tests/bridge/session-admin.spec.ts`
  - `npx vitest run tests/store/session-admin.spec.ts`
  - `npx vitest run tests/panel/native-sessions.spec.tsx`
  - `npx vitest run tests/panel/navigation.spec.ts tests/panel/editing.spec.ts`（既有面板导航/编辑回归）
- 逻辑改动收尾：`npm run verify`（`prepack` + 全量 `vitest run tests`，含 bridge 全链路）。
- 真实验收（可选但建议）：找一个声明 `session/list` + `session/delete` 的本地 agent，设置页列出会话 → 确认删除 → 重新列出确认消失；再验证归档/删除 DSH 对话前后的阻止/允许行为。

## 9. 风险、假设与未决项

1. **agent 实现差异**：`session/delete` 是软删还是硬删、删除后 `session/list` 是否立刻移除、是否要求活跃进程/登录状态，均取决于对端 agent。文案只承诺「从 Agent 会话列表移除」，错误原样透出；真实 agent 的列表分页形状需要在实施后用至少一个真实 agent 复核。
2. **陈旧列表竞态**：宿主同 agent 串行 + UI 世代与 `deletedDuringList` 过滤之后仍可能出现 agent 自身列表延迟更新的情况；若发生，用户点「刷新」为准，插件不伪造删除结果。
3. **宿主会话存在性 / 顾问缓存异常降级**：没有 `sessionQuery`（或 `sessionQuery` 在场但缺少 `sessionPersistence`）、`stat` 故障、或 `advisor-bindings.json` 读取/解析失败时，一律返回 `unknown` / `'unverified'`；此时受影响的原生会话拒绝删除（`session_owner_unverified`，fail-closed），不会误删仍在使用的会话。这是有意的降级。
4. **`cwd` 不校验允许根**：列表按用户输入的绝对路径查询 agent 侧数据，属于只读操作；不涉及插件文件读写。若未来要求只允许已见 cwd，可在 UI 层收窄候选，不影响宿主契约。
5. **probe 连接超时回收**：隔离的 probe 子进程在超时后 `finally` 释放 `pendingProbes`，由 `pruneProbeBridge` 立即 `stop`；普通共享 agent 的 `session/list` / `session/delete` 走共享连接，超时不杀连接（避免误杀活跃对话）——未托管真实会话（`hosted === false`）按 `probeIdleTimeoutMs`（5 分钟）回收，已托管（`hosted === true`）按 `idleTimeoutMs`（默认 30 分钟 / agent 覆盖 / `0` 永不）回收。极端卡死期间该 agent 的新管理请求可能继续超时，属可接受降级。
6. **本地清理不可回滚**：agent 侧删除成功后清理孤儿记录是不可逆的本地删除；仅对宿主已确认不存在的 DSH 对话执行，`unknown` 一律不清理。
7. **文件行数门禁**：`advisor-service.ts`（979 eff，剩 21）、`agent-bridge.ts`（964 eff，剩 36）、`store.ts`（936 eff，剩 64）、`manager.ts`（879 eff，剩 121）均已处于预警带（>850，硬限 1000），新增逻辑一律放新模块（`session-admin-ops.ts` / `session-admin-service.ts` / `client/store/session-admin.ts` / `advisor-acp*.ts` / `tests/mock-agent/session-admin.mjs`），原文件只留薄接线；不得抬基线或新增超限文件。
8. **文档同步**：实施时必须同提交更新 `AGENTS/protocol.md`、`AGENTS/state.md`、`AGENTS/ui-panel.md`，并按仓库规则不手改 `CHANGELOG.md` / `lib/`。

## 10. 本地兜底补充（已实施：agy 官方 CLI 删除 + CodeBuddy 磁盘列表/删除）

- **适用范围**：仅 `agy`（`isAntigravityCommand`）与 CodeBuddy（`isCodeBuddyCommand`）两个已核实存储格式的 flavor；其余 agent 仍严格按 ACP 能力位 gate。原生 ACP `session/list` / `session/delete` 一旦声明恒优先使用原生。
- **有效能力与来源字段**：`AgentSessionCapsResult` / `AgentSessionListResult` 的 `canList` / `canDelete` 表示有效能力，新增可选 `listSource: 'acp' | 'disk'` 与 `deleteSource: 'acp' | 'cli' | 'disk'`（缺省均视为 `'acp'`）。三个既有 RPC 端点与删除请求 payload 不变。
- **agy 删除兜底（`deleteSource: 'cli'`）**：agy 1.6.2 声明 `session/list` 但不声明 `session/delete`；单个会话散在 `conversations/<id>.db`(+WAL)、`brain/<id>/`、`annotations/<id>.pbtxt` 和含手动维护 FTS5 索引、无 SQL 触发器的共享库 `conversation_summaries.db`（且混有 `antigravity` IDE 行）。因此不手拆 SQL，调官方 `agy conversations clean <id>`（自带子代理级联、按 `app_data_dir` 隔离与跨进程活跃跳过）：
  - `conversations` 子命令不接受 `--gemini-dir` / `--app-data-dir`（那是 `agy acp` 专有 flag）也不吃 `ANTIGRAVITY_*` store env，只解析 `<userHome>/.gemini/antigravity-cli`。当 `agyStoreRoot(def, childEnv)` 经 `realpath` 后严格为 `<X>/.gemini/antigravity-cli` 布局时，将子进程 `USERPROFILE`（win32）/`HOME`（posix）设为 `X` 重定向到同一存储根；非该布局报 `session_delete_unsupported` 拒绝，绝不退而删默认库。
  - 参数 flag 恒在 `<id>` 前（Go `flag` 遇首个位置参数停止解析；sessionId 拒首字符 `-` 防 flag 注入）：先 `['conversations', 'clean', '--dry-run', sessionId]`（要求 exit 0 且缩进数据行含目标 id 列 token（拒从摘要散文子串假确认），非 0 提取 stderr 报错、老版本不支持子命令报 `session_delete_unsupported`），再 `['conversations', 'clean', '--yes', sessionId]`。
  - 退出码 0 不等于已删：用纯函数 `hasAgyCleanSkip` 检查非 0 计数（`\d+` 排除 `0`）的 `Skipped`/`Skipping` conversation 提示，并核 `conversations/<id>.db` 是否仍存在，任一命中即报 `session_in_use`（报错文案只陈述实际命中的事实）且不写孤儿清理；子进程 `USERPROFILE` 与 `HOME` 同时重定向。进程运行复用 `windowsShimLaunch` + `killProcessTree` + `trackAgentChild` + scratch cwd + 60s 超时与输出上限，env 走 `childEnv(process.env, def.env)`。
- **CodeBuddy 列表/删除兜底（`listSource: 'disk'` / `deleteSource: 'disk'`）**：codebuddy 2.191.6 的 ACP `initialize` 整个不广告 `sessionCapabilities`（内部 channel `session/delete` 未接到 ACP）。`list` 不需要 probe 握手直接只读扫盘，`caps.known: false` 时按钮也直接给「列出会话」：
  - 列表（`src/bridge/codebuddy-session-disk.ts`）：根目录 `<CODEBUDDY_CONFIG_DIR 或 ~/.codebuddy>/projects`（env 取子进程合并环境），遍历非 symlink 项目目录下 `.jsonl`（上限有界），按 mtime 新到旧读取前 64 KiB / 200 行提取 `cwd`、`ai-title`/`title` 与 `session-meta.sessionId`（与文件名不符则丢弃），用 `isUnderPath` 双向相等做 cwd 匹配（不手算 `projectKey` slug），至多返回 `SESSION_ADMIN_LIST_MAX` 条、无 `nextCursor`。
  - 删除对齐 CodeBuddy 自身 `SessionManager.removeAcrossProjects` 的文件删除集：`<id>.jsonl`（先原子改名 `<id>.delete-tombstone`、最后删 tombstone）、`<id>/` 目录树（`subagents/`、`tool-results/`）、可选 `<id>.meta.json`、`<id>.file-rollback.ndjson`；不动跨会话共享的 `file-history/`、全局 `history.jsonl` 与 PID 命名的心跳文件。同时删 `.delete-tombstone` 支持中断后重试收尾，但 `.jsonl` 与 `.delete-tombstone` 并存时拒绝删除。
  - 额外防线：`<configDir>/sessions/*.json` 心跳指向目标 `sessionId` 且 `process.kill(pid, 0)` 判活时拒绝 `session_in_use`（兜住外部终端正打开、NTR 没有本地归属记录的会话；全量扫描不按文件名截断，超 `CODEBUDDY_HEARTBEAT_FILES_MAX` 或 readdir/lstat 非 ENOENT 错误 fail-closed 报 `session_delete_failed`，核对 `hostname` 与数字文件名 pid，只忽略坏 JSON/死 pid）；删除前对**所有**命中的项目目录做完整预检（id 走 `nativeSessionFileIdOk` 白名单（首字符字母数字/下划线，其余字母数字/`_`/`.`/`-`，禁 `..` 与尾点，兼防 NTFS ADS 与 shell 元字符）、所有文件非 symlink 普通文件、`<id>/` 全树拒 symlink/特殊文件与超限条目、项目目录 realpath 必须是 `projects` 的直子级），全过才执行，执行时 unlink 前复核 `dev/ino/size/mtime`。
- **共用保护与 UI**：所有后端共用 `withAgentLock` 串行锁、锁内重算归属矩阵与 `describeNativeOwnership` 拦截（live / 顾问 / `owner_present` / `owner_unverified` 一律拒绝，兜底侧不因此放宽），成功后才执行孤儿记录清理与顾问绑定失效（失败回 `cleanedOrphan: false` + 一条 quiet `agent/notice`）。面板每行恒显「删除」按钮，有效 `canDelete: true` 且归属允许时可直接点；确认条按 `deleteSource` 如实说明走的是 Agent 协议、agy 官方命令还是直接删本地文件。
