# 云端→本地交接校验（可重复执行）

[脚本](../../scripts/verify-cloud-handoff.mjs) 按 `CLOUD_COMMITS.json` 逐项核对本仓是否真的落地了对应云端提交。它**只读**本地对象库：不 fetch、不 rebase、不改历史；云端与本地的 commit 都必须已在本地可达。

## 判定

对每个云端提交：

- `identical`：本地存在同 subject 的提交，且与云端提交的 patch-id 相同（内容一致）。
- `diverged`：本地有同 subject 提交但 patch 不同——通常是冲突解决或有意保留本地修复，需要人工确认差异内容。
- `missing` / `cloud-object-absent`：找不到对应本地提交，或云端对象不在本仓，**退出码 1**。

`diverged` 不视为失败，但必须能被解释；脚本不会把「有同名提交」当成「已正确应用」。

## 用法

```bash
node scripts/verify-cloud-handoff.mjs \
  --manifest <handoff>/CLOUD_COMMITS.json --repo-key de|notifier [--json]
```

## 2026-12-05 实测

- 决策引擎（`f44fe2d`）：`identical` 2、`diverged` 5、`missing` 0，退出码 0。`--explain` 给出每项的文件级差异：

  | 云端 | 本地 | 文件级差异 | 可解释原因 |
  | --- | --- | --- | --- |
  | `3e3891f` | `0a94ec4` | 无单侧新增文件，2 个共有文件内容不同 | 同规模改写（54/56 行），冲突解决 |
  | `6290332` | `e97285b` | 本地多 `test/guard-consent-survey.test.js`(+42) | 库代码一致，本地补问卷回归 |
  | `5d6a3a9` | `cfa6403` | 本地多 `lib/guard/consent-panel.js`、`test/guard-consent-panel.test.js`；`consent-queue.js`(212 vs 100)、`listener.js`(198 vs 140) 规模更大 | 保留本地同树审批边界 |
  | `32d2e9e` | `e4c525d` | 无单侧新增文件，`listener.js`(42 vs 29)、`test/guard-session-allowlist.test.js`(94 vs 54) 更大 | 保留本地规则匹配与签名修复 |
  | `eb59caf` | `00b89cd` | 单个文档文件 | 文档措辞差异 |

- 通知插件（`aeb3a6e`）：`identical` 4、`missing` 0，退出码 0——四个云端提交在本地逐字节等价。

## 边界

patch-id 相同只说明**改动等价**，不说明该提交经过验证、不含缺陷或已推送；`diverged` 的语义正确性仍需人工审阅并有对应记录。脚本也不检查后续本地追加提交（例如本仓在交接之后新增的契约与修复切片）。
