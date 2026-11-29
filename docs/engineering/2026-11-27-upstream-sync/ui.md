# 上游 UI 提交在本分支的适用性（2026-11-27）

范围：原评估涵盖 `ea2cd1b..e3174c7` 的 15 个界面相关提交；本次补充 `e3174c7..6e39fb5` 中的审核比例后续 `67b9cbb` 与 README 图片调整 `6e39fb5`。原有 hunk 统计不重算，也不用于推断后续提交能否直接应用。
方法：逐个 `git show <sha>` 读真实改动（含 `--stat` 与关键文件 diff），再对照 fork 源码。原评估另将客户端及 CSS 补丁在临时副本上跑 `patch --dry-run` 统计 hunk 可落度；这是**机械线索**，含 offset/fuzz 的「succeeded」不等于语义正确。

口径说明（与任务简报的一处出入，实测为准）：`lib/client.config.css` 是**可编辑源**，`scripts/sync-config-css.mjs` 把它写进 `client.js` 的 `CFG_SECTION_CSS` 区；`--check` 只做校验（`scripts/sync-config-css.mjs:5-8,18-30`，`--check` 在 `:22`）。所以任何 CSS 移植都改 `client.config.css` 然后跑脚本；反过来直接改 `client.js` 里的样式会被下次同步覆盖。`client.js:1038-1068` 的 `BEGIN/END CONFIG CONTROLS` 区同理，源在 `lib/client.config-controls.js:1-29`。

## ① 结论摘要

1. **真正值得动手的仍是 4 项**：`4eb40eb`（慢调用报警，P1）、`dedfcb7` + `67b9cbb`（人工审核比例分段控件，作为同一项 P1）、`cce4195`（删除 provider key，P1）、`f1189e3`（草稿派生唯一化，P1/P2）。
2. 次优视觉项两项：`c380dd7`+`62e5652`（provider/model/storage 改 grid 按钮，成本 M）与 `35806ae`（统计页对齐配置页，成本 M-L）价值真实，但都要先和本分支既有版式/内容协商。
3. 已具备或基本不适用 5 项：`f52dec6`（本分支 DEC-061 已实现；上游自己写明「移植自 fork 8238003」）、`dd1a61d`（连通性测试已在连接分组）、`128e1b3`（仅剩页脚 meta）、`666e32f`（本分支已用 aria-pressed）、`3088056`（纯注释）。
4. 纯装饰 `5f3381e`（icon）与 `cdf3336`（hero 图）直接不做。
5. **`client-src` 拆分（`05795d1`）不是任何一项 UI 的前置条件**——14 个界面提交全部能从单文件 `lib/client.js` + `client.config.css` 落地；但它决定未来同步成本，作为分歧点交队长决策。

| 上游提交 | 主题 | 能否脱离 client-src 单独取用 | 成本 | 建议 |
|---|---|---|---|---|
| `05795d1` | client.js 拆 client-src + 构建期拼接 | 不适用（它就是构建管线本身） | L | 不做 / 队长决策 |
| `c380dd7` | provider 改 grid 按钮 + key 徽标 | 能，但 provider 行要手改（5 hunk 落 2） | M | P2（与 `62e5652` 成对） |
| `62e5652` | model / key 存储改 grid 按钮 | 能，但依赖 `c380dd7` 的 `beforeHint`（6 hunk 落 1） | M | P2（成对） |
| `cce4195` | 删除当前 provider 的 API key | 能（4 hunk 落 3 + 新路由 + 新测试） | S-M | **P1** |
| `dedfcb7` → `67b9cbb` | 人工审核比例：移除滑轨，再改为共框四段 | 能，按最终形态手工适配（原 `dedfcb7` 机械结果：JS 8/9、CSS 1/1） | S-M | **同一项 P1** |
| `666e32f` | 三态按钮改 aria-pressed + CSS 选中态 | 能但基本重复 | S | P2 / 不做 |
| `f1189e3` | 草稿派生收敛成唯一 `draftFromStatus` | 能（逻辑全在 client.js） | S-M | **P1**（结构收益） |
| `35806ae` | 统计页对齐配置页视觉系统 | 能（33 hunk 落 27，CSS 2/2 可落） | M-L | P2 |
| `4eb40eb` | 连续 5 次 >10s 在统计 tab 报警 | 能（9 hunk 落 8 + 新模块 + 新路由） | M | **P1**（本轮最值得采纳） |
| `f52dec6` | 深色主题原生下拉弹层白底白字 | 不需要（本分支已有） | — | 不做 |
| `dd1a61d` | 端点测试按钮移进连接分组 | 不需要（本分支已在连接组且更完整） | — | 不做 |
| `128e1b3` | 端点测试结果（meta/msg）移进连接组 | 部分（1 hunk 可落） | S | P2 / 不做 |
| `3088056` | tab 注释位置 | 不取（纯注释、无行为） | — | 不做 |
| `5f3381e` | icon 换图 | 不适用 | — | 不做 |
| `cdf3336` | hero 图换图 | 不适用 | — | 不做 |

---

## ② 逐项评估

### `05795d1` split(client): 拆成 lib/client-src 分片（上游 DEC-083）

**上游真实改动**：8355 行的 `lib/client.js` 切成 `lib/client-src/01-39-*.js`（最大 418 行），新增 `scripts/client-bundle.mjs`（纯函数按文件名前缀拼接）+ `scripts/build-client.mjs`（读写 + `--check`）+ `scripts/split-client-once.mjs`（一次性切分脚本，分片已存在即拒绝重跑）+ `test/client-build.test.js`（产物==构建(源)、≤500 行预算、占位区不得留展开副本）；旧 `sync-config-css.mjs` 并入 `build-client.mjs`；`package.json` 加 `build:client` 且 `files` 排除 `lib/client-src`。`lib/client.js` 侧只改了 1 行注释（指向新脚本），所以**它自身不构成一个可单独取用的 UI 项**。

**本分支现状**：仍是单文件，`lib/client.js` 9559 行；无 `lib/client-src/`、无 `scripts/build-client.mjs`（`ls lib/ scripts/`）；CSS 与控件仍由 30 行的 `scripts/sync-config-css.mjs` 构建期嵌入；`package.json:89-101` 里没有 `build:client`。与拆分时点的漂移量：`diff <(git show 05795d1^:lib/client.js) lib/client.js` 有 **3010 行**不同（对 `ea2cd1b` 是 2469 行）——这不是「原样搬进去跑一下脚本」的量级。

**能否脱离 client-src 单独取用**：不适用。这一项本身就是要改构建管线；不采纳拆分时它没有任何可摘出的界面代码（唯一 1 行注释指向不存在的脚本）。

**界面/交互价值**：无直接 UI 收益；真实收益是 `grep`/上下文经济（9559 行 > 500 行预算）与**未来同步的冲突局部化**——上游后续 UI 提交都落在 `client-src/NN-*.js`，将来 cherry-pick 的冲突从「整文件 3000 行漂移」变成「某一分片内」。

**成本**：L。风险：① 上游切分脚本的锚点吸附逻辑按 8355 行文件写死，本分支 9559 行且已漂移，脚本要重写/重跑并做产物字节比对；② 本分支有**两个构建期覆盖源**（`client.config.css`、`client.config-controls.js`），迁移时必须并进 `build-client.mjs` 并保留 `--check` 防护，否则「改了不生效」的静默失效陷阱会回来；③ 产物变成构建生成后，「直接改 `lib/client.js`」的现有习惯、以及 `test/` 里按行号/文件内容断言的测试都要跟着改；④ 与「四分组版式」「无匿名统计」无冲突（只是搬移），但会和本分支自研统计页/配置页的后续改动抢同一个 `client.js`。

**建议**：本轮**不做**；作为分歧点（③-1）由队长决定是否下一轮单独做一轮「纯搬移」。

### `c380dd7` + `62e5652` provider / model / key 存储选择器改 grid 按钮（上游 DEC-082 / DEC-084）

**上游真实改动**：`c380dd7` 把 provider 的 `<select>` 换成标题下方的 `button[aria-pressed]` 网格（88px 最小宽度自适应列），已配 key 的按钮右侧加「已配置Key」小字（数据来自 `view.keyStatus`），并给 `configRow` 加第 6 个参数 `beforeHint` 把网格插在标题与说明之间；`62e5652` 把同一套语言扩到「模型」（自动 + 探测到的候选 + 当前值）与「密钥保存位置」，CSS 扩成 `.de-cfg__provider-grid / model-grid / storage-grid` 三选择器组，custom 仍保留可手填的组合框。

**本分支现状**：
- provider 行是原生 `<select>`，且**把「免费模型（服务端下发）」并入下拉作为第一项**：`lib/client.js:7831`（`serverSelected`）、`:7839`（`providerSelectValue`）、`:7855`（`row("服务提供方"...)`）、`:7880`（select value）、`:7904`（server option）。
- 本分支**没有**上游的 `providerText(item, key)` 辅助函数（上游定义在 `05795d1^:lib/client.js:2664`），英文名逻辑是内联的 `labelEn ?? label`（`lib/client.js:7908-7920`）。
- `configRow` 在可编辑源区：`lib/client.js:1058` ↔ `lib/client.config-controls.js:20-29`，加参数要改控件源并跑 `sync-config-css.mjs`。
- 模型行已经是「select + 手填 input」组合（`lib/client.js:7768-7810`）；密钥保存位置是 select（`lib/client.js:8155-8185`，select 在 `:8167`）。

**能否脱离 client-src 单独取用**：能（两个提交都只依赖 `client.js` + `client.config.css`，其中 `c380dd7` 是 pre-split 提交）。但都不是机械可落：
- `c380dd7`：client.js 5 hunk 只 2 个可落（`configRow` 签名 + CSS 已在客户端侧），i18n 与 provider 行这 2 个失败——因为本分支的 select 结构是上游的超集（多了 server 项）。
- `62e5652`：6 hunk 只 1 个可落；模型行/存储行都要按本分支结构重写，且它依赖 `c380dd7` 的 `beforeHint` 与 grid 按钮语言（成对取用）。
- CSS 侧是最干净的部分：在临时副本里按 `c380dd7` → `62e5652` → `666e32f` 顺序 `patch`，三条全部 `rc=0`（当前 `client.config.css` 130 行 = 基线 123 行 + DEC-061 的 7 行，几乎干净；插入锚点 `.de-cfg__note` 在 `:77`）。

**界面/交互价值**：中上。可发现性提升（一眼看到全部 provider、谁已配 key）、少一次下拉点开；custom 手填能力保留。和本分支 DEC-061 原生下拉弹层不冲突（其它 select 仍要走弹层样式）。

**成本**：M（成对约 150-200 行 JS + 50 行 CSS + 测试适配）。

**风险/冲突**：
1. **「免费模型」入口**：上游 grid 只列 `catalog`；本分支必须额外加一个「免费模型（服务端下发）」按钮（语义是 `serverProvider` 开关，而不是 provider 选择），否则用户丢失该入口或把两种语义混成一个 id。这是产品/UX 决策，见分歧点 ③-2。
2. 切换 provider 的保存语义要原样保留：本分支切换时同时提交 `draft`（`serverProvider=false`）与 `providerDraft` 并立即落盘（`lib/client.js:7890-7905`），grid 点击必须走同一路径，否则「切 custom 时整笔延后保存」的行为会变。
3. key 徽标只需读 `view.keyStatus`（本地 `keyStatusOf` 在 `lib/client.js:7637` 已有），不需要新服务端字段。
4. `configRow` 改签名会波及所有调用点（本分支 + 上游网格），必须改 `lib/client.config-controls.js` 源而不是只改 `client.js`。

**建议**：P2（视觉收益真实但非缺陷；排在 P1 的功能项之后）。若做，`c380dd7`+`62e5652` 成对一次落地。

### `cce4195` 新增「删除配置」按钮：删除当前 provider 的 API key（上游 DEC-080）

**上游真实改动**：`lib/index.js` 新增 `DELETE /api/decision-engine/config/key`（约 50 行）：按当前 `keyStorage` 决定删 `.credentials.yaml` 里的 ref（`writeCredentialToDsh(ref, "")`）还是 config.yml 里的显式 key 字段（`persistConfig({ [keyField]: "" })`），只删当前生效的那一处，其它设置不动；`lib/client.js` 加按钮（仅 `keyOk` 时出现）+ `confirm` 确认 + 成功后 `applyServerState` 并用 `setKeyInputs` 清掉输入框残留；i18n 3 键；新增 `test/delete-key-route.test.js`（222 行）与 client-ui 断言。

**本分支现状**：无该路由——路由表在 `lib/index.js:3796-4350`，`/config` 只有 PUT（`:3831`），没有 `/config/key`。但服务端能力全在：`writeCredentialToDsh`（`lib/index.js:1124`）、`persistConfig`（`:2811`）、密钥按 `keyStorage` 落盘逻辑（`:2850-2920`）、`statusPayload`（`:3619`）、`keyStorage` 默认与枚举（`:204`、`:581`）。客户端：key 输入行在 `lib/client.js:7980`，`keyOk` 在 `:7639`，`activeKeyStatus.keyField/refName/sourceLabel` 都已有（`lib/client.js:9082-9100` 在用）。i18n 加在 `T_CONFIG`（`lib/client.js:88-249`，参照 `:182`「测试端点」一带）。

**能否脱离 client-src 单独取用**：能，而且是少数基本机械可落的项——client.js 4 hunk 落 3（失败的 1 个只到 i18n 区块，手加 3 个键即可），server 侧是新路由（直接抄），`test/delete-key-route.test.js` 是**新文件**可直接进仓库。

**界面/交互价值**：高。现在想撤销一把误存/过期的 key 只能手改 `config.yml` 或 `.credentials.yaml`；按钮把「删配置」收进界面，同时避免「删了 provider 但 key 还在」的误判。安全面收口。

**成本**：S-M（服务端 50 行 + 客户端 ~40 行 + 3 i18n + 2 个测试文件）。

**风险/冲突**：
1. 上游用 `providerText(item, "label")` 取显示名，本分支无此函数 → 用本地 `labelEn ?? label` 逻辑（`lib/client.js:7908-7920`）。
2. 确认弹窗：上游用 `globalThis.confirm`，**宿主没有 confirm 时 fallback `true` 直接删**。这个 fallback 方向危险，建议改成「取不到 confirm 就不删并给提示」。
3. 删除后守卫会 fail-open（key 没了只能降级放行），按钮文案与确认文案必须写清（上游已写，照抄）。
4. 与「无匿名统计」「四分组版式」无冲突。

**建议**：**P1**（功能缺口、独立、低风险）。

### `dedfcb7` + `67b9cbb` 重做人工审核比例分段控件（上游 DEC-088 / DEC-095）

**上游真实改动**：把「一条横线串四个圆点」的分段滑块改成四个 `.de-tolerance__stop` 线框按钮（选中反色），删除 `S.toleranceTrack / toleranceRail / toleranceStop / toleranceDot / toleranceLabel` 五个内联样式键，颜色/边框/圆角全部移到 `lib/client.config.css`（token 定义挂在 `.de-tolerance` 自身，配置页与「决策」会话页两处都能用），决策页的 `useEffect` 补注入样式源；新增 `test/tolerance-design.test.js`（174 行）钉住结构。

**后续 `67b9cbb`**：没有改组件结构、档位或点击行为；两个分片只改注释。CSS 把边框与圆角移到 `.de-tolerance__stops`，`gap: 0`；各档不再单独画框，相邻档以 1px 左边框分隔，首末段贴合外框圆角，选中段仍用宿主令牌反色，并把自身与右邻的左边框颜色置为透明（保留占位宽度）。同步后的 bundle 重复这些改动；设计测试用共框/零间距/分隔线等断言替换了旧的单档线框断言。

**本分支现状**：仍是旧滑轨，见 [五个内联样式键](../../../lib/client.js#L1594-L1667)与 [`ToleranceSlider`](../../../lib/client.js#L2739-L2820)。它已用 `aria-pressed`，但仍渲染轨道和圆点，无后续 CSS 所需的类。两处调用：[会话决策页](../../../lib/client.js#L4389)、[配置页](../../../lib/client.js#L8651)；[配置页](../../../lib/client.js#L6841)已加载 `ensurePanelCss()`，[会话页的 effect](../../../lib/client.js#L4203)只加载进场样式。迁移时要为会话页也调用 `ensurePanelCss()`，裸 `.de-tolerance` 选择器保留。

**能否脱离 client-src 单独取用**：能，但 `67b9cbb` 本身不是对旧滑轨的完整补丁。原 `dedfcb7` 机械检查为 JS 8/9（失败处为 `S.*` 样式块删除）、CSS 1/1；这不是最终补丁的结果。实现时以 `dedfcb7` 的 DOM 改造打底，在 fork 的 [CSS 源](../../../lib/client.config.css) 直接写最终共框样式，再运行同步脚本；设计测试参照最终断言，按 fork 单文件结构适配，不找不存在的 `client-src`。

**界面/交互价值**：中上。旧横线穿过未选中圆点，四档在窄面板还靠 `minWidth:max-content` 硬撑；共框版去轨道又明确表达四档同属一条轴。上游仍用 `auto-fit` 和 72px 最小列宽，不足以证明窄幅不换行；落地时需在两个入口检查明暗主题、窄面板、首/中/末段选中态与键盘焦点，同时保留 `aria-pressed`、禁用态、现有保存行为与校准说明。

**成本**：S-M。

**风险/冲突**：① 决策页不在 `.de-settings` 壳内，CSS 选择器必须同时覆盖 `.de-tolerance` 裸类（上游正是这么写的）；② 删 S 键前确认无其它引用（只有 `ToleranceSlider`）；③ DEC-061 原生下拉样式无交集；④ 与「四分组版式」无冲突。

**建议**：仍为原来的 **P1**（视觉/可读性修复，S-M）；一次落最终共框形态，不单列 `67b9cbb`，也不先实现独立按钮版。

### `666e32f` 三态按钮改 aria-pressed + CSS 选中态（上游 DEC-086）

**上游真实改动**：决策点三态（关闭/观察/生效）按钮加 `aria-pressed` / `data-tone` / `de-cfg__seg-item` 类，删掉被 `button:not([aria-pressed]){background:transparent!important}` 吃掉的内联 `S.segItem`，改由 `client.config.css` 画框与选中态（绿=生效、琥珀=观察）。根因是 DEC-070 的通用按钮规则覆盖内联背景。

**本分支现状**：**已经独立修过**——三态按钮带 `aria-pressed`（`lib/client.js:8740`，整段 `:8727-8760`），因为带了该属性，`lib/client.config.css:95` 的 `button:not([aria-pressed])` 通用规则不再命中，内联 `S.segItem`（`:1548-1571`）的选中色正常生效。所以「点下去没反馈」这个 bug 在本分支不存在；剩余差异只是「内联样式 → CSS 类 + data-tone」。client.js 3 hunk 0 个可机械落（CSS hunk 也失败，因为它以上游 `provider-grid` 规则为上下文）。

**能否脱离 client-src 单独取用**：技术上能，但价值基本为 0（行为已等价）。

**界面/交互价值**：仅代码卫生（内联色进样式源、`data-tone` 语义化）。

**成本**：S。**风险**：低；只有一条真实收益——将来若统一改主题令牌，内联写法不会跟随。

**建议**：P2 / 不做（如果采纳 `c380dd7` 的 grid 顺手把 `de-cfg__seg` 一起折进 CSS，可作为附带清理）。

### `f1189e3` 草稿派生收敛成唯一 `draftFromStatus`（上游 DEC-085）

**上游真实改动**：把「由 `/status` 派生草稿」从三处手写字段表收敛成 `draftFromStatus(view)` / `providerDraftFromStatus(view)` 两个函数，首屏兜底、`refresh()`、保存成功后的 `applyServerState()` 三处都调用它；`configPatchOf` 的 `telemetryLevel` 从「无条件回填 `?? "daily"`」改成「草稿里真有字符串才提交」。修的是两个真实故障：漏字段导致控件回显错（关掉匿名统计、再进来又显示 daily），以及无关保存把默认值写回（静默重新打开隐私开关）。新增 5 条测试，其中一条是「三处派生一致」的结构性守卫。

**本分支现状**：三处仍是手写字段表：
- `refresh()`：`setDraft` 在 `lib/client.js:6881-6915`、`setProviderDraft` 在 `:6916-6922`；
- 首屏兜底：`const draft = draftState ?? {` 在 `:7120`、`providerDraft` 在 `:7151`；
- 保存成功后：`setDraft` 在 `:7230`、`setProviderDraft` 在 `:7263`。
字段已含本分支特有项：`bailianWorkspaceId` / `bailianRegion`（`:6899-6902`）、`tolerance`、`...guardDraftOf(next)`、`...rawModelsOf(next)`（`:6911-6914`）。好消息是 `configPatchOf`（`:3200-3300`）已经对大多数离散项用「有字符串才提交」的写法（如 `:3215-3227`、`:3285-3287`），这一类静默改值风险本分支已部分消化；**残留的是三份派生表本身的漏格风险**。

**能否脱离 client-src 单独取用**：能（纯 `client.js` 逻辑，无构建产物依赖）。但 client.js 5 hunk 只 1 个可落（其余上下文已变），实际是手写重构而非打补丁。

**界面/交互价值**：不是视觉项，是**一类静默 bug 的根除**：三份表漏一项 = 控件回显错 + 一次无关保存把默认值写回去。本分支因为移除了匿名统计，少了上游那个具体案例，但 fork 特有字段更多（百炼两格 + 守卫整组），漏格概率反而更高；加任何新配置项只改一处。

**成本**：S-M。**风险**：重构期间必须逐字保持每个字段的默认值口径（例如 `approvalDetailReadable` 缺省=开、`serverProvider` 缺省=关、`tolerance` 只在服务端给了 `level` 时才写——本地注释已写明这些规则，`:6891-6905`、`:3270-3290`）；测试要补「三处一致」守卫。**与「无匿名统计」的冲突**：只取结构、丢掉 `telemetryLevel` 那一格，不要照抄。

**建议**：**P1**（低风险、结构收益明确；若队长想压缩本轮范围，至少把这条留作 P2）。

### `35806ae` 统计页对齐配置页视觉系统（上游 DEC-087）

**上游真实改动**：统计页挂回 `.de-settings` 外壳并加 `de-stats` 标记（此前统计 tab 根节点根本没有外壳 class，于是配置页样式表一条都进不去）；新增四个共用构件 `statsSection/statsMetric/statsNotice/statsTable`；约 1082 行渲染改成类名（去掉内联 rgba/hex）；tab 栏、插件市场链接、重查按钮一并去内联；`client.config.css` 新增 117 行 `.de-stats__*`（区块细线、指标格、表格、提示条、预设按钮全部走宿主语义令牌）；新增 `test/stats-design.test.js`（325 行）钉住「同一个外壳 + 类名 + aria-pressed」。

**本分支现状**：`renderStatsTab` 在 `lib/client.js:5524-6605`（约 1082 行），全部内联样式：区域内 71 处 `style: S.*`、8 处硬编码色（`#f5b26b`×4、`#7dd3a0`×2、`#f87171`、`#e8797f`）；根渲染 `lib/client.js:9207` 里统计 tab 的 `className` 是 `undefined`（只有配置 tab 挂 `de-settings`），`style` 用 `S.statsWrap`——这正是上游要修的「两个页面两套视觉语言」；tabBar 还带内联 `style: S.tabBar`（`:9185`）。

**能否脱离 client-src 单独取用**：能（不需要分片）。client.js 33 hunk 落 27（含 offset/fuzz），失败 6 处正好落在本分支自研差异上：i18n 字典、S 样式块删除、savings 图表、stats props 大改、breakdown；CSS 2 hunk 直接 `git apply --check` 通过。但**机械可落 ≠ 语义对**：本分支统计页有上游没有的内容（尝试数 / 未计量 / 安全口径、DEC-074 的结构化连通性结果等），全量照搬会丢这些。

**界面/交互价值**：高。痛点明确且与主题相关：统计页配色是内联硬编码，宿主换深色/浅色主题时它不跟随；两页观感割裂。

**成本**：M-L（渲染层重排 + 保留 fork 自有内容 + 测试）。

**风险/冲突**：
1. 挂上 `.de-settings` 外壳后，配置页的通用规则（tab 栏、按钮、input）会作用到统计页，可能产生新样式 bug；上游是靠「统计页自己的 class 全挂 `de-stats` 下」隔离的，搬运时要保留这层隔离。
2. 与 fork 自研统计内容冲突：必须逐块保留（尝试数/未计量卡片、DEC-074 的测试结果卡片等），不能整段接受上游文件。
3. `test/stats-design.test.js` 可参照，但它断言的文案/结构要按 fork 口径改（照抄会红）。
4. 与「四分组版式」无冲突（统计页不是配置分组）。

**建议**：P2。若做建议整块做；只挂外壳不换渲染会是「内联 + 通用规则混打」的半吊子状态（见分歧点 ③-3）。

### `4eb40eb` 连续 5 次调用超 10s 在「统计与对比」tab 报警（上游 DEC-090）

**上游真实改动**：新增 `lib/slow-calls.js`（127 行）：单次**严格超过** 10s、**连续 5 次**、内存态；`classifySlowCall` 明确三类记录的参与规则（缓存命中 skip、降级只在超阈值时算慢、畸形耗时 skip），`createSlowCallMonitor` 给 `observe/status`。`lib/index.js`：在 `recordDecision` **最前面**（`statsStore` 早退之前）喂数——关掉统计不影响慢调用判定——并新增 `GET /api/decision-engine/slow-calls`。客户端：15s 轮询（失败保持上一次值）、统计 tab 标题右边 `role="img"` + `aria-label` 的 ⚠、统计 tab 内容最顶部横幅（`role="status"`），两条 i18n 长文案；CSS 走宿主语义令牌（颜色 `--dsw-alias-state-warn-primary`）；测试 `test/slow-calls.test.js`（207 行）与 `test/slow-call-ui.test.js`（289 行）。

**本分支现状**：完全没有该判定（client.js 无「慢调用」相关代码；`lib/index.js:2465-2483` 的 `recordDecision` 第一行就是 `if (statsStore 为空) return false`，没有 observe 点）。客户端状态槽位：StartluxPage 的 `react.useState` 从 `lib/client.js:6673` 排到 `:6801`（`tab` 在 `:6719`、`stats` 在 `:6701`、`statsFilter` 在 `:6706`、末尾 `guardCatalog` 在 `:6801`，`useLang()` 在 `:6845`）；tabBar 在 `:9184-9203`（带 `style: S.tab(...)`）；统计 tab 内容挂载在 `:9205-9218`（`safeRenderStatsTab(...)`）。

**能否脱离 client-src 单独取用**：**能，而且是这批里最干净的一项**：新增模块 + `index.js` 两处接线 + client.js 9 hunk 落 8 + CSS 2 hunk `APPLY_OK`；i18n 落 `T_MISC`（`lib/client.js:335-432`）与 `T_STATS`（`:250-334`）即可。唯一失败 hunk = 给 tab 标题包 `<span>`（本分支还带 `style: S.tab(...)`，需手改并把 ⚠ 塞进按钮 children）。

**界面/交互价值**：高。回答「服务商是不是在变慢」——直接解释「为什么每一步操作都卡」；也是本轮唯一的新功能而非视觉收尾。设计要点要照抄：喂数放在 `recordDecision` 早退之前（关统计不影响诊断）、阈值/连续次数写死在代码不进 config.yml（诊断口径不是用户可调参数）、内存态不落盘（昨天的一段慢调用不该在今天早上还亮着）、`null` 与 `active:false` 都不提示。

**成本**：M（新模块 127 行 + server 路由/接线 ~70 行 + client 轮询/图标/横幅 ~120 行 + CSS/i18n ~40 行 + 两个新测试文件）。

**风险/冲突**：
1. 常驻 15s 定时器：必须 `unref()` 且卸载时清理（上游已写），否则 Node 测试挂住不退。
2. `test/slow-call-ui.test.js` 的 `SLOTS` 映射是按上游 useState 顺序写死的，本分支槽位不同（`guardCatalog` 在 23、`useLang` 紧随），**不能直接套**，要按本地重算。
3. 横幅插入点：本分支是 `tabBar` 之后、`safeRenderStatsTab(...)` 之前，与上游 hunk 一致，可直接落。
4. 与「无匿名统计」无冲突（只读内存计数器，不写遥测）；与「四分组版式」无冲突（统计 tab 不是分组）。
5. 英文界面不能残留中文（上游测试用 CJK 正则查），i18n 两条长文案要完整加。

**建议**：**P1**，本轮最值得采纳的一项。

### `f52dec6` 深色主题原生下拉弹层白底白字（上游 DEC-092）

**上游真实改动**：先在 commit message 里写明「移植自 fork 8238003」；补 `.de-settings select option` 的不透明底色/主文本色（Canvas/CanvasText 兜底）+ 探针 `hostColorScheme()` 把 `--de-select-scheme` 写到 `.de-settings` 根节点。

**本分支现状**：**已具备**。`hostColorScheme` 定义在 `lib/client.js:983`（`parseCssRgb` 在 `:944` 起），CSS 规则在 `lib/client.js:1200-1201` 与 `lib/client.config.css:128-130`（`.de-cfg select` / `.de-cfg select option` 成对色 + `color-scheme`），根节点写变量在 `:9114-9125`。差异只在选择器前缀（本分支 `.de-cfg`，上游 `.de-settings`）与挂载位置。

**能否脱离 client-src 单独取用**：不需要——重复移植只会造出第二套选择器。

**建议**：**不做**（已实现；这条本来就是本分支先做的）。

### `dd1a61d` + `128e1b3` 端点测试及其结果移入连接分组

**上游真实改动**：`dd1a61d` 把「测试端点」按钮从页脚移进「连接方式」分组（四分组版式，理由：折叠连接组就看不到刚测的结果）；`128e1b3` 再把结果的两块——紧凑状态行（提供方/端点/模型/密钥来源 meta）与诊断 `msg`——也移进该组，页脚只留保存状态。

**本分支现状**：已经做了更完整的版本：`dd1a61d` 的核心已实现——「连通性测试」行在连接分组里（`lib/client.js:8052-8088`），且结果用 **DEC-074 结构化卡片**（`msg.results` 逐链路 ✓/✕/跳过 + 详情折叠）也在组内；页脚只剩保存状态（`:9009` 起）与状态信息 meta（`:9066-9100`），`:9012` 的注释明确写「连通性测试已前移到连接方式组（DEC-074）」。唯一残留 = `128e1b3` 的 meta 块（提供方/端点/模型/密钥来源）仍在页脚，折叠连接组时看不到。

**能否脱离 client-src 单独取用**：`dd1a61d` 不需要；`128e1b3` 部分可落（client.js 4 hunk 落 1，其它已由本分支实现取代）。**注意**：`128e1b3` 的 `msg` 移动 hunk 在本分支已由结构化结果取代，不要照搬回单行 `msg`。

**成本**：S（只挪 meta 块进 `connectionItems` 末尾）。**建议**：P2 / 可做可不做（meta 是诊断信息，测试结论已就近显示，收益低）。

### `3088056` tab 注释移回 tabBar 上方

**上游真实改动**：纯注释位置调整，无行为变化（commit message 自己写明）；重新构建 bundle 后 961/981 全绿。

**本分支现状**：同注释已在正确位置（`lib/client.js:9180-9183`，tabBar 定义 `:9184` 之前）。client.js 侧 2 hunk 0 可落（纯位置差异）。

**建议**：**不做**（无行为变化；若采纳 `4eb40eb` 时顺手把新注释放在正确位置即可）。

### 纯装饰与资源打包

- **`5f3381e` icon**：只改 `icon.svg` 图形。本分支 `icon.svg` 已有自有图形且经过本分支调整，无功能/可读性收益。**不做**。
- **`cdf3336` hero 图**：只换 `docs/assets/hero.jpeg`（545KB→332KB），只影响 README 展示、与插件界面无关。**不做**。
- **`6e39fb5` hero 路径/打包**：上游双语 README 改指向根 `hero.png`，删除 JPEG，打包清单显式加 PNG。fork 的 [英文 README](../../../README.md)和[中文 README](../../../README.zh.md)继续用现有 JPEG，且 [打包清单](../../../package.json#L18-L28)已含 `docs`。不跟随改图、路径或打包清单。

---

## ③ 需要队长决策的分歧点

1. **是否接受 `client-src` 拆分（`05795d1`）**。我的判断：本轮不接受。三条理由——(a) 14 个界面提交实测都能从单文件 `lib/client.js` + `client.config.css` 落地，拆分不是前置条件；(b) 本分支已漂移 3010 行（对 `05795d1^`），上游切分脚本的锚点吸附逻辑按 8355 行写死、且分片存在即拒绝重跑，必须重写/重跑并做字节级验证；(c) 本分支有两个构建期覆盖源，迁移到 `build-client.mjs` 时必须保留 `--check` 防护。若接受，建议作为独立一轮「纯搬移 + 字节比对」，不与 UI 项混做。
2. **grid picker 与「免费模型并入下拉」的产品语义**。`c380dd7` 的 grid 只列 `catalog`；本分支把「免费模型（服务端下发）」做成下拉第一项、且它是 `serverProvider` 开关（不是 provider）。做 grid 必须二选一：(a) grid 里加一个语义不同的「免费模型」伪按钮（保留合并语义，界面更紧凑但按钮语义分层）；(b) 把免费模型拆回独立开关（回到 DEC-030 合并之前的形态，界面变长）。建议 (a)，但要队长/产品确认。
3. **统计页对齐的范围**。只挂 `.de-settings` 外壳（S，可让统计页拿到主题令牌，但渲染仍是内联样式，且通用规则会命中统计页）vs 全量采纳 `35806ae`（M-L，一次到位但必须保留 fork 自有统计内容）。建议：要么整块做，要么先不做；半挂外壳的混合态风险大于收益。
4. **慢调用判定口径与实现方式（`4eb40eb`）**。(a) 阈值 10s / 连续 5 次写死在服务端代码、不进 config.yml——本分支是否接受「诊断口径不可配」？(b) 客户端用 15s 常驻轮询，还是复用现有 `/stats` 拉取时机（切 tab / 手动重查）触发，以省一个常驻定时器？这会改变成本（M → S/M）与「停在配置页时能否看到图标」的行为。
5. **DEC 编号**：上游这 8 个 UI 提交引用的编号（DEC-080/082/084/085/086/087/088/090/092）与本分支现有 DEC-083~092（`DECISIONS.md:5,19,47…`）重号且内容不同。采纳时按本分支下一个可用号重新登记，禁止照抄上游编号。

---

## 附：移植操作要点（给实现者）

- CSS 一律改 `lib/client.config.css`（源）→ 跑 `node scripts/sync-config-css.mjs`；`--check` 只校验。落在 `client.js` 里的样式 hunk 不用抄，抄了会被下次同步覆盖。
- 结构改动若落在 `client.js:1038-1068` 的 `BEGIN/END CONFIG CONTROLS` 区（`configRow`、`associateConfigControl`），改 `lib/client.config-controls.js` 源再同步。
- 不建议直接 `git cherry-pick`：这些提交同时夹带 `client-src/*`、构建产物与测试文件，且本分支已漂移；建议 `git show <sha> -- lib/client.js lib/client.config.css` 抽成补丁，在临时副本 `patch --dry-run` 定位可落/需手改的 hunk（本报告即按此口径统计），再手工落地。
- 测试：上游**新增**的测试文件（`delete-key-route`、`tolerance-design`、`stats-design`、`slow-calls`、`slow-call-ui`）可整份取用后按本分支断言口径微调；改既有 `test/client-ui.test.js` / `test/config-design.test.js` 的 hunk 冲突大（本分支测试文件 4150 行且已分叉），按本地 state 槽位重写断言更划算。
