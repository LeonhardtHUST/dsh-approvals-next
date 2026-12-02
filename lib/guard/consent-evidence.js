/**
 * 审批卡里的「先前模型意见」投影。
 *
 * 审批面板要回答的问题只有两个：**谁认为这次调用该不该放行**、**他看到了
 * 什么**。原始材料是两坨机器结构（决策模型的分类答案、回退复核模型的
 * `{action, rationale}`），直接糊进卡片既读不懂，也容易把审计字段和内部
 * 路由名泄漏给界面。这里把它压成**有界、可枚举、可渲染**的一小份证据：
 *
 *   - 只保留人能读的维度：风险等级、置信度、三类概率、复核结论与一句理由；
 *   - 所有字符串过 `redactGuardData` 并去掉控制字符/换行，长度封顶；
 *   - 枚举只认白名单，越界值按「没有」处理，绝不把模型原文当枚举；
 *   - 理由只取**已按公开口径投影过**的 `rationale.text`（`status === "available"`），
 *     不从模型原文重新取，避免绕过脱敏；
 *   - 什么都没拿到时返回 `undefined`，界面回退到原来的纯文本描述——权限规则
 *     触发的审批本来就没有模型意见，不能因此渲染一块空壳。
 *
 * 这份投影只服务展示与队列传输，不参与授权判定：缺字段、伪造字段都不会改变
 * 任何放行结果（判定早已在 guard 里完成）。
 */
import { redactGuardData } from "./fallback.js";

export const MODEL_ASSESSMENT_VERSION = 1;
const RISK_CHOICES = ["low", "medium", "high"];
const RISK_LEVELS = ["low", "medium", "high", "critical"];
const AUTHORIZATION_ESTIMATES = ["unknown", "low", "medium", "high"];
const VERDICTS = ["allow", "deny"];
const RATIONALE_LIMIT = 240;

/** 单行、去控制字符、脱敏、限长的标识文本。 */
const label = (value) => {
  if (typeof value !== "string" || value.length === 0) return null;
  const clean = redactGuardData(value).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return clean ? clean.slice(0, 64) : null;
};

/** 0..1 的概率值；其余（含 NaN、超界、字符串）一律视为没有。 */
const unit = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null);
const enumerated = (value, options) => (options.includes(value) ? value : null);

/** 三类概率必须三件齐全、都在 0..1 且和为 1；否则整组丢弃。 */
function distribution(value) {
  if (!value || typeof value !== "object") return null;
  const low = unit(value.low);
  const medium = unit(value.medium);
  const high = unit(value.high);
  if (low === null || medium === null || high === null) return null;
  return Math.abs(low + medium + high - 1) <= 1e-6 ? { low, medium, high } : null;
}

/** 复核理由只接受公开投影产物；换行压成空格，避免撑破卡片。 */
function rationale(review) {
  const projected = review?.rationale;
  if (projected?.status !== "available" || typeof projected.text !== "string") return null;
  const clean = projected.text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, RATIONALE_LIMIT) : null;
}

/**
 * 把一次审批调用前的模型材料投影成卡片可渲染的证据。
 *
 * @param options.advisory - 决策模型的结构化答案（`parseModelAdvisory` 产物）。
 * @param options.review - 回退复核模型的公开结果（`fallback.review`）。
 * @param options.primary - 决策模型的执行评估（provider/model/status）。
 * @param options.secondary - 复核模型的执行评估（provider/model/status）。
 * @returns 有内容时返回证据对象；两边都没有可用意见时返回 `undefined`。
 */
export function buildModelAssessment({ advisory, review, primary, secondary } = {}) {
  const assessment = { v: MODEL_ASSESSMENT_VERSION };
  if (advisory?.status === "valid") {
    assessment.advisory = {
      status: "valid",
      model: label(primary?.model),
      risk: enumerated(advisory.risk?.choice, RISK_CHOICES),
      confidence: unit(advisory.risk?.confidence),
      probabilities: distribution(advisory.risk?.probabilities),
      irreversible: unit(advisory.irreversibleP),
      taskRelevant: unit(advisory.taskP),
      injection: unit(advisory.injectionP),
    };
  } else if (primary?.status === "failed") {
    // 决策模型跑过但没有给出可用答案：界面要能说「模型没意见」，而不是装作
    // 没有这回事——用户据此判断「没人看过」还是「看过了没结论」。
    assessment.advisory = { status: "failed", model: label(primary.model) };
  }
  const verdict = enumerated(review?.verdict, VERDICTS);
  if (verdict !== null) {
    assessment.review = {
      status: "completed",
      verdict,
      model: label(secondary?.model),
      riskLevel: enumerated(review?.modelRiskLevel, RISK_LEVELS),
      authorization: enumerated(review?.modelAuthorizationEstimate, AUTHORIZATION_ESTIMATES),
      rationale: rationale(review),
    };
  } else if (secondary?.status === "failed") {
    assessment.review = { status: "failed", model: label(secondary.model) };
  }
  return assessment.advisory !== undefined || assessment.review !== undefined ? assessment : undefined;
}
