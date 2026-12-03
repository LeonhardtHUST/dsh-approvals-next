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

/**
 * 审批等待的两种「没等到人」结局，必须与「用户取消/拒绝」分开。
 *
 * - `timed-out`：问卷/面板一直在等，等到预算用完仍无人批准；
 * - `expired`：到达时票据已超过 TTL，连等待窗口都没有。
 *
 * 两者都**不是**用户取消：把超时报成 `cancelled` 会让调用方（和用户）
 * 以为有人主动撤回了审批，也会把「可以重新发起」误说成「停止重试」。
 */
export const CONSENT_TIMED_OUT = "timed-out";
export const CONSENT_EXPIRED = "expired";

const CONSENT_TIMEOUT_REASON = "consent-timeout";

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
 * Did *our* consent timer win, rather than the caller withdrawing the call?
 *
 * `controller` is deliberately not bound to `exec.signal` (see the comment on
 * the timer): a host abort keeps its own reason, so the two causes stay
 * distinguishable. Only our own timeout marker counts.
 */
function consentTimedOut(controller, exec) {
  return controller.signal.aborted === true
    && controller.signal.reason instanceof Error
    && controller.signal.reason.message === CONSENT_TIMEOUT_REASON
    && exec?.signal?.aborted !== true;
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

/** Either our own timer or the call's deadline ended the wait. */
function waitTimedOut(controller, exec) {
  return consentTimedOut(controller, exec) || timedOutAbort(exec?.signal);
}

/**
 * Ask the user once. Returns `approved` / `always` / `rejected` / `unavailable` /
 * `cancelled`; anything unexpected is `unavailable`, never "approved". A card
 * that ran out of time returns `timed-out` and is never reported as a cancel.
 */
export async function requestConsent({ ctx, exec, mandatory, reason, timeoutMs = CONSENT_TIMEOUT_MS, onResult }) {
  const report = (status, detail) => { try { onResult?.(status, detail); } catch { /* diagnostics must not break the guard */ } };
  const service = (() => { try { return ctx.get?.("userQuestions"); } catch { return undefined; } })();
  if (exec?.signal?.aborted) {
    const status = timedOutAbort(exec.signal) ? CONSENT_TIMED_OUT : "cancelled";
    report(status, status === CONSENT_TIMED_OUT ? "caller-signal-timeout" : "caller-signal");
    return status;
  }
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
  const timer = setTimeout(() => controller.abort(new Error(CONSENT_TIMEOUT_REASON)), Math.max(1000, timeoutMs));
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
    // The timer aborts the card with our own reason. Check it before the
    // generic ASK_ABORTED path: the host reports both a timed-out card and a
    // caller-aborted card as `ASK_ABORTED`, and only this reason distinguishes
    // "nobody answered in time" from "the call was withdrawn".
    if (waitTimedOut(controller, exec)) { report(CONSENT_TIMED_OUT, CONSENT_TIMEOUT_REASON); return CONSENT_TIMED_OUT; }
    report("answered");
    const selected = Array.isArray(answers?.answers?.[0]?.selected) ? answers.answers[0].selected : [];
    if (selected.includes(CONSENT_ALWAYS)) { report("always"); return "always"; }
    if (selected.includes(CONSENT_APPROVE)) { report("approved"); return "approved"; }
    if (selected.includes(CONSENT_REJECT)) { report("rejected"); return "rejected"; }
    report("unavailable", "empty-answer");
    return "unavailable:empty-answer";
  } catch (error) {

    if (waitTimedOut(controller, exec)) { report(CONSENT_TIMED_OUT, CONSENT_TIMEOUT_REASON); return CONSENT_TIMED_OUT; }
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
 */
export async function waitForPanelSurvey({ ctx, exec, ticket }) {
  if (exec.signal?.aborted) return timedOutAbort(exec.signal) ? CONSENT_TIMED_OUT : "cancelled";
  let signal;
  let timeout;
  try {
    const service = ctx.get?.("userQuestions");
    const agent = exec.agent;
    if (typeof service?.ask !== "function" || !agent || agent.session?.header?.origin === "subagent") return "unavailable";
    const waitMs = Math.min(CONSENT_TIMEOUT_MS, ticket.expiresAt === undefined ? CONSENT_TIMEOUT_MS : ticket.expiresAt - Date.now());
    // The ticket is already past its TTL: nothing to wait for. This is an
    // expiry, not a cancellation — say so instead of implying a human withdrew.
    if (!(waitMs > 0)) return CONSENT_EXPIRED;
    timeout = AbortSignal.timeout(waitMs);
    signal = exec.signal ? AbortSignal.any([exec.signal, timeout]) : timeout;
    // Do not redirect to another session or ask an unscoped provider.
    const response = await service.ask({ agent, signal, questions: [{
      id: PANEL_SURVEY_ID,
      header: "等待你在审批面板处理",
      question: "请先在本会话的「审批」标签处理待审批事项，再回到这里回复。",
      detail: `待审批编号：${ticket.id}。问卷回复本身不会批准工具调用。`,
      options: [{ label: PANEL_ACKNOWLEDGE }, { label: PANEL_STOP }],
    }] });
    // Check the timeout first: `signal` is a fused signal, and its `aborted`
    // alone cannot tell the caller's withdrawal from our own wait budget.
    if (timeout.aborted || timedOutAbort(exec.signal)) return CONSENT_TIMED_OUT;
    if (signal.aborted) return "cancelled";
    const answer = response?.answers?.find((item) => item?.id === PANEL_SURVEY_ID);
    return answer?.selected?.length === 1 && answer.selected[0] === PANEL_ACKNOWLEDGE ? "acknowledged" : "stopped";
  } catch {
    if (timeout?.aborted || timedOutAbort(exec.signal)) return CONSENT_TIMED_OUT;
    return exec.signal?.aborted ? "cancelled" : "unavailable";
  }
}
