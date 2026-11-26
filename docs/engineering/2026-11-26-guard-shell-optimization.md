# 2026-11-26 shell 审批优化实施记录与评估

> 分支：`feat/guard-shell-classification`（基线 `d63f00c`，实施 HEAD `d1756fd`）。
>
> 性质：实现记录与评估，不是发布说明。未修改本机全局配置、未安装到 profile、未推送、未发布。
>
> 数据：`$DSH_HOME/plugins/dsh-decision-engine` 的 2026-11-25/26 审批日志、遥测、统计和会话明细；覆盖率数字来自本地只读重放，未把原始命令/路径写入仓库。

## 0. 结果摘要

| 项 | 结果 |
|---|---|
| P1a 段级危险词 | 已实现并提交；真实 `sudo`/`rm` 等仍命中，只读 grep 的模式参数不再本地误判 |
| P1b 只读契约切片 | 已实现安全重定向、`cd`（相对 + workspace roots）、`sort/uniq/cut/tr`；审计补 `shell` 与 `requestedMode` |
| P2 日志 NUL 容错 | decision-store / stats-store / telemetry 读取统一经 `lib/log-line.js`；写入端未改 |
| P2 回退尾延迟 | 已评估，未改配置；建议授权后 canary `guardDeadlineMs` + 低延迟回退路由 |
| P3 非 bash 工具 | 已评估；建议只考虑 `ego_snapshot`/`ego_wait` 等只读子集，本轮不实现 |
| 覆盖率脚本 | `scripts/audit-shell-coverage.mjs` 可复跑 189/4 173（4.53%）与 25/757（3.30%）；`sed -n` 评估为不划算 |
| 合并/隔离 canary | main `--ff-only` 到 `1c8d92e`（含覆盖率脚本）；隔离 `canary` profile 安装并做 listener/安装包级 canary；live host 启动未监听，未完成 |
| 验证 | `node --test --test-timeout=60000 test/*.test.js` 1509/1509；接线检查通过；独立只读复核判定可合并 |

提交：

- `5d3a328` fix(guard): 按命令词识别危险 shell 调用
- `fb93cbb` feat(guard): 审计记录 shell 命令族
- `0f3d4d0` feat(guard): 扩展只读 bash 契约切片
- `e5d9d4e` fix(log): 容忍 NUL 前缀的日志首记录
- `9c6ed35` feat(guard): 审计补充 requestedMode 与只读命中
- `7d6e3f1` fix(log): 统计与遥测读取容忍 NUL 前缀
- `d1756fd` fix(guard): 保持 shell 工具旧正则口径（复核后修正）
- `21c1854` feat(audit): 增加可复现 shell 覆盖率脚本
- `1c8d92e` docs(engineering): 校正主 profile 与独立复核记录

## 1. P1a 段级危险词

问题：旧实现用裸词正则扫整条命令，`grep -nE 'sudo -u|rm -f'` 的模式参数也会被判 privileged/destructive，`never` 下直接拒绝。

实现：`lib/guard/shell-words.js` 独立轻量词法器。

- 只对可证明“参数只是数据”的只读命令（grep、ls、echo、sort、Get-ChildItem 等）跳过危险词匹配；未知命令、包装器、解释器仍整段原始扫描。
- 文件重定向、here-doc、命令替换/反引号、控制字符、无法配平引号 → 回退整条原始扫描。
- shell 代码承载（`bash/sh -c`、`eval`、`pwsh -Command`）递归解析；非 shell 代码承载（`python -c`、`node -e` 等）按原口径扫 payload。
- `shell` 工具方言未知，保持旧正则原文口径（复核后修正）。
- 只保留一级命令名和布尔标记到审计，不写参数/路径。

验证：`test/guard-shell-words.test.js` 覆盖 grep/echo/cat/Get-* 反例，真实 `sudo/rm/git rm/git reset/git clean -fdx`、包装器、`find -exec`、`xargs`、代码承载、文件重定向正例；`guard-*.test.js` 全绿。

已知残余（不是本次引入的新回归）：`git -c x=y reset --hard` 仍漏；`git clean -nf` 仍可能被判 destructive；`man sudo`/`man rm` 仍误判；`python -c 'os.system("rm …")'` 引号内不命中；`rg --pre /bin/rm` 不做 basename 匹配；经变量/别名承载的命令词仍漏。上述都保持 fail-closed 或维持旧行为，未用放宽换通过。

## 2. P1b 只读契约切片

扩展 `lib/guard/readonly-shell.js`：

- 安全重定向：`2>/dev/null`、`2>&1`、`>/dev/null`、`>>/dev/null`、`2>&-`；`> file`、`<`、here-doc、`>|`、`&>` 仍拒绝。
- `cd`：相对路径 + workspace roots 内绝对路径；`..`、变量、通配、`cd -`、roots 外绝对路径拒绝。
- 路径：根目录内的绝对路径可用于只读命令；`/workspace` 不能匹配 `/workspace-other`。
- 新增 `sort/uniq/cut/tr` 严格参数文法：`sort -o`、`--compress-program`、`uniq` 输出文件、`cut` 文件重定向、`tr` 无管道均拒绝。

覆盖率（本地只读重放，**上界**：以会话 cwd 作为 workspace root）：

| 窗口 | bash 调用 | 命中 | 比例 |
|---|---:|---:|---:|
| 当前安装窗口 | 757 | 25 | 3.3% |
| 合并窗口 | 4 173 | 189 | 4.5% |
| 不带 roots | 4 173 | 17 | 0.4% |

**目标 ≥10% 未达成，也不建议硬凑。** 剩余主要是 `sed`、`git status/diff`、`node/python` 等：`git status` 会刷新 index，`git diff` 可能触发 textconv，`sed` 的 `w`/`e` 命令会写文件或执行，`node/python -c` 是任意代码；把它们本地放行是把“只读”说成不成立的事。下一步若继续，应单独设计 `sed -n` 受限文法或换成本模型，并接受覆盖率可能仍低于 10%。

另：`workspaceRoots` 仅在宿主 `sandboxPolicy.resolve()` 返回 workspaceRoot 时非空；当前窗口是 `danger-full-access`，真实 roots 是否为空尚未在线验证，因此上表是上界，不是线上已实现收益。

### 2.1 可复现的覆盖率脚本

新增 `scripts/audit-shell-coverage.mjs`：只读 `$DSH_HOME` 的遥测、明细和会话 transcript，按 bash 调用重放 `readOnlyShellContract`，只输出族、命中率和粗粒度未命中原因（`syntax`/`unlisted`/`argument`），不输出原始命令/路径/会话 ID。

```
node scripts/audit-shell-coverage.mjs --dsh-home /root/.dsh \
  --since 2026-11-25T14:30:00Z --until 2026-11-26T02:54:30Z
```

实测输出：4 173 条 bash，189 命中（4.53%），不带 roots 17（0.41%）；未命中 `syntax` 2 586、`unlisted` 820、`argument` 578。当前窗口 757 条，25 命中（3.30%），不带 roots 1（0.13%）。这些数字与 2026-11-26 审计一致，可由脚本复跑。

### 2.2 `sed -n` 受限文法评估

同一样本中 sed 共 31 条（25 条带 `-n`，6 条脚本是简单的 `1,120p` 这类范围打印）。即使把这 6 条全部安全纳入，合并窗口命中率也只从 4.53% 升到约 4.67%（+0.14%），当前窗口最多 +0.13%。为这点收益引入 sed 文法（必须排除 `w/e/r/s///w`、`-i`、`-f` 等写/执行面）不划算，**本轮不实现**；若以后 sed 形态占比明显上升，再单独设计并复核。

## 3. P2 日志 NUL 容错

现场：进程切换边界出现几百到一千多字节 NUL，下一条合法 JSON 被粘在同一行，旧读取端整条丢弃。

根因（有证据）：WSL2 发行版非正常停止时 ext4「元数据已提交、数据未写回」的尾巴；不是 writer、轮转或多进程并发。未定位具体 Windows 侧动作（休眠/强制停止/断电）。

修复：

- 新增 `lib/log-line.js`：`parseJsonlLine()` 剥掉行首/行尾 NUL 与控制字符再解析；行中间 NUL、半行、非法 JSON 仍跳过；正常行行为不变。
- `decision-store` 两条读取路径、`stats-store` 五条读取路径全部接入；写入/轮转未改。
- 测试覆盖 NUL 前缀/后缀、行中间 NUL、半行、空行；真机三处零区字节级回放均能读回首条记录。

## 4. P2 回退尾延迟评估（未改配置）

当前窗口 28 次回退全部完成、0 失败：

- 会话回退 15 次，自身 p50 3.24 s / p90 7.74 s；
- 配置回退 13 次（`deepseek-account/deepseek-flash`），自身 p50 0.98 s / p90 1.21 s；
- 对照窗口 4 次回退 20 s 超时直接 deny。

建议（需单独授权，本轮未改）：

1. 回退路由优先 `deepseek-account/deepseek-flash`，`guardFallback=model`；低延迟路由也会拒绝只读 `node -e`，需接受保守拒绝。
2. 加 `guardDeadlineMs`（建议 8–10 s）作为主模型 + 回退共享预算；代码已支持，只改配置并 canary。
3. 保持 fail-closed：不把网络失败洗成 ask，不因减少 deny 放宽 unknown-effect。

`hostFinalAction` 仍由宿主动作决定；DSH 的 post-execute 事件当前只提供 `result` 与 `approvalOutcome`，没有 `hostFinalAction`，所以审计保持 `unknown`，不把插件 defer 写成“宿主已执行/已批准”。

## 5. P3 非 bash 工具评估（本轮不实现）

当前窗口非 bash 模型调用约 77 次：`ego_*` 69、`spawn_team_member` 4、`plugin_manager` 3、`web_search` 1。

可评估的只读子集：

- `ego_snapshot`、`ego_page_info`、`ego_read_element`、`ego_wait`/`ego_wait_for_selector`/`ego_wait_for_response`/`ego_wait_for_url`；`ego_tabs` 仅 `action:list`。
- 这些需要 ego 工具参数 schema 与宿主执行语义的稳定证据，不能仅按名字放行。

不建议按只读放行：

- `ego_js`/`ego_cdp`/`ego_cli`/`ego_script`（任意代码）、`ego_navigate`（外网/页面加载）、`ego_click`/`ego_fill`/`ego_upload`/`ego_select`/`ego_check`/`ego_scroll`/`ego_drag`（外部 UI 副作用）、`ego_screenshot`（会写图片文件）、`ego_download`/`ego_login_import`/`ego_auth_flush`。
- `spawn_team_member` 是宿主生命周期操作，但会启动可自主行动的成员；先评估，不因“内部状态”直接放行。
- `plugin_manager` 有真实安装/删除副作用；`web_search` 是外部网络；继续模型审查。

## 6. 合并、隔离 canary 与验证

合并：`feat/guard-shell-classification` 已经独立复核，`main` 以 `--ff-only` 前进到 `a19ac82`；随后覆盖率脚本分支 `feat/guard-coverage-audit` 也以 `--ff-only` 合并，`main` 当前为 `1c8d92e`。未 push。

隔离安装：

- `DSH_HOME=/tmp/dsh-canary-home`、profile `canary`，安装版本 `1.17.0+a19ac82.261126042654`；安装脚本校验 tarball/lib 与源码一致。
- 主配置（`/root/.dsh/plugins/dsh-decision-engine/config.yml`）与主 profile 的插件安装未动；主 profile 的 `cordis.patch.yml` 在 12:42:58 有一处主机侧写入，内容与 canary/本插件配置无关，未能 100% 归因；隔离 home 无凭据。

canary 结果（安装后的 lib，listener/fixture 级，不是 live 模型会话）：

- 只读 `grep -nE 'sudo -u|rm -f' docs/fixture.md` → `fixture-delegate`，0 次模型调用；审计 `shell.family=grep`、`contract=read-only-shell`、`requestedMode=none`。
- `rm -rf /tmp/fixture` / `sudo -u fixture true` → 本地 `deny`，0 次模型调用。
- `git status`（未知）→ 仍走模型审查，fixture 下 `fallback-deny`。
- 安装后的 `parseJsonlLine` 能读回 1 932 字节 NUL 前缀记录；行中间 NUL 仍跳过。
- 隔离配置 `guardDeadlineMs: 10000`、`guardFallback: model`、`deepseek-account/deepseek-flash`、`reasoningEffort: off` 被解析；`guardReviewBudget` 返回 10 000，`fallbackSelection` 返回预期路由。
- 尝试启动真实 host：`DSH_HOME=/tmp/dsh-canary-home dsh --profile canary --no-open --host 127.0.0.1 --port 3112`，约 70 秒内未监听端口且 stdout 为空，已停止；**live host canary 仍未完成**，不能把 listener 级结果写成线上行为。主实例未受影响。

测试与检查：

- `node --test --test-timeout=60000 test/*.test.js` → **1509 tests / 1509 pass / 0 fail**。
- `node scripts/verify-wiring.mjs` → 全部接线检查通过。
- 独立只读复核（canary-checker）：合并状态、隔离安装/配置、canary 输出、覆盖率 189/4 173 与 25/757、sed 31/25/6、live host 未监听均通过；其“主 profile 措辞”建议已采纳。
- 独立只读复核：核心改动可合并；唯一低风险偏差（`shell` rawOnly 归一化）已在 `d1756fd` 修正。
- `verify:guard` 会重写 `bench/guard-revision/{gold.json,old-new.jsonl,report.json}`，不是只读脚本；reviewer 已还原，工作区 clean。

边界：主配置与主 profile 的插件安装未动；主 profile 有一处主机侧 `cordis.patch.yml` 写入，内容与 canary 无关且未 100% 归因；隔离 profile 已安装、隔离配置已写；未推送、未发布。覆盖率是本地只读重放的上界，真实 `workspaceRoots` 与 live host 行为仍需 canary。

## 7. 下一步

1. live host canary 仍未完成：需要在隔离 home 有可用模型/启动条件下重跑，确认 `shell`/`requestedMode` 字段、NUL 首条回读、真实 grep 误拒消失；主 profile 仍不动。
2. 覆盖率脚本已补：`scripts/audit-shell-coverage.mjs` 可复跑 189/4 173（4.53%）与 25/757（3.30%）；后续按 `missReasons` 数据决定是否扩族，不为 10% 数字放宽 `git status/diff`、`sed`、写重定向。
3. `sed -n` 受限文法本轮评估为不划算：31 条 sed、25 条 `-n`、6 条简单范围打印，最多 +0.14%；不实现，除非形态占比明显变化。
4. `guardDeadlineMs` 与低延迟路由已在隔离配置验证解析/函数行为；live 配置 canary 仍需可用模型会话。
5. 单独任务评估 `ego_snapshot`/`ego_wait` 契约；先拿 ego 插件 schema 与宿主副作用证据。
