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

## 明确暂缺 / blocked

describe/list/get/subscribe/getReceipt、认证及授权范围校验、operation 载荷摘要幂等账本、CAS/竞争、时限、执行 validator、持久决定/反馈 outbox、投递门、waiter/grant、崩溃恢复均未实现。持久失败不唤醒、非空反馈 pending_delivery→确定入队→复验→claimable 的顺序仅为后续约束；本次保真 round-trip 不等于消息送达证据。重启历史回执不可核验，旧 epoch 不复活授权。不可标记 MP02 整体通过或生产启用。

### 持久账本边界（待定稿，未实现）

- 每次结算先认证当前主体和可见范围，再比较原 epoch、attempt、revision 和期限。幂等键按原来源和 operationId 索引，绑定可信主体、请求身份、epoch、期望版本、动作及保真 JSON 的摘要。原文空白及数组顺序不归一化；相同操作只能取回原确认，改变绑定返回 `operation_conflict`。未获授权的调用方不能通过错误类型探测记录是否存在。
- 提交点应是 owner 的持久决定与发送意图已经写入后、任何 waiter 唤醒前。可以沿用[会话规则存储](../../lib/guard/session-allowlist.js)的临时文件替换模式，但其写入当前为异步日志级失败处理，不能直接当作账本提交成功的证据。账本需明确返回写入结果，并分别验证文件/目录同步、并发写所有权和平台错误；不能保证持久性的后端只暴露相应降级。
- 若提交前失败，不产生新决定、不唤醒执行、不宣称提交成功。若提交后响应丢失，经当前授权回查同一 operation；旧进程记录仅用于回执和反馈核查。已记录发送意图但无法确认已入队时，反馈标记 `delivery_unverified`，不盲目重发，不恢复一次执行授权。
- 保留窗口必须独立于通知流：至少覆盖 owner 操作有效期与客户端重试/允许回查窗口，不清理未完成发送意图以腾出空间。到达安全容量且无法清理时停止接收新结算，不丢活跃记录。明确保留值、容量上限及后端同步语义仍需在持久切片复核；回执被清理后不能将旧 operation 当作对同一旧尝试的全新决定。
- 故障验收分开模拟：写入前失败、确认已持久但回复前断开、发送意图已持久但入队状态未知、入队已确认后重启。分别断言回执、反馈送达、执行次数和一次能力失效；纯 schema 测试不能替代这些故障验收。

## Synthetic validation

新增 golden 为虚构会话/实例，含多题及仅 custom 答案；回归覆盖新增 Object.prototype 成员、非法来源、错四元组/epoch/revision/operation 与空成功声明。无依赖、无生产导入、无提交暂存。独立安全复核由 lead 安排。
