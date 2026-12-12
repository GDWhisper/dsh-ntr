# 登录面板改造：视觉重做 + 退出登录（方案）

- **状态**：阶段一、阶段二均已实施（工作区未提交）。实测记录与实施偏差见 §7。
- **视觉稿**：`docs/research/login-mock.html`（git 忽略的临时文件；左栏按源码还原现状，右栏是提案）。
- **已确认的决定**：
  1. 登录状态放名称下方的信息行，行头只留「登录 / 管理 / ⋯」。
  2. 展开区是一块带边框的浅色面板，标题写明是哪个 agent。
  3. 对话卡片：agent 原话留在横幅里，登录面板在淡线之下；成功后换成绿色「已登录」卡；「登录」用蓝色主按钮。
  4. 「登录凭据只保存在 agent 自己的配置中」保留，放在面板底部。
  5. 徽标兼作退出登录入口：悬停 / 聚焦变「退出登录」，点击二次确认。
  6. 「退出登录」是真的退出：运行 agent 自己的退出命令并复核；没核实过命令的 agent 不给入口，徽标只显示状态。
  7. 非 Windows 不给退出入口；不加「用户自填退出命令」的配置项。
  8. 分两阶段实施。

## 1. 为什么

评审结论（代码核对 + 无头 Chrome 渲染 `docs/research/login-mock.html` 的现状栏）：

- **对话卡片里的登录面板没有样式作用域**。设计变量只声明在 `.dwa-root` 上（`src/client/panel/styles.ts`），`.dwa-btn` / `.dwa-hint` / `.dwa-error` / `.dwa-mono` / `.dwa-login-strip` 这些规则只由设置页的 `ensureStyle()` 注入（`src/client/panel.tsx`），而 `login-panel.tsx` 只调 `ensureAcpStyle()`。卡片挂在 `conversation.input.dock`，不在 `.dwa-root` 里：没开过设置页时这些规则一条都不存在；开过后 `--ntr-*` 全部落空，整张卡所有文字继承横幅的错误红、按钮方角、主按钮透明底浅色字。
- **登录成功后卡片仍自称「agent 未登录」**。`AuthBanner` 的闸门只看 `authRefusal`，标题写死。
- **设置页展开区没有视觉结构**。`.dwa-login-method` 在样式表里没有任何规则；命令是裸 `<pre>`；间距全靠行内 `style`；头行两句提示连读。
- **窄面板（360px）下行头被日期撑爆**，agent 名逐字换行（渲染实证）。
- 流程问题：复制失败仍显示「已复制」且不复位；非 Windows 上主按钮必然失败；等待终端窗口时没有状态；报错是宿主原始英文。

## 2. 阶段一：视觉与结构 + 前端流程修正

不改宿主行为，只加两个字段（终端窗口能力、失败原因码）。旧宿主半区字段缺失时保持现状。

### 2.1 样式作用域（根因）

- `src/client/panel/styles.ts`：设计变量块的选择器改为 `.dwa-root, .dwa-login-strip, .ntr-auth-banner`；焦点环选择器补上后两者。
- `src/client/login-panel.tsx`：同时调用 `ensureStyle()`（`./panel/styles.ts`）。
- `.dwa-login-strip` 显式声明正文墨色 `color: var(--dsw-alias-label-primary, …)`，不再继承横幅的错误红。

### 2.2 设置页展开区

- `src/client/panel/styles.ts`：新增 `.dwa-login-strip-strip`（面板：`margin: 0 16px 12px 68px; padding: 12px; border: var(--ntr-line); border-radius: var(--ntr-radius-sm); background: bg-layer-2`；窄容器 ≤640px 左缘 16px）、`.dwa-login-head`、`.dwa-login-title`、`.dwa-login-method`（块间 `--ntr-line` 分隔）、`.dwa-login-method-title`、`.dwa-login-command` / `-text`（白底、边框、圆角、等宽、横向滚动）、`.dwa-login-actions`、`.dwa-login-note`、`.dwa-login-env`（行内代码）；退役旧的 `.dwa-login-strip` / `.dwa-login-strip-card` 内边距规则。
- `src/client/login-panel.tsx` · `LoginMethods`：头行 = 标题「登录 {name}」+ 上次登录时间 + 右侧「收起」；每个方式一块；命令进代码块、复制键收进块内；主按钮行；api-key 行的环境变量名用行内代码；底部保留凭据说明；删掉全部行内 `style`。
- 等待态：终端方式运行中，主按钮禁用并写「正在等待终端窗口…」，旁边一行说明「已打开终端窗口，请在该窗口里完成登录；关掉窗口即结束等待」。
- `src/client/panel/agent-row.tsx`：状态徽标移到 `.dwa-agent-meta` 末尾（带 `·` 分隔）；`LoginHeaderEntry` 只渲染按钮。
- 新文件 `src/client/panel/login-badge.tsx` · `LoginStateBadge`：`authenticated` → 绿色「已登录」（`title` 带完整时间），`unauthenticated` → 黄色「未登录」，无证据不渲染。阶段一只是 `span`。

### 2.3 对话卡片

- `src/client/auth-banner.tsx`：agent 原话渲染在横幅自己的 `.ntr-auth-banner-body`（`LoginPanel` 不再接收 `refusalMessage`）；`authStates[agentId] === 'authenticated'` 时渲染 `.is-authenticated` 绿色卡（「已登录 / 上一条消息没有发出，重新发送即可。」）；「收起」放到标题行右侧；「登录」用主按钮。
- `src/client/acp-ui.tsx`：补 `.ntr-auth-banner-body`、`.is-authenticated`、`.ntr-auth-banner .dwa-login-strip-card`（淡分隔线与间距）规则。

### 2.4 前端流程修正

- 复制：把 `src/client/store/diagnostics.ts` 里 `DiagnosticsClientService.copy()` 的实现（异步 Clipboard + 隐藏 textarea 兜底）抽成共享函数（如 `src/client/clipboard.ts`），诊断卡与登录面板共用；登录面板按返回值区分成功 / `clipboard-denied`，失败时在按钮旁显示「复制失败：浏览器拒绝了剪贴板访问」；「已复制」1.5 秒后复位。
- 报错中文化：`AgentAuthenticateResult` 增加 `reason?: 'exit-code' | 'timeout' | 'window-unsupported' | 'agent-refused' | 'command-changed' | 'rpc'`，客户端按 `reason` 给中文文案，缺省才显示原文（不再匹配英文串）。
- 非 Windows：`AgentAuthMethodsResult` 增加 `terminalWindow?: boolean`（宿主 `process.platform === 'win32'`）；为假时不画「在终端中运行登录」，改显示「这台机器不能自动打开终端窗口：请复制上面的命令，在自己的终端里运行。」

### 2.5 协议与宿主（阶段一）

- `src/protocol/rpc.ts`：两个可选字段；`src/protocol.ts` 桶按需再导出。
- `src/bridge/auth-service.ts`：填 `reason`（退出码非 0 / 超时 `-1` / 窗口打不开 / agent 拒绝 / 命令漂移 / RPC 异常）。
- `src/bridge/manager.ts` · `authMethods()`：盖章 `terminalWindow`。

### 2.6 测试（阶段一）

- `tests/panel/login-strip.spec.tsx`：新结构（标题、面板、代码块、脚注）、徽标在信息行、行头三个操作。
- `tests/auth-banner.spec.ts`：成功卡、原话在横幅、收起在标题行。
- 样式表原文断言（先例 `tests/panel/subagent-card.spec.ts`）：变量选择器含 `.dwa-login-strip` 与 `.ntr-auth-banner`；`login-panel.tsx` 调用 `ensureStyle()`。
- `tests/panel-fixture.ts`：`agent/auth-methods` / `agent/authenticate` 假答补 `terminalWindow` / `reason`。
- `tests/bridge/auth.spec.ts`、`tests/bridge/auth-facts.spec.ts`：断言两个字段。

### 2.7 文档（阶段一）

- `AGENTS/ui-panel.md` §8：登录条一节按新结构重写；「卡片不许嵌套」补一句例外（登录面板是行内唯一带边框的子面板，有意为之）。
- `AGENTS/conversation-dock.md` §10.2.1：成功卡、原话位置、收起位置。
- `AGENTS/protocol.md` §1 登录面：`reason` / `terminalWindow`。

## 3. 阶段二：退出登录（真退出）

前置：逐个实测 agent 的退出命令（存在、能退出、状态探针能复核）才能进配方表。**没核实过的 agent 不给入口。**

### 3.1 宿主能力（两条路径，按 agent 能力择一）

1. **ACP 原生 `logout`**：`initialize.agentCapabilities.auth.logout` 宣告支持的 agent（仓库实测目前只有 agy；SDK 有 `methods.agent.logout`）。`AgentBridge` 新增 `logout()`，与 `authenticate()` 同形（`conn.agent.request(methods.agent.logout, {})`）。
2. **agent 自己的退出命令**：新文件 `src/bridge/logout-recipe.ts`（结构同 `login-probe.ts` 的配方表，按已配置程序名匹配、不带 def args）；在可见终端窗口里运行确认过的那一行（复用 `src/bridge/login-terminal.ts` 的窗口机制），退出码 0 后：有状态配方就复核（仍报已登录则不清记录、如实回报），没有配方就按退出码采信。

- 成功后：`clearLastAuth`（清 `lastAuthAt` / `lastAuthMethodId`）+ `noteAuthState('unauthenticated')` + 广播 `agent/exposure`。
- 能力缓存：ACP logout 能力仿 fork 能力位 / 方法缓存，活连接的 `initialize` 经回调进 `AuthService`（内存态，重启即丢）；CLI 配方按程序名静态可判。合并成 `AgentView.logout?: { kind: 'acp' | 'terminal'; command?: string }`，由 `BridgeRegistryService.aggregateView` 盖章、随 `agents/list` 下发。
- 非 Windows：ACP 路径照常；终端路径不盖章（不给入口）。
- 新 RPC `agent/auth-logout`（`{ agentId, command? }` → `{ ok, kind, command?, error?, reason? }`）：`command` 是终端方式那一条确认过的命令行，宿主重算并拒绝不一致的行（与登录 / 安装同一条规则）。

### 3.2 客户端

- `src/client/panel/login-badge.tsx`：`authState === 'authenticated'` 且 `AgentView.logout` 存在时渲染成按钮：静止「已登录」，悬停 / 聚焦换「退出登录」（两个文案共用一个格子，悬停不撑开行）；点击在徽标下方弹二次确认浮层（沿用 `.dwa-menu` 浮层样式）。文案按 `kind` 分两种：
  - 终端：「退出登录？会清空登录状态：将在终端窗口里运行 agent 自己的退出登录命令。」
  - ACP：「退出登录？会清空登录状态：agent 将退出登录，新会话需要重新登录。」
- 确认后调 `agent/auth-logout`；成功则徽标随状态变为「未登录」；失败在浮层里显示原因。
- 无 logout 能力 / 旧宿主半区：徽标是普通 `span`。

### 3.3 协议、路由与接线

- `src/protocol/rpc.ts`、`src/protocol/views.ts`、`src/protocol.ts`：`AgentAuthLogoutResult`、`AgentView.logout?`。
- `src/impl/dispatch.ts`：`AcpManager.logoutAgent?` + `agent/auth-logout` 路由。
- `src/bridge/manager.ts`：接线 `logoutAgent` 与能力回调。
- `src/client/store/auth.ts` + `src/client/store.ts`：`logoutAgent(agentId, command?)`。

### 3.4 测试（阶段二）

- `tests/bridge/auth-logout.spec.ts`：ACP 路径（mock agent 宣告 `auth.logout`）、终端路径（服务接缝注入窗口与状态探针，不开真窗口）、命令漂移拒绝、退出后状态与记录清除、复核仍已登录时不清记录、非 Windows 不盖章、进程已释放时经 probe 桥复核。
- `tests/bridge/logout-recipe.spec.ts`：配方表匹配（路径 / 后缀 / 程序名）、不带 def args、env 叠加、展示行引用规则。
- `tests/impl/dispatch.spec.ts`：三个 auth 端点的路由与入参校验（无 auth 面答 `unsupported`）。
- `tests/panel/login-badge.spec.tsx`：徽标可点 / 不可点、两个 label 同格、二次确认、确认后调用与失败提示、busy 态、不写进登录入口的错误行。
- `tests/mock-agent/auth.mjs`：`MOCK_AUTH_LOGOUT` / `MOCK_AUTH_LOGOUT_FAIL` 开关。

### 3.5 文档（阶段二）

- `AGENTS/protocol.md` §1：把「登出本轮不做」改写成两条路径与能力缓存。
- `AGENTS/state.md` §5：登出对 `lastAuthAt` / `authState` 的写入。
- `AGENTS/ui-panel.md` §8：徽标与二次确认。

## 4. 风险

- **覆盖范围**：「真退出」的代价是只有核实过的 agent 有入口。ACP 原生路径目前只有 agy；CLI 路径待实测（候选 opencode / qodercli）。
- **已在运行的会话**：ACP 契约不保证退出后旧会话的行为，确认文案不承诺旧会话。
- **样式表注入对话页**：类名都是 `dwa-` 前缀，`.dwa-root` 作用域规则不受影响；暗色主题仍需在宿主里人工过一遍（视觉稿只画了兜底色）。
- **文件行数门禁**：`agent-row.tsx` / `styles.ts` / `login-panel.tsx` 都在门禁线附近，新增的徽标单独成文件；收尾跑 `npm run check:size`，超 500 有效行的文件按规约向用户报告。

## 5. 不在本轮

- 用户自填退出命令的配置项。
- 退出登录 / 登录等待中的取消手势。
- 暗色主题的单独视觉稿。

## 6. 验证

- 每阶段：`npm run verify:fast`（类型 + 行数门禁 + 构建）与 `npm test`。
- 每阶段收尾：独立审查（未参与改动的子代理读 diff：运行时行为、竞态、陈旧状态、测试缺口），逐条处理或如实报告。
- 宿主里人工过一遍：设置页展开区、对话卡片各状态、窄面板、暗色主题。

## 7. 实测记录与实施偏差

### 7.1 能力核实（只读握手 + 隔离 `HOME`，真实凭据全程未动）

| agent | 版本 | `initialize.agentCapabilities.auth.logout` | 自己的退出命令 |
|---|---|---|---|
| agy（Antigravity ACP Server） | 1.5.23 | **宣告**（`logout: {}`） | — |
| opencode | 2.5.1 | 不宣告 | `opencode auth logout`（见下） |
| qodercli | 1.1.97 | 不宣告 | **没有**（只有 `login`） |
| codebuddy | — | 不宣告 | 未核实 |
| pi-acp | 0.0.35 | 不宣告 | 未核实 |

- 握手方式：只读脚本向每个 agent 发 `initialize` 后立即 kill，不建会话、不发 prompt。
- opencode 退出命令实测：非 TTY 裸跑 exit 1（`Pass an integration ID or name when running without an interactive terminal`），只给 target 也 exit 1（还要 credential id/label），给 `opencode-go` + `API key` 则 exit 0 且 `opencode auth list` 的 `stored` 行消失。裸跑需要 TTY 选择器，**所以配方必须在可见窗口里跑**。
- 隔离方式：`HOME` / `USERPROFILE` / `XDG_DATA_HOME` 指向临时目录（凭据在 `~/.local/share/opencode/auth.json`），把真实 `auth.json` **复制**进临时 HOME 后跑 logout + list 复核；真实 `auth.json` 的 size / mtime 未变，真实 `opencode auth list` 仍显示已存储。
- SDK 契约（`@agentclientprotocol/sdk` 1.4.0 v1）：`methods.agent.logout = "logout"`；请求 `zLogoutRequest` 只含可选 `_meta`，响应为空对象；能力位类型 `AgentCapabilities.auth?: { logout?: LogoutCapabilities | null }`。

### 7.2 与本方案的偏差（实现时的取舍）

- **能力缓存不靠 `initialize` 回调**：`AuthService` 在 `logoutViewOf` / `logoutAgent` 里扫 `host.bridgesOf(agentId)` 的 `logoutSupported()` 写内存 Map（语义等价：内存态、重启即丢）。理由是新增构造参数会让已到行数门禁硬上限的 `manager.ts` 再加行。
- **记录清除用 `clearAfterLogout` 而非 `clearLastAuth`**：真退出后写盘失败**只还原日期、不回滚状态半边**——agent 确实退出了，把 `authenticated` 放回去才是谎报；`clearLastAuth`（auth 拒绝）仍两半一起回滚。
- **新增 `still-authenticated` 原因码**：命令退出 0 但状态探针仍报有已保存登录（用户选了另一个账号 / 取消了选择器）时**不清任何记录**、如实回报。
- **新增 `verify-unavailable` 原因码**（独立复核后补）：该 agent **有**状态配方但这次没答上来（二进制缺失 / 非 0 退出 / 超时 / 输出读不懂）时同样**不清任何记录**——探针的契约是「失败即无证据」，把无证据当成「已退出」会清掉一条可能仍然有效的登录记录。只有**没有**状态配方的 agent 才按退出码采信。
- **确认的路径必须还是那条路径**（独立复核后补）：带着已确认的终端行、但宿主发现该 agent 现在宣告 ACP logout 时一律 `command_changed` 拒绝，绝不静默改走另一条路。
- **RPC 面形状**：`AcpManager` 上是结构化的 `auth?: AcpAuthSurface`（`authMethods` / `authenticateAgent` / `logoutAgent`），不是单个可选方法；客户端 `logoutAgent` 返回 `{ ok, error? }`（协议类型仍严格带 `kind`）。
- **文件行数**：`manager.ts` / `store.ts` / `agent-bridge.ts` 在 HEAD 上已到「基线 + 30」硬上限，本阶段**不得**给前两者加净有效行——`authMethods()` / `authenticateAgent()` 两个薄包装移进 `AuthService`，`MAX_BLOCKS` + `trimBlocks` 迁到 `src/client/store/blocks.ts`。

### 7.3 方法措辞归插件（中英混排修正）

**症状**：面板本身已中文化，但 `initialize.authMethods` 的 `name` / `description` 是厂商英文原话，面板却用中文模板去包它——按钮读成「使用 Log in with Google登录」，行标题是「Log in with Google · Log in with your Google account」。中英都不是。

**决定**：措辞表放在浏览器侧 `src/client/login-method-text.ts`（`loginMethodText`），键 = **已配置程序**（`configuredProgramKey`，与宿主 `auth-facts.ts` / `login-probe.ts` / `logout-recipe.ts` / `region-probe.ts` 各表同一个纯函数，现定义在 `src/protocol/agent-def.ts`）+ 方法 id（小写）。**不做运行时翻译**：没有表的程序保留 agent 原话（名字、说明），按钮就用名字本身——插件的中文句子绝不夹英文，`使用…登录` 模板已删。表与 `versioned` 无关：`versioned` 只决定版本分组。

只读 `initialize` 实测（不建会话、不发 prompt）：

| 程序 | 版本 | 方法 id → 厂商 `name` |
|---|---|---|
| `agy` | 1.5.23 | `oauth-personal` → Log in with Google；`oauth-business` → Log in with Gemini Enterprise；`gemini-api-key` → Gemini API key；`agent-platform` → Gemini Enterprise Agent Platform；`terminal-login`（terminal，`--login`）→ Log in from the terminal |
| `codebuddy` / `cbc` | 既有记录 2.190.0（本次复跑的 `cbc` 未报版本，四条 id 与 `name` 完全相同） | `iOA` / `external` / `internal` / `selfhosted`（硬编码四条，`description: null`） |
| `opencode` | 2.5.1 | `opencode-login`（terminal，`--login`）→ Login with opencode |
| `qodercli` | 1.1.97 | `qodercli-login-terminal`（terminal，`login`）→ Login with qodercli |
| `qoderclicn` | 1.1.97 | **`qoderclicn-login-terminal`**（id 带自己的程序名，不共用 `qodercli` 的 id）→ Login with qoderclicn |
| `qwen` | 1.0.0-preview | 空数组（没有登录方式） |

厂商 `description` 里被我们**翻译**的那几句（逐字来自同一次握手，`agy`）：

- `oauth-personal`：Log in with your Google account
- `oauth-business`：Log in with your Gemini Enterprise account
- `gemini-api-key`：Use an API key with Gemini Developer API
- `agent-platform`：Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials
  - 这一条的「（原 Vertex AI）」是从厂商 `description` 里取来的，放在**名字**上（平台改过名，挂在说明里会被读成登录机制的历史）；其余字句仍按上面的方式翻译。
- `terminal-login`：Log in with your Google account by pasting a code in a terminal; works over SSH

其余两类说明**不是翻译，是我们自己写的**，理由记在这里：

- `codebuddy` 四条 `description` 是 `null`，中文说明（「使用微信账号登录」等）由我们补。
- `opencode` / `qodercli` / `qoderclicn` 的说明是「在终端运行某条命令」，**不翻译**：它们点名的命令（`opencode auth login` / `qodercli login`）与面板实际展示并运行的组合行不是同一条（组合行 = 已配置调用 + method `args`，如 `opencode acp --login` / `qodercli --acp login`），摆在代码块上方会让人复制错命令。这三行只留名字，命令、按钮和旁注面板自己已经说清。
- `gemini` / `omp` / `grok` 也实测但本表**未收**（不收就原样显示，加表只改 `login-method-text.ts` 一个文件）：`gemini` 0.73.0 → `oauth-personal`（Log in with Google）/ `gemini-api-key`（Gemini API key）/ `vertex-ai`（Vertex AI）/ `gateway`（AI API Gateway）；`omp` 19.1.1 → `agent`（Use existing local credentials）/ `terminal`（Set up omp in terminal）；`grok` → `xai.api_key` / `grok.com`（Grok）。

