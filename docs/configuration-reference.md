# 配置参考与实现要点（开发者）

本文档承接从 [README.md](../README.md) 迁出的开发者向内容，适合手工编写配置、修改插件代码或排查内部机制时查阅。用户侧安装与使用请看 [README.md](../README.md)。

---

## 最小配置

在 Profile 层的 `cordis.patch.yml` 里挂载。省略 `cwd` / `allowedCwdRoots` 时使用插件自有工作区 `~/.dsh/dsh-ntr/workspaces`（保存时自动创建）；`command` 是**一整条命令行**，含空格的路径用引号包住。

```yaml
- id: dsh-ntr
  name: dsh-ntr
  config:
    agents:
      - id: pi
        title: pi coding agent (ACP)
        command: /path/to/bin/openma-pi-acp     # 例如 "codebuddy --acp"
        cwd: ~/.dsh/dsh-ntr/workspaces
        allowedCwdRoots: [~/.dsh/dsh-ntr/workspaces]
```

可选的 agent 字段：

- `npmPackage`：PATH 里找不到命令时自动 `npm install -g`。
- `exposedModels`：NTR 模型菜单列哪些变体（不写 = 全部上报模型可用；显式 `[]` = 只保留当前模型）。
- `nativeVisible`：默认关闭；显式开启后把 `exposedModels` 过滤后的变体广告到 DSH 原生模型目录，仅供选择器可见性，不治理路由。
- `idleTimeoutMs`：聊天进程的空闲释放窗口（`0` = 永不释放，默认 30 分钟）。
- `mcpServers`：额外交给 agent 连接的 MCP 服务器（见下节）。

插件级字段：`transcriptMaxEntries`（会话事件缓冲上限，默认 600）与 `probeModelsOnBoot`（保留字段，启动时已不再为每个 agent 探测，见 `bootstrapCatalogs` 的注释）。可靠性超时与重试的默认值（`startupTimeoutMs`、`cancelFallbackMs`、`staleCancelRetryDelayMs`、`staleCancelMaxRetries`、`permissionTimeoutMs`、`permissionTimeoutMode`，以及卡死看门狗的 `turnStallMs` / `turnStallToolMs` / `turnStallTickMs`）见 [AGENTS.md](../AGENTS.md) 约束 12、13 与 23；设置页能改的都在设置页改，看门狗三个键只在配置文件里（`turnStallMs: 0` 关闭整个看门狗）。

## `mcpServers` 格式

`mcpServers` 是**插件自己的形状**（每条必带 `name` 与 `transport`），不是 ACP 线格式——线格式里 stdio 条目不带 `type`，照线格式手写会被 agent 静默丢弃：

```yaml
      - id: pi
        command: openma-pi-acp
        mcpServers:
          - name: codegraph
            transport: stdio          # stdio 需 command；http / sse 需 url
            command: /opt/bin/codegraph
            args: ["serve", "--mcp"]
            env: { CODEGRAPH_INDEX: /srv/index }
          - name: remote
            transport: http
            url: https://mcp.example.com/mcp
            headers: { Authorization: "Bearer …" }
```

这些服务器在**建会话时**交给 agent，由 agent 自己拉起并使用；agent 自己配置的 MCP 服务器不受影响，这里只是额外追加。

## 构建与安装

```bash
npm install                        # 依赖
git config core.hooksPath .githooks # 启用提交钩子（拒绝 AI 署名 + 敏感词预检）
npm run build                      # 宿主 TS 编译 + 浏览器 Bundle
npm test                           # 测试套件
dsh plugin --profile web add ./    # 挂载到 Web Profile
```

常用门禁命令：

- `npm run verify:fast`：体积门禁 + 两端 build（适合改文档/注释或快速迭代）。
- `npm run verify`：`prepack` + 全量 `vitest run tests`（含真实子进程 bridge 桶）。

`.githooks/commit-msg` 只校验提交信息：拒绝把 AI 工具写进 `Co-Authored-By` / `Generated with` 之类署名，普通正文与人类署名不受影响。`.githooks/pre-commit` 另扫暂存区内容，命中约定词汇就拒绝提交；确属必要可用 `git commit --no-verify` 跳过。`core.hooksPath` 是本地配置，clone 后执行一次即可。

## 实现要点

以下每条都对应一处真实故障，改代码前先读对应文档。浏览器半区经 `/acp` RPC 与 `/api/acp/stream` SSE 和宿主半区通信；宿主半区按会话作用域管理 `AgentBridge`，经 stdio JSON-RPC 驱动 agent 子进程。

代码位置：`src/index.ts`（插件入口）· `src/protocol.ts`（共享类型）· `src/impl.ts`（纯宿主逻辑）· `src/bridge/`（子进程通信、回合、绑定、状态等宿主模块；`src/bridge.ts` 仅再导出）· `src/client/`（React 扩展）· `presets/acp/`（NTR 模式声明）· `~/.dsh/dsh-ntr/`（运行时落盘）。

- **DSH 只出显示层**：插件不写全局默认模型，不接管宿主的模型目录，默认也不让 ACP 模型出现在 DSH 原生选择器里；唯一的模型层写入是 guard 用 `agent.model.select()` 把会话绑定记成该会话的模型选择（宿主 0.2.2+ 在 step preparation 前固定路由）。
- **工作区即侧栏路径**：侧栏点开的目录必须成为 `session/new` 的 cwd **和** agent 子进程自己的 cwd。有一类 agent（codebuddy）在进程启动那一刻就定死工作区。
- **NTR 模式 = agent preset**：由 `presets/acp/acp.patch.yml` 随包声明，不挂工具、不注入项目指令、不做 compaction，让模型可见的表面完全属于对端 agent。
- **转发严格等于用户文本**：按 `source.kind === 'user'` 挑消息，不转发标题生成、compaction 这类辅助调用，也不拼任何边界叙述。
- **逐步切分 = 原生交错的工具卡**：一个 ACP turn 按工具活动切成多个宿主 step——段以 `tool-call` 卡收尾即结束本次 stream，宿主落定消息、执行卡（真实输出经 guard 虚拟工具应答）、续跑下一步；续跑段续读同一个仍在飞的 `session/prompt`，绝不新发 prompt。卡片因此夹在两个 assistant 节点之间，与原生多步对话一致。
- **绑定必须接到请求路径上**：guard 在唤醒驱动前用 `agent.model.select()` 把绑定记成会话的模型选择（`acp/<agent>`），adapter 再做一次复查；老宿主（无 `agent.model`）才用 `agent/request` waterfall（`prepend: true`）改写请求。
- **权限模式与审批是两层，都以 agent 为准**：`composer-mode.tsx` 的控件只渲染 agent 经 `session/set_mode` 下发的 `availableModes`，不写可见标签、不翻译选项名；`session/request_permission` 原样映射给用户。插件没有自己的权限开关：agent 问了就一定到人面前。早先那套由宿主替 agent 裁定的端口语义（`decidePermission`、fs 写栅栏）已删除，见 [acp-convergence.md](./acp-convergence.md) §2.3。
- **跨平台路径**：`impl.ts` 不能 import `node:path`，绝对路径判定与 containment 全部手写，Windows 与 UNC 有专门用例。

## 文档索引

- [AGENTS.md](../AGENTS.md) —— 架构心智模型、硬约束清单与测试/提交门禁
- [NTR 模式：把会话交给另一个 agent](./acp-mode.md) —— 设计、实测证据与硬边界
- [ACP 收敛方向：只借显示层](./acp-convergence.md) —— 代码收敛的唯一权威依据
- [DSH 插件开发通用指南](./dsh-plugin-development-guide.md)
- [DSH 官方源码参考与架构索引](./README.md)
