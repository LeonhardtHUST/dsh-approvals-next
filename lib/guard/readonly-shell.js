/**
 * 只读 bash 命令契约（封闭文法）。
 *
 * 目的：让**确定只读**的 bash 命令在本地直接判为 read_local，不再进入决策
 * 模型审查。`approval=never` 时模型审查一旦超时就会 deny，于是 `pwd`、`ls -la`
 * 这类纯读命令也会被「审查总时间预算已耗尽」拒掉——这是本契约要消除的误拒。
 *
 * 安全边界（宁可漏放，不可错放）：
 *
 *   1. 每条命令名必须在白名单里，且只接受逐条列出的参数形状；任何未知开关、
 *      带值开关、长选项都整体拒绝（返回 undefined，调用方保持原有的
 *      unknown/模型审查路径）。
 *   2. 组合命令只按顶层 `&&` `||` `|` `;` 切分，每一段都必须独立命中；
 *      任何一段不命中就整体不判定。
 *   3. 分词尊重单/双引号；单引号内是字面量（允许 `$`、反引号、`|` 等作为
 *      普通字符，shell 不会展开）；双引号内拒绝 `$`、反引号、反斜杠（这些
 *      在双引号里仍会展开）；引号外只接受封闭字符集。
 *   4. 引号外拒绝：命令替换/变量（`$`）、反引号、重定向（`>` `<`）、
 *      反斜杠转义、注释（`#`）、历史展开（`!`）、子 shell/分组（`(){}`）、
 *      通配符与字符类（`* ? [ ]`）、波浪号展开（`~`）、后台 `&`（仅接受
 *      `&&`）、控制字符/换行。
 *   5. 命令参数里的路径必须是**相对**路径：不接受绝对路径、盘符/ADS（`:`）、
 *      `..` 越界、`-` 开头（避免被当成开关）与反斜杠。`workdir` 不在此列：
 *      它是宿主给的会话工作目录，允许绝对路径；读取范围由宿主沙箱与权限
 *      策略约束，不由本契约证明。这与 `read` 工具对本地读取的口径一致。
 *   6. `git` 只放行 `log`、`show`、`rev-parse`；`git rm` 等仍由 effects.js
 *      的 destructive 检测优先处理，绝不会因为本契约放行。`git status`
 *      （会刷新 index）、`git diff`（可能跑 external diff/textconv）故意
 *      不放行；`git show` 必须带非 patch 输出选择器（`--stat` 等），避免
 *      默认 patch 输出触发 textconv。
 *
 * 残余风险（见交付报告）：命令名由 PATH 解析，环境若被注入 BASH_ENV/
 * exported function，shell 启动时可能执行别的代码；这属于宿主环境而非
 * 命令字符串能证明的范围。因此本契约只声称「命令及其参数是只读文法」，
 * 不声称「宿主 shell 环境干净」。宿主沙箱与执行期守卫仍然生效。
 */

export const READ_ONLY_SHELL_REASON = "known-read-only-shell-command";

const READ_ONLY_SHELL_TOOLS = ["bash"];
const SHELL_ARGUMENT_FIELDS = ["command", "description", "timeoutMs", "workdir", "run_in_background"];

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonemptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// 引号外允许的字符：字母数字、路径分隔符与少量对只读命令有意义的标点。
// 特别注意不含 `$ \ ` ~ > < * ? [ ] ( ) { } # ! % & | ;`（另有专门分支）。
const PLAIN_WORD = /^[A-Za-z0-9_./@+,:%=^-]+$/;
// 单/双引号之外路径参数的附加要求：必须是相对的、可静态证明的普通路径。
const QUOTED_PATH = /^[A-Za-z0-9_./@+,% -]+$/;
const PLAIN_PATH = /^[A-Za-z0-9_./@+,%-]+$/;
const GLOB_VALUE = /^[A-Za-z0-9_./*?[\]-]+$/;

function safeRelativePath(token) {
  const value = token.value;
  if (!value || value.startsWith("-") || value.startsWith("/") || value.startsWith("~")) return false;
  if (value.includes(":") || value.includes("\\")) return false;
  if (!(token.quoted ? QUOTED_PATH : PLAIN_PATH).test(value)) return false;
  return !value.split("/").some((segment) => segment === "..");
}

function safeArgument(token) {
  if (!token.value || token.value.startsWith("-")) return false;
  if (token.quoted) return !/[\u0000-\u001f\u007f]/.test(token.value);
  return PLAIN_WORD.test(token.value);
}

function globValue(value) {
  return Boolean(value) && !value.startsWith("-") && !/\s/.test(value) && GLOB_VALUE.test(value);
}

function shortCluster(token, allowed) {
  if (!/^-[A-Za-z]+$/.test(token.value)) return false;
  return [...token.value.slice(1)].every((letter) => allowed.has(letter));
}

function countValue(token) {
  return /^\d+$/.test(token.value) && Number(token.value) <= 1_000_000;
}

const CAT_LETTERS = new Set(["A", "E", "T", "b", "n", "s", "t", "u", "v", "e"]);
const LS_LETTERS = new Set([..."aAcdFgGhilnorRstuSUx1"]);
const WC_LETTERS = new Set([..."lwcmL"]);
const GREP_LETTERS = new Set([..."rRnilcEFwvsIHhoq"]);
const RG_LETTERS = new Set([..."nilcwvFsSHhoq"]);
const GIT_LOG_FLAGS = new Set([
  "--oneline", "--stat", "--shortstat", "--name-only", "--name-status", "--numstat",
  "--no-decorate", "--decorate", "--graph", "--no-color", "--abbrev-commit", "--no-patch", "-s",
]);
const GIT_SHOW_PATCH_FREE = new Set(["--stat", "--shortstat", "--name-only", "--name-status", "--numstat", "--no-patch", "-s"]);
const GIT_REV_PARSE_FLAGS = new Set([
  "--verify", "--short", "--abbrev-ref", "--show-toplevel", "--show-prefix", "--show-cdup",
  "--is-inside-work-tree", "--is-bare-repository", "--git-dir", "--absolute-git-dir",
]);

/**
 * 把命令切成「按顶层操作符分隔的 token 段」。
 *
 * 返回 undefined 表示命令含有契约无法安全描述的成分（调用方按原来的
 * unknown/highImpact 处理）。返回的每段至少一个 token。
 */
export function splitShellSegments(command) {
  if (typeof command !== "string" || !command.trim()) return undefined;
  const segments = [];
  let tokens = [];
  let value = "";
  let quoted = false;
  let started = false;
  let quote = "plain";
  // 当前段是否由上一个 `|` 管道喂 stdin。无路径的 head/tail/wc/cat/grep 只有在
  // 管道下游时才可能只读（否则会去读工具进程的 stdin，可能阻塞）。
  let piped = false;

  const flushToken = () => {
    if (!started) return;
    tokens.push({ value, quoted });
    value = "";
    quoted = false;
    started = false;
  };
  const flushSegment = () => {
    flushToken();
    if (!tokens.length) return false;
    segments.push({ tokens, piped });
    tokens = [];
    return true;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const code = char.codePointAt(0);
    // 控制字符（含换行/回车）与 DEL 一律拒绝：换行会追加新命令，无法用一个
    // 命令字符串证明只读。
    if ((code < 0x20 && char !== "\t") || code === 0x7f) return undefined;
    if (quote === "single") {
      if (char === "'") { quote = "plain"; continue; }
      value += char;
      continue;
    }
    if (quote === "double") {
      // 双引号内仍会做参数/命令替换与反斜杠转义，字符集必须收紧。
      if (char === '"') { quote = "plain"; continue; }
      if (char === "$" || char === "`" || char === "\\") return undefined;
      value += char;
      continue;
    }
    // 引号外
    if (char === "'" || char === '"') {
      quote = char === "'" ? "single" : "double";
      quoted = true;
      started = true;
      continue;
    }
    if (char === "&") {
      // 只接受 `&&`；单个 `&` 是后台执行，`&>` 是重定向。
      if (command[index + 1] !== "&") return undefined;
      index += 1;
      if (!flushSegment()) return undefined;
      piped = false;
      continue;
    }
    if (char === "|") {
      const conditional = command[index + 1] === "|";
      if (conditional) index += 1;
      if (!flushSegment()) return undefined;
      piped = !conditional;
      continue;
    }
    if (char === ";") {
      if (!flushSegment()) return undefined;
      piped = false;
      continue;
    }
    if (char === " " || char === "\t") {
      flushToken();
      continue;
    }
    if (char === "$" || char === "`" || char === "\\" || char === ">" || char === "<" || char === "#"
      || char === "!" || char === "(" || char === ")" || char === "{" || char === "}" || char === "~"
      || char === "*" || char === "?" || char === "[" || char === "]") return undefined;
    if (!PLAIN_WORD.test(char)) return undefined;
    value += char;
    started = true;
  }
  if (quote !== "plain") return undefined;
  // 结尾多一个操作符（例如 `pwd |`）会让 flushSegment 看到空段而失败。
  if (!flushSegment()) return undefined;
  return segments;
}

function readCountReader(rest, piped) {
  let paths = 0;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (/^-\d+$/.test(token.value) || /^-[nc]\d+$/.test(token.value)) {
      const digits = /^-(\d+)$/.exec(token.value)?.[1] ?? /^-[nc](\d+)$/.exec(token.value)?.[1];
      if (!countValue({ value: digits })) return false;
      continue;
    }
    if (token.value === "-n" || token.value === "-c") {
      const next = rest[index + 1];
      if (!next || !countValue(next)) return false;
      index += 1;
      continue;
    }
    if (token.value.startsWith("-")) return false;
    if (!safeRelativePath(token)) return false;
    paths += 1;
  }
  // 管道下游可以没有路径（读上一段的标准输出）；独立执行时必须显式给文件，
  // 否则会读工具进程的 stdin 并可能阻塞。
  return paths >= 1 || piped;
}

function readCat(rest, piped) {
  let paths = 0;
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, CAT_LETTERS)) return false;
      continue;
    }
    if (!safeRelativePath(token)) return false;
    paths += 1;
  }
  return paths >= 1 || piped;
}

function readLs(rest) {
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, LS_LETTERS)) return false;
      continue;
    }
    if (!safeRelativePath(token)) return false;
  }
  return true;
}

function readWc(rest, piped) {
  let paths = 0;
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, WC_LETTERS)) return false;
      continue;
    }
    if (!safeRelativePath(token)) return false;
    paths += 1;
  }
  return paths >= 1 || piped;
}

/**
 * grep / rg 共用的「开关 + 模式 + 至少一个路径」文法。
 *
 * `--include` 是唯一允许的长选项（值可以是带 `*` 的 glob，但必须加引号，
 * 引号外出现 `*` 已被分词器拒绝）；`--pre`/`--pre-glob` 等未知长选项一律
 * 拒绝。rg 不接受 `--include`（rg 用 `--glob`，这里不放行）。
 */
function readSearch(rest, { letters, allowInclude, piped, allowStdin }) {
  let pattern;
  const paths = [];
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    const value = token.value;
    if (value.startsWith("--")) {
      if (!allowInclude) return false;
      let glob;
      if (value === "--include") {
        const next = rest[index + 1];
        if (!next) return false;
        glob = next.value;
        index += 1;
      } else if (value.startsWith("--include=")) {
        glob = value.slice("--include=".length);
      } else return false;
      if (!globValue(glob)) return false;
      continue;
    }
    if (value === "-e") {
      const next = rest[index + 1];
      if (!next || !next.value || pattern !== undefined) return false;
      pattern = next.value;
      index += 1;
      continue;
    }
    if (value.startsWith("-")) {
      if (!shortCluster(token, letters)) return false;
      continue;
    }
    if (pattern === undefined) {
      pattern = value;
      continue;
    }
    if (!safeRelativePath(token)) return false;
    paths.push(value);
  }
  return Boolean(pattern) && (paths.length >= 1 || (piped && allowStdin));
}

function gitFormatValue(value) {
  const spec = value.slice(value.indexOf("=") + 1);
  if (!spec) return false;
  // `%G*` 会让 git 去调 gpg 验证签名（外部进程）；只读契约不覆盖这种副作用。
  if (/%G/.test(spec)) return false;
  return !/[\u0000-\u001f\u007f]/.test(spec);
}

function gitRevisions(rest, options) {
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    const value = token.value;
    if (value.startsWith("--")) {
      if (value === "--format" || value === "--pretty") return false;
      if (value.startsWith("--format=") || value.startsWith("--pretty=")) {
        if (!gitFormatValue(value)) return false;
        continue;
      }
      if (!options.flags.has(value)) return false;
      continue;
    }
    if (value.startsWith("-")) {
      if (value === "-n") {
        const next = rest[index + 1];
        if (!next || !countValue(next)) return false;
        index += 1;
        continue;
      }
      if (value === "-s") continue;
      if (/^-n\d+$/.test(value) && countValue({ value: value.slice(2) })) continue;
      if (/^-\d+$/.test(value)) continue;
      return false;
    }
    if (!safeArgument(token)) return false;
  }
  return true;
}

function readGitLog(rest) {
  return gitRevisions(rest, { flags: GIT_LOG_FLAGS });
}

function readGitShow(rest) {
  // `git show` 默认打印 patch，patch 输出可能触发仓库配置的 textconv 驱动；
  // 只有显式选择非 patch 输出（--stat / --name-only / --no-patch …）才放行。
  if (!rest.some((token) => GIT_SHOW_PATCH_FREE.has(token.value))) return false;
  return gitRevisions(rest, { flags: GIT_LOG_FLAGS });
}

function readGitRevParse(rest) {
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!GIT_REV_PARSE_FLAGS.has(token.value)) return false;
      continue;
    }
    if (!safeArgument(token)) return false;
  }
  return true;
}

function readGit(rest) {
  let index = 0;
  while (index < rest.length && rest[index].value === "--no-pager") index += 1;
  if (index >= rest.length) return false;
  const subcommand = rest[index];
  if (subcommand.quoted) return false;
  const args = rest.slice(index + 1);
  if (subcommand.value === "log") return readGitLog(args);
  if (subcommand.value === "show") return readGitShow(args);
  if (subcommand.value === "rev-parse") return readGitRevParse(args);
  return false;
}

function readOnlySegment(tokens, piped) {
  const command = tokens[0];
  if (command.quoted) return false;
  const rest = tokens.slice(1);
  switch (command.value) {
    case "pwd": return rest.length === 0;
    case "echo": return rest.every((token) => (token.value === "-n" || token.value === "-e" || token.value === "-E")
      ? true : !token.value.startsWith("-"));
    case "ls": return readLs(rest);
    case "cat": return readCat(rest, piped);
    case "head":
    case "tail": return readCountReader(rest, piped);
    case "wc": return readWc(rest, piped);
    case "grep": return readSearch(rest, { letters: GREP_LETTERS, allowInclude: true, piped, allowStdin: true });
    case "rg": return readSearch(rest, { letters: RG_LETTERS, allowInclude: false, piped, allowStdin: false });
    case "git": return readGit(rest);
    default: return false;
  }
}

function validShellArguments(args) {
  if (!object(args) || typeof args.command !== "string") return false;
  if (!Object.keys(args).every((key) => SHELL_ARGUMENT_FIELDS.includes(key))) return false;
  if (args.description !== undefined && typeof args.description !== "string") return false;
  if (!nonemptyString(args.command)) return false;
  if (args.timeoutMs !== undefined && !(Number.isFinite(args.timeoutMs) && args.timeoutMs > 0)) return false;
  if (args.workdir !== undefined && (typeof args.workdir !== "string" || !args.workdir.trim())) return false;
  // 后台执行会创建任务、改变会话状态；只读契约只覆盖前台同步执行。
  if (args.run_in_background !== undefined && args.run_in_background !== false) return false;
  return true;
}

/**
 * 判断一个 bash 调用是否是「可静态证明的只读命令」。
 *
 * @param {{ toolName?: string, args?: object }} input
 * @returns {{ safe: true, reasonCodes: string[], commands: string[] } | undefined}
 *   undefined 表示未命中契约；调用方必须保持原有的危险/未知判定，不得自行放宽。
 */
export function readOnlyShellContract({ toolName, args } = {}) {
  if (!READ_ONLY_SHELL_TOOLS.includes(toolName)) return undefined;
  if (!validShellArguments(args)) return undefined;
  const segments = splitShellSegments(args.command);
  if (!segments) return undefined;
  for (const { tokens, piped } of segments) {
    if (!readOnlySegment(tokens, piped)) return undefined;
  }
  return {
    safe: true,
    reasonCodes: [READ_ONLY_SHELL_REASON],
    commands: segments.map(({ tokens }) => tokens[0].value),
  };
}
