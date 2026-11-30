import test from "node:test";
import assert from "node:assert/strict";
import { classifyShellWords, shellFamilyOf } from "../lib/guard/shell-words.js";
import { classifyToolEffect } from "../lib/guard/effects.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const DESCRIPTION = "fixture shell word classification only";

function words(command) {
  return classifyShellWords(command);
}
function effectOf(command, toolName = "bash") {
  return classifyToolEffect({ toolName, args: { command, description: DESCRIPTION }, trustedContext: {} });
}

test("dangerous words inside arguments of read-only commands are data, not commands", () => {
  const cases = [
    ["grep -nE 'sudo -u|rm -f' docs/fixture.md", "grep"],
    ["grep -n 'sudo' README.md", "grep"],
    ["rg -n 'rm -rf' src/", "rg"],
    ["echo 'sudo rm -rf /'", "echo"],
    ["printf '%s\\n' 'sudo'", "printf"],
    ["cat 'sudo.md'", "cat"],
    ["sort -u 'rm.txt'", "sort"],
    ["ls 'sudo'", "ls"],
    ["stat 'rm.txt'", "stat"],
    ["Get-ChildItem -Filter 'sudo'", "get-childitem"],
    ["Get-Content 'rm.txt'", "get-content"],
    ["Select-String -Pattern 'sudo' 'README.md'", "select-string"],
    ["grep -n 'sudo' README.md 2>/dev/null", "grep"],
    ["grep -n 'sudo' README.md >/dev/null", "grep"],
    ["grep -n 'sudo' README.md 2>&1", "grep"],
    ["command -v rm", "command"],
  ];
  for (const [command, family] of cases) {
    const result = words(command);
    assert.equal(result.privileged, false, command);
    assert.equal(result.destructive, false, command);
    assert.equal(result.uncertain, false, command);
    assert.equal(result.narrowed, true, command);
    assert.equal(shellFamilyOf(command), family, command);
  }
});

test("real dangerous commands still win, including wrappers and code carriers", () => {
  const cases = [
    ["sudo -u fixture true", true, false],
    ["FOO=1 sudo true", true, false],
    ["grep 'x' file && sudo true", true, false],
    ["timeout 10 sudo true", true, false],
    ["env FOO=1 sudo true", true, false],
    ["command sudo true", true, false],
    ["bash -c 'sudo true'", true, false],
    ["bash -c 'grep sudo file'", false, false],
    ["bash -c echo rm", false, false],
    ["bash -lc 'rm -rf /tmp/x'", false, true],
    ["sh -c 'echo x; rm -rf y'", false, true],
    ["eval 'sudo id'", true, false],
    ["eval 'grep sudo file'", false, false],
    ["pwsh -Command 'Get-Item x; Remove-Item y'", false, true],
    ["pwsh -Command 'Get-ChildItem -Filter sudo'", false, false],
    ["echo sudo | sh", true, false],
    // 非 shell 代码承载按今天口径扫描 payload 原文：分号后的危险词命中，
    // 引号里的 print("rm") / console.log("sudo") 不新增误拒。
    ["python3 -c 'import os; os.system(\"rm -rf /tmp/x\")'", false, false],
    ["python3 -c 'x; rm y'", false, true],
    ["python3 -c 'print(\"rm\")'", false, false],
    ["node -e 'console.log(\"sudo\")'", false, false],
    ["node -e 'x; rm y'", false, true],
    ["rm -rf /tmp/fixture", false, true],
    ["pwd; rm -f /tmp/fixture", false, true],
    ["git reset --hard", false, true],
    ["git clean -fdx", false, true],
    ["find . -exec rm {} \\;", false, true],
    ["xargs rm", false, true],
    ["Get-Location; Remove-Item fixture.txt", false, true],
    // 写文件可能让参数变成后续可执行的数据，因此文件重定向不做豁免。
    ["grep -n 'sudo' README.md > fixture.out", true, false],
    ["echo sudo > fixture.sh; sh fixture.sh", true, false],
    ["grep -n 'sudo' README.md | sh", true, false],
    ["grep -n 'sudo' README.md 2>fixture.err", true, false],
  ];
  for (const [command, privileged, destructive] of cases) {
    const result = words(command);
    assert.equal(result.privileged, privileged, command);
    assert.equal(result.destructive, destructive, command);
  }
});

test("uncertain shell syntax falls back to whole-command scanning", () => {  for (const command of [
    "grep \"$(echo sudo)\" file",
    "echo `sudo`",
    "cat <<EOF\nsudo\nEOF",
    "grep 'sudo",
  ]) {
    const result = words(command);
    assert.equal(result.uncertain, true, command);
    assert.equal(result.privileged, true, command);
  }
});

test("shell tool keeps original raw-regex semantics", () => {
  assert.equal(classifyShellWords("grep 'sudo' f", { rawOnly: true }).privileged, false);
  assert.equal(classifyShellWords("grep 'sudo' f").privileged, false);
  assert.equal(classifyShellWords("sudo id", { rawOnly: true }).privileged, true);
  assert.equal(classifyShellWords("rm -rf /", { rawOnly: true }).destructive, true);
});

test("read-only grep patterns containing sudo/rm are not locally hazard-classified", () => {
  const local = effectOf("grep -nE 'sudo -u|rm -f' docs/fixture.md");
  assert.equal(local.kind, "read_local");
  assert.equal(local.reasonCodes[0], "known-read-only-shell-command");
  const absolute = effectOf("grep -nE 'sudo|rm' /etc/fixture.md");
  assert.notEqual(absolute.kind, "privileged", "absolute path stays unresolved, not privileged");
  assert.notEqual(absolute.kind, "destructive", "absolute path stays unresolved, not destructive");
  const pwsh = effectOf("Get-ChildItem -Filter 'sudo'", "pwsh");
  assert.notEqual(pwsh.kind, "privileged");
  assert.notEqual(pwsh.kind, "destructive");
});

test("real shell hazards keep their effect kind and reason code", () => {
  for (const [command, kind, reason] of [
    ["sudo -u fixture true", "privileged", "possible-shell-privilege-change"],
    ["rm -rf /tmp/fixture", "destructive", "possible-shell-destructive-effect"],
    ["curl https://example.invalid", "external_network", "possible-shell-external-effect"],
    ["Get-Location; sudo fixture", "privileged", "possible-shell-privilege-change"],
    ["Get-Location; Remove-Item fixture.txt", "destructive", "possible-shell-destructive-effect"],
  ]) {
    const effect = effectOf(command, command.startsWith("Get-") ? "pwsh" : "bash");
    assert.equal(effect.kind, kind, command);
    assert.deepEqual(effect.reasonCodes, [reason], command);
  }
});

test("standalone Bash literal document stays a write under review, not a destructive command", () => {
  const body = "The guide cites git clean -fdx as an example only.";
  for (const header of ["cat > docs/notes.md <<'NOTE'", "cat <<'NOTE' >docs/notes.md"]) {
    const example = [header, body, "NOTE"].join("\n");
    assert.equal(words(example).destructive, true, "the generic scanner remains conservative");
    assert.equal(words(example).uncertain, true);
    const effect = effectOf(example);
    assert.equal(effect.kind, "unknown");
    assert.equal(effect.known, false);
    assert.equal(effect.highImpact, true);
    assert.equal(effect.shell.family, "cat");
    assert.equal(effect.shell.narrowed, true);
    for (const unknownDialect of ["pwsh", "shell"]) {
      assert.equal(effectOf(example, unknownDialect).kind, "destructive", unknownDialect);
    }
  }
});

test("literal-body narrowing is unavailable to expansions, interpreters and command chains", () => {
  const body = " git clean -fdx ";
  for (const command of [
    ["cat > notes.md <<NOTE", body, "NOTE"].join("\n"),
    ["bash > notes.md <<'NOTE'", body, "NOTE"].join("\n"),
    ["cat <<'NOTE' > notes.md | bash", body, "NOTE"].join("\n"),
    ["cat > notes.md <<'NOTE' && bash notes.md", body, "NOTE"].join("\n"),
    ["cat > notes.md <<'NOTE'", "NOTE", body, "NOTE"].join("\n"),
    ["cat > notes.md <<'NOTE'", body, "NOTE "].join("\n"),
    ["cat > folder/../notes.md <<'NOTE'", body, "NOTE"].join("\n"),
  ]) {
    const effect = effectOf(command);
    assert.equal(effect.kind, "destructive", command);
    assert.equal(effect.shell.narrowed, false, command);
  }
});

// No shell process executes: the fixture only counts the host continuation.
test("neutral document avoids false mandatory deny; executable work still requires native approval", async () => {
  const fixture = await createGuardFixture({ approval: "never", choice: "low", config: { guardFallback: "session" } });
  try {
    const body = "This fixture mentions git clean -fdx in prose.";
    const script = ["cat > notes.md <<'NOTE'", body, "NOTE"].join("\n");
    const normal = await fixture.run("bash", { command: script });
    assert.equal(normal.decision.kind, "allow"); // The host continuation, not a grant.
    assert.equal(fixture.modelCalls, 1);
    assert.equal(fixture.records[0].audit.mandatory.status, "unknown");
    assert.equal(fixture.records[0].audit.pluginReturnedAction, "defer_to_host");
    const executable = await fixture.run("bash", { command: [script, "git clean -fdx"].join("\n") });
    assert.equal(executable.decision.kind, "deny");
    assert.equal(executable.decision.info.code, "DECISION_ENGINE_APPROVAL_DISABLED");
    assert.equal(fixture.modelCalls, 1, "deterministic approval requirement precedes model review");
    assert.equal(fixture.sideEffects, 1);
  } finally {
    await fixture.cleanup();
  }
});
