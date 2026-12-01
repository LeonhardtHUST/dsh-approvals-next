import { redactGuardData } from "./fallback.js";
import { legacyReviewSlice, prepareReviewContextText } from "./review-input.js";

export const idleEvaluation = () => ({ status: "not_requested", provider: null, model: null, latencyMs: null, reason: null });

/**
 * 记忆命中时的模型评估标记。
 *
 * 复用裁决没有真的再调一次模型，但裁决本身来自模型；两者都要如实写进审计：
 * 保留 provider/model（来源可追溯），把**成功**的评估标成 `cache_hit` 并清掉
 * 延迟（这次没有网络往返）。`failed` 不能改写成 `cache_hit`，否则复用会把
 * 首次的模型失败率洗掉；失败状态原样保留，复用仍由 `reused`/`cacheStatus` 表达。
 */
export const reuseEvaluation = (evaluation) => ({
  ...evaluation,
  status: ["completed", "cache_hit"].includes(evaluation.status) ? "cache_hit" : evaluation.status,
  latencyMs: null,
});

export function canMemoizeVerdict({ action, primary, secondary, fallback, degradedReason }) {
  return ["delegate", "deny", "ask"].includes(action.kind)
    && !degradedReason
    && [primary, secondary].every((evaluation) => ["completed", "cache_hit", "not_requested"].includes(evaluation.status) && !evaluation.failure)
    && [primary, secondary].some((evaluation) => ["completed", "cache_hit"].includes(evaluation.status))
    && (!fallback || (!fallback.failure && ["fallback-model-allow", "fallback-model-deny", "fallback-deny", "fallback-allow-soft-review-only"].includes(fallback.reason)))
    && !["review-timeout", "review-cancelled"].includes(action.reasonCode ?? action.reason);
}

export function interruptedReviewAction({ aborted, mandatory }) {
  return aborted
    ? { kind: "cancel", reason: "review-cancelled" }
    : { kind: mandatory?.status === "safe" ? "delegate" : "deny", reason: "review-timeout", reasonCode: "review-timeout" };
}

export function createVerdictMemoEntry({ at, verdict, primary, secondary, decisionSource, baseAction, fallback, degradedReason }) {
  return {
    at,
    verdict,
    primary,
    secondary,
    decisionSource,
    baseAction: baseAction?.kind ?? verdict.kind,
    fallback: fallback ?? null,
    degradedReason,
  };
}

export function buildModelReviewState({ state, argumentEvidence, recent, context, config }) {
  const reviewState = redactGuardData(state);
  const sliceBudget = legacyReviewSlice(config.maxStateChars);
  const goalAvailable = typeof context.originalUserGoal === "string";
  const goal = prepareReviewContextText(context.originalUserGoal ?? "unknown", sliceBudget);
  const priorRecent = typeof recent === "string" ? { text: recent } : recent;
  const recentText = prepareReviewContextText(priorRecent?.text, sliceBudget);
  return {
    ...reviewState,
    args_preview: argumentEvidence.preview,
    recent: recentText.text,
    recentAuthority: "untrusted-context-only",
    trustedContext: {
      originalUserGoal: goal.text,
      goalSource: context.goalSource,
      latestUserInstruction: typeof context.latestUserInstruction === "string"
        ? prepareReviewContextText(context.latestUserInstruction, sliceBudget).text : "unknown",
      latestUserInstructionSeq: context.latestUserInstructionSeq ?? null,
      latestUserInstructionAuthority: "host-attributed-text-not-a-grant",
    },
    completeness: {
      arguments: argumentEvidence.completeness,
      goalAvailable,
      goalOmittedUtf16: goal.omittedUtf16,
      goalResourceLimited: goal.resourceLimited,
      recentOmittedUtf16: (priorRecent?.omittedUtf16 ?? 0) + recentText.omittedUtf16,
      recentResourceLimited: priorRecent?.resourceLimited === true || recentText.resourceLimited,
    },
  };
}

export function summarizeModelEvaluation(primary, secondary) {
  const requested = [primary, secondary].filter((evaluation) => evaluation.status !== "not_requested");
  const modelEvaluation = { status: requested.length ? (requested.at(-1).status === "failed" ? "failed" : "completed") : "not_requested", primary, fallback: secondary };
  const judge = secondary.provider || secondary.model ? secondary : primary;
  const measured = requested.filter((evaluation) => Number.isFinite(evaluation.latencyMs));
  const latencyMs = measured.length ? measured.reduce((total, evaluation) => total + evaluation.latencyMs, 0) : null;
  return { requested, modelEvaluation, judge, latencyMs };
}
