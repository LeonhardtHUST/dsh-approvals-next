import assert from "node:assert/strict";
import test from "node:test";
import { createCallerReceipt, formatCallerDenial, CALLER_RECEIPT_MARKER } from "../lib/guard/caller-receipt.js";
import { createDecisionResult } from "../lib/guard/decision-result.js";

test("preserve both layers of a no-approval denial, with no private result fields", () => {
  const decision = createDecisionResult({ returnedAction: "deny", reasonCode: "approval-policy-never", policy: { blockReason: "privilege-change-requires-approval" } });
  const expected = { v: 1, action: "deny", code: "approval-policy-never", trigger: "privilege-change-requires-approval", next: "stop_until_approval_available" };
  assert.deepEqual(createCallerReceipt(decision), expected);
  const jsonBytes = Buffer.byteLength(JSON.stringify(expected));
  assert.deepEqual(createCallerReceipt(decision, { maxBytes: jsonBytes }), expected);
  assert.equal(createCallerReceipt(decision, { maxBytes: jsonBytes - 1 }), null);
  for (const language of ["zh", "en"]) {
    const text = formatCallerDenial(decision, { language });
    assert.equal(text, formatCallerDenial(decision, { language }));
    const [summary, json] = text.split(`\n${CALLER_RECEIPT_MARKER} `);
    assert.ok(summary.length > 0);
    assert.deepEqual(JSON.parse(json), expected);
    assert.equal(formatCallerDenial(decision, { language, maxBytes: Buffer.byteLength(text) - 1 }), null);
  }
});

test("observe, ask, cancel and unknown have distinct local receipt behavior", () => {
  const observe = createDecisionResult({ returnedAction: "defer_to_host", candidateAction: "deny", reasonCode: "fallback-model-deny", mode: { authorize: "observe" } });
  const ask = createDecisionResult({ returnedAction: "ask", reasonCode: "safe-soft-review-ask", review: { status: "completed", verdict: "deny" } });
  const cancel = createDecisionResult({ returnedAction: "cancel", reasonCode: "review-cancelled" });
  assert.deepEqual(createCallerReceipt(observe), { v: 1, action: "delegate", code: "authorize-observe-defer-to-host", candidate: "deny" });
  assert.deepEqual(createCallerReceipt(ask), { v: 1, action: "ask", code: "safe-soft-review-ask", review: "deny", next: "await_native_approval" });
  assert.deepEqual(createCallerReceipt(cancel), { v: 1, action: "cancel", code: "review-cancelled", next: "stop" });
  for (const result of [observe, ask, cancel, createDecisionResult()]) assert.equal(formatCallerDenial(result), null);
  assert.equal(createCallerReceipt(createDecisionResult()), null);
});

test("known operational failure instead of model denial, optional details drop under budget", () => {
  const result = createDecisionResult({ returnedAction: "deny", reasonCode: "fallback-review-failed", review: { status: "failed", verdict: "deny", failure: { stage: "sdk", code: "RATE_LIMIT", httpStatus: 429 } } });
  const full = createCallerReceipt(result);
  assert.deepEqual(full.failure, { stage: "sdk", code: "RATE_LIMIT", httpStatus: 429 });
  assert.equal(full.review, undefined);
  const short = createCallerReceipt(result, { maxBytes: Buffer.byteLength(JSON.stringify(full)) - 1 });
  assert.equal(short.failure, undefined);
  assert.equal(short.next, "check_review_service");
  const native = createDecisionResult({ phase: "execution_guard", returnedAction: "deny", reasonCode: "native-approval-cancelled", identityMatched: true, host: { approval: { status: "cancelled", evidence: "matched_host_event" } } });
  assert.equal(createCallerReceipt(native).approval, undefined);
  assert.deepEqual(createCallerReceipt(native, { includeApproval: true }).approval, { status: "cancelled" });
  assert.equal(createCallerReceipt(native, { includeApproval: true }).action, "deny");
});
