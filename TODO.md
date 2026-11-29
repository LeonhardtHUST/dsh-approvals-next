# TODO

> 本清单源自 2026-11-17 [发布后审计][审计]。本轮只读回查：npm `latest` 为 `1.17.0`；现用 `web` profile 磁盘已装的是本地构建 `1.17.0+ce7e261.261126102402`，其包内包含两项早期 P1 修复。仓库仍是独立工作树，本轮未查新的线上日志或运行版本，不把已安装等同于最新代码已生效。11 月 17 日的 `1.16.4`/`1.16.5` 数字只保留为历史证据。

19:47 历史日志快照（非实时）：

- 线上 `1.16.3` 完整窗口 4 876 次调用，defer 4 868、实际 deny 6、实际 ask 2；相对 11:25Z（北京时间 19:25）基线新增 715 次去重调用，全部 defer，新增实际 deny/ask 为 0。
- npm `1.16.4` 于该快照时已是 latest，快照里 1.16.4 为 0 次（历史口径，不代表当前）。
- fallback 累计 55 次、失败 31 次；通信 `guard-not-registered` 128 次均为观察候选；reported-error 累计 91 条。

历史发布状态（2026-11-17 对官方 registry 的只读核对）：

- `1.16.5` 于 UTC `2026-11-17T13:44:20.226Z`（北京时间 21:44:20）发布，exact 与 latest 均为 `1.16.5`，`checkedAt` 为 `13:45:30.635Z`。最初 exact 查询一度 404，随后 packument 与 tarball 公开可用，属于传播延迟，不另登记问题。
- 发布源提交 `38f0d87019ab3b1ab275dc8faa8f39f7499a88db`；CI 入口 https://github.com/LeonhardtHUST/dsh-decision-engine/actions/runs/44095170847 通过，发布工作流 https://github.com/LeonhardtHUST/dsh-decision-engine/actions/runs/44095170831 通过（OIDC + `--provenance`）。发布前 CI 入口 `vp run verify` 为 1365/1365 并带接线检查，96/96 隔离安全情景通过，frozen install 与包校验通过。默认直接 `node --test` 的发现范围比 CI 入口多 1 项 helper，所以是 1366；Windows 临时目录清理 `EPERM` 仍登记为 LOG-009，没有修。
- 官方 tarball https://registry.npmjs.org/@leonhardthust/dsh-decision-engine/-/dsh-decision-engine-1.16.5.tgz 共 75 文件、1 548 036 B；44 个 lib 文件与 release 源码逐个核对后字节相同；`sha1 9ea127bde303ffb1fe3a3a75da27487f73e0a47b`，`integrity sha512-I65vc0DU48wLLIj66dKpsdwmaq7/1E3t6h6kp+EZbZfn/y0ai2CiQiND6Z0kBu55rWoMWfdA688IOEC2jT/vhA==`。
- SLSA 信封内容已匹配 repo/main、`.github/workflows/publish.yml`、commit 和 artifact digest；密码学签名验证没有执行，不能把信封内容匹配写成签名完全验真。

历史运行状态（2026-11-17 审计窗口，不代表当前）：

- 当时 profile 是旧 `1.16.4`；该窗口未安装、重启或 canary `1.16.5`。
- telemetry 从 UTC `2026-11-17T12:48:58.964Z`（北京时间 20:48）起出现 `pluginVersion=1.16.4`，这是旧包在本机的首条记录，保留为历史上下文；审查时统计约 776 条 telemetry、412 条日志，不作为最新完整计数。
- 该旧包没有 `lib/guard/fallback-capabilities.js`，lib 文件内容与仓库不同；`48d6f4b` 晚于该版本，所以旧包的运行记录不能证明本次 P1 修复上线。`1.16.5` 已含修复代码，安装与线上验证另行授权。

## 本轮进行中

- 2026-11-29 [上游可合并性评估](docs/engineering/2026-11-27-upstream-sync/README.md)已更新到 `6e39fb5`，本轮已选择性手工适配 `think_mode`、经宿主解析器证实的移动路径范围缺口，以及设置页/会话页共框四档控件；详见 [本轮记录](docs/engineering/2026-11-29-settings-loading.md#第二阶段隔离-web-验收与上游落地)。匿名上报扩展不采纳，其余建议未改。
- 2026-11-27 上游差异评估（`ea2cd1b..upstream/main`，56 提交 / 136 文件）：结论与建议清单见 [评估汇总](docs/engineering/2026-11-27-upstream-sync/README.md)，分报告 [guard](docs/engineering/2026-11-27-upstream-sync/guard.md)、[features](docs/engineering/2026-11-27-upstream-sync/features.md)、[ui](docs/engineering/2026-11-27-upstream-sync/ui.md)。**没有高危漏修**：7 项上游提交在本分支已具备或不适用；1 处分类器合成样例差异（后续确认单行 `Move File: 源 → 目标` 不是本机宿主语法，真实缺口见上行）；P1 短名单 4–7 项（scope 箭头、think_mode 自洽、删 key 按钮、审核比例分段控件、慢调用报警、草稿派生收敛）。**未合并任何上游代码、未改业务代码、未升版/推送/发布**，批次落地待授权。
- 2026-11-24 选择性同步上游 2.0 功能（9c7f2e1 / 11134d8 / 2d1e8a0 / 0a04e86+600598b / ea2cd1b / 4bc9199），纳入清单、适配边界与验证见 [DECISIONS.md](DECISIONS.md) 的 DEC-091。当前**未升版**（`package.json` 仍 `1.17.0`）、**未推送**、**未发布**、**未安装本机 profile**；上游站点拆分（425b363）与 2.0 版本号（1b19db5 / 7d7f568）未跟进。待办：独立只读复核、提交与推送授权、是否升版/发布授权。本行与下面 1.16.5 阶段条目是两条独立工作线。
- 2026-11-24 新增只读 bash 命令契约（DEC-092）：本地可静态证明的只读命令直接交宿主、不再进入模型审查，消除 `approval=never` 下回退模型 20s 超时导致的误拒。已通过独立只读复核（140+ 构造命令未发现误放）；**未安装本机 profile**，线上生效仍需发布授权。剩余已知边界：命令参数里出现 `rm`/`sudo` 等裸词仍会被旧三正则先拦；`git status`/`git diff` 仍走模型审查。`lib/guard/readonly-shell.js` 的 `-s` 与 `-cN` 上限问题已在复核后修正。
- 本轮阶段 1 的 LOG-001 与 LOG-002 代码修复已完成，并通过独立只读验收。已提交 `48d6f4b`、`bf6295c`；随后以 `38f0d87` 发布 `1.16.5`，官方包核验通过。当时 profile 仍为旧 `1.16.4`；当前安装情况见页首，新的运行验收仍另行确认。
- LOG-001 的仓库与发布部分已完成，但历史 `off` 配置是否仍有失配尚未复核，配置变更须另行授权。
- LOG-002 的仓库与发布部分已完成；现装较新构建已包含修复，仍要按 LOG-003 核对运行证据。
- 下一步：先在仓库推进可离线验收的项目：LOG-006 根目标误查、LOG-008 缓存复用（见本轮记录），接着 LOG-004 以可信宿主事件补齐脱敏审计、LOG-007 区分宿主/插件拒绝、LOG-005 按阶段核验现有失败分类。LOG-009 需要 Windows 并发实测；LOG-001 配置修改、LOG-003 新版本部署及 LOG-002 运行验收需另行确认。

## 待解决

- [ ] **LOG-001 P1 fallback effort 能力校验与历史 off 配置失配复核**
  - 状态与证据：仓库代码修复已完成，独立只读验收通过，并随 `1.16.5` 发布（官方包 44 个 lib 文件与源码逐字节一致，包内含 `fallback-capabilities.js`）。`vp exec node --test --test-timeout=60000 test/guard-*.test.js` 为 484/484，隔离安全情景为 96/96，`vp run verify:wiring` 通过；默认并发全量测试有 Windows 临时目录清理 `EPERM`，串行运行 1366/1366 通过。历史配置/兼容性证据：30 次 `codex-proxy` / `codex-auto-review` / `off` 回退全部失败，本次新增 5 次，均返回 `UNSUPPORTED_REASONING_EFFORT`（日志行 62397 起）。宿主已在 provider I/O 前校验并拒绝。预检语义：显式 effort 不被所选模型支持时，在 `llm.stream` 前失败；元数据无效或无法核实时保守失败；未显式配置 effort 时交宿主默认；旧宿主没有 `resolveModelInfo` 时保留 SDK 原校验路径，不算能力预检通过。不自动改模型或 effort，失败不缓存。本轮未重验当前档位，若仍失配，变更须单独授权。证据见 [审计报告][审计] §4、[工程方案][工程方案] §2 与 [回退实现][回退实现]。
  - 下一步：代码与发布已完成；下一步处理配置失配；如升级旧宿主兼容，需验证。更换模型或 effort 属于配置变更，需单独授权，本轮不擅自改。
  - 验收：fixture 覆盖不支持与支持两组；不支持值在设置或进入回退前被明确校验并给出可操作提示，不重复触发 `llm.stream`；支持值正常回退；失败裁决不缓存、不复用。

- [ ] **LOG-002 P1 非同级无效权限元字段与真正提权混在一起**
  - 状态与证据：仓库代码修复已完成，独立只读验收通过，并随 `1.16.5` 发布、官方包核验通过。Guard 定向测试为 484/484，隔离安全情景为 96/96，覆盖同级、无效值/类型、更窄请求、真实越级和未知工具；`full → workspace-write` 现在归无效参数并本地拒绝，真正越级仍保留原审批边界。本轮确认现装较新构建包含修复，未核对本窗口实效，仍待 LOG-003。证据见 [审计报告][审计] §3 与 [工程方案][工程方案] §2。
  - 下一步：待 LOG-003 确认运行验收计划。更窄的无效请求不能静默放行，越级继续拒绝，宿主最终边界不变。
  - 验收：fixture 覆盖同模式、无效值、更窄、越级和未知工具；拒绝提示说明实际触发项；错误码兼容，未知权限不放宽。

- [ ] **LOG-003 P1 核对/验证目标部署构建（安装或重启须授权）**
  - 状态与证据：旧的安装 `1.16.5` 计划已过时。现用 `web` 已装 `1.17.0+ce7e261.261126102402`，磁盘上有 `fallback-capabilities.js`，也有无效/非扩大权限识别；本轮未核对运行版本与新窗口，不机械降级，也不把磁盘版本当作线上验收。
  - 下一步：确认要验证的是现装版本还是仓库新构建。部署新构建才需要安装、重启；实际 canary 另行确认。
  - 验收：核对运行版本和审计窗口；只读 canary 验证是否有新增实际 deny/ask，不执行真实删除、提权或触发外网副作用。

- [ ] **LOG-004 P2 候选、实际、模式、关联和宿主最终动作的证据缺口**
  - 状态与证据：需调查并补观测。捕获日志新增 748 行全属 1.16.3，28 个 candidate deny 全是 shadow 候选，enforce 实际 deny 为 0。`currentMode` 可从 `audit.permission.sandboxMode` 读到，`hostFinalAction` 字段存在但恒为 `unknown`；窗口所缺的是独立 `requestedMode`、canonical、`roots` 和部分关联字段；现代码已有 `permission.requestedMode`，待核实落盘与其余关联，证据见 [审计报告][审计] §5、§6。
  - 本轮：按宿主执行 token 精确关联结果，新增 `auditPhase`、canonical 方向、工作区根数量；不落盘原始路径或正文。`tools/result` 不是通用授权证据，`hostFinalAction` 保留 `unknown`；计数不混入结果补记或非 authorize。见 [第二批证据](docs/audits/2026-11-29-todo-followup.md#log-004--007执行结果关联及其边界)。下一步核对实际运行窗口和消费者口径。
  - 验收：任取一条调用能回答候选、实际、模式和宿主结果；非 authorize 有独立分母；新增字段通过脱敏审查。

- [ ] **LOG-005 P2 TRANSPORT 回退失败调查**
  - 状态与证据：需调查。DeepSeek 回退 25 次中 24 次成功，1 次 `TRANSPORT` 实际 deny（行 53801-02）；所有 fallback 失败都没有被复用。证据见 [审计报告][审计] §3、§4。
  - 本轮：隔离回归覆盖 `TRANSPORT` 在 SDK、迭代和终止帧的分类；流失败不缓存，恢复后同参重新裁决。现有历史摘要无 stage/status/finish/cause，不能追认是网络、协议或超时；留待新样本补证，保持 fail-closed。
  - 验收：能复现或稳定归类 `TRANSPORT`；失败仍不写缓存、不复用；不把单次传输失败写成缓存回归。

- [ ] **LOG-007 P2 工具参数与宿主访问错误归因**
  - 状态与证据：需调查。reported-error 新增 3 条、累计 91，新增工具是 edit、read、`pdwsh`。`pdwsh` 是日志中的真实工具名，不按标准名改成 `pwsh`；样本行 63072-73 的 reason 是 `host-tool-access-denied`，实际 action 是 defer 且带 EO error，不是插件 deny。证据见 [审计报告][审计] §5。
  - 本轮确认宿主可能在插件钩子之前拒绝访问，既有 `host-tool-access-denied` 不能单独区分目录缺项和权限过滤；`tools/result` 也不能证明是宿主授权拒绝。下一步需原调用或新的脱敏目录与管线证据；不为这条历史记录猜拼写或补契约。
  - 验收：样本能归因到具体工具和宿主动作；未知工具与权限拒绝各有 fixture；不凭字段结构直接定性为拼写错。

- [ ] **LOG-009 P2 Windows 并发测试临时目录清理稳定性**
  - 状态与证据：待调查。默认并发全量测试 1/1366 失败，为 Windows 临时目录清理 `EPERM`；串行 1366/1366 通过。`engine.test.js` 的旧 baseline 已出现同类 `EPERM`，因此不归为 P1 回归。
  - 本轮：探测测试的独占临时目录改为可等待的有限异步重试，不吞掉最终失败。Linux 定向 56/56；Windows Node 可运行，但当前工作树宿主 peer 依赖读取返回 `permission denied`，未启动 Windows 全量测试。后续在有可用依赖的独立 Windows 环境验收。
  - 验收：Windows 上默认并发连续跑 3 轮无 `EPERM`，或明确隔离 cleanup/重试；不与 P1 回归混在一起。

## 本轮已完成

- [x] **LOG-006 内部消息 root 目标被无关目录失败影响（仓库验收）**：`rootOf`、`resolveName` 与双方 Agent/Session ID 严格一致且非自指，并且服务来自 actor 作用域时，仅根目标跳过目录。不改变下游独立审批证明，非根、legacy 和身份不全保留原检查。原窗口的 128 条 observe 候选不是拦截，单条查询错误不能追认为 root。见 [本轮复核](docs/audits/2026-11-29-todo-followup.md)。
- [x] **LOG-008 缓存正向验证（隔离 fixture）**：同会话同参 119,999 ms、120,000 ms 命中，120,001 ms 重新裁决；命中保留原裁决来源、延迟不重复记账，失败不缓存。未作线上命中率推断。见 [本轮复核](docs/audits/2026-11-29-todo-followup.md)。

- 纪律补齐：[AGENTS.md](AGENTS.md) 加入目标与 todo、现场证据、never 不填提权参数、失败止损、脏文件保护、独立只读验收、推送/发布/安装授权、usage 真实性；[docs/releasing.md](docs/releasing.md) 与 [docs/local-dev-link.md](docs/local-dev-link.md) 去掉无条件提权提示和危险还原指引。
- [x] **WEB-001 P1 设置页保存竞态**：以最后一次成功的服务端回包作为写入基线。正反回拨、配置与决策点失败重试通过自动回归；隔离 Web 实测 `PUT true`、`PUT false` 均 200，独立 `GET /status` 回读 `false`。
- [x] **WEB-002 P1 设置页加载优化的真实浏览器验收**：隔离 DSH Web 用相同模板和测试数据各跑 5 次冷开/热开；初始插件请求从 4 到 3，冷开外壳与热开控件就绪更快，冷开控件就绪未测出提升；窄屏、折叠、手动获取、宿主主题标记和统计页通过。见 [实测记录](docs/engineering/2026-11-29-settings-loading.md#第二阶段隔离-web-验收与上游落地)。未安装到现用 profile。
- 审计刷新：固定 telemetry `11:47:17.406Z` 与捕获日志 `11:47:38.057Z` 两个截止，记录完整窗口、715 增量、fallback、通信、reported-error 和样本边界，见 [审计报告][审计]。
- 历史待办登记：当时 LOG-001 至 LOG-009 全部未解决，均带优先级、脱敏证据和验收条件。
- 阶段 1 修复与发布：LOG-001、LOG-002 代码修复通过独立只读验收，随 `1.16.5`（源提交 `38f0d87`）发布，官方 tarball、exact/latest 和 lib 字节一致性核验通过。

## 下次接手

以页首的发布/安装回查及「待解决」条目为准。先做 LOG-004：确认现用 DSH 宿主事件里有哪些可靠的调度或审批结局，不能把 `reported-success` 当 `allow`，也不为填满字段而猜测。之后 LOG-007 复用同一证据链。运行环境改动与 Windows 验收按各项约束另行确认。

[审计]: docs/audits/2026-11-17-post-release-log-audit.md
[回退实现]: lib/guard/fallback.js
[工程方案]: docs/engineering/2026-11-17-audit-remediation-plan.md
