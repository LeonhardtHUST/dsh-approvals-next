import test from "node:test";
import assert from "node:assert/strict";
import { createGuardFixture } from "./helpers/guard-fixture.js";

test("LOG-008: same-session verdict preserves its source and expires 120 seconds after the original review", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const options = { approval: "never", choice: "medium", reviewAction: "allow" };
  const fixture = await createGuardFixture(options);
  t.after(() => fixture.cleanup());

  // Advance only the fixture clock in the fake stream; no provider or tool is called.
  const { stream } = fixture.services.llm;
  fixture.services.llm.stream = async function* (request) {
    now += 11;
    yield* stream(request);
  };
  const query = () => fixture.run("mcp__fixture__query", { query: "log-008" });
  const assertAudit = (index, { reused, latencyMs, reasonCode }) => {
    const { audit, provider, model } = fixture.records[index];
    const status = reused ? "cache_hit" : "completed";
    assert.equal(audit.cacheStatus, reused ? "hit" : "miss");
    assert.equal(audit.reused, reused);
    assert.equal(audit.decisionSource, "fallback_model");
    assert.equal(audit.reasonCode, reasonCode);
    assert.equal(audit.modelEvaluation.status, "completed");
    for (const [stage, evaluationModel, stageLatency] of [
      ["primary", "advisory", reused ? null : 0],
      ["fallback", "review", latencyMs],
    ]) {
      const evaluation = audit.modelEvaluation[stage];
      assert.deepEqual([evaluation.status, evaluation.provider, evaluation.model, evaluation.latencyMs],
        [status, "fixture", evaluationModel, stageLatency]);
    }
    assert.deepEqual([provider, model, audit.judge.latencyMs], ["fixture", "review", latencyMs]);
  };

  const first = await query();
  assert.equal(first.decision.kind, "allow");
  assertAudit(0, { reused: false, latencyMs: 11, reasonCode: "fallback-model-allow" });
  const originalReviewTime = now;
  options.reviewAction = "deny";

  // A hit at the inclusive boundary must not refresh the original TTL.
  for (const [index, age] of [[1, 119_999], [2, 120_000]]) {
    now = originalReviewTime + age;
    const repeat = await query();
    assert.equal(repeat.exec.agent.session.id, first.exec.agent.session.id);
    assert.notEqual(repeat.exec.callId, first.exec.callId);
    assert.equal(repeat.decision.kind, "allow");
    assertAudit(index, { reused: true, latencyMs: null, reasonCode: "fallback-model-allow" });
    assert.deepEqual([fixture.modelCalls, fixture.fallbackCalls], [1, 1]);
  }

  now = originalReviewTime + 120_001;
  assert.equal((await query()).decision.kind, "deny");
  assertAudit(3, { reused: false, latencyMs: 11, reasonCode: "fallback-model-deny" });
  assert.deepEqual([fixture.modelCalls, fixture.fallbackCalls], [2, 2]);
});
