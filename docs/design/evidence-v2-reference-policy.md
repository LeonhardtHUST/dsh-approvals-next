# MP07：参考取址目的地策略

[实现](../../lib/guard/evidence-v2/reference-policy.js)。纯字符串策略：**不做 DNS 解析、不开 socket、不跟随重定向**，只回答「这个目的地是否在显式能力配置内」。

## 准入条件

- 显式 `allowedHosts` 白名单，大小写与尾点归一；**缺失或为空一律拒绝**（`invalid_policy`），绝不退化成「任意主机」。
- 只允许 `https:`；`http`/`ftp`/`file` 等返回 `insecure_scheme`。
- URL 内带 `user:pass@` 直接 `userinfo` 拒绝，避免把用户凭据带出去。
- IP 字面量（IPv4 点分、方括号 IPv6、含冒号形式）一律 `ip_literal`，即使被显式列入白名单也不放行。
- 单标签主机（`localhost`、`metadata`、容器别名）与 `.localhost`/`.local`/`.internal`/`.home.arpa`/`.lan`/`.intranet` 后缀一律 `private_hostname`。
- 端口默认 443；其他端口必须在显式 `allowedPorts` 内，否则 `port_not_allowed`。

## 重定向

`admitRedirectChain` 对每一跳从零重新准入：上一跳的批准不能被继承，相对 `Location` 按当前已准入的 hop 解析，超过 `MAX_REFERENCE_REDIRECTS`（2）直接 `too_many_redirects`。任一跳落到内网、metadata 或白名单外主机即整条链拒绝。

## 明确未覆盖（必须由可信 adapter 补齐）

DNS 重绑定防护（连接前重新解析并核对已准入地址）、响应大小/类型上限、`GET`/`HEAD` 之外方法的副作用判断、用户带凭据链接的额外提示、实际抓取与内容脱敏均未实现，本模块不发起任何网络请求，也不参与放行判定。

[定向测试](../../test/review-v2-evidence-reference.test.js) 只用字符串样本，不触网。
