# Host 侧最小 API 提案（CAP01 原生全量交互）

依据计划 §10.2、§20 CAP01 与 [宿主能力探针](host-capability-probe.md) 的实测结果。**本文件只是提案，不是已实现能力**；第三仓（Host）写入未获授权，DE 侧已交付探针与精确方案，Host 状态保持 `partial`。

## 实测缺口

`@deepseek-ai/dsh` `0.2.2-rc.5` 上：

- `ApprovalService.request()` 只能**新建**审批请求，无法结算一个已存在的待办；
- `TypertGateway.getPendingRemoteEvents()` 只返回 `event` 与 `agentId`，没有指向同一 live 请求的句柄；
- `UserQuestionService.answer()` 与 `assertLiveRoot()` 存在，但只适用于「可继续的提问」，且会拒绝子代理来源。

因此「原生全量交互」（跨端枚举 + 结算同一张待办）在现有公开 API 下无法实现，插件只能退回原会话入口。

## 提案（两个成员）

```ts
interface LiveRequestHandle {
  readonly opaque: string        // 不透明、不可伪造、不可跨请求复用
  readonly agentId: string
  readonly issuedAt: number      // 单调时钟
  readonly expiresAt: number     // 与该请求当前阶段一致，不超过宿主上限
}

// 1) 枚举时附带句柄，而不是只给 event
interface PendingEvent {
  readonly event: unknown
  readonly agentId: string
  readonly handle: LiveRequestHandle   // 新增
}

// 2) 条件结算/取消：唯一结算者仍是原 resolver
type SettleOutcome =
  | { ok: true; ack: string; settledBy: string; settledAt: number }
  | { ok: false; code: SettleFailure }
// 客户端可在应答丢失后用同一 (handle, idempotencyKey) 重试；键相同且决定相同则返回原结果，
// 键相同但决定不同返回 payload_invalid，键不同视为新操作。

declare function settleLiveRequest(
  handle: LiveRequestHandle,
  decision: { kind: 'approve' | 'reject' | 'return_for_edit' | 'answer'; payload: unknown },
  idempotencyKey: string,
  ctx: { actor: unknown; authorization: unknown },
): Promise<SettleOutcome>
```

失败码（必须精确，不能合并成布尔）：`stale_handle`、`handle_expired`、`already_settled`、`not_owner`、`child_ticket_unsupported`、`payload_invalid`、`request_cancelled`。

**判定顺序（避免同一个句柄在不同不变量下给出矛盾结论）**：

1. 句柄结构/基因是否仍有效 → `stale_handle` / `handle_expired`；
2. 结算者是否该请求的原始 owner → `not_owner`；
3. 该请求来源是否为子代理 → `child_ticket_unsupported`；
4. 载荷是否合法 → `payload_invalid`；
5. 该请求是否已被取消 → `request_cancelled`；
6. 是否已结算 → `already_settled`（同一 `idempotencyKey` + 同一决定则返回原 `ack`/`settledBy`，不报错）。

即：**先判句柄有效性，再判人，再判票，最后判状态**。一个已被结算但句柄仍结构有效的请求返回 `already_settled`；一旦宿主发生重载/重启/epoch 轮换使句柄失效，则优先返回 `stale_handle`，不再声称「已结算」。

## 不变量

1. **owner 签发**：句柄只能由原 resolver 所属 owner 在枚举时签发，插件与客户端都无法构造。
2. **同一请求**：句柄绑定 origin、agentId、attempt 与当前 epoch；不能用于另一请求或另一代际。
3. **单次结算**：并发两次结算只有一个成功，另一个必须是 `already_settled`，不允许静默成功。
4. **不做常驻授权**：句柄一次性；结算后立即失效，不产生「总是允许」的跨请求权限。
5. **子票不代答**：子代理来源的请求继续返回 `child_ticket_unsupported`，插件显示原会话入口。
6. **重载即失效**：页面重载、重连、宿主重启、epoch 轮换后旧句柄失效，不得复活。
7. **宿主权限独立**：即使结算成功，实际执行仍由宿主自身权限/沙箱判定，结算回执不等于执行成功。
8. **结算者必须是原 owner**：结算身份须与该请求原始 owner（发起上下文）一致；同树其它成员、父会话或任意管理员凭据都不得代答，违反返回 `not_owner`。
9. **子票不签句柄**：枚举阶段就不得为子代理来源的请求签出可结算句柄（可仅返回不可结算的指示项）；即便误签，结算也必须返回 `child_ticket_unsupported`。

## 验收清单（须在 Host 侧或 host smoke 中逐条证明）

| 编号 | 场景 | 期望 |
| --- | --- | --- |
| A1 | 同会话多条待办 | 每条都有独立句柄，结算其一不影响其余 |
| A2 | 两窗同时结算同一请求 | 一成功一 `already_settled`，只产生一次决定 |
| A3 | 结算与用户取消竞争 | 终态唯一，晚到一方拿到明确失败码 |
| A4 | 页面重载后使用旧句柄 | `stale_handle`/`handle_expired`，不产生决定 |
| A5 | 宿主重启后使用旧句柄 | 同上，且不恢复任何一次授权 |
| A6 | 子代理发起的请求 | `child_ticket_unsupported`，不被父会话代答 |
| A7 | 载荷非法（校验失败） | `payload_invalid`，不部分提交 |
| A8 | 结算成功但执行被宿主拒绝 | 回执与执行结果分开显示，不把回执当执行成功 |
| A9 | 非 owner（同树兄弟/父会话/管理员凭据）尝试结算 | `not_owner`，不产生决定 |
| A10 | 应答丢失后用同一 `idempotencyKey` 重试 | 返回原 `ack` 与 `settledBy`，不重复产生决定 |
| A11 | 同一句柄但换一个 `idempotencyKey` 重试 | 按判定顺序返回 `already_settled`，不产生第二个决定 |

## 非目标

跨机器发现、跨 Host 身份转发、子票跨树交接、面向第三方的开放鉴权均不在本提案范围；这些需要各自独立的授权与验收。

## 兼容

当两个成员都不存在时，插件保持当前行为：显示原会话入口，不假装能枚举或结算（这正是 `0.2.2-rc.5` 的现状）。新增成员必须是**可选能力探测**，不能把旧宿主变成启动失败。

## 状态

- DE 侧：探针与本文已交付；`docs/design/host-capability-probe.md` 记录实测。
- Host 侧：未改动（无第三仓写入授权）。
- 因此 CAP01 记 **partial**，GM/G2 不能据此判定通过。
