#!/usr/bin/env node
/**
 * 本地只读审计：shell 审批的只读契约覆盖率与未命中原因。
 *
 * 为什么需要它：2026-11-26 的审计里，覆盖率分子是临时脚本算出来的，仓库
 * 无法复现。这个脚本把同一套口径固定下来：读 DSH 的审批遥测 + 会话明细，
 * 只统计 bash 调用，不输出原始命令/路径，只输出族、命中率与粗粒度未命中
 * 原因。
 *
 * 用法：
 *   node scripts/audit-shell-coverage.mjs --dsh-home ~/.dsh \
 *     --since 2026-11-25T14:30:00Z --until 2026-11-26T02:54:30Z
 *   node scripts/audit-shell-coverage.mjs --json
 *
 * 说明：
 *   - 只读：只读配置文件/日志/会话明细，不写任何文件。
 *   - 需要 Node 内置 zstd（Node >= 22.15；当前仓库运行环境满足）。
 *   - 会话明细含用户内容，脚本只输出聚合计数；不要把 --json 之外的调试
 *     信息写入日志。
 *   - `--roots` 默认用会话 cwd 作为唯一 workspace root；`--no-roots` 可测
 *     不带绝对路径支持的下界。真实 `workspaceRoots` 由宿主 sandboxPolicy
 *     提供，可能与 cwd 不同。
 */

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import zlib from "node:zlib";
import { parseJsonlLine } from "../lib/log-line.js";
import { readOnlyShellContract, readOnlyShellMiss } from "../lib/guard/readonly-shell.js";
import { shellFamilyOf } from "../lib/guard/shell-words.js";

function usage(code = 0) {
  console.log(`用法: node scripts/audit-shell-coverage.mjs [选项]

  --dsh-home <dir>   默认 $DSH_HOME 或 ~/.dsh
  --since <iso>      起始时间（含）
  --until <iso>      结束时间（不含）
  --no-roots         不把会话 cwd 当作 workspace root
  --json             输出机器可读 JSON
  --help             显示本帮助

只读统计 bash 调用的只读契约命中率；不输出原始命令、路径或会话 ID。`);
  process.exit(code);
}

const options = {
  dshHome: process.env.DSH_HOME || join(homedir(), ".dsh"),
  since: undefined,
  until: undefined,
  roots: true,
  json: false,
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === "--help" || arg === "-h") usage(0);
  else if (arg === "--json") options.json = true;
  else if (arg === "--no-roots") options.roots = false;
  else if (arg === "--dsh-home" || arg === "--since" || arg === "--until") {
    const value = argv[index + 1];
    if (!value || value.startsWith("-")) usage(2);
    options[arg === "--dsh-home" ? "dshHome" : arg.slice(2)] = value;
    index += 1;
  } else usage(2);
}

const since = options.since ? Date.parse(options.since) : undefined;
const until = options.until ? Date.parse(options.until) : undefined;
if (options.since && !Number.isFinite(since)) throw new Error(`非法 --since: ${options.since}`);
if (options.until && !Number.isFinite(until)) throw new Error(`非法 --until: ${options.until}`);
const inWindow = (ts) => {
  if (typeof ts !== "string") return false;
  if (since !== undefined && ts < options.since) return false;
  if (until !== undefined && ts >= options.until) return false;
  return true;
};

const pluginDir = join(options.dshHome, "plugins", "dsh-decision-engine");
const telemetryPath = join(pluginDir, "telemetry.jsonl");
if (!existsSync(telemetryPath)) {
  throw new Error(`找不到审批遥测：${telemetryPath}`);
}
if (typeof zlib.zstdDecompressSync !== "function") {
  throw new Error("当前 Node 没有 zlib.zstdDecompressSync；需要 Node >= 22.15");
}

const telemetry = readFileSync(telemetryPath, "utf8").split("\n");
const sessions = new Set();
let minTs;
let maxTs;
for (const line of telemetry) {
  const row = parseJsonlLine(line);
  if (!row || row.point !== "authorize" || !row.audit || !inWindow(row.ts)) continue;
  sessions.add(row.audit.session_id);
  if (!minTs || row.ts < minTs) minTs = row.ts;
  if (!maxTs || row.ts > maxTs) maxTs = row.ts;
}

function sessionTranscripts() {
  const root = join(options.dshHome, "sessions");
  if (!existsSync(root)) return new Map();
  const map = new Map();
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const projectDir = join(root, project.name);
    let children;
    try { children = readdirSync(projectDir, { withFileTypes: true }); } catch { continue; }
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const file = join(projectDir, child.name, "session.v4.jsonl.zstd");
      if (existsSync(file)) map.set(child.name, file);
    }
  }
  return map;
}

const transcripts = sessionTranscripts();
const commands = [];
let missingSessions = 0;
for (const sessionId of sessions) {
  const file = transcripts.get(sessionId);
  if (!file) { missingSessions += 1; continue; }
  let text;
  try { text = zlib.zstdDecompressSync(readFileSync(file)).toString("utf8"); } catch { continue; }
  let cwd;
  const sessionCommands = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const event = parseJsonlLine(line);
    if (!event) continue;
    if (event.type === "session" && typeof event.cwd === "string") cwd = event.cwd;
    if (event.type !== "assistant/message") continue;
    if (typeof event.time !== "number") continue;
    if (since !== undefined && event.time < since) continue;
    if (until !== undefined && event.time >= until) continue;
    for (const block of event.data?.message?.content ?? []) {
      if (block.type !== "tool-call" || block.name !== "bash") continue;
      let args;
      try { args = JSON.parse(block.arguments); } catch { continue; }
      if (typeof args?.command === "string") sessionCommands.push(args.command);
    }
  }
  for (const command of sessionCommands) commands.push({ command, cwd, sessionId });
}

const families = new Map();
const misses = new Map();
let hits = 0;
let noRootHits = 0;
let sedTotal = 0;
let sedWithN = 0;
let sedSimpleScript = 0;
for (const { command, cwd } of commands) {
  const roots = options.roots && cwd ? [cwd] : [];
  const contract = readOnlyShellContract({ toolName: "bash", args: { command, description: "audit-shell-coverage" }, roots });
  const noRoot = readOnlyShellContract({ toolName: "bash", args: { command, description: "audit-shell-coverage" }, roots: [] });
  if (contract) hits += 1;
  if (noRoot) noRootHits += 1;
  const family = shellFamilyOf(command);
  if (family === "sed") {
    sedTotal += 1;
    if (/(?:^|\s)-[A-Za-z]*n[A-Za-z]*(?:\s|$)/.test(command)) sedWithN += 1;
    const firstQuoted = [...command.matchAll(/(?:'([^']*)'|"([^"]*)")/g)].map((match) => match[1] ?? match[2])[0] ?? "";
    if (/^\d+(?:,\d+)?p$/.test(firstQuoted)) sedSimpleScript += 1;
  }
  const miss = contract ? "none" : readOnlyShellMiss({ toolName: "bash", args: { command, description: "audit-shell-coverage" }, roots });
  const record = families.get(family) ?? { calls: 0, hits: 0, misses: {} };
  record.calls += 1;
  if (contract) record.hits += 1;
  else {
    record.misses[miss] = (record.misses[miss] ?? 0) + 1;
    misses.set(miss, (misses.get(miss) ?? 0) + 1);
  }
  families.set(family, record);
}

const topFamilies = [...families.entries()]
  .map(([family, value]) => ({ family, calls: value.calls, hits: value.hits, missReasons: value.misses }))
  .sort((left, right) => right.calls - left.calls || right.hits - left.hits)
  .slice(0, 20);
const summary = {
  generatedAt: new Date().toISOString(),
  dshHome: options.dshHome,
  window: { since: options.since ?? null, until: options.until ?? null, minTs: minTs ?? null, maxTs: maxTs ?? null },
  sessions: sessions.size,
  sessionsWithoutTranscript: missingSessions,
  bashCalls: commands.length,
  contractHits: hits,
  hitRate: commands.length ? Number((hits / commands.length * 100).toFixed(2)) : 0,
  noRootHits,
  noRootHitRate: commands.length ? Number((noRootHits / commands.length * 100).toFixed(2)) : 0,
  sedShapes: { total: sedTotal, withN: sedWithN, simpleRangePrint: sedSimpleScript },
  missReasons: Object.fromEntries([...misses.entries()].sort(([a], [b]) => a.localeCompare(b))),
  topFamilies,
};
if (options.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log("shell 审批只读覆盖率（本地只读重放）");
  console.log(`DSH_HOME: ${summary.dshHome}`);
  console.log(`窗口: ${summary.window.since ?? "最早"} → ${summary.window.until ?? "现在"}（数据 ${summary.window.minTs ?? "n/a"} → ${summary.window.maxTs ?? "n/a"}）`);
  console.log(`会话: ${summary.sessions}（缺会话明细 ${summary.sessionsWithoutTranscript}）`);
  console.log(`bash 调用: ${summary.bashCalls}`);
  console.log(`只读契约命中: ${summary.contractHits}（${summary.hitRate}%）；不带 roots: ${summary.noRootHits}（${summary.noRootHitRate}%）`);
  console.log(`sed 形态: ${JSON.stringify(summary.sedShapes)}`);
  console.log(`未命中原因: ${JSON.stringify(summary.missReasons)}`);
  console.log("族（调用 / 命中 / 未命中原因）:");
  for (const family of summary.topFamilies) {
    console.log(`  ${family.family}: ${family.calls} / ${family.hits} / ${JSON.stringify(family.missReasons)}`);
  }
}
