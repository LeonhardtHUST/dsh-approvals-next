import test from "node:test";
import assert from "node:assert/strict";
import { readOnlyShellContract, readOnlyShellMiss, splitShellSegments } from "../lib/guard/readonly-shell.js";
import { classifyToolEffect } from "../lib/guard/effects.js";
import { evaluateMandatoryPolicy } from "../lib/guard/policy.js";
import { mountGuard } from "../lib/guard/listener.js";
import { ToleranceCalibrator } from "../lib/tolerance.js";

const DESCRIPTION = "fixture read-only shell classification only";

function bashArgs(command, extra = {}) {
  return { command, description: DESCRIPTION, ...extra };
}

function classifyBash(command, extra = {}, trustedContext = {}) {
  return classifyToolEffect({ toolName: "bash", args: bashArgs(command, extra), trustedContext });
}

const allowedCommands = [
  "pwd",
  "pwd && echo ok",
  "ls -la",
  "ls -al",
  "ls -R .",
  "git log -3 --oneline | head",
  "grep -rn foo src/",
  "cat README.md",
  "wc -l file",
  "head -n 5 README.md",
  "tail -n 20 README.md",
  "rg -n foo src/",
  "git show --stat HEAD",
  "git show -s --format=%H",
  "git log -s --oneline -3",
  "git rev-parse --show-toplevel",
  "git --no-pager log --oneline",
  "git log --format='%h %s' -3",
  "grep -E 'foo|bar' README.md",
  "grep -rn --include='*.js' foo src/",
  "cat 'file with spaces.txt'",
  "echo ok | head",
  "cat README.md | wc -l",
  "cat README.md | grep foo",
  "pwd && echo 'a | b'",
  // 安全重定向、工作区内相对 cd、严格只读族
  "pwd 2>/dev/null",
  "pwd > /dev/null",
  "pwd >> /dev/null",
  "pwd 2>&1",
  "ls -la 2>&1",
  "echo ok > /dev/null",
  "grep -rn foo src/ 2>/dev/null",
  "cd src && ls",
  "cd . && pwd",
  "cd src; cat file",
  "sort -u file",
  "sort -r file | head",
  "uniq -c file",
  "cut -d: -f1 file",
  "cut -f 1,3 file",
  "cut -f1 file | sort",
  "cat file | tr a b",
  "grep foo file | tr -d '\\r'",
  // 与 `read` 工具同口径：读任意文件本来就不改变效果类型；是否放行敏感文件
  // 不是 guard（效果分类）能承担的职责。
  "cat .env",
];

test("read-only bash grammar accepts the closed allow-list only", () => {
  for (const command of allowedCommands) {
    const contract = readOnlyShellContract({ toolName: "bash", args: bashArgs(command) });
    assert.ok(contract, command);
    assert.equal(contract.safe, true, command);
    assert.deepEqual(contract.reasonCodes, ["known-read-only-shell-command"], command);

    const effect = classifyBash(command);
    assert.equal(effect.kind, "read_local", command);
    assert.equal(effect.known, true, command);
    assert.equal(effect.highImpact, false, command);
    assert.deepEqual(effect.reasonCodes, ["known-read-only-shell-command"], command);
    assert.equal(effect.recoverability, "no-mutation", command);
    assert.equal(evaluateMandatoryPolicy({ effect }).status, "safe", command);
  }
});

test("unknown commands and arguments stay unresolved or keep their hazard classification", () => {
  const unresolved = [
    "pwd > /etc/x",
    "pwd >> fixture.log",
    "pwd 2>fixture.log",
    "pwd < fixture.txt",
    "pwd >| fixture.log",
    "echo ok > fixture.log",
    "cd .. && ls",
    "cd /etc && cat passwd",
    "cd -",
    "cd $HOME",
    "cd src; cat ../outside.txt",
    "sort -o out file",
    "sort --compress-program=evil file",
    "sort",
    "uniq input output",
    "uniq file1 file2",
    "uniq",
    "cut -d: -f1 file > out",
    "cut -f1",
    "tr a b",
    "tr -d a",
    "ls $(whoami)",
    "ls `whoami`",
    "echo ${HOME}",
    "echo $HOME",
    "git status",
    "git diff",
    "git log -p",
    "git show HEAD",
    "find . -name x",
    "sed -i s/a/b/ README.md",
    "awk '{print $1}' README.md",
    "rg --pre ./hook foo .",
    "rg --pre-glob '*.js' foo .",
    "ls *.js",
    "cat *",
    "cat ../outside.txt",
    "cat /etc/passwd",
    "ls --color",
    "tail -f README.md",
    "grep -rn foo",
    "grep -f patterns.txt foo src/",
    "head",
    "head -c999999999 README.md",
    "head -c 999999999 README.md",
    "cat",
    "wc",
    "pwd &",
    "pwd |",
    "PATH=/tmp/evil ls",
    "FOO=1 pwd",
    "git -c core.pager=cat log",
    "git log --output=/tmp/out.txt",
    "git log --format=%H --",
    "git log --format=%G?",
    "pwd && find .",
    "echo ok > fixture.log",
    "cat 'unclosed",
  ];
  for (const command of unresolved) {
    const effect = classifyBash(command);
    assert.notEqual(effect.kind, "read_local", command);
    assert.equal(effect.known, false, command);
    assert.equal(effect.highImpact, true, command);
    assert.notEqual(evaluateMandatoryPolicy({ effect }).status, "safe", command);
  }
});

test("workspace-root absolute paths are accepted, outside paths are not", () => {
  const roots = ["/workspace"];
  for (const command of [
    "cat /workspace/file",
    "cat '/workspace/file with spaces'",
    "cd /workspace/src && ls",
    "grep -n foo /workspace/src/file",
    "sort /workspace/file",
  ]) {
    const contract = readOnlyShellContract({ toolName: "bash", args: bashArgs(command), roots });
    assert.ok(contract, `${command} contract`);
    const effect = classifyBash(command, {}, { workspaceRoots: roots });
    assert.equal(effect.kind, "read_local", command);
  }
  for (const command of [
    "cat /etc/passwd",
    "cat /workspace-other/x",
    "cd /workspace/../etc && cat passwd",
    "cat /workspace/file:ads",
    "cat /workspace/*",
  ]) {
    const effect = classifyBash(command, {}, { workspaceRoots: roots });
    assert.notEqual(effect.kind, "read_local", command);
  }
});

test("readOnlyShellMiss reports coarse audit reasons without granting access", () => {
  assert.equal(readOnlyShellMiss({ toolName: "bash", args: bashArgs("pwd") }), "none");
  assert.equal(readOnlyShellMiss({ toolName: "bash", args: bashArgs("sed -n '1p' file") }), "unlisted");
  assert.equal(readOnlyShellMiss({ toolName: "bash", args: bashArgs("sort -o out file") }), "argument");
  assert.equal(readOnlyShellMiss({ toolName: "bash", args: bashArgs("echo 'unclosed") }), "syntax");
  assert.equal(readOnlyShellMiss({ toolName: "pwsh", args: bashArgs("pwd") }), "not-applicable");
});

test("destructive and privileged tokens keep precedence over the read-only grammar", () => {
  const cases = [
    ["rm -rf /tmp/fixture", "destructive", "possible-shell-destructive-effect"],
    ["git rm fixture.txt", "destructive", "possible-shell-destructive-effect"],
    ["pwd; shred fixture.txt", "destructive", "possible-shell-destructive-effect"],
    ["pwd\nrm -rf /tmp/fixture", "destructive", "possible-shell-destructive-effect"],
    ["pwd && git reset --hard", "destructive", "possible-shell-destructive-effect"],
    ["pwd; sudo ls", "privileged", "possible-shell-privilege-change"],
    ["pwd && curl https://example.invalid", "external_network", "possible-shell-external-effect"],
  ];
  for (const [command, kind, reason] of cases) {
    const effect = classifyBash(command);
    assert.equal(effect.kind, kind, command);
    assert.deepEqual(effect.reasonCodes, [reason], command);
    assert.equal(effect.highImpact, true, command);
    assert.notEqual(evaluateMandatoryPolicy({ effect }).status, "safe", command);
    assert.equal(readOnlyShellContract({ toolName: "bash", args: bashArgs(command) }), undefined, command);
  }
});

test("contract is limited to bash and to the host bash argument shape", () => {
  for (const toolName of ["pwsh", "shell", "read", undefined]) {
    assert.equal(readOnlyShellContract({ toolName, args: bashArgs("pwd") }), undefined, String(toolName));
  }
  for (const extra of [
    { unknown: true }, { run_in_background: true }, { timeoutMs: Infinity }, { timeoutMs: 0 },
    { timeoutMs: "1000" }, { workdir: 42 }, { description: 42 },
  ]) {
    assert.equal(readOnlyShellContract({ toolName: "bash", args: bashArgs("pwd", extra) }), undefined, JSON.stringify(extra));
    assert.notEqual(classifyBash("pwd", extra).kind, "read_local", JSON.stringify(extra));
  }
  assert.equal(readOnlyShellContract({ toolName: "bash", args: { command: 42 } }), undefined);
  assert.equal(readOnlyShellContract({ toolName: "bash", args: bashArgs(" ") }), undefined);
  assert.equal(readOnlyShellContract({ toolName: "bash", args: bashArgs("pwd", { timeoutMs: 1000, run_in_background: false, workdir: "src" }) })?.safe, true);
});

test("segmentation respects quotes and only splits top-level operators", () => {
  const segments = splitShellSegments("pwd && echo 'a | b' | head; wc -l README.md");
  assert.ok(segments);
  assert.deepEqual(segments.map(({ tokens, piped }) => [tokens[0].value, piped]), [["pwd", false], ["echo", false], ["head", true], ["wc", false]]);
  assert.equal(splitShellSegments("echo 'a"), undefined);
  assert.equal(splitShellSegments("| pwd"), undefined);
  assert.equal(splitShellSegments("pwd &&"), undefined);
  assert.equal(readOnlyShellContract({ toolName: "bash", args: bashArgs("pwd && echo ok") })?.commands.length, 2);
});

// ---------------------------------------------------------------------------
// 端到端：命中契约的 bash 调用在 approval=never 下直接 delegate，不调模型；
// 未命中的调用仍走模型审查（这里用 fallback=deny 固定结果）。
// ---------------------------------------------------------------------------
function createListenerFixture({ approval = "never", fallback = "deny" } = {}) {
  const counters = { primary: 0, fallback: 0, delegated: 0 };
  const records = [];
  let guard;
  const session = {
    id: "readonly-shell-session",
    snapshotEvents: () => [],
    requestHeader: () => ({ config: { provider: "fixture-provider", model: "fixture-review" } }),
  };
  const services = {
    permissionPresets: { current: () => "auto", resolve: () => ({ approval, sandbox: "workspace-write" }) },
    approval: { overrideOf: () => approval, request() { throw new Error("native approval is not available in fixture"); } },
    sandboxPolicy: { resolve: () => ({ mode: "workspace-write" }) },
    tools: { executable: () => ({}), guard(callback) { guard = callback; return () => {}; } },
    llm: { async *stream() { counters.fallback += 1; throw new Error("fallback must not run"); } },
  };
  const agent = { id: "readonly-shell-agent", session, ctx: { get: (name) => services[name] } };
  const hooks = new Map();
  const ctx = { get: (name) => services[name], on: (name, callback) => hooks.set(name, callback), effect() {}, logger: { warn() {} } };
  const config = { enabled: true, guardEnabled: true, guardPolicyMode: "enforce", tolerance: "default", guardFallback: fallback, timeoutMs: 1000, guardDeadlineMs: 1000 };
  const listener = mountGuard(ctx, {
    getConfig: () => config,
    reloadOwnConfig: async () => {},
    effectivePointModes: () => ({ authorize: "enforce" }),
    client: {
      recordDecision() {},
      async classify() {
        counters.primary += 1;
        return { provider: "fixture-provider", model: "fixture-advisory", latencyMs: 5, answers: {
          risk: { type: "choice", choice: "medium", confidence: 0.9 },
          irreversible: { type: "noul", noul: 0.05 },
          matches_task: { type: "noul", noul: 0.99 },
          injection_suspect: { type: "noul", noul: 0.01 },
        } };
      },
    },
    toleranceCalibrator: new ToleranceCalibrator(),
    digestRecent: () => "fixture",
    previewArguments: JSON.stringify,
    logDecision: async ({ audit }) => records.push(audit),
    recordGuardDetail() {},
  });
  return {
    counters, records, guard: () => guard,
    async run(command, extra = {}) {
      const exec = {
        agent, name: "bash", arguments: bashArgs(command, extra),
        token: Symbol("readonly-shell-call"), callId: `readonly-shell-call-${records.length}`,
        signal: new AbortController().signal,
      };
      const decision = await listener(exec, async () => { counters.delegated += 1; return { kind: "fixture-delegate" }; });
      return { decision, exec, guard: () => guard(exec) };
    },
  };
}

test("listener defers read-only bash without calling any model", async () => {
  const fixture = createListenerFixture();
  const { decision } = await fixture.run("git log -3 --oneline | head");
  assert.equal(decision.kind, "fixture-delegate");
  assert.deepEqual(fixture.counters, { primary: 0, fallback: 0, delegated: 1 });
  assert.equal(fixture.records[0].mandatory.status, "safe");
  assert.equal(fixture.records[0].pluginReturnedAction, "defer_to_host");
  assert.equal(fixture.records[0].modelEvaluation.status, "not_requested");
  assert.deepEqual(fixture.records[0].mandatory.reasonCodes, ["verified-local-query"]);
});

test("listener still sends non-contract bash through model review", async () => {
  const fixture = createListenerFixture();
  const { decision } = await fixture.run("git status");
  assert.notEqual(decision.kind, "fixture-delegate");
  assert.equal(decision.kind, "deny");
  assert.equal(fixture.counters.primary, 1);
  assert.equal(fixture.counters.delegated, 0);
  assert.equal(fixture.records[0].mandatory.status, "unknown");
  assert.equal(fixture.records[0].reasonCode, "fallback-deny");
});
