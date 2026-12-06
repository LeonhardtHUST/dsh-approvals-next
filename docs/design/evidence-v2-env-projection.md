# MP07：环境变量投影

[实现](../../lib/guard/evidence-v2/env-projection.js)。纯整形：不读取进程环境、不启动进程、不产生完整 dump。

## 授权与输出

- `allowlist` 是能力配置按「键 + 目的」授权过的名字清单；`requested` 必须是其子集，越界请求直接 `invalid_env_observation` 失败，而不是返回「不存在」。
- 只有**同时**满足「被请求」且分类为 `public` 的键才输出 `value`；`sensitive` / `secret` 只输出 `name`、`present`、`category`，不输出内容。
- 观测里未出现的键不凭空补；输出只包含 adapter 实际观测到的键，永不返回整个环境对象。
- 键数超过 `maxKeys`（上限 64）时截断并标记 `coverage.status = 'partial'`、`missing: ['max_keys']`。

## 失败闭合

adapter 若给 `sensitive` / `secret` 键附上 `value`，视为适配器缺陷，直接抛错而不静默丢弃——静默会让「值曾被读取」这件事消失，抛错才能暴露。重复键、非法分类、非布尔 `present`、额外字段、空名字同样拒绝。错误信息只含固定的机器原因，不回显任何环境值。

## 未覆盖

真实的 `process.env` 读取、按键与目的的授权配置来源、子进程环境解析、敏感值脱敏与审计留痕均未实现；本模块不参与放行，也不证明 adapter 观测真实。

[定向测试](../../test/review-v2-evidence-env.test.js) 只用虚构条目，不读真实环境变量。
