# 守卫早退分支登记（计划 §22 / X07）

统一 validator 的前置条件是把**所有**能结束一次守卫判断的出口列清楚。[登记表](../../lib/guard/exit-paths.js) 与[静态扫描](../../test/exit-paths.test.js) 保证「新出口不能悄悄上线」。

## 目前登记

| 出口 | 类型 | 触发 | 适用校验 |
| --- | --- | --- | --- |
| `session-allowlist-hit` | delegate | 精确签名命中常驻或一次性规则 | 规则签名 + 当前 cwd + 绑定 |
| `outside-workspace-defer-to-host` | delegate | 已知写操作解析到工作区外 | 目录包含 + 宿主确认 |
| `bounded-local-destructive-defer-to-host` | delegate | 有界单目标删除且目标在工作区/临时目录 | 目录包含 + 沙箱模式 |
| `verified-local-operation-defer-to-host` | delegate | 只读/内部状态调用通过强制政策 | 强制政策 |
| `safe-local-operation-host-sandbox` | delegate | 无审批通道下工作区内安全写 | 强制政策 + 沙箱模式 |
| `mandatory-approval` | ask/delegate/deny | 强制政策要求决定 | 强制政策 |
| `mandatory-deny` | deny | 强制政策拒绝 | 强制政策 |
| `plugin-approval-grant-unavailable` | deny | 规则命中但调用方或 cwd 已变 | 调用方身份 + cwd |
| `approval-wait-timeout` | deny | 人工决定超时 | 无需额外校验 |
| `review-cancelled-direct` | cancel | 审查前调用被中止 | 中止信号 |
| `interrupted-review` | cancel/delegate/deny | 审查超时或被中止 | 中止信号 + 截止时间 |
| `verdict-memo` | delegate/ask/deny | 同身份复用缓存裁决 | 缓存身份 + authority epoch |
| `model-verdict` | delegate/ask/deny | 主审查或降级审查给出最终动作 | 审查协议 + 强制政策 |
| `guard-exception` | delegate/ask/deny | 守卫抛错，显式权限约束仍受保护 | 回退策略 + 审批可用性 |
| `fallback-safety-net` | delegate/ask/deny | 主审查失败后由回退策略决定 | 回退策略 |

## 扫描规则

扫描 `lib/guard/listener.js` 中每个 `finish(...)` 调用点，按文面匹配到登记 id：

- 未匹配 → 测试失败，必须补登记并写明适用校验；
- 登记了但代码里已无对应调用点 → 同样失败（避免陈旧条目掩盖真实删除）；
- 注释里的 `finish()` 提及与 `finish` 定义本身不算出口；
- 只做文本扫描，**不执行**被扫文件，不改变任何运行时判定。

## 已接入验证流程

`package.json` 新增 `verify:exits`，并把 `node scripts/verify-exit-paths.mjs` 追加到 `verify` 末尾：`vp run verify` 现在会在单元测试与接线检查之后再做一次出口完备性检查，未登记出口或陈旧登记都会让该命令以非 0 退出。2026-12-05 实测输出 `19 call sites mapped to 15/15 registered exits`。

## 边界

这是**静态登记完备性**检查，不证明运行时入参被正确校验，也不替代 MP09/MP22 的统一 validator 实现。登记表里的「适用校验」是声明，实际生效仍需逐条接线与独立验收。
