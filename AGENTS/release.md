# 发版

本文是 [AGENTS.md](../AGENTS.md) 索引的发版手册。

一条线：改代码 → 验证 → `git log vPREV..HEAD` 列出提交区间并逐笔判定 → 更新 `CHANGELOG.md` → 提交 → bump 版本 → `chore(release)` 提交 → push `main` → 打 `vX.Y.Z` tag → push tag（触发 npm 发布）→ 建 GitHub Release。

## 版本与 tag

- 语义化版本：修复 / 小改动用 patch（`0.1.5 → 0.1.6`），成组的新能力用 minor。
- **用户未主动声明版本号时，只升 patch（`Z`）**：默认在当前版本上 `X.Y.(Z+1)`，绝不替用户决定升 minor / major；确需升 `X` / `Y` 时先向用户确认，或等用户明确指定。
- tag 必须是 annotated tag，名字**严格等于** `v` + `package.json` 的 `version`；CI 会校验，不匹配直接失败。
- `package.json` 与 `package-lock.json` 必须同步（`npm version` 会一起改）。
- `lib/` 是构建产物、被 gitignore；CI 自己 build，不要提交。

## 从提交区间生成记录（强制）

**严禁在日常开发提交中修改 `CHANGELOG.md`**：日常任务只在 commit 正文写清面向用户的动机与影响；`CHANGELOG.md` 只能在发版流程中统一修改。日常提交修改既拿不到提交哈希，又会在反复迭代中产生大量过程噪音与合并冲突。

`CHANGELOG.md` 与 release note 的清单来源**只能是**上一个发布 tag 到当前 HEAD 的提交区间；不能按「本次开发范围」、`git log -5` 或记忆划范围。区间里可能有别人或更早提交、尚未进入任何版本的修复，它们会随本版 tag 一起发布，就必须出现在本版记录里。

```sh
PREV=$(git describe --tags --abbrev=0 --match 'v*')   # 起草时最近的已发布 tag
git log --format='%h %an <%ae> %s' "${PREV}"..HEAD
```

逐笔判定：

- **用户可见改动**（功能、行为、修复、提示 / 文案变化）→ 至少一条条目，链接到**引入它的那个 commit**；同一个 commit 可以对应多条条目。
- **合并同类改动与去噪（关键）**：针对同一个功能、体验优化或 bug 反复提交的多次微调，必须折叠合并为一条面向用户的确定性净改动，**严禁**把同一迭代过程中的每笔微调或排错提交都写入 CHANGELOG（这些属于噪音）；条目只链接最初引入该功能的核心 commit。
- **不产生用户可见行为的提交**（只改文档 / 测试 / 重构 / 发版流程）→ 不记（约束 35）。判定标准是「用户能否感知」，不是「文件在不在 src/」。
- 同一分区（新增 / 改进 / 修复）内按**提交时间顺序**排列，旧的在前；每条链接必须是本区间内的 commit，不能链到 release commit 或区间外。
- 起草完逐条勾对：区间里每个用户可见能力或修复在 CHANGELOG 中都有代表条目，每条条目都能回指区间内一个 commit；同属一次迭代的多笔修复/微调提交归入对应的净改动条目，不作为独立条目重复罗列。

发布后才发现漏记：**不要移动已发布的 tag**（见「失败时」）；在 `main` 上补 `docs(release): ...` 修正 `CHANGELOG.md`，再用 `gh release edit` 同步 GitHub Release 正文。已发布版本号不复用；npm 包不含 `CHANGELOG`，已发布产物不受影响。

## 发布前检查

- [ ] 工作区干净（`git status --short` 无输出）
- [ ] `npm run verify` 通过（行数门禁 + typecheck + 全部测试 + build）
- [ ] 已用 `git log vPREV..HEAD` 逐笔核对：区间内每个用户可见改动都有净改动条目，同一功能的多次迭代已合并去噪
- [ ] `CHANGELOG.md` 已加本版一节，与 release note 同一套话、带提交号；中英双版、同一分区按提交顺序排列、两版末尾都有 compare 链接
- [ ] 两份 README 的安装示例已指向本版（`npm version` 的 `version` 生命周期自动同步，改动随 release 提交）
- [ ] 已按 `vPREV..HEAD` 核对外部贡献者：有则在两版变更分区后、`Full Changelog` 前附贡献者栏目，无则不展示
- [ ] 每条条目链接的 commit 都在本版区间内；内部文档 / 测试 / 重构提交没有记成用户改动
- [ ] release note 按下方「Release note 规则」写好
- [ ] 要在本机 DSH 里自测：`npm run build` 后重启 DSH（宿主半区是进程内加载的）

## 步骤

### 1. 提交代码

确认日常开发提交已按 [AGENTS.md](../AGENTS.md) 中的「Git 提交」规则完成。

### 2. bump 版本

用户没给版本号时就按 patch 升（见上方「版本与 tag」），下面的 `0.1.6` 按实际 `Z+1` 替换：

```sh
npm version 0.1.6 --no-git-tag-version
```

`--no-git-tag-version`：tag 由我们自己打，保证它是 annotated 且落在版本提交上。

`npm version` 会跑 `version` 生命周期里的 `scripts/sync-readme-version.mjs`，把两份 README 的 `dsh-ntr@<版本号>` 安装示例同步成本次版本；脚本找不到示例会直接失败，且不会改任何 README；此时 `package.json` 已是新版本号，修好示例后补跑 `npm run version`。手工改版本号而没走 `npm version` 时也补跑这一条。

### 3. Release 提交

正文写本版本**面向用户**的改动（与 release note 同一套话）：

```sh
git add package.json package-lock.json CHANGELOG.md README.md README.en.md
git commit -m "$(cat <<'EOF'
chore(release): 0.1.6

- ...
EOF
)"
```

### 4. 推送主分支

```sh
git push origin main
```

### 5. 打 tag 并推送（这一步触发发布）

```sh
git tag -a v0.1.6 -m "v0.1.6"
git push origin v0.1.6
```

### 6. 看 workflow

```sh
gh run list --workflow=publish-npm.yml --limit 3
gh run watch <run-id> --exit-status
```

### 7. 确认 npm

```sh
npm view dsh-ntr@0.1.6 version dist-tags --json
```

`dist-tags.latest` 应指向新版本（workflow 会在 registry 可见后自动 pin）。

### 8. 建 GitHub Release

workflow 的权限是 `contents: read`，**不会**自动建 Release，需要手动：

```sh
gh release create v0.1.6 --title "v0.1.6" --notes "$(cat <<'EOF'
<正文骨架见下方「Release note 规则」：中文版 → --- → 英文版>
EOF
)"
```

## Release note 规则（面向用户）

- 标题只写 `vX.Y.Z`，**不加主题后缀**；正文先中文版，**第一行必须是一句概括本版本主线的总结**（说明本版本聚焦解决的问题或新增的核心能力），**严禁**把下面的条目改写成一行、用分号或逗号串起来复述；`---` 分隔后接同结构的英文版。
- **语气与措辞（克制的产品发布风格）**：中英文均须保持专业、克制、清晰的书面表达，**严禁**口语化或营销腔。
  - **中文**：总结句以「本版本」或核心主题直接起句，避免「这一版」「这一波」「本次带来」等口语；条目采用统一的陈述或动宾句式（如「新增」「支持」「优化」「统一」「修复」），避免「顺带」「修好了」「补上」「搞定」「还能」「不再只报一句」等随意表达，也不使用「重磅」「全面升级」「极大提升」等空泛修饰词。
  - **英文**：总结句统一使用 `This release ...`（避免与 `This patch` 随意混用），条目首字母大写、措辞简洁正式，同一版本内保持句式与时态一致；避免口语化短语（如 `show up`、`now ships`、`smoothly`、`no longer just`、`a bare`）。
  - **正反例参考**：
    - 总结句：避免 `这一版集中扩展了设置页的会话管理能力，并顺带改善附件转发与委派配置的选择体验。` → 推荐 `本版本扩展了设置页的会话管理能力，并优化附件转发与委派配置体验。`
    - 英文总结：避免 `This patch focuses on expanding session management in settings, alongside smoother attachment forwarding and delegation configuration.` → 推荐 `This release expands session management in settings and improves attachment forwarding and delegation configuration.`
    - 条目：避免 `修好了……不再只报一句鉴权失败。` / `删除时还能选择连带删除……` → 推荐 `修复……提示过简的问题，明确建议释放对应会话进程后重试。` / `支持在删除时一并删除……`
- 正文必须保留「中文版 → 单独一行 `---` → 英文版」结构：插件更新卡按这条线选语言展示，缺分隔线时整段原样显示。
- 清单来自 `git log vPREV..HEAD`（见上方「从提交区间生成记录」）；**严禁**只按本次功能范围或凭记忆写，区间内每一笔用户可见改动都必须有条目。
- 只写用户能感知到的净改动；**不写根因、不写内部符号 / 文件名 / 实现机制**，也**不写「之前……现在……」的旧行为对照**——一句话讲清改成什么样就够，解释越多越读不出重点。
- 一条一行，格式 `- **scope**：净改动。([abc1234](https://github.com/GDWhisper/dsh-ntr/commit/abc1234))`；`scope` 用引入它的 commit 的 conventional scope，有 issue 就再挂 issue 链接。同一 commit 对应多条条目时可以重复挂同一个链接。
- 同一分区按提交时间顺序排列，旧的在前。
- 分区只留用得上的：中文 `## 新增` / `## 改进` / `## 修复`，英文对应 `## Added` / `## Improved` / `## Fixed`。
- **贡献者栏目（有则写，无则不展示）**：统计 `vPREV..HEAD` 区间内除维护者（`GDWhisper`）与 bot（如 `[bot]` / `dependabot`）外的外部贡献者（覆盖区间内所有合入提交，不限于用户可见改动）。有外部贡献者时，放在各语言半区的变更分区之后、`**Full Changelog**` 之前：Release note 用 `## 贡献者` / `## Contributors`，`CHANGELOG.md` 节内按同级降一级用 `### 贡献者` / `### Contributors`（避开 `##` 切片边界）；按区间内首次提交的时间顺序排列，仅列主页链接 `- [@username](https://github.com/username)`（首次在本仓贡献可附 `（首次贡献）` / `(first contribution)`）。无外部贡献者时，不展示该栏目。
- 两版末尾各一行 `**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/vPREV...vX.Y.Z`。
- **只记确定性的净改动，折叠迭代噪音**：写本版本留下的最终行为；同一功能在区间内的多次提交必须合并为一条净改动，严禁逐笔记录排错与微调；被推翻、回退或只在开发过程中存在过的中间形态不写。`CHANGELOG.md` 与 release note 使用同一套话。
- `CHANGELOG.md` 每节标题用 `## [X.Y.Z] - YYYY-MM-DD`，节内同样中英双版（首句总结 + `### 新增` … / `---` / 英文首句 + `### Added` …），新版本加在最上方；**节首那句必须与 release note 的首句逐字一致**，两处话术不许分叉。
- 骨架（分区、贡献者、compare 链接两版各一份；「贡献者 / Contributors」仅在有外部贡献者时保留，无则省略）：

```markdown
<一句概括本版本主线的中文总结：以「本版本」或主题起句，使用克制书面语，不复述下方条目>

## 新增

- **catalog**：后台派出的 agent 纳入子智能体清单，并以只读条目展示。([459bc73](https://github.com/GDWhisper/dsh-ntr/commit/459bc73))

## 修复

- **acp**：关闭 DSH 后会话保持可恢复，退出流程不再延迟。([f4abd8e](https://github.com/GDWhisper/dsh-ntr/commit/f4abd8e))

## 贡献者

- [@contributor](https://github.com/contributor)（首次贡献）

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.4...v0.3.5

---

<One-sentence English release summary using "This release ..."; do not restate the items below>

## Added

- **catalog**: Detached workers appear in the subagent catalog as read-only entries. ([459bc73](https://github.com/GDWhisper/dsh-ntr/commit/459bc73))

## Fixed

- **acp**: Conversations remain recoverable after host exit, with prompt shutdown. ([f4abd8e](https://github.com/GDWhisper/dsh-ntr/commit/f4abd8e))

## Contributors

- [@contributor](https://github.com/contributor) (first contribution)

**Full Changelog**: https://github.com/GDWhisper/dsh-ntr/compare/v0.3.4...v0.3.5
```

## Workflow 做了什么

`.github/workflows/publish-npm.yml`，push `v*` tag 触发：

1. 装 `npm@latest`、`npm ci` → `npm run verify`（行数门禁 + typecheck + tests + build）
2. 校验 `tag == v` + `package.json` version
3. `npm publish --access public --provenance`
4. 等 registry 可见后 `npm dist-tag add … latest`
5. 请求 npmmirror 同步

发布走 npm Trusted Publishing（OIDC），**不需要 `NPM_TOKEN`**：凭据由 GitHub runner 临时签发。前提是 npm 包设置页的 Trusted Publisher 绑定了 `GDWhisper/dsh-ntr` + `publish-npm.yml`，并勾上 “Allow npm publish” 与 “Allow npm dist-tag”；绑定后 2 天内必须完成一次发布，否则配置失效。workflow 用 Node 24 并装 `npm@latest`（发布要求 ≥ 11.5.1，dist-tag 要求 ≥ 11.21.0）。本机 `npm publish` 不走这条路，也不要再用长期 token 补发布。

也支持手动 `workflow_dispatch`：**必须勾 `dry_run`**，它只做 rehearsal；不勾会用当前 `main` 的版本号真的发布。

## 失败时

- publish 报 `404 Not Found - PUT https://registry.npmjs.org/...`：npm 把认证失败伪装成 404，先核对 Trusted Publisher 的仓库 / workflow 文件名与本次运行完全一致、且已勾 “Allow npm publish”，不要当成包名或包内容问题。
- **publish 之前失败**（typecheck / test / build / tag 校验）：修好后删 tag 重打：
  ```sh
  git push origin :v0.1.6
  git tag -d v0.1.6
  ```
- **已经 publish 之后失败**（pin latest / mirror sync）：**不要复用这个版本号**，发一个新的 patch 版本；或手动补 `npm dist-tag add dsh-ntr@0.1.6 latest`。
- **发布后才发现 CHANGELOG / release note 漏记**：不要移动或重打已发布的 tag，也不要复用版本号。在 `main` 上补 `docs(release): ...` 修正 `CHANGELOG.md`，再用 `gh release edit vX.Y.Z --notes ...` 更新 GitHub Release 正文；npm 包不含 `CHANGELOG`，已发布产物不受影响。
- npm 镜像有同步延迟；以 `npm view` 能查到新版本为准。
