# MP07：证据预算记账

[实现](../../lib/guard/evidence-v2/budget.js)。纯计数器：不读时钟、不做 IO、不授予任何能力。

## 初始配额（计划 §8.3 实验起点）

`backendOps` 32、`dirEntries` 128、`symlinkHops` 8、`astNodes` 50000、`fileBytesPerFile` 64 KiB、
`networkRequests` 6、`networkBytesPerItem` 128 KiB、`evidenceBytes` 256 KiB、`protocolBytes` 32 KiB。

这些是**实验起点**，需要在 MP26 校准后才谈产品默认值；本模块不把它们写进任何运行配置。

## 收紧容易、放宽要明说

`createEvidenceLimits(overrides)` 默认只允许**降低**配额；提高必须显式传 `{ allowRaise: true }`，避免顺手把能力放大。未知配额名与非正整数一律拒绝。

## 原子扣减

每次 charge 若会突破任一子配额，就**整体拒绝**并返回 `{ ok: false, exhausted: '<quota>' }`，所有计数器保持不变——不会出现「操作数已计、字节没计」的半截状态。`chargeAll` 在第一个耗尽处停止，之前的记账保留。

`file_bytes` 按文件键单独计，与全局 `evidenceBytes` 分开：单文件超限不会静默吞掉总预算，反过来也一样。`protocolBytes`（工具 schema 与调用包装）独立计量。

## 未覆盖

真实计量（实际 AST 节点数、实际序列化字节、真实网络响应大小）、审查总墙钟与各轨时限、校准结论、耗尽后的 UI/审计呈现均未实现；本模块不参与放行，也不能证明调用方真的按返回值停止。

[定向测试](../../test/review-v2-evidence-budget.test.js) 只用计数字面量。
