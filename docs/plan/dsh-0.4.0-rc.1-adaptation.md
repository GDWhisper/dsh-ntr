# 方案与审计：DSH `0.4.0-rc.1` 适配准备报告

- 状态：**已实施完成**（按用户确认范围：核心四项 §4.1–§4.4 + 小项 §4.6.1 / §4.6.3 + 批次 C 类型墙与 §4.6.2 清理；§4.5、§4.6.4、§4.6.5 经用户确认暂缓）。
  - `0a06dcf` `fix(acp): adapt session-stop, workspace lookup, and slash isolation to DSH 0.4.0`（§4.1–§4.4；门禁④全量 `npm run verify` 绿、独立上下文审核无必修项、修复变异验证全部击杀；同步更新 `AGENTS.md` 约束 19、`AGENTS/host.md`、`AGENTS/ui.md`）。
  - `4678e3e` `fix(bridge): implement imageRequestTarget on the ACP LLM adapter`（§4.6.1 单独小提交；全量验证、审核与变异通过）。
  - `0575a29` `fix(bridge): fall back plugin reload activity labels to session ids`（§4.6.3 单独小提交，含 `query()` 标题回退；全量验证、审核与变异通过）。
  - `41c3ecb` `chore(deps): pin DSH type wall to 0.4.0-rc.1`（48 个 `dsh-*` devDep 精确 `0.4.0-rc.1` 含显式 `dsh-timeout`、`cordis` `4.3.0`、`cordis-plugin-*` `1.3.0`，清理 §4.6.2 `outputSchema: false`；`src` `tsc` 0 错误，`tests` 联合类型基线 633→633 无新增真实错误；全量 `npm run verify` 绿）。
  - 真机冒烟（隔离 `0.4.0-rc.1` `dsh web` + 临时 `DSH_HOME` / `DSH_NTR_STATE_DIR` + 无头 `playwright-cli`）：普通 ACP 回合（正文/plan/dock/锁定/模型与思考与权限座位/用量环）、NTR 与普通会话 `/` 隔离及保留 `/file`（§4.3 `commandUi.contributions` 直读）、§4.4 持久化 `command` 草稿恢复正负对照（ACP 会话保持纯文本 `/goal smoke-claim` 并剥离 `command`；`standard` 对照会话恢复 `data-composer-command="goal"` 命令芯片）、原生 fork 分支子会话打开、助理会话 `workspaceId` / `workspaceTitle` 与工作区 `path` 归属（§4.2 `environments.mainDirectory`）、带 `stopActivity: true` 归档打断 `SLOW` 慢回合并落盘 `releaseCause: 'archived'` 的 released 记录（未 `closed`）均通过；结束态 console 0 error（仅 1 条已知 §4.6.4 权限受限告警）。本机无 `0.3.0` 运行环境，旧宿主兼容由双代单测与回落分支覆盖。冒烟环境已清理（浏览器关闭、进程树终止、端口 0 监听、临时目录与本轮快照删除）。
  - 暂缓项已登记 [known-issues.md](./known-issues.md) `## 3`（§4.5 fork-unavailable）、`## 4`（§4.6.5 `session.events`）、`## 5`（§4.6.4 `probeHostActionLabels`）。
- 审计日期：2026-12-28。目标宿主版本：`0.4.0-rc.1`。
- 宿主源码仓库：本机 `M:\Coding\research\deepseek-harness`（`https://github.com/deepseek-ai/deepseek-harness.git`），本次已从 `dsh-v0.4.0-alpha.1`（`e018ed8b99`）快进更新到最新 `origin/master` 提交 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`，恰为标签 `dsh-v0.4.0-rc.1`，根 `package.json` 版本 `0.4.0-rc.1`，工作区干净（仅原有未跟踪 `.codegraph/`）。
- 运行中的宿主：本机桌面安装 `M:\DeepSeek Harness`（profile `desktop`）版本同为 `0.4.0-rc.1`，`package.json` 以 `link:M:/Coding/dsh-ntr` 挂载本插件。实时 `plugin_manager` 确认 `dsh-ntr`、`dsh-ntr-agent-default-model`、`preset-acp` 三行均为 `enabled: true`、`fiberPhase: 'active'`。
- 插件审计基线：版本 `0.8.9`；开始审计时 HEAD 为 `45a602c`，审计期间有**另一会话在本仓并行推进「会话管理批量操作」改动**（HEAD 后移至 `112e8e2`，且工作区留有 `session-admin` / `native-sessions` 相关未提交改动，涉及 `src/index.ts`、`src/client/index.tsx` 等共享文件）。本报告引用的代码位置均已复核在当前磁盘上存在；实施前须先重新核对 `git status` 与该并行工作是否已提交/收尾。
- 适配立场（继承既有方案）：**双代向后兼容**——`package.json` 不设 `engines.dsh`、不设 `@deepseek-ai/dsh-*` peerDependencies，同一份代码继续兼容 `0.2.2-rc.x` / `0.3.0-rc.x` 与 `0.4.0-rc.x`，所有运行时修复必须新旧宿主双向兼容。
- 关联文档：[方案：DSH `0.4.0` 前瞻性宿主适配（批次 A/B 已实施，批次 C 留待 RC/正式版）](./dsh-0.4.0-adaptation.md)、[AGENTS.md](../../AGENTS.md)（约束 18、19、29、30、36、39、40）、[AGENTS/host.md](../../AGENTS/host.md) §5 / §6、[docs/todo.md](../todo.md)。

---

## §0 新会话接手协议

1. 先读 [AGENTS/host.md](../../AGENTS/host.md) §5（宿主升级排查）与 [dsh-0.4.0-adaptation.md](./dsh-0.4.0-adaptation.md)（既有前瞻方案），再读本报告 §4（待修问题）与 §6（类型墙配方）。
2. 动手前先跑 `git status` 和 `git log -3`，确认并行会话的 `session-admin` / 批量删除改动已提交或已落定；在 `src/index.ts`、`src/client/index.tsx`、`tests/` 编辑时用精确上下文 `edit` / `apply_patch`，**只暂存本任务文件**（不要 `git add -A` 把他人未提交改动捎进去），也不要擅自覆盖 `lib/` 之外未提交的源文件。
3. 改代码与测试引用位置一律用「文件 + 符号名」，不写行号。
4. 所有运行时修复保持**旧宿主兼容**：不引入任何「只有 0.4.0 宿主才有、旧宿主缺了就报错」的单向调用；类型墙升级只影响开发期 `tsc` 和测试服务图（插件 `src` 对 `@deepseek-ai/dsh-*` 零运行时 value import，宿主运行时对象全部由 `ctx` / `ctx.get` / 局部结构接口读取）。
5. 门禁档位：本适配跨宿主核心接线、进程生命周期、`src/index.ts`、子代理与外部契约，属 AGENTS.md 门禁 **④**，收尾跑全量 `npm run verify`，并做独立上下文审核（修复类附变异验证）。

---

## §1 总体结论

- **主链路在 `0.4.0-rc.1` 已可用（实测）**：插件无版本门禁拦截，在运行中的桌面宿主与隔离 `dsh web`（`0.4.0-rc.1`）下均加载为 `active`。在隔离环境实测通过：NTR 模式在预设选择器无 `broken` 诊断、composer 模型/权限座位 claim 接管与挂牌锁定、模型/思考等级目录探测、`mock-agent` 真实 ACP 回合（流式正文/计划/dock 任务列表/用量环/`usage_update` 上下文占用）、分叉（宿主 fork → 服务端 adopt 降级 portable 历史交接横幅）、普通空闲会话归档释放（`domain/changed` → `releaseAll` → `chatSessions` 落盘 `releaseCause: 'archived'`）、SSE exact 路由连接、设置页 11 个分类页渲染；浏览器控制台 0 error。
- **全量测试在 `0.4.0-rc.1` 依赖下全绿（临时隔离目录实测）**：`unit` 桶 252 文件 3509 通过 / 2 跳过，`bridge` 桶 69 文件通过 / 1 跳过、750 通过 / 3 跳过，合计 **4259 条通过、0 失败**。`npm run build`（`tsc` 声明产物 + `tsdown` CJS 浏览器包）一次通过。
- **但有 5 处 `tsc` 抓不到的运行时退化 / 边界缺口**（本仓用 `unknown` 参数、局部结构接口或 `Object.freeze` 字面量读取宿主对象，`tsconfig.json` 也不检查 `tests`）：
  1. 【高】`workspace/session-stop` 载荷改为 `{ sessionIds }`，插件仍读 `sessionId`（「停止并归档」不再取消活跃 ACP 回合；永久删除不触发清理）。
  2. 【中】`AssistantAggregator.buildWorkspaceLookup` 读已删除的 `ws.path`，抛错被 `catch` 吞掉导致 lookup 表清空，NTR 助理丢失所有会话的工作区归属与标题。
  3. 【中】斜杠隔离的 `commandUi.live` 在 0.4.0 删除，导致保留的本地 `/file` 动作在 NTR `/` 菜单里消失。
  4. 【中】`InputTriggerSource.matchClaim`（0.3.0 起已存在）未被斜杠隔离包装，带宿主命令芯片的持久化草稿恢复时可绕过 `/` 隔离执行宿主命令。
  5. 【低】崩溃会话冷读合成 `turn/end` 的 `atSeq` 被宿主 `session/fork-unavailable` 拒绝时不降级 portable；以及若干低危/清理项（缺 `imageRequestTarget`、残留 `outputSchema: false` 死键等）。
- **类型墙已具备切换条件**：`0.4.0-rc.1` 全部 devDep 包（含 `dsh-agent-loop-testkit`）在 `registry.npmjs.org` 已发布齐全；需同步升 `@deepseek-ai/cordis` 至 `4.3.0`、`@deepseek-ai/cordis-plugin-*` 至 `1.3.0`（而非原方案预估的 `4.2.2` / `1.2.2`）。

---

## §2 版本门禁与类型墙实测证据

### 2.1 为什么现在没被宿主拒绝

- [package.json](../../package.json) `engines` 只有 `node: >=22.12.0`，无 `engines.dsh`、无 `peerDependencies` → 宿主 `packages/boot/app-boot/src/compatibility-preflight.ts` 的 `evaluatePluginCompatibility` 无版本规则可拒，`dsh-ntr` 照常加载。
- 因为加载是「无条件放行」，0.4.0 的运行时破坏（如 `session-stop` 载荷）不会表现为「插件被禁用」，而表现为**静默退化**——只能靠行为测试和实测抓出来。

### 2.2 类型墙试升实测记录（临时目录完整复制本仓、未碰主仓）

在临时目录复制源码、`package.json`、`tsconfig.json`、测试与脚本（不含 `node_modules` / `lib` / `.git`），修改 devDependencies 后全新安装：

| 依赖 | 当前锁定 | 试升锁定 | 依据 |
|---|---|---|---|
| 全部 `@deepseek-ai/dsh-*` devDep（原均为 `0.3.0-rc.1`） | `0.3.0-rc.1` | `0.4.0-rc.1`（精确版本） | 宿主同版本发布，npm 上含 `dsh-agent-loop-testkit` 全部存在 |
| `@deepseek-ai/cordis` | `4.2.0` | `4.3.0` | 宿主 `vendor/cordis/package.json` 为 `4.3.0`，asar 内也是 `4.3.0`；`0.4.0-rc.1` 各包 peer 均要求 `~4.3.0` |
| `@deepseek-ai/cordis-plugin-loader` / `cordis-plugin-include` 等 `cordis-plugin-*` | `1.2.0` | `1.3.0` | `0.4.0-rc.1` 包 peer 要求 `~1.3.0`；`group` / `timer` 等按实际声明核对（timer 插件行未变） |
| `@agentclientprotocol/sdk` / `zod`（运行时 dependencies） | `^1.4.0` / `^3.25.0 \|\| ^4.0.0` | 不变 | `zod` 范围覆盖 `dsh-subagent@0.4.0-rc.1` 依赖的 `zod@4.6.6`，全量测试验证 SDK `zod` peer 正常 |

- 安装命令：在临时目录执行 `npm install --legacy-peer-deps --registry=https://registry.npmjs.org/ --no-audit --no-fund`（仓内 `.npmrc` 已含 `legacy-peer-deps=true`；新增依赖后须同步更新受 git 跟踪的 `package-lock.json`，不能手改 lockfile）。
- peer 树核查：
  - 原方案 [dsh-0.4.0-adaptation.md](./dsh-0.4.0-adaptation.md) §3.2 提醒的 `dsh-session-persistence` peer `@deepseek-ai/dsh-timeout` 在 `0.4.0-rc.1` 仍存在（要求精确 `0.4.0-rc.1`）；但 `@deepseek-ai/dsh-llm@0.4.0-rc.1`（已是插件精确 devDep）的 `dependencies` 直接带 `@deepseek-ai/dsh-timeout: 0.4.0-rc.1`，npm 会作为普通传递依赖自动安装——本次全新目录未显式补 `dsh-timeout` 也全量测试通过。可选保险做法是把 `dsh-timeout: 0.4.0-rc.1` 也显式列进 devDependencies（与 `.npmrc` 注释「测试图运行时 peer 显式声明」一致），二选一即可，实测显式不加也能跑通。
  - `dsh-agent-loop-testkit@0.4.0-rc.1` 新增的 `dsh-tool-registry-ptc` / `dsh-tool-registry-native` / `dsh-session-data-persisted` 都在其 `dependencies`（自动安装）。
- 验证结果：
  - `tsc --noEmit`（`src`）：**0 错误**；`npm run build`：**exit 0**（`lib/client.js` CJS 工厂 bundle 正常产出）。
  - 补跑 `src` + `tests` 联合 `tsc`（自定义 `tsconfig` `include: ['src','tests']`）：基线（`0.3.0-rc.1`）与目标（`0.4.0-rc.1`）各 104 条既有测试类型报错，逐条 diff 后**升级新增报错为 0**（仅有的 5 条表面差异是临时目录绝对路径不同的 TS7016 `.mjs` 隐式 any，属同一批错误的路径字符串差异）。
  - **注意 `npm run typecheck` 的覆盖边界**：[tsconfig.json](../../tsconfig.json) 为 `"include": ["src"]`、`"exclude": ["tests"]`，`npm run typecheck` 从不检查 `tests/`；vitest 也只转译不查类型。评估类型墙时不能只看 `npm run typecheck` 绿，要看 `build` 声明产物 + 全量 vitest 运行时。
  - `npm run verify:fast` 中的 `check:size` 与 `check:tests`（纯读取门禁，已在本仓当前工作区运行）均 exit 0。

---

## §3 与既有方案 `dsh-0.4.0-adaptation.md` 的对账

既有方案基线是 `dsh-v0.4.0-alpha.1`（`e018ed8b99`）。批次 A（俄语双串、`ActivityPill` `useChat?` 可选透传、`nativeVisible` 文案、`readPluginReloadStatus` 的 `workspaceRegistry` 优先探测）与批次 B（多目录工作区 `additionalWritableRoots` 接入 `guardBridgeFsPath` / `acp_delegate`）以及约束 16 / 前置 `llm/types` 声明迁移**均已落地，在本次 `0.4.0-rc.1` 实测与源码核对中确认有效**。

既有方案 §1 有两处预判在 `alpha.1` 时尚成立、到 RC1 或代码复查后**被证伪**，本报告 §4 予以修正：
1. **「`workspace/session-stop` 契约不变」**：该变更（`{ sessionId }` → `{ sessionIds }`）的升级指南目录为 `docs/upgrade-guide/v0.4.0-alpha.2/workspace-session-stop-session-ids/`，**在 `alpha.1` 之后落地**，故前瞻审计未覆盖到。
2. **「本仓不读写 `Workspace.path`」**：[src/bridge/assistant-aggregator.ts](../../src/bridge/assistant-aggregator.ts) · `AssistantAggregator.buildWorkspaceLookup` 实际读了 `ws.path`（局部接口 `NativeWorkspaceLike` 声明了 `path: string`，逃过了静态检查）。同理，`commandUi.live` 移除属 `alpha.2` 前后（`client-commands` 等目录）变更；`matchClaim` 漏包则是自 0.3.0 起就存在的既有缺口（复核 `dsh-v0.3.0-rc.1` 已含该 hook），本次在 `0.4.0-rc.1` 实机审查中一并补齐。

原方案批次 C（§3.1 移除 `outputSchema` 死键、§3.2 类型墙升级 + peer 树复核 + `AGENTS/host.md` 同步）正是当前可执行批次，但需按本报告 §4 把运行时退化一并修掉后再切墙收口。

---

## §4 待修复问题清单（按严重度排序）

以下问题 **typecheck 全部抓不到**（原因逐条列出），必须补行为测试 / 实机断言覆盖。

### 4.1 【高】`workspace/session-stop` 载荷改为 `{ sessionIds }`，插件仍读 `sessionId`

- **插件位置**：[src/index.ts](../../src/index.ts) · `apply` 内 `ctx.effect(..., 'dsh-ntr: archive release')` 中的 `listen('workspace/session-stop', ...)`（`args[0] as { sessionId?: unknown }`，非字符串直接 return，随后调 `manager.cancelArchivedSession(request.sessionId)`）。
- **宿主证据**：
  - `packages/workspace/workspace/src/index.ts` · `SessionStopRequest`（`readonly sessionIds: readonly SessionId[]`）、`Events['workspace/session-stop']`（`@mode parallel`，返回 `Promise<void> | void`）。
  - 同文件 `stopSessionActivity` 在带 `stopActivity: true` 归档时 `this.ctx.parallel('workspace/session-stop', { sessionIds: [sessionId] })`；`archiveSession` 的调用顺序是**先 `setState` 写 `archivedSessionIds`（触发 `domain/changed`），再 `stopSessionActivity`**。
  - 同文件删除路径（`emitSessionStopForDeletion` 附近）在永久删除前对整棵删除集派发一次 `{ sessionIds }` 并最多等 `deleteReleaseTimeoutMs`。
  - 指南：`docs/upgrade-guide/v0.4.0-alpha.2/workspace-session-stop-session-ids/guide.zh.md`。
- **用户影响**：
  - 「停止并归档」：`ArchiveReleaseTracker` 先收到 `domain/changed`，此时回合在跑，`releaseArchivedSession` 判 `busy` 挂起；紧接着宿主发 `session-stop` 让插件停回合，而插件监听直接 return → **活跃 ACP 回合和进程不被取消**，一直挂到 agent 自然结束、看门狗超时或用户手动停止。若正卡在权限提问（默认 `wait` 不设期限）上，会一直占用进程无法归档释放。
  - 宿主永久删除会话：同样走 `session-stop` 且等待释放；插件忽略它，正在跑的 ACP 回合不被停（插件未继承 DSH persistence 写锁，通常不会卡死宿主删除本身，但会留下孤儿回合/进程继续跑至空闲窗口，且没有其它宿主删除事件兜底监听）。
  - **仍正常的部分**（勿误改）：`workspace/session-activity` 仍是 `{ sessionId }` 的 waterfall（`SessionActivityRequest` 未改），`domain/changed` 仍发 `{ domain: 'workspace', table: '', key: '', operation: 'put', value }`（含 `archivedSessionIds`），`src/archive-release.ts` · `parseArchivedSessionIds` 与普通空闲归档释放已实测正常。
- **typecheck 抓不到的原因**：`listen` 的 listener 参数类型是 `(...args: unknown[]) => unknown`，`args[0]` 强转 `{ sessionId?: unknown }`，没有引用宿主 `SessionStopRequest`。
- **双代兼容修法**：
  1. 在 [src/archive-release.ts](../../src/archive-release.ts) 新增纯函数 `sessionStopIdsOf(request: unknown): string[]`：优先收 `Array.isArray(record.sessionIds)` 中的非空字符串去重；否则若 `typeof record.sessionId === 'string'` 返回 `[record.sessionId]`（兼容 `0.3.0` 等旧宿主）；其余返回 `[]`。保持该文件无 Node / SDK 运行时依赖（约束：纯逻辑，测试放 `tests/` 对应归档释放用例文件，如现有 `archive-release` 相关 spec）。
  2. [src/index.ts](../../src/index.ts) 的 `session-stop` 监听改为遍历 `sessionStopIdsOf(args[0])`，对每个 id 调 `manager.cancelArchivedSession(id)`（仍在 try/catch 内，不抛给宿主 parallel）。对永久删除集的 `sessionIds` 同样逐个取消活跃回合；是否需要同时对无活跃回合的 live 会话执行 `releaseAll` 释放进程，实施时核对 `cancelArchivedSession`（[src/bridge/archive-release-service.ts](../../src/bridge/archive-release-service.ts)）行为后决定——最小安全集先恢复「取消所有 listed 会话的活跃工作」，避免在归档路径误删 `chatSessions` released 记录（约束 10）。
  - **行数门禁**：`src/index.ts` 当前约 896 有效行（>850 预警带、非基线，硬上限 1000，修 bug 可原地改，新增逻辑须下沉独立模块）。把解析函数放进 `src/archive-release.ts`、本文件只留几行接线正好符合门禁纪律。
- **建议测试**：旧形状 `{ sessionId: 'a' }`、新形状 `{ sessionIds: ['a', 'b'] }`、批量删除多 id、非法/空形状四种入参各触发正确次数的 `cancelArchivedSession`；更新 [tests/register.spec.ts](../../tests/register.spec.ts) 中已有 `'workspace/session-stop'` 接线断言并补运行行为断言。

### 4.2 【中】`Workspace.path` 已删，`AssistantAggregator.buildWorkspaceLookup` 抛错清空 lookup

- **插件位置**：[src/bridge/assistant-aggregator.ts](../../src/bridge/assistant-aggregator.ts) · `NativeWorkspaceLike`（声明 `path: string`）、`AssistantAggregator.buildWorkspaceLookup`（循环内 `normalizePathKey(ws.path)`）、`normalizePathKey`（内部直接 `p.replace`，只判了 `p === ''` 未防 `undefined`）、`AssistantAggregator.resolveWorkspace`。
- **宿主证据**：
  - 指南 `docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.zh.md`。
  - `packages/workspace/workspace/src/entity.ts` · `WorkspaceEntity`：只有 `id`、`defaultEnvironmentId`、`title`、`sessionIds` 等，**无 `path`**、无 `status()`；只有线上投影 `WorkspaceView.path`（如 `list_workspace` 工具 / UI 视图）保留同名。
  - `packages/workspace/workspace/src/index.ts` · `workspaceRegistry.list()` 返回 `WorkspaceEntity[]`；主目录经 `ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 读取。
- **用户影响**：只要工作区注册表非空，第一条 `ws.path` 就是 `undefined` → `normalizePathKey` 抛 `TypeError` → 被 `buildWorkspaceLookup` 外层 `try/catch` 吞掉。结果 `archived` 已填，而 `bySession` 与 `byPath` 为空 Map → `resolveWorkspace` 恒返回 `undefined` → **NTR 助理聚合结果中 ACP 会话和原生会话的 `workspaceId` / `workspaceTitle` 全部丢失**。普通 NTR 聊天不受影响。
- **typecheck 抓不到的原因**：`registry` 从 `this.deps.getWorkspaceRegistry?.()` 以 `as NativeWorkspaceRegistryLike` 强转，字段形状是插件自定义的。
- **双代兼容修法**：
  1. 让 `getWorkspaceRegistry` 的结构接口（`NativeWorkspaceRegistryLike`）补充可选 `environments?: { mainDirectory?(id: string): string | undefined }`，并在构造 lookup 时透传 `mainDirectoryOf` 解析函数（或在 `wireWorkspace` / 注入处从 `ctx.get('workspaceRegistry')` 读出 `environments.mainDirectory` 闭包绑定后注入，注意保持调用时接收者 `this` 为 `environments` 对象或宿主 traceable 代理可接受形式——直接包成 `(id) => envs.mainDirectory(id)` 箭头函数最安全）。
  2. `buildWorkspaceLookup` 内：对每个 `ws` **先把 `ws.sessionIds` 填进 `bySession`**，再解析主目录路径填 `byPath`；路径解析双代兼容——0.4.0+ 用 `mainDirectory(ws.defaultEnvironmentId)`（或 `ws.defaultEnvironmentId` 可用时优先），旧宿主回落 `typeof ws.path === 'string' ? ws.path : undefined`；且 `normalizePathKey` 对非字符串输入直接返回 `undefined`（把 `typeof p !== 'string'` 一并防住），保证单条异常绝不清空整张表。
  3. 若不想改注入签名，也可在 `src/index.ts` / `assistant-host.ts`（grep `getWorkspaceRegistry` 注入点）提供 registry 时把 `mainDirectory` 包成纯查询回调传入；避免在纯逻辑聚合器里直接摸 `ctx`（保持模块边界）。
- **建议测试**：新增/更新 assistant 聚合单测（grep 现有引用 `AssistantAggregator` 的 `tests/` 文件）：0.4.0 形状（`defaultEnvironmentId` + `environments.mainDirectory` 无 `path`）、旧形状（只有 `path`）、某条 `mainDirectory` 返回空仍保住其它 `bySession` 项，验证 ACP 与原生会话均拿到 `workspaceId` / `workspaceTitle`。

### 4.3 【中】斜杠隔离：`commandUi.live` 已删，NTR `/` 菜单丢失保留的 `/file` 动作

- **插件位置**：[src/client/slash-isolation.ts](../../src/client/slash-isolation.ts) · `CommandUiLike`（声明 `live?.contributions`）、`preservedActionCandidates`（`const contributions = commandUi?.live?.contributions`，非 Map 直接 `return []`）、`createSlashIsolation` 的 `candidates` 包装（`options.commandUi()` 读取）。
- **宿主证据**：`packages/client/commands/src/client/index.ts` · `CommandUi`（`extends Service`）直接声明 `protected readonly contributions = new Map(...)`；`packages/client/ui-commands/src/client/service.ts` · `CommandUiRuntime` 继承该 `CommandUi`，自身只有私有 `t` 等成员，**没有 `live` 属性**。服务键仍为 `'commandUi'`（`super(ctx, 'commandUi')`），`t` 与 `contributions` 运行时都在实例上。
- **用户影响**：NTR 会话 `/` 菜单中保留的纯 composer 本地动作 `/file`（`PRESERVED_ACTION_NAMES`）消失。实测 `command` 源已正确返回 agent 自己的命令（如 mock 的 `greet`）、未混入宿主 `compact`/`goal` 等命令，隔离主体仍有效；添加文件仍可用输入框附件按钮，属中危体验退化而非阻断。
- **typecheck 抓不到的原因**：`commandUi: () => service<CommandUiLike>('commandUi')` 强转本地接口，运行时缺 `live` 只让函数走空数组早退（fail-open 静默）。
- **双代兼容修法**：`CommandUiLike` 改为可选双形状 `{ contributions?: ReadonlyMap<string, CommandUiContribution>; live?: { contributions?: ReadonlyMap<string, CommandUiContribution> } }`，`preservedActionCandidates` 里先取 `commandUi.contributions`（0.4.0），不是 Map 再回落 `commandUi.live?.contributions`（0.3.0）。其余 `contribution.ui.kind === 'action'`、`available(session)`、`label()` / `description()` 调用方式不变。
- **建议测试**：`tests/slash-isolation.spec.ts` 增加「直接 `contributions` Map」与「嵌套 `live.contributions`」两种宿主形状的 `/file` 保留用例，并验证非 action 或不 available 时不保留。

### 4.4 【中】斜杠隔离：`InputTriggerSource.matchClaim`（0.3.0 起已有）未包装，草稿恢复可绕过隔离

- **插件位置**：[src/client/slash-isolation.ts](../../src/client/slash-isolation.ts) · `SlashSource` 接口、`wrap` 中的 `originals` 集合与包装赋值段（目前只覆盖 `candidates/matchEnter/matchSpace/onPick/warm/lexicon/header`），以及 `restore` 回调的恢复清单（新增 key 要同步进 `originals` / `hadOwn` 机制，现有通用循环自动覆盖，只要加进 `originals` 与 `patched`）。
- **宿主证据**：
  - `packages/client/input-trigger/src/types.ts` · `InputTriggerSource.matchClaim?: (session, token, signal) => Promise<CommandClaim | undefined>`。
  - `packages/client/input-trigger/src/client/controller.ts` · `InputTriggerController.resolveClaim`：按注册顺序遍历 `roster.sources`，对 `token.startsWith(src.trigger)` 的来源调 `await src.matchClaim(projection, token, signal)`，首个非 undefined 胜出。
  - `packages/client/ui-commands/src/client/service.ts`：宿主 `command` 源注册了 `matchClaim: (session, token, signal) => this.matchClaim(...)`。
  - 调用方：`packages/client/ui-conversation/src/client/input/facade.ts` 的草稿恢复逻辑（`inputTriggers.resolveClaim(spelling, ...)` → `applyClaim`）把持久化草稿文本恢复成宿主命令芯片，提交时走 `CommandClaim.submit` 而非 `matchEnter`。
- **用户影响**：常规手打 `/`、Space、`Enter` 发送、菜单点选路径均已包装安全（`matchEnter` / `matchSpace` 在 ACP 下返回 `undefined` 交还默认发送，`onPick` 返回纯文本）。**仅当** ACP 会话的持久化草稿里已含宿主命令芯片（切到 NTR 前留下的草稿，或窗口期写入）时，恢复草稿经 `matchClaim` 重建宿主芯片后按 Enter 会执行宿主命令而非发给 ACP agent，局部违背约束 30。
- **typecheck 抓不到的原因**：`SlashSource` 是插件本地接口，`sources()` 从 `triggers.live.sources` 强转，不包 `matchClaim` 不会报缺属性。
- **双代兼容修法**：
  - 在 `SlashSource` 增加可选 `matchClaim?: (session: SlashSession, token: string, signal: AbortSignal) => Promise<unknown>`；在 `wrap` 的 `originals` 与 `patched` 中同样包装：`if (await settledVerdict(session) === true) return undefined; return originals.matchClaim!.call(source, session, token, signal)`（非 ACP 或旧宿主无此 hook 时不包，`typeof originals.matchClaim === 'function'` 守卫，与 `matchEnter` 写法完全对称）。返回 `unknown` 由调用方原样交还，不 import 宿主 `CommandClaim` 类型，保持 `src/client` 纯度。
  - 同时审视宿主 `ui-commands` 源上是否有其它提交路径 hook（本次核对 `registerSource` 对象字面量字段为 `candidates` / `matchEnter` / `matchSpace` / `onPick` / `matchClaim` 等，加上已包的 `warm/lexicon/subscribeLexicon/openReference` 中非菜单裁决类；`subscribeLexicon` 只影响下划线补全词表，ACP 下 `lexicon` 已返回 `undefined` 不参与高亮，`openReference` 仅 `@` / 引用预览使用，`skill` 源不在 `/` 文本内主动触发，不需要扩大改动面——实施时以 `packages/client/input-trigger/src/types.ts` 的 `InputTriggerSource` 全字段清单复核一遍为准）。
- **建议测试**：`tests/slash-isolation.spec.ts` 增加带 `matchClaim` spy 的来源：ACP 会话（verdict true）调用后 spy 未执行、返回 `undefined`；普通会话（verdict false）原样透传并返回宿主 claim；`dispose()` 后原函数恢复。

### 4.5 【低】崩溃会话冷读的原生 fork 切点被 `session/fork-unavailable` 拒绝时不降级 portable

- **插件位置**：[src/client/index.tsx](../../src/client/index.tsx) · `resolveTurnCutSeq`（`turn.data.get('turn-tail').seq ?? turn.end?.seq`）与 fork 参数组装处、[src/client/branch-action.tsx](../../src/client/branch-action.tsx) · `AcpBranchAction`（`resolveHostFork` / 点击处理）、[src/client/store/chat-sessions.ts](../../src/client/store/chat-sessions.ts) · `forkChatSession`。
- **宿主证据**：指南 `docs/upgrade-guide/v0.3.0-rc.2/session-fork-stored-cut/guide.zh.md`；`packages/api/session-controller/src/fork-cut.ts` · `resolveForkBoundary`（`exact` 切点只接受已存储事件，`stored` 排除冷读补出的内存 `interrupted turn/end`），不匹配时 `forkSession` 抛 `RemoteError('session/fork-unavailable')`。
- **用户影响**：对「最后一轮中途崩溃、之后未以写方式恢复过」的 NTR 会话点分支，切点落在合成 closer `seq` 上，第一阶段宿主 fork 失败；插件的 `fallbackOnError: true` 只作用于第二阶段 `session/chat-fork-adopt`（见 [src/bridge/manager.ts](../../src/bridge/manager.ts) 的 fork adopt 分支），救不了第一阶段，用户看到报错且不建子会话（无数据损坏）。正常完成轮次、已存历史切点均正常（实机分叉成功）。
- **typecheck 抓不到的原因**：运行时错误码与持久化边界语义。
- **双代兼容修法建议**：在 `forkChatSession`（或点击层的宿主 fork 错误处理）捕获宿主 fork 拒绝且错误文本/`code` 为 `session/fork-unavailable` 时，**不重发宿主 fork**，改为按插件既有 `mode: 'portable'` 路径创建分支会话并携带本地可截断历史（复用 `session/chat-fork-adopt` 的 portable 分支与 `pendingHandoff`，不破坏约束 39 七态机）。若改动触及约束 39 行为描述，同提交同步 [AGENTS/ui.md](../../AGENTS/ui.md) §12 与对应 `tests/store/` fork 用例。此条优先级低，可与前四条分开提交。

### 4.6 【低】其余小项与批次 C 清理

1. **`AcpLlmAdapter` 缺 `imageRequestTarget`**：
   - 位置：[src/bridge/adapter.ts](../../src/bridge/adapter.ts) · `AcpLlmAdapter`（`implements LlmAdapterLike`，未继承 `LlmAdapter`）与 [src/protocol/llm.ts](../../src/protocol/llm.ts) · `LlmAdapterLike`。
   - 宿主证据：`packages/llm/llm/src/index.ts` · `LlmAdapter.imageRequestTarget` 有基类默认实现，返回 `{ width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }`；`LlmRuntime.imageRequestTarget` 直接调用 `this.registration(provider).adapter.imageRequestTarget(...)` 无回退。全仓主要调用方是 CUA 包；正常 NTR 对话与计费（走已实现的 `imageRequestPricing`）不触发。
   - 修法（低优先）：在 `LlmAdapterLike` 补可选 `imageRequestTarget` 签名（沿用本文件局部结构类型，纯类型不引运行时值），在 `AcpLlmAdapter` 按上述默认返回结构补一个方法（入参用本地 `{ width: number; height: number; bytes: number }` 结构类型即可），消除 CUA 边界 `TypeError`。
2. **`outputSchema: false` 残留死键（即原方案批次 C §3.1）**：
   - 位置：[src/bridge/acp-local-provider.ts](../../src/bridge/acp-local-provider.ts) · `LOCAL_CAPABILITIES`、[src/bridge/delegate-provider.ts](../../src/bridge/delegate-provider.ts) · `NO_START_CAPABILITIES`（及文件头注释对 `outputSchema` 的旧提及）。
   - 已核实运行时无害：`dsh-subagent` 的 `assertCapabilities` 只检查 `agentPreset/agentOptions/depthLimit` 三个键，多余键忽略；删除键对旧宿主也安全（`false` 与 `undefined` 在布尔判断里同为不支持）。
   - 切到 `0.4.0-rc.1` 类型墙后按原方案 §3.1 同步清理：[tests/bridge/continuable-harness.ts](../../tests/bridge/continuable-harness.ts) 移除 `options.outputSchema` 字段与透传，[tests/bridge/acp-local-provider.spec.ts](../../tests/bridge/acp-local-provider.spec.ts)、[tests/delegate-provider.spec.ts](../../tests/delegate-provider.spec.ts) 的 `capabilities` `toEqual` 断言去掉 `outputSchema: false`（`tests/delegate-native.spec.ts` 断言 `not.toHaveProperty('outputSchema')` 本就兼容，复核即可）。
   - 注意原方案 §3.1 说「删键」而旧方案测试曾断言 `capabilities` 含 `outputSchema: false`：若希望保留测试对对象形状的精确断言又兼容旧宿主语义，删键后更新这几处 `toEqual` 即可，不要保留死键只为喂测试。
3. **`readPluginReloadStatus` 读不存在的 `row.title`**：[src/reload-status.ts](../../src/reload-status.ts) · `readPluginReloadStatus`（`titles` Map 读 `row.title`，以及 `add({ ..., label: agent.session.title })`）：宿主 `Session` 无 `.title`（在 title 投影/header 元数据里），导致原生 turn 的活动标签为 `undefined`；只影响 reload 活动标签显示。属 0.3.0 起既有问题，优先级低，可顺带只读投影或留空回退 `agentId`（与 ACP turn `label: turn.agentId` 一致），不阻塞 RC 适配。
4. **`probeHostActionLabels` 在 `useAccess` 受限会话误报告警**：[src/client/index.tsx](../../src/client/index.tsx) · `probeHostActionLabels` 在 `[data-turn-tail]` 出现时一次性探测（`probedHostLabels = true`），而 `0.4.0-rc.1` 的 `TurnTailNodeView` 原生分支按钮受 `useAccess('session/fork')` 控制、`MessageFeedbackActions` 受 `useAccess('messageFeedback/put')` 控制；在隔离 profile（权限为 false）原生按钮根本不挂载，插件打出误导性 `console.warn('[dsh-ntr] none of the host message-action labels matched...')`。已逐语言核对 `message.branch` 与 `action.like` / `action.dislike`（含 Active）与 [src/client/branch-action.tsx](../../src/client/branch-action.tsx) · `HOST_BRANCH_LABELS` / `HOST_LIKE_LABELS` 完全一致，隐藏 CSS 没问题。可仅在宿主按钮权限可用时探测或降级为 debug 日志；不必须改。
5. **【非 0.4.0 新增，仅记录观察】`session.events` 不存在**：[src/index.ts](../../src/index.ts) · `wireAcpMode` 的 `(session.events?.length ?? 0) > 0` 分支与 `src/impl/session-log.ts` 的事件去重扫描——宿主 `Session` 自 `0.3.0-rc.1` 起就没有 `.events` 属性，导致 `wireAcpMode` 总走 `coldAcpMode`（`sessionPersistence.open(..., 'read')`），可能读到尚未 flush 的磁盘日志。0.3.0 已存在、行为在 0.4.0 未变，建议另开小任务核对宿主活会话事件读取接口后修，**不混入本次 RC 适配最小提交**。

---

## §5 已核实兼容面清单（本次实测或逐源码核对，无需改动）

- **Preset / Bundle patch / 入口**：`dsh.bundle.patch` 数组解析（`app-boot` `bundlePatchPaths`）；`@deepseek-ai/dsh-agent-preset` `Config`（`id/name/description/order/plugins`）与 `@deepseek-ai/dsh-persona` `Config`（`prefix/complete/includeRuntimeContext`）未变；preset 内插件名按声明 Loader `baseUrl`（profile 基准）解析 `dsh-ntr/acp-guard` 正常；具名导出 `name/inject/apply` 正常，`inject = ['webServer', 'connection']` 服务键未变。
- **通道与 SSE**：`ctx.connection.register` 运行存在（TS private 但原型方法在），`rpc.handle` 回退在；`ctx.webServer.register({ kind: 'exact', path: '/api/acp/stream', auth: 'required', resource })` 与 `WebResourceRoute` 契约一致，`flushHeaders` + 流式 body 转发正常（设置页实测「事件流已连接」）。
- **默认模型守卫**：`AgentDefaultModelConfig.saveSelection` / `currentSelection` 签名未变，`dsh-ntr/agent-default-model` 包装兼容且当前宿主行 `active`。
- **LLM 层与辅助模型 purpose**：`LlmAdapter` 仅 `stream` 为抽象，其余成员有默认实现，`prepareCall` 返回 `{ model, stream }` 符合 `PreparedAdapterCall`，`registerAdapter` 返回的可调用句柄仍是函数；`GenerateOptions.purpose` / `sessionId` / `messages` 未变，`declare module '@deepseek-ai/dsh-llm/types'` 迁移已完成且 `advisor` / `assistant` purpose 合并正常；`StreamChunk` / `TokenUsage` / `FinishReason` 一致，`llm/models-updated` 仍在。`session-title` 仍由 `dsh-session-title-first-prompt-llm` 以 JSON 数组提示词发起 `purpose: 'session-title'`，默认 `auxiliary-model` 回落主模型时仍能被 `localPurposeChunks` 解析；`compaction` / `auto-review` / `timeline-report` / `translation` purpose 拒绝与匿名无 `sessionId` 调用拒绝均成立。
- **Guard 与 tools plane**：`agent.model.select/current`、`agent/inbox/inserted` / `claimed`（事件名与 `{ agent, message, ... }` 载荷、早于 `model.current()`）、`agent/pre-step` waterfall 与 `PreStepDecision`（`reject` 在 `step/start` 前记 `blocked`）、`agent/request` waterfall 保留、`GenerateOptions.messages` 仍来自 `session.deriveMessages()`。`isRegistryToolsPlane`（有 `include` 无 `resolve`）仍判真；`register(tool)`、`include`、`restrict`（`deny` 不校验未知名字，故 `'workflow'` 残留安全）、`ToolStep.capture` / `declares`、`tools/change`、`tools/execute` 载荷全部兼容。
- **子代理接缝**：`continuable: true` 仍是正式必需声明，`registerProvider` 回滚语义、`startActivation` spec 字段（`provider/label/prompt/agentPreset/parent/signal/delivery/cwd`——键名仍为 `cwd`）、`SubagentResult`（`output/diagnostic/stopReason`）、`delivery: 'parent'` 结算通知先于 `activation.result` resolve、`subagent/start|end` 的 `SubagentRunInfo`、`agent/created` serial 载荷、`subagent/descriptor` `version: 3`、`sessionQuery.observeSession`（带 `events` 与 disposer）、`subagents.interrupt`（`keepInbox` 行为）、`Inbox` 操作、`tools/pre-execute` deny 形状、`send_message` 参数 `agent` 均兼容（真实 SubagentRuntime + Team + JSONL 测试台在 0.4.0-rc.1 下全绿）。
- **持久化与工作区其它 API**：`SessionPersistence` 抽象成员新增未影响（无类 `extends SessionPersistence`），`open(id, 'read')` / `SessionHandle.header` / `read` / `close`、`capabilities().delete` 与 `reserveDeletion` 与 `src/bridge/dsh-archived-delete.ts` 兼容；V4 `assertV4MessageSources`（已移至 `dsh-session-format-v3-to-v4` 的 `message-sources.ts`）仍只拒 `kind === 'plugin'` 并允许额外字段，`kind: 'dsh-ntr'` + `form: 'notice'` + `summary` 合法。`sandboxPolicy.resolve({ session })` 的 `workspaceRoot` / `additionalWritableRoots`、`workspaceRegistry` 的 `list` / `archivedSessionIds` / `unarchiveSession` / `accounts` / `detachSession`、`workingDirectory.get(session)` 均在。
- **内置更新与 Cordis 细节**：`pluginManager` 的 `listBundles` / `registries` / `installBundle(spec, { enabled, registry })` / `removeBundle` 签名、`ChangeResult.application`（`'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled'`）、`ManagementError.code` / `diagnostic`、`plugin-manager/operation` 载荷均兼容（`src/update.ts`、`src/reload-status.ts` 及单测验证）。`ctx.on/once` 无布尔第三参、无 `'timer'` 注入或 `ctx.timer`、无点号关联服务字符串键。
- **浏览器客户端**：`dsh.client.inject` 七项模块与 `ui-primitives` 用到的导出全在；所有实际使用的槽位 key 与 kind（含 `conversation.hero.frame` 的 `hoc` + `id` + `owner.hero`、`contextMenu.icon` 的 `key`、`conversation.composer.dock` 的 `activity` `hooks.performanceUsage` 透传）匹配；`sessionPanelActivities`（`register` 参数、7 状态枚举、`action`、`details`、`observe` 按值比对）与 `subagentCatalog` 投影（v2 事件仍被 `eventDataSchema` 接受，v3 行含可选 `name`）兼容；`sessions.fork` / `uiWorkspace.forkSession` 签名与返回值、`uiConversation.binding(id).target('chat')` turn-tail 快照、`uiSession.adapter.current` / `retainedBy.mainView` 兼容；CSS 变量与滚动属性未踩 `transcript-width-variables` / `conversation-scroll-marks`；8 语言分支与点赞点踩 `aria-label` 全部命中现有 CSS；下拉均已 portal 到 `document.body`；`ChatSnapshot.legacy` / `session/page` 零引用。
- **现场两处疑似项已排除为虚惊（记录备查，不要误报为回归）**：
  1. 隔离页面 NTR 会话 `/` 菜单里出现的数十条宿主技能，经页面内直接调用包装后的 `skill.candidates` 验证，来自插件自己的 `options.skills` → RPC `agent/skills` → `skillFlavorOf` 对自定义/mock 命令的默认 flavor 扫描了用户全局技能目录（`~/.agents/skills` 等），并非宿主 `inputTriggers` 漏包装；宿主命令与 agent 命令隔离是正常的。若希望 mock/自定义 agent 不扫全局宿主技能目录，属插件 `skillFlavorOf` 自身产品策略问题，与 DSH 0.4.0 升级无关。
  2. 控制台 `[connection] generation is still not ready after 3000ms` 为隔离环境启动期偶发连接初始化告警，随后连接正常、SSE 与 RPC 均通，非插件引起。

---

## §6 推荐实施批次与精确步骤

### 批次 1：运行时兼容修复（不升类型墙即可先落地并验证旧宿主不回退）

1. 落地 §4.1（`sessionStopIdsOf` 纯函数 + `src/index.ts` 接线）、§4.2（`buildWorkspaceLookup` 主目录解析与防单条异常清空全表）、§4.3（`contributions` 双形状读取）、§4.4（`matchClaim` 包装）。
2. 补对应单元测试（`archive-release` 相关 spec、`tests/slash-isolation.spec.ts`、assistant 聚合测试、更新 `tests/register.spec.ts` 断言），并做变异验证（例如把 `sessionStopIdsOf` 临时改回只读 `sessionId`、或去掉 `matchClaim` 包装，确认新用例变红）。
3. 验收（门禁档位④）：`npm run verify` 全量绿 + 独立上下文审核。此批只改运行时形状兼容，`package.json` 仍锁 `0.3.0-rc.1`，可直接在 `0.3.0-rc.x` 与 `0.4.0-rc.1` 双宿主验证。
4. 可选低优先小项（§4.5 fork-unavailable 降级、§4.6.1 `imageRequestTarget`、§4.6.3 `readPluginReloadStatus` label）单独评估/单独提交，不与主修混在一起拖长审核面。

### 批次 2：类型墙切到 `0.4.0-rc.1`（原方案批次 C 收口）

1. 修改 [package.json](../../package.json) `devDependencies`：
   - 所有值当前为 `"0.3.0-rc.1"` 的 `@deepseek-ai/dsh-*` 统一改为精确 `"0.4.0-rc.1"`（不加 `^` / `~`）。
   - `"@deepseek-ai/cordis"` 改为 `"4.3.0"`；`cordis-plugin-group` / `cordis-plugin-include` / `cordis-plugin-loader` 改为 `"1.3.0"`（与 `0.4.0-rc.1` peer `~1.3.0` 对齐）。
   - （可选保险）显式加 `"@deepseek-ai/dsh-timeout": "0.4.0-rc.1"` 到 devDependencies（不加以 `dsh-llm` 传递依赖自动落位也已实测全绿）。
   - 运行时 `dependencies`（`@agentclientprotocol/sdk`、`zod`）不动；`engines.dsh` 保持不声明（与双代兼容立场一致，不要只写 `^0.4.0-rc.1` 把 `0.3.0` 用户拒之门外）。
2. 用官方源更新依赖与 `package-lock.json`：`npm install --registry=https://registry.npmjs.org/ --no-audit --no-fund`（`.npmrc` 已设 `legacy-peer-deps=true`，不要去掉）。确认 lockfile 中所有 `@deepseek-ai/dsh-*` 解析到 `0.4.0-rc.1`、`@deepseek-ai/cordis` 解析到 `4.3.0`，无残留 `0.3.0-rc.1` 宿主包混入测试服务图。
3. 按批次 C §3.1 清理两处 `outputSchema: false` 与 `tests/bridge/continuable-harness.ts` / 两处 capabilities `toEqual` 测试断言（清单见 §4.6.2）。
4. 跑 `npm run build` 和补查 `src` + `tests` 类型变化（预期 `src` 0 错误、`tests` 无新增错误；顺手评估是否只修本次触及文件的 `tests` 类型，不擅自一次清 104 条历史债导致大范围无关 diff）。
5. 全量 `npm run verify`（在 `0.4.0-rc.1` 类型墙下跑 `prepack` + `vitest run tests`）。

### 同提交文档与门禁同步清单

- [AGENTS/host.md](../../AGENTS/host.md)：
  - §5「类型墙同步流程」把「当前是 `0.3.0-rc.1`、配 `cordis 4.2.0` 与 `cordis-plugin-* 1.2.0`」更新为 `0.4.0-rc.1` / `4.3.0` / `1.3.0`（若显式加了 `dsh-timeout` 也写明原因），并补充 `npm run typecheck` 不含 `tests` 的提醒（简短一句）。
  - §5.1 植入点表：第 11 行归档释放补明 `workspace/session-stop` 在 0.4.0 起为 `{ sessionIds }`（插件双代兼容读 `sessionIds` 回退 `sessionId`）；第 3 行若补了 `imageRequestTarget` 同步成员列表。
  - §5.2 症状表按 §5.4 纪律补新增兼容修复对应的症状行（例如：「停止并归档后 ACP 回合不取消 / 永久删除后子进程仍跑」→ `src/index.ts` archive release 的 `session-stop` 参数解析；「NTR 助理会话缺工作区标题」→ `AssistantAggregator.buildWorkspaceLookup` 读 `ws.path`；「NTR `/` 菜单缺 `/file` 或草稿恢复执行宿主命令」→ `preservedActionCandidates` / `matchClaim` 包装），代码引用写「文件 + 符号名」。
- [AGENTS.md](../../AGENTS.md)：若只修运行时内部兼容不改约束文字含义，尽量只改现有约束 19 中 `workspace/session-stop` 括号描述（若需要点明载荷）且严格控行数（`AGENTS.md` 已超 150 行软约束，文档纪律要求净增须外置等量内容）；不必为了版本号去改 `AGENTS.md`。
- 若动了 §4.5 fork 行为，同步 [AGENTS/ui.md](../../AGENTS/ui.md) §12；若改 `skills` flavor 策略（不属于本次必做项）才动 [AGENTS/ui.md](../../AGENTS/ui.md) §6。
- 收尾按文档维护纪律报告：改了哪几份 `AGENTS/` 文档与 `AGENTS.md`、行数变化、是否触发拆分阈值（单篇 >200 行 / 同主题 ≥3 篇 / 索引条目 >12 条）、孤儿文档与失效索引检查；提交用英文 Conventional Commits（如 `fix(bridge): adapt archive stop and workspace lookup to DSH 0.4.0` / `chore(deps): pin DSH type wall to 0.4.0-rc.1`），不写 AI 署名、不改 `CHANGELOG.md`、不提交 `lib/`，且只暂存本任务文件。

### 双宿主隔离冒烟清单（按 [AGENTS/host.md](../../AGENTS/host.md) §6）

1. 隔离 `dsh web`（`0.4.0-rc.1`，临时 `DSH_HOME` + 临时 `DSH_NTR_STATE_DIR`，`--port 0`）挂载本仓 `link:`，build 后用无头 `playwright-cli` 打开并关掉「预览版说明」弹窗（自定义 agent 启动命令路径**用正斜杠且不含空格引号嵌套问题**，避免命令解析差异干扰验证）。
2. 选 `NTR 模式` → composer 原生权限座位消失、模型座位变为 NTR 座位；添加 `mock-agent`（`node tests/mock-agent.mjs`）→ 发一条普通消息确认 echo、计划、任务 dock、模型/思考等级/权限座位、锁定挂牌、上下文用量环正常。
3. `/` 菜单：只出 agent 命令（及 `agent/skills` 扫描技能），不出现宿主 `compact`/`goal` 等命令，且出现保留的 `/file` 动作；草稿恢复含 `/...` 文本不执行宿主命令。
4. 分叉：点「在新对话中分支」→ 子会话打开，按能力位显示原生分叉或 portable 交接横幅。
5. 归档与归档释放：先发 `HANG`（mock 不结束回合标记）或 `PERMISSION` 类挂起请求，再对会话执行带停止的归档，确认 `workspace/session-stop` 触发 `session/cancel`、回合收口、`ArchiveReleaseTracker` 随后把会话置为 released（`agents.json` `chatSessions` 中 `releaseCause: 'archived'` 且无 `closed`）。
6. NTR 助理（含 `workspaceRegistry` 工作区）：触发一次助理聚合或查看其会话列表输出，确认会话带上了正确 `workspaceId` / `workspaceTitle`（对应 §4.2 修复）。
7. 旧宿主回归（可选但建议）：在仍保留的 `0.3.0-rc.x` 环境跑一次普通回合 + `/` 菜单 + 归档释放，验证 `sessionStopIdsOf` 与 `contributions` 回落路径。
8. 收尾：`playwright-cli close` → 按已记录的真实 `node.exe` PID `taskkill /PID <pid> /T /F` → 轮询 `Get-NetTCPConnection -State Listen -LocalPort <port>` 确认 0 监听 → 删除临时 `DSH_HOME`（不要删仓里原有的 `.playwright-cli` 目录本体，只清理本次新增文件）。

---

## §7 升级指南核对台账（供复核追溯）

按 `upgrading.md` 规则，从起点 `0.3.0-rc.1`（类型墙/对照起点；运行时兼容跨度覆盖 `0.2.2` 既有承诺）到目标 `0.4.0-rc.1`，遍历 `docs/upgrade-guide/` 下 `v0.3.0-rc.1`、`v0.3.0-rc.2`、`v0.3.0-rc.3`、`v0.3.0-rc.4`、`v0.4.0-alpha.1`、`v0.4.0-alpha.2`、`v0.4.0-alpha.3`（该版本区间无 `v0.3.0-rc.5` 目录）各目录（`v0.4.0-rc.1` 目录在 RC1 自身快照中不存在；本次 `master` 也恰停在 `dsh-v0.4.0-rc.1`）。

- **正文逐篇细读并比对代码的指南（21 篇）**：
  - `v0.3.0-rc.2`（2）：`session-fork-origin-removed`、`session-fork-stored-cut`
  - `v0.3.0-rc.3`（2）：`session-history-events`、`workflow-ralph-removal`
  - `v0.3.0-rc.4`（3）：`agent-factory-start`、`subagent-results`、`tool-registry-selector`
  - `v0.4.0-alpha.1`（6）：`agent-carrier`、`auxiliary-models`、`cordis-associate-colon`、`cordis-event-options`、`subagent-parent-options`、`workspace-environment`
  - `v0.4.0-alpha.2`（7）：`agent-loop-create`、`conversation-scroll-marks`、`cordis-std-timer`、`subagent-fork-step`、`team-menu-default`、`transcript-width-variables`、`workspace-session-stop-session-ids`
  - `v0.4.0-alpha.3`（1）：`llm-type-map-declarations`
- **核对摘要描述 + 直接验证对应代码后确认无影响的指南（4 篇）**：`v0.3.0-rc.2` 的 `chat-session-stats`（`ChatSnapshot.legacy` 在 `src` 零引用）、`v0.4.0-alpha.2` 的 `input-trigger` 与 `client-commands`（已核对 `web-app/cordis.patch.yml` 挂载行、`InputTriggerService` 与 `commandUi` 源码，插件不挂自定义组合也不调 `popupFor`）、`explicit-hostid-workspace-files`（插件不调 Workspace Files 六个 RPC，fs 走 ACP `fs/*` 与 `sandboxPolicy`）
- **判定无关并跳过的指南及理由**：
  - CUA / 电脑操作系列（`cua-bundle-retired`、`computer-use-skill`、`cua-default-enabled`、`cua-native-cleanup`、`cua-normalized-coordinates`、`cua-system-input-requests`、`cua-helper-build`）：插件不挂载 CUA 插件行也不调 CUA 工具（仅 §4.6.1 的 `imageRequestTarget` 属 CUA 路由边界顺带补齐项）。
  - compaction / pi-ai 模型目录与图片尺寸（`compaction-basic-retain-keys`、`compaction-summary-output-room`、`compaction-pressure-trigger`、`pi-ai-1-10-model-catalog`、`pi-image-dimensions`、`pi-ai-1-11-model-catalog`）：NTR 预设刻意不挂 `compaction-basic`，模型目录来自 ACP agent 而非宿主 pi-ai 静态表。
  - exec-host / forge / worktree / SSH（`exec-host-allowed-hosts`、`exec-host-policy-rename`、`exec-host-workspaces`、`ssh-connect-timeout`、`forge-worktree-split`）：插件未使用 `ctx.forge` 或 exec-host 服务/投影，`fork` 走 `sessions.fork` 与 `uiWorkspace.forkSession`。
  - 凭据启动门禁 / agent 测试注册（`credentials-required-at-startup`、`agent-testing-register`）：前者为宿主启动行为；后者只影响直接调 `AgentRegistry.register()` 的测试，本仓已用 `dsh-agent-loop-testkit`。
  - `job-registry-detach`、`new-file-preview-removal`、`workspace-client-environments`、`workspace-identity-by-id`、`explicit-hostid-workspace-files`、`session-search-remote-stream`、`session-search-service`、`session-directory-readers`、`session-persistence-deletion-members`、`session-persistence-fork-continuation`、`ptc-remove-execution-mode`：经符号与 API 调用核对，插件只用 `workspaceRegistry` 的 `list`/`archivedSessionIds` 等稳定方法，不消费 `IWorkspaces` 增量环境流、`workspace.rename`、`session/page`、`/client/directories`、PTC `executionMode` 配置，也不实现 `SessionPersistence` 子类；`SessionPersistence` 新增抽象成员未命中（grep `extends SessionPersistence` 为 0），`Workspace` 存储域 v3 的 `archivedSessionIds` 全局单例与 `domain/changed` 形状实测未变（v2→v3 存储迁移实测正常）。