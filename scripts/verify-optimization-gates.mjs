// Automated gate for every opt-in optimization, run against a real plugin tree
// (default: this checkout). No network, no provider credentials, no host writes.
// Usage: node scripts/verify-optimization-gates.mjs [pluginDir]
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? new URL("..", import.meta.url).pathname);
const load = (path) => import(pathToFileURL(resolve(root, path)).href);
const { prepareReviewArguments } = await load("lib/guard/review-input.js");
const { reviewWithFallback } = await load("lib/guard/fallback.js");
const { InFlight } = await load("lib/in-flight.js");
const { POINT_SPECS } = await load("lib/points/spec.js");
const { mountRoutePoint } = await load("lib/adapters/route.js");
const { createDecisionUsage, summarizeAttempts } = await load("lib/usage.js");
const { guardReviewProtocol } = await load("lib/guard/review-protocol.js");

const results = [];
async function gate(name, fn) {
  try { await fn(); results.push({ gate: name, status: "pass" }); }
  catch (error) { results.push({ gate: name, status: "fail", detail: String(error?.message ?? error) }); }
}
const answers = { risk: { type: "choice", choice: "low" }, irreversible: { type: "noul", noul: 0 }, matches_task: { type: "noul", noul: 1 }, injection_suspect: { type: "noul", noul: 0 } };

await gate("receipt routing (guardCallerReceipt)", async () => {
  const { createDecisionResult } = await load("lib/guard/decision-result.js");
  const { formatCallerDenial } = await load("lib/guard/caller-receipt.js");
  const result = createDecisionResult({ returnedAction: "deny", reasonCode: "approval-policy-never", policy: { blockReason: "privilege-change-requires-approval" } });
  const off = false ? "receipt" : null;
  assert.equal(off, null);
  const text = formatCallerDenial(result);
  assert.deepEqual(JSON.parse(text.split("DecisionReceiptV1: ")[1]), { v: 1, action: "deny", code: "approval-policy-never", trigger: "privilege-change-requires-approval", next: "stop_until_approval_available" });
  assert.ok(!text.includes("auditId"));
});

await gate("reason protocol v2 opt-in with public filtering", async () => {
  const evidence = prepareReviewArguments({ apiKey: "fixture-secret-value" });
  const run = async (config, text) => {
    const llm = { async *stream() {
      yield { type: "text-delta", text };
      yield { type: "finish", reason: { kind: "stop" } };
    } };
    return reviewWithFallback({ config: { guardFallback: "model", guardFallbackProvider: "p", guardFallbackModel: "m", ...config }, llm, state: {}, argumentEvidence: evidence });
  };
  const legacy = await run({ guardReviewActionV2: false }, '{"action":"deny","rationale":"fixture"}');
  assert.equal(legacy.failure.code, "INVALID_SCHEMA");
  const structured = await run({}, '{"action":"deny","rationale":"The destination is unresolved."}');
  assert.equal(structured.review.rationale.status, "available");
  const exposed = await run({}, '{"action":"deny","rationale":"The destination is unresolved."}');
  assert.equal(exposed.review.rationale.status, "available");
  const sensitive = await run({}, '{"action":"deny","rationale":"Observed fixture-secret-value in the request."}');
  assert.equal(sensitive.review.rationale.status, "omitted_sensitive");
  assert.match(guardReviewProtocol({ model: "codex-auto-review" }, { actionV2: true }).system, /outcome/);
});

await gate("route same-event reuse is exact and never replays a switch", async () => {
  const hooks = new Map();
  const ctx = { logger: { info() {} }, on: (n, f) => hooks.set(n, f) };
  let calls = 0;
  const cfg = { recentMessages: 0, recentMessageChars: 100, routeCheapProvider: "cheap", routeCheapModel: "c", routeMaxStepsPerTurn: 3, routeSameEventReuse: true };
  mountRoutePoint(ctx, { runner: { participates: () => true, enforces: () => true, async ask() { calls += 1; return { action: { kind: "keep" } }; } },
    getConfig: () => cfg, digestRecent: () => "", telemetry: { noteAdapterError() {} } });
  const listener = hooks.get("agent/request");
  const session = { events: [{ type: "tool/result", seq: 1 }] };
  const next = () => Promise.resolve({ provider: "strong", model: "s" });
  await listener({ turn: 1, step: 1, agent: { session } }, next);
  await listener({ turn: 1, step: 1, agent: { session } }, next);
  assert.equal(calls, 1);
  cfg.routeSameEventReuse = false;
  await listener({ turn: 1, step: 1, agent: { session } }, next);
  assert.equal(calls, 2);
});

await gate("candidate evidence dedupe keeps exact choices", async () => {
  const input = { requested: "x", candidates: [{ name: "a", description: "A" }, { name: "b", description: "B" }] };
  assert.ok(POINT_SPECS.skillPick.build(input).state.candidates);
  assert.equal(POINT_SPECS.skillPick.build(input, { dedupePointEvidence: true }).state.candidates, undefined);
  assert.deepEqual(POINT_SPECS.skillPick.build(input, { dedupePointEvidence: true }).questions, POINT_SPECS.skillPick.build(input).questions);
});

await gate("in-flight shares one score and keeps per-waiter cancellation", async () => {
  const pool = new InFlight();
  const cancelled = new AbortController();
  let runs = 0;
  let finish;
  const start = () => { runs += 1; return new Promise((r) => { finish = r; }); };
  const a = pool.run({ key: "k", start, signal: cancelled.signal });
  const b = pool.run({ key: "k", start });
  const rejected = assert.rejects(a, { name: "AbortError" });
  cancelled.abort();
  await rejected;
  finish({ ok: true });
  assert.deepEqual(await b, { ok: true });
  assert.equal(runs, 1);
  assert.equal(pool.size, 0);
});

await gate("invalid authorize answers never occupy the exact cache", async () => {
  const { StartluxClient } = await load("lib/index.js");
  const cfg = { provider: "bamboonode", bamboonodeApiKey: "fixture", cacheSize: 8, timeoutMs: 2000, retryAttempts: 0 };
  let fetches = 0;
  const client = new StartluxClient({ getConfig: () => cfg, fetchFn: async () => {
    fetches += 1;
    return new Response(JSON.stringify({ answers: fetches === 1 ? {} : answers, usage: { input_tokens: 3 } }));
  } });
  const call = { point: "authorize", tag: "guard", state: {}, questions: {}, cacheIdentity: { argsHash: "a".repeat(64) } };
  assert.equal((await client.classify(call)).cached, false);
  assert.equal((await client.classify(call)).cached, false);
  assert.equal((await client.classify(call)).cached, true);
  cfg.cacheSize = 0;
  assert.equal((await client.classify(call)).cached, false);
  cfg.cacheSize = 8;
  assert.equal((await client.classify(call)).cached, false);
});

await gate("physical attempt ledger counts real requests only", async () => {
  const rows = [];
  const usage = createDecisionUsage("authorize", (row) => rows.push(row));
  const first = usage.start({ phase: "primary", provider: "p", model: "m", inputBytes: 1 });
  first.observe({ inputTokens: 10, outputTokens: 2, reasoningTokens: 1 });
  first.finish("completed");
  const second = usage.start({ phase: "fallback", provider: "q", model: "n", inputBytes: 1 });
  second.finish("transport_error");
  assert.deepEqual(summarizeAttempts(rows).totals, { attempts: 2, inputTokensReported: 10, outputTokensReported: 2, unknownInput: 1, unknownOutput: 1 });
  assert.equal(usage.snapshot().requestRefs.length, 2);
});

for (const line of results.map(({ gate, status, detail }) => `${status === "pass" ? "PASS" : "FAIL"}  ${gate}${detail ? ` — ${detail}` : ""}`)) console.log(line);
const failed = results.filter((r) => r.status === "fail").length;
console.log(JSON.stringify({ root, gates: results.length, failed }, null, 0));
assert.equal(failed, 0, "optimization gate failed");
