# 结构化审批结果：V1 基础契约

本地 `DecisionResultV1`、调用者 `CallerDecisionReceiptV1`、审批模型 `ReviewerInput` 是三个独立投影。结果和理由不参与授权计算。当前切片冻结前两者和公开理由的构造接口，并把本地结果以加性字段接入插件裁决／已关联宿主结果的审计，以及设置开启时的会话明细；插件拒绝的回执出口已实现为默认关闭的实验；见[验证与启用门禁](token-efficiency-validation.md)。`ReviewerInput`、物理用量及缓存身份的整链冻结是后续门禁。

## 构造与接线边界

- [createDecisionResult](../../lib/guard/decision-result.js) 消费规范动作、可信模式和固定原因码。出口必须显式传 `returnedAction`：`defer_to_host` 是插件交回宿主，并非宿主批准；`cancel` 不等于 deny。模型意见是 `review.verdict`，不能反推插件动作。失败只保留白名单阶段、码、HTTP 状态和结束原因；不保留原始异常。
- `plugin_decision` 仅表达插件证据。`withDecisionHostResult` 保留原裁决，调用方校验 token（旧宿主同一执行对象）、session、call、tool 和原始参数摘要后才传 `identityMatched: true`。没有匹配就不生成关联结果。`execution_guard` 错配或缺审查使用新建的最小拒绝结果、`auditId=null`，不传旧调用事实。不要把执行守卫另计为第三审计阶段。
- `matched_host_event` 只能来自同会话、满足审查后顺序的匹配原生事件。原生拒绝的文案不归因给用户；无 actor 证据为 `unknown`。现有监听器没有可用的用户备注，`userReason` 为 `null`。`allowed-once`、`reported-success` 和 `reported-error` 都不支持推断 `host.finalAction`。
- [createCallerReceipt](../../lib/guard/caller-receipt.js) 只在实际动作已知时返回回执。审批策略/通道拒绝的 code 和真实策略 trigger 分层。observe 使用 `authorize-observe-defer-to-host`；候选 deny 不等于实际 deny。普通的回执只含受控字段，自由理由默认不投影；无匹配事件且出口不允许时不发送 `approval`。
- 恢复码：`stop`、`after_change`、`await_native_approval`、`not_applicable` 是本地重试状态；`stop`、`await_native_approval`、`await_plugin_consent`、`retry_once_to_request_approval`、`stop_until_approval_available`、`correct_request`、`check_review_service` 是可发送的下一步。无法容纳完整核心 JSON 时返回 `null`，由调用方保留原合法错误出口，不切断序列化文本。结果、回执和理由硬边界分别为 8 KiB、2 KiB、160 码点且 512 B。
- [projectPublicRationale](../../lib/guard/explanation.js) 在完整、已受流上限约束的模型理由上检查控制字符、标记、路径、URL、凭据形态和当次调用的已知敏感字面量，再检查大小。超限与敏感均整条省略。模式匹配不是泄露检测的完备保证，敏感字面量不落盘；自由理由不发送给调用模型。

## 代理如何恢复插件审批

- 生效模式下，[运行时提示](../../lib/guard/notices.js)跟在宿主原生审批策略之后，每轮重新组装，不替换宿主提示。`never` 禁止原生审批与请求沙箱提权，不等于关闭 Decision Engine 自己的人工确认。硬拒绝和不可用仍应停止，以真实的最新调用结果为准。
- 审批面板为正在等待的原调用提供处理入口。宿主认证的浏览器所有者可以在原会话、同树主会话或 Notifier 首页结算实时票据；API 所有者不能使用人工审批面。子票只能作用于原调用，不能保存长期规则。用户点击会结算对应票据，原调用重新验证参数、工作目录和当前策略后交回宿主流程。旧版的 `plugin-consent-required` / `await_plugin_consent` 仍可在历史记录中出现。
- `approval-wait-timeout` / `retry_once_to_request_approval` 表示等待已结束，工具未执行。只有用户明确要求重发时才原样重试一次，走一轮新的审批。当前面板票据随原调用等待结束而结算。超时或调用方取消会移除卡片，旧编号无法再提交决定。历史版独立票据与兼容 `add()` 条目按自身 TTL 管理，历史等待超时记录本身无法确认票据已移除。明确拒绝、取消和超时是不同结果。
- 直接确认卡将自由文本送入调用方的下一步收件箱。仅文本会结束旧调用并要求修改。面板票据按实际尝试独立分配，取消、到期、卸载后停止接受决定。一次批准只供该调用接续，按原范围保存的会话规则供后续调用匹配。
- 新会话规则的签名对 JSON 对象键排序，保留数组顺序、命令原文、已核实的工作目录和全部执行字段。旧规则按原签名和有效期读取。安全软审查的询问分支可兑现匹配规则，明确拒绝和审查失败仍按原策略处理。
- Shell 授权签名绑定完整原始参数及宿主 `workingDirectory.ensure()` 验证的当前基准目录；批准后重查，单调执行守卫在分发前再核对宿主声明的目录和原始参数。不折叠命令空白，不忽略 `workdir`，不以初始会话目录代替有效目录。拿不到执行期核对能力则不走插件 Shell 授权；历史仅按规范化命令记下的授权需重新确认。分发时在本次执行的异步作用域内核对 `working-directory/access` 实际交给 Bash/Pwsh 的目录；如果宿主在准备阶段之后恢复或切换目录，阻断工具执行。不修改工具入参，不替代宿主对最终路径和沙箱的检查。
- `guardConsentTimeoutSeconds`（设置 → 守卫行为 → 插件审批等待时间）默认 120，范围为 1–600 整数秒。它用于新进入插件等待的调用。实时面板票据的 `expiresAt` 取创建时刻加上等待时长与面板 TTL 中较短者，默认面板 TTL 上限为 10 分钟。兼容 `add()` 条目继续沿用独立 TTL。原生审批与模型审查各自使用所属的等待预算。

## 安装版宿主预检：DSH / dsh-tools 0.2.2-rc.5

[实际宿主管线验证](../../scripts/verify-host-guard-pipeline.mjs) 的十个隔离场景和注册表对照通过（内存工具与审批替身）。以下判断来自该版 `ToolExecutionPipeline.prepare/complete`、`BatchSettlement.commit` 源码检查，不等于捕获了实际适配器入参：

| 现有出口 | 已确认能力与约束 |
|---|---|
| 插件 deny / 执行守卫 deny | `reason` 进入错误内容；`error.info` 独立记到 Session 事件，不传给 `createToolResultMessage`。保留已有 info 机器字段。若最终适配器捕获通过，可用 `formatCallerDenial` 生成单语固定摘要和单一 `DecisionReceiptV1: {…}` 行。每次从结果投影重新生成，不拼接已有 reason。 |
| ask | `reason` / `displayReason` 进入审批请求；不为回执添加消息。审批后原生拒绝由宿主生成，不能当成插件解释。 |
| cancel | 宿主生成原有中止结果，不承载插件自定义回执。 |
| delegate / observe | 保持走 host next，不为投影附加消息。 |
| 宿主提前拒绝 | 某些 `final-result` 路径跳过 `post-execute`；保留原生行为，不声明全覆盖、不修改宿主程序。 |

已捕获真实宿主 `tool/result.message` 三种分支，并用实际 `LlmRuntime` 和无网络捕获适配器确认入口消息保持完整。AgentLoop 重放及实际现用 profile 仍待验。默认未开启回执发送或新模型提示词。
