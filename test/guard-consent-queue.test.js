import assert from "node:assert/strict";
import test from "node:test";
import { createConsentQueue, detectShell, summarizeCall } from "../lib/guard/consent-queue.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const call = { command: "rm -rf /tmp/fixture-queue", description: "fixture" };
const exec = { name: "pwsh", arguments: call };

test("queue dedupes, lists per session and expires", () => {
  let now = 1000;
  const queue = createConsentQueue({ ttlMs: 10, now: () => now });
  const first = queue.add({ sessionId: "s1", tool: "pwsh", signature: "pwsh\u0000command:x", label: "x", reason: "approval-policy-never" });
  const dup = queue.add({ sessionId: "s1", tool: "pwsh", signature: "pwsh\u0000command:x", label: "x", reason: "approval-policy-never" });
  assert.equal(first.id, dup.id);
  assert.equal(queue.add({ sessionId: "s2", tool: "pwsh", signature: "pwsh\u0000command:y", label: "y" }).sessionId, "s2");
  assert.equal(queue.list("s1").length, 1);
  assert.equal(queue.list().length, 2);
  now += 11;
  assert.equal(queue.list().length, 0);
});

test("take only accepts known ids and valid actions", () => {
  const queue = createConsentQueue();
  const entry = queue.add({ sessionId: "s1", tool: "pwsh", signature: "s", label: "l" });
  assert.equal(queue.take(entry.id, "approve")?.action, "approve");
  assert.equal(queue.take(entry.id, "approve"), undefined);
  const second = queue.add({ sessionId: "s1", tool: "pwsh", signature: "s2", label: "l" });
  assert.equal(queue.take(second.id, "delete"), undefined);
  assert.equal(queue.size(), 1);
});

test("a denied call is queued instead of asking a doomed host question", async () => {
  const added = [];
  const queue = { add: (entry) => { added.push(entry); return { id: "q1", ...entry }; }, list: () => [], take: () => undefined, size: () => 1 };
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue });
  try {
    const { decision } = await fixture.run("pwsh", call);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "plugin-consent-required");
    assert.match(decision.reason, /DecisionReceiptV1: /);
    assert.match(decision.reason, /await_plugin_consent/);
    assert.equal(added.length, 1);
    assert.equal(added[0].reason, "approval-policy-never");
    assert.equal(fixture.records[0].audit.consent, "queued");
  } finally { await fixture.cleanup(); }
});

test("a panel approval authorizes the identical retry once", async () => {
  const entries = [];
  const allowlist = {
    match: async (sessionId, exec) => {
      const sig = `${exec.name}\u0000command:${exec.arguments.command}`;
      const hit = entries.find((entry) => entry.sessionId === sessionId && entry.signature === sig);
      return hit;
    },
    add: async () => ({}),
  };
  const queue = { add: (entry) => ({ id: "q1", ...entry }), list: () => [], take: () => undefined, size: () => 1 };
  const fixture = await createGuardFixture({ approval: "never", allowlist, consentQueue: queue });
  try {
    const first = await fixture.run("pwsh", call);
    assert.equal(first.decision.kind, "deny");
    assert.equal(first.decision.info.reason, "plugin-consent-required");
    entries.push({ sessionId: fixture.records[0].audit.session_id, signature: `pwsh\u0000command:${call.command}` });
    const second = await fixture.run("pwsh", call);
    assert.equal(second.decision.kind, "allow");
    assert.equal(fixture.records[1].audit.reasonCode, "session-allowlist-hit");
  } finally { await fixture.cleanup(); }
});

test("queueing injects a notice that drives the agent into the blocking survey", async () => {
  const notices = [];
  const queue = { add: (entry) => ({ id: "q9", ...entry }), list: () => [], take: () => undefined, size: () => 1 };
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue, notifyConsent: (_session, request) => { notices.push(request); return true; } });
  try {
    await fixture.run("pwsh", call);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].id, "q9");
    assert.equal(notices[0].tool, "pwsh");
  } finally { await fixture.cleanup(); }
});

test("queue entries carry a title, explanation, environment, shell and code", () => {
  const queue = createConsentQueue();
  const entry = queue.add({
    sessionId: "s1", tool: "bash", signature: "bash\u0000command:ls -la /tmp",
    label: "ls -la /tmp", reason: "approval-policy-never",
    summary: summarizeCall("bash", { command: "ls -la /tmp" }),
    explanation: "The destination is unresolved.",
    environment: { cwd: "/workspace", sandbox: "workspace-write" },
    shell: detectShell("bash", "ls -la /tmp"),
    code: "ls -la /tmp", codeKind: "command",
  });
  const [item] = queue.list("s1");
  assert.equal(item.summary, "ls -la /tmp");
  assert.equal(item.explanation, "The destination is unresolved.");
  assert.deepEqual(item.environment, { cwd: "/workspace", sandbox: "workspace-write" });
  assert.equal(item.shell, "bash");
  assert.equal(item.code, "ls -la /tmp");
  assert.equal(entry.id, item.id);
});

test("shell detection and summaries cover non-shell tools", () => {
  assert.equal(detectShell("pwsh", ""), "pwsh");
  assert.equal(detectShell("bash", "fish -c x"), "bash");
  assert.equal(detectShell("shell", "zsh script.sh"), "zsh");
  assert.equal(detectShell("write", ""), undefined);
  assert.equal(summarizeCall("write", { file_path: "/tmp/a.txt", content: "x" }), "write: /tmp/a.txt");
  assert.equal(summarizeCall("bash", { command: "git status\ngit diff" }), "git status");
  assert.equal(summarizeCall("todo_write", {}), "todo_write");
});

test("the injected notice only promises a questionnaire when the tool exists", async () => {
  const notices = [];
  const queue = { add: (entry) => ({ id: "q1", ...entry }), list: () => [], take: () => undefined, size: () => 1 };
  for (const askUserTool of [true, false]) {
    const fixture = await createGuardFixture({
      approval: "never", consentQueue: queue, askUserTool,
      notifyConsent: (_session, request, options) => { notices.push(options); return true; },
    });
    try { await fixture.run("pwsh", call); } finally { await fixture.cleanup(); }
  }
  assert.deepEqual(notices.map((n) => n.hasAskUserTool), [true, false]);
});

test("notice messages satisfy the host's user/message validation", async () => {
  const { buildConsentNotice, buildConfirmNotice } = await import("../lib/guard/notices.js");
  const assertValid = (message) => {
    if (typeof message?.id !== "string" || message.id === "") throw new Error("lacks an identified message");
    if (message.role !== "user") throw new Error("wrong role");
    if (typeof message.source?.kind !== "string" || message.source.kind === "") throw new Error("invalid source");
    if (!Array.isArray(message.content)) throw new Error("invalid content");
  };
  for (const message of [
    buildConsentNotice({ id: "q1", tool: "bash" }, { hasAskUserTool: true }),
    buildConsentNotice({ id: "q1", tool: "bash" }, { hasAskUserTool: false }),
    buildConfirmNotice({ tool: "mcp__lceda__bridge_execute" }),
  ]) {
    assertValid(message);
    const text = message.content[0].text;
    assert.ok(text.startsWith("[decision-engine-consent]"));
    assert.ok(message.source.summary.length <= 120);
  }
  // The two consent variants must differ only in the actionable step.
  const withTool = buildConsentNotice({ id: "q" }, { hasAskUserTool: true }).content[0].text;
  const withoutTool = buildConsentNotice({ id: "q" }, { hasAskUserTool: false }).content[0].text;
  assert.match(withTool, /ask_user_question/);
  assert.doesNotMatch(withoutTool, /ask_user_question/);
  assert.match(withoutTool, /Approvals tab/);
});
