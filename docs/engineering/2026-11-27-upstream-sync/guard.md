# 上游 guard / 正确性提交在本分支的适用性（2026-11-27）

范围：`upstream/main`（zuosus fork）相对本分支上次同步基线 `ea2cd1b` 之后、与 guard 边界和决策点正确性相关的 13 个提交。
方法：逐个 `git show <sha>` 读真实改动；再在本分支用 grep/read 找对应实现，给出 `file:line` 证据；必要时跑本地复现脚本。`git cherry HEAD upstream/main ea2cd1b` 用来识别「补丁已完全等价存在」的提交（输出 `-`）。

**结论摘要**

1. 13 项里 **7 项已具备或明确不适用**（`00b467d`、`6e6ceb5`、`31915ad`、`c403127`、`b233227`、`9a9f6ec`、`475bf68`），不需要合并动作。
2. **唯一一处真实残留缺陷**在 `8fdbe50`：本分支已收集全部补丁目标，但没有把 `*** Move File: 源 → 目标` 拆成两个路径，导致「移动到工作区外」被当成界内（本地已复现）。
3. `e3174c7`（turnStop 缺席即降级）与本分支口径**冲突**，是设计选择而非缺陷修复；可选改进只剩「别把判不出来的 stop 记成正常裁决」。
4. `0d80604`（danger-full-access 交决策模型）与 `905e2ee`（问题分片）是**新功能/防御性能力**，不属于「上游修了而我们漏了」，需产品决策与授权后才做。
5. `0c7020e` 的价值是一张**清单**：将来采纳任何上游新配置项，必须同步登记进 `patchDiffersFromServer`，否则配置拨了也发不出请求。

| 上游提交 | 主题 | 本分支判定 | 合并方式 | 成本 | 风险 | 建议 |
|---|---|---|---|---|---|---|
| `8fdbe50` | 多目标补丁越界不被首个界内目标掩盖 | 主体已具备，Move File 箭头写法残留 | 手写（复制上游 split 逻辑 + 测试） | S | 低 | **P1** |
| `00b467d` | 预设隔离域用 `agentPresets.serviceFor` | 关键能力已具备（不回落根 ctx，更严格） | 不做 | — | — | 不做 |
| `475bf68` | `approval/request` 监听必须 prepend | 不适用（本分支无该监听） | 不做，记为教训 | — | — | 不做 |
| `0d80604` | danger-full-access 交决策模型裁决 | 新功能，本分支无此开关 | 需重新设计并授权 | L | 放宽审批边界 | P2/待授权 |
| `9a9f6ec` | 升权裁决写遥测 | 依赖 `0d80604`，本分支无该裁决 | 随 `0d80604` 一起或不做 | — | — | 不做 |
| `6e6ceb5` | route 只判工具结果之后的机械步骤 | 已具备（补丁等价） | 不做 | — | — | 不做 |
| `ace6e7e` | translate 的 observe/缓存/归属 | 已具备（补丁等价） | 不做 | — | — | 不做 |
| `e3174c7` | turnStop 边界问句缺席改成 degraded | 口径冲突 | 不合并；可选剥离「统计污染」部分 | M | 统计口径变化 | P2/需决策 |
| `31915ad` | 技能选择同项裁决 | 已具备 | 不做 | — | — | 不做 |
| `c403127` | `skillPick.decide` 补 `input` 形参 | 已具备 | 不做 | — | — | 不做 |
| `b233227` | stats 未知 token / 分母对账 / 基线去插补 | 统计部分已具备，遥测部分不适用 | 不做 | — | — | 不做 |
| `0c7020e` | 新配置项必须登记 `patchDiffersFromServer` | 结构已具备，无可补字段 | 不做；作为采纳清单 | — | — | 不做 |
| `905e2ee` | 按单请求问题上限拆问题集 | 本分支无该约束来源 | 随 provider 采纳一起做 | M | 无（防御性） | P2 |

---

## 8fdbe50 fix(scope): 多目标补丁的越界目标不再被首个界内目标掩盖

**上游问题**：`pathTargetOf` 只取第一个 `*** ... File:`，同一份补丁里越界目标排在界内目标之后时，`outside-workspace` 整段不触发，本该交还宿主的越界写入被静默送进决策模型。

**本分支现状**：主体已具备。`lib/scope.js:34` 有 `pathTargetsOf`（收集全部目标），`lib/scope.js:50` 的 `classifyWorkspaceTarget` 用 `outside.length` 判定「任一越界即越界」，`lib/scope.js:46` 保留 `pathTargetOf` 的单目标语义。本地复现（`node -e` 调 `classifyWorkspaceTarget`，roots=`["/w/repo"]`）：

```text
two targets, outside second   => kind: outside-workspace   outside: ["/w/outside.txt"]
move, target outside (arrow)  => kind: none                outside: []
move, target outside (ascii)  => kind: none                outside: []
move, source outside (arrow)  => kind: outside-workspace   outside: ["/w/outside.txt → /w/repo/b.txt"]
```

**残留缺陷**：`lib/scope.js:39` 的正则把 `*** Move File: a → b` 整行当成**一个**路径。落在后面的目标越界时（`*** Move File: /w/repo/a.txt → /w/outside/b.txt`），字符串以界内路径开头，`isUnderRoots` 认为它在根内 → `kind: none`。这正是上游修的那一类「同一危险目标因写法不同而消失」。源越界那条之所以判对，是因为字符串以越界路径开头——属巧合而非正确。

**合并方式**：照上游 `pathTargetsOf` 的做法，对捕获内容按 `/\s*(?:→|->)\s*/u` 拆分；`test/scope.test.js` 补 2 条（目标越界、源与目标都界内）。**注意**：本分支 `apply_patch` 的字面语法在本机 DSH 构建里没有找到（`grep -rn "Move File"` 在宿主包内无命中），所以这条是**契约完备性**修复，不是已观测线上事故。成本 S、风险低，建议 P1（便宜且方向明确），由用户在下一轮决定是否动手。

## 00b467d fix(guard): 预设隔离域里的宿主服务改用 agentPresets.serviceFor

**上游要的能力已具备，但不是「与上游顺序一致」。** `lib/guard/context.js:13` 的 `guardService` 先问 `agentPresets.serviceFor(agent, name)`（`:16-22`，命中记 `sources[name]="preset"`）——这正是 `00b467d` 的关键一步（能穿预设隔离域），因此不需要合并。

差异要说清：本分支在「有 actor、但 serviceFor 与 `actor.get` 都取不到」时**直接返回 `undefined`**（`lib/guard/context.js:27-28`，`sources="actor-unavailable"`），**不回落**根 `ctx.get`；根 ctx 那条只在 `agent?.ctx` 为空的 legacy 分支才走（`:30-32`）。上游第三步则是无条件 `ctx.get?.(name)`。本分支是刻意更严格，且有测试钉住：`test/guard-scoped-context.test.js:200-207` 断言 actor getter 缺失或抛错时 `rootCalls === 0`，不重试更宽的根上下文。

判定仍是**无需动作**：结论（该缺陷在本分支不存在）成立，理由是「serviceFor 优先已实现 + 取不到时保守失败」，不是「顺序与上游逐字一致」。

## 475bf68 fix(guard): approval/request 必须 prepend

不适用。该缺陷属于上游新功能 `0d80604`（dangerFullAccessDecider）的注册顺序：宿主按注册顺序问监听器，`ctx.on` 追加注册的监听器永远轮不到。本分支不监听 `approval/request`——`lib/guard/listener.js:486` 只注册 `tools/pre-execute`，`:138` 注册 `tools/result`。

**教训**（值得记进契约）：若将来在本分支加「审批卡在被展示前先裁决」这类能力，只能用 prepend 注册，否则开关打开也不生效，且现象是「加了开关还在弹卡」而不是报错。上游的排查路径（config 里开关为 false + 遥测里 tag 计数为 0）也可复用。

## 0d80604 feat(guard): danger-full-access 交决策模型裁决

新功能，本分支没有。`grep -rn "dangerFullAccess" lib/` 无开关实现；`lib/guard/policy.js` 对 `privileged` 一律交宿主审批（`lib/guard/policy.js:15-16` 的 never/通道不可用分支之上）。上游实现要点：宿主的沙箱升权卡走 `approval/request`、不经过 `tools/pre-execute`，所以调 enforce 也不影响它；`dangerFullAccessDecider` 默认关，只放行不拒绝（宿主把任何非 `allowed-once` 当用户拒绝），与工具守卫共用 `adjudicateAuthorize`。

**建议 P2/待授权**：这是**放宽审批边界**的产品能力，还牵涉配置页风险对话框、DEFAULTS/schema/PUT 白名单四处落盘、13+7 条测试，成本 L，必须由用户决定是否要，不在本次评估里顺手做。

## 9a9f6ec feat(guard): 升权裁决也写遥测

本分支没有这个裁决，所以没有填报点。需要区分两件事：本分支删掉的是**匿名上报 / 安装 ID / 心跳**，本地审计 `telemetry.jsonl` 仍在写（`lib/index.js:1501` 的 `recordTelemetry`，tag 有 `guard`、`adapter/<point>` 等，见 `lib/index.js:2969`、`lib/index.js:3054`）。因此这条不是「遥测能力缺失」而不适用，而是它记录的对象——`0d80604` 引入的 danger-full-access 裁决——在本分支不存在；若将来采纳 `0d80604`，它应当与本地审计一起落地。

## 6e6ceb5 fix(route): 只对工具结果之后的机械步骤判断

已具备，且是**本分支先做、上游 cherry-pick 走**的：本分支 `77759f3` 即该修复，`git cherry HEAD upstream/main ea2cd1b` 对它输出 `-`（补丁等价存在）。实现见 `lib/adapters/route.js:59` `lastRelevantKind`（三态：`after-user-message` / `after-tool-result` / 读不到）与 `:101` 的闸3。

## ace6e7e fix(translate): 修复 observe 语义、缓存碰撞与会话归属

已具备，同为上游 cherry-pick 自本分支，`git cherry` 输出 `-`。实现见 `lib/adapters/translate.js`。

## e3174c7 fix(turnStop): 端点不答边界问句时整点降级

**口径冲突，不是漏修**。本分支的做法是缺席即保守收束：`lib/points/spec.js:645-650`，`awaiting === undefined` 直接返回 `kind: "stop"`，理由写在 `:640-644`（边界未知时续轮等于替用户顶掉选择权）。上游放弃这条，改成三件事：`points/spec.js` 返回 `{ degraded: "turnstop-boundary-question-unavailable" }` 不留裁决、`engine.js` 与 answer-shape-mismatch 共用降级记录、`adapters/agent.js` 记住该端点跑不了本点（provider|baseUrl|model 变即重试，30 分钟 TTL）。

**可选改进（P2，需决策）**：本分支「因缺席而 stop」会把协议不兼容记成一次正常 stop 裁决，污染决策历史与统计构成——这是上游批评的点，也确实成立。若采纳，**只取「降级记录 + 不做裁决」这一半**，是否保留「缺席即不续轮」的行为由产品决定：不续轮是保守的正确方向，问题只在别把它说成裁决。

## 31915ad / c403127 技能选择

均已具备。`lib/points/spec.js:764` 的签名是 `decide(parsed, cfg, input)`（形参已补），`:778` 有 `parsed.best === input?.requested` → `allow` 的同项裁决，`:770-780` 还包含 `__none__` 保留键与旧值 `none` 的兼容处理——比上游 cherry-pick 过去的版本更全。上游 `c403127` 本身就是从本分支 cherry-pick 过去后**丢了一半**再补回。

## b233227 fix(stats): 未知 token 不记零、分母对账与缓存基线去插补

统计部分已具备（该提交同样是 cherry-pick 自本分支）：`lib/stats.js:206` `outputTokensMissing`、`:481-493` `attempts = requests + degraded` 与 `outputTokensUnmeasured` 独立累计、`:557-560` `estimatedBaselineMissing`、`:646` 平均 output 只用有计量请求作分母。遥测段（匿名心跳改报上一自然日）不适用。

## 0c7020e fix(client): 新配置项必须登记进 patchDiffersFromServer

结构已具备：`lib/client.js:3332` 的 `patchDiffersFromServer(patch, view, fields)`，调用点在 `lib/client.js:7392`。本分支没有上游那批新配置项（backup model、dangerFullAccessDecider 等），因此**没有可补的字段**。

**价值是清单**：将来在本分支新增任何「配置页可拨、要发请求」的字段，必须同时登进该函数，否则控件拨了不发请求——上游这次就是踩第 N 次才补的。采纳新配置项时按此核对。

## 905e2ee fix(provider): 按单请求问题上限拆问题集

本分支无该约束来源。`lib/client.js:2222` 一次请求体带该决策点的全部问题（2-4 个）；本分支 provider 目录（`lib/providers.js:198-421`：systemone、bamboonode、siliconflow、siliconflow-intl、perplexity、openrouter、bailian、tokenhub、custom）里没有声明 `max_questions` 的服务。上游触发条件是它新增的 `decisionmodels` 预设（`lib/providers.json` 里 `s1-fast` 的 `max_questions: 1`）——`400 too_many_questions` 被静默降级，面板显示「已连接」但守卫从未生效。

**建议 P2**：只有在采纳上游 `decisionmodels` / `openai-decisions` / `google-decisions` 预设时才**必须**一起做分片；否则属防御性能力，价值低于成本。

---

## 需要队长/用户决策的分歧点

1. `8fdbe50` 的 Move File 箭头拆分是否现在就补（P1、S 成本、契约完备性而非已观测事故）。
2. `e3174c7` 是否只采纳「降级记录」，保留本分支「缺席即不续轮」的行为。
3. `0d80604`（danger-full-access 交决策模型）与 `905e2ee`（问题分片）是否进入待办；前者是审批边界的放宽，必须由用户授权。
