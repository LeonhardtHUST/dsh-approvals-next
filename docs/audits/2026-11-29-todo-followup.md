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

验证：首批定向 68/68、全量 1523/1523；第二批定向 55/55、最终 `vp run verify` 1526/1526，接线和空白检查通过。未读取生产日志、凭据或回退配置，未改现用 profile，未执行真实高风险调用。
