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

/**
 * 把路径统一成 `/` 分隔的字符串；只用于 workspace root 的包含判断。
 * 不做 fs 解析：这里证明的是“路径字面在 root 下”，符号链接越界由宿主
 * 沙箱/权限负责，与只读契约的边界声明一致。
 */
function normalizeContractPath(value) {
  let normalized = String(value).replace(/\\/g, "/").replace(/\/+/g, "/");
  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, "");
  return normalized;
}

function withinWorkspaceRoot(value, roots) {
  const target = normalizeContractPath(value);
  const windows = /^[A-Za-z]:\//.test(target);
  const normalizedTarget = windows ? target.toLowerCase() : target;
  for (const root of roots) {
    const normalizedRoot = normalizeContractPath(root);
    if (!normalizedRoot) continue;
    const candidate = /^[A-Za-z]:\//.test(normalizedRoot) ? normalizedRoot.toLowerCase() : normalizedRoot;
    if (normalizedTarget === candidate || normalizedTarget.startsWith(`${candidate}/`)) return true;
  }
  return false;
}

/**
 * 路径参数：相对路径保持原口径；绝对路径只接受 workspace roots 之下的。
 * 这样 `cd /workspace/src && ls` 可以本地判定，而 `/etc/passwd` 或
 * `/workspace-other/x` 仍走原来的模型审查路径。
 */
function safePath(token, roots = []) {
  const value = token.value;
  if (!value || value.startsWith("-")) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.startsWith("~")) return false;
  const absolute = value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
  if (!absolute) return safeRelativePath(token);
  const normalized = normalizeContractPath(value);
  const withoutDrive = normalized.replace(/^[A-Za-z]:/, "");
  if (!/^[A-Za-z0-9_./@+,% -]+$/.test(withoutDrive)) return false;
  if (withoutDrive.includes(":")) return false;
  if (normalized.split("/").some((segment) => segment === "..")) return false;
  if (normalized.startsWith("/") && normalized.includes(":")) return false;
  return withinWorkspaceRoot(value, roots);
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
const SORT_LETTERS = new Set([..."bdfghiMnRrsuVzC"]);
const UNIQ_LETTERS = new Set([..."cdDiu"]);
const CUT_LETTERS = new Set([..."bcfdsz"]);
const TR_LETTERS = new Set([..."cCdst"]);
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
    /**
     * 安全重定向：只允许把 stdout/stderr 丢弃到 /dev/null 或做 fd 复制
     * （`2>/dev/null`、`2>&1`、`>/dev/null`、`>>/dev/null`、`2>&-`）。
     * 写普通文件、输入重定向、here-doc、`>|` 一律拒绝；这些命令继续走
     * 原来的 unknown/模型审查路径，不会因为本契约被放行。
     */
    if (char === ">" || char === "<") {
      if (char === "<") return undefined;
      if (started && !quoted && /^(?:[0-9]+|&)$/.test(value)) {
        value = "";
        started = false;
      }
      flushToken();
      index += 1;
      if (command[index] === ">") index += 1;
      while (command[index] === " " || command[index] === "\t") index += 1;
      let target = "";
      if (command[index] === "&") {
        target = "&";
        index += 1;
        while (index < command.length && /[\d-]/.test(command[index])) {
          target += command[index];
          index += 1;
        }
      } else {
        while (index < command.length && !/[\s;&|<>]/.test(command[index])) {
          target += command[index];
          index += 1;
        }
      }
      if (!target) return undefined;
      if (target !== "/dev/null" && !/^&(?:\d+|-)$/.test(target)) return undefined;
      continue;
    }
    if (char === "$" || char === "`" || char === "\\" || char === "#"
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

function readCountReader(rest, piped, roots) {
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
    if (!safePath(token, roots)) return false;
    paths += 1;
  }
  // 管道下游可以没有路径（读上一段的标准输出）；独立执行时必须显式给文件，
  // 否则会读工具进程的 stdin 并可能阻塞。
  return paths >= 1 || piped;
}

function readCat(rest, piped, roots) {
  let paths = 0;
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, CAT_LETTERS)) return false;
      continue;
    }
    if (!safePath(token, roots)) return false;
    paths += 1;
  }
  return paths >= 1 || piped;
}

function readLs(rest, roots) {
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, LS_LETTERS)) return false;
      continue;
    }
    if (!safePath(token, roots)) return false;
  }
  return true;
}

function readWc(rest, piped, roots) {
  let paths = 0;
  for (const token of rest) {
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, WC_LETTERS)) return false;
      continue;
    }
    if (!safePath(token, roots)) return false;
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
function readSearch(rest, { letters, allowInclude, piped, allowStdin, roots }) {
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
    if (!safePath(token, roots)) return false;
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

function readCd(rest, roots) {
  // 相对路径留在当前工作目录子树；绝对路径只接受 workspace roots 之下。
  // `..`/变量/通配仍拒绝。
  if (rest.length !== 1) return false;
  const target = rest[0];
  if (target.value === "-") return false;
  return safePath(target, roots);
}

function readSort(rest, piped, roots) {
  let paths = 0;
  for (const token of rest) {
    if (token.value.startsWith("--")) return false;
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, SORT_LETTERS)) return false;
      continue;
    }
    if (!safePath(token, roots)) return false;
    paths += 1;
  }
  return paths >= 1 || piped;
}

function readUniq(rest, piped, roots) {
  let paths = 0;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token.value.startsWith("--")) return false;
    if (token.value.startsWith("-")) {
      if (/^-[fsw]\d+$/.test(token.value)) continue;
      if (/^-[fsw]$/.test(token.value)) {
        const next = rest[index + 1];
        if (!next || !countValue(next)) return false;
        index += 1;
        continue;
      }
      if (!shortCluster(token, UNIQ_LETTERS)) return false;
      continue;
    }
    if (!safePath(token, roots)) return false;
    paths += 1;
  }
  // 第二个位置参数是 OUTPUT，会写文件；只允许一个输入 + 管道 stdin。
  return paths <= 1 && (paths === 1 || piped);
}

function readCut(rest, piped, roots) {
  let paths = 0;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token.value.startsWith("--")) return false;
    if (token.value.startsWith("-")) {
      const body = token.value.slice(1);
      for (let position = 0; position < body.length; position += 1) {
        const letter = body[position];
        if (!CUT_LETTERS.has(letter)) return false;
        if ("bcfd".includes(letter)) {
          const attached = body.slice(position + 1);
          const next = attached || rest[index + 1]?.value;
          if (!next || /[\u0000-\u001f\u007f]/.test(next)) return false;
          if (!attached) index += 1;
          break;
        }
        if (letter === "s" || letter === "z") continue;
      }
      continue;
    }
    if (!safePath(token, roots)) return false;
    paths += 1;
  }
  return paths >= 1 || piped;
}

function readTr(rest, piped) {
  // tr 只读 stdin；没有管道会阻塞，不能算可证明只读。
  if (!piped) return false;
  let operands = 0;
  for (const token of rest) {
    if (token.value.startsWith("--")) return false;
    if (token.value.startsWith("-")) {
      if (!shortCluster(token, TR_LETTERS)) return false;
      continue;
    }
    if (!token.value || /[\u0000-\u001f\u007f]/.test(token.value)) return false;
    operands += 1;
  }
  return operands >= 1 && operands <= 2;
}

function readOnlySegment(tokens, piped, roots) {
  const command = tokens[0];
  if (command.quoted) return false;
  const rest = tokens.slice(1);
  switch (command.value) {
    case "pwd": return rest.length === 0;
    case "echo": return rest.every((token) => (token.value === "-n" || token.value === "-e" || token.value === "-E")
      ? true : !token.value.startsWith("-"));
    case "ls": return readLs(rest, roots);
    case "cat": return readCat(rest, piped, roots);
    case "head":
    case "tail": return readCountReader(rest, piped, roots);
    case "wc": return readWc(rest, piped, roots);
    case "grep": return readSearch(rest, { letters: GREP_LETTERS, allowInclude: true, piped, allowStdin: true, roots });
    case "rg": return readSearch(rest, { letters: RG_LETTERS, allowInclude: false, piped, allowStdin: false, roots });
    case "sort": return readSort(rest, piped, roots);
    case "uniq": return readUniq(rest, piped, roots);
    case "cut": return readCut(rest, piped, roots);
    case "tr": return readTr(rest, piped);
    case "cd": return readCd(rest, roots);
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
export function readOnlyShellContract({ toolName, args, roots = [] } = {}) {
  if (!READ_ONLY_SHELL_TOOLS.includes(toolName)) return undefined;
  if (!validShellArguments(args)) return undefined;
  const workspaceRoots = Array.isArray(roots) ? roots.filter((root) => typeof root === "string" && root.trim()) : [];
  const segments = splitShellSegments(args.command);
  if (!segments) return undefined;
  for (const { tokens, piped } of segments) {
    if (!readOnlySegment(tokens, piped, workspaceRoots)) return undefined;
  }
  return {
    safe: true,
    reasonCodes: [READ_ONLY_SHELL_REASON],
    commands: segments.map(({ tokens }) => tokens[0].value),
  };
}

/** 只读契约的粗粒度未命中原因；只用于本地审计聚合，不参与判定。 */
const READ_ONLY_COMMANDS = new Set([
  "pwd", "echo", "ls", "cat", "head", "tail", "wc", "grep", "rg",
  "sort", "uniq", "cut", "tr", "cd", "git",
]);

/**
 * 解释一次 bash 调用为什么没有命中只读契约。
 *
 * 返回 `none` 表示契约本应命中（调用方应优先用 readOnlyShellContract 判定）；
 * `syntax`/`unlisted`/`argument`/`not-applicable` 只用于审计聚合，不能反过来
 * 当作放行依据。
 *
 * @param {{toolName?: string, args?: object, roots?: string[]}} input
 * @returns {"none"|"syntax"|"unlisted"|"argument"|"not-applicable"}
 */
export function readOnlyShellMiss({ toolName, args, roots = [] } = {}) {
  if (!READ_ONLY_SHELL_TOOLS.includes(toolName)) return "not-applicable";
  if (!validShellArguments(args)) return "not-applicable";
  const workspaceRoots = Array.isArray(roots) ? roots.filter((root) => typeof root === "string" && root.trim()) : [];
  const segments = splitShellSegments(args.command);
  if (!segments) return "syntax";
  for (const { tokens, piped } of segments) {
    const command = tokens[0];
    if (!command || command.quoted || !READ_ONLY_COMMANDS.has(command.value)) return "unlisted";
    if (!readOnlySegment(tokens, piped, workspaceRoots)) return "argument";
  }
  return "none";
}
