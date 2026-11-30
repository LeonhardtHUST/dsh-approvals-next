import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const ATTEMPT_ACCOUNTING = "attempt-v1";
const FIELDS = {
  input: ["inputTokens", "input_tokens"], output: ["outputTokens", "output_tokens"],
  cacheRead: ["cacheReadTokens", "cache_read_tokens"], cacheWrite: ["cacheWriteTokens", "cache_write_tokens"],
  reasoning: ["reasoningTokens", "reasoning_tokens"],
};
const PHASES = new Set(["primary", "fallback"]);
const STATUSES = new Set(["completed", "invalid_answer", "invalid_response", "http_error", "transport_error", "cancelled", "timeout", "unknown"]);
const ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const label = (value) => typeof value === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(value)
  && !/^(?:sk-|ghp_|github_pat_|AKIA)/i.test(value) && !/[:][/][/]/.test(value) ? value : "unknown";
export const usageCount = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Parts are included in authoritative input/output, never added to them. */
export function extractReportedUsage(usage, previous = {}) {
  const next = { ...previous };
  for (const [field, aliases] of Object.entries(FIELDS)) {
    const value = aliases.map((key) => usageCount(usage?.[key])).find((count) => count !== null);
    if (value !== undefined) next[field] = value;
  }
  return next;
}

export function decisionUsageRefs(value) {
  if (value?.usageAccounting !== ATTEMPT_ACCOUNTING || typeof value.logicalDecisionId !== "string" || !ID.test(value.logicalDecisionId)) return {};
  const refs = Array.isArray(value.requestRefs) ? [...new Set(value.requestRefs.filter((ref) => typeof ref === "string" && ID.test(ref)))].slice(0, 64) : [];
  return { usageAccounting: ATTEMPT_ACCOUNTING, logicalDecisionId: value.logicalDecisionId, requestRefs: refs };
}

/** The caller starts this only at fetch/stream consumption boundaries. */
export function createDecisionUsage(point, record, now = () => new Date(), monotonic = () => performance.now()) {
  const logicalDecisionId = randomUUID();
  const requestRefs = [];
  return {
    snapshot: () => decisionUsageRefs({ usageAccounting: ATTEMPT_ACCOUNTING, logicalDecisionId, requestRefs }),
    start({ phase, provider, model, effort, inputBytes, inputFraming }) {
      const attemptId = randomUUID();
      requestRefs.push(attemptId);
      const startedAt = now().toISOString();
      const started = monotonic();
      let reported = {};
      let closed = false;
      return {
        observe(usage) { if (!closed) reported = extractReportedUsage(usage, reported); },
        finish(status) {
          if (closed) return;
          closed = true;
          const token = (field) => ({ value: reported[field] ?? null, source: reported[field] === undefined ? "unknown" : "api_reported" });
          const row = {
            type: "model_attempt", schemaVersion: 1,
            attemptId, logicalDecisionId, point: label(point), phase: PHASES.has(phase) ? phase : "primary",
            provider: label(provider), model: label(model), effort: label(effort),
            dispatchAttempted: true, dispatchedAt: startedAt,
            received: "unknown", billed: "unknown",
            status: STATUSES.has(status) ? status : "unknown",
            latencyMs: Math.max(0, monotonic() - started),
            inputBytes: usageCount(inputBytes), inputFraming: inputFraming === "http_json" ? "http_json" : "sdk_system_and_user",
            input: token("input"), output: token("output"),
            cacheRead: token("cacheRead"), cacheWrite: token("cacheWrite"), reasoning: token("reasoning"),
          };
          try { record(row); } catch { /* bookkeeping does not change a tool action */ }
        },
      };
    },
  };
}

function accumulator() {
  return { attempts: 0, inputTokensReported: 0, outputTokensReported: 0, unknownInput: 0, unknownOutput: 0 };
}

function add(acc, row) {
  acc.attempts += 1;
  for (const field of ["input", "output"]) {
    const value = row[field]?.source === "api_reported" ? usageCount(row[field]?.value) : null;
    if (value === null) acc[field === "input" ? "unknownInput" : "unknownOutput"] += 1;
    else acc[field === "input" ? "inputTokensReported" : "outputTokensReported"] += value;
  }
}

export function summarizeAttempts(rows, range = {}) {
  const seen = new Set();
  const totals = accumulator();
  const byPhase = { primary: accumulator(), fallback: accumulator() };
  let duplicates = 0;
  for (const row of rows) {
    if (row?.type !== "model_attempt" || row.schemaVersion !== 1 || row.dispatchAttempted !== true
      || typeof row.attemptId !== "string" || !ID.test(row.attemptId) || !PHASES.has(row.phase)) continue;
    const at = Date.parse(row.dispatchedAt);
    if (!Number.isFinite(at) || at < (range.startMs ?? -Infinity) || at >= (range.endMs ?? Infinity)) continue;
    if (seen.has(row.attemptId)) { duplicates += 1; continue; }
    seen.add(row.attemptId);
    add(totals, row);
    add(byPhase[row.phase], row);
  }
  return { accounting: ATTEMPT_ACCOUNTING, coverage: "observed_lower_bound", totals, byPhase, duplicates };
}
