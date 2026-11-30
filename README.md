# dsh-decision-engine

面向 DeepSeek Harness 的决策层插件。主模型调用工具、路由模型、分派任务、派生 subagent 或继续轮次前，插件可以先调用一个决策模型做结构化判断。内置免费决策模型，全新安装默认开启，开箱即可用。

本仓库发布的 npm 包是 `@leonhardthust/dsh-decision-engine`，基于 [zuosus/dsh-decision-engine](https://github.com/zuosus/dsh-decision-engine) 的 MIT 代码。不要同时启用上游原包和本分支。

## Quick Start（快速开始）

### 1. 安装

在 DeepSeek Harness 的插件管理器中安装：

```text
@leonhardthust/dsh-decision-engine
```

也可以指定版本：

```text
@leonhardthust/dsh-decision-engine@1.17.0
```

或者用 DSH CLI 直接装进指定 profile（把 `web` 换成你自己的 profile 名；profile 不存在时会按官方模板初始化）：

```bash
dsh plugin --profile web add @leonhardthust/dsh-decision-engine

# 指定版本
dsh plugin --profile web add @leonhardthust/dsh-decision-engine@1.17.0
```

当前版本的 `dsh plugin` 必须带 `--profile`（`dsh --version` 可查；无 profile 会直接报 `error: required option '--profile <name>' not specified`）。命令装完依赖会同时把插件登记进该 profile 的 `dsh.profile.bundles`，等同于在插件管理器里启用；装好后重启对应 DSH 实例才会加载新插件。

### 2. 启用并配置

1. 确认插件已启用（插件管理器安装需手动启用；CLI 安装会自动登记）。
2. 打开插件配置页，选择决策服务并填写对应的 API Key。
3. 先使用 `observe` 观察决策记录，确认结果符合预期后，再把需要拦截的决策点改为 `enforce`。
4. 保存配置并重新开始一次会话。

插件默认不启用拦截。`observe` 只记录判断，不提供拦截保护。

### 3. 第一次使用

完成配置后直接发起普通对话，插件会在已启用的决策点记录判断结果。可在 **决策历史** 和 **统计与对比** 页面查看记录、缓存命中和决策结果。

建议先启用一个决策点验证：

- `authorize`：工具授权
- `route`：模型路由
- `delegate`：子任务分派
- `spawnModel`：子代理模型（决策模型在宿主已授权的路由里挑选模型与推理强度）
- `compact`：上下文压缩
- `turnStop`：是否继续下一轮
- `retrieval`：是否需要检索
- `skillPick`：技能选择
- `cotTranslate`：思维链翻译

## 主要功能

- 九个可独立开关的决策点。
- 内置免费决策模型：全新安装默认开启（上游 DEC-062），升级用户保持原默认关闭。
- 三种运行模式：`off`、`observe`、`enforce`。
- 精确缓存、只读工具快速放行和状态裁剪，减少重复决策请求。
- 决策历史、统计信息、可读的审批卡正文，以及按日期、会话或工作区拆分的日志。
- 安全档位：不问、少问、默认、多问。档位只影响软性审查频率，不会代替权限强制的人工批准或拒绝。
- 支持 system one、bamboonode、硅基流动（国内 / 国际）、阿里云百炼、TokenHub、Perplexity、OpenRouter 和自定义 Base URL。

## 安全边界

安全判断按以下顺序处理：

1. 读取可信的宿主上下文。
2. 识别工具副作用和目标范围。
3. 先执行强制权限策略。
4. 再调用决策模型做软性审查。
5. 根据安全档位处理软性询问。
6. 记录宿主最终审批和执行结果。

未知的高影响操作默认保持拒绝或继续审批。模型裁决和回退策略都不能覆盖强制权限约束。

工作区或临时目录中的单文件删除只有在宿主确认执行目录、命令形状、目标路径和沙箱边界后，才会交给宿主沙箱执行。路径、目标数量、命令参数或宿主证据不明确时，仍需审批。

同树中可接续的子代理消息会在宿主 guard 注册后直接交给宿主处理。树外、一次性、诊断或无法核验的目标仍需审批。

## 隐私

本分支不再生成匿名安装 ID、安装事件或每日心跳，也不读取或更新旧的 `analytics.json`。决策历史和统计保存在本地。

全新安装默认开启「使用免费模型」（上游 DEC-062），开箱即可用；升级用户与已有配置的用户保持原来的默认关闭。免费通道可以随时在配置页关掉，关掉后插件只向你配置的决策服务发送请求。

数据目录会在升级时自动从 `~/.dsh/dsh-decision-engine/` 迁移到 `~/.dsh/plugins/dsh-decision-engine/`，只搬一次；新目录已存在时不覆盖，迁移失败会继续读旧目录。

## 配置与文档

- [配置示例](config.example.yml)
- [发布与安装说明](docs/releasing.md)
- [安全修订与验证说明](docs/security-revision.md)
- [项目决策记录](DECISIONS.md)

## 开发与验证

```powershell
vp install --frozen-lockfile
vp run verify
vp run verify:guard
```

Windows 与 WSL 共用同一个仓库时，`node_modules` 需要同时包含两套原生可选依赖；只装当前平台会导致另一平台的 `commit-msg` hook 因缺少 `@voidzero-dev/vite-plus-<platform>` 绑定而失败（`Cannot find native binding`）。在 WSL 里可以这样一次装齐：

```bash
CI=true pnpm install --frozen-lockfile --os win32 --os linux --cpu x64 --libc glibc
```

只在一个平台开发时，直接 `vp install --frozen-lockfile` 即可。非 pnpm 启用的 shell 里 `vp` 不在 PATH，可用 `node_modules/.bin/vp`。

### 一键安装到 DSH 实例

把当前工作树打包并安装到指定 profile（已有安装会被覆盖；安装脚本会校验 `lib` 与仓库一致）：

```bash
node scripts/install-dev.mjs                    # 当前实例（$DSH_PROFILE，通常 web）
node scripts/install-dev.mjs --profile desktop  # 指定 profile
node scripts/install-dev.mjs --dsh-home /path   # 另一套 DSH_HOME
node scripts/install-dev.mjs --dry-run          # 只打印将执行的命令
```

脚本用 `dsh plugin add` 完成安装与 bundle 选择，产物固定为 `release-artifacts/dev/dsh-decision-engine.tgz`，profile 依赖会记录为 `file:` 指向它。

安装版本会带上构建标识，便于区分同一基础版本的多次安装：

```text
1.17.0+1526468.261125103849
```

`+` 后依次是 7 位 git commit 与 `YYMMDDHHmmss`（UTC）构建时间；打包内容里有未提交改动时末尾多一个 `.d`。它只是 semver 的 build metadata，不改变版本优先级。

安装后需要重启对应 DSH 实例才会加载新构建；脚本不会自动重启，以免中断当前会话。

## 许可证

MIT

- [Approval evidence and token accounting: validation and rollout gates](docs/engineering/token-efficiency-validation.md)
