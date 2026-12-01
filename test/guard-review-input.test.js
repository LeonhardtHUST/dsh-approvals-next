import assert from "node:assert/strict";
import test from "node:test";
import { prepareReviewArguments, headTailReviewText } from "../lib/guard/review-input.js";
import { buildModelReviewState } from "../lib/guard/pipeline.js";
import { reviewWithFallback } from "../lib/guard/fallback.js";

test("redaction precedes a single head/tail crop; true final args reach both reviewers", async () => {
  const raw = { command: `HEAD ${"x".repeat(7200)} Bearer ${"p".repeat(900)} REAL_TAIL`, apiKey: "fixture-private-key" };
  const config = { argsHeadChars: 7000, argsTailChars: 100, maxStateChars: 40000, guardFallback: "model", guardFallbackProvider: "fixture", guardFallbackModel: "plain" };
  const context = { approvalPolicy: "never", sandboxMode: "workspace-write", originalUserGoal: "write fixture notes", goalSource: "host-user" };
  const argumentEvidence = prepareReviewArguments(raw, config);
  const state = buildModelReviewState({ state: { tool: "bash" }, argumentEvidence, recent: "fixture", context, config });
  assert.ok(state.args_preview.length > 6000);
  assert.match(state.args_preview, /REAL_TAIL/);
  assert.doesNotMatch(state.args_preview, /fixture-private-key|p{100}/);
  assert.ok(state.completeness.arguments.omittedUtf16 > 0);
  const llm = { async *stream(request) {
    const input = JSON.parse(request.messages[0].content[0].text);
    assert.equal(input.tool.args_preview, state.args_preview);
    assert.equal(input.tool.completeness.arguments.format, "json-preview");
    yield { type: "text-delta", text: '{"action":"allow"}' };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  const result = await reviewWithFallback({ llm, config, context, state, argumentEvidence });
  assert.equal(result.kind, "delegate");
});

test("preview boundaries do not split astral code points and count actual omissions", () => {
  const out = headTailReviewText("aa😀between😀zz", 3, 3, false);
  assert.equal(out.text, "aazz");
  assert.equal(out.omittedUtf16, "😀between😀".length);
  assert.equal(prepareReviewArguments({ content: "foo" }).completeness.omittedUtf16, 0);
});

test("width/depth/resources are distinguished from complete, and omitted data never leaks", () => {
  const args = { wide: Array(50).fill("x"), deep: { node: null }, huge: "a".repeat(1024 * 1024 + 1) + "fixture-canary" };
  let current = args.deep;
  for (let i = 0; i < 10; ++i) current = current.node = {};
  const result = prepareReviewArguments(args, { argsHeadChars: 1024, argsTailChars: 256 });
  assert.equal(result.completeness.omittedEntries, 10);
  assert.equal(result.completeness.depthLimited, true);
  assert.equal(result.completeness.resourceLimited, true);
  assert.doesNotMatch(result.preview, /fixture-canary/);
});

test("review reasons expose safe facts but not a sensitive argument literal", async () => {
  const argumentEvidence = prepareReviewArguments({ apiKey: "fixture-private-value", command: "tool needs review" });
  const config = { guardReviewActionV2: true, guardFallback: "model", guardFallbackProvider: "fixture", guardFallbackModel: "plain" };
  const context = { sandboxMode: "workspace-write" };
  for (const [rationale, status] of [["The output destination is unresolved.", "available"], ["A fixture-private-value was observed.", "omitted_sensitive"]]) {
    const llm = { async *stream(request) {
      assert.match(request.system, /rationale/);
      yield { type: "text-delta", text: JSON.stringify({ action: "deny", rationale }) };
      yield { type: "finish", reason: { kind: "stop" } };
    } };
    const result = await reviewWithFallback({ config, llm, context, state: { tool: "bash" }, argumentEvidence });
    assert.equal(result.kind, "deny");
    assert.equal(result.review.protocol, "action-v2");
    assert.equal(result.review.rationale.status, status);
    assert.equal(result.review.rationale.text, status === "available" ? rationale : null);
    assert.doesNotMatch(JSON.stringify(result), /fixture-private-value/);
  }
});
