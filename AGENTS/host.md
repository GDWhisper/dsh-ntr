# 宿主接线

本文是 [AGENTS.md](../AGENTS.md) 的展开层，覆盖与 DSH 宿主平面的接线点：`/acp` 通道、agent preset 声明、可选服务探测、模型层 abstain、宿主升级排查（§5，**宿主升级后先读这一节**）、优先视觉验证（§6，改 UI 要亲眼看渲染走这里）。

## 1. `/acp` 通道注册

`ctx.connection.rpc.handle('/acp', …)` 在 0.1.7-rc.x 桌面 composition 上**必然失败**。

- `.rpc` getter 经 Cordis traceable shadow 把路由 owner 绑回 Connection 服务自己的 ctx（composition 里 `inject` 只有 `credentials` / `webRuntime`）。
- effect 回调里的 `owner.webServer` 服务查找从那里重新扎根，跨 isolate 围栏即抛 `cannot get property "webServer" without inject`。
- 宿主半区整条 entry 不激活，所有 `POST /acp/*` 落到 frontend-static 的 GET-only fallback（**HTTP 405**）。浏览器端表现为 `transport failure for /acp/<endpoint>: HTTP 405`。

**正确做法**：走私有的 `register(owner, channel, handler)`（类型上不在 `HostConnectionHandle` 公开面，用 `ChannelRegisteringConnection` 结构类型 + typeof 探测），并**显式传插件自己的 ctx**（它声明了 `webServer`）。

- `register` 缺失时回落 `rpc.handle`（老 cordis 无围栏，两条路等价）。
- `register` 存在但**调用抛错**时同样回落（视同缺失）。
- 返回值不是 effect 需要的 disposer 时，**保留这次注册**并交一个空 disposer（此时再调 `rpc.handle` 会重复注册同一前缀）。
- 信封协议、鉴权围栏、404 / 415 语义仍全部由 Connection 自己的路由实现，不得手写 webServer 裸路由复制协议。

诊断路径：`transport failure … HTTP 405` ⇒ frontend-static fallback ⇒ `/acp` prefix 路由未注册 ⇒ 宿主日志 `dsh-ntr: cannot get property "webServer" without inject`。

### 1.1 `/api/acp/stream` SSE 路由

SSE **不走** `ctx.connection.fetch.register`，走 `ctx.webServer.register({ kind: 'exact', path: '/api/acp/stream', auth: 'required', resource })`（`src/sse-stream.ts` · `registerAcpSseRoute`）。

- **为什么**：宿主 `dsh-client-connection` 把 `/api` 注册成 webServer 的 **prefix** 路由，其 handler 先跑 `connection/request` 瀑布、再由 `bridge()` 把响应体读完才结算。fetch 路由（`ctx.connection.fetch.register`）都挂在这条前缀下，于是这条永不结束的 SSE 会一直占着一笔「在途请求」。桌面版安装更新前要 lock 宿主，lock 等的正是这批请求排空，而**能结束 SSE 的关窗口 / 断连排在 lock 返回之后**——互相等，10s 后报 `desktop update: task inspection timed out`（宿主 issue #51）。
- **exact 路由优先于 `/api` 前缀**（`WebServer.responderFor` 先查 exact 再查最长 prefix），请求因此根本进不了 `connection/request` 瀑布，不进那本账。
- `resource` 形态可用：`serveResource` → `writeResponse` 是 `body.getReader()` 边读边写、首块前 `flushHeaders()`，真 SSE 流式不被缓冲；`request.signal` 绑在连接关闭上，`closeAll()` 语义原样保留。
- `auth: 'required'` 与原 `/api` 前缀路由一致，不改鉴权语义。
- 宿主路由表拒绝这次注册（路径被占）时**回落** `connection.fetch.register` 并 `ctx.logger.warn` 明说——面板不能因为路由冲突一起死，但回落后桌面更新排空又会等这条流。
- 卸载只删路由、不关已打开的响应流：effect disposer 里必须 `closeAll()`，否则热重载后旧流一直发 `: keepalive`，把未刷新的窗口钉在假绿灯上（见 [permissions.md](./permissions.md)）。

## 2. agent preset 声明

NTR 模式的存在形式只有一种：本包 `package.json` 的 `dsh.bundle.patch` 列出的 patch 里那条 `preset-<id>` 声明（当前为 `presets/acp/acp.patch.yml` 的 `preset-acp` 行），内容为 `name: '@deepseek-ai/dsh-agent-preset'` + `config.{id,name,description,order,plugins}`。

- **载体**：**严禁**再往 `$DSH_HOME/.agent-presets/<id>/` 复制 `preset.yml` / `agent.cordis.yml` 或任何别的文件。那个目录没有任何读取方，复制进去既不进 roster，也不证明模式可用。**严禁**新增「安装 / 修复 preset」的配置项或按钮。
- **解析基准**：`config.plugins` 的插件名按**声明者 Loader 的解析基准**（profile 目录）解析。相对路径（`./acp-guard.mjs`）会落到 profile 目录里不存在的文件上，导致整条声明激活失败、模式从选择器消失。随包的本地插件只能经**包名子路径**引用（`dsh-ntr/acp-guard` ← `package.json` `exports` 映射到 `presets/acp/acp-guard.mjs`）。`patch.insert` 顶层与 group 行才会被 app-boot 的 `anchorInsertedPluginNames` 改写成 patch 文件旁的绝对路径。
- **状态**：面板读**宿主 roster**（`ctx.agentPresets.list()` 的 `preset-acp` 行，`acpPresetStatusFromRoster` 折叠，激活失败时原样显示 `broken`）；服务缺席时 `preset/status` 答 `null` 让面板整块隐藏。`preset/install` 已随旧机制删除——`preset/status` 只读，且**严禁**在插件自己的 `apply()` 里调 `list()`（registry 审计要等 Host 树 settle，会等在自己身上）。

历史：0.1.7-rc.1 起 preset 改为 bundle patch 声明，旧的目录 roster 被移除。这次升级曾让 NTR 模式的 chip 直接消失，因为插件还在往旧目录复制文件、并按目录存在与否报告「已安装」。见 [acp-mode.md §2](../docs/acp-mode.md)。

## 3. 可选宿主服务的探测

`src/index.ts` 的 `export const inject` **只能**列插件真正依赖的服务。以下服务严禁写进去（缺服务会让插件整体加载失败），只能 `ctx.get` + `ctx.inject([...], …)` 后补注册：

- `sandboxPolicy` / `sessions` —— 工作区根解析（`wireWorkspace` 注入 `BridgeManager.setSessionWorkspaceResolver`，解析结果只有 `{ workspaceRoot }`，不含任何 mode / approval 语义）
- `sessions.append` / `subagent/catalog` —— detached ACP worker 的外部子代理目录事实（`wireSubagentCatalog` → `appendExternalSubagentCatalog`）：只写 `mode: 'external'`，无子会话 / activity / continuation；宿主没有该事件时 `append` 抛错即静默跳过。它写进宿主 session log，不落 `~/.dsh/dsh-ntr/`。
- `agentPresets` —— preset roster（`wirePresetRoster`）
- `agents` —— idle background drain 唤醒与 local busy 替换的 Agent 寻址：`ctx.get('agents').list()` 按 `agent.session.id` 找到该聊天的 agent，调用 `agent.followup(...)` 注入隐藏唤醒消息；宿主没有该注册表或 `list` / `followup` 缺失时退回「drain 只进 transcript」。`agents.get(id)` 供 `SubagentRouteBinder` 校验 `agent/created` 的 exact instance，也供 busy 替换按 childId/senderSessionId 取 exact child/sender；child 的 `inbox.nextTurn` / `nextStep` 定位同一条 messageId，`inbox.remove` 后 `send(message,'next-turn',true)` 重发已接受消息。不创建 Agent、不写 catalog/record，与审批无关（见下方「宿主审批服务不再是协作方」说明）。
- `subagents` —— 原生子代理接缝（`probeSubagents` 结构化探针：`registerProvider` + `startActivation` 双在才认）：在场时注册 `acp` 与 `acp-local` provider（`wireSubagentProvider`，effect 作用域 disposer，先于工具首次 sync）并让 `acp_delegate` 走 native 异步壳；`continuable:true` 还需 `sessionPersistence` + `sessionQuery`，缺失则明示回落 external。local binder/policy/lifecycle 只读宿主 descriptor/catalog，不写第二份事实；busy 替换在 accepted inbox 后以 user 或 exact ancestor authority 调 `subagents.interrupt`，宿主 keepInbox，再由插件移除并重发同一条消息；`AcpChildTurnWatchdog` 只在 local child 的 NTR prompt 在飞期间补 live 静默窗与 24h 绝对预算，不用于 busy 替换。缺席回落 legacy 同步壳（行为不变，描述文案两壳同步改写）。迟到经 `ctx.inject(['subagents'])` 重判壳位与 provider。宿主 0.2.2-rc.5+（`@deepseek-ai/dsh-subagent`），契约与裁决见 [architecture.md §5](./architecture.md)。
- 浏览器侧 `sessions` —— 经 `service<T>(name)` 在调用点惰性解析（见 [ui.md](./ui.md)）

服务缺失必须是**可用性下降**，不是加载失败；可选服务迟到时由 `ctx.inject` 补挂，不得让插件整体不激活。

**宿主审批服务不再是协作方**：权限询问全部走插件自己的 `PermissionLedger` 管线，`approval` 不再被探测或调用（`agents` 只服务于 §3 的 idle-drain 唤醒，与审批无关）；宿主的审批策略（`ask` / `never`）不再作用于 ACP 询问，`approval/asked|decided` 也不再为 ACP 询问写入（接受的取舍）。见 [permissions.md](./permissions.md)。

## 4. 模型层隔离与被动接缝

插件主动面上仍不读 `modelDirectories`、不走 `session/selectModel`、不写全局默认模型。`session/chat-bind` 等 RPC 只写插件自己的映射；guard 在唤醒前用 `agent.model.select()` 把绑定记成该会话的模型选择（宿主 0.2.2+ 的 step preparation 会先固定路由），老宿主才用 `agent/request` waterfall 改写（见 [architecture.md §3](./architecture.md)）。

- `AcpLlmAdapter.listModels('acp')` 默认返回空数组；只有显式勾选 `nativeVisible` 的 agent 才把 `exposedModels` 过滤后的变体广告到宿主全局目录（advisory，路由从不读它；目录变化由 `src/index.ts` 发出 `llm/models-updated('acp')`），ACP 自己的模型面依旧走 `agent/catalog`（见 [state.md §4 / §5](./state.md)）。
- 宿主的 `session/select-model` 顺带调用 `ctx.agentDefaultModel.saveSelection()`，由 `src/agent-default-model.ts`（`dsh-ntr/agent-default-model`）在 `provider === 'acp'` 时拦截为 no-op（见 [architecture.md §6](./architecture.md)）。
- 已退役的默认模型守卫、路由强制、目录重试机制不要带回来，见 [retired.md](./retired.md)。

## 5. 宿主升级排查

**何时读**：DSH 升级后 NTR 报错或表现异常。只读这一节，按症状表定位后再翻对应文档；不要先通读 architecture。

**冒烟顺序**：`npm run verify` 排除自身回归 → 确认宿主版本（桌面版看 `resources/app.asar` 内 `dsh/package.json`，CLI 跑 `dsh --version`）→ 新建会话选 NTR（roster 有 `acp`、composer 出现 ACP 底座）→ 选 agent 发「只回复 ok」→ 确认 NTR 面有实时数据（transcript 增量 / 审批卡）→ 再切一次模型并触发一个工具调用。

**版本分叉**：有 `agent.model.select` 的宿主（0.2.2+）在 step preparation 前固定路由，guard 用 `agent.model.select()` 写入；没有的宿主（0.2.1-）继续走 `agent/request` 改写。排查先看这一条属于哪边。

**类型墙同步流程（宿主升级时）**：全部 `@deepseek-ai/dsh-*` devDep（client/host 家族与 subagent 家族一起）精确锁**同一个宿主版本**，版本只写在 `package.json`——当前是 `0.4.0-rc.1`，配 `@deepseek-ai/cordis` `4.3.0` 与 `cordis-plugin-group` / `cordis-plugin-include` / `cordis-plugin-loader` `1.3.0`。原生子代理接缝的类型来自其中的 `dsh-subagent` / `dsh-llm` / `dsh-session` / `dsh-agent`；Phase 1 的真实 stdio + SubagentRuntime/Team 测试另精确锁同版 `dsh-agent-loop` / `dsh-agent-loop-testkit` / `dsh-session-persistence` / `dsh-session-persistence-jsonl` / `dsh-session-query` / `dsh-session-projection` / `dsh-agent-team` / `dsh-tool-subagent-control` 及其服务图 peer。仓 `.npmrc` 设 `legacy-peer-deps=true`：exact-pin 的 peer 树互相冲突，而插件 Node 侧除 `src/bridge/advisor-record.ts` · `loadSessionStore` 的受控动态 `import`（带 `.catch` 回落）外零静态运行时 value import、浏览器侧对宿主包的 value import 仅限 external（运行时由宿主 ctx / 模块表提供），故 peer 解析可安全忽略（与宿主 profile 的 pnpm `autoInstallPeers=false` 同姿态）。**升级宿主必须同步 bump 这些精确版本并复核 peer 树**（typecheck 会报断链）；npm 自动 peer 安装在 legacy-peer-deps 下失效，直接引用到的类型包与**测试服务图在运行时真实 import 的 peer**（含测试库的 peer，如 `@testing-library/dom`）必须显式补 devDep，不能指望自动装上——`0.3.0-rc.1` 这一轮补的是 `dsh-session-data` / `dsh-session-store` / `dsh-working-directory-context` / `dsh-ptc-runtime`，`0.4.0-rc.1` 另显式补 `dsh-timeout`（`dsh-session-persistence` 的精确 peer，不依赖 `dsh-llm` 传递 `dependencies` 兜底）。注意 `npm run typecheck` 与 `tsconfig.json` 只含 `src`、**不含 `tests/`**（vitest 也只转译不查类型），评估升级要另跑 `npm run build` 与全量 vitest，必要时用临时独立 tsconfig 联合查 `src`+`tests` 比对升级前后新增报错。另：`@deepseek-ai/dsh-agent-loop-testkit` 预发布版在 npmmirror 上可能滞后未同步，装依赖要显式走 `--registry=https://registry.npmjs.org/`。

### 5.1 植入点（宿主契约面）

| # | 植入点 | 依赖的宿主契约 | 我们这一侧 |
|---|---|---|---|
| 1 | bundle patch / preset | `dsh.bundle.patch`；`@deepseek-ai/dsh-agent-preset` 的 `config.{id,name,description,order,plugins}`；`persona` 的 `complete` / `includeRuntimeContext`；插件名按 profile 基准解析 | `package.json`、`presets/acp/acp.patch.yml` |
| 2 | Cordis 入口与服务 | 具名 `name` / `inject` / `apply`；`ctx.connection.register(owner, '/acp', …)`；SSE 走 `ctx.webServer.register({ kind: 'exact', path: '/api/acp/stream', auth: 'required', resource })`（**不是** `ctx.connection.fetch.register`，见 §1.1）；可选服务 `ctx.get` / `ctx.inject` | `src/index.ts` |
| 3 | LLM adapter | `ctx.llm.registerAdapter(['acp'], …)`；`LlmAdapter` 的 `providerInfo` / `providerRetryPolicy` / `imageRequestPricing` / `imageRequestTarget` / `listModels` / `resolveModel` / `prepareCall` / `stream`（前三个在注册 / 计费路径被无条件调用；`imageRequestTarget` 被 `LlmRuntime` 无回退直调，默认返回原图宽高与 `maxImageBytes` / `imageTargetBytes = image.bytes`）；`GenerateOptions`（`sessionId` / `messages` / `model` / `purpose` / `signal`）；`StreamChunk` 词表 | `src/bridge/adapter.ts` · `AcpLlmAdapter`；`src/bridge/manager.ts` · `streamPrompt` |
| 4 | 路由与步进 seam | `agent.model.select/current`；`agent/inbox/inserted` / `claimed` 与 `preStep` 取路由的先后；`agent/request` waterfall（仅老宿主）；`agent/pre-step` 的 decision 形状与 waterfall 顺序；**`decision.messages` 只是本步 inbox 认领 + loop 自己的 runtime-context 投影，不是请求消息**（adapter 拿到的 `GenerateOptions.messages` 来自 `session.deriveMessages()`，即整份 transcript）；工具结果**不进** next-step inbox（loop 只 stage 工具自己的 `additionalContexts`）；`step()` 无条件追加自己那份 runtime-context 投影，闸门剥不掉它，只能决定它的位置 | `presets/acp/acp-guard.mjs` · `selectBoundRoute` / 闸门 / 改写 |
| 5 | 工具卡执行 | `tools/execute` 的 `{ name, agent, callId }`；`ctx.tools.get(name, agent)` / `register(def, { when })` / `resolve`；`message.source.kind === 'tool'` 与 `callId`。**0.3.0 registry plane**：`register` 只收 `tool`（`{ when }` 被静默忽略）、没有 `resolve`，`get` / `getAll` 经选定根注册表读（未选定时抛 `ToolRegistryUnavailableError`），`include(source)` / `restrict({ deny })`（`deny` 接受尚不存在的名字）/ `ToolStep.capture` 在步前冻结声明、`ToolStep.declares` 按身份比对；插件按 `src/bridge/tools-plane.ts` · `isRegistryToolsPlane`（`include` 在场、`resolve` 缺席）分叉 | `presets/acp/acp-guard.mjs`；`src/bridge/virtual-tool-registration.ts`；`src/bridge/tools-plane.ts` |
| 6 | 会话与工作区事实 | `agent-preset/selected` 事件；`sessions.get` 的 `events`；`sessionPersistence.open` 的 `header`（冷会话 preset）；`agentPresets.list`；`sandboxPolicy.resolve({ session })` 的 `workspaceRoot` / `additionalWritableRoots`（0.4.0 多目录）；`workspaceRegistry.list()`（回退 `workspace`） | `src/index.ts` · `wireWorkspace` / `wireAcpMode` / `wirePresetRoster`；`src/reload-status.ts` · `readPluginReloadStatus`；`src/impl.ts` · `sessionAgentPreset` |
| 7 | 浏览器槽位与宿主原语 | `conversation.input.model` / `left` / `overlay` / `dock`、`conversation.view`、`conversation.composer.dock`（`activity` 的 `useChat` 在 0.4.0 已删，仅存在时透传）、`conversation.chat.assistant-actions`（`message.branch` 含俄语 0.4.0 新旧 `aria-label`）、`shell.overlay`；projection `agentPreset`；`ctx.slots.inject` / `entriesOfSlot` / `uiSession.adapter.current`；`sessions.fork` 与 `remote.$on('agent-preset/selected')` | `src/client/` |
| 8 | 插件管理 / 更新 | `pluginManager.listBundles()` / `registries()` / `installBundle()`；packument | `src/update.ts` |
| 9 | 子代理目录投影 | `conversation.session.header.actions` 的 list 条目 id `subagent-catalog`（宿主组件 + `inject` 的 `openChild` / `openChildAside` / `refreshProjection` + `locale` / `order`）；`useSessions(s => s.projectionsBySession)` → `[sessionId].values.subagentCatalog`（数组，每行 `{ id, createdAt?, label?, mode: 'external' }`）；`useSessionStatus` 原样透传。**0.3.0**：头部 `subagent-catalog` 条目已删，子智能体改由 Session 侧栏的 `ctx.sessionPanelActivities.register({ id, title, order, observe })` 上报——id 重复即抛；item 为 `{ id, status（running / attention / waiting / done / failed / canceled / inactive）, text, time?, action?（`expand` 或 `goto`）, details? }`；`observe` 返回 `{ getSnapshot, subscribe }`，宿主按值比对列表、`action.onClick` 按身份比对；空活动不渲染；宿主自己的 `subagents` 活动把 `mode: 'external'` 行写死成静态 `inactive`、无 action | `src/client/subagent-activity.tsx` · `createSubagentCatalogClaim` / `SubagentCatalogOccupant`；`src/client/subagent-panel.tsx` · `readSubagentCatalogProjection` / `OwnSubagentCatalog` / `SubagentDetailDialog`；`src/client/subagent-session-activity.ts` · `createSubagentSessionActivity` / `installSubagentSessionActivity` / `subagentActivityItems` / `subagentActivityStatus` |
| 10 | 持久消息来源（V4） | `dsh-session-persistence-jsonl` 的 `assertV4MessageSources`：解释性消息槽要求 `source.kind` 非空且不是 `plugin`（旧 V3 `plugin` 只在迁移时改写成 `plugin:<name>`）；`form: 'notice'` 的 `summary` 是宿主上下文行的一行摘要，缺失时界面退回 opaque 字段列表 | `src/bridge/manager.ts` · `wakeChatWithBackgroundReport`；`src/bridge/registries.ts` · `BACKGROUND_REPORT_SOURCE` / `BACKGROUND_REPORT_FORM`；`presets/acp/acp-guard.mjs` · `isBackgroundWake` |
| 11 | 归档释放 | `workspace/session-activity` waterfall（`{ sessionId }`，listener 调 `next()` 并返回 `SessionActivity[]`）；`workspace/session-stop` parallel（0.4.0 起载荷 `{ sessionIds }` 含归档单 id 与永久删除整集，0.3.0 为 `{ sessionId }`）；`domain/changed` 的 `workspace` 领域全局写入（`table === ''`、`key === ''`、`value.archivedSessionIds`） | `src/index.ts` · archive release 接线；`src/archive-release.ts` · `sessionStopIdsOf`；`src/bridge/manager.ts` · `archiveActivityFacts` / `cancelArchivedSession` / `releaseArchivedSession` |
| 12 | 原生子代理接缝 | `ctx.subagents.registerProvider(provider)` / `startActivation(spec)`；continuable 声明两代：`0.2.2` 是 `SubagentProvider.prepareContinuable({cwd,sessionId,parent,signal})`（只返回 fresh creation data，local 为 `{}`），`0.3.0` 是 `readonly continuable?: true`（既无 `start` 又缺它时 `registerProvider` 抛 `UNSUPPORTED_CAPABILITY`）；首轮任务 `0.3.0` 经 `createAgentMessage` 以 `agent-message` 送达（带 `Agent <sender> sent a message: ` 前缀，parent 投递再追加结果投递指引）；`agent/created`（serial、宿主 await、早于首 prompt）读 child-owned descriptor；`subagent/start|end` 带 runId/parentSessionId；`tools/pre-execute` 只在 busy local turn 不可替换时 deny `turn_in_flight`，与正式 send 仍非原子；`agent/inbox/inserted` 在 exact child + source（`user`/`agent-message`）后触发替换；`subagents.interrupt(targetSessionId,{kind:'user'}|{kind:'ancestor',agent})` 保持 inbox；`agents.get(id)` 取 exact child/sender，child `inbox.nextTurn` / `nextStep` / `remove` 与 `send(message,'next-turn',true)` 重发同一条已接受消息；`sessionQuery.observeSession` 读 descriptor；`delivery:'parent'` 结算通知先于 `activation.result`；共享每根 8 容量槽；类型/测试运行时 devDep 锁 §5 当前类型墙版本 | `src/index.ts` · `probeSubagents` / `wireSubagentProvider`；`src/bridge/delegate-provider.ts` · `AcpSubagentProvider` / `acpDelegateActivationExecute`；`acp-local-provider.ts` · `AcpLocalSubagentProvider`；`subagent-route-binder.ts` / `delegate-policy.ts` / `acp-child-lifecycle.ts` / `agent-message-forward.ts` / `local-child-reprompt.ts`；`src/impl/local-reprompt.ts` |

非宿主面：ACP 协议与 `session/update` 词表在 `@agentclientprotocol/sdk`，升级依赖时看 SDK 类型，不走本表。

### 5.2 症状 → 先查

| 症状 | 先查 | 高发原因 |
|---|---|---|
| 首轮报 `agent/request proposed … after step preparation fixed …` | 宿主 `dsh-agent-loop` 的 `preStep` / `prepareRequest`；guard 的 `fixesRouteBeforeRequest` / `selectBoundRoute` | 路由固定得更早，或选择 API / 写入时点改名 |
| NTR 模式从选择器消失 / roster 行带 `broken` 诊断 | preset 行 schema、`persona` 字段、插件名解析 | preset config 改名、包名子路径不再可解析 |
| 所有 `POST /acp/*` 返 405 | `connection.register` 探测 | 入口 / 围栏变化，回落到 `rpc.handle` 也失败 |
| 实时面全静默（transcript 不增量、审批卡 / 释放与限流横幅不出现，但 RPC 可用） | `ctx.webServer.register` 的 exact 路由与 SSE 响应形态（§1.1） | 路由表或流式响应契约变化 |
| 桌面版「安装更新并重启」报 `desktop update: task inspection timed out` | SSE 是否被挂回 `/api` 前缀路由（`ctx.connection.fetch.register`） | 常驻 `/api` 请求被桌面版的更新 lock 当成在途请求排空，而结束它的关窗口排在 lock 之后（宿主 issue #51） |
| 启动即报 adapter 无效 / NTR 完全没有服务 | `LlmAdapter` 注册期成员（`providerInfo`、`providerRetryPolicy`） | 注册期必调成员新增或改名 |
| NTR 会话被宿主模型回答（没进 ACP） | `agent.model.select` 是否存在；`inbox/inserted` / `claimed` 是否仍早于路由读取 | 选择写入没生效，路由落到部署默认 |
| 回合以 `blocked` 收尾 / 工具续跑断 | 宿主 `turn()` 里 `preStep` 的 `reject` 分支（`blocked` 记在 `step/start` **之前**：日志里没有第二个 `step/start` 就是这条路）；guard 闸门的保留白名单 | 闸门把宿主新增的注入种类当成「外来批次」拒了——0.3.8 之前是 `runtime-context`，0.3.9 之前是 `dsh-mnemon`；改成白名单后不再依赖种类清单 |
| 工具卡输出永远是 `ran inside the ACP agent process` 占位符 | `recordAcpToolOutput` 的空记录、`waitForToolOutput` 的短路条件、ACP `tool_call_update.status` 词表 | 公告帧先落一条空记录，等待被空串立刻解除；agent 从不发终态 status 时会挂到 turn settle 才解除 |
| 后台任务完成唤醒主聊天时整轮失败 `format v4 message requires a producer-owned source kind` | `dsh-session-persistence-jsonl` 的 `assertV4MessageSources`（内部 `source()` 校验）；`dsh-session-format-v3-to-v4` 的 source 转换；`BACKGROUND_REPORT_SOURCE` | V4 拒绝 `source.kind: 'plugin'`（只属于旧日志迁移），新消息必须用生产者自己的 kind（`dsh-ntr`）；`notice` 还必须带 `summary` |
| NTR 对话里出现宿主注入（项目指令 / 记忆召回 / model changed） | `agent/pre-step` decision 形状、`message.source.kind` 常量 | 闸门 fail-open；runtime-context 那一条剥不掉（`step()` 自己会追加） |
| 模型底座 / 座位 / 选择器消失或露出原生控件 | 槽位名（含 `conversation.input.overlay`）、`entriesOfSlot`、projection key | 客户端槽位或投影改名 |
| 子代理面板退回宿主 trigger / 控制台出现 `subagent catalog:` fail-open 行 | `subagentCatalog` 投影与 `useSessions` 形状；`subagent-panel.tsx` 的 `readSubagentCatalogProjection` / `subagent-activity.tsx` 的 `SubagentCatalogOccupant` | 插槽条目 / id / projection key 改名，出现非 `external` 行或行形状变化 |
| 子代理 trigger 点了没反应 / 下拉「出现」但完全看不见 | 宿主 `ConversationRoot` 的 `titleRow` / `titleCluster` 是否带 `container-type` / `mask-image` / `overflow: clip`；`subagent-panel.tsx` 的下拉是否仍 portal 到 `document.body` | 0.2.2-rc.1 的标题行建立布局包含（fixed 改锚）、标题容器带遮罩（0.2.1-rc.5 都无），留在容器内的下拉被整块抹掉；宿主自己的目录菜单同样 portal |
| 审批卡 / 释放横幅不出现 | `conversation.input.dock`、`session/update` 折叠 | dock 槽位或事件形状变化 |
| 归档 NTR 会话后进程仍驻留、设置页状态不掉 | `ctx.on('workspace/session-activity')` / `workspace/session-stop` / `domain/changed` 是否收到；`releaseArchivedSession` 的返回 | 宿主把归档写入换到别的领域或事件，或该宿主没有这些事件（fail-open：归档照常，仅不释放）；agent 不支持 `loadSession` 时按设计保留进程 |
| 内置更新不可用 | `pluginManager` 方法面 | 服务或方法签名变化 |
| `acp_delegate` 报 `NO_PROVIDER`（宿主 HMR / 接缝替换后） | `src/index.ts` · `wireSubagentProvider` 的 `providerDisposer` 标志 | 接缝被宿主 HMR 替换后旧注册随旧服务消失，但插件 fiber 未拆除、标志不重置，重判被挡 → 新服务无 provider。明示错误、无悬空、失败安全；本分支暂缓重注册（[计划 §11](../docs/plan/acp-delegate-native-subagent.md)），重载插件即恢复 |
| 保留名工具卡首现 `unknown tool` +「已添加工具」成对（旧版按不同工具名刷屏；现在只剩回落路径、PTC 模式与升级前已存活的会话可能看到） | guard 是否在挂载时把保留名预注册进 preset 这一代的 scope（0.3.0：根注册表未选定时 `tools.get` 会抛，预注册保持未完成、等 `tools/change` 重试）；`AcpVirtualToolRegistration` 在 `0.2.2+`（`tools.resolve` 在场）是否以 `{ when: admitsAcpVirtualTool }` 全局注册、0.3.0 是否 `tools.include` 了按 Agent 准入的源；宿主 pre-step 是否冻结 `ResolvedToolSet`（`ctx.tools.resolve()` 快照，新宿主）/ `ToolStep.capture`（0.3.0）vs `tools/execute` 里实时解析（0.2.1-rc.5 无快照） | 挂载早于本会话首份请求头时 schema 已进请求头，不再有首现噪音；标准模式选中 `nativeVisible` ACP 模型亦由全局 `{ when }` 注册（0.3.0 由准入源）放行（非 ACP 步不放行）；只有老宿主（无 `tools.resolve`）或挂载注册失败回落执行阶段惰性注册时才复现（PTC 模式因 `PtcExecutor` 拒绝直接非 `run_code` 调用仍不可用）。guard 撞真实工具仍 fail-closed（`tools.get` 命中即返错、不 `return next()`） |
| Auto 权限档下每个 ACP 工具卡都失败（红色错误），宿主日志出现 `auto-review` 的模型调用 / 辅助调用拒绝 | guard 挂载预注册是否让 schema 进了请求头；Auto 的自动审查要调会话模型判风险；adapter 的 `purpose` 闸门与匿名辅助调用拒绝 | 挂载预注册后 schema 闸门能过，但 Auto 的宿主实验性自动审查还要调用会话模型判风险，而 NTR 会话的模型是外部 ACP agent。插件不能把宿主这段内部提示转发给 agent：adapter 在 `purpose` 闸门之后、建 ACP 会话之前拒收既无 `purpose` 也无 `sessionId` 的匿名辅助调用（0.2.2 的 `purpose: "auto-review"` 由既有闸门拒成 `unsupported_purpose`），审查得不出结论，宿主拒绝每一张卡；agent 自己的执行继续。**不是插件能修好的**——指引是改用非 Auto 权限档 |
| 日志反复出现 `acp_delegate: force mask failed for agent …: Cannot read properties of undefined (reading 'ctx')`，force 档下原生委派工具未被遮蔽 | `AcpDelegateForceMask.maskAgent` 调 `agent.ctx.tools.restrict` / `get` 时是否保留了 `tools` 接收者 | `agent.ctx.tools` 是 Cordis traceable 代理，方法经 `this` 读 use-site ctx；解绑后裸调（`const f = tools.restrict; f(...)`）`this` 为 `undefined`，宿主 `restrict()` 读 `this.ctx` 抛错；旧平面的 `get` 被解绑则抛错被吞、交集恒空、静默跳过 |
| 俄语界面 NTR 会话露出宿主分支图标或自绘分支键长期禁用 | `src/client/branch-action.tsx` · `HOST_BRANCH_LABELS` 与 `src/client/acp-style.ts` 的 `aria-label` 选择器是否同步 | DSH 0.4.0 将俄语 `message.branch` 文案从 `Перейти к новому разговору` 改为 `Ответвить в новый диалог`；两侧需同时保留新旧值兼容多代宿主 |
| 升级后页面刷新一直停在等待态，或 `plugin/reload-status` 恒报 `complete: false` | `src/reload-status.ts` · `readPluginReloadStatus` 探测的服务名是否为 `workspaceRegistry` | `@deepseek-ai/dsh-workspace` 注册的服务键是 `workspaceRegistry`（而非 `workspace`）；需优先读 `workspaceRegistry` 且核实 `typeof list === 'function'`，旧键仅作回退 |
| 多目录工作区的附加目录内 ACP 文件读写或 `acp_delegate` 显式 `cwd` 报越界拒绝 | `src/index.ts` · `wireWorkspace` 是否读取 `sandboxPolicy.resolve({ session }).additionalWritableRoots`，以及会话是否已进入下一轮 `step === 1` | 宿主 `session-environment` 在新回合 `agent/pre-step`（`step === 1`）把工作区目录注册进 `sandboxPolicy`；插件主对话 `guardBridgeFsPath` 与 `AcpDelegateService.resolve` 复用 `SessionWorkspaceResolver.additionalRoots` |
| 「停止并归档」后 ACP 回合不取消、永久删除后 agent 进程仍继续跑 | `src/index.ts` archive release 的 `workspace/session-stop` 监听与 `src/archive-release.ts` · `sessionStopIdsOf` | 0.4.0 起载荷从 `{ sessionId }` 改为 `{ sessionIds }`（删除为整棵集合一次派发）；旧解析读不到 `sessionId` 静默 return |
| NTR 助理列表会话丢失 `workspaceId` / `workspaceTitle`、工作区选项为空或派发任务缺 `cwd` | `src/bridge/assistant-aggregator.ts` · `AssistantAggregator.buildWorkspaceLookup` / `workspaceMainDirectory`；`src/assistant-host.ts` · `readWorkspaces` | 0.4.0 的 `WorkspaceEntity` 删除 `ws.path`，主目录改经 `environments.mainDirectory(defaultEnvironmentId)`；旧代码 `undefined.replace` 抛错被外层 catch 吞掉清空 lookup |
| NTR `/` 菜单缺保留的 `/file` 动作，或含宿主命令芯片的草稿恢复后执行宿主命令 | `src/client/slash-isolation.ts` · `preservedActionCandidates` 与 `matchClaim` 包装 | `commandUi` 在 0.4.0 把 `contributions` 从 `live` 移到实例顶层；草稿芯片恢复走 `matchClaim`（`resolveClaim`）而非 `matchEnter` |
| 图片请求路径报 `adapter.imageRequestTarget is not a function` | `src/bridge/adapter.ts` · `AcpLlmAdapter.imageRequestTarget` 与 `src/protocol/llm.ts` · `LlmAdapterLike` | `AcpLlmAdapter` 是 `implements LlmAdapterLike` 而非继承 `LlmAdapter`，基类默认 `imageRequestTarget` 不会自动带上；宿主 `LlmRuntime.imageRequestTarget` 无回退直调 |

### 5.3 读宿主源码

**先选对「哪一份宿主」**：只认**当前实际运行**的那个 DSH 实例安装目录里的构建产物（`lib/client.js`、`lib/index.js`、CSS）。同一台机器常并存多份同名包，下面这些都**严禁**当成现行契约依据（只能当线索，结论必须回到现行实例的 `lib/` 核实）：

- `~/.dsh/builtin-docs/` 下的 README / 文档：可能滞后于实现（例如字号文档只写了单一正文字号，代码里已有独立代码字号与次级字号公式）；
- `~/.dsh/profiles/node_modules/` 下的 profile 旧拷贝、`~/.dsh/*stale*`（如 `dsh-ntr-stale-node_modules-*`）等历史备份目录；
- 本仓 `node_modules/`：那只是 `package.json` 锁定的 devDep 类型墙（§5），只有确认版本号与当前运行实例一致时才能互证。

**定位现行安装目录（不要全盘 `find`）**：

- **CLI / `dsh web`**：从 `dsh` 启动脚本直接推出 `node_modules` 根，再在该包树内定位目标包（实测 Git Bash 可用，`readlink -f` 兼容 nvm 软链；Windows PowerShell 等价写法见下）：
  ```bash
  NM_DIR="$(cd "$(dirname "$(readlink -f "$(command -v dsh)")")" && pwd)/node_modules"
  PKG="@deepseek-ai/dsh-client-ui-theme"   # 换成要查的完整包名；glob 后缀同步换不带 scope 的包名段
  for d in "$NM_DIR/@deepseek-ai/dsh/node_modules/$PKG" "$NM_DIR/$PKG" "$NM_DIR"/.pnpm/*+dsh-client-ui-theme@*/node_modules/$PKG; do
    if [ -f "$d/lib/client.js" ]; then echo "$d/lib"; break; fi
  done
  ```
  ```powershell
  $nm = Join-Path (Split-Path (Get-Command dsh).Source -Parent) 'node_modules'
  $pkg = '@deepseek-ai/dsh-client-ui-theme'   # 换成要查的完整包名；Filter 后缀同步换不带 scope 的包名段
  $candidates = @(
    (Join-Path $nm "@deepseek-ai/dsh/node_modules/$pkg/lib"),
    (Join-Path $nm "$pkg/lib")
  ) + @(Get-ChildItem (Join-Path $nm '.pnpm') -Directory -Filter '*+dsh-client-ui-theme@*' -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "node_modules/$pkg/lib" })
  $candidates | Where-Object { Test-Path (Join-Path $_ 'client.js') } | Select-Object -First 1
  ```
  桌面版内嵌 server 跑的就是这份 CLI 包树时（可从进程命令行 `Get-CimInstance Win32_Process` 核对 `dsh` 入口路径）同样适用。
- **桌面版（独立 Electron 包）**：解包 `<安装目录>/resources/app.asar`（`npx @electron/asar extract <asar> <dir>`，解到 `$TEMP` 临时目录）后按下表找文件；核对完删临时解包目录。

**读法**：先 `grep` 目标符号 / token / CSS 变量名（如 `--dsh-content-font-size`、`fontFamily`、`gradient-shadow-text`）再读函数或样式表原文，不要凭 README 或旧记忆写字号、公式与 token：

| 文件 | 看什么 |
|---|---|
| `dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js` | `preStep`、`prepareRequest`、inbox 事件的发出顺序 |
| `dsh/node_modules/@deepseek-ai/dsh-agent/lib/index.js` | `AgentModel`、`modelSelectionProjectionDefinition`、`installModelSelection` |
| `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | `composeAgent`（安装顺序）、`prompt`、`selectModel` |
| `dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js` | `LlmAdapter` 契约、`GenerateOptions` |
| `dsh-client-ui-*` 的 `lib/client.js`（含同目录 `*.css`） | 槽位名与 projection face；`dsh-client-ui-theme/lib/client.js` 查主题 token、外观设置（字号 / 字体族）与下发变量，`gradient-shadow-text.css` 等样式表查派生公式 |

常用 grep：`agent.model.select`、`agent/request proposed`、`agent/inbox/inserted`、`installModelSelection`、`registerAdapter(`、`conversation.input.model`。

### 5.4 维护

每次因宿主升级做兼容修复，在 §5.2 补一行「症状 → 先查 → 原因」，把新依赖的符号加进 §5.1；根因推导写 `docs/acp-convergence.md`，不进本文。

## 6. 优先视觉验证：隔离 `dsh web` + 无头浏览器

**要亲眼看渲染结果（文案、布局、控件、设置卡）就走这条路，不要先去翻桌面 App 的无障碍树。** 桌面 App 绑定用户的真实 profile 与会话，设置入口藏在账号菜单 / 对话框里，无障碍树里混着整份对话记录；这条路线用一次性 `DSH_HOME` 加载本仓 `lib/`，不碰用户数据，用 `playwright-cli` 无头看快照和截图。桌面 App 里找不到入口不代表功能没渲染。

1. 先构建：`npm run build`（或 `npm run verify:fast`），保证 `lib/` 是当前源码产物。
2. 一次性家目录 + 挂载本仓（PowerShell）：
   ```powershell
   $h = Join-Path $env:TEMP 'dsh-ntr-visual'
   Remove-Item -Recurse -Force $h -ErrorAction SilentlyContinue
   New-Item -ItemType Directory -Force $h | Out-Null
   $env:DSH_HOME = $h
   $env:DSH_NTR_STATE_DIR = Join-Path $h 'dsh-ntr'
   dsh plugin --profile web add ./
   ```
   **`DSH_NTR_STATE_DIR` 必须一起设**：插件状态默认落 `$HOME/.dsh/dsh-ntr`（按 `homedir()` 算，不是 `DSH_HOME`），不设就会读写用户真实的 `agents.json` / `model-catalog.json`。也**别往真实 profile 上 `add ./`**——会改掉用户自己的插件清单，且它的依赖可能取不到；隔离 profile 从空开始最稳。
3. 后台起服务，用 OS 分配的端口（`--port 0`，避开已占用的 3729 与受限端口）：`dsh --profile web --no-open --host 127.0.0.1 --port 0`，等输出里的 `dsh web: http://127.0.0.1:<port>/?token=...` 行，原样拿它开页。**启动时就记下打印出的端口与真实 `node.exe` 的 PID**（`$p = Start-Process ... -PassThru` 取 `$p.Id`；用工具的后台 job 时另查 `Get-CimInstance Win32_Process`），后面的收尾只认这个 PID。
4. 无头打开并逐层点进去：
   ```
   playwright-cli open "<printed url>"
   playwright-cli snapshot                 # 首次有「预览版说明」弹窗，点「继续」
   playwright-cli click <账号菜单 ref>      # menu 里的「设置」
   playwright-cli click <设置里 NTR 的 ref>
   playwright-cli click <分类 ref>          # 如「子智能体」
   ```
   断言以 snapshot 的文本为准；布局 / 换行看 `playwright-cli screenshot <ref> --filename=<repo 外路径>`（`.screenshots/` 没被 gitignore，截图放临时目录，别留 `?? .screenshots/`）。
5. 收尾必须**按 PID 杀进程树并验证端口关闭**：先 `playwright-cli close`，再 `taskkill /PID <pid> /T /F`，然后轮询 `Get-NetTCPConnection -State Listen -LocalPort <port>` 确认没有 owner，最后删临时 `DSH_HOME`。**停后台 job / `Stop-Job` 只结束 PowerShell 壳，Node 子进程不会跟着退出**（已实测留下孤儿 DSH 服务继续占端口吃 CPU），不能拿它当收尾；`--port 0` 的随机端口更要先记下来。没记到 PID 时，用 `Get-CimInstance Win32_Process` 按 `--profile web` / 临时 `DSH_HOME` 找回自己的那条并杀干净，绝不重复起新实例掩盖。

**实测基线**（`dsh --version` 0.3.0-rc.4）：这套步骤能启动隔离 profile、`DSH_NTR_STATE_DIR` 在临时目录下生成、`--port 0` 给出可用 URL、无头页能走到「NTR 设置 → 子智能体」并读到实际渲染文案。

## 代码索引

| 主题 | 位置 |
|---|---|
| 通道 | `src/index.ts` · `/acp` 注册处 / `ChannelRegisteringConnection` |
| 服务探测 | `src/index.ts` · `wireWorkspace` / `wirePresetRoster` |
| preset | `presets/acp/acp.patch.yml`；`package.json` · `dsh.bundle.patch` / `exports`；`src/impl.ts` · `acpPresetStatusFromRoster` / `ACP_PRESET_SOURCE`；`src/bridge/manager.ts` · `setPresetRosterReader` / `presetStatus` |
| 模型层 abstain | `src/bridge/adapter.ts` · `AcpLlmAdapter.listModels` |
