# Provider v1：A1 短切片（未接生产）

依据统一计划 §5、§12。本模块只有纯 JS JSON 边界与同操作确认回执校验，不负责认证、裁决或执行。

## Resolve wire

字段与 NT 隔离树的 provider-v1.mjs forward 输入对齐：`scope`（global 或 session + sessionId）、`interactionKey` 四元组（hostInstanceId/providerInstanceId/requestId/attemptId）、hostEpoch、providerEpoch、expectedRevision、operationId、action、data。实例 ID 与 epoch 不能混用。revision 是非负安全整数；标识为非空且不超过 256 字符。

本 DE 切片明确动作：approve/reject/return_for_edit/cancel/answer。它们是本 owner 的动作词汇，不限制 NT 其他 owner 的 describe.actions。不提供 custom/allow 或文本到批准的隐式映射。data 必须存在（可为 null），保持 JSON 全文、首尾空白、换行、引号、答案题目/选项顺序与 selected/custom，不挑选单题或截断。题型与合法选项由真实 owner 整批校验；本边界不声称完成问卷业务验证。

顶层字段封闭，无客户端 actor/grant/referenceSource/宿主权限；身份只能由后续服务端认证上下文提供。拒绝非普通对象、accessor、symbol、函数、undefined、非有限数、负零、稀疏数组、循环和原型危险成员，不调用 getter/toJSON。该 API 接收普通 JSON 数据，不承诺对恶意 Proxy 隔离执行。

## 确认回执不等于执行成功

支持 NT 的 flat 成功回执与 `{ok:true,receipt}` 包装。确认必须匹配本次 operationId、四元组、两个 epoch、action、expectedRevision；revision 必须严格推进。外层重复相关字段不可矛盾；附带 item 不可 pending、倒退或指向其他 key/epoch。无关联的 ok:true、已终态快照或其他 operation 的回执不证明本次点击成功。返回对象仍是来源数据，不铸造 grant；执行 succeeded 只能由可信执行事件证明。

### S1 修补：DE owner 可选 decision

`decision` 可省略，继续兼容 NT 无 decision 的同操作确认回执；出现时必须为本 DE owner 的明确字符串并与请求 action 匹配：approve → approved_once/approved_rule，reject → rejected，return_for_edit → returned_for_edit，cancel → cancelled，answer → answered。对象、null、pending、未知词汇和原型成员一律拒绝。包装与 receipt 同时声明 decision 时必须完全一致（即便 approved_once/approved_rule 都属 approve，也不可互相矛盾）；仅包装声明时也须通过动作映射。此映射不为 NT 的其他 owner 规定词汇。

附带 `item` 时必须为实际对象并自有有效终态 status 字符串（上述六类决定状态及 timed_out/expired）；缺失、假值、pending、对象或执行 succeeded 均不合格，仍校验身份、epochs、revision。同响应只要 receipt 或包装已声明 decision，item.status 必须与其一致，后续执行状态不得改写用户决定；未声明 decision 时仍要求有效终态。session scope 下若 item 带 sessionId，必须等于请求 scope.sessionId；不额外强制 item 存在 sessionId。item 是当前投影而非执行结果，不将 status 当作 grant。合成正反 fixture 明列 S1 的 reject + approved_once 与对象 decision 探针及六种动作/决定配对；回归同时覆盖无 decision 兼容、包装矛盾与缺失/伪造 item status。

## Task-4：owner describe/list wire（未接线）

新增 `validateOwnerDescription`、`validateOwnerListRequest`、`validateOwnerListPage`、`validateOwnerListSnapshot`。本轮只做这两个方法的纯数据验证，不处理 NT registry 聚合的 sources/watermark[] 投影，也不做网络、认证或授权推断。对照 NT provider-v1.mjs 的 register/ownerSnapshot/checkedItem。

- describe 必含 protocolVersion=1、hostInstanceId/providerInstanceId、hostEpoch/providerEpoch、complete、actions；feedbackChannels 与 NT 派生 canGet/canSubscribe 可选。未知主版本报 unsupported_version；可选能力缺省保持未知，不推断为 true。actions 是该 owner 声明的非空字符串集合，不套用 DE resolve 动作词汇。能力不能授予权限。
- list 请求只有 scope 与可选 cursor；进程内 signal 不属于 JSON wire。单页必含 items/complete/watermark/serverTime，可带 ok:true、scope、nextCursor、subscribeCursor。scope 若出现必须与请求相等；item 四元组的 owner、两个 epoch 必须与描述关联，session scope 必须实际具有相同 sessionId。item 业务数据原样保留，不以字段文本建立权限。
- complete 是整个 owner 快照的覆盖声明，不是“此页已读完”。单页验证不能宣布全量读取成功。snapshot 验证要求从无 cursor 开始，按 nextCursor 串起所有页且在最后页结束；水位和 complete 全链一致，拒绝循环 cursor、重复 key、遗漏页、额外页，最多32页/1024项。serverTime 可逐页不同；有效 complete 取首个 page.complete 与 description.complete 的交集，不能把不完整 owner 升级。原始 describe 无 canSubscribe 时不推断订阅支持；显式 canSubscribe:false 却携带 subscribeCursor 拒绝。

`validateOwnerListSnapshot(exchanges, request, description)` 接收适配器提供的 `{request,page}` 轨迹：每页实际请求的 scope 与 cursor 必须等于调用范围及上一页的 nextCursor；不从响应反填缺失请求。它仍只比较传入数据，不能证明网络轨迹的真实性或未被替换。NT register 的 canSubscribe 实际由 `typeof owner.subscribe === 'function'` 推导，覆盖原始 describe 中的同名值；本无 IO 模块无法检查 owner 方法，缺少此派生字段时保持未知，即便出现 subscribeCursor 也不宣布可订阅。

这些是声明校验，不是双仓已运行或接线证据，也不证明真实快照原子性、跨调用新旧 epoch、授权覆盖或可信来源；上述仍需可信 adapter 和独立审查。后续 Task-5 补这些方法的数据边界，见下节。依据计划 §19.4 未知主版本拒绝，未声明能力不可消费；producer/consumer 启用和两仓摘要比对后续另行验证，无生产接线。新增 synthetic 分页 golden、关联/能力/水位/缺页负例。此前两个已提交契约的行为不变。

## Task-5：get / owner subscribe / 历史确认回执（纯数据）

`validateGetRequest/Result` 使用 NT forward 的 scope/key/hostEpoch/providerEpoch 与可选 operationId。描述中的运行 owner/epoch 必须精确匹配；pending/terminal 或 owner 状态对应实际 item，unknown/expired/unauthorized 不能夹带 item 或 receipt。item 经过已有 owner/session/epoch 校验且必须为请求完整 key。仅返回 receipt 时必须显式提供同 operationId，且只能使用通用 `terminal` 或与 receipt 明确 `decision` 一致的决定状态；执行 `succeeded` 或未知状态不属于此读面。读回 receipt 的 action/expectedRevision 来自历史声明，不证明客户端先前发起过该决定。canGet:false 显式降级，缺失仍未知。

`validateSubscribeRequest/Batch` 针对 NT **owner** delta（events/watermark/serverTime/cursor），不是 registry 聚合投影。cursor 可为 opaque 字符串或数值水位；适配器另外传入 previous={scope,cursor,watermark,items,hostInstanceId,providerInstanceId,hostEpoch,providerEpoch}。本函数检查实际请求 cursor 与 checkpoint 一致、来源和 scope/epoch 不漂移，从 previous.watermark 开始 seq 连续，最终 watermark 严格等于末事件 seq（空批不得推进），upsert 必须 pending，terminal 必须非 pending。同 key revision 不下降、同版本状态不改变；同一 attempt 的终态不得被改写或复活为 pending，执行结果另记；同时比对 checkpoint 与本批内先前版本。仍不验证 checkpoint/轨迹真实性，也不推断动态授权。canSubscribe:false 返回不可用；缺字段不宣称已具能力。

`validateGetReceiptRequest/Result` 是 **DE 拟定 v1 扩展**，NT 当前 registry 没有 getReceipt，不能宣称双仓支持。请求显式 protocolVersion=1、scope、interactionKey、originalEpoch={hostEpoch,providerEpoch}、operationId、binding={expectedRevision,action,payloadDigest}；成功结果为 {protocolVersion:1,ok:true,receipt,binding}。摘要格式为 `sha256:` 加 64 位小写十六进制。回查不携带或回显原始正文；原提交仍保留全文。校验历史 epoch、操作和绑定摘要相等，不以当前 epoch 替换历史值。可信 adapter 和账本按下文规则计算原操作摘要；镜像旧 fixture 的摘要令牌仅验证格式和关联，不作为算法向量。[独立摘要测试](../../test/receipt-retention-contract.test.js) 检查规范编码和实际散列。声明一致性不是持久幂等证明。错误沿用 {ok:false,code} 明确失败，不携带历史正文；未知主版本拒绝。其他读取错误仅接受封闭的现有/计划错误词汇。

当前认证主体、范围和查阅权限必须由可信适配器在外部获取并复验，**不属于历史 wire，不能用历史 actor/epoch 恢复当前权限**。本模块不接收客户端 actor/grant/可信上下文声明，不实现认证，也不证明调用者有查阅权限。所有回查均不触发批准、反馈重发、waiter 或授权恢复；没有任何 IO/Host 接口。纯 synthetic 测试只证明传入数据及反例的边界，不证明送达、持久化或可执行授权。未实现任何线上读取入口。

## 明确暂缺 / blocked

真实 describe/list/get/subscribe/getReceipt 适配、认证及授权范围校验、operation 载荷摘要幂等账本、CAS/竞争、时限、执行 validator、持久决定/反馈 outbox、投递门、waiter/grant、崩溃恢复均未实现。持久失败不唤醒、非空反馈 pending_delivery→确定入队→复验→claimable 的顺序仅为后续约束；本次保真 round-trip 不等于消息送达证据。重启历史回执不可核验，旧 epoch 不复活授权。不可标记 MP02 整体通过或生产启用。

### 持久账本与保留契约（未接运行时）

- 每次结算先认证当前主体和可见范围，再比较原 epoch、attempt、revision 和期限。幂等键按原来源和 operationId 索引，绑定可信主体、请求身份、epoch、期望版本、动作及保真 JSON 的摘要。原文空白及数组顺序不归一化；相同操作只能取回原确认，改变绑定返回 `operation_conflict`。未获授权的调用方不能通过错误类型探测记录是否存在。
- 提交点应是 owner 的持久决定与发送意图已经写入后、任何 waiter 唤醒前。可以沿用[会话规则存储](../../lib/guard/session-allowlist.js)的临时文件替换模式，但其写入当前为异步日志级失败处理，不能直接当作账本提交成功的证据。账本需明确返回写入结果，并分别验证文件/目录同步、并发写所有权和平台错误；不能保证持久性的后端只暴露相应降级。
- 若提交前失败，不产生新决定、不唤醒执行、不宣称提交成功。若提交后响应丢失，经当前授权回查同一 operation；旧进程记录仅用于回执和反馈核查。已记录发送意图但无法确认已入队时，反馈标记 `delivery_unverified`，不盲目重发，不恢复一次执行授权。
- 保留窗口必须独立于通知流：至少覆盖 owner 操作有效期与客户端重试/允许回查窗口，不清理未完成发送意图以腾出空间。到达安全容量且无法清理时停止接收新结算，不丢活跃记录。明确保留值、容量上限及后端同步语义仍需在持久切片复核；回执被清理后不能将旧 operation 当作对同一旧尝试的全新决定。
- 故障验收分开模拟：写入前失败、确认已持久但回复前断开、发送意图已持久但入队状态未知、入队已确认后重启。分别断言回执、反馈送达、执行次数和一次能力失效；纯 schema 测试不能替代这些故障验收。

### 显式保留限制与清理

[保留契约](../../lib/guard/contracts/receipt-retention-v1.js) 要求 trusted adapter 显式给出正安全整数 `operationWindowMs/retryWindowMs/receiptTtlMs/maxRecords/maxBytes`；`receiptTtlMs` 至少覆盖前两段窗口之和，拒绝缺省与超限。上限针对拟提交的完整序列化快照（含 outbox），在提交前由唯一 writer 计算；没有就绪的持久后端不能用这个返回值假装已提交。持久时钟水位缺失或无法信任时不执行清理；如果输入的当前时间早于上一已知水位或提交时间，返回 `clock_unverified`。保留窗在 `now - committedAt >= receiptTtlMs` 才耗尽，只有已终态决定且无待投递意图可成为清理候选；真正删除前还需 writer 核对当时版本、权限与留存约束。本契约既不读取时钟，也不删除记录。

- **首轮夹具参数，不部署到运行配置**：活跃决定仍用较短的调用等待与 600 秒票据上限，客户端对同一操作的自动回查窗口测试取首次提交后 10 分钟，禁止自动重放决定。终态回执保存 24 小时，以持久提交时间计，覆盖以上窗口并给重启诊断留余量。旧 epoch 无论日志是否在窗内均不可创建新决定。生产保留值需要按实际宿主重连时长、隐私要求和后端大小验证后再定。
- 夹具测试每个单 writer owner 最多 1024 条记录且总计不超过 16 MiB，先达到者生效。限制针对持久数据与写入放大，**不是**待办列表的截断。完整反馈不得为塞进限制而截断：容量不足在提交之前返回 `owner_unavailable`，不逐出活跃意图、不授予执行。
- 仅清理已终态并越过保留窗的记录；未完成发送意图不能因容量压力自动删除。恢复时须先区分待检查、已入队与核查不可得；最后一类终结到 `delivery_unverified`，不重发。正文的受控存储和隐私删除流程须由后端在接入前验证，回执查询只返回摘要。时钟倒退、磁盘损坏或所有权不明不扩大期限、不按空账本重放旧决定。
- 摘要输入是通过 resolve 校验的 `data`：逐个对象按 UTF-16 码元序直接输出键值对（不将排序结果重新插入对象，以免数字键被重新排序），字符与有限数字按 ECMAScript `JSON.stringify` 规则输出，不添加空白。数组保持顺序，字符串不 trim、不做 Unicode 归一化，拒绝 `-0` 及非 JSON 数字。对所得 UTF-8 字节取 SHA-256，小写十六进制加 `sha256:`。摘要只比较同一操作的数据，不是认证材料，不用于匿名查询或日志输出。不同 actor/epoch/action 不因为摘要相同就共享操作。

## Synthetic validation

新增 golden 为虚构会话/实例，含多题及仅 custom 答案；回归覆盖新增 Object.prototype 成员、非法来源、错四元组/epoch/revision/operation 与空成功声明。无依赖、无生产导入、无提交暂存。独立安全复核由 lead 安排。
