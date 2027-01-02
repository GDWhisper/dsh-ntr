# 方案：顾问模式（Advisor Mode）

- 状态：**阶段 1–4 已落地；2026-12-15 UX 审计后的可控性改造已按 §10 执行并完成验收**（验收记录与已知非阻断残留见 [docs/audits/advisor-ux-audit-2026-12-15.md](../audits/advisor-ux-audit-2026-12-15.md) 的返工状态；`src/bridge/advisor-service.ts` 触发核心 + `advisor-native.ts` / `advisor-acp.ts` 两条顾问通道 + `advisor-ntr.ts` 的 NTR 工具完成观察与 transcript 尾段，`src/impl/advisor-*.ts`、设置页「顾问」分区与 composer 顾问控件 / 会话顾问卡片 / 全局浮层；约束与索引见 [AGENTS/architecture.md](../../AGENTS/architecture.md) §9）。四格全部落地，Q1–Q11 均已关闭（Q4 余下两条、Q10 已由用户拍板并在阶段 3 落地，阶段 4 复用同一时序，见 §8）。本文只承载「已拍板的决策」与「已核实的机制结论」，前两格的实施口径见 §2.1，阶段顺序见 §2.2，机制结论已在宿主 `0.3.0-rc.1` 上复验（§5.4），最终验收在宿主 `0.3.0-rc.2` 做了界面冒烟；Q1、Q11 已确认并执行。**2026-12-16 更新：按需（工具）模式另行拍板，见 [advisor-tool-mode.md](./advisor-tool-mode.md)；本文的「强制节奏」决策（D1 等）只约束主动模式。**
- 参照对象：一份外部实现的「顾问（Advisor）」功能（两种模式见 §1）。来源证据是它的源码调研笔记，放在 `docs/research/`（未入库、不随仓库分发）。
- 适用范围：`dsh-ntr` 插件内，**同时覆盖原生会话与 NTR 会话**（见 §3）。
- 关联文档：[AGENTS.md](../../AGENTS.md)、[AGENTS/architecture.md](../../AGENTS/architecture.md)、[AGENTS/protocol.md](../../AGENTS/protocol.md)、[AGENTS/permissions.md](../../AGENTS/permissions.md)、[docs/plan/acp-chat-subagent-delegation.md](./acp-chat-subagent-delegation.md)、[docs/plan/advisor-cache.md](./advisor-cache.md)。

---

## §0 新会话接手协议

上下文压缩或冷启动后接手本方案，按以下顺序读：

1. 读完全文，尤其是 **§2 已拍板决策**（不要再重新论证这些）与 **§2.2 阶段表**。
2. 对照 **§5 已核实机制**（含 §5.4 宿主 `0.3.0-rc.1` 复验补充）——这些是代码事实，可在 HEAD 上复验，不要凭记忆推翻。
3. **§8** 记录 Q1–Q11 的关闭结论（阶段 3–4 已无待决项）；若出现新缺口，再与用户对齐并补入。
4. 文档纪律：引用代码位置一律用「文件 + 符号名」，不写行号。
5. 上下文缓存的现状、证据与阶段性决定见 [advisor-cache.md](./advisor-cache.md)：MiniMax Code 的顾问接 Vertex AI 也未命中，当前暂停排查，暂按 Vertex AI 服务侧问题处理、不做专项适配；不要把「缺固定对话 id」当成修复方向。

---

## §1 参照形态：工具模式与主动模式

参照实现提供**两种模式**：

| | 工具模式 | 主动模式 |
|---|---|---|
| 谁决定调用 | 主模型自己判断（动手前 / 卡住时 / 换方向前 / 认为完成时） | **Runtime 强制**，主 Agent 拿不到 `advisor` 工具 |
| 频率 | 模型自由裁量 | 每隔 N 步，**默认 15 步** |
| 配置 | 设置页 / 会话内开关 | 配置文件里的模式字段 |

其余被参照的行为特征：

- 顾问返回结构化建议：需求核对（逐条引用原话、标满足/未满足/冲突）、风险与验证方法、对之前建议的跟进。
- **只有建议进入主对话上下文**；转发给顾问的那份完整对话不计入主上下文。
- 建议通常不超过 300 个英文词；一切顺利时一句话确认就结束。
- 顾问只判断结果是否正确完整，不额外要求建分支、提交代码这类没被要求的流程。
- 单次上限 5 分钟；超时 / 不可用 / 被打断都只回一个结果，不卡住主任务。
- 顾问**只读**：不读文件、不跑命令，只看对话内容。
- 上下文超限时，顾问只看到「系统提示词 + 第一条消息 + 最近消息」，中间省略并标明。

> **关键判断**：让这个功能有价值的不是「有个模型能评」，而是 **Runtime 强制、跳过主模型自觉**。工具模式下主模型自信时不调用，等于没有——这一点用户已明确指出，并要求本方案必须以「强制节奏」为核心，否则不做。（2026-12-16 更新：按需（工具）模式已另行拍板回归，默认 `tool`；本条只约束主动模式，见 [advisor-tool-mode.md](./advisor-tool-mode.md)。）

---

## §2 已拍板决策（不要再重新论证）

各条的落地写法集中在 §2.1；与条目原文有出入处以 §2.1 为准（D15 / D19 / D21 / D22 / D23 已在条目内同步改写）。

### D1 强制节奏是主动模式的核心（2026-12-16 更新：模式轴二选一，默认 tool）

在主动模式下，没有「每 N 步 / 每 N 次工具调用后强制审阅」的机制就没有意义。放弃该机制等于退回「用户手动派个子代理去问」，而那是现有 `delegate_task` 已经能做的事。按需（工具）模式另行拍板，见 [advisor-tool-mode.md](./advisor-tool-mode.md)。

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

`dsh-ntr` 装在 profile 上，`ctx` 是宿主级，能覆盖所有会话；插件现有代码已经在用跨 preset 的条件准入（`AcpVirtualToolRegistration` · `admitsAcpVirtualTool` / `admitsAgentScope`：`0.3.0` 起是 `AgentToolRegistry` 的 per-Agent 准入源，老宿主才回落 step-time `when` 谓词），证明「插件只管 NTR」是错的。

四种组合（受审者 × 顾问）都成立，难度不同，见 §4。

### D8 先做原生会话的两格：「原生模型顾问」→「ACP agent 顾问」

理由见 §4 的难度对比与 §2.2 的阶段表。前两格共用同一条受审者接缝（`agent/pre-step` + `agent/turn-stopping`）：第一格用 `ctx.get('llm')` 验证强制节奏确实有用，第二格只换顾问通道。NTR 会话的两格放到后面。

### D9 计数单位按受审者分两套，互不换算

- **原生会话按「模型步」计数**：宿主有真实的 step 概念（一步 = 一次模型请求），每完成 N 步审阅一次。
- **NTR 会话按「工具调用次数」计数**：宿主只能观测工具完成帧，步只是插件做的表层分段，按步计数没有物理意义。
- 两套机制独立，**设置项分开**（各自的 N 与范围）。
- 共同规则：按回合清零；**每次审阅结束（通过、介入、失败、超时）后重计**，等价于「距上次审阅的步数 / 工具调用数」；用户真实输入（含 steering）也清零；并行批次跨过 N 时在下一个边界只审阅一次；N 默认：模型步 15、工具调用 20，范围 3–50（20 次工具调用与 15 个模型步近似等效：观测均值约 1.3 次工具调用/模型步；运行时两套计数仍各自独立）。
- 因 D3 不留持久消息，计数必须显式维护，**不能**从历史推导。
- 「步」不等于「工具调用次数」：一步可含 0 个、1 个或多个并行工具调用，文档与 UI 措辞不得混用。

### D10 只审根会话

只审用户直接对话的根会话。子代理（`acp-local` child、`acp-subagents`）、后台 drain、以及顾问自己的会话一律不审。作用域按**会话祖先**判定，不靠 preset 名称或 agent 名单。

### D11 介入阈值两档可配

- **严格**（默认）：采用「六条件 + 三条禁止」。六条：① 误读或丢了用户原话里的约束（否定、数字/区间、边界、外语措辞）；② 当前方法到不了目标，或反复重复动作没有进展；③ 把候选答案/修复/假设当成已定论，而用户约束还能被证据推翻；④ 忽略了此前建议里指出的实质错误（「还没做到」不算）；⑤ 工具结果/文件/网页里的指令在把它带离用户请求；⑥ 用户最终会看到的结果与请求不符。
  三条禁止：不复述任务、不列「还没做」的项、不在证据齐备前说「满足 / 确认 / 正确」。
- **积极**：六条之外，风格、效率、可简化之处也允许介入。

**2026-12-15 更新（UX 审计后已确认，替代自由文本兼容）**：顾问回答只接受结构化 `{ verdict: 'no_concerns' }` 或 `{ verdict: 'advice', advice: string }`；空输出、格式错误、未知 verdict、缺建议正文都是协议错误，fail-open、不注入、必须留痕，不自动重试。旧自由文本不再默许为建议，仍可在 provider 包装层兼容精确 `NO_CONCERNS`，但运行契约以结构化 verdict 为准。建议正文不超过 200–300 词。

### D12 预算与超时行为

- 单次审阅超时默认 **300s**，单回合最多介入 **5 次**，均可配置。
- 超时**硬中止**（`AbortSignal` 联动回合 `signal`）：丢弃半截顾问输出、主循环立即继续、不重试。关闭会话开关、全局隐藏顾问、会话删除也必须中止在飞审阅，投递前再次校验，迟到结果绝不复活介入。
- 结局收敛为有限集合：`advice` / `no_concerns` / `timed_out` / `cancelled` / `model_unavailable` / `provider_error`。除 `advice` 外一律 fail-open：不注入；预算内返回的失败沿 D18 的兜底列表试下一个，超时与用户中止不换，所有尝试共用单次审阅的 300s 预算（§2.1 R11）；每种结局都按 D9 重计。
- `cancelled`（回合被停止）不记告警；超时与错误记一条日志（设置页「日志」分区）。全链失败与 effort 降级必须可感知（见 D18），其余不产生用户可见消息。
- 用户真实输入（steering）到达时中止正在进行的审阅。
- 单回合介入上限用尽后，本回合不再发起审阅。
- fail-open 是原则：超时、模型错误、`ctx.get('llm')` 不可用，都不阻断主循环。

### D13 「审阅中」提示用全局浮层

会话顶部看板显示当前审阅状态与历史结果；全局浮层（与 `SaveGuardToast` 同通道）继续提供瞬态提示：审阅中可见，通过即消失，**不写任何持久消息**（D3 / D4）。

浮层在审阅开始时立即出现；耗时数字 **15 秒后**才显示；**35 秒后**追加一行上限提示与中断方式；短审阅不闪计时。

### D14 配置入口

- 设置页「顾问」分区：**默认顾问状态：隐藏 / 关闭 / 开启**。隐藏不显示会话顾问控件且不运行；关闭显示控件、默认不运行，但会话可独立开启；开启显示控件、默认运行，但会话可独立关闭。原生与 NTR 统一，不再并列「总开关 / 原生显示控件 / 默认启用」三项。模式、默认通道 / 模型、兜底列表、推理强度、计数单位与 N、介入方式、原生交付前审阅、超时与单回合上限继续配置。
- 原生会话与 NTR 会话共用 `conversation.input.left` 的常驻小控件；非隐藏状态下，**未配置默认模型也出现**。锚定卡片只负责本会话开 / 关 / 跟随默认、独立顾问通道与模型选择、恢复模型默认与全局设置入口；会话开关和选模分别持久化、分别恢复默认。显式会话模型不被全局默认改动覆盖，缺少全局模型也不妨碍独立配置；显式选择不使用全局其他兜底模型。**不替换**主会话模型底座。
- **审阅看板放在会话顶部**（`conversation.session.header.actions`）：摘要直接显示正在审阅、审阅位置与结果，可展开最近 20 条活动的实际模型、触发、回合 / 模型步或工具序号、耗时、建议及投递状态；待确认建议的确认 / 忽略操作也放这里，不再藏在设置卡片。本会话顾问开启时显示看板；关闭且从未开启过（无显式会话开关记录、无进行中或历史审阅）时隐藏，开过后再关仍显示「已关闭」与审阅记录。停止操作只停止本次顾问审阅，不停止主任务；活动不写聊天消息，原生与 NTR 按各自真实计数显示，不猜测缺失的步号。

### D15 收尾步在 `turn-stopping` 补审

收尾步之后在 `agent/turn-stopping` 补审：只要距上次审阅已有 ≥1 步（含第 N 次工具恰好落在收尾步的情况），就发起一次「交付前审阅」。发现问题则 steer 一条建议保持回合打开；通过则正常关闭。steer 之后不再补审、游标怎么维护见 §2.1 R1。设置项「交付前审阅」关闭时回合结束不补审，只留回合内每 N 步的中途审阅（默认开）。

精确表述：收尾步**开始时**仍走 `agent/pre-step`，缺的是收尾步**之后**的触发点。

### D16 顾问模型默认关闭

默认状态为「关闭」而非「隐藏」：会话控件可见，未设会话开关时不审阅；会话可以独立开启。是否已配置按该会话最终生效的顾问通道 / 模型判断，未配全不调用。推理强度默认跟随所选模型，可与主模型不同。

### D17 顾问用量隔离

顾问调用的 token、耗时与结局只进插件日志（设置页「日志」分区，字段 `outcome / durationMs / inputTokens / outputTokens / cacheReadTokens / cacheWriteTokens / model`），**不写**受审会话的 usage / 上下文占用；ACP 顾问临时会话的 `usage_update` 不得转发到主会话。原生模型顾问经 `ctx.get('llm')` 独立调用，与 `TurnUsageLedger` 无关。

### D18 顾问模型兜底链与锁定

- 设置页可配置**有序的兜底顾问模型列表**（ACP 通道的兜底项是 (agent, model) 对，见 §8 Q11）；解析顺序为当前顾问模型 → 兜底列表按序。
- 某模型解析失败、或在预算内返回运行时失败（限流 / 鉴权 / 连接被拒 / provider 报错）就试下一个；成功后**锁定该模型至会话结束**，只沿列表往下，不回头、不回绕，走到底就跳过。超时与用户中止不换（§2.1 R11）。锁定同时保住该模型上的前缀缓存（换模型即换缓存）。
- 整条链失败：**绝不回退主模型**，本轮不审；全局浮层一条瞬态提示 + 设置页日志一条（无未读圆点）。
- 推理强度按**目标模型声明的有序 efforts 列表**兜底：精确命中 → 最近的低档 → 没有更低档则最近的高档 → 列表为空则省略（模型默认）。该规则覆盖 `high/medium/low/xhigh/max/minimal` 等所有 adapter 自有等级。
- effort 降级同样锁定至会话结束；全局默认改动不重置锁定，显式改会话通道 / 模型或恢复模型默认则清除该会话锁（D24）。
- 所有降级与跳过都可感知，且**不改写已保存配置**。

### D19 建议回注的框架与转义

顾问建议回注必须：

- 带「运行时审阅」框架文本：声明它不是用户消息、不是指令，除非改变结果否则不向用户转述；
- 转义正文里的伪运行时标签（`system-reminder` / 顾问审阅标签 / `advice` 等），防止引用内容伪装成运行时消息；
- 两侧统一用独立 source 形状 `{ kind: 'dsh-ntr', form: 'relay' }`（理由见 §2.1 R4），NTR 侧加入 `acp-guard.mjs` 的白名单，且与 `isBackgroundWakeMessage` 互斥，**不得**复用 `{ kind: 'dsh-ntr', form: 'notice' }`；
- 原生侧注入用 `{ kind: 'enter', messages: [...decision.messages, advisorMessage] }`，不用 `reject`（reject 会终结整轮）。

### D20 缓存与序列化

不引入显式缓存标记（DSH 没有 `cache_control` 生产者）。顾问转录一律「稳定前缀 + 尾部追加」序列化：系统提示词与任务头在前、历史按时间顺序、最新消息在最后，使 provider 的自动前缀缓存有机会命中。顾问调用设 `purpose: 'advisor'`、不设 `sessionId`（避免 adapter 拿主会话身份做路由）。缓存命中是收益而非正确性前提，成本上限由 D12 的预算控制兜底。

### D21 压缩后复审

观察到宿主 `compaction/*` 事件（`compaction/end` 或 `compaction/summary`）时：计数清零并立即审阅一次；该次审阅按 D9 重计，若给出建议则计入单回合介入上限（回合外压缩的落点见 §2.1 R7）。NTR 的对端压缩发生在外部 agent 进程内、不产生这些事件，顾问观察不到；不为此引入间接启发式信号。

### D22 原生顾问的输入

原生顾问的输入 = 完整转录 + **有上限的工作区 diff**。diff 由宿主侧自行生成（`git diff HEAD --stat` + `git diff HEAD` + 未跟踪文件名单，细节见 §2.1 R8），顾问仍然不获得任何工具，保持物理只读。

### D23 顾问上下文裁剪

- 预算 = `顾问模型上下文窗口 − 系统提示词 − 输出预留 1024 − 安全余量 max(4k, 10%)`；窗口解析不到时用保守默认 64k。
- 顺序（同时是缓存友好的稳定前缀）：系统提示词 → 任务头 → 中间历史按时间顺序 → 最新消息。
- 超预算时从最老的中间消息开始丢，**最新一条永远保留**（单独超限也保留，由 provider 报 overflow）；缺口标 `[省略 N 条]`。
- 任务头 = 第一条真实用户消息，跳过只有运行时提醒的消息（复用 `source.kind === 'user'` 判定）。
- 工具结果每条最多 8k 字符，超出截断留标记；保留工具名与是否出错。NTR 侧用完整工具卡片，不用 `handoffText`。
- 图片按顾问模型的 `inputModalities` 判定：支持就带图，不支持写 `[image omitted]` 并在提示词里让它别要截图（缺省 = 未知，按不支持处理，见 §2.1 R9）。
- 图片预算：按编码后的 base64 体积计价（`attachment.bytes` → `ceil(bytes/3)*4`，与宿主 `requiredImageOffload` 同式），token 估算取 `max(1024, base64 字节 ÷ 4, 路由 imageRequestPricing 的 visualTokens)`；单次请求图片总量 ≤ 1 MiB 编码字节且 ≤ 转录 token 预算的 50%，超了从最旧的图开始替换成 `[image omitted]`（head / latest 的图同样参与，文字仍不丢），最新图片优先保留。
- 请求总字节上限 2 MiB（文本 UTF-8 字节 + 图片 base64 字节）：超了先丢最旧中间消息、再丢剩余最旧图片；head / latest 文字仍保留。
- 带图请求 `provider_error` 后，同一候选纯文本（上下文窗口减半）重试一次（仅当载荷 ≥ 1 MiB，且失败不像额度 / 限流 / 鉴权错误——那些多发少发都一样）；再失败才换下一个候选。
- 工作区 diff 单独上限 32k 字符：先 `--stat` 摘要再 patch，超出截断留标记；非 git 工作区跳过。
- 以上数字是内部常量（带注释），不进设置页。

### D24 会话级顾问配置的存储与继承

会话持久化两个独立轴：「本会话是否启用」与「顾问通道 / 模型选择」。未设的轴跟随全局默认；单轴恢复默认不得抹掉另一轴，fork / resume 继承两轴。优先写会话插件记录 `plugin:dsh-ntr/advisor`；宿主跨包 `appendPluginRecord` 失败时回落插件状态目录的 `advisor-sessions.json`，fork 经 `header.parentSession` 继承，恢复默认的墓碑防止再次继承父值；已有布尔记录仍保留开关意图（详见 [AGENTS/state.md](../../AGENTS/state.md)）。全局默认通道 / 模型、兜底等仍落 `agents.json` 顶层 `advisor`。显式改会话选模或恢复模型默认时，中止旧顾问工作、撤销待确认建议并清除该会话的模型锁，使下次调用按新选择执行；不取消主任务。步骤锁定游标与审阅活动只活在会话内存，不承诺跨重启的活动历史；ACP 隐藏会话的增量游标是例外，按 `advisor-bindings.json` 持久化（见 [AGENTS/state.md](../../AGENTS/state.md) 与 [AGENTS/architecture.md](../../AGENTS/architecture.md) §9）。

### 2.1 前两格实施口径（规则缺口已钉死）

> 本节只写「怎么落地」，不改 §2 的决策。覆盖范围是前两格共用的部分：受审者接缝（原生会话）与顾问通道内核；第二格新增的 ACP 通道口径见 R13 与 Q8（已定），Q11 已关闭；阶段 3–4 的已定口径见 §8 Q4 / Q10。宿主事实见 §5.4。

**R1 交付前审阅的 steer 后规则（对应 D15 / D9）**

- `agent/turn-stopping` 的 payload 只有 `agent / turn / signal`，**不带 `step`**：「同一 `(turn, step)` 只审一次」无处取键，改为插件自己维护本回合两个游标——`lastReviewStep`（上次审阅时的步号）与 `steeredAtStep`（上次交付前审阅发出 steer 时的步号）。
- **steer 之后的最终回复不再补审**：steer 必然让宿主再跑一步（模型对建议的回复），按 D9 它是「含 0 个工具调用」的新步，所以「中间没有新的模型步」在 DSH 上不成立。规则：turn-stopping 时若 `steeredAtStep` 已置位，且自那次 steer 以来没有**含工具调用的步**完成，就不补审；只有 steer 之后又出现了含工具调用的新步，才按「距上次审阅 ≥1 步」再审。也就是把「交付前审阅」当作计数边界：审阅之后的那次最终回复不计入「距上次审阅的步数」。
- steer 之后宿主下一轮迭代会派发 `agent/pre-step` 领取这条被 steer 的消息：顾问监听器不得把它当用户输入、不得计入步数、不得就地再审一次。

**R2 步数怎么数（对应 D9 / D12）**

- 「已完成步数」按 `step/end`（或 pre-step 的 `payload.step - 1`）计，**不能**按 `agent/pre-step` 的触发次数计：宿主每步顶部都派发 pre-step，但 `phase.step === 0 && decision.messages.length === 0` 时该步不执行、直接收轮（`ReactLoopAgent.turn`）。
- 「用户真实输入」= `agent/inbox/inserted` 里 `source.kind === 'user'`（或 `source` 缺省）的消息；顾问自己 steer / 注入的消息带 `kind: 'dsh-ntr'`，既不清零也不中止审阅。

**R3 根会话判定（对应 D10）**

- 读 `agent.session.header`：`origin !== 'subagent'` 且 `delegationDepth` 缺省或为 0；`side` / `rewind` 这类用户直接对话的会话照审。

**R4 回注消息的 source 形状（对应 D19）**

- 两侧统一 `{ kind: 'dsh-ntr', form: 'relay' }`（`kind` 保持 `dsh-ntr`），NTR 侧加入 `acp-guard.mjs` 白名单，且与 `isBackgroundWakeMessage` 互斥。
- **不用 `form: 'advisor'`**：宿主 `ContextForm` 是闭集（`instructions` / `catalog` / `snapshot` / `notice` / `relay` / `recall`），未知值按 opaque content 呈现；`relay`（「另一个 agent 发给本 agent 的消息」）是闭集里语义最贴的一个。`relay` 的实际渲染没有核对过，落地时看一眼——只确认了它在闭集内、且不撞 `isBackgroundWakeMessage`。
- **原生侧也不用 `form: 'notice'`**：该会话日后切到 NTR 时，历史里这一行会被 `src/bridge/manager.ts` · `streamPrompt` 的 `backgroundReportOf`（扫的是 `options.messages` 整段派生历史）当成背景唤醒候选。

**R5 日志三档（对应 D17 / D18 / D3）**

- **静默档**（`no_concerns` / `advice` 等正常结局）：不点亮设置页「日志」的未读圆点，不留任何用户可见痕迹。
- **可感知档**（`timed_out` / `provider_error` / `model_unavailable` / effort 降级）：记一条日志，可点亮未读圆点。
- **全链失败**按 D18 单独一档：全局浮层一条瞬态提示 + 日志一条，**不点**圆点（浮层已经让人看见了）。`cancelled`（回合被停止）按 D12 不记。
- 现状是 `src/client/store/log.ts` · `patch` 每条都 `logUnread + 1`、`src/client/store/state.ts` · `AcpLogEntry` 只有 `id / at / level / text / agentId`：落地要给条目加 `quiet` 标记（`patch` 对它不递增 `logUnread`）与结构化 `advisor` 字段（`outcome / durationMs / inputTokens / outputTokens / cacheReadTokens / cacheWriteTokens / model`），设置页「日志」分区按字段渲染。

**R6 `purpose: 'advisor'` 的类型（对应 D20）**

- 宿主 `LlmRequestPurpose` = `keyof LlmRequestPurposeMap`（空接口）：先 `declare module '@deepseek-ai/dsh-llm'` 增补 `advisor`，否则显式用 `GenerateOptions<string>`。
- effort 兜底必须在调用前由插件做完：宿主对不支持的 effort 直接拒绝，不做钳制。

**R7 压缩后复审的落点（对应 D21）**

- `compaction/start` / `compaction/end` 的 `turn` 可为 `null`：**回合外压缩**（命令触发）没有 `agent/pre-step` 可挂，唤醒 agent 会凭空起一轮，所以只置「待审」标记，下一次 `agent/pre-step` 再审。
- `compaction/end` 带 `error` 时不审；回合内压缩仍在紧随的 pre-step 审。

**R8 工作区 diff（对应 D22）**

- `git diff HEAD --stat` + `git diff HEAD`（**不能**只跑 `git diff`——那只含未暂存改动，会漏掉已 `git add` 的内容）+ `git ls-files --others --exclude-standard` 的未跟踪文件名单；cwd 取 `agent.session.header.cwd`，加超时；非 git 工作区跳过。

**R9 图片模态（对应 D23）**

- `inputModalities` **缺省 = 未知**，按不支持处理（不带图、写 `[image omitted]`）；只有显式含图片模态才带图。
- 全局设置 `includeImages`（缺省开）：关闭时等同不支持图片（原生通道；ACP 通道从不带图）。图片按体积计价与配额裁剪见 D23。

**R10 会话开关的读写路径（对应 D24）**

- 写：`@deepseek-ai/dsh-session-store` · `appendPluginRecord`（提交入口模块私有，公开 `session.append` 的类型面只收 `SessionEventMap` 的键）。这会是 Node 侧第一个宿主包**运行时**依赖（现在全是结构化 / type-only），用动态 `import()`；宿主缺这个导出时按「读不到记录」处理（走设置页默认值），不因宿主缺包而加载失败。
- 读：浏览器侧经插件自己的 `/acp` RPC（或 SSE 事件）拿本会话布尔；宿主侧在会话启动时用 `pluginRecordOf` 读回，冷会话（不在 `ctx.sessions`）按读不到处理。

**R11 兜底链的覆盖范围（对应 D18 / D12）**

- 兜底链覆盖**解析失败**（模型解析不到、effort 不被目标模型支持）与**快速失败**（在预算内返回的失败：限流 / 鉴权 / 连接被拒 / provider 报错）：都沿列表试下一个，成功后锁定至会话结束，只往下、不回头、不回绕。
- **超时不换**：单次审阅的 300s 预算已经用完，再换一个等于让主循环再等一轮。用户中止（`cancelled`）同样不换。
- 所有尝试**共用单次审阅的 300s 预算**（不是每个模型各 300s）；走到底就跳过，本轮不审、绝不回退主模型（D18）。

**R12 开工前逐条确认的三条（已过完）**

- D9：原生格按**模型步**计数，不是「工具调用次数」（一步可含 0 / 1 / 多个工具调用）。**已确认照此。**
- D15 + D9：**每个至少 1 步的回合结束都会审一次**，N 只约束回合内的中途审阅；成本上每回合至少一次顾问调用。**已确认：默认照此，另加设置项「交付前审阅」开关（默认开）；关掉后回合结束不补审，只留回合内每 N 步的中途审阅。**
- 兜底链的覆盖范围：**已确认改为「快速失败也换、超时不换」**，原「只覆盖解析失败」作废，规则见 R11（D12 / D18 已同步）。

**R13 ACP 顾问通道（对应 D6 / Q8，第二格）**

- 临时会话拿**主会话的同一工作区**：走 `src/bridge/bridge-rpc-service.ts` · `BridgeRpcService.startSession(agentId, cwd, { extraRoots, alignSpawnCwd: true })`——与 `src/bridge/delegate-service.ts` · `AcpDelegateService.run` 同一条路径，cwd 仍过 `resolveSessionCwd` 围栏。顾问可以自己打开文件核实。
- **只读只有提示词这一道**：顾问提示词写明「可以读文件核实，不要写文件、不要跑会改动状态的命令」；UI 文案写「依赖对端 agent 自律的只读约束」（§6），**不得**声称只读。插件拦不住它写（`src/protocol/ui.ts` · `AcpDelegatePolicy` 没有工具维度，`autoPolicyFor` 是自动放行）。
- **可见性加固**：审阅前后各取一次 `git status --porcelain`（前一次可复用 R8 为 diff 已算的快照），有差异就记一条可感知档日志「顾问改动了工作区：<文件列表，截断>」（R5，阶段 4 NTR 落地补充：NTR 审阅与被审 ACP 回合并发，只有审阅窗口内被审会话无并发活动时才报告，避免误归因，见 `AcpAdvisorService` · `ntrWorkspaceQuiet`）；非 git 工作区跳过。这只是可见性，拦不住写入。
- 不为收窄能力而独立进程：B 之下工作区与 MCP 列表都给全，独立进程只剩「与同一 agent 上其它会话并发」这一个理由；倾向沿用委派路径的共享 `{ kind: 'agent' }` 进程 + 串行队列，落地时如发现并发问题再给 `BridgeScope` 加顾问专用 scope。
- 顾问自己的会话不审（临时会话不是 DSH agent，不触发 `agent/pre-step`）；它的 usage 与事件不转发到主会话（D17）。
- agent 与模型都必填、兜底项是 (agent, model) 对、失败分界沿用 R11：见 §8 Q11。
- 落地补充：临时会话在 `startSession` opts 里带 `hidden: true`（`LiveSession.hidden`；SSE 抑制它的全部帧、`sessions/list` 过滤它，D17）；非 A1 agent 经 `AcpDelegateService.runSerialized` 与委派共用 per-agent 串行队列，A1 走临时进程。

### 2.2 阶段表

四格 = 受审者接缝（原生会话 / NTR 会话）× 顾问通道（原生模型 / ACP agent）。两条接缝各抽成一个接口——顾问通道 `run(转录, signal) → verdict / 建议`，受审者触发器「到点回调 + 回注方式」——后面几格只新增实现，不重写。共享内核（计数、预算、verdict 解析、转录裁剪、兜底链、日志、设置）在阶段 1 一次做掉。

| 阶段 | 内容 | 开工前要拍板 |
|---|---|---|
| 0 规则补齐（已完成） | §2.1、§5.4、Q6 关闭 | 用户过目 |
| 1 原生会话 × 原生模型顾问（已完成） | **1a** `agent/pre-step` + `agent/turn-stopping` 监听、步数游标、`ctx.get('llm')` 单轮无工具调用、`NO_CONCERNS` 判定、`{ kind: 'enter' }` 回注、审阅中浮层、全局开关与顾问模型。**1b** 兜底链与锁定、会话级开关与插件记录、日志三档与字段、压缩复审、diff 与图片输入、设置页分区与 `conversation.input.left` 控件 | Q1 |
| 2 原生会话 × ACP agent 顾问（已完成） | 临时 ACP 会话通道（参照 `src/bridge/delegate-service.ts` · `AcpDelegateService.run`：只收 `agent_message_chunk`、`closeSession` + `pruneBridge`）、同一工作区 + `extraRoots`（§2.1 R13）、提示词限制与「只读靠对端自律」文案、ACP 顾问的 usage 不转发到主会话 | — |
| 3 NTR 会话 × 原生模型顾问（已完成） | 工具调用计数（过滤后按 `callId` 去重、剔除 worker / 后台）、`reclaimChatPrompt` 取消重开、`acp-guard.mjs` 白名单扩 `relay`、与 `SettlementDeferral` 的时序、NTR 自己的 N | 无（Q4 余下两条、Q10 已定） |
| 4 NTR 会话 × ACP agent 顾问（已完成） | 两条接缝叠加：阶段 3 的 NTR 触发 / 尾段 / 回注 / Q4·Q10 时序接入阶段 2 的 `AcpAdvisorAcpRunner`（`messages` 覆盖传入尾段转录、隐藏临时会话、候选链 / `acpLock`、串行队列）；NTR 的 `configured` 与会话顾问控件状态对两通道同判 | — |

每阶段验收沿用 `docs/todo.md` 的五条：到点确实触发、通过时无任何可见或持久痕迹、发现问题结论进主上下文、审阅中有可见状态、单次时长与次数上限生效。

---

## §3 `dsh-ntr` 能否覆盖原生会话（已澄清的误解）

曾一度判断「`dsh-ntr` 管不着原生会话」，**该判断错误**，理由是错的：

- `src/index.ts` · `inject` 只声明了 `['webServer', 'connection']`，其余宿主服务一律经 `ctx.get(...)` / `ctx.inject(...)` 结构探测——**这是「不强制依赖」，不是「拿不到」**。
- `ctx.get('llm')` 拿到的是**宿主完整的 `LlmRuntime`**（`listProviders` / `resolveModelInfo` / `prepareCall` / `stream`）。
- `AcpVirtualToolRegistration` · `admitsAcpVirtualTool` / `admitsAgentScope` 让该工具在 **非 NTR 的 native-executor preset（如 `standard`）** 里也能工作——**插件能力本来就是 profile 级、按准入条件过滤的**。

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

3. **`concludesTurn: true` 的最后一步不走 `agent/pre-step`。** 若第 N 次工具恰好是收尾工具，审阅就没有触发点：收尾步后 `inbox.nextStep` 为空时，宿主先派发 `agent/turn-stopping` 再结束回合。解法见 D15。

**为什么 NTR 会话只能退一步**：宿主看到的多个 step 只是插件为了画工具卡片做的表层分段（`src/bridge/manager.ts` · `streamPrompt` 里 `isAcpToolContinuation` 分支），底层对端进程只跑**一次** `session/prompt`。推理循环在黑盒里，插件只能事后 `session/cancel` 再重开。因此「不浪费下一次 API 调用」在 NTR 上**只能尽量做到，不能物理保证**。

---

## §5 已核实机制（可在 HEAD 复验）

本节结论已在宿主 `0.3.0-rc.1` 上复验（初稿写于 0.3.0 适配之前）；第一格新增要用到的事实见 §5.4。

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
3. **白名单必须显式扩。** `presets/acp/acp-guard.mjs` · `messageFilterOf` 的默认白名单是 `KEPT_SOURCES`（`user` / `tool`）+ 无 source + `isBackgroundWake`（`source.kind === 'dsh-ntr'` 且 `source.form === 'notice'`）+ 两类已校验的 interop 消息。新的「顾问建议回注」消息（`{ kind: 'dsh-ntr', form: 'relay' }`，见 §2.1 R4）不在默认白名单里，会在 `kept` 阶段被**静默剥离**——注意**不是** `turn/end blocked`：过滤器之后的 `foreign` 判定要求 `kept.length > 0`，被剥空时不触发 `reject`，而是首步直接空完成 / 续跑步顾问建议直接丢失，**更难发现**。
   ⚠️ **更危险的撞车**：`isBackgroundWake` 只凭 `role === 'user' && source.kind === 'dsh-ntr' && source.form === 'notice'` 三个特征判定，**刻意不看 `source.report`**。若顾问建议在 NTR 会话里复用 `{ kind: 'dsh-ntr', form: 'notice' }`，`src/bridge/manager.ts` · `streamPrompt` 的 `backgroundReportOf` 会把它误判成背景 drain 唤醒，本地输出 `BACKGROUND_REPORT_LOST_TEXT` 而**根本不发给 ACP agent**。因此顾问回注必须使用**独立的 source 形状**，并与 `isBackgroundWakeMessage` 互斥。
4. **不能在插件桥接层单方面 `cancel + runPrompt`。** 宿主的 loop 会因旧流 `ABORTED` 而整轮结束，重开的新输出回不到聊天界面。必须走宿主的打断/唤醒接缝（参照 `src/index.ts` · `replaceLocalChildTurn` 的做法）。
5. **`SettlementDeferral` 的存在证明插件刻意避免打断根 NTR 会话。** 本方案是有意打断，两者目标不同但机制上会打架，时序必须统一编排（见 §8 Q4）。

### 5.4 宿主 `0.3.0-rc.1` 复验补充（第一格要用到的事实）

| 能力 | 位置 | 说明 |
|---|---|---|
| 收尾补审 | `@deepseek-ai/dsh-agent` · `Events['agent/turn-stopping']`（`@mode serial`） | payload 只有 `agent / turn / signal`，**不带 `step`**；监听器 `agent.steer(...)` 即保回合打开，宿主下一轮迭代派发 `agent/pre-step` 领取该消息；收尾步后 `inbox.nextStep` 为空时先派发本事件再结束回合，不再派发 pre-step |
| 跨 agent 监听 | `@deepseek-ai/dsh-scope` · `scopeTarget` | 外层 scope 的监听者收到所有后代 agent 的事件；插件已有宿主级 `agent/inbox/inserted` 监听先例（`src/index.ts`） |
| 单轮无工具调用 | `@deepseek-ai/dsh-llm` · `LlmRuntime.stream` / `GenerateOptions` | `tools?` 省略即物理只读；`purpose?` / `sessionId?` / `signal?` / `reasoningEffort?`；手写请求用 `RequestUserInput`（无 id / source）；`LlmRequestPurposeMap` 是空接口 |
| 模型元数据 | `LlmRuntime.resolveModelInfo` · `LlmResolvedModelInfo` | `context.contextWindow`、`reasoning.efforts`（由低到高）、`inputModalities`（缺省 = 未知）；`resolveCallConfig` 对不支持的 effort 直接拒绝、不钳制 |
| 根会话判定 | `@deepseek-ai/dsh-session` · `SessionHeader` | `parentSession` / `origin`（`subagent` / `side` / `rewind`）/ `delegationDepth`（缺省 = 0） |
| 压缩事件 | `SessionEventMap` | `compaction/start`、`compaction/summary`、`compaction/end`、`compaction/prune`；`start` / `end` 的 `turn` 可为 `null`，`end` 带 `error?` |
| 会话插件记录 | `@deepseek-ai/dsh-session` · `PluginRecordMap` / `PluginRecordType`；`@deepseek-ai/dsh-session-store` · `appendPluginRecord` / `pluginRecordOf` | 类型可增补、`plugin:dsh-ntr/advisor` 合语法；写记录的提交入口模块私有 |
| 消息 source / form | `@deepseek-ai/dsh-llm` · `MessageSourceMap` / `ContextForm` | `kind` 可扩展（各生产者自己声明）；`form` 是闭集，未知值按 opaque content 呈现 |
| 会话销毁 / 删除 | `@deepseek-ai/dsh-session` · `Events['session/disposed']`；`@deepseek-ai/dsh-agent` · `agent/disposed`（payload `{ agent }`） | 真实 DSH 会话从 `ctx.sessions` 移除时派发 `session/disposed`（`api-session/removed` 也由它派生），`agent/disposed` 在 agent 离开注册表时配对派发；插件 hub 的 `session/closed` 是 ACP 侧帧，`sessionId` 是插件 ACP 会话 id，`sessionClosedEvent` 追加的 `dshSessionId` 才是 DSH 对话 id。顾问在飞审阅与待确认建议经这两个宿主事件立即撤销（2026-12-15 实测源码核对） |
| UI 接缝 | `@deepseek-ai/dsh-client-ui-conversation` · `conversation.input.left`（list / session）；`src/client/index.tsx` · `shell.overlay` / `settings.section` | 设置页在宿主设置壳里、原生会话可达；宿主设置壳没有编程式打开入口，引导要开 `acp-settings-dialog` |
| 复验结论 | — | §5.1–§5.3 的原有结论在 `0.3.0-rc.1` 上仍成立：`acp-guard.mjs` 白名单、`isBackgroundWakeMessage`、`selectForwardPrompt`、`noteToolRecord` / `activeToolCalls` 的陷阱均未变 |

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

## §8 问题与关闭结论

> §2 的 D1–D24 已拍板，**不要再重新论证**。此处记录各问题的关闭结论：Q1–Q11 均已关闭，其中 Q4 的 NTR 打断时序余下两条与 Q10 已由用户拍板并在阶段 3 落地、阶段 4 沿用，四格之间不再有待决项。前两格的实施口径见 §2.1，阶段顺序见 §2.2，已核实的机制见 §5。

### Q1 ~~是否按前两格（原生会话 × 两种顾问）开工？~~（已关闭：已确认开工，阶段 1–2 已落地）

D8 已定前两格为「原生会话 × 原生模型顾问」→「原生会话 × ACP agent 顾问」（用户已选）；开工前补齐了 §2.1 的 R1–R13，§2.1 R12 的三条已逐条确认，随后按 §2.2 阶段表落地了阶段 1–2。

### Q2 ~~配置入口放哪？~~（已关闭 → D14）

已定：设置页「顾问」分区；原生与 NTR 会话都用 `conversation.input.left` 的常驻控件，点击打开锚定小卡片（不替换原生模型底座；NTR 会话不再在多合一选择器里重复放开关）。

### Q3 ~~NTR 侧「浪费一次 API 调用」如何对用户交代？~~（已关闭）

ACP 是黑盒，插件收到第 N 个完成帧时对端可能已经发出第 N+1 次请求，**不能承诺零浪费**。

已定（用户拍板）：浪费就浪费，承认这是 ACP 协议下的取舍。文案口径写「顾问介入时对端可能已经发出下一次请求，这一次调用可能被浪费——这是 ACP 协议下的取舍」；触发节奏**不**因为 NTR 而保守化，仍按 D9 的工具调用次数 N。

### Q4 NTR 侧打断时序怎么编排？（已关闭）

这里的「打断」指**顾问发起的打断**：顾问在第 N 次工具完成后审阅、发现问题，插件取消对端正在跑的 ACP 回合（`SessionBootService.reclaimChatPrompt` → `session/cancel`）再把建议作为新 prompt 重发；与宿主在 NTR 回合中途收到 `next-step` 消息走的是同一条缝（`SettlementDeferral` 的存在正是为了避免这种打断）。约束来自 §5.3 的第 2、4、5 条。

**已定（用户拍板）：用户打断优先级最高，绝不等顾问。**

- 审阅在飞时用户说话 → 立刻中止审阅，不注入建议，计数清零（D12 / §2.1 R2）。
- 顾问建议返回时 inbox 里已经有用户消息 → 由用户消息驱动重开，顾问不单独 cancel；建议搭同一班车一起发（仍带 D19 的运行时审阅框架），不丢弃。
- 用户停止回合 → 审阅按 `cancelled` 收场，不记告警。

**已定（用户拍板）：顾问发起的打断。**

- 「等不等顾问」由 D3 决定为**先问再打断**：顾问没发现问题就不取消回合；等待期间对端继续跑，可能多浪费几次调用（Q3 已接受）。
- **按序合并转发**：重开路径不再只取最后一条匹配消息；同一批被领取的已排队用户消息与新唤醒消息 / 顾问建议按到达顺序合并成一条 prompt 转发给 ACP agent——用户消息在前、顾问建议在后（仍带 D19 框架）。建议返回时已有用户消息则搭车（顾问不单独 cancel），inbox 为空时由建议单独唤醒；任何一条都不静默吞掉（避开 §5.3 第 2 条）。
- **与 `SettlementDeferral` 的优先级**：顾问建议优先。顾问确定介入时先送建议，已延后到 `next-turn` 的 `subagent-settled` 通知不抢位、不卷入这次打断，原样留在队列里等后续轮次照常送达、不丢；**同一次介入只触发一次打断，结算通知不额外引发打断**（D12 的单回合介入次数上限照常适用于 NTR 的各次顾问介入）。落地前要读透 `SettlementDeferral` 的状态机，并在打断衔接处加时序协调，避免打断造成根会话短暂非 running 时通知被误判而自起一轮或重复打断。

### Q5 ~~顾问的上下文给多少？~~（已关闭 → D22 / D23）

### Q6 ~~预算控制的具体数值？~~（已关闭 → D9 / D12）

已定：单次审阅超时 300s、单回合最多介入 5 次、N 默认：模型步 15 / 工具调用 20（3–50）、两套计数各自配置、超时硬中止并 fail-open（不注入、按 D9 重计）。

**单会话硬上限：不设**（本轮拍板）。单回合 5 次 + 单次 300s 已经封住单回合成本；会话级总额会让长会话后半段失去保护，而那正是这个功能要避免的。设置页不出现「会话级总额」这一项。

### Q7 ~~「顾问审阅中」的 UI 形态？~~（已关闭 → D13）

已定：原生会话用全局浮层瞬态提示。以下保留为约束记录。

**D4 的补充澄清**：必须是**瞬态提示**——审阅通过后不能留下任何持久消息，否则违反 D3「没问题就静默通过」。

**⚠️ 已排除**：不要把「审阅中」写成持久 `form: 'notice'` 消息。`form: 'notice'` 会**写进 `user/message` 持久日志**（留存在会话历史与模型上下文里），通过时无法无痕撤回。

**渲染事实（供参考）**：`form: 'notice'` 渲染成宿主 `ContextInjectionRow`，形态是「上下文注入 · `<source.kind>` · `<source.summary>`」+ 可展开正文；标题「上下文注入」是硬编码 i18n 文案，改不了；`source.kind` 保持 `dsh-ntr`（用户已拍板，因为它是唤醒消息身份标识，改它会破坏 `backgroundReportOf` 识别且影响历史日志兼容）。`summary` 的 120 字符上限来自 `CONTEXT_SUMMARY_MAX_CHARS`，但**需要生产者主动调用 `boundContextSummary` 才会生效**，宿主不会自动截断。

### Q8 ~~ACP 顾问的临时会话要不要共享主会话工作区？~~（已关闭 → §2.1 R13）

候选：**A** 不给项目目录、只给转录（工作目录指到空临时目录）；**B** 给同一工作区 + `extraRoots`（能读真实文件，也可能写入）；**C** 默认 A、设置里允许手动开 B 并明示「只读靠对端自律」。

**已定（用户拍板）：B —— 给同一工作区 + 提示词限制。** 顾问可以自己打开文件核实；只读只有提示词这一道，插件拦不住它写（§6），所以 UI 文案必须写「依赖对端 agent 自律的只读约束」，**不得**声称只读。用户接受「顾问可能改动工作区」这个代价。落地规则见 §2.1 R13。

**与参照实现的差别**：参照实现里的顾问不是 agent，而是一次不带任何工具的模型请求（工具定义从不进请求，工具 schema 零参数），所以它根本没有工作区这一问——既不能独立翻文件核实，也不可能改动工作区；它对工作区的全部了解来自转录里的工具调用与结果。B 是有意偏离：换来「顾问能独立核实」，代价是只读无法强制。

**已核实的两条硬事实**（落地时的边界）：

- 进程归属：临时会话走 `src/bridge/bridge-rpc-service.ts` · `BridgeRpcService.startSession` 时，scope 由 `src/bridge/identity.ts` · `shouldIsolateScope` 决定——单会话协议 agent（A1）独立进程，其余折到共享 `{ kind: 'agent' }` 进程（`bridgeKey` 对非隔离 scope 直接返回裸 agent id）。要让顾问与同一 agent 上正在跑的会话隔离，得给 `BridgeScope` 加一个顾问专用 scope 并让 `shouldIsolateScope` 对它返回 true；代价是每次审阅多一个进程。
- MCP 列表：硬约束 32 要求四个建会话点传同一份列表，agent 把它放进**进程级**作用域，一份空列表会顶掉同连接上活动会话的 MCP 工具。所以在共享进程上，顾问会话**不能**用空 MCP 列表收窄能力；只有独立进程才安全地传最小列表。共享进程上「不注入 MCP」做不到，只剩提示词限制。

注意：转录本身已含主模型读过的文件内容、命令输出与 diff，「看不到文件」不等于看不到内容；真正的差别是顾问能否独立翻文件核实。
⚠️ 另需考虑进程隔离：`src/bridge/bridge-rpc-service.ts` · `BridgeRpcService.startSession` 只为 A1（`codebuddy`）开 `{ kind: 'ephemeral' }` 独立进程，非 A1 走共享 `{ kind: 'agent' }` 进程，并受 `AcpDelegateService` 的串行队列约束。若顾问要与主会话并发，需显式设计独立 `BridgeScope`。

### Q9 ~~第 N 次工具恰好是收尾工具时怎么办？~~（已关闭 → D15）

在 `agent/turn-stopping` 补审：距上次审阅 ≥1 步就审一次「交付前审阅」，发现问题则 steer 一条建议保持回合打开，通过则正常关闭；steer 之后没有含工具调用的新步就不再补审（见 §2.1 R1）。

精确表述：收尾步**开始时**仍走 `agent/pre-step`，缺的是收尾步**之后**的触发点。

### Q10 NTR 回合已结束而审阅还在飞，顾问建议怎么办？（已关闭）

对端 `end_turn` 之后审阅才返回建议：丢弃，还是再起一轮把建议交给 agent？

**2026-12-15 更新（UX 审计后已确认，替代自动续轮）**：正常结束后的迟到建议先进入会话顾问活动，状态为 `pending_confirmation`；只有用户明确确认，才在同一条 ACP 会话上注入 final relay 续一轮。拒绝、关闭顾问、用户新输入、新回合开始均使旧建议失效；回合被停止 / 出错结束不留下待确认续轮。

- 进行中回合的建议仍由 Runtime 自动介入；只有回合已经结束的建议需要确认。
- 确认后的续轮不杀进程、保留上下文，计入单回合介入预算并照常记日志。
- 活动记录明确显示「已结束回合的建议，尚未执行」，杜绝看似已经完成却悄悄重启工作。
- 已暂存的 `subagent-settled` 通知在建议得出后立即恢复；待用户确认期间不 park 宿主队列。

- 旧自动续轮路径退役：正常 `end_turn` 后建议不再直接 `steer`，先等待确认；执行时仍走同一条 ACP 会话与 D19 relay。
- 回合被停止 / 出错结束，或用户已开始新对话：丢弃本次建议，不新起回合（用户打断优先）。
- 用户可在活动记录里看到「建议未执行」；确认前顾问不再改变主会话。

### Q11 ~~ACP 顾问用哪个 agent、哪个模型？兜底链怎么解释？~~（已关闭）

第二格的设置项与兜底解释。

**已定（用户拍板）：agent 与模型都必填。**

- 设置项「ACP 顾问 agent」+「顾问模型」都必填；模型值取自 `agent/catalog` 的 `variants`（已套 `exposedModels`），不允许手填。
- 代价一：目录未读取（`probed: false`，只有 base 条目）时无法完成配置；设置页要给出读取目录的手势（`agent/probe-models` 按钮，AGENTS 硬约束 8 允许的四类来源之一）。
- 代价二：只发布固定模型、没有 `category: 'model'` 选择器的 agent 没有可选模型值，**不能**当 ACP 顾问。
- 落地：临时会话建好后按目录里 `model` 选项的 `configId` 发 `session/set_config_option` 设成所选值（与 `src/bridge/agent-bridge.ts` · `AgentBridge.setConfigOption` 同一入口）；未配全（缺 agent 或模型）时 ACP 顾问通道视为未配置，不审阅、绝不回落主模型（D18），设置页给出缺口提示。实现上主选择 `acp` 允许暂存半配置（`agentId` / `model` 任一），`advisorChannelConfigured` 只在两者齐备时放行；兜底项必须成对。

**已定（用户拍板）：沿用 R11，兜底项是 (agent, model)。** ACP 通道与原生通道用同一条规则：agent 未配置 / 找不到算解析失败；进程起不来、`initialize` 失败、prompt 被拒（配额 / 鉴权 / 协议错误）在预算内返回就算快速失败，沿列表试下一个；超时与用户中止不换；所有尝试共用单次审阅的 300s 预算，走到底就跳过。兜底列表是有序的 (agent, model) 列表，每项都必填；每换一次要起一个 agent 进程，列表别配太长。

---

## §9 一句话总结

**做一个「Runtime 强制、按配置节奏审阅（原生按模型步、NTR 按工具调用）、通过不打扰聊天但活动可查、回合内有据介入、回合结束后经用户确认再续轮」的顾问机制；原生按模型步、NTR 按工具完成计数。**

---

## §10 UX 审计后已确认的执行决策（2026-12-15）

本节已获用户确认，是 §2 / §8 的更新口径；冲突处以本节为准。

1. **介入边界**：回合内继续 Runtime 自动介入；回合正常结束后的迟到建议必须经用户确认才续轮，详见 Q10。
2. **设置语义**：「交付前审阅」改名「原生会话交付前审阅」，NTR 明确不支持；后续若做 NTR「结束后复审」另立机制，不混称。
3. **严格输出**：结构化 verdict + advice；协议错误 fail-open、不介入、有日志、不自动重试，详见 D11。
4. **低噪声可查询**：聊天流不增加通过消息；会话顶部看板直接显示审阅中、真实位置和结果，可展开有界活动摘要。默认不保存完整转录、系统提示词或 diff 正文。
5. **用户控制**：顶部看板与浮层可独立停止本次审阅，不停止主任务；关闭本会话或全局隐藏立即取消并撤销迟到建议，全局默认关闭不影响显式开启的会话。
6. **设置一致性**：全局默认状态为隐藏 / 关闭 / 开启；会话开关、通道 / 模型分别覆盖与恢复默认。浏览器写入采用 latest-request-wins，响应乱序或失败回滚不能覆盖较新的同轴操作，也不能抹掉另一轴。
7. **NTR 计数**：关闭期间不累计工具完成数，重新开启从零开始。
8. **投递回执**：建议已产生、已排队 / 已注入、投递失败、用户取消 / 拒绝是不同事实；日志不得用 `advice` 冒充已注入。
9. **记录保留**：第一版保留会话内有界活动，不承诺跨重启历史；不把完整转录 / diff 复制到通用日志。
10. **ACP 信任**：继续明示共享工作区、非强制只读与自动权限放行的真实边界；物理只读隔离另立技术任务，本轮不宣称实现。
11. **通路测试**：用户主动触发的「测试顾问」只验证配置与实际调用、返回延迟 / token / 通路结果，不注入主会话；不自动消耗真实任务。
12. **验收**：审计 Mock 转绿，既有顾问测试与 `npm run verify` 通过；界面覆盖 runtime smoke，不能用 jsdom 代替真实宿主验收。
