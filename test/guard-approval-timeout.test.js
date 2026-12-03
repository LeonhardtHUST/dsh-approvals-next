import assert from "node:assert/strict";
import test from "node:test";
import { CONSENT_APPROVE, CONSENT_EXPIRED, CONSENT_TIMED_OUT, PANEL_ACKNOWLEDGE, requestConsent, waitForPanelSurvey } from "../lib/guard/consent.js";
import { createConsentQueue } from "../lib/guard/consent-queue.js";
import { createAllowlistStore } from "../lib/guard/session-allowlist.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const destructiveCall = { command: "Remove-Item -Recurse fixture-only.txt" };

/** A host answerer that only settles when its question is aborted. */
const abortedAnswerer = (error = Object.assign(new Error("aborted"), { code: "ASK_ABORTED" })) => ({ signal }) => new Promise((_, reject) => {
  const fail = () => reject(error);
  if (signal.aborted) return fail();
  signal.addEventListener("abort", fail, { once: true });
});

/** A host answerer that ignores the abort signal and settles late. */
const lateAnswerer = (delayMs, response = { answers: [] }) => () => new Promise((resolve) => {
  setTimeout(() => resolve(response), delayMs);
});

const timedOutReason = () => {
  const reason = new Error("TOOL_TIMEOUT after 30ms");
  reason.name = "TimeoutReason";
  reason.code = "TOOL_TIMEOUT";
  reason.timeoutMs = 30;
  return reason;
};

const surveyExec = (signal = new AbortController().signal) => ({
  name: "pwsh",
  arguments: destructiveCall,
  agent: { session: { header: {} } },
  signal,
});

test("面板问卷等待预算用完返回超时，而不是取消", async () => {
  const ctx = { get: () => ({ ask: abortedAnswerer() }) };
  const started = Date.now();
  const result = await waitForPanelSurvey({ ctx, exec: surveyExec(), ticket: { id: "t-timeout", expiresAt: Date.now() + 40 } });
  assert.equal(result, CONSENT_TIMED_OUT);
  assert.ok(Date.now() - started < 2000, "must not fall through to the 120s default");
});

test("票据在等待开始前已过期返回过期，不再冒充取消", async () => {
  let asked = 0;
  const ctx = { get: () => ({ ask: () => { asked += 1; return Promise.resolve({ answers: [] }); } }) };
  const result = await waitForPanelSurvey({ ctx, exec: surveyExec(), ticket: { id: "t-expired", expiresAt: Date.now() - 1 } });
  assert.equal(result, CONSENT_EXPIRED);
  assert.equal(asked, 0, "an expired ticket must not open another question");
});

test("调用方中止仍是取消，不会被升级成超时", async () => {
  const controller = new AbortController();
  controller.abort();
  const ctx = { get: () => ({ ask: abortedAnswerer() }) };
  const result = await waitForPanelSurvey({ ctx, exec: surveyExec(controller.signal), ticket: { id: "t-cancel", expiresAt: Date.now() + 5000 } });
  assert.equal(result, "cancelled");
});

test("调用信号带超时原因时，面板等待返回超时而不是取消", async () => {
  const controller = new AbortController();
  controller.abort(timedOutReason());
  const ctx = { get: () => ({ ask: abortedAnswerer() }) };
  const result = await waitForPanelSurvey({ ctx, exec: surveyExec(controller.signal), ticket: { id: "t-signal-timeout", expiresAt: Date.now() + 5000 } });
  assert.equal(result, CONSENT_TIMED_OUT);
});

test("答案晚于预算返回时仍按超时处理，不把迟到答案当批准", async () => {
  const ctx = { get: () => ({ ask: lateAnswerer(120, { answers: [{ id: "decision-engine-panel-wait", selected: ["已在审批面板批准"] }] }) }) };
  const result = await waitForPanelSurvey({ ctx, exec: surveyExec(), ticket: { id: "t-late", expiresAt: Date.now() + 40 } });
  assert.equal(result, CONSENT_TIMED_OUT);
});

test("插件确认卡自己的计时器到期返回超时", async () => {
  let reported;
  const ctx = { get: () => ({ ask: abortedAnswerer() }) };
  const result = await requestConsent({
    ctx,
    exec: { name: "pwsh", arguments: destructiveCall, agent: { session: {} }, signal: new AbortController().signal },
    mandatory: { reasonCodes: ["destructive-operation-requires-approval"] },
    reason: "approval-policy-never",
    timeoutMs: 1000,
    onResult: (status) => { reported = status; },
  });
  assert.equal(result, CONSENT_TIMED_OUT);
  assert.equal(reported, CONSENT_TIMED_OUT);
});

test("确认卡答案晚于计时器返回时仍按超时处理", async () => {
  const ctx = { get: () => ({ ask: lateAnswerer(1200, { answers: [{ selected: ["批准本次调用"] }] }) }) };
  const result = await requestConsent({
    ctx,
    exec: { name: "pwsh", arguments: destructiveCall, agent: { session: {} }, signal: new AbortController().signal },
    mandatory: { reasonCodes: ["destructive-operation-requires-approval"] },
    reason: "approval-policy-never",
    timeoutMs: 1000,
  });
  assert.equal(result, CONSENT_TIMED_OUT);
});

test("面板等待超时的拦截给出超时文案、可重试回执，而不是审查已取消", async () => {
  // 只缩短等待预算；队列本身仍是真实实现之外的固定票据。
  const queue = {
    add: (entry) => ({ id: "q-timeout", ...entry, expiresAt: Date.now() + 250 }),
    list: () => [],
    take: () => undefined,
    size: () => 1,
  };
  const fixture = await createGuardFixture({
    approval: "never",
    consentQueue: queue,
    userQuestions: abortedAnswerer(),
  });
  try {
    const { decision } = await fixture.run("pwsh", destructiveCall);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "approval-wait-timeout");
    assert.match(decision.reason, /审批等待超时/);
    assert.doesNotMatch(decision.reason, /审查已取消|原生审批被取消/);
    assert.match(decision.reason, /这不是用户拒绝或取消/);
    const receipt = JSON.parse(decision.reason.split("DecisionReceiptV1: ")[1]);
    assert.equal(receipt.action, "deny");
    assert.equal(receipt.code, "approval-wait-timeout");
    assert.equal(receipt.next, "retry_once_to_request_approval");
    assert.equal(fixture.sideEffects, 0);
    assert.equal(fixture.records[0].audit.reasonCode, "approval-wait-timeout");
    assert.equal(fixture.records[0].audit.consent, CONSENT_TIMED_OUT, "audit must not claim the panel is still queued");
  } finally { await fixture.cleanup(); }
});

test("面板等待期间调用自身到期时，终局也是审批超时", async () => {
  const queue = {
    add: (entry) => ({ id: "q-signal-timeout", ...entry, expiresAt: Date.now() + 5000 }),
    list: () => [],
    take: () => undefined,
    size: () => 1,
  };
  const controller = new AbortController();
  const fixture = await createGuardFixture({
    approval: "never",
    consentQueue: queue,
    userQuestions: abortedAnswerer(),
    runSignal: controller.signal,
  });
  try {
    const pending = fixture.run("pwsh", destructiveCall);
    setTimeout(() => controller.abort(timedOutReason()), 30);
    const { decision } = await pending;
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "approval-wait-timeout");
    assert.match(decision.reason, /审批等待超时/);
    const receipt = JSON.parse(decision.reason.split("DecisionReceiptV1: ")[1]);
    assert.equal(receipt.code, "approval-wait-timeout");
    assert.equal(receipt.next, "retry_once_to_request_approval");
    assert.equal(fixture.sideEffects, 0);
    assert.equal(fixture.records[0].audit.consent, CONSENT_TIMED_OUT);
  } finally { await fixture.cleanup(); }
});

test("没有可识别超时原因的调用中止仍是取消，不会被升级成超时", async () => {
  const queue = {
    add: (entry) => ({ id: "q-cancel", ...entry, expiresAt: Date.now() + 5000 }),
    list: () => [],
    take: () => undefined,
    size: () => 1,
  };
  const controller = new AbortController();
  const fixture = await createGuardFixture({
    approval: "never",
    consentQueue: queue,
    userQuestions: abortedAnswerer(),
    runSignal: controller.signal,
  });
  try {
    const pending = fixture.run("pwsh", destructiveCall);
    setTimeout(() => controller.abort(new Error("turn cancelled")), 30);
    const { decision } = await pending;
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "review-cancelled");
    assert.match(decision.reason, /审查已取消/);
    assert.equal(fixture.records[0].audit.consent, "cancelled");
  } finally { await fixture.cleanup(); }
});

for (const channel of ["panel", "card"]) {
  test(`configured wait applies to ${channel}; an unchanged retry under never still goes through approval`, { timeout: 5000 }, async () => {
    const consentQueue = channel === "panel" ? createConsentQueue() : undefined;
    const allowlist = createAllowlistStore();
    let asks = 0;
    let approve = false;
    const fixture = await createGuardFixture({ approval: "never", config: { guardConsentTimeoutSeconds: 1 }, consentQueue, allowlist,
      userQuestions: async (request) => {
        asks += 1;
        if (!approve) return abortedAnswerer()(request);
        if (consentQueue) {
          const [ticket] = consentQueue.list(request.agent.session.id);
          const decided = consentQueue.take(ticket.id, "approve");
          await allowlist.add({ ...decided, oneShot: true });
        }
        return { answers: [{ id: request.questions[0].id, selected: [consentQueue ? PANEL_ACKNOWLEDGE : CONSENT_APPROVE] }] };
      },
    });
    try {
      const { decision } = await fixture.run("pwsh", destructiveCall);
      assert.equal(decision.info.reason, "approval-wait-timeout");
      assert.match(decision.reason, /retry_once_to_request_approval/);
      assert.equal(asks, 1);
      assert.equal(fixture.sideEffects, 0);
      if (consentQueue) assert.equal(consentQueue.list(fixture.root).length, 1, "wait timeout does not expire the ticket");
      approve = true; // human answer, not a chat string
      assert.equal((await fixture.run("pwsh", destructiveCall)).decision.kind, "allow");
      assert.equal(asks, 2);
      assert.equal(fixture.sideEffects, 1);
    } finally { await fixture.cleanup(); }
  });
}
