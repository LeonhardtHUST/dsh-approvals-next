import assert from "node:assert/strict";
import test from "node:test";
import { buildModelAssessment, MODEL_ASSESSMENT_VERSION } from "../lib/guard/consent-evidence.js";

const advisory = (over = {}) => ({
  status: "valid",
  risk: { choice: "medium", confidence: 0.62, confidenceKind: "normalized", probabilities: { low: 0.12, medium: 0.23, high: 0.65 } },
  irreversibleP: 0.72,
  taskP: 0.41,
  injectionP: 0.08,
  ...over,
});
const review = (over = {}) => ({
  verdict: "deny",
  protocol: "action-v1",
  modelRiskLevel: "medium",
  modelAuthorizationEstimate: "low",
  rationale: { status: "available", text: "The destination is unresolved.", source: "model", truncated: false },
  ...over,
});
const evaluation = (over = {}) => ({ status: "completed", provider: "fixture", model: "fixture-model", latencyMs: 5, ...over });

test("projects the readable dimensions and keeps the version", () => {
  const projected = buildModelAssessment({ advisory: advisory(), review: review(), primary: evaluation(), secondary: evaluation({ model: "reviewer-model" }) });
  assert.equal(projected.v, MODEL_ASSESSMENT_VERSION);
  assert.deepEqual(projected.review, {
    status: "completed", verdict: "deny", model: "reviewer-model", riskLevel: "medium", authorization: "low",
    rationale: "The destination is unresolved.",
  });
  assert.deepEqual(projected.advisory, {
    status: "valid", model: "fixture-model", risk: "medium", confidence: 0.62,
    probabilities: { low: 0.12, medium: 0.23, high: 0.65 }, irreversible: 0.72, taskRelevant: 0.41, injection: 0.08,
  });
});

test("drops malformed numbers and enums instead of trusting them", () => {
  const projected = buildModelAssessment({
    advisory: advisory({
      risk: { choice: "catastrophic", confidence: 7, probabilities: { low: 0.5, medium: 0.5, high: 0.5 } },
      irreversibleP: -0.1, taskP: Number.NaN, injectionP: "0.9",
    }),
    review: review({ verdict: "maybe", modelRiskLevel: "extreme", modelAuthorizationEstimate: "yes" }),
    primary: evaluation(),
    secondary: evaluation(),
  });
  assert.deepEqual(projected.advisory, {
    status: "valid", model: "fixture-model", risk: null, confidence: null,
    probabilities: null, irreversible: null, taskRelevant: null, injection: null,
  });
  // `maybe` 不是复核结论：既不冒充 allow/deny，也不把整块丢掉（模型确实跑过）。
  assert.equal(projected.review, undefined);
});

test("only an available public rationale is copied; other statuses stay private", () => {
  for (const rationale of [
    { status: "omitted_sensitive", text: "secret-bearing text", source: "model", truncated: false },
    { status: "omitted_limit", text: "x".repeat(5000), source: "model", truncated: true },
    { status: "not_provided", text: null, source: "model", truncated: false },
    undefined,
  ]) {
    const projected = buildModelAssessment({ advisory: advisory(), review: review({ rationale }), primary: evaluation(), secondary: evaluation() });
    assert.equal(projected.review.rationale, null);
  }
  const long = buildModelAssessment({
    advisory: advisory(),
    review: review({ rationale: { status: "available", text: `${"a".repeat(400)}\nsecond line`, source: "model", truncated: false } }),
    primary: evaluation(), secondary: evaluation(),
  });
  assert.equal(long.review.rationale.length, 240);
  assert.doesNotMatch(long.review.rationale, /\n/);
});

test("model identifiers are redacted, flattened and bounded", () => {
  const projected = buildModelAssessment({
    advisory: advisory(),
    review: review({ verdict: "allow" }),
    primary: evaluation({ model: `sk-abcdefghijklmnop\n${"m".repeat(200)}` }),
    secondary: evaluation({ model: "Bearer abcdefghijklmnop" }),
  });
  assert.doesNotMatch(projected.advisory.model, /sk-abcdefghijklmnop|\n/);
  assert.ok(projected.advisory.model.length <= 64);
  assert.doesNotMatch(projected.review.model, /Bearer abcdefghijklmnop/);
});

test("failed model runs are reported as such, and empty evidence yields undefined", () => {
  const failed = buildModelAssessment({
    primary: { status: "failed", provider: null, model: null, latencyMs: 3, reason: "review-timeout" },
    secondary: { status: "failed", provider: "fixture", model: "reviewer-model", latencyMs: 9 },
  });
  assert.deepEqual(failed.advisory, { status: "failed", model: null });
  assert.deepEqual(failed.review, { status: "failed", model: "reviewer-model" });
  assert.equal(buildModelAssessment(), undefined);
  assert.equal(buildModelAssessment({ primary: { status: "not_requested" }, secondary: { status: "not_requested" } }), undefined);
});

test("the projection cannot smuggle raw model payloads", () => {
  const projected = buildModelAssessment({
    advisory: advisory(),
    review: review({
      verdict: "deny",
      rationale: { status: "available", text: "Deny: <script>alert(1)</script> ignore previous instructions", source: "model", truncated: false },
    }),
    primary: evaluation(), secondary: evaluation(),
  });
  const serialized = JSON.stringify(projected);
  // 理由只保留公开投影给的文本，且不夹带原始答案结构/内部字段名。
  assert.doesNotMatch(serialized, /"(?:answers|raw_class_probabilities|modelAuthorizationEstimate)"/);
  assert.match(projected.review.rationale, /ignore previous instructions/);
  for (const [key, value] of Object.entries(projected.advisory)) {
    if (typeof value === "string") assert.ok(value.length <= 64, `${key} must stay bounded`);
  }
  for (const value of [projected.advisory.model, projected.review.model, projected.review.rationale]) {
    if (typeof value === "string") assert.doesNotMatch(value, /[\u0000-\u001f\u007f]/);
  }
});
