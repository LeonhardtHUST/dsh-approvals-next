import assert from "node:assert/strict";
import test from "node:test";
import { createConsentQueue, detectShell, summarizeCall } from "../lib/guard/consent-queue.js";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createGuardNoticeDelivery } from "../lib/guard/notices.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";
import { createAllowlistStore } from "../lib/guard/session-allowlist.js";

const call = { command: "rm -rf /tmp/fixture-queue", description: "fixture" };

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

test("a taken ticket keeps its decision readable for the blocked guard, then expires", () => {
  let now = 1000;
  const queue = createConsentQueue({ ttlMs: 10, now: () => now });
  const approved = queue.add({ sessionId: "s1", tool: "pwsh", signature: "s", label: "l" });
  assert.equal(queue.decision(approved.id), undefined);
  queue.take(approved.id, "approve");
  assert.equal(queue.decision(approved.id), "approve", "ticket removal must not erase what the user decided");
  const rejected = queue.add({ sessionId: "s1", tool: "pwsh", signature: "s2", label: "l" });
  queue.take(rejected.id, "reject");
  assert.equal(queue.decision(rejected.id), "reject");
  now += 11;
  assert.equal(queue.decision(approved.id), undefined);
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

test("notice messages satisfy the host's user/message validation", async () => {
  const { buildConsentNotice, buildConfirmNotice } = await import("../lib/guard/notices.js");
  const assertValid = (message) => {
    if (typeof message?.id !== "string" || message.id === "") throw new Error("lacks an identified message");
    if (message.role !== "user") throw new Error("wrong role");
    if (typeof message.source?.kind !== "string" || message.source.kind === "") throw new Error("invalid source");
    if (!Array.isArray(message.content)) throw new Error("invalid content");
  };
  for (const message of [
    buildConsentNotice({ id: "q1", tool: "bash" }, { callId: "call-1" }),
    buildConfirmNotice({ tool: "mcp__lceda__bridge_execute" }),
  ]) {
    assertValid(message);
    const text = message.content[0].text;
    assert.ok(text.startsWith("[decision-engine-consent]"));
    assert.ok(message.source.summary.length <= 120);
  }
  const unsafe = buildConsentNotice({ id: "q\nquoted instruction", tool: "unsafe tool" }, { callId: "<unexpected>" }).content[0].text;
  assert.doesNotMatch(unsafe, /quoted instruction|unsafe tool|unexpected/);
  assert.match(unsafe, /Approvals tab/);
});

async function waitForTickets(queue, sessionId, expected = 1) {
  for (let i = 0; i < 100; i++) {
    const items = queue.list(sessionId);
    if (items.length === expected) return items;
    await setImmediate();
  }
  assert.fail(`expected ${expected} pending ticket(s)`);
}

test("one panel approval resumes only its original call without a second question", async () => {
  const queue = createConsentQueue();
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue, allowlist: createAllowlistStore(),
    userQuestions: () => assert.fail("panel approval must not start a second question"),
  });
  try {
    const original = fixture.run("pwsh", call);
    const [first] = await waitForTickets(queue, fixture.root);
    const other = fixture.run("pwsh", call);
    const [, second] = await waitForTickets(queue, fixture.root, 2);
    assert.notEqual(first.id, second.id);
    assert.equal(fixture.sideEffects, 0);
    assert.equal(queue.take(first.id, "approve")?.action, "approve");
    assert.equal(queue.take(first.id, "approve"), undefined);
    const { decision, exec } = await original;
    assert.equal(decision.kind, "allow");
    assert.equal(fixture.sideEffects, 1);
    assert.equal(fixture.records[0].audit.consent, "approved");
    assert.equal(fixture.records[0].audit.reasonCode, "plugin-survey-approved");
    assert.deepEqual(queue.list(fixture.root).map(({ id }) => id), [second.id]);
    assert.equal(queue.take(second.id, "reject")?.action, "reject");
    assert.equal((await other).decision.info.reason, "plugin-survey-rejected");
    assert.equal(fixture.sideEffects, 1);
    assert.equal(fixture.guard(exec), undefined);
    const dispatch = fixture.hooks.get("tools/execute");
    const ensure = () => fixture.services.workingDirectory.ensure(exec.agent, exec.signal);
    assert.equal(await dispatch(exec, ensure), fixture.root);
    fixture.services.workingDirectory.get = () => join(fixture.root, "changed-before-dispatch");
    await assert.rejects(async () => dispatch(exec, ensure), { code: "DECISION_ENGINE_REVIEW_CHANGED" });
    assert.equal(fixture.guard(exec).info.code, "DECISION_ENGINE_REVIEW_CHANGED");
    assert.equal(await dispatch({ ...exec, token: Symbol("other-call") }, ensure), join(fixture.root, "changed-before-dispatch"));
  } finally { queue.dispose(); await fixture.cleanup(); }
});

test("a panel standing approval saves the exact rule and still resumes the original call", async () => {
  const queue = createConsentQueue();
  const store = createAllowlistStore();
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue, allowlist: store });
  try {
    const original = fixture.run("pwsh", call);
    const [ticket] = await waitForTickets(queue, fixture.root);
    queue.take(ticket.id, "always");
    const { decision, exec } = await original;
    assert.equal(decision.kind, "allow");
    assert.equal(fixture.records[0].audit.consent, "always");
    assert.ok(await store.match(fixture.root, exec, fixture.root));
    assert.equal((await fixture.run("pwsh", call)).decision.kind, "allow");
    assert.equal(fixture.records[1].audit.reasonCode, "session-allowlist-hit");
  } finally { queue.dispose(); await fixture.cleanup(); }
});

test("panel Return for edit sends exact feedback and grants no execution", async () => {
  const queue = createConsentQueue();
  const inbox = [];
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue, injectNotice: (message) => inbox.push(message) });
  try {
    const original = fixture.run("pwsh", call);
    const [ticket] = await waitForTickets(queue, fixture.root);
    assert.equal(queue.take(ticket.id, "return", " \n "), undefined);
    const feedback = `  保留换行\n\n"fixture"\n${"全文".repeat(1000)}  `;
    const receipt = queue.take(ticket.id, "return", feedback);
    assert.equal(receipt.action, "return");
    assert.equal(receipt.feedback, undefined);
    const { decision } = await original;
    assert.equal(decision.info.reason, "plugin-consent-returned-for-edit");
    assert.equal(fixture.sideEffects, 0);
    assert.equal(inbox.length, 1);
    const text = inbox[0].content[0].text;
    assert.equal(text.slice(text.indexOf("\n") + 1), feedback);
  } finally { queue.dispose(); await fixture.cleanup(); }
});

test("cwd change while waiting prevents consumption of the panel approval", async () => {
  const queue = createConsentQueue();
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue });
  try {
    const original = fixture.run("pwsh", { ...call, workdir: "relative" });
    const [ticket] = await waitForTickets(queue, fixture.root);
    fixture.services.workingDirectory.get = () => join(fixture.root, "other-live-cwd");
    queue.take(ticket.id, "approve");
    assert.equal((await original).decision.info.reason, "plugin-approval-grant-unavailable");
    assert.equal(fixture.sideEffects, 0);
  } finally { queue.dispose(); await fixture.cleanup(); }
});

test("a non-shell panel approval never authorizes a different or changed attempt", async () => {
  const queue = createConsentQueue();
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue });
  try {
    const args = { file_path: join(fixture.root, "guarded.txt"), content: "fixture", justification: "fixture only", sandbox_permissions: "danger-full-access" };
    const original = fixture.run("write", args);
    const [first] = await waitForTickets(queue, fixture.root);
    queue.take(first.id, "approve");
    assert.equal((await original).decision.kind, "allow");
    const retry = fixture.run("write", args);
    const [second] = await waitForTickets(queue, fixture.root);
    args.content = "changed while pending";
    queue.take(second.id, "approve");
    assert.equal((await retry).decision.info.reason, "plugin-approval-grant-unavailable");
    assert.equal(fixture.sideEffects, 1);
  } finally { queue.dispose(); await fixture.cleanup(); }
});

test("full or disposed queue fails closed and an old ID cannot settle another instance", async () => {
  const input = { sessionId: "s", tool: "x", signature: "x" };
  const queue = createConsentQueue({ limit: 1 });
  const first = queue.open(input, { timeoutMs: 1000 });
  assert.equal(queue.open(input, { timeoutMs: 1000 }), undefined);
  queue.dispose();
  assert.deepEqual(await first.settled, { status: "cancelled" });
  assert.equal(queue.take(first.id, "approve"), undefined);
  assert.equal(queue.open(input, { timeoutMs: 1000 }), undefined);
  const newer = createConsentQueue();
  try {
    const second = newer.open(input, { timeoutMs: 1000 });
    assert.notEqual(first.id, second.id);
    assert.equal(newer.take(first.id, "approve"), undefined);
  } finally { newer.dispose(); }
});

test("queued entries carry the structured model assessment for the approval card", async () => {
  const queue = createConsentQueue();
  // The fallback reviewer denies, which is what escalates this call to the panel.
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny", reviewRationale: "The destination is unresolved.", consentQueue: queue });
  try {
    const pending = fixture.run("bash", { command: "node -e 'console.log(1)'", description: "fixture opaque" });
    const [ticket] = await waitForTickets(queue, fixture.root);
    queue.take(ticket.id, "reject");
    assert.equal((await pending).decision.kind, "deny");
    const evidence = ticket.modelAssessment;
    assert.equal(evidence.v, 1);
    assert.equal(evidence.advisory.status, "valid");
    assert.equal(evidence.advisory.risk, "medium");
    assert.deepEqual(evidence.advisory.probabilities, { low: 0.2, medium: 0.6, high: 0.2 });
    assert.equal(evidence.advisory.model, "advisory");
    assert.equal(evidence.review.status, "completed");
    assert.equal(evidence.review.verdict, "deny");
    assert.equal(evidence.review.model, "review");
    assert.equal(evidence.review.rationale, "The destination is unresolved.");
    assert.ok(JSON.stringify(evidence).length <= 2048);
    // 卡片里的理由是公开投影产物，原始答案结构/路由字段没有跟着进队列。
    assert.doesNotMatch(JSON.stringify(ticket), /"answers"|raw_class_probabilities/);
  } finally { queue.dispose(); await fixture.cleanup(); }
});

test("the consent list exposes the model assessment without leaking the raw entry", () => {
  const queue = createConsentQueue();
  const assessment = { v: 1, review: { status: "completed", verdict: "deny", rationale: "Unresolved destination." } };
  queue.add({ sessionId: "s1", tool: "fixture", signature: "fixture\u0000args:x", label: "l", modelAssessment: assessment });
  const [item] = queue.list("s1");
  assert.deepEqual(item.modelAssessment, assessment);
  assert.equal(item.signature, undefined, "list() still hides the allowlist signature");
});

test("rejected inbox injection is diagnosed without writing a session event", () => {
  const diagnostics = [];
  const { notifyConsent, notifyConfirmRequired } = createGuardNoticeDelivery({ diagnostics: (row) => diagnostics.push(row) });
  const agent = { inject() { throw new Error("private message content"); }, session: { id: "fixture", append() { assert.fail("must not write the session log directly"); } } };
  assert.equal(notifyConsent(agent, { id: "q" }), false);
  assert.equal(notifyConfirmRequired(agent, { tool: "fixture" }), false);
  assert.deepEqual(diagnostics.map(({ event, reason }) => [event, reason]), [["notice-inject-failed", "inject-rejected"], ["confirm-notice-inject-failed", "inject-rejected"]]);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private message content/);
});
