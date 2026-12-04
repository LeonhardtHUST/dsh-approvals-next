# MP08：政策事实分级首切片

[分级器](../../lib/guard/effect-evidence-v2.js) 为政策提供证据类型，不是批准函数。`proven_effect` 指同一调用、尝试、backend、binding、authority/policy epoch 当前匹配，且可信 adapter 对效果范围给出完整原子快照证明。不从工具参数、模型输出、`known` 标记或词法分析推导这一等级。证明适用于受控计划对象，不表示已执行成功。缺少快照、身份漂移或部分覆盖不能升格。

`lexical_suspicion` 保留现有 shell 检查的词法风险种类，不因词法命中就声称观察到效果；不能解析或没有结果时报告 `unknown_effect`，不是已证明无风险。路径字面形式不推导真实 scope；针对范围外对象的证明必须来自可信 backend，而不是根据路径文本或 symlink 名称猜测。旧分类器与强制政策原样保留；本切片不接主链、不放松任何放行、拒绝或人工确认条件。

[合成配对测试](../../test/review-v2-policy-effects.test.js) 只传命令文本与虚构观察，不执行 shell 或读真实文件。真实可信观察 adapter、早退路径适用性与最终门禁仍待完成。
