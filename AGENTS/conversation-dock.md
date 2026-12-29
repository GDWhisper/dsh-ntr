# 对话内 dock：权限卡、表单提问卡与横幅

本文是 [AGENTS.md](../AGENTS.md) 的展开层，覆盖 `conversation.input.dock` 的五个事务条目（任务计划面板 / 权限卡 / 表单提问卡 / 释放横幅 / 限流横幅），自 [ui.md](./ui.md) §10 家族拆出，节号沿用全仓连续编号。座位、芯片、视图、消息动作仍在 [ui.md](./ui.md)；设置页与保存横幅见 [ui-panel.md](./ui-panel.md)。
五条都是纯附加条目：帧集合 / 行集本身就是闸门，本会话没有该事务就不渲染，普通会话不会凭空多一张卡；非 NTR 会话里该槽位由 DSH 原生的队列 / Todo dock 持有，本插件所有条目严格按会话自门禁、绝不遮蔽宿主条目；注册与隔离检查的总规矩见 [ui.md §7](./ui.md)。

## 10. 对话内权限卡（`conversation.input.dock`）

待答的 ACP 权限询问在对话里由 `PermissionDock`（`src/client/permission-dock.tsx`）回答，座位是 `conversation.input.dock`（宿主契约原文：composer 卡片上方的整宽条目；`kind: 'list'`、`scope: 'session'`）。槽位在 active 阶段是整列宽的 flex 容器，卡片自己套宿主 InputBar 的宽度公式——`width: calc(100% - 2 × --dsh-composer-side-clearance)`、`max-width: --dsh-composer-card-max-width`、`margin: 0 auto`——所以与输入框同宽居中对齐；宿主 queue dock 用同一套变量。**没有 ACP-mode 闸门**：帧集合本身就是闸门——这条会话没有询问就不渲染，普通会话不会凭空多一张卡。权限语义、期限与重放见 [permissions.md](./permissions.md)。

- **注册**：`src/client/index.tsx` 经 `ctx.slots.inject` + `ctx.slots.register({ name: 'conversation.input.dock', id: 'acp-permissions', order: 10, inject })` 挂载；宿主的 queue / todo dock 用同一个座位。
- **会话身份只来自注入位参**：`inject: (sessionId) => chatFace(sessionId)`。宿主渲染器的 `runInject(entry, binding, actions)` 把 slot binding key 作为**第一个位置参数**递进来（与 `conversation.input.left` 的 mode 控件同一契约），`chatFace` 再把它放进 props 的 `sessionId`。组件只声明 `acp` + `sessionId`，**不读** owner share 的 `session` / `input` 字段：`conversation.input.left` 曾因声明 `session.sessionId` 让整条 entry 崩掉并被 abdicate，而注入位参才是各版本都遵守的契约。
- **过滤**：`permissionsForSession(ui.permissions, dshSessionId)` 只留 `dshSessionId` 相等的询问。没有对话身份的 `/acp` RPC 询问（帧里没有 `dshSessionId`）永远不进对话卡，只留在设置页镜像。
- **选项原样**：每个 `option.name` 一个按钮，顺序就是 agent 给的顺序，`Always Allow` 这类名字照写；不渲染 `kind`、不翻译、不合并。**独立的取消按钮**不选任何选项，宿主按 `cancelled` 回给 agent。**没有全局 Enter / Esc**：composer 的键盘归 composer，卡片里只有普通可聚焦按钮。提交中按钮 `disabled`；失败就地显示在卡片里（`role="alert"`），同时 store 仍写一次 notice（设置页也看得到）。
- **倒计时**：只有帧里带 `deadlineAt` 才显示（`wait` 模式没有期限）；`deadlineRemainingLabel` 每秒重算，过期显示「已超时」而不是负数——收场由宿主做，卡片不假装还剩时间。到点后卡片随 `permission/resolved` 消失，对话里的留痕来自 `permission/expired`。
- **堆叠**：多问按**到达顺序**最旧在上，列表高度上限 `min(38vh, 320px)` 内滚动——连续询问不会把 composer 推出屏幕。
- **设置页是镜像，不是替代**：`permissionLedgerCard` 只要 `ui.permissions` 非空就渲染可答复卡片（`approvalRouted` / `fellBackFromConversation` 已删除），文案是「对话打开时在那边的卡片上回答；这里兜底显示其他会话的询问。」每行写 `toolName`（有 `reason` 时附在后面），按钮同样原样。两个面回答的是同一份 `PendingPermission`，写入都走 `respondPermission`。
- 聊天里那行提示（`TurnStreamController.permissionLine`）指向真正的答案面：有 `dshSessionId` 说「对话卡片」，`/acp` 询问说「设置页」。
- **字号跟随宿主会话正文刻度**：除任务计划 dock（`.ntr-plan-*` 对齐宿主 `TodoPanel` 固定 13px）外，本页的权限卡、表单提问卡、问题型权限卡、释放 / 接力 / 限流 / 未登录横幅的字号与行高全部走宿主 `--dsh-content-font-size-secondary` + `--dsh-content-font-delta-secondary`（卡标题如 `.ntr-elicit-title` 走 `--dsh-content-font-size` + `--dsh-content-font-delta`；倒计时、选项描述等说明小字走 `calc(var(--dsh-content-font-size-secondary, 13px) - 1px)`），粗指针输入框仍保持 `16px` 防缩放。规则详见 [ui.md §5.1](./ui.md)，测试在 `tests/host-font-scale.spec.ts`。

### 10.0.1 表单提问卡（`acp-elicitations`，同座）

`ElicitationDock`（`src/client/elicitation-dock.tsx`，样式拆分在 `src/client/elicitation-style.ts`）在 `conversation.input.dock`（`id: 'acp-elicitations'`, `order: 11`）渲染 ACP `elicitation/create` 表单提问，并与 `PermissionDock` 共用 `PendingDockShell`、`useDeadlineClock`、`DeadlineBadge`（`src/client/pending-dock.tsx`）与 `.ntr-pending-dock` 宽度/限高公式（底部留出空隙避开上浮的 `.ntr-acp-tag` 挂牌）。

- **非 NTR 会话不渲染**：按 `elicitationsForSession(ui.elicitations, dshSessionId)` 自门禁（共用 `pendingForSession`）；无 `dshSessionId` 的 `/acp` 提问仅进设置页「待处理权限与提问」镜像。
- **字段与动作**：按 schema 渲染 `single-select` / `multi-select` / `boolean` / `string` / `number` / `integer`（支持默认值与可选/必填校验，客户端 `buildElicitationContent` 与服务端 `validateElicitationOutcome` 均校验枚举成员与字段范围）；多字段按「问题 N / M」分步显示（胶囊徽标置于标题行右侧，与倒计时并列；泛化 `The agent has ... questions.` 标题收敛为本地化「智能体提问」；选项带 `(Recommended)` 前后缀时拆成「推荐」徽标并配单选/多选视觉指示器），逐步校验并在最后一页一次性提交完整 `content`，翻页不清草稿，底部左侧 **Back / Next·Submit**、右侧 **Decline / Cancel**（单页保持 Submit），不截获全局 Enter / Esc；`omittedFields` / `omittedOptions` 非空时在最后一页显示一行省略提示；携带 `deadlineAt` 时显示同款倒计时（`elicitationTimeoutMs`，默认不设限、不渲染倒计时；设了正数才带 `deadlineAt`，到期宿主按 `cancel` 收场）。
- **伴随输入框（custom answer）按「形状 + 回指本问题的标记」配对，不按键名后缀**：多家 agent 都给选择题配一个可选自由文本「自定义答案」框，但键名与文案各不相同——agy 是 `<name>_other`，OpenCode 是 `<name>_custom`、标题 `<question> (other)`、描述 `Type your own answer` / `Add your own answer`。`isElicitationCompanion`（`src/client/store/elicitation.ts`）要求两件事同时成立：形状是「紧跟一个**有选项**的选择字段之后的**可选** `string` 字段」（无选项的 `single-select` 会降级成文本框、必填框是独立问题，二者都不算），且标记**明确指出是这一问**——键名必须是 `<select.name>` 前缀（`keyCompanionOf`）、标题 `(other)` 的前缀必须等于 `select.title`（`companionTitleEchoes`），或标题/描述是纯占位语（`isCompanionEchoCopy`，描述形式**两端锚定**：`Type your own answer in JSON` 是真实指令、不是占位语）。只认键名后缀就是本次缺陷的根因：OpenCode 的 `_custom` 不被识别，一个「选择题 + 自定义框」被拆成两页，用户在第一页选完点「Next」才看到自定义框。**反向同样要防**：无回指的 `*_other` / `*_custom` 键、`Fallback endpoint (other)` 这类自身有语义的标题、以及带指令的描述，都不得被吞进上一问（否则那一问永远不会作为独立步骤出现）。同一组标记由渲染层复用：纯占位标题换成「其他补充（可选）」，纯占位描述直接抑制，带内容的描述与标题原样保留。`groupElicitationFields` 与 `ElicitationAskCard` 用同一个 `elicitationCompanionOf`，翻页与渲染不会各判一套。**草稿与页码不随会话切换丢失**：表单值、自定义输入与当前页存进 `src/client/ask-drafts.ts` 的 store 级内存缓存（按 `requestId` 索引，`useAskForm`），dock 因切会话整棵重挂载后原样恢复，设置页镜像与助理收件箱共用同一份；待答来源同时包含 `ui.permissions` / `ui.elicitations` 与助理快照的隐藏会话集合（`ui.assistant.assistantPermissions` / `assistantElicitations`），只有请求离开全部待答集合（已答、`resolved`、`synced` 收敛、会话关闭/释放）且卡片已卸载后才清理，刷新页面仍从默认值开始。
- **清理**：`session/closed` / `session/released` 仅清理对应会话的条目；SSE `elicitation/synced` 收敛活集合。
- **可收纳**：提问卡最高占 `min(48vh, 460px)`，会挡住聊天内容。「收起」**不做成 dock 自己的一行**——它骑在每张卡的头部行右侧（`ntr-elicit-head-meta`，与步骤徽标 / 倒计时并列），dock 不为它多占任何高度。收起后只留一行 `ntr-elicit-collapsed`：待答数量 + **最早到期**那条的倒计时 + 「展开」。四个约束：① **卡片只 `hidden`、不卸载**（`.ntr-elicit-cards`），翻页位置与已填草稿在往返后必须原样；② **折叠态只活在本组件这次挂载的内存里**，不落 `agents.json`、不写 localStorage，刷新即恢复展开；③ **新提问到达不自动弹开**——用户正在读聊天，收起是明确手势，只更新那一行的数量与倒计时；④ 收起手势由 `ElicitationAskCard` 的**可选** `onCollapse` 承载，**设置页镜像不传**，那里没有聊天内容可让位，按钮必须不出现。提示条数量带 `aria-live="polite"`，两个按钮用 `aria-expanded` + `aria-controls` 指向卡片容器（`useId`）。权限卡不参与（选项只有一行、且审批到期有强语义）。
- **代码位置**：`src/client/store/elicitation.ts` · `isElicitationCompanion` / `elicitationCompanionOf` / `keyCompanionOf` / `companionTitleEchoes` / `isCompanionEchoCopy` / `groupElicitationFields`；`src/client/elicitation-dock.tsx` · `ElicitationAskCard`；`src/client/elicitation-style.ts` · `ELICITATION_STYLE`。

### 10.0.2 问题型权限卡（同座，`askKind: 'question'`）

问题与审批同一方法下发，`PermissionDock` 按帧里有没有 `questions` 分两种形态——两者都**不显示工具名、不出现「Always / 永久允许」措辞**，倒计时都取 `elicitationTimeoutMs`（与审批模式无关，所以审批处于 `wait` 档时问题卡仍显示倒计时），底部都有一行说明到期行为（`cancel` → 取消、不代答；`first` → 自动选「X」，X 用宿主给的 `autoOptionName`，浏览器不自己推）。

- **agy 形态**（无 `questions`）：`PermissionAskCard`。标题用提问原文（`reason`，缺失回 `toolName`），选项**单列**、点击即答——它的选项本身就是答案。
- **结构化形态**（有 `questions`，CodeBuddy）：`PermissionQuestionCard`（`src/client/permission-question-card.tsx`）。**它的 approval 选项 Always Allow / Allow / Reject 一个都不渲染**，因为其中没有一个是答案；卡上渲染 `header` + 题干 + 标签（`description` 作次行）。**多问分页**：一次只画一题（页内「第 N / M 题」），底部 **上一题 / 下一题** 翻页且翻页不清草稿；单选页点完标签**自动翻到下一页**（三题是三次点击，不是三次点击加两次「下一题」），多选与打字不自动翻。**单击即答只在「恰好一个问题且单选、且没打自定义字」时成立**：多问、多选或有任何自定义文本时先攒草稿、必须显式 **Submit**，且所有问题都答完才解禁——替用户答第 1 题会让 agent 一直等剩下的；多选标签以数组提交。提交中按钮 `disabled`，失败就地显示在卡片里（`role="alert"`）且**条目保持待答**（可重试），与审批卡的 `catch` 契约相同。
- **每题都有自定义输入**（`其他（自定义输入）` / `Other (custom answer)`）：CodeBuddy 自己的客户端每题都带一个自由文本框，`answers` 的值原样透传给 agent（`handleResolveInterruption` 只重映射键、不校验值是否在选项里），所以线格式**支持**自由文本——插件侧必须自己提供这个框。规则：单选问里**打字与点标签互斥**（点标签清掉已打的字，反之亦然，一题只有一个答案）；多选问里打字**追加**为数组里的一项；文本以 `{ custom }` 显式标记上送（见 permissions.md §5.1），打字**绝不触发单击即答**，必须按 Submit。设置页镜像 `MirrorQuestionForm` 用同一组纯函数（`draftOf` / `pickDraftLabel` / `typeDraftCustom` / `questionAnswersOf` / `questionNeedsExplicitSubmit`），只有 JSX 内联样式不同。**多选题与自定义输入的草稿、当前页同样走 `ask-drafts.ts`（按 `requestId` 索引，`useAskForm`），切换会话整棵 dock 重挂载后原样恢复，不因切走再切回而重置。**有结构化提问在等答案时 dock 限高从 `min(38vh, 320px)` 放宽到 `min(48vh, 460px)`（`.ntr-permission-dock.is-question`），否则选项描述 + 自定义框 + 翻页 + 提交会把 Submit 挤进滚动区。
- **头部只放可扫读的标签**（单问「提问」/ 多问「N 个问题」）与倒计时：题干已在卡体里完整显示，再把 `permission.reason`（它就是第一题的原文）印一遍等于同一句话在卡里写两遍。
- **可收纳**：这张卡最高占 `min(48vh, 460px)`，会挡住聊天内容，所以手势与表单提问卡一致——quiet「收起」骑在头部行右侧（`ntr-question-collapse`，与倒计时并列），把卡折到一行；卡体 `ntr-question-body` 只 `hidden`、不卸载，翻页位置与已填草稿往返后原样；折叠态只活在这张卡本次挂载（不落 `agents.json`、不写 localStorage），新提问是另一张卡、默认展开；按钮 `aria-expanded` + `aria-controls` 指向卡体（`useId`），`title` 随状态说「收起 / 展开」。**只有结构化形态有**：审批卡与 agy 扁平提问只有一排选项，折叠会把决定一起藏起来；设置页镜像（`MirrorQuestionForm`）不渲染这个手势——那里没有聊天内容可让位。
- 设置页镜像（`MirrorQuestionForm`）用同一套规则与同一段头部标签——它是没有对话的那条询问**唯一**的答案面；它内联样式而非复用 dock 的 `.ntr-*` 类，因为设置页不加载那份 CSS。

### 10.1 释放横幅（`acp-released-banner`，同座）

会话的 agent 进程被释放（热重载 / 空闲回收 / 崩溃 / 归档等）后，`conversation.input.dock` 的第二条目 `ReleasedBanner`（`src/client/released-banner.tsx`）在输入框上方显示一行「进程已释放」+ 最后一次释放的 `releaseCause` 徽章 / 释放时间 / `releaseReason` +「恢复进程」按钮。释放本身按约束 19 是静默的，而「下一条消息自动恢复」的承诺从聊天面本身无法验证——横幅把它说出来，按钮把它变成一个手势；释放原因、详情与时间同时随 `ChatSessionView` / `PersistedChatSession` 落盘，并在 SSE `session/released` 与 `ChatRowFrame` 重放里保留，保证热重载或重开页面后仍能一眼区分释放来源。

- **闸门是纯函数** `releasedBannerVisible`（无 DOM 可测）：显式 `acpMode === false` 压过残留行（与挂牌同优先级）；`chatSessionsFor` 必须等于本会话；行集非空且**全部** `released`——有一行活着就说明下一条消息有人接，横幅让路；空集（没跑过 agent）不画。
- **原因行本地化**：`releaseReason` 是宿主诊断串（英文，随记录落盘并过 wire），横幅经纯函数 `releaseReasonText` 把宿主自己写出的模板重建为当前语言的句子（英文侧原样返回）；覆盖 idle 超时、主智能体请求释放、切换工作区、进程退出 / spawn 错误、ACP 连接关闭、归档、会话菜单手动释放、回合卡住、恢复失败、登录探测完成。中文下不再露出 `agent "..." was released after 1800s idle` 这类英文；不认识的诊断原文（未识别的退出详情、旧宿主文案）原样显示——那是证据、不是本 bundle 的文案。唯一不显示的是 `the host is shutting down`（`releaseReasonText` 返回 `undefined`）：插件 dispose 同时涵盖热重载与宿主退出，徽章「热重载 / 宿主关闭」已经准确说明；横幅只在宿主重新运行后可见，照抄这句会谎称宿主此刻正在关闭。增改 `releaseAll` / `parkSessions` 的原因模板必须同步 `releaseReasonText`。
- **行集不许倒退**：`src/client/store/chat-sessions.ts` 的 `readChatSessionList` 在读发出前记下 `chatRowFrameSeq`，读回后用 `replayChatRowFrames`（`src/client/store/blocks.ts`）重放在途期间到达的 `session/released` / `session/reset` / `session/created` / `session/closed` 帧。一份恢复前的旧快照否则会盖掉 `session/reset` 的翻转，横幅就挂在一个已经有 live 进程的回合上。重放只改读回行集里已有的行，不追加别的会话的行（新建行由下一次读带回）。`turn/start`、`turn/end`（结束的 ACP 会话属于当前 `chatSessionsFor`，或归属会话有一次在途 `session/chat-list` 读——此时丢弃并强制重读该归属会话）、`session/chat-resume`、`resync` 走 `loadChatSessions(..., { force: true })`：复用 `abandonChatSessionRead` 丢掉在途旧读，每轮向宿主拿一次真实行集；并发读者仍由 in-flight 去重合成一次读。`turn/end` 的强制重读不看 `openTurns` 去重（取消兜底后的迟到真 `turn/end` / 重连后无开轮标记时仍要清掉 `fork: busy`），块与 notice 的去重不变，被观察 transcript 的 `running` 也在每次 `turn/end` 清零；`turn/start` / `turn/end` 都会按 `event.sessionId` 翻转 `ui.sessions` 对应行的 `running`，不限于 `activeSessionId`。
- **按钮**走 `session/chat-resume`（`ChatSessionsService.resumeChatSession`，门面同名薄委托），与下一条消息的惰性恢复同一套动作、绝不走创建路径（[protocol.md §2](./protocol.md)）。失败闪 notice **并** rethrow（`respondPermission` 契约），错误就地钉在按钮旁（`role="alert"`），不丢到用户可能没开的设置页。提交中按钮 `disabled`。
- **挂载自读一次** `loadChatSessions`：打开一条已挂起的会话时，没有任何别的东西会替它读这份清单（挂牌、占用环的重读都挂在别的触发器上）。
- **横幅跨 DSH 重启存活**：会话记录持久化（[state.md §3.1](./state.md)），重启后记录以 released 复原，横幅与「恢复进程」照常——否则重启就等于把「released ≠ 销毁」丢掉。重启后到恢复前 NTR 视图的空流说「历史将在恢复后回放显示」（`historyAwaitsReplay`，见 [ui.md §5](./ui.md)），不说「还没有消息」。
- 宽度复用权限卡的 InputBar 公式（`.ntr-released-banner`），样式与 `ntr-permission-card` 同族（warn 左边条）；行集的 released 翻转见 [ui.md §2](./ui.md) 耦合不变量。
- **A1 下每条 CodeBuddy 会话独立进程**：崩溃或空闲释放只把这一条会话的行集变成 `released`，兄弟会话的进程照常活着，横幅不因兄弟会话而提前消失，也不因兄弟会话崩溃而误挂；「恢复进程」只重启本会话的进程。
- **停止窗口内的消息直接失败**：设置页保存 / 删除 / 停止该 agent 期间到达的聊天消息以 `agent_stopping` 失败，不排队；停止完成后下一条消息正常新建进程（[protocol.md §1](./protocol.md)）。

### 10.2 限流横幅（`acp-quota-banner`，同座）

agent 因配额拒绝本轮时，`conversation.input.dock` 的第三条目 `QuotaBanner`（`src/client/quota-banner.tsx`）在输入框上方显示一行「agent 已限流」+ agent 自己的原文。

- **为什么必须有这一行**：CodeBuddy 对超配额的 `session/prompt` 走 **resolve**（`stopReason: "refusal"`），原因只在响应 `_meta["codebuddy.ai/errorMessage"]` 里，错误路径与 `describeError` 都看不到它。于是回合干净结束、没有报错面、没有 notice——用户的消息看起来被接受了然后被无视。这一行把原因钉在用户正在看的地方。
- **闸门是纯函数** `quotaRefusalMessage`（无 DOM 可测）：显式 `acpMode === false` 压过残留行；`chatSessionsFor` 必须等于本会话；然后**逐条扫过本会话所有活 `ChatSessionView` 行**（parked 行归释放横幅，且宿主在释放边界清掉 refusal），按该行的 `sessionId` 找**活且未关闭**的 `SessionView` 并读 `quotaRefusal.message`。`SessionView` 不带 DSH 会话 id，活 chat 行是唯一的桥——兄弟会话的 refusal 因此天然漏不进来。**严禁**只取第一条活行：宿主允许两条 LiveSession 短暂共用一个 chat id（并发首轮，见 `session.turnController` 处注释），落在第二条行上的限流必须也看得见。字段缺失（旧宿主半区）一律不渲染。
- **正文是 agent 原文，逐字**：重置时间在里面，是用户唯一需要的事实；**严禁**改写、截断或总结。**没有按钮**：模型 picker 就在 composer 里，切不切模型是用户的决定，卡片不替他做。
- **瞬态**：宿主在下一条非限流响应与每个生命周期边界（close / release / resume / forceReset）清掉它并广播 `session/meta`，横幅随之消失；它**绝不**落进 `agents.json` 的 `chatSessions`。注册 `order: 30`（权限卡 10、释放横幅 20 之后），**无条件注册 + 组件自门禁**，与权限卡同 pattern——**不要**改挂 `syncAcpMode` 的 `holdAuxEntries`（那是 `list` 投影槽的规矩，见 [ui.md §7](./ui.md)）。
- 宽度复用 InputBar 公式（`.ntr-quota-banner`），配色走仓库既有的 `state-error-tertiary` 底 / `state-error-primary` 前景（与 `panel.tsx` 的日志错误行同一对，`var()` 里带 fallback）。`src/` 与 `node_modules/@deepseek-ai/` 里都 grep 不到 `state-danger-*`，宿主 bundle 本身也只引用 `state-error-primary`——所以「宿主有 danger 档」这一条我核实不了，写成约定而非事实；宿主真新增 danger 档 token 时再改（约束 34）。

### 10.2.1 未登录卡（`acp-auth-banner`，同座）

agent 因未登录拒绝本轮时（auth 分类见 [protocol.md §1](./protocol.md)），`conversation.input.dock` 的第四条目 `AuthBanner`（`src/client/auth-banner.tsx`）在输入框上方显示「agent 未登录」。闸门是纯函数 `authRefusalOf`（与限流横幅同规矩：`acpMode === false` 压过残留行、`chatSessionsFor` 必须等于本会话、逐条扫活行读 `authRefusal.message`、字段缺失不渲染）。**这张卡有两张脸**：登录前是失败卡——agent 原话**逐字留在横幅自己的 `.ntr-auth-banner-body`**（登录面板不接收它：横幅说为什么，面板说怎么修），共享登录面板（`src/client/login-panel.tsx` · `LoginPanel`，card 变体）在其下，展开时用一条淡线与原话分开（`.is-divided`）；**「收起」在横幅自己的标题行右侧**，所以开合状态归横幅所有（`LoginPanel` 是受控的：`open` / `onOpenChange`），面板里不再有一行自己的头；「登录」是这张卡上唯一的动作，用主按钮。**登录成功后**（宿主观测到该 agent `authenticated`，而拒绝记录还在——登录成了，被拒的那条消息没发出去）整张卡换成绿色「已登录 · 上一条消息没有发出，重新发送即可。」（`.is-authenticated`），**不再红卡自称未登录**。面板分工：terminal 方法显示宿主拼好的确切命令（代码块）+ 复制 + 「在终端中运行登录」（宿主答 `terminalWindow: false` 时不给按钮，只给复制命令的说明）；交互型 agent 方法一个按钮；api-key 类方法**没有按钮**，只显示 env var 名 + 复制变量名。**不自动重发**失败消息——登录成功后是否重发由用户决定。瞬态与限流横幅同生命周期（下一条非拒绝响应 / 生命周期边界清除，绝不落盘）。注册 `order: 31`（限流横幅 30 之后），无条件注册 + 组件自门禁。

### 10.3 任务计划面板（`acp-plan`，同座）

会话的 ACP agent 上报任务清单时（标准 ACP `sessionUpdate: 'plan'`，或 Antigravity `update_steps` / `todowrite` / `todo_write` / `write_todos` / `update_plan` 工具调用经 `src/protocol/plan.ts` 归一化进 `session.plan` 与 `ChatSessionView.plan`），`AcpPlanDock`（`src/client/plan-dock.tsx` / `src/client/plan-dock-style.ts`）以 `id: 'acp-plan'`、`order: 0` 在输入框上方渲染与宿主 `TodoPanel` 风格一致的可折叠任务进度条（默认收起，显示已完成/进行中/待处理/失败计数；点击展开清单并用 `StateDot` 或回退圆点标示状态）。

- **闸门是纯函数** `acpPlanEntries`（无 DOM 可测）：显式 `acpMode === false` 或 `chatSessionsFor !== dshSessionId` 或计划为空一律不渲染；优先读活行 `SessionView.plan` / `ChatSessionView.plan`，再回落 parked 行。脱离父回合的后台子智能体更新（`codebuddy.ai/parentToolCallId`）不得覆盖父会话计划；会话 `session/reset` 或新回合开始时若上一轮计划已全部完成则清零。

## 代码索引

| 主题 | 位置 |
|---|---|
| 任务计划面板 | `src/client/plan-dock.tsx` · `AcpPlanDock` / `acpPlanEntries` / `installAcpPlanDock`；`src/client/plan-dock-style.ts` · `PLAN_DOCK_STYLE`；`src/client/store/plan.ts` · `planOfBatch` / `withSessionPlan` / `withLiveSessionPlan`；`src/protocol/plan.ts` · `normalizePlanEntries` / `extractPlanFromToolUpdate` |
| 共享 dock 壳体 | `src/client/pending-dock.tsx` · `PendingDockShell` / `DeadlineBadge` / `useDeadlineClock`；`src/client/store/pending.ts` · `pendingForSession` / `upsertPendingRequest` / `removePendingRequest` / `syncPendingRequests` |
| 权限卡 | `src/client/permission-dock.tsx` · `PermissionDock` / `PermissionAskCard` / `questionExpiryLabel`；`src/client/permission-question-card.tsx` · `PermissionQuestionCard` / `questionNeedsSubmit` / `questionAnswersOf`；`src/client/ask-drafts.ts` · `useAskForm`（草稿/页码跨会话缓存，对话卡 / 设置镜像 / 助理收件箱共用）；`src/client/store/permission.ts` · `permissionsForSession` / `deadlineRemainingLabel` / `pendingPermissionFrom`；`src/client/index.tsx` · `acp-permissions` 注册处 |
| 表单提问卡 | `src/client/elicitation-dock.tsx` · `ElicitationDock` / `ElicitationAskCard`；`src/client/elicitation-style.ts` · `ELICITATION_STYLE`；`src/client/ask-drafts.ts` · `useAskForm`（草稿/页码跨会话缓存，两类提问卡与镜像共用）；`src/client/store/elicitation.ts` · `elicitationsForSession` / `reduceElicitationEvent` / `buildElicitationContent` / `groupElicitationFields`；`src/client/index.tsx` · `acp-elicitations` 注册处 |
| 释放横幅 | `src/client/released-banner.tsx` · `ReleasedBanner` / `releasedBannerVisible` / `releaseCausePresentation` / `releaseReasonText` / `latestReleaseOf` / `formatReleaseTime`；`src/client/store/chat-sessions.ts` · `resumeChatSession`；`src/client/store/blocks.ts` · `withSessionReleased`；`src/client/index.tsx` · `acp-released-banner` 注册处 |
| 限流横幅 | `src/client/quota-banner.tsx` · `QuotaBanner` / `quotaRefusalMessage`；`src/client/index.tsx` · `acp-quota-banner` 注册处；`src/bridge/shape.ts` · `agentRefusalDetail` / `snapshot` 的 `quotaRefusal` |
| 未登录卡 + 登录面板 | `src/client/auth-banner.tsx` · `AuthBanner`（开合状态与「收起」归它）；`src/client/login-panel.tsx` · `LoginPanel` / `authRefusalOf` / `loginCommandLine` / `formatLoginDate`；`src/client/index.tsx` · `acp-auth-banner` 注册处；设置页行挂载在 `src/client/panel/agent-row.tsx`（「登录」二级标签里的 `LoginMethods`，进入标签即探测），状态徽标在 `src/client/panel/login-badge.tsx` · `LoginStateBadge`；宿主侧见 [protocol.md §1](./protocol.md) 登录面 |
