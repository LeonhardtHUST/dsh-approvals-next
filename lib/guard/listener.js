import { isAbsolute } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { buildTrustedContext, guardService } from "./context.js";
import { classifyToolEffect } from "./effects.js";
import { evaluateMandatoryPolicy, mandatoryApprovalDecision } from "./policy.js";
import { GUARD_QUESTIONS_VERSION, guardQuestions, parseModelAdvisory, decideModelAdvisory } from "./advisory.js";
import { createGuardAudit, hashSummary, joinHostOutcome } from "./audit.js";
import { exitPathOf } from "./exit-path-trace.js";
import { createAllowlistGrantValidator, createBoundedDestructiveValidator, createMandatoryApprovalValidator, createMandatoryDenyValidator, createOutsideWorkspaceValidator, createSafeLocalSandboxValidator, createVerifiedLocalValidator } from "./unified-validator.js";

/**
 * Checks that an allowlist hit is actually executable right now.
 *
 * These are the same predicates the branch below already enforced inline; folding
 * them into one validator keeps a single decision point without changing which
 * calls are delegated and which are refused. The validator is fail-closed, so a
 * malformed check set can only turn a would-be delegate into the existing deny.
 */
const allowlistGrantChecks = createAllowlistGrantValidator();
/**
 * The other two early-delegate exits keep their predicates in the unified
 * validator as well; the call sites below pass the raw operands and decide on
 * `.ok`. Both predicates are pure conjunctions without side effects, so the
 * delegated set and the `reason` text are unchanged.
 */
const verifiedLocalChecks = createVerifiedLocalValidator();
const boundedDestructiveChecks = createBoundedDestructiveValidator();
/**
 * The last two early-delegate exits (`outside-workspace-defer-to-host`,
 * `safe-local-operation-host-sandbox`) follow the same shape: the call site
 * passes raw operands, the validator holds the whole conjunction.
 */
const outsideWorkspaceChecks = createOutsideWorkspaceValidator();
const safeLocalSandboxChecks = createSafeLocalSandboxValidator();
/**
 * The two mandatory-policy exits (`mandatory-deny`, `mandatory-approval`) keep
 * their gates here as well: the call sites pass `{ enforcingPolicy,
 * mandatoryStatus }` raw and only test `.ok`, so the `finish()` arguments
 * (the deny reason code and the approval decision) stay byte-for-byte the same.
 */
const mandatoryDenyChecks = createMandatoryDenyValidator();
const mandatoryApprovalChecks = createMandatoryApprovalValidator();
import { classifyWorkspaceTarget } from "../scope.js";
import { resolveTolerance, severityOf, toleranceCutoff } from "../tolerance.js";
import { redactGuardData, reviewWithFallback, GUARD_FALLBACKS } from "./fallback.js";
import { createDecisionResult } from "./decision-result.js";
import { formatCallerDenial } from "./caller-receipt.js";
import { nativeApprovalReasonCode } from "./explanation.js";
import { approvalDeniedMessage, guardOutcomeMessage, safeSoftReviewAskAction, toleranceAskAction } from "./messages.js";
import { createReviewDeadline, guardReviewBudget } from "./deadline.js";
import { reviewCacheIdentity, verdictMemoKey } from "./cache-identity.js";
import { prepareReviewArguments } from "./review-input.js";
import { requestConsent, timedOutAbort, consentTimeoutMs, CONSENT_TIMED_OUT } from "./consent.js";
import { allowlistSignature, isApprovalShell, standingAllowlistSignature } from "./session-allowlist.js";
import { buildModelReviewState, canMemoizeVerdict, createVerdictMemoEntry, idleEvaluation, interruptedReviewAction, reuseEvaluation, summarizeModelEvaluation } from "./pipeline.js";
import { buildModelAssessment } from "./consent-evidence.js";
import { consentTreeOrigin } from "./consent-panel.js";
import { enqueueConsentFeedback } from "./notices.js";

export function approvalOutcomeForCall(session, callId, toolName, afterSeq) {
  if (!Number.isFinite(afterSeq) || !callId || typeof session?.snapshotEvents !== "function") return "unknown";
  try {
    const events = session.snapshotEvents();
    const asked = events.filter((event) => event.type === "approval/asked" && event.seq > afterSeq && event.data?.callId === callId && event.data?.toolName === toolName).at(-1);
    if (typeof asked?.data?.id !== "string" || asked.data.id.length === 0) return "unknown";
    const decided = events.find((event) => event.type === "approval/decided" && event.seq > asked.seq && event.data?.id === asked.data.id);
    return ["allowed-once", "rejected", "cancelled", "unavailable"].includes(decided?.data?.outcome) ? decided.data.outcome : "unknown";
  } catch { return "unknown"; }
}

const numberOrNull = (value) => Number.isFinite(value) ? value : null;
const identityOrNull = (value) => typeof value === "string" && value ? redactGuardData(value).replace(/[\r\n\0]/g, " ").slice(0, 256) : null;
/**
 * 是否走「自动审查」：把软性询问交给回退审查者，而不是直接拒绝。
 *
 * 这里刻意**不**把 `approvalPolicy === "never"` 算进来：这个开关同时
 * 决定「模型失效 / 答案畸形 / 审查异常」是否走回退，而那条链路必须保持
 * fail-closed（失败不能变成一次放行）。never 下「模型给出有效意见但结论
 * 是 ask」的情况在下面的分支单独处理：safe 交宿主沙箱，其余交回退裁决。
 */
const automaticReview = (context, config) =>
  context?.permissionPreset === "auto"
  || config?.tolerance === "autonomous";

export function mountGuard(ctx, deps) {
  const { getConfig, reloadOwnConfig, effectivePointModes, client, toleranceCalibrator, digestRecent, logDecision, recordGuardDetail } = deps;
  const pending = new Map();

  const panelLifetime = new AbortController();
  /**
   * Sessions where the host approval backend answered `unknown` for a call it
   * was supposed to decide. From then on the plugin queue is the channel, while
   * a working host channel keeps its native `ask` card.
   */
  const hostApprovalMisses = new Map();
  const HOST_APPROVAL_MISS_LIMIT = 2;
  const mandatoryByToken = new Map();
  const panelGrants = new WeakMap();
  const canBindToken = (token) => (typeof token === "symbol" && Symbol.keyFor(token) === undefined) || (typeof token === "object" && token !== null);
  const panelEnabled = (config) => config.enabled && config.guardEnabled !== false && config.guardConsentSurvey !== false
    && config.guardConsentQueue !== false && config.guardPolicyMode !== "observe" && effectivePointModes(config).authorize === "enforce";
  /**
   * 短窗判定记忆（审计 P0-2）。
   *
   * 无审批通道时，同一 `(session, tool, argsHash)` 的裁决对措辞/上下文很
   * 敏感，重试常出现「先拒后放」。这里把同一调用在 120 秒内的首次结论
   * 复用到后续重试：同参数同会话得到同一个答案，代理不会因为换措辞而
   * 意外通过，也不会白烧一次模型调用。
   *
   * 只在 `approvalAvailable === false` 时启用：一旦有真人/审批通道，
   * 第二次调用可能带着新的批准，不能被旧结论覆盖。
   */
  const verdictMemo = new Map();
  const VERDICT_MEMO_MS = 120000;
  let auditWriteFailures = 0;
  /**
   * 全局 guard 注册：**每次授权判定都重新解析当前 tools 服务**，不能在
   * mount 时把服务实例一次抓死。
   *
   * 1.16.x 现场（send_message 误拒）：Cordis 里工具服务可能比本插件晚
   * 启动，mount 时 `ctx.get("tools")` 还是 undefined，旧实现因此永远不
   * 注册守卫；而跨树消息的放行证据恰恰是「本插件全局 enforce 注册已生效」，
   * 于是一条同树可接续消息被判成 `recipient-authority-unverified`，在
   * `approvalPolicy=never` 下被直接拒绝。
   *
   * 2. 插件或工具服务热重载后服务对象会换新，旧注册随旧 ctx 卸载；继续
   * 用 mount 时捕获的实例会给出过期的「已注册」证据。
   *
   * `tools.guard()` 的守卫在 `tools/pre-execute` 之后、dispatch 之前执行
   * （dsh-tools `pipeline.js` 的 prepare 阶段），所以在 listener 里补注册
   * 同样覆盖本次调用：首次可见、或对象换代，都重新注册同一份执行期守卫；
   * 换代后没有 `guard` 就注销旧注册。真的没有 tools 服务时仍保持未注册，
   * 消息判定按 fail-closed 走 `requires_approval`。
   */
  const resolveToolService = () => {
    try { return ctx.get?.("tools"); } catch { return undefined; }
  };

  const reasonForDeny = (config, fallbackReason, result, includeApproval = false) => config?.guardCallerReceipt === true
    ? formatCallerDenial(result, { includeApproval }) ?? fallbackReason : fallbackReason;
  // Bind the directory returned to the stock Shell tool itself, not just its
  // snapshot in prepare(). An actual ensure() may recover away from a removed
  // directory during dispatch. Async-local scope prevents leaking this guard
  // into concurrent calls by the same agent.
  const approvalDirectoryAccess = new AsyncLocalStorage();
  ctx.on("working-directory/access", async (request, next) => {
    const binding = approvalDirectoryAccess.getStore();
    if (!binding || binding.agent !== request.agent || request.path !== null) return next();
    const cwd = await next();
    binding.observed = true;
    if (binding.cwd !== undefined && binding.cwd !== cwd) {
      throw Object.assign(new Error("审批绑定的工作目录已改变，工具未执行 / Approved working directory changed; tool did not run"), {
        name: "DecisionEngineGuardError", code: "DECISION_ENGINE_REVIEW_CHANGED",
      });
    }
    return cwd;
  }, { prepend: true });
  ctx.on("tools/execute", (exec, next) => {
    const grant = panelGrants.get(exec.token);
    if (grant) {
      const valid = !grant.consumed && !panelLifetime.signal.aborted && !exec.signal?.aborted && performance.now() < grant.deadline && panelEnabled(getConfig())
        && grant.agent === exec.agent && grant.callId === exec.callId && grant.signature === allowlistSignature(exec, grant.cwd)
        && grant.standingSignature === standingAllowlistSignature(exec, grant.cwd)
        && (grant.cwd === undefined || currentApprovalCwd(exec) === grant.cwd)
        && consentTreeOrigin(ctx, exec.agent).rootSessionId === grant.rootSessionId;
      if (!valid) throw Object.assign(new Error("审批票据已失效，工具未执行 / Approval no longer valid; tool did not run"), {
        name: "DecisionEngineGuardError", code: "DECISION_ENGINE_REVIEW_CHANGED",
      });
      grant.consumed = true;
    }
    const cwd = grant?.cwd ?? mandatoryByToken.get(exec.token)?.approvalCwd;
    return cwd === undefined ? next() : approvalDirectoryAccess.run({ agent: exec.agent, cwd }, next);
  });
  const currentApprovalCwd = (exec) => {
    try { return guardService(ctx, exec.agent, "workingDirectory")?.get?.(exec.agent?.session); }
    catch { return undefined; }
  };
  const verifyApprovalCwd = async (exec) => {
    // Only stock bash/pwsh have the dispatch-time ensure() contract. An
    // unknown shell provider must rely on its native authorization instead.
    if (!["bash", "pwsh"].includes(exec.name) || !exec.agent?.session || exec.token === undefined || !ensureExecutionGuard()) return undefined;
    try {
      const binding = { agent: exec.agent, observed: false };
      const cwd = await approvalDirectoryAccess.run(binding, () => guardService(ctx, exec.agent, "workingDirectory")?.ensure?.(exec.agent, exec.signal));
      return binding.observed && typeof cwd === "string" && isAbsolute(cwd) && currentApprovalCwd(exec) === cwd ? cwd : undefined;
    } catch { return undefined; }
  };
  const executionGuard = (exec) => {
    const config = getConfig();
    if (!config.enabled || config.guardEnabled === false || config.guardPolicyMode === "observe" || effectivePointModes(config).authorize !== "enforce") return;
    const recorded = mandatoryByToken.get(exec.token);
    const denial = ({ code, reasonCode, oldReason, approvalOutcome, matched = false }) => {
      const audit = matched ? pending.get(exec.token) : undefined;
      const result = config.guardCallerReceipt === true ? createDecisionResult({
        phase: "execution_guard", identityMatched: matched, auditId: audit?.auditId,
        mode: { authorize: "enforce", policy: config.guardPolicyMode },
        baseAction: audit?.baseAction, returnedAction: "deny", candidateAction: "deny", source: "local_policy", reasonCode,
        host: approvalOutcome !== undefined ? { approval: { status: approvalOutcome, evidence: "matched_host_event" } } : undefined,
      }) : null;
      return { reason: reasonForDeny(config, oldReason, result, true), info: {
        name: "DecisionEngineGuardError", code, ...(approvalOutcome === undefined ? {} : { approvalOutcome }),
      } };
    };
    if (recorded && (recorded.argsHash === "unknown" || recorded.argsHash !== hashSummary(exec.arguments).sha256 || recorded.toolName !== exec.name || recorded.callId !== exec.callId || recorded.sessionId !== exec.agent?.session?.id)) {
      return denial({ code: "DECISION_ENGINE_REVIEW_CHANGED", reasonCode: "execution-review-changed", oldReason: "审查后的工具参数或调用身份发生变化，已阻止执行" });
    }
    if (recorded?.approvalCwd !== undefined && currentApprovalCwd(exec) !== recorded.approvalCwd) {
      return denial({ code: "DECISION_ENGINE_REVIEW_CHANGED", reasonCode: "execution-review-changed", oldReason: "审批绑定的工作目录已改变，已阻止执行" });
    }
    // 审批结局分档（审计 2026-11-18）：拒绝、取消、通道不可用、无批准记录
    // 必须给模型不同的原因。旧文案一律写成「需要本次用户批准」，模型无法
    // 判断是用户明确拒绝还是审批没接通，容易反复重试同一次调用。
    // 判定口径不变：只有同一次调用的 `allowed-once` 放行；这里只改文案与
    // 稳定字段 `approvalOutcome`，错误码仍为 DECISION_ENGINE_MANDATORY_DENY。
    // A decision that already handed the call to the host ("delegate") is not a
    // missing approval: the operator's allowlist entry or a recorded consent
    // decided it. Only deny/cancel decisions, or a pending approval with no
    // grant, may block here.
    const decidedDelegate = recorded?.finalAction === "delegate";
    const approvalPending = !decidedDelegate && recorded?.status === "requires_approval" && recorded?.deferOutsideWorkspace !== true;
    const approvalOutcome = approvalPending
      ? approvalOutcomeForCall(exec.agent?.session, exec.callId, exec.name, recorded.approvalAfterSeq)
      : "unknown";
    if (recorded?.finalAction === "deny" || recorded?.finalAction === "cancel" || recorded?.status === "deny" || (approvalPending && approvalOutcome !== "allowed-once")) {
      const approvalSession = exec.agent?.session?.id;
      if (approvalPending && typeof approvalSession === "string") {
        if (approvalOutcome === "allowed-once") hostApprovalMisses.delete(approvalSession);
        else if (approvalOutcome === "unknown") hostApprovalMisses.set(approvalSession, (hostApprovalMisses.get(approvalSession) ?? 0) + 1);
        if (hostApprovalMisses.size > 256) hostApprovalMisses.delete(hostApprovalMisses.keys().next().value);
      }
      const denied = approvalDeniedMessage(approvalOutcome);
      return denial({ code: "DECISION_ENGINE_MANDATORY_DENY", reasonCode: nativeApprovalReasonCode(denied.outcome), oldReason: denied.reason, approvalOutcome: denied.outcome, matched: Boolean(recorded) });
    }
    if (!recorded && classifyToolEffect({ toolName: exec.name, args: exec.arguments }).highImpact !== false) {
      return denial({ code: "DECISION_ENGINE_MISSING_REVIEW", reasonCode: "execution-missing-review", oldReason: "此调用尚未经过完整审查，已阻止执行" });
    }
  };
  let guardedService;
  let guardRegistered = false;
  let disposeExecutionGuard;
  /** 把执行期守卫对齐到当前 tools 服务，返回本次调用能否把它算作已注册。 */
  const ensureExecutionGuard = () => {
    const current = resolveToolService();
    if (current !== guardedService) {
      try { disposeExecutionGuard?.(); } catch { /* 旧服务可能已卸载 */ }
      disposeExecutionGuard = undefined;
      guardedService = current;
      guardRegistered = false;
    }
    if (guardRegistered) return true;
    if (typeof current?.guard !== "function") return false;
    try {
      const dispose = current.guard(executionGuard);
      if (typeof dispose === "function") disposeExecutionGuard = dispose;
      guardRegistered = true;
    } catch {
      // 注册失败不能谎报已生效：这次仍按未注册的 fail-closed 判定，
      // 下次调用再试（服务可能还没准备好）。
      guardRegistered = false;
    }
    return guardRegistered;
  };
  ensureExecutionGuard();
  ctx.effect?.(() => () => {
    // End this generation’s panel waits without aborting the host caller.
    panelLifetime.abort();
    deps.consentQueue?.dispose?.();
    try { disposeExecutionGuard?.(); } catch { /* 卸载时服务可能已释放 */ }
  });
  // The host mints an execution token before pre-execute and keeps it through
  // tools/result. For legacy token-less hosts, accept only the same exec object.
  const keyOf = (exec) => exec.token ?? exec;
  const emit = async (audit) => {
    try {
      const persisted = await logDecision({ ts: new Date().toISOString(), point: "authorize", tag: "guard", action: audit.pluginReturnedAction, ...(typeof audit.exitPath === "string" ? { exitPath: audit.exitPath } : {}), ...(audit.usageAccounting ? { usageAccounting: audit.usageAccounting, logicalDecisionId: audit.logicalDecisionId, requestRefs: audit.requestRefs } : {}), provider: audit.judge?.provider ?? "", model: audit.judge?.model ?? "", audit, auditWriteFailures });
      if (persisted === false) { auditWriteFailures += 1; ctx.logger?.warn?.("decision-engine: guard audit persistence failed"); }
    } catch { auditWriteFailures += 1; ctx.logger?.warn?.("decision-engine: guard audit persistence failed"); }
  };
  /**
   * MCP tools can refuse a write with their own confirmation contract (for
   * example `CONFIRM_REQUIRED` from the EasyEDA bridge). That is not an
   * approval decision, and re-sending the identical arguments just loops. The
   * plugin only states the contract; it never confirms a write on its own.
   */
  const confirmRequired = (result) => {
    if (result?.error?.info?.code === "CONFIRM_REQUIRED") return true;
    for (const block of result?.content ?? []) {
      if (block?.type !== "text" || typeof block.text !== "string" || block.text.length > 4096) continue;
      try {
        const payload = JSON.parse(block.text);
        if (payload?.error === "CONFIRM_REQUIRED" || payload?.code === "CONFIRM_REQUIRED") return true;
      } catch { /* free-form output must not trigger a confirmation instruction */ }
    }
    return false;
  };
  const confirmNotified = new Map();
  const CONFIRM_NOTICE_MS = 120000;

  ctx.on("tools/result", (exec, result) => {
    const key = keyOf(exec);
    try {
      const session = exec.agent?.session;
      const config = getConfig();
      if (config?.guardConfirmGuidance !== false && session?.id && result?.isError === true && confirmRequired(result)) {
        const noticeKey = `${session.id}\u0000${exec.name}\u0000${hashSummary(exec.arguments).sha256}`;
        const last = confirmNotified.get(noticeKey);
        if (last === undefined || Date.now() - last > CONFIRM_NOTICE_MS) {
          if (deps.notifyConfirmRequired?.(exec.agent, { tool: exec.name, callId: exec.callId }) !== false) {
            confirmNotified.set(noticeKey, Date.now());
            if (confirmNotified.size > 512) confirmNotified.delete(confirmNotified.keys().next().value);
          }
        }
      }
    } catch { /* guidance is best effort */ }
    const audit = pending.get(key);
    const session = exec.agent?.session;
    const reviewed = mandatoryByToken.get(exec.token);
    const reviewedMatch = reviewed && reviewed.callId === exec.callId
      && reviewed.sessionId === session?.id && reviewed.toolName === exec.name;
    // Release completed execution state even if it has no auditable session (e.g. agentless calls).
    if (reviewedMatch) mandatoryByToken.delete(exec.token);
    if (!audit || audit.call_id !== exec.callId || audit.session_id !== session?.id || audit.tool_name !== exec.name) return;
    pending.delete(key);
    const argsHash = hashSummary(exec.arguments).sha256;
    if (argsHash === "unknown" || audit.args_summary.sha256 !== argsHash) return;
    // This observer reports execution/approval evidence, not a general host authorization verdict.
    const approvalOutcome = approvalOutcomeForCall(session, exec.callId, exec.name, reviewedMatch ? reviewed.approvalAfterSeq : undefined);
    void emit(joinHostOutcome(audit, { callId: exec.callId, sessionId: session.id, result, approvalOutcome, identityMatched: true }));
  });

  const listener = async (exec, next) => {
    const session = exec.agent?.session;
    let context;
    let effect;
    let mandatory;
    let result;
    let advisory;
    let baseAction;
    let tolerated;
    let fallback;
    let state = { tool: exec.name, argsSummary: hashSummary(exec.arguments) };
    let argumentEvidence;
    let decisionUsage;
    let questions;
    let pointMode = "off";
    let config;
    let primary = idleEvaluation();
    let secondary = idleEvaluation();
    let decisionSource = "local_policy";
    let deadline;
    let grantedCwd;
    let approvalCwdPromise;
    const bindApprovalCwd = () => approvalCwdPromise ??= verifyApprovalCwd(exec);
    const shellApproval = isApprovalShell(exec.name);
    // Both the session header and actor-scoped Host identity can identify a child.
    const isChildCaller = () => session?.header?.origin === "subagent" || consentTreeOrigin(ctx, exec.agent).rootSessionId !== undefined;
    const interruptedAction = () => interruptedReviewAction({ aborted: exec.signal?.aborted, mandatory });

    const runFallback = async () => {
      const started = Date.now();
      let llm;
      const serviceSources = {};
      llm = guardService(ctx, exec.agent, "llm", serviceSources);
      fallback = await reviewWithFallback({ config, context, mandatory: config.guardPolicyMode === "observe" ? undefined : mandatory, state, argumentEvidence, advisory, session, llm, signal: deadline?.signal ?? exec.signal, deadline, decisionUsage });
      if (exec.signal?.aborted || deadline?.timedOut || fallback.reason === "review-timeout") fallback = { ...fallback, ...interruptedAction(), review: undefined };
      decisionSource = ["allow", "deny"].includes(fallback.fallback) ? "fallback_policy" : "fallback_model";
      // `failure` 是回退链路已经失败、但没有走到模型文本的结构化证据：例如
      // 路由/能力预检在发请求前就判定不兼容（stage=selection）。只看 reason
      // 会把这种「已经试过且失败」误记成 completed；只要 failure 存在就是
      // failed。完全没有发起回退（policy=allow/deny）仍是 not_requested。
      const fallbackFailed = fallback.failure !== undefined
        || ["fallback-review-failed", "review-timeout"].includes(fallback.reason)
        || fallback.kind === "cancel";
      secondary = {
        status: fallback.selection !== undefined || fallback.failure !== undefined
          ? (fallbackFailed ? "failed" : "completed")
          : "not_requested",
        provider: identityOrNull(fallback.selection?.provider), model: identityOrNull(fallback.selection?.model),
        latencyMs: fallback.selection ? Date.now() - started : null, reason: fallback.reason, serviceScope: serviceSources.llm ?? "unavailable",
        ...(fallback.failure ? { failure: fallback.failure } : {}),
      };
      return fallback;
    };

    const finish = async (rawAction, degradedReason, initialConsent = "not_requested", priorPanelAudit) => {
      let rawActionWithConsent = rawAction;
      let consent = initialConsent;
      let consentDetail;
      let childPanel = false;
      let livePanel = false;
      /**
       * 面板路径已经拿到一个确定的人类决定（批准/拒绝）。此时不能再退回宿主
       * 问卷——那会二次询问，而且会把已经批准的决定降级成候选。
       */
      let panelSettled = false;
      // A policy-only denial may still be authorized by the human: ask through
      // the host's user-questions UI, which the model cannot type into.
      const rawCode = rawActionWithConsent.reasonCode ?? rawActionWithConsent.reason;
      // Any call that needs a human answer goes through the plugin's own card
      // first: a policy denial (no native channel) or an ask (native channel may
      // be missing, unknown, or unrenderable). The host card stays the fallback.
      // The user is the final authority: a model's denial can be escalated to
      // them once, except for hard host constraints and transport failures.
      const MODEL_DENIALS = new Set(["fallback-model-deny", "model-material-risk", "model-injection-suspect", "model-irreversible-unrelated", "tolerance-deny"]);
      const modelDenial = rawActionWithConsent.kind === "deny" && config?.guardConsentEscalation !== false
        && MODEL_DENIALS.has(rawCode) && ["primary_model", "fallback_model"].includes(decisionSource);
      const needsHuman = rawActionWithConsent.kind === "ask" || modelDenial
        || (rawActionWithConsent.kind === "deny" && ["approval-policy-never", "approval-channel-unavailable"].includes(rawCode) && mandatory?.status === "requires_approval");
      const useConsent = needsHuman && config?.guardConsentSurvey !== false && pointMode === "enforce" && config?.guardPolicyMode !== "observe";
      const approvalCwd = useConsent && shellApproval ? await bindApprovalCwd() : undefined;
      if (useConsent && (!shellApproval || (approvalCwd !== undefined && currentApprovalCwd(exec) === approvalCwd))) {
        const timeoutMs = consentTimeoutMs(config?.guardConsentTimeoutSeconds);
        // The plugin queue is the primary channel: the host cancels questions
        // attached to a call it already failed, and its own approval backend may
        // report `unknown`. Queue first, ask the host only if the queue is off.
        const queueUsable = typeof deps.consentQueue?.open === "function" && config?.guardConsentQueue !== false;
        if (queueUsable && (context?.approvalAvailable === false || (hostApprovalMisses.get(session?.id) ?? 0) >= HOST_APPROVAL_MISS_LIMIT)) {
          const signature = allowlistSignature(exec, approvalCwd);
          const origin = consentTreeOrigin(ctx, exec.agent);
          const signal = exec.signal ? AbortSignal.any([exec.signal, panelLifetime.signal]) : panelLifetime.signal;
          const standingSignature = standingAllowlistSignature(exec, approvalCwd);
          const command = typeof exec.arguments?.command === "string" ? exec.arguments.command : undefined;
          const workdirPreview = shellApproval && typeof exec.arguments?.workdir === "string" ? JSON.stringify(exec.arguments.workdir) : undefined;
          // Structured, bounded model evidence for the panel card. The raw
          // advisory answers / review body stay in the audit; the card gets only
          // the readable projection (no raw model text, no route internals).
          const modelAssessment = buildModelAssessment({ advisory, review: fallback?.review, primary, secondary });
          // Do not stamp an unverified child as an ordinary root caller.
          const unverifiedChild = session?.header?.origin === "subagent" && origin.rootSessionId === undefined;
          const queued = unverifiedChild || !canBindToken(exec.token) || !ensureExecutionGuard() ? undefined : deps.consentQueue.open({
            sessionId: session?.id, ...origin, tool: exec.name, signature: standingSignature === null ? null : signature,
            label: command ?? exec.name,
            reason: rawCode,
            argsPreview: (() => { try { return JSON.stringify(exec.arguments ?? {}).slice(0, 400); } catch { return ""; } })(),
            summary: deps.summarizeCall?.(exec.name, exec.arguments) ?? exec.name,
            explanation: typeof fallback?.review?.rationale?.text === "string" ? fallback.review.rationale.text : undefined,
            ...(modelAssessment === undefined ? {} : { modelAssessment }),
            environment: {
              cwd: approvalCwd ?? context?.workspaceRoots?.[0] ?? session?.header?.cwd ?? "unknown",
              sandbox: context?.sandboxMode ?? "unknown",
              ...(workdirPreview === undefined ? {} : { requestedWorkdir: workdirPreview.length > 500 ? `${workdirPreview.slice(0, 500)}…` : workdirPreview }),
              ...(shellApproval && exec.arguments?.run_in_background === true ? { background: true } : {}),
            },
            shell: deps.detectShell?.(exec.name, command),
            code: command ?? (() => { try { return JSON.stringify(exec.arguments ?? {}, null, 2); } catch { return undefined; } })(),
            codeKind: command === undefined ? "json" : "command",
          }, { signal, timeoutMs });
          livePanel = queued !== undefined;
          childPanel = queued?.rootSessionId !== undefined;
          // 票据已生成、调用即将挂起——这是「有人需要去看一眼」的唯一时刻。
          // 旁路：通知失败不改变审批语义，也绝不因此放行。
          if (queued !== undefined) {
            try {
              deps.notifyApprovalPending?.(exec.agent, { tool: exec.name, requestId: queued.id });
            } catch { /* notification is best effort */ }
          }
          panelSettled = true;
          deadline?.dispose();
          const result = queued === undefined
            ? { status: signal.aborted ? (timedOutAbort(signal) ? CONSENT_TIMED_OUT : "cancelled") : "unavailable" }
            : await queued.settled;
          consentDetail = queued?.id;
          try {
            deps.consentDiagnostics?.({ ts: new Date().toISOString(), event: "panel-settled", sessionId: session?.id, requestId: queued?.id, status: result.status, action: result.action });
          } catch { /* diagnostics are best effort */ }
          const feedbackStatus = result.action === "return" ? "returned-for-edit" : result.action === "reject" ? "rejected" : "approved";
          if (result.feedback !== undefined && !enqueueConsentFeedback(exec, result.feedback, feedbackStatus)) {
            consent = "feedback-unavailable";
            rawActionWithConsent = { kind: "deny", reason: "plugin-consent-feedback-unavailable" };
          } else if (result.action === "return") {
            consent = feedbackStatus;
            rawActionWithConsent = { kind: "deny", reason: "plugin-consent-returned-for-edit" };
          } else if (result.action === "reject") {
            consent = "rejected";
            rawActionWithConsent = { kind: "deny", reason: "plugin-survey-rejected" };
          } else if (result.status === CONSENT_TIMED_OUT || timedOutAbort(exec.signal)) {
            consent = CONSENT_TIMED_OUT;
            rawActionWithConsent = { kind: "deny", reason: "approval-wait-timeout" };
          } else if (result.status === "cancelled" || signal.aborted) {
            consent = "cancelled";
            rawActionWithConsent = { kind: "deny", reason: "review-cancelled" };
          } else if (result.action === "approve" || result.action === "always") {
            // The approval is scoped to this suspended call, with no shared retry
            // grant. Recheck its arguments, working directory and current mode.
            const cwdMatches = !shellApproval || await verifyApprovalCwd(exec) === approvalCwd;
            const current = getConfig();
            const remainingMs = queued.remainingMs();
            const stillValid = panelEnabled(current) && canBindToken(exec.token) && ensureExecutionGuard()
              && remainingMs > 0 && cwdMatches && !signal.aborted
              && (result.action !== "always" || !childPanel)
              && consentTreeOrigin(ctx, exec.agent).rootSessionId === queued.rootSessionId
              && (childPanel || !isChildCaller())
              && allowlistSignature(exec, approvalCwd) === signature && standingAllowlistSignature(exec, approvalCwd) === standingSignature
              && (!shellApproval || currentApprovalCwd(exec) === approvalCwd);
            if (stillValid) {
              grantedCwd = approvalCwd;
              panelGrants.set(exec.token, { agent: exec.agent, callId: exec.callId, signature, standingSignature, cwd: approvalCwd, rootSessionId: queued.rootSessionId, deadline: performance.now() + Math.min(remainingMs, 5000), consumed: false });
              consent = result.action === "always" ? "always" : "approved";
              if (result.action === "always" && !childPanel && current.guardSessionAllowlist !== false && standingSignature !== null) {
                try { await deps.allowlist?.add?.({ sessionId: queued.sessionId, signature: standingSignature, tool: queued.tool, label: queued.label }); }
                catch { ctx.logger?.warn?.("decision-engine: unable to save panel standing rule"); }
              }
              rawActionWithConsent = signal.aborted
                ? { kind: "deny", reason: "review-cancelled" }
                : { kind: "delegate", reason: "plugin-survey-approved", reasonCode: "plugin-survey-approved" };
            } else {
              consent = "unavailable";
              rawActionWithConsent = { kind: "deny", reason: "plugin-approval-grant-unavailable" };
            }
          } else {
            consent = "unavailable";
            rawActionWithConsent = { kind: "deny", reason: "plugin-consent-queue-unavailable" };
          }
        }
        if (!panelSettled && !isChildCaller()) {
          const raw = await requestConsent({ ctx, exec, mandatory, reason: rawCode, timeoutMs, executionCwd: approvalCwd,
            onFeedback: (text, status) => enqueueConsentFeedback(exec, text, status),
            onResult: (status, detail) => deps.consentDiagnostics?.({
            ts: new Date().toISOString(), tool: exec.name, sessionId: session?.id,
            policy: context?.approvalPolicy, available: context?.approvalAvailable,
            mandatory: mandatory?.status, reason: rawCode, status, detail,
          }) });
          // `unavailable:<code>` carries the reason the card could not be shown.
          const [status, detail] = String(raw).split(":");
          consent = status;
          if (consent === "approved" || consent === "always") {
            const cwdMatches = !shellApproval || await verifyApprovalCwd(exec) === approvalCwd;
            if (exec.signal?.aborted) consent = "cancelled";
            else if (!cwdMatches || isChildCaller()) {
              consent = "unavailable";
              rawActionWithConsent = { kind: "deny", reason: "plugin-approval-grant-unavailable" };
            } else grantedCwd = approvalCwd;
          }
          if (detail !== undefined) consentDetail = detail;
          if (consent === "always" && config.guardSessionAllowlist !== false && !isChildCaller() && typeof deps.allowlist?.add === "function") {
            // This standing decision binds the exact arguments and, for
            // shell tools, the verified directory. Chat context is not a key.
            await deps.allowlist.add({ sessionId: session?.id, exec, executionCwd: approvalCwd });
          }
          if (consent === "approved" || consent === "always") {
            rawActionWithConsent = { kind: "delegate", reason: "plugin-survey-approved", reasonCode: "plugin-survey-approved" };
            // A direct one-time answer belongs only to this still-live call.
          }
          else if (consent === "rejected") rawActionWithConsent = { kind: "deny", reason: "plugin-survey-rejected" };
          else if (consent === "returned-for-edit") rawActionWithConsent = { kind: "deny", reason: "plugin-consent-returned-for-edit" };
          else if (consent === "feedback-unavailable") rawActionWithConsent = { kind: "deny", reason: "plugin-consent-feedback-unavailable" };
          else if (consent === "cancelled") rawActionWithConsent = { kind: "deny", reason: "review-cancelled" };
          else if (consent === CONSENT_TIMED_OUT) rawActionWithConsent = { kind: "deny", reason: "approval-wait-timeout" };
          // An unavailable plugin card does not replace the host's native ask.
        }
      }
      deadline?.dispose();
      const rawActionFinal = rawActionWithConsent;
      const action = rawActionFinal.reasonCode === "review-timeout"
        ? { ...rawActionFinal, reason: "审查总时间预算已耗尽；未授予额外权限", humanReason: "Review timed out; no additional permission was granted" }
        : guardOutcomeMessage(rawActionFinal, mandatory);
      const observing = pointMode !== "enforce";
      const pluginReturnedAction = observing || action.kind === "delegate" ? "defer_to_host" : action.kind;
      const reviewed = mandatoryByToken.get(exec.token);
      if (reviewed && !observing) mandatoryByToken.set(exec.token, { ...reviewed, finalAction: action.kind, approvalCwd: grantedCwd });
      const { requested, modelEvaluation, judge, latencyMs } = summarizeModelEvaluation(primary, secondary);
      // 强制约束的原始原因（destructive / write-outside / recipient-authority …）
      // 独立于审批可用性原因落进审计与分数：never 只说明「没走审批」，不是
      // 「为什么该拦」。兼容旧路径时再从 mandatory.reasonCodes 兜底一次。
      const policyBlockReason = action.policyBlockReason
        ?? (["approval-policy-never", "approval-channel-unavailable"].includes(action.reasonCode) ? mandatory?.reasonCodes?.[0] : undefined);
      const review = secondary.status === "not_requested" ? null : {
        ...(secondary.status !== "failed" ? fallback?.review : {}),
        status: secondary.status,
        protocol: fallback?.protocol,
        verdict: !fallback?.failure && fallback?.reason === "fallback-model-deny" ? "deny"
          : !fallback?.failure && fallback?.reason === "fallback-model-allow" ? "allow" : null,
        ...(secondary.failure ? { failure: secondary.failure } : {}),
      };
      const audit = createGuardAudit({
        callId: exec.callId, sessionId: session?.id, toolName: exec.name, args: exec.arguments, questions: questions ?? {},
        time: new Date().toISOString(), context, effect, mandatory, advisory, modelEvaluation, decisionSource,
        ...(consentDetail === undefined ? {} : { consentError: consentDetail }),
        resultEvidence: { mode: { authorize: pointMode, policy: config?.guardPolicyMode }, candidateAction: action.kind, review },
        reasonCode: action.reasonCode, policyBlockReason, reused: action.reused === true,
        cacheStatus: action.reused === true ? "hit" : primary.status === "cache_hit" ? "hit" : primary.status === "not_requested" ? "not_requested" : "miss",
        baseAction: baseAction?.kind ?? action.kind, tolerance: tolerated, pluginReturnedAction,
        degradedReason: degradedReason ?? null, model: judge.model,
        questionsVersion: questions ? GUARD_QUESTIONS_VERSION : "not_requested",
      });
      const usage = decisionUsage?.snapshot();
      const childDispatch = childPanel && action.kind === "delegate" ? { childDispatch: "pending-host" }
        : priorPanelAudit === undefined ? {} : {
          ...(priorPanelAudit.childPanel ? { childDispatch: "aborted-before-host" } : {}),
          supersedesAuditId: priorPanelAudit.id,
        };
      // Audit-only annotation: which registered early exit produced this action.
      // It never changes the action; unknown reasons stay unannotated.
      const exitPath = exitPathOf(action.reasonCode ?? action.reason, action.kind);
      const trace = { ...audit, ...usage, ...childDispatch, judge, ...(exitPath === null ? {} : { exitPath }), ...(consent === "not_requested" ? {} : { consent }), modelEvaluation, decisionSource, reasonCode: action.reasonCode, humanReason: action.humanReason ?? action.reason, reused: action.reused === true, callId: exec.callId ?? "unknown", sessionId: session?.id ?? "unknown", pluginReturnedAction, baseAction: baseAction?.kind ?? action.kind, tolerance: { ...audit.tolerance, level: config?.tolerance ?? "default" }, fallback: fallback ?? null, degradedReason: degradedReason ?? null };
      if (typeof exec.callId === "string" && exec.callId && typeof session?.id === "string" && session.id) {
        pending.set(keyOf(exec), trace);
        if (pending.size > 2048) pending.delete(pending.keys().next().value);
      }
      await emit(trace);
      if (result?.statsFacts !== undefined || usage?.requestRefs.length > 0) {
        const facts = { point: "authorize", mode: pointMode, provider: judge.provider, model: judge.model, durationMs: latencyMs ?? 0, ...result?.statsFacts, ...usage };
        try { client.recordDecision({ facts, action: action.kind, detail: action.humanReason ?? action.reason, degraded: Boolean(degradedReason) }); }
        catch { ctx.logger?.warn?.("decision-engine: guard statistics unavailable"); }
      }
      const reviewMode = { automatic: automaticReview(context, config), permissionPreset: context?.permissionPreset ?? "unknown", approvalPolicy: context?.approvalPolicy ?? "unknown", approvalAvailable: context?.approvalAvailable ?? "unknown", sandboxMode: context?.sandboxMode ?? "unknown", serviceSources: context?.serviceSources ?? {} };
      const scores = {
        reviewMode,
        ...childDispatch,
        ...(audit.messageVerification ? { messageVerification: audit.messageVerification } : {}),
        risk_p: advisory?.risk?.confidence ?? null, raw_decision_confidence: advisory?.risk?.confidence ?? null,
        confidenceKind: advisory?.risk?.confidenceKind ?? "unavailable", p_high: advisory?.risk?.probabilities?.high ?? null,
        p_non_low: advisory?.risk?.probabilities ? advisory.risk.probabilities.high + advisory.risk.probabilities.medium : null,
        risk_severity: tolerated?.severity ?? null, calibrated_p_unsafe: null, mandatory: mandatory?.status ?? "unknown",
        tolerance: tolerated ?? null, decisionSource, reasonCode: action.reasonCode, policyBlockReason: policyBlockReason ?? "unknown", reused: action.reused === true, modelEvaluation,
      };
      const detailResult = requested.length ? {
        provider: judge.provider ?? "", model: judge.model ?? "", latencyMs,
        cached: judge === primary && primary.status === "cache_hit",
        inputTokens: judge === primary ? result?.inputTokens : undefined,
        outputTokens: judge === primary ? result?.outputTokens : undefined,
        answers: { summary: hashSummary(result?.answers ?? null), model_result: audit.model_result, modelEvaluation },
      } : undefined;
      try {
        recordGuardDetail({ session, pointMode, exec,
          state: { summary: hashSummary(state), contextVersion: context?.contextVersion ?? "unavailable", effect: effect?.kind ?? "unclassified", mandatory: mandatory?.status ?? "unknown", modelEvaluation, decisionSource },
          questions: { status: questions ? primary.status : "not_requested", summary: hashSummary(questions ?? {}), version: questions ? GUARD_QUESTIONS_VERSION : "not_requested" },
          result: detailResult, decisionResult: audit.decisionResult, action: action.kind, detail: action.humanReason ?? action.reason, degraded: Boolean(degradedReason), scores,
        });
      } catch { ctx.logger?.warn?.("decision-engine: guard detail persistence failed"); }
      // The candidate audit can be awaiting a sink while the guard unloads.
      // Reclassify once before handing control to the host; never use the old approval.
      if (!observing && action.kind === "delegate" && livePanel && (panelLifetime.signal.aborted || exec.signal?.aborted)) {
        grantedCwd = undefined;
        const disposed = panelLifetime.signal.aborted;
        const timedOut = !disposed && timedOutAbort(exec.signal);
        const panel = childPanel ? "child-panel" : "panel";
        return finish({ kind: "deny", reason: timedOut ? "approval-wait-timeout" : "review-cancelled" },
          `${panel}-${disposed ? "scope-disposed" : "caller-ended"}`, timedOut ? CONSENT_TIMED_OUT : "cancelled", { id: audit.auditId, childPanel });
      }
      if (observing || action.kind === "delegate") return next();
      if (action.kind === "cancel") return { kind: "cancel" };
      if (action.kind === "deny") {
        // 旧错误码原样保留；无效权限请求新增独立机器码，便于调用方区分
        // 「参数写错」和「权限策略拦截」。
        const code = action.reasonCode === "approval-policy-never" ? "DECISION_ENGINE_APPROVAL_DISABLED"
          : action.reasonCode === "approval-channel-unavailable" ? "DECISION_ENGINE_APPROVAL_UNAVAILABLE"
            : action.reasonCode === "invalid-sandbox-permission-request" ? "DECISION_ENGINE_INVALID_PERMISSION_REQUEST"
              : "DECISION_ENGINE_GUARD_DENY";
        return { kind: "deny", reason: reasonForDeny(config, action.reason, audit.decisionResult), info: { name: "DecisionEngineGuardError", code, reason: action.reasonCode } };
      }
      return { kind: "ask", reason: action.reason, ...(action.displayReason ? { displayReason: action.displayReason } : {}) };
    };

    try {
      await reloadOwnConfig();
      config = getConfig();
      if (!config.enabled || config.guardEnabled === false) return next();
      pointMode = effectivePointModes(config).authorize ?? "off";
      if (pointMode === "off") return next();
      decisionUsage = client.decisionUsage?.("authorize");
      if (exec.signal?.aborted) return finish({ kind: "cancel", reason: "review-cancelled" });
      // 注册证据必须在**本次调用**重新确认：冷启动晚服务、热重载换实例都
      // 走这里对齐；observe 不参与下游执行期拦截，因此也不宣称已注册。
      const downstreamPolicyEnforced = pointMode === "enforce" && config.guardPolicyMode !== "observe" && ensureExecutionGuard();
      context = await buildTrustedContext({ agent: exec.agent, ctx, exec, host: { downstreamPolicyEnforced } });
      const scope = classifyWorkspaceTarget({ tool: exec.name, args: exec.arguments, roots: context.workspaceRoots, cwd: context.cwd ?? session?.header?.cwd });
      effect = classifyToolEffect({ toolName: exec.name, args: exec.arguments, trustedContext: context, scope });
      mandatory = evaluateMandatoryPolicy({ context, effect });
      const enforcingPolicy = config.guardPolicyMode !== "observe";
      const deferOutsideWorkspace = config.guardDeferOutsideWorkspace !== false
        && enforcingPolicy
        && effect.kind === "write_workspace"
        && effect.known === true
        && mandatory.status !== "deny"
        && (effect.canonical === "outside" || scope.kind === "outside-workspace");
      state = { ...state, contextVersion: context.contextVersion, cwd: session?.header?.cwd ?? null, cwdSource: "session-header", workspaceRoots: context.workspaceRoots, effect: { kind: effect.kind, scope: scope.kind }, permissionContext: { mandatory: mandatory.status, approvalPolicy: context.approvalPolicy, sandboxMode: context.sandboxMode }, reasonCodes: mandatory.reasonCodes };
      if (exec.token !== undefined) {
        let approvalAfterSeq;
        try { approvalAfterSeq = session.snapshotEvents().reduce((last, event) => Number.isFinite(event.seq) ? Math.max(last, event.seq) : last, -1); } catch { approvalAfterSeq = undefined; }
        mandatoryByToken.set(exec.token, { ...mandatory, deferOutsideWorkspace, approvalAfterSeq, argsHash: hashSummary(exec.arguments).sha256, toolName: exec.name, callId: exec.callId, sessionId: session?.id });
        if (mandatoryByToken.size > 2048) mandatoryByToken.delete(mandatoryByToken.keys().next().value);
      }
      // Session allowlist: an explicit user decision for this exact tool+arguments.
      // Consulted before any model work and independent of review context, but
      // only for "needs approval" calls — a hard deny (host refused the tool,
      // malformed permission request) is never bypassed by it.
      if (config.guardSessionAllowlist !== false && enforcingPolicy && ["requires_approval", "unknown"].includes(mandatory.status)
        && typeof deps.allowlist?.match === "function"
        // An old install may have persisted standing grants for children. Do not
        // grandfather them into the execution-bound child approval flow.
        && !isChildCaller()) {
        const cwd = shellApproval ? await bindApprovalCwd() : undefined;
        if ((!shellApproval || cwd !== undefined) && await deps.allowlist.match(session?.id, exec, cwd) !== undefined) {
          if (exec.signal?.aborted) return finish(interruptedAction());
          // One decision point for the remaining grant predicates. Failing any of
          // them keeps the previous deny unchanged; the codes are audit-only.
          const grant = allowlistGrantChecks.validate({
            child: isChildCaller(),
            cwdStable: !shellApproval || currentApprovalCwd(exec) === cwd,
          });
          if (!grant.ok) return finish({ kind: "deny", reason: "plugin-approval-grant-unavailable" });
          grantedCwd = cwd;
          return finish({ kind: "delegate", reason: "session-allowlist-hit", reasonCode: "session-allowlist-hit" });
        }
      }
      // The upstream flag is already a boolean; the validator still demands the
      // explicit `true` so a non-boolean refactor can only refuse.
      if (outsideWorkspaceChecks.validate({ deferOutsideWorkspace }).ok) return finish({ kind: "delegate", reason: "outside-workspace-defer-to-host" });
      if (mandatoryDenyChecks.validate({ enforcingPolicy, mandatoryStatus: mandatory.status }).ok) return finish({ kind: "deny", reason: mandatory.reasonCodes[0] });
      if (mandatoryApprovalChecks.validate({ enforcingPolicy, mandatoryStatus: mandatory.status }).ok) return finish(mandatoryApprovalDecision(mandatory, context));
      /**
       * 有界本地删除交宿主（放宽「一刀切 mandatory」的唯一入口）。
       *
       * 走到这里说明 effects.js 的四维证据已经全部成立：单命令、单目标、零开关，
       * 宿主 fs 解析后目标在工作区或临时目录内（不是根、不是 `.git`），沙箱不是
       * 只读。任何一个维度缺失，前面 `requires_approval` / `deny` 分支已经返回。
       *
       * `approvalAvailable === false` 与工作区内写操作（`safe-local-operation-...`）
       * 保持同一口径：没有审批通道时，不再给这类已证明有界的删除一个确定性的
       * 硬拒绝；有审批通道时仍然先让模型复核，必要时由用户确认——删除比写入
       * 更难恢复，不能比写操作更宽松。kind 仍是 destructive，审计里
       * mandatory=safe、reasonCode=bounded-local-destructive-defer-to-host 可单独聚合。
       */
      if (boundedDestructiveChecks.validate({
        enforcingPolicy,
        pointMode,
        approvalAvailable: context?.approvalAvailable,
        mandatoryStatus: mandatory.status,
        effectKind: effect.kind,
        exemptionKind: effect.exemption?.kind,
      }).ok) {
        return finish({ kind: "delegate", reason: "bounded-local-destructive-defer-to-host" });
      }
      if (verifiedLocalChecks.validate({
        mandatoryStatus: mandatory.status,
        effectKind: effect.kind,
      }).ok) return finish({ kind: "delegate", reason: "verified-local-operation-defer-to-host" });
      /**
       * `never` 下的安全写不再问模型（2026-11-16 审计 P1-2）。
       *
       * 本地规则已经确认「工作区内 + 宿主沙箱执行」，模型在这种组合下只能
       * 给 ask/delegate；ask 会被下面的 never 分支改回 delegate，失败反而会
       * 走 `advisory-failed-unknown-effect` 把合法写拒掉。也就是说它既不能
       * 阻止、也不能批准，只剩成本和失败面（DEC-076 写的「直接 delegate」）。
       *
       * 三个限定缺一不可：
       *   - `approvalAvailable === false`：有审批通道时模型 ask 仍会弹卡；
       *   - `enforce` 且策略非 observe：观察模式需要模型意见做对照；
       *   - `write_workspace` + `canonical=inside`：真正的权限提升仍归为 privileged，
       *     走不到这里；宿主视为 no-op 的同级权限声明按普通写入继续判定。
       */
      if (safeLocalSandboxChecks.validate({
        pointMode,
        policyMode: config.guardPolicyMode,
        approvalAvailable: context.approvalAvailable,
        mandatoryStatus: mandatory.status,
        effectKind: effect.kind,
        canonical: effect.canonical,
      }).ok) return finish({ kind: "delegate", reason: "safe-local-operation-host-sandbox" });

      // 短窗判定记忆（见 verdictMemo 的说明）：同会话、同工具、同参数在
      // 120 秒内复用首次结论。放在本地快路径之后、模型调用之前——既省掉
      // 重复模型请求，也让「先拒后放」不再发生。
      const cacheIdentity = reviewCacheIdentity({ argsHash: state.argsSummary.sha256, contextVersion: context.contextVersion });
      const memoKey = context.approvalAvailable === false
        ? verdictMemoKey({ session, actorId: exec.agent?.id, tool: exec.name, identity: cacheIdentity, pointMode, config, primaryEpoch: client.memoCacheEpoch?.() }) : null;
      const memoized = memoKey === null ? undefined : verdictMemo.get(memoKey);
      if (memoized !== undefined && Date.now() - memoized.at <= VERDICT_MEMO_MS) {
        // 复用的是**归一化之后**的裁决与原始来源：不能只回填 kind/reason，
        // 否则 finish() 会把这次调用记成「本地规则、没调模型」（审计 11-16）。
        primary = reuseEvaluation(memoized.primary);
        secondary = reuseEvaluation(memoized.secondary);
        decisionSource = memoized.decisionSource;
        baseAction = memoized.baseAction === undefined ? baseAction : { kind: memoized.baseAction };
        fallback = memoized.fallback ?? null;
        return finish({ ...memoized.verdict, reused: true }, memoized.degradedReason);
      }

      argumentEvidence = prepareReviewArguments(exec.arguments, config);
      state = buildModelReviewState({ state, argumentEvidence, recent: digestRecent(session, config.recentMessages, config.recentMessageChars), context, config });
      questions = guardQuestions();
      deadline = createReviewDeadline({ timeoutMs: guardReviewBudget(config), signal: exec.signal });
      const primaryStarted = Date.now();
      try {
        result = await deadline.run((signal) => client.classify({ point: "authorize", tag: "guard", mode: config.mode, pointMode, tool: exec.name, state, questions, cacheIdentity, decisionUsage, signal }));
        advisory = result && !result.degraded ? parseModelAdvisory(result.answers) : undefined;
        primary = { status: advisory?.status === "valid" ? (result.cached ? "cache_hit" : "completed") : "failed", provider: identityOrNull(result?.provider), model: identityOrNull(result?.model), latencyMs: numberOrNull(result?.latencyMs) ?? Date.now() - primaryStarted, reason: result?.degraded ?? (advisory?.status === "valid" ? null : "answer-shape-mismatch"), validationErrors: advisory?.errors ?? [], metadataWarnings: advisory?.metadata?.warnings ?? [], probabilityStatus: advisory?.metadata?.probabilityStatus ?? "unavailable" };
      } catch {
        primary = { ...idleEvaluation(), status: "failed", latencyMs: Date.now() - primaryStarted, reason: deadline.timedOut ? "review-timeout" : "primary-review-exception" };
      }
      if (exec.signal?.aborted || deadline.timedOut) return finish(interruptedAction(), primary.reason);
      const degradedReason = primary.status === "failed" ? primary.reason : undefined;
      baseAction = advisory?.status === "valid" ? decideModelAdvisory(advisory, config) : { kind: "ask", reason: "advisory-unavailable" };
      const severity = advisory?.status === "valid" ? severityOf(advisory, { injectionFloorThreshold: config.guardInjectionAskThreshold }) : 1;
      if (advisory?.status === "valid") toleranceCalibrator.observe(result.provider ?? "", result.model, severity);
      const cutoffInfo = toleranceCutoff({ level: config.tolerance, calibrator: toleranceCalibrator, provider: result?.provider ?? "", model: result?.model });
      tolerated = resolveTolerance({ level: config.tolerance, legacyKind: baseAction.kind, severity, cutoff: cutoffInfo.cutoff, mandatory: enforcingPolicy ? mandatory : undefined, approvalAvailable: context.approvalAvailable });
      // 档位改变默认判断时，`reason` 必须是**稳定枚举**：此前直接把档位 note
      // （`tolerance=relaxed（严重度 0.680 ≥ 0.600…）`）当 reason，导致
      // reasonCode 出现 61 种中文长句，机器聚合被拆碎、英文界面显示中文。
      // note 保留进 humanReason，供人读与审计核对。
      let action = tolerated.kind === baseAction.kind
        ? baseAction
        : tolerated.kind === "ask"
          ? { kind: "ask", reason: "tolerance-ask", reasonCode: "tolerance-ask", humanReason: tolerated.note }
          : { kind: "delegate", reason: "tolerance-delegate", reasonCode: "tolerance-delegate", humanReason: tolerated.note };
      decisionSource = "primary_model";
      // 为什么「本地未知副作用」可以只凭主模型意见收尾（去掉冗余的第二次复核）：
      //
      // `mandatory=unknown` 只表示「本地静态规则无法判定这次调用的权限边界」，
      // 它本身**不是**「需要升级」。当 effect 只是 unknown（没有任何强制权限
      // 约束）、主模型给出了有效意见且结论是 delegate、档位也没把它升级成询问、
      // 而回退策略又只是「再叫一个模型复核一次」（session / model）时，再为
      // `mandatory=unknown` 单独跑一次回退，等于给每条无法静态判定的本地命令
      // 稳定加倍一次模型调用——正是用户报告的「决策模型定不了论就回退」。
      //
      // 刻意**不**豁免的三种情况：
      //   - 外网/MCP 副作用（`external_network`）：边界在宿主之外，第二次独立
      //     复核是刻意保留的安全余量，不是冗余；
      //   - `baseAction` / `action` 是 ask，或主模型失效：这是软性判断本身要问，
      //     与原逻辑一致；
      //   - 显式 `allow` / `deny` 回退策略：那是用户写下的政策裁决，不能被这条
      //     豁免绕过（`allow` 会放行、`deny` 会拦截，都不是「多跑一次模型」）。
      const fallbackPolicy = GUARD_FALLBACKS.includes(config.guardFallback) ? config.guardFallback : "session";
      const localUnknownDeferOnly = effect.kind === "unknown" && effect.known === false
        && advisory?.status === "valid" && baseAction.kind === "delegate" && tolerated.kind === "delegate"
        && ["session", "model"].includes(fallbackPolicy);
      const unresolved = mandatory.status === "unknown" && !localUnknownDeferOnly;
      if (automaticReview(context, config) && (unresolved || baseAction.kind === "ask" || action.kind === "ask" || primary.status === "failed")) {
        action = await runFallback();
      } else if (primary.status === "failed") {
        action = { kind: context.approvalAvailable === true ? "ask" : "deny", reason: "advisory-failed-unknown-effect" };
      } else if (action.kind === "ask" && context.approvalPolicy === "never") {
        /**
         * 审批通道不存在（DSH 的 `never` = 每个 ask 确定性 rejected）。
         *
         * 1.13.0 现场问题（审计 P0-1）：只有「软性 ask」才走回退，模型对
         * `mandatory=safe` 的工作区写给出 high/注入判断时被直接 deny——
         * 本地静态规则已经确认了边界，却让一条模型意见把合法写操作中止。
         *
         * 现在：
         *   - `mandatory=safe`：交宿主沙箱（本地规则已判定工作区内安全）；
         *   - 其它（unknown / 非 safe）：交给用户配置的回退审查者，
         *     由它做唯一裁决；模型不可用或回退失败仍然 fail-closed。
         *
         * 强制约束（requires_approval / deny）在更早的位置已经返回，
         * 不会被这里绕过。
         */
        action = mandatory.status === "safe"
          ? { kind: "delegate", reason: "safe-local-operation-host-sandbox" }
          : await runFallback();
      }
      /**
       * 安全操作 + 可用审批通道：回退模型的「软拒绝」转成宿主原生询问。
       *
       * 凌晨日志现场：`mandatory=safe` 的工作区内 edit 在 `approvalPolicy=ask`
       * 下被判 medium → 主模型 ask → 回退模型 deny → 整条调用直接 deny，而
       * 宿主明明有原生审批卡。`safe` 说明本地静态规则已确认工作区边界内的可逆
       * 操作；模型与回退的结论属于**软审查摩擦**，正确收尾是把判断交回宿主，
       * 而不是让插件的第二个模型替用户说不。
       *
       * 五个限定缺一不可（任何一个漏掉都是放宽危险路径）：
       *   - `mandatory.status === "safe"`：`requires_approval` / `deny` 在更早
       *     的位置已经返回；`unknown` / `external_network` 继续按回退结论
       *     fail-closed（边界在宿主之外，第二次复核的拒绝仍然有效）；
       *   - `approvalAvailable === true`：`never` 下没有审批通道，转 ask 只会
       *     变成一次静默拒绝，那条路在更早的分支已处理，语义不变；
       *   - `decisionSource === "fallback_model"`：显式 `allow` / `deny` 回退
       *     策略是用户写下的政策裁决（`fallback_policy`），不能被改写；
       *   - `fallback.kind === "deny"` + `action.kind === "deny"`：只改最终就是
       *     回退拒绝的那一次；档位/本地规则已经把结论改成放行时不动；
       *   - `fallback.reason === "fallback-model-deny"`：只改回退模型的**明确
       *     裁决**。回退失败、超时、路线缺失（`fallback-review-failed` /
       *     `review-timeout` / `fallback-model-unavailable`）仍然是 deny——
       *     失败不能因为「有审批通道」被洗成一次询问。
       */
      if (
        action.kind === "deny"
        && mandatory?.status === "safe"
        && context.approvalAvailable === true
        && decisionSource === "fallback_model"
        && fallback?.kind === "deny"
        && fallback.reason === "fallback-model-deny"
      ) {
        action = safeSoftReviewAskAction(action, fallback, baseAction);
        if (pointMode === "enforce" && enforcingPolicy && config.guardSessionAllowlist !== false && !isChildCaller() && typeof deps.allowlist?.match === "function") {
          const cwd = shellApproval ? await bindApprovalCwd() : undefined;
          let rule;
          if (!shellApproval || cwd !== undefined) {
            try { rule = await deps.allowlist.match(session?.id, exec, cwd, { standingOnly: true }); } catch { /* keep the soft approval prompt */ }
          }
          if (deadline?.timedOut || exec.signal?.aborted) return finish(interruptedAction());
          if (rule && !isChildCaller() && (!shellApproval || currentApprovalCwd(exec) === cwd)) {
            grantedCwd = cwd;
            return finish({ kind: "delegate", reason: "session-allowlist-hit", reasonCode: "session-allowlist-hit" });
          }
        }
      }
      // 档位把「默认放行」升级成「询问」时，`action.reason` 是档位 note（含
      // `severity=` 与阈值小数）——那是审计口径，不能当审批卡标题。这里换成
      // 固定双语文案；note 仍进 `humanReason` / 遥测 detail，事后核对仍能看出
      // 是哪一档、什么分数。放在回退之后：回退给出的裁决有自己的文案。
      if (tolerated.changed && action.kind === "ask" && action.reasonCode === undefined) action = toleranceAskAction(action);
      // 记录本次裁决，供 120 秒内的同调用重试复用（仅无审批通道时生效）。
      // 存的是**归一化之后**的裁决：reasonCode/文案由 guardOutcomeMessage 决定，
      // 来源由 decisionSource 与 primary/secondary 决定。存归一化之前的对象会
      // 让复用记录丢来源、把已知码写成 unclassified（2026-11-16 审计 P0-1）。
      let finalAction = action;
      if (memoKey !== null && canMemoizeVerdict({ action, primary, secondary, fallback, degradedReason })) {
        finalAction = action.reasonCode === "review-timeout" ? action : guardOutcomeMessage(action, mandatory);
        verdictMemo.set(memoKey, createVerdictMemoEntry({ at: Date.now(), verdict: finalAction, primary, secondary, decisionSource, baseAction, fallback, degradedReason }));
        if (verdictMemo.size > 512) verdictMemo.delete(verdictMemo.keys().next().value);
      }
      return finish(finalAction, degradedReason);
    } catch {
      ctx.logger?.warn?.("decision-engine: guard failed; explicit permission constraints remain protected");
      if (pointMode === "off") return next();
      if (exec.signal?.aborted || deadline?.timedOut) return finish(interruptedAction(), deadline?.timedOut ? "review-timeout" : "review-cancelled");
      if (["safe", "unknown"].includes(mandatory?.status) && automaticReview(context, config)) return finish(await runFallback(), "guard-exception");
      return finish({ kind: ["safe", "unknown"].includes(mandatory?.status) && context?.approvalAvailable === true ? "ask" : "deny", reason: "guard-exception" }, "guard-exception");
    } finally {
      deadline?.dispose();
    }
  };
  ctx.on("tools/pre-execute", listener);
  return listener;
}
