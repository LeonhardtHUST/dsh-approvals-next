# MP06：投影代际守卫

[实现](../../lib/guard/context-v2/projection-generation.js)。纯形状检查：不读会话事件、不判断 replacement 列表是否完整真实。

## 解决什么

宿主 compaction/replacement 会让旧消息被摘要替代。若把**被替换的原文**和**新摘要**同时拼进一次审查输入，等于同时给出两份互相矛盾的「有效历史」，模型可能依据已作废的旧文本作出判断。

## 规则

- `replacedIds` 与 `summaryId` 不得相同，同一个被替换 ID 不得出现在多条 replacement 里，空 `replacedIds` 直接拒绝。
- 摘要与其任一被替换原文**同时存在** → `status: 'mixed_generation'`，`messages` 返回空，并列出 `mixed` 对。混合投影不可用于审查。
- 只出现摘要、原文不在，是正常有效历史。
- 消息自带 `projectionVersion`，与入参版本不一致 → `status: 'stale_projection'`，`stale` 列出这些 ID，`messages` 空；不允许静默混入旧代际文本。
- 声明了 replacement 但摘要缺席 → 记入 `missingSummaries`，不凭空补摘要、也不因此放行或拒绝。
- 重复消息 ID、缺 `projectionVersion`、畸形 shape 一律抛 `invalid_projection_generation`。

## 未覆盖

真实事件流、watermark 单调性、replacement 完整性、摘要由谁生成都未实现；本模块不参与放行，也不替代 `deriveMessages()` 等现有投影逻辑。

[定向测试](../../test/review-v2-context-generation.test.js) 只用虚构消息。
