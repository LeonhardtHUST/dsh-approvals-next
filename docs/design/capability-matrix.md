# MP09：证据 backend 能力矩阵

[实现](../../lib/guard/capability-matrix-v1.js)。纯声明与查询：不发请求、不探测宿主、不授予权限。

## 声明

`protocolVersion` 固定为 `1`；每个 backend 有唯一 `ref`、`kind`（`local`/`remote`）与 `capabilities`。可声明的证据能力限定在六项：`inspect_path`、`read_file_range`、`inspect_script`、`inspect_env`、`inspect_execution`、`fetch_reference`。每项状态只能是 `available` / `unavailable` / `unknown`。

## 查询与三种拒绝

`requireCapability(matrix, { backendRef, capability })`：

- 该 backend 明确声明 `available` → `{ ok: true }`；
- 明确 `unavailable` → `{ ok: false, code: 'capability_unavailable' }`；
- 声明为 `unknown` 或根本没声明 → `{ ok: false, code: 'capability_unknown' }`；
- backend 不在矩阵里 → `{ ok: false, code: 'unknown_backend' }`。

三者**分开报告**，避免把「不知道」混进「明确没有」，也避免 `unknown` 被当成可用。默认什么都不可用：空 capabilities、未知键、非法状态、重复 backend、额外字段一律在构造时抛 `invalid_capability_matrix`。

`describeCapabilityMatrix` 只输出 backend ref、kind 与声明状态，供审计/UI 展示，不含任何句柄或路径。

## 未覆盖

真实 backend 探测（哪些能力真的可用）、声明真实性、能力与执行绑定的联合校验、缺能力时的用户可见降级文案均未实现；本模块不参与放行，也不能证明 adapter 的声明属实。

[定向测试](../../test/capability-matrix.test.js) 只用虚构 backend。
