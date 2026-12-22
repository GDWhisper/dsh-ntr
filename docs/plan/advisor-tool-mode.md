# 方案：顾问按需（工具）模式

- 状态：**已落地**（2026-12-16；原生会话与 NTR 会话一次到位）。
- 关联文档：原顾问方案 [advisor-mode.md](./advisor-mode.md)（阶段 1–4 的主动模式，仍有效）；源码调研 [minimax-advisor-mode-source.md](../research/minimax-advisor-mode-source.md)；约束索引 [AGENTS/architecture.md](../../AGENTS/architecture.md) §9。
- 裁决：`advisor-mode.md` 的 D1「强制节奏是核心」**只约束主动模式**；引入模式轴后，工具模式（默认）不在它的范围内。

---

## §1 目标与拍板

对齐 MiniMax Code 的顾问形态：

1. **模式轴互斥**：`mode: 'tool' | 'proactive'`，默认 `tool`。启动只按模式走一条路：tool 模式不挂任何节奏钩子、主模型拿不到 advisor 工具之外的入口；proactive 模式主模型完全没有 `advisor` 工具。不并列开关，不用多个布尔表达（约束 17 的状态表示纪律）。
2. **两套 prompt 分开写**：tool 模式是「需求 / 风险 / 旧建议」的咨询式输出，返回正文；proactive 模式保持「通过就沉默」的严格结构化 verdict。MiniMax 的踩坑记录：把逐条核对的清单式 prompt 用于主动审阅会让顾问几乎从不沉默。
3. **默认 tool**：对齐 MiniMax 的 `resolveAdvisorJoin`（用户配置 → 远端默认 → `'tool'`）。本项目顾问功能尚未发版（在 v0.7.1 之后），改默认不改变已发布行为。
4. **原生会话与 NTR 会话一次到位**，不走子代理路径（`acp_delegate` / `dsh-acp-subagents` 的委派语义不变）。
5. 其余既有口径保留：原生 / ACP 两条顾问通道、候选兜底链与锁定、`timeoutMs`、顾问用量单独记账、每会话开关、标题/日志/浮层框架。

## §2 模式轴与触发

- `AcpAdvisorSettings` 增 `mode`（`AcpAdvisorMode`，`DEFAULT_ADVISOR_MODE = 'tool'`），`AcpAdvisorPatch` / `validateAdvisorPatch` / `parsePersistedAdvisor` / `SettingsService.setAdvisorSettings` 同步；旧配置缺 `mode` 时按默认 `tool` 解释（旧宿主响应缺 `mode` 时浏览器 `normalizeAdvisor` 回落到 `proactive`，因为旧宿主没有工具模式）。
- `mode: 'proactive'` 才运行 `agent/pre-step` 步数节奏、`agent/turn-stopping` 交付前审阅、压缩复审、NTR 工具调用节奏；`mode: 'tool'` 以上全部不运行，`reviewEverySteps` / `reviewEveryToolCalls` / `deliveryReview` / `interventionMode` / `maxInterventions` 不生效（保留存储与校验，切回主动模式立即复用）。
- 新增触发与阶段：`AcpAdvisorTrigger` 增 `'tool-request'`；审阅阶段增 `'consult'`（`AcpAdvisorReviewPhase`）；投递事实增 `'returned'`（建议作为工具结果返回主模型，区别于注回 / 待确认 / 丢弃）。顾问活动摘要照常记录。
- 切换模式时：中止在飞主动审阅、撤销待确认建议；`modeEpoch` 递增，每会话的节奏计数按 epoch 在下次触碰时惰性清零，另一模式从零开始。

## §3 咨询执行内核（两条通道共用）

- 新增 `AcpAdvisorService.consult(session, signal) → Promise<string>`（工具层再包成 `{ text }`；outcome 只进活动 / 日志）：只有 `mode === 'tool'`、全局未隐藏、该会话有效通道配置完整、会话开关有效、根会话（native 或 NTR）才执行；全局通道 / 模型只是默认，会话覆盖独立持久化；并发咨询返回中性忙文案，不排队。
- 复用现有原生 runner（`LlmRuntime.stream`，无工具）与 ACP runner（隐藏临时会话、同工作区、只读提示词），按 `consult` 选 tool prompt；不解析 `no_concerns` verdict，非空回答即 advice 正文；空回答为协议错误，fail-open。超时、取消、模型不可用、provider/协议错误、禁用、并发均返回固定中性文案（「按自己的判断继续」），不抛给调用方、不破坏主回合。
- 结果只进入工具结果，不写 `<advisor-review>` relay、不触发待确认 / 自动续轮；顾问用量、耗时、实际模型、输入裁剪照旧只进插件日志与顾问活动，不写主会话 usage。
- 工具模式没有 `maxInterventions` 上限（MiniMax 同款）；单次超时仍是 `timeoutMs`（默认 300s）。
- NTR 咨询取词 = `session.deriveMessages()` + `ntrAdvisorMessages` 未提交尾段；原生取词 = `session.deriveMessages()`，同现有审阅饱和逻辑（含工作区 diff、图片判定）。已核实宿主 `@deepseek-ai/dsh-agent-loop` 在 `tools.execute` 之前先 `append('assistant/message')`，所以工具执行时 `session.deriveMessages()` 已含主模型刚写的提问与 tool-call，不需要额外快照缝。

## §4 原生会话：宿主 `advisor` 工具

- 注册零参数宿主工具 `advisor`（`parameters: { type: 'object', properties: {} }`），execute 取 `exec.agent` 与 `exec.signal` 调 `consult`，返回 `{ text }`（`output` 声明 + `render` 文本块）。失败也只返回中性文本，不设 `isError`。
- 模型指引由工具 `guidance` 承载（DSH `tools.register` 的 system prompt 段随工具可见性出现/消失），放在 `DEPLOYMENT_PERSONA_PREFIX` 顺序位（system prompt 最前区，紧随 harness identity 与 persona prefix，所有工具指引之前；对齐 MiniMax 的 `systemPromptPrefix` 注入）；`description` 用 MiniMax 同款的完整咨询说明。内容对齐 MiniMax 的 `<advisor>`：实质工作前必调、完成时必调、卡住 / 换方向时调、短反应式任务免调、对建议认真权衡但证据冲突要说明；完成时那条补回截图 / 多屏尺寸 / 动效时间点细节。
- **可见性**：工具只注册在 `mode === 'tool'` 且全局未隐藏时；每个 agent 再按「根 native 会话 + 本会话顾问开关 + 本会话有效通道配置完整」做 per-agent `tools.restrict({ deny: ['advisor'] })`（DSH 0.3.0 的 `tools.register(..., { when })` 不使用）。`agent/created` / `agent/disposed` / 会话开关写入 / 设置写入都触发对账；`agent/created` 监听器返回并等待同步 Promise（宿主公告会等它），保证新会话第一步前工具可见；空白会话的 `agent-preset/selected` 事件会使会话类型缓存失效并再次对账。无法做 per-agent 遮蔽的宿主（无 `agent.ctx.tools.restrict` / 无 agents 名册）**fail-closed 不注册**工具，避免把工具与指引泄漏给子代理或关闭顾问的会话。
- `presets/acp/acp-guard.mjs` 的 NTR preset 作用域 deny 列表加入 `advisor`（与 `acp_delegate` / `acp_release` 同处），形成第二道遮蔽；NTR 主模型永远看不到这个宿主工具。
- 不新增子代理、不写子代理目录、不创建 DSH 会话、不占 `acp_delegate` 的容量与串行队列。

## §5 NTR 会话：经内置 MCP 注入 `advisor` 工具

NTR 主模型是外部 ACP agent，宿主工具不会进入它的工具清单；唯一可行通道是 ACP `session/new` 的 `mcpServers`。

- **复用内置回环 MCP 服务**（`dsh-acp-subagents` 的 HTTP 服务 / 令牌 / stdio 转发器），新增工具 `advisor`（零参数，描述含「何时调用」指引——NTR 无法注入主模型系统提示词，指引只能放工具描述）。`tools/list` 按当前令牌与实时设置过滤；`tools/call` 走 `consult` 内核。原有的 `delegate_task` / `wait_task` / `send_message` / `list_agents` / `interrupt_agent` 及其 `allowChatDelegate` 门禁不变。
- **令牌与连接**：`prepareRootInteropMcp` 只在隔离的根 chat 上按 `allowChatDelegate === true || advisorToolActive()` 签发；顾问激活要求全局或该会话的通道配齐，未配置的默认关闭状态不改变普通 chat / probe 的进程或 fork 能力。`prepareSession` 在首次选 scope / 恢复前等待已有会话写入并预读配置，支持无全局模型的会话覆盖。已签发 chat 的鉴权按根 NTR + 未隐藏 + tool 保持连接可达；`tools/list`（`isAdvisorMcpToolVisible`）同时要求有效通道配齐且本会话开关开启（`state.enabled === true`），真实调用仍实时复查配置与开关。委派工具仍单独要求 `allowChatDelegate`，令牌、存活、根会话与 ACP 预设校验不变。
- **进程隔离**：agent 的 MCP 列表是进程级作用域。为了让注入的 `advisor` 令牌真的绑定到该会话，advisor 工具模式激活时根 chat 与 probe 作用域强制走独立进程（与 `allowChatDelegate` 同一个隔离先例，`shouldIsolateScope` / `bridgeKey` 增运行时标志）。共享 `{ kind: 'agent' }` 进程不注入、不隔离。
- **生命周期限制**：MCP 列表只在建会话 / 恢复时下发；live 或在飞恢复的共享会话不因改配置自动迁移。未注入工具时需新开对话或先释放再恢复；parked shared 记录只在顾问配置需要隔离时迁入隔离 holder，保留同一会话身份 / 上下文。已有隔离 holder 不折回 shared，已因 `allowChatDelegate` 注入过的会话可在下次 `tools/list` 获得顾问。切回主动模式后旧工具由实时门禁拒绝。目录要求根 NTR + 未隐藏 + tool + 有效通道配齐 + 本会话开关开启；有效模型与开关在 `consult` 执行侧仍实时复查，中途关闭后由 `consult` 兜底拒绝，中途开启则需对端重拉 `tools/list` 或新开 / 恢复会话。
- 设置页「测试顾问」按当前模式选合成输入与 prompt（tool 模式测咨询通路，仍是合成输入、不读真实会话、不回注）。

## §6 界面

- 设置页「顾问」页签顶部加模式切换（「按需询问 / 自动审查」双语），tool 模式下隐藏主动模式专属字段（节奏 / 介入方式 / 交付前审阅 / 单回合上限），保留默认通道 / 模型、兜底、推理强度、超时与隐藏 / 关闭 / 开启三级默认状态；文案说明 NTR 工具模式对新会话生效。
- composer 卡片显示当前模式与会话独立通道 / 模型选择；tool 模式不显示节奏进度，显示「按需询问：主模型需要时调用」。审阅 / 咨询活动移到会话顶部看板，显示进行中、真实位置、结果与次数；`tool-request` / `consult` / `returned` 使用人话标签，NTR 待确认建议在顶部处理，确认语义保持不变。
- 本文件 §4 的 guidance 由宿主展示为系统提示词，不属设置页文案预算。

## §7 验证

- 纯逻辑：`validateAdvisorPatch` / `parsePersistedAdvisor` 的 mode、默认值；tool / review 两套 prompt 与 note 的差异；中性失败文案；`shouldIsolateScope` / `bridgeKey` 的运行时标志；MCP schema 过滤与访问门禁。
- 服务：tool 模式下节奏钩子不审阅；`consult` 成功返回正文、各失败路径中性且不抛；并发/禁用/会话开关/根会话门槛；模式切换中止在飞咨询并重置节奏；原生活工具注册、per-agent 遮蔽、`agent/created` 对账、空白会话预设切换的会话类型失效；NTR 咨询取词含未提交尾段；ACP 咨询通路；活动与日志的 trigger/phase/delivery 字段。
- 界面：设置页模式切换与字段显隐、composer 卡片模式文案、活动摘要标签（中英串按既有 spec 习惯补钉）。
- 集成：真实子进程 mock ACP agent 的 NTR advisor MCP 注入（chat 独立进程、工具可调、回传中性/建议）；真实宿主 agent loop（testkit）验证 `agent/created` 公告完成后第一步工具与 `guidance` 可见、关闭会话不可见。
- 收尾：`npm run verify` 全绿；独立子代理审 diff 后处理必修项并提交；同提交更新 `AGENTS/architecture.md` §9、`AGENTS/protocol.md`、`AGENTS/state.md`、`AGENTS/ui.md`、`AGENTS/ui-panel.md` 与本方案状态。

## §8 明确不做

- 不把顾问实现成子代理（无 `acp_delegate` / `dsh-acp-subagents` 的会话、容量、目录与追问链路）。
- 不给工具模式再加 `maxInterventions` / 自动介入 / 待确认续轮。
- 不引入远程默认模式、远端策略或按模型目录自动推荐顾问（MiniMax 的 Apollo `default_mode` 不在本项目范围）。
- 不宣称 ACP 顾问物理只读（继续是「依赖对端 agent 自律的只读约束」）。
