# 上游差异评估：`ea2cd1b..upstream/main`（2026-11-27）

对 `zuosus/dsh-decision-engine` 自上次同步基线以来的 61 个提交做适用性评估，判断哪些成果值得合并、哪些已经具备、哪些明确不做。原评估截至 `e3174c7`（56 个提交）；本次增量复核截至 `6e39fb5`（新增 5 个提交）。[守卫](guard.md)、[功能](features.md)保留原评估截点，[UI](ui.md)同步更新审核比例控件建议。

**一句话结论**：**有值得合并的成果，但没有「上游修了而我们漏了」的高危缺陷**。真正建议动手的是 1 个安全契约小缺口 + 1 个自洽性缺陷 + 4 项独立 UI/诊断能力；最大的功能增量（免费模型兜底）成本 L，需先定产品口径。

## 范围与数据

- `ea2cd1b..6e39fb5` 共 **61 个提交**，净差异 **139 文件、+24213 / −2526**；原范围 `ea2cd1b..e3174c7` 共 56 个提交、136 文件、+23854 / −2505。本次增量 `e3174c7..6e39fb5` 共 **5 个提交、17 文件、+408 / −70**（`git rev-list --count`、`git diff --shortstat`；文件数和行数为各范围端点净差异，不相加）。
- 原范围的 3 个 merge commit（`1b2324f` / `14e35ce` / `b0ae775`）不重复评估。增量的五条补丁在 `git cherry HEAD upstream/main e3174c7` 中均为 `+`；具体取舍仍以真实 diff 与 fork 现状为准。
- 基线的准确说法（评估中校准的事实）：`ea2cd1b` **不是**本分支 HEAD 的祖先（`git merge-base --is-ancestor ea2cd1b HEAD` 退出码 1；`git merge-base HEAD upstream/main` = `ff75846`）。本分支是按 DEC-091 手工挑选并适配了 `ff75846..ea2cd1b` 的 31 个提交，因此下面一律按**代码现状**对照，不按 SHA 对应。
- 上游 DEC 编号与本仓库 APPEND-ONLY 日志不同源：原评估范围引用上游 DEC-071~092，本次增量再涉及 DEC-095/096；本仓库的 DEC 编号不能按上游编号对应（本仓库 DEC-072=百炼+TokenHub、DEC-089~092=发布与同步记录）。落地只能新开本仓库编号。

## 本次增量复核：`e3174c7..6e39fb5`

| 提交 | 真实变更与本分支取舍 |
|---|---|
| `b625e46` / `4533bf2` | 各只改 `package.json` 的 `version`（`2.3.0 → 2.3.1 → 2.3.2`）；fork 是独立发行包 `@leonhardthust/dsh-decision-engine`，当前清单 `1.17.0`，两条不移植。这是 Git 中的清单版本，不代表已发布、已安装。 |
| `67b9cbb`（上游 DEC-095） | 在 `dedfcb7`（DEC-088）已经去轨道、改四个独立按钮的基础上，改为**共用外框、相邻段零间距、选中段两侧分隔线透明**。组件代码的增量只有注释，行为不变；实际改动在 CSS、同步后的 bundle 和设计测试。fork 仍是旧滑轨，不能只摘后续 CSS；保留原 P1，直接按最终形态实现一次，不先落独立按钮中间态。见 [UI 详评](ui.md#dedfcb7--67b9cbb-重做人工审核比例分段控件上游-dec-088--dec-095)。 |
| `afe8715`（上游 DEC-096） | 用昨日统计聚合行生成 `pm: [[provider, model, 次数], …]` 随匿名事件发送；过滤 `server`、`unknown` 和无效行，清洗标识、至多 12 组，空时省略，`off` 不发。不含 token / 耗时 / prompt，但仍是新增对外传输的模型使用明细。**明确不采纳**：fork 按 [DEC-077](../../../DECISIONS.md#L250) 已移除匿名上报链路，不恢复 `TelemetryReporter` / `analytics.json` / 匿名档位，也不改本地 `telemetry.jsonl`、`stats.jsonl` 或决策历史。 |
| `6e39fb5` | 英中 README 改用根 `hero.png`，删上游 `docs/assets/hero.jpeg`，向 `package.json` 的打包清单加入 PNG（旧上游 JPEG 332,665 字节，PNG 3,301,599 字节）。fork 两份 README 仍引用自己的 `docs/assets/hero.jpeg`（545,892 字节，`files` 已列 `docs`）；纯展示且直接跟随会增大包内图片，**不移植**。 |

## 2026-11-29 选择性落地

本轮按 fork 结构适配了 `19e1556` 的 `think_mode` 请求体兼容、`dedfcb7` → `67b9cbb` 的共享共框四档，以及 `8fdbe50` 对应的范围判定缺口，没有依次 cherry-pick 或整段合并。先前只用 fork 分类器复现的单行箭头写法**不是已装 DSH `0.2.2-rc.5` 的合法移动语法**：宿主使用 `Update File:` + 单独的 `Move to:`，路径内箭头应保留为字面值。本轮改的是实证缺口：合法缩进操作头、路径前导空白和字面 EOF 包装的目标分类。证据与浏览器验收见 [本轮记录](../2026-11-29-settings-loading.md#第二阶段隔离-web-验收与上游落地)。下方其余建议仍未实施。

## 双向流动的事实（避免把上游当单向源头）

`git cherry HEAD upstream/main ea2cd1b` 与作者信息显示：`6e6ceb5`、`ace6e7e` 的补丁在本分支**已完全等价存在**（本分支先修，上游 cherry-pick）；`31915ad`、`c403127`、`b233227`、`f52dec6` 的作者或 commit message 明确写着来自本分支（LeonhardtHUST / 「cherry picked from」/「移植自 fork」）。这类条目在上游出现**不代表本分支缺失**，逐个核对后才下的结论见三份报告。

## 结论：建议合并清单

按「收益 / 成本 / 风险」排序，全部为**建议**，未获授权前不动代码。

| 优先级 | 项目 | 上游来源 | 本分支现状 | 成本 |
|---|---|---|---|---|
| **P1** | scope 的 `*** Move File: 源 → 目标` 未按箭头拆分，目标越界会被当成界内 | `8fdbe50` 的残留 | 已复现：`kind: none`，应为 `outside-workspace`（`lib/scope.js:39`） | S |
| **P1** | think_mode 传输层自洽：UI 把 provider 标 `unsupported` 并禁用，请求体却仍发 `think_mode` | `19e1556` | `lib/providers.js:1051` 无条件写；三态能力位在 `lib/providers.js:1099` | S |
| **P1** | 「删除已配置 provider 的 API key」按钮 + `DELETE /api/decision-engine/config/key` | `cce4195` | 无该路由；服务端能力（`writeCredentialToDsh`/`persistConfig`/`keyStorage`）齐全 | S–M |
| **P1** | 人工审核比例分段控件重做（旧滑轨 → 共用外框的四档） | `dedfcb7` 打底，`67b9cbb` 定最终视觉 | 仍是旧滑轨，见 [内联样式](../../../lib/client.js#L1594-L1667)、[组件](../../../lib/client.js#L2739-L2820)；一次适配两处入口 | S–M |
| **P1** | 连续 5 次调用 >10s 在统计 tab 报警（唯一新功能） | `4eb40eb` | 完全没有；`recordDecision` 早退在 `lib/index.js:2466` | M |
| **P1/P2** | 草稿派生收敛成唯一 `draftFromStatus`（三份手写表 → 一处） | `f1189e3` | 三处手写表：`lib/client.js:6881` / `:7120` / `:7230`，本分支自有三格更多 | S–M |
| P2 | 免费模型兜底簇（主模型 4xx/5xx 自动用免费通道重问一次，默认关） | `89f4875`+`c9290b2`+`242a875`+`adb1924`，前置 `9780303` | 不存在（`grep backupModel` 零命中）；下游结构（`degrade`/`recordDecision`/`patchDiffersFromServer`/`resolveProvider({server})`）对得上 | L |
| P2 | 书生·端砚预设 + 给 noul 题补 `criteria`（后者对本分支 custom 端点独立有效） | `dcc37bc` | 均无；`criteria` 补齐可单独一个提交 | M（criteria S） |
| P2 | 统计页挂回 `.de-settings` 外壳并走类名/宿主令牌 | `35806ae` | 统计 tab 根 `className` 为 `undefined`（`lib/client.js:9207`），内联硬编码色 | M–L |
| P2 | provider/model/key 选择器改 grid 按钮 | `c380dd7`+`62e5652` | 原生 `<select>`；「免费模型」已并入下拉第一项，需先定语义 | M |
| P2 | 内置 provider 数据化（`lib/providers.json`） | `5e583b4` | 预设是 JS 常量；bailian 动态地址、bamboonode 默认值与原方案冲突 | L |
| P2 | Google AI Studio 预设 | `041a2c9` | 无协议抽象，需手写鉴权/请求体分支 | M |
| P2 | OpenAI Decisions 预设 + wire 协议拆分 | `88076af` | 无 protocol 概念；classify 内联解析 | L |
| P2 | 免费通道数据源改上游 CDN | `3ca0ef3` | 本仓库自己运营 `dsh.zuos.us/api/provider-config`（`lib/server-config.js:27`、`site/wrangler.jsonc:30`）；换源=换额度/key 轮换归属 | S（需决策）|
| P2 | 标签类：`system one` → `System One`；会话标签「决策历史」→「决策」 | `561320f` / `4b4691d` | `lib/providers.js:199`；`lib/client.js:9357` | S |
| P2 | `client-src` 拆分（把 9559 行 client.js 切成 500 行以下分片） | `05795d1` | 单文件 9559 行；两个构建期覆盖源（`client.config.css`、`client.config-controls.js`） | L |

## 结论：已具备 / 明确不做

- **已具备，无需动作**：`00b467d`（`lib/guard/context.js:13` 已是 `agentPresets.serviceFor` 优先；取不到时保守失败、不回落根 ctx，比上游更严格）、`6e6ceb5`、`ace6e7e`（补丁等价）、`31915ad`、`c403127`、`b233227`（统计四项已在 `lib/stats.js`）、`f52dec6`、`dd1a61d`、`666e32f`、`785ef41`、`0c7020e`（`lib/client.js:3332` 已在，无新字段可补）、`905e2ee`（本分支无 `max_questions` 服务，随 provider 采纳一起做）。
- **不适用**：`475bf68`（本分支不监听 `approval/request`）、`9a9f6ec`（依赖本分支不存在的 danger-full-access 裁决；注意本地 `telemetry.jsonl` 仍在写，删掉的是匿名上报）。
- **明确不做**：`8bc61c6` 移除 bamboonode（本分支默认 provider，298 处引用，移植=给老用户换服务商）；`6922956` model 级 capabilities（依赖链过长、受益的 decisionmodels 预设本分支没有）；`5f3381e` icon / `cdf3336` hero（纯装饰）；`3088056`（纯注释）。
- **需产品决策的单点**：`0d80604` danger-full-access 交决策模型裁决（放宽审批边界，L）；`e3174c7` turnStop 缺席即降级（与 `lib/points/spec.js:645` 的「缺席即 stop」口径冲突；可只取「别把判不出来的 stop 记成正常裁决」）。

## 建议的落地批次（待授权）

1. **批次 1（S，先做）**：scope 箭头拆分、think_mode 自洽、两个标签；各一个提交，跑 `vp run verify`。
2. **批次 2（P1 能力，独立可切）**：删 key 按钮 → 审核比例控件（一次落到 `67b9cbb` 的共框形态）→ 慢调用报警 → 草稿派生收敛。
3. **批次 3（需先定口径）**：免费模型兜底（含 `#attempt` 抽取）；端砚 + `criteria`。
4. **批次 4（可选）**：统计页对齐、grid picker、providers.json 数据化；`client-src` 拆分独立成一轮「纯搬移 + 字节比对」。

## 需要用户决定的事项

1. 批次 1 是否现在做（4 个 S 级改动；其中 scope 那条是安全契约缺口，本地已复现）。
2. 免费模型兜底的**产品口径**：本分支的免费模型已是 provider 下拉里的 `server` 项（无独立开关行），兜底开关放哪；是否接受「开启后插件提前取免费配置」这条新增后台网络行为（默认关闭）。
3. 免费通道数据源归属：继续自运营动态端点（可轮换 key、可加 token 门禁）还是跟随上游静态 CDN（key 公开可读、上游记录当时仍 404）。
4. 是否接受 `client-src` 拆分（影响未来同步成本，属结构性重构，不与 UI 项混做）。
5. 新预设扩张边界：端砚 / Google / OpenAI / decisionmodels 是否进内置清单。

## 方法与证据边界

- 三份报告里的结论都带本分支 `file:line`；关键项另跑了本地复现（`8fdbe50` 的 `classifyWorkspaceTarget` 四种输入）与只读检查（`dsh plugin --profile web list` 验证 CLI 安装命令形态）。
- `ui.md` 的 hunks 数是**机械可落度线索**（在临时副本 `patch --dry-run`，含 offset/fuzz），不等于语义正确；实现时仍要按本分支结构重写。
- 增量复核对照五条 `git show`、本 fork 源码及打包清单；将 `6e39fb5` 导出到临时目录，运行 `node --test` 的 `tolerance-design`、`model-usage`、`telemetry` 三组测试，**27/27 通过**。这是上游快照的结构/逻辑测试，不代表 fork 已实现或浏览器已验收。
- 未核验线上状态（CDN 部署、端点/额度、匿名收集端实际行为或发布状态）；本次没有发送线上遥测。
- 另注：DEC-091 的措辞「`lib/client.config.css` 由 `scripts/sync-config-css.mjs` 从 `lib/client.js` 生成」方向是反的——脚本读 CSS 文件、注入 `client.js` 的 `CFG_SECTION_CSS` 区（`scripts/sync-config-css.mjs:6-20`）。改样式永远改 CSS 源，然后跑脚本。DECISIONS.md 是 APPEND-ONLY，本处不改旧条目，以本次实测为准。
