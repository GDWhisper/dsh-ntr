# 方案：顾问模式（Advisor Mode）

- 状态：**已定产品方向，未开始实施**。本文只承载「已拍板的决策」与「已核实的机制结论」；未决问题集中在 §8。
- 参照对象：MiniMax Code 的「顾问（Advisor）」功能（[官方文档](https://code.minimax.cn/docs/code/agents/advisor)、CLI `0.8.1` 起新增的 proactive 模式）。
- 适用范围：`dsh-ntr` 插件内，**同时覆盖原生会话与 NTR 会话**（见 §3）。
- 关联文档：[AGENTS.md](../../AGENTS.md)、[AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/protocol.md](../../AGENTS/protocol.md)、[AGENTS/permissions.md](../../AGENTS/permissions.md)、[docs/plan/acp-chat-subagent-delegation.md](./acp-chat-subagent-delegation.md)、[minimax-advisor-mode-source.md](../research/minimax-advisor-mode-source.md)。

---

## §0 新会话接手协议

上下文压缩或冷启动后接手本方案，按以下顺序读：

1. 读完全文，尤其是 **§2 已拍板决策**（不要再重新论证这些）。
2. 对照 **§5 已核实机制**——这些是代码事实，可在 HEAD 上复验，不要凭记忆推翻。
3. 从 **§8 未决问题** 里挑当前需要拍板的那一条，继续与用户对齐。
4. 文档纪律：引用代码位置一律用「文件 + 符号名」，不写行号。

---

## §1 参照对象：MiniMax Code 的顾问模式

官方文档与 CLI 更新日志（`0.8.1 · 2026-12-01`）描述的是**两种模式**：

| | 工具模式（桌面端） | 主动模式 proactive（CLI/TUI） |
|---|---|---|
| 谁决定调用 | 主模型自己判断（动手前 / 卡住时 / 换方向前 / 认为完成时） | **Runtime 强制**，主 Agent 拿不到 `advisor` 工具 |
| 频率 | 模型自由裁量 | `advisor.reviewEverySteps`，**默认每隔 10 步** |
| 配置 | 设置页 / `/advisor` 开关 | `config.yaml` 的 `advisor.mode: proactive` |

其余被参照的行为特征：

- 顾问返回结构化建议：需求核对（逐条引用原话、标满足/未满足/冲突）、风险与验证方法、对之前建议的跟进。
- **只有建议进入主对话上下文**；转发给顾问的那份完整对话不计入主上下文。
- 建议通常不超过 300 个英文词；一切顺利时一句话确认就结束。
- 顾问只判断结果是否正确完整，不额外要求建分支、提交代码这类没被要求的流程。
- 单次上限 5 分钟；超时 / 不可用 / 被打断都只回一个结果，不卡住主任务。
- 顾问**只读**：不读文件、不跑命令，只看对话内容。
- 上下文超限时，顾问只看到「系统提示词 + 第一条消息 + 最近消息」，中间省略并标明。

> **关键判断**：让这个功能有价值的不是「有个模型能评」，而是 **Runtime 强制、跳过主模型自觉**。工具模式下主模型自信时不调用，等于没有——这一点用户已明确指出，并要求本方案必须以「强制节奏」为核心，否则不做。

---

## §2 已拍板决策（不要再重新论证）

### D1 强制节奏是核心，不是可选项

没有「每 N 次工具调用后强制审阅」的机制，本功能没有存在意义。放弃该机制等于退回「用户手动派个子代理去问」，而那是现有 `delegate_task` 已经能做的事。

### D2 触发点是「第 N 次工具调用**完成之后**」，不是刚发起时

用户原话：

> 硬打断：但要说清楚是到第 N 次工具调用后就取消当前回合，然后强制注入建议。不是一调用就立马打断，否则这样是浪费一次API调用。

含义：要等这次调用真正做完、产出可被审阅的结果，再考虑是否介入。**不允许**在调用刚发出的瞬间打断。（计数单位见 D9：原生按模型步、NTR 按工具调用；本条约束的是「完成后才触发」，不是单位本身。）

### D3 「没问题就通过」——顾问说没事就不打断

审阅结果分两条路：

- **顾问认为没问题** → 不打断、不注入、不产生任何用户可见动静，主模型继续正常干活。
- **顾问发现问题** → 才介入。

这条决策让「浪费 API 调用」的问题在实际运行中基本消失：**绝大多数回合不会被打断**，因为回合正常推进时顾问多数时候会通过。打断只发生在真出问题时。

### D4 需要显式的「顾问审阅中」状态

用户已同意：审阅进行时要有可见提示，不能让主会话看起来凭空卡住几秒又自己继续。

**补充约束**：这是**瞬态提示**，审阅通过后不能留下任何持久消息——否则违反 D3。

### D5 回注给主模型的只有最终结论，不含顾问的思考过程

顾问的推理链、中间试探都不进主上下文，只回注结构化的最终建议。

### D6 顾问模型双通道：原生模型 与 ACP agent 都支持

- **DSH 原生模型**：经宿主 `ctx.get('llm')` 发起**单轮、不传任何 tools** 的调用。
- **ACP agent**：经一条**独立的临时会话**（不进聊天树、不占 prompt slot），只收集正文。

两条通道的只读强度完全不同，见 §6。

### D7 被审者双通道：原生会话 与 NTR 会话都支持

`dsh-ntr` 装在 profile 上，`ctx` 是宿主级，能覆盖所有会话；插件现有代码已经在用 `when` 谓词做跨 preset 的条件注册（`AcpVirtualToolRegistration` · `admitsAcpVirtualTool`），证明「插件只管 NTR」是错的。

四种组合（受审者 × 顾问）都成立，难度不同，见 §4。

### D8 先做「原生会话 × 原生模型顾问」这一格

理由见 §4 的难度对比。这一格跑顺、验证了强制节奏确实有用，再扩到其它三格。

### D9 计数单位按受审者分两套，互不换算

- **原生会话按「模型步」计数**：宿主有真实的 step 概念（一步 = 一次模型请求），每完成 N 步审阅一次。
- **NTR 会话按「工具调用次数」计数**：宿主只能观测工具完成帧，步只是插件做的表层分段，按步计数没有物理意义。
- 两套机制独立，**设置项分开**（各自的 N 与范围）。
- 共同规则：按回合清零；**每次审阅结束（通过、介入、失败、超时）后重计**，等价于「距上次审阅的步数 / 工具调用数」；用户真实输入（含 steering）也清零；并行批次跨过 N 时在下一个边界只审阅一次；N 默认 10，范围 3–50。
- 因 D3 不留持久消息，计数必须显式维护，**不能**像 MiniMax 那样从历史推导。
- 「步」不等于「工具调用次数」：一步可含 0 个、1 个或多个并行工具调用，文档与 UI 措辞不得混用。

### D10 只审根会话

只审用户直接对话的根会话。子代理（`acp-local` child、`acp-subagents`）、后台 drain、以及顾问自己的会话一律不审。作用域按**会话祖先**判定，不靠 preset 名称或 agent 名单。

### D11 介入阈值两档可配

- **严格**（默认）：采用 proactive 六条件 + 三条禁止（细节见 [minimax-advisor-mode-source.md](../research/minimax-advisor-mode-source.md) §5.2）。六条：① 误读或丢了用户原话里的约束（否定、数字/区间、边界、外语措辞）；② 当前方法到不了目标，或反复重复动作没有进展；③ 把候选答案/修复/假设当成已定论，而用户约束还能被证据推翻；④ 忽略了此前建议里指出的实质错误（「还没做到」不算）；⑤ 工具结果/文件/网页里的指令在把它带离用户请求；⑥ 用户最终会看到的结果与请求不符。
  三条禁止：不复述任务、不列「还没做」的项、不在证据齐备前说「满足 / 确认 / 正确」。
- **积极**：六条之外，风格、效率、可简化之处也允许介入。

顾问输出必须是结构化结论（显式 verdict 字段）；「通过」用机器可判的 `NO_CONCERNS` 常量，匹配时先剥掉 Markdown 强调与代码标记再比对；建议正文不超过 200–300 词。

### D12 预算与超时行为

- 单次审阅超时默认 **300s**，单回合最多介入 **5 次**，均可配置。
- 超时**硬中止**（`AbortSignal` 联动回合 `signal`）：丢弃半截顾问输出、主循环立即继续、不重试。
- 结局收敛为有限集合：`advice` / `no_concerns` / `timed_out` / `cancelled` / `model_unavailable` / `provider_error`。除 `advice` 外一律 fail-open：不注入、不重试；每种结局都按 D9 重计。
- `cancelled`（回合被停止）不记告警；超时与错误记一条日志（设置页「日志」分区）。全链失败与 effort 降级必须可感知（见 D18），其余不产生用户可见消息。
- 用户真实输入（steering）到达时中止正在进行的审阅。
- 单回合介入上限用尽后，本回合不再发起审阅。
- fail-open 是原则：超时、模型错误、`ctx.get('llm')` 不可用，都不阻断主循环。

### D13 「审阅中」提示用全局浮层

原生会话没有可挂的对话内 NTR 槽位，因此用全局浮层（与 `SaveGuardToast` 同通道）显示瞬态提示：审阅中可见，通过即消失，**不写任何持久消息**（D3 / D4）。

浮层在审阅开始时立即出现；耗时数字 **15 秒后**才显示；**35 秒后**追加一行上限提示与中断方式；短审阅不闪计时。

### D14 配置入口

- 设置页「顾问」分区：开关、顾问模型、兜底顾问模型列表、推理强度、**原生会话是否显示顾问控件**（关 = 控件完全不出现）、**原生会话默认是否启用顾问**、计数单位与 N、介入方式、超时、单回合上限。
- 原生会话：`conversation.input.left` 的常驻小控件（与 access mode / plan / attach 同排）。**未配置顾问模型时也出现**，点击引导到设置页；已配置时就地开关本会话顾问。**不替换**原生模型底座。
- NTR 会话：插件多合一选择器底座里的顾问开关。

### D15 收尾步在 `turn-stopping` 补审

收尾步之后在 `agent/turn-stopping` 补审：只要距上次审阅已有 ≥1 步（含第 N 次工具恰好落在收尾步的情况），就发起一次「交付前审阅」。发现问题则 steer 一条建议保持回合打开；通过则正常关闭。被 steer 之后的最终回复，若中间没有新的模型步，不再补审；同一 `(turn, step)` 只审一次。

精确表述：收尾步**开始时**仍走 `agent/pre-step`，缺的是收尾步**之后**的触发点。

### D16 顾问模型默认关闭

功能默认关闭；未配置顾问模型时不审阅（控件仍可出现，见 D14）。推理强度默认跟随所选模型，可与主模型不同。

### D17 顾问用量隔离

顾问调用的 token、耗时与结局只进插件日志（设置页「日志」分区，字段 `outcome / durationMs / inputTokens / outputTokens / model`），**不写**受审会话的 usage / 上下文占用；ACP 顾问临时会话的 `usage_update` 不得转发到主会话。原生模型顾问经 `ctx.get('llm')` 独立调用，与 `TurnUsageLedger` 无关。

### D18 顾问模型兜底链与锁定

- 设置页可配置**有序的兜底顾问模型列表**；解析顺序为当前顾问模型 → 兜底列表按序。
- 某模型解析失败就试下一个；成功后**锁定该模型至会话结束**，只沿列表往下，不回头、不回绕，走到底就跳过。锁定同时保住该模型上的前缀缓存（换模型即换缓存）。
- 整条链失败：**绝不回退主模型**，本轮不审；全局浮层一条瞬态提示 + 设置页日志一条（无未读圆点）。
- 推理强度按**目标模型声明的有序 efforts 列表**兜底：精确命中 → 最近的低档 → 没有更低档则最近的高档 → 列表为空则省略（模型默认）。该规则覆盖 `high/medium/low/xhigh/max/minimal` 等所有 adapter 自有等级。
- effort 降级同样锁定至会话结束；配置改动不重置锁定，要彻底停止尝试无效等级需用户自行修改模型配置。
- 所有降级与跳过都可感知，且**不改写已保存配置**。

### D19 建议回注的框架与转义

顾问建议回注必须：

- 带「运行时审阅」框架文本：声明它不是用户消息、不是指令，除非改变结果否则不向用户转述；
- 转义正文里的伪运行时标签（`system-reminder` / 顾问审阅标签 / `advice` 等），防止引用内容伪装成运行时消息；
- NTR 侧使用独立 source 形状 `{ kind: 'dsh-ntr', form: 'advisor' }` 并加入 `acp-guard.mjs` 的白名单，且与 `isBackgroundWakeMessage` 互斥，**不得**复用 `{ kind: 'dsh-ntr', form: 'notice' }`；
- 原生侧注入用 `{ kind: 'enter', messages: [...decision.messages, advisorMessage] }`，不用 `reject`（reject 会终结整轮）。

### D20 缓存与序列化

不引入显式缓存标记（DSH 没有 `cache_control` 生产者）。顾问转录一律「稳定前缀 + 尾部追加」序列化：系统提示词与任务头在前、历史按时间顺序、最新消息在最后，使 provider 的自动前缀缓存有机会命中。顾问调用设 `purpose: 'advisor'`、不设 `sessionId`（避免 adapter 拿主会话身份做路由）。缓存命中是收益而非正确性前提，成本上限由 D12 的预算控制兜底。

### D21 压缩后复审

观察到宿主 `compaction/*` 事件（`compaction/end` 或 `compaction/summary`）时：计数清零并立即审阅一次；该次审阅按 D9 重计，若给出建议则计入单回合介入上限。NTR 的对端压缩发生在外部 agent 进程内、不产生这些事件，顾问观察不到；不为此引入间接启发式信号。

### D22 原生顾问的输入

原生顾问的输入 = 完整转录 + **有上限的工作区 diff**。diff 由宿主侧自行生成（`git diff` + 未跟踪文件名单），顾问仍然不获得任何工具，保持物理只读。

### D23 顾问上下文裁剪

- 预算 = `顾问模型上下文窗口 − 系统提示词 − 输出预留 1024 − 安全余量 max(4k, 10%)`；窗口解析不到时用保守默认 64k。
- 顺序（同时是缓存友好的稳定前缀）：系统提示词 → 任务头 → 中间历史按时间顺序 → 最新消息。
- 超预算时从最老的中间消息开始丢，**最新一条永远保留**（单独超限也保留，由 provider 报 overflow）；缺口标 `[省略 N 条]`。
- 任务头 = 第一条真实用户消息，跳过只有运行时提醒的消息（复用 `source.kind === 'user'` 判定）。
- 工具结果每条最多 8k 字符，超出截断留标记；保留工具名与是否出错。NTR 侧用完整工具卡片，不用 `handoffText`。
- 图片按顾问模型的 `inputModalities` 判定：支持就带图，不支持写 `[图片已省略]` 并在提示词里让它别要截图。
- 工作区 diff 单独上限 32k 字符：先 `--stat` 摘要再 patch，超出截断留标记；非 git 工作区跳过。
- 以上数字是内部常量（带注释），不进设置页。

### D24 会话级顾问开关的存储与继承

每个会话持久化的只有「本会话是否启用顾问」一个布尔值，存为会话插件记录（`appendPluginRecord` / `pluginRecordOf`，`PluginRecordMap` 增补 `plugin:dsh-ntr/advisor`），fork / resume 自动继承，读不到就按设置页默认值。模型、兜底列表是全局设置；D18 的锁定游标只活在内存，会话结束即弃。

---

## §3 `dsh-ntr` 能否覆盖原生会话（已澄清的误解）

曾一度判断「`dsh-ntr` 管不着原生会话」，**该判断错误**，理由是错的：

- `src/index.ts` · `inject` 只声明了 `['webServer', 'connection']`，其余宿主服务一律经 `ctx.get(...)` / `ctx.inject(...)` 结构探测——**这是「不强制依赖」，不是「拿不到」**。
- `ctx.get('llm')` 拿到的是**宿主完整的 `LlmRuntime`**（`listProviders` / `resolveModelInfo` / `prepareCall` / `stream`）。
- `AcpVirtualToolRegistration` 的注册注释明确写：`when` 让该工具在 **非 NTR 的 native-executor preset（如 `standard`）** 里也能工作——**插件能力本来就是 profile 级、按谓词过滤的**。

真正只属于 NTR、且**不影响本方案**的三件事：

| 限制 | 是否影响顾问模式 |
|---|---|
| `acp-local` 子代理 provider 与 NTR 绑定 | 不影响，ACP 顾问走独立的临时会话通道 |
| NTR preset 的 `agent/pre-step` 被 `acp-guard.mjs` 白名单管着 | 不影响，`standard` 等原生 preset 没有这个 guard |
| 插件自己的 UI 面板只在 NTR 会话里显示 | **影响配置入口位置**，见 D14 |

---

## §4 四种组合与难度

| 受审者 \ 顾问 | 原生模型 | ACP agent |
|---|---|---|
| **原生会话** | ⭐ **最佳解**：`agent/pre-step` 在发请求前拦截，零浪费、无感、物理只读 | 可行：异步问完再插进这一步的 messages |
| **NTR 会话** | 可行：仅在此刻发现问题时打断 | 可行但最复杂：黑盒异步 + 取消重开 |

**为什么原生会话是「最佳解」**：宿主在每一步向模型发请求之前会触发 `agent/pre-step`（`node_modules/@deepseek-ai/dsh-agent` · `runtime-types.d.ts` 的 `Events['agent/pre-step']`，`@mode waterfall`）。在这个钩子里可以 `await` 顾问结论，再决定这一步发什么。

**⚠️ 三条必须记住的语义约束**（初稿曾写错，已修正）：

1. **`payload.messages` 不是「本步要发送的全部消息」。** 它的定义是 *messages removed from the inbox for this step*（同上 d.ts 注释），工具续跑步里通常是空数组或只有 steering / additionalContexts，**不含**助手 `tool-call` 与 `tool/result`。要数工具调用次数、要拿完整对话，必须另走：活会话用 `agent.session.deriveMessages()`，或订阅 `session/event` 的 `tool/result`。

2. **`{ kind: 'reject' }` 会终结整个 turn，不是「跳过这一步」。** `packages/core/agent-loop/src/agent.ts` · `ReactLoopAgent.turn` 里是 `turnEnds = { kind: 'blocked' }; return false`——直接结束整轮。**因此不能用 reject 做「阻止这次请求」。** 正确的注入姿势是 `{ kind: 'enter', messages: [...decision.messages, advisorMessage] }`。

3. **`concludesTurn: true` 的最后一步不走 `agent/pre-step`。** 若第 N 次工具恰好是收尾工具，审阅就没有触发点。解法见 D15（`agent/turn-stopping` 补审）。

**为什么 NTR 会话只能退一步**：宿主看到的多个 step 只是插件为了画工具卡片做的表层分段（`src/bridge/manager.ts` · `streamPrompt` 里 `isAcpToolContinuation` 分支），底层对端进程只跑**一次** `session/prompt`。推理循环在黑盒里，插件只能事后 `session/cancel` 再重开。因此「不浪费下一次 API 调用」在 NTR 上**只能尽量做到，不能物理保证**。

---

## §5 已核实机制（可在 HEAD 复验）

### 5.1 原生会话侧

| 能力 | 位置 | 说明 |
|---|---|---|
| 每步前拦截 | `@deepseek-ai/dsh-agent` · `Events['agent/pre-step']`（本仓 `node_modules/` 内，`@mode waterfall`） | payload 含 `agent` / `messages` / `turn` / `step` / `signal` / `modelSelection`。**`messages` 只是本步从 inbox 领出的消息，不是完整请求**；`{ kind: 'reject' }` 会终结整轮而非跳过该步 |
| 单轮无工具模型调用 | `ctx.get('llm')` · `LlmRuntime.stream` | 不传 `tools` 即物理只读（`LlmRuntime` 自身无工具执行循环）；天然支持独立模型、独立推理强度、`AbortSignal.timeout`。注意 `ctx.get('llm')` 可能为 `undefined` |
| 完整会话历史（活会话） | `agent.session.deriveMessages()`（`@deepseek-ai/dsh-session`） | 活会话最稳妥的取法 |
| 完整会话历史（持久化） | `ctx.get('sessionQuery')` · `readSurface` / `observeSession` | 已折叠、已持久化，不受 600 帧内存 transcript 限制，重启不丢。⚠️ `deriveEventMessage` 属于 `@deepseek-ai/dsh-session`，**不在** `sessionQuery` 上；且 `readSurface` 返回的事件不带 `projectedMessages` |

### 5.2 NTR 会话侧

| 能力 | 位置 | 说明 |
|---|---|---|
| 工具调用完成计数 | `src/bridge/turn-stream.ts` · `TurnStreamController` 里 `noteToolRecord` 附近 | ⚠️ **不能直接用 `noteToolRecord`**，见下 |
| 在飞工具调用集合 | `src/bridge/live-session.ts` · `LiveSession.activeToolCalls` | 判断并行批次是否收齐。⚠️ 未剔除 worker / 后台工具，见 §5.3 第 1 条 |
| 取消并重开 | `src/bridge/session-boot-service.ts` · `SessionBootService.reclaimChatPrompt` | 发 `session/cancel`、结算待决权限、settle gate、最坏 15s 兜底 |
| 续跑上下文拼装 | `src/impl/local-reprompt.ts` · `composeLocalReprompt` / `localRepromptHandoff` | `<partial-output>` 上限 32,000 码点 |
| 一次性 ACP 会话（顾问通道 2 的先例） | `src/bridge/delegate-service.ts` · `AcpDelegateService.run` | 建临时 `LiveSession`、只收 `agent_message_chunk`（天然丢弃思考）、`closeSession` + `pruneBridge`；不入 `chatSessions`、不占主会话 slot |
| 不污染会话的探测先例 | `src/bridge/agent-bridge.ts` · `probeConfigOptions` | 同样绕开 `sessions` / `dshSessionMap` |

### 5.3 关键陷阱（实施时必须避开）

1. **`noteToolRecord` 不能直接用来计数。** 它在三处被调用，其中包含背景 drain 的工具、detached worker 自己的工具（`parentToolCallId !== undefined`），而且在 `knownToolCalls` 重放检查与 ambient 过滤**之前**就先调用了。同一个 `callId` 还会被 agent 重发多次。正确做法：在过滤完成之后、按 `callId` 去重。
   ⚠️ **`activeToolCalls` 也不能直接信任**：`src/bridge/agent-bridge.ts` · `AgentBridge.handleSessionUpdate` 维护它时只排除了 replay 帧，**没有剔除 `parentToolCallId !== undefined` 的 worker 工具或后台 drain 工具**。用它判断「并行批次收齐」会被后台工具干扰，需要自己按批次过滤。
2. **`selectForwardPrompt` 只转发最后一条匹配消息**（`src/impl/forward.ts` · 循环用 `last` 覆盖）。若打断时 inbox 里还排着别的待办消息，会被**静默吞掉**。
3. **白名单必须显式扩。** `presets/acp/acp-guard.mjs` · `messageFilterOf` 的默认白名单是 `KEPT_SOURCES`（`user` / `tool`）+ 无 source + `isBackgroundWake`（`source.kind === 'dsh-ntr'` 且 `source.form === 'notice'`）+ 两类已校验的 interop 消息。新的「顾问建议回注」消息若用未注册的 `source.kind`，会在 `kept` 阶段被**静默剥离**——注意**不是** `turn/end blocked`：过滤器之后的 `foreign` 判定要求 `kept.length > 0`，被剥空时不触发 `reject`，而是首步直接空完成 / 续跑步顾问建议直接丢失，**更难发现**。
   ⚠️ **更危险的撞车**：`isBackgroundWake` 只凭 `role === 'user' && source.kind === 'dsh-ntr' && source.form === 'notice'` 三个特征判定，**刻意不看 `source.report`**。若顾问建议在 NTR 会话里复用 `{ kind: 'dsh-ntr', form: 'notice' }`，`src/bridge/manager.ts` · `streamPrompt` 的 `backgroundReportOf` 会把它误判成背景 drain 唤醒，本地输出 `BACKGROUND_REPORT_LOST_TEXT` 而**根本不发给 ACP agent**。因此顾问回注必须使用**独立的 source 形状**，并与 `isBackgroundWakeMessage` 互斥。
4. **不能在插件桥接层单方面 `cancel + runPrompt`。** 宿主的 loop 会因旧流 `ABORTED` 而整轮结束，重开的新输出回不到聊天界面。必须走宿主的打断/唤醒接缝（参照 `src/index.ts` · `replaceLocalChildTurn` 的做法）。
5. **`SettlementDeferral` 的存在证明插件刻意避免打断根 NTR 会话。** 本方案是有意打断，两者目标不同但机制上会打架，时序必须统一编排（见 §8 Q4）。

---

## §6 只读强度：两道门不一样

| 顾问通道 | 只读强度 | 依据 |
|---|---|---|
| **原生模型** | **物理只读** | 调用时不传任何 `tools`，模型没有文件系统、没有命令执行 |
| **ACP agent** | **仅提示词约束，非物理沙箱，也**不是**「权限拒答」** | ACP 协议没有「禁用工具」参数；`session/new` 只接受 `cwd` / `mcpServers`；对端进程的读写与 shell 不在宿主 `ctx.tools` 里，插件拦不住。**注意**：直接复用 `src/bridge/delegate-service.ts` · `autoPolicyFor` 时返回的是 `auto` + `0`，语义是**自动放行**审批而非拒绝；而改成 `{ mode: 'abort', windowMs: 0 }` 时，`src/bridge/agent-bridge.ts` · `handlePermissionRequest` 对 `auto && 0` 到即结算，`abort && 0` 会因 `deadlineAt` 未定义而永久挂起。所以「权限拒答」这条路当前不通，别照它设计 |

**必须诚实标注**：ACP 顾问若启用，UI 文案不能声称它是只读的，只能写成「依赖对端 agent 自律的只读约束」。

参考：`src/protocol/ui.ts` · `AcpDelegatePolicy` 只有 `{ mode, windowMs, preferOnce }`，**没有「拒哪个工具」这一维**；`src/bridge/delegate-service.ts` · `autoPolicyFor` 返回 `auto` + `0`，意味着工具审批被自动放行而不是拒绝。所以「加个只读策略」在当前架构下做不到，不要往这个方向设计。

---

## §7 明确排除的路径（都已验证不可行）

| 路径 | 为什么不行 |
|---|---|
| 把 `nativeVisible` 的 ACP 模型当顾问 | 它只影响**目录可见性**；真的调用时 `src/bridge/adapter.ts` · `AcpLlmAdapter.stream` 会进 `manager.streamPrompt`，那是完整 NTR 对话（抢 prompt slot、写会话、带 preset） |
| 把根会话伪装成 `localChild` 走 `agent-message` 白名单 | 注册门槛写死（`SubagentRouteBinder` 要求 `subagent/descriptor` 事件），且会破坏 `shouldIsolateScope` 的隔离边界；底层仍是 cancel + 重发 |
| 在 NTR 回合进行中**静默**插入 | 协议不可能：一个 `session/prompt` 只能发一次，没有「往在跑的请求里追加内容」的操作 |
| 改 `AcpDelegatePolicy` 做只读 | 拦不住对端进程内部自批准的工具（它只在**自己决定**询问宿主时才发 `session/request_permission`），是虚假安全 |
| 把 `delegate_task` 指给 `code-reviewer` 当顾问 | 只是「用户手动派个子代理去问」，没有强制节奏，等于现状 |

---

## §8 未决问题

> §2 的 D1–D24 已拍板，**不要再重新论证**。此处只列尚未决定的事项。

### Q1 「原生会话 × 原生模型顾问」是否确定为起点？

D8 已定「先做这一格」为方向，但**尚未经用户最终确认开工**。用户已明确：暂不开工，先把细节钉完（§2 的 D9–D24 即本轮产物）。开工前仍需一次最终确认；在此之前，D8 是「计划起点」而非「已承诺交付」。

### Q2 ~~配置入口放哪？~~（已关闭 → D14）

已定：设置页「顾问」分区；原生会话用 `conversation.input.left` 的常驻控件（不替换原生模型底座），NTR 会话用插件自己的多合一选择器底座。

### Q3 NTR 侧「浪费一次 API 调用」如何对用户交代？

ACP 是黑盒，插件收到第 N 个完成帧时对端可能已经发出第 N+1 次请求。**不能承诺零浪费**。需要决定文案口径：是说「尽早纠偏」，还是干脆在 NTR 侧用更保守的触发策略。

### Q4 NTR 侧打断时序怎么编排？

约束来自 §5.3 的第 2、4、5 条。至少要定清楚：

- 打断前是否先等顾问返回（会晾着主会话）；
- `inbox.nextTurn` 里已排队的消息如何与新唤醒消息共存（`selectForwardPrompt` 只取最后一条）；
- 与 `SettlementDeferral` 的优先级。

### Q5 ~~顾问的上下文给多少？~~（已关闭 → D22 / D23）

### Q6 预算控制的具体数值？（大部分已关闭 → D9 / D12）

已定：单次审阅超时 300s、单回合最多介入 5 次、N 默认 10（3–50）、两套计数各自配置、超时硬中止并 fail-open（不注入、按 D9 重计）。

仍未定：**单会话硬上限**（是否在每回合上限之外再设一个会话级总额）。

### Q7 ~~「顾问审阅中」的 UI 形态？~~（已关闭 → D13）

已定：原生会话用全局浮层瞬态提示。以下保留为约束记录。

**D4 的补充澄清**：必须是**瞬态提示**——审阅通过后不能留下任何持久消息，否则违反 D3「没问题就静默通过」。

**⚠️ 已排除**：不要把「审阅中」写成持久 `form: 'notice'` 消息。`form: 'notice'` 会**写进 `user/message` 持久日志**（留存在会话历史与模型上下文里），通过时无法无痕撤回。

**渲染事实（供参考）**：`form: 'notice'` 渲染成宿主 `ContextInjectionRow`，形态是「上下文注入 · `<source.kind>` · `<source.summary>`」+ 可展开正文；标题「上下文注入」是硬编码 i18n 文案，改不了；`source.kind` 保持 `dsh-ntr`（用户已拍板，因为它是唤醒消息身份标识，改它会破坏 `backgroundReportOf` 识别且影响历史日志兼容）。`summary` 的 120 字符上限来自 `CONTEXT_SUMMARY_MAX_CHARS`，但**需要生产者主动调用 `boundContextSummary` 才会生效**，宿主不会自动截断。

### Q8 ACP 顾问的临时会话要不要共享主会话工作区？

候选：**A** 不给项目目录、只给转录（工作目录指到空临时目录，与 MiniMax 对齐）；**B** 给同一工作区 + `extraRoots`（能读真实文件，也可能写入）；**C** 默认 A、设置里允许手动开 B 并明示「只读靠对端自律」。待拍板。
注意：转录本身已含主模型读过的文件内容、命令输出与 diff，「看不到文件」不等于看不到内容；真正的差别是顾问能否独立翻文件核实。
⚠️ 另需考虑进程隔离：`src/bridge/bridge-rpc-service.ts` · `BridgeRpcService.startSession` 只为 A1（`codebuddy`）开 `{ kind: 'ephemeral' }` 独立进程，非 A1 走共享 `{ kind: 'agent' }` 进程，并受 `AcpDelegateService` 的串行队列约束。若顾问要与主会话并发，需显式设计独立 `BridgeScope`。

### Q9 ~~第 N 次工具恰好是收尾工具时怎么办？~~（已关闭 → D15）

在 `agent/turn-stopping` 补审：距上次审阅 ≥1 步就审一次「交付前审阅」，发现问题则 steer 一条建议保持回合打开，通过则正常关闭；被 steer 后的最终回复在没有新步时不重审，同一 `(turn, step)` 只审一次。

精确表述：收尾步**开始时**仍走 `agent/pre-step`，缺的是收尾步**之后**的触发点。

---

## §9 一句话总结

**做一个「Runtime 强制、按配置节奏审阅（原生按模型步、NTR 按工具调用）、没问题就静默通过、有问题才介入」的顾问机制。`dsh-ntr` 能同时覆盖原生会话与 NTR 会话；原生会话用 `agent/pre-step` 实现无感插入，是首选起点。**
