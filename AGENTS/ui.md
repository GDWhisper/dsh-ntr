# 浏览器半区：座位、选择器与视图

本文是 [AGENTS.md](../AGENTS.md) 的展开层，覆盖 `src/client/` 的会话面接线纪律（§1–§7、§12）。
对话内 dock 的权限卡 / 释放横幅 / 限流横幅（§10、§10.1、§10.2）见 [conversation-dock.md](./conversation-dock.md)。
设置页、保存横幅、更新卡、文案与主题见 [ui-panel.md](./ui-panel.md)（§8、§8.1、§8.2、§9、§11）。
浏览器半区**严禁**引入 Node 内置模块或 `@agentclientprotocol/sdk`，通信只走 RPC / SSE。

## 1. 模型选择器：占座、闸门与显示逻辑

NTR 的 composer 面**只复用宿主模型选择器的显示壳**：一个 28px trigger（首轮前带 agent 图标，后接模型名与思考强度 caption，末端 chevron），点开是两级菜单——根级每个可见轴一格（`模型 → 推理等级 → 智能体 → 高级配置`，顺序固定，缺轴的格子不画），点格进入该轴列表。DATA、可见性判定与写入仍是插件自己的：`selectorView` 是 trigger 与根菜单共用的唯一判定函数，`menuFor` 仍是各列表内容的唯一来源（section / note / pinned / 错误原样保留）。原生 `ModelSelect` / `PermissionSelect` 是各自包内私有组件、绑宿主 `modelDirectory` / `permission` 服务且 CSS module 类名是构建哈希，**严禁**直接 import / 渲染；视觉等价由 `native-select.tsx` + `native-select-style.ts` 用宿主 alias token 自带实现。因此原生 agent-team 开关（「启用智能体团队协作」）不会出现：NTR 面从不注册 `conversation.input.model.options`。

- **位置**：选择器占的是原生模型底座那个 `single` cell——composer bar 行尾（`.trailing` 组，`margin-left: auto`）、提交键左边。原生 occupant 是宿主 `client-ui-model-selection` 的 `ModelSelect`（列 DSH 全量 provider，点一下写全局默认模型），所以 NTR 会话里必须由我们接管。
- **一个 cell、一个 occupant**。首轮前「智能体」格在根菜单里，trigger 的 `prefixIcon` 用 `AgentIcon` 的 agent 图形锚定身份（不占名字宽度）；首轮锁定后该格消失、图标退场（trigger 的粉碎与挂牌凝聚共用 `agent-lock-anim.ts` 的相位钟），模型 / 推理等级 / 高级配置继续在同一 trigger 里。窄屏下 trigger 以 `100cqw - 56px` 为上限（34px 发送圆钮 + 间距 + 余量）；模型 trigger 在 ≤560px 再收到 `100cqw - 150px`、≤460px 隐藏思考强度 caption，让 tools / 选择器 / 发送键保持同一行。agent 图标固定 14px，**发送键永远不能被挤出卡片**（issue #42）。
- **键盘契约与关闭**：与宿主 `ModelSelect` 一致——根菜单用 ↑/↓ 在格子间移动；打开后焦点落在第一个格子，下钻后落在搜索框或当前值那行。浮层首帧是 `visibility: hidden` 等测量，**严禁**在落位前对焦：浏览器会丢弃这次 `focus()`，而一次性的 `focusedPane` 会因此永远不再重试（`popupPlaced` 是唯一判定，`acp-menu.tsx` 的对焦 effect 必须等它）。Escape / Shift+Tab **必须在 `document` 捕获阶段消费**——焦点可能根本不在 portal 卡片里（首帧还在 trigger、Tab 也能把焦点留在外面），只挂卡片 `onKeyDown` 就是真实回归；语义是先退出已下钻的 pane（焦点回到钻进来的那格），在根级则关闭并把焦点还给 trigger。pane 内 ↑/↓ 仍归 `handleNativeMenuKey`。
- **隔离靠闸门，不靠组件自隐**：`src/client/index.tsx` 的 `syncAcpMode` 只在舞台会话跑 ACP preset 时创建 claim，切走即 `release()`。非 NTR 会话里这条 entry 根本不存在。舞台会话取宿主当前选择（`uiSession.adapter.current` 的 key）优先，列表 `retainedBy.mainView` 只是没有 scope adapter 时的兜底——多视图残留两行时按第一个行会判错会话。
- **claim 机制**（`src/client/model-seat.tsx` · `createModelSeatClaim`）：
  - cell 归属由客户端 runner 的页面级递减计数器决定（非 chain 槽位的声明优先级被改写，最后一个注册者赢）。`@hytime/dsh-thinking-effort` 也往这个 cell 注 slider，且排在我们之后注册。
  - claim 必须用 `entriesOfSlot` 核实 head 是不是自己，不是就再注册一次（有界 `MAX_SEAT_CLAIMS`、如实报「被谁占着 / 放弃」），触发来自 gate 评估与 `slots/changed`。
  - 注册经 `ctx.slots.inject`（裸 `register` 对未声明 slot 会 throw，而 gate 跑在每次 store 变更上）。
  - **严禁**带回 undercut rank 算术、退注册重注册、`abdicate` 恢复 / `seatBroken`。也**不要**把「组件里 `return null` 就是隔离」当结论——那是修过的真实缺陷。
  - 旧的 `AcpModelSeat` / `AcpModelSeatShadow` / `shouldShadowModelSeat` / `ensureSeatWins` / `seatBroken` 均已删除，不要带回来。详见 [retired.md](./retired.md)。

## 2. 底座退场与挂牌

首轮**发出**时（浏览器在 `pendingSubmissions` / `running` 转活的片刻经 `notePendingChatLock` 乐观锁定；随后宿主侧 ACP 会话 materialize、`chat/agent-locked` 广播确认）锁定 agent：根菜单的「智能体」格消失、trigger 的 agent 图标退场，粉碎 → 挂牌动效同时开始。锁定语义见 [architecture.md §7](./architecture.md)。

- 判定走 `lockedAgentOf`（宿主 `lockedAgentId` → 活/挂起 ACP 会话 → 发消息瞬间的乐观锁 `chatPendingLock`）与 `agentBaseHidden`，不拿插件默认 agent 兜底，也不查 roster。首轮之前智能体格与 trigger 的 agent 图标一直在，用户可以先选好再改；如果首轮在宿主锁定前失败或提交被放弃（`sending` 归 `false` 时 `clearPendingChatLock`），或者首轮无产出回滚（`chat/agent-unlocked`），乐观锁立即退回、智能体格与 agent 图标回来。
- **空 roster 也保留选择器**：`agents` 为空且宿主已经答过 `agents/list`（`ui.agentsLoaded`）时，trigger 照常渲染成「选择 Agent」（tooltip 改说「前往 NTR 设置添加」，不再承诺一个菜单给不出的选择），根菜单只剩「智能体」一格，点入后的 pane 第一行是不可点的「还没有配置 NTR agent」，第二行是动作「打开 NTR 设置」（`OPEN_SETTINGS_ITEM`）。动作打开插件自己的 NTR 设置对话框（`settings-dialog.tsx` · `AcpSettingsDialog`，挂在根级 `shell.overlay`），里面挂的是与设置外壳同一个 `AcpSettingsSection`。宿主设置外壳**没有**从对话面编程打开的接缝：`settings.launcher` 是 account 菜单占用的 single 座，`openSection` 只发给 `settings.onboarding`，所以不要假装能驱动外壳模态。`agentsLoaded` 之前（宿主尚未回答）选择器不渲染——那时的 `agents: []` 表示「还没读到」，不是「没配置」。→ 见 [ui-panel.md §8](./ui-panel.md)。
- 退场后当前 agent 由 `conversation.input.overlay` 的挂牌 `AcpComposerAgentTag` 显示（`NTR · <agent>`，样式 `.ntr-acp-tag`）：骑在 composer 卡片上边缘，一半在卡片外、一半压在上边框（overlay anchor `top: 0` + `translateY(-50%)`）。在 `dsh-Go` 的 `data-dsh-go-island-form="panel"` WebView 孤岛与窄屏（`@media (max-width: 640px)`）下，挂牌与原生样式弹层的响应式规则集中在 `src/client/acp-mobile-style.ts`（`MOBILE_STYLE`，拼在 `acp-ui.tsx` 的 `STYLE` 末尾以免撑破文件行数基线）：孤岛中挂牌改为正常文档流免去上沿裁切；同时在 `AcpSessionControls` / `AcpComposerAgentTag` / `AcpComposerMode` / `AcpBranchAction` / `AcpToolRow` / `OwnSubagentCatalog` 上保留 `data-dsh-adapt="off"`，避免 `dsh-Go` 网页模式的 `pointer: coarse` 44px 规则把紧凑控件和行内按钮撑变形。**窄屏必须保住发送键**：选择器占的是宿主 `conversation.input.model` 座，宿主控制行（`container-type: inline-size`）内的 `.trailing` 是 `flex: none`，不夹宽度的最大内容宽度会把发送圆钮挤出卡片（issue #42）；`.ntr-nselect-trigger` 因此以 `100cqw - 56px` 为上限（34px 发送圆钮 + 间距 + 余量）；模型 trigger 在 ≤560px 进一步收到 `100cqw - 150px`，`label` 收缩省略（`min-width: 0`）、`caption` 在 ≤460px 隐藏，agent 图标固定不缩，≤640px 的既有规则负责换行。布局回归由 `tests/visual/` 的真实组件 fixture + `verify.yml` 的 `ui-snapshots` 作业在 GitHub Actions 里跑（各 agent × 各视图 × 主题的前后截图 + 发送键命中测试；手机截图取 360×640 CSS / DPR 3 = 1080×1920 画布，再裁到输入区），不在本地起浏览器。
- **挂牌必须保留可读的 agent 名字（`NTR · <agent>`），不能换成图标**：锁定后这是唯一说出「这条会话属于谁」的面，而且自定义 roster 条目会回落成通用机器人图标、读不出任何身份。`AgentIcon` 只属于收起的选择器与根菜单的智能体行。
- 挂牌的 agent 身份**只读**，换 agent 只能新建会话；非 agy 仍是静态 `span`。agy 挂牌不附加 caret，点击打开 `AgyUsageCard`（`src/client/agy-usage-card.tsx`）：portal 到 body、按 `placeMenu` 贴挂牌放置，只读展示官方账号配额与重置时间；卡片自己不计时、不触发登录，非 NTR / 非 agy / 已删除 agent 不渲染入口。
- **账号用量的生命周期归 store，不归卡片**（`src/client/store/usage.ts` · `UsageService`）：读数只是 `UiState.agentUsage` 的内存快照，**保留到该 agent 最后一个活会话释放**才丢弃并停表；有活会话且页面可见时每 10 分钟静默重查一次（`AGY_USAGE_POLL_MS`），挂起（hidden）标签页照常走表但一律不发进程。活会话判据是派生的 `usagePollAgents`（agy 且 `!closed && !released`），**严禁**另建登记表或靠帧时序推断；`sync` 只在 `applyEvent`、`resync` 与 `loadTranscript` 三处喂入。时钟**按 agent 各一条 `setTimeout`**，任何一次落地的读（含开看板、点刷新）都把它从那一刻重新起算——**严禁**退回全局 `setInterval`（手势会与旧节拍相撞：t=4m 刷新会在 t=10m 多起一次进程）。打开/切到已锁定 agy 的会话即预热一次（`agentTagUsageAgent` 与挂牌同一道 `agentTagVisible` 门控，`sessionId` 在依赖里，切会话会重查窗口并关掉旧卡）；卡片打开时若上次尝试已超过 `AGY_USAGE_STALE_MS`（5 分钟）再查一次——两个手势都只是重新计时，**不**停表；「刷新」是唯一强制绕过 5 分钟窗口的路径。失败同样算一次尝试（否则 agy 坏掉时每次悬停都起一个进程）。在飞读带令牌、释放即作废旧令牌并腾出单飞位，恢复/新建的会话因此不会被上一段会话的在途读吞掉预热；释放后落地的旧读一律丢弃、不复活快照。宿主 `AGY_USAGE_CACHE_MS`（60 秒）只是合并多标签页/连点的防抖地板，新鲜度判定不在宿主。`AcpStore.dispose()` 关流并停表（HMR 不残留第二个轮询器），释放后到达的帧直接丢弃。
- 挂牌自带闸门 `agentTagVisible`：显式 `acpMode === false` 压过残留 `chatSessions`，`undefined` 才回落到锁本身。
- **可点击挂牌的按压反馈**归 `src/client/agent-tag-affordance.ts`（`useTagAffordance` + `TAG_AFFORDANCE_STYLE`，样式拼在 `acp-ui.tsx` 的 `STYLE` 末尾）：挂牌 span 带 `is-clickable`（chip 有 `onClick`）与 `is-open`（卡片开着）；hover 抬升放大 + 一次阻尼摆动（`is-swing`）、按下回弹 + 抖动（`is-buzz`）并触发 `navigator.vibrate(12)`（没有该 API 的桌面浏览器是 no-op）、打开期间留一圈外描边。**静态牌（无 `onClick`）严禁挂任何动效**——会骗人去点。
  - **点击区域固定、动效只落在内层**：chip 是不动的命中区（透明、自带 `isolation: isolate`），动效一律落在它内部 `pointer-events: none` 的载体 `.ntr-acp-tag-face`——牌面 `.ntr-acp-tag-plate`（`inset: 0`）与文字 label 都在这个载体里，**牌面与文字必须一起动**（只动牌面会把名字甩在原地，读起来像两个物体）；载体自带 `isolation: isolate`，牌面 `z-index: -1` 因此永远画在 label 之下，牌面由它的 `::before` 画（底色 / 边框 / 阴影 / 光晕 / `is-active` 蓝底），沙粒也在牌面里（因此画在 label 之下）。**严禁**把 `scale` / `translate` / `rotate` / `filter` / `animation` 挂到 chip 或挂牌 span 上——命中区一动，`:hover` 跟着抖、点击会落空（真实缺陷，已修）。**摆动与 hover 缩放必须共用同一个 `transform-origin`**，且只能声明在常驻规则上、不许只挂在 `.is-swing` 上：摆动 class 由定时器在指针仍悬停时摘掉，origin 一跳回中心，仍在生效的 `scale: 1.05` 会把整块牌面横移几个像素（真实缺陷，已修）。按下会先清掉在飞的摆动（两者共用载体的 `animation`）；锁定的 agent 一变就清 `usageAnchor`，外圈与卡片不跨 agent 残留。
  - 挂牌 chip **不再吃**通用 hover 半透底色（`.ntr-acp-tag > .ntr-acp-chip:hover { background: none }`）：可点击牌改由位移 / 缩放 / 投影说明「能点」。
  - **不用纯 CSS**：挂在 `:hover` / `:active` 上的动画在指针移出时会被硬切——所以状态走 `scale` / `translate` / `filter` 独立属性，两个关键帧动画由 class + 定时器重放（`TAG_SWING_MS` / `TAG_BUZZ_MS` 必须与 CSS 时长一致），且都以 `:not(.is-forming)` 让开凝聚动画；光晕的 `animation` 在牌面 `::before` 上，与载体的动效互不覆盖。`prefers-reduced-motion` 下不位移不抖动，但**必须**保留静态投影与外圈，否则关掉系统动画效果的用户连「能点」都看不出来。
- **存活光晕**：挂牌判定 `agentTagAlive(bound, lockedTo)`——会话视图存在、未 released、且属于被挂牌的 agent——为真时按设置页「对话外观 → 挂牌光晕」的选择展示：`breath`（蓝色呼吸光晕，慢速 5.2s / 正常 3.2s / 快速 1.2s，经挂牌 span 上的 `--ntr-halo-period` 变量下发，映射在 `TAG_HALO_PERIODS` / `agentTagHaloPresentation`）或 `steady`（恒定光，无动画）。reduced-motion 下都退化为静态光。偏好持久化在 `agents.json` 的 `tagHalo` 键，经 `ui/tag-halo` / `ui/tag-halo-set` 读写；store 写入先行（乐观），失败回退。耦合不变量：`session/released` / `session/closed` 事件必须同步翻转 / 删除 store 的 `chatSessions` 行（composer 自己的清单），`session/reset`（resume）必须把同一行翻回 live（`withSessionReleased`）——否则挂牌对着已释放进程一直呼吸、释放横幅对着已恢复的进程赖着不走；没有别的路径会替 composer 重读这份清单。
- **动效**：trigger 立即播放 460ms 粉碎（`.ntr-acp-shatter` + `AcpShatterParts` 的 `out` 沙粒），随后挂牌以 540ms 凝聚（`.ntr-acp-tag.is-forming` + `in` 沙粒）。
  - 两半在**不同的 slot**（`conversation.input.model` / `conversation.input.overlay`），所以共读 `agent-lock-anim.ts` 的同一相位钟，**严禁**各自计时。
  - **不在轮次结束时播**：事件就是开始信号。首轮无输出被回滚（`chat/agent-unlocked`）时智能体格与 agent 图标直接回来，不播反向动效。
  - 只在本页经历过的锁定上播放：`AcpStore.agentLockReveal` 在本页发出首轮消息（`notePendingChatLock`）、`chat/agent-locked` 帧到达时（若乐观锁已为同一 agent 启动过本次动画则跳过不重播）、或非首次 `session/chat-list` 回答首次报出 `lockedAgentId` 的兜底路径递增。打开一条早已锁定的会话（哪怕正在运行后续轮次）不播。`chatUnlocked` 集合挡住「回滚前发出、回滚后才落地」的读，防止把锁复活。
  - 重试成功会得到新的 reveal serial，`agent-lock-anim.ts` 用 epoch 让旧 ceremony 的定时器失效。`agentLockPhaseOf` 对「有新 reveal 但动画尚未启动」直接返回 `shatter`，避免中间一帧「两处都没有」。`prefers-reduced-motion` 下整段跳过。
- 首轮开始前已打开的 picker 必须 `closeAcpMenu`，否则会留下一个点击必然 `agent_locked` 的活控件。

## 3. 各轴的来源

`AcpSessionControls` **严禁**自建 agent/model/effort/config 状态，也**严禁**读 DSH 模型目录或写任何 DSH 模型路由。

| 轴 | 权威来源 | 写入 |
|---|---|---|
| 这条会话由哪个 agent 服务 | 插件自己的绑定：`describeRoute` / `routeAgentId`（活会话 `bound` 优先 → `chatChoice` 的 pick，且只在 `choice.agentId === agentId` 时生效 → `chatBoundAgent` 乐观读 → `effectiveDefault(ui)`：显式默认 ?? 宿主回落答案） | `bindChatAgent`（传裸 `agentId`） |
| 这个 agent 有哪些模型 / 思考等级 | `agent/catalog`（`AcpStore.loadAgentCatalog`，实现在 `src/client/store/catalog.ts`，只对 `routeAgentId` 有答案的会话读，**含插件默认 agent**；宿主纯内存，不探测）。思考等级是 per-model 的：`reasoning` 描述目录当前模型（含 `defaultEffort`），`reasoningByModel` 描述每个观测过的模型（`{ efforts: [] }` = 已知没有该轴） | — |
| 当前在哪个模型 / 思考等级 | `bound?.modelId ?? pick?.modelId`；`bound?.reasoningEffort ?? pick?.effort`（released 行反过来：pick 优先，见下）；没选过时回落 `catalog.currentModel`，`catalog.reasoning.defaultEffort` 只在路由模型与它一致（或没有显式模型选择 / 裸 agent 路由）时才用——换了模型后的首轮前显示「默认」。思考等级**候选**由 `reasoningForModel(catalog, 路由模型)` 决定：裸路由 / 目录当前模型用 `catalog.reasoning`，另一个模型只认 `reasoningByModel` 里它自己的记录；没有记录就是未知（菜单给「跟随 agent 默认」→ 生效等级行（`effectiveEffort` 有值时，标签取 `effortLabel`，候选未知时就是原始值）→「获取模型思考等级列表」；chip 有生效等级时写该等级——来源可为 live 会话上报的 `reasoningEffort` 或 pick 的 `effort`，没有生效等级才写「思考 · 默认」，见下），**严禁**沿用旧模型的候选 | `setChatSessionModel` / `setChatSessionEffort` |
| agent 的额外 config options | `agent/catalog` 的 `extras`（model / thought_level / mode 之外的 select 与 boolean，含未知 category） | `setChatSessionConfig`（`session/chat-config-set`），落 `AcpConversationChoice.extraConfigs`（select 存字符串，boolean 存真布尔） |

- **released 会话上四轴只记录、不唤醒**（用户决策 2026-10-30）：mode / model / effort / config 对挂起的会话只写 `chatChoice`，由 `applyChatChoice` 在下一次恢复（下一条消息或横幅的「恢复进程」）时统一应用；进程只在「发消息」或「点恢复按钮」时回来。显示优先级因此分两态：**live 会话 > pick**（live 是正在跑的事实），**pick > released 行的旧值**（released 行只描述挂起前跑过什么，pick 才是恢复时会生效的东西；没有 pick 时 released 行仍兜底）——不对调，提前切换看起来就像死控件（trigger 一重读就弹回旧值）。实现两处：`describeRoute`（model / effort）与 `modeInForce`（mode）。
- **默认 agent 也算 routed**：新会话没有绑定 / pick 时，`routeAgentId` 回落到 `effectiveDefault(ui)`（显式默认 ?? 宿主算出的回落答案：上次使用的 agent，否则名册第一个）；它和手动选中的 agent 一样展示 model / 思考 / 高级 chip，并读取该 agent 的 catalog（纯内存）。**严禁**要求用户先手动点一次 agent 才出现这些控件。菜单、mode 控件、乐观 pick 的 owner 与 `/` 菜单的 `chatAgentFor` 都必须走同一个 `effectiveDefault`，否则芯片显示 A 而展开的菜单塌成「选择 Agent」。
- **回落答案自带的 model / effort 也要显示**：`autoChoice(ui)` 把 `autoDefault.modelId` / `effort` 作为首轮前的 pick 交给 `describeRoute`，与宿主 `overlayDisplayed` 播种进首轮的是同一份值——只显示目录当前模型就会出现「芯片写 A、回合跑 B」。
- **默认 agent 变化要有读点**：`lastUsedAgent` 在回合里改动且宿主不推帧，所以设置页挂载时 `refreshAutoDefault()` 重读一次；RPC 失败时保留旧值（`null` 不 mutate），不把有效答案擦成「选择 Agent」。
- **显示什么就必须跑什么**：首轮前显示的 catalog 当前值在 `session/new` 前被捕获，并在新会话提供时写成这条会话的 pick（`displayedChatDefaults` / `seedChatChoiceFromCatalog`，见 [state.md §3](./state.md)）。否则就是「选择器写着 B、agent 跑 A」——新会话的 agent 默认模型与缓存目录不同时必然发生。思考等级同一条规则：catalog 的 `defaultEffort` 属于它最后观测到的那个模型，模型被换掉后既不算显示默认值、也不写成 pick；候选集合同样换成 `reasoningByModel` 里新模型自己的记录（没有就是未知，见下）。
- **严禁**回到 `directory.select` / `selectModel`。
- **思考等级的「未知」态只属于「本会话模型没有任何 per-model 记录」**（`thoughtLevelsUnknown` / `thoughtChip` / `thoughtSection`，`thought-card.ts`）：chip 有生效等级时写那个等级、没有生效等级才写「思考 · 默认」，菜单写明「该模型还没连接过，等级列表要先连一次 agent 才能读到」，行序固定 **「跟随 agent 默认」（与已知态同一个 `provider-default`，选中只清记录、不探测、不发 notice）→ 生效等级行（`effectiveEffort` 有值时才有，标 active；候选未知时标签就是原始值）→「获取模型思考等级列表」**——探测中禁用并显示「正在获取…」，失败就地显示原因（menu `error`）并变「重试获取」。点击发 `agent/probe-models { agentId, model }`（同一个探测 RPC / 同一个 spawn 入口），菜单保持打开等新候选。**有记录（哪怕 `{ efforts: [] }`）严禁出现按钮**；目录当前模型以 agent 级槽为答案（缺槽 = 已知没有该轴，不是未知），无 catalog / 无法命名模型时也不渲染。失败只进 `probeErrors`（卡片内），**严禁**写设置页 notice。
- 没有绑定 / pick / 默认 agent 时 `routeAgentId` 返回 `undefined`，`describeRoute` 每条轴都退化成空。选择器**严禁**借 `agents[0]?.id` 填名字（审计 F5：trigger 写着某个 agent，却没有任何消息会送到它）。此时根菜单的智能体格与 trigger 由 `agentBaseChip` 渲染成「选择 Agent / Choose agent」入口，tooltip 明说「这条会话当前没有 NTR agent 服务；点开可选择 agent」。
- 会话权限档**插件不提供切换面**（整格占空，见 [permissions.md](./permissions.md)）。

### 3.1 模型 picker 一行一个模型

`agent/catalog` 的 `base` 是**路由**（裸 `agentId` = 「让 agent 自己选」），`currentModel` 是**模型值**（`model.currentValue`）。两者不是一回事：

- 一行一个模型值，裸路由与它的 variant 合并。
- 被勾中的那行必须写出模型名。
- `base.name` 拼成 `<agent> · <当前模型>`；`variants[].name` 只写模型名（picker 已说明是谁的模型，重复是噪音）。
- `resolveAdapterModel` 仍返回 `<agent> · <model>`——那是 DSH 侧的模型身份，与 picker 行无关。
- `exposedModels` 只是**可见性**过滤（不改变可用性）。会话当前所在的变体即使不在列表里，也必须以带「当前」的行列在列表顶部，否则 picker 会默认成「会话跑的是默认模型」。detail 必须同时写两个可能原因：「在设置 → NTR 里取消了勾选」与「已从 agent 的目录掉出」——只怪可见性会让人去找一个早就勾上的框。**被可见性过滤的模型仍可用；已从目录掉出的模型不可用**：宿主会拒绝本轮发送（`model_unavailable`）并保留选择，用户改选后才能继续，因此 detail **严禁**再写「仍然可用」或承诺回落。模型菜单末尾还有一行显式「刷新目录」动作（`REFRESH_CATALOG_ITEM`）：打开菜单不探测，点它才发 `agent/probe-models`，菜单保持打开等新列表 / 错误落地。

### 3.2 codec 手拷贝

`splitAcpModelId`（`src/client/acp-ui.tsx`）是宿主 `splitAdapterModelId` 的手拷贝（浏览器半区不得 import 宿主平面模块，`protocol.ts` 又只能是纯类型）。改其一必须同步另一处，`tests/acp-view.spec.ts` 用同一样本集做等价断言。`isAbsolutePathLike` 与宿主 `isAbsolutePath` 同理（见 [paths.md](./paths.md)）。`AGENT_ID_PATTERN` 的客户端拷贝收敛在 `src/client/agent-id.ts`（`agent-row.tsx` / `subagent-panel.tsx` 共享，禁第二份字面量），宿主原值在 `src/impl/validate.ts`，等价钉在 `tests/agent-id.spec.ts`。

### 3.3 高级配置轴

- 只有 agent 发布了主位之外的配置项（select 且有 choices，或 boolean 开关）才出现根菜单的「高级配置」格；一格都不发布时整格不画。格值显示当前生效项名，点入后每个配置项一节。
- **boolean 渲染为一行复选框**：section 不带 title（行标签就是选项名），单个 item 的 `active` 是当前值、`checkbox: true` 让它按 `menuitemcheckbox` 渲染，`id` 是点击后要写入的**相反**值（`'true'` / `'false'`）。布尔项永远不进 `thought` / `model` / `mode` 槽位——那些控件是在 choices 里挑一个，空 choices 只会让控件消失（`parseCatalogOptions` 把 boolean 一律放进 `extras` 并带 `kind: 'boolean'`）。
- section id 必须带 `config:` 前缀（`config:<configId>`）：picker 把 section id 原样交给 pick 处理器，而 `agent` / `model` / `thought` 已被三条主位占用。agent 完全可以把某个额外项命名为 `model`。
- 当前值 = `choice.extraConfigs[configId]` ?? `catalog.extras[].currentValue`；`choice.agentId` 与 catalog 的 agent 不一致时**严禁**套用（那是上一个 agent 的词汇，`advancedOptions` 负责过滤）。
- 写入经 `setChatSessionConfig`：宿主先用活会话的 `configOptions`（更权威）再回落 catalog 校验值是否真由 agent 发布；boolean 额外接受复选框送来的 `'true'` / `'false'` 字符串并归一为真布尔（`extraConfigs` 里存布尔）。记录进 `extraConfigs` 后，有活会话立即 `set_config_option`，没有会话则等下一次 `applyChatChoice`。失败只广播 `agent/notice`，不失败回合。
- 首轮前没有会话也能选——这正是 extras 要进 `agent/catalog` 缓存、而不是只读 live session 的原因。

## 4. agent mode 控件

注册在 `conversation.input.permission`（`src/client/composer-mode.tsx`），调用 agent 自己的 `session/set_mode`。它占的是宿主 Access mode（仅可查看 / 工作区内修改 / 完全权限）那个 `single` cell：两套模式**永不同屏**（审计 F27），ACP 会话里 Access mode 不适用，由 ACP-mode gate 的 `createPermissionSeatClaim` 装上这个控件，切走即释放。视觉上复用原生权限选择器：28px trigger、13/20/500、`icon` 按 mode 词汇映射到宿主的四种权限图形（只读 / 工作区写 / 完全权限 / 自动审查），列表行同样带图标；窄 composer 下 `.is-permission:has(.ntr-nselect-icon)` 隐藏 label，trigger 收成图标宽度（与宿主同一 `@container` 规则）。**只借壳**，选项与写入仍全归插件。

- **不写冗余解释**：agent 下发的 mode 名自解释（omp `Default`/`Plan`，codebuddy `Always Ask`/`Accept Edits`/…）。解释留在 `title` 与 `aria-label`（可访问性不能删）；窄屏上图标 + 这两个字段承担全部语义。
- **选项不依赖活会话**：先取活会话的 `modes`，没有时回落 `agent/catalog` 的 `mode`（探测来的 `category: 'mode'` select，与 `session/new` 同源）。
- **显示的值就是首轮要跑的值**：没有 pick 时它优先显示 `AcpAgentDef.defaultMode`（设置页「高级」的新对话默认），没有才回落 `catalog.mode.currentValue`（那可能是同一 agent 别的会话抬上来的）；released 行的 parked mode 低于这个默认（下次 resume 会应用它），live 行仍是权威。`displayedChatDefaults` / `seedChatChoiceFromCatalog` 必须在 `session/new` 前捕获并把它写成会话的 pick（与 model / effort 同一契约，见 [state.md §3](./state.md)），否则就是「下拉写着 Bypass、首轮跑 Always Ask」。
- **控件是否出现由「agent 发布了什么轴」决定，不能由「用户点过什么」决定**。`describeRoute` 让 `modelLabel` 只在有 pick 时才有值是真实回归：只点过思考等级的会话整个模型轴消失。配套：`agentCatalog` 必须同时回 `currentModel` 与 `mode`。
- **自带 ACP 闸门**（`agentModeVisible`：显式 `ui.acpMode === false` 压过残留活会话行，`undefined` 时活会话才算证据；且 `!isAcp` 时整个控件 `return null`，残留活会话的 `availableModes` **不放行**）：座位由 `syncAcpMode` 的 claim 动态装撤，控件仍再 gate 一次，且 `agentId` 会回落到插件默认 `defaultAgent`，不闸就是普通会话凭空多一个 ACP 控件。
- `setChatSessionMode` 对没有活会话**或已释放**的会话只记录 pick、不 spawn（与 `setChatSessionModel` 一致；2026-10-30 起 released 不再先 resume，见 §3「只记录、不唤醒」），`applyChatChoice` 在建 / 恢复会话时再应用。
- 该 series 的公开 `.d.ts` 里 slot 条目**不含 `owner` 字段**（`OwnerOf` 解析为 `object`），但 `conversation.input.permission` 声明 `locked` owner share；组件里只声明自己读的字段（`ComposerModeProps` 不读 `locked`——宿主的写闸门与 agent mode 无关），注册处 `as unknown as SlotComponent<any>`；新增 client 模块依赖要加进 package.json 的 `dsh.client.inject`。

### 4.1 composer 上下文占用环（`conversation.composer.dock`）
`src/client/context-meter.tsx` 在输入框下方的底部信息栏（宿主原生 ContextMeter 所在的同一行），只报 agent `usage_update` 的 `used/size`。
- **不由插件常驻注册**：该座位是 `list` 槽，宿主会把每个条目渲染进每条会话的底行；组件里 `return null` 挡不住条目本身。它和 NTR 视图 tab 一样由 `syncAcpMode` 的 `holdAuxEntries` 只在确认 ACP 时注册，`standDown` / 卸载即释放——非 NTR 会话里这条 entry 不存在，底行只留宿主原生 ContextMeter。
- **不复用原生环**：宿主 `ContextMeter` 读 `contextPressure` / `contextBreakdown`，**严禁**把 `used` 塞进 `inputTokens`（约束 36 / issue #6）；由于 `resolveAdapterModel` 为兼容标准模式切模型时的 `dsh-compaction-basic` 会声明兜底 `contextWindow`，`acp-ui.tsx` 在 `html[data-ntr-acp]` 下隐藏原生 `ContextMeter`（`[data-composer-dock] > span:not(.ntr-acp-meter):has(button[aria-haspopup="dialog"])`），保证 NTR 模式只保留 `AcpContextMeter`。
- **数据源、闸门与重读**：`session/chat-list` 的 `ChatSessionView.usage`，SSE `usage_update` 实时补写 `chatSessions` 与被观察 transcript；`acpMeterUsage` 先判 `acpMode !== false`（显式 false 压过残留行，与挂牌一致），再判 `chatSessionsFor`；verdict `undefined` 时只有 live 行算证据，parked 行必须等明确 `true`（切走 preset 不会关闭 ACP 会话）。无样本 / `size <= 0` 不渲染（不画假 0%），百分比夹到 100；`size <= 0` 的成本帧（CodeBuddy 后台 team member 的 `used: 0, size: 0` + cost）不覆盖读数，环继续显示上次有效样本（`src/usage.ts` · `mergeUsageSample`，`usageFromUpdate` 同样拒收该帧）；ACP 没有 system / tools / messages 拆分，**严禁**伪造明细，精确数字进 `title`，可见文字只有百分比；环按宿主 14px viewBox / 2px stroke 与 alias token 画。`useSession(s => s.running)` 翻转时 `loadChatSessions`；首轮 `turn/start` 无当前行则补读一次（每会话一次），`resync` 也刷新当前行。

### 4.2 底部 activity pill（`conversation.composer.dock` id `activity`）
`src/client/activity-pill.tsx` 在 ACP 会话里接管宿主底行的 `x轮x步 · xx tok/s`，**全页只保留这一个 tok/s**；不在 ACP 视图头部另加读数。
- **同 id 影子，不画第二个 pill**：dock 是 `list` 槽，`entriesOfSlot` 每个 id 只取一个赢家；claim 用 `entryId: 'activity'` 注册更低 priority 的条目，渲染**宿主自己的 `ActivityPill` 组件**（从宿主条目的 `component`/`inject`/`locale` 运行时读取）。计数、图标、弹窗里的 LLM / tool / TTFT、aria 与语言全部是宿主的。
- **只换速率**：wrapper 调一次 `useProjection('sessionStats')`，ACP 会话把 `decodeTokens` / `decodeMs` 换成插件 burst 聚合；宿主自己的 `formatTokensPerSecond` 与弹窗因而显示插件速率。无 measurable burst 时两个字段置 0（宿主隐藏速率、计数保留）；非 ACP 会话（`acpMode !== true`）原样传宿主 projection，视觉与原生条目一致。
- **数据与口径**：`src/tps.ts` · `TurnTpsTracker` 只按连续 prose 的 ≤1s 间隔计时，`tool_call` / 审批 / turn 边界断开，每个 burst 首块只作计时锚点不计入分子；分子按 `CJK ÷1.5 + 其余 ÷4` 估算，`burstMs >= MIN_BURST_MS`（50ms）才发实时 `turn/metrics` 并并入 `session.burst` 落盘（`finalizeTps` 仍发 `final: true`）。`TurnStreamController` 在 live 路径按 seq 去重（segment replay 不重复计数），每 ≥1s 广播 `turn/metrics`，settle 时先落 `session.burst`（随 `chatSessions` 持久化）再广播 final，之后才是 `turn/end`。浏览器按 ACP session 读 live `burstStats`，页面重载由 `session/chat-list` 的 `row.burst` 种子恢复。
- **生命周期与 fail-open**：claim 与两个座位同生命周期（`syncAcpMode` 确认 ACP 时建，`standDown` / 卸载释放），dock 的 `slots/changed` 也触发重试。宿主没有 `activity`（0.1.5 是 `stats`）、没有 `inject` / `locale` / `performanceUsage`，或条目类型不是 list → 不注册，原生 pill 照旧；宿主组件抛错时槽的 error boundary 让影子条目 abdicate，原生条目自动回来。多视图里只有舞台会话拿到 `acpMode === true`，其他 ACP 面板直通原生速率（与座位 claim 的全局性同一取舍）。宿主升级后必须重跑影子 spike。

### 4.3 头部子代理目录 trigger（`conversation.session.header.actions` id `subagent-catalog`）
`src/client/subagent-activity.tsx` 的 `createSubagentCatalogClaim` 用同 id、更低 priority 的 list cell claim 接管宿主头部那个子代理目录触发器，并按 ACP 判定分给**两个不同的组件类型**（严禁在同一组件里按 `acpMode` 条件调 hook：hook 数量翻转会让槽的错误边界 abdicate 整条 entry）：

- **ACP 会话 → 插件自绘（混合目录同屏）**（`src/client/subagent-panel.tsx` · `OwnSubagentCatalog`）：trigger 自述为「子智能体 · 累计 N 个 · M 运行中」（前缀只在自绘 trigger 上；NTR 条已有自己的「子智能体」标题，`subagentTriggerLabel` 仍只产出计数半句；只有 `status === 'running'` 算运行中，`pending` 不算；有运行中才点亮圆点）；下拉**经 `createPortal` 挂 `document.body`**——宿主 0.2.2-rc.1 的头部 `titleRow` 带 `container-type: inline-size`（布局包含让 `position: fixed` 后代改锚到该行），`titleCluster` 又带 `mask-image` + `overflow: clip`（0.2.1-rc.5 都没有），留在容器里的下拉会被抹成透明（宿主自己的同款菜单也 portal 到 body）；外部点击判定必须同时认 trigger 与 portal 后的菜单节点；下拉列表支持**两类行同屏**：
  - **`mode: 'external'` 行与仅插件记录行**：骨架来自宿主 `projectionsBySession[sessionId].values.subagentCatalog`，状态 / 耗时 / 最后活动 / 工具调用数来自插件六态 `SubagentRecord`（`subagentPanelRows` 按 `childId` 左连接，最新派发在前）：宿主有、插件无 → `unknown`（**绝不画成成功**）；插件有、宿主无 → 仍列出并标「目录待同步」。点击打开只读详情浮层（`openSubagentDetail`）。
  - **原生子会话行（`mode: 'continuable' | 'one-shot' | 'unknown'`，如 `dsh-acp-subagents` 派出的 `acp-local`）**：状态从 `useSessionStatus` 与 `byId[id].running` 读取，耗时按宿主 `byId[id].projectionValues.subagentTiming` 推进/冻结；主行点击直接调用宿主 `openChild` 跳转子会话，有 `openChildAside` 时右侧附打开侧栏按钮；打开下拉时触发一次 `prepareCatalog` / `refreshProjection` 同步子会话摘要。
  - 耗时按 `end - startedAt`（`end = active ? now : (endedAt ?? now)`，终态即 `(endedAt ?? now) - startedAt`；只有 `pending` / `running` 的行按秒推进，终态行冻结），下拉打开期间相对时间按秒刷新，关闭且没有进行中（`pending` / `running`）行时不留计时器，列表变空即自动收起。列表**只读**：没有取消 / 重试 / spawn，也没有假按钮。
- **详情浮层**（`src/client/subagent-detail.tsx` · `SubagentDetailDialog`，`shell.overlay` id `acp-subagent-detail`；自 `subagent-panel.tsx` 搬出——面板与 store 都是零余量锁行，详情模块独立后面板净缩）：点行经 `openSubagentDetail` 打开只读详情（Escape / 关闭键 / 遮罩关闭；焦点在输入框 / 文本域时不拦截），显示状态与终态（失败原因原样；无记录时明说「没有生命周期记录，状态未知」）、派遣入参（有才画）、worker 运行流与 `omitted` / `truncatedChars` 标记；运行流默认由 `subagentDetailBlocks` 把该 worker 自己的条目用 `foldUpdate` 折成与 NTR 视图同一套块（正文气泡 / 思考默认展开 / 工具卡 / 计划 / 事件卡；dispatch 自己的 tool 帧不进流——入参与终态在上面；截断帧与非对象负载保留为事件卡），「原始事件」按钮切回逐帧视图（保留诊断用的 kind 芯片与逐帧截断标记）；名称 / 状态徽标 / 耗时与工具调用数的摘要固定在滚动区外常驻；浮层打开（或切到另一个 worker）时内容区默认贴底显示最新帧，读者上滚离开底部后新帧不再抢滚动，回到底部附近恢复跟随（与 NTR 视图同一规则）；数据来自 store 的 `UiState.subagents` 与专用 `UiState.subagentDetails` 索引（**不是**折叠后的 transcript）：索引只在**打开后**才存在，页内实时帧打开后按「dispatch 自己的 `toolCallId` 帧 + worker 的 `parentToolCallId` 帧 + `<childConversationId>:` 前缀帧」写入已打开条目；打开前的历史由按需读的 `subagents/detail` 补齐（`loadSubagentDetail`，失败下次打开重试）：CodeBuddy 每页只读一次（实时帧持续续新），**标记 `refreshable` / 带 `source` 或 `childConversationId` 的索引每次打开都重读**——agy / OpenCode 创建后不靠 wire 推完步骤，一次性读会把运行中子代理的流永久冻住；重读的答案整体替换旧步骤，不做周期性自动刷新（按需读）。读取失败 / 旧宿主说「只显示本页已收到的更新」，没有明细时说「本次运行没有读到，早先运行不保留」。
- **离网适配器明细（agy transcript / OpenCode DB）**：记录带 `childConversationId` 时，宿主 `subagentsDetail` 经注册适配器分流——agy 走 `readAgyChildDetail`（`source: 'agy-transcript'`，`AgyStepStream` 渲染），OpenCode（`ses_...`）走 `readOpenCodeChildDetail`（只读 `opencode.db` 的 `session_part` / `session_message`，带 `source: 'opencode-db'` + `refreshable: true`，`OpenCodeStepStream` 渲染，DB 缺失/找不到子会话留 `unreadable` notice；同步无 `ses_` 的 `task` 回落 parent transcript）。`acp-tool-presentation.ts` · `TOOL_CATEGORY_MAP` 同时含 `task` / `agent` / `subagent`（OpenCode 的 `kind: 'think', tool: 'subagent'` 按 `subagent` 分类为「子智能体」）。
- **非 ACP → 宿主组件原样**：`acpMode` 不是肯定为 true 时直通宿主组件与原始 props，视觉与原生条目一致。
- **fail-open**：宿主投影形状不认识（`useSessions` 缺失 / 投影值不是数组 / 存在原生行但缺 `openChild` 或 `useSessionStatus` / 行模式不认识 / 行形状不认识 / 无 session id）时渲染宿主组件而不是空白面板，原因经 claim 的 `onDiag` 上报；`OwnSubagentCatalog` 用零 hook 分发器切到 `OwnCatalogWithStatus` / `OwnCatalogProjectionOnly` / `HostFallback` 不同组件类型，绝不条件调 hook；`createSubagentCatalogDiagSink` 每次 verdict 变化只报一次，`subagent catalog:` 前缀整类接受（旧宿主「host entry not available」静默），fail-open 不会静默。
- **闸门与注册**：claim 与其它座位同生命周期（`syncAcpMode` 确认 ACP 时建，`standDown` / 卸载释放），`slots/changed` 也触发重试；宿主没有该条目 / 不是 `list` / 缺 component·inject·locale → 不注册，原生 trigger 照旧。宿主条目的 `inject`（`openChild` / `openChildAside` / `refreshProjection`）必须一并调用——fail-open 分支要靠它保住目录行导航。

## 5. NTR 视图 tab

真工具卡只能在 `conversation.view` 的 NTR tab（`src/client/acp-view.tsx`）里画。

- **只存在于 NTR 会话**：`conversation.view` 是 `list` 槽，宿主把每个注册条目投进每条会话的页签栏，组件里 `return null` 只能清空内容、清不掉页签。所以该条目由 `syncAcpMode` 的 `holdAuxEntries` 在确认 ACP 时注册，`standDown` / 卸载即释放；非 NTR 会话里根本没有这个页签。组件仍保留显式 `acpMode === false` 的 `return null` 作为撤下前最后一帧的防守。
- 正文与工具卡数据必须走 `session/chat-transcript`（按 **DSH 聊天会话 id** 寻址：浏览器在看到返回前并不知道 ACP 会话 id）；子代理条只读 `UiState.subagents`（见下）。
- **只读子代理条**（`SubagentSection` / `subagentSectionCopy`）：有 transcript 的流视图与无 transcript 的空状态两个分支都渲染它；数据只读 `UiState.subagents`（`subagentRowsFor` 过滤、按 `childId` 去重、最新派发在前；`subagents/record` 帧与 `session/chat-list` 快照喂它），**不是**折叠后的 transcript / `Blocks`。每行依次是六态徽章、`type · label`、耗时、工具调用数（「最后活动」只在头部目录下拉，见 §4.3）；`pending` / `running` 的行按秒推进耗时、终态行冻结，全终态的列表不排计时器。空状态恰好三种、不许合并：从没被 ACP 会话服务过（`served === false`，transcript 与 chat-list 行都还没有）、服务过但没有任何上报（「该 agent 未上报子智能体」——只说观察事实，不断言「没有子智能体」；非 CodeBuddy agent 与尚未派出的会话从浏览器无法区分，共用这一句）、有记录但状态全是 `unknown`（历史记录 · 状态未知）。条内**只读**：没有点击详情 / 取消 / 重试 / spawn——详情只从头部目录行打开（§4.3）。
- **严禁**让 LLM adapter 旁路转发工具事件；**严禁**在视图里做 prompt / cancel / spawn（它只读）。
- 流式更新靠 store 把 SSE 的 `session/update` 折进被观察的 transcript（`chatTranscripts` + `MAX_WATCHED` 上限）；**严禁**视图自己轮询。
- **空流文案分两态**（`historyAwaitsReplay`）：released 且 `hasHistory`（恢复自磁盘的记录，历史在 agent 侧等回放）说「历史将在恢复后回放显示」；否则才是「还没有消息」——对一条聊天面里还留着昨天对话的会话说「还没有消息」，正是本文件文案规则要防的自相矛盾。

**空状态有两种含义**：`chatTranscriptOf` 回 `undefined` 同时覆盖「从没被 NTR agent 服务过」与「ACP 会话记录已经没了」（`closeSession` / `forgetDshSession` 销毁记录；停止 agent 会关闭 live 行、它们照旧消失，但已 parked 的记录保留——停止只清 bridge 本地的挂起表，注册表行还在），而绑定与选择器仍指着那个 agent。用一句话描述两种状态会让视图与选择器互相矛盾。

- `boundAgentOf`（活会话 → 宿主 `chatBoundAgent` → 持久 `chatChoice`）先判「这台会话有没有 agent」，`acpEmptyCopy` 再选文案。
- 有绑定时说「这个会话当前没有可显示的 ACP 会话」并提示「给它发一条消息」，hint 写 `绑定的是 · <agent>`；什么都没有时才说「这个会话还没有 NTR agent 参与」。
- hint 只在该控件真的存在时才指：`acpMode === true` 才指输入框右侧的 NTR 底座；`false` 说「这个会话不在 NTR 模式」；宿主还没答（`undefined`）就不给那一行——猜测比不说更坏。

**diff 的「新增文件」脚注**只由**旧侧**判定（`isNewFileDiff`：`oldText` 为 `null` / `''` / 与 `newText` 逐字相同）。**严禁**改用「删除行数为 0」——只加行的既有文件同样零删除，把它标成「新增文件」等于把真实编辑藏在错徽章后面（审计 F8）。

## 6. 斜杠菜单隔离

NTR 会话的 `/` 属于 agent：菜单只列 agent 自己的行——命令（`available_commands_update` 声明）与技能（`agent/skills` 按命令行风味扫文件系统的清单）；Enter 对 `/xxx` **不被宿主认领**（整行原样进 agent）；选中命令项只把 `/<name> ` 插回草稿，**绝不执行**宿主命令；选中技能项把定稿的 `use /<token> [Skill Path](<destination>)` 一次性插回草稿，由 agent 自己的 skill 工具加载，**绝不执行**；宿主来源的 `warm` / `lexicon` / `header` 同步停用（技能来源也不触发宿主技能目录预热）。非 ACP 会话的斜杠行为一字不变。

**机制**（`src/client/slash-isolation.ts`）：宿主没有受支持的 per-session 接缝——`InputTriggerService.adjudicate` 按注册顺序轮询（`order` 只排菜单）、同 `(trigger,name)` 重复注册直接抛、来源没有 `available(session)`。所以只能**在运行时包装活的来源对象**（`inputTriggers.live.sources` 中 `trigger === '/'` 的项，当前是 `command` 与 `skill`）。

- **严禁**改写上游文件、注册第二个 `/` 来源、改 preset 行来伪装，或替换整个 `conversation.composer`。
- agent 命令清单**只由一个来源承载**（按名字优先 `command`，缺席回落第一个 `/` 来源）；agent 技能清单**只由名字为 `skill` 的来源承载**；其余来源在 ACP 会话里返回空——否则同一份清单每组各画一遍。**同源冲突规则**：当 command 回落的「第一个 `/` 来源」恰是 `skill` 来源时，command 角色优先、技能让位静默——命令是既有契约，冲突保旧。
- 每次调用按会话判定：舞台行自己的 `agentPreset` 优先，否则用 `session/chat-list` 的 `acpMode`；**没有证据时一律当作非 ACP（fail-open）**。
- `candidates` 每敲一键都会重取，「按需重问宿主」（`ASK_INTERVAL_MS`）与「没有任何命令时补读一次」（`REFRESH_INTERVAL_MS`）都必须节流；技能行的 TTL 与 agentId 解析收在 store（`skillRowsFor` / `loadAgentSkills` / `skillInsertionFor`），数据侧见 [state.md](./state.md) 的「斜杠命令缓存」与「技能清单」。技能行打分三档（token/name 前缀 0、包含 1、folder 2，平手按 token），`hint` 只放 scope 作展示、**不做** inline 过滤（宿主对 hint 行的 inline 行为未验证，异常时回退：scope 并进 description、去掉 hint）。
- 技能 pick 的插入文本按**当前**绑定解析（`skillInsertionFor` 复合键）；切 agent 后旧 token 查不到 → 不插入（fail-closed，绝不插出旧 agent 的路径）。
- **generic 兜底的局限**：风味未识别或没有 skill 体系的 agent 也会被建议 `use /token …` 文本——方向无害（只多建议、不误执行，agent 自行决定）。含空格技能目录的 destination 用同款转义（仅 `\` 与 `)`），严格 markdown 解析器下会被截断，已知局限。
- **失败一律放开**：服务缺失不算故障；服务在但 `live.sources` 形状不认识、或来源没有 `candidates`，就什么都不包、照旧沿用宿主行为，原因写进 `UiState.slashDiag`（ACP 视图空态渲染）与一次 `console.warn`。`dispose` 只还原自己装的包装（跨实例标记 `Symbol.for('dsh-ntr.slash-isolation')` 带 owner）；`sync` 幂等，可在 `internal/service` 与 store 变更时重跑。

## 7. 快照读取与失败放开

- **session list 快照两代形态**：DSH 0.1.7-rc.2 是 `{ ids, byId, phase, projectionsBySession }`——没有 `current` 也没有 `currentAddress`；舞台上会话 = `retainedBy.mainView > 0` 的行，preset 在 `byId[id].projectionValues.agentPreset`，subagent 行以 `origin === 'subagent'` 标记。旧运行时才是 `{ current, currentAddress, byId[id].agentPreset }`。
- 读取一律经 `stagedSessionOf(snapshot, currentSessionId)` / `rowAgentPreset`（`src/client/acp-ui.tsx`），不要再手写 `snapshot.current` / `byId[..].agentPreset`；`currentSessionId` 来自 `uiSession.adapter.current` 的 key，缺失时才回退 mainView 扫描。宿主当前选择没有对应行时**必须** stand down（可能是 subagent 地址），不许拿别的行顶替。
- **新增 ACP 槽位条目前的隔离检查**：非 NTR 会话里这个槽位必须仍由 DSH 原生条目占位；`single` / `keyed` 用 gate claim；会投影进每条会话的 `list` 槽（`conversation.view` / `conversation.composer.dock`）必须由 `syncAcpMode` 动态注册并在 standDown 释放；纯附加事务条目（`conversation.input.dock` 的权限卡 / 释放横幅 / 限流横幅、`assistant-actions` 分支键）自门禁到本会话确有该事务且不得遮蔽原生条目；组件里的 `return null` 只作最后防线。新增这类条目时，`model-seat.spec.ts` 的 gate host 必须同时断言「ACP 时存在、标准时不存在」。
- **失败放开**：服务未就位 / 槽位未声明 / 注册被拒 / 当前是 addressed subagent 路由 / 座位渲染崩溃（slot 错误边界会 abdicate 该条目），都必须回到原生座位并清掉「座位已接管」标志。claim 的 `sync()` 可重跑：下一次求值（store 变更、列表通知、preset 帧、cell 变化）会再试；诊断如实报告每次失败，不假装已安装。唯一允许的失败模式是「不接管」。
- `ACP_PRESET_ID` 三处必须一致：浏览器半区、宿主 `src/bridge/state-paths.ts`、声明里的 `config.id`（`presets/acp/acp.patch.yml`）。
- **可选宿主服务严禁写进 `inject`**（缺服务会让插件整体加载失败；顶层 `inject` 只有 `slots` + `connection`）。只能经 `service<T>(name)` 在调用点 `ctx.get` 惰性解析（缺服务返 `undefined`、服务后到也能拿到），解析包 try/catch（见 `faceFor`）。
- **结构类型只许写框架真的递过来的成员**：session 作用域入口能拿到 `sessionId` + `use<Name>` 选择器钩子（`useSession` / `useConversation` / `useInput` / `useWorkspaces` / `useChat` / `useProjection`）+ `inputActions` + 自己的 owner share（`conversation.input.model` 的 `locked`）。`conversation.input.left` 的 owner share 是**空对象**，严禁声明 / 读取任何别的字段——曾写 `session.sessionId` 让整条 entry 崩掉并被 abdicate；可选链泄漏进 `props.session?.running` 更阴：不炸，但重读永远不触发。需要「会话是否在跑」只能 `useSession(s => s.running)`（`AcpSessionHook`）。

## 12. 消息动作接管（分支按钮）

NTR 会话里，宿主的点赞 / 点踩 / 分支三图标是插件的业务：agent 自己决定反馈面，而宿主的分支会分出一条 agent 不记得上文的会话。插件把三图标藏掉、在同一位置自绘分支入口（`src/client/branch-action.tsx` · `AcpBranchAction`）；分叉的两段链路见 [protocol.md §1](./protocol.md)。**A1 例外**：CodeBuddy 的 fork 能力位被强制写成 `false`（[state.md §3.2](./state.md)），分支入口按行 `fork` 字段禁用，点击不发任何会话请求。

- **作用域标记归 `syncAcpMode` 维护**：`src/client/index.tsx` 的 `setScopeMarker` 幂等 `toggleAttribute('data-ntr-acp')`，每一条 `standDown` 与 gate 卸载清理都会摘掉——证据不再作答时宿主图标原样回来。行的 preset 判定经 `store.noteAcpMode` 折叠进 store（取代旧的「gate 只读不写」：舞台行的 `agentPreset` 与 `agent-preset/selected` 帧两个方向都折叠）；自绘按钮的闸门读折叠后的 `acpMode`，与 CSS 作用域是同一份事实，两个判定源不得分叉。
- **隐藏是纯 CSS，锚点是 `[data-turn-tail]`**（宿主 `TurnTailNodeView` 根 div 的标记；当前宿主构建没有 `data-clock` 可依赖）。按本地化 `aria-label` 精确匹配，**只有 8 条 button 规则**：宿主 `Tooltip` 是 `cloneElement` 渲染、不加包装元素，藏掉 button 就是全部工作，行内不留空位；**严禁**加 `:has(> button…)` 规则——它会命中动作行本身（分支按钮）与 list 槽共用的 `display:contents` 锚点（反馈按钮），把整行藏掉（测试钉住了这条禁令）。`:not([data-ntr-branch])` 是自绘按钮的通行证——它与宿主分支按钮同 aria-label，否则会被自己的规则藏掉。复制键因精确匹配天然不受伤。**严禁**覆盖 `conversation.chat.node` 渲染来达成隐藏——那会连带失去 `turnTail` / `assistant-actions` 两个子槽。
- **aria 选择器的脆点**：宿主改文案或加第三语言 → 规则不命中、图标复活（功能不坏，只是没藏住，用户仍能分叉）。缓解两道：`probeHostActionLabels` 在标记亮起且 turn tail 真的上屏后每页抽查一次（tail 未上屏不烧掉抽查），缺失 `console.warn` 一条（dev 可见，不进用户 UI）；测试断言注入的 CSS 字符串，宿主改文案时先红。
- **自绘入口注册 `conversation.chat.assistant-actions`**（list、session scope、`order: 20`——排在 feedback 条目的 10 之后，即宿主原分支按钮的位置）；对每个会话注册、组件内部按折叠后的 acpMode 闸门（非 ACP 渲染 `null`，双保险）。图标取宿主分支按钮的同款（`branch-action.tsx` 的 `branchIconOf`：`IconBranchOutline16 → …Regular → …Medium` 逐个回退）与 `Tooltip`，都来自宿主前端模块表里的 `@deepseek-ai/dsh-client-ui-primitives`（`primitives.d.ts` 只结构化声明用到的成员）；该包是宿主提供的运行时模块，**严禁**打进 bundle——图标必须与宿主同源（约束 1 的 CJS 模块表纪律）。**严禁**对单个图标名做硬 import：导出名在宿主世代间移动过（桌面 0.2.1-rc.2 只有 `…Regular`/`…Medium`，没有 `…16`），硬 import 编译成普通属性读取、缺名即 `undefined`，`<undefined />` 渲染时抛「Element type is invalid」，槽位错误边界把整个条目吞掉——按钮无声消失（测试钉住回退次序）。
- **`.ntr-branch-action` 的数值逐值拷贝宿主 `.xzv4MW_action`**：`28px + font-delta` 方框、`padding: 6px`、`border-radius: 28px`、`label-tertiary`、hover `interactive-bg-hover` / `label-secondary`、`data-unavailable` 置灰（opacity 0.4）；自创数值就是第二套视觉。颜色只走 `var()` token（约束 34）。
- **六态 `forkStateOf`（`src/client/store/fork.ts` 纯函数），每个输入都是别人拥有的事实**：行 `fork` 字段（`session/chat-list` 下发，宿主判定、浏览器**不拼**；`supported: false` 带 `reason: 'unsupported' | 'released' | 'busy'`，无 reason 的旧行按不支持）；SSE 的实时 running（行数据的 `running` 只在 chat-list 重读时刷新，会答成上一轮）；宿主 `[data-turn-tail]` 的 `data-actions-reveal === "always"`（= 最新已完成轮次；`TurnTailNodeView` 用 `isLatestTurn` 决定）**且宿主分支按钮自己的 `data-unavailable` 不在场**（宿主还有更严的闸——尾节点不是 transcript 最后一项、或轮内有更晚节点时宿主自己置灰；读宿主按钮的这个属性保证插件的可点集合是宿主的子集，剩下的点击切点与宿主一致）。任一缺失按不可用——**fail-closed**：宁可少给一次分叉，不给一次切错点的分叉；`sessions.fork` 的结构探测（缺失 `hostUnavailable`，按钮可见但置灰）。优先级：宿主服务缺失 > 能力位 > 会话自身状态（released 先于 busy）> tail 判定 > ready。
- **点击链路固定两段，全 or 无**：`store.forkChatSession` 先调宿主 `sessions.fork`（结构解析、每次点击重取 face——渲染与点击之间消失的服务在横幅里报错，不在组件里 throw），拿到 childId 再调 `session/chat-fork-adopt`；两段都成功才 `uiWorkspace.openSession(childId)`。任何一段失败：`store.forkChatSession` 返回 `{ failure }` 一行可操作的原因（同时 `flashError` 进设置页横幅，约束 38），组件把它钉在按钮旁的行内（`.ntr-branch-error`，`role="alert"`——用户在对话里，不能只留在设置页），**什么都不打开**——未接管的子会话是一条复制历史的普通会话，不是用户要去看的。`sessions.fork` 与 `uiWorkspace` 都是可选宿主服务，按 §7 的规矩经 `service<T>` 惰性解析，**严禁**写进 `inject`。
- **作用域标记是页面级**：`html[data-ntr-acp]` 置位后，同屏所有 `[data-turn-tail]` 都应用隐藏规则——多视图布局里同屏的非 NTR 会话会一起丢三个图标。与模型座位 claim 的全局性同一取舍（座位 claim 也按「舞台会话」全页生效），已知且接受；宿主给出 per-session 钩子前没有更精确的作用域。

## 代码索引

| 主题 | 位置 |
|---|---|
| 底座 / 菜单 | `src/client/session-controls.tsx` · `AcpSessionControls` / `selectorView` / `menuFor` / `describeRoute` / `routeAgentId` / `agentBaseChip` / `advancedOptions`；`src/client/session-menu.tsx` · `AcpSessionMenu`；`src/client/native-select.tsx` / `native-select-style.ts` · 原生样式 trigger / 菜单层 / `popupPlaced` 落位判定 / pane 内方向键；`src/client/acp-menu.tsx` · `AcpMenu`（落位后对焦、`document` 捕获的 Escape/Shift+Tab 关闭）；`src/client/agent-icon.tsx` · `AgentIcon` 品牌图形；`src/client/composer-mode.tsx` · `AcpComposerMode` / `modeGlyphName` |
| 座位 | `src/client/model-seat.tsx` · `createModelSeatClaim` / `createPermissionSeatClaim`；`src/client/index.tsx` · `syncAcpMode` |
| 锁定 UI | `src/client/session-controls.tsx` · `lockedAgentOf` / `agentBaseHidden` / `agentTagAlive` / `agentTagHaloPresentation` / `AcpComposerAgentTag`；`src/client/agent-tag-chip.ts` · `agentTagVisible` / `agentTagUsageAgent` / `agentTagUsageAvailable` / `agentTagChip`；`src/client/store/usage.ts` · `UsageService` / `usagePollAgents`；`src/client/agent-lock-anim.ts` |
| 视图 | `src/client/acp-view.tsx` · `boundAgentOf` / `acpEmptyCopy` / `diffRows` / `isNewFileDiff` / `historyAwaitsReplay` / `SubagentSection` / `subagentSectionCopy` / `subagentRowsFor` / `subagentFreshness` / `subagentTriggerLabel`；`src/client/context-meter.tsx` · `AcpContextMeter` / `acpMeterUsage` / `contextOccupancy` / `compactTokenCount`；`src/client/index.tsx` · `acp-context-meter` 注册处 |
| tok/s | `src/tps.ts` · `TurnTpsTracker`；`src/bridge/turn-stream.ts` · `TurnStreamController.trackTps` / `finalizeTps`；`src/bridge/turn-watchdog-service.ts` · `TurnWatchdogService.noteSessionBurst`（manager 同名转发）；`src/client/activity-pill.tsx` · `createActivityPillClaim` / `ActivityPillOccupant` / `patchedActivityStats` / `activityBurst`；`src/client/index.tsx` · `activityClaim` 注册处 |
| 子代理面板 | `src/client/subagent-activity.tsx` · `createSubagentCatalogClaim` / `SubagentCatalogOccupant`（ACP 分流）/ `subagentCatalogDiagIsWorthWarn`；`src/client/subagent-panel.tsx` · `OwnSubagentCatalog` / `subagentPanelRows` / `readSubagentCatalogProjection` / `SubagentPanelRowView`；`src/client/subagent-detail.tsx` · `SubagentDetailDialog` / `subagentDetailBlocks` / `subagentDispatchDetail` / `describeSubagentDetailUpdate`；`src/client/subagent-detail-agy.tsx` · `AgyStepStream` / `describeAgyStep`；`src/client/subagent-detail-opencode.tsx` · `OpenCodeStepStream` / `describeOpenCodeStep`；`src/client/acp-tool-presentation.ts` · `classifyAcpTool` / `TOOL_CATEGORY_MAP`；`src/client/acp-view.tsx` · `BlockView`（详情复用 NTR 块渲染）/ `subagentLastActivityLabel`；`src/client/acp-ui.tsx` · `openSubagentDetail` / `closeSubagentDetail`；`src/client/index.tsx` · `createSubagentCatalogDiagSink` / `subagentCatalogClaim` / `acp-subagent-detail` 注册处；`src/bridge/subagent-service.ts` · `SubagentService.registerAdapter` / `trackFactDispatch` / `terminalizeSessionDispatches` / `noteSubagentRecords` / `subagentsFor` / `subagentsDetail`；`src/bridge/subagent-adapter.ts` · `SubagentFactAdapter`；`src/bridge/agy-subagent-detail.ts` · `readAgyChildDetail`；`src/bridge/opencode-db.ts` · `readOpenCodeChildDetail`；`src/bridge/session-registry-service.ts` · `chatSessions`；`src/client/store.ts` · `UiState.subagents` / `subagentDetails`；`src/client/store/subagent-detail.ts` · `loadSubagentDetail` / `foldSubagentDetailFrames`；`src/client/store/subagent.ts` · `subagentToolCallId` / `compactDetailValue` / `boundedDetailEntry`（`subagentToolCallId` 与 `boundedDetailEntry` 是 `src/subagent-records.ts` 同名 / `boundSubagentDetailEntry` 的跨半区手拷贝，等价测试钉在 `tests/acp-view.spec.ts`） |
| 消息动作 | `src/client/branch-action.tsx` · `AcpBranchAction`；`src/client/store/chat-sessions.ts` · `forkChatSession`；`src/client/store/fork.ts` · `forkStateOf`；`src/client/index.tsx` · `setScopeMarker` / `probeHostActionLabels` / `ntr-branch` 注册处；`src/client/acp-ui.tsx` · 隐藏规则与 `.ntr-branch-action` 样式（见 §12） |
| 斜杠 | `src/client/slash-isolation.ts` · `createSlashIsolation` / `slashAcpVerdict` / `commandCandidates` / `skillCandidates`；技能接线 `src/client/index.tsx` · `createSlashIsolation` 的 `skills` / `skillInsertion` 回调；技能状态 `src/client/store/skills.ts` · `skillRowsFor` / `loadAgentSkills` / `skillInsertionFor` / `skillRowsKey`；技能数据 `src/bridge/skills-service.ts` · `SkillsService.agentSkills`（manager 同名委托）；`src/skills-scan.ts` · `scanSkillDirs`；`src/impl.ts` · `skillFlavorOf` / `SKILL_DIRS_BY_FLAVOR` / `GENERIC_SKILL_DIRS` / `parseSkillFrontmatter` / `skillMentionToken` / `formatSkillMentionPrompt` |
