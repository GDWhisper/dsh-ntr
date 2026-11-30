# Issue #38 实施方案：ACP 模型注入 dsh 原生模型选择器

> 对应 GitHub issue：[#38](https://github.com/GDWhisper/dsh-ntr/issues/38)。
> 本方案是 `AGENTS.md`「心智模型」铁律与 `docs/acp-mode.md` §5「NTR 模型的结构性隔离与座位遮蔽」历史教训之后，第二次尝试解决「其他插件（尤其是手机端自绘界面插件）无法选择 ACP agent 模型」的问题。
> 与早年被放弃的「ACP 作为 provider 接入 DSH 模型选择器」方向的区别：**不改变产品形态、不恢复旧路由轴**，只在现有「模式隔离」架构基础上新增一条很窄的、显式区分 provider 的旁路。

---

## 0. 背景：用户的真实需求是「解读 B」

issue 原文很简短：「agent 的模型没有注入 dsh，在其他插件里无法选择模型」。这句话有两种技术解读：

- **解读 A（只读发现）**：其他插件只想知道「现在有哪些 ACP 模型可选」，不要求复用宿主原生 `ModelSelect` 组件。
- **解读 B（真正接入原生选择器）**：其他插件读的是宿主的全局模型目录（`ctx.llm.listProviders()` / `listModels()`），且选中后调用的是宿主官方 `session/select-model` 这个 RPC——因为手机端插件是**完全自绘界面**，不认识也接不到 dsh-ntr 自己画的 `AcpSessionMenu` / `ModelCatalogBlock` 这套独立 UI，只认官方模型选择器这一条数据+写入通道。

用户确认：本次需求是**解读 B**。早期版本确实把 ACP 接成了 DSH 模型路由上的一个 provider（`acp@<agentId>`），能在原生选择器里用，但磕磕碰碰，最终被迫走向模式隔离路线（现行 `AGENTS.md` 铁律）。这次不是要推倒重来，而是在隔离架构之外新开一条「仅供其他插件读取/选择」的窄通道。

---

## 1. 已验证的历史故障（为什么不能简单复原早期做法）

以下三条在 `docs/acp-convergence.md` §1.1、§2.2、§2.4 中有实测证据支撑，是本方案必须规避的边界：

| 故障 | 根因 | 证据 |
|---|---|---|
| 污染全局默认模型 | `selectModel` 内部除了写会话路由，还会调用 `ctx.agentDefaultModel.saveSelection()`，这是**进程级全局默认**，不分会话、不分模式 | `docs/acp-convergence.md` §1.1：「`selectModel` 内部做三件事……`ctx.agentDefaultModel.saveSelection(selected)` —— 污染全局默认」 |
| 目录门禁与「不广播」互斥 | `selectModel` 写入前要求 `modelAvailable()` 通过（即 `ctx.llm.isModelInCatalog()` 为真），而隔离策略要求 `AcpLlmAdapter.listModels('acp')` 永远返回空数组 | `src/bridge/adapter.ts` 注释原文：「Advertise NOTHING, on purpose」；实测报错 `session/model-unavailable: Select an available model before sending a message.` |
| 跨模式状态串台 | `modelSelection` 投影的 `pending` 字段不带模式信息，标准模式选的模型会被当成「尊重用户选择」带进 NTR 模式 | 会话 `940a8365` 实测复现：system prompt 已是 ACP preset 的 217 字符无工具版，却仍路由到原生 provider |

**本方案的设计前提**：只要不恢复「ACP 作为 provider 挂进 `ctx.llm.listProviders()` 的全局目录」这条轴本身的语义（即不恢复 `acp@<agentId>` 式的全局可路由 provider），只是**单向开放一个只读的、按 agent 勾选过滤的模型列表**，上述第二条「门禁互斥」会随开放列表自动消失（门禁要求「确实在目录里」，现在确实在了），第三条「跨模式串台」与本方案无关（那是 `modelSelection` 投影的旧机制问题，本方案不触碰它）。只有第一条「污染全局默认」是本方案必须主动处理的点。

---

## 2. 真实源码核实结果（2026-11-29，`deepseek-harness` 仓库现状）

### 2.1 `selectModel` 的真实实现

路径：`packages/api/session-controller/src/commands.ts` `SessionCommandController.selectModel()`

```ts
async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
  const agent = await this.resolveAgent(request.sessionId)
  return this.agents.serializeImageAdmission(agent, async () => {
    try {
      await this.requireModel(request)              // ① 目录门禁，不过直接 throw
      const selected: AgentModelSelection = { provider, model, reasoningEffort? }
      await this.ctx.llm.resolveCallConfig(selected)
      agent.model.select(selected)                   // ② 写会话自己的路由（无害）
      void this.ctx.agentDefaultModel.saveSelection(selected).catch(...)
                                                        // ③ 异步写全局默认（污染源）
      return { selected: { ...selected } }
    } catch (error) { throw new RemoteError('session/model-unavailable', ...) }
  })
}

private async requireModel(selection): Promise<void> {
  if (!await modelAvailable(this.ctx, selection)) {
    throw new RemoteError('session/model-unavailable', 'Select an available model before sending a message.', ...)
  }
}
```

门禁 `modelAvailable()`（`packages/api/session-controller/src/catalog.ts`）直接调用 `ctx.llm.isModelInCatalog(provider, model)`：

```ts
// packages/llm/llm/src/index.ts
async isModelInCatalog(provider: string, model: string): Promise<boolean> {
  if (!this.adapters.has(provider)) return false
  return (await this.listModels(provider)).some(entry => entry.id === model)
}
```

**结论**：门禁不是「建议性」的，是字面意义上检查 `listModels(provider)` 的返回值里有没有这个 id。`AcpLlmAdapter.listModels()` 现在永远返回 `[]`（`src/bridge/adapter.ts`），所以 ACP 模型永远过不了这道门禁，`selectModel` 永远在第①步失败——这就是为什么这条路线今天完全走不通。

### 2.2 污染源是一个独立的小插件，不是绑死在 `selectModel` 里

`SessionController`（`selectModel` 所在类）是一个巨大的单体服务——同一个类里挂了发消息、取消、分叉会话、重命名、列表、附件等十几个 RPC。**但真正执行「写全局默认模型」这件事的，是另一个完全独立、单独注册的插件**：

路径：`packages/core/agent-default-model/src/index.ts`，宿主组装行：`packages/bundle/base/cordis.patch.yml` 第 90-91 行 `id: agent-default-model`，包名 `@deepseek-ai/dsh-agent-default-model`。

```ts
export class AgentDefaultModelConfig extends Service {
  currentSelection(): ModelSelection { ... }          // 只读当前默认
  async saveSelection(next: ModelSelection): Promise<void> {
    const entry = this.ownerContext.fiber.entry
    if (entry === undefined) return
    const editor = this.ctx.get('configEditor')
    if (editor === undefined) return
    const config = { provider: next.provider, model: next.model, ... }
    const saved = this.saves.then(() => editor.edit(entry, () => config))
    this.saves = saved.catch(() => {})
    await saved
  }
}
```

全文仅 98 行，职责单一到只有 `currentSelection()` / `saveSelection()` 两个方法。这与 `SessionController` 那个大服务是**两个不同的 Cordis 插件行**，互不耦合。

### 2.3 「禁用一行+插入替代实现」手法在本仓库确有先例

`packages/schedule/schedule/tests/fixtures/source-task-input-confinement/cordis.yml` 里确有 `disabled: true` 的真实用法（`id: session-title-llm` / `id: typert-loader` 各一行），证明插件开发指南里「场景 2：替换官方插件」不是纸面抽象，是这套 Cordis 微内核架构认可、且在本代码库测试夹具里实际跑过的模式。

---

## 3. 方案设计：两层改动，互不依赖

### 3.1 第一层（数据层）：开放 `listModels('acp')`

**目标**：让已配置 ACP agent 的、用户勾选暴露的模型（`AcpAgentDef.exposedModels`）作为**与原生 provider 同形状的目录条目**出现在 `ctx.llm.listProviders()` 全局目录里，手机插件等读这份目录的消费者就能看到它们。

**改动点**：`src/bridge/adapter.ts` 的 `AcpLlmAdapter.listModels()`

- 现状：永远返回 `[]`（文档注释：「Advertise NOTHING, on purpose」，理由是宿主目录构建是 per-request、不接 session id，广播会让所有会话都看到）。
- 改为：**新增一个显式开关**（见 3.3），开关关闭时保持现状（返回 `[]`，零风险、零行为变化）；开关打开时，返回该 agent `exposedModels` 过滤后的模型列表，id 用现有的 `agentId@choice` 形式（`buildAdapterModelId`，`src/impl/catalog.ts` 已有实现，无需新写）。

**不改变的事实**：`LlmAdapter.listModels` 的契约本身是 advisory 的（宿主源码 `packages/llm/llm/src/index.ts` 注释：「catalog membership remains advisory and does not control request routing」）——这意味着即使不开放列表，`acp@agent@choice` 这个精确 id 今天也能被直接拿去调用（`resolveModel`/`prepareCall` 不走目录门禁）。开放列表只影响「门禁判断」和「手机插件的下拉框里看不看得到」，不改变底层调用能力。

### 3.2 第二层（写入层）：用一条窄旁路挡住污染源

**目标**：手机插件通过官方 `selectModel` 选中 ACP 模型后，门禁通过（因为第一层已把它列进目录）、会话路由正常写入，但**全局默认模型这一步必须被挡住**——否则「选一次 ACP 模型，污染所有模式的新会话默认」这第一条历史故障会原样复现。

**改动点**：`cordis.patch.yml` 新增一对 `disabled: true` + `insert`：

```yaml
# 1. 禁用宿主官方的全局默认模型服务
- id: agent-default-model
  disabled: true

# 2. 插入我们自己的替代实现（同名服务，按 provider 分流）
- insert:
    - id: dsh-ntr-agent-default-model
      name: dsh-ntr/agent-default-model
```

替代实现（新文件，建议 `src/bridge/agent-default-model-guard.ts`）：

```ts
// 伪代码骨架，字段/类型需对齐宿主 ModelSelection 定义
export class GuardedAgentDefaultModel extends Service {
  constructor(ctx, private readonly inner: /* 原版实现的构造参数 */) {
    super(ctx, 'agentDefaultModel')
    this.delegate = new OriginalAgentDefaultModelConfig(ctx, inner) // 原版逻辑完整复用
  }

  currentSelection(): ModelSelection {
    return this.delegate.currentSelection()   // 读路径完全不动
  }

  async saveSelection(next: ModelSelection): Promise<void> {
    if (next.provider === 'acp') return        // 唯一改动：ACP 选择不落盘
    return this.delegate.saveSelection(next)    // 其余 provider 原样写入
  }
}
```

**关键设计约束**：
- **只多一个 `if`，不重新实现保存逻辑**——原版 `AgentDefaultModelConfig` 作为内部委托对象完整复用（或直接 `extends` 并 `override saveSelection`，视 Cordis `Service` 基类的继承可行性选择），避免「等价替换未经验证」的风险在落地时真正发生。
- **`currentSelection()` 零改动**——任何读默认模型的地方（设置页、会话初始化等）行为不变。
- **判断字段用 `provider === 'acp'`**，不用 agent id 白名单，因为 dsh-ntr 所有 ACP 调用的 provider 固定是 `'acp'`（`AcpLlmAdapter` 的 `providerInfo()` 返回 `{ id: provider, name: 'NTR' }`，id 是路由字面量、name 只是原生选择器的显示品牌），判断面最小、最不容易漏判。

### 3.3 新增的用户可控开关：「原生可见」

对齐 `ModelCatalogBlock`（`src/client/panel/model-catalog-block.tsx`）现有的 `exposedModels` / `autoDiscoverModels` 两用户可控项的风格，新增第三个 per-agent 开关：

- **字段**：`AcpAgentDef.nativeVisible?: boolean`（默认 `false`，显式 opt-in，不默认改变现有用户体验）。
- **UI**：设置页 agent 详情卡新增一个 checkbox，紧邻现有「自动发现新模型」开关，文案需要显式说明代价（参考文档 §4 的提示语）。
- **数据流**：`listModels('acp')` 只对 `nativeVisible === true` 的 agent 返回其 `exposedModels` 过滤后的列表；其余 agent 保持 `[]`。

**为什么需要这个开关而不是全局打开**：`buildModelCatalog(ctx)` 是全局、不分 session 构建的（宿主侧既有限制，无法规避），一旦某个 agent 被打开，**所有会话（包括完全没用 ACP 的普通对话）** 都会在原生选择器里看到它的模型条目。这是一个产品决策面的代价，必须让用户针对每个 agent 显式选择，而不是默认全开。

---

## 4. 两个必须显式处理的次生风险

### 4.1 「一个会话锁一个 agent」与官方入口的冲突

`BridgeManager.bindChatAgent()`（`src/bridge/session-registry-service.ts`）规定一个 DSH 会话第一轮 ACP 轮次跑过后就**锁定**在该 agent 上，切换别的 agent 会抛 `agent_locked` 错误。

但官方 `session/select-model` 完全不知道这把锁的存在——如果手机插件在一个已锁定的会话上，通过官方入口选了**另一个** agent 的模型（`acp@otherAgent@choice`），会绕开 `bindChatAgent` 的校验直接写会话路由。

**需要的处理**：在第一层「开放 listModels」落地时，必须同步在 `selectModel` 实际生效的路径上（即会话路由写入点，`agent.model.select()` 调用之前）补一道检查：如果 `provider === 'acp'` 且解析出的 agent id 与该会话已锁定的 agent 不一致，复用现成的 `agent_locked` 错误拒绝，而不是放任两边各记一份互相矛盾的状态。这道检查点不在 `agent-default-model` 这个小插件里（它只管全局默认，不碰会话路由），需要在 dsh-ntr 自己监听会话路由写入的地方（参考 `docs/acp-mode.md` 现有的 `acp-guard.mjs` 三个监听器机制）补一个第四个职责，或扩展第三个职责（`agent/request` 路由改写）的判断逻辑。

### 4.2 目录是全局的，不分模式/会话

`buildModelCatalog(ctx)` 不接 session id，§3.3 的「原生可见」开关是唯一可用的隔离手段，已在设计里处理。但要向用户说明：打开开关后，**普通模式（非 NTR）的新会话，在原生选择器里点选这个 ACP agent 的模型，也会"成功"**（门禁通过、会话路由写入），但那个会话并没有真的切换到 ACP preset、没有工具目录、system prompt 也不是 ACP 的——这是选择器层面的"可选中"和"实际生效"的落差，不是 bug，但必须在开关旁的提示文案里讲清楚，参考开关设计里"选了会怎样"的坦白降级文案思路。

---

## 5. 实施顺序与验收

| 步骤 | 内容 | 验收标准 |
|---|---|---|
| 1 | `AcpAgentDef.nativeVisible` 字段 + 设置页开关 UI + 提示文案 | `npm run typecheck`；手动验证开关持久化到 `agents.json` |
| 2 | `AcpLlmAdapter.listModels()` 按开关返回过滤后列表 | 单元测试：开关关闭时仍返回 `[]`；开关打开时返回 `exposedModels` 过滤后、id 为 `agentId@choice` 形式的列表 |
| 3 | 会话锁定冲突检查（§4.1） | 单元测试：已锁定会话收到跨 agent 的 `provider: 'acp'` 选择请求时抛 `agent_locked` |
| 4 | `agent-default-model` 禁用+替换补丁（§3.2） | 单元测试：`saveSelection({provider:'acp',...})` 不落盘，`currentSelection()` 不受影响；`saveSelection({provider:'deepseek-official',...})` 原样落盘 |
| 5 | 端到端验证 | 临时装一个只认官方目录的最简测试客户端（或复用桌面端 + 手机端），验证能看到、能选中、选中后全局默认模型不变 |
| 6 | 文档同步 | 更新 `AGENTS.md` / `docs/acp-mode.md`，新增一节说明这条「只读发现 + 窄旁路写入」通道与铁律的关系（不是对铁律的违反，是铁律之外新增的、显式受控的例外） |

每步独立可验证、独立可回滚，不要求一次性全部合入。

---

## 6. 本方案明确不做的事

- **不**把 ACP 重新接成 DSH 模型路由上的一个可被任意会话路由到的 provider（即不恢复 `acp@<agentId>` 式的全局可路由语义）。
- **不**改动 `SessionController`（`selectModel` 所在的大服务）本身的任何一行。
- **不**默认对所有 agent 开放原生可见——必须用户逐个 agent 显式勾选。
- **不**尝试让"选中即真正切到 ACP 会话"在原生选择器里和 NTR 模式一样完整——那依赖的座位遮蔽/会话锁定/工具卡片一整套机制，超出"模型可见与可选中"这个需求本身。
