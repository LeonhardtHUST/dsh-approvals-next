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

## 三契约关联与兼容

- Host 可信适配器生成 CallIdentity，并从相同调用投影 [Review request](review-v2-contracts.md) 和 PreparedExecution。`rawArgumentsDigest` 与 `cwdRef` 仅用于比较；审查模型的回复不能创建或更新身份、epoch 或 binding。每张执行审批 ticket 只保存指向一个尝试的可信引用；同一尝试可以先后关联不同 owner、阶段的票据。同参重试也必须生成新 attempt，不能按工具名或摘要反查来补旧票据。
- [Provider](interaction-provider-v1.md) 中的 scope 是选取范围而非认证证明。可信适配器提供当前身份及授权版本，owner 用完整 interactionKey、原 epochs、revision 和 operationId 寻址，再从 owner 记录取 CallIdentity/绑定。任何客户端传来的 grant、actor 或仓库路径均不能替代该记录。问卷、拒绝、退回不要求伪造执行对象；会推进执行的决定在授权/政策未变、反馈已入队且绑定足够时，才交真实入口原子校验与消费。随后仍由 Host 作原生权限和沙箱判断。
- 兼容按声明能力收窄：旧 DE＋旧 NT 维持基线；新 DE＋旧 NT 保留 DE 原会话入口；旧 DE＋新 NT 显示会话级降级；双新才具备已验证的同源浏览器切片。以上仅指隔离 Chromium 组件与本机 DSH 0.2.2-rc.5 HTTP 分发器夹具，不是生产界面、新 Provider 注册或原子执行。无可信 Host 快照只能标 `revalidated` 或 `unbound`；若插件放行依赖可变脚本/环境且无足够绑定或独立宿主约束，保留 `binding_insufficient`。
- 迁移不回填历史 nonce、epoch、binding 或执行证据。回滚先停新 consumer 写入并处置在途票据，保留可查终态和已确认反馈记录，随后回退 owner 与运行时并轮换 epoch；保留原生入口及已审核适用的旧 standing 规则，不把旧拒绝/撤销变成批准。真实崩溃、迁移与回滚须依后续验收执行，本文不作为已运行证明。

[联合契约比较器](../../lib/guard/contracts/interaction-link-v1.js) 和[合成用例](../../test/interaction-link-contract.test.js) 验证 owner 记录内的完整 CallIdentity 与 bindingRef、Review 中的同一调用与 authority epoch、请求的完整交互 key/原 epochs/scope/revision，以及与适配器提供的当前 owner 描述和绑定的比较。session scope 此切片只支持原调用会话；主会话代看子票仍由独立可信 scope 映射处理，不能把值改写成同一会话。`metadata_match` 只比较可信方传入的声明，不签发 grant；模型建议和回执不补任何缺失字段。此函数只处理执行关联，不限制独立问卷、拒绝或退回；也不证明 owner 是否仍活跃、当前权限、反馈已送达、票据未过期及一次能力未消费。审查截止、票据有效期和提交绑定有效期分别由相应阶段检查，合成比较只检查最后者。

## 同一尝试的阶段转换

[阶段表](../../lib/guard/contracts/consent-phase-v1.js) 仅规定**执行资格的描述**，不记录决定或执行结果，不签发一次授权，不检查时钟、不执行 IO。`null` 表示已知事件在当前阶段不适用，不等于成功或有效权限。事件只可由可信运行时基于事实产生，UI 或模型词汇不直接映射为事件。

- `awaiting_decision`：确认决定和 outbox 已共同持久化后，非空反馈进入 `pending_delivery`，无反馈进入 `pending_validation`。明确确认未写入时留在原状态、不唤醒；只能在原票仍有效且同一操作经 owner 核查的前提下重试。提交状态不可核实时关闭本次执行资格、回查原回执，不能自动重放。拒绝、退回与取消不进入执行阶段，其反馈走独立投递状态。
- `pending_delivery`：只在确认整条反馈已进入该 Agent 的消息通道后才到 `pending_validation`；失败或未知都关闭执行资格。交付核查仍可更新持久反馈状态，但不能重开资格。不借回执、单纯唤醒或历史结果跳过投递。
- `pending_validation`：在原授权、政策、调用和对象都复验成功后才可描述为 `claimable`。查回历史回执不会触发验证。`host_consumption_recorded` 仅描述真实执行入口已经原子消费能力，并非执行成功；只允许从 claimable 进入 consumed。已经消费的记录永不恢复；实际工具结果独立记录。
- 调用取消、票据或绑定过期、authority/policy 变化、来源换代或宿主重启均关闭未消费资格。审查超时不直接映射为票据事件；若可信 validator 允许转人工，须单独建立确认期限。不得用一个阶段的时钟延长另一个阶段。超时和竞争的次序仍由 owner CAS 与实际执行入口保证，纯表不提供此保证。

## 未覆盖

宿主句柄生命周期、零副作用准备、已使用记录、取消与实际入口的原子消费在后续 MP10/MP14；纯比较没有可重放许可。重启后不恢复旧 waiter、一次 grant 或执行对象，历史记录只供审计。已批准、执行许可、真实结果分列。脚本、动态导入、远端后端与后台任务的原子覆盖尚未实测。使用 [synthetic golden](../../test/fixtures/contracts/execution-binding-v1.json) 和 [契约测试](../../test/guard-contracts.test.js)；不据此宣称 MP02 全量或 G1 完成。
