# DSH `0.3.0-rc.4` 升级重载契约核对归档

> 核对日期：2026-12-21。依据本地研究仓 `M:\Coding\research\deepseek-harness`（标签 `dsh-v0.3.0-rc.1`，只读）定位精确宿主包名后，从 npm 官方源（`https://registry.npmjs.org/`）拉取并解包 `0.3.0-rc.4` 发布产物到临时目录核对。**本次仅做静态契约核对与留档，未修改业务代码或仓库依赖。**

## 核对结论

此前 [dsh-0.3.0-adaptation.md](./dsh-0.3.0-adaptation.md) 与 `package.json` 停在 `0.3.0-rc.1`，且本地未安装 `dsh-plugin-manager` / `dsh-client-modules` / `dsh-client-hmr`。对照真实发布的 `0.3.0-rc.4` 产物后确认：**`dsh-ntr` 当前在 `src/reload-status.ts` 与 `src/client/plugin-reload.tsx` 中对宿主事件、服务和模块图的字段假设全部与 `0.3.0-rc.4` 一致**；同时确认了若干时序与后续改进点，无需另立全量重构计划。

### 已核对的 `0.3.0-rc.4` 包

- `@deepseek-ai/dsh-plugin-manager@0.3.0-rc.4`
- `@deepseek-ai/dsh-client-modules@0.3.0-rc.4`
- `@deepseek-ai/dsh-client-hmr@0.3.0-rc.4`
- `@deepseek-ai/dsh-client-ui-brand-official@0.3.0-rc.4`
- `@deepseek-ai/dsh-client-ui-conversation@0.3.0-rc.4`
- `@deepseek-ai/dsh-client-ui-renderer@0.3.0-rc.4`

（本地研究仓 `M:\Coding\research\deepseek-harness` 只有 `dsh-v0.3.0-alpha.1` 与 `dsh-v0.3.0-rc.1`，尚未拉取 `rc.4` 标签；Electron 桌面壳自身包未在本次解包范围内。）

---

## 逐项契约核对

| 契约 | `0.3.0-rc.4` 真实定义与行为 | 与 `dsh-ntr` 当前代码比对 |
|---|---|---|
| `plugin-manager/operation` | `@deepseek-ai/dsh-plugin-manager` (`lib/types/types.d.ts` · `PluginOperation`)：事件模式 `parallel`，字段含 `id`、`time`、`reason`、`target`（`string \| null`，安装取解析后的 registry 包名）、`stage`（`'install' \| 'enable' \| 'remove'`）、`enabled?`、`version?`、`phase`（`'started' \| 'settled' \| 'unknown'`）；`settled` 另带 `application`（`'applied' \| 'restart-required' \| 'overridden' \| 'failed' \| 'cancelled'`）、`changed`、`errorCode?`、`restartReason?`。直接 CLI/手改文件不发该事件。 | **完全一致**（[src/reload-status.ts](../../src/reload-status.ts) · `installPluginReloadObserver` 与 [src/client/store/reload.ts](../../src/client/store/reload.ts) 读取与映射的全部字段/枚举均匹配）。 |
| `plugin-manager` 事件与激活时序 | `change()` 在加锁和执行 `operation` **之前**发出 `phase: 'started'`；`installBundle` 在锁内执行 `selectBundle` → `publishAndReload()`（即 `await hmr.reconcileProfile(requiredIds)`）；锁释放后才发出 `phase: 'settled'`。 | **已确认**：从旧版升级或 `removeBundle` → `installBundle` 替换时，新纤维启动时 `started` 通常已发出（必然错过 `started`），但正常 HMR 路径下 `settled` 会在新纤维激活后才发出；`installPluginReloadObserver` 现已正确处理缺失 `started` 的情形。 |
| `clientModules.graph()` | `@deepseek-ai/dsh-client-modules` (`lib/types/index.d.ts` · `ClientModuleRegistry.graph()`, `WebBootGraph`, `WebBootEntry`)：返回 `{ rev, release?: { version, commit? }, entries: { id, rev, url, ... }[] }`。`internal/plugin` 触发后通过 `queueMicrotask` 执行 `flush()` 更新 `this.composed`。 | **完全一致**，且从源码证实 `graph()` 存在微任务级滞后可能；当前 [src/reload-status.ts](../../src/reload-status.ts) 的 15 秒宽限窗补读机制方向正确。 |
| `ctx.modules.manifest` | `@deepseek-ai/dsh-client-modules` (`lib/types/client/system.d.ts` · `ClientModuleSystem.manifest`, `BootManifest`, `BootModuleRow`)：`{ rev, release?: { version, commit? }, modules: { id, rev, url, initialUrl, ... }[], plugins: ... }`。 | **完全一致**（[src/client/plugin-reload.tsx](../../src/client/plugin-reload.tsx) · `pagePluginReplacement` 与 `readManifestRevision` 字段完全匹配）。 |
| `ctx.modules.entries.state` | `@deepseek-ai/dsh-client-modules` (`lib/types/client/entries.d.ts` · `ClientEntryState`)：`{ syncing: boolean, failures: readonly { id: string; message: string }[] }`。 | **完全一致**（[src/client/plugin-reload.tsx](../../src/client/plugin-reload.tsx) · `installPluginReloadGuard` 判据完全匹配）。 |
| `client-hmr` 推送 | `@deepseek-ai/dsh-client-hmr` (`lib/index.js`)：订阅 `clientModules.onGraphChanged` 与 `onRebuilt`，经 `pluginEvents` 流推送 `baseline` / `graph` / `rebuilt`。浏览器端是否应用仍由 `ClientEntries.sync` 与 `entries.state` 异步驱动，晚于宿主 `settled`。 | **一致**；浏览器端等待 `syncing === false` 再比对 `pagePluginReplacement` 符合真实异步流。 |
| `conversation.hero.frame` & `pixel-whale` | `ui-conversation@0.3.0-rc.4` 仍用 `conversation.hero.frame` 包裹 `<div data-conversation-scroll>`；`ui-renderer@0.3.0-rc.4` 的 `renderOutletContent` 仍在 `outer !== undefined` 时插入 `<Anchor data-slot-children>`；`ui-brand-official@0.3.0-rc.4` 仍注册 `id: 'pixel-whale'` 并渲染 `canvas[data-home-whale]`。 | **与 `0.3.0-rc.1` 一致**；[AGENTS/ui.md](../../AGENTS/ui.md) §15 记录的「插件升级/热重载改变 `hoc` 层会重挂载子树」结论在 `rc.4` 仍成立。 |

---

## 新发现的后续关注点（非阻塞）

1. **宿主已原生提供 `pluginManager.updateBundle`**：`@deepseek-ai/dsh-plugin-manager@0.3.0-rc.4` 已实现 `updateBundle(name, version, options)` 并发送 `plugin-manager/update-state`（存在 HMR 时内部自动走 `removeBundle` → `installBundle` 并在失败时恢复）。后续可评估让 [src/update.ts](../../src/update.ts) 优先复用宿主 `updateBundle`（当前手写兼容逻辑仍可用，且 `installPluginReloadObserver` 只看 `reason === 'install'`，不会被中间 `remove` 干扰）。
2. **`hmr-guard` 拦截外部安装时的窄窗语义**：如果用户在有活跃回合时从**宿主插件页**（非 `dsh-ntr` 更新卡）触发安装，`hmr-guard.ts` 返回空的 `{ warnings: [], pending: [] }` 可能会让 `plugin-manager/operation` 误报 `application: 'applied'`，而新纤维实际要等回合结束后才激活。`dsh-ntr` 更新卡自身会先拦截 `busy`，不受此影响；后续如需收紧可核查 `hmr-guard.ts` 是否应在拦截 `reconcileProfile` 时返回 `pending` / `restartReason`。
3. **未覆盖的真机缺口**：桌面端 Electron 壳不在上述 npm 包内，因此以下两点仍需真机复现/冒烟确认：
   - 桌面端页面刷新时 `window.__DSH_BOOT__` 是否真会复用启动时的旧图；
   - 桌面端真实升级（尤其从旧版首升）时的 `/acp` `plugin/reload-status`、`plugin/version` 响应及控制台日志。

## 可选后续动作

- 目前无需为「升级重载契约」单独开重构计划；如需在测试里锁住 `0.3.0-rc.4` 精确结构，可在后续修改 `tests/plugin-reload.spec.tsx` 时按上表补齐 `stage` / `changed` / `message` 字段样本。
- 若未来计划把 `package.json` 的 `@deepseek-ai/dsh-*` devDependencies 整体升到 `0.3.0-rc.4`，再参照 [dsh-0.3.0-adaptation.md](./dsh-0.3.0-adaptation.md) 另立宿主适配计划。
