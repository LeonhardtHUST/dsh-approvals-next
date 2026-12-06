# MP06：授权来源链分类首切片

依据统一计划 §7.2–§7.3。[分类器](../../lib/guard/context-v2/authority-chain.js) 只是对可信 adapter 已观测事实的纯判定，不读宿主事件、不认证、不扩大 scope、不签发授权。

## 输入与前提

adapter 提供 `authorityEpoch`、有序 `levels` 和 `revocations`。首层必须是宿主归属的用户事件引用（`rootUserEventRef`），其 `parentSessionRef`/`spawnCallRef`/`activationRef` 必须为 `null`。后续层必须指向前一层 `sessionRef`，且不能自带用户事件引用——否则等于让子层伪造根授权。

委派边只有两种可信形态：

- `spawn_activation`：必须同时提供 `spawnCallRef` 与 `activationRef`。这是唯一能被认定为委派的证据。
- `message_forward` / `unknown`：可以存在，但两个 spawn 引用必须为 `null`；它们只说明消息来源，**不能**充当委派，也不能让接收方获得额外 scope。

`senderSessionId` 或 `agent-message` 单独只能证明来源，无法区分初始委派与普通转发，所以本切片不把它们升级为委派证据。

## 判定规则

scope 沿链取交集，只能收窄不能扩大；`restrictionRefs` 并集保留为独立约束，不与 scope 混淆。任一层未声明 scope，或交界为空，都只能得到 `unverified_scope` 与明确 `missing`，绝不用上层声明或空集合伪造完整。

链上任一层（含根）出现对应 `revocations` 即整条链 `revoked`，不返回 scope 供后续使用；撤销只作用于指定会话，其他会话链路不受影响。`expectedAuthorityEpoch` 由可信调用方给出，不一致返回 `stale_epoch`，旧链条不复活。

形状、层序、`observedAt` 单调、会话去重、引用重复与额外字段都严格校验；任何畸形输入抛 `invalid_authority_chain`，不做宽松修补。输出对象与其中数组冻结，避免下游就地改写后当成新结论。

## 明确未覆盖

真实宿主 `spawn`/activation 事件解析、compaction 后重投影、fork 与空闲续接、父子多 agent 擦除次序、撤权事件的实时订阅均未实现；本切片也不参与任何放行、拒绝或人工确认决策，与现有 `lib/guard/context.js` 行为完全隔离。分类结果不是授权，运行期仍须统一 validator 重新核对当前 authority/policy epoch 与执行绑定。

[synthetic 测试](../../test/review-v2-context-authority.test.js) 只用虚构会话与引用，不派发子代理、不读真实事件。
