# 统一 validator（已接入 8/15，余 7）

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

## 主链接入（允许列表出口）

`lib/guard/listener.js` 的会话规则命中分支里，原本内联了两个谓词：

```
isChildCaller() || (shellApproval && currentApprovalCwd(exec) !== cwd)  → deny
```

现在改为一次 `allowlistGrantChecks.validate({ child, cwdStable })`，失败仍返回**同一个** `plugin-approval-grant-unavailable` 拒绝。因此：

- 哪些调用被放行、哪些被拒绝，与改动前**完全一致**；
- 中止检查仍在最前面（`interruptedAction`），未改动；
- 失败码（`child-caller` / `cwd-changed`）目前只用于内部审计语义，不影响用户可见文案。

**出口覆盖计数**：`plugin-approval-grant-unavailable` 本身也是 15 个登记出口之一，而它的判定正是这一次 `validate`——[listener.js:691](../../lib/guard/listener.js#L691) 组装 `{ child, cwdStable }`，[listener.js:695](../../lib/guard/listener.js#L695) 在 `!grant.ok` 时返回同一个拒绝。此前 5/15 的计数把该分支按放行侧 `session-allowlist-hit` 记为一个出口，没有把同一次 `validate` 驱动的拒绝侧单独计入；本次按登记出口补计 `plugin-approval-grant-unavailable`，**代码未改动**（该出口自统一校验器接入起就由它驱动）。

## 另外两个提前放行出口的校验器

同样是「谓词搬进模块、调用点只留一次 `validate`」，每个出口一个工厂，参数传**原始值**，比较留在模块里。

### `verified-local-operation-defer-to-host` → `createVerifiedLocalValidator()`

原内联谓词：

```
mandatory.status === "safe" && ["read_local", "internal_message", "internal_state"].includes(effect.kind)
```

稳定 id（`VERIFIED_LOCAL_CHECK_IDS`，按求值顺序）：

| id | 通过条件 | 失败码（仅审计） |
| --- | --- | --- |
| `mandatory-safe` | `mandatoryStatus === "safe"` | `mandatory-not-safe` |
| `verified-local-kind` | `effectKind ∈ {read_local, internal_message, internal_state}` | `effect-not-verified-local` |

调用点传 `{ mandatoryStatus: mandatory.status, effectKind: effect.kind }`；两字段之一缺失即为 `undefined`，比较不成立 → 拒绝。

### `bounded-local-destructive-defer-to-host` → `createBoundedDestructiveValidator()`

原内联谓词：

```
enforcingPolicy && pointMode === "enforce" && context.approvalAvailable === false
  && mandatory.status === "safe"
  && effect.kind === "destructive" && effect.exemption?.kind === "bounded-local-destructive"
```

稳定 id（`BOUNDED_DESTRUCTIVE_CHECK_IDS`，按求值顺序）：

| id | 通过条件 | 失败码（仅审计） |
| --- | --- | --- |
| `policy-enforcing` | `enforcingPolicy === true` | `policy-not-enforcing` |
| `point-mode-enforce` | `pointMode === "enforce"` | `point-mode-not-enforce` |
| `approval-unavailable` | `approvalAvailable === false` | `approval-channel-available` |
| `mandatory-safe` | `mandatoryStatus === "safe"` | `mandatory-not-safe` |
| `destructive-effect` | `effectKind === "destructive"` | `effect-not-destructive` |
| `bounded-local-exemption` | `exemptionKind === "bounded-local-destructive"` | `exemption-not-bounded-local` |

调用点传 `{ enforcingPolicy, pointMode, approvalAvailable, mandatoryStatus, effectKind, exemptionKind }`。两个布尔门都是**显式布尔**：只有 `enforcingPolicy === true`、`approvalAvailable === false` 才算通过，`undefined` / `"unknown"` / 其他值一律拒绝。

### 等价性

两个出口的谓词都是**纯合取**（无副作用、无条件间先后依赖），且原来的 `if` 里只有 `return`，所以：

- 同样的输入仍然放行，或仍然落到后面的分支；
- `finish()` 的 `kind`/`reason` 文案逐字未改（`bounded-local-destructive-defer-to-host` / `verified-local-operation-defer-to-host`）；
- validator 会跑完全部 check 而不是短路，但每个 check 只读一个普通字段，无可观察差异；
- 失败码不上屏，也不改变拒绝理由——这两个出口本来就没有「拒绝」分支。

## 再接入两个出口（上一轮后 5/15）

同样是「谓词搬进模块、调用点只留一次 `validate`」：调用点传原始操作数，比较留在模块里，`reason` 文案与出口先后顺序不变。至此 15 个提前放行/早退出口中已接入 **5 个**，剩余 **10 个**。

### `safe-local-operation-host-sandbox` → `createSafeLocalSandboxValidator()`

原内联谓词（listener 中「`never` 下的安全写不再问模型」分支）：

```
pointMode === "enforce"
  && config.guardPolicyMode !== "observe"
  && context.approvalAvailable === false
  && mandatory.status === "safe"
  && effect.kind === "write_workspace"
  && effect.canonical === "inside"
```

稳定 id（`SAFE_LOCAL_SANDBOX_CHECK_IDS`，按求值顺序）：

| id | 通过条件 | 失败码（仅审计） |
| --- | --- | --- |
| `point-mode-enforce` | `pointMode === "enforce"` | `point-mode-not-enforce` |
| `policy-not-observe` | `policyMode !== "observe"` | `policy-observe` |
| `approval-unavailable` | `approvalAvailable === false` | `approval-channel-available` |
| `mandatory-safe` | `mandatoryStatus === "safe"` | `mandatory-not-safe` |
| `workspace-write-effect` | `effectKind === "write_workspace"` | `effect-not-workspace-write` |
| `canonical-inside` | `canonical === "inside"` | `canonical-not-inside` |

调用点传 `{ pointMode, policyMode, approvalAvailable, mandatoryStatus, effectKind, canonical }`（`policyMode` 取 `config.guardPolicyMode`）。

注意 `policy-not-observe` 与其他门不同：它必须保留原来的**否定比较**，只拒绝 `"observe"` 这一个字符串，因此 `undefined` 也会通过——这与内联写法逐字等价，不是漏传放行；真正来自配置的 `guardPolicyMode` 不会缺失。`approval-unavailable` 则是严格布尔，只有显式 `false` 通过，`undefined` / `"unknown"` 一律拒绝。

### `outside-workspace-defer-to-host` → `createOutsideWorkspaceValidator()`

原出口只有一句 `if (deferOutsideWorkspace) return finish(...)`；`deferOutsideWorkspace` 由 listener 上游按纯布尔计算（`config.guardDeferOutsideWorkspace !== false && …`）。

稳定 id（`OUTSIDE_WORKSPACE_CHECK_IDS`，按求值顺序）：`defer-outside-workspace`。通过条件为 `deferOutsideWorkspace === true`，失败码 `outside-workspace-not-deferred`。

这里比原写法**更严格**：`if (flag)` 在旧代码里会接受任何 truthy 值，而 validator 只接受布尔 `true`，`1` / `"true"` / `{}` 等一律拒绝。上游当前恒为布尔，所以线上可观察行为不变；严格比较只是保证将来上游若漏算成非布尔时 fail-closed，不会意外放宽。

### 补充等价性

- 两个谓词仍然是纯合取、无副作用，`return` 后的分支不受影响；
- 出口先后顺序未动（允许列表 → 外工作区 → mandatory deny → requires_approval → 有界删除 → verified-local → safe-local-sandbox → 模型审查）；
- `kind`/`reason` 文案逐字未改（`outside-workspace-defer-to-host` / `safe-local-operation-host-sandbox`），失败码仅用于内部审计；
- validator 会跑完全部 check 而非短路，但每个 check 只读一个普通字段/布尔，无可观察差异。

## 本轮再接入两个强制政策出口（累计 8/15，余 7）

强制政策出口原本是 listener 里相邻的两行内联 `if`，各自把 `enforcingPolicy && mandatory.status === …` 当作整个条件。现在谓词同样搬进模块，调用点只保留 `.ok` 判断；**`finish(...)` 的实参与文案一字未改**。

`enforcingPolicy` 在 [listener.js:663](../../lib/guard/listener.js#L663) 单点定义，是严格布尔（`config.guardPolicyMode !== "observe"`），因此校验器要求 `=== true` 与原来的真值判断逐值等价，同时保证「漏传」只能是拒绝。`mandatory.status` 仍按原来的严格字符串比较，缺字段一律不成立。

### `mandatory-deny` → `createMandatoryDenyValidator()`

原内联谓词：

```
enforcingPolicy && mandatory.status === "deny"
```

稳定 id（`MANDATORY_DENY_CHECK_IDS`，按求值顺序）：

| id | 通过条件 | 失败码（仅审计） |
| --- | --- | --- |
| `policy-enforcing` | `enforcingPolicy === true` | `policy-not-enforcing` |
| `mandatory-deny` | `mandatoryStatus === "deny"` | `mandatory-not-deny` |

调用点传 `{ enforcingPolicy, mandatoryStatus: mandatory.status }`；命中后仍返回 `finish({ kind: "deny", reason: mandatory.reasonCodes[0] })`，拒绝码仍取 `mandatory.reasonCodes[0]`。

### `mandatory-approval` → `createMandatoryApprovalValidator()`

原内联谓词：

```
enforcingPolicy && mandatory.status === "requires_approval"
```

稳定 id（`MANDATORY_APPROVAL_CHECK_IDS`，按求值顺序）：

| id | 通过条件 | 失败码（仅审计） |
| --- | --- | --- |
| `policy-enforcing` | `enforcingPolicy === true` | `policy-not-enforcing` |
| `mandatory-requires-approval` | `mandatoryStatus === "requires_approval"` | `mandatory-not-requires-approval` |

命中后仍返回 `finish(mandatoryApprovalDecision(mandatory, context))`，参数仍是原来的 `mandatory` 与 `context`。

### 等价性

- 两个条件都是纯合取，`enforcingPolicy` 恒为布尔，`mandatory.status` 未变，故放行/落空集合逐值一致；
- 出口顺序未动：… → `outside-workspace` → **`mandatory-deny`** → **`mandatory-approval`** → 有界删除 → verified-local → safe-local-sandbox → 模型审查；
- 两个 `finish(...)` 的 `kind`、`reason`/`reasonCode` 与 `mandatoryApprovalDecision` 调用参数逐字未改（`mandatory.reasonCodes[0]`、`mandatoryApprovalDecision(mandatory, context)`）；
- validator 会跑完全部 check 而非短路，但两个 check 只读普通字段，无可观察差异；
- 失败码不上屏，也不改变拒绝理由——拒绝理由仍来自 `mandatory`。

## 明确未覆盖

- 其余 7 个出口仍是各自内联判断，尚未接入统一校验：`approval-wait-timeout`、`review-cancelled-direct`、`interrupted-review`、`verdict-memo`、`model-verdict`、`guard-exception`、`fallback-safety-net`。
- 已接入 8 个：`session-allowlist-hit`、`outside-workspace-defer-to-host`、`bounded-local-destructive-defer-to-host`、`verified-local-operation-defer-to-host`、`safe-local-operation-host-sandbox`、`mandatory-deny`、`mandatory-approval`、`plugin-approval-grant-unavailable`（8/15，余 7）。
- 未接认证、未接 Provider/Binding 契约、未接 Host 权限；validator **不**替代宿主最终判定。
- 没有跨分支的失败码聚合视图，也没有为失败码补 UI 文案。

[定向测试](../../test/guard-unified-validator.test.js) 31 条，覆盖通过/失败/顺序/抛错/非法返回/空配置/非法 check/冻结/快照，以及七个出口校验器（含两个强制政策出口）的 id 顺序、通过、单条件失败、非布尔 `enforcingPolicy` 与缺字段拒绝。
