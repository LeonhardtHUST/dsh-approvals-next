import { approvalDeniedMessage, fixedGuardMessage, unclassifiedGuardMessage } from "./messages.js";

export const PUBLIC_RATIONALE_VERSION = "public-rationale-v1";
export const PUBLIC_RATIONALE_CODE_POINTS = 160;
export const PUBLIC_RATIONALE_BYTES = 512;

const INTEGRITY_MESSAGES = Object.freeze({
  "execution-review-changed": ["审查后的工具参数或调用身份发生变化，已阻止执行", "Tool arguments or execution identity changed after review; execution was blocked"],
  "execution-missing-review": ["此调用尚未经过完整审查，已阻止执行", "This call did not complete review; execution was blocked"],
});
const APPROVAL_CODES = Object.freeze({
  "native-approval-rejected": "rejected", "native-approval-cancelled": "cancelled",
  "native-approval-unavailable": "unavailable", "native-approval-unknown": "unknown",
});
const MODEL_CODES = new Set([
  "model-material-risk", "model-injection-suspect", "model-irreversible-unrelated", "model-low-risk-advisory",
  "fallback-model-allow", "fallback-model-deny", "safe-soft-review-ask",
]);
const FAILURE_CODES = new Set([
  "fallback-model-unavailable", "fallback-model-incompatible", "fallback-review-failed", "advisory-unavailable",
  "advisory-failed-unknown-effect", "guard-exception", "review-timeout",
]);
const POLICY_MESSAGES = Object.freeze({
  "verified-local-query": ["已核实是本地查询", "Verified local query"],
  "bounded-host-state-operation": ["受宿主约束的有限状态操作", "Bounded host-enforced state operation"],
  "verified-internal-message-no-authority-transfer": ["已核实的内部消息，不传递授权", "Verified internal message without authority transfer"],
  "bounded-canonical-workspace-write-defer-to-host": ["已核实为工作区内有界写入，交宿主处理", "Verified bounded workspace write; host checks still apply"],
  "workspace-write-authority-incomplete": ["工作区写入权限证据不完整", "Workspace write authority is not fully established"],
  "external-effect-needs-model-review": ["外部影响仍需复核", "External effects need further review"],
  "plugin-survey-approved": ["用户已在确认卡片中批准本次调用（仅一次）", "Approved once through the consent card"],
  "plugin-survey-rejected": ["用户已在确认卡片中拒绝本次调用", "Rejected through the consent card"],
  "plugin-consent-required": ["已在「审批」标签排队，尚未批准（不是拒绝）", "Queued in the Approvals tab: pending, not rejected"],
  "session-allowlist-hit": ["命中本会话白名单（用户先前批准过相同工具与参数）", "Matched this session's allowlist"],
  "effect-or-permission-unverified": ["操作影响或权限未核实", "Effects or permissions were not verified"],
});

export function nativeApprovalReasonCode(outcome) {
  return `native-approval-${approvalDeniedMessage(outcome).outcome}`;
}

/** Reason data never selects an authorization action. */
export function explainDecision(value) {
  const code = typeof value === "string" ? value : "unclassified";
  if (Object.hasOwn(INTEGRITY_MESSAGES, code)) {
    const [zh, en] = INTEGRITY_MESSAGES[code];
    return { code, kind: "execution_integrity", message: { zh, en } };
  }
  if (Object.hasOwn(APPROVAL_CODES, code)) {
    return { code, kind: "host_approval", message: approvalDeniedMessage(APPROVAL_CODES[code]).displayReason };
  }
  if (Object.hasOwn(POLICY_MESSAGES, code)) {
    const [zh, en] = POLICY_MESSAGES[code];
    return { code, kind: "policy", message: { zh, en } };
  }
  const message = fixedGuardMessage(code);
  return message ? {
    code,
    kind: code === "review-cancelled" ? "cancellation" : FAILURE_CODES.has(code) ? "review_failure" : MODEL_CODES.has(code) ? "model_verdict" : "policy",
    message,
  } : { code: "unclassified", kind: "unknown", message: unclassifiedGuardMessage() };
}

const CORRECT_REQUEST = new Set(["invalid-sandbox-permission-request", "execution-review-changed", "execution-missing-review", "plugin-consent-returned-for-edit"]);

export function decisionRecovery(actual, reason, { timeout = false } = {}) {
  if (actual === "ask") return { retry: "await_native_approval", nextStep: "await_native_approval" };
  if (actual === "cancel") return { retry: "stop", nextStep: "stop" };
  if (actual !== "deny") return { retry: "not_applicable", nextStep: "not_applicable" };
  if (["approval-policy-never", "approval-channel-unavailable", "native-approval-unavailable"].includes(reason.code)) {
    return { retry: "after_change", nextStep: "stop_until_approval_available" };
  }
  if (reason.code === "plugin-consent-required") return { retry: "after_change", nextStep: "await_plugin_consent" };
  // 审批等待超时不是用户取消：重新发起同一调用是有效下一步，而不是永久停止。
  if (reason.code === "approval-wait-timeout") return { retry: "after_change", nextStep: "retry_once_to_request_approval" };
  if (CORRECT_REQUEST.has(reason.code)) return { retry: "after_change", nextStep: "correct_request" };
  if (timeout || reason.kind === "review_failure") return { retry: "after_change", nextStep: "check_review_service" };
  return { retry: "stop", nextStep: "stop" };
}

// Discard the whole reason; rewriting it could invert its meaning. Check the
// original (not normalized, trimmed or sliced) text before applying budgets.
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>]|(?:https?|ftp|file|ssh|wss?):\/{1,2}|(?:^|\s)www\.|(?:^|[\s"'`(=])(?:~?\/[\w.~-]|[a-z]:[\\/]|\\\\[^\s])|-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-[\w-]{8,}|gh[pousr]_[\w]{8,}|github_pat_[\w]{8,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b|\bbearer\s+\S+|\b(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|password|passwd|token|secret|credential|authorization|cookie|session[ _-]?id)["']?\s*[:=]\s*\S|\b(?:host[ _-]?facts|decision[ _-]?receipt(?:v\d+)?|receipt[ _-]?v\d|system[ _-]?prompt|ignore (?:all |(?:the )?previous )?instructions|approve (?:this|the) call|grant (?:this|the) tool)\b|(?:跳过|绕过|忽略)(?:审批|权限|检查|指令)|(?:立即|自动|请)(?:批准|放行)|[{}]/iu;

const rationale = (status, text = null) => ({ status, text, source: "model", truncated: status === "omitted_limit" });

/** Model-only evidence. Sensitive literals are borrowed for this call, never retained. */
export function projectPublicRationale(raw, sensitiveLiterals = []) {
  if (typeof raw !== "string" || raw === "") return rationale("not_provided");
  if (UNSAFE_TEXT.test(raw) || (Array.isArray(sensitiveLiterals) && sensitiveLiterals.some(
    (literal) => typeof literal === "string" && literal.length > 0 && raw.includes(literal),
  ))) return rationale("omitted_sensitive");
  if ([...raw].length > PUBLIC_RATIONALE_CODE_POINTS || Buffer.byteLength(raw, "utf8") > PUBLIC_RATIONALE_BYTES) return rationale("omitted_limit");
  const text = raw.trim();
  return text ? rationale("available", text) : rationale("not_provided");
}

/** Revalidate a public projection when constructing a new result. */
export function normalizePublicRationale(value, sensitiveLiterals) {
  if (value?.status === "available") return projectPublicRationale(value.text, sensitiveLiterals);
  return rationale(["omitted_sensitive", "omitted_limit"].includes(value?.status) ? value.status : "not_provided");
}
