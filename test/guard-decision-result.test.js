import assert from "node:assert/strict";
import test from "node:test";
import { createDecisionResult, DECISION_RESULT_MAX_BYTES, withDecisionHostResult } from "../lib/guard/decision-result.js";
import { projectPublicRationale } from "../lib/guard/explanation.js";

const auditId = "25056198-25ce-4c3f-9d19-e9435ef5d46d";
const failed = { status: "failed", protocol: "action-v1", verdict: "deny", failure: { stage: "sdk", code: "RATE_LIMIT", httpStatus: 429, raw: "fixture-raw" } };

test("distinct modes, candidate and return, failed review is not a model verdict", () => {
  const result = createDecisionResult({ auditId, baseAction: "ask", candidateAction: "deny", returnedAction: "defer_to_host", source: "fallback_model", mode: { authorize: "observe", policy: "enforce" }, reasonCode: "fallback-review-failed", review: failed, arguments: "fixture-raw" });
  assert.deepEqual(result.mode, { authorize: "observe", policy: "enforce" });
  assert.deepEqual(result.decision, { baseAction: "ask", candidateAction: "deny", returnedAction: "defer_to_host", source: "fallback_model" });
  assert.equal(result.review.verdict, null);
  assert.deepEqual(result.review.failure, { stage: "sdk", code: "RATE_LIMIT", httpStatus: 429, finishReason: null });
  assert.doesNotMatch(JSON.stringify(result), /fixture-raw/);
  assert.equal(result.auditId, auditId);
  assert.equal(result.host.finalAction, "unknown");
});

test("only matched host evidence joins and execution outcome is not approval", () => {
  const decision = createDecisionResult({ auditId, candidateAction: "ask", returnedAction: "ask", reasonCode: "tolerance-ask" });
  const approvedThenFailed = withDecisionHostResult(decision, {
    approval: { status: "allowed-once", evidence: "matched_host_event" }, effectOutcome: "reported-error", finalAction: "allow",
  }, true);
  assert.equal(approvedThenFailed.phase, "host_result");
  assert.equal(approvedThenFailed.auditId, auditId);
  assert.deepEqual(approvedThenFailed.decision, decision.decision);
  assert.equal(approvedThenFailed.host.approval.status, "allowed-once");
  assert.equal(approvedThenFailed.host.finalAction, "unknown");
  assert.equal(approvedThenFailed.host.effectOutcome, "reported-error");
  const rejected = withDecisionHostResult(decision, { approval: { status: "rejected", evidence: "matched_host_event", userReason: "fixture note" } }, true);
  assert.equal(rejected.host.approval.actor, "unknown");
  assert.equal(rejected.host.approval.userReason, null);
  assert.match(rejected.host.approval.reason.message.en, /^Native approval rejected/);
  assert.equal(withDecisionHostResult(decision, { effectOutcome: "reported-success" }, false), null);
  assert.equal(withDecisionHostResult(decision, { effectOutcome: "reported-success" }, true).host.finalAction, "unknown");
  assert.equal(createDecisionResult({ auditId, phase: "execution_guard", returnedAction: "deny", reasonCode: "execution-review-changed" }).auditId, null);
});

test("policy and model data are projected into bounded fields", () => {
  const result = createDecisionResult({ returnedAction: "cancel", source: "unknown attacker string", reasonCode: "review-cancelled", policy: { mandatoryStatus: "safe", reasonCodes: ["verified-local-query", "fixture key", "verified-local-query"] }, review: { status: "completed", verdict: "deny", protocol: "codex-guardian", rationale: projectPublicRationale("Evidence was incomplete."), modelAuthorizationEstimate: "high" } });
  assert.deepEqual(result.policy.reasonCodes, ["verified-local-query"]);
  assert.equal(result.decision.source, "unknown");
  assert.equal(result.decision.returnedAction, "cancel");
  assert.equal(result.review.modelAuthorizationEstimate, "high");
  assert.equal(result.review.rationale.text, "Evidence was incomplete.");
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= DECISION_RESULT_MAX_BYTES);
});
