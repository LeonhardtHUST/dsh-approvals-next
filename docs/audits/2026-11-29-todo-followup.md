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

## LOG-005 与下一批

[原审计](2026-11-17-post-release-log-audit.md)只保存一次 `TRANSPORT` 及实际 deny，没有 stage/status/finish/root cause，无法追认网络、协议或超时。定向测试 54 项通过，能区分宿主 SDK/流阶段与插件本地 deadline/解析/协议失败；未复现该历史样本，也未新增同名 mock 覆盖。保留待办与 fail-closed。

下一步先做 LOG-004：当前 [审计构造器](../../lib/guard/audit.js)已写出 `permission.requestedMode`，但 [监听器](../../lib/guard/listener.js)结果侧只传审批结果和工具结果，没有 `hostFinalAction` 的可信生产者；必须先核对宿主事件契约，不能把执行报错、审批允许或插件 defer 合成一次宿主裁决。LOG-007 可复用关联链。LOG-009 需要 Windows 并发测试，运行配置、部署及重启另行授权。

验证：最终定向用例 68/68，全量 `vp run verify` 1523/1523、接线和空白检查通过。未读取生产日志、凭据或回退配置，未改现用 profile，未执行真实高风险调用。
