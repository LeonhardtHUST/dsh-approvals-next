import assert from "node:assert/strict";
import test from "node:test";
import { createConsentQueue } from "../lib/guard/consent-queue.js";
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
  let approved = false;
  const fixture = await createGuardFixture({ approval: "never", recentApproval: () => approved });
  try {
    const first = await fixture.run("pwsh", call);
    assert.equal(first.decision.kind, "deny");
    approved = true;
    const second = await fixture.run("pwsh", call);
    assert.equal(second.decision.kind, "allow");
    assert.equal(fixture.records[1].audit.reasonCode, "plugin-survey-approved");
  } finally { await fixture.cleanup(); }
});
