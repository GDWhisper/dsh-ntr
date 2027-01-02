# Changelog

面向用户的版本改动记录，从 0.2.0 起维护。只记每一版留下的确定性净改动；被推翻、回退或只在开发过程中存在过的中间形态不记。条目与 GitHub Release 用同一套话，规则见 [AGENTS.md](./AGENTS.md) 约束 35。

## [0.9.3] - 2027-01-02

本版本完善了 NTR 助理的首次设置与通道切换体验，新增委派名册排序、每智能体配置记忆与 Qoder 每轮积分展示，并修复顾问评审与后台通知的相关问题。

### 新增

- 助理默认使用 DSH 原生模型通道，未配置时显示首次设置引导卡，支持一键选择原生模型或添加 ACP 智能体，并按错误码本地化失败提示、在回复完成后请求通知权限、首次运行折叠高级设置。([5bbb2ed](https://github.com/GDWhisper/dsh-ntr/commit/5bbb2ed))
- 回合尾部展示 Qoder 每轮消耗的积分，与 CodeBuddy 积分并列显示。([beaf1ed](https://github.com/GDWhisper/dsh-ntr/commit/beaf1ed))
- 记住每个智能体上次使用的模型、思考等级、权限模式及额外配置项，切换到该智能体时自动恢复并校验当前可用范围。([4a80a5f](https://github.com/GDWhisper/dsh-ntr/commit/4a80a5f))
- 委派名册支持指针拖拽与上下键调整顺序，排序结果持久保存并标记当前默认智能体。([c3502df](https://github.com/GDWhisper/dsh-ntr/commit/c3502df))
- 原生顾问新增「审阅时携带图片」开关，默认开启。([de9dc16](https://github.com/GDWhisper/dsh-ntr/commit/de9dc16))

### 改进

- 设置页「重载插件」确认改为浮层弹窗，确认后自动刷新页面并恢复设置弹窗。([b02dcb9](https://github.com/GDWhisper/dsh-ntr/commit/b02dcb9))
- 助理通道切换将 DSH 原生模型排在 ACP 智能体之前，选择 ACP 时以信息提示条说明原生通道体验更完整、ACP 智能体更适合作为 worker 或项目负责人。([5bbb2ed](https://github.com/GDWhisper/dsh-ntr/commit/5bbb2ed))

### 修复

- 修复 Pi 子智能体的后台通知与后续回合在无用户输入时唤醒新对话的问题。([3a12881](https://github.com/GDWhisper/dsh-ntr/commit/3a12881))
- 修复助理冷启动读取会话标题时延迟会话列表加载的问题。([a92924f](https://github.com/GDWhisper/dsh-ntr/commit/a92924f))
- 空会话中的任务回执仅保留进行中的任务，已完成任务收拢在活动侧栏中展示。([51ffe55](https://github.com/GDWhisper/dsh-ntr/commit/51ffe55))
- 修复原生顾问在长会话携带多张图片时因请求体积超限导致评审失败的问题。([de9dc16](https://github.com/GDWhisper/dsh-ntr/commit/de9dc16))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.9.2...v0.9.3

---

This release improves the NTR assistant first-run setup and channel switching, adds delegation roster ordering, per-agent composer memory and Qoder per-turn credits, and fixes advisor review and background notification issues.

### Added

- Default the NTR assistant to the DSH native model channel and show a first-run setup card with one-click native model picks or ACP agent guidance, localized failure messages, notification permission requested after a completed reply, and collapsed advanced settings on first run. ([5bbb2ed](https://github.com/GDWhisper/dsh-ntr/commit/5bbb2ed))
- Show Qoder per-turn credits in the turn tail, alongside CodeBuddy credits. ([beaf1ed](https://github.com/GDWhisper/dsh-ntr/commit/beaf1ed))
- Remember each agent's last model, reasoning level, permission mode and extra configurations, restoring and validating them against the current catalog when switching to that agent. ([4a80a5f](https://github.com/GDWhisper/dsh-ntr/commit/4a80a5f))
- Support pointer drag and Up/Down keys to reorder the delegation roster, persist the order, and mark the effective default agent. ([c3502df](https://github.com/GDWhisper/dsh-ntr/commit/c3502df))
- Add an "Include images in reviews" switch for the native advisor, enabled by default. ([de9dc16](https://github.com/GDWhisper/dsh-ntr/commit/de9dc16))

### Improved

- Show the Reload plugin confirmation as a popover above the trigger; confirming reloads the page and restores the settings dialog. ([b02dcb9](https://github.com/GDWhisper/dsh-ntr/commit/b02dcb9))
- List the DSH native model before ACP agents in the assistant channel switch, and show an informational tip when ACP is selected noting that the native channel offers the fuller experience while ACP agents are best suited as workers or project leads. ([5bbb2ed](https://github.com/GDWhisper/dsh-ntr/commit/5bbb2ed))

### Fixed

- Prevent Pi background notifications and follow-up turns from starting a new chat without user input. ([3a12881](https://github.com/GDWhisper/dsh-ntr/commit/3a12881))
- Prevent cold session-title reads from delaying assistant session list updates. ([a92924f](https://github.com/GDWhisper/dsh-ntr/commit/a92924f))
- Show only in-flight task receipts in empty conversations, with settled tasks kept in the activity sidebar. ([51ffe55](https://github.com/GDWhisper/dsh-ntr/commit/51ffe55))
- Fix native advisor review failures caused by request size limits on long sessions with many images. ([de9dc16](https://github.com/GDWhisper/dsh-ntr/commit/de9dc16))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.9.2...v0.9.3

---

## [0.9.2] - 2027-01-01

本版本扩展了 NTR 助理的动态侧栏与桌面通知，并修复权限档与思考等级的判定问题。

### 新增

- 助理「动态」抽屉改为实时活动侧栏：按时间线展示任务派发、跟进、确认、完成、通知、自动摘要与记忆更新，支持按类型筛选、搜索与按天分组；顶部显示滚动自动摘要的正文、覆盖回合数与更新时间；任务卡显示耗时、原始请求、角色 / 模型 / 通道信息、未读高亮与完成通知状态，可直接停止运行中的任务、给任务会话发消息或请助理跟进；同时展示助理当前执行的动作、排队中的任务通知、上下文占用与压缩标记，全量会话视图按父会话归组子会话。([1d6b2eb](https://github.com/GDWhisper/dsh-ntr/commit/1d6b2eb))
- 助理回复完成后可发送系统桌面通知，提供开关、触发时机（每条回复 / 窗口失焦时（默认）/ 隐藏窗口时）、权限状态，并支持点击通知打开助理面板。([5dd22db](https://github.com/GDWhisper/dsh-ntr/commit/5dd22db))

### 修复

- 修复首轮前思考等级在部分模型上被误判为不可用的问题：校验改为与模型菜单一致，按界面显示的模型判定。([04d5a17](https://github.com/GDWhisper/dsh-ntr/commit/04d5a17))
- 修复豆包 CLI 等仅在会话模式中公布权限档的智能体只提供默认权限的问题：agent 默认权限、子智能体默认权限与首条消息前的权限选择器现在包含会话实际提供的全部权限档。([cc795b6](https://github.com/GDWhisper/dsh-ntr/commit/cc795b6))
- 修复悬浮球快捷窗口中的助理回复字号偏小的问题，与主面板正文保持一致。([9d145fb](https://github.com/GDWhisper/dsh-ntr/commit/9d145fb))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.9.1...v0.9.2

---

This release expands the NTR assistant activity sidebar and desktop notifications, and fixes permission mode and reasoning level handling.

### Added

- Turn the assistant activity drawer into a live activity sidebar: a timeline of task dispatch, follow-up, confirmation, completion, notices, auto-summaries and memory updates, with kind filters, search and day grouping; the top section shows the rolling auto-compaction summary text with its covered turns and update time; task cards show elapsed time, the original request, role/model/channel metadata, unread highlights and the completion-notice state, and can stop a running task, message a task session or ask the assistant to follow up; the sidebar also shows the assistant's current action, queued task notices, context occupancy and compaction flags, and groups delegated child sessions under their parent in the all-sessions view. ([1d6b2eb](https://github.com/GDWhisper/dsh-ntr/commit/1d6b2eb))
- Send a system desktop notification when the NTR assistant finishes a reply, with an enable switch, trigger modes (every reply, unfocused by default, hidden), permission state, and click-to-open panel behavior. ([5dd22db](https://github.com/GDWhisper/dsh-ntr/commit/5dd22db))

### Fixed

- Fix pre-first-turn reasoning levels being rejected for models that publish them: validation now uses the model displayed in the composer, consistent with the model menu. ([04d5a17](https://github.com/GDWhisper/dsh-ntr/commit/04d5a17))
- Fix agents that publish their permission modes only as session modes (such as Doubao CLI) offering only the default permission: the agent default, subagent defaults and the pre-first-message permission picker now include every mode the session provides. ([cc795b6](https://github.com/GDWhisper/dsh-ntr/commit/cc795b6))
- Fix the smaller text size of assistant replies in the floating-orb quick window, matching the main panel body size. ([9d145fb](https://github.com/GDWhisper/dsh-ntr/commit/9d145fb))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.9.1...v0.9.2

---

## [0.9.1] - 2027-01-01

本版本完善了豆包智能体的登录与计费信息展示，并优化设置页、上下文配置与助理任务派发的体验。

### 新增

- 回合尾部显示 CodeBuddy 免费模型节省的等效额度，与付费额度并列展示。([af10fe0](https://github.com/GDWhisper/dsh-ntr/commit/af10fe0))
- 豆包 CLI 支持在登录面板内扫码登录，直接展示可扫描的二维码并在完成后记录登录状态。([0251cbb](https://github.com/GDWhisper/dsh-ntr/commit/0251cbb))
- 上下文占用卡片新增上下文窗口滑块，可在卡片内直接切换窗口档位，并与「高级」菜单中的对应配置保持同步。([e652a02](https://github.com/GDWhisper/dsh-ntr/commit/e652a02))
- 豆包模型列表显示各模型的计费倍率标签（如 0.47x、限时优惠），并在授权、刷新用量或刷新模型目录后更新。([732b451](https://github.com/GDWhisper/dsh-ntr/commit/732b451))
- 助理派发不属于任何项目的任务时，默认使用自动创建的内置「NTR 通用」工作区；设置页提供内置通用目录、先询问、自定义项目三种路由方式，通用工作区不参与项目记忆。([6b6a6af](https://github.com/GDWhisper/dsh-ntr/commit/6b6a6af))
- 设置页底部新增「重载插件」按钮，可在不重启 DSH 的情况下重新加载插件；点击前会确认断开 ACP 智能体进程并放弃未保存编辑，运行中的回合或安装中的插件会提示稍后重试，不支持热重载的宿主会提示需要重启 DSH。([294b357](https://github.com/GDWhisper/dsh-ntr/commit/294b357))

### 改进

- 将 NTR 助理标记为 Beta，并移除子智能体的测试版徽标。([c6fd55c](https://github.com/GDWhisper/dsh-ntr/commit/c6fd55c))

### 修复

- 修复助理在派发任务完成后收不到完成通知的问题：助理忙碌时通知排队或并入下一条用户消息，查看助理界面时自动清除未读结果。([df7b7c5](https://github.com/GDWhisper/dsh-ntr/commit/df7b7c5))
- 修复回合中切换思考等级后被过期的会话列表响应回退的问题。([7022371](https://github.com/GDWhisper/dsh-ntr/commit/7022371))
- 修复会话未提供的配置项仍显示为可用控件的问题：上下文窗口滑块与「高级」菜单跟随当前会话实际提供的配置项，写入被拒绝时显示原因并保留实际生效值。([1b65928](https://github.com/GDWhisper/dsh-ntr/commit/1b65928))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.9.0...v0.9.1

---

This release improves Doubao sign-in and billing display and refines settings, context configuration, and assistant task dispatch workflows.

### Added

- Show the equivalent credits saved by CodeBuddy free models in the turn tail, alongside paid credits. ([af10fe0](https://github.com/GDWhisper/dsh-ntr/commit/af10fe0))
- Support QR sign-in inside the Doubao CLI login panel, displaying a scannable QR code and recording the login on success. ([0251cbb](https://github.com/GDWhisper/dsh-ntr/commit/0251cbb))
- Add a context window slider to the context occupancy card for switching window stops directly, kept in sync with the Advanced menu entry. ([e652a02](https://github.com/GDWhisper/dsh-ntr/commit/e652a02))
- Show per-model billing rate tags (such as 0.47x or limited-time offers) in the Doubao model list, refreshed on authorization, usage refresh, or model catalog refresh. ([732b451](https://github.com/GDWhisper/dsh-ntr/commit/732b451))
- Route assistant dispatches that belong to no project to a built-in "NTR 通用" general workspace created on demand; settings offer the built-in general directory, ask first, or a custom project, and the general workspace is excluded from project memory. ([6b6a6af](https://github.com/GDWhisper/dsh-ntr/commit/6b6a6af))
- Add a Reload plugin button to the settings footer that reloads the plugin without restarting DSH; it confirms before disconnecting ACP agent processes and discarding unsaved edits, asks to retry while a turn is running or an install is in progress, and notes that a DSH restart is required without the hot reloader. ([294b357](https://github.com/GDWhisper/dsh-ntr/commit/294b357))

### Improved

- Mark the NTR assistant as Beta and remove the beta badge from subagents. ([c6fd55c](https://github.com/GDWhisper/dsh-ntr/commit/c6fd55c))

### Fixed

- Deliver completion notices for settled assistant dispatches to the assistant model, queueing while busy or folding into the next user prompt, and clear unread results automatically when the assistant surface is viewed. ([df7b7c5](https://github.com/GDWhisper/dsh-ntr/commit/df7b7c5))
- Keep a mid-turn thinking-level switch from being reverted by stale session list responses. ([7022371](https://github.com/GDWhisper/dsh-ntr/commit/7022371))
- Gate config controls on the options the session actually publishes so unavailable axes are not shown as dead controls, with the agent's reason shown on rejected writes and the effective value retained. ([1b65928](https://github.com/GDWhisper/dsh-ntr/commit/1b65928))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.9.0...v0.9.1

## [0.9.0] - 2026-12-31

本版本新增 NTR Assistant 个人助理，扩展豆包与 Qoder 智能体支持、会话管理能力与 ACP v2 适配范围。

### 新增

- 新增 NTR Assistant 个人助理：提供侧栏入口、会话式面板与浮动球，支持 Markdown 渲染、消息操作、斜杠命令提示、粘性滚动、自定义名称与极简单色标志，并在对话中展示推理过程、错误详情、提示与图片媒体。([c7db57c](https://github.com/GDWhisper/dsh-ntr/commit/c7db57c))
- 助理支持派发项目任务并跟踪运行状态，可向 ACP 智能体与 DSH 原生会话派发任务，并通过隔离 MCP 读取工作区、会话摘要与最近回合，在界面内处理审批与表单提问。([670bddd](https://github.com/GDWhisper/dsh-ntr/commit/670bddd))
- 助理新增 DSH 原生模型通道，与 ACP 通道并存，可按任务选择通道、模型与思考等级，并统计原生用量。([dbf39a0](https://github.com/GDWhisper/dsh-ntr/commit/dbf39a0))
- 助理派发名册支持项目负责人角色，每个角色可配置主备执行者，ACP 智能体与 DSH 原生会话均可担任，并支持从子智能体委派配置导入。([6eb1c8a](https://github.com/GDWhisper/dsh-ntr/commit/6eb1c8a))
- 助理输入框支持文件选择、拖拽与粘贴附件，并支持仅附件发送。([620e491](https://github.com/GDWhisper/dsh-ntr/commit/620e491))
- 助理支持对已有任务会话继续发送后续消息，并为非派发会话提供审批门禁。([d65a520](https://github.com/GDWhisper/dsh-ntr/commit/d65a520))
- 新增双层 Markdown 记忆：全局用户画像与按工作区隔离的项目记忆，支持自动提取、设置页编辑与容量上限。([8d62809](https://github.com/GDWhisper/dsh-ntr/commit/8d62809))
- 助理原生通道支持双水位上下文压缩、暖缓存影子摘要与冷唤醒。([7c603f9](https://github.com/GDWhisper/dsh-ntr/commit/7c603f9))
- 助理启动与切换模型通道时探测并持久化原生模型的上下文窗口。([3ddb276](https://github.com/GDWhisper/dsh-ntr/commit/3ddb276))
- 助理原生通道的默认上下文软上限提升至 128k，并提供 64k 至 1m 的快捷预设。([684b0e3](https://github.com/GDWhisper/dsh-ntr/commit/684b0e3))
- 助理会话摘要支持按需读取最近回合摘录，并保留首轮与近期回合。([486dc9c](https://github.com/GDWhisper/dsh-ntr/commit/486dc9c))
- 新增豆包 CLI 预设，自动规避其 MCP 限制并锁定不支持的委派与按需顾问开关，登录引导指向命令行登录。([221e198](https://github.com/GDWhisper/dsh-ntr/commit/221e198))
- 豆包智能体支持图片输入，经本地临时文件与内置 Read 工具完成多模态读取。([2d09bf8](https://github.com/GDWhisper/dsh-ntr/commit/2d09bf8))
- 新增豆包网页会话额度卡：支持浏览器授权或粘贴 Cookie 获取套餐窗口、赠额与到期信息，并展示额度明细与最早到期赠额。([41fe918](https://github.com/GDWhisper/dsh-ntr/commit/41fe918))
- 豆包额度卡显示每日签到状态，并在可签到时提供安全的浏览器签到。([600564b](https://github.com/GDWhisper/dsh-ntr/commit/600564b))
- 新增 qoder-acp 预设与 ACP v2 适配器，支持 Qoder 子智能体的记录与详情查看。([a1b9dee](https://github.com/GDWhisper/dsh-ntr/commit/a1b9dee))
- 未显式标记版本的智能体在协商到 ACP v2 时自动切换并重连。([3836578](https://github.com/GDWhisper/dsh-ntr/commit/3836578))
- 新增 qoder-cn-acp 预设，并接入 ACP v2 额度与状态数据，在输入框标签与用量卡中展示。([d2588e2](https://github.com/GDWhisper/dsh-ntr/commit/d2588e2))
- 新增 Pi 子智能体追踪：识别运行状态、提供会话详情并送达延迟完成通知。([3ba3ac8](https://github.com/GDWhisper/dsh-ntr/commit/3ba3ac8))
- Pi 预设支持一键安装 Pi 本体与 pi-acp 适配器。([ae1200e](https://github.com/GDWhisper/dsh-ntr/commit/ae1200e))
- 会话管理新增批量选择与删除、排序与时间筛选、孤儿会话筛选、全部目录扫描、磁盘占用与首条消息预览、关联 DSH 会话跳转与一键归档。([cee2615](https://github.com/GDWhisper/dsh-ntr/commit/cee2615))

### 改进

- 对话与助理界面跟随宿主的字体与代码字号设置。([04ffb79](https://github.com/GDWhisper/dsh-ntr/commit/04ffb79))
- 目录探测同步读取可见模型的思考等级，并在设置页显示同步数量。([dde9a25](https://github.com/GDWhisper/dsh-ntr/commit/dde9a25))
- 思考等级按推理强度排序，未知等级保持原有声明顺序。([d025351](https://github.com/GDWhisper/dsh-ntr/commit/d025351))
- 设置页页脚改为 GitHub 链接与反馈对话框，反馈内容可预填到仓库的 issue 表单，诊断信息移入日志页签。([980b589](https://github.com/GDWhisper/dsh-ntr/commit/980b589))
- 溢出的顶级设置页签折叠为「更多」菜单，并保持当前页签高亮。([1172e9e](https://github.com/GDWhisper/dsh-ntr/commit/1172e9e))
- NTR 设置页支持展开为宽视图并返回，保留当前页签与宿主面板状态。([63cf608](https://github.com/GDWhisper/dsh-ntr/commit/63cf608))
- 设置页模型列表标题显示已选模型数量，搜索时同时显示筛选结果与已选数量。([3561178](https://github.com/GDWhisper/dsh-ntr/commit/3561178))
- 统一设置页的模型、思考等级、下拉选择与开关控件，同名 ACP 模型变体保留描述信息。([927bfd1](https://github.com/GDWhisper/dsh-ntr/commit/927bfd1))
- 会话管理的列出与刷新操作移入提示卡片，读屏播报范围收窄到变化的提示行。([dabc95d](https://github.com/GDWhisper/dsh-ntr/commit/dabc95d))
- qoder 模型列表隐藏系统来源段并右对齐倍率。([3d235f2](https://github.com/GDWhisper/dsh-ntr/commit/3d235f2))
- Qoder 与 Antigravity 用量卡的分组与额度标签完成本地化。([375bbcc](https://github.com/GDWhisper/dsh-ntr/commit/375bbcc))
- 用量卡弱化小数部分与已用/剩余前后缀的显示。([a693b9f](https://github.com/GDWhisper/dsh-ntr/commit/a693b9f))
- ACP 助理从休眠唤醒时即时显示占位消息与活动状态。([7e48ee2](https://github.com/GDWhisper/dsh-ntr/commit/7e48ee2))

### 修复

- 修复模型名较长时思考等级说明不可见的问题。([84411b1](https://github.com/GDWhisper/dsh-ntr/commit/84411b1))
- 修复仅重复表达思考等级的会话模式出现在模式选择器中的问题。([fb3c5d3](https://github.com/GDWhisper/dsh-ntr/commit/fb3c5d3))
- 修复 Pi 思考等级名称带有额外前缀的问题。([230e382](https://github.com/GDWhisper/dsh-ntr/commit/230e382))
- 修复切换会话后待答问题卡片的表单草稿与分页位置丢失的问题。([f79818f](https://github.com/GDWhisper/dsh-ntr/commit/f79818f))
- 修复切换智能体或选择后过期会话列表响应覆盖新选择的问题。([cd000d4](https://github.com/GDWhisper/dsh-ntr/commit/cd000d4))
- 修复 CodeBuddy 结构化问题卡片操作按钮分行显示的问题，分页与提交取消归并到同一操作栏。([4835416](https://github.com/GDWhisper/dsh-ntr/commit/4835416))
- 兼容 DSH 0.4.0：会话停止、工作区目录解析与 /file 命令来源同时支持 0.3.0 与 0.4.0 宿主。([0a06dcf](https://github.com/GDWhisper/dsh-ntr/commit/0a06dcf))
- 修复 ACP LLM 适配器缺少图片请求目标导致图片路由报错的问题。([4678e3e](https://github.com/GDWhisper/dsh-ntr/commit/4678e3e))
- 修复插件重载活动缺少会话标题时标签为空的问题。([0575a29](https://github.com/GDWhisper/dsh-ntr/commit/0575a29))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.9...v0.9.0

---

This release adds the NTR Assistant surface, broadens Doubao and Qoder agent support, and expands session management and ACP v2 compatibility.

### Added

- Add the NTR Assistant: a sidebar entry, conversation-first panel, and floating orb with Markdown rendering, message actions, slash command hints, sticky scroll, optional custom name, and a minimal monochrome logo, displaying reasoning, error details, notices, and image media in the conversation. ([c7db57c](https://github.com/GDWhisper/dsh-ntr/commit/c7db57c))
- The assistant dispatches project tasks and tracks their run status across ACP agents and DSH native sessions, reads workspaces, session summaries, and recent turns through an isolated MCP, and handles approvals and form elicitations inline. ([670bddd](https://github.com/GDWhisper/dsh-ntr/commit/670bddd))
- Add a DSH native model channel for the assistant alongside ACP, with per-task selection of channel, model, and thinking level and native usage accounting. ([dbf39a0](https://github.com/GDWhisper/dsh-ntr/commit/dbf39a0))
- Support project-lead roles in the assistant dispatch roster, each with a primary and optional backup assignee drawn from ACP agents and DSH native sessions, and allow importing from subagent delegation defaults. ([6eb1c8a](https://github.com/GDWhisper/dsh-ntr/commit/6eb1c8a))
- Support file picking, drag-and-drop, and pasted attachments in the assistant composer, including attachment-only sends. ([620e491](https://github.com/GDWhisper/dsh-ntr/commit/620e491))
- Allow follow-up messages to existing task sessions with an approval gate for non-dispatched sessions. ([d65a520](https://github.com/GDWhisper/dsh-ntr/commit/d65a520))
- Add two-layer Markdown memory with a global user profile and per-workspace project memory, including automatic extraction, settings editing, and size limits. ([8d62809](https://github.com/GDWhisper/dsh-ntr/commit/8d62809))
- Add dual-watermark compaction, warm-cache shadow summaries, and cold wake to the assistant native channel. ([7c603f9](https://github.com/GDWhisper/dsh-ntr/commit/7c603f9))
- Probe and persist the native model context window when the assistant starts or switches model channels. ([3ddb276](https://github.com/GDWhisper/dsh-ntr/commit/3ddb276))
- Raise the assistant native channel default context soft cap to 128k and add quick presets from 64k to 1m. ([684b0e3](https://github.com/GDWhisper/dsh-ntr/commit/684b0e3))
- Allow assistant session summaries to include bounded recent turn excerpts while keeping the first and latest turns. ([486dc9c](https://github.com/GDWhisper/dsh-ntr/commit/486dc9c))
- Add the Doubao CLI preset with automatic MCP guardrails, locked unsupported delegation and on-demand advisor switches, and CLI login guidance. ([221e198](https://github.com/GDWhisper/dsh-ntr/commit/221e198))
- Support image input for Doubao agents through a local temporary file and its built-in Read tool. ([2d09bf8](https://github.com/GDWhisper/dsh-ntr/commit/2d09bf8))
- Add a Doubao web-session quota card that reads plan windows, gift quota, and expiry dates after browser authorization or cookie paste, with quota details and the soonest-expiring grant. ([41fe918](https://github.com/GDWhisper/dsh-ntr/commit/41fe918))
- Show daily check-in status on the Doubao quota card and provide safe browser check-in when the account is claimable. ([600564b](https://github.com/GDWhisper/dsh-ntr/commit/600564b))
- Add the qoder-acp preset and an ACP v2 adapter with Qoder subagent records and detail view. ([a1b9dee](https://github.com/GDWhisper/dsh-ntr/commit/a1b9dee))
- Untagged agents switch to and reconnect over ACP v2 when negotiation reports v2. ([3836578](https://github.com/GDWhisper/dsh-ntr/commit/3836578))
- Add the qoder-cn-acp preset and consume ACP v2 quota and status data in composer tags and the usage card. ([d2588e2](https://github.com/GDWhisper/dsh-ntr/commit/d2588e2))
- Track Pi subagents through run status and session transcripts, with session details and late completion notifications. ([3ba3ac8](https://github.com/GDWhisper/dsh-ntr/commit/3ba3ac8))
- Support one-click installation of the Pi CLI and pi-acp adapter from the Pi preset. ([ae1200e](https://github.com/GDWhisper/dsh-ntr/commit/ae1200e))
- Add batch selection and deletion, sorting and age filters, orphan filtering, all-directory scanning, disk size and first-message previews, linked DSH conversation jumps, and one-click archiving to Session management. ([cee2615](https://github.com/GDWhisper/dsh-ntr/commit/cee2615))

### Improved

- Conversation and assistant surfaces follow the host font and code-size settings. ([04ffb79](https://github.com/GDWhisper/dsh-ntr/commit/04ffb79))
- Catalog probes read thought levels for visible models and report the synchronized count in settings. ([dde9a25](https://github.com/GDWhisper/dsh-ntr/commit/dde9a25))
- Thought levels sort by reasoning intensity while unknown levels keep their declared order. ([d025351](https://github.com/GDWhisper/dsh-ntr/commit/d025351))
- Replace the settings footer status line with GitHub and feedback entries; feedback can prefill the repository issue form, and diagnostics move to the Logs tab. ([980b589](https://github.com/GDWhisper/dsh-ntr/commit/980b589))
- Overflowing top-level settings tabs collapse into a More menu while keeping the active tab highlighted. ([1172e9e](https://github.com/GDWhisper/dsh-ntr/commit/1172e9e))
- NTR settings can expand into a wide view and return while preserving the active tab and host panel state. ([63cf608](https://github.com/GDWhisper/dsh-ntr/commit/63cf608))
- The settings model list header shows selected and filtered counts. ([3561178](https://github.com/GDWhisper/dsh-ntr/commit/3561178))
- Unify model, thinking level, select, and switch controls across settings, preserving descriptions for same-name ACP model variants. ([927bfd1](https://github.com/GDWhisper/dsh-ntr/commit/927bfd1))
- Move the Session management list and refresh actions into the prompt card and narrow screen-reader announcements to changing hint text. ([dabc95d](https://github.com/GDWhisper/dsh-ntr/commit/dabc95d))
- Hide the system source segment and right-align multipliers in qoder model labels. ([3d235f2](https://github.com/GDWhisper/dsh-ntr/commit/3d235f2))
- Localize Qoder and Antigravity usage card group and quota labels. ([375bbcc](https://github.com/GDWhisper/dsh-ntr/commit/375bbcc))
- De-emphasize fractional digits and used/remaining affixes in the usage card. ([a693b9f](https://github.com/GDWhisper/dsh-ntr/commit/a693b9f))
- Show live waking feedback and activity state immediately when messaging a hibernated ACP assistant. ([7e48ee2](https://github.com/GDWhisper/dsh-ntr/commit/7e48ee2))

### Fixed

- Keep the effort caption visible when the model name is long. ([84411b1](https://github.com/GDWhisper/dsh-ntr/commit/84411b1))
- Drop session modes that only restate thought_level from the mode selector. ([fb3c5d3](https://github.com/GDWhisper/dsh-ntr/commit/fb3c5d3))
- Remove the extra prefix from Pi thinking level names. ([230e382](https://github.com/GDWhisper/dsh-ntr/commit/230e382))
- Preserve form drafts and page positions on pending question cards across session switches. ([f79818f](https://github.com/GDWhisper/dsh-ntr/commit/f79818f))
- Prevent stale chat-list responses from overwriting a newer agent or choice selection. ([cd000d4](https://github.com/GDWhisper/dsh-ntr/commit/cd000d4))
- Align CodeBuddy structured question actions in a single footer row, with paging on one side and submit/cancel on the other. ([4835416](https://github.com/GDWhisper/dsh-ntr/commit/4835416))
- Support both DSH 0.3.0 and 0.4.0 hosts for session stop, workspace directory resolution, and /file command sources. ([0a06dcf](https://github.com/GDWhisper/dsh-ntr/commit/0a06dcf))
- Implement the missing image request target on the ACP LLM adapter to prevent image route errors. ([4678e3e](https://github.com/GDWhisper/dsh-ntr/commit/4678e3e))
- Fall back to session ids when plugin reload activity labels lack session titles. ([0575a29](https://github.com/GDWhisper/dsh-ntr/commit/0575a29))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.9...v0.9.0

## [0.8.9] - 2026-12-27

这一版集中扩展了设置页的会话管理能力，并顺带改善附件转发与委派配置的选择体验。

### 新增

- **panel**：设置页新增「会话管理」顶级页签，按工作区集中浏览、筛选、搜索与删除原生会话，操作结果内联提示，目录弹层不再溢出设置对话框。([7515d99](https://github.com/GDWhisper/dsh-ntr/commit/7515d99))
- **acp**：agy 与 CodeBuddy 即使不提供 ACP 会话列删能力，也能在会话管理里列出并删除原生会话。([4896d81](https://github.com/GDWhisper/dsh-ntr/commit/4896d81))
- **presets**：Mistral Vibe 预设新增 macOS / Linux 安装脚本。([416311d](https://github.com/GDWhisper/dsh-ntr/commit/416311d))
- **acp**：已归档的原生会话可解绑并删除，删除时还能选择连带删除对应的 DSH 归档会话。([f430193](https://github.com/GDWhisper/dsh-ntr/commit/f430193))
- **mcp**：共享与宿主同步的 MCP 服务器可逐项开关，无需改 JSON、改宿主配置或重启进程。([5b0e44d](https://github.com/GDWhisper/dsh-ntr/commit/5b0e44d))
- **acp**：非图片附件改为混合转发，小的纯文本随消息嵌入，其余以原文件名与本地路径引用传递。([85ffe7f](https://github.com/GDWhisper/dsh-ntr/commit/85ffe7f))

### 改进

- **acp**：会话菜单里的「释放 ACP 进程」与「归档会话」合并到菜单底部并配 NTR 图标。([07fab5f](https://github.com/GDWhisper/dsh-ntr/commit/07fab5f))
- **panel**：设置页内边距、字号与控件密度与宿主设置页对齐，窄窗口标签栏保持单行。([de76e10](https://github.com/GDWhisper/dsh-ntr/commit/de76e10))
- **panel**：子智能体委派默认设置的模型选择器支持按名称、描述或 ID 搜索。([20735c0](https://github.com/GDWhisper/dsh-ntr/commit/20735c0))

### 修复

- **bridge**：CodeBuddy 刷新模型目录时等待远端模型更新到达后再定稿，列表不再出现不完整或旧模型。([c632acd](https://github.com/GDWhisper/dsh-ntr/commit/c632acd))
- **acp**：AGY 模型目录在降级应答时不再被清空，未知模型键报错附带恢复提示。([2a53d11](https://github.com/GDWhisper/dsh-ntr/commit/2a53d11))
- **panel**：折叠的子智能体委派卡片头也显示过期的模型、思考等级与权限标记。([7d2d903](https://github.com/GDWhisper/dsh-ntr/commit/7d2d903))
- **acp**：NTR 模式下输入框「+」菜单保留宿主的附件选择入口。([2f52861](https://github.com/GDWhisper/dsh-ntr/commit/2f52861))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.8...v0.8.9

---

This patch focuses on expanding session management in settings, alongside smoother attachment forwarding and delegation configuration.

### Added

- **panel**: a dedicated Session management tab gathers native session browsing, filtering, search, and deletion with inline action feedback, and its directory picker stays inside the settings dialog. ([7515d99](https://github.com/GDWhisper/dsh-ntr/commit/7515d99))
- **acp**: agy and CodeBuddy can list and delete native sessions even without ACP session listing or deletion support. ([4896d81](https://github.com/GDWhisper/dsh-ntr/commit/4896d81))
- **presets**: Mistral Vibe now ships a macOS/Linux install script. ([416311d](https://github.com/GDWhisper/dsh-ntr/commit/416311d))
- **acp**: archived native sessions can be unlinked and deleted, with an option to also delete the corresponding archived DSH conversations. ([f430193](https://github.com/GDWhisper/dsh-ntr/commit/f430193))
- **mcp**: individual plugin-shared and host-synced MCP servers can be toggled without editing JSON, changing host configuration, or restarting agent processes. ([5b0e44d](https://github.com/GDWhisper/dsh-ntr/commit/5b0e44d))
- **acp**: non-image attachments use a hybrid strategy — small text files travel inline and the rest are passed as references with the original filename and local path. ([85ffe7f](https://github.com/GDWhisper/dsh-ntr/commit/85ffe7f))

### Improved

- **acp**: the session menu groups Release ACP process with Archive conversation in its pinned footer and marks the release action with the NTR glyph. ([07fab5f](https://github.com/GDWhisper/dsh-ntr/commit/07fab5f))
- **panel**: settings padding, type scale, and control density align with the host settings pages, and narrow tab bars stay on a single line. ([de76e10](https://github.com/GDWhisper/dsh-ntr/commit/de76e10))
- **panel**: the model picker under subagent delegation defaults supports searching by name, description, or raw id. ([20735c0](https://github.com/GDWhisper/dsh-ntr/commit/20735c0))

### Fixed

- **bridge**: CodeBuddy catalog refreshes wait for the remote model update to arrive before settling, so the list no longer shows incomplete or stale models. ([c632acd](https://github.com/GDWhisper/dsh-ntr/commit/c632acd))
- **acp**: degraded AGY catalog answers no longer clear the learned model catalog, and unknown model key errors include a recovery hint. ([2a53d11](https://github.com/GDWhisper/dsh-ntr/commit/2a53d11))
- **panel**: collapsed subagent delegation card headers now show stale model, effort, and permission markers. ([7d2d903](https://github.com/GDWhisper/dsh-ntr/commit/7d2d903))
- **acp**: NTR mode keeps the host file-attachment entry in the composer's + menu. ([2f52861](https://github.com/GDWhisper/dsh-ntr/commit/2f52861))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.8...v0.8.9

---

## [0.8.8] - 2026-12-25

这一版给会话分支补上了历史交接与分级回退，并在 NTR 轮次末尾显示积分消耗。

### 新增

- **acp**：会话分支覆盖更早的历史轮次、不支持原生分支的 agent、已停放会话与原生分支失败的场景，分支后可先换 agent 再发首条消息，并带一次性历史交接提示。([6b117db](https://github.com/GDWhisper/dsh-ntr/commit/6b117db))
- **acp**：NTR 会话的轮次末尾显示本轮积分消耗。([ef103c5](https://github.com/GDWhisper/dsh-ntr/commit/ef103c5))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.7...v0.8.8

---

This patch adds tiered fallback with carried history to session branching and shows per-turn credits on NTR turn tails.

### Added

- **acp**: session branching now covers earlier historical turns, agents without native fork support, parked sessions, and native fork failures, with a one-shot handoff banner and the option to switch agents before the first message. ([6b117db](https://github.com/GDWhisper/dsh-ntr/commit/6b117db))
- **acp**: NTR conversation turn tails now show per-turn credit consumption. ([ef103c5](https://github.com/GDWhisper/dsh-ntr/commit/ef103c5))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.7...v0.8.8

---

## [0.8.7] - 2026-12-24

这一版适配了 DSH 0.4 宿主的多目录工作区授权，并统一了权限命名、顾问可见范围与会话标题前缀，同时修好了模型探测、分支按钮与 agy 会话失效提示。

### 新增

- **acp**：会话标题前缀改为「关闭 / 智能体简称 / NTR」三档，默认显示智能体简称（如 CB、AGY、Claude），可按智能体自定义简称与逐条恢复。([bec2ed9](https://github.com/GDWhisper/dsh-ntr/commit/bec2ed9))
- **advisor**：可勾选哪些智能体模式出现在按需顾问里，未勾选的模式不再出现在工具清单、对话控件与审查浮层。([34a3ad9](https://github.com/GDWhisper/dsh-ntr/commit/34a3ad9))

### 改进

- **host**：兼容 DSH 0.4，ACP 文件读写与委派改走宿主授权的全部工作区目录，同时继续支持 0.2.2 与 0.3.0。([ddb24a1](https://github.com/GDWhisper/dsh-ntr/commit/ddb24a1))
- **panel**：外观、审批时限与顾问相关设置各自收进独立分组卡片，窄窗口下不再挤成一行；插件重载后不再残留旧样式。([be60c08](https://github.com/GDWhisper/dsh-ntr/commit/be60c08))
- **panel**：智能体自己定义的模式统一称为「权限」（默认权限、智能体权限、委派默认的权限一栏）。([fcad912](https://github.com/GDWhisper/dsh-ntr/commit/fcad912))

### 修复

- **client**：一轮结束后分支按钮立即恢复可用，宿主动画更新后也不再误判为非末条消息。([212f07c](https://github.com/GDWhisper/dsh-ntr/commit/212f07c))
- **panel**：委派默认设置里的「获取目录 / 刷新目录」与目录更新时间移到模型一栏的表头。([067a3a8](https://github.com/GDWhisper/dsh-ntr/commit/067a3a8))
- **bridge**：CodeBuddy 探测模型目录时等迟到的目录更新播完再定稿，刷新结果不再显示不完整的列表。([1f24827](https://github.com/GDWhisper/dsh-ntr/commit/1f24827))
- **acp**：agy 提示登录失效时说明该会话的 ACP 进程可能需要释放后再试，不再只报一句鉴权失败。([b04b309](https://github.com/GDWhisper/dsh-ntr/commit/b04b309))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.6...v0.8.7

---

This patch adapts the plugin to DSH 0.4 multi-root workspaces and unifies permission naming, advisor visibility, and session title prefixes, while fixing model probing, the branch button, and agy session hints.

### Added

- **acp**: session title prefixes now offer off / agent short name / NTR, defaulting to agent short names (CB, AGY, Claude), with per-agent short names and per-row reset. ([bec2ed9](https://github.com/GDWhisper/dsh-ntr/commit/bec2ed9))
- **advisor**: choose which agent modes the on-demand advisor can use; unchecked modes drop out of the tool list, composer control, and review overlay. ([34a3ad9](https://github.com/GDWhisper/dsh-ntr/commit/34a3ad9))

### Improved

- **host**: works with DSH 0.4, routing ACP file access and delegation through every workspace root the host authorizes while still supporting 0.2.2 and 0.3.0. ([ddb24a1](https://github.com/GDWhisper/dsh-ntr/commit/ddb24a1))
- **panel**: appearance, approval deadlines, and advisor settings each sit in their own grouped card instead of bunching up in narrow layouts, and a plugin reload no longer leaves stale styles behind. ([be60c08](https://github.com/GDWhisper/dsh-ntr/commit/be60c08))
- **panel**: the agent's own mode is now called permission everywhere (Default Permission, agent permission control, and the delegation defaults axis). ([fcad912](https://github.com/GDWhisper/dsh-ntr/commit/fcad912))

### Fixed

- **client**: the branch button turns usable again as soon as a turn ends and no longer stays disabled when the host updates the turn tail. ([212f07c](https://github.com/GDWhisper/dsh-ntr/commit/212f07c))
- **panel**: the fetch/refresh catalog button and catalog age moved into the model field header under delegation defaults. ([067a3a8](https://github.com/GDWhisper/dsh-ntr/commit/067a3a8))
- **bridge**: CodeBuddy catalog probes wait for late catalog updates before settling so a refresh no longer shows a partial model list. ([1f24827](https://github.com/GDWhisper/dsh-ntr/commit/1f24827))
- **acp**: agy auth expiry now points at releasing that session's ACP process before retrying instead of reporting a bare authentication failure. ([b04b309](https://github.com/GDWhisper/dsh-ntr/commit/b04b309))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.6...v0.8.7
## [0.8.6] - 2026-12-22

这一版新增了智能体原生会话管理入口，并修正了按需顾问与委派工具的可见性和说明。

### 新增

- **acp**：每个已配置智能体新增「原生会话」页签，可按工作区查看并分页浏览智能体自己保存的会话，确认后可删除未被活动会话、顾问或现有 DSH 对话引用的记录。([1ed08fe](https://github.com/GDWhisper/dsh-ntr/commit/1ed08fe))

### 改进

- **ui**：子智能体设置页「对话内 ACP 委派」说明明确写出注入的 MCP 服务名 `dsh-acp-subagents` 及所含工具，并加粗强调调用其他智能体作为 worker。([32d1171](https://github.com/GDWhisper/dsh-ntr/commit/32d1171))

### 修复

- **advisor**：会话级顾问开关关闭时不再向 ACP 智能体暴露按需顾问工具，避免工具说明与实际状态矛盾。([8be85a8](https://github.com/GDWhisper/dsh-ntr/commit/8be85a8))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.5...v0.8.6

---

This patch introduces agent-native session management in settings and aligns tool visibility and descriptions for on-demand advisor and chat delegation.

### Added

- **acp**: added a Native sessions tab for each configured agent to browse saved agent-side sessions by workspace and delete ones not referenced by live sessions, advisor checkpoints, or existing DSH conversations after confirmation. ([1ed08fe](https://github.com/GDWhisper/dsh-ntr/commit/1ed08fe))

### Improved

- **ui**: clarified the In-chat ACP delegation section in Subagent settings to name the injected `dsh-acp-subagents` MCP server and its five tools, emphasizing worker delegation. ([32d1171](https://github.com/GDWhisper/dsh-ntr/commit/32d1171))

### Fixed

- **advisor**: stopped listing the on-demand advisor MCP tool when the conversation switch is off so tool descriptions stay consistent with session state. ([8be85a8](https://github.com/GDWhisper/dsh-ntr/commit/8be85a8))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.5...v0.8.6

## [0.8.5] - 2026-12-22

这一版统一焕新了 NTR 品牌标识，并优化了窄屏输入栏下顾问控件的显示空间。

### 新增

- **panel**：设置页标题旁加入 36×36 三色流转动态品牌标识（右上菱形随节拍转动，尊重系统减弱动态效果偏好）。([c4e653f](https://github.com/GDWhisper/dsh-ntr/commit/c4e653f))

### 改进

- **advisor**：窄输入框下顾问控件自动收起为图标按钮，避免挤占工具栏，未配置时保留琥珀色状态圆点提示。([5230e4f](https://github.com/GDWhisper/dsh-ntr/commit/5230e4f))
- **icon**：统一焕新插件图标与设置页侧栏导航图标为更饱满的开放壳框 N 造型。([af69af4](https://github.com/GDWhisper/dsh-ntr/commit/af69af4))
- **ui**：无图标且未识别品牌的自定义 agent 锁定挂牌改为前置单色 NTR 图标，不再显示 `NTR · ` 文字前缀。([1966f59](https://github.com/GDWhisper/dsh-ntr/commit/1966f59))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.4...v0.8.5

---

This patch refreshes the NTR brand mark across plugin surfaces and improves advisor control fit in narrow composers.

### Added

- **panel**: added an animated 36×36 three-color brand mark beside the settings heading, with a gently turning diamond core synchronized to the color cycle and respecting reduced-motion preferences. ([c4e653f](https://github.com/GDWhisper/dsh-ntr/commit/c4e653f))

### Improved

- **advisor**: collapsed the composer advisor control to a compact icon button in narrow bars to avoid toolbar overflow, preserving the amber dot when unconfigured. ([5230e4f](https://github.com/GDWhisper/dsh-ntr/commit/5230e4f))
- **icon**: refreshed the plugin card icon and settings sidebar glyph with fuller open-frame N proportions. ([af69af4](https://github.com/GDWhisper/dsh-ntr/commit/af69af4))
- **ui**: replaced the legacy `NTR · ` text prefix on iconless custom agent locked nameplates with the monochrome NTR logo. ([1966f59](https://github.com/GDWhisper/dsh-ntr/commit/1966f59))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.4...v0.8.5

## [0.8.4] - 2026-12-21

这一版为插件更新加上带任务占用保护的页面刷新提示，为 NTR 欢迎页带来可切换的智能体图标背景特效，并修好了 agy 子智能体经 send_message 重新唤醒后状态不更新的问题。

### 新增

- **update**：插件更新成功后，右下角会出现页面刷新提示，没有进行中的任务时倒计时结束自动刷新；有正在运行或等待的会话任务、未发送的附件、未保存的输入或打开的对话框时会先等待，可稍后刷新，也可确认风险后强制刷新；首次从旧版升级同样能检测到更新，开发热重载不会触发。([0c55669](https://github.com/GDWhisper/dsh-ntr/commit/0c55669))
- **ui**：NTR 欢迎页背景可换成本次所选智能体的图标特效，提供粒子、极光与星座连线三种样式，可在「NTR 设置 → 对话外观」中切换或关闭（恢复原生鲸鱼），并调节大小、密度与动态幅度。([60a3e41](https://github.com/GDWhisper/dsh-ntr/commit/60a3e41))

### 修复

- **agy**：用 agy 原生的 send_message 让已完成的子智能体继续工作时，子智能体清单会把它重新标为运行中并继续累计进度直到结束；重启宿主后仍保持正确状态。([4d36213](https://github.com/GDWhisper/dsh-ntr/commit/4d36213))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.3...v0.8.4

---

This patch adds a guarded page reload prompt after plugin updates, a switchable agent-icon backdrop for the NTR welcome screen, and fixes agy subagent rows staying completed when a run is reopened by send_message.

### Added

- **update**: after a plugin update succeeds, a reload prompt appears in the bottom-right corner and refreshes automatically when the countdown ends and nothing is active; it waits while sessions have running or waiting tasks, or while unsent attachments, editable input or open dialogs are present, and lets you reload later or force a reload after confirming the risks; the prompt also detects the first upgrade from an older client and stays silent on development hot reloads. ([0c55669](https://github.com/GDWhisper/dsh-ntr/commit/0c55669))
- **ui**: the NTR welcome screen backdrop can now render the selected agent's icon as particles, aurora or a constellation mesh, with switches in NTR Settings → Appearance to pick a style or turn it off (restoring the native whale) and to tune size, density and motion amplitude. ([60a3e41](https://github.com/GDWhisper/dsh-ntr/commit/60a3e41))

### Fixed

- **agy**: when agy's native send_message re-enters a completed subagent, the subagent list marks it running again and keeps counting progress until it finishes; the state also survives a host restart. ([4d36213](https://github.com/GDWhisper/dsh-ntr/commit/4d36213))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.3...v0.8.4

## [0.8.3] - 2026-12-20

这一版新增了 Phanthy Code 预设与自定义智能体图标，并统一了品牌图标的显示。

### 新增

- **acp**：新增 Phanthy Code（`phanthy-codeo acp`）预设，Windows 下启动时自动连接 PhanthyWork 桌面端本地代理（未运行时静默拉起并等待就绪），也支持通过环境变量关闭或保留自定义直连地址。([1506266](https://github.com/GDWhisper/dsh-ntr/commit/1506266))
- **ui**：智能体设置支持配置自定义图标（图片链接或拖拽 / 选择本地图片），已锁定会话的输入框铭牌会在名称旁显示自定义图标或品牌图标，图片加载失败时自动回退。([4ac1fa2](https://github.com/GDWhisper/dsh-ntr/commit/4ac1fa2))

### 改进

- **ui**：Codex、Kiro 与 OpenCode 在输入框中的单色图标与设置页彩色图标保持同一套轮廓。([2c82354](https://github.com/GDWhisper/dsh-ntr/commit/2c82354))

### 贡献者

- [@yang11235](https://github.com/yang11235)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.2...v0.8.3

---

This patch adds the Phanthy Code preset and custom agent icons, and unifies brand icon rendering across surfaces.

### Added

- **acp**: added the Phanthy Code (`phanthy-codeo acp`) preset; on Windows it automatically connects to the PhanthyWork desktop local proxy (starting the app silently in the tray if needed) and can be disabled or overridden with a direct endpoint via environment variables. ([1506266](https://github.com/GDWhisper/dsh-ntr/commit/1506266))
- **ui**: agent settings now accept a custom icon from an image URL or by dropping/picking a local image; the locked composer nameplate shows the custom icon or recognised brand mark beside the agent name and falls back automatically if the image fails to load. ([4ac1fa2](https://github.com/GDWhisper/dsh-ntr/commit/4ac1fa2))

### Improved

- **ui**: Codex, Kiro, and OpenCode monochrome glyphs in the composer now share the same contours as their colored settings avatars. ([2c82354](https://github.com/GDWhisper/dsh-ntr/commit/2c82354))

### Contributors

- [@yang11235](https://github.com/yang11235)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.2...v0.8.3

## [0.8.2] - 2026-12-20

这一版让 ACP 顾问在多次审阅之间复用同一个隐藏会话，并在宿主重启后接着原会话继续，同时修好了 agy 并发派发时子智能体清单的状态错乱。

### 改进

- **advisor**：ACP 顾问为每个被审会话只保留一个隐藏会话，后续审阅只发送新增的对话、工作区改动与本轮说明；锚点失效、压缩、预算超限或顾问配置变化时按全量快照重建。([ce4331c](https://github.com/GDWhisper/dsh-ntr/commit/ce4331c))
- **advisor**：ACP 顾问会话会记进插件状态目录，宿主重启后仍能接着原来的会话继续审阅；记录里只存摘要，不存对话原文。([0e2e7fd](https://github.com/GDWhisper/dsh-ntr/commit/0e2e7fd))

### 修复

- **agy**：并发派出多个子智能体时，创建步骤按完成时间与派发配对，清单不会再出现四个子智能体都在运行、却显示成两个运行两个等待的错乱。([420f5ef](https://github.com/GDWhisper/dsh-ntr/commit/420f5ef))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.1...v0.8.2

---

This patch lets ACP advisor reviews reuse one hidden session per conversation and carry on with the same session after the host restarts, and fixes the agy subagent list going wrong when several children are dispatched at once.

### Improved

- **advisor**: ACP advisor keeps a single hidden session per reviewed conversation, and later reviews send only new messages, workspace changes and the round's note; a changed anchor, compaction, an exhausted budget or a settings change rebuilds from a full snapshot. ([ce4331c](https://github.com/GDWhisper/dsh-ntr/commit/ce4331c))
- **advisor**: ACP advisor sessions are recorded in the plugin state directory, so reviews continue on the same session after a host restart; the record keeps digests only, never transcript text. ([0e2e7fd](https://github.com/GDWhisper/dsh-ntr/commit/0e2e7fd))

### Fixed

- **agy**: when several subagents are dispatched at once, creation steps pair with their dispatches by completion time, so the list no longer shows two running and two waiting while all four children are live. ([420f5ef](https://github.com/GDWhisper/dsh-ntr/commit/420f5ef))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.1...v0.8.2

## [0.8.1] - 2026-12-19

这一版补齐了 DSH 0.3.0 的剩余适配，让 CodeBuddy 的权限与配置文案跟随界面语言，并把顾问的审阅提示收回到所属会话。

### 改进

- **ui**：插件管理器里显示三环彩虹图标和显示名「DSH NTR」；包名与插件 id 不变。([5453a26](https://github.com/GDWhisper/dsh-ntr/commit/5453a26))
- **acp**：CodeBuddy 的审批选项、权限卡片、模式与配置项标签会按 DSH 界面语言显示对应文案，未知程序仍保留原始文本；模式菜单里也会显示每个模式的说明。([58c7332](https://github.com/GDWhisper/dsh-ntr/commit/58c7332)) ([#49](https://github.com/GDWhisper/dsh-ntr/issues/49))
- **advisor**：顾问审阅进行中时，页头的顾问入口会亮起一圈流动光晕，审阅结束即停；开启「减少动态效果」时只显示静态边框。([530e7d7](https://github.com/GDWhisper/dsh-ntr/commit/530e7d7))

### 修复

- **acp**：宿主 MCP 同步会读取 DSH 0.3.0 的 `dsh-mcp-manager/server` 挂载行，并把需要宿主 OAuth 授权的服务器标为不可同步，不再把无法使用的服务器传给 ACP agent。([1c25f15](https://github.com/GDWhisper/dsh-ntr/commit/1c25f15))
- **acp**：消息操作按钮的隐藏与探测覆盖宿主全部 8 种界面语言，日语、西班牙语等界面下不会再露出宿主自带的分支与点赞按钮。([1c25f15](https://github.com/GDWhisper/dsh-ntr/commit/1c25f15))
- **advisor**：审阅进行中的提示卡只出现在发起审阅的会话右上角，不再跟着切到其他会话或主面板；同时进行的多个审阅互不干扰。([74baa23](https://github.com/GDWhisper/dsh-ntr/commit/74baa23))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.8.0...v0.8.1

---


This patch finishes the DSH 0.3.0 compatibility work: CodeBuddy's permission and config labels follow the UI language, and advisor review cues stay with the conversation that owns them.

### Improved

- **ui**: the plugin manager now shows the triple-ring rainbow icon and the display name "DSH NTR"; the package name and plugin ids are unchanged. ([5453a26](https://github.com/GDWhisper/dsh-ntr/commit/5453a26))
- **acp**: CodeBuddy permission options, permission cards, mode and config labels now follow the DSH UI language; unknown programs keep the original text, and mode descriptions appear in the mode menu. ([58c7332](https://github.com/GDWhisper/dsh-ntr/commit/58c7332)) ([#49](https://github.com/GDWhisper/dsh-ntr/issues/49))
- **advisor**: while an advisor review is running, the advisor entry in the session header shows a travelling border glow that stops when the review ends; with reduced motion it is a static border. ([530e7d7](https://github.com/GDWhisper/dsh-ntr/commit/530e7d7))

### Fixed

- **acp**: host MCP sync now reads DSH 0.3.0's `dsh-mcp-manager/server` loader rows and marks host OAuth servers as not syncable, so unusable servers are no longer passed to ACP agents. ([1c25f15](https://github.com/GDWhisper/dsh-ntr/commit/1c25f15))
- **acp**: hiding and probing host message-action buttons now covers all eight host UI languages, so the host's own branch and like buttons no longer show in Japanese, Spanish and other locales. ([1c25f15](https://github.com/GDWhisper/dsh-ntr/commit/1c25f15))
- **advisor**: the reviewing card now appears only at the top-right corner of the conversation that owns the review instead of following you to other conversations or the main panel; concurrent reviews no longer interfere with one another. ([74baa23](https://github.com/GDWhisper/dsh-ntr/commit/74baa23))

## [0.8.0] - 2026-12-18

这一版为原生与 NTR 会话带来顾问（Advisor）模式：可以请原生模型或 ACP agent 按需或在固定节奏上审阅对话，并查看每次审阅的经过与结果。

### 新增

- **advisor**：原生会话可以请一个顾问来审查自己：每隔设定数量的模型步或交付前自动审阅，只有发现问题时才把建议注回主对话；设置页新增「顾问」页签，可配默认状态、审阅节奏、介入门槛、单回合上限和模型 / 推理强度兜底。([a14bffe](https://github.com/GDWhisper/dsh-ntr/commit/a14bffe))
- **advisor**：原生会话的顾问也可选 ACP agent，审阅在对应工作区的隐藏临时会话里进行，支持按 agent 与模型排列的兜底链，并会标出审阅期间工作区是否被改动。([fdf2106](https://github.com/GDWhisper/dsh-ntr/commit/fdf2106))
- **advisor**：NTR 会话也能用顾问：每完成设定数量的工具调用后自动审阅，发现问题的建议并入下一次发送而不丢失 ACP 会话上下文；正常回合结束后才到的建议会再开一轮，用户输入或停止会取消它。([95490b4](https://github.com/GDWhisper/dsh-ntr/commit/95490b4))
- **advisor**：NTR 会话的顾问也能选 ACP agent，审阅在该 agent 的隐藏临时会话中运行，与原生模型通道共用兜底链和锁定。([f4d0784](https://github.com/GDWhisper/dsh-ntr/commit/f4d0784))
- **advisor**：顾问默认采用按需询问模式：主模型在需要时调用零参数的 `advisor` 工具，原生会话走宿主工具、NTR 会话走内置 MCP；顾问的回答直接作为工具结果返回，失败只回中性提示，不会打断主回合。自动审查模式仍可在设置里切换。([ead8298](https://github.com/GDWhisper/dsh-ntr/commit/ead8298))
- **advisor**：会话顾问卡片为顾问模型提供思考等级菜单（悬停、键盘或触摸长按展开），选中的等级只覆盖本会话，可恢复为跟随全局默认。([813ca48](https://github.com/GDWhisper/dsh-ntr/commit/813ca48))

### 改进

- **acp**：添加智能体更简单了：第一步的卡片只显示名称与安装状态，启动命令移入第二步，需要先安装时才出现「下一步」；已安装的预设可以直接「添加」或「编辑」，保存后到达完成页，按实际观察到的状态显示登录情况并提供「登录」入口，不再默认把所有人带进登录步骤。([b800895](https://github.com/GDWhisper/dsh-ntr/commit/b800895))
- **ui**：顾问的模型与兜底选择器都有了常驻搜索框，按供应商 / agent 分组，搜索也匹配组名；未选项固定在底部，回车不会误清空选择。([e1f45aa](https://github.com/GDWhisper/dsh-ntr/commit/e1f45aa)) ([b3f7b0d](https://github.com/GDWhisper/dsh-ntr/commit/b3f7b0d))
- **ui**：输入框新增会话顾问入口，点开是一张锚定卡片，显示本会话的开关、当前通道与模型摘要，并能直达设置页；原生与 NTR 会话共用这一入口，多合一选择器里重复的顾问格已移除。([63e4971](https://github.com/GDWhisper/dsh-ntr/commit/63e4971))
- **advisor**：审阅记录可逐条查看一次审阅的触发方式、实际通道、耗时与投递去向，并新增「测试顾问」；可单独停止一次审阅而不影响主任务，回合结束后才到的建议要确认，格式不符合约定的顾问回答按失败处理、不再注入。([2bd8a2c](https://github.com/GDWhisper/dsh-ntr/commit/2bd8a2c))
- **advisor**：整理顾问的会话控件与模式切换：会话开关和顾问模型选择互不覆盖，在会话卡片里就能切换全局的「按需询问 / 自动审查」模式；卡片改用与宿主一致的扁平样式和滑动开关，输入框控件的字号、间距与圆角对齐原生选择器，审阅活动移到会话页顶看板。([4d57b99](https://github.com/GDWhisper/dsh-ntr/commit/4d57b99)) ([948f2d2](https://github.com/GDWhisper/dsh-ntr/commit/948f2d2)) ([813ca48](https://github.com/GDWhisper/dsh-ntr/commit/813ca48)) ([2bb62f8](https://github.com/GDWhisper/dsh-ntr/commit/2bb62f8))
- **advisor**：顾问的模型选择器、收起后的按钮和卡片摘要都显示模型目录给出的描述（例如 credit 消耗倍率），搜索也能匹配描述；摘要统一显示成「模型名 · 描述」，描述为空时不会留下多余的分隔符。([5c6aec0](https://github.com/GDWhisper/dsh-ntr/commit/5c6aec0)) ([9a19a8e](https://github.com/GDWhisper/dsh-ntr/commit/9a19a8e))
- **advisor**：设置页的顾问卡片、会话顾问卡片标题与子智能体设置标题挂了 BETA 标记；悬停、聚焦或点击会说明该功能仍处测试阶段，不保证稳定性。([821a87b](https://github.com/GDWhisper/dsh-ntr/commit/821a87b))
- **advisor**：顶部审阅记录默认只显示列表，点开某条才展开原来的双栏详情，再点或「收起」回到列表并把焦点还回该行；顶部改为审阅与介入次数，耗时按毫秒 / 秒 / 分钟显示。([7f3dc4d](https://github.com/GDWhisper/dsh-ntr/commit/7f3dc4d))
- **advisor**：默认的自动审阅间隔现为每 15 个模型步、20 次已完成的工具调用（约 1.3 次调用对应一步）；默认模式仍是按需询问，已保存的选择不受影响。([430550f](https://github.com/GDWhisper/dsh-ntr/commit/430550f))

### 修复

- **ui**：从尚未配置的顾问打开设置时直接落在「顾问」页签；从其他入口打开仍保留默认的 Agents 页签，关闭对话框后清除该跳转请求。([0ef5657](https://github.com/GDWhisper/dsh-ntr/commit/0ef5657))
- **advisor**：全局顾问开关关闭时，会话内不会再显示成已开启，并会把人引到 NTR 设置；会话开关写入失败时改存插件状态文件，分叉会话通过父会话的表头继承这一选择。([93779c6](https://github.com/GDWhisper/dsh-ntr/commit/93779c6))
- **ui**：启动程序已不存在（被卸载或不在 PATH）的智能体在选择器里保留但置灰，悬停会解释原因并提示去 NTR 设置；检测改为看每个 agent 自己的启动命令，工作正常的自定义包装命令不会再被误报，缺失时也不能靠预置同名程序蒙混过关。([c84d831](https://github.com/GDWhisper/dsh-ntr/commit/c84d831))
- **advisor**：宿主目录完整读取后已下架的模型会在设置与会话顾问卡片里标成失效；已选值保留，不会自动换模型。目录没读全时不作这个判断。([83fa96a](https://github.com/GDWhisper/dsh-ntr/commit/83fa96a))
- **acp**：强制委派指引档现在通过智能体自己的工具代理调用 `restrict` / `get`，不会再因 receiver 丢失抛错，也不会让原生委派工具漏掉遮蔽。([a5ec098](https://github.com/GDWhisper/dsh-ntr/commit/a5ec098))
- **advisor**：顾问日志与活动记录会带上缓存读取 / 写入 token；相邻的流式正文与思考片段合并后再渲染，未提交的 NTR 尾段与已提交的文字一致。([d9cb9ff](https://github.com/GDWhisper/dsh-ntr/commit/d9cb9ff))
- **acp**：实时流挂到宿主 WebServer 的 exact 路由，不再经过 `/api` 前缀的请求瀑布，修好了桌面版更新时可能等 10 秒并报 `desktop update: task inspection timed out` 的问题；路径已被占用时回落到旧路由，并在日志里说明。([98a19cf](https://github.com/GDWhisper/dsh-ntr/commit/98a19cf))
- **acp**：释放提示按当前界面语言重写宿主给出的英文原因（中文界面不再出现英文诊断），英文界面保持宿主原文，未知诊断照旧原样显示。([6d640c3](https://github.com/GDWhisper/dsh-ntr/commit/6d640c3))
- **acp**：在 DSH 0.1.7-rc.2 上打开本地 NTR 子会话时，模型与访问模式控件恢复正常，不会再把子会话当作旧式可寻址子代理而退回宿主原生选择器。([8c3e9fd](https://github.com/GDWhisper/dsh-ntr/commit/8c3e9fd))
- **acp**：释放提示不再显示过时的「宿主正在关闭」一行（原因仍保留在诊断日志里），其余本地化文案照常显示。([4972586](https://github.com/GDWhisper/dsh-ntr/commit/4972586))
- **advisor**：从未开启过顾问的会话不再显示「顾问 · 关闭 · 0 次审阅」的顶部卡片；开启过再关掉的会话仍保留该卡片与审阅次数，重新开启又会显示。([a6cf3ad](https://github.com/GDWhisper/dsh-ntr/commit/a6cf3ad))
- **advisor**：改写顾问设置与会话卡片的文案，让限制、兜底条件、审阅节奏和投递结果与运行时的实际行为一致，不用懂内部名称也能看懂；固定的投递失败原因按当前语言翻译，未知的后端错误原样保留。([0919691](https://github.com/GDWhisper/dsh-ntr/commit/0919691))
- **advisor**：严格介入的六种情况收进「六种情况」的悬浮 / 聚焦 / 点击提示，设置行只留一行说明；Esc 会先关掉打开的提示或选择器，再关设置对话框。([64cfd03](https://github.com/GDWhisper/dsh-ntr/commit/64cfd03))
- **advisor**：切换顾问通道、ACP agent 或模型时，如果目标模型不支持原先选的思考等级，会自动清掉这个覆盖（会话回落到全局默认，全局设置回落到模型默认），并与并发的等级写入互不覆盖。([e3aa8e0](https://github.com/GDWhisper/dsh-ntr/commit/e3aa8e0))
- **settings**：「进程管理」现在会列出固定了自己释放窗口的智能体，并给出「跟随此处设置」按钮一键清除该覆盖——无需重启，运行中的进程立刻按全局窗口重新计时；新增的轻量 RPC 严格落盘，旧表单也不会把已清除的窗口写回来。([6abea46](https://github.com/GDWhisper/dsh-ntr/commit/6abea46))
- **advisor**：按需顾问的系统提示词指引移到最前区（紧跟身份与 persona 之后），并补回完整的咨询说明以及完成时的视口、动效检查指引，主模型更容易在动手前和完成时想起咨询。([5765625](https://github.com/GDWhisper/dsh-ntr/commit/5765625))
- **advisor**：顾问模型的思考等级级联菜单在右侧空间不足时会翻到左边并夹在可视视口内，高度不超出可见区域；菜单内容、卡片位置或视口变化时会重新定位。([9f86ec2](https://github.com/GDWhisper/dsh-ntr/commit/9f86ec2))

### 贡献者

- [@yang11235](https://github.com/yang11235)（首次贡献）

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.7.1...v0.8.0

---


This release brings Advisor mode to native and NTR conversations: ask a native model or an ACP agent to review the conversation on demand or on a set cadence, and see what each review did.

### Added

- **advisor**: native conversations can ask an advisor to review them: automatically every set number of model steps or before delivery, injecting advice back only when it finds a problem; a new Advisor settings tab covers the default state, review cadence, intervention threshold, per-turn cap and model / reasoning-effort fallbacks. ([a14bffe](https://github.com/GDWhisper/dsh-ntr/commit/a14bffe))
- **advisor**: a native conversation can also use an ACP agent as its advisor, reviewing in a hidden temporary session in the reviewed workspace with an ordered agent-and-model fallback chain and a flag when the workspace changed during the review. ([fdf2106](https://github.com/GDWhisper/dsh-ntr/commit/fdf2106))
- **advisor**: NTR conversations can use the advisor too: it reviews after every set number of completed tool calls and folds problem advice into the next send without losing the ACP session context; advice arriving after a normal turn end starts one more round, while user input or a stop cancels it. ([95490b4](https://github.com/GDWhisper/dsh-ntr/commit/95490b4))
- **advisor**: NTR conversations can route advisor reviews to an ACP agent in that agent's hidden temporary session, sharing the fallback chain and lock with the native-model channel. ([f4d0784](https://github.com/GDWhisper/dsh-ntr/commit/f4d0784))
- **advisor**: the advisor defaults to the on-demand mode: the main model calls a zero-argument `advisor` tool when it needs to, exposed as a host tool in native conversations and through the built-in MCP server in NTR ones; the answer comes back as the tool result, failures return only a neutral hint and the main turn is never disrupted. Automatic review remains selectable in settings. ([ead8298](https://github.com/GDWhisper/dsh-ntr/commit/ead8298))
- **advisor**: the conversation advisor card gives the advisor model a reasoning-effort menu (opened by hover, keyboard or touch long-press); the chosen level overrides only this conversation and can be reset to follow the global default. ([813ca48](https://github.com/GDWhisper/dsh-ntr/commit/813ca48))

### Improved

- **acp**: adding an agent is simpler: the first-step card shows only the name and install status, the launch command moves to step two, and Next appears only when something has to be installed first; an installed preset can be added or edited directly, and saving lands on the done page with the observed login state and a Login entry instead of pushing everyone through a login step. ([b800895](https://github.com/GDWhisper/dsh-ntr/commit/b800895))
- **ui**: every advisor model and fallback picker now has an always-on search box, groups options by provider / agent, and matches group names in search; the clearing entry stays pinned at the bottom so Enter cannot clear the selection by accident. ([e1f45aa](https://github.com/GDWhisper/dsh-ntr/commit/e1f45aa)) ([b3f7b0d](https://github.com/GDWhisper/dsh-ntr/commit/b3f7b0d))
- **ui**: the composer gains a session advisor entry that opens an anchored card showing the conversation's switch, current channel and model summary, with a shortcut to settings; native and NTR conversations share the entry, and the duplicate advisor cell in the multi-in-one selector is removed. ([63e4971](https://github.com/GDWhisper/dsh-ntr/commit/63e4971))
- **advisor**: review records now show each review's trigger, actual channel, duration and delivery outcome, and settings gains a Test advisor action; a single review can be stopped without touching the main task, advice arriving after a turn ends needs confirmation, and a malformed advisor reply counts as a failure and is no longer injected. ([2bd8a2c](https://github.com/GDWhisper/dsh-ntr/commit/2bd8a2c))
- **advisor**: advisor conversation controls and mode switching were reorganised: the conversation switch and advisor model choice no longer overwrite each other, and the conversation card can switch the global On demand / Automatic review mode; cards use the host's flat look and sliding switches, the composer control matches native selectors in type scale, gap and radius, and review activity moves to the session header panel. ([4d57b99](https://github.com/GDWhisper/dsh-ntr/commit/4d57b99)) ([948f2d2](https://github.com/GDWhisper/dsh-ntr/commit/948f2d2)) ([813ca48](https://github.com/GDWhisper/dsh-ntr/commit/813ca48)) ([2bb62f8](https://github.com/GDWhisper/dsh-ntr/commit/2bb62f8))
- **advisor**: advisor model pickers, the collapsed trigger and the card summary all show the description the model catalog provides (for example its credit multiplier), and search matches it too; the summary consistently reads "name · description" and an empty description leaves no dangling separator. ([5c6aec0](https://github.com/GDWhisper/dsh-ntr/commit/5c6aec0)) ([9a19a8e](https://github.com/GDWhisper/dsh-ntr/commit/9a19a8e))
- **advisor**: the settings advisor card, the conversation advisor card title and the subagent settings heading carry a BETA badge; hover, focus or tap explains that the feature is in beta and stability is not guaranteed. ([821a87b](https://github.com/GDWhisper/dsh-ntr/commit/821a87b))
- **advisor**: the header review list shows summaries by default; clicking a record expands the former two-pane detail, and clicking it again or Collapse returns to the list with focus back on the row; the header now shows review and intervention counts and formats durations in milliseconds / seconds / minutes. ([7f3dc4d](https://github.com/GDWhisper/dsh-ntr/commit/7f3dc4d))
- **advisor**: the default automatic review cadence is now every 15 model steps and 20 completed tool calls (about 1.3 calls per step); the default mode stays on demand and saved choices are unchanged. ([430550f](https://github.com/GDWhisper/dsh-ntr/commit/430550f))

### Fixed

- **ui**: opening settings from an unconfigured advisor lands directly on the Advisor tab; other entries keep the default Agents tab, and closing the dialog clears the requested page. ([0ef5657](https://github.com/GDWhisper/dsh-ntr/commit/0ef5657))
- **advisor**: with the global advisor switch off, a conversation no longer appears enabled and points to NTR settings instead; when the cross-package record write is refused, the session switch persists in a plugin state file, and forks inherit it from the parent session header. ([93779c6](https://github.com/GDWhisper/dsh-ntr/commit/93779c6))
- **ui**: an agent whose launch program is missing (uninstalled or off PATH) stays in the picker but is greyed out with a hover explanation and a pointer to NTR settings; detection now checks each agent's own command, so a working custom wrapper is not misreported and a missing custom command cannot hide behind a preset binary. ([c84d831](https://github.com/GDWhisper/dsh-ntr/commit/c84d831))
- **advisor**: a native model the host no longer offers is marked stale in settings and the conversation advisor card once the catalog has been read completely; the saved choice is kept and never auto-replaced, while incomplete catalog reads leave it unflagged. ([83fa96a](https://github.com/GDWhisper/dsh-ntr/commit/83fa96a))
- **acp**: the force delegation-guidance tier now calls `restrict` / `get` through the agent's own tools proxy, so it no longer throws over a lost receiver or leaves native delegation tools unmasked. ([a5ec098](https://github.com/GDWhisper/dsh-ntr/commit/a5ec098))
- **advisor**: advisor logs and activity now include cache-read and cache-write tokens; adjacent streamed text and reasoning chunks are merged before rendering so the uncommitted NTR tail matches the committed text. ([d9cb9ff](https://github.com/GDWhisper/dsh-ntr/commit/d9cb9ff))
- **acp**: the live stream now mounts on the host WebServer's exact route instead of the `/api` prefix request waterfall, fixing desktop updates that could stall for 10 seconds and fail with `desktop update: task inspection timed out`; if the path is taken it falls back to the old route and says so in the log. ([98a19cf](https://github.com/GDWhisper/dsh-ntr/commit/98a19cf))
- **acp**: the released-process banner now renders the host's English release reasons in the current UI language (the English UI keeps the host text; unknown diagnostics still pass through). ([6d640c3](https://github.com/GDWhisper/dsh-ntr/commit/6d640c3))
- **acp**: opening a local NTR child session on DSH 0.1.7-rc.2 restores its NTR model and access-mode controls instead of falling back to the native selectors; child rows are now judged by their own preset rather than the old addressed-subagent route. ([8c3e9fd](https://github.com/GDWhisper/dsh-ntr/commit/8c3e9fd))
- **acp**: the released-process banner no longer shows the stale "host is shutting down" line (the diagnostic stays in the logs); the rest of the localized copy remains. ([4972586](https://github.com/GDWhisper/dsh-ntr/commit/4972586))
- **advisor**: a conversation that never enabled the advisor no longer shows the header card as "Advisor · Off · 0 reviews"; one that was enabled and then switched off keeps the card and its review count, and enabling it brings the card back. ([a6cf3ad](https://github.com/GDWhisper/dsh-ntr/commit/a6cf3ad))
- **advisor**: advisor settings and conversation card copy were rewritten so limits, fallback rules, cadence and delivery outcomes match what actually happens without internal jargon; fixed delivery failure reasons are translated while unknown backend errors pass through. ([0919691](https://github.com/GDWhisper/dsh-ntr/commit/0919691))
- **advisor**: the six strict-mode intervention cases now sit in the Six situations hover / focus / tap help so the settings row stays one line; Escape closes an open help card or picker before the settings dialog. ([64cfd03](https://github.com/GDWhisper/dsh-ntr/commit/64cfd03))
- **advisor**: switching the advisor channel, ACP agent or model clears a reasoning effort the target model does not offer (the conversation falls back to the global default, global settings to the model default) without clobbering concurrent effort writes. ([e3aa8e0](https://github.com/GDWhisper/dsh-ntr/commit/e3aa8e0))
- **settings**: the Processes card now flags agents that pin their own idle-release window and lists each one with a Follow this setting button that clears the override without restarting; running processes re-arm on the global window at once, the new lightweight RPC persists strictly, and an old agent form cannot write the cleared window back. ([6abea46](https://github.com/GDWhisper/dsh-ntr/commit/6abea46))
- **advisor**: the on-demand advisor guidance moves to the very first prompt region (right after the identity and persona prefix) and restores the full consultation guidance plus the completion-time viewport and motion checks, so the main model is more likely to consult before and after substantive work. ([5765625](https://github.com/GDWhisper/dsh-ntr/commit/5765625))
- **advisor**: the reasoning-effort cascade for the advisor model now flips left when the right side is short and stays clamped inside the visual viewport, capping its height to the visible area and re-placing when the menu, card or viewport changes. ([9f86ec2](https://github.com/GDWhisper/dsh-ntr/commit/9f86ec2))

### Contributors

- [@yang11235](https://github.com/yang11235) (first contribution)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.7.1...v0.8.0

## [0.7.1] - 2026-12-14

这一版把 agent 进程的手动释放放进会话菜单，并让设置页与输入框里的智能体带上各自的品牌标识。

### 新增

- **ui**：添加向导、agent 列表与子智能体默认值的页头改用各家的品牌图标，认不出的自定义 agent 仍显示两字母缩写。([e90bbda](https://github.com/GDWhisper/dsh-ntr/commit/e90bbda))
- **ui**：输入框的 agent 选择器为其余预设也画上了各自的图标。([e90bbda](https://github.com/GDWhisper/dsh-ntr/commit/e90bbda))
- **acp**：有活动 ACP 会话的对话，会话菜单里多了「释放 ACP 进程」，不必等空闲超时就能停掉背后的 agent 进程，释放横幅标成「手动释放」，下一条消息自动恢复；agent 还在跑回合、等审批或提问、有后台任务，或它不支持恢复会话时不会释放，并说明原因。([c9ec56c](https://github.com/GDWhisper/dsh-ntr/commit/c9ec56c))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.7.0...v0.7.1

---

This release puts a manual release of the agent process into the session menu, and gives every agent its own brand mark in settings and in the composer.

### Added

- **ui**: the add-agent wizard, agent rows and the subagent defaults header now draw each tool's brand mark; unrecognized custom agents keep their two-letter initials. ([e90bbda](https://github.com/GDWhisper/dsh-ntr/commit/e90bbda))
- **ui**: the composer's agent selector now shows its own mark for the remaining presets too. ([e90bbda](https://github.com/GDWhisper/dsh-ntr/commit/e90bbda))
- **acp**: a conversation with a live ACP session offers "Release ACP process" in its session menu, which parks the agent process without waiting out the idle timer — the banner reads "Released manually" and your next message resumes it; an agent that is still running a turn, waiting on an approval or question, doing background work, or cannot reload sessions is refused with the reason. ([c9ec56c](https://github.com/GDWhisper/dsh-ntr/commit/c9ec56c))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.7.0...v0.7.1

## [0.7.0] - 2026-12-13

这一版把「把一个 agent 装进来、登进去」补成完整的路径：预设能直接装、登录状态看得见、登录也能退出，并适配 DSH 0.3.0 宿主。

### 新增

- **ui**：输入框的上下文占用环可以点开成一张卡片，显示占用百分比与 agent 上报的 used / size 用量，并按宿主用量卡的方向展开。([33714f8](https://github.com/GDWhisper/dsh-ntr/commit/33714f8)) ([f712c53](https://github.com/GDWhisper/dsh-ntr/commit/f712c53))
- **acp**：CodeBuddy 的多题提问一页一题翻页作答，每题还能填自己的答案——单选时替换已选项、多选时并入已选项，并且必须显式提交；提问卡也能折成一行，折叠不会提交。([d13c768](https://github.com/GDWhisper/dsh-ntr/commit/d13c768)) ([2a5deb5](https://github.com/GDWhisper/dsh-ntr/commit/2a5deb5))
- **acp**：输入框上方新增计划清单卡，把 Antigravity 的步骤更新和各 agent 自己的待办 / 计划工具调用画成同一份进度清单。([33f196b](https://github.com/GDWhisper/dsh-ntr/commit/33f196b))
- **presets**：内置预设从 13 个增加到 24 个，Gemini CLI、GitHub Copilot、Cline、Kilo Code、Kimi Code、GLM Agent、Auggie、Goose、JetBrains Junie、Devin、Mistral Vibe 都可以一键配置；Grok Build 的启动命令改为它自己的 `grok agent stdio`。([eb1e573](https://github.com/GDWhisper/dsh-ntr/commit/eb1e573))
- **presets**：没装在本机的 agent 行上直接给安装入口——宿主按这个平台解析出确切命令行，先给你看再执行，跑完重新检测，失败时说明原因；没有实测过官方安装方式的预设不给按钮。([b1c0539](https://github.com/GDWhisper/dsh-ntr/commit/b1c0539)) ([3f152c3](https://github.com/GDWhisper/dsh-ntr/commit/3f152c3)) ([69e24a7](https://github.com/GDWhisper/dsh-ntr/commit/69e24a7))
- **acp**：agent 登录有了引导：进入登录页才读取它声明的登录方式，命令行登录在可见的终端窗口里执行，API-key 类方法只告诉你环境变量名；因鉴权被拒而结束的回合会说明 agent 未登录，并给出一张可以直接登录的卡片。([a82320e](https://github.com/GDWhisper/dsh-ntr/commit/a82320e))
- **acp**：登录状态徽标按证据显示——完成过的登录，或跑完一轮却没有被要求登录，算已登录；被拒或登录失败算未登录；没有证据就不显示。你手工在终端里登录过的 qoder、opencode、CodeBuddy 也能认出来。([4465d41](https://github.com/GDWhisper/dsh-ntr/commit/4465d41)) ([2d11f0c](https://github.com/GDWhisper/dsh-ntr/commit/2d11f0c)) ([e87530b](https://github.com/GDWhisper/dsh-ntr/commit/e87530b)) ([50c1314](https://github.com/GDWhisper/dsh-ntr/commit/50c1314))
- **acp**：可以真的退出登录——声明了 ACP logout 的走它，有实测 CLI 命令的在可见窗口里执行再复检，校验不过不清状态；没有可验证路径的 agent 不出现这个入口。([af2838c](https://github.com/GDWhisper/dsh-ntr/commit/af2838c))
- **panel**：添加 agent 变成三步向导——先按安装状态分组的画廊里挑一个（已安装 / 未安装 / 手动安装），再一键完成安装、重新检测与保存，最后一步是登录。([cac122b](https://github.com/GDWhisper/dsh-ntr/commit/cac122b))
- **acp**：在 DSH 0.3.0 上，后台派出的 agent 也会出现在 Session 面板里，带实时状态、耗时与只读详情。([dd42b9a](https://github.com/GDWhisper/dsh-ntr/commit/dd42b9a))

### 改进

- **acp**：登录面在设置页「管理」里的「登录」页签，进入即读取登录方式。([c390215](https://github.com/GDWhisper/dsh-ntr/commit/c390215))
- **acp**：CodeBuddy 的国内版与国际版登录方式分开呈现，默认跟随 agent 实际所在的版本，另一版折进「其他版本」并写明后果。([69f3f3e](https://github.com/GDWhisper/dsh-ntr/commit/69f3f3e)) ([a9a2970](https://github.com/GDWhisper/dsh-ntr/commit/a9a2970))
- **acp**：登录方式的名称、说明与按钮由插件自己按中英文措辞，实测过的程序（agy、opencode、Qoder 国内版、CodeBuddy）各有自己的行文，CodeBuddy 的四种方式显示中文名。([3ae3cb0](https://github.com/GDWhisper/dsh-ntr/commit/3ae3cb0))
- **delegate**：委派指引的增强 / 强制两档也作用于 ACP agent 自己的 delegate_task；设置页写明它同时影响两个方向，以及强制档在那一边的边界。([12ab2ac](https://github.com/GDWhisper/dsh-ntr/commit/12ab2ac))

### 修复

- **acp**：输入框的模型座位与它弹出的卡片显示同一个思考等级，新对话的起始模型与等级以宿主实际种下的值为准。([98008e7](https://github.com/GDWhisper/dsh-ntr/commit/98008e7)) ([81c541f](https://github.com/GDWhisper/dsh-ntr/commit/81c541f))
- **acp**：插件热重载后页面自动重连实时流，不再停在失效连接上、丢失权限卡与提问；诊断报告也会列出待处理的权限与提问。([5901292](https://github.com/GDWhisper/dsh-ntr/commit/5901292))
- **acp**：后台 worker 自己的审批不再无声等待——到达即按 agent 的选项代答，并留一条日志说明自动通过了什么。([7f00725](https://github.com/GDWhisper/dsh-ntr/commit/7f00725))
- **acp**：CodeBuddy 与 Qoder 国内版的登录状态，在连接已释放或还没跑过一轮时也能读到。([5aaad50](https://github.com/GDWhisper/dsh-ntr/commit/5aaad50)) ([a9f4cd8](https://github.com/GDWhisper/dsh-ntr/commit/a9f4cd8))
- **acp**：同一个程序的不同定义（改名的预设、另一套账号配置）不再共用一个进程与会话，各走各的。([ec48c52](https://github.com/GDWhisper/dsh-ntr/commit/ec48c52))
- **acp**：在 DSH 0.3.0 上 acp_delegate 恢复可用，工具卡不再显示 UNKNOWN_TOOL，委派工具不再混进 NTR 请求的工具表，等子智能体结算也不会重复唤醒父会话。([dd42b9a](https://github.com/GDWhisper/dsh-ntr/commit/dd42b9a))

### 贡献者

- [@Pheobe-Southwood](https://github.com/Pheobe-Southwood)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.6.1...v0.7.0

---

This release makes adding and signing into an agent one complete path — presets install straight from the card, login state becomes visible and reversible — and adapts the plugin to the DSH 0.3.0 host.

### Added

- **ui**: the composer's context ring opens a card with the occupancy percentage and the agent-reported used / size pair, unfolding in the same direction as the host's own meter. ([33714f8](https://github.com/GDWhisper/dsh-ntr/commit/33714f8)) ([f712c53](https://github.com/GDWhisper/dsh-ntr/commit/f712c53))
- **acp**: CodeBuddy's multi-question asks page one question at a time and accept a typed answer on every one — it replaces the picked label on a single choice, joins the picked labels on a multi-select, and always needs an explicit submit; the card also folds to a single line without submitting. ([d13c768](https://github.com/GDWhisper/dsh-ntr/commit/d13c768)) ([2a5deb5](https://github.com/GDWhisper/dsh-ntr/commit/2a5deb5))
- **acp**: a plan checklist card above the composer turns Antigravity's step updates and each agent's own todo / plan tool calls into one progress list. ([33f196b](https://github.com/GDWhisper/dsh-ntr/commit/33f196b))
- **presets**: the built-in presets grow from 13 to 24 — Gemini CLI, GitHub Copilot, Cline, Kilo Code, Kimi Code, GLM Agent, Auggie, Goose, JetBrains Junie, Devin and Mistral Vibe are one pick each — and Grok Build now starts with its own `grok agent stdio`. ([eb1e573](https://github.com/GDWhisper/dsh-ntr/commit/eb1e573))
- **presets**: an agent that is not installed on this machine gets an install entry on its row — the host resolves the exact command for this platform, shows it before running it, re-detects afterwards, and says why a run failed; a preset without a measured official install gets no button. ([b1c0539](https://github.com/GDWhisper/dsh-ntr/commit/b1c0539)) ([3f152c3](https://github.com/GDWhisper/dsh-ntr/commit/3f152c3)) ([69e24a7](https://github.com/GDWhisper/dsh-ntr/commit/69e24a7))
- **acp**: login is guided — entering the login page reads the methods the agent declares, terminal logins run in a visible window, API-key methods show only the environment variable name, and a turn that ends on an auth refusal says the agent is not signed in and offers a login card you can act on. ([a82320e](https://github.com/GDWhisper/dsh-ntr/commit/a82320e))
- **acp**: the login badge follows evidence — a completed login, or a turn that ran without being asked to log in, reads as signed in; a refusal or a failed login reads as signed out; no evidence shows nothing. Logins finished by hand in a terminal (qoder, opencode, CodeBuddy) are seen too. ([4465d41](https://github.com/GDWhisper/dsh-ntr/commit/4465d41)) ([2d11f0c](https://github.com/GDWhisper/dsh-ntr/commit/2d11f0c)) ([e87530b](https://github.com/GDWhisper/dsh-ntr/commit/e87530b)) ([50c1314](https://github.com/GDWhisper/dsh-ntr/commit/50c1314))
- **acp**: logout is real — through ACP `logout` where the agent declares it, or through a measured CLI command run in a visible window and re-checked afterwards, and a check that cannot confirm clears nothing; an agent with no verified path gets no entry. ([af2838c](https://github.com/GDWhisper/dsh-ntr/commit/af2838c))
- **panel**: adding an agent is a three-step wizard — pick one from a gallery grouped by install state (installed / not installed / manual), one button installs, re-detects and saves, and the last step is the login. ([cac122b](https://github.com/GDWhisper/dsh-ntr/commit/cac122b))
- **acp**: on DSH 0.3.0, agents dispatched in the background also show up in the Session panel with live status, elapsed time and a read-only detail overlay. ([dd42b9a](https://github.com/GDWhisper/dsh-ntr/commit/dd42b9a))

### Improved

- **acp**: the agent login surface is a 登录 tab inside 管理, reading the methods every time the tab is entered. ([c390215](https://github.com/GDWhisper/dsh-ntr/commit/c390215))
- **acp**: CodeBuddy's mainland and international login methods are presented apart, following the release the agent is actually on, with the other release folded behind its own block and its consequence spelled out. ([69f3f3e](https://github.com/GDWhisper/dsh-ntr/commit/69f3f3e)) ([a9a2970](https://github.com/GDWhisper/dsh-ntr/commit/a9a2970))
- **acp**: login method names, descriptions and buttons are worded by the plugin itself in both languages — the measured programs (agy, opencode, Qoder CN, CodeBuddy) each read in their own row, and CodeBuddy's four methods carry Chinese names. ([3ae3cb0](https://github.com/GDWhisper/dsh-ntr/commit/3ae3cb0))
- **delegate**: the enhanced and force rungs of the delegation guidance reach an ACP agent's own delegate_task as well; the settings copy states both directions and the limit on the force rung. ([12ab2ac](https://github.com/GDWhisper/dsh-ntr/commit/12ab2ac))

### Fixed

- **acp**: the composer's model seat and its popup name the same thought level, and a new conversation starts on the model and level the host actually seeds. ([98008e7](https://github.com/GDWhisper/dsh-ntr/commit/98008e7)) ([81c541f](https://github.com/GDWhisper/dsh-ntr/commit/81c541f))
- **acp**: after a plugin reload the page reconnects its live stream instead of sitting on a retired one and losing permission and question cards; the diagnostics report lists pending permissions and questions too. ([5901292](https://github.com/GDWhisper/dsh-ntr/commit/5901292))
- **acp**: a background worker's own permission asks are no longer waited on in silence — they are answered on arrival from the agent's own options with one log line saying what was approved. ([7f00725](https://github.com/GDWhisper/dsh-ntr/commit/7f00725))
- **acp**: CodeBuddy's and Qoder CN's login state is read even on a released connection or before any turn has run. ([5aaad50](https://github.com/GDWhisper/dsh-ntr/commit/5aaad50)) ([a9f4cd8](https://github.com/GDWhisper/dsh-ntr/commit/a9f4cd8))
- **acp**: two definitions of the same program (a renamed preset, a second account config) no longer share one process and session. ([ec48c52](https://github.com/GDWhisper/dsh-ntr/commit/ec48c52))
- **acp**: on DSH 0.3.0 `acp_delegate` registers again, tool cards stop reading UNKNOWN_TOOL, the delegate tools stay out of NTR request headers, and waiting for a subagent no longer wakes the parent twice. ([dd42b9a](https://github.com/GDWhisper/dsh-ntr/commit/dd42b9a))

### Contributors

- [@Pheobe-Southwood](https://github.com/Pheobe-Southwood)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.6.1...v0.7.0

## [0.6.1] - 2026-12-09

这一版集中打磨对话面：输入框换用宿主原生的选择器外观，agent 的提问、异常与迟到的输出也各有明确去处。

### 新增

- **acp**：CodeBuddy 的提问以表单出现，按它自己的选项作答——单选点选即答，多题或多选一次提交；到期自动处理只在选了「选第一项」且问题是一道单选时，才替你选它的第一个答案。([7bf33ff](https://github.com/GDWhisper/dsh-ntr/commit/7bf33ff))
- **ui**：输入框的模型选择器改用宿主原生的两级弹窗，根层依次是模型、推理等级、智能体与高级配置，agent 未提供的轴不出现，首条消息锁定对话后智能体那一格交给铭牌；权限模式选择器同步换用原生外观与语义图标。([a84e593](https://github.com/GDWhisper/dsh-ntr/commit/a84e593)) ([#43](https://github.com/GDWhisper/dsh-ntr/pull/43))
- **acp**：回合卡住、agent 崩溃或启动失败时自动留下一份现场报告，设置页「日志」可一键复制，另有「复制诊断」随时抓取当前状态，刷新或重启后仍在。([769db4a](https://github.com/GDWhisper/dsh-ntr/commit/769db4a)) ([1763cc3](https://github.com/GDWhisper/dsh-ntr/commit/1763cc3))
- **acp**：设置页的「默认」徽标本身就是取消默认的手势，悬停或聚焦时变成「取消默认」；不指定默认时，新对话沿用最近一次 ACP 回合用过的 agent 及其模型与思考等级，从未跑过则取名册里的第一个，设置页也写明当前由谁承接。([3e952f5](https://github.com/GDWhisper/dsh-ntr/commit/3e952f5))

### 改进

- **acp**：已锁定的 agy 对话一打开就保持账号用量就绪，切到它时在后台读一次，卡片打开即显示已有快照；页面在前台时每十分钟刷新，打开卡片或点刷新会重新计时，同一 agent 的对话都释放后清空。([c7e2801](https://github.com/GDWhisper/dsh-ntr/commit/c7e2801))
- **delegate**：委派名册把只读探索单列为 explore 一档（不编辑、不评审），研究档承载多来源取证与取舍说明，评审档名为 reviewer，覆盖代码、差异、规格与文档。([ab08861](https://github.com/GDWhisper/dsh-ntr/commit/ab08861))
- **acp**：子会话可持久化的环境里，委派总是创建可续聊、可点开查看的子会话；子智能体页里不再适用的「默认委派模式」切换一并移除。([e1a0de4](https://github.com/GDWhisper/dsh-ntr/commit/e1a0de4))
- **acp**：OpenCode 等标准 ACP agent 在回合结束后才跑完的后台任务，结果会回到对话里；OpenCode 的后台 shell 或唤醒回合运行期间，进程也不会被提前释放。([a6c584c](https://github.com/GDWhisper/dsh-ntr/commit/a6c584c))

### 修复

- **ui**：窄屏下输入框里的选择器自适应收窄，发送键留在卡片内可点。([a84e593](https://github.com/GDWhisper/dsh-ntr/commit/a84e593)) ([#42](https://github.com/GDWhisper/dsh-ntr/issues/42))
- **acp**：OpenCode 的自定义答案框与它所属的问题排在同一页。([ea5bcd8](https://github.com/GDWhisper/dsh-ntr/commit/ea5bcd8))
- **acp**：锁定后的 agent 铭牌在悬停、按压与锁定入场时，名字跟着铭牌整体一起动。([ab33f3b](https://github.com/GDWhisper/dsh-ntr/commit/ab33f3b))
- **panel**：智能体行标题的模型数量与卡片里的选择一致，默认全部开放时显示「默认全部模型」。([e59052a](https://github.com/GDWhisper/dsh-ntr/commit/e59052a))
- **acp**：无法渲染的表单，或已释放会话上的提问，会在设置页「日志」留下一条错误说明原因（仍按取消回复 agent）。([acdcc29](https://github.com/GDWhisper/dsh-ntr/commit/acdcc29))

### 贡献者

- [@Pheobe-Southwood](https://github.com/Pheobe-Southwood)（首次贡献）

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.6.0...v0.6.1

---

This release concentrates on the conversation surface: the composer adopts the host's native selector chrome, and agent questions, failures, and late background output each get a clear home.

### Added

- **acp**: CodeBuddy questions arrive as a form answered with its own options — a single choice answers on click, several questions or multi-select go through one submit — and the automatic deadline answers for you only when "pick the first option" is chosen and the question is a single choice. ([7bf33ff](https://github.com/GDWhisper/dsh-ntr/commit/7bf33ff))
- **ui**: the composer's model selector adopts the host's native two-level menu — model, reasoning effort, agent and advanced config at the root, axes the agent does not offer are absent, and the agent cell hands over to the nameplate once the first turn locks the conversation; the permission mode selector adopts the native trigger look and icons. ([a84e593](https://github.com/GDWhisper/dsh-ntr/commit/a84e593)) ([#43](https://github.com/GDWhisper/dsh-ntr/pull/43))
- **acp**: a stalled turn, an agent crash, or a failed start now leaves a failure report automatically, copyable in one click from the Logs tab, with "Copy diagnostics" grabbing the current state on demand and everything surviving a refresh or restart. ([769db4a](https://github.com/GDWhisper/dsh-ntr/commit/769db4a)) ([1763cc3](https://github.com/GDWhisper/dsh-ntr/commit/1763cc3))
- **acp**: the settings "Default" badge is itself the gesture that clears the default, reading "Clear default" on hover or focus; with no explicit default, new conversations reuse the agent of the most recent ACP turn with its model and thought level, or the first in the roster when nothing has run, and the settings page names who serves them. ([3e952f5](https://github.com/GDWhisper/dsh-ntr/commit/3e952f5))

### Improved

- **acp**: a locked agy conversation keeps its account usage ready from the moment it opens, reading once in the background when you switch to it so the card shows the snapshot it already has; it refreshes every ten minutes while the page is in front, opening the card or pressing refresh restarts the clock, and the snapshot clears once that agent's conversations all release. ([c7e2801](https://github.com/GDWhisper/dsh-ntr/commit/c7e2801))
- **delegate**: the delegation roster lists read-only exploration as its own `explore` entry (no edits, no reviews), research carries multi-source evidence and its tradeoffs, and the reviewer covers code, diffs, specs and documents. ([ab08861](https://github.com/GDWhisper/dsh-ntr/commit/ab08861))
- **acp**: on a host that can persist a child session, delegation always creates a child you can keep chatting with and open to inspect, and the no-longer-applicable "Default delegation mode" switch is gone from the Subagents page. ([e1a0de4](https://github.com/GDWhisper/dsh-ntr/commit/e1a0de4))
- **acp**: background work that OpenCode and other standard ACP agents only finish after the turn ends now comes back into the conversation, and OpenCode's process is not released while a background shell or a wake-up turn is still running. ([a6c584c](https://github.com/GDWhisper/dsh-ntr/commit/a6c584c))

### Fixed

- **ui**: on narrow screens the composer's selector shrinks to fit and the send button stays inside the card, in reach. ([a84e593](https://github.com/GDWhisper/dsh-ntr/commit/a84e593)) ([#42](https://github.com/GDWhisper/dsh-ntr/issues/42))
- **acp**: OpenCode's custom answer box shares the page of the question it belongs to. ([ea5bcd8](https://github.com/GDWhisper/dsh-ntr/commit/ea5bcd8))
- **acp**: the locked agent's name now moves with its nameplate on hover, press and the lock hand-off. ([ab33f3b](https://github.com/GDWhisper/dsh-ntr/commit/ab33f3b))
- **panel**: an agent row's model count agrees with the selection in its card, reading "All models by default" while the selection is untouched. ([e59052a](https://github.com/GDWhisper/dsh-ntr/commit/e59052a))
- **acp**: a form this client cannot render, or a question on an already released session, now leaves an error entry in the Logs tab saying why (the agent still gets a cancel). ([acdcc29](https://github.com/GDWhisper/dsh-ntr/commit/acdcc29))

### Contributors

- [@Pheobe-Southwood](https://github.com/Pheobe-Southwood) (first contribution)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.6.0...v0.6.1

## [0.6.0] - 2026-12-06

这一版让 NTR 聊天可以在对话内委派其他 ACP 子智能体，并集中打磨模型卡片、提问卡与子智能体面板。

### 新增

- **acp**：开启「对话内 ACP 委派」的根 NTR 会话可以在对话内向其他已配置的 ACP 子智能体派活，支持短等结果，答复异步回流时不打断主会话当前回合（开关在「子智能体」页，需新建对话生效）。([4c0b116](https://github.com/GDWhisper/dsh-ntr/commit/4c0b116))
- **acp**：子智能体面板可以显示 OpenCode 派出的子代理，并与原生子智能体同列排布，可点进只读详情。([8cf9509](https://github.com/GDWhisper/dsh-ntr/commit/8cf9509))
- **acp**：新增 Grok Build 预设（`grok acp`）。([7aef9d3](https://github.com/GDWhisper/dsh-ntr/commit/7aef9d3))

### 改进

- **acp**：智能体提问卡可以折叠成一行，只留待答数量、最近倒计时与展开键，折叠后分区与已输入草稿都不丢。([b8bcf00](https://github.com/GDWhisper/dsh-ntr/commit/b8bcf00))
- **acp**：连接测试结果合并成一张着色卡，给平实的结论与下一步，可一键跳到高级设置或套用预设默认值，原始报错与 stderr 收进折叠详情。([a702f2b](https://github.com/GDWhisper/dsh-ntr/commit/a702f2b))
- **acp**：首条消息发出即锁定 agent 并立刻播放碎裂到铭牌的交接，发送失败会回滚让选择器回来；铭牌可点击，悬停抬升、按压回弹并有触觉反馈，用量卡打开时外环常亮。([cca1c86](https://github.com/GDWhisper/dsh-ntr/commit/cca1c86))
- **acp**：「原生模型选择器可见」开关移到模型页，与「自动发现新模型」并排。([6d763b0](https://github.com/GDWhisper/dsh-ntr/commit/6d763b0))
- **acp**：模型卡片合并成一张勾选列表，去掉重复的「已选模型」，新增「全部取消」，搜索过滤隐藏已勾选行时提示隐藏数量。([51b7f25](https://github.com/GDWhisper/dsh-ntr/commit/51b7f25))

### 修复

- **agy**：派发帧到达前写入的创建步骤也能被认领，不再漏掉子代理的开头。([3c99a2c](https://github.com/GDWhisper/dsh-ntr/commit/3c99a2c))
- **acp**：宿主 MCP 同步不再只读 `dsh-mcp-manager` 表，也能发现按 `dsh-mcp-client` 逐行挂载的服务器，两源合并、同名时以 manager 为准。([47fcd64](https://github.com/GDWhisper/dsh-ntr/commit/47fcd64)) ([#41](https://github.com/GDWhisper/dsh-ntr/issues/41))
- **acp**：对话内委派不再把调用方自己列为可选目标，没有其他可用智能体时也不暴露派活工具。([f2638d5](https://github.com/GDWhisper/dsh-ntr/commit/f2638d5))
- **acp**：Qwen 预设改用 `--acp`，跟上游废弃 `--experimental-acp` 后的启动参数对齐。([e942619](https://github.com/GDWhisper/dsh-ntr/commit/e942619))
- **ui**：思考等级列表尚未读取时仍显示当前生效的等级，不再一律显示「思考 · 默认」。([ebb7338](https://github.com/GDWhisper/dsh-ntr/commit/ebb7338))
- **acp**：模型目录尚未读取时不再把已勾选的模型误判为「已下架」，目录更新后卡片立即刷新；目录读回前，这类选择仍能看到并取消。([51b7f25](https://github.com/GDWhisper/dsh-ntr/commit/51b7f25)) ([8074f72](https://github.com/GDWhisper/dsh-ntr/commit/8074f72))
- **acp**：子智能体的完成通知在原生聊天里不再被推迟一轮，`wait_agent` 不会空等到超时。([8797731](https://github.com/GDWhisper/dsh-ntr/commit/8797731))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.8...v0.6.0

---

This release lets NTR chats delegate to other ACP subagents from inside the conversation, and polishes the model card, question dock, and subagent panel.

### Added

- **acp**: root NTR chats with in-chat ACP delegation enabled can hand work to other configured ACP subagents from the conversation, with short waits, and a reply that returns asynchronously no longer interrupts the current turn (the switch lives on the Subagents page and applies to new chats). ([4c0b116](https://github.com/GDWhisper/dsh-ntr/commit/4c0b116))
- **acp**: the subagent panel now shows subagents dispatched by OpenCode alongside native ones, each with a read-only detail view. ([8cf9509](https://github.com/GDWhisper/dsh-ntr/commit/8cf9509))
- **acp**: add a Grok Build preset (`grok acp`). ([7aef9d3](https://github.com/GDWhisper/dsh-ntr/commit/7aef9d3))

### Improved

- **acp**: the agent question dock collapses into a single row carrying the pending count, the soonest countdown, and an expand action, without losing paging or typed drafts. ([b8bcf00](https://github.com/GDWhisper/dsh-ntr/commit/b8bcf00))
- **acp**: connection test results merge into one tinted card with a plain conclusion and next steps, quick jumps to Advanced or the preset defaults, and raw errors and stderr tucked into a collapsed details drawer. ([a702f2b](https://github.com/GDWhisper/dsh-ntr/commit/a702f2b))
- **acp**: sending the first message locks the agent immediately and plays the shatter-to-nameplate hand-off, rolling back to the picker when the send never locks; the nameplate is clickable, lifts on hover, dips on press with haptic feedback, and keeps a ring while the usage card is open. ([cca1c86](https://github.com/GDWhisper/dsh-ntr/commit/cca1c86))
- **acp**: move the native model selector switch onto the Models tab, beside automatic model discovery. ([6d763b0](https://github.com/GDWhisper/dsh-ntr/commit/6d763b0))
- **acp**: the model card becomes one check list: the duplicate selected-models list is gone, bulk clear joins bulk select, and a search filter that hides checked rows says how many it hides. ([51b7f25](https://github.com/GDWhisper/dsh-ntr/commit/51b7f25))

### Fixed

- **agy**: creation steps written before the dispatch frame arrives are now claimed, so the start of a subagent is no longer dropped. ([3c99a2c](https://github.com/GDWhisper/dsh-ntr/commit/3c99a2c))
- **acp**: host MCP sync no longer reads only the `dsh-mcp-manager` table; servers mounted as `dsh-mcp-client` rows are discovered too, with the manager winning a name clash. ([47fcd64](https://github.com/GDWhisper/dsh-ntr/commit/47fcd64)) ([#41](https://github.com/GDWhisper/dsh-ntr/issues/41))
- **acp**: in-chat delegation no longer offers the caller's own agent as a target, and exposes no delegation tools at all when no other agent is available. ([f2638d5](https://github.com/GDWhisper/dsh-ntr/commit/f2638d5))
- **acp**: the Qwen preset launches with `--acp`, following upstream's deprecation of `--experimental-acp`. ([e942619](https://github.com/GDWhisper/dsh-ntr/commit/e942619))
- **ui**: the composer's thought chip names the thought level in force instead of always reading "default" while the level list is still unknown. ([ebb7338](https://github.com/GDWhisper/dsh-ntr/commit/ebb7338))
- **acp**: checked models are no longer accused of being withdrawn before the catalog has been read, the card refreshes as soon as the catalog moves, and such selections stay visible and removable in the meantime. ([51b7f25](https://github.com/GDWhisper/dsh-ntr/commit/51b7f25)) ([8074f72](https://github.com/GDWhisper/dsh-ntr/commit/8074f72))
- **acp**: subagent settlements in native chats are no longer deferred a turn, so `wait_agent` stops blocking until its own timeout. ([8797731](https://github.com/GDWhisper/dsh-ntr/commit/8797731))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.8...v0.6.0

## [0.5.8] - 2026-12-04

这一版完善子智能体默认委派体验与智能体提问卡片的交互细节。

### 新增

- **delegate**：子智能体设置页新增「默认委派模式」开关，默认采用可续接委派（支持在可续接委派与单次委派间切换，环境不支持时自动改用单次委派并给出提示）。([d386564](https://github.com/GDWhisper/dsh-ntr/commit/d386564))

### 修复

- **ui**：优化智能体提问卡片的排版与交互细节：本地化标题与步数位置、抑制补充输入栏的重复提示、为选项添加同心圆点/勾选标记与「推荐」徽章，并避免与下方输入框标签遮挡。([1fc664b](https://github.com/GDWhisper/dsh-ntr/commit/1fc664b))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.7...v0.5.8

---

This release refines default subagent delegation behavior and agent question card ergonomics.

### Added

- **delegate**: add a Default Delegation Mode switch in Subagents settings defaulting to continuable delegation (with a toggle between Continuable and One-shot, and automatic one-shot fallback with notice when unsupported). ([d386564](https://github.com/GDWhisper/dsh-ntr/commit/d386564))

### Fixed

- **ui**: refine agent question card layout and controls with localized headers and header step count, suppressed duplicate companion hints, aligned SVG radio/checkbox indicators with Recommended badges, clearer action hierarchy, and proper spacing above the composer tag. ([1fc664b](https://github.com/GDWhisper/dsh-ntr/commit/1fc664b))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.7...v0.5.8

## [0.5.7] - 2026-12-04

这一版新增本地可续接的 ACP 子智能体委派与只读 agy 账号用量卡片，并清理 CodeBuddy 压缩摘要里的嵌套包裹标签。

### 新增

- **acp**：`acp_delegate` 支持通过 `continuable` 启动本地可续接子智能体（默认仍为单次外部委派）：子会话纳入子智能体清单并在各自工作区恢复，运行中收到追问时会中断当前轮并带着已输出内容继续执行（首轮尚无可见输出时拒收）。([044fbc5](https://github.com/GDWhisper/dsh-ntr/commit/044fbc5))
- **acp**：已锁定的 agy 会话支持从输入框标签打开只读账号用量卡片，优先展示缓存配额并提供手动刷新。([b59a33d](https://github.com/GDWhisper/dsh-ntr/commit/b59a33d))

### 修复

- **acp**：CodeBuddy 压缩摘要在聊天流、NTR 气泡与压缩通知中不再显示嵌套的 `<conversation_history_summary>` 包裹标签。([08c094e](https://github.com/GDWhisper/dsh-ntr/commit/08c094e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.6...v0.5.7

---

This release adds local continuable ACP subagent delegation and a read-only agy account usage card, and strips nested envelope tags from CodeBuddy compaction summaries.

### Added

- **acp**: `acp_delegate` now supports `continuable` for local continuable subagents (keeping one-shot external delegation as the default): child sessions appear in the subagent list, resume in their own workspace, and replace an active turn with its already-streamed output when followed up mid-run (refused until the first turn shows output). ([044fbc5](https://github.com/GDWhisper/dsh-ntr/commit/044fbc5))
- **acp**: locked agy conversations can open a read-only account usage card from the composer tag, showing cached quota first with manual refresh. ([b59a33d](https://github.com/GDWhisper/dsh-ntr/commit/b59a33d))

### Fixed

- **acp**: CodeBuddy compaction summaries no longer display nested `<conversation_history_summary>` envelope tags in chat streams, NTR bubbles, or compaction notices. ([08c094e](https://github.com/GDWhisper/dsh-ntr/commit/08c094e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.6...v0.5.7

## [0.5.6] - 2026-11-30

这一版给 ACP agent 加了可选的原生模型可见开关，修好标准模式下切换到 ACP 模型时的工具调用与上下文容量问题，并适配移动端与 dsh-Go 小窗布局。

### 新增

- **acp**：每个 agent 新增「原生模型可见」开关（默认关闭，位于设置页「高级」），开启后它的模型会出现在 DSH 原生模型目录中，供其它插件与自定义界面发现并选择；开关旁说明在非 NTR 预设下的能力限制，选中不会改动部署的全局默认模型。([e5ff7c1](https://github.com/GDWhisper/dsh-ntr/commit/e5ff7c1))

### 改进

- **ui**：NTR 界面适配移动端与 dsh-Go 小窗：流程标签与选择器不再被裁切，窄屏下的行与弹窗正常换行，「紧凑」行内控件不再被强制放大到 44px 触控尺寸。([1f12366](https://github.com/GDWhisper/dsh-ntr/commit/1f12366)) ([#20](https://github.com/GDWhisper/dsh-ntr/issues/20))

### 修复

- **acp**：通过 npx 等多入口启动器（如 Vite+）启动 agent 时保留调用时的可执行文件名，POSIX 上不再因解析软链接而启动失败。([e0413b6](https://github.com/GDWhisper/dsh-ntr/commit/e0413b6))
- **acp**：在标准模式等非 NTR 预设里切换到 ACP 模型时，不再被压缩插件以缺少上下文容量为由拒绝；NTR 会话也不再叠加显示宿主原生的上下文占用环。([b5af0d6](https://github.com/GDWhisper/dsh-ntr/commit/b5af0d6))
- **acp**：agy 父会话记录持续增长时，子智能体轮询不再被积压卡住，创建与完成标记能及时读到，委派不会一直挂起。([0b20d8b](https://github.com/GDWhisper/dsh-ntr/commit/0b20d8b))
- **acp**：在标准模式等非 NTR 预设里选择 ACP 模型后，ACP 工具调用不再因工具未注册而全部失败。([b6d1206](https://github.com/GDWhisper/dsh-ntr/commit/b6d1206))
- **acp**：DSH 原生模型选择器里的 ACP 行显示供应商名称 NTR，不再是协议名 ACP。([ce00c35](https://github.com/GDWhisper/dsh-ntr/commit/ce00c35))

### 贡献者

- [@unofn](https://github.com/unofn)（首次贡献）

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.5...v0.5.6

---

This release adds an optional native model visibility switch for ACP agents, fixes tool calls and context capacity when switching to ACP models in standard mode, and adapts the NTR layout to mobile screens and dsh-Go panel islands.

### Added

- **acp**: each agent gains a native model visibility switch (off by default, under the Advanced tab); when on, its models appear in DSH's native model catalog for other plugins and custom UIs to discover and select, and picking one never changes the deployment's global default model. ([e5ff7c1](https://github.com/GDWhisper/dsh-ntr/commit/e5ff7c1))

### Improved

- **ui**: NTR surfaces now fit mobile screens and dsh-Go panel islands: flow tags and pickers no longer clip, narrow rows and modals wrap cleanly, and compact inline controls keep their size instead of expanding to the 44px touch target. ([1f12366](https://github.com/GDWhisper/dsh-ntr/commit/1f12366)) ([#20](https://github.com/GDWhisper/dsh-ntr/issues/20))

### Fixed

- **acp**: agents launched through npx and other multicall launchers (such as Vite+) keep the executable name they were invoked by, so POSIX starts no longer fail on symlink resolution. ([e0413b6](https://github.com/GDWhisper/dsh-ntr/commit/e0413b6))
- **acp**: switching to an ACP model in standard and other non-NTR presets is no longer rejected by the compaction plugin for a missing context capacity, and NTR conversations no longer stack the host's native context meter on top of their own. ([b5af0d6](https://github.com/GDWhisper/dsh-ntr/commit/b5af0d6))
- **acp**: when an agy parent transcript keeps growing, subagent polling no longer gets stuck behind the backlog and reads creation and completion markers in time, so a dispatch does not stay pending. ([0b20d8b](https://github.com/GDWhisper/dsh-ntr/commit/0b20d8b))
- **acp**: after selecting an ACP model in standard and other non-NTR presets, ACP tool calls no longer fail wholesale because the tool is unregistered. ([b6d1206](https://github.com/GDWhisper/dsh-ntr/commit/b6d1206))
- **acp**: the ACP row in DSH's native model selector now shows NTR as its provider name instead of the protocol name ACP. ([ce00c35](https://github.com/GDWhisper/dsh-ntr/commit/ce00c35))

### Contributors

- [@unofn](https://github.com/unofn) (first contribution)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.5...v0.5.6

## [0.5.5] - 2026-11-27

这一版把热重载延迟提示收进正在运行的 NTR 会话，并修掉首条消息前选择的思考等级被 agent 配置更新覆盖的问题。

### 改进

- **acp**：热重载被延迟的提示不再占用全局顶部，只在正在运行的 NTR 会话右上角显示，切走会话、回合结束或重载完成后消失。([2c6a67f](https://github.com/GDWhisper/dsh-ntr/commit/2c6a67f))

### 修复

- **acp**：首条消息前选择的思考等级不再被 agent 推送的配置更新覆盖。([bbcd5f5](https://github.com/GDWhisper/dsh-ntr/commit/bbcd5f5))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.4...v0.5.5

---

This release keeps the hot-reload delay notice inside actively running NTR conversations and stops agent config updates from overwriting a thought level chosen before the first message.

### Improved

- **acp**: the deferred hot-reload notice no longer occupies the global top of the page and appears only in the top-right corner of a running NTR conversation, clearing when the user switches away, the turn ends or the reload settles. ([2c6a67f](https://github.com/GDWhisper/dsh-ntr/commit/2c6a67f))

### Fixed

- **acp**: a thought level chosen before the first message is no longer overwritten by config updates pushed by the agent. ([bbcd5f5](https://github.com/GDWhisper/dsh-ntr/commit/bbcd5f5))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.4...v0.5.5

## [0.5.4] - 2026-11-27

这一版把对话里的工具调用画成真实类型的卡片并实时补全，读数改用 agent 上报的真实用量，同时补上子智能体的身份标签与委派轴展示。

### 新增

- **acp**：对话里的工具调用按真实类型渲染成对应卡片（读写文件、终端命令等），并在执行过程中实时补齐参数、输出与 diff。([0610559](https://github.com/GDWhisper/dsh-ntr/commit/0610559), [3185f44](https://github.com/GDWhisper/dsh-ntr/commit/3185f44))
- **acp**：agent 上报真实 token 用量时，每轮用量与缓存命中率按真实值显示；没有上报时仍按字符估算。([a14bad4](https://github.com/GDWhisper/dsh-ntr/commit/a14bad4))
- **ui**：子智能体页的每个 agent 新增身份标签（通用 / 代码审查 / 调研三套预设），选预设可带出描述，已写自定义描述时先确认保留还是替换；身份或描述为空时卡片头部给出提示。([88138c0](https://github.com/GDWhisper/dsh-ntr/commit/88138c0), [251b75e](https://github.com/GDWhisper/dsh-ntr/commit/251b75e))

### 改进

- **ui**：子智能体卡片头部为每条委派轴显示实际生效值，留在「默认」也写明继承到的值。([676e31a](https://github.com/GDWhisper/dsh-ntr/commit/676e31a))
- **acp**：表单提问默认不再定时取消，一直等待提交、跳过或取消，需要时限时仍可在「审批时限」设置。([966d8d8](https://github.com/GDWhisper/dsh-ntr/commit/966d8d8))
- **acp**：会话释放横幅写明释放原因与时间。([4bc7d49](https://github.com/GDWhisper/dsh-ntr/commit/4bc7d49))

### 修复

- **ui**：子智能体页说明写明由原生 DSH 会话发起委派。([c93e64f](https://github.com/GDWhisper/dsh-ntr/commit/c93e64f))
- **acp**：tok/s 读数不再因攒批吐字虚高，中文按实际字符加权计算。([a337d39](https://github.com/GDWhisper/dsh-ntr/commit/a337d39))
- **acp**：首条消息前切换的思考等级不再被丢弃并回退到 agent 默认值。([98c748c](https://github.com/GDWhisper/dsh-ntr/commit/98c748c))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.3...v0.5.4

---

This release renders tool calls as their real card types with live enrichment, switches token readings to the usage agents actually report, and adds identity tags and per-axis values to subagents.

### Added

- **acp**: tool calls in the conversation render as their real card types (file edits, terminal commands and so on) and fill in arguments, output and diffs live while they run. ([0610559](https://github.com/GDWhisper/dsh-ntr/commit/0610559), [3185f44](https://github.com/GDWhisper/dsh-ntr/commit/3185f44))
- **acp**: when an agent reports real token usage, per-turn usage and cache hit rate show the real numbers; agents that report nothing keep the character-based estimate. ([a14bad4](https://github.com/GDWhisper/dsh-ntr/commit/a14bad4))
- **ui**: every agent on the subagents page gains an identity tag with three presets (general-purpose, code-reviewer, research); picking a preset can fill in the description after confirming when a custom one would be replaced, and the card head warns while identity or description is empty. ([88138c0](https://github.com/GDWhisper/dsh-ntr/commit/88138c0), [251b75e](https://github.com/GDWhisper/dsh-ntr/commit/251b75e))

### Improved

- **ui**: the subagent card head shows each delegation axis's effective value, naming the inherited value when an axis is left on the default. ([676e31a](https://github.com/GDWhisper/dsh-ntr/commit/676e31a))
- **acp**: form questions no longer expire on a timer by default and wait until submitted, skipped or cancelled; a deadline can still be set under Approval deadlines. ([966d8d8](https://github.com/GDWhisper/dsh-ntr/commit/966d8d8))
- **acp**: the released-session banner states the release cause and time. ([4bc7d49](https://github.com/GDWhisper/dsh-ntr/commit/4bc7d49))

### Fixed

- **ui**: the subagents page copy states that the native DSH session is what delegates tasks. ([c93e64f](https://github.com/GDWhisper/dsh-ntr/commit/c93e64f))
- **acp**: tok/s readings no longer spike on batched output, and CJK throughput is counted by actual characters. ([a337d39](https://github.com/GDWhisper/dsh-ntr/commit/a337d39))
- **acp**: a thought level switched before the first message is no longer dropped and reverted to the agent default. ([98c748c](https://github.com/GDWhisper/dsh-ntr/commit/98c748c))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.3...v0.5.4

## [0.5.3] - 2026-11-26

这一版补齐 Antigravity 的固定选择题、上下文压缩与失败原因呈现，并修掉停止或保存 agent 时丢掉聊天会话的两处缺陷。

### 新增

- **acp**：Antigravity 的固定选择题以问题卡单独呈现，不再被审批模式代答或跳过；到期可在「审批时限」选择取消或自动选第一项，对话与设置页同步显示。([22a2820](https://github.com/GDWhisper/dsh-ntr/commit/22a2820))
- **acp**：Antigravity 压缩上下文时，对话内实时显示压缩过程与摘要，静默的 `/compact` 不再误报上游失败。([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))
- **acp**：Antigravity 权限请求附带的安全警告显示在审批卡片上，对话与设置页镜像一致。([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))
- **acp**：Antigravity 的配额、鉴权与接口失败从本地数据库读出后呈现到对话与 `/acp` 两面；配额被拒时首轮会话保留，限流横幅有处可显。([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))

### 改进

- **acp**：Antigravity agent 默认关闭 `fs.writeTextFile`，修改走 unified diff 而非整文件写入，可在设置页按 agent 显式开启。([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))

### 修复

- **acp**：保存 agent 不再丢掉空闲挂起的聊天会话，下一条消息恢复原上下文；只有删除 agent 才清空其会话记录。([f075665](https://github.com/GDWhisper/dsh-ntr/commit/f075665))
- **acp**：带「其他」自定义输入的选择题不再拆成两页，一个逻辑问题一页展示。([1dc3772](https://github.com/GDWhisper/dsh-ntr/commit/1dc3772))
- **acp**：停止 agent 不再摧毁恢复进行中的会话。([e09d2b4](https://github.com/GDWhisper/dsh-ntr/commit/e09d2b4))

### 贡献者

- [@wghango-sudo](https://github.com/wghango-sudo)（首次贡献）

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.2...v0.5.3

---

This release completes Antigravity's fixed-choice questions, context compaction, and failure reporting, and fixes two defects that dropped chat conversations when an agent was stopped or saved.

### Added

- **acp**: Antigravity's fixed-choice questions render as question cards instead of being auto-answered or skipped; expiry can cancel or auto-pick the first option under Approval deadlines, and cards appear in both the conversation dock and the Settings mirror. ([22a2820](https://github.com/GDWhisper/dsh-ntr/commit/22a2820))
- **acp**: context compaction in Antigravity now streams its progress and summary into the conversation, and a silent `/compact` no longer reports a false upstream failure. ([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))
- **acp**: security warnings attached to Antigravity permission requests now appear on the approval cards in the conversation and the Settings mirror. ([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))
- **acp**: quota, authentication, and API failures recorded in Antigravity's local database now surface in the conversation and on the `/acp` plane; a quota refusal keeps the first-turn session alive so the rate-limit banner has somewhere to show. ([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))

### Improved

- **acp**: `fs.writeTextFile` is now disabled by default for Antigravity agents so edits stay unified diffs instead of whole-file writes; it can be enabled per agent in Settings. ([2096aba](https://github.com/GDWhisper/dsh-ntr/commit/2096aba))

### Fixed

- **acp**: saving an agent no longer drops its idle-parked conversations — the next message resumes the original context; only deleting the agent clears its conversation records. ([f075665](https://github.com/GDWhisper/dsh-ntr/commit/f075665))
- **acp**: a choice question with a custom "other" answer stays on a single page instead of splitting into two. ([1dc3772](https://github.com/GDWhisper/dsh-ntr/commit/1dc3772))
- **acp**: stopping an agent no longer destroys a conversation whose resume is still in flight. ([e09d2b4](https://github.com/GDWhisper/dsh-ntr/commit/e09d2b4))

### Contributors

- [@wghango-sudo](https://github.com/wghango-sudo) (first contribution)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.2...v0.5.3

## [0.5.2] - 2026-11-26

这一版补上 ACP 表单提问与插件级共享 MCP 管理，并让 agent 回复里的本地文件链接可以直接打开。

### 新增

- **acp**：agent 可以在对话里发起结构化表单提问（文本、数字、开关与单选/多选），多问题逐条展示，并带独立等待时限（默认 300 秒，0 表示不限，可在「审批时限」热改）与倒计时；设置页同步镜像所有待处理项。([3a3e0af](https://github.com/GDWhisper/dsh-ntr/commit/3a3e0af))
- **mcp**：新增插件级「MCP」设置分区，可集中维护共享 MCP 服务器、选择同步宿主已配置的 MCP 服务器，并按 agent 单独关闭；改动即时生效，无需重启会话。([3389ea1](https://github.com/GDWhisper/dsh-ntr/commit/3389ea1))

### 修复

- **acp**：agent 回复里指向本地文件的链接在 DSH 聊天里可以直接点开，不再显示成无法打开的链接。([0a9de66](https://github.com/GDWhisper/dsh-ntr/commit/0a9de66))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.1...v0.5.2

---

This release adds ACP form elicitation and plugin-wide shared MCP management, and makes local file links in agent replies open directly.

### Added

- **acp**: agents can ask structured questions in the conversation (text, number, toggle and single/multi-select fields), showing multi-question forms one field at a time with an independent deadline (300s by default, 0 = none, hot-configurable under Approval deadlines) and a countdown; the settings page mirrors every pending request. ([3a3e0af](https://github.com/GDWhisper/dsh-ntr/commit/3a3e0af))
- **mcp**: a new plugin-wide MCP section maintains shared MCP servers, optionally syncs the MCP servers already configured in the host, and lets each agent opt out; changes apply immediately without restarting conversations. ([3389ea1](https://github.com/GDWhisper/dsh-ntr/commit/3389ea1))

### Fixed

- **acp**: links to local files in agent replies now open directly from DSH chat instead of rendering as dead links. ([0a9de66](https://github.com/GDWhisper/dsh-ntr/commit/0a9de66))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.1...v0.5.2

## [0.5.1] - 2026-11-25

这一版让委派如实回报子任务的真实结局，并允许按 agent 单独关闭委派能力。

### 新增

- **delegate**：每个 agent 可单独关闭「参与子智能体委派」；关闭后不再出现在委派候选与默认选择里，设置页「子智能体」分区也标上了 BETA。([3edb93a](https://github.com/GDWhisper/dsh-ntr/commit/3edb93a))

### 修复

- **acp**：委派的子任务结束时如实回报拒绝、达到 token 上限、取消或出错等结局，不再一律显示成功；工具说明同时写明外部子智能体不出现在清单、不能作为等待目标。([456c88f](https://github.com/GDWhisper/dsh-ntr/commit/456c88f))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.0...v0.5.1

---

This release makes delegation report how child tasks actually ended and lets each agent opt out of delegation.

### Added

- **delegate**: each agent can be switched out of subagent delegation; disabled agents no longer appear in the delegation roster or default choices, and the Subagents section in settings is marked BETA. ([3edb93a](https://github.com/GDWhisper/dsh-ntr/commit/3edb93a))

### Fixed

- **acp**: delegated child tasks now report their real ending — refusal, token limit, cancellation or error — instead of always looking successful; the delegation docs also state that external leaves are absent from the subagent list and cannot be waited on. ([456c88f](https://github.com/GDWhisper/dsh-ntr/commit/456c88f))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.5.0...v0.5.1

## [0.5.0] - 2026-11-24

这一版把 NTR 的 agent 接入宿主原生子智能体链路，让委派成为可定制、可中断的一等能力，并重排设置页、加固会话与关闭路径。

### 新增

- **acp**：原生 DSH 会话可以把独立任务交给 NTR 里配置的 ACP agent，回答折叠回当前会话；委派按宿主子智能体的方式运行，可在清单中查看并中断。([7fdb029](https://github.com/GDWhisper/dsh-ntr/commit/7fdb029))
- **acp**：委派可指定 agent、模型、思考等级与模式；设置页可为每个 agent 保存这四轴的默认值，取值依次用工具参数、该 agent 的默认值、进程自身默认。([1fe1998](https://github.com/GDWhisper/dsh-ntr/commit/1fe1998))
- **acp**：agent 可以写一段描述，随委派工具的清单提供给调用方挑选；新增按需释放空闲 agent 进程的能力。([7977243](https://github.com/GDWhisper/dsh-ntr/commit/7977243))
- **acp**：每个 agent 可设置默认会话模式（设置页「高级」），新会话首轮的模式不再被探测流程改写。([0a82904](https://github.com/GDWhisper/dsh-ntr/commit/0a82904))

### 改进

- **acp**：引导强度各档改为显示当前状态提示，去掉反复出现的档位说明。([c9cdf29](https://github.com/GDWhisper/dsh-ntr/commit/c9cdf29))
- **ui**：设置页滑块刻度的标签对齐到档位。([9c74b19](https://github.com/GDWhisper/dsh-ntr/commit/9c74b19))
- **acp**：委派的工作区继承当前会话的工作区，不再落到 agent 自己的默认目录。([c449b8b](https://github.com/GDWhisper/dsh-ntr/commit/c449b8b))
- **acp**：委派回答不再被长度上限截断，长时间任务也能带回完整结论。([2a42df7](https://github.com/GDWhisper/dsh-ntr/commit/2a42df7))
- **acp**：添加 agent 时不再提供 Gemini CLI 一键预设，仍可手动配置为自定义 agent。([8c9b193](https://github.com/GDWhisper/dsh-ntr/commit/8c9b193))
- **acp**：委派设置不再要求选择审批方式，超时从多档滑块改为直接填写分钟数。([276f2f5](https://github.com/GDWhisper/dsh-ntr/commit/276f2f5))
- **acp**：委派超时改为静默计时，持续有输出就不会中断，默认 40 分钟静默后停止，另有 24 小时绝对兜底。([010fe17](https://github.com/GDWhisper/dsh-ntr/commit/010fe17))
- **ui**：委派下拉项显示模型描述与进程当前默认值，长选项按列宽截断。([0e1e572](https://github.com/GDWhisper/dsh-ntr/commit/0e1e572))
- **ui**：模型目录只在明确点击时刷新并显示缓存时间，打开设置页不会启动 agent。([16c462e](https://github.com/GDWhisper/dsh-ntr/commit/16c462e))
- **acp**：委派工具说明改成与宿主自带委派工具一致的表述。([20a61c4](https://github.com/GDWhisper/dsh-ntr/commit/20a61c4))
- **ui**：设置页统一为「标签 + 卡片 + 行」的排版和三级标题层次，子智能体配置默认折叠为每张 agent 一行摘要。([d1b3f70](https://github.com/GDWhisper/dsh-ntr/commit/d1b3f70))
- **ui**：委派相关文案统一用「子智能体 / 主智能体」。([d76494c](https://github.com/GDWhisper/dsh-ntr/commit/d76494c))
- **ui**：设置入口图标改为交织的三环。([fc63b22](https://github.com/GDWhisper/dsh-ntr/commit/fc63b22))

### 修复

- **acp**：工具可用性提示只在宿主确实缺少能力时出现，不再把关闭状态误报为未就绪。([22fa9c4](https://github.com/GDWhisper/dsh-ntr/commit/22fa9c4))
- **acp**：负载下正常回合的正文不再从聊天界面消失，也不再误报没有文本回复。([c5a4067](https://github.com/GDWhisper/dsh-ntr/commit/c5a4067))
- **acp**：Windows 下关闭 agent 更可靠，宿主退出不再留下存活的子进程。([fd6a85e](https://github.com/GDWhisper/dsh-ntr/commit/fd6a85e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.7...v0.5.0

---

This release wires NTR agents into the host's native subagent chain, making delegation a first-class, customizable and interruptible capability, while reorganizing the settings page and hardening conversation and shutdown paths.

### Added

- **acp**: native DSH conversations can hand self-contained tasks to ACP agents configured in NTR, with the answer folded back into the current conversation; delegations run as native host subagents, visible and interruptible from the subagent list. ([7fdb029](https://github.com/GDWhisper/dsh-ntr/commit/7fdb029))
- **acp**: delegations can specify agent, model, thinking level and mode; per-agent defaults for all four axes are saved in settings, resolved from the tool argument, the agent's default, then the process default. ([1fe1998](https://github.com/GDWhisper/dsh-ntr/commit/1fe1998))
- **acp**: agents can carry a description shown in the delegation tool's roster so the caller can pick by capability; idle agent processes can now be released on demand. ([7977243](https://github.com/GDWhisper/dsh-ntr/commit/7977243))
- **acp**: agents can set a default conversation mode under Advanced, so the first turn of a new conversation is no longer rewritten by probing. ([0a82904](https://github.com/GDWhisper/dsh-ntr/commit/0a82904))

### Improved

- **acp**: each guidance rung now shows its current status instead of a repeated explanatory sentence. ([c9cdf29](https://github.com/GDWhisper/dsh-ntr/commit/c9cdf29))
- **ui**: slider tick labels align to their rungs. ([9c74b19](https://github.com/GDWhisper/dsh-ntr/commit/9c74b19))
- **acp**: delegations inherit the current conversation's workspace instead of landing in the agent's own default directory. ([c449b8b](https://github.com/GDWhisper/dsh-ntr/commit/c449b8b))
- **acp**: delegated answers are no longer cut by an output cap, so long runs keep their conclusion. ([2a42df7](https://github.com/GDWhisper/dsh-ntr/commit/2a42df7))
- **acp**: the Gemini CLI built-in preset is no longer offered in the add-agent picker; it can still be added manually. ([8c9b193](https://github.com/GDWhisper/dsh-ntr/commit/8c9b193))
- **acp**: delegations no longer ask for an approval mode, and the timeout is set as a plain minute value instead of a multi-rung slider. ([276f2f5](https://github.com/GDWhisper/dsh-ntr/commit/276f2f5))
- **acp**: the delegation timeout is a silence window — continuous output keeps it alive, the default stops after 40 minutes of silence, and a fixed 24-hour backstop remains. ([010fe17](https://github.com/GDWhisper/dsh-ntr/commit/010fe17))
- **ui**: delegation dropdowns show model descriptions and the process's current default, with long options clipped to the column width. ([0e1e572](https://github.com/GDWhisper/dsh-ntr/commit/0e1e572))
- **ui**: the model catalog refreshes only on an explicit click and shows its age; opening settings no longer starts agents. ([16c462e](https://github.com/GDWhisper/dsh-ntr/commit/16c462e))
- **acp**: the delegation tool description now matches the host's own delegation tools. ([20a61c4](https://github.com/GDWhisper/dsh-ntr/commit/20a61c4))
- **ui**: settings pages share one label/card/row grammar with three heading levels, and subagent profiles arrive folded to one summary line per agent. ([d1b3f70](https://github.com/GDWhisper/dsh-ntr/commit/d1b3f70))
- **ui**: delegation copy consistently says 子智能体 / 主智能体. ([d76494c](https://github.com/GDWhisper/dsh-ntr/commit/d76494c))
- **ui**: the settings entry icon is now a woven triple ring. ([fc63b22](https://github.com/GDWhisper/dsh-ntr/commit/fc63b22))

### Fixed

- **acp**: the tool-availability warning appears only for a real host gap, not when the feature is simply switched off. ([22fa9c4](https://github.com/GDWhisper/dsh-ntr/commit/22fa9c4))
- **acp**: under load, a normal turn's answer no longer disappears from the chat view or triggers a false "no text reply" warning. ([c5a4067](https://github.com/GDWhisper/dsh-ntr/commit/c5a4067))
- **acp**: shutting down agents on Windows is more reliable and no longer leaves live child processes behind. ([fd6a85e](https://github.com/GDWhisper/dsh-ntr/commit/fd6a85e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.7...v0.5.0

## [0.4.7] - 2026-11-18

这一版集中修正 Antigravity 会话中回复混入回显内容与子代理失败静默的问题，并让输入区的长菜单可以搜索和滚动。

### 新增

- **client**：输入区的长菜单支持按名称、详情与标识搜索；条目在列表内滚动而不被截断，刷新目录与打开设置固定在列表上方，agent 菜单同样支持搜索。([58ae524](https://github.com/GDWhisper/dsh-ntr/commit/58ae524))

### 改进

- **acp**：未单独设置模型列表的 agent 默认展示全部已发布模型，新添加的 agent 首次打开模型菜单即可选用。([09e17ed](https://github.com/GDWhisper/dsh-ntr/commit/09e17ed))

### 修复

- **acp**：助手回复不再混入用户消息的回显内容。([129c175](https://github.com/GDWhisper/dsh-ntr/commit/129c175))
- **acp**：上一轮的回答与思考不会在用户稍后发消息时重复出现。([04d172b](https://github.com/GDWhisper/dsh-ntr/commit/04d172b))
- **acp**：Antigravity 后台子代理失败时给出错误提示，不再静默消失；子代理的工作过程与完成状态恢复跟踪。([d0a345a](https://github.com/GDWhisper/dsh-ntr/commit/d0a345a))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.6...v0.4.7

---

This release fixes echoes leaking into Antigravity conversations and silent subagent failures, and makes long composer menus searchable and scrollable.

### Added

- **client**: long composer menus are searchable by label, detail, and id; entries scroll inside the list instead of being truncated, the refresh and settings actions stay pinned above it, and the agent menu gets the same search box. ([58ae524](https://github.com/GDWhisper/dsh-ntr/commit/58ae524))

### Improved

- **acp**: agents without a model list of their own offer every published model by default, so a newly added agent's model menu works on first use. ([09e17ed](https://github.com/GDWhisper/dsh-ntr/commit/09e17ed))

### Fixed

- **acp**: the assistant reply no longer folds in the agent's user-message echo. ([129c175](https://github.com/GDWhisper/dsh-ntr/commit/129c175))
- **acp**: the previous answer and its thinking no longer reappear when the user replies later. ([04d172b](https://github.com/GDWhisper/dsh-ntr/commit/04d172b))
- **acp**: a failed Antigravity background subagent surfaces an error notice instead of disappearing silently, and its work and completion are tracked again. ([d0a345a](https://github.com/GDWhisper/dsh-ntr/commit/d0a345a))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.6...v0.4.7

## [0.4.6] - 2026-11-17

这一版让 NTR 会话里的 agent 可以读取本机 DSH 技能，并新增控制这个能力的开关。

### 新增

- **acp**：NTR 会话里的 agent 可以列出并读取本机的 DSH 技能；技能文档按需读取且有长度上限，读取过程只读、不改任何文件。([9ac6839](https://github.com/GDWhisper/dsh-ntr/commit/9ac6839))
- **acp**：设置页新增技能发现的总开关，默认关闭；每个 agent 还可单独关闭，改动立即生效，不必重启进程。([75bae4a](https://github.com/GDWhisper/dsh-ntr/commit/75bae4a))

### 改进

- **client**：设置页左侧的 NTR 入口图标改为双环图标。([b9434d1](https://github.com/GDWhisper/dsh-ntr/commit/b9434d1))

### 修复

- **acp**：工具执行期间，宿主的「准备中」一行直接显示具体操作，不必等到工具结束。([9bad9a7](https://github.com/GDWhisper/dsh-ntr/commit/9bad9a7))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.5...v0.4.6

---

This release lets agents in NTR conversations read the DSH skills on this machine, behind a new switch that controls the capability.

### Added

- **acp**: agents in NTR conversations can list and read the DSH skills on this machine; skill documents are read on demand with a size cap, and reading never changes a file. ([9ac6839](https://github.com/GDWhisper/dsh-ntr/commit/9ac6839))
- **acp**: the settings page gains a master switch for skill discovery, off by default; each agent can also opt out on its own, and a change applies without restarting the process. ([75bae4a](https://github.com/GDWhisper/dsh-ntr/commit/75bae4a))

### Improved

- **client**: the NTR entry in the settings nav uses a double-ring glyph. ([b9434d1](https://github.com/GDWhisper/dsh-ntr/commit/b9434d1))

### Fixed

- **acp**: while a tool runs, the host's preparing row shows the operation instead of waiting for the call to finish. ([9bad9a7](https://github.com/GDWhisper/dsh-ntr/commit/9bad9a7))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.5...v0.4.6

## [0.4.5] - 2026-11-14

这一版把 Antigravity 的子代理接入子智能体面板，并修正后台报告、上下文占用与思考档位显示中几处丢信息的问题。

### 新增

- **acp**：Antigravity 会话派出的子代理进入子智能体面板，运行状态随子会话进展更新。([9ab777c](https://github.com/GDWhisper/dsh-ntr/commit/9ab777c))
- **acp**：点击 Antigravity 子代理条目可查看其子会话工作过程，内容只读。([f690001](https://github.com/GDWhisper/dsh-ntr/commit/f690001))
- **acp**：思考档位按模型分别记录；切换到尚未观测的模型时，思考卡可单独获取该模型的档位。([19ec81f](https://github.com/GDWhisper/dsh-ntr/commit/19ec81f))

### 修复

- **acp**：Antigravity CLI 预设默认跳过工具权限请求，子代理不再卡在无人应答的授权上；已保存的 agent 保持原有启动参数。([6adeb3b](https://github.com/GDWhisper/dsh-ntr/commit/6adeb3b))
- **acp**：Antigravity 回合后输出的等待改为按活动续期，长跑子代理的回答不再被固定时限截断；新增 `agyLateOutputMaxMs` 与 `agyLateOutputCeilingMs` 两个配置项。([e387103](https://github.com/GDWhisper/dsh-ntr/commit/e387103))
- **acp**：多轮 Antigravity 子代理不再在启动数秒后被误判完成；打开运行中的子代理详情会重新读取最新内容。([85d1dfc](https://github.com/GDWhisper/dsh-ntr/commit/85d1dfc))
- **save-gate**：设置在写入途中插件被销毁时按失败上报，不再误报已保存；此时也不再提供排队或强制保存。([269088d](https://github.com/GDWhisper/dsh-ntr/commit/269088d))
- **skills-scan**：符号链接技能在链接本身无法读取时改用其记录的目标解析，不再被静默漏掉。([23bc581](https://github.com/GDWhisper/dsh-ntr/commit/23bc581))
- **acp**：等待后台子代理期间，只有费用的用量更新不再清空上下文占用环。([7d8ef91](https://github.com/GDWhisper/dsh-ntr/commit/7d8ef91))
- **acp**：同一用户请求的后续后台报告不再逐帧丢失，聊天会再次被唤醒接收完整回答。([00546de](https://github.com/GDWhisper/dsh-ntr/commit/00546de))
- **acp**：配置选项缺少模型槽时保留各模型思考档位，其他模型不再显示「尚未连接」。([86d6c2e](https://github.com/GDWhisper/dsh-ntr/commit/86d6c2e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.4...v0.4.5

---

This release brings Antigravity subagents into the subagent panel and fixes several places where background reports, context occupancy, and thought-level display lost information.

### Added

- **acp**: subagents dispatched by an Antigravity session show up in the subagent panel, and their state follows the child session's progress. ([9ab777c](https://github.com/GDWhisper/dsh-ntr/commit/9ab777c))
- **acp**: opening an Antigravity subagent entry shows the child session's work as a read-only step view. ([f690001](https://github.com/GDWhisper/dsh-ntr/commit/f690001))
- **acp**: thought levels are recorded per model; switching to a model that was never observed lets the thought card fetch that model's levels on demand. ([19ec81f](https://github.com/GDWhisper/dsh-ntr/commit/19ec81f))

### Fixed

- **acp**: the Antigravity CLI preset skips tool permission prompts by default, so subagents no longer hang on an approval nobody can answer; saved agents keep their existing launch arguments. ([6adeb3b](https://github.com/GDWhisper/dsh-ntr/commit/6adeb3b))
- **acp**: Antigravity's post-turn output watch now renews on activity, so a long-running subagent's answer is no longer cut off by a fixed deadline; two new config keys, `agyLateOutputMaxMs` and `agyLateOutputCeilingMs`, tune the windows. ([e387103](https://github.com/GDWhisper/dsh-ntr/commit/e387103))
- **acp**: a multi-turn Antigravity subagent is no longer marked completed seconds after it starts; opening the detail of a running child re-reads its latest content. ([85d1dfc](https://github.com/GDWhisper/dsh-ntr/commit/85d1dfc))
- **save-gate**: a settings save whose plugin is disposed mid-write reports failure instead of claiming it was saved, and a disposed gate no longer offers queue or force options. ([269088d](https://github.com/GDWhisper/dsh-ntr/commit/269088d))
- **skills-scan**: a symlinked skill whose link itself cannot be read now falls back to its recorded target instead of being dropped silently. ([23bc581](https://github.com/GDWhisper/dsh-ntr/commit/23bc581))
- **acp**: while the chat waits for a background subagent, a cost-only usage tick no longer blanks the context occupancy ring. ([7d8ef91](https://github.com/GDWhisper/dsh-ntr/commit/7d8ef91))
- **acp**: later background reports for the same user request are no longer dropped frame by frame; the chat wakes again to receive the full answer. ([00546de](https://github.com/GDWhisper/dsh-ntr/commit/00546de))
- **acp**: a configOptions answer without a model slot keeps the per-model thought map instead of resetting every other model to "not connected yet". ([86d6c2e](https://github.com/GDWhisper/dsh-ntr/commit/86d6c2e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.4...v0.4.5

## [0.4.4] - 2026-11-11

这一版把 Antigravity 回合结束后才完成的回答接回聊天，归档对话也会及时释放 agent 进程。

### 新增

- **acp**：Antigravity 会话在回合结束后完成的定时任务与子代理工作，其回答作为后台报告自动进入聊天；下一轮开头的重复回放会被吞掉，已完成的工具卡也不会重开。([a96131e](https://github.com/GDWhisper/dsh-ntr/commit/a96131e))
- **acp**：插件配置新增 `agyLateOutput` 开关，可关闭 Antigravity 回合后输出的回收，默认开启。([1c9ae6c](https://github.com/GDWhisper/dsh-ntr/commit/1c9ae6c))

### 改进

- **acp**：在侧栏归档对话后，对应的 agent 进程随之释放；正在跑的回合先取消、结算后再挂起，需要时下一条消息照常恢复，不支持会话恢复的 agent 保持原样。([e55fe37](https://github.com/GDWhisper/dsh-ntr/commit/e55fe37))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.3...v0.4.4

---

This release brings Antigravity's post-turn answers back into the chat and frees agent processes promptly when conversations are archived.

### Added

- **acp**: in an Antigravity session, scheduled and sub-agent work that finishes after the turn ends arrives in the chat as a background report; the replayed copy at the start of the next prompt is swallowed, and no second tool card opens for a completed call. ([a96131e](https://github.com/GDWhisper/dsh-ntr/commit/a96131e))
- **acp**: the plugin config accepts an `agyLateOutput` switch that turns off Antigravity's post-turn output recovery; it is on by default. ([1c9ae6c](https://github.com/GDWhisper/dsh-ntr/commit/1c9ae6c))

### Improved

- **acp**: archiving a conversation in the sidebar releases its agent process; a running turn is cancelled first and parked once it settles, the next message resumes as usual, and agents without session recovery stay untouched. ([e55fe37](https://github.com/GDWhisper/dsh-ntr/commit/e55fe37))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.3...v0.4.4

## [0.4.3] - 2026-11-10

这一版修正对话显示与会话恢复中几处容易误导人的提示。

### 修复

- **acp**：工具卡不再把正常调用显示成错误：首次使用时的「未知工具 / 已添加工具」成对提示消失，插件热重载后也不会整批报错。([b1437f1](https://github.com/GDWhisper/dsh-ntr/commit/b1437f1)) ([#12](https://github.com/GDWhisper/dsh-ntr/issues/12))
- **acp**：宿主内部的辅助请求不再作为隐藏用户消息转给 agent，对话只转述你写的内容。([b1437f1](https://github.com/GDWhisper/dsh-ntr/commit/b1437f1))
- **acp**：后台报告被长度上限截断后，运行结束时再送完整总结，后续内容不再丢失。([66e5a99](https://github.com/GDWhisper/dsh-ntr/commit/66e5a99))
- **acp**：重启 DSH 后恢复 NTR 会话，已完成的后台子代理保持已完成，不再变回运行中；恢复后也不会多出一轮后台任务提示。([4d2ac9d](https://github.com/GDWhisper/dsh-ntr/commit/4d2ac9d))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.2...v0.4.3

---

This release fixes several misleading signals in conversation display and in session recovery.

### Fixed

- **acp**: tool cards no longer report a normal call as an error — the first-use "unknown tool" / "tool added" pair is gone, and a plugin hot reload no longer fails every card. ([b1437f1](https://github.com/GDWhisper/dsh-ntr/commit/b1437f1)) ([#12](https://github.com/GDWhisper/dsh-ntr/issues/12))
- **acp**: host-internal auxiliary requests are no longer forwarded to the agent as a hidden user message; the conversation only carries what you write. ([b1437f1](https://github.com/GDWhisper/dsh-ntr/commit/b1437f1))
- **acp**: a background report cut by the length limit delivers its full summary once the run settles, so the tail is no longer lost. ([66e5a99](https://github.com/GDWhisper/dsh-ntr/commit/66e5a99))
- **acp**: resuming an NTR conversation after a host restart keeps finished background subagents finished instead of running again, and no background-task notice appears on resume. ([4d2ac9d](https://github.com/GDWhisper/dsh-ntr/commit/4d2ac9d))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.2...v0.4.3

## [0.4.2] - 2026-11-09

后台工作线程不再占用主对话，报告到达后进入聊天；工具卡在调用进行中提前显示命令；更新卡在安装前预览发布说明；新增 Antigravity CLI 预设。

### 新增

- **update**：设置页的更新卡在安装前预览目标版本的发布说明，按界面语言展示，并给出发布页链接。([d34bc25](https://github.com/GDWhisper/dsh-ntr/commit/d34bc25))
- **acp**：添加 agent 页新增 Antigravity CLI 预设，启动命令为 `agy acp`。([3acfb6f](https://github.com/GDWhisper/dsh-ntr/commit/3acfb6f))

### 改进

- **acp**：工具调用还在运行时，工具卡就显示该次调用的真实命令。([cbf63bd](https://github.com/GDWhisper/dsh-ntr/commit/cbf63bd))
- **acp**：派出的后台 worker 运行期间，主对话保持可用，本轮不再被它占用。([ae45e2d](https://github.com/GDWhisper/dsh-ntr/commit/ae45e2d))
- **acp**：后台 worker 静默后，它的报告作为一条对话消息进入聊天。([70c0dd8](https://github.com/GDWhisper/dsh-ntr/commit/70c0dd8))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.1...v0.4.2

---

Detached workers no longer hold the chat, and their reports arrive in the chat; tool cards show the real command while the call runs; the update card previews release notes before installing; a new Antigravity CLI preset is available.

### Added

- **update**: the settings update card previews the target version's release notes before installing, in the interface language, with a release-page link. ([d34bc25](https://github.com/GDWhisper/dsh-ntr/commit/d34bc25))
- **acp**: the add-agent page offers an Antigravity CLI preset, launched as `agy acp`. ([3acfb6f](https://github.com/GDWhisper/dsh-ntr/commit/3acfb6f))

### Improved

- **acp**: a running tool card shows the call's real command while the tool still runs. ([cbf63bd](https://github.com/GDWhisper/dsh-ntr/commit/cbf63bd))
- **acp**: the main chat stays usable while a detached worker runs and no longer holds the turn. ([ae45e2d](https://github.com/GDWhisper/dsh-ntr/commit/ae45e2d))
- **acp**: once a background worker goes quiet, its report arrives in the chat as a conversation message. ([70c0dd8](https://github.com/GDWhisper/dsh-ntr/commit/70c0dd8))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.1...v0.4.2

## [0.4.1] - 2026-11-08

NTR 会话标题默认带 [NTR] 徽标；切换模型不再串用思考等级，同步子代理的回合就地收尾，工具卡不再刷屏。

### 改进

- **acp**：NTR 会话自动生成的标题默认带 `[NTR] ` 前缀，侧栏一眼可辨，设置页可关闭。([c8fc168](https://github.com/GDWhisper/dsh-ntr/commit/c8fc168))

### 修复

- **acp**：工具卡统一成一个固定名称，原始命令保留在参数里，新宿主上不再为每条命令刷出一对「未知工具」提示。([284ca6d](https://github.com/GDWhisper/dsh-ntr/commit/284ca6d))
- **acp**：同步子代理在回答返回时就结束本轮，不再在已完成的回答后面追加「已转交后台任务」的说明。([02286c9](https://github.com/GDWhisper/dsh-ntr/commit/02286c9))
- **acp**：切换模型后不再沿用上一个模型的思考等级，首轮用新模型自己的默认值。([a1d40af](https://github.com/GDWhisper/dsh-ntr/commit/a1d40af))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.0...v0.4.1

---

NTR session titles carry the [NTR] badge by default; a model switch no longer keeps a stale thought level, synchronous subagents close their turn in place, and tool cards stop flooding the stream.

### Improved

- **acp**: generated NTR session titles carry the `[NTR] ` prefix by default, so they stand out in the sidebar; a settings toggle turns it off. ([c8fc168](https://github.com/GDWhisper/dsh-ntr/commit/c8fc168))

### Fixed

- **acp**: tool cards share one fixed name and keep the original command in their arguments, so newer hosts no longer emit an "unknown tool" pair for every command. ([284ca6d](https://github.com/GDWhisper/dsh-ntr/commit/284ca6d))
- **acp**: a synchronous subagent's turn closes when its answer returns instead of appending a "deferred to a background task" line under a complete reply. ([02286c9](https://github.com/GDWhisper/dsh-ntr/commit/02286c9))
- **acp**: switching models no longer carries the previous model's thought level; the first turn runs the new model's own default. ([a1d40af](https://github.com/GDWhisper/dsh-ntr/commit/a1d40af))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.4.0...v0.4.1

## [0.4.0] - 2026-11-07

NTR 对话新增子代理面板：头部触发器、六状态清单与只读详情；斜杠菜单接入 agent 技能；连接测试失败时报告原因。

### 新增

- **acp**：连接测试失败时报告原因分类（未安装、安装失败、启动失败、超时、握手失败）与 stderr 尾部。([4e5194e](https://github.com/GDWhisper/dsh-ntr/commit/4e5194e))
- **acp**：NTR 会话跟踪外部子代理的生命周期状态，取消、回合结束、释放、关闭等路径写入终态，状态行不会停在运行中。([36189de](https://github.com/GDWhisper/dsh-ntr/commit/36189de))
- **acp**：NTR 视图显示只读子代理条：状态徽标、类型、经过时间与工具调用数，最新派发在前。([d60b44c](https://github.com/GDWhisper/dsh-ntr/commit/d60b44c))
- **acp**：ACP 对话的头部显示子代理触发器与六状态只读清单，累计数与运行数分开统计；面板无法服务的形状回落宿主组件。([a4a3bcf](https://github.com/GDWhisper/dsh-ntr/commit/a4a3bcf))
- **acp**：子代理清单可打开只读详情，查看单个 worker 的派发参数与终态。([a678e74](https://github.com/GDWhisper/dsh-ntr/commit/a678e74))
- **acp**：斜杠菜单列出 agent 的技能，选中后向草稿插入技能引用；命令行与技能行冲突时命令优先。([c931fb1](https://github.com/GDWhisper/dsh-ntr/commit/c931fb1))
- **acp**：子代理详情按 worker 折叠成与主转录一致的块：消息、思考、工具卡、计划与事件卡，另有原始事件切换。([9db8917](https://github.com/GDWhisper/dsh-ntr/commit/9db8917))
- **acp**：子代理详情的名称、徽标与计数固定在滚动区外，流从最新帧打开，读者停在底部时跟随直播更新。([bbf3e7a](https://github.com/GDWhisper/dsh-ntr/commit/bbf3e7a))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.10...v0.4.0

---

### Added

- **acp**: connection tests report why they failed — classified as not installed, install failed, start failed, timeout, or handshake failed — plus the stderr tail. ([4e5194e](https://github.com/GDWhisper/dsh-ntr/commit/4e5194e))
- **acp**: NTR conversations track an external subagent's lifecycle; cancel, turn end, release and close write a terminal state, so a row never stays running. ([36189de](https://github.com/GDWhisper/dsh-ntr/commit/36189de))
- **acp**: the NTR view shows a read-only subagent strip with a state badge, type, elapsed time and tool-call count, newest dispatch first. ([d60b44c](https://github.com/GDWhisper/dsh-ntr/commit/d60b44c))
- **acp**: ACP conversations get their own subagent trigger in the header with a six-state read-only list; cumulative and running counts stay apart, and a shape the panel cannot serve falls back to the host component. ([a4a3bcf](https://github.com/GDWhisper/dsh-ntr/commit/a4a3bcf))
- **acp**: the subagent list opens a read-only detail for one worker with its dispatch arguments and terminal state. ([a678e74](https://github.com/GDWhisper/dsh-ntr/commit/a678e74))
- **acp**: the slash menu lists the agent's skills; picking one inserts a skill reference into the draft, and commands win over skills on a same-source conflict. ([c931fb1](https://github.com/GDWhisper/dsh-ntr/commit/c931fb1))
- **acp**: the subagent detail folds each worker's stream into the same blocks as the main transcript — messages, reasoning, tool cards, plan and event cards — with a raw-events toggle. ([9db8917](https://github.com/GDWhisper/dsh-ntr/commit/9db8917))
- **acp**: the subagent detail pins its name, badge and counters outside the scrollport; the stream opens at the newest frame and follows live updates while the reader stays at the bottom. ([bbf3e7a](https://github.com/GDWhisper/dsh-ntr/commit/bbf3e7a))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.10...v0.4.0

## [0.3.10] - 2026-11-06

带工具调用的回合恢复正常：跑完、给出回答，工具卡显示真实输出（[#10](https://github.com/GDWhisper/dsh-ntr/issues/10)）；NTR 会话的侧边栏标题自动取首条用户消息（[#11](https://github.com/GDWhisper/dsh-ntr/issues/11)）。

### 修复

- **acp**：派了后台 worker 的回合，在 worker 卡着一个未完成的工具调用时改用更长的静默窗等它（`backgroundTaskToolMs`，默认 30 分钟），迟到的报告不再丢。([3151282](https://github.com/GDWhisper/dsh-ntr/commit/3151282))
- **acp**：带工具调用的回合跑完并给出正文回答，不再在工具卡之后立刻结束、界面只显示「已完成」。([0aac54a](https://github.com/GDWhisper/dsh-ntr/commit/0aac54a)) ([#10](https://github.com/GDWhisper/dsh-ntr/issues/10))
- **acp**：宿主的记忆召回一类上下文注入不再进入 NTR 会话的消息记录。([0aac54a](https://github.com/GDWhisper/dsh-ntr/commit/0aac54a)) ([#10](https://github.com/GDWhisper/dsh-ntr/issues/10))
- **acp**：聊天里的工具卡显示该次调用的真实输出，不再是「ran inside the ACP agent process」占位文字。([864ccb3](https://github.com/GDWhisper/dsh-ntr/commit/864ccb3)) ([#10](https://github.com/GDWhisper/dsh-ntr/issues/10))
- **acp**：NTR 会话的侧边栏标题自动取首条用户消息。([713ec0f](https://github.com/GDWhisper/dsh-ntr/commit/713ec0f)) ([#11](https://github.com/GDWhisper/dsh-ntr/issues/11))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.9...v0.3.10

---

### Fixed

- **acp**: a turn that dispatched a background worker waits on a longer silence window while the worker sits inside an unfinished tool call (`backgroundTaskToolMs`, 30 minutes by default), so a late report is no longer lost. ([3151282](https://github.com/GDWhisper/dsh-ntr/commit/3151282))
- **acp**: a turn that calls a tool runs to completion and answers in prose instead of ending right after the tool card with only "已完成" in the UI. ([0aac54a](https://github.com/GDWhisper/dsh-ntr/commit/0aac54a)) ([#10](https://github.com/GDWhisper/dsh-ntr/issues/10))
- **acp**: host context injections such as memory recalls no longer enter an NTR conversation's message record. ([0aac54a](https://github.com/GDWhisper/dsh-ntr/commit/0aac54a)) ([#10](https://github.com/GDWhisper/dsh-ntr/issues/10))
- **acp**: a tool card in the chat shows that call's real output instead of the "ran inside the ACP agent process" pointer. ([864ccb3](https://github.com/GDWhisper/dsh-ntr/commit/864ccb3)) ([#10](https://github.com/GDWhisper/dsh-ntr/issues/10))
- **acp**: an NTR session's sidebar title comes from its first user message. ([713ec0f](https://github.com/GDWhisper/dsh-ntr/commit/713ec0f)) ([#11](https://github.com/GDWhisper/dsh-ntr/issues/11))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.9...v0.3.10

## [0.3.9] - 2026-11-05

修复 DSH 0.2.2 及更新版本上 NTR 会话无法发送消息的问题。

### 修复

- **acp**：DSH 0.2.2 及更新版本上的 NTR 会话恢复正常发送消息，不再在发送时以路由错误失败。([889cc20](https://github.com/GDWhisper/dsh-ntr/commit/889cc20))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.8...v0.3.9

---

NTR conversations send normally again on DSH 0.2.2 and newer.

### Fixed

- **acp**: NTR conversations on DSH 0.2.2 and newer send messages normally instead of failing with a route error. ([889cc20](https://github.com/GDWhisper/dsh-ntr/commit/889cc20))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.8...v0.3.9

## [0.3.8] - 2026-11-05

### 新增

- **acp**：agent 因频率限制拒绝本轮时，输入框上方显示一行「agent 已限流」，正文用 agent 自己写的说明（含重置时间）；没有按钮，切换模型走 composer 里的模型菜单。
- **acp**：agent 以 `refusal` 拒绝本轮且没有正文时，说明里带上 agent 自己给出的理由，不再只说「没有可见输出」。

### 修复

- **acp**：guard 剥离 `runtime-context`、`agent-instructions`、`skill-catalog`、`plugin` 四类来源；只含 `runtime-context` 的唤醒轮以空批次进入，工具续跑步只把过滤后的工具消息交给 adapter，两者都不再以 `blocked` 收尾。([32b8081](https://github.com/GDWhisper/dsh-ntr/commit/32b8081))

---

### Added

- **acp**: when the agent refuses a turn because it is rate limited, one row above the input box says "agent 已限流" and repeats the agent's own message (reset time included); there is no button — switching models stays in the composer's model menu.
- **acp**: when the agent refuses a turn with no prose, the note quotes the agent's own reason instead of only saying "no visible output".

### Fixed

- **acp**: the guard strips `runtime-context`, `agent-instructions`, `skill-catalog`, and `plugin`; a `runtime-context`-only wake turn enters with an empty batch, and tool continuations pass only filtered tool messages to the adapter, so neither ends as `blocked`. ([32b8081](https://github.com/GDWhisper/dsh-ntr/commit/32b8081))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.7...v0.3.8

## [0.3.7] - 2026-11-05

CodeBuddy 的每个聊天会话使用独立子进程，多会话并行互不影响；回合进行中保存配置不再打断对话，暂存、失败与重试都能看见。

### 新增

- **acp**：CodeBuddy 的每条聊天会话使用独立 ACP 子进程，多会话各自独立运行；目录探测使用一次性进程，探测结束立即回收。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：首轮失败并回滚的会话立即回收自己的子进程，不在后台常驻；会话关闭但 `session/prompt` 尚未结算时，回收与工作区搬迁保留进程，直到请求落地。空闲释放只等 live 或 released 会话上的待答请求，已关闭会话的残留请求不阻止进程回收。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：单个子进程启动失败、同一 agent 还有健康进程时，仍然写一条含 `failed to start` 的错误日志，同一条失败不重复提示。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：测试新增 A1 集成用例，覆盖每会话一进程、停止窗口、首轮回收、未结算 prompt 保护、空闲释放越过已关闭会话的待答请求、恢复在途归属、聚合状态、启动失败通知与 fork 禁用。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：保存 NTR agent 配置时若目标 agent 正在跑回合，可以选「回合结束后保存」或「立即保存并中断」；选择回合后保存会冻结点击时的配置，继续编辑则取消暂存并提示重新保存。
- **acp**：保存结果在页顶提示：失败、等待过期、被拒绝、强制保存只完成一部分都常驻并给出重试或强制保存；成功短暂显示后自动消失。
- **acp**：删除或停止 agent 前显示将影响的会话数。
- **acp**：多个 agent 有暂存时可「全部立即保存」；确认卡列出会被中断的 Agent 与各自会话数，部分失败会列出未写入的 agent。
- **acp**：同一帧多个 agent 保存成功只显示一条成功行，正文列出保存的 agent 名；超过 3 个时列前 3 个并注明总数。
- **acp**：删除 agent 后，它的暂存保存显示单独的「该 Agent 已被删除」行，只给关闭。

### 改进

- **acp**：停止、保存或删除 agent 时进入停止窗口；窗口内到达的消息直接失败，不排队，停止完成后下一条消息新建进程。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：恢复在途时复用同一个 ACP 会话，不新建第二个；会话归属丢失时返回 `session_orphaned`，下一条消息重新创建，不落到其他会话的进程。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：同一 agent 的多进程状态聚合成一条：任一进程可用即为可用，全部崩溃或释放为已停止；单条启动失败不会拖累健康 agent 的聚合状态。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：CodeBuddy 的 fork 能力关闭，分支入口禁用；即使对端声明支持，请求也返回 `fork_unsupported`。([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**：活动回合期间 HMR 替换被延迟，回合结束后自动重试，连续失败或回合长时间不结束会提示一次；插件设置保存可选择延后。DSH 设置写入本身不经本仓拦截，宿主补丁到位前不会自动排队。
- **acp**：同一 agent 连续保存时，旧的暂存不会在回合结束后覆盖新值；删除 agent 会先取消它的暂存，避免配置被写回。
- **acp**：单个 agent 的「立即保存」只处理该 agent，不再顺带写入其它 agent 的暂存；全局冲刷仍走「全部立即保存」。
- **acp**：保存与删除在无法写盘时明确失败，不再静默成功；写盘失败时内存保持旧配置。
- **acp**：只有门禁明确报告可用时才按门禁活动会话判断空闲，否则改用本地会话，避免把不完整快照当成空闲证据。
- **acp**：关闭的失败 / 过期提示刷新后不再出现；同一 agent 的新保存会清掉它旧的失败提示与「已取消暂存」行。
- **acp**：取消暂存与重试保存只在收到明确结果时算成功；被新保存取代的取消不再显示成用户取消。
- **acp**：删除或停止 agent 后，迟到的模型探测结果不再写回目录。

### 修复

- **acp**：切换超时处理方式不再改写已保存的等待时长；「不等待」在切到「超时中止」时只在运行时按 30 秒生效，切回「自动推进」或重启后仍是「不等待」。已被旧版本写成 30 秒的记录需要重新选择一次「不等待」。

---

Each CodeBuddy chat session runs in its own process, so sessions run in parallel without affecting each other; a save still does not interrupt a running conversation, and held saves, failures and retries are all visible.

### Added

- **acp**: each CodeBuddy chat session runs in its own ACP child process, and catalog probes use a one-shot process that is reclaimed as soon as the probe ends. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: a session that fails its first turn and rolls back reclaims its child immediately instead of leaving it resident; while `session/prompt` is still unanswered, pruning and workspace moves keep the process alive until the request settles. Idle release counts only prompts on live or released sessions, so a leftover request on a closed session does not block reclaiming the process. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: when one child fails to start while a sibling is healthy, the plugin still logs one error line containing `failed to start`, and the same failure is not reported again. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: new A1 integration tests cover one process per session, the stopping window, first-turn rollback, unanswered prompt protection, idle release past a closed session's unanswered prompt, in-flight resume ownership, aggregate status, start-failure notices and disabled fork. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: when the target agent has a running turn, saving its settings offers "save after turns" or "save now and interrupt"; the deferred save freezes the values at click time, and editing the form cancels it and asks for a new save.
- **acp**: save results appear at the page top: failure, expiry, refusal and a partly completed forced save stay until dismissed with a retry or force action; success hides itself shortly.
- **acp**: removing or stopping an agent now shows how many sessions it will affect.
- **acp**: when several agents have held saves, "save all now" offers one confirmation that lists the agents to interrupt and their session counts; a partial failure lists the agents that were not written.
- **acp**: successful saves for several agents in the same frame collapse into one success line that lists the saved agent names; beyond three it shows the first three plus the total.
- **acp**: after an agent is deleted, its held save shows a dedicated "this agent was deleted" line with a close action only.

### Improved

- **acp**: stopping, saving or deleting an agent opens a stopping window; messages arriving in that window fail immediately and are not queued, and the next message starts a new process after the stop completes. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: an in-flight resume reuses the same ACP session and creates no second one; a lost session ownership returns `session_orphaned`, and the next message creates a new session and does not fall back to another session's process. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: the status of several processes for one agent is aggregated into one view: any usable process makes the agent usable, and a fully crashed or released set reports stopped; a single start failure keeps a healthy agent's aggregate status usable. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: fork is disabled for CodeBuddy, the branch entry is disabled, and a request returns `fork_unsupported` even if the peer advertises support. ([ee78ac2](https://github.com/GDWhisper/dsh-ntr/commit/ee78ac2))
- **acp**: HMR replacement is delayed while a turn is active and retries after it ends, with one notice when retries fail or the turn never ends; plugin setting saves can be deferred. DSH setting writes themselves are not intercepted by this plugin, so the host must patch its write chain before they queue automatically.
- **acp**: a newer save of the same agent invalidates the older held snapshot, and deleting an agent cancels its held save first, so the removed settings are not written back.
- **acp**: "save now" for a single agent only handles that agent and no longer flushes other agents' held saves; a global flush still happens through "save all now".
- **acp**: saving and deleting now fail explicitly when nothing can be written, instead of reporting success; a failed write keeps the old definition in memory.
- **acp**: idle checks trust the gate's active sessions only when the gate reports itself available; otherwise the UI falls back to local sessions and no longer treats an incomplete snapshot as evidence of idleness.
- **acp**: closed failure and expiry banners stay closed after a reload; a new save of the same agent clears its old failure line and its "staging cancelled" line.
- **acp**: cancelling a held save and retrying a save count as successful only on an explicit result; a cancellation superseded by a newer save is no longer shown as a user cancellation.
- **acp**: after an agent is deleted or stopped, late model probe results are no longer written back to the catalog.

### Fixed

- **acp**: switching the timeout action no longer rewrites the saved wait window; "no wait" runs as a 30-second floor only while "time out and abort" is active, and "auto-advance" or a restart still reports "no wait". Records an older build already rewrote to 30 seconds must be set back to "no wait" once.

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.6...v0.3.7

## [0.3.6] - 2026-11-02

子智能体清单能看出后台任务还在不在跑。

### 改进

- **acp**：子智能体清单里还在跑的后台任务会亮起运行中的圆点，任务结束或本轮收口后回到空闲；刷新页面后仍在跑的任务也照样亮着。([669aa91](https://github.com/GDWhisper/dsh-ntr/commit/669aa91))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.5...v0.3.6

---

The subagent catalog shows whether a background worker is still running.

### Improved

- **acp**: background workers that are still running show the running dot in the subagent catalog, and go back to idle when they finish or the turn closes; a page reload keeps showing the live state. ([669aa91](https://github.com/GDWhisper/dsh-ntr/commit/669aa91))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.5...v0.3.6

## [0.3.5] - 2026-11-01

后台任务可见、等得到结果；重启 DSH 不丢会话；新会话首轮按当前显示的模式执行。

### 新增

- **catalog**：后台派出的 agent 进入子智能体清单，条目只读。([459bc73](https://github.com/GDWhisper/dsh-ntr/commit/459bc73))

### 改进

- **chat**：后台任务持续汇报时，回合不再提前收口。([a8a6d32](https://github.com/GDWhisper/dsh-ntr/commit/a8a6d32))

### 修复

- **chat**：新会话首轮按当前显示的模式执行。([680953e](https://github.com/GDWhisper/dsh-ntr/commit/680953e))
- **acp**：关闭 DSH 后会话可恢复，退出不再拖长。([f4abd8e](https://github.com/GDWhisper/dsh-ntr/commit/f4abd8e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.4...v0.3.5

---

Background workers are visible and get to finish their answer; restarting DSH no longer drops conversations; a new conversation starts in the mode already displayed.

### Added

- **catalog**: detached workers show up in the subagent catalog as read-only entries. ([459bc73](https://github.com/GDWhisper/dsh-ntr/commit/459bc73))

### Improved

- **chat**: turns stay open while a background worker keeps reporting. ([a8a6d32](https://github.com/GDWhisper/dsh-ntr/commit/a8a6d32))

### Fixed

- **chat**: the first turn of a new conversation runs in the displayed mode. ([680953e](https://github.com/GDWhisper/dsh-ntr/commit/680953e))
- **acp**: conversations stay recoverable after the host exits, and shutdown is prompt. ([f4abd8e](https://github.com/GDWhisper/dsh-ntr/commit/f4abd8e))

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.4...v0.3.5

## [0.3.4] - 2026-11-01

底部的模型选择不再被思考等级顶掉；上一条还在生成时插入的消息也能正常接上，不会当场失败。

### 修复

- **模型选择不再被思考等级顶掉**：有的智能体把思考等级标成了模型分类，之前底部的模型选择会整块换成思考清单，导致每条消息都发不出去；现在模型位置只认真正的模型选项，被挤掉的选项照样能在额外配置里选到，实在分不清时照常发送而不是拦下这一轮。([3ab1b6e](https://github.com/GDWhisper/dsh-ntr/commit/3ab1b6e)) ([#8](https://github.com/GDWhisper/dsh-ntr/issues/8))
- **生成中插入的消息会被接上**：上一条回复还在生成时再发一条消息，之前这一轮直接失败、消息被丢掉；现在会先停住当前这轮，等对方收住后把这条作为下一条发出去。([97c1f0f](https://github.com/GDWhisper/dsh-ntr/commit/97c1f0f))

## [0.3.3] - 2026-11-01

CodeBuddy 的后台任务现在会把答案交回主对话，图片可以直接发给 agent，底部的生成速度也不再被工具等待拖慢。

### 新增

- **图片随消息发给 agent**：消息里带的图片会作为图片内容转发给 agent，文字与图片的顺序保持不变；agent 不支持图片输入时直接说明原因并拦下这一轮，不会把残缺的消息发出去，首轮也不会因此把会话锁死。([03a47ff](https://github.com/GDWhisper/dsh-ntr/commit/03a47ff))
- **消息可以并进后台任务**：CodeBuddy 正在跑后台任务时发来的消息会被并进那次运行，回合等后台收尾再把正文补进当前对话，不再一发出就结束、答案只剩在 NTR 视图里。([3e236df](https://github.com/GDWhisper/dsh-ntr/commit/3e236df))

### 改进

- **底部生成速度按连续输出计**：`x tok/s` 只统计连续写字的段落，工具等待与审批停顿不再把速度拖到很低；这一轮的读数随后续打开会话保留，刷新页面回来还是同一个值。([733e14a](https://github.com/GDWhisper/dsh-ntr/commit/733e14a))

### 修复

- **分支按钮恢复可用**：点分支按钮不再报错，分叉照常带上 agent 上下文。([b846fa7](https://github.com/GDWhisper/dsh-ntr/commit/b846fa7))
- **后台运行迟到的正文不再算成别的回答**：已经结束等待的后台运行如果又开口，它的话只留在 NTR 视图，不会被当成当前这一轮的回答；这一轮确实没有可见输出、又可能是被后台运行吞掉时，会说明去 NTR 视图看，而不是只说 agent 没有反应。([91704cc](https://github.com/GDWhisper/dsh-ntr/commit/91704cc))
- **交给后台 worker 的活儿也等得到答案**：CodeBuddy 把任务派给后台 worker 时，回合会一直开着直到 worker 报回结果，最终答案出现在主对话里而不是只在 NTR 视图；并行派了多个 worker 会等齐，取消或下一轮不会收进迟到的答案，真没有答案时直接说明。([81b30e8](https://github.com/GDWhisper/dsh-ntr/commit/81b30e8))

## [0.3.2] - 2026-10-31

NTR 会话现在自己接管消息动作与分支，挂起会话在界面上可见、可恢复，DSH 重启后也不丢。

### 新增

- **composer 显示上下文占用**：ACP 会话里也能看到 agent 报告的上下文占用环，不再只有原生会话有。([2f7e111](https://github.com/GDWhisper/dsh-ntr/commit/2f7e111))
- **挂起会话横幅与恢复按钮**：进程被回收后输入框上方会说明会话已挂起，点「恢复」即可唤醒，不必先发一条消息。([d39adcb](https://github.com/GDWhisper/dsh-ntr/commit/d39adcb))
- **空闲释放窗口可配置**：设置页「进程」分区用 1–60 分钟滑块决定空闲多久回收进程，保存后对运行中的进程立即生效；智能体里的同名设置改为「留空跟随全局」。([6663b84](https://github.com/GDWhisper/dsh-ntr/commit/6663b84))
- **NTR 会话接管消息动作与分支**：点赞/点踩图标不再出现在 NTR 会话里；分支按钮改为带上 agent 上下文，子会话会记住父会话的内容，失败时就地说明原因。([97bc761](https://github.com/GDWhisper/dsh-ntr/commit/97bc761))

### 改进

- **挂起会话改偏好不再唤醒进程**：模型、思考等级、mode 改完立刻显示，进程只在你发消息或点「恢复」时回来。([61b5d77](https://github.com/GDWhisper/dsh-ntr/commit/61b5d77))
- **重启 DSH 不丢挂起会话**：会话记录随插件落盘，重启后横幅、恢复按钮与下一条消息的自动恢复都还在。([bcbb9d7](https://github.com/GDWhisper/dsh-ntr/commit/bcbb9d7))

### 修复

- **恢复后模型芯片不再回跳**：在挂起会话上换过模型或思考等级，恢复生成时不会又显示成旧值。([7eefac4](https://github.com/GDWhisper/dsh-ntr/commit/7eefac4))
- **分支按钮在旧宿主上不再消失**：宿主换了图标导出名时按钮照常显示可点。([f23cf3f](https://github.com/GDWhisper/dsh-ntr/commit/f23cf3f))
- **NTR 界面不再串到普通会话**：NTR 页签与上下文占用环只在 NTR 会话里出现，普通会话回到原生界面。([7e113a8](https://github.com/GDWhisper/dsh-ntr/commit/7e113a8))

## [0.3.1] - 2026-10-29

设置页现在有一份独立的运行日志，agent 的运行消息不再占用顶部通知横幅；内置更新也能识别通过 registry 安装的插件。

### 新增

- **设置页运行日志**：agent 的运行消息（会话挂起、回合超时、长时间无响应等）集中记录在「日志」标签，新消息在前、最多保留 200 条（刷新页面后清空），未读有提示。([8933ecf](https://github.com/GDWhisper/dsh-ntr/commit/8933ecf))

### 改进

- **顶部通知只报操作失败**：横幅只保留你自己操作的失败（检测、保存、探测、更新、权限答复等），不再被 agent 的运行消息覆盖。([8933ecf](https://github.com/GDWhisper/dsh-ntr/commit/8933ecf))

### 修复

- **内置更新能识别 registry 安装**：当宿主把安装来源记成「包名@版本」时，不再误判为源码安装，更新卡可以正常检查并安装。([b5ab2cd](https://github.com/GDWhisper/dsh-ntr/commit/b5ab2cd))
- **会话挂起原因分别说明**：agent 空闲退出时不再误报「进程已退出」，工作区切换、恢复失败、卡死与崩溃在日志里各自说明。([8933ecf](https://github.com/GDWhisper/dsh-ntr/commit/8933ecf))

## [0.3.0] - 2026-10-29

插件现在能在设置页里自己更新，卡死的回合会自动结束，还多了一个 Cursor CLI 预设。

### 新增

- **内置更新**：设置页的版本徽标会检查新版本并可直接安装，按提示重启 DSH 生效。([f9095d1](https://github.com/GDWhisper/dsh-ntr/commit/f9095d1))
- **卡死的回合自动结束**：agent 长时间没有任何动静时，这一轮会自动结束并说明原因，不再让对话永远卡在「进行中」；下一条消息会自动恢复会话，agent 不支持会话恢复时会重置会话并说明上下文已丢失。([dd432c3](https://github.com/GDWhisper/dsh-ntr/commit/dd432c3))
- **Cursor CLI 预设**：装了 Cursor CLI 就能在预设列表里直接选用，新旧两种启动命令都能识别。([b844ddb](https://github.com/GDWhisper/dsh-ntr/commit/b844ddb))

### 改进

- **设置页显示插件版本**：NTR 设置标题上显示当前安装的 dsh-ntr 版本号。([dd432c3](https://github.com/GDWhisper/dsh-ntr/commit/dd432c3))
- **更新的边界说清楚**：源码或本地安装不提供升级，有对话进行中时不会安装，安装被中断时提示刷新确认版本而不是猜一个。([f9095d1](https://github.com/GDWhisper/dsh-ntr/commit/f9095d1))

## [0.2.1] - 2026-10-29

设置页拆成了一次只看一件事的分区，聊天里的 token 数字也不再自相矛盾（[#6](https://github.com/GDWhisper/dsh-ntr/issues/6)）。

### 新增

- **设置页分区导航**：「智能体」「审批时限」「对话外观」分成三个分区，一次只展开一个；连接状态收成页面底部一行，细节要手动点「查看诊断」。([4def8c9](https://github.com/GDWhisper/dsh-ntr/commit/4def8c9))
- **「添加智能体」改为按钮进入**：点按钮才展开填写页，保存成功后自动回到智能体列表。([4def8c9](https://github.com/GDWhisper/dsh-ntr/commit/4def8c9))

### 改进

- **切换分区不丢正在填的内容**：切分区、切「模型 / 连接 / 高级」都只是隐藏，填了一半的东西还在；模型列表只在当前可见时才去读取。([4def8c9](https://github.com/GDWhisper/dsh-ntr/commit/4def8c9))
- **诊断收纳噪音，异常不收纳**：预设来源、「重新检测与刷新」和模式横幅移进「查看诊断」；模式一旦出现异常仍直接显示在页面上方。([4def8c9](https://github.com/GDWhisper/dsh-ntr/commit/4def8c9))
- **「还没读取」和「确认没有」分开提示**：智能体空列表不再一律写成「未配置」。([4def8c9](https://github.com/GDWhisper/dsh-ntr/commit/4def8c9))
- **审批时限分区按可用性出现**：宿主不提供该配置时，导航里不再留一个空分区。([4def8c9](https://github.com/GDWhisper/dsh-ntr/commit/4def8c9))

### 修复

- **聊天里的 token 用量不再离谱**（[#6](https://github.com/GDWhisper/dsh-ntr/issues/6)）：回答旁边的数字改为按输出长度估算，不再把上下文占用当成请求 token，也就不会出现自相矛盾的总量和速度；没有数据来源的缓存命中率直接不显示，而不是显示 0%。上下文占用仍在 NTR 视图里看。([3848188](https://github.com/GDWhisper/dsh-ntr/commit/3848188))

## [0.2.0] - 2026-10-28

审批询问现在直接出现在对话里，每一条都会送到你面前，不会再隐形挂起（[#2](https://github.com/GDWhisper/dsh-ntr/issues/2)）。

### 新增

- **审批卡直接出现在对话里**：agent 要动敏感东西时，询问卡出现在聊天输入框上方，和输入框同宽居中；选项就是 agent 给的那些（包括「始终允许」），点哪个它就收到哪个。([78545b6](https://github.com/GDWhisper/dsh-ntr/commit/78545b6))
- **每条询问都带完整上下文**：卡片标题带工具名和参数摘要（命令、路径等），有等待期限时显示倒计时；多条询问按到达顺序堆叠。([78545b6](https://github.com/GDWhisper/dsh-ntr/commit/78545b6))

### 改进

- **设置页仍是跨会话镜像**：对话没打开时，仍可在「NTR 设置 → 待处理权限请求」里答复，两处看到的是同一批询问。([78545b6](https://github.com/GDWhisper/dsh-ntr/commit/78545b6))
- **取消或关闭会话会结算未答询问**：不再留下永远等不到的卡片。([78545b6](https://github.com/GDWhisper/dsh-ntr/commit/78545b6))

### 修复

- **审批询问不再隐形挂起**（[#2](https://github.com/GDWhisper/dsh-ntr/issues/2)）：任何询问都会在对话里出现，不会再出现「接受了却不显示、会话永久挂起」的情况。([78545b6](https://github.com/GDWhisper/dsh-ntr/commit/78545b6))
- **深色模式下界面配色跟随宿主**：状态点、徽标、diff 行、危险按钮、报错条不再出现浅色块。([7467398](https://github.com/GDWhisper/dsh-ntr/commit/7467398))
- **审批卡与输入框对齐**：不再比输入框宽出一截。([fccd95b](https://github.com/GDWhisper/dsh-ntr/commit/fccd95b))
