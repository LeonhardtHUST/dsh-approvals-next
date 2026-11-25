#!/usr/bin/env node
/**
 * 开发环境一键安装：把当前仓库打包成 tarball，安装到指定 DSH profile，
 * 并在已有安装时覆盖它。
 *
 * 为什么走 `dsh plugin ... add` 而不是手写 profile：
 *   profile 的依赖树、bundle 选择与兼容性校验都由 DSH 的 plugin-manager
 *   维护；直接改 package.json / 跑 pnpm 会绕过这些检查。本脚本只负责
 *   「打包当前工作树」和「把 tarball 交给 dsh plugin」，安装与覆盖由 DSH
 *   自己的命令完成。
 *
 * 用法：
 *   node scripts/install-dev.mjs                    # 安装到当前实例（$DSH_PROFILE，通常 web）
 *   node scripts/install-dev.mjs --profile desktop  # 安装到指定 profile
 *   node scripts/install-dev.mjs --dsh-home /path   # 安装到另一套 DSH_HOME
 *   node scripts/install-dev.mjs --dry-run          # 只打印将执行的命令
 *
 * 安装后需要重启对应 DSH 实例才能加载新构建；脚本不会自动重启，
 * 以免打断正在使用该实例的会话。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const PACKAGE_NAME = MANIFEST.name;
const BASE_VERSION = String(MANIFEST.version).split("+")[0];
const TARBALL = join(ROOT, "release-artifacts", "dev", "dsh-decision-engine.tgz");

/** 读取 git 输出；失败时返回空串，不阻塞打包。 */
function gitOutput(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

/**
 * 安装版本 = 基础版本 + commit + UTC 构建时间。
 * 同一个版本号可以多次安装，这个后缀让 profile 里的版本能区分是哪次构建。
 * 只用 semver 的 build metadata（+ 之后），不改变版本优先级，避免影响兼容性判断。
 */
const BUILD_COMMIT = gitOutput(["rev-parse", "--short=7", "HEAD"]) || "nogit";
const BUILD_PATHS = [
  "lib", "locale", "package.json", "cordis.patch.yml", "config.example.yml",
  "icon.svg", "docs", "README.md", "README.zh.md", "scripts/migrate-profile.mjs",
];
const BUILD_DIRTY = gitOutput(["status", "--porcelain", "--untracked-files=all", "--", ...BUILD_PATHS]).length > 0;
const BUILD_DATE = new Date();
const pad2 = (value) => String(value).padStart(2, "0");
// YYMMDDHHmmss，UTC；比完整 ISO 短一半，仍精确到秒、可读。
const BUILD_TIME = `${String(BUILD_DATE.getUTCFullYear()).slice(2)}${pad2(BUILD_DATE.getUTCMonth() + 1)}${pad2(BUILD_DATE.getUTCDate())}${pad2(BUILD_DATE.getUTCHours())}${pad2(BUILD_DATE.getUTCMinutes())}${pad2(BUILD_DATE.getUTCSeconds())}`;
const BUILD_TIME_ISO = BUILD_DATE.toISOString();
const BUILD_VERSION = `${BASE_VERSION}+${BUILD_COMMIT}.${BUILD_TIME}${BUILD_DIRTY ? ".d" : ""}`;

function usage(code = 2) {
  console.error(
    [
      "用法: node scripts/install-dev.mjs [--profile <name>] [--dsh-home <dir>] [--dry-run]",
      "",
      `默认安装到当前实例：profile=${process.env.DSH_PROFILE ?? "web"}，DSH_HOME=${process.env.DSH_HOME ?? join(homedir(), ".dsh")}`,
      "已有同包安装会被 file: tarball 覆盖；安装后需重启对应 DSH 实例生效。",
    ].join("\n"),
  );
  process.exit(code);
}

function parseArgs(argv) {
  const options = {
    profile: process.env.DSH_PROFILE ?? "web",
    dshHome: process.env.DSH_HOME ?? join(homedir(), ".dsh"),
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--profile" || arg === "-p") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) usage();
      options.profile = value;
      index += 1;
    } else if (arg === "--dsh-home") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) usage();
      options.dshHome = resolve(value);
      index += 1;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      usage(0);
    } else {
      // 也允许把 profile 名作为第一个位置参数。
      if (options.profile === (process.env.DSH_PROFILE ?? "web") && !arg.startsWith("-")) {
        options.profile = arg;
      } else {
        usage();
      }
    }
  }
  return options;
}

function run(command, args, { env = process.env, dryRun = false } = {}) {
  const rendered = [command, ...args].join(" ");
  console.log(`$ ${rendered}`);
  if (dryRun) return { status: 0 };
  const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit", env });
  if (result.error !== undefined) {
    console.error(`无法执行 ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`命令失败（exit ${String(result.status)}）：${rendered}`);
    process.exit(result.status ?? 1);
  }
  return result;
}

/** 打包并只改写 tarball 内的版本号，避免为了加后缀去改仓库 package.json。 */
function packBuild(outPath, version) {
  const temp = mkdtempSync(join(tmpdir(), "dsh-dev-pack-"));
  const baseTarball = join(temp, "base.tgz");
  const work = join(temp, "work");
  try {
    run(process.env.PNPM_BIN ?? "pnpm", ["pack", "--out", baseTarball]);
    mkdirSync(work, { recursive: true });
    run("tar", ["-xzf", baseTarball, "-C", work]);
    const manifestPath = join(work, "package", "package.json");
    const text = readFileSync(manifestPath, "utf8");
    if (!/"version"\s*:/.test(text)) {
      throw new Error(`打包内容里没有可改写的 version：${manifestPath}`);
    }
    writeFileSync(manifestPath, text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`));
    mkdirSync(dirname(outPath), { recursive: true });
    run("tar", ["-czf", outPath, "-C", work, "package"]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}


/** 把整棵 lib 目录按「相对路径 + 内容」哈希，用来确认 profile 里不是旧构建。 */
function hashTree(root) {
  const hash = createHash("sha256");
  const walk = (current) => {
    const entries = readdirSync(current, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        hash.update(relative(root, full));
        hash.update("\0");
        hash.update(readFileSync(full));
        hash.update("\0");
      }
    }
  };
  walk(root);
  return hash.digest("hex");
}

function profileDirOf(dshHome, profile) {
  return join(dshHome, "profiles", profile);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

const options = parseArgs(process.argv.slice(2));
const profileDir = profileDirOf(options.dshHome, options.profile);
const profileManifestPath = join(profileDir, "package.json");
const installedManifestPath = join(profileDir, "node_modules", PACKAGE_NAME, "package.json");
const installedEntry = join(profileDir, "node_modules", PACKAGE_NAME, "lib", "index.js");

console.log(`仓库:    ${ROOT}`);
console.log(`包:      ${PACKAGE_NAME}@${BUILD_VERSION}`);
console.log(`构建:    commit ${BUILD_COMMIT}${BUILD_DIRTY ? "（工作树有未提交改动）" : ""}，UTC ${BUILD_TIME_ISO}`);
console.log(`实例:    profile=${options.profile}  (${profileDir})`);
console.log(`DSH_HOME:${options.dshHome}`);
if (!existsSync(profileManifestPath)) {
  console.log("提示: 该 profile 尚未初始化，dsh plugin 会按官方模板创建它。");
}

// 1) 打包当前工作树，并只改写 tarball 内的 version 为「基础版本+commit+时间」。
//    固定输出路径，避免每次多一个版本文件，也方便 profile 用稳定的 file: 路径重新安装。
if (!options.dryRun) {
  mkdirSync(join(ROOT, "release-artifacts", "dev"), { recursive: true });
  rmSync(TARBALL, { force: true });
}
if (options.dryRun) {
  console.log(`$ pnpm pack --out ${TARBALL}  # 打包内版本 ${BUILD_VERSION}`);
} else {
  packBuild(TARBALL, BUILD_VERSION);
}
if (!options.dryRun && !existsSync(TARBALL)) {
  console.error(`打包后没有找到 ${TARBALL}`);
  process.exit(1);
}

// 2) 交给 DSH 自己的 plugin-manager：安装/覆盖依赖、校验 bundle、更新选择。
//    --save-prod 保持它是普通依赖；--force 让 pnpm 重新落盘同名版本。
const dshEnv = { ...process.env, DSH_HOME: options.dshHome };
run(
  process.env.DSH_BIN ?? "dsh",
  ["plugin", "--profile", options.profile, "add", "--save-prod", "--force", TARBALL],
  { env: dshEnv, dryRun: options.dryRun },
);

if (options.dryRun) {
  console.log("\n[dry-run] 未写入 profile。");
  process.exit(0);
}

// 3) 验证安装结果：版本（含本次构建后缀）、bundle 选择、以及 lib 树确实是本次源码。
const installedManifest = readJson(installedManifestPath);
const profileManifest = readJson(profileManifestPath);
const installedVersion = installedManifest?.version;
const bundles = profileManifest?.dsh?.profile?.bundles;
if (installedVersion !== BUILD_VERSION) {
  console.error(`安装校验失败：期望 ${BUILD_VERSION}，实际 ${String(installedVersion)}`);
  process.exit(1);
}
if (!Array.isArray(bundles) || !bundles.includes(PACKAGE_NAME)) {
  console.error(`安装校验失败：${PACKAGE_NAME} 不在 ${profileManifestPath} 的 dsh.profile.bundles 里`);
  process.exit(1);
}
if (!existsSync(join(profileDir, "node_modules", PACKAGE_NAME, "lib"))) {
  console.error("安装校验失败：profile 里没有安装后的 lib 目录");
  process.exit(1);
}
if (hashTree(join(profileDir, "node_modules", PACKAGE_NAME, "lib")) !== hashTree(join(ROOT, "lib"))) {
  console.error("安装校验失败：profile 里的 lib 与仓库当前源码不一致（覆盖未生效）");
  process.exit(1);
}

console.log(`\n已安装 ${PACKAGE_NAME}@${BUILD_VERSION} 到 profile ${options.profile}`);
console.log(`入口校验通过：${installedEntry}`);
console.log(`tarball：${TARBALL}`);
if (options.profile === (process.env.DSH_PROFILE ?? "web") && options.dshHome === (process.env.DSH_HOME ?? join(homedir(), ".dsh"))) {
  console.log("这是当前实例；重启 DSH（重新运行 dsh web / 重启 Desktop）后加载新构建。脚本不会自动重启，以免中断当前会话。");
} else {
  console.log(`启动 profile ${options.profile} 时加载新构建。`);
}
