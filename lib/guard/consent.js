/**
 * Plugin-owned consent question for a call that needs authorization while the
 * host approval policy is `never`.
 *
 * The question is rendered and answered by the host's user-questions UI, so the
 * grant comes from a human interaction the model cannot type into: it is not
 * chat text, not model output, and it is scoped to this single call. Reusing
 * the host service is deliberate — inventing a chat protocol would let any
 * quoted "approved" string become authority.
 */
export const CONSENT_APPROVE = "批准本次调用";
export const CONSENT_REJECT = "拒绝本次调用";
export const CONSENT_ALWAYS = "本会话总是允许";
export const CONSENT_TIMEOUT_MS = 120000;

const text = (value) => (typeof value === "string" ? value : "");

/** Compact, truthful detail: what runs, where, and what the policy said. */
function consentDetail({ exec, mandatory, reason, context }) {
  let args = "";
  try {
    args = JSON.stringify(exec.arguments ?? {});
  } catch {
    args = "[unserializable]";
  }
  const preview = args.length > 600 ? `${args.slice(0, 600)}…` : args;
  return [
    `工具：${text(exec.name)}`,
    `参数：${preview}`,
    `工作目录：${text(context?.workspaceRoots?.[0]) || text(exec.agent?.session?.header?.cwd) || "unknown"}`,
    `沙箱：${text(context?.sandboxMode) || "unknown"}`,
    `触发原因：${text(mandatory?.reasonCodes?.[0]) || "unknown"}`,
    `审批策略：ask 未启用（${text(reason)}）`,
  ].join("\n");
}

/**
 * Ask the user once. Returns `approved` / `always` / `rejected` / `unavailable` /
 * `cancelled`; anything unexpected is `unavailable`, never "approved".
 */
export async function requestConsent({ ctx, exec, mandatory, reason, timeoutMs = CONSENT_TIMEOUT_MS, onResult }) {
  const report = (status, detail) => { try { onResult?.(status, detail); } catch { /* diagnostics must not break the guard */ } };
  const service = (() => { try { return ctx.get?.("userQuestions"); } catch { return undefined; } })();
  if (exec?.signal?.aborted) { report("cancelled", "caller-signal"); return "cancelled"; }
  if (typeof service?.ask !== "function" || exec?.agent === undefined) {
    const why = typeof service?.ask !== "function" ? "no-user-questions-service" : "no-agent";
    report("unavailable", why);
    return `unavailable:${why}`;
  }
  // Deliberately NOT bound to `exec.signal`: the host aborts a pending tool call
  // quickly (observed: `ask-aborted` within a second), which killed the card
  // before the human could answer and discarded their click. The question runs
  // on its own budget instead; an approval that arrives after the call already
  // failed is still recorded (recent approval / session allowlist) so the retry
  // does not ask again.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("consent-timeout")), Math.max(1000, timeoutMs));
  timer.unref?.();
  const question = {
    id: "decision-engine-consent",
    header: "决策引擎需要你的确认",
    question: `允许本次 ${text(exec.name)} 调用吗？`,
    detail: consentDetail({ exec, mandatory, reason, context: exec.permissionContext }),
    options: [
      { label: CONSENT_APPROVE, description: "只授权这一次调用，不会长期放行" },
      { label: CONSENT_REJECT, description: "拒绝本次调用" },
      { label: CONSENT_ALWAYS, description: "本会话中相同工具与参数不再询问，可在设置页删除" },
    ],
    intent: { kind: "approval", approve: CONSENT_APPROVE, reject: CONSENT_REJECT, always: CONSENT_ALWAYS },
  };
  try {
    // The service only answers for the registry's exact live root instance. A
    // tool exec may carry a scoped wrapper, so resolve the live root first and
    // fall back to the unscoped request only then.
    const roots = [];
    roots.push(exec.agent);
    try {
      const root = ctx.get?.("subagents")?.rootOf?.(exec.agent);
      if (root !== undefined && root !== exec.agent) roots.push(root);
    } catch { /* root resolution is optional */ }
    roots.push(undefined);
    let answers;
    let lastError;
    for (const owner of roots) {
      try {
        answers = await service.ask({ questions: [question], ...(owner === undefined ? {} : { agent: owner }), signal: controller.signal });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (error?.code !== "CALLER_NOT_LIVE") break;
      }
    }
    if (lastError !== undefined && answers === undefined) throw lastError;
    report("answered");
    const selected = Array.isArray(answers?.answers?.[0]?.selected) ? answers.answers[0].selected : [];
    if (selected.includes(CONSENT_ALWAYS)) { report("always"); return "always"; }
    if (selected.includes(CONSENT_APPROVE)) { report("approved"); return "approved"; }
    if (selected.includes(CONSENT_REJECT)) { report("rejected"); return "rejected"; }
    report("unavailable", "empty-answer");
    return "unavailable:empty-answer";
  } catch (error) {

    if (error?.code === "ASK_ABORTED") { report("cancelled", "ask-aborted"); return "cancelled"; }
    report("unavailable", String(error?.code ?? error?.name ?? "error"));
    // Surface why the card could not be shown instead of a bare "unavailable".
    return `unavailable:${String(error?.code ?? error?.name ?? "error").slice(0, 40)}`;
  } finally {
    clearTimeout(timer);
  }
}
