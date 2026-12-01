# 审批 v3：隔离验证与启用门禁

## 范围和结果口径

起始源 SHA：`fa485d30ef60b1e20334563e9f361ca76e557e32`（1.17.1）。此分支从该 SHA 单独派生，不包含主工作树的未提交改动。保持原九点默认值、原生审批、强制规则和截止时间，不使用现用 profile 做试验。包版本未提升，不是发布产物。

- **P0 仓库实现**：字面文档误拒、加性结构化审计、审批参数尾部恢复、无效授权回答不进 exact cache、热禁用与旧代次隔离、物理请求采样。字面 Bash `cat` 仍是待审写入，不能据此证明解释器代码、组合命令或写入权限安全。
- **宿主证据**：[真实安装版管线探针](../../scripts/verify-host-guard-pipeline.mjs)在 `dsh-tools` 0.2.2-rc.5 用内存工具和审批后端驱动真实 `prepare/dispatch/complete` 与 `executeToolBatch`。插件 deny 的固定回执进入宿主 `tool/result.message.content`，旧错误字段仍在 `error`；原生拒绝和成功工具结果没有插件回执。真实安装版 `LlmRuntime` 驱动捕获适配器，三种分支在适配器入口保持完整；夹具直接把上述宿主消息喂给 runtime，尚未验证现用 AgentLoop 的会话重放或生产适配器，T30 整链待部署验收。
- **默认开启**：`guardCallerReceipt`、`guardReviewActionV2`（普通回退模型请求 `{action, 可选一句公开理由}`，`codex-auto-review` 仍走自己的 outcome 协议）。其余实验开关 `routeSameEventReuse`、`dedupePointEvidence` 默认 `false`，`in-flight` 未接线。三个新开关都可用配置接口关闭。Guardian 继续使用 exact 模型 ID 和原提示，解析后的可公开拒绝理由只入本地。四问 v3 与分层 wire 投影仅用于离线实验；[in-flight 评分共享原语](../../lib/in-flight.js)未接入 live，不共享 grant、执行、审计或批准。开关不是权限授权接口。

## 本机安装与激活状态（2026-11-30）

已用 `scripts/install-dev.mjs --profile web` 把本分支打包安装到现用 web profile：版本 `1.17.1+e5e3cf8.261130140135`，profile `node_modules` 内 `lib` 树哈希与仓库一致，`dsh.profile.bundles` 仍含该包；对**已安装** listener 重跑宿主管线与[七项优化门禁](../../scripts/verify-optimization-gates.mjs)均通过。安装前整目录备份在 `/tmp/dsh-approval-backup-1796047289/`（含 `profile-package.json`）。

**插件管理页的禁用→启用会重新加载模块（2026-11-30 实测）**：用户手动切换后，运行进程立刻接受只在最新构建里存在的配置键，拒绝文案也变成新格式，证明该路径能热加载 `lib`。此前记录的「运行进程仍是旧构建」只适用于没有执行这一步的时候。

**旧构建时的记录**：安装后写入的守卫遥测 `pluginVersion` 曾为 `1.17.1`，说明 DSH web 进程没有热重载插件模块；同一进程里的插件 HTTP 路由（`/api/decision-engine/*`）与插件管理页列表均在 5 秒内无响应，因此界面里的「禁用→启用」也无法完成。已按同一配置文件完成等效操作并回读：`enabled` 先 `false` 后 `true`，`pointAuthorize` 由 `observe` 改为 `enforce`。**要让新构建生效必须重启 DSH web 进程**；重启前不要据上述配置变化宣称修复已在线上生效。

## 真实运行观察（2026-11-30，安装版 + 现用路由）

重启后运行进程版本为 `1.17.1+e5e3cf8.261130140135`，守卫遥测与用量账都带新字段。统计到一个工作窗口内的真实模型调用：

- 物理请求 216 次（主分类 213、回退 3）；215 次正常结束，1 次回退超时 19,998 ms。
- API 报数输入 token 合计 198,562（均值约 920/次）；输出 token 缺失 214 次、输入缺失 1 次——决策端点不返回 output，因此**输出侧只有未知，没有换算成 0**。
- 裁决分布：本地安全快路径 17、主模型低风险放行 15、档位放行 6、只读契约放行 4、策略拒绝 1（我故意触发的破坏性探针）。没有观察到误拦正常读写/测试命令的样本。

调用者侧回执已在线生效：策略拒绝返回固定双语原因 + 单行 `DecisionReceiptV1`（`code`、`trigger`、`next`）；此前被拦的复合写命令在新构建下正常放行。

**这些是单窗口、单路由的小样本**，只能说明链路和计量真实可用，不能当作质量结论；误拒率、held-out 与配对实验仍未跑。

## 重跑

```bash
vp install --frozen-lockfile
vp run verify
vp exec node scripts/verify-guard-scenarios.mjs "$isolated_output/guard"
vp exec node scripts/eval-guard-review.mjs --dry-run
vp exec node scripts/eval-guard-review.mjs --offline --output "$isolated_output/approval-offline.json"
vp exec node scripts/verify-host-guard-pipeline.mjs "$installed_dsh_tools_pipeline" "$candidate_listener"
vp exec node scripts/verify-optimization-gates.mjs "$installed_plugin_dir"
```

离线评估见[四臂评测器](../../scripts/eval-guard-review.mjs)。`--help`、`--manifest`、`--dry-run`、`--offline` 均不发请求；`--output` 只创建新文件。96 条虚构工作负载按场景族分离（64 开发 / 32 held-out），A/B 使用重建的旧预览，C/D 使用分层输入；新旧题目绑定真实字段名。相同固定软裁决只验政策和投影，和独立的 96 项工具情景回放不是同一套口径。大致字节比对不能代替 tokenizer、实际 API usage 或完成率；模型样本数是 0，不报告准确性变化或 Token 节省。

真实试验另需已授权测试路由、预算和最终宿主适配器捕获。在同一有效分母分开主模型、回退、实际插件动作和宿主审批；已知严重样本不允许新增误放、held-out 误拒与额外 ask 不得增加、协议完成率不得下降。p95 超过基线 1.05 倍或有效样本不足时保持默认关闭。生成/理解回执的同任务轮数、重复请求和总用量单独评价。

## 计量、兼容和已知缺口

[尝试账](../../lib/usage.js)在实际 fetch/消费流边界分配 `attemptId`，`requestRefs` / `logicalDecisionId` 只作关联。端点切换、重试是不同物理请求，主／回退同一次审批共用逻辑 ID，`host_result` 不增加决策数。API 报数（含真实零）、未知以及计入总量的 input/output 分开；cache/reasoning 是子项，不再次加总。断言按 `dispatchedAt` 左闭右开；本地 SDK/HTTP 交付尝试不证明服务端已收到或已计费。不补造用量。已经丢弃的端点候选响应体没有报数证据，仍记未知。

新账单独存储；统计界面物理计量不可与旧逻辑统计相加。已知失败报数、不重复累计、旧格式回填保留标记由[用量用例](../../test/usage-accounting.test.js)覆盖。摘要最多扫描尾部 16 MiB，截断、写入异常、排队和坏行独立报告。硬退出前未落盘、旧版本无账、服务端隐藏重试及未提供 usage 的计量只有下界；崩溃生命周期与完整混合历史对账仍未关闭。翻译、检索、续轮、委派、压缩的流量和选模工具 schema 曝光未完成端到端量化，不从默认 off 推算收益。

## 独立审查与回滚

当前工具层没有可同时核验并显式派发 `provider/model/effort` 的 worker 路径；现用 `dsh-opencode-go` 查询为 0.4.9，与计划审计的 0.5.2 不符。D01–D03、D06–D07 不报通过；没有启动盲派发、付费对照或假造成本。设定实际派发预算和独立 worker 后，按确切交付 SHA 审查安全、并发、旧记录和展示；本地实现者验证不是独立签字。

需要回滚实验时将各项可选开关设回 `false`；停用新模块可以按签名提交分段回退，旧审计钩子和错误码兼容保留。禁止为了避免误报而全局取消审查、对全部 here-doc 放行或自动重放已拒绝命令。

## 版本戳在热重载后过期（已修）

`plugin-meta.js` 原来在模块首次加载时把版本读成常量；宿主做插件热重载时会复用这个已缓存的模块，于是遥测里的 `pluginVersion` 一直停在重载前的值——按遥测核对「新版是否在跑」会得出错误结论。现在按 `package.json` 的 mtime 记忆化读取，热重载后新记录立即带上新版本。回归见 `test/plugin-meta.test.js`。

## 插件自有确认卡片（`guardConsentSurvey`）

宿主原生审批被关掉（`approvalPolicy=never`）并不等于用户不能授权：宿主本身提供 `ctx.userQuestions`（UI 承载的提问服务），插件可以自己发起一张**审批语义**的确认卡片。实现见 `lib/guard/consent.js`：

- 只在「强制规则要求批准、但原生审批策略为 never 或通道不可用」时触发；模型拒绝、审查失败、超时**不**走这条路，避免把安全结论变成可绕过的同意书。
- 卡片由插件服务端生成，展示工具、真实参数预览、工作目录、沙箱、触发规则与原因；选项固定为「批准本次调用 / 拒绝本次调用」，声明 `intent.kind = "approval"`，宿主据此渲染成审批形态。
- 回答从宿主 UI 回传，**不经过聊天文本**；批准只对本次调用生效（不落库、不做长期放行），审计记录 `consent: approved|rejected|unavailable`。批准后仍交宿主沙箱执行，不产生额外权限。
- 拿不到提问服务、用户取消、回答形状不符一律按不可用处理，退回原来的 deny；不把「没问成」当成放行。
- 默认开启，可用 `guardConsentSurvey: false` 关闭。
- 卡片第三个选项「本会话总是允许」写入**会话级白名单**：键是「工具 + 归一化参数签名」（shell 用命令文本、其它工具用参数哈希），**不含任何上下文**，因此摘要压缩、上下文膨胀或换措辞都不会让旧批准失效。白名单只对 `requires_approval` 生效，宿主硬拒绝、无效权限请求、模型拒绝都不受影响；命中后仍走宿主沙箱与执行守卫。条目默认 30 天过期，可在设置页/接口按条或按会话删除（`GET|DELETE /api/decision-engine/allowlist`）。

这条路径替代的正是「让用户去改审批策略、再重试」的来回：用户在一次卡片里决定，执行继续或停止。回归见 `test/guard-consent-survey.test.js`。

## 最新用户原话与模型拒绝的升级

- **审查证据补全**：`buildTrustedContext` 现在同时取第一条目标与**最新一条宿主归属的用户消息**（`latestUserInstruction` + `seq`），并在投影里标注 `host-attributed-text-not-a-grant`。这是填补“审查模型只看到会话第一条目标、看不到用户刚说的授权”的缺口；文本仍是证据，不是 grant，不参与授权运算。
- **模型拒绝可升级到用户**：`guardConsentEscalation`（默认开）让模型给出的拒绝（`fallback-model-deny`、`model-material-risk`、`model-injection-suspect`、`model-irreversible-unrelated`、`tolerance-deny`）弹出确认卡片，由用户决定这一次是否放行；选“本会话总是允许”同时写入会话白名单。宿主硬约束（工具未授权、无效权限请求）、审查失败与超时、取消**不会**升级——那些不是“模型意见”，不该由一次点击覆盖。

## 面板 API 热重载闪断的根因与修复

宿主 `dsh-client-connection` 的 `registerFetchRoute(owner, route)` 把注册包在 `owner.effect(...)` 里，注册表以**路径**为键，销毁时 `fetchRoutes.delete(path)`。热重载顺序是「新实例先注册 → 旧实例后销毁」，旧实例的清理会删掉**新实例刚注册的同名路径**，于是守卫照常工作、但 `/api/decision-engine/*` 间歇 404（`status`/`config`/`allowlist` 都在内），界面和配置接口随之失效。

插件侧修复：注册改为幂等 + 看门狗（挂载后 0.5/2/6/15 秒各试一次，之后每 30 秒一次；重复注册只会抛「already registered」并被吞掉），因此被旧实例误删的路径会在一个周期内自动恢复。这是宿主生命周期问题的兜底，不是根治；根治需要宿主把销毁改为按注册身份而不是按路径删除。

## 2026-12-01 续修：面板 API 404 的另一半原因

看门狗修好之后仍有 404，继续查宿主源码找到两个独立原因：

1. **新路由缺字段**：`registerFetchRoute` 要求 exact route 声明非空的 `methods`，已有路由还带 `requestBody: "buffered"`。新增的 `/api/decision-engine/allowlist` 一开始两样都没有，注册直接抛错（被我们的 catch 吞掉），于是只有它 404；补上后 200。
2. **仍可能被旧实例误删**：`registerFetchRoute` 的销毁按路径 `delete`，热重载顺序（新先注册、旧后销毁）会删掉新注册，所以保留幂等注册 + 30 秒看门狗兜底。

验证（现网实例，观察模式）：`/status`、`/allowlist` 均为 200；未带会话凭据时返回 401（证明路由在位而非缺失）；遥测版本戳为 `1.17.1+b77b1be`，与安装包一致。

## 确认卡片的三处健壮性

- 卡片被取消/不可用**不再把工具调用变成 abort**：保留原拒绝与理由，调用者能看到为什么没执行。
- 宿主代理不是注册表里的精确存活实例（`CALLER_NOT_LIVE`）时，自动退回不带 agent 的作用域请求再问一次。
- 「本会话总是允许」写入会话白名单，命中后不询问、不调模型，仍受宿主沙箱与执行守卫约束。
