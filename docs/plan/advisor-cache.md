# 顾问缓存：调查结论与后续观察

> 最后核对：2026-12-20（ACP 顾问会话复用与跨 host 重启续用更新）。本文记录调查事实与阶段性处置决定，不是缓存适配设计；设计约束见 [advisor-mode.md](./advisor-mode.md)，代码事实以当前 HEAD 为准。
>
> **阶段性决定：暂停排查，暂按 Vertex AI 服务侧问题处理，不做专项缓存适配。** 当前适配成本较高，没有必要为这条路径改造顾问；这是工程取舍，不代表根因已完全隔离。

**新会话接手摘要**

- `dsh-ntr` 原生顾问每轮发 `[system, 单条 user]`、`purpose: 'advisor'`、不传 `sessionId`；ACP 顾问已改为每个被审根会话复用一条隐藏顾问会话（首轮全量、后续增量，严格边界见 [AGENTS/architecture.md §9](../../AGENTS/architecture.md)）；第二阶段已把干净成功的绑定检查点落 `advisor-bindings.json` 并在下一 host 经 `session/load` 续用（不是缓存适配）。本页的缓存调查结论针对原生通道的请求形态。
- 当前路由是 本机 magpie（`openai-completions`）→ pax magpie（远程 magpie 链接）→ `@ai-sdk/google-vertex` → Vertex AI，模型 `google-vertex/gemini-4-neon`。实测共享文本前缀、只改尾部时缓存命中为 0；完全相同请求或沿用上一轮完整消息续写时可命中约 8.7k tokens。同路径 DeepSeek 对照在改尾部时仍命中约 5.1k tokens。
- 经本机 magpie 转发时，带五种会话头或 `prompt_cache_key` 均未使改尾部请求命中；但未验证这些字段是否被 remote-magpie 转发层保留，也未做 pax / Vertex 直连抓包。pax 的 Vertex provider 是单账号单项目（排除跨 GCP project），同项目内的路由/副本/缓存域差异未排除。**精确重复 / 整列表续写命中 vs 改尾部归零的整齐分界，目前不能只用“隐式缓存 best-effort”解释；根因仍未完全隔离。** 不要靠给顾问传会话 id 当修复方向（当前配置不发送，当前路径带头请求也未改变结果）。
- 本地代码已补齐 `cacheReadTokens` / `cacheWriteTokens` 日志与活动记录，并修复 NTR 尾段 chunk 换行导致前缀变化的问题（提交 `d9cb9ff`）。注意：native 路径的 `dsh-llm-pi-ai` 在 cache 值为 0 时会省略 cache 字段，日志里看不到 `cache read` 是预期表现。
- **MiniMax Code 补充观察已回填：用户在其顾问模式中也测试了 Vertex AI，反馈完全没有缓存命中。** 具体模型、完整路由、请求形态与逐次 cache 数值未记录，不把它等同于独立直连探针。结合现有调查，当前暂停排查，暂按 Vertex AI 服务侧问题处理；专项适配成本较高，不为缓存改变顾问请求形态或新增 provider 专用逻辑。

## 已验证的事实

### 请求形态与 provider 配置

- 原生顾问通道：`src/bridge/advisor-native.ts` · `AcpAdvisorNativeRunner.execute` 发 `llm.stream({ ..., system, messages: [{ role: 'user', content }], purpose: 'advisor' })`；不传 `sessionId`（[advisor-mode.md](./advisor-mode.md) 的 D20 明确如此），不传 tools。每轮由 `src/impl/advisor-transcript.ts` · `buildAdvisorTranscript` 把整篇转录重新拼成一条 `user` 消息。
- ACP 顾问通道：`src/bridge/advisor-acp.ts` · `AcpAdvisorAcpRunner` 经 `AdvisorAcpSessions` 在每个被审根会话内复用一条隐藏顾问会话；首轮完整快照，之后由 `src/impl/advisor-delta.ts` · `prepareAdvisorDelta` 只发增量，失效/失败才丢弃重建；干净成功的绑定由 `AcpAdvisorBindingStore` 落 `advisor-bindings.json`，下一 host 经 `session/load` 续用同一 ACP 会话（详见 [AGENTS/state.md](../../AGENTS/state.md)）。调查当时（2026-12-16）的实现是每轮新建临时会话并关闭，这一段缓存观察不代表当前请求形态。
- 调查时本机 `~/.dsh/settings.yaml` 的 `magpie` provider 是 `api: openai-completions`、`baseURL: http://127.0.0.1:3425/v1`，未设置 `cacheRetention`、`compat` 或 `promptCacheKeyMode`。DSH 内置 `@earendil-works/pi-ai@1.9.0` 的 `openai-completions` 在 `auto`（默认）下只在 baseURL 含 `api.openai.com` 或 long retention + 兼容位支持时发 `prompt_cache_key`；`sendSessionAffinityHeaders` 默认只对 OpenRouter 打开，DSH 的 openai-completions compat gate 又把它标为 withhold。当前配置下，即使给顾问传 `sessionId`，也到不了请求字段。
  - 这不是 DSH 架构上的封死：`promptCacheKeyMode`、`supportsLongCacheRetention`、`cacheControlFormat` 在该 compat gate 里是可配置项，宿主还暴露了能读取 `purpose` / `sessionId` 的 `llm-pi-ai/request-headers` waterfall 钩子；只是当前 provider 配置未启用这些项。
- pax 不是独立厂商网关，而是另一台 magpie；本机通过 remote-magpie 链接共享 provider。pax 的 `google-vertex` provider 是单账号、单 GCP project（调查时）。magpie 的 Vertex 定义在 `models.json` 里是 `npm: @ai-sdk/google-vertex`。

### 探针结果

探针直接用 Node 请求本地 `POST /v1/chat/completions`，不是插件内实际顾问调用，但模型、`system + 单条 user` 形态、流式 `include_usage` 均对齐顾问；观察字段是 `usage.prompt_tokens_details.cached_tokens`。

| 模型 | 场景 | prompt_tokens | cached_tokens |
|---|---|---:|---:|
| `google-vertex/gemini-4-neon` | 完全相同的请求重复 | 10801 | 8744 |
| `google-vertex/gemini-4-neon` | 共享约 10.8k token 长前缀，只改末尾一个词 | 10801 / 10802 | 0 / 0 |
| `google-vertex/gemini-4-neon` | 上一轮完整消息原样保留，再追加 assistant + 新 user | 10823 | 8745 |
| `google-vertex/gemini-4-neon` | 共享前缀 + 五种会话头 + `prompt_cache_key` | 10801 | 0 |
| `google-vertex/gemini-4-neon` | 前几条消息相同，仅最后一条 user 不同 | 5431 | 0 |
| `openkodo/deepseek-v4.1-flash-1214` | 共享前缀、改尾部（对照） | 5371 | 5120 |

- 第 5 行 prompt 只有 5431 tokens；按每请求重算尾部约 2,050 tokens 后，可缓存前缀低于 Gemini 4 的 4,096-token 最低门槛，不能单独作为“不支持共享前缀”的证据。
- 试过的会话头是 `x-session-affinity`、`x-session-id`、`x-client-request-id`、`session_id`、`x-magpie-session`（同一组请求同时带）；请求体另测了 `prompt_cache_key`。
- 命中数 `8744 ≈ 10801 − 2057`、`8745 ≈ 10823 − 2078`，与 Gemini 4 每请求重算尾部约 2,050 tokens 的公开说明吻合，说明命中确实来自 Gemini 侧缓存，而不是另一层的“完全相同请求缓存”。
- 网关返回的 `prompt_tokens_details.cached_tokens` 是 pi-ai 能解析的标准字段。但 `dsh-llm-pi-ai` 的 `mapUsage` 在 `cacheRead` / `cacheWrite` 为 0 时直接省略对应字段，因此真实 0 命中时 native 顾问日志不会再出现 `cache read` 字样（只显示 `(in→out tokens)`）；判断 miss 要看是否缺 cache 字段且 `inputTokens` 接近整份转录。设置页日志正文 `entry.text` 在字段存在时会显示 cache，日志行的结构化摘要（`src/client/panel.tsx`）与活动弹层（`src/client/advisor-popover.tsx`）目前均未渲染这两个字段；活动记录数据本身已带字段。

### 公开资料与边界

- Gemini 4 只支持 implicit caching（无 explicit caching；最低 4,096 tokens），每次请求会重算尾部约 2,050 tokens。[Gemini API 缓存文档](https://ai.google.dev/gemini-api/docs/caching) 和官方回复也说明隐式缓存默认覆盖无状态的共享前缀请求（[讨论](https://discuss.ai.google.dev/t/gemini-4-hydrogen-does-implicit-caching-hit-when-independent-requests-share-the-same-large-prefix/200820)）；因此“改尾部全 0”与这种文档预期不一致，不能只归因于“某个新会话”。
- Google 工作人员在 Gemini 开发者论坛讨论串中把隐式缓存描述为 best-effort、无最低命中保证，并表示正在调查 Gemini 4 隐式缓存的一致性；同一讨论串有用户报告 Vertex AI（`locations/global`）的 `gemini-4-neon` 即使字节级相同前缀仍频繁返回 0。[讨论串](https://discuss.ai.google.dev/t/gemini-4-carbon-implicit-cache-frequent-full-misses-with-byte-identical-prefixes-gaps-5-min/201474)、[尾部 2,050 token 讨论](https://discuss.ai.google.dev/t/gemini-4-neon-implicit-caching-cachedcontenttokencount-is-always-about-2-049-below-the-previous-prompt-never-the-full-previous-request-docs-say-the-full-request-is-cached-when-the-new-request-adds-at-least-2-050-tokens/206295)
- **已收窄/排除的假设**：本机 DSH 把正值 cache 字段丢掉（网关 `prompt_tokens_details.cached_tokens` 标准字段、pi-ai 可读；0 值被 adapter 省略属于已知行为）；跨 GCP project 的缓存域隔离（pax 单账号单项目）；但同项目内的路由/副本/缓存域差异未排除。
- **未排除**：本地 magpie → pax 的 remote-magpie 转发或 Vertex provider 请求构造影响前缀匹配；五种会话头 / `prompt_cache_key` 是否在转发层被清洗（所以它们在当前路径“没效果”不等于 pax/Vertex 不接受）；上述“精确重复/整列表续写命中 vs 改尾部全 0”的分界原因；未做 pax/Vertex 直连隔离。
- 在 `dsh-ntr` 侧，正确做法不是把“传一个对话 id”当修复。给顾问换到支持 token 前缀缓存的路由可以解决（DeepSeek 已实测）；当前 Gemini 4 Neon 路由则应预期基本无缓存。把顾问改造成持续多轮对话不适合仅为缓存而做：上下文、diff、裁剪、压缩和分支语义都会变复杂，而且 Gemini 4 完整轮次缓存还要求原样回传模型轮与 thought signature。

## 已落地的本地改动

提交 `d9cb9ff`（`fix(advisor): record cache tokens and merge streamed tail prose`）：

- [advisor-types.ts](../../src/bridge/advisor-types.ts) · `AdvisorLlmUsage` / `AdviceReceipt` 与 [protocol/advisor.ts](../../src/protocol/advisor.ts) · `AcpAdvisorCallLog` / `AcpAdvisorActivity` 增加 `cacheReadTokens`、`cacheWriteTokens`；native 从 `usage` chunk 采集，ACP 从 `usage_update._meta.usage` 按 messageId（缺省 messageId 时按匿名序号键）采集并汇总；review / consult / no_concerns / advice 的日志与活动都传播；[advisor-events.ts](../../src/bridge/advisor-events.ts) · `formatAdvisorLogText` 在字段存在时显示 `cache read X` / `cache write Y`。
- [advisor-ntr.ts](../../src/bridge/advisor-ntr.ts) · `tailMessages` 合并相邻同类型的 text / reasoning chunk，不再让 [advisor-transcript.ts](../../src/impl/advisor-transcript.ts) · `composeEntry` 在未提交尾段的 chunk 之间塞换行；提交后的 host 文本与提交前一致。
- 活动记录数据已带 cache 字段；设置页日志正文会在字段存在时显示；日志行的结构化摘要与活动弹层尚未新增展示行。
- 全量 `npm run verify` 通过；独立审查无阻断项。审查指出的非阻断补测建议（ACP 的 no_concerns / consult / 同 messageId 覆盖 / activity，以及 NTR 提交前后 transcript 等价、交错块和工具边界测试）本次未追加。

## MiniMax Code 补充观察与阶段性决定

用户在 MiniMax Code 的顾问模式中也测试了 Vertex AI，反馈完全没有缓存命中。该观察补充了另一套顾问实现的同类现象；具体模型、完整路由、请求形态与逐次 cache 数值未记录，不能据此证明已绕过共同的转发链，也不把两套实现的结论混用。

当前已决定：

- **暂停排查缓存不命中的问题，暂按 Vertex AI 服务侧问题处理。** 这是当前工程定性，不是已完成根因隔离的技术证明；上文未排除的因素仍保留为事实边界，不再作为当前待办推进。
- **不做 Vertex AI 专项缓存适配。** 适配成本较高，没有必要为缓存引入持续多轮顾问、会话亲和字段、缓存断点或 provider 专用请求改造；保留现有单轮请求形态与 cache 用量记录。
- 当前 Gemini 4 Neon / Vertex 路径继续按基本无缓存预期使用；需要缓存收益时，可选择已有共享前缀命中证据的路由（如本页 DeepSeek 对照），不自动替换用户的顾问模型。

若以后重启调查，再补齐 MiniMax Code 的模型、完整路径、请求形态与 cache 读数，或进行 pax / Vertex 直连隔离；本次不继续追查。
