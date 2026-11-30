import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StartluxClient } from "../lib/index.js";
import { reviewWithFallback } from "../lib/guard/fallback.js";
import { createDecisionUsage, extractReportedUsage, summarizeAttempts } from "../lib/usage.js";
import { UsageStore } from "../lib/usage-store.js";
import { backfillFromTelemetry } from "../lib/stats-store.js";
import { buildRecord } from "../lib/stats.js";

const call = { point: "authorize", tag: "guard", state: {}, questions: {} };
const config = { provider: "bamboonode", bamboonodeApiKey: "fixture-only", cacheSize: 0, timeoutMs: 3000, retryAttempts: 1 };
const answers = { risk: { type: "choice", choice: "low" }, irreversible: { type: "noul", noul: 0 }, matches_task: { type: "noul", noul: 1 }, injection_suspect: { type: "noul", noul: 0 } };

// All transports are in-memory; only the independently verified temp dir is written.
test("failed primary answers retain known reported usage independently of log throttling and backfill", async () => {
  const dir = await mkdtemp(join(tmpdir(), "de-usage-accounting-"));
  try {
    const usageStore = new UsageStore({ dir });
    const logical = [];
    const client = new StartluxClient({ getConfig: () => config, usageStore, telemetryDir: dir, statsStore: { record: (x) => logical.push(x) },
      fetchFn: async () => new Response(JSON.stringify({ usage: { input_tokens: 100, output_tokens: 15, reasoning_tokens: 7 } })) });
    for (let i = 0; i < 2; ++i) assert.equal((await client.classify(call)).degraded, "missing-answers");
    assert.equal(logical.length, 2);
    assert.notEqual(logical[0].logicalDecisionId, logical[1].logicalDecisionId);
    await usageStore.flush();
    const summary = await usageStore.summarize();
    assert.deepEqual(summary.totals, { attempts: 2, inputTokensReported: 200, outputTokensReported: 30, unknownInput: 0, unknownOutput: 0 });
    const rows = (await readFile(usageStore.path, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(rows.every((row) => row.status === "invalid_answer"), true);
    assert.deepEqual(rows[0].reasoning, { value: 7, source: "api_reported" });
    assert.deepEqual(logical[0].requestRefs, [rows[0].attemptId]);
    assert.equal((await backfillFromTelemetry({ dir }))[0].usageAccounting, "attempt-v1");
    assert.equal(summarizeAttempts([...rows, rows[0]]).totals.inputTokensReported, 200);
    assert.equal(summarizeAttempts([...rows, rows[0]]).duplicates, 1);
  } finally { await rm(dir, { force: true, recursive: true }); }
});

test("retry and 404 endpoint probe have unique attempts and unknown usage stays unknown", async () => {
  const rows = [];
  let fetches = 0;
  const cfg = { ...config, provider: "custom", customBaseUrl: "https://fixture.invalid/v1", customEndpointStyle: "auto", customApiKey: "fixture" };
  const client = new StartluxClient({ getConfig: () => cfg, usageStore: { record: (r) => rows.push(r) }, fetchFn: async () => {
    fetches++;
    if (fetches === 1) throw new TypeError("fixture transport");
    if (fetches === 2) return new Response(null, { status: 404 });
    return new Response(JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 12 } }));
  } });
  const result = await client.classify(call);
  assert.equal(fetches, 3);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.status), ["transport_error", "http_error", "completed"]);
  assert.deepEqual(result.statsFacts.requestRefs, rows.map((r) => r.attemptId));
  assert.deepEqual(summarizeAttempts(rows).totals, { attempts: 3, inputTokensReported: 0, outputTokensReported: 12, unknownInput: 2, unknownOutput: 2 });
  assert.equal(rows[2].input.source, "api_reported");
  assert.equal(rows[2].received, "unknown");
});

test("fallback consumes installed-host usage chunks even when final response is invalid", async () => {
  const rows = [];
  const decisionUsage = createDecisionUsage("authorize", (row) => rows.push(row));
  const primary = decisionUsage.start({ phase: "primary", provider: "fixture", model: "first", inputBytes: 10 });
  primary.observe({ input_tokens: 25, output_tokens: 0 });
  primary.finish("invalid_answer");
  const llm = { async *stream() {
    yield { type: "usage", usage: { inputTokens: 42 } };
    yield { type: "usage", usage: { outputTokens: 10, cacheReadTokens: 3, reasoningTokens: 2 } };
    yield { type: "text-delta", text: "bad fixture answer" };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  const result = await reviewWithFallback({ config: { guardFallback: "model", guardFallbackProvider: "fixture", guardFallbackModel: "plain" }, llm, state: {}, decisionUsage });
  assert.equal(result.failure.code, "INVALID_JSON");
  const summary = summarizeAttempts(rows);
  assert.deepEqual(summary.totals, { attempts: 2, inputTokensReported: 67, outputTokensReported: 10, unknownInput: 0, unknownOutput: 0 });
  assert.equal(rows[1].status, "invalid_answer");
  assert.equal(rows[0].logicalDecisionId, rows[1].logicalDecisionId);
  assert.equal(buildRecord(decisionUsage.snapshot()).requestRefs.length, 2);
  assert.deepEqual(extractReportedUsage({ inputTokens: -3, outputTokens: "4", reasoningTokens: 0 }), { reasoning: 0 });
});
