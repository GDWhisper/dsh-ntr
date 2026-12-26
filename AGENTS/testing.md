# 测试架构与性能纪律

本仓有 300+ 测试文件、4,000+ 用例；Windows 上一次进程创建与清理的代价远高于 Linux，jsdom 也无 CSS 选择器缓存。新加或改动测试时须守以下规则，防止 `npm run verify` 再次膨胀。

## 1. 两池分工与归属（`vitest.config.ts`）

- **`bridge` 池（`pool: 'forks'`，`singleFork: true`）**：只跑真正启动外部 OS 子进程（`mock-agent.mjs`、`cmd.exe`、真实 CLI 进程）的集成测试。因为 Windows 进程表争用下多 fork 会成批超时，该池锁定单进程串行执行，每多一个文件都要串行付一次完整 `collect` 成本。
- **`unit` 池（`pool: 'threads'`，`maxWorkers: 3`）**：跑所有内存单测、jsdom 渲染测试，以及 `tests/bridge/` 下不启动 OS 子进程的纯内存服务测试（在 `vitest.config.ts` · `IN_PROCESS_BRIDGE_SPECS` 显式登记）。
- **硬规则**：
  1. 能用纯函数 / fake host 覆盖的逻辑（`tests/impl/`、`tests/store/`、直接测 `*Service`），**禁止**起真实 `mock-agent` 子进程；真实子进程只保留给 stdio 握手、崩溃恢复、审批超时、进程树回收等必须经 OS 进程边界的链路。
  2. 按主题放在 `tests/bridge/` 下、但**不启动 OS 子进程**的 spec，必须同步登记到 `vitest.config.ts` · `IN_PROCESS_BRIDGE_SPECS`（或直接放在 `tests/` 顶层 / `tests/impl/`），避免占 `singleFork` 串行队列；反之，一旦文件开始启动真实子进程，必须从 `IN_PROCESS_BRIDGE_SPECS` 移出。
  3. 同一真实子进程 spec 内，同配置的用例优先在 `describe` 内复用同一个 `BridgeManager`；确需多个独立 manager 时，`afterAll` 必须用 `Promise.allSettled` 并行清理并聚合抛错（见 `tests/bridge/agy-subagent-poll.spec.ts`），**禁止** `for...of` / `for await` / `while` 串行排队等待 `shutdownAll()`（常规计数重试循环如 `rmSync` EPERM 重试除外），且 Windows 临时目录删除需带 `maxRetries` / `retryDelay`。

## 2. jsdom 渲染与查询纪律

- `tests/setup-jsdom-styles.ts` 在 `unit` 池里仅对两张超大运行时样式表（`src/client/panel/styles.ts` 与 `src/client/acp-style.ts`）标注 `type="text/plain"` 跳过 CSSOM 解析，同时完整保留 `textContent` / `data-dsh-ntr-style` / `isConnected` 供样式与主题 token 断言校验。不要依赖 jsdom 对这两张表执行纯 CSS `display: none` / `visibility: hidden` 的计算样式断言；需要验证真实布局与 CSS 隐藏请走 [host.md §6](./host.md) 或 `tests/visual/`。
- 测单个卡片或子控件时，优先直接挂载子组件，不要为一条字段断言反复挂载整页 `AcpSettingsSection`。
- 在任何挂载整页 `AcpSettingsSection` 的 spec 中（如 `tests/panel/`、`tests/save-stage.spec.ts`、`tests/shared-mcp-ui.spec.tsx`、`tests/skills-mcp-preference.spec.tsx` 等），纯 `{ name }` 的角色查找优先使用 `tests/panel/harness.ts` 的 `byRole` / `queryByRole` / `findByRole`（避免 Testing Library 对整棵 DOM 树反复算完整 AccName）；带 `level` / `pressed` / `checked` 等隐式 ARIA 状态的查询保留 Testing Library 原生 API。

## 3. 时钟与等待纪律

- 计时器、节流、防抖、倒计时、超时状态机优先使用 `vi.useFakeTimers()`，**禁止**为了测计时逻辑写秒级真实 `setTimeout`。
- 真实子进程测试必须走真实时钟时，优先通过 `BridgeTuning` 把轮询间隔、静默窗口、超时压到百毫秒级（见 `tests/bridge/agy-subagent-poll.spec.ts` · `pollHarness`），等待事件优先用 `waitFor` / `until`，避免写固定 `sleep(1000+)`。

## 4. 自动化门禁（`npm run check:tests`）

- 实现：`scripts/check-test-hygiene.mjs`（单测：`tests/check-test-hygiene.spec.ts`），已接入 `package.json` 的 `prepack`（`npm run verify:fast` / `verify`）与 `.githooks/pre-commit`，耗时 <1 秒：
  - **硬拦截（error）**：
    - `vitest.config.ts` · `IN_PROCESS_BRIDGE_SPECS` 无法解析、存在不存在的路径、重复条目，或登记了实际调用真实子进程原语的文件；
    - `tests/bridge/` 下的真实子进程 spec 中出现 `afterAll` 串行 `for...of` / `for await` / `while` 清理循环。
  - **软提醒（warning，不阻断）**：
    - `tests/bridge/` 下未登记进 `IN_PROCESS_BRIDGE_SPECS`、但源码未见子进程 / `BridgeManager` 痕迹的疑似纯内存 spec；
    - 任何挂载整页 `AcpSettingsSection` 且存在大量纯 `{ name }` 的 `screen/within.*ByRole` 调用的测试文件（单文件 ≥10 处）；
    - 未使用 `vi.useFakeTimers()` 却包含字面量 `>= 1000ms` 真实 `setTimeout` sleep 的测试文件。
