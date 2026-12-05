# MP10 部分：宿主能力只读探针

依据计划 §10.2 与 §20 CAP00–CAP02。第三仓写入未获授权，因此这里只交付**探针与精确方案**，Host 保持 `partial`。

## 探针做什么

[脚本](../../scripts/probe-host-capabilities.mjs) 读取已安装 `@deepseek-ai/dsh` 的包元数据与入口源码文本，判断某个公开成员是否存在。它**不 import 宿主模块、不调用任何宿主 API、不打开页面、不读写信箱或 Profile**——导入宿主可能触发副作用，所以证据等级明确限定为 contract/source，而不是 host smoke。

```bash
node scripts/probe-host-capabilities.mjs [--host <dsh-package-dir>] [--json]
```

退出码：0 = 探针已运行；2 = 声明的宿主包不存在。

## 2026-12-05 实测（`@deepseek-ai/dsh` 0.2.2-rc.5）

| 能力 | 结果 | 说明 |
| --- | --- | --- |
| `CAP01.approval.request` | 存在 | 只能**新建**审批请求，不能结算已存在的待办 |
| `CAP01.approval.settle-existing` | **缺失** | 缺少按 owner 句柄结算已枚举待办的公开入口 |
| `CAP01.remote.pending-events` | 存在 | 仅给出 event 与 agentId，没有 resolver 句柄 |
| `CAP01.remote.resolver-handle` | **缺失** | 缺少同一 live 请求的 owner 签发句柄 |
| `CAP02.questions.answer` | 存在 | 仅适用于可继续的提问 |
| `CAP02.questions.live-root` | 存在 | 能把回答绑定到精确的 live 根 Agent |

## 精确缺口与最小方案（需第三仓授权）

要实现「原生全量交互」，Host 侧需要补两个公开成员，且都必须是 owner 签发、按请求限域、可失效的：

1. **同一 live 请求的句柄**：`getPendingRemoteEvents()` 目前只返回 `{event, agentId}`。需要追加一个不透明句柄，绑定该请求的 origin、attempt 与当前 epoch；重连/重载后旧句柄必须失效。
2. **条件结算**：新增一个以该句柄为参数的 settle/cancel 入口，内部以原 resolver 为唯一结算者，重复或过期句柄必须失败而不是静默成功。

子票（CAP02）不需要新入口：现有 `assertLiveRoot` 会拒绝子代理来源，正确做法是保留「不代答」并显示原会话入口；跨树交接若要做，必须显式传递原始 attempt 与发起者身份。

## 完整提案

两个成员的类型、失败码、七条不变量与 A1–A8 验收清单见 [Host 侧最小 API 提案](host-api-proposal-cap01.md)。

## 边界

- 本探针只证明「源码文本里有/没有这个标识符」，不证明其语义、线程安全或权限正确。
- 真正接入前仍需 host smoke（启动真实宿主、抓取实际返回形状），本轮未做。
- 通知插件侧另有一份 CAP01–CAP04 记录（该仓 `docs/compatibility-matrix.md`），两者视角不同、互不替代；本探针不改动 Host、不安装组件、不连生产渠道。
