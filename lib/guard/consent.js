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
export const MAX_CONSENT_TIMEOUT_SECONDS = 600;
export const validConsentTimeoutSeconds = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_CONSENT_TIMEOUT_SECONDS;
export const consentTimeoutMs = (seconds) => validConsentTimeoutSeconds(seconds) ? seconds * 1000 : CONSENT_TIMEOUT_MS;

/**
 * 审批等待预算耗尽时给出独立状态，调用方可按当前规则重新发起审批。
 */
export const CONSENT_TIMED_OUT = "timed-out";
export const CONSENT_EXPIRED = "expired";

const CONSENT_TIMEOUT_REASON = "consent-timeout";

const text = (value) => (typeof value === "string" ? value : "");
const answerFor = (response, id) => {
  const answers = response?.answers;
  if (!Array.isArray(answers) || answers.length !== 1 || answers[0]?.id !== id) return undefined;
  return answers[0];
};
const selectedFor = (response, id) => {
  const selected = answerFor(response, id)?.selected;
  return Array.isArray(selected) && selected.length === 1 ? selected[0] : undefined;
};

/** Compact, truthful detail: what runs, where, and what the policy said. */
function consentDetail({ exec, mandatory, reason, context, executionCwd }) {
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
    `基准工作目录：${executionCwd || text(context?.workspaceRoots?.[0]) || text(exec.agent?.session?.header?.cwd) || "unknown"}`,
    `沙箱：${text(context?.sandboxMode) || "unknown"}`,
    `触发原因：${text(mandatory?.reasonCodes?.[0]) || "unknown"}`,
    `确认来源：Decision Engine（${text(reason)}）；宿主权限检查仍然生效`,
  ].join("\n");
}

/**
 * Is this abort a deadline rather than a human/caller withdrawal?
 *
 * A tool-call deadline, when fused into `exec.signal`, stamps a
 * `TimeoutReason` (name) or a `*_TIMEOUT` code on the abort. Current hosts may
 * wrap only dispatch, so this is defensive: it keeps any future fused signal
 * from being reported as a user cancel. Unknown reason shapes stay `cancelled`
 * — never upgrade an unrecognized abort to "timeout".
 */
export function timedOutAbort(signal) {
  if (signal?.aborted !== true) return false;
  const reason = signal.reason;
  if (reason?.name === "TimeoutReason" || reason?.name === "TimeoutError") return true;
  return typeof reason?.code === "string" && /(?:^|_)TIMEOUT$/.test(reason.code);
}

/**
 * Ask the user once. Returns `approved` / `always` / `rejected` / `unavailable` /
 * `cancelled`; anything unexpected is `unavailable`, never "approved". A card
 * that ran out of time returns `timed-out` and is never reported as a cancel.
 */
export async function requestConsent({ ctx, exec, mandatory, reason, timeoutMs = CONSENT_TIMEOUT_MS, executionCwd, onResult, onFeedback }) {
  const report = (status, detail) => { try { onResult?.(status, detail); } catch { /* diagnostics must not break the guard */ } };
  const service = (() => { try { return ctx.get?.("userQuestions"); } catch { return undefined; } })();
  if (exec?.signal?.aborted) {
    const status = timedOutAbort(exec.signal) ? CONSENT_TIMED_OUT : "cancelled";
    report(status, status === CONSENT_TIMED_OUT ? "caller-signal-timeout" : "caller-signal");
    return status;
  }
  if (typeof service?.ask !== "function" || !exec?.agent?.session || exec.agent.session.header?.origin === "subagent") {
    const why = typeof service?.ask !== "function" ? "no-user-questions-service" : "no-interactive-owner";
    report("unavailable", why);
    return `unavailable:${why}`;
  }
  // A direct card belongs to this live call. Only the separate panel queue
  // keeps pending requests beyond the lifetime of an individual tool call.
  const controller = new AbortController();
  const timeoutReason = new Error(CONSENT_TIMEOUT_REASON);
  const signal = exec.signal ? AbortSignal.any([exec.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(timeoutReason), Math.max(1000, timeoutMs));
  timer.unref?.();
  const classifyAbort = () => {
    const timeout = signal.reason === timeoutReason || timedOutAbort(signal);
    const status = timeout ? CONSENT_TIMED_OUT : "cancelled";
    report(status, timeout ? CONSENT_TIMEOUT_REASON : "caller-signal");
    return status;
  };
  const question = {
    id: "decision-engine-consent",
    header: "决策引擎需要你的确认",
    question: `允许本次 ${text(exec.name)} 调用吗？`,
    detail: consentDetail({ exec, mandatory, reason, context: exec.permissionContext, executionCwd }),
    options: [
      { label: CONSENT_APPROVE, description: "只授权这一次调用，不会长期放行" },
      { label: CONSENT_REJECT, description: "拒绝本次调用" },
      { label: CONSENT_ALWAYS, description: "本会话中相同工具与参数不再询问，可在设置页删除" },
    ],
    intent: { kind: "approval", approve: CONSENT_APPROVE, reject: CONSENT_REJECT, always: CONSENT_ALWAYS },
  };
  try {
    const ask = (agent) => service.ask({ questions: [question], agent, signal });
    let answers;
    try {
      answers = await ask(exec.agent);
    } catch (error) {
      if (error?.code !== "CALLER_NOT_LIVE" || signal.aborted) throw error;
      // A scoped wrapper may not be the registry's exact instance. Only a
      // replacement for the same Session object may answer, never a different
      // session, delegated caller's parent, or unscoped global provider.
      const root = ctx.get?.("subagents")?.rootOf?.(exec.agent);
      if (!root || root === exec.agent || root.session !== exec.agent.session) throw error;
      answers = await ask(root);
    }
    // A late answer cannot grant access. The combined signal retains whichever
    // happened first: a withdrawal or the plugin deadline.
    if (signal.aborted) return classifyAbort();
    report("answered");
    const answer = answerFor(answers, question.id);
    const selected = selectedFor(answers, question.id);
    if (typeof answer?.custom === "string" && answer.custom.trim()) {
      const returned = selected !== CONSENT_APPROVE && selected !== CONSENT_ALWAYS && selected !== CONSENT_REJECT;
      const status = returned ? "returned-for-edit" : selected === CONSENT_REJECT ? "rejected" : "approved";
      let queued = false;
      try { queued = await onFeedback?.(answer.custom, status) === true; } catch { /* do not continue with undelivered feedback */ }
      if (signal.aborted) return classifyAbort();
      if (!queued) { report("feedback-unavailable"); return "feedback-unavailable"; }
      if (returned) { report(status); return status; }
    }
    if (selected === CONSENT_ALWAYS) { report("always"); return "always"; }
    if (selected === CONSENT_APPROVE) { report("approved"); return "approved"; }
    if (selected === CONSENT_REJECT) { report("rejected"); return "rejected"; }
    report("unavailable", "empty-answer");
    return "unavailable:empty-answer";
  } catch (error) {
    if (signal.aborted) return classifyAbort();
    if (error?.code === "ASK_ABORTED") { report("cancelled", "ask-aborted"); return "cancelled"; }
    report("unavailable", String(error?.code ?? error?.name ?? "error"));
    // Surface why the card could not be shown instead of a bare "unavailable".
    return `unavailable:${String(error?.code ?? error?.name ?? "error").slice(0, 40)}`;
  } finally {
    clearTimeout(timer);
  }
}

const PANEL_SURVEY_ID = "decision-engine-panel-wait";
export const PANEL_ACKNOWLEDGE = "已在审批面板批准";
export const PANEL_STOP = "停止，不再重试";

/**
 * Generic survey, not an approval intent. The survey answer itself never grants
 * the call; it only unblocks the guard so the panel's recorded decision can be
 * read back (`approve` continues the blocked call; `reject` denies it).
 *
 * `inboxDecisionWait` is optional and only supplied for the plugin queue: it
 * resolves true when the operator settled this exact ticket from the global
 * sidebar panel. That is the one case where nobody will answer this survey —
 * the call must continue without the questionnaire reply, so this function
 * returns `acknowledged` and cancels the pending question. An in-session panel
 * decision deliberately does NOT wake it: that flow keeps its existing
 * questionnaire confirmation step.
 */
export async function waitForPanelSurvey({ ctx, exec, ticket, timeoutMs = CONSENT_TIMEOUT_MS, inboxDecisionWait }) {
  if (exec.signal?.aborted) return timedOutAbort(exec.signal) ? CONSENT_TIMED_OUT : "cancelled";
  let signal;
  let timeout;
  // Cancels the pending question once the inbox has settled the ticket.
  let lifetime;
  const classifyAbort = () => (timedOutAbort(signal) ? CONSENT_TIMED_OUT : "cancelled");
  try {
    const service = ctx.get?.("userQuestions");
    const agent = exec.agent;
    if (typeof service?.ask !== "function" || !agent || agent.session?.header?.origin === "subagent") return "unavailable";
    const waitMs = Math.min(timeoutMs, ticket.expiresAt === undefined ? timeoutMs : ticket.expiresAt - Date.now());
    // The ticket is already past its TTL: nothing to wait for. This is an
    // expiry, not a cancellation — say so instead of implying a human withdrew.
    if (!(waitMs > 0)) return CONSENT_EXPIRED;
    timeout = AbortSignal.timeout(waitMs);
    lifetime = new AbortController();
    signal = AbortSignal.any(exec.signal ? [exec.signal, timeout, lifetime.signal] : [timeout, lifetime.signal]);
    // Do not redirect to another session or ask an unscoped provider.
    const asked = service.ask({ agent, signal, questions: [{
      id: PANEL_SURVEY_ID,
      header: "等待你在审批面板处理",
      question: "请先在本会话的「审批」标签处理待审批事项，再回到这里回复。",
      detail: `待审批编号：${ticket.id}。问卷回复本身不会批准工具调用。`,
      options: [{ label: PANEL_ACKNOWLEDGE }, { label: PANEL_STOP }],
    }] });
    let response;
    if (typeof inboxDecisionWait === "function") {
      const inbox = Promise.resolve()
        .then(() => inboxDecisionWait(signal))
        .then((decided) => ({ kind: "inbox", decided: decided === true }), () => ({ kind: "inbox", decided: false }));
      const outcome = await Promise.race([
        asked.then((value) => ({ kind: "answered", value }), (error) => ({ kind: "failed", error })),
        inbox,
      ]);
      if (outcome.kind === "inbox") {
        if (outcome.decided) return "acknowledged";
        // No inbox decision can arrive any more: either this wait was aborted
        // (timeout / caller withdrawal) or the ticket disappeared.
        if (signal.aborted) return classifyAbort();
        return ticket.expiresAt !== undefined && Date.now() >= ticket.expiresAt ? CONSENT_EXPIRED : "unavailable";
      }
      if (outcome.kind === "failed") throw outcome.error;
      response = outcome.value;
    } else {
      response = await asked;
    }
    // AbortSignal.any retains the first cause even if the answerer settles
    // after both signals fired. Do not replace a withdrawal with a timeout.
    if (signal.aborted) return classifyAbort();
    const answer = selectedFor(response, PANEL_SURVEY_ID);
    return answer === PANEL_ACKNOWLEDGE ? "acknowledged" : answer === PANEL_STOP ? "stopped" : "unavailable";
  } catch (error) {
    if (signal?.aborted) return classifyAbort();
    return error?.code === "ASK_ABORTED" ? "cancelled" : "unavailable";
  } finally {
    // Releases the inbox waiter (its signal is `signal`, which includes this
    // controller) and cancels a still-pending question after an inbox decision.
    lifetime?.abort();
  }
}
