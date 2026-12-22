# DSH 插件开发文档

- [配置参考与实现要点（开发者）](./configuration-reference.md)
  - 最小 `cordis.patch.yml` 配置、`mcpServers` 插件形状、构建与 git hooks、实现要点与代码分布（从根 README 迁出）
- [实现约束细节（分层，入口：architecture.md）](../AGENTS/architecture.md)
  - 由根 AGENTS.md 索引的 agent 操作手册（架构 / 协议 / 界面 / 权限 / 状态 / 宿主接线 / 路径 / 已退役方向）
- [NTR 模式：把会话交给另一个 agent](./acp-mode.md)
  - 原生上下文确实被转发的证据（`agent/pre-step` 折入顺序 + 真实会话日志）与宿主侧修复（`selectForwardPrompt`、`purpose` 拒绝）
  - NTR 模式 = agent preset（`presets/acp`）：清空宿主对模型可见的一切；loop 不可替换的硬约束
  - 不替 agent 裁决（permission 原样映射给用户，宿主不再有 `decidePermission` / `authorizeWrite` 这一层）、转发内容严格等于用户文本、fs 写只剩 `guardFsPath` 的 workspace containment；做不到的边界（宿主侧无 per-session 目录过滤缝、Access mode 控件）
  - 对话内的 NTR 面：三块芯片（agent / 模型 / 思考等级）的权威来源各自是什么、模型面为什么另走 `agent/catalog`、权限档整格占空，以及 NTR 视图 tab 如何用 `session/chat-transcript` 渲染计划、完整工具输出与 unified diff
  - 双向模型隔离：宿主侧"什么都不广告"（ACP 模型不进 DSH 目录，`/model` 弹窗也不例外）+ 浏览器侧由 `createModelSeatClaim` 接管原生座位（occupant 是 NTR 底座本体，按当前会话 preset 动态注册；注册后用 `entriesOfSlot` 核实 cell 的 head 是不是自己，被抢走就再注册一次，上限 `MAX_SEAT_CLAIMS`，到顶如实报「被谁占着」；放弃时回到原生座位）
- [方案：自制子智能体展示（彻底替换宿主 trigger，已实施 / 已归档）](./plan/archive/subagent-panel.md)
  - 为什么：宿主把 `mode: 'external'` 行写死为「外部任务」——`completed = !external && …`、无 activity 文案、不可点进详情；插件原先只塞一个 `running` 布尔圆点，成功 / 失败 / 耗时 / 明细全不可达。实测宿主持久的只有目录成员（日志事件 + `subagentCatalog` 检查点），运行态不持久，external 行连 `subagentTiming` 数据源都没有
  - 怎么做：claim 的 occupant 在 ACP 会话分流到自绘面板（非 ACP 原样渲染宿主组件）；列表复用宿主 `subagentCatalog` projection，终态落 `agents.json` 新增的 `subagents` 键，明细按 worker 单独限 200 条且只在内存；六态 = 排队 / 运行 / 成功 / 失败 / 已取消 / 未知，详情挂 `shell.overlay`
  - 状态：已实施 / 已归档（实现已进 main；证据、契约、变更清单与验收口径见文内，最终人工验收未做）
- [方案：Antigravity 子代理进入子智能体面板（transcript 方案，已实施 / 已归档）](./plan/archive/antigravity-subagent-panel.md)
  - 为什么：agy 的 ACP wire 不带任何子代理生命周期 `_meta`（CodeBuddy 那套键全缺），既有面板对 agy 永远空；但 agy 私有 brain transcript 留有完整证据——派发结果含子代理 `conversationId`、子代理自己的步骤流、报告以 `SYSTEM_MESSAGE` 写回父 transcript
  - 怎么做：wire 认 `invoke_subagent` 派发 → 复用 `SubagentRecord` 六态（`childId = acp:<toolCallId>`，新增可选 `childConversationId`）；状态由子代理 transcript 轮询驱动（父 `SYSTEM_MESSAGE` 权威 + 子最后 `PLANNER_RESPONSE` DONE 兜底，「最新步 + 静默窗」双门控去重），未终态 dispatch 算活跃工作阻止空闲释放（两档静默上限复用，不是第三种强制定稿）；明细按需读子 brain transcript，浏览器只读步骤视图（详情浮层搬出 `subagent-panel.tsx`，1038→468 行数锁退役）
  - 状态：已实施 / 已归档（P1–P3 落地，任务审核 + 整枝终审 + 修复波复审通过，prepack 1388 测试全绿）；§12 仅剩 `_meta` 键形与 `session/load` 回放形状两项 wire 侧待抓帧，§13 真机验收仍需已认证 agy 会话，清单与 DEFER 后续见归档文内
- [方案：Antigravity 适配对齐实施（已实施 / 已归档）](./plan/archive/antigravity-acp-parity-impl.md)
  - 范围：补齐 `session.compaction` 能力与 `/compact` 零输出收口修复（§1.6）、`agy.security.warning` 权限警告透传（§1.5）、`isAntigravityAgent` 默认关闭 `fs.writeTextFile` 与显式覆盖（§1.4）、只读 `agy-session-db.ts`（§1.2）以及聊天面/`/acp` 面结构化配额与失败提示（§1.3，首轮配额拒绝不回滚以展示 `QuotaBanner`）
  - 约束：不修改 `agy` 原生能力与 store（严格只读、fail-open）；受行数基线锁定的大文件只做微创接线，新能力与测试拆进独立模块
  - 状态：已实施 / 已归档（`npm run verify` 全绿；仅余一次已认证 agy 真机抓帧复核，见归档文内 §4）
- [方案：Antigravity 固定选择题的识别与到期策略（已实施 / 待抓帧）](./plan/agy-question-asks.md)
  - 为什么：agy 的固定选择题走 `session/request_permission`（`toolCallId` 前缀 `interaction_`），今天被当工具审批——`auto` 档按 kind 优先级代答（先挑 `allow_always`），卡片也读成「允许 / 拒绝」
  - 怎么做：给询问加显式 `askKind`（`approval` / `question`），问题不再走 `pickAutoOption`、改用独立窗口 `elicitationTimeoutMs` 与独立到期轴 `questionTimeoutMode`（默认取消，用户可显式开启「到期自动选第一项」）；卡片改问题形态，配置落 `agents.json` 的 `approvalDeadlines`
  - 状态：已实现（宿主 + 设置卡 + 问题卡，全量审查修复与定向测试补全）；`interaction_` 前缀与选项形状待一次已认证 agy 提问抓帧确认，见方案 §2.3 / §13
- [方案：CodeBuddy 提问的识别与作答回传（已实施 / 已归档）](./plan/archive/codebuddy-question-asks.md)
  - 为什么：CodeBuddy 的 `AskUserQuestion` 也走 `session/request_permission`，但答案**不在**审批选项里——帧里只有 `allow_always` / `allow` / `reject`，问题正文在 `toolCall.rawInput.questions`，答案必须经私有扩展方法 `_codebuddy.ai/resolveInterruption` 回传；今天只认 agy 的 `interaction_` 形状，于是卡片退化成三个审批按钮，点哪个都答不了题（agent 收到「用户选择了不回答」），且 `first` 到期档会误发 `allow_always`（长期授权）
  - 怎么做：识别按 agent 收窄（新增 `isCodeBuddyCommand`）并兼容两种套壳形状，结构不完整一律 fail-open 回审批；协议加可选 `questions`（不动被 spec 钉死的扁平 `options`）与 `answered` 应答支；用户作答后**先** await `resolveInterruption` 再结算账本，失败保留条目并报错、绝不回 `allow` 冒充答案；卡片与设置页镜像按问题形态渲染；仅对 CodeBuddy 在 `initialize` 声明 `_meta["codebuddy.ai"].question`
  - 状态：已实施 / 已归档（`7bf33ff` 问题形态、`d13c768` 分页与显式自定义作答）；用户自己的 CodeBuddy 会话真机复核仍未做（见归档文内 §10.4）；八条真机证据（含延迟作答、多题、多选两种序列化、`initialize` 能力声明对其它四家 agent 无副作用）与三轮独立审查（`agy` 方案级 / `opencode` 文档级 / `agy` 落地级）的逐条裁决见文内 §2 / §6 / §10
- [方案：隐式状态机显式化（分阶段执行手册）](./plan/implicit-state-machines.md)
  - 为什么：6 处生命周期靠布尔、可选值、计数器与集合成员性组合表达，存在真实非法组合（`closed && released`、`retired && consumed`）与重置缺口；全量扫描已完成并分级
  - 怎么做：按 ACP 模式 → 保存暂存 → HMR → SaveGate → 会话生命周期 → 背景 drain 六个阶段，每个阶段先双写再迁读取方后删旧字段；含行数门禁对策、验证命令、验收测试与回滚纪律
  - 状态：已完成；六个阶段的提交号见文内 §9 进度表
- [方案：提问卡前端表现统一（逻辑各走各的，仅分析与需求，未实施）](./plan/ask-card-unification.md)
  - 为什么：各 agent 的提问走三条不同通道（agy / OpenCode / claude-agent-acp 的 `elicitation/create`、CodeBuddy 的 `session/request_permission` + 私有扩展 `_codebuddy.ai/resolveInterruption`、旧 `interaction_` 扁平提问），于是有三套卡片外观；而权限审批与提问是两类，agy 的扁平提问还寄生在审批组件里
  - 怎么做：只统一**表现层**（容器 / 头部 / 选项行 / 自定义输入 / 动作条 / 附属行 / dock 限高，设置页镜像复用同一组件），提问逻辑、回包通道与三条到期轴各自保留；审批卡不改
  - 状态：仅分析与需求落盘、未实施；已核实的 agy 证据（本机 v1.5.23 + 抓帧）与五个未决问题（agy 多题是「一帧多题」还是「逐 step 多帧」、agy 多选 schema 编码是否被 `src/impl/elicitation.ts` 认得、`interaction_` 是否还有真实流量等）见文内 §3 / §7，接手须知见 §8
- [DSH 技能只读 MCP 实施计划（已实施，待真机验收）](./plan/dsh-skills-mcp.md)
  - 范围：内置零依赖、只读、stdio MCP server `dsh-skills`，只提供 `skills_list` 与 `skill_read`
  - 状态：已实施，待真机验收；两级开关（总开关 + per-agent 行）都在「技能」页，见文内 §13
- [方案：ACP 主会话委派 ACP 子智能体（设计已定稿，未开始）](./plan/acp-chat-subagent-delegation.md)
  - 为什么：根 NTR 聊天会话无法在对话内将子任务派给其他配置好的 ACP agent；全代理改每会话独立进程内存代价过高，且异步结算直接走 `steer` 会在显示切段处打断主会话运行
  - 怎么做：新增 per-agent 开关 `allowChatDelegate`（仅开启方会话/探测与被调起 `child` 子代理隔离进程，普通代理维持单进程默认）；自建 `127.0.0.1:0` 回环 HTTP MCP + stdio 桥（仅根会话注入，深度 = 1），提供 `delegate_task`（支持短等 `wait` 模式）/ `wait_task` / `send_message` / `list_agents` / `interrupt_agent`；`agent/inbox/inserted` 消费 `wait` 已取走通知，并将运行中根会话的 `subagent-settled` 转 `next-turn` 避免打断本轮
  - 状态：设计已定稿（已通过独立对抗审查修订）；新会话从文内 §0 接手协议进入
- [方案：ACP 原生会话管理（session/list + session/delete，已实施）](./plan/acp-native-session-management.md)
  - 为什么：归档/删除 DSH 会话都不碰 agent 侧会话记录，`agents.json` 里的 released 行与 agent 自己保存的会话历史会一直残留；SDK 已有 `session/list` / `session/delete`，本插件现已接入
  - 怎么做：设置页 agent 卡片新增「原生会话」页，按 `cwd` 列出原生会话、分页、显式确认后单条删除；能力位由 `initialize` 采集并随 `model-catalog.json` 持久化（最后已知值），仅 `sessionCapabilities.list/delete` 声明时才可用；删除前做本地所有权检查（live/归档中的 DSH 对话/顾问绑定一律拒绝，宿主确认对话已不存在才允许并清孤儿记录）；probe 作用域、`pendingProbes` 守护、同 agent 串行与 UI 世代/在途删除过滤防竞态
  - 状态：已实施（宿主 / RPC / 浏览器 store / 设置页 UI）；接口契约、改动文件、分步验证与风险见文内 §2–§9
- [上游实测：CodeBuddy 多会话串话](./upstream/codebuddy-acp-multi-session-prompt-cross-talk.md)
  - 一条 ACP 连接只有一个 `currentSession` 的现场证据：新建会话的首条 prompt 被旧会话接走并以 `end_turn` 零输出返回，新建会话还会取消旧会话的后台任务
  - 用途：A1（每 DSH 会话一个进程）与 A2（单进程多连接）的判定依据；证据原文与复现步骤见文内
- [源码拆分第一轮：bridge 巨型文件（已完成 / 已归档）](./plan/archive/bridge-split.md)
  - `src/bridge.ts` 拆成 `src/bridge/` 模块 + 固定导出面的桶文件；`tests/bridge.spec.ts` 按主题拆进 `tests/bridge/`；各阶段独立审核、单独提交的完整记录
- [巨型文件拆分第二轮：三件套 / 设置页 / 协议覆盖 / UI 面（进行中：P0–P5 已完成，P6 待做）](./plan/file-size-split.md)
  - 为什么：行数基线仍锁着一批存量文件，其中 RPC 三件套（protocol / impl / store）、设置页、协议覆盖与 UI 面在爆发期仍持续增长；update / model-seat / bridge.spec 等功能面已封闭的不拆
  - 怎么做：P0 先把基线锁定值收紧到实测（补棘轮漏洞），再按 P1–P6 逐领域簇拆到 ≤1000 并删条目；沿用第一轮的桶文件、Host 回调上限、停止条件与独立审核纪律；计划不锁行数，执行时以 HEAD 重新盘点
- [方案：NTR 会话内的消息动作接管（已完成 / 已归档）](./plan/archive/ntr-message-actions.md)
  - 为什么：NTR 会话里宿主的点赞 / 点踩 / 分支三图标要么无意义、要么分支出来 agent 记不住上文；本方案把它们在 NTR 会话内隐藏，换成插件自己的分支入口（同图标、同尺寸），可用性由插件按六态判定
  - 怎么做：`html[data-ntr-acp]` 作用域 + `aria-label` 选择器隐藏（锚点 `[data-turn-tail]`）；`conversation.chat.assistant-actions` 注册自绘按钮；点击走「宿主 `sessions.fork` → 插件 `session/fork` adopt」两段式，子会话的 ACP 上下文来自 agent 自己的 fork
  - 状态：已完成 / 已归档（含审核修正，见文内「实施修正」标注）；行为契约以 [AGENTS/ui.md §12](../AGENTS/ui.md) 与 [AGENTS/protocol.md §1](../AGENTS/protocol.md) 为准
- [方案：孤儿 agent 进程的回收（暂缓）](./plan/backlog/orphan-agent-reaping.md)
  - 为什么 / 怎么做：宿主被 `SIGKILL` / `taskkill /F` 时插件拉起的 agent 会活下来；现状只覆盖优雅关闭、主动杀与 `exit` 钩子。三条候选路线（绕开 `.cmd` 壳 / supervisor 包装 / 重启接管）各带验收口径与风险，状态「未决策」，索引见 [backlog](./plan/backlog/README.md)
- [方案：CodeBuddy 每 DSH 会话一个 ACP 子进程（A1，已提交 `ee78ac2`，已完成 / 已归档）](./plan/archive/codebuddy-per-session-process.md)
  - 为什么：CodeBuddy 一条连接只有一个 `currentSession`，并发会话会互相顶掉、串话；stdio 下唯一可行的隔离拓扑是每会话一个进程
  - 怎么做：单 `bridges` Map 改复合键 + `BridgeScope`（chat / ephemeral / probe；`bridgeScopes` 只写不读，仅供测试与诊断）；聊天会话与 `/acp` 临时会话按会话归属，probe 结束即回收；`agentViews` 聚合成一条 agent 状态；父会话 fork 硬禁用；CodeBuddy 启动时清 `SERVER__PORT` / `SERVER__HOST` 且不传 `--port`
  - 状态：**已完成 / 已归档**（已提交 `ee78ac2`）。与 [A2](./plan/backlog/codebuddy-single-process-http-acp.md) 是同一问题下的省内存后续路线
- [方案：CodeBuddy 单进程 + 多条 HTTP ACP 连接（A2，暂缓）](./plan/backlog/codebuddy-single-process-http-acp.md)
  - 为什么 / 怎么做：A2 是一个 CodeBuddy 进程用 streamable-http 承载 N 条 ACP 连接、每条连接一个会话；省掉每会话约 300 MB 进程内存，代价是传输层重写、连接池、token、端口生命周期，且隔离仍依赖上游连接语义。含跨连接指针、writer 独占、端口、token 过期等未知项的验证方法
  - 状态：未决策、当前不启动；触发条件见文内，索引见 [backlog](./plan/backlog/README.md)
- [方案：按 agent 过滤的会话归属查询（暂缓）](./plan/backlog/agent-scoped-session-lookup.md)
  - 为什么 / 怎么做：`find` / `tryLocate` / `locateOrResume` 只按 `sessionId` 遍历全部 bridge，A1 放大进程数后少了 agent 维度；方案给出「只查唯一性」与「给 RPC 加 agent 身份」两条路线、假设与验收口径
  - 状态：未决策、当前不改；判定依据与触发条件见文内，索引见 [backlog](./plan/backlog/README.md)
- [方案：A1 恢复在途时关闭会话返回 `unknown_session`（暂缓）](./plan/backlog/a1-close-during-resume.md)
  - 为什么 / 怎么做：`closeSession` 先用 `tryLocate` 再 `dropReleased`，恢复在途的记录只存在于 `resuming`，两个查找都看不到；修复路径是登记 close intent，在 `sessions.set` 之前落定，验收要求恰好一条 `session/closed`
  - 状态：未决策、当前不改；启动条件见文内，索引见 [backlog](./plan/backlog/README.md)
- [方案：四轴委派定制后续（暂缓）](./plan/backlog/delegate-customization-followups.md)
  - 为什么 / 怎么做：四轴定制（`1fe1998`）审核登记的四项债——载体在宿主 UI 可见（依赖宿主 display 接缝）、两个服务文件逼近千行上限（触发式拆分）、选择写入相无超时（需 A/B/C 共识）、三篇细节文档超 200 行（索引预算只剩 1 格）；每项含现状符号、障碍与验收口径
  - 状态：未决策、当前不启动；触发条件见文内，索引见 [backlog](./plan/backlog/README.md)
- [排查与实施：ACP 委派子智能体与 NTR 会话内的子智能体可见性（已实施，待真机验收）](./plan/backlog/acp-subagent-native-visibility.md)
  - 为什么：实证 H1 成立（`agents.json` 仅 CodeBuddy/agy 有 `subagents` 记录），且存在 OpenCode `subagent` 无适配器、时间线误归「思考」及混合目录 fail-open 三重问题
  - 怎么做：落地 `SubagentFactAdapter` 五动词接口收敛 5 处接缝，接入 OpenCode 适配器（`subagent`/`task` + `ses_...:` 子帧 + 只读 `opencode.db` 轮询/详情 + `OpenCodeStepStream`），修正 `TOOL_CATEGORY_MAP` `subagent` 分类，并让 `OwnSubagentCatalog` 支持 `continuable`/`one-shot` 与 `external` 同屏
  - 状态：已实施，待真机验收
- [方案：Antigravity 后台结果补发（transcript 方案）（已完成 / 已归档）](./plan/archive/antigravity-late-output.md)
  - 状态：已完成 / 已归档；细节见文内
- [方案：顾问模式（Advisor Mode，阶段 1–4 已落地）](./plan/advisor-mode.md)
  - 为什么：阶段 1–4 只做 **Runtime 强制节奏**的主动模式——按第 N 步 / 第 N 次工具完成触发，**没问题就静默通过**、发现才介入，回注只给最终结论；顾问模型与被审者双通道（原生模型 `/` ACP agent × 原生会话 `/` NTR 会话）
  - 怎么做：原生会话按模型步、NTR 会话按工具调用完成计数；两条通道共用兜底链、锁定、超时与日志；时机与注入规则见文内 R1–R13
  - 状态：阶段 1–4 已落地；Q1–Q11 全部拍板（含 Q4 余下两条、Q10）；「强制节奏是核心」只约束主动模式，按需模式的决策见下一条
- [方案：顾问按需（工具）模式（原生 + NTR，已落地）](./plan/advisor-tool-mode.md)
  - 为什么：对齐 MiniMax Code——按需询问由主模型在实质工作前 / 卡住 / 换方向 / 完成时调用，proactive 仍是定期自动审查；两套 prompt 分开，工具模式不照抄清单式审阅 prompt
  - 怎么做：新增互斥模式轴 `tool` / `proactive`（默认 `tool`）；原生会话注册零参数宿主 `advisor` 工具（`guidance` 系统提示 + per-agent 遮蔽，NTR 预设 deny）；NTR 会话经内置回环 MCP 服务注入 `advisor` 工具（工具模式激活时 chat / probe 进程隔离）；咨询复用两条既有顾问通道，失败只回中性文本
  - 状态：已落地；原生与 NTR 一次到位
- [待办清单](./todo.md)
  - 本仓唯一的待办清单：只留尚未落地的项，用户确认完结即删（结论并入 AGENTS.md 对应约束，不留「已落地」历史）
  - 当前清单：DSH `0.3.0-rc.1` 宿主适配升级、巨型文件拆分第二轮（方案见 [docs/plan/file-size-split.md](./plan/file-size-split.md)）。另有暂缓方案在 [backlog](./plan/backlog/README.md)，不进待办清单
- [发版手册](../AGENTS/release.md)
  - agent 操作文档（由根 AGENTS.md 索引）：版本与 tag 规则、发布前检查，从提交到 npm 发布与 GitHub Release 的完整命令
  - release note 与 [`CHANGELOG.md`](../CHANGELOG.md) 的写法：面向用户、只写能感知到的变化与确定性净改动，不写根因与内部机制
- [ACP 会话的权限对齐调研（DSH Access mode ↔ ACP 权限）](./acp-permission-and-sandbox.md)
  - 两个权限旋钮的实体与证据（preset / projection / sandbox / approval）
  - 现状接线错误（`never` → ACP 请求被全拒、只读档可被审批放行、沙箱对 ACP 无作用力）
  - 方案裁定：原生下拉不可替换、`conversation.input.left` 可加控件、`ctx.sandbox.confine` 硬约束的代价
- [DSH 插件开发通用指南（从零起手）](./dsh-plugin-development-guide.md)
  - 核心架构认知（Cordis 内核、Plugin / Bundle / Profile 三要素）
  - 空项目起手骨架（目录结构、package.json、tsconfig.json、cordis.patch.yml）
  - 三类插件核心实现模式（工具插件 Tool、服务/路由插件 Service/Route、前端 UI 插件 Browser Half）
  - 测试策略（三层立体测试）
  - 本地挂载与调试排查（Web / Headless）
  - 高频踩坑与防御性检查清单（10 问 10 答）
  - 一条龙发布/交付闭环命令

---

## 本机 DSH 源码索引 (`/home/pax/coding/research/deepseek-harness`)

本机检出的 DeepSeek Harness 官方源码库位于 [`/home/pax/coding/research/deepseek-harness`](file:///home/pax/coding/research/deepseek-harness)，在开发插件、对照契约或排查机制时可查阅以下核心路径：

### 1. CLI 与启动器 (CLI & Startup Bundles)
- [`apps/cli/`](file:///home/pax/coding/research/deepseek-harness/apps/cli) - DSH CLI 主入口，包含 `dsh web`、`dsh plugin`、`--dump-config` 及 Profile 目录管理逻辑。
- [`packages/bundle/web-app/`](file:///home/pax/coding/research/deepseek-harness/packages/bundle/web-app) - 官方原版 Web 启动器 Bundle（含 `startup.ts` 与 `cordis.patch.yml`）。
- [`packages/bundle/base/`](file:///home/pax/coding/research/deepseek-harness/packages/bundle/base) - 核心基础 Profile 配置定义。
- [`packages/bundle/headless/`](file:///home/pax/coding/research/deepseek-harness/packages/bundle/headless) - 无头任务（一次性任务）Profile 配置定义。

### 2. 工具系统 (Tools Runtime & Pipeline)
- [`packages/core/tools/`](file:///home/pax/coding/research/deepseek-harness/packages/core/tools) - 工具系统核心实现，提供 `ToolRegistry` (ToolRuntime)、`defineTool` 契约定义与 Schema 校验。
- [`docs/tool-execution-pipeline.zh.md`](file:///home/pax/coding/research/deepseek-harness/docs/tool-execution-pipeline.zh.md) - 工具执行管道详解。
- [`docs/tool-catalog.zh.md`](file:///home/pax/coding/research/deepseek-harness/docs/tool-catalog.zh.md) - 官方工具目录与 DSL 规范。

### 3. Web 服务与静态宿主 (Host & WebServer)
- [`packages/host/webserver/`](file:///home/pax/coding/research/deepseek-harness/packages/host/webserver) - Web 服务提供者，管理 HTTP 路由（`register`、`registerUpgrade`、路由 Map）与 `tapIndex`。
- [`packages/host/frontend-static/`](file:///home/pax/coding/research/deepseek-harness/packages/host/frontend-static) - 前端静态资源服务与 `registerFallback` 入口。
- [`packages/credentials/`](file:///home/pax/coding/research/deepseek-harness/packages/credentials) - 凭据存储与管理服务。

### 4. 浏览器端 UI 与前端插件机制 (Client & Browser Half)
- [`packages/client/modules/`](file:///home/pax/coding/research/deepseek-harness/packages/client/modules) - `ClientModuleRegistry`，负责前端插件扫描、`window.__DSH_BOOT__` 引导数据组装。
- [`packages/client/connection/`](file:///home/pax/coding/research/deepseek-harness/packages/client/connection) - 客户端与后端通信、`browser-auth.ts` 签名认证、`isLoopback` 回环计算逻辑。
- [`packages/client/ui-settings/`](file:///home/pax/coding/research/deepseek-harness/packages/client/ui-settings) - 设置面板插件，定义 `settings.section` slot 贡献点。
- [`packages/client/ui-primitives/`](file:///home/pax/coding/research/deepseek-harness/packages/client/ui-primitives) - 官方 UI 原语组件（含官方字标、图标等）。

### 5. Cordis 内核与配置层引擎 (Kernel & Loader)
- [`vendor/loader/`](file:///home/pax/coding/research/deepseek-harness/vendor/loader) & [`vendor/include/`](file:///home/pax/coding/research/deepseek-harness/vendor/include) - Cordis 插件加载器与 `cordis.patch.yml` 叠加重写引擎。
- [`docs/cordis-primer.zh.md`](file:///home/pax/coding/research/deepseek-harness/docs/cordis-primer.zh.md) - Cordis 架构入门。

### 6. 官方文档与子系统手册
- [`docs/user/develop/basic/`](file:///home/pax/coding/research/deepseek-harness/docs/user/develop/basic) - 官方插件与工具开发基础教程。
- [`docs/architecture.zh.md`](file:///home/pax/coding/research/deepseek-harness/docs/architecture.zh.md) - 整体系统架构白皮书。
- [`docs/subsystems/`](file:///home/pax/coding/research/deepseek-harness/docs/subsystems) - 各子系统架构与能力契约手册。
