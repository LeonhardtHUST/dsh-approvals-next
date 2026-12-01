import { decisionRecovery, explainDecision, normalizePublicRationale } from "./explanation.js";
import { reviewFailure } from "./review-failure.js";

export const DECISION_RESULT_VERSION = 1;
export const DECISION_RESULT_MAX_BYTES = 8192;
const MODES = ["enforce", "observe"];
const ACTIONS = ["delegate", "ask", "deny", "cancel"];
const RETURNED = ["defer_to_host", "ask", "deny", "cancel"];
const PHASES = ["plugin_decision", "execution_guard", "host_result"];
const SOURCES = ["local_policy", "primary_model", "fallback_model", "fallback_policy"];
const MANDATORY = ["safe", "requires_approval", "deny"];
const APPROVAL = ["allowed-once", "rejected", "cancelled", "unavailable", "policy_auto_rejected"];
const HOST_FINAL = ["allow", "deny", "cancelled", "error", "policy_auto_rejected"];
const AUDIT_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const enumValue = (value, options, fallback = "unknown") => options.includes(value) ? value : fallback;

function policyCode(value) {
  if (typeof value !== "string") return null;
  const explained = explainDecision(value);
  return explained.kind === "policy" ? explained.code : null;
}

function projectReview(review, sensitiveLiterals) {
  if (!review) return null;
  const status = enumValue(review.status, ["completed", "cache_hit", "failed", "not_requested"], "not_requested");
  const valid = status === "completed" || status === "cache_hit";
  const verdict = valid ? enumValue(review.verdict, ["allow", "deny"], null) : null;
  const failure = review.failure;
  return {
    status,
    protocol: enumValue(review.protocol, ["action-v1", "action-v2", "codex-guardian"]),
    verdict,
    modelRiskLevel: verdict ? enumValue(review.modelRiskLevel, ["low", "medium", "high", "critical"], null) : null,
    modelAuthorizationEstimate: verdict ? enumValue(review.modelAuthorizationEstimate, ["unknown", "low", "medium", "high"], null) : null,
    rationale: normalizePublicRationale(verdict ? review.rationale : null, sensitiveLiterals),
    failure: status === "failed" && failure ? reviewFailure(failure.stage, {
      code: failure.code, status: failure.httpStatus,
    }, failure.finishReason, failure.code) : null,
  };
}

function projectHost(host, phase, identityMatched) {
  const evidenceEligible = phase !== "plugin_decision" && identityMatched === true;
  const approval = host?.approval;
  const status = evidenceEligible && approval?.evidence === "matched_host_event" ? enumValue(approval.status, APPROVAL) : "unknown";
  const code = status !== "unknown" && status !== "allowed-once" ? `native-approval-${status}` : null;
  const explanation = code ? explainDecision(code) : null;
  return {
    approval: {
      status,
      evidence: status === "unknown" ? "none" : "matched_host_event",
      actor: status === "unknown" ? "unknown" : enumValue(approval.actor, ["user", "policy"]),
      reason: explanation?.kind === "host_approval" ? { code: explanation.code, message: explanation.message } : null,
      // The current host observer has no verified user-note data source.
      userReason: null,
    },
    finalAction: evidenceEligible && host?.finalActionEvidence === "matched_host_authorization" ? enumValue(host.finalAction, HOST_FINAL) : "unknown",
    effectOutcome: phase === "host_result" && evidenceEligible ? enumValue(host?.effectOutcome, ["reported-success", "reported-error"]) : "unknown",
  };
}

/**
 * Additive local result. Pass canonical enum evidence, never the original host
 * event, raw tool parameters or response. The exit supplies returnedAction;
 * it is never derived from a model verdict, reason, or tool return value.
 */
export function createDecisionResult(options = {}) {
  const phase = enumValue(options.phase, PHASES, "plugin_decision");
  const identityMatched = options.identityMatched === true;
  const updateWithoutIdentity = phase === "host_result" && !identityMatched;
  const input = updateWithoutIdentity ? {} : options;
  const auditId = input.auditId;
  const returnedAction = enumValue(input.returnedAction, RETURNED);
  const reason = explainDecision(input.reasonCode);
  const policy = input.policy ?? {};
  const codes = new Set();
  if (Array.isArray(policy.reasonCodes)) {
    for (const value of policy.reasonCodes) {
      const code = policyCode(value);
      if (code) codes.add(code);
      if (codes.size === 16) break;
    }
  }
  const result = {
    schemaVersion: DECISION_RESULT_VERSION,
    point: "authorize",
    auditId: (phase === "plugin_decision" || identityMatched) && typeof auditId === "string" && AUDIT_ID.test(auditId) ? auditId : null,
    phase,
    mode: { authorize: enumValue(input.mode?.authorize, MODES), policy: enumValue(input.mode?.policy, MODES) },
    decision: {
      baseAction: enumValue(input.baseAction, ACTIONS),
      candidateAction: enumValue(input.candidateAction, ACTIONS),
      returnedAction,
      source: enumValue(input.source, SOURCES),
    },
    reason,
    policy: { mandatoryStatus: enumValue(policy.mandatoryStatus, MANDATORY), reasonCodes: [...codes], blockReason: policyCode(policy.blockReason) },
    review: projectReview(input.review, input.sensitiveLiterals),
    host: projectHost(input.host, phase, identityMatched),
    recovery: decisionRecovery(returnedAction, reason),
  };
  // The enums, bounded ID/codes and rationale limit keep V1 well below 8 KiB.
  return result;
}

/** Only call after the consumer correlates the complete execution identity. */
export function withDecisionHostResult(decisionResult, host, identityMatched) {
  if (identityMatched !== true || decisionResult?.schemaVersion !== DECISION_RESULT_VERSION || decisionResult.point !== "authorize" || decisionResult.phase !== "plugin_decision") return null;
  return createDecisionResult({
    ...decisionResult.decision,
    phase: "host_result",
    identityMatched: true,
    auditId: decisionResult.auditId,
    mode: decisionResult.mode,
    reasonCode: decisionResult.reason?.code,
    policy: decisionResult.policy,
    review: decisionResult.review,
    host,
  });
}
