import assert from "node:assert/strict";
import test from "node:test";
import { createConsentQueue, detectShell, summarizeCall } from "../lib/guard/consent-queue.js";
import { join } from "node:path";
import { PANEL_ACKNOWLEDGE, PANEL_STOP } from "../lib/guard/consent.js";
import { createGuardNoticeDelivery } from "../lib/guard/notices.js";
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

test("without a question provider, queueing still routes a notice to the calling agent", async () => {
  const notices = [];
  const queue = { add: (entry) => ({ id: "q9", ...entry }), list: () => [], take: () => undefined, size: () => 1 };
  const fixture = await createGuardFixture({ approval: "never", consentQueue: queue, notifyConsent: (agent, request) => { notices.push({ ...request, caller: agent.session.id }); return true; } });
  try {
    await fixture.run("pwsh", call);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].id, "q9");
    assert.equal(notices[0].tool, "pwsh");
    assert.equal(notices[0].caller, fixture.root);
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

for (const selected of [PANEL_ACKNOWLEDGE, PANEL_STOP]) {
  test(`the generic session survey blocks until answered (${selected}) and grants nothing by itself`, async () => {
    const queue = createConsentQueue();
    const notices = [], diagnostics = [];
    const { notifyConsent } = createGuardNoticeDelivery({ diagnostics: (row) => diagnostics.push(row) });
    let opened, respond;
    const shown = new Promise((resolve) => { opened = resolve; });
    const answer = new Promise((resolve) => { respond = resolve; });
    const fixture = await createGuardFixture({ approval: "never", consentQueue: queue, notifyConsent,
      injectNotice: (message) => notices.push(message), userQuestions: (request) => { opened(request); return answer; },
    });
    try {
      let finished = false;
      const pending = fixture.run("pwsh", call).then((result) => { finished = true; return result; });
      const request = await shown;
      const [question] = request.questions;
      assert.equal(request.agent.session.id, fixture.root);
      assert.equal(question.intent, undefined, "show a survey, not another approval card");
      assert.match(question.question, /审批/);
      assert.equal(queue.list(fixture.root).length, 1);
      assert.equal(finished, false);
      assert.equal(fixture.sideEffects, 0);
      assert.equal(notices.length, 0);
      respond({ answers: [{ id: question.id, selected: [selected] }] });
      const { decision } = await pending;
      assert.equal(decision.kind, "deny");
      assert.equal(fixture.sideEffects, 0);
      if (selected === PANEL_ACKNOWLEDGE) {
        assert.equal(queue.list(fixture.root).length, 1, "survey response is not a panel approval");
        assert.equal(decision.info.reason, "plugin-consent-required");
        assert.match(decision.reason, /不是拒绝/);
        assert.match(notices[0].content[0].text, /survey alone did not authorize it/);
        assert.equal(diagnostics[0].event, "notice-queued");
      } else {
        assert.equal(queue.list(fixture.root).length, 0);
        assert.equal(decision.info.reason, "plugin-survey-rejected");
        assert.equal(notices.length, 0);
      }
    } finally { await fixture.cleanup(); }
  });
}

/** Drive one blocked call through the panel survey; `action` is the panel POST. */
async function panelCase({ action, tool = "pwsh", args = call }) {
  const queue = createConsentQueue();
  const notices = [];
  const seen = [];
  const allowlist = {
    match: async (sessionId, exec) => { seen.push({ sessionId, args: exec.arguments }); return undefined; },
    add: async () => ({}),
  };
  let opened, respond;
  const shown = new Promise((resolve) => { opened = resolve; });
  const answer = new Promise((resolve) => { respond = resolve; });
  const fixture = await createGuardFixture({ approval: "never", allowlist, consentQueue: queue,
    injectNotice: (message) => notices.push(message), userQuestions: (request) => { opened(request); return answer; },
  });
  try {
    const callArgs = typeof args === "function" ? args(fixture) : args;
    const pending = fixture.run(tool, callArgs);
    const request = await shown;
    const [ticket] = queue.list(fixture.root);
    assert.equal(queue.take(ticket.id, action)?.action, action, "the panel POST is the grant");
    const seenAtDecision = seen.length;
    respond({ answers: [{ id: request.questions[0].id, selected: [PANEL_ACKNOWLEDGE] }] });
    const { decision } = await pending;
    return { decision, fixture, notices, seen, seenAtDecision, queue, callArgs };
  } catch (error) { await fixture.cleanup(); throw error; }
}

test("a panel approval continues the blocked call instead of reporting an error", async () => {
  const { decision, fixture, notices, seen, seenAtDecision, queue } = await panelCase({ action: "approve" });
  try {
    assert.equal(decision.kind, "allow", "an approval continues the call instead of surfacing as a tool error");
    assert.equal(fixture.sideEffects, 1);
    assert.equal(fixture.records[0].audit.consent, "approved");
    assert.equal(fixture.records[0].audit.reasonCode, "plugin-survey-approved");
    assert.equal(seen.length, seenAtDecision + 1, "the one-shot panel grant is consumed by this call");
    assert.deepEqual(seen.at(-1).args, call, "consumption targets the real call arguments");
    assert.equal(queue.list(fixture.root).length, 0);
    assert.equal(notices.length, 0, "no waiting notice after the decision");
  } finally { await fixture.cleanup(); }
});

test("a panel 'always' approval keeps the session grant instead of consuming it", async () => {
  const { decision, fixture, seen, seenAtDecision } = await panelCase({ action: "always" });
  try {
    assert.equal(decision.kind, "allow");
    assert.equal(fixture.sideEffects, 1);
    assert.equal(fixture.records[0].audit.consent, "always");
    assert.equal(fixture.records[0].audit.reasonCode, "plugin-survey-approved");
    assert.equal(seen.length, seenAtDecision, "a session grant is not a one-shot entry to consume");
  } finally { await fixture.cleanup(); }
});

test("a panel rejection denies the blocked call", async () => {
  const { decision, fixture, seen, seenAtDecision } = await panelCase({ action: "reject" });
  try {
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "plugin-survey-rejected");
    assert.equal(fixture.sideEffects, 0);
    assert.equal(fixture.records[0].audit.consent, "rejected");
    assert.equal(seen.length, seenAtDecision);
  } finally { await fixture.cleanup(); }
});

test("a panel approval of a non-shell tool consumes a grant with its real argument signature", async () => {
  const { decision, fixture, seen, seenAtDecision, callArgs } = await panelCase({
    action: "approve", tool: "write",
    args: (f) => ({ file_path: join(f.root, "guarded.txt"), content: "fixture", justification: "fixture only", sandbox_permissions: "danger-full-access" }),
  });
  try {
    assert.equal(decision.kind, "allow", "a non-shell approval must run in place too");
    assert.equal(fixture.records[0].audit.consent, "approved");
    assert.equal(fixture.sideEffects, 1);
    assert.equal(seen.length, seenAtDecision + 1);
    assert.deepEqual(seen.at(-1).args, callArgs, "non-shell consumption must use the real arguments");
  } finally { await fixture.cleanup(); }
});

test("queued entries carry the structured model assessment for the approval card", async () => {
  const added = [];
  const queue = { add: (entry) => { added.push(entry); return { id: "q1", ...entry }; }, list: () => [], take: () => undefined, decision: () => undefined, size: () => 1 };
  // The fallback reviewer denies, which is what escalates this call to the panel.
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny", reviewRationale: "The destination is unresolved.", consentQueue: queue });
  try {
    const { decision } = await fixture.run("bash", { command: "node -e 'console.log(1)'", description: "fixture opaque" });
    assert.equal(decision.kind, "deny");
    assert.equal(added.length, 1);
    const evidence = added[0].modelAssessment;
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
    assert.doesNotMatch(JSON.stringify(added[0]), /"answers"|raw_class_probabilities/);
  } finally { await fixture.cleanup(); }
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
