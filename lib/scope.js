import { posix, win32 } from "node:path";

export const SCOPE_KINDS = Object.freeze({
  outsideWorkspace: "outside-workspace",
  awaitingUser: "awaiting-user",
  unknown: "unknown",
});
export const SCOPE_NONE = "none";

function pathApi(value) {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(value) ? win32 : posix;
}

function absolutePath(value, cwd) {
  if (typeof value !== "string" || !value.trim() || /[\0\r\n$`*?]|^~|^[A-Za-z]:(?![\\/])/.test(value)) return undefined;
  const api = pathApi(value);
  if (api.isAbsolute(value)) return { path: api.normalize(value), api };
  if (typeof cwd !== "string" || !pathApi(cwd).isAbsolute(cwd)) return undefined;
  const baseApi = pathApi(cwd);
  return { path: baseApi.resolve(cwd, value), api: baseApi };
}

export function isUnderRoots(target, roots, cwd) {
  const resolved = absolutePath(target, cwd);
  if (!resolved || !Array.isArray(roots) || !roots.length) return true;
  return roots.some((root) => {
    const base = absolutePath(root, cwd);
    if (!base || base.api !== resolved.api) return false;
    const relative = resolved.api.relative(base.path, resolved.path);
    return relative === "" || (!relative.startsWith(`..${resolved.api.sep}`) && relative !== ".." && !resolved.api.isAbsolute(relative));
  });
}

export function pathTargetsOf(tool, args) {
  if (!args || typeof args !== "object") return [];
  if (tool === "apply_patch") {
    const patch = args.input ?? args.patch;
    if (typeof patch !== "string") return [];
    const targets = [];
    const lines = patch.replace(/^\p{White_Space}+|(?<!\p{White_Space})\p{White_Space}+$/gu, "").split(/\r?\n/u);
    // 与宿主的字面 EOF wrapper 对齐：最后一行是包装的一部分，不是操作头。
    const body = lines.length >= 4 && ["<<EOF", "<<'EOF'", '<<"EOF"'].includes(lines[0])
      && lines.at(-1).endsWith("EOF") ? lines.slice(1, -1) : lines;
    let inUpdate = false;
    for (const line of body) {
      // DSH accepts indented operation headers outside an update. Inside an update,
      // an indented header-looking line can be hunk context, not a target.
      const header = inUpdate ? line : line.replace(/^\p{White_Space}+/u, "");
      const operation = /^\*\*\* (Update|Add|Delete) File: ([\s\S]+)/u.exec(header);
      const match = operation ?? /^\*\*\* (Move File|Move to): ([\s\S]+)/u.exec(line);
      if (!match) continue;
      // The installed parser trims the line end, but keeps the path's leading
      // whitespace and literal arrows. Keep collecting legacy headers without
      // interpreting any inline source/destination notation.
      const target = match[2].replace(/(?<!\p{White_Space})\p{White_Space}+$/u, "");
      if (!target) continue;
      targets.push(target);
      if (operation) inUpdate = operation[1] === "Update";
    }
    return targets;
  }
  return [args.file_path, args.path, args.file, args.destination, args.new_path]
    .filter((value) => typeof value === "string" && value.length > 0);
}

export function pathTargetOf(tool, args) {
  return pathTargetsOf(tool, args)[0];
}

export function classifyWorkspaceTarget(options) {
  const targets = pathTargetsOf(options.tool, options.args);
  const roots = options.roots;
  if (!targets.length || !Array.isArray(roots) || !roots.length || roots.some((root) => !absolutePath(root, options.cwd))) {
    return { kind: SCOPE_KINDS.unknown, targets, coverage: "unknown", canonical: "unknown" };
  }
  const resolved = targets.map((target) => absolutePath(target, options.cwd));
  const partial = resolved.some((target) => !target);
  const outside = targets.filter((target, index) => resolved[index] && !isUnderRoots(target, roots, options.cwd));
  if (!outside.length && partial) return { kind: SCOPE_KINDS.unknown, targets, coverage: "partial", canonical: "unknown" };
  return {
    kind: outside.length ? SCOPE_KINDS.outsideWorkspace : SCOPE_NONE,
    targets,
    outside,
    coverage: partial ? "partial" : "lexical-only",
    canonical: "unknown",
  };
}
