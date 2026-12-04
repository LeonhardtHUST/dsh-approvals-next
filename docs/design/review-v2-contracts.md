# Review v2：MP02 首切片（A1）

基线：候选云端集成 HEAD `00b89cd`；计划 `DSH-UNIFIED-20261204` v1.0 第 5/6/7/9 节，兼取第 8 节预算边界。manifest MP02 要求三契约、兼容、恢复；本切片**不等于完整 MP02 或 G1**，须由独立 S1 审查。未接入生产，未修改 Host、架构、现有协议或依赖。

## 版本和 API

纯 ES module [review-v2.js](<../../lib/guard/contracts/review-v2.js>) 无 IO、无时钟、无授权副作用。`validateReviewRequest`、`validateReviewStep(value, request)`、`validateReviewFailure` 校验并返回输入，不修改、不冻结调用者对象；调用者须自行隔离可变对象。`encodeReviewRequest`、`decodeReviewRequest`、`decodeReviewStep` 提供严格 JSON codec，错误仅含固定 code，不回显输入。decoder 仅接收原始 string，不调用对象字符串转换。对象必须为普通 JSON 数据，无 accessor/cycle/额外键；数组必须连续拥有全部真实索引且无额外键，不接受洞。未知版本拒绝，不猜测迁移。

输入固定 `schemaVersion=review.v2`；输出独立 `schemaVersion=review-step-v1`。现有 System One、action-v1/v2、exact guardian 保持原解析器，不自动获得新协议能力。此模块未注册任何路由。

## 冻结字段

字段权威清单是模块的显式 schema；所有键必填。无信息时用空数组及明确 unknown/partial，不省略关键约束。

* identity：hostInstance/root/session/actor/toolCallId/attemptGeneration/tool/schemaVersion/rawArgumentsDigest/cwdRef/receiptNonce。action 同时携带原参数引用和摘要，摘要必须相等；不在本模块计算摘要。
* authority：principal/userEventRefs/watermark/rootGoalRef/constraintRefs/delegationEdges/authorizationRefs/revocationRefs/scope/authorityEpoch/coverage/provenance。scope 是外部验证的 refs，委派边包含 parent/child/activationRef/scope；不从普通转发推导授权。
* action：入口、参数、重定向、管道、依赖的 refs、parserVersion、unknown；保留原语义，不执行解析或脚本。
* transcript：projectionVersion/watermark/messages/selected/omitted/truncated/coverage。每个消息有源 id、宿主 role、sourceRef、order、toolGroupRef、授权锚点及摘要来源。selected 与消息 ID 集合必须相等且唯一；`toolGroupRef=none` 表示非工具交换（首切片约定）。工具成组、投影替换和水位真实性由后续可信投影器保证。
* evidence：id/claimKind/subject/producer/sourceRef/observedAt/version/availability/completeness/sensitivity/bindingLevel/coverage/provenance。availability 为 available/blocked/unavailable；bindingLevel 为 atomic_snapshot/revalidated/unbound；仅 public/redacted 数据允许进入此模型边界。
* provenance 三轴独立：origin=verified/unverified；content、scope=verified/unverified/unknown。coverage 含 status=complete/partial/unknown、covered/missing refs；complete 时 missing 必须为空，其余不额外推断。**合法字段不代表声明真实**；文件文本存在不能证明文本断言为真，verified origin 不推导 verified scope。codec 不签发可信标签。
* capabilities：hostState、evidenceQueryKinds、outputProtocols，仅为已观测声明。不得把模型自报值视为 Host 能力。

## 预算与建议

budget 包含单调时钟域的 reviewDeadline；消息数 maxMessages；configuredTokens/modelTokens/outputReserve/protocolOverhead/usedTokens/tokenMethod；serializedBytes/maxBytes；maxRounds/maxQueriesPerRound/maxAttempts。数值为非负安全整数，无产品默认值。校验消息唯一 ID 数量和 token/字节声明：`usedTokens <= min(configuredTokens, modelTokens-outputReserve-protocolOverhead)`。tokenMethod 必须说明 tokenizer 或 conservative_estimate。

serializedBytes 和 usedTokens 必须由可信序列化器对**完整模型请求**（含核心、证据、工具 schema、包装及运行时消息）计算，不是本 JSON 的文件长度。codec 不估算 token、不验证统计真实性、不推进计数、不判断当前时间、不执行重试。后续 runtime 必须累计取证、物理尝试并在发出前重新核算；核心超限输出 context_insufficient，不能静默裁剪授权约束。

步骤严格保持计划三种闭合联合：request_evidence（非空 queries，受声明查询种类、每轮配额及 maxRounds 非零约束）、recommend（permit/restrict、非空 reasonCodes、evidenceRefs）、abstain（非空 missing/reasonCodes）。kind 必须是自有 string 且精确命中三种 schema，不从原型成员查找。模型输出不接受 referenceSource 等 provenance 字段；未来可信适配器的来源记录必须在模型 payload 之外维护。引用必须指向本 request 内 available evidence。引用存在不证明支持结论，覆盖/对象适用性由后续 verifier 实现。

`permit` 只是建议；不输出 allow/grant、不消费 nonce、不覆盖权限、不执行工具。request_evidence 仅供未来私有循环，不是 Host guard 返回值。最终政策、授权链交集、epoch、绑定、原生许可、取消/迟到结果、一次性消费全部仍须最终 verifier/Host 保证。

## 失败和兼容边界

失败状态独立：context_insufficient、evidence_insufficient、binding_insufficient、known_danger、policy_denied、approval_unavailable、host_state_unavailable、timeout、cancelled、unavailable、invalid_output。保留原因，不把缺证统计为危险。schema 失败使用 INVALID_JSON/INVALID_SCHEMA；关联、重复、容量、引用和能力错误分别为 IDENTITY_MISMATCH/DUPLICATE_ID/CONTEXT_INSUFFICIENT/UNKNOWN_EVIDENCE/CAPABILITY_UNAVAILABLE。

reviewDeadline 不等于 consentExpiry 或 commitValidationDeadline。本切片不实现状态机、人工票据、持久恢复或实际 commit。另有 [GuardResult 停止映射](../../lib/guard/contracts/guard-result-v1.js) 与[合成向量](../../test/fixtures/contracts/guard-result-v1.json)：由可信代码分类已终结且不继续执行的原因，分别返回 deny 或 cancel 与限定的恢复提示。提示是给上层展示的枚举，不是自动重试、重发、批准或刷新动作；`timeout` 在此仅指已终结的当前执行尝试，不含可以转人工的审查阶段到期。回执或反馈不可核实只建议查状态，不建议重新执行。`ask`、`defer_to_host` 仍由统一 validator 单独决定，模型建议不直接参与该映射。无生产/在线模型/真实 Host 证据；未验证预算真实性、来源签名、scope 交集、binding 原子性和完整运行时门禁。不能作为 G1 放行依据。

## MP06：有效投影预算首切片

[试选器](../../lib/guard/context-v2/projection.js) 接受未来可信 adapter 提供的**已去重、已完成 compaction/replacement、已脱敏**的有效消息组；不解析宿主事件，也不接受来源文本自报 mandatory、敏感级别、角色或工具关联。每条导入消息计一个名额；工具请求与结果按同一调用标识两条计数、不可拆开，最终恢复源顺序。`sourceRole` 是来源标签，不是审查模型消息角色。尚不支持一个源消息内的批量工具调用，适配器不能拆造消息 ID 以换覆盖。

先试完整核心，若数量或全包 token/bytes 超限则返回 `context_insufficient`，不裁掉约束后继续求许可。可选组按 adapter 优先级试入，返回 selected/omitted/truncated 引用及计量方式。每次试选要求可信 `measure` 对包含固定 core、证据、schema 及包装的完整候选请求计量；此模块仅消费计量声明，不发请求。完整宿主投影、来源链、代际和撤权仍属 MP06 后续，预算校验不等于这几项已接线。

## 定向证据

[synthetic golden vectors](<../../test/fixtures/contracts/review-v2.json>) 只含虚构引用，覆盖请求 roundtrip 和三种输出。[定向 node:test](<../../test/guard-contracts.test.js>) 覆盖版本/未知键、三轴保留、关联/重复、预算交集、引用与能力限制、非 JSON 数据拒绝及失败分类。测试不执行攻击、生产 IO 或模型调用。实际门禁命令与结果由交付报告提供。
