# 上游功能评估：`ea2cd1b` 之后的点名提交（2026-11-27）

> 只读评估：未修改生产代码、未 `git add/commit`、未安装插件、未联网。
> 证据一律来自 `git show <sha>` 与本分支 `grep`/`read`；线上状态（CDN、服务商端点、免费额度）**无法在本任务内验证**，涉及线上的结论标「待联网确认」。

## 口径与数据校准

- 点名 20 个提交里，`1b2324f` / `14e35ce` / `b0ae775` 是 **merge commit**，其 `--stat` 与被合并分支 `88076af` / `dcc37bc` / `ce3b593` 逐字相同（`git cat-file -p` 可见双 parent），不重复评估。实际是 **9 个主题 + 2 个标签类小改动**。
- **基线要校准**：`ea2cd1b` 并不是 HEAD 的祖先（`git merge-base --is-ancestor ea2cd1b HEAD` 退出码 1；`git merge-base HEAD upstream/main` = `ff75846`）。本分支实际是手工挑选并适配了 `ff75846..ea2cd1b` 的 31 个提交（`DECISIONS.md:19-45`，DEC-091），没有 cherry-pick `ea2cd1b` 本身。因此下文一律按**代码现状**对照，不按 SHA/上游 DEC 编号对照。
- **上游 DEC 编号与 fork 不同源**：上游 DEC-071/072/073/074/081/083/089-093 在本仓库对应的是别的内容（fork DEC-072=百炼+TokenHub、DEC-073=免费模型下沉为 provider 下拉、DEC-089~093 是发布/同步记录）。落地时只能按 fork 自己的 APPEND-ONLY 新编号记录，不能照抄。
- **遥测口径**：本分支删掉的是匿名上报 / 安装 ID / 心跳，**本地审计 `telemetry.jsonl` 仍在写**（`lib/index.js:1503`、`lib/index.js:2046`）。所以上游「遥测/统计/决策明细都带 backup 标记」（242a875）**与本分支不冲突**，可以落地。
- 本分支已具备、无需再做的：`785ef41` TokenHub 补齐（数据已有）、`ce3b593` 的 UI 半边（`thinkModeSupport` 三态 + 禁用已实现）。

## ① 结论摘要

1. **最值得合并：免费模型兜底簇**（89f4875 + c9290b2 + 242a875 + adb1924，前置 9780303）。与本 fork「内置免费决策模型、全新安装默认开」的定位同向：主模型 4xx/5xx 时自动用免费通道重问一次，默认关闭、失败才多一次请求，风险可控。成本 L。
2. **顺手必修：19e1556 的 think_mode 拒收**，按本分支已有的 `thinkModeSupport` 适配。现在 UI 把某些 provider 标成 `unsupported` 并禁用了下拉（`lib/client.js:8978`），但请求体仍然发送 `think_mode`（`lib/providers.js:1051`）——自相矛盾，且未来任何拒收该字段的 System One 端点都会拿到 400→静默降级。成本 S。
3. **需队长先决策：3ca0ef3 的 CDN 地址**（改一行，但等于换免费通道的数据源归属；本仓库自己就在运营 `dsh.zuos.us/api/provider-config`，见 `site/wrangler.jsonc:30-46`），以及 **5e583b4 `providers.json` 数据层**（价值高，但与 fork 的 bailian 动态地址、bamboonode 默认值正面冲突）。
4. **性价比最高的可选预设：dcc37bc 书生·端砚**——但只取「预设 + noul criteria 补齐」，不取它的 custom 下拉组合框（本分支已有手填框，`lib/client.js:7794-7802`，反而比上游的 `<input list>` 更直接）。
5. **明确不做：8bc61c6 移除 bamboonode**（本分支默认 provider 就是它，lib/scripts/test 共 298 处引用）；**ce3b593/b0ae775 capability table UI**（UI 半边已用三态实现得更好，数据半边依赖 5e583b4）；**785ef41**（已具备）；**6922956 model 级 capabilities**（依赖链太长，见下）。

## ② 逐主题

### A. 免费模型兜底（P1，成本 L，依赖 B）

**上游改动**

- `89f4875` `feat(backup): 主模型 4xx/5xx 时自动改用免费模型`：新增 `lib/backup-model.js`（144 行纯函数层：`shouldFallback()` 触发集合 + `backupPlanOf()` 四道闸），`lib/index.js` +235 行接线。触发集合包含 `http-4xx` 全族（429 额度/402 欠费）、`http-5xx`、`auth-failed`、`invalid-json`/`invalid-response`/`missing-answers`；**刻意排除** `timeout`/`network-error`（已有冷启动重试，叠加会把最坏等待从 2×timeout 抬到 3×timeout）、`caller-aborted`、`cooldown`、本地配置错。兜底只试一次、结果不进缓存；开关默认关闭。
- `242a875` 遥测 / 统计 / 决策明细 / 降级返回值都带 `backup`（+ `backupAttempted`）标记，避免「兜底答的被算到主模型头上」。
- `adb1924` 配置页在「使用免费模型」正下方新增「免费模型兜底」行（关闭/就绪并报已兜底次数/未获取/互斥 四种文案），决策历史「标记」列新增「免费兜底」（排序值 2，`lib/client.js` 的 flags 排序从 0/1/2 改成 0/1/2/3）。四处 draft 派生（初始草稿 / applyServerState / refresh / `patchDiffersFromServer`）都要接，否则开关自己弹回去。
- `c9290b2` 冷却期内若兜底可用，跳过主模型直接走兜底；且**兜底成功不调 `noteSuccess()`**（免费通道答上来不能证明主模型恢复；上游第一版漏了这条，被新增用例逮到）。

**本分支现状**

- 功能完全不存在：`grep -rn 'backupModel|shouldFallback|backupPlanOf|getBackupOverride' lib/ test/ scripts/` 零命中。
- 「使用免费模型」本身是既有能力，且已按上游 DEC-062 做过全新安装默认开：`lib/index.js:206-220`（`serverProvider` 内置默认 false，注释明确说明「未落盘，只在合成配置时抬升」）、`lib/index.js:2528`（`freshDefaults = freshInstall ? {...DEFAULTS, serverProvider: true} : DEFAULTS`）、`lib/server-config.js:27`（下发端点）、`lib/index.js:3771-3799`（`/status` 的 `serverProvider` 冻结契约）。
- 下游结构基本对得上，适配面比想象小：
  - `degrade` 闭包在 `lib/index.js:2006`，`recordTelemetry` 写入口 `lib/index.js:2046`，`recordDecision()` → `stats.buildRecord` 在 `lib/index.js:2459-2480`，成功结果带 `statsFacts`（`lib/index.js:2416`）——242a875 的四处透传都有落点。
  - 客户端已有 `patchDiffersFromServer`（`lib/client.js:3332`）与 `applyServerState`，adb1924 的四处接法可一一对应。
  - `resolveProvider(cfg, { server })` 已支持「下发值整段覆盖」（`lib/providers.js:779-786`，`buildServerProvider` 在 `:921-948`），兜底那一路可直接复用同一套端点候选/404 回退。
- 新测试文件不存在（`test/backup-model.test.js`、`test/backup-model-route.test.js` 均无），需随代码带入。

**判定**

- 功能价值：**高**。本分支的免费模型现在只有用户主动把 provider 切到 `server` 才用；兜底把它变成「主模型崩了也能答」，直接压掉 fail-open 静默失效——正是 fork 定位（免费可用）最该补的一环。
- 依赖面：不依赖遥测上报、不依赖 `lib/client-src` 拆分（全部落在单文件 `client.js`）。唯一硬前置是 B（`#attempt` 抽取）。
- 合并方式：**手写适配**。`backup-model.js` 是零依赖纯函数，可近乎原样搬运（含 `test/backup-model.test.js` 197 行）；`index.js` 需按 fork 的 classify 结构改写接线；`client.js` 需按 fork 已经重排过的配置页（四组折叠、免费模型已下沉为 provider 下拉项）重新定 UI 位置。
- 成本：**L**（≈2–3 人日含测试）。index 约 250–350 行、client 约 100 行、`backup-model-route.test.js` 630 行需按 fork 的 apply 桩重写约 1/3。
- 风险：① 开启后每次失败多一次请求，且插件会**提前**去取免费配置（新增后台网络行为）→ 必须默认关闭、只有开了才预取，否则违反「升级不悄悄新增网络行为」；② 兜底结果若进缓存会导致「再也不打主模型 + 归因错记」，上游已处理，移植时不能省；③ 冷却跳过主模型的分支要用内部控制流 `cooldown-skip`，失败时报错仍应还原成 `cooldown`。
- 优先级：**P1**。建议拆成 3–4 个提交：`9780303` 抽取 → `89f4875` 核心 → `242a875` 标记 → `adb1924` UI → `c9290b2` 冷却。

### B. `StartluxClient.#attempt` 抽取（P1 前置，成本 M）

**上游改动**：`9780303` 把 `classify()` 里的发送/重试/端点 404 回退/状态码分支/响应体解析整体抽成 `async #attempt(provider, key, params)`，`lib/index.js` +284/−203，commit message 明确「纯抽取，零行为变化，792/792 全绿，测试文件一行未改」。唯一目的是让兜底能「换一套 provider + key 把同一份问题再问一遍」，而不复制第二套重试逻辑。

**本分支现状**：`classify()` 的发送循环仍内联在 `lib/index.js:2232-2295`（`for (let attempt = 0; ; attempt += 1)`，含 `shouldRetry`/`noteFailure`/401/404 分支/`body.answers` 解析）；探测（`/api/decision-engine/verify`）又复制了一份发送循环 `lib/index.js:3178-3210`。类定义在 `lib/index.js:1872`，`#attempt` 不存在。

**判定**：单独合并价值低（纯重构，还会与 fork 已分叉的 classify 冲突），**不建议单独立项**；作为 A 的前置一起做。成本 **M**（约 200 行搬动 + 保证 fork 的遥测/统计记账仍只在 classify 记一次）。优先级 P1（仅随 A）。

### C. 免费模型下发地址改 CDN（P2，成本 S，需决策）

**上游改动**：`3ca0ef3` 只改 `lib/server-config.js` 一行：`https://dsh.zuos.us/api/provider-config` → `https://cdn.zuos.us/dsh-market/decision-config-free.json`（静态 JSON），并同步 `config.example.yml` 注释与 4 处测试 fixture。上游 DEC 明确写：响应体协议不变（`{ok,v:1,baseUrl,model,endpointStyle,key,ttlSeconds}`），且**验证当时（2026-11-24）新 URL 仍返回 Cloudflare 404，属待部署状态**。

**本分支现状**：`SERVER_CONFIG_ENDPOINT` 仍是动态 API（`lib/server-config.js:27`），而且**这个端点就是本仓库自己在运营**：`site/make-bundle.mjs:74-88` 的 Worker 路由实现该路径，`site/wrangler.jsonc:30-46` 用 `PROVIDER_BASE_URL/PROVIDER_MODEL/PROVIDER_KEY/PROVIDER_CONFIG_TOKEN` 等 secret 下发，`site/README.md:40-60` 记录「公开领取 api-key、key 轮换靠改 secret」。客户端会在配置了 token 时发 `x-provider-token`（`lib/server-config.js:312`），静态 CDN 上没有这道门禁。

**判定**

- 功能价值：仅「换数据源」，不改逻辑。真正的问题是：**要不要把免费通道的数据源从本仓库自己的 Worker 换成上游的静态 CDN 文件**。
- 依赖面：零代码依赖（解析逻辑一字节不用改），但**部署/额度归属强耦合**；本任务无网络，CDN 是否存活、文件里的 key 归属谁，都无法验证（待联网确认）。
- 合并方式：手写一行 + fixture 更新；或保持现状。
- 成本：**S**（<0.5 人日）。
- 风险：静态 JSON 等于把 key 永久公开可读（本仓库的动态端点虽然也是公开领取，但可随时 turn secret / 加 token 门禁）；若 CDN 未部署会从「能用」退化成「免费通道 404 → 静默回落本地」，对全新安装默认开免费模型的本 fork 影响最大。
- 优先级：**P2，先决策**。若本 fork 继续自运营免费通道，建议**不做**，只把上游这条记为「上游已迁移」；若决定跟随上游 CDN，再做并在发布前实际联网验证。

### D. think_mode 声明拒收（19e1556）+ capability table 驱动 UI（ce3b593 / b0ae775）（P1 小改 / P2 大改）

**上游改动**

- `19e1556` 让 preset 可声明 `supportsThinkMode: false`，System One 请求构造器对该 provider 省略 `think_mode` 字段（实测 decisionmodels.io 回 400 `Extra inputs are not permitted`）。
- `ce3b593`（merge 即 `b0ae775`）把散字段升级成 open 的 `capabilities` 表：`capabilitiesOf()` 让「协议事实优先于 JSON」（只有 systemone 协议有 think_mode）、顶层 `supportsThinkMode` 作别名、未知能力键透传；传输层按能力决定发不发，配置页按能力**禁用**那一行并说明（disable, never hide）。
- `6922956` 再把能力表下沉到 model 级（`models: [{id, capabilities}]` + `effectiveCapabilities()` 逐键覆盖、协议事实兜底）。

**本分支现状**

- UI 半边**已经实现且更细**：provider catalog 下发的是三态 `thinkModeSupport`（`lib/providers.js:1099`；各预设 `systemone:unknown / bamboonode:supported / siliconflow:unknown / perplexity:unsupported / openrouter:unsupported / bailian:unknown / tokenhub:unknown / custom:unknown`，见 `lib/providers.js:213`、`237`、`267`、`289`、`315`、`336`、`384`、`412`、`430`）。客户端按三态给 hint（`lib/client.js:2865-2878`、`8969`）并在 `unsupported` 时禁用下拉（`lib/client.js:8978`）——比上游 bool 多一个「未实测」语义，**不建议为对齐上游而退化**。
- **传输层半边缺失**：`buildRequestBody` 无条件写 `think_mode`（`lib/providers.js:1051`）；探测请求（`lib/index.js:3178`）走同一个构造器，因此同样会发。能力位其实已经可读到：`resolveProvider` 的内置分支与 custom 分支都返回了 `preset`（`lib/providers.js:866`、`:801`），只有服务端下发分支是 `preset: undefined`（`:931`）——所以 `provider.preset?.thinkModeSupport` 现成可用，改动只差「构造器加一个条件分支 + server 分支给默认值」，比下面估计的还小。

**判定**

- 功能价值：**中**（是自洽性缺陷，不是新功能）：UI 声称「该端点没有 think_mode 协议、此项不生效」，请求却照发；一旦遇到真正拒收该字段的端点（上游实测 decisionmodels.io）就是 400 → 降级放行，守卫静默失效。
- 依赖面：零。不依赖 providers.json、不依赖协议拆分。
- 合并方式：**手写适配（S）**——在两个分支的 `resolveProvider` 返回值里带上 `thinkModeSupport`（内置分支 `lib/providers.js:864-894`；server 分支 `:921-948` 默认按 `unknown`），然后 `buildRequestBody` 改成 `provider.preset?.thinkModeSupport === "unsupported" ? 省略 : 照发`（与上游 `provider.preset?.supportsThinkMode === false` 同形）。ce3b593 的 capability 表**不做**：只有在 E（providers.json）落地后才值得用数据表替换三态。
- 成本：**S**（<0.5 人日，含 `test/providers.test.js` 两条断言 + 探测路径复用同一构造器的回归）。
- 风险：极低；行为变化只在 `unsupported` 的三个占位 provider（perplexity/openrouter 本就未实测）上，bamboonode/systemone 等不受影响。
- 优先级：**P1（小的顺手项）**。

### E. 内置 provider 抽象为 `lib/providers.json`（P2，成本 L，需决策）

**上游改动**：`5e583b4` 新增 `lib/providers.json`（顶层数组，一个对象一个 provider，`models` 数组即多个可用模型；143 行，上游 HEAD 已 242 行）与 `lib/provider-presets.js`（186 行，零依赖数据层，`parseProviderPresets()` 在加载时拒绝重复 id/字段撞车/非法 id/空数组）；`providers.js` 只留线协议；`index.js` 的 DEFAULTS / Config schema / 保存白名单 / `persistKeys` / `rawModels` / 模型清单全部由 `PROVIDER_PRESETS` 推导；`client.js` 新增 `providerText()`，新增 provider 不必再补 `EN_LABELS`。

**本分支现状**

- 没有 `lib/providers.json`、`lib/provider-presets.js`、`lib/client-src`（`ls` 确认）；预设表是 JS 常量 `lib/providers.js:196`（1137 行），含 `baseUrlFrom(cfg)` 动态地址（bailian，`lib/providers.js:356-397`）。
- 每个 provider 仍要手写配置格：`lib/index.js:136-200`（DEFAULTS 的 `xxxModel` / `xxxApiKey` / `xxxApiKeyEnv` 逐项列举）、`lib/index.js:513-575`（Config schema 逐项）、`lib/client.js:497-512`（i18n 的 key 来源/环境变量名逐项）。**但** `persistKeys`（`lib/index.js:2868-2883`）和 `rawModels`（`lib/index.js:3674`）已经按预设表推导，说明数据化改造在本分支有基础。
- `test/providers.test.js:48-52` 用 `deepEqual` 钉死 9 个 provider 的精确顺序，:61 钉死 `label === "system one"`——新增/删除 provider 都要改这条断言。

**判定**

- 功能价值：**中高（可维护性）**。它本身不加功能，但让「新增一家服务」从「改 3 个文件 + i18n + 测试」变成「改一个 JSON」，后续 Google/OpenAI/端砚等预设的成本会骤降。
- 依赖面/冲突（这是关键）：
  1. 上游 `providers.json` **没有 bailian**——`785ef41` commit message 明确写：「百炼未搬：它的域名含 Workspace ID，需要 `baseUrlFrom(cfg)` 函数，而本项目 `baseUrl` 只接受静态字符串，照抄会得到一个永远配置不可用的 provider」。本分支有 bailian（fork 自有 DEC-072），直接搬 JSON 会**丢 provider**。
  2. 上游 `providers.json` 也**没有 bamboonode**（`8bc61c6` 移除），且 `systemone` 是 `default: true`；本分支 `DEFAULT_PROVIDER = "bamboonode"`（`lib/providers.js:55`）且 `lib/index.js:136-138` 的 `baseUrl` 默认值取 bamboonode。数据化本身可以和 `8bc61c6` 解耦（保留 bamboonode 条目 + `default:true` 即可），但需要显式设计。
  3. `providers.js` 拆分（`provider-endpoint.js`/`wire-protocol.js`）是 88076af 顺手做的，不必与 E 捆绑。
- 合并方式：**手写适配（大改）**，建议分两步：先 `provider-presets.js` + `providers.json`（把纯静态的 8 家搬过去），bailian 以 `baseUrlTemplate`/代码特例保留；再把 index/client 的逐项字段换成推导。
- 成本：**L**（≈2–3 人日，回归面横跨 config 读写/回显/凭据托管/i18n/测试）。
- 风险：中高。provider 配置格名是**已落盘契约**（config.yml / 凭据文件 / 老前端），推导逻辑写错就是「面板能填、保存被丢弃」这类静默失效；`persistKeys` 漏一家会把 key 明文写进 config.yml，是安全红线。
- 优先级：**P2（建议在 A 之后再考虑）**，且需先定 bailian/bamboonode 走法。

### F. OpenAI Decisions preset 与 wire 协议拆分（88076af / 1b2324f）（P2，成本 L）

**上游改动**：`88076af` 新增 `lib/provider-endpoint.js`（341 行，从 providers.js 拆出的地址规范化/校验/拼接/候选）、`lib/wire-protocol.js`（270 行，按 protocol 翻译请求体/鉴权/答案形状）、`lib/protocols/openai-decisions.js`（192 行，问题数组化 + 题型映射 + 答案数组归一）；`providers.js` −532 行；`providers.json` 加 `openai-decisions` 预设（`protocol`、`endpointStyle: decisions`、`gpt-6-luna`、Bearer）。OpenAI 的请求体是 `{model, input, questions: [{type,name,...}]}`，答案是**数组**靠 `name` 认领。

**本分支现状**：没有 protocol 概念；地址拼接/校验/候选内联在 `lib/providers.js:506-735`，`buildHeaders`（:1025）只有 Bearer 一种，`buildRequestBody`（:1045）只有 System One 一种；classify 直接读 `body.answers` 当对象（`lib/index.js:2353` 一带）；探测同样。`lib/wire-protocol.js`/`lib/provider-endpoint.js`/`lib/protocols/` 均不存在。

**判定**：功能价值取决于是否要覆盖 OpenAI Decisions API 用户；依赖面包含「providers.json 数据层（E）→ 协议抽象 → classify/probe 的答案归一」三段，且 fork 的 classify 是内联解析，改 readAnswers 需要触碰热路径与探测两处。成本 **L**（协议抽象 + 新预设 + 3 处 i18n/配置格 + 测试）。风险：协议分支写错表现为「请求按 OpenAI 发、答案按 System One 读」的半坏接法 → 静默降级。优先级 **P2 / 本轮不做**；若要做，建议先只做 `provider-endpoint.js` 的拆分（纯搬动，降 providers.js 体积），协议层缓一步。

### G. Google AI Studio preset（041a2c9）（P2，成本 M）

**上游改动**：`041a2c9` 加 `google-decisions` 预设（`generativelanguage.googleapis.com/v1beta` + `endpointStyle: decisions` + `gemini-decision-1` + `x-goog-api-key` 鉴权），`buildHeaders` 加 google 分支，`buildRequestBody` 加 `{model, input(JSON 字符串), questions}` 分支，`normalizeGoogleQuestions()` 把 noul 的 `criteria` 归一成 `{true_description, false_description}`；`providerCatalog` 下发 `protocol`。答案形状与 System One 相同（仍是 `answers` 对象），所以解析侧不用改。

**本分支现状**：无 `protocol` 字段/概念（`lib/providers.js` 预设与 catalog 都没有）；`buildHeaders`（:1025）/`buildRequestBody`（:1045）无 google 分支；无 `normalizeGoogleQuestions`。加一个新预设还要动 `lib/index.js:136-200` 与 `:513-575` 的 3 个字段 + `lib/client.js` 的 i18n（label/hint/key 来源，参考 `lib/client.js:497-512`）。

**判定**：比 F 便宜（无需协议目录、答案形状不变），但仍是「新 provider 的全套接线 + 一个鉴权/请求体特例」。价值：覆盖 Google 官方决策端点（待联网确认该 API 是否存在/可用）。合并方式：**手写适配**。成本 **M**（≈1 人日）。风险：低（不改既有 provider 行为）。优先级 **P2**；若 E 先落地，成本会降到 S–M。

### H. 书生·端砚 preset + custom 模型手填 + noul criteria（dcc37bc / 14e35ce）（P2，成本 M）

**上游改动**（`14e35ce` 与 `dcc37bc` 同内容）：

1. 新增「书生·端砚」（Intern InkStone）预设：`https://discovery-api.intern-ai.org.cn/v1`、`endpointStyle: systemone`、`intern-decision-4b`、独立 key 格 `duanyanApiKey` 与变量名 `TOKENPLAN_API_KEY`。
2. **传输层给所有 noul 题补 `criteria: {true,false}`**（`normalizeNoulCriteria`）：端砚实测缺了就 400，而守卫 fail-open 会把 400 变成静默失效；放在传输层意味着内置预设 / custom / 服务端下发三条接法形状一致。
3. custom 的模型框改成组合框（`<input list>` + `<datalist>`），因为端砚的 `/v1/models` 里 11 个全是对话模型，下拉会卡死用户。

**本分支现状**

- 无端砚预设（`lib/providers.js:41-50` 的 9 家清单里没有）；无 `criteria` 逻辑（`grep criteria lib/providers.js` 零命中）。
- **第 3 点已具备**，而且更直接：本分支模型行是「下拉 + 手填输入框写同一格」（`lib/client.js:7777-7802`，input 在 `:7794-7802`），提示词也已写「可手填模型名」（`lib/client.js:7755`）——不需要再搬 `<datalist>`。
- 新增 provider 的接线点：`lib/providers.js`（PROVIDER_IDS + PRESETS）、`lib/index.js:136-200`（DEFAULTS 三个字段）、`lib/index.js:513-575`（schema 三条）、`lib/client.js` i18n（label / hint / key 来源 / 环境变量名）、`test/providers.test.js:48-52`（精确清单）。

**判定**

- 功能价值：中。「端砚」是真实可用的决策模型（上海 AI Lab），而且第 2 点 `criteria` 补齐是**协议级修复**，对本分支的 custom / 自建 llama.cpp、vLLM 端点同样有效——即使不想要端砚，这条也值得单独拿。
- 依赖面：零（`dcc37bc` 早于 `5e583b4`，本来就是按本分支这种「逐字段写死」的旧布局写的，**兼容性最好**）。
- 合并方式：**手写适配**：`criteria` 补齐（S，约 30 行，放进 `buildRequestBody`）单独一个提交；端砚预设（M）。
- 成本：**M**（合计 ≈1 人日）。
- 风险：`criteria` 会改变所有 System One 请求体（多一个字段），对已实测的 bamboonode/systemone 是「多送一个标准字段」——上游在多个 provider 上验证过不报错，但本分支若要保持零行为变化，可以先只对「未内置白名单」或按预设开关启用；预设部分风险低。
- 优先级：**P2（推荐做，性价比最高的预设）**。

### I. TokenHub 预设补齐（785ef41）（已具备，不做）

**上游改动**：`lib/providers.json` 加 `tokenhub`（`jev-latest` / `jev-1-13`）并调测试断言。

**本分支现状**：`lib/providers.js:398-415` 的 tokenhub 预设已有 `knownModels: ["jev-latest", "jev-1-13"]`、`baseUrl` `https://us-api.tokenhub.com/v1`、`requiresModel: true`、hint 中英文（与上游逐字一致），`test/providers.test.js` 也已覆盖。**无需任何动作**（若将来做 E，以数据形式保留即可）。

### J. model 级 capabilities 覆盖 provider 级（6922956）（P2 / 本轮不做）

**上游改动**：`models` 数组元素可写 `{id, capabilities}`；`effectiveCapabilities(preset, modelId)` 逐键合并（provider 打底、模型覆盖、协议事实最终裁决）；`buildRequestBody` 按合并后的 `supportsThinkMode` 决定发不发；给 decisionmodels 的 `s1-fast` 声明 `maxQuestions: 1`（触发按题数拆分）等。14 个文件 +505 行。

**本分支现状**：没有 `models` 对象形态（`knownModels` 只是字符串数组，`lib/providers.js:267` 等）、没有 `maxQuestions`/按题拆分（全仓库 `grep maxQuestions` 零命中）、没有 decisionmodels 预设。

**判定**：依赖链是 E（providers.json）→ F（protocol）→ 905e2ee（按请求题数拆分，**不在本次点名清单里**）→ 6922956；而且它的直接受益者 decisionmodels 预设本分支没有。**本轮不做**（P2，等 E 落地后重估）。

### K. 移除 bamboonode（8bc61c6）（不做）

**上游改动**：30 个文件。删除 `bamboonode` 预设，把 `systemone` 设为 `default: true` 并继承全部 legacy 字段（`legacyApiKeyEnvs:["DECISION_ENGINE_KEY"]`、`legacyBaseUrlField`/`legacyKeyField`/`legacyKeyEnvOverride`/`legacyModelDefault`/`typedModelsOnly`），新增 `decisionmodels` 预设，`openrouter` 默认模型改 `~typesafe/jev-latest`，`package.json` 删 `bamboo`/`bamboo-relay` 关键词，大量注释与测试同步。

**本分支现状**：bamboonode 是**现任默认**：`lib/providers.js:55`（`DEFAULT_PROVIDER = "bamboonode"`，注释「刻意选 bamboonode：老用户的 startlux.yml 里没有 provider 键，必须继续走原来的地址与端点风格」）、`lib/index.js:136-138`（`baseUrl` 默认值、`DEFAULT_MODEL = startlux-decision-v1.1-27b-autothink`）、`lib/providers.js:219-240` 的 legacy key/env/model 兼容、`lib/index.js:2872-2880` 的 `apiKey` 历史槽位。全仓库 `bamboonode` 引用：lib/scripts/test/package.json 共 **298 处**，`config.example.yml` 19 处，README 中英各 1 处。

**判定**：**不做**。移植等于给所有「config.yml 里没写 provider」的老用户换服务商（地址、key 字段、模型全变），是明确的行为破坏；与「本 fork 保留旧默认、只做增量」的适配边界冲突（`DECISIONS.md:39-41` 记录的边界）。除非拿到「api.bamboonode.dev 已停服/被要求下线」的证据再重估。

### L. 标签类（561320f / 4b4691d）（P2，成本 S）

- `561320f`：预设显示名 `system one` → `System One`（只改 `label`/`labelEn`）。本分支对应 `lib/providers.js:199-200`（`label: "system one"` / `labelEn: "system one"`），`test/providers.test.js:59` 断言小写；全仓库测试里 `system one` 出现 21 次（`test/client-ui.test.js`、`test/config-file.test.js`、`test/providers.test.js`），需逐条区分「断言 label」与「注释/其它文案」。成本 **S**，风险极低。
- `4b4691d`：会话标签「决策历史」→「决策」（只改 `conversation.view` 的 label，页面表头/配置开关/文档不变；英文沿用既有 `决策 → Decision`）。本分支落点：`lib/client.js:9357` `label: () => t("决策历史")`；词典 `"决策": "Decision"` 已存在于 `lib/client.js:340`，`"决策历史": "Decisions"` 在 `:358` 继续被表头使用。成本 **S**（1 行 + 1 条测试，含英文断言）。
- 注意：上游这两个 commit 的 DEC 编号（上游 DEC-072）与本仓库 DEC-072（百炼+TokenHub）撞号但内容无关，落地按 fork 新编号记录。

### 清单总表

| 主题 | 上游 commit | 判定 | 成本 | 硬依赖 | 优先级 |
|---|---|---|---|---|---|
| A 免费模型兜底 | 89f4875 + c9290b2 + 242a875 + adb1924 | 手写适配 | L | B（#attempt） | **P1** |
| B #attempt 抽取 | 9780303 | 随 A 做，不单独立项 | M | — | **P1**（前置） |
| C CDN 地址 | 3ca0ef3 | 先决策（数据源归属） | S | 联网验证 | P2 |
| D think_mode 拒收 | 19e1556（ce3b593 只取思路） | 手写适配（S） | S | — | **P1（小）** |
| E providers.json | 5e583b4 | 先决策，再做 | L | bailian/bamboonode 走法 | P2 |
| F OpenAI + wire 拆分 | 88076af / 1b2324f | 本轮不做 | L | E + 协议层 | P2 |
| G Google preset | 041a2c9 | 手写适配 | M | —（E 后降到 S–M） | P2 |
| H 端砚 + noul criteria | dcc37bc / 14e35ce | 手写适配（criteria 单独提交） | M | — | P2（推荐） |
| I TokenHub 补齐 | 785ef41 | 已具备 | 0 | — | 不做 |
| J model 级 capabilities | 6922956 | 本轮不做 | L | E + F + 905e2ee | P2（暂缓） |
| K 移除 bamboonode | 8bc61c6 | **不做** | XL | — | 不做 |
| L 标签 | 561320f / 4b4691d | 可顺手做 | S | — | P2 |

**建议批次**：批次 1（S，1 个提交/PR）：D + L（19e1556 适配、tab 重命名、label 大写）；批次 2（P1 主体）：B → A 的 4 个上游提交，分 3–4 个提交；批次 3：H（noul criteria 单独一个提交，端砚预设另一个）；批次 4（可选，需决策）：C、E，然后才轮到 F/G/J。

## ③ 需要队长决策的分歧点

1. **兜底功能是否现在做、UI 放哪**：上游把「免费模型兜底」放在「使用免费模型」开关正下方；本分支的免费模型入口已下沉成 provider 下拉里的 `server` 虚拟项（fork DEC-073，`lib/client.js:7831` 附近），没有独立的「使用免费模型」行。需要决定：兜底行放在 provider 下拉之后（连接方式组内），还是放进「高级」组；以及是否接受「开兜底 = 插件会提前取免费配置」这条新增后台网络行为（默认关闭可缓解）。
2. **免费通道的数据源归属（3ca0ef3）**：继续用本仓库自己运营的 `dsh.zuos.us/api/provider-config`（`site/wrangler.jsonc:30-46`，可轮换 key、可加 token 门禁），还是改上游静态 CDN `cdn.zuos.us/dsh-market/decision-config-free.json`（上游 DEC 记录当时还是 404 待部署）。这决定额度谁承担、key 怎么轮换；本任务无网络，无法验证 CDN 现状。
3. **5e583b4 的三条走法**：(a) 不做；(b) 只搬 `provider-presets.js` + `providers.json`（静态 8 家），bailian 保留代码特例、bamboonode 保留 `default:true`；(c) 全量数据化并设计 `baseUrlTemplate` 表达 bailian 动态地址。同时要明确**不跟** `8bc61c6` 的 bamboonode 移除（否则老用户默认服务商被换掉）。
4. **新预设的扩张边界**：端砚 / Google AI Studio / OpenAI Decisions / decisionmodels 四家要不要进本 fork 的内置清单。每加一家 = providers.js + index.js 三个 DEFAULTS + 三条 schema + client i18n + `test/providers.test.js:48-52` 的精确清单断言；本 fork 的卖点是「免费模型开箱即用」而不是「provider 数量」，建议本轮只考虑端砚（且它的 `criteria` 修复独立有收益）。
5. **`thinkModeSupport` 三态 vs 上游 `capabilities` 表**：本分支的 `supported/unknown/unsupported` 三态比上游 bool 多一个「未实测」语义，且 UI 已按三态实现。若将来做 E，是保留三态（把 `capabilities` 作为扩展位），还是迁到上游模型（boolean + 协议事实）？建议保留三态，但需队长确认，因为它会决定 E 的适配写法。
6. **上游 DEC 编号不能复用**：上游这 20 个提交带 DEC-071~074/081/083/089~093 等条目，其中多个与本仓库同号但内容完全不同（fork DEC-072=百炼+TokenHub、DEC-073=免费模型下沉、DEC-089~093=发布/同步记录）。落地时必须新开 fork 自己的编号并在文中括注「上游条目号」，否则 APPEND-ONLY 日志会出现同号两义（`DECISIONS.md:19-45` 已有同类说明）。
