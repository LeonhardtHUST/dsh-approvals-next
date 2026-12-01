/**
 * shell 危险命令词判定（段级，避免参数/引号里的裸词误判）。
 *
 * 背景（2026-11-26 审批日志 F6）：旧实现用裸词正则扫整条命令，
 *   grep -nE 'sudo -u|rm -f' docs/...
 * 里的 `sudo`/`rm` 只是 grep 的模式参数，却被判成 privileged/destructive；
 * `approvalPolicy=never` 下直接拒绝。这里只对**可证明不执行参数**的只读命令
 * 跳过危险词匹配，其余段保持原来的整段原始扫描，避免漏放。
 *
 * 安全边界：
 *   1. 只有 SAFE_ARGUMENT_COMMANDS 里的命令（grep/ls/echo/sort…）才认为
 *      参数是数据；未知命令、包装器、解释器仍按整段原始正则扫描。
 *   2. 解释器/代码承载（bash -c、python -c、node -e、pwsh -Command、eval、
 *      xargs、管道下游的 shell…）保持保守；`$()`、反引号、here-doc、控制
 *      字符或无法配平的引号会回退整条命令的原始扫描。
 *   3. 段级判定只影响 privileged/destructive/external 的**入口分类**，
 *      不改变 effect 的未知/高影响结论，也不放宽宿主的最终权限边界。
 *   4. 命令行里的参数/路径不会进入审计；本模块只返回命令字族和布尔标记。
 */

const PRIVILEGED_WORDS = new Set(["sudo", "runas", "set-acl", "takeown", "icacls"]);
const DESTRUCTIVE_WORDS = new Set([
  "rm", "rmdir", "del", "erase", "remove-item", "clear-content",
  "format-volume", "diskpart", "shred",
]);
const EXTERNAL_WORDS = new Set([
  "curl", "wget", "invoke-webrequest", "invoke-restmethod", "scp", "sftp", "ssh",
]);

/**
 * 参数只作为数据的只读命令。这里刻意不包含 sed/awk/find/git/xargs/less 等
 * 可能通过脚本、-exec、textconv、pager 或子进程执行内容的命令。
 */
const SAFE_ARGUMENT_COMMANDS = new Set([
  // bash / coreutils
  "pwd", "echo", "printf", "true", "false", "test", "[", "seq",
  "ls", "cat", "head", "tail", "wc", "grep", "rg", "sort", "uniq", "cut", "tr",
  "stat", "du", "df", "uname", "which", "type", "printenv", "history", "alias",
  "date", "ps", "basename", "dirname", "realpath", "readlink",
  // PowerShell 只读 cmdlet（参数是数据；脚本块/Invoke-* 不在此列）
  "get-location", "get-date", "get-process", "get-childitem", "get-item",
  "get-content", "test-path", "get-command", "get-help", "get-member",
  "get-acl", "get-itemproperty", "get-service", "get-filehash", "resolve-path",
  "split-path", "join-path", "select-string", "measure-object", "sort-object",
  "format-table", "format-list", "out-string", "write-output", "write-host",
]);

/**
 * 会执行标准输入或代码的段：出现在管道下游时，整条命令回退原始扫描，
 * 避免 `echo 'sudo' | sh` 这类“危险词在安全段、执行在另一段”的漏放。
 */
const PIPE_EXECUTORS = new Set([
  "sh", "bash", "zsh", "fish", "dash", "ksh", "pwsh", "powershell",
  "cmd", "cmd.exe", "python", "python2", "python3", "node", "nodejs",
  "perl", "ruby", "php", "eval", "source", ".", "xargs", "iex", "invoke-expression",
]);

/** 会执行子命令的选项：出现时该段不做“参数只是数据”的豁免。 */
const EXEC_OPTIONS = new Map([
  ["rg", new Set(["--pre", "--pre-glob"])],
  ["sort", new Set(["--compress-program"])],
]);

// 保留旧正则的判定语义；只改变“在哪个范围内匹配”。
const PRIVILEGED_RAW = /(?:^|[\s;&|])(?:sudo|runas|Set-Acl|takeown|icacls)(?:\s|$)/i;
const DESTRUCTIVE_RAW = /(?:^|[\s;&|])(?:rm|rmdir|del|erase|Remove-Item|Clear-Content|Format-Volume|diskpart|shred)(?:\s|$)|git\s+(?:reset\s+--hard|clean\s+-[^\s]*f)/i;
const EXTERNAL_RAW = /(?:^|[\s;&|])(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|scp|sftp|ssh)(?:\s|$)/i;

/**
 * 原始扫描前把引号/括号/分组符替换成空格。
 *
 * 只用于“未知命令/包装器/代码承载/不确定语法”的整段扫描；安全只读命令的
 * 参数不会走到这里。这样 `bash -c 'sudo ...'`、`os.system("rm ...")` 里的
 * 危险词仍能被保守识别，而不会因为前面的引号/括号断开词边界。
 */
function normalizedScanText(text) {
  return String(text).replace(/['"`(){}]/g, " ");
}

function rawFlags(text) {
  const scan = normalizedScanText(text);
  return {
    privileged: PRIVILEGED_RAW.test(scan),
    destructive: DESTRUCTIVE_RAW.test(scan),
    external: EXTERNAL_RAW.test(scan),
  };
}

/** 非 shell 代码承载按今天的口径扫描 payload 原文，不额外剥引号。 */
function rawFlagsOriginal(text) {
  return {
    privileged: PRIVILEGED_RAW.test(String(text)),
    destructive: DESTRUCTIVE_RAW.test(String(text)),
    external: EXTERNAL_RAW.test(String(text)),
  };
}

function baseName(value) {
  const parts = String(value).split(/[\\/]/);
  return parts[parts.length - 1] || String(value);
}

/** 返回可用于聚合的一级命令名；不含路径/参数，未知时返回 unknown。 */
export function shellFamilyOf(command) {
  const parsed = parseSegments(command);
  if (!parsed) return "unknown";
  for (const segment of parsed.segments) {
    const word = commandWordOf(segment);
    if (!word) continue;
    const family = baseName(word).toLowerCase();
    return /^[a-z0-9_.-]{1,32}$/.test(family) ? family : "other";
  }
  return "unknown";
}

function isAssignment(token) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token.value);
}

/**
 * shell 关键字/分组符号不是命令词；跳过它们才能看到 `if sudo; then`、
 * `{ grep 'sudo' file; }`、`time grep ...` 里真正的命令。
 */
const SKIP_WORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
  "case", "esac", "in", "select", "function", "time", "!", "{", "}",
]);

function commandWordOf(segment) {
  for (const token of segment.tokens) {
    if (isAssignment(token)) continue;
    const value = token.value.replace(/^[(]+/, "");
    if (!value) continue;
    if (SKIP_WORDS.has(value.toLowerCase())) continue;
    return value;
  }
  return undefined;
}

function isSafeArgumentCommand(word) {
  return SAFE_ARGUMENT_COMMANDS.has(baseName(word).toLowerCase());
}

function hasExecOption(word, segment) {
  const options = EXEC_OPTIONS.get(baseName(word).toLowerCase());
  if (!options) return false;
  return segment.tokens.some((token) => {
    const value = token.value;
    return options.has(value) || [...options].some((option) => value.startsWith(`${option}=`));
  });
}

/**
 * 轻量 shell 分段/分词；只用于危险词判定，不做完整 shell 解析。
 *
 * 返回 undefined 表示含 `$()`、反引号、here-doc、控制字符、未闭合引号等
 * 无法安全描述的成分，调用方应回退整条命令的原始正则。
 */
function parseSegments(command) {
  if (typeof command !== "string" || command.trim() === "") return undefined;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(command)) return undefined;
  const segments = [];
  let tokens = [];
  let raw = "";
  let token = "";
  let tokenQuoted = false;
  let started = false;
  let quote = null;
  let uncertain = false;
  let hasPipe = false;
  let hasFileRedirect = false;
  let index = 0;

  const flushToken = () => {
    if (!started) return;
    tokens.push({ value: token, quoted: tokenQuoted });
    token = "";
    tokenQuoted = false;
    started = false;
  };
  const flushSegment = () => {
    flushToken();
    if (tokens.length > 0) segments.push({ raw, tokens });
    tokens = [];
    raw = "";
  };
  const skipToNewline = () => {
    while (index < command.length && command[index] !== "\n") index += 1;
  };
  const consumeRedirection = (operator) => {
    // fd 前缀（`2>` / `1>` / `&>`）不是命令词；清掉刚落下的纯数字 token。
    if (operator.startsWith("&")) {
      // `&>` / `&>>`：已经从 & 读到 >，无 fd token
    } else if (started && /^(?:[0-9]+|&)$/.test(token)) {
      token = "";
      tokenQuoted = false;
      started = false;
    }
    flushToken();
    let op = operator;
    index += 1;
    if (op === ">" || op === "<") {
      if (command[index] === op) {
        op += command[index];
        index += 1;
      }
    }
    if (op === "<<" || op === "<<<") {
      uncertain = true;
      skipToNewline();
      return;
    }
    while (command[index] === " " || command[index] === "\t") index += 1;
    let target = "";
    if (command[index] === "&") {
      // `2>&1` / `>&2` / `2>&-`：fd 复制/关闭，不是写文件。
      target += "&";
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
    if (!target || /[$`()]/.test(target)) uncertain = true;
    // 写文件会让安全命令的参数变成后续可执行的数据（如先写入一个脚本再执行）；
    // 这类命令不再做“参数只是数据”的豁免。`2>/dev/null`、`2>&1` 等不算。
    if ((operator.includes(">") || op.includes(">")) && target !== "/dev/null" && !/^&(?:\d+|-)$/.test(target)) {
      hasFileRedirect = true;
    }
    raw += op + target;
  };

  while (index < command.length) {
    const char = command[index];
    if (quote === "'") {
      raw += char;
      if (char === "'") quote = null;
      else {
        token += char;
        started = true;
      }
      index += 1;
      continue;
    }
    if (quote === '"') {
      raw += char;
      if (char === '"') {
        quote = null;
        index += 1;
        continue;
      }
      if (char === "\\" && index + 1 < command.length) {
        token += command[index + 1];
        raw += command[index + 1];
        index += 2;
        continue;
      }
      if (char === "`" || (char === "$" && command[index + 1] === "(")) uncertain = true;
      token += char;
      started = true;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      tokenQuoted = true;
      started = true;
      raw += char;
      index += 1;
      continue;
    }
    if (char === "\\") {
      raw += char;
      index += 1;
      if (index < command.length) {
        token += command[index];
        raw += command[index];
        started = true;
        index += 1;
      }
      continue;
    }
    if (char === "`") {
      uncertain = true;
      raw += char;
      index += 1;
      continue;
    }
    if (char === "$") {
      if (command[index + 1] === "(") uncertain = true;
      token += char;
      raw += char;
      started = true;
      index += 1;
      continue;
    }
    if (char === "#") {
      // shell 注释只在“词首”开始；`http://x#y` 里的 # 是普通字符。
      if (!started) {
        skipToNewline();
        continue;
      }
      token += char;
      raw += char;
      index += 1;
      continue;
    }
    if (char === "&" && command[index + 1] === ">") {
      raw += "&";
      index += 1;
      consumeRedirection("&>");
      continue;
    }
    if (char === "\n" || char === "\r" || char === ";" || char === "|" || char === "&") {
      flushSegment();
      if (char === "|") {
        hasPipe = true;
        if (command[index + 1] === "|" || command[index + 1] === "&") index += 1;
      } else if (char === "&" && command[index + 1] === "&") {
        index += 1;
      }
      index += 1;
      continue;
    }
    if (char === ">" || char === "<") {
      consumeRedirection(char);
      continue;
    }
    if (char === " " || char === "\t") {
      flushToken();
      raw += char;
      index += 1;
      continue;
    }
    token += char;
    raw += char;
    started = true;
    index += 1;
  }
  if (quote !== null || uncertain) return undefined;
  flushSegment();
  return { segments, hasPipe, hasFileRedirect };
}

/**
 * 会执行代码参数的 shell 解释器。`-c` 后的代码递归解析；`-c` 之后多出来的
 * 参数是 `$0`/位置参数，不是代码，不能被当成危险命令。
 */
const SHELL_CODE_CARRIERS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "pwsh", "powershell", "eval",
]);

/** 非 shell 代码承载：payload 按今天的口径扫描原文，不做额外去引号。 */
const NON_SHELL_CODE_CARRIERS = new Set([
  "python", "python2", "python3", "node", "nodejs", "perl", "ruby", "php",
  "lua", "rscript", "deno", "bun", "cmd", "cmd.exe",
]);

function codeAfterFlag(tokens, matches) {
  for (let index = 1; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (!matches(value)) continue;
    let next = index + 1;
    if (tokens[next]?.value === "--") next += 1;
    return tokens[next]?.value;
  }
  return undefined;
}

function shellCodeOf(word, tokens) {
  if (word === "eval") {
    const parts = tokens.slice(1).map((token) => token.value).filter((value) => value !== "--");
    return parts.length > 0 ? parts.join(" ") : undefined;
  }
  if (word === "pwsh" || word === "powershell") {
    return codeAfterFlag(tokens, (value) => {
      const lower = value.toLowerCase();
      return lower === "-command" || lower.startsWith("-command:");
    });
  }
  return codeAfterFlag(tokens, (value) => /^-[A-Za-z]*c[A-Za-z]*$/.test(value));
}

function nonShellCodeOf(word, tokens) {
  if (word === "cmd" || word === "cmd.exe") {
    return codeAfterFlag(tokens, (value) => ["/c", "/k"].includes(value.toLowerCase()));
  }
  if (word === "deno" || word === "bun") {
    // deno eval / bun -e
    if (tokens[1]?.value === "eval" || tokens[1]?.value === "-e" || tokens[1]?.value === "--eval") return tokens[2]?.value;
  }
  return codeAfterFlag(tokens, (value) => ["-c", "-e", "-r", "--eval", "-pe"].includes(value));
}

function mergeFlags(target, source) {
  target.privileged ||= source.privileged;
  target.destructive ||= source.destructive;
  target.external ||= source.external;
}

// This is deliberately not a general here-document parser. Only a standalone
// Bash cat with one single-quoted delimiter and one literal, relative output
// path is supported. Nothing after the first terminating line may execute.
const LITERAL_CAT_TARGET_FIRST = /^[ \t]*cat[ \t]+>[ \t]*([A-Za-z0-9_][A-Za-z0-9_./-]*)[ \t]+<<[ \t]*'([A-Za-z_][A-Za-z0-9_]{0,63})'[ \t]*$/;
const LITERAL_CAT_INPUT_FIRST = /^[ \t]*cat[ \t]+<<[ \t]*'([A-Za-z_][A-Za-z0-9_]{0,63})'[ \t]+>[ \t]*([A-Za-z0-9_][A-Za-z0-9_./-]*)[ \t]*$/;

function standaloneLiteralCatWrite(command) {
  if (typeof command !== "string" || /[\r\0]/.test(command)) return false;
  const lineEnd = command.indexOf("\n");
  if (lineEnd < 0) return false;
  const header = command.slice(0, lineEnd);
  const targetFirst = LITERAL_CAT_TARGET_FIRST.exec(header);
  const inputFirst = targetFirst ? null : LITERAL_CAT_INPUT_FIRST.exec(header);
  if (!targetFirst && !inputFirst) return false;
  const [, target, delimiter] = targetFirst ?? [null, inputFirst[2], inputFirst[1]];
  if (target.split("/").some((part) => !part || part === "." || part === "..")) return false;
  // Check the first matching line, not a suffix: Bash stops the document
  // there and would interpret any following text as shell source.
  let start = lineEnd + 1;
  while (start < command.length) {
    const end = command.indexOf("\n", start);
    if (command.slice(start, end < 0 ? command.length : end) === delimiter) {
      return end < 0 || /^[ \t\n]*$/.test(command.slice(end + 1));
    }
    if (end < 0) return false;
    start = end + 1;
  }
  return false;
}

/**
 * 判定一条 shell 命令里的危险命令词。
 *
 * @param {string} command - 原始命令字符串；不写入日志。
 * @param {{rawOnly?:boolean,depth?:number,literalBashInput?:boolean}} [options]
 * @returns {{privileged:boolean,destructive:boolean,external:boolean,family:string,narrowed:boolean,uncertain:boolean}}
 */
export function classifyShellWords(command, options = {}) {
  const rawOnly = options.rawOnly === true;
  const depth = Number.isSafeInteger(options.depth) ? options.depth : 0;
  if (rawOnly) {
    // `shell` 工具的方言未知（cmd/bash/pwsh 都可能）：保持旧实现的口径，
    // 对**原始**命令串跑三条旧正则，不做引号/括号归一化。
    return { ...rawFlagsOriginal(command), family: "unknown", narrowed: false, uncertain: true };
  }
  if (depth > 3) {
    return { ...rawFlags(command), family: "unknown", narrowed: false, uncertain: true };
  }
  if (depth === 0 && options.literalBashInput === true && standaloneLiteralCatWrite(command)) {
    // The body is data, but cat still opens a file. This is not a read-only
    // contract or a grant and must continue through normal effect review.
    return { privileged: false, destructive: false, external: false, family: "cat", narrowed: true, uncertain: false };
  }
  const parsed = parseSegments(command);
  if (!parsed) {
    return { ...rawFlags(command), family: "unknown", narrowed: false, uncertain: true };
  }
  const flags = { privileged: false, destructive: false, external: false };
  let family = "unknown";
  let narrowed = false;
  const words = parsed.segments.map((segment) => commandWordOf(segment));
  if (words[0]) {
    const name = baseName(words[0]).toLowerCase();
    family = /^[a-z0-9_.-]{1,32}$/.test(name) ? name : "other";
  }
  const pipeNeedsRaw = parsed.hasPipe && words.some((word) => word && PIPE_EXECUTORS.has(baseName(word).toLowerCase()));
  if (pipeNeedsRaw || parsed.hasFileRedirect) {
    return { ...rawFlags(command), family, narrowed: false, uncertain: false };
  }
  for (let position = 0; position < parsed.segments.length; position += 1) {
    const segment = parsed.segments[position];
    const word = words[position];
    if (!word) {
      // 纯变量赋值段不执行命令；`FOO='sudo'` 不应触发提权。
      if (!segment.tokens.every(isAssignment)) mergeFlags(flags, rawFlags(segment.raw));
      continue;
    }
    const lower = baseName(word).toLowerCase();
    if (PRIVILEGED_WORDS.has(lower)) {
      flags.privileged = true;
      continue;
    }
    if (DESTRUCTIVE_WORDS.has(lower)) {
      flags.destructive = true;
      continue;
    }
    if (EXTERNAL_WORDS.has(lower)) {
      flags.external = true;
      continue;
    }
    if (SHELL_CODE_CARRIERS.has(lower)) {
      const code = shellCodeOf(lower, segment.tokens);
      if (code !== undefined) {
        // 递归解析代码参数：`bash -c 'grep sudo'` 不再误判，
        // `bash -c 'rm -rf /'` 仍然命中。
        mergeFlags(flags, classifyShellWords(code, { depth: depth + 1 }));
      } else {
        mergeFlags(flags, rawFlags(segment.raw));
      }
      continue;
    }
    if (NON_SHELL_CODE_CARRIERS.has(lower)) {
      const payload = nonShellCodeOf(lower, segment.tokens);
      mergeFlags(flags, payload !== undefined ? rawFlagsOriginal(payload) : rawFlagsOriginal(segment.raw));
      continue;
    }
    if (lower === "command" && ["-v", "-V"].includes(segment.tokens[1]?.value)) {
      // `command -v rm` 只查询，不执行 rm；与 which/type 同口径。
      narrowed = true;
      continue;
    }
    if (isSafeArgumentCommand(word)) {
      if (hasExecOption(word, segment)) {
        mergeFlags(flags, rawFlags(segment.raw));
      } else {
        narrowed = true;
      }
      continue;
    }
    // 未知命令/包装器：保持旧行为，整段原始扫描。
    mergeFlags(flags, rawFlags(segment.raw));
  }
  return { ...flags, family, narrowed, uncertain: false };
}
