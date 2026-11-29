# 待办复核与首批验收（2026-11-29）

## 基线校准

- npm 官方 registry 的包 `latest` 返回 `1.17.0`；返回对象没有 `gitHead`，没有据此推断发布提交。工作树清单是 `1.17.0`，不是新发布。
- `dsh --version` 为 `0.2.2-rc.5`。`dsh plugin --profile web list @leonhardthust/dsh-decision-engine --depth 0` 显示磁盘已装 `1.17.0+ce7e261.261126102402`，其安装包含 `fallback-capabilities.js` 及无效非扩大权限分类；未读取当前运行进程、窗口或配置，不把磁盘版本写成已生效。11 月 17 日旧版 `1.16.4` 和 `1.16.5` 仍是历史证据，并非部署建议。

## LOG-006：不为已核验活跃树根查询无关的子代理目录

安装版宿主 `dsh-subagent` 的 `rootOf` 要求确切、活跃的调用者，返回经宿主注册的当前树根；`resolveName("lead")` 返回根 Agent ID。原路径在确定根 ID 后仍无条件查目录；即使最终条件允许根，目录抛错也会先中断。用虚构身份、会抛错的目录 stub 和真实 `buildTrustedContext` 覆盖这一形状，没有实际发消息。

[实现](../../lib/guard/context.js)仅在服务来源为 `preset` 或 `actor-host`，目标解析等于树根 Agent 与 Session 的 ID，发送者自己的 Agent 与 Session ID 也一致且不是自指、调用未取消时，跳过目录。保留旧宿主 `listDescendants` 能力前置条件、全局 guard 独立注册证明和宿主投递核验。别名解析失败、非根、legacy、身份不一致均未新增豁免；审计只在确实走直验时注明 `rootOf+resolveName` 证据。测试仍保留非根查询失败时实际拒绝的 fixture。

已通过独立源码复验；最终版离线测试由主流程执行。原始单条 `descendants-query-failed` 无法从历史脱敏摘要证明目标是根或认定为误拦截；128 条 observe 候选不是实际拦截。本次只关闭仓库修复/验收，不宣称上线。

## LOG-008：正向缓存验证

[新增 listener fixture](../../test/guard-cache-log008.test.js)在同会话同参用虚构工具和可控时钟跑真实 guard listener：首次使用回退模型，119,999 ms 和 120,000 ms 重复触发命中（主/回退模型调用计数不增加），120,001 ms 重新裁决。来源仍为 `fallback_model`，审计延迟从新裁决 11 ms 变为命中 `null`，不重复统计旧耗时；命中不延长 TTL。既有 [memo 测试](../../test/guard-memo.test.js)覆盖回退失败、无效响应、模型不可用、超时和取消不复用。只验证隔离 fixtures，不用现场零命中反推线上回归。

## LOG-004 / 007：执行结果关联及其边界

安装版 DSH `0.2.2-rc.5` 的工具管线在创建执行对象时铸造 token，结果观察者收到该执行身份和结果。`tools/result` 的 `isError` 仅表示工具报告的结局。审批的 `asked` 与 `decided` 另由宿主按请求 ID 写入会话；允许一次不等于实际调度成功。宿主在某些已知工具访问拒绝时还会在 `tools/pre-execute` 之前终止，此类执行没有本插件待关联审计，不能凭 `tools/result` 补造插件裁决。

[监听器](../../lib/guard/listener.js)由会话/调用字符串键改为执行 token（无 token 的旧宿主只认同一对象），再核对会话、调用和工具。重复结果只关联一次，缺会话不合并结果但会清理匹配的 review 状态。[新字段](../../lib/guard/audit.js) `auditPhase` 区分两种记录：`plugin_decision` 计插件裁决，`host_result` 是其结果补记，不能再计一个调用；两条共享随机的 `auditId`，即使宿主调用 ID 重复也能正确关联。另记 `effect.canonical` 的已知方向、`effect.workspaceRootCount`；不新增路径、命令、结果正文或执行 token。`hostFinalAction` 仍无完整可信来源，保持 `unknown`；非 authorize 不纳入这个分母。消费者应兼容没有 `auditPhase` 的历史记录。

LOG-007 历史 `pdwsh` 未见原工具注册或调用现场，不能改拼写、定性为未知工具或据此新增契约。原记录的 defer、EO error 与 `host-tool-access-denied` 只说明插件转交及查询未取得可执行定义，不能证明宿主最终因何拒绝。需要明确区分目录不存在、目录查询失败与权限过滤，以及是否在插件前终止；本轮未重放历史现场。

## LOG-005 与下一批

[原审计](2026-11-17-post-release-log-audit.md)只保存一次 `TRANSPORT` 及实际 deny，没有 stage/status/finish/root cause，无法追认网络、协议或超时。首批定向测试 54 项通过；第二批补了 SDK、流迭代和终止帧传入 `TRANSPORT` 的回归，并验证流失败不缓存、同参恢复后重新请求。只证明当前代码的稳定分类，不等于复现历史事故。保留 fail-closed。

LOG-009：探测 [测试 fixture](../../test/engine.test.js) 的清理改为有限异步重试、不吞错，Linux 定向 56/56。Windows Node 可运行，但解析当前工作树的 peer 依赖时返回 `permission denied`，没有运行 Windows 全量检查，不能确认历史 `EPERM` 已消失。部署、新配置和运行验收仍按对应待办另行确认。

验证：首批定向 68/68、全量 1523/1523；第二批定向 55/55、最终 `vp run verify` 1526/1526，接线和空白检查通过。上述两批未读取生产日志、凭据或回退配置，未改现用 profile，未执行真实高风险调用。

## 现用 Web 构建回查：LOG-001 / 002 / 003

本轮只读：监听 `127.0.0.1:3080` 的 Web 进程在北京时间 14:13:16 启动。使用 UTC `[2026-11-29T06:13:16, 06:24:25)` 固定窗口，读取已落盘的插件授权审计，按 `(session_id, call_id)` 去重，得 334 个调用。该窗口所有可关联授权记录的版本均为 `1.17.0+ce7e261.261126102402`，与 `dsh plugin --profile web list` 一致；审计没有 PID，二者是时间与版本的交叉核对，不逐条声称属于该 PID。

- 332 次插件转交、2 次 `fallback-model-deny`、0 次 ask；没有把宿主最终动作由 `unknown` 推定成成功。334 次的权限模式都是 `danger-full-access`、请求权限字段都是 `none`。它证明现装版本确实有审计活动，但不覆盖无效或非扩大请求，因此不关闭 LOG-002。
- 插件配置文件只提取四个回退标量并结构化输出：策略 `session`，保留的指定模型档位 `low`，旧 `codex-proxy` / `codex-auto-review` 不在这两格。指定模型档位不控制沿用会话模型时的推理档。窗口中有 3 次回退完成、0 次 `UNSUPPORTED_REASONING_EFFORT`，没有 `codex-auto-review` 样本；历史显式 `off` 失配当前不需改配置。显式档位不支持、支持及留空行为另有仓库回归覆盖，不据这 3 次运行证明 Codex 路由可用。
- 现用构建不是仓库新提交；本轮没有安装、重启、触发权限申请或主动执行高风险 canary。LOG-003 的现装版本核查完成；随后授权的隔离验收见下节。定向 `vp exec node --test` 四份档位/分类/回退/memo 测试 **63/63** 通过。没有采集凭据、输出原始审计行或修改运行设置。

### 授权的隔离包验收

由提交 `94b8e26` 打本地包，离线安装至临时 `DSH_HOME` 的 `canary` profile（Web 模板）；用独立回环端口启动，免费通道与插件守卫均关闭，不复制登录态或凭据。已安装包的 `auditId`、审计阶段与执行 token 关联标记可回读。按宿主正常启动 URL 获取临时 Cookie，仅访问该隔离实例的只读 `GET /api/decision-engine/status`，返回 200 并确认守卫、免费通道关闭。

从**该已安装包**直接导入分类器、强制策略与审计构造器，不走工具执行或审批通道：五组虚构权限输入符合预期（同级为普通写权限分类；更窄/非法为拒绝；真正扩大或有效模式未知不放行）。另验证结果补记沿用相同 `auditId`，执行成功不补造宿主授权。隔离实例已停止，端口不再监听。此验收覆盖加载、状态可读与已装产物的分类，**未验证真实模型、完整宿主审批路径或高风险工具执行**，也没把新构建部署到现用 `web`。

### 宿主管线复验

[隔离验收脚本](../../scripts/verify-host-guard-pipeline.mjs) 导入已安装 DSH 0.2.2-rc.5 的 `ToolExecutionPipeline` 与隔离 profile 已装包的监听器，实际运行 `prepare → dispatch（仅允许时）→ complete`；事件总线、工具注册表、工具体和审批后端是内存替身。7 个场景通过，独立复跑一致：

- `list_agents` 的只读替身在插件启用、禁用两组均成功，各只调度一次且零审批；启用时结果与裁决共享 `auditId`，`reported-success` 不被推定为 `allow`。
- 更窄权限返回 `DECISION_ENGINE_INVALID_PERMISSION_REQUEST`，真正扩大在 `never` 下返回 `DECISION_ENGINE_APPROVAL_DISABLED`；两者都不到审批后端或工具体。`ask` 只进入模拟审批，拒绝后不调度，审计记录审批结果 `rejected`。
- 未注册工具返回 `UNKNOWN_TOOL`；注入的宿主钩子前拒绝不产生插件裁决。该对照不追认历史 `pdwsh`，也不声称验证了真实权限过滤器。

与隔离 Web 加载/状态回读及固定运行窗口合并，满足 LOG-002/003 的隔离验收口径，不代表修改现用 profile 或验收真人审批、真实模型和生产部署。LOG-004 的统计回填与时间索引现在排除 `host_result`，独立保留历史格式和非 authorize 点位；此前直接在 Node 中导入隔离包完整入口缺宿主注入的 `@deepseek-ai/schemastery`。后续把[落盘验证](../../test/guard-audit-persistence.test.js)纳入仓库测试：隔离子进程从仓库依赖加载真实 `apply()`，让实际遥测 writer 落盘，父进程等待子进程退出后回读。两次虚构调用共四条记录，分别核对 `baseAction`、插件实际动作、当前/请求模式、共享 `auditId`、宿主结果和工作区根计数；路径、正文和结果中的标记均不在落盘内容，统计回填只得到两次裁决。未实际执行工具或调用模型；现用 profile 未验证新字段上线。

以原窗口只读复核当前保留的数据：现有 `telemetry.jsonl` 的原始窗口没有可关联行，新目录没有 11-17 日期分片，旧日志目录也不存在。LOG-005 以稳定分阶段归类与不缓存验收结项，不追认已不可见的事故原因；LOG-007 仍缺历史工具目录、宿主拒绝或原事件证据，不用现版 fixture 倒推历史。[补充对照](../../scripts/verify-host-guard-pipeline.mjs)用安装版 `ToolsService` 的真实 scope restriction：已注册工具经限制与从未注册的工具在 `executable()` 都返回 `undefined`，只有具备独立目录证据才能区分；没有执行这两类工具体。这进一步解释了为什么历史 `host-tool-access-denied` 不能单独定性。

### LOG-007 原生会话留存复核

按安装版 `dsh-base` 的 `session-persistence-jsonl` 配置定位本机原生会话根目录，只解析 Zstandard JSONL 第一行的 `type` 和 `createdAt`，没有扫描会话正文、参数、工具结果或凭据。可读 header **310/310**，最早 `2026-11-24T09:52:21.400Z`，没有会话的创建时间落在 `2026-11-17T11:47:18Z` 前；文件时间同样从 11 月 24 日起。与之前的插件日志复核一致：**当前已知本机留存没有覆盖事故窗口**。该结论不涉及其他机器、历史备份或外部导出。

若有旧备份，只需同一次调用的 UTC 时间、脱敏的会话/调用关联标识、工具名、宿主结构化错误码，以及当时该作用域的注册/准入证据（若有）。只有 `UNKNOWN_TOOL` 或 `host-tool-access-denied`、没有目录或权限证据时，仍不能区分未注册、被过滤或当步未准入。不需要导入备份、提供命令参数、凭据、会话正文或使用现用登录态。用户已选择暂不追溯，LOG-007 以「证据不足、原因未知」结项；这不是认定宿主拒绝或修复了历史调用，也不改变工具权限。

### Windows 并发验收进展

在独立同盘目录以 `git archive` 提供 `6f6592f`，缓存的纯 JS peer 依赖转为可读普通文件，不改原工作树/用户环境，以 native Windows Node v26.13.1、隔离 `DSH_HOME` 和离线守卫执行。定向 `engine` **56/56**、`server-provider-route` **12/12**，均零跳过和清理错误。默认并发首轮 **1526/1527**，零 `EPERM`/`ENOTEMPTY`/`EACCES`；唯一失败是路径测试无条件预期默认家目录，而实际正确使用了 runner 设置的隔离 `DSH_HOME`。已修正 fixture 同时断言默认及显式覆盖，Linux 带 `DSH_HOME` 定向 12/12。另有后台任务的离线拦截标记，未启动第 2、3 轮。Linux 复现后用调用栈确认两组未隔离行为：客户端/配置设计 fixture 运行启动状态刷新但未清理定时器；配置路由 fixture 在默认免费通道仍启用时读取状态。客户端测试改用本地启动状态桩并清理生命周期；仅在状态/模型路由 fixture 的隔离配置里关闭非被测免费通道。未改生产逻辑，也未放松离线守卫。修正后 Linux 以相同离线守卫执行已提交范围的全量用例 **1528/1528**，零跳过、零离线拦截；随后在新的同盘隔离目录用 `05c70e3` 重验，Windows Node v26.13.1 的 `engine` 56/56、`server-provider-route` 12/12、`home-paths` 12/12、审计持久化 1/1；默认发现和并发全量三轮各 **1530/1530**（18.208 / 12.548 / 10.723 秒），各轮退出 0、零跳过、零 `EPERM`/`ENOTEMPTY`/`EACCES` 和离线守卫标记。与 Linux 显式 `test/*.test.js` 的差额是 Node 默认发现额外计入的两个 helper。守卫原样保留，225 个归档追踪文件逐字节核对一致，不需要 Windows 登录态。
