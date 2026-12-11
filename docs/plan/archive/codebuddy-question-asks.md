# 方案：CodeBuddy 提问的识别与作答回传

**状态**：**已实施 / 已归档**（`7bf33ff` 落地问题形态卡片、`d13c768` 落地多题分页与显式自定义作答；用户自己的 CodeBuddy 会话真机复核仍未做，清单见 §10.4）。
**适用范围**：`codebuddy --acp`（实测 2.189.0）在 `session/request_permission` 里发起的 `AskUserQuestion` 提问；对其它 agent 一律不生效。
**一句话**：CodeBuddy 的提问也走审批方法，但它的答案**不在**审批选项里——审批帧只带「允许 / 永久允许 / 拒绝」，真正的问题正文在 `toolCall.rawInput`，而答案必须经私有扩展方法 `_codebuddy.ai/resolveInterruption` 回传。今天的实现只认 agy 的提问形状，CodeBuddy 落到普通审批卡，于是用户只看到三个审批按钮、点哪个都答不了题。

> 写作约定：代码位置一律用「文件 + 符号名」，不写行号。本文不是 `AGENTS/` 文档；落地时行为契约进 `AGENTS.md` 约束 13 / 14 / 29 与 `AGENTS/permissions.md` §5.1、`AGENTS/protocol.md` §1。

---

## 1. 结论与拍板点

1. **不新开第二条问答通道**：仍是 `PermissionLedger` + `permission/request` 一帧 + 一处结算（约束 13）。CodeBuddy 的提问是**同一族**的第二种形态，不是第三个系统。
2. **识别按 agent 收窄，不按名字猜**：`questionAskKindOf` 现有的 per-agent 门禁保留，另加 `isCodeBuddyCommand`（按命令行识别而非 `def.id`，用户可自定义 id）。**严禁**把门禁放开成「谁带 `AskUserQuestion` 都算问题」——别的 agent 恰好同名会被误导进 CodeBuddy 私有 RPC，`-32601` 让原本能批准的工具卡死。
3. **答案走扩展方法，审批通道只负责解除阻塞**：用户作答后**先** `await` `_codebuddy.ai/resolveInterruption`，成功后再结算账本条目。**绝不**用 `optionId: 'allow'` 冒充答案——实测那条路 agent 只会收到「用户选择了不回答」。
4. **`first` 到期档对 CodeBuddy 必须换语义**：现有 `pickQuestionDefault` 取的是**审批选项**里的第一项，而 CodeBuddy 的第一项是 `allow_always`（长期授权）。CodeBuddy 提问的自动代答只能取 `questions[0].options[0].label` 并走同一条 `resolveInterruption`；多题或多选无法无歧义时不猜，**回落 `cancel`**。
5. **复用 `autoOptionName`，不加并行字段**：卡片与对话留痕读的都是 `autoOptionName`（`PermissionAskCard` 的 `questionExpiryLabel`、`permissionChatLine`）。给它写正确答案即可，再开一个 `autoAnswerLabel` 会造成双轨——一边显示正确答案、另一边仍承诺「Always Allow」。**唯一硬规则：任何路径都不许把 `allow_always` / `Always Allow` 写进 `autoOptionName`。**
6. **要声明能力**：在 `initialize` 的 `clientCapabilities._meta["codebuddy.ai"].question` 写 `true`，CodeBuddy 才以 `AskUserQuestion` 名义直发（形状 B）；不声明则套一层 `DeferExecuteTool`（形状 A）。两种形状都要认，声明只为让工具卡与留痕显示真名。
7. **协议加可选字段，不动既有字段**：新增 `questions?: PermissionQuestionView[]`，塞进 `PermissionOptionView[]` 是错的——审批与 agy 提问的 `options` 被多个 spec 逐字钉死。
8. ~~**不做自由文本**~~ **（已作废，见 §10.5）**：原文写「与 agy 方案一致（`_codebuddy.ai/resolveInterruption` 只吃给定项的 `answers`）」。真机复核推翻：CodeBuddy 自己的客户端每题都带自由文本框，agent 端对 `answers` 的值**不校验是否在选项里**。

### 非目标

- 不改审批路径的任何既有行为（`abort` / `auto` / `wait`、`pickAutoOption`、委派 `preferOnce` 全部原样）。
- 不把 CodeBuddy 的提问改造成 `elicitation/create`：实测每条路径都**没有** elicitation 请求，它的提问确实走 permission + 私有扩展方法。
- 不读 CodeBuddy 私有日志或会话库来补问题文本：只吃 wire。
- 不新增运行时落盘文件（约束 28）。
- 不解决 `bypassPermissions` 模式下「模型手里没有这个工具」的问题（见 §2.5），那是 agent 自身策略。

---

## 2. 现状与证据

### 2.1 今天发生什么

| 事实 | 位置 |
|---|---|
| 提问分类只对 Antigravity 放行，其余一律审批 | `src/bridge/question-ask.ts` · `questionAskKindOf` |
| 分类只看 `toolCallId` 前缀 `interaction_` | `src/impl/permission.ts` · `permissionAskKind` |
| CodeBuddy 的 `toolCallId` 是 `call_*` 形状（`call_00_…` / `call_7e…`），永不匹配 `interaction_` | 真机抓帧（§2.3 证据 1） |
| `permissionAskReason` 只读 `command` / `path` / `pattern` / `query` / `url` / `description` 等键，对 `questions` 全不命中 → `reason` 退化成工具名 | `src/bridge/shape.ts` · `permissionAskReason` 的 `APPROVAL_REASON_INPUT_KEYS` |
| 卡片标题是 `reason ?? toolName`，于是显示 `DeferExecuteTool` / `AskUserQuestion` | `src/client/permission-dock.tsx` · `PermissionAskCard`；`src/bridge/turn-stream.ts` · `permissionToolName` |
| 应答只有单个 `optionId`，最长 128 字符 | `src/protocol/events.ts` · `PermissionOutcome`；`src/impl/dispatch.ts` · `dispatchRpc` 的 `permission/respond` 分支 |
| 到期代答取审批选项第一项，并写进 `autoOptionName` | `src/bridge/expired-ask.ts` · `announceExpiredAsk` → `pickQuestionDefault`；`src/client/permission-dock.tsx` · `questionExpiryLabel` |
| 到期/结算的对话留痕只认 `selected`，其余一律按拒绝写 | `src/bridge/expired-ask.ts` · `expiredChatLine` |
| 委派审计只把 `selected` 计为 `autoAnswered`，其余计 `refused` | `src/bridge/delegate-policy.ts` · `AcpChildPolicyService`；`src/bridge/delegate-service.ts` · `AcpDelegateService` |
| 镜像卡吞掉应答错误（`catch(() => undefined)`），失败时按钮毫无反应 | `src/client/panel/permission-mirror.tsx` · `PermissionMirrorCard` |

### 2.2 后果

- **卡片形态错**：用户看到「DeferExecuteTool」加「Always Allow / Allow / Reject」三个按钮，看不出这是一道选择题；问题正文与选项全被吞掉。
- **点了也白点**：即便用户点了「Allow」，agent 收到的是「用户选择了不回答」，问题实质被丢弃。
- **可能误授权**：`first` 档到期会自动发 `allow_always`——CodeBuddy 侧把它映射成 `allowAll`（长期授权），一次超时等于用户永久放行了这类工具。
- **`bypassPermissions` 下完全静默**：该模式下模型拿不到这个工具，改发纯文本提问，连权限帧都没有，用户只看到一段普通文字。

### 2.3 已抓到的真机证据

以下全部来自真实 `codebuddy --acp` 2.189.0 进程的 stdio 全链路抓帧（脚本与原始帧留档于 `%TEMP%\ntr-ask-capture\`，不提交）。

**证据 1 · 提问走 permission，且有两种套壳形状。**

```json
// 形状 A：未声明能力，外层套 DeferExecuteTool
"toolCall": {
  "toolCallId": "call_00_vhHCrtvSeWWC42c5kSAE6715",
  "rawInput": { "toolName": "AskUserQuestion",
    "params": { "questions": [ { "question": "你最该先修哪个 bug？", "header": "先修哪个",
      "multiSelect": false,
      "options": [ { "label": "思考等级不显示", "description": "…" },
                   { "label": "lockfile 镜像挡 CI", "description": "…" } ] } ] } },
  "_meta": { "codebuddy.ai/toolName": "DeferExecuteTool" } }

// 形状 B：声明 _meta["codebuddy.ai"].question 后
"toolCall": {
  "toolCallId": "call_7e83481637c64bd7b53024e6",
  "rawInput": { "questions": [ { "question": "…", "header": "…", "options": [ … ] } ] },
  "_meta": { "codebuddy.ai/toolName": "AskUserQuestion" } }
```

两种形状的 `options` 都只有 `allow_always` / `allow` / `reject`（`name` 为 Always Allow / Allow / Reject），**没有一个是答案**。

**证据 2 · 只批不答 = 没答。** 对形状 A 与 B 都回 `{ outcome: 'selected', optionId: 'allow' }`，agent 最终回复「用户选择了不回答」。

**证据 3 · 答案通道是 `_codebuddy.ai/resolveInterruption`。** 同一真实进程上的四组组合：

| # | 顺序与内容 | agent 最终回复 |
|---|---|---|
| 1 | 只回权限选项（`allow`），不发扩展 | 「用户选择了不回答」❌ |
| 2 | 先发 `resolveInterruption{answers}`，再回 `allow` | 「你选了：切换模型后思考等级不显示」✅ |
| 3 | 先发 `resolveInterruption{answers}`，再回 `cancelled` | 「你选择了会话恢复丢选择」✅ |
| 4 | 先回 `allow`，再发 `resolveInterruption{answers}` | 「你选择了「会话恢复与进程释放」」✅ |
| 5 | **只**发 `resolveInterruption{answers}`，完全不回权限 | 「你已选择：会话恢复丢失」✅ |

`resolveInterruption` 返回 `{"resolved":true,"queued":false}`。

**结论（重要）**：`session/request_permission` 的应答只解除 SDK 的 inbound request 阻塞，**不影响答案内容**；成败只取决于有没有发这个扩展方法。因此「先回权限会抢先赢走竞态、答案丢失」这一推断不成立。

**实现仍取「先 await 扩展、再结算账本」**，理由是**失败可见**：扩展失败时账本条目还在、卡片还在，可以原地报错并重试；反过来若先结算，条目已消失，失败就成了静默丢问题。

**证据 4 · 答案键双路匹配。** 同时带 `"q_0"` 与问题原文两种都命中：

```json
{ "q_0": "思考等级不显示", "你最该先修哪个 bug？": "思考等级不显示" }
```

**证据 5 · 延迟不失效。** 收到询问后**等 20 秒**再作答（模拟真人点选；第 1–4 组都是同 tick 立即答），仍正常送达：「你选了「思考等级不显示」」。答案无 TTL 竞态。

**证据 6 · 多题可用。** 两题一次问出，`questions.length === 2`，键为 `q_0` / `q_1`：

```
answers = { "q_0": "崩溃/异常类", "先修哪个 bug？": "崩溃/异常类",
            "q_1": "定向测试",   "用哪种方式验证？": "定向测试" }
→ 回复：「已记录你的选择：1. 先修：崩溃/异常类 2. 验证：定向测试（单文件/单用例，秒级）」
```

**证据 7 · multiSelect 两种序列化都可用。** 三选二：

| `answers` 取值形态 | 结果 |
|---|---|
| 逗号拼接 `"单元测试, 集成测试"` | ✅「你选了：单元测试、集成测试」 |
| 原生数组 `["单元测试","集成测试"]` | ✅「已收到你的选择：单元测试 和 集成测试（未选 UI 组件测试）」 |

**证据 8 · 能力声明对其余 agent 无副作用。** 对 `agy` / `opencode` / `qoder` / `pi` 各跑一次 `initialize`（一次裸声明、一次带 `_meta["codebuddy.ai"].question` 对照）：四个 agent 全部 `bareOk: true` / `metaOk: true`，无报错、无拒绝。

### 2.4 与 agy 方案的差异（为什么不能照搬）

| 维度 | agy | CodeBuddy |
|---|---|---|
| 识别主键 | `toolCallId` 前缀 `interaction_` | `_meta` / `rawInput` 里的 `AskUserQuestion` |
| 答案载体 | 审批选项本身就是答案（`optionId` 即答案） | 审批选项只是放行；答案在 `questions`，经私有 RPC 回传 |
| 回包要求 | 必须回 `optionId` | 回 `allow` / `cancelled` 都行，但**必须**另发扩展方法 |
| 多题 / 多选 | 不涉及 | 涉及，且 `answers` 是 record |

**一句话：agy 的答案是「选一个审批项」，CodeBuddy 的答案是一条独立 RPC。** 前者是分类问题，后者是通路问题。

### 2.5 `bypassPermissions` 的事实

用户在 `agents.json` 给 CodeBuddy 配的 `defaultMode` 是 `bypassPermissions`。该模式下模型手里**没有** `AskUserQuestion`（`ToolSearch` 也搜不到），agent 会改用纯文本提问——那种情况没有 permission 帧，本方案无从介入。

要真正让 CodeBuddy 用上这张卡片，用户需把该 agent 的默认 mode 调到会发提问的档位（`default` 实测可发）。这一条落地时写进 `AGENTS/permissions.md` §5.1 的排查说明，避免下次误判成识别漏判。

---

## 3. 契约

```ts
// src/protocol/events.ts —— 新增两个公开类型
/** 一题一问的选项（CodeBuddy AskUserQuestion 的 options[]）。 */
export interface PermissionQuestionOptionView {
  label: string
  description?: string
}

/** 一道题。多题时按 agent 原序。 */
export interface PermissionQuestionView {
  question: string
  header?: string
  multiSelect?: boolean
  options: PermissionQuestionOptionView[]
}

// src/protocol/events.ts —— PermissionOutcome 新增第三支
export type PermissionOutcome =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'cancelled' }
  | { outcome: 'answered'; answers: Record<string, string | string[]> }

// src/impl/permission.ts —— 已有接口，加一个可选字段（不是 events.ts！）
interface PendingPermissionFields {
  // …既有字段…
  /** 仅 CodeBuddy 提问：结构化题目。缺省 = 沿用扁平 options（审批与 agy 提问）。 */
  questions?: PermissionQuestionView[]
}
```

- **`questions` 可选、缺省不写**：老宿主 / 老客户端不读也不写，审批与 agy 路径逐字节不变（现有 `tests/bridge/permissions.spec.ts` 与 `tests/permission-dock.spec.tsx` 钉死了这两条路径的帧与 DOM）。
- **不新增 `autoAnswerLabel`**：复用既有 `autoOptionName`（见 §1.5）。
- **不用布尔、不用「有 questions 就是问题」这类时序推断**（约束 17）：`askKind` 仍是唯一分类真相，`questions` 只描述内容。
- **`answered` 是第三支而不是给 `selected` 加可选字段**：让「没有答案」这件事在类型上不可表达（约束 17 的状态表示纪律）。

### 3.1 必须同步的位置（少一处就有一条路径行为不一致）

| 位置 | 改什么 |
|---|---|
| `src/protocol/events.ts` · `AcpEvent` 的 `permission/request` 变体 | 加 `questions?: PermissionQuestionView[]` |
| `src/protocol/events.ts` · `AcpEvent` 的 `permission/expired` 变体 | 加可选 `reason`（让过期留痕显示问题原文，见 §4.3） |
| `src/protocol.ts` | 把两个新类型加进显式再导出块（`src/protocol.ts` 只是桶，漏了浏览器侧就缺类型） |
| `src/impl/permission.ts` · `PendingPermissionFields` / `permissionRequestFrame` | live 与重连重放共用的唯一构造器，必须带上 `questions` |
| `src/impl/permission.ts` · `permissionReplayFrames` | 同上（它复用 `permissionRequestFrame`，确认即可） |
| `src/client/store/permission.ts` · `PendingPermission` | 加 `questions?` |
| `src/client/store.ts` · `permission/request` 分支 | 该分支是逐字段白名单拷贝，必须加 `questions` |

---

## 4. 宿主改造

### 4.1 识别（纯函数 + per-agent 门禁）

`src/protocol/agent-def.ts` 新增 `isCodeBuddyCommand`，`src/bridge/question-ask.ts` · `questionAskKindOf` 改为按 agent 分派，两支互不干扰：

```
isAntigravityCommand(def) → permissionAskKind(toolCall)   // 前缀 interaction_，逐字不变
isCodeBuddyCommand(def)   → codebuddyAskKindOf(toolCall)  // 见下
其余                       → 'approval'
```

> **两个必须记住的坑**：
> 1. **参数写法不同**：`isAntigravityCommand` 判的是 `args.includes('acp')`（agy 启动行是 `agy acp …`），CodeBuddy 是 `codebuddy --acp`——**带两个连字符**。照抄 agy 的判法会让 CodeBuddy 永远不命中。
> 2. **有别名**：`AGENT_PRESETS` 里 CodeBuddy 的 `executables` 是 `['codebuddy', 'cbc']`。只比对 `codebuddy` 会漏掉配成 `cbc --acp` 的用户，basename 必须两个都认。

`src/impl/permission.ts` 新增 `codebuddyAskKindOf`：

1. 形状 B：`toolCall._meta['codebuddy.ai/toolName'] === 'AskUserQuestion'`；
2. 形状 A：`toolCall.rawInput.toolName === 'AskUserQuestion'`；
3. 取 `questions`（形状 A 在 `rawInput.params.questions`，形状 B 在 `rawInput.questions`）；
4. **结构完整性校验**：`questions` 必须是非空数组，每题 `question` 非空字符串、`options` 是非空数组且至少一项 `label` 非空；任一不满足 → **fail-open 回 `'approval'`**（绝不在界面上画空卡）。
5. 配套 `parseCodebuddyQuestions(toolCall)`（统一覆盖两种形状）与 `codebuddyAnswersFor(questions, picks)`（构造 `answers`，键同时写 `q_<i>` 与问题原文）。

> **不能改 `permissionAskKind` 本身**：`tests/impl/permission.spec.ts` 钉死了 `permissionAskKind({ toolCallId: 'call_1' })` 必须返回 `'approval'`（CodeBuddy 的 id 正是这个形状）。CodeBuddy 的判定条件是工具名，与 `toolCallId` 无关，因此必须是**独立函数**。`permissionAskKind` 一行不改。

**`picks` 的形状定为**：单选写 `string`，多选写 `string[]`（证据 7 两种都吃，取结构化那种；需要时由 CodeBuddy 侧自行拼）。UI 与测试统一用这个形状。

**长度上限**：`question` ≤ 500、`header` ≤ 64、`label` ≤ 200、`description` ≤ 500、每题 `options` ≤ 20、`questions` ≤ 10，超限按 `permissionAskReason` 的既有做法截断并留省略号（约束 29：超限只截断且留标记）。上限常量与校验放 `src/impl/`，与解析同处。

### 4.2 能力声明（仅对 CodeBuddy）

`src/bridge/agent-bridge.ts` · `spawnAndConnect` 的 `initialize` 参数，`clientCapabilities._meta` 只在 `isCodeBuddyCommand(this.def)` 为真时带 `{'codebuddy.ai': { question: true }}`。仿 `effectiveWriteTextFileEnabled` 的差异化写法，对其它 agent 零改变（证据 8 已实测安全）。

### 4.3 `handlePermissionRequest`

CodeBuddy 提问在既有 `question && session.permissionPolicy !== undefined` 与 `auto` 早返回**之前**完成解析（`askKind` 本身已在函数开头算好，这里补的是解析与视图构造）：

1. **正文：复用 `reason`，不改 `shape.ts`**。`PermissionAskCard` 的标题是 `permission.reason ?? permission.toolName`，`permissionChatLine` 也是 `event.reason ?? event.toolName`——两处已认 `reason`。所以 CodeBuddy 提问把 `reason` **直接设为** `questions[0].question`，绕开 `permissionAskReason`（它对 `questions` 全不命中）。好处：`src/bridge/shape.ts` 一行不改，审批输出逐字不变，标题与对话留痕自动是问题原文。
2. **过期留痕**：`permission/expired` 帧没有 `reason`，而 `expiredChatLine` 与 `announceExpiredAsk` 的 notice 都只读 `permissionToolName`（形状 A 会写 `for "DeferExecuteTool"`）。因此给该帧加可选 `reason`，两处在 `askKind === 'question'` 时优先用它；审批分支不动。
3. **视图**：带 `askKind: 'question'`、`questions`、`questionTimeoutMode`；`first` 档把 `autoOptionName` 设为 `questions[0].options[0].label`（**单题单选才有值**，见 §4.5）。
4. **窗口**：与 agy 提问同一档（`elicitationTimeoutMs`），不跟审批窗口。
5. **`toolName`**：仍走 `permissionToolName`，不改（`turn-stream.ts` 只剩 3 行余量）。

### 4.4 作答回传：单一入口、RPC 载荷、在途守卫

**发送只有一个落点**：在 `AgentBridge` 上新增方法（名如 `answerCodebuddyQuestion`），因为它同时持有 `conn`（私有）与 `permissions`。`src/bridge/question-ask.ts` 只保留纯分类与解析，**不持有连接**；`BridgeRpcService` 也不直接 `conn.agent.request`（它只有 `bridge.permissions`）。

**RPC 载荷**：`permission/respond` 现有 `{ requestId, optionId? }`，新增可选 `answers`：

```
{ requestId: string, optionId?: string, answers?: Record<string, string | string[]> }
```

- `src/impl/dispatch.ts` 的 `permission/respond` 分支：只做**形状与上限**校验（`answers` 的题数、每值长度与类型），非法返回稳定错误码（`bad_payload`）。
- **语义校验在 `AgentBridge` 里做**（它拿得到该条目的 view）：`answers` 的 key 必须属于该条 `questions`（只接受 `q_<i>` 与该题原文），value 必须是该题 `options[].label`（多选为 label 数组）。为此给 `src/impl/pending-request.ts` · `PendingRequestLedger` 加一个 `viewOf(requestId)` 只读访问器。**这是安全边界**：不校验就等于把任意文本经私有扩展通道送给 agent。

**结算流程**：

```
1. view = permissions.viewOf(requestId)；不在 → unknown_request
2. 语义校验 answers（见上）
3. 在途守卫：inflight 集合同步占位（见下），占不到 → 直接拒绝（重复点击）
4. await bridge.answerCodebuddyQuestion(view, answers)   // 发扩展方法
5. 成功 → permissions.respond(requestId, { outcome: 'answered', answers })
   失败 → 释放 inflight，条目保持 pending，抛错给浏览器（卡片原地报错，可重试或取消）
6. 若在 await 期间条目已被 cancel/close 结算（respond 前再查一次 has）→ 不 respond，只释放 inflight
```

- **`has()` 不能当在途守卫**：它只查 Map 成员，而 `await` 期间条目一直还在，两个并发点击都会通过。必须在 `await` **之前**同步占一个 `inflight` 标记（`Set<string>` 或条目上的状态），失败时释放，`await` 返回后再查一次 `has`（可能已被 abort/cancel 结算）。
- **绝不**在 `resolveInterruption` 之前或失败后发 `optionId: 'allow'`：那会让 agent 认成「用户已放行但没答题」，问题被静默丢弃（证据 2）。
- **`decision: 'allow'` 的语义边界**：实测只对应「本次中断放行」，未观察到长期授权泄漏。三道护栏：① 永不回 `allow_always`；② 只对确认是 `AskUserQuestion` 的帧走这条 RPC（其它内嵌工具绝不放行）；③ 用户取消 / 到期 `cancel` / `session/cancel` / `closeSession` **绝不**发 `decision: 'allow'`，只以 `cancelled` 结算。
- **`answered` 回给 SDK 时映射成 `{ outcome: { outcome: 'cancelled' } }`**：只解除 inbound request 阻塞，不参与任何授权判断。
- 行为改动面：`src/impl/dispatch.ts` 的 `AcpManager.respondPermission` 需从 `void` 改为 `Promise<void>`（`dispatchRpc` 本身已是 `async`），`src/bridge/bridge-rpc-service.ts` · `respondPermission` / `respondInBridges` 同步改异步。

### 4.5 到期结算（CodeBuddy 提问）

| questionTimeoutMode | 窗口 | 到期结果 |
|---|---|---|
| `cancel`（默认） | > 0 | `cancelled` + 恰一条 notice |
| `first` + 单题单选 | > 0 | 先发 `resolveInterruption`（`questions[0].options[0].label`），成功 → `answered` + 恰一条 notice 点名该项 |
| `first` + 多题或多选 | > 0 | **回落 `cancel`**（无法无歧义选第一项）+ notice 说明未代答 |
| `first` + 扩展失败 | > 0 | **回落 `cancel`** + notice 说明代答失败（绝不改成回 `allow_always`） |
| 任意 | 0（不设限） | 永不触发 |
| 无可用选项 | > 0 | `cancelled` + notice |
| 委派会话 | — | 到达即结算：`cancel` 立即取消；`first` 按上表代答（多题多选同样回落 cancel） |

**这两个函数必须改成异步**：`announceExpiredAsk` / `settleExpiredAsk` 目前是同步函数，`ExpiredAskHost` 只有 `agentId` / `hub`，拿不到连接。改法：

1. 给 `ExpiredAskHost` 增加 `requestInterruption(input): Promise<boolean>`，由 `AgentBridge` 注入（内部走 §4.4 的同一发送入口，**不复制第二份发送逻辑**）。
2. `settleExpiredAsk` 变 `async`：先算决策（纯函数）→ 若是代答则 `await` 扩展 → **按最终结果再广播** notice 与 `permission/expired`。顺序必须是「先发送、后播报」，否则播报会说「已代答 X」而实际失败了。
3. `handlePermissionRequest` 的定时器改为 `void this.settleExpired(...)`（内部兜错，绝不抛到事件循环）；委派早返回改 `return settleExpiredAsk(...)`（该函数已是 async，周边本就是 async）。
4. 同步改 `tests/bridge/expired-ask.spec.ts` 的调用方式。

`permissionChatLine` 的 `first` 文案会显示 `autoOptionName`——因为 §4.3.3 写的是答案 label，这里自动正确；**不需要**再改它的取值来源。

### 4.6 `answered` 的消费点（新增第三支后必须一起改）

| 消费者 | 现状 | 改法 |
|---|---|---|
| `src/bridge/expired-ask.ts` · `expiredChatLine` | 非 `selected` 一律写 `cancelled, not answered for you` | 加 `answered` 分支：`answered "X" automatically`（X 用 `optionName`） |
| `src/bridge/delegate-policy.ts` · `AcpChildPolicyService` 的 `permission/expired` 订阅 | 只把 `selected` 计 `autoAnswered` | `selected` 或 `answered` 都计 `autoAnswered` |
| `src/bridge/delegate-service.ts` · `AcpDelegateService` 的结算统计 | 同上 | 同上 |
| `src/client/permission-dock.tsx` · `PermissionAskCard` | 无 `answered` 概念 | 只是不渲染（条目已结算） |
| `src/client/panel/permission-mirror.tsx` · `PermissionMirrorCard` | 同上 | 同上 |

---

## 5. 界面

### 5.1 对话卡片

`src/client/permission-dock.tsx` · `PermissionAskCard` 在 `askKind === 'question'` 且 `questions` 存在时：

- 标题：**不需要改**（`reason ?? toolName`，而 §4.3.1 让宿主把 `reason` 设成问题原文）；`header` 作小标题（新加）。
- 选项 = `options[].label` 单列，`description` 作选项副标题；**不渲染** `allow / allow_always / reject`；只保留单独的取消键。
- 多题：分页（`第 N / M 题`）或纵向分段，每题独立选择，末题后出现「提交」；保留草稿，不抢占全局 Enter / Esc。
- `multiSelect: true`：多选按钮 + 明确的提交动作（不因单击即答）。
- 到期提示行：`cancel` → 「到期将取消，不会替你作答」；`first` → 「到期将自动选择「X」」（读既有 `autoOptionName`，不让浏览器自己推）。
- 提交时发结构化作答（`answers`），不是 `optionId`。

`questions` 缺省时保持现有扁平 `options` 渲染（agy 与审批路径逐字不变）。**agy 分支不受影响**：它的提问没有 `questions`，答案本来就是审批选项里的 `optionId`，继续走 `selected` 支。

提交期间按钮置为禁用并显示「提交中」，避免重复点击（与 §4.4 的在途守卫双保险）。

### 5.2 设置页镜像

`src/client/panel/permission-mirror.tsx` · `PermissionMirrorCard` 同步支持同一形态并支持作答。它是 `/acp` RPC 会话与未打开对话时的**唯一**作答入口（约束 14），只改对话卡片会让这条路径继续显示三个审批按钮并点选失效。

**同时修掉它的吞错**：现在应答是 `void acp.respondPermission(...).catch(() => undefined)`，扩展失败时用户只看到按钮没反应。改为与对话卡一致的错误行 + 可重试；这是 `/acp` 会话唯一的作答入口，不能静默。

### 5.3 样式

滚动容器是 `.ntr-permission-dock`（`max-height: min(38vh, 320px)` + `overflow-y: auto`），所以**高度要加在 dock 上**，给卡片加 `max-height` 无效（外层仍截在 320px 并滚动）。加 dock 的 modifier class，`first`/多题时放宽到 `min(48vh, 460px)`（与 `.ntr-elicit-dock` 同级）。

同时 `.ntr-permission-reason` 是 `white-space: nowrap; text-overflow: ellipsis`，问题标题会被截成一行——问题形态需单独允许换行（`white-space: normal`），并给 `description` 留出空间。

---

## 6. 独立审查与裁决

本方案经两轮独立审查，均只读不改：

- **第一轮（`agy`，方案级）**：4 处阻断项 + 若干建议。
- **第二轮（`opencode`，文档级）**：6 处必须项 + 14 处建议/可选，逐条核对代码与留档帧。

### 6.1 第一轮裁决

| 审查意见 | 裁决 | 依据 |
|---|---|---|
| `PermissionOutcome` 只有单个 `optionId`，浏览器没有字段回传结构化作答 | ✅ 采纳 | 读码确认；§3 新增 `answered` 支，§4.4 定义 RPC 载荷 |
| 先回权限响应会抢先赢下 `Promise.race`，答案丢失 | ❌ 因果推翻；仅保留其建议的顺序 | 证据 3 的 5 组组合里，#2/#4/#5 三种顺序全部成功。仍按「先 await 扩展再结算」实现，理由改为**失败可见**（§4.4） |
| `first` 档误发 `Always Allow` | ✅ 采纳，最严重一条 | `pickQuestionDefault` 作用在审批选项上；CodeBuddy 侧 `allow_always` → `allowAll`。§4.5 单列 |
| 漏了 4 个消费点（正文 / 留痕 / 镜像 / 帧与重放） | ✅ 采纳 | §3.1 / §4.3 / §4.6 / §5.2 补全 |
| 缺 per-agent 隔离门禁与结构 fail-open | ✅ 采纳 | §4.1 |
| 延迟作答与 multiSelect 格式未验证 | ✅ 已补测 | 证据 5 / 6 / 7 |
| 能力声明仅对 CodeBuddy 发 | ✅ 采纳且已实测 | 证据 8 |
| 行数棘轮余量极窄 | ✅ 采纳 | §7（按 `scripts/check-file-size.mjs` 的计数复核） |
| 建议删基线或新增条目 | ❌ 不采纳 | 基线只许缩不许长；实现避开三个大文件 |
| 「其它」自由文本 | ✅ 采纳为显式非目标 | §1 非目标 |

### 6.2 第二轮裁决（文档级，全部核对通过）

| 审查意见 | 裁决 |
|---|---|
| `autoOptionName` 仍会写 `allow_always`，新增 `autoAnswerLabel` 会造成双轨 | ✅ 采纳，改为**复用 `autoOptionName`**、删掉并行字段（§1.5 / §3） |
| `answered` 会让 `expiredChatLine` 与委派审计把「已代答」显示/统计成「拒绝」 | ✅ 采纳，§4.6 单列全部消费点 |
| `announceExpiredAsk` / `settleExpiredAsk` 是同步函数、`ExpiredAskHost` 没有连接 | ✅ 采纳，§4.5 定异步方案与「先发送后播报」顺序 |
| 浏览器→宿主的 `answers` 载荷未定义；`this.permissions` 在 `BridgeRpcService` 不存在 | ✅ 采纳，§4.4 定载荷、单一发送入口与校验分层 |
| `has(requestId)` 不是在途守卫，双击会发两次 | ✅ 采纳，§4.4 用 `inflight` 占位 |
| `docs/README.md` 写「当前五项」，与 `todo.md` 六项不一致 | ✅ 采纳，已同步 |
| 证据表缺「先回权限再发扩展」一行 | ✅ 采纳，证据 3 扩成 5 组组合 |
| `permissionAskReason` 对形状 A 返回 `DeferExecuteTool · q`；notice 只用 `permissionToolName` | ✅ 采纳（已改为不经 `permissionAskReason`；notice 走 `permission/expired` 的新增 `reason`） |
| `PendingPermissionFields` 不在 `events.ts`；新类型没进 `src/protocol.ts` 桶 | ✅ 采纳，§3 与 §3.1 更正 |
| `isCodeBuddyCommand` 漏 `cbc` 别名 | ✅ 采纳，§4.1 两个名字都认 |
| `question-ask.ts` 19 行 / `shape.ts` 343 行（我写成 17 / 322） | ✅ 采纳，§7 更正 |
| `max-height` 加在卡片上无效，滚动容器是 dock；标题 `nowrap` 不换行 | ✅ 采纳，§5.3 |
| `answers` 缺宿主侧校验与上限 | ✅ 采纳，§3 / §4.4 定义形状校验 + 语义校验 + 上限 |
| 镜像卡吞错，失败无反馈 | ✅ 采纳，§5.2 |
| `mock-agent.mjs` 没有 `resolveInterruption` 处理器 | ✅ 采纳，§8 |
| `AGENTS.md` 已 150 行满、`permissions.md` 218 行超阈值 | ✅ 采纳，§8 写明原地改写与净增控制 |
| 漏 `AGENTS/protocol.md` 等文档 | ✅ 采纳，§8 |
| §4.4 与 §7 对发送落点自相矛盾 | ✅ 采纳，`AgentBridge.answerCodebuddyQuestion` 单一入口（§4.4 / §7） |
| `call_00_<hex>` 说法过窄 | ✅ 采纳，改为 `call_*`（§2.1） |
| 「八条真机抓帧」措辞不准确（证据 8 是 initialize 对照） | ✅ 采纳，改为「八条真机证据」 |
| 「早返回之前算 `askKind`」表述不准 | ✅ 采纳，§4.3 |
| `picks` 形状与多选序列化未定 | ✅ 采纳，§4.1 定为单选 `string` / 多选 `string[]` |
| `questions[]` / `description` 无长度上限 | ✅ 采纳，§4.1 给全部上限 |

### 未决 / 实施时复核

- **`_codebuddy.ai/resolveInterruption` 的版本兼容**：实测 2.189.0 可用，无版本下限证据。不支持时报 `-32601`，按 §4.4 保留条目并报错，**不**降级回 `allow`。
- **`decision` 取值集**：只用过 `'allow'`；`deny` 等未测，本方案不依赖（取消走 `cancelled` 结算，不发 RPC）。
- **`queued: false` 的含义**：未确认 `true` 何时出现，不据此做任何分支。
- **到期 `first` 代答是否真的需要 `decision: 'allow'`**：实测成功，但语义上代答不是「用户放行」。若后续发现更贴切的取值再调整。

---

## 7. 实施顺序与行数门禁

**已锁定的三个大文件余量**（按 `scripts/check-file-size.mjs` 的 `lineCount` 规则）：

| 文件 | 当前 | 基线 | 余量 |
|---|---|---|---|
| `src/bridge/turn-stream.ts` | 2538 | 2541 | **3 行** |
| `src/client/store.ts` | 1561 | 1597 | **36 行** |
| `src/bridge/agent-bridge.ts` | 2142 | 2209 | **67 行** |

落点规划：

1. **纯逻辑**（`codebuddyAskKindOf` / `parseCodebuddyQuestions` / `codebuddyAnswersFor` / 上限校验 / 到期决策）→ `src/impl/` 新簇 + `src/impl.ts` 再导出。
2. **扩展方法发送与结算编排** → `AgentBridge` 上新方法（`answerCodebuddyQuestion`），是**唯一**发送入口；用户作答与到期代答都调它。`src/bridge/question-ask.ts`（19 行）只保留分类/解析的薄分派，**不持有连接**。
3. **`agent-bridge.ts` 只做接线**：`handlePermissionRequest` 里加解析与视图构造、`autoOptionName` 赋值、`answered` 结算，净增须 ≤ 60 行。
4. **`turn-stream.ts` 与 `shape.ts` 都不改**：正文走 `reason` 直接赋值（§4.3）。
5. **`expired-ask.ts`**（162 行，不在基线）改异步、加 CodeBuddy 到期分支、`expiredChatLine` 的 `reason`/`answered` 分支。
6. **客户端**：新组件落独立文件（`src/client/permission-question-card.tsx`），`permission-dock.tsx` 只加分派；镜像卡同步。
7. **`store.ts` 只加字段透传**，净增 ≤ 30 行；如超则把 `permission/request` 的拷贝逻辑迁进 `src/client/store/permission.ts`（已有该簇）。

---

## 8. 测试与验收

### 受影响的既有用例

- `tests/impl/permission.spec.ts`：`permissionAskKind` 对非 `interaction_` 一律 `'approval'` 的断言必须保持不变。
- `tests/bridge/expired-ask.spec.ts`：`questionAskKindOf` 与 `announceExpiredAsk` / `settleExpiredAsk` 的断言；后两者改异步后**调用方式要同步改**。
- `tests/permission-dock.spec.tsx`：扁平 `options` 提问态（agy）与审批态的 DOM 断言。
- `tests/panel/permissions.spec.ts`、`tests/impl/dispatch.spec.ts`、`tests/store.spec.ts`：随应答载荷、异步签名与镜像卡同步。

### 必须新增

1. **纯逻辑**（`tests/impl/`）：形状 A / B 的识别与解析；缺 `questions`、空选项、`label` 全空 → fail-open `'approval'`；`answers` 构造（单题 / 多题 / 多选，键双路）；全部长度上限与截断标记。
2. **门禁隔离**：`codebuddy` 收到 `interaction_` 仍判 `'approval'`；非 `codebuddy` 收到 `AskUserQuestion` 仍判 `'approval'`；`cbc --acp` 与 `codebuddy --acp` 都命中。
3. **帧一致性**：`permissionRequestFrame` 与 `permissionReplayFrames` 对 `questions` 逐字节一致（重连不丢字段）。
4. **真实子进程链路**（`tests/bridge/` + `tests/mock-agent.mjs`）：mock agent 需**新增** `_codebuddy.ai/resolveInterruption` 处理器（记录请求参数、返回 `{resolved:true,queued:false}`）与 `-32601` / 不响应的 env 开关（现有 mock 只有 `PERM`，没有任何 `_codebuddy` 方法）。断言：插件**先**发扩展、**不**回 `allow`；`-32601` 时条目保留、卡片可报错重试；取消 / `session/cancel` 不发 `decision: 'allow'`；重复点击只发一次。
5. **防误授权**：`first` 档与委派会话在 CodeBuddy 提问上**绝不**产生 `optionId: 'allow_always'`，且 `permission/request` 帧的 `autoOptionName` **绝不**等于 `Always Allow` / `allow_always`；多题 / 多选回落 `cancel`；扩展失败回落 `cancel`。
6. **`answered` 消费者**：`expiredChatLine` 输出「已代答 X」而非「取消」；两个委派审计把 `answered` 计入 `autoAnswered`。
7. **载荷校验**：`permission/respond` 的 `answers` 非法（key 不属于该题、value 不是该题 label、超上限）→ 稳定错误码，且不发出扩展请求。
8. **能力声明**：`initialize` 的 `_meta` 仅对 CodeBuddy 发出，其它 agent 请求体逐字节不变。
9. **UI**：`PermissionDock` 与 `PermissionMirrorCard` 渲染 `header` + `question` + `label` + `description`，不渲染 Always Allow / Allow / Reject；单题、多选、多题、取消、提交中禁用、失败错误行。
10. **留痕**：`permissionChatLine` / `expiredChatLine` / 到期 notice 显示问题原文而非 `DeferExecuteTool`。

### 验收命令

核心逻辑、协议与 UI 改动落地后跑全量 `npm run verify`（prepack 行数棘轮 + 两端构建 + `vitest run tests`）；改动用户可见文案须先 grep 命中的 spec 秒级验证。

### 同提交必须更新的文档

`AGENTS.md`**已正好 150 行**（文件自带「超过 150 行立刻外置」规则），所以约束 13 / 14 / 29 的更新必须**原地改写、等量置换**，不许净增。其余：

- `AGENTS/permissions.md`（已 218 行，超过单篇 200 行拆分阈值）→ §5.1 更新按净增 0 行处理，超阈值的内容拆到 `AGENTS/` 新篇并在 `AGENTS.md` 索引登记。
- `AGENTS/protocol.md`（已 281 行）→ §1 补 `permission/respond` 的 `answers` 载荷与私有扩展方法，净增控制。
- `AGENTS/conversation-dock.md` → 问题卡的形态与多题 / 多选交互。

### 真机验收（唯一无法用 mock 替代）

以 `default` 权限模式的 CodeBuddy 会话，真实触发一次提问：卡片显示问题原文与选项、点选后 agent 回复所选内容、`first` 档到期不产生 `allow_always`、镜像卡同样可作答。

---

## 9. 风险

| 风险 | 缓解 |
|---|---|
| 私有 RPC `_codebuddy.ai/resolveInterruption` 无版本保证，未来可能改名或删除 | 失败即报错可见、条目保留、可重试；不静默降级。发送只有一个入口，改名只改一处 |
| 误授权（`allow_always` / `allowAll`） | §4.5 硬规则 + 专项测试断言 `autoOptionName` 永不为 `Always Allow` |
| 把非提问的 `AskUserQuestion` 同名帧误判 | per-agent 门禁 + 结构完整性 fail-open |
| 任意文本经私有扩展送到 agent | `answers` 形状校验（dispatch）+ 语义校验（AgentBridge 对 view） |
| 双击 / 竞态发两次扩展 | `inflight` 占位 + UI 提交中禁用；`await` 后复查 `has` |
| 用户点击恰逢到期 | `expireAsk` 入口处对所有档位检查 `inflight`，在途一律不结算；定时器在 `undefined` 且仍在途时自挂重试（§10.3.1） |
| `/acp` RPC 面误用 `optionId` 答提问 / 在途取消 | 带 `questions` 的 ask 收到 `optionId` 即 `bad_payload`；`isAnswering` 期间取消即 `unknown_request` |
| 多题 / 多选 UI 复杂度 | 分页 + 显式提交；多选不因单击即答 |
| 能力声明影响其它 agent | 仅对 CodeBuddy 发；其余零改变（证据 8） |
| 行数棘轮 | §7 的落点规划；超限即改落点，不抬基线 |
| `bypassPermissions` 下工具根本不在（§2.5） | 文档说明，不让用户误以为插件漏判 |

---

## 10. 实施记录

落地完成。与本文的偏差逐条列在下方——凡是偏离 §4/§5 的地方都写清原因。

### 10.1 实际改动

**新增（7 个源文件 + 4 个测试）**

| 文件 | 作用 |
|---|---|
| `src/impl/codebuddy-ask.ts` | 纯逻辑簇：读两种套壳、截断上限、`q_<i>`/原文双写、答案归一化（安全边界）、RPC 形状校验、到期取值 |
| `src/bridge/codebuddy-ask.ts` | 私有扩展的唯一发送口：`sendResolveInterruption` / `answerCodebuddyQuestion` / `codebuddyClientCapabilities` / `toolCallIdOf` |
| `src/bridge/permission-ask.ts` | `buildPermissionAsk`：一次询问的全部视图（kind 门禁、questions、reason、options、deadline、autoName）纯构建 |
| `src/client/permission-question-card.tsx` | 结构化提问的表单卡 |
| `tests/impl/codebuddy-ask.spec.ts` | 21 例：两种套壳、fail-open、截断、取值、归一化注入边界、RPC 形状、`isCodeBuddyCommand` |
| `tests/bridge/codebuddy-question.spec.ts` | 2 例：真实子进程全链路（答案确实到达扩展，`perm=cancelled`）＋扩展缺失时保留条目并报 `send_failed` |
| `tests/permission-question-card.spec.tsx` | 9 例：卡片形态、单击即答 vs 显式提交、多选数组、失败就地显示、取消 |
| `tests/mock-codebuddy-ask.mjs` | mock 的 CodeBuddy 场景（提问帧 + 扩展 handler + 等待器），为 `mock-agent.mjs` 的行数棘轮拆出 |

**修改**：`src/protocol/events.ts`（`PermissionQuestionView` / `PermissionQuestionOptionView` / `PermissionAnswers` / `PermissionOutcome` 第三支 / 帧字段）、`src/protocol.ts`、`src/protocol/agent-def.ts`（`isCodeBuddyCommand`）、`src/impl/permission.ts`、`src/impl/pending-request.ts`（`pendingOf`）、`src/impl/dispatch.ts`、`src/bridge/agent-bridge.ts`、`src/bridge/expired-ask.ts`、`src/bridge/question-ask.ts`、`src/bridge/bridge-rpc-service.ts`、`src/bridge/manager.ts`、`src/bridge/delegate-policy.ts`、`src/bridge/delegate-service.ts`、`src/client/store.ts`、`src/client/store/permission.ts`、`src/client/permission-dock.tsx`、`src/client/panel/permission-mirror.tsx`、`src/client/acp-ui.tsx`、`tests/bridge/expired-ask.spec.ts`、`tests/mock-agent.mjs`。

文档同步：`AGENTS.md`（约束 13 / 14）、`AGENTS/permissions.md` §5.1 + 排查段 + 代码索引、`AGENTS/protocol.md` §1、`AGENTS/conversation-dock.md` §10.0.2 + 代码索引、`docs/todo.md`。

### 10.2 与本文的偏差及原因

1. **`expired-ask.ts` 的 API 从位置参数改成对象**（`ExpiredAskInput`）。原计划是加第 9、10 个位置参数；实际写下来 8 个位置参数已经无法阅读，再加两个必然出错。`announceExpiredAsk` 拆成 `planExpiredAsk`（纯决策）+ `announceExpiredAsk`（只播报），`expireAsk` 是异步总入口。
2. **新增 `ExpiredAskHost.isPending` 与共享在途互斥**（本文未写）。`expireAsk` 在投递结构化答案时有一次 `await`，用户完全可能在这个窗口里点卡片作答。没有这个谓词，过期会把用户的选择覆盖成「超时未答」；仅有它还**不够**——在 `cancel` 档和自动代答档，到期不会走投递分支，因此在途检查必须在入口处对**所有**档位生效。这是本文风险表第 5 行「`inflight` 占位 + `await` 后复查 `has`」在**到期侧**的对应物：`inflight` 只挡双击，`isPending` 只挡播报，两者叠加才挡得住「作答 vs 到点」。详见 §10.3.1。
3. **`buildPermissionAsk` 抽成独立模块**（本文 §7 只说要落 `src/impl/` 或 `src/bridge/question-ask.ts`）。行数棘轮把 `agent-bridge.ts` 锁在 2209 行，而视图构建约 50 行；抽成纯函数后 `agent-bridge.ts` 反而缩到 2204 行，且 deadline 可注入时钟（`now` 参数），视图可直接测。
4. **`answerCodebuddyQuestion` 移到 `src/bridge/codebuddy-ask.ts` 而非留 `AgentBridge`**：它是私有扩展的全部规则（合法性、什么算送达、失败不结算），和扩展方法名住在一起；`AgentBridge.respondCodebuddyQuestion` 只剩 10 行适配。同理 `AgentBridge.expiredAskHost(requestId)` 接收可选的 `requestId` 以装配 `isPending`。
5. **`pendingViews()` 的 `viewOf` 改名 `pendingOf`**，并返回 `{requestId, sessionId} & TFields`（与 `pendingViews()` 同形）。只返回 `TFields` 时拿不到 `sessionId`，作答要它。
6. **`store.ts` 的 `permission/request` 逐字拷贝搬进 `src/client/store/permission.ts` 的 `pendingPermissionFrom`**。另一会话的提交把 `store.ts` 顶到基线 1597 行（实际只剩 1 行余量），逐字段透传写不进去；搬出后 `store.ts` 反而降到 1587 行。
7. **`tests/mock-agent.mjs` 的 CodeBuddy 场景拆成 `tests/mock-codebuddy-ask.mjs`**：`mock-agent.mjs` 也锁在 1759 行基线。
8. **设置页镜像的提问表单内联在 `permission-mirror.tsx`**（本文 §5.2 只说要「同一套规则」）。该页不加载 dock 的 `.ntr-*` 样式，复用 `PermissionQuestionCard` 会得到无样式按钮；改为内联样式实现同一套交互规则，纯逻辑（`questionNeedsSubmit` / `questionAnswersOf`）仍共用。

### 10.3 上线门禁

`npm run verify`（prepack + 全量 vitest）全绿；`npm run check:size` 通过且**没有**新增基线条目：`agent-bridge.ts` 2204/2209、`store.ts` 1587/1597、`mock-agent.mjs` 1759/1759，其余新文件均 < 1000 行。

### 10.3.1 落地级独立审查（第三、四轮）与修复

`agy` 对本轮 diff 做了两轮只读审计。第三轮报 2 个应当修复 + 3 个建议项；第四轮（针对第三轮的修复）报 1 个阻断项 + 1 个应当修复。逐条核对后**全部为真**，已修：

第三轮：

1. **`cancel` 档到期绕过在途互斥**（真，已修）。`expireAsk` 原先只在 `first` 档才看到 `inflight`；`cancel` 档以及 `first` 下的多题/多选会直接播报「超时取消」。若此刻用户点击的答案正在私有扩展上飞，结果是卡片消失、对话说「取消」，而 agent 实际会按用户答案继续。现改为在 `expireAsk` **入口**就对 `inflight` 判定一次，任何档位都不覆盖在途作答。
2. **`/acp` RPC 面可绕过两道约束**（真，已修）。对结构化提问传 `optionId` 会结算成 `selected`、把 `allow` 发给 agent；自动代答在途时点「取消」会隐藏卡片并谎报取消。现补：带 `questions` 的 ask 传 `optionId` → `bad_payload`；`isAnswering` 期间取消 → `unknown_request`。取消本身（无 `optionId`）仍合法，那是卡片的取消键。
3. **到期与在途相撞后可能失去定时器**（真，已修）。定时器是一次性的；若那一跳因在途返回 `undefined`，而该次投递随后失败，条目会留在待答状态却再无定时器接管。定时器整段搬进 `expired-ask.ts` 的 `armExpiry`，在仍有待结算时按 `APPROVAL_ANSWER_RETRY_MS`（1 s）重挂同一档位。
4. **`codebuddyAnswersFor` 缺原型键守卫**（真，已修）。题干来自 agent，`answers['__proto__'] = value` 会改原型而非写自有属性。现复用同一个 `isSafeKey`；跳过原文键时 `q_<i>` 仍在，题目不会丢。
5. 测试只覆盖了 `first` 档的互斥（真，已补）。

第四轮（针对上述修复）：

6. **到期定时器绑到了错误的 host 面**（真，已修，最严重）。`expiry.host` 在 `permissions.create` **之前**构造，因此 `armExpiry({ ...expiry, ... })` 展开的是一个没有 `requestId` 的 host——`isPending`、`inflight` 互斥、`armExpiry` 自身的重挂**三者在生产路径上全部静默失效**。这与第 1、3 条修的是同一处，但被构造顺序吃掉了。现改为 `host: this.expiredAskHost(requestId)`。回归守卫：`binds the armed deadline to the ledger entry, so a click wins the race`（变异验证：换回无参写法即失败）。
7. **重挂后的定时器脱离外层清理**（真，已修）。外层 `clearTimeout(timer)` 拿的是初始句柄，重挂产生的新句柄清不掉。`armExpiry` 改为返回 `ExpiryTimer`（`clear()` 关掉当前那一个），`agent-bridge` 的 `timer` 类型随之改变、结算回调调 `timer?.clear()`。

### 10.5 后续修订：多题分页 + 每题自定义输入（CodeBuddy 2.190.0 复核）

用户反馈两件事：多题一次全画在一页（三题把 dock 撑满、提交键被挤出可视区），以及**每一问都没有自定义输入**。两条都已落地。

**为什么原先没有自定义输入**（三层，逐层确认）：

1. **线格式没有这个字段**：agent 侧 `callAskUserQuestion` 构造的 schema 只有 `id / question / header / options / multiSelect`，没有任何「允许自定义」的标记——所以这不是「我们漏读了某个字段」。
2. **插件按当时的结论主动禁掉了**：本文 §1.8 把自由文本列为非目标，`normalizeCodebuddyAnswers` 要求每个值都是该题 `options[].label`（否则 `bad_payload`），`parseCodebuddyAnswers` 还把值长卡在 `label` 上限（200）。
3. **agent 端其实完全支持**：`handleResolveInterruption` 在 `decision === 'allow'` 且工具是 `AskUserQuestion` 时，只把 `answers` 的**键**重映射（`q_<i>` / `id` / 题干，认不出的键原样保留），**值原样**交给 `askService.doneAsk`——不校验是否在选项里。CodeBuddy 自己的 Web UI 也确实每题带 `customText`，最终 `answers` 只用 `q_<i>` 键、值就是那段文本（多选时把文本追加进数组）。

**结论：必须由插件提供这个输入框**（线格式支持、我们自己的校验曾经拦掉）。

**落地**：

- **分页**：多问一次只画一题，页内保留「第 N / M 题」，底部 `上一题 / 下一题`，翻页不清草稿；单选页点完标签自动翻到下一页，多选与打字不翻。
- **自定义输入**：每题一个文本框；单选问里打字与点标签互斥（只有一个答案），多选问里打字追加为数组一项；打字永不触发「单击即答」，必须显式 Submit。
- **安全边界仍在**：浏览器 → 宿主这一跳用 `PermissionAnswersInput`，自定义文本必须以 `{ custom }` 显式标记（`parseCodebuddyAnswers` 要求对象**恰好**只有 `custom` 键、长度 ≤ `CODEBUDDY_QUESTION_LIMITS.custom`）；**未标记的字符串仍然必须是该题自己的标签**，注入边界没有放宽。归一化后发给 agent 的是纯字符串（`codebuddyAnswersFor` 不变）。
- 设置页镜像 `MirrorQuestionForm` 与对话卡共用同一组纯函数，只有 JSX / 内联样式不同。

**未复核**：`askService.doneAsk` 之后模型侧如何呈现这段文本（只确认了值原样送达，没有逐版本核对提示词拼装）；2.189.0 之外的版本行为同 §10.4 的免责。

### 10.4 仍需真机确认的事项

mock 能证明的是「插件把答案送到了扩展方法、并且没有把 `answered` 当成取消」，无法证明 CodeBuddy 2.189.0 之上版本的行为。真机验收仍按 §8「真机验收」清单执行：`default` 模式下让 CodeBuddy 真的问一次、点选后 agent 复述所选内容、`first` 档不产生 `allow_always`。**注意**：用户默认档是 `bypassPermissions`，该档下模型手里没有 `AskUserQuestion`（§2.5），做真机验收必须先切到 `default`。
