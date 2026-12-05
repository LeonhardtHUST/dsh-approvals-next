# 稳定参数规范化 v3（MP06/计划 §10.4）

[实现](../../lib/guard/canonical-args-v2.js)。仅生成比较用的签名，不判定放行、不读写规则库、不改写任何既有条目。

## 规则

- 递归按 UTF-16 码元序排序对象键；数组顺序、命令原文（含首尾空白、引号、换行）一律保留；字符串不做 Unicode 归一化。
- 拒绝非 JSON 值、`NaN`/`Infinity`/`-0`、稀疏或扩展数组、非普通对象原型、symbol、循环、accessor（按描述符拒绝，**不调用** getter）。
- 只有可信原生 provider/schema 注册表断言 `nativeSchemaVerified: true` 时，才剥离唯一的展示字段 `description`；该断言不是布尔值时直接拒绝，不做真值转换。
- 影响执行的字段一律保留：`timeout`、`timeoutMs`、`workdir`、`sandbox_permissions`、`run_in_background`、`justification` 等。MCP 与同名自定义工具默认保留全部参数。
- Shell 规则把**宿主已验证的 cwd** 一起纳入规范载荷；缺少 cwd 时返回 `null`，绝不退化成只比命令文本的弱签名。

## 版本与旧条目

新签名带版本标记：非 shell 为 `args-v3`，shell 为 `shell-v4`。旧版 `args-v2` / `shell-v3` 条目只能按它们自己的标记匹配，本模块只提供 `isLegacySignature()` 判别，**不做 re-hash、不迁移、不扩大既有授权**。保存失败与本次批准仍应分别反馈，这部分由上层实现。

## 未覆盖

规则库读写、`safe` 软审查分支的匹配覆盖修复、命中后的 authority/policy epoch 复核、执行绑定与实际启动消费均未实现，本切片不接主链。[定向测试](../../test/guard-canonical-args-v2.test.js) 只比对字符串与摘要。
