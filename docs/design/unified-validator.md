# 统一 validator（首接一处出口）

依据计划 §22 / X07「所有早退分支经过适用授权/对象复验」。

## 模块

[unified-validator.js](../../lib/guard/unified-validator.js) 是一个**纯函数**校验器：按顺序执行一组 check，把每个失败折叠成冻结结果。

| 场景 | 结果 |
| --- | --- |
| 全部通过 | `{ ok: true, failures: [] }` |
| 某项返回 `{ ok:false, code }` | 记入 `{ id, code }`；`code` 缺失或空白回退 `failed` |
| check 抛异常 | 记 `{ id, code:'check_threw' }`，**继续执行后续 check** |
| 返回值非对象 / 缺 `ok` / `ok` 非布尔 | 记 `{ id, code:'invalid_result' }` |
| `checks` 为空、非数组，或含**结构非法**的 check（缺 id、id 空白、`run` 非函数） | 整体 fail-closed：每次调用都返回唯一失败 `{ id:'no_checks', code:'no_checks' }` |

结果对象、`failures` 数组与每条 failure 均冻结；创建时对 check 列表做快照，之后改动原数组不影响已建实例。无 IO、无时钟、无全局状态。

**为什么非法 check 要让整体失败而不是跳过它**：跳过等于把「配置写错」变成「少查一项」，而这正是统一门禁最需要防的退化。

## 允许列表出口的校验器

谓词已从 listener 收进模块：`createAllowlistGrantValidator()` 暴露两个稳定 id —— `not-child-caller`、`shell-cwd-stable`（`ALLOWLIST_GRANT_CHECK_IDS`）。

两者都要求**显式布尔**：只有 `child === false` 才算通过、只有 `cwdStable === true` 才算通过；传 `undefined`/其他值一律拒绝。这样「忘了传」不会变成「放行」。

## 主链接入（一处）

`lib/guard/listener.js` 的会话规则命中分支里，原本内联了两个谓词：

```
isChildCaller() || (shellApproval && currentApprovalCwd(exec) !== cwd)  → deny
```

现在改为一次 `allowlistGrantChecks.validate({ child, cwdStable })`，失败仍返回**同一个** `plugin-approval-grant-unavailable` 拒绝。因此：

- 哪些调用被放行、哪些被拒绝，与改动前**完全一致**；
- 中止检查仍在最前面（`interruptedAction`），未改动；
- 失败码（`child-caller` / `cwd-changed`）目前只用于内部审计语义，不影响用户可见文案。

## 明确未覆盖

- 其余 14 个出口仍是各自内联判断，尚未接入统一校验；本切片只建立模块与一处范式。
- 未接认证、未接 Provider/Binding 契约、未接 Host 权限；validator **不**替代宿主最终判定。
- 没有跨分支的失败码聚合视图，也没有为失败码补 UI 文案。

[定向测试](../../test/guard-unified-validator.test.js) 12 条，覆盖通过/失败/顺序/抛错/非法返回/空配置/非法 check/冻结/快照。
