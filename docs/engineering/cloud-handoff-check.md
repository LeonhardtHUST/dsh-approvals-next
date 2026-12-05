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

- 决策引擎（`dbcbcaf`）：`identical` 2、`diverged` 5、`missing` 0，退出码 0。差异项即此前记录的「保留本地同树审批边界」等冲突解决提交。
- 通知插件（`aeb3a6e`）：`identical` 4、`missing` 0，退出码 0——四个云端提交在本地逐字节等价。

## 边界

patch-id 相同只说明**改动等价**，不说明该提交经过验证、不含缺陷或已推送；`diverged` 的语义正确性仍需人工审阅并有对应记录。脚本也不检查后续本地追加提交（例如本仓在交接之后新增的契约与修复切片）。
