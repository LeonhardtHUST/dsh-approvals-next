# PreparedExecution 绑定元数据：MP02 首切片

依据统一计划 §5、§6、§10。此切片验证两份**声明**，不接生产，不持有或序列化宿主可执行对象。`metadata_match` 只是字段匹配，不是执行资格、一次授权、已原子消费或启动成功。

## 数据边界

主版本 `execution-binding.v1`。输入是有界 JSON 字符串，拒绝未知版本、额外字段及无效枚举。`identity` 沿用 Review v2 的 CallIdentity 字段，另携带 Host、authority、policy epoch、派发模式、同一宿主单调时间域的 `expiresAt`、opaque `bindingRef` 与覆盖表。两个派发模式分别为 `foreground`、`background`。比较使用**来自可信 adapter** 的当前 epoch、时钟和覆盖要求；此模块不验证其真实性，浏览器或模型数据不能代替这些输入。不同进程不可比较同一旧 epoch 的时间值。

所有 `ref` 都是受信任调用方构造的比较用别名，不是可执行句柄或读取凭据。不得放入 env 原值、敏感路径或易枚举的公开散列。`unbound` 不提供 bindingRef；其他等级需要非空引用。覆盖状态为 `covered`、`unknown` 或 `not_applicable`，只有 `covered` 可携带引用。backend、cwd、launch 始终要求覆盖；解释器、入口、环境、依赖由可信调用方按实际动作追加要求。要求覆盖的项目不能用 unknown 或 not_applicable 充数。

| 等级 | 含义 |
|---|---|
| `unbound` | 没有可信执行绑定，只能作为诊断；不能满足执行级要求。 |
| `revalidated` | 声明启动前重验；仍存在重新读取的时间窗口。 |
| `atomic_snapshot` | 仅可信 Host 执行同一个受控快照或不可变对象时才能证明；表内未覆盖项保持未知。 |

比较检查 epoch、到期、完整调用身份与前后台、最低等级和必需覆盖、对象与引用漂移。差异分别报告 `stale_epoch`、`expired`、`binding_changed` 或 `binding_insufficient`。解码错误不是许可；不支持的宿主不能把较低等级补写成原子快照。显式安全的旧宿主回退由统一 validator 和宿主自身权限决定，不由该 codec 决定。

## 未覆盖

宿主句柄生命周期、零副作用准备、已使用记录、取消与实际入口的原子消费在后续 MP10/MP14；纯比较没有可重放许可。重启后不恢复旧 waiter、一次 grant 或执行对象，历史记录只供审计。已批准、执行许可、真实结果分列。脚本、动态导入、远端后端与后台任务的原子覆盖尚未实测。使用 [synthetic golden](../../test/fixtures/contracts/execution-binding-v1.json) 和 [契约测试](../../test/guard-contracts.test.js)；不据此宣称 MP02 全量或 G1 完成。
