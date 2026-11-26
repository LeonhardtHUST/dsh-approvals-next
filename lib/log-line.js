/**
 * JSONL 行的**读取容错**：解析前剥掉行首/行尾的 NUL 与控制字符污染。
 *
 * ## 为什么单独成模块
 *
 * 两个存储层都要逐行读 JSON：`decision-store.js` 读决策明细与旧
 * `decisions.jsonl`，`stats-store.js` 读 `stats.jsonl` 与 `telemetry.jsonl`。
 * NUL 污染是**文件/宿主层**的现象，与哪个业务模块无关；放在这个中立模块里，
 * 两边共用同一套口径，而不必让 `stats-store` 反过来依赖 `decision-store`
 * （那是更高层的决策历史模块，依赖方向会倒置）。
 *
 * ## 现场：一条记录被 NUL 前缀粘住
 *
 * 2026-11-25 与 2026-11-26 各出现一次：`telemetry.jsonl`、`stats.jsonl`、
 * `logs/2026-11-25.log`、`logs/2026-11-26.1.log` 里各有一段几百到一千多字节
 * 的 `\u0000`，位置都是「上一行 `}\n` + NUL 段 + 下一条合法 JSON」——NUL 段
 * 后面没有换行，于是下一条记录被 NUL 前缀粘在同一行，`JSON.parse` 失败，
 * 每个边界处丢一条记录（遥测少 1 条、统计少 1 条、明细少 1 条）。
 *
 * ## 根因：零区是「没写回的数据」，不是 writer 写出来的
 *
 * 已排除的假设与依据：
 *
 *   1. **writer 产生 NUL**——不可能：两个写入端写盘的都是
 *      `JSON.stringify(record)`（明细再套一层 `maskSecrets()`）后再拼 `\n`；
 *      `JSON.stringify` 把 U+0000 转义成 `\u0000`（6 个普通字符），
 *      `maskSecrets` 只做正则替换，两者都不会产出裸 NUL 字节。
 *   2. **轮转写零**——不可能：明细的 `rotateTarget()` 只做 `unlink` + `rename`，
 *      不写字节；而且 `telemetry.jsonl` / `stats.jsonl` **从不轮转**，却出现
 *      了同样的零区。
 *   3. **多进程并发 append 交错**——不符：`O_APPEND` 可能让两段文本交错，
 *      但交错的仍是文本；零区是一整段、且四个文件（三类写入方）落在**同一批
 *      时间边界**上，指向进程之外的同一层原因。
 *   4. **读取端解码/分块 bug**——不符：字节级读取确认零区在磁盘文件里，
 *      且不在 64 KiB 分块边界上；`handle.read()` 也不会补零。
 *
 * 支持的证据（指向宿主/文件系统层）：
 *
 *   - 两个边界（`…13:12:55Z → 14:32:48Z` 与 `…19:19:28Z → …02:25:06Z`）都
 *     正好落在 WSL2 发行版**非正常停止**处：journal 在 21:12:46 / 03:17:01
 *     直接断掉，没有 shutdown/reboot 序列；下一次启动的内核日志有
 *     `EXT4-fs (sdd): 6 orphan inodes deleted`、`recovery complete`，
 *     journald 报 `uncleanly shut down`。
 *   - 零区长度恰好等于「最后一条已落盘记录」到崩溃时 inode 大小之间那段
 *     **只提交了元数据、数据未写回**的尾巴；紧随其后的第一条记录来自新进程。
 *
 * 因此零区里是**真正丢失的记录**（读端无法恢复），但粘在它后面的那条记录
 * 完整合法、只被 NUL 前缀连在同一行——剥掉前缀就能读回来。写入/轮转行为
 * 保持不变（无根因证据指向它们）。
 *
 * 尚未定位：具体是哪次 Windows 侧动作（休眠 / 强制停止 / 断电）让 WSL 非正常
 * 停止，发行版内部看不到该层证据。
 *
 * 已知边界：如果崩溃时上一条记录本身只写了一半（连换行都没落盘），下一进程
 * 的第一条记录会粘在「半行 + NUL 段」之后——这种行中间带 NUL 的形态仍按坏行
 * 跳过，不做「按最后一个 NUL 切开再猜」的恢复（那会把真正坏行也读进来）。
 * 实测的 3 处现场都是 `}\n` 后接零区，不含这种形态。
 *
 * @module dsh-decision-engine/log-line
 */

/**
 * 行首/行尾的污染字符：空白（含换行、制表、BOM）与 NUL、DEL 等控制字符。
 *
 * 合法 JSON 文本不可能以裸控制字符开头或结尾（`JSON.stringify` 会把它们
 * 转义成 `\u00XX`），因此两头剥掉这些字节不会改变任何正常行的语义。
 * **行中间**的控制字符不在这里处理：那是真正坏行，必须继续跳过。
 */
const LEADING_LINE_POLLUTION = /^[\s\u0000-\u001f\u007f]+/;
const TRAILING_LINE_POLLUTION = /[\s\u0000-\u001f\u007f]+$/;

/**
 * 解析一行 JSONL，先剥掉行首/行尾的 NUL 与控制字符污染。
 *
 * @param line - 一行 JSONL 文本（通常已由读取方去掉换行）。
 * @returns 解析出的值；空行、只剩污染字符、行中间有坏字节或非法 JSON 时返回
 *   `undefined`（调用方据此跳过，与旧的 `try/catch JSON.parse` 同口径）。
 */
export function parseJsonlLine(line) {
  if (typeof line !== "string") return undefined;
  const cleaned = line.replace(LEADING_LINE_POLLUTION, "").replace(TRAILING_LINE_POLLUTION, "");
  if (cleaned.length === 0) return undefined;
  try {
    return JSON.parse(cleaned);
  } catch {
    // 行中间带 NUL / 控制字符、写到一半的半行、非法 JSON：都是真正坏行。
    return undefined;
  }
}
