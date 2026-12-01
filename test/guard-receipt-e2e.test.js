import assert from "node:assert/strict";
import test from "node:test";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const destructiveCall = { command: "rm -rf /tmp/fixture-only", description: "fixture destructive command" };
const opaqueCall = { command: "node -e 'console.log(1)'", description: "fixture opaque effect" };
const receiptOf = (reason) => {
  const marker = "DecisionReceiptV1: ";
  const at = reason.lastIndexOf(marker);
  assert.ok(at > 0, `expected a receipt in: ${reason}`);
  return JSON.parse(reason.slice(at + marker.length));
};

test("a fallback model's denial reaches the caller with a structured reason by default", async () => {
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny" });
  try {
    const { decision } = await fixture.run("bash", opaqueCall);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.code, "DECISION_ENGINE_GUARD_DENY");
    assert.equal(decision.info.reason, "fallback-model-deny");
    const receipt = receiptOf(decision.reason);
    assert.equal(receipt.v, 1);
    assert.equal(receipt.action, "deny");
    assert.equal(receipt.code, "fallback-model-deny");
    assert.equal(fixture.fallbackCalls, 1);
    // The reviewer ran under the structured protocol; no second explanation call.
    assert.equal(fixture.modelCalls, 1);
  } finally { await fixture.cleanup(); }
});

test("policy denials keep both layers and never claim a human actor", async () => {
  const fixture = await createGuardFixture({ approval: "never", choice: "medium" });
  try {
    const { decision } = await fixture.run("pwsh", destructiveCall);
    assert.equal(decision.kind, "deny");
    const receipt = receiptOf(decision.reason);
    assert.equal(receipt.code, "approval-policy-never");
    assert.equal(receipt.trigger, "destructive-operation-requires-approval");
    assert.equal(receipt.next, "stop_until_approval_available");
    assert.doesNotMatch(decision.reason, /用户.*拒绝/);
  } finally { await fixture.cleanup(); }
});

test("the reviewer's public-safe one-line reason travels inside the receipt", async () => {
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny", reviewRationale: "The destination of this command is not established." });
  try {
    const { decision } = await fixture.run("bash", opaqueCall);
    const receipt = receiptOf(decision.reason);
    assert.equal(receipt.reason, "The destination of this command is not established.");
    assert.ok(Object.keys(receipt).every((key) => ["v", "action", "code", "reason", "next"].includes(key)));
  } finally { await fixture.cleanup(); }
});

test("a sensitive reviewer reason is omitted while the fixed denial remains", async () => {
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny", reviewRationale: "Leaked Bearer abcdefghijklmnop token." });
  try {
    const { decision } = await fixture.run("bash", opaqueCall);
    const receipt = receiptOf(decision.reason);
    assert.equal(receipt.reason, undefined);
    assert.equal(receipt.code, "fallback-model-deny");
    assert.doesNotMatch(decision.reason, /abcdefghijklmnop/);
  } finally { await fixture.cleanup(); }
});
