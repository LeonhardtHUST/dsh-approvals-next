# TODO

> 本清单源自 2026-11-17 [发布后审计][审计]。本轮只读回查：npm `latest` 为 `1.17.0`；现用 `web` profile 磁盘已装的是本地构建 `1.17.0+ce7e261.261126102402`，其包内包含两项早期 P1 修复。新窗口 334 个调用的审计版本与已装构建一致，未验证最新仓库改动在线。见 [运行窗口回查](docs/audits/2026-11-29-todo-followup.md#现用-web-构建回查log-001--002--003)。11 月 17 日的 `1.16.4`/`1.16.5` 数字只保留为历史证据。

19:47 历史日志快照（非实时）：

- 线上 `1.16.3` 完整窗口 4 876 次调用，defer 4 868、实际 deny 6、实际 ask 2；相对 11:25Z（北京时间 19:25）基线新增 715 次去重调用，全部 defer，新增实际 deny/ask 为 0。
- npm `1.16.4` 于该快照时已是 latest，快照里 1.16.4 为 0 次（历史口径，不代表当前）。
- fallback 累计 55 次、失败 31 次；通信 `guard-not-registered` 128 次均为观察候选；reported-error 累计 91 条。

历史发布状态（2026-11-17 对官方 registry 的只读核对）：

- `1.16.5` 于 UTC `2026-11-17T13:44:20.226Z`（北京时间 21:44:20）发布，exact 与 latest 均为 `1.16.5`，`checkedAt` 为 `13:45:30.635Z`。最初 exact 查询一度 404，随后 packument 与 tarball 公开可用，属于传播延迟，不另登记问题。
- 发布源提交 `38f0d87019ab3b1ab275dc8faa8f39f7499a88db`；CI 入口 https://github.com/LeonhardtHUST/dsh-decision-engine/actions/runs/44095170847 通过，发布工作流 https://github.com/LeonhardtHUST/dsh-decision-engine/actions/runs/44095170831 通过（OIDC + `--provenance`）。发布前 CI 入口 `vp run verify` 为 1365/1365 并带接线检查，96/96 隔离安全情景通过，frozen install 与包校验通过。默认直接 `node --test` 的发现范围比 CI 入口多 1 项 helper，所以是 1366；Windows 临时目录清理 `EPERM` 仍登记为 LOG-009，没有修。
- 官方 tarball https://registry.npmjs.org/@leonhardthust/dsh-decision-engine/-/dsh-decision-engine-1.16.5.tgz 共 75 文件、1 548 036 B；44 个 lib 文件与 release 源码逐个核对后字节相同；`sha1 9ea127bde303ffb1fe3a3a75da27487f73e0a47b`，`integrity sha512-I65vc0DU48wLLIj66dKpsdwmaq7/1E3t6h6kp+EZbZfn/y0ai2CiQiND6Z0kBu55rWoMWfdA688IOEC2jT/vhA==`。
- SLSA 信封内容已匹配 repo/main、`.github/workflows/publish.yml`、commit 和 artifact digest；密码学签名验证没有执行，不能把信封内容匹配写成签名完全验真。

历史运行状态（2026-11-17 审计窗口，不代表当前）：

- 当时 profile 是旧 `1.16.4`；该窗口未安装、重启或 canary `1.16.5`。
- telemetry 从 UTC `2026-11-17T12:48:58.964Z`（北京时间 20:48）起出现 `pluginVersion=1.16.4`，这是旧包在本机的首条记录，保留为历史上下文；审查时统计约 776 条 telemetry、412 条日志，不作为最新完整计数。
- 该旧包没有 `lib/guard/fallback-capabilities.js`，lib 文件内容与仓库不同；`48d6f4b` 晚于该版本，所以旧包的运行记录不能证明本次 P1 修复上线。`1.16.5` 已含修复代码，安装与线上验证另行授权。

## 本轮进行中

- [ ] **DSH-UNIFIED 审批、依赖与运行验证（P1）**。2026-12-04 在隔离分支 `cloud-integration/20261204` 应用交接历史：DE `87883f5..00b89cd`（7 项，保留 `88dc392` 的同树审批边界），Notifier `17eaa49..4bf6451`（4 项，最终树与云端一致），另在 Notifier `62d4383` 限制子票长期授权。DE 全量 1687/1687、接线、隔离守卫 96 项与打包通过；Notifier 全量 2249/2249、独立投影 10/10 和隔离宿主冒烟通过。隔离 Chromium 与已安装 DSH rc.5 HTTP 分发器验证 320px、原文反馈、焦点/草稿保留及竞争结算，未部署现用 Profile。仅关闭云端切片传输与隔离验证。其后 Notifier `fd22f9f` 补旧版会话内降级（2250/2250，隔离浏览器验证新旧四组合），`678853f` 记录 CAP01–CAP04 部分覆盖。DE `d4c88ee`、`cff8b66`、`1766ba4` 分别交付 [Review](docs/design/review-v2-contracts.md)、[Provider 结算](docs/design/interaction-provider-v1.md) 与 [PreparedExecution 元数据](docs/design/execution-binding-v1.md) 首切片；独立复核、契约定向 22/22、全量 1709/1709、接线和 rc.5 隔离宿主管线均通过。原有审查离线回放 96 项、模型请求 0，不提供质量或成本结论。Provider 读面及镜像随后完成。**G1 契约设计门通过**：MP03 第二次独立综合审查固定 DE `2428a47` / Notifier `aeb3a6e`，未发现剩余契约阻断。首轮发现的终态分歧已修；GuardResult 停止映射、联合身份向量、反馈阶段及回执保留均已独立复核。固定基线 DE 1759/1759 与接线、Notifier 2254/2254 与发布结构检查通过。此后按计划进入 MP06/MP07/MP08：`ea29f32` 有效投影预算选择、`267dcaa` 固定对象范围取证、`e892d41` 词法嫌疑与绑定效果分级、`8c62aed` 委派授权来源链分类、`6027612` 深度一静态预取清单、`a0f53aa` 版本化稳定参数签名、`2a65ad6` 参考取址目的地准入策略、`e3f1adf` 环境变量投影与分类、`3339718` 守卫早退分支登记与静态校验、`a4b2759` 证据预算原子记账，均未接主链；DE 全量 1813/1813 与接线通过。另 `881f2e7` 增加 [云端交接可重复校验脚本](scripts/verify-cloud-handoff.mjs)：实测 DE 11 项中 identical 2 / diverged 5 / missing 0（差异项即保留本地同树审批边界的冲突解决），Notifier 4 项全部 identical，均退出码 0；注入不存在 SHA 时退出码 1。**注意**：`8c62aed` 的独立复核只取到窄探针（转发边不能取得 verified、空根 scope 不被回填、spawn 提权被交集拦下），因审查服务 `review-timeout` 与多次子代理无输出，改为拆成三个窄探针任务补审并通过：子层自带 user 事件引用抛 `invalid_authority_chain`、撤销只返回 `revoked` 且无 `scopeRefs` 键、epoch 失配只返回 `stale_epoch`、额外字段/重复会话/`observedAt` 递减/spawn 边缺引用四种畸形输入均抛 `invalid_authority_chain`。真实权限来源、持久故障注入、可信绑定及产品链集成留给后续门。实际运行配置/设备验收、主链整合和 Dependabot 远端启用仍待完成。

- [x] **GUARD-005 主会话审批页漏掉子智能体（P1）**：Web 已装 1.18.10 的审批页与后端都按原会话 ID 精确过滤，隔离票据复现主会话 0 条、子会话 1 条。修复在服务端核验树根、主会话汇总并标明发起者，批准或拒绝仍只作用于原子会话与原签名。验收：[守卫和审批路由回归](test/guard-consent-panel.test.js)与[页面回归](test/client-decisions-view.test.js)覆盖根/子会话授权隔离、同树可见、拒绝、取消/超时和重复提交；全量 1673/1673，接线检查通过。[已安装宿主流水线验收](scripts/verify-host-guard-pipeline.mjs)也通过：内存夹具在 `never` 下让根面板批准或拒绝等待中的子调用，只有获批调用进入模拟调度，外树请求和重复操作被拒。现用 `web` profile 已安装 `1.18.10+83908b9`（`application: applied`，前后端关键文件与提交一致）。ego browser 刷新后看到「Approvals」标签并打开隔离工作区的新会话，但该会话的页面快照被 `review-timeout` 拒绝，未完成真实票据操作；独立复核的路由预检亦因 `approval-wait-timeout` 未执行。重新验收时 ego browser 已打开主会话的 `Approvals` 并确认空态可读；实际派发的 `approval-smoke`（`dsh-opencode-go/deepseek-v4.1-flash/high`）在出工具调用前以 `QUOTA / Request quota exhausted` 结束（0 token），没有生成可操作的测试票据。独立复核预检返回 `TEAM_HOST_ROUTE_DENIED`：本会话 Host allowlist 不含 `openai-codex/gpt-6.1-sol`，未启动评审。后用 Host 允许的 `openai-codex/gpt-6.2-sol/medium` 单次 override 启动真实子会话，主审批页确认显示 `Subagent: approval-smoke-codex` 和操作按钮；旧版调用因等待超时未执行，仍有旧票。独立复核指出旧版 owner Fetch 无交互能力核验、子票的共享签名授权可被其它执行消费。加固版通过 Host `admit` 复验浏览器应答 Peer，子票只在原执行令牌/会话/签名下单次消费，不进 allowlist，不支持总是允许；超时、取消、卸载撤票。已装 `1.18.10+9c0d5de`（`application: applied`，Ego Browser 刷新后列表为空）；复核通过前两项边界并指出旧子会话常驻授权仍可走 allowlist 快路。后续补丁对子会话不读取旧授权、保留根会话行为和旧数据；卡片展示 workdir 覆盖/后台参数，卸载拒绝关联更正原候选审计。全量 1679/1679、接线和已安装 Host 的真实认证/dispatcher 加隔离工具体测试通过（浏览器身份通过，匿名与 API owner `[none|answer]` 被拒）；四档隔离 96/96。独立窄复核确认升级 P1 已关闭；另补 Host `rootOf` 核验（无子会话 header）的升级负例，与 header 分支定向 2/2。最终制品 `1.18.10+2e87999` 已由插件管理器安装到 `web`（`application: applied`，无安装警告）；全量 1680/1680。恢复隔离目录后，Ego Browser 触发子会话 `approval-final`，原始日志确认多次独立 Bash 请求的参数哈希一致，守卫分别记录不同票据过期且 `decided=none`，已回读的前两次均未执行；Ego 打开审批菜单项被回退审查拦截。最终版真实 Web 验收通过：Ego 在隔离主会话发起一次新请求，用户亲自点 `Approve this call`，宿主票据 `cjmx8btutm` 记录 `acknowledged / approve`；原子会话原始工具日志新增且仅新增一次 Bash（seq 66），参数 SHA-256 与历史请求一致；同一次调用回执（seq 69）`isError=false` 且 stdout 恰为 `DE_CHILD_APPROVAL_83908B9\n`。Ego 回读主审批页已清空。未代批、未自动重放。

- [x] **GUARD-004 插件审批重发被误判为宿主永不审批（P1）**：用户反馈 `session-a5e250a5` 在审批结束后把宿主 `never` 泛化为「所有重试都必定被拒」；该会话的本地日志读取被现用审查拦截，不作为已核实证据。代码确认原提示只在部分排队分支注入，原超时回执和待处理共用下一步。现以[运行时提示、调用绑定通知及恢复回执](docs/engineering/structured-approval-results.md#代理如何恢复插件审批)区分待审、超时和明确停止；新增 1–600 秒插件等待设置（默认 120）。修补直接卡迟答、Shell 目录与参数绑定、面板原调用/重试共用单次配额。验收：配置保存与回读、`never` 下两种插件通道重新请求、无跨会话或迟到授权、一次批准只消费一次、目录变化及取消的隔离用例；全量 1665/1665、接线和安装版宿主管线/提示组装通过；独立复核确认批准后、分发阶段换目录的阻断和面板取消优先均通过。已授权在现用 web profile 热加载 `1.18.9+20257ef.e2e`，由 Codex GPT‑5.6 Terra Low 在临时工作区完成 Web 验收：超时回执 `retry_once_to_request_approval`，用户要求后只重发一次且完整参数哈希一致；明确拒绝回执 `plugin-survey-rejected / stop`，该轮结束且未再调用。主线 `b1411d1` 的 [Publish npm](https://github.com/LeonhardtHUST/dsh-decision-engine/actions/runs/47084489363) 已通过，npm 官方 `latest=1.18.10`；官方注册表签名验证通过，发布来源信封匹配主线提交和 SHA‑512。官方 tarball 下载当时仍返回 404，故现用 web profile 安装 SHA‑512 与 npm 公布值完全相同的正式本地制品（无测试后缀）；宿主返回 `application: applied`，安装字节与仓库 `lib` 一致，Web 运行态回读 HTTP 200、守卫生效、等待 120 秒。
- [ ] **GUARD-003 审批超时被误报成「审批已取消」（P1）**：现场反馈（`session-8450d5c0`）一次 `team_routes` 调用耗时约 128 秒后返回 `review-cancelled`（「审查已取消」），但审批面板已无待办，实际是 120 秒等待预算用尽。根因在[面板问卷](lib/guard/consent.js)：`waitForPanelSurvey` 把自身 `AbortSignal.timeout` 到期、票据已过期、调用信号超时都返回 `cancelled`，[守卫](lib/guard/listener.js) 再映射成 `review-cancelled`，回执给出 `next:stop`。修复：新增 `timed-out`/`expired` 两档，先判自身 timeout 与 `exec.signal` 的 `TimeoutReason`/`*_TIMEOUT` 原因，再判 caller abort；面板与确认卡超时统一为 `approval-wait-timeout` deny，文案明确「不是用户拒绝或取消；可重新发起同一条调用」，回执 `next:await_plugin_consent`，`panelSettled=true` 防止二次询问且审计如实写 `consent=timed-out`。宿主原生审批路径不臆造超时：复核确认当前宿主期限只包 dispatch、审批阶段无超时原因，故已移除不可达的 `native-approval-timeout` 分支。证据：[新用例](test/guard-approval-timeout.test.js) 10/10（预算到期、票据过期、调用超时、迟到答案、真实面板路径、无超时原因对照）、全量 `vp run test` 1652/1652、`vp run verify:wiring`、`vp run verify:guard` 退出码 0；独立只读复核 PASS-with-findings，无 P0/P1 遗留。待发布/安装验证；未改现用 profile。

- [ ] **GUARD-002 审批卡展示先前模型意见（P1）**：用户要求审批卡带上先前的模型（决策模型 / 回退复核 LLM）输出，并要可读 UI 而不是糊一坨。新增[审批证据投影](lib/guard/consent-evidence.js)：只保留风险等级、置信度、三类概率、复核结论与一句**已公开投影**的理由；字符串脱敏去控制字符并限长，枚举走白名单，越界/坏值按「没有」处理，两边都没有可用意见时返回 `undefined` 让卡片回退原文案。队列条目携带 `modelAssessment`（JSON ≤ 2 KB），面板分「复核模型 + 结论徽标 → 理由引用 → 决策模型 + 风险/置信度 → 三类概率条 → 不可恢复 / 与任务一致 / 注入嫌疑」渲染，中英标签齐全。证据：证据投影 6 例、队列透传/不泄漏原始结构 2 例、面板中英渲染 3 例（含英文界面零中文、「没有模型意见时回退原文案」），全量 `vp run test` 1642/1642、`vp run verify:wiring`、`vp run verify:guard` 四档 24/24。**已随 `1.18.9` 发布**（npm `latest` 实测 `1.18.9`，官方 tarball `sha512-rZrm7F5US/DlRB6…HYgg==` 与本机 pack 一致、带 SLSA provenance），现用 `web` profile 已升级到 `1.18.9` 并在 GUI 关闭/重开插件事项（详情页 `v1.18.9`、开关 `aria-checked=true`、`/api/decision-engine/consent` 回读 `enabled:true`、线上 client bundle 已含 `模型意见/风险概率分布/注入嫌疑` 代码）。**真实 Web 里带模型意见的一次审批外观仍未验收**（需一条走模型判断的调用触发）。
- [ ] **GUARD-001 面板批准被显示成工具错误（P1）**：现场反馈每次审批后对话里都出现红色 `Error: ...`，文案还让人以为审批被直接拒绝。根因在[面板队列](lib/guard/consent-queue.js)与[守卫](lib/guard/listener.js)：宿主问卷只用来阻塞调用，问卷结束后守卫无视面板决定、一律返回 `deny` 让人重试，所以**批准也留下一条 `isError` 工具结果**。修复：`take` 后保留决定供守卫回读；已批准时用同一个决定继续执行本次调用（与宿主原生 `ask`→`allow` 一致），并消费面板写入的一次性配额（**不**沿用宿主卡片那条 120 秒 `recentConsent` 免问窗，否则一次点击会授权多次执行）；已拒绝才给拒绝；尚无决定时如实写「排队未批准（不是拒绝）」。独立复核另发现面板授权的配额键对非 shell 工具（MCP/`write`）永远对不上：面板 POST 从签名反推 `exec` 只在 `command:` 前缀下有效，已在[配额存储](lib/guard/session-allowlist.js) 支持按签名直接落盘、[面板路由](lib/index.js) 改用票据自带签名，并补真实 store 的一次性消费用例。证据：全量 `vp run test` 1631/1631、`vp run verify:wiring`、`vp run verify:guard` 四档 24/24、宿主真实管线脚本两种结局（ack 仍未批准且报错；面板批准后 `isError=false` 并实际调度 `write`）；独立只读复核结论 PASS-with-findings，无 P0/P1，指出的两项 P2 已修。**已发布并安装**：`1.18.8` 经 `publish.yml` 用 OIDC 发布到 npm，`latest` 已指向 `1.18.8`，官方 tarball 与本机 pack 的 `sha512-3YRlEw1uCqRV…MKJQ==` 字节一致、带 SLSA provenance；现用 `web` profile 已由插件管理器升级到 `1.18.8`（镜像 `npmmirror` 当时仍停在 `1.18.6`，故安装时显式指定 npmjs 官方 registry），并在 Web GUI 的插件页关闭再打开 Decision Engine（`v1.18.8`，开关 `aria-checked=true`），`/api/decision-engine/consent` 回读 `enabled:true`。**仍缺真实 Web 的一条完整批准链路验收**（需要一次真实被拦截调用＋面板点击）：不得以「插件已加载」代替。遗留提示：面板决定只在问卷 resolve 后读一次，因此 GUI 上仍应把「批准后必然原地生效」说成「批准后本次调用继续」，不要在批准后继续显示等待态。
- [ ] **结构化审批与 Token 效率 v3（P0）**：长期目标是减少正常开发操作误拦、提供可信短回执和模型用量证据，保持强制授权、原生 grant、取消和 observe。已随 `1.18.0` 合并发布并安装到现用 profile（`approval-efficiency-v3` 分支已并入 main）。[V1 契约与宿主能力预检](docs/engineering/structured-approval-results.md) 与[门禁说明](docs/engineering/token-efficiency-validation.md)记录已落地部分；独立复核、真实模型配对评测、并发合并（in-flight 未接线）与外部分发仍待办。重跑入口及证据边界见[门禁说明](docs/engineering/token-efficiency-validation.md)。
- [ ] **审批误拦：把字面文档识别为待审写入（P0）**：确认整段关键词扫描会把部分 here-doc 正文当作命令。[候选修复](lib/guard/shell-words.js) 只覆盖独立 Bash `cat` 字面写入，不能把同一命令链中的解释器或后续命令当数据；保持宿主权限和模型审查。独立复核、隔离候选包及真实部署状态分别报告，不因关闭当前策略就标记上线。
- [ ] **SRM-SP-01 增量（P0）**：steering 生效时本仓 `HEAD` 为 `fa485d30ef60b1e20334563e9f361ca76e557e32`，保留原工作树改动与定向 175/175 证据。WP-SP-DE/UI 依赖 SRM 的 Job/资源事实与原生 Sandbox 契约冻结；补协议兼容、无 evidence 降级、真实 UI 及 mandatory/deny/cache 原行为。见 [DEC-094](DECISIONS.md#dec-094-srm-sp-01运行时协同只接受独立事实2026-11-29待验)。候选 1.1 本地解析只接受未确认的只读运行时诊断，十条共享场景和既有状态定向 3/3；DE 预览界面双语展示 1.1 只读诊断，旧版/异常保留常规审查提示，i18n + 契约 21/21；独立复核确认无授权变化，发现 DE 配置回读失败和重开面板可能显示旧诊断；前者已在两条 GET 及 Cordis capability 保守降级：缺失、不可解析或协同值非布尔时停止发布、不查询对端，定向路由新版 2/2，扩大回归未获放行；折叠/切页现丢弃旧协同快照，重开立即读取，旧回调与禁用状态已在组件夹具验证 2/2。发布入口仍为 1.0，不改变 guard，未作真实浏览器验收。J01–J03 与 SP-G0–G4 未通过前不合并；不改现用 profile。

- [ ] **SRM 双仓协同（WP-00/01/08/09/11/12/13，P0）**：依据用户工作包接入可选资源证据。当前 DE 基线 `733d783d3aa1bb10619a555bb076764131ecc080`；`lib/guard/context.js` 与对应测试存在既有改动。本次保留原九个决策点、原强制审批、宿主拒绝和 observe 行为。G0 的 `0.2.2-rc.5` 隔离探针已有结果、独立复核仍未获放行。新增[只读状态服务](lib/srm-collaboration-status.js)，已接入 [状态路由](lib/index.js) 和[双语设置行](lib/client.js)。隔离定向状态/路由/i18n 30/30 通过，新增双语状态行用例 1/1 通过；已增加本端只读协同开关；隔离验证保存/回读、拒写非布尔输入、关闭后不再查询对端且不改变授权模式。切换请求只提交协同字段，不改 provider/guard；缺活动对端或协议不兼容时控件禁用，协议号可见；已接可见面板自动刷新，状态路由不触发模型配置下发、不会覆盖开关保存。相关 UI/路由/状态回归 175/175。未部署，未实现授权和审计。协议未冻结、未启用快捷路径。验收：双向缺失/禁用/晚注册/重载/版本不兼容矩阵，`vp run verify`、`vp run verify:guard`、独立权限回归及真实宿主强制拒绝对照。不得以仅 mock 的结果结项。


- 2026-11-29 [上游可合并性评估](docs/engineering/2026-11-27-upstream-sync/README.md)已更新到 `6e39fb5`，本轮已选择性手工适配 `think_mode`、经宿主解析器证实的移动路径范围缺口，以及设置页/会话页共框四档控件；详见 [本轮记录](docs/engineering/2026-11-29-settings-loading.md#第二阶段隔离-web-验收与上游落地)。匿名上报扩展不采纳，其余建议未改。
- 2026-11-27 上游差异评估（`ea2cd1b..upstream/main`，56 提交 / 136 文件）：结论与建议清单见 [评估汇总](docs/engineering/2026-11-27-upstream-sync/README.md)，分报告 [guard](docs/engineering/2026-11-27-upstream-sync/guard.md)、[features](docs/engineering/2026-11-27-upstream-sync/features.md)、[ui](docs/engineering/2026-11-27-upstream-sync/ui.md)。**没有高危漏修**：7 项上游提交在本分支已具备或不适用；1 处分类器合成样例差异（后续确认单行 `Move File: 源 → 目标` 不是本机宿主语法，真实缺口见上行）；P1 短名单 4–7 项（scope 箭头、think_mode 自洽、删 key 按钮、审核比例分段控件、慢调用报警、草稿派生收敛）。**未合并任何上游代码、未改业务代码、未升版/推送/发布**，批次落地待授权。
- 2026-11-24 选择性同步上游 2.0 功能（9c7f2e1 / 11134d8 / 2d1e8a0 / 0a04e86+600598b / ea2cd1b / 4bc9199），纳入清单、适配边界与验证见 [DECISIONS.md](DECISIONS.md) 的 DEC-091。当前**未升版**（`package.json` 仍 `1.17.0`）、**未推送**、**未发布**、**未安装本机 profile**；上游站点拆分（425b363）与 2.0 版本号（1b19db5 / 7d7f568）未跟进。待办：独立只读复核、提交与推送授权、是否升版/发布授权。本行与下面 1.16.5 阶段条目是两条独立工作线。
- 2026-11-24 新增只读 bash 命令契约（DEC-092）：本地可静态证明的只读命令直接交宿主、不再进入模型审查，消除 `approval=never` 下回退模型 20s 超时导致的误拒。已通过独立只读复核（140+ 构造命令未发现误放）；**未安装本机 profile**，线上生效仍需发布授权。剩余已知边界：命令参数里出现 `rm`/`sudo` 等裸词仍会被旧三正则先拦；`git status`/`git diff` 仍走模型审查。`lib/guard/readonly-shell.js` 的 `-s` 与 `-cN` 上限问题已在复核后修正。
- 本轮阶段 1 的 LOG-001 与 LOG-002 代码修复已完成，并通过独立只读验收。已提交 `48d6f4b`、`bf6295c`；随后以 `38f0d87` 发布 `1.16.5`，官方包核验通过。当时 profile 仍为旧 `1.16.4`；当前安装情况见页首，新的运行验收仍另行确认。
- LOG-001 已复核历史显式 `off` 失配在当前插件设置不再生效；不需要修改配置。
- LOG-002/003 已完成授权的隔离构建与宿主管线验收，未部署现用 profile。
- 下一步：LOG-004/005 按隔离验收结项；LOG-009 Windows 三轮通过；LOG-007 按用户选择以「证据不足、归因未知」结项。

## 待解决

- [ ] **WEB-003 会话审批角标与列表口径不一致（P1）**：现用安装版的标签轮询全局队列，但列表按会话筛选；隔离夹具复现 A 无待审、B 有两项。仓库候选移除全局角标，在页内显示本会话数量或空态，审批卡沿用宿主主题与宽度。验收：双会话切换、迟到回包、读取/提交失败回归，以及获授权更新后在真实 Web 中验证目标会话、宽窄视图和浅深主题。未更新现用 profile，未作线上结项。

- 11 月 17 日审计登记的 LOG 项已结项；独立的 SRM 双仓工作仍列在「本轮进行中」，不计入此批审计。

## 本轮已完成

- [x] **LOG-001 回退档位预检与历史配置失配**：预检的允许、拒绝和缺省行为有隔离回归；现用插件配置为沿用会话模型，保留的指定档位为 `low`，不再启用历史显式 `off` 失配组合。固定窗口 3 次回退完成，无不支持档位错误；未把这 3 次当 Codex 路由验证。见 [运行窗口回查](docs/audits/2026-11-29-todo-followup.md#现用-web-构建回查log-001--002--003)。
- [x] **LOG-002 非扩大请求与真正越级分开（隔离验收）**：分类回归通过；已安装包接入 DSH 实际管线后，更窄请求独立报无效参数，越级在 `never` 下拒绝、在 `ask` 下模拟拒绝，均不调度工具体。见 [宿主管线复验](docs/audits/2026-11-29-todo-followup.md#宿主管线复验)。
- [x] **LOG-003 目标构建核对与隔离 canary**：现用审计版本与磁盘一致；`94b8e26` 包在隔离 Web 加载，已停止实例；该包通过宿主管线的只读对照，两组无新增 deny/ask。现用 profile 未更新，不代表真实审批或生产部署验收。见 [宿主管线复验](docs/audits/2026-11-29-todo-followup.md#宿主管线复验)。
- [x] **LOG-004 裁决与宿主结果关联（隔离落盘验收）**：实际 writer 落盘回读确认两个插件裁决、两个匹配的宿主结果；模式/关联字段脱敏，统计不重复、不混非 authorize。宿主没有通用最终授权证据，保留 `unknown`，不以执行结局代替授权。见 [落盘回读](docs/audits/2026-11-29-todo-followup.md#宿主管线复验)。
- [x] **LOG-005 TRANSPORT 稳定归类与失败不缓存**：隔离回归覆盖 SDK、流迭代、终止帧；失败不放行、不缓存，恢复后同参重新裁决。保留日志中已找不到事故窗口，无法判断历史样本具体是网络、协议还是超时。见 [调查记录](docs/audits/2026-11-29-todo-followup.md#log-005-与下一批)。
- [x] **LOG-006 内部消息 root 目标被无关目录失败影响（仓库验收）**：`rootOf`、`resolveName` 与双方 Agent/Session ID 严格一致且非自指，并且服务来自 actor 作用域时，仅根目标跳过目录。不改变下游独立审批证明，非根、legacy 和身份不全保留原检查。原窗口的 128 条 observe 候选不是拦截，单条查询错误不能追认为 root。见 [本轮复核](docs/audits/2026-11-29-todo-followup.md)。
- [x] **LOG-007 工具参数与宿主访问错误归因（历史结项，原因未知）**：原记录中 `pdwsh` 是真实工具名，插件转交、结果报错，并非插件拒绝。现版真实目录 fixture 验证「未注册」和「受作用域限制」会同样缺席于执行查询。本机留存没有原窗口，按用户选择暂不追溯；不定性为拼写错误或宿主拒绝，也不改变任何权限。见 [留存复核](docs/audits/2026-11-29-todo-followup.md#log-007-原生会话留存复核)。
- [x] **LOG-008 缓存正向验证（隔离 fixture）**：同会话同参 119,999 ms、120,000 ms 命中，120,001 ms 重新裁决；命中保留原裁决来源、延迟不重复记账，失败不缓存。未作线上命中率推断。见 [本轮复核](docs/audits/2026-11-29-todo-followup.md)。
- [x] **LOG-009 Windows 并发清理稳定性**：改为可等待的有限重试，隔离测试启动请求；`05c70e3` 的 Windows Node 并发全量三轮各 1530/1530，无清理错误、跳过或离线拦截。见 [Windows 实测](docs/audits/2026-11-29-todo-followup.md#windows-并发验收进展)。
- [x] **WEB-001 P1 设置页保存竞态**：以最后一次成功的服务端回包作为写入基线。正反回拨、配置与决策点失败重试通过自动回归；隔离 Web 实测 `PUT true`、`PUT false` 均 200，独立 `GET /status` 回读 `false`。
- [x] **WEB-002 P1 设置页加载优化的真实浏览器验收**：隔离 DSH Web 用相同模板和测试数据各跑 5 次冷开/热开；初始插件请求从 4 到 3，冷开外壳与热开控件就绪更快，冷开控件就绪未测出提升；窄屏、折叠、手动获取、宿主主题标记和统计页通过。见 [实测记录](docs/engineering/2026-11-29-settings-loading.md#第二阶段隔离-web-验收与上游落地)。未安装到现用 profile。

- 纪律补齐：[AGENTS.md](AGENTS.md) 加入目标与 todo、现场证据、never 不填提权参数、失败止损、脏文件保护、独立只读验收、推送/发布/安装授权、usage 真实性；[docs/releasing.md](docs/releasing.md) 与 [docs/local-dev-link.md](docs/local-dev-link.md) 去掉无条件提权提示和危险还原指引。
- 审计刷新：固定 telemetry `11:47:17.406Z` 与捕获日志 `11:47:38.057Z` 两个截止，记录完整窗口、715 增量、fallback、通信、reported-error 和样本边界，见 [审计报告][审计]。
- 历史待办登记：当时 LOG-001 至 LOG-009 全部未解决，均带优先级、脱敏证据和验收条件。
- 阶段 1 修复与发布：LOG-001、LOG-002 代码修复通过独立只读验收，随 `1.16.5`（源提交 `38f0d87`）发布，官方 tarball、exact/latest 和 lib 字节一致性核验通过。

## 下次接手

以页首回查和「待解决」条目为准。历史 LOG-007 如取得有来源的旧资产再开；否则保留未知，不把执行报错或插件转交当成最终授权。

[审计]: docs/audits/2026-11-17-post-release-log-audit.md
[回退实现]: lib/guard/fallback.js
[工程方案]: docs/engineering/2026-11-17-audit-remediation-plan.md
