# 方案：提问卡前端表现统一（逻辑各走各的）

**状态**：**仅分析与需求落盘，未实施**（宿主与客户端一行未动；本文写于 2026-12-10）。
**一句话**：各 agent 的**提问逻辑允许不同**（通道、回包、到期轴、多题/多选/自定义能力都不同），但**前端表现要尽量一致**——三类提问卡收敛到同一套骨架与样式，审批卡保持独立一类。

> 写作约定：代码位置一律用「文件 + 符号名」，不写行号。本文不是 `AGENTS/` 文档；落地时行为契约进 `AGENTS.md` 约束 14 与 `AGENTS/conversation-dock.md` §10 / §10.0.1 / §10.0.2、`AGENTS/permissions.md` §5 / §5.1。

---

## 1. 需求（用户口径，逐字保留）

> 「允许各 agent 的提问逻辑不同，但是前端表现要尽量一致」

配套约束（由前几轮对话确认）：

1. **权限审批与提问是两类**，不能混在一张卡里讲，也不能把审批卡改成提问卡的样子。
2. agy **不是**「不能多题 / 不能自定义」——它走 `elicitation/create`，多题、多选、write-in 自定义都是 agent 侧一等能力（证据见 §3.2）。旧 `interaction_` 权限通道的限制只属于**那条通道**。
3. 本轮**不改任何代码**；风险已识别（§7），先落盘待接手。

## 2. 现状盘点：四类卡片、两套样式族

分类唯一入口是 `src/bridge/question-ask.ts` · `questionAskKindOf` / `questionFormOf`（agy / CodeBuddy 两道窄门禁）；elicitation 侧**没有** per-agent 判断。

| 类别 | 卡片（文件 · 符号） | 谁走这里 | 数据形状 | 样式族 |
|---|---|---|---|---|
| **A 权限审批** | `src/client/permission-dock.tsx` · `PermissionAskCard`（非 question 形态） | 所有 agent 的工具审批 | `options: PermissionOptionView[]` = `{ optionId, name, kind, warning? }` | `.ntr-permission-*`（`src/client/acp-ui.tsx`） |
| **B1 扁平提问**（存疑是否有流量） | 同一个 `PermissionAskCard` + `is-question` | `toolCallId` 前缀 `interaction_`（`src/impl/permission.ts` · `permissionAskKind`，门禁只对 `isAntigravityAgent`） | 同 A（扁平 `options`，答案就是 `optionId`） | 同 A |
| **B2 结构化提问** | `src/client/permission-question-card.tsx` · `PermissionQuestionCard` | CodeBuddy `AskUserQuestion` | `questions[]` = `{ question, header?, multiSelect?, options: { label, description? }[] }` | `.ntr-permission-card.is-question` + `.ntr-question-*` |
| **B3 表单提问** | `src/client/elicitation-dock.tsx` · `ElicitationAskCard` | `elicitation/create`（`mode: form`）：**agy**、OpenCode 的 `question` 工具、claude-agent-acp 等 | `ElicitationFieldView`（single/multi-select、boolean、string、number、integer…） | `.ntr-elicit-*`（`src/client/elicitation-style.ts` · `ELICITATION_STYLE`） |

**设置页镜像**（`src/client/panel/permission-mirror.tsx` · `PermissionMirrorCard` / `MirrorQuestionForm`）目前**混了两套观感**：审批行与 CodeBuddy 提问用 `dwa-*` + 内联样式（`src/client/panel/styles.ts`），elicitation 却直接复用 `ElicitationAskCard`（dock 样式）。

### 2.1 外观差异（统一的对象）

| 维度 | A 审批 | B1 扁平提问 | B2 CodeBuddy | B3 elicitation |
|---|---|---|---|---|
| 容器 | 内边距 8/10、圆角 10、**左边框 3px**、无阴影 | 同 A，左边框改蓝 | 同 A（同一个容器类） | 内边距 12/16、圆角 12、**有阴影**、竖条用 `::before` |
| 头部 | 工具名 + `reason` 次要行（单行省略）+ 倒计时 | 标题=提问原文，隐藏 reason 行 | 只有可扫读标签（「提问」/「N 个问题」）+ 倒计时 | 标题 + 副标题，右侧**步骤胶囊** + 倒计时 + 收起 |
| 选项 | 横排小按钮，只有 `name`，警告走 `title` | 竖排单列（`.ntr-permission-actions.is-question` 改 column） | 整行按钮 + `description` 次行 | 整行 + **单选/多选 SVG 指示器** + 「推荐」徽标 + 过渡 |
| 动作条 | 一行，取消键靠右 | 竖排，取消整宽 | 翻页行 → 提交（蓝色描边）→ 取消 | 上边框分隔；左 Back / Next·Submit（**实心蓝**），右 跳过 / 取消（quiet） |
| 分页 | 无 | 无 | 一页一题 + 上一题/下一题，单选点完**自动翻页** | 按字段分组逐步，**不自动翻**，逐步校验，最后一页一次性提交 |
| 自定义输入 | 无 | 无 | 每题一个框（「其他（自定义输入）」） | 伴随字段框（「其他补充（可选）」，虚线分隔） |
| 额外动作 | 取消 | 取消 + 底部到期说明行 | 取消 | **跳过（Decline）** + 取消 + 省略提示 + 收纳 |
| dock 限高 | `min(38vh, 320px)` | 同 A | `min(48vh, 460px)`（`.ntr-permission-dock.is-question`） | `min(48vh, 460px)` |
| 文案 | 「取消这次询问/提问」 | 「第 N / M 题」 | 「第 N / M 题」 | 「问题 N / M」胶囊、「智能体提问」 |

## 3. 已核实的事实与证据

### 3.1 CodeBuddy（已在仓库内留档）

见 `docs/plan/archive/codebuddy-question-asks.md` §10.5（上一轮新增）与 §1.8（已标作废）。要点：线格式**没有**「允许自定义」标记；agent 端 `handleResolveInterruption` 只重映射 `answers` 的键、**值原样**交给 `askService.doneAsk`；插件原先按 §1.8 主动拒绝非选项文本，现已改为「显式 `{ custom }` 标记放行、未标记字符串仍必须是该题标签」。该改动已提交（`d13c768 feat(acp): page CodeBuddy question asks and accept typed answers`）。

### 3.2 agy（本机 v1.5.23 实测，2026-12-10）

二进制：`C:\Users\vacio\AppData\Local\agy\bin\agy.exe`（251 MB，Go 编译）。

- **内部模型**（proto 描述符）：`CortexStepAskQuestion { questions: AskQuestionEntry[] }`；`AskQuestionEntry { question, options[], is_multi_select, selected_option_ids[], write_in_response, skipped }`；`AskQuestionOption { id, text }`；`AskQuestionInteractionSpec { questions[] }`；`AskQuestionInteraction { responses[], cancelled }`；`RequestedInteraction` oneof 含 `elicitation` / `permission` / `ask_question`。→ **多题、多选、write-in 自定义、跳过都是一等能力**。
- **线格式**：`elicitation/create`，按 step 发——`elicitation/create for session %s (%s) step %d ended without an answer: %v`、`elicitation/create rejected for session %s (%s) step %d, asking in chat instead: %v`；schema 字段名格式串 `q%d` 与 **`q%d_other`**；伴随字段描述 `Optional free-form answer to: `；另有 `unsupported elicitation mode: %q`、`requestedSchema must not be set for URL elicitation`。
- **本机抓帧留档**：`~/.dsh/dsh-ntr/ask-capture.jsonl`（2026-11-26，`agentId: "agy"`，`mode: "form"`，`requestedSchema.properties.q1` 为 `oneOf` + `const`/`title`，`q1_other` 为 `title: "Other"` / `description: "Optional free-form answer to: …"`）——与二进制格式串逐字对上。
- **未找到**构造 `interaction_` 前缀 toolCallId 的格式串；474 处 `interaction_` 全是 proto 字段名（`interaction_id` / `interaction_ids` / `interaction.created` 等）。**注意：这是缺席证据，强度弱于上面的正向证据**；`docs/plan/agy-question-asks.md` 自己写明该前缀的证据来自**独立 `antigravity-acp` v1.5.0 适配器**，不是内置 `agy acp` 的直接验证。
- **插件侧已经支持这条路径**：`src/impl/elicitation.ts` 认 `oneOf`（`const`/`title`/`description`）、`enum` + `enumNames`、`type: 'array'` + `items.anyOf|oneOf|enum`（多选）、boolean / number / integer / string；`src/client/store/elicitation.ts` · `isElicitationCompanion` / `groupElicitationFields` 认「紧跟选择题的可选 string + 键名前缀 = `<select.name>`」，正好命中 `q1_other`。仓库已有 agy 形状用例：`tests/elicitation-dock.spec.tsx`（`req-agy-1`、`q1_other`、`q2_other`）、`tests/store/elicitation.spec.ts`。
- **回退链**：agy 在 `elicitation/create` 被拒时会「改在聊天里问」；插件对读不懂的 form 是 fail-open 回 `cancel` + 一条 `droppedAskNotice`（`AGENTS/permissions.md` §5）。→ 若 agy 发了我们不认的编码，用户看到的是「模型在聊天里问」而不是卡片。

### 3.3 一处文档与代码不符（顺手修）

`AGENTS/conversation-dock.md` 写镜像「内联样式而非复用 dock 的 `.ntr-*` 类，因为设置页不加载那份 CSS」，但 `ElicitationAskCard` 自己调 `ensureAcpStyle()`（`src/client/acp-ui.tsx`），只要镜像里有表单提问，那份 CSS 就已注入。→ 镜像复用 dock 样式这条路是通的，只需确认与 `dwa-*` 的优先级；该句需改。

## 4. 目标表现（统一层设计）

新增**纯表现层**，三类提问卡（B1 / B2 / B3）渲染同一套骨架；逻辑适配各自保留。

- **容器 + 头部**：同一套圆角 / 阴影 / 竖条 / 内边距；标题 + 副标题；右侧步骤胶囊 `问题 N / M` + 倒计时 + 收起。
- **选项行**：整行按钮；单选/多选指示器 + 标签 + 描述次行 + 「推荐」徽标 + 选中态。
- **自定义输入行**：「其他（自定义输入）」+ 输入框（同一位置、同一文案）。
- **动作条**：左「上一步 / 下一步·提交」（主按钮），右「跳过 / 取消」（quiet）。
- **附属行**：到期说明、省略提示、错误行（`role="alert"`）位置一致。
- **dock 限高**：有提问时统一 `min(48vh, 460px)`。
- **设置页镜像**：复用同一组件，不再用 `dwa-*` 内联样式。

建议落点（避免顶到行数门禁，见 §7）：`src/client/ask-card.tsx`（表现组件）+ `src/client/ask-card-style.ts`（样式，仿 `elicitation-style.ts` 的拆法）。`src/client/acp-ui.tsx` 已 1314 物理行，**不要**继续往里加样式。

## 5. 不动的语义（统一时必须原样保留）

| 逻辑 | 保持不变 |
|---|---|
| A 审批 | 选项**原样原序**（含 `Always Allow` 等授权措辞）、横排、warning、点击即答、取消键；**不加**提交键 / 自定义输入 / 推荐徽标 |
| B1 扁平提问 | 只有一题、扁平 `options`、答案 = `optionId`、点击即答；到期轴 `questionTimeoutMode` |
| B2 CodeBuddy | `questions[]` 分页、`{ custom }` 标记、**单题单选且没打字才点击即答**、其余显式提交、答案走私有扩展 `_codebuddy.ai/resolveInterruption` |
| B3 elicitation | `groupElicitationFields` 分页与伴随框配对、逐步校验、最后一页一次性提交 `content`、可「跳过（Decline）」、可收纳（卡片只 `hidden`、保留翻页与草稿） |
| 到期轴 | 审批窗口 `permissionTimeoutMs` / `elicitationTimeoutMs` / `questionTimeoutMode` 三者各自独立 |
| 提问卡红线 | 绝不出现审批选项；审批卡不出现自定义输入 |

## 6. 实施步骤（分阶段，每步可独立评审）

0. **（可选前置，不阻塞）抓帧确认**：一次真实 agy **多题**提问，确认「一帧带 `q1..qN`」还是「逐 step 多帧」，以及**多选**在 schema 里的编码是否被 `src/impl/elicitation.ts` 认得（§7 未决 1 / 2）。
1. **抽表现层**：新增 `src/client/ask-card.tsx` + `src/client/ask-card-style.ts`（容器 / 头部 / 选项行 / 自定义输入 / 动作条 / 附属行），先只被一个卡片使用，配套单测钉住 DOM 与类名。
2. **B3 elicitation 改用表现层**：保留 `groupElicitationFields`、`buildElicitationContent`、逐步校验、跳过、收纳。
3. **B2 CodeBuddy 改用表现层**：保留分页、`{ custom }`、点击即答规则。
4. **B1 扁平提问改用表现层**（或先判定是否退役，见 §7 未决 3）：保留一题 / `optionId` / 点击即答。
5. **镜像复用同一组件**：去掉 `MirrorQuestionForm` 的 `dwa-*` 内联样式；同时修正 `AGENTS/conversation-dock.md` 那句过时理由（§3.3）。
6. **文案统一**：步骤胶囊统一「问题 N / M」；自定义输入统一「其他（自定义输入）」；主 / 次 / quiet 按钮文案统一。**改任何用户可见文案前先 grep 进 `tests/`**。
7. **spec 逐条更新 + 全量验证**（§7 / §8）。

### 受影响文件（预估）

- 客户端：`src/client/permission-dock.tsx`、`src/client/permission-question-card.tsx`、`src/client/elicitation-dock.tsx`、`src/client/elicitation-style.ts`、`src/client/panel/permission-mirror.tsx`、`src/client/acp-ui.tsx`；新增 `src/client/ask-card.tsx`、`src/client/ask-card-style.ts`。`src/client/pending-dock.tsx`（`PendingDockShell` / `DeadlineBadge` / `useDeadlineClock`）预计不动。
- spec：`tests/elicitation-dock.spec.tsx`、`tests/permission-question-card.spec.tsx`、`tests/permission-dock.spec.tsx`、`tests/panel/permissions.spec.ts`、`tests/panel/elicitation.spec.ts`、`tests/store/elicitation.spec.ts`、`tests/impl/elicitation.spec.ts`、`tests/bridge/elicitation.spec.ts`、`tests/bridge/expired-ask.spec.ts`、`tests/impl/permission.spec.ts`、`tests/impl/codebuddy-ask.spec.ts`、`tests/bridge/codebuddy-question.spec.ts`、`tests/panel-fixture.ts`。
- 文档：`AGENTS.md`（约束 14，**150 行上限，只能原地改写**）、`AGENTS/conversation-dock.md` §10 / §10.0.1 / §10.0.2、`AGENTS/permissions.md` §5 / §5.1。`docs/README.md` 是索引，但**用户正在编辑**，落地前先确认再动。

## 7. 风险与未决问题

**风险**

- **spec 改动大**：上述 spec 大量钉死 DOM 与中英文案，统一后要逐条改；改文案前必须先 grep 命中的 spec。
- **无法截图验收**：仓库视觉脚本 `tests/visual/capture.mjs` 是 CI 的 base/head 对比，需要另一个 checkout；只能靠 DOM 测试 + 读 CSS。
- **行数门禁**：`scripts/check-file-size.mjs`——非基线文件**有效代码行 ≤ 1000**，基线 7 个文件软缓冲 +30（`src/bridge/agent-bridge.ts`、`src/bridge/manager.ts`、`src/bridge/turn-stream.ts`、`src/client/store.ts`、`tests/acp-view.spec.ts`、`tests/mock-agent.mjs`、`tests/update.spec.ts`）。新表现层必须按职责拆，不要塞进 `acp-ui.tsx` / `elicitation-dock.tsx`（已 497 物理行）。
- **审批卡若也被统一**：整行选项会让连续审批显著变高，挤占 dock——本方案范围**不含**审批卡改造。
- **设置页样式共存**：`.ntr-*` 与 `dwa-*` 同页时的优先级需实测确认（`ensureAcpStyle` 注入 `<style>` 到 `document.head`，面板自身样式来自 `src/client/panel/styles.ts`）。

**未决问题（按影响排序）**

1. **agy 多题的帧形状**：一帧带 `q1..qN`（→ 卡内分页）还是逐 step 多帧（→ 多张卡堆叠、每张一次 accept）。这决定「多题体验」能否真正统一；**统一层按「一帧一页组」设计，两种都能渲染，但堆叠 vs 分页的差异仍在**。
2. **agy 多选的 schema 编码**是否被 `src/impl/elicitation.ts` 认得；不认得则 fail-open → agy 改在聊天里问（§3.2 回退链）。
3. **`interaction_` 路径是否还有真实流量**：内置 agy 1.5.23 看不到构造该前缀的地方（缺席证据）；若确认无流量，可考虑降级为纯兼容路径（少一套样式与到期轴），但**不要在未确认前删**。
4. **B1 的交互是否也统一**（点击即答 → 显式提交）：属于交互语义，需用户拍板；本方案默认**保留点击即答**。
5. 审批卡是否也要套同一套**骨架**（只统一容器与动作条层级，不改选项排布）——本方案默认不动。

## 8. 接手须知

- **本文与前一轮改动都已提交**：提问卡分页 + 每题自定义输入 = `d13c768 feat(acp): page CodeBuddy question asks and accept typed answers`（涉及 `src/protocol/events.ts`、`src/protocol.ts`、`src/impl/codebuddy-ask.ts`、`src/impl/dispatch.ts`、`src/bridge/manager.ts`、`src/bridge/bridge-rpc-service.ts`、`src/client/store.ts`、`src/client/permission-question-card.tsx`、`src/client/permission-dock.tsx`、`src/client/panel/permission-mirror.tsx`、`src/client/acp-ui.tsx`、`tests/impl/codebuddy-ask.spec.ts`、`tests/permission-question-card.spec.tsx`、`tests/panel-fixture.ts`、`AGENTS.md`、`AGENTS/conversation-dock.md`、`AGENTS/permissions.md`、`docs/plan/codebuddy-question-asks.md`）；本文与 `docs/README.md` 的索引条目 = `bec860b docs(plan): record the ask-card presentation unification plan`。
- **`docs/README.md` 与 `docs/plan/advisor-mode.md` 是用户自己的在途改动**，本方案未触碰；落地前不要顺手改写。
- **已知既有失败（与本主题无关）**：`tests/bridge/interop-mcp-tools.spec.ts` 有一例确定性失败（`runStateOf` 期望 `consumed-by-wait`、实得 `settled-async`，全量 + 单独重跑共 3 次均失败，该 spec 零处引用 permission / question / answers）；`tests/bridge/a1-per-session.spec.ts` 在全量并发下偶发 `write EPIPE`，单独重跑即通过。
- **验证命令**：`npm run verify:fast`（行数门禁 + tsc 类型墙 + 两端 build）；定向 `npx vitest run --project unit tests/elicitation-dock.spec.tsx tests/permission-question-card.spec.tsx tests/permission-dock.spec.tsx tests/panel/permissions.spec.ts`；收尾 `npm run verify`（约 7 分钟）。
- **提交纪律**：见 `AGENTS.md`「Git 提交」——英文 Conventional Commits、禁止 AI 署名、禁止日常改 `CHANGELOG.md`、只暂存本任务文件、`lib/` 是构建产物不提交。
