# 已知问题登记

> 用途：记录已确认、暂缓修复、需要单独提交的问题。每条写明现象、证据、影响范围、复现方式与建议修复方向。
> 与 `implicit-state-machines.md` 的阶段工作解耦：这里的问题不阻塞阶段推进，但必须有独立提交。

## 1. `tests/skills.spec.ts` 的符号链接用例在整仓运行时偶发失败

**状态**：已修复（提交 `23bc581`）。观察于阶段 1（`refactor(state): stage 1 ACP verdict book`，提交 `e1638db`）。

**失败用例**：`scanSkillDirs > skips symlinked skill dirs that resolve outside their group anchor, and counts them`。

**失败断言**：`tests/skills.spec.ts:168`，`expect(result.skippedExternalSymlinks).toBe(madeOutside ? 1 : 0)`，实际收到 `0`，期望 `1`。同一用例的前一条断言 `tokens(result.skills)` 通过，说明扫描本身完成，只有外部链接的计数丢失。

**根因**（修复前整仓连续 2 次复现，临时诊断代码取证）：
1. 扫描循环对符号链接子项调用 `realpathSync(childPath)` 时抛 `ENOENT`（errno -4058）。旧 `realPathOr` 吞掉该错误，回退返回链接自身路径。
2. 回退路径字面上位于 group 锚点内，`isUnderPath` 返回 `true`，于是既不计入外部链接数，也不报错。
3. 随后 `statSync(childReal)`（旧实现第 158 行）同样抛 `ENOENT`，被 `catch { continue }` 静默跳过，`skippedExternalSymlinks` 保持 `0`。两个真实 skill 由直接目录扫描得到，因此 `tokens` 断言仍通过。
4. 取证记录：失败时 `lstatSync` 正常且 `isSymbolicLink()` 为真；`readlinkSync` 返回链接记录的目标（整仓运行下被上层文件系统映射改写）；`realpathSync.native(link)` 与 `statSync(link)` 均返回 `ENOENT`，而同一进程对 `readlink` 记录的目标调用 `realpathSync.native` 可成功。失败在该次扫描内持续存在，单纯重试无法恢复。

**修复**（`src/skills-scan.ts`）：
1. 第 125-140 行新增 `retryLinkRead`：对链接的 `realpath` / `stat` 最多重试 3 次、间隔 10ms，覆盖 Windows 上刚创建链接的瞬时不可用。
2. 第 143-154 行新增 `resolveLinkTarget`：跟随链接失败后，读取 `readlinkSync` 记录的目标并用 `realpathSync.native` 规范化，再交给 `isUnderPath` 判定包含关系；仍无法解析时返回 `undefined`。
3. 第 195-208 行：无法解析的链接计入 `skippedExternalSymlinks` 并跳过，不再静默丢弃。它与外部链接共用计数，含义是“拒绝扫描的链接”；`lstat` 失败仍静默跳过（取证显示 `lstat` 未失败，且给 2000 项目录扫描加失败重试会放大约 10 倍耗时）。

**验证**：`npx vitest run tests/skills.spec.ts` 连续 20 次全绿；`npm test` 整仓连续 2 次全绿（51 文件 / 1418 例）；`npm run typecheck` 与 `npm run check:size` 通过。

**影响范围**：仅测试曾观察到失败；产品代码的扫描在修复后对不可解析的外部链接计数更完整。

## 2. `docs/acp-mode.md` 仍提到已删除的 `acpModeAsked`

**状态**：已修复（提交 `bed46e9`）。观察于阶段 1。

`docs/acp-mode.md:136` 曾以 `acpModeAsked` 描述提问节流。阶段 1 已把它下沉为 store 内的独立节流表，对外暴露 `claimAcpAsk(sid, ttlMs)` 与 `releaseAcpAsk(sid)`。该段现在按 store 的方法名描述，并说明 `agent-preset/selected` 帧携带 / 不携带 preset 时的两条路径。

## 3. 崩溃会话冷读的原生 fork 被 `session/fork-unavailable` 拒绝时不降级 portable

**状态**：已确认、暂缓修复（DSH `0.4.0-rc.1` 适配审查后用户确认延后；源自 `docs/plan/dsh-0.4.0-rc.1-adaptation.md` §4.5）。

**现象**：对「最后一轮中途崩溃、之后未以写方式恢复过」的 NTR 会话点「在新对话中分支」时，`src/client/index.tsx` 的 `resolveTurnCutSeq` 取到冷读合成 closer 的 `seq`；宿主 `resolveForkBoundary`（`stored` 边界只认已持久化事件，排除内存补出的 `interrupted turn/end`）拒绝切点并抛 `session/fork-unavailable`。`src/client/store/chat-sessions.ts` 的 `forkChatSession` 的 `fallbackOnError` 只作用于第二阶段 `session/chat-fork-adopt`，救不了第一阶段，用户看到报错且不建子会话（无数据损坏）。

**证据**：宿主升级指南 `docs/upgrade-guide/v0.3.0-rc.2/session-fork-stored-cut` 与 `packages/api/session-controller/src/fork-cut.ts` 的 `resolveForkBoundary`；插件 `src/client/branch-action.tsx` 的 `AcpBranchAction` 与 `forkChatSession` 错误分支。正常完成轮次与已存历史切点分叉正常（`0.4.0-rc.1` 实机冒烟已通过）。

**影响范围**：仅上述冷读合成切点场景的原生分叉入口；其它分叉路径不受影响。

**复现方式**：在支持 `loadSession` 的 mock agent 上跑一轮后中途 kill 进程（不落写恢复），直接对最后一轮点分支；切点落在合成 closer `seq` 时宿主返回 `session/fork-unavailable`。

**建议修复方向**：不要在第一阶段 `session/fork` 失败后直接重发 portable adopt——`forkChatSession` 的 portable 分支依赖宿主 fork 已产出的带 fork 父谱系的子会话句柄，绕开原生 fork 新建普通会话拿不到合法谱系，且合成 closer 的内存 `seq` 与持久化事件边界不对齐，直接按它截断本地历史有切错位置的风险。应先核对宿主是否提供不带 stored 切点限制的 fork 入口或可重解析持久化切点的 API，再确定最小降级路径；若改动 fork 七态行为需同步 `AGENTS/ui.md` §12 与 `tests/store/` fork 用例，单独提交。

## 4. `wireAcpMode` 与事件去重读取不存在的宿主 `session.events`

**状态**：已确认、暂缓修复（非 0.4.0 新增，0.3.0 已存在；用户确认不混入本次 RC 最小提交；源自 `dsh-0.4.0-rc.1-adaptation.md` §4.6.5）。

**现象**：`src/index.ts` 的 `wireAcpMode` 用 `(session.events?.length ?? 0) > 0` 判断热会话，并用 `src/impl/session-log.ts` 的事件扫描去重；宿主 `Session` 自 `0.3.0-rc.1` 起没有 `.events` 属性，该条件恒为 `false`，于是每次走 `coldAcpMode`（`sessionPersistence.open(id, 'read')`）从磁盘读日志，可能读到尚未 flush 的尾部。

**证据**：宿主 `packages/session/session/src/index.ts`（`Session` 字段清单无 `events`）；`wireAcpMode` 的 `session.events` 引用与 `src/impl/session-log.ts` 的事件扫描。

**影响范围**：ACP mode 冷恢复路径多一次持久化打开读取；行为自 0.3.0 起一致，未见 0.4.0 新增退化。

**复现方式**：在活会话上触发 `wireAcpMode` 并 spy `sessionPersistence.open`，`session.events` 为 `undefined` 导致必走 `coldAcpMode`。

**建议修复方向**：另开小任务核对宿主活会话事件读取接口（如 `session/deriveMessages` 或宿主暴露的事件流接口）后替换 `session.events` 判断，补热会话未 flush 场景测试并同步 `AGENTS/host.md` / `AGENTS/state.md` 对应描述，单独提交。

## 5. `probeHostActionLabels` 在原生动作按钮权限受限时打出误导性告警

**状态**：已确认、低优先暂缓（用户确认本次跳过 §4.6.4；在 `0.4.0-rc.1` 隔离冒烟中实测复现）。

**现象**：`src/client/index.tsx` 的 `probeHostActionLabels` 在 `[data-turn-tail]` 首次出现时一次性探测并置 `probedHostLabels = true`，宿主 `0.4.0-rc.1` 的 `TurnTailNodeView` 分支按钮受 `useAccess('session/fork')` 控制、`MessageFeedbackActions` 受 `useAccess('messageFeedback/put')` 控制；在权限为 false 的隔离 profile（或未开启 message feedback 的 profile）原生按钮根本不挂载，插件打出 `console.warn('[dsh-ntr] none of the host message-action labels matched...')`。隐藏 CSS 本身正常（8 语言 label 与 `src/client/branch-action.tsx` 的 `HOST_BRANCH_LABELS` / `HOST_LIKE_LABELS` 完全一致），不影响功能，只是控制台噪音。

**证据**：`0.4.0-rc.1` 隔离冒烟结束时控制台唯一 1 条 warning 即此条；宿主 `packages/client/ui-conversation` 的 `TurnTailNodeView` 与 `message-feedback` 按钮 `useAccess` 门禁。

**影响范围**：仅无对应权限 profile 下的一次性 console 告警；NTR 对话内原生按钮隐藏 CSS 仍生效。

**复现方式**：在权限服务对 `session/fork` 返回 false 的 profile 打开带 `[data-turn-tail]` 的 NTR 会话，观察 console。

**建议修复方向**：探测前先读宿主对应权限/access 状态，仅在按钮可能挂载时探测；或将「权限受限未挂载」与「label 真不匹配」区分日志级别（后者才 `warn`），单独小提交。
