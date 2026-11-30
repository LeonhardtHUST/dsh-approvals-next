import { DECISION_RESULT_VERSION } from "./decision-result.js";
import { decisionRecovery, explainDecision } from "./explanation.js";

export const CALLER_RECEIPT_VERSION = 1;
export const CALLER_RECEIPT_MAX_BYTES = 2048;
export const CALLER_RECEIPT_MARKER = "DecisionReceiptV1:";
const OBSERVE_CODE = "authorize-observe-defer-to-host";
const CANDIDATES = ["deny", "ask", "cancel"];
const BLOCKED = new Set(["approval-policy-never", "approval-channel-unavailable"]);
const ACTIONS = ["deny", "ask", "cancel", "delegate"];
const FAILURE_STAGES = new Set(["selection", "sdk", "stream", "finish", "output", "parse", "schema", "deadline"]);
const FAILURE_CODES = new Set([
  "MODEL_UNAVAILABLE", "UNKNOWN_MODEL", "UNSUPPORTED_REASONING_EFFORT", "UNSUPPORTED_OPTION", "NO_ADAPTER",
  "TIMEOUT", "RATE_LIMIT", "QUOTA", "AUTH", "INVALID_CREDENTIAL", "MISSING_CREDENTIAL", "SERVER", "TRANSPORT",
  "STREAM_CLOSED", "EMPTY_RESPONSE", "OUTPUT_LIMIT", "MISSING_FINISH", "INVALID_JSON", "INVALID_SCHEMA", "NON_STOP_FINISH",
]);
const NEXT = new Set(["stop", "await_native_approval", "stop_until_approval_available", "correct_request", "check_review_service"]);
const APPROVAL = new Set(["rejected", "cancelled", "unavailable", "policy_auto_rejected"]);
const bytes = (text) => Buffer.byteLength(text, "utf8");
const limit = (budget) => Number.isSafeInteger(budget) ? Math.max(0, Math.min(budget, CALLER_RECEIPT_MAX_BYTES)) : CALLER_RECEIPT_MAX_BYTES;

/** Controlled receipt; no dynamic reason text is sent by the initial projection. */
export function createCallerReceipt(result, { maxBytes, includeApproval = false } = {}) {
  if (result?.schemaVersion !== DECISION_RESULT_VERSION || result.point !== "authorize") return null;
  const returned = result.decision?.returnedAction;
  const action = returned === "defer_to_host" ? "delegate" : returned === "delegate" ? undefined : returned;
  if (!ACTIONS.includes(action)) return null;
  const reason = explainDecision(result.reason?.code);
  const observing = action === "delegate" && result.mode?.authorize === "observe";
  const code = observing ? OBSERVE_CODE : reason.code;
  const receipt = { v: CALLER_RECEIPT_VERSION, action, code };
  if (BLOCKED.has(code) && action === "deny") {
    const trigger = explainDecision(result.policy?.blockReason);
    if (trigger.kind === "policy" && trigger.code !== code) receipt.trigger = trigger.code;
  }
  if (observing && CANDIDATES.includes(result.decision.candidateAction)) receipt.candidate = result.decision.candidateAction;
  if (action === "ask" && code === "safe-soft-review-ask" && result.review?.verdict === "deny") receipt.review = "deny";
  const failure = result.review?.status === "failed" ? result.review.failure : null;
  if (reason.kind === "review_failure" && action === "deny" && FAILURE_STAGES.has(failure?.stage) && FAILURE_CODES.has(failure.code)) {
    receipt.failure = { stage: failure.stage, code: failure.code };
    if (Number.isInteger(failure.httpStatus) && failure.httpStatus >= 400 && failure.httpStatus <= 599) receipt.failure.httpStatus = failure.httpStatus;
  }
  const next = decisionRecovery(returned, reason).nextStep;
  if (action !== "delegate" && NEXT.has(next)) receipt.next = next;
  const approval = result.host?.approval;
  if (action === "deny" && includeApproval && approval?.evidence === "matched_host_event" && APPROVAL.has(approval.status)) {
    receipt.approval = { status: approval.status };
    if (approval.actor === "user" || approval.actor === "policy") receipt.approval.actor = approval.actor;
  }
  for (const optional of ["failure", "approval"]) {
    if (bytes(JSON.stringify(receipt)) <= limit(maxBytes)) break;
    delete receipt[optional];
  }
  return bytes(JSON.stringify(receipt)) <= limit(maxBytes) ? receipt : null;
}

const DENIAL_SUMMARIES = Object.freeze({
  "approval-policy-never": ["当前审批策略不允许此操作所需的原生审批。", "Native approval is required but disabled by the current policy."],
  "approval-channel-unavailable": ["此操作需要原生审批，但审批通道不可用。", "Native approval is required but the approval channel is unavailable."],
  "invalid-sandbox-permission-request": ["权限请求参数无效；未发起审批。", "Invalid permission request; approval was not requested."],
  "native-approval-rejected": ["原生审批拒绝了本次调用。", "Native approval rejected this call."],
  "native-approval-cancelled": ["本次调用的原生审批已取消。", "Native approval for this call was cancelled."],
  "native-approval-unknown": ["未找到本次调用的批准记录。", "No approval record was found for this call."],
  "native-approval-unavailable": ["本次调用的原生审批通道不可用。", "Native approval for this call was unavailable."],
});

/** Build from a fresh projection instead of appending to an existing reason. */
export function formatCallerDenial(result, { language = "zh", maxBytes, includeApproval = false } = {}) {
  if (result?.decision?.returnedAction !== "deny") return null;
  const code = explainDecision(result.reason?.code).code;
  const summary = Object.hasOwn(DENIAL_SUMMARIES, code) ? DENIAL_SUMMARIES[code][language === "en" ? 1 : 0]
    : code === "unclassified" ? (language === "en" ? "The call was blocked." : "本次调用已被阻止。")
      : explainDecision(code).message[language === "en" ? "en" : "zh"];
  const prefix = `${summary}\n${CALLER_RECEIPT_MARKER} `;
  const receipt = createCallerReceipt(result, { maxBytes: limit(maxBytes) - bytes(prefix), includeApproval });
  return receipt ? prefix + JSON.stringify(receipt) : null;
}
