import assert from "node:assert/strict";
import test from "node:test";
import { CONSENT_APPROVE, CONSENT_TIMED_OUT, requestConsent } from "../lib/guard/consent.js";
import { createConsentQueue } from "../lib/guard/consent-queue.js";
import { setImmediate } from "node:timers/promises";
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

test("面板票据用单调时钟裁定过期，延迟回调和时钟回拨不会延长许可", async () => {
  let monotonicTime = 0;
  let wallTime = 5000;
  const queue = createConsentQueue({ monotonicNow: () => monotonicTime, now: () => wallTime });
  const ticket = queue.open({ sessionId: "session", tool: "pwsh", signature: "fixture" }, { timeoutMs: 1000 });
  assert.equal(ticket.expiresAt, 6000);
  monotonicTime = 1000;
  wallTime = 1000;
  assert.equal(queue.take(ticket.id, "approve"), undefined);
  assert.deepEqual(await ticket.settled, { status: CONSENT_TIMED_OUT });
  assert.equal(queue.size(), 0);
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
  const queue = createConsentQueue({ ttlMs: 40 });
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
  const queue = createConsentQueue();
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
  const queue = createConsentQueue();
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
    let asks = 0;
    let approve = false;
    const fixture = await createGuardFixture({ approval: "never", config: { guardConsentTimeoutSeconds: 1 }, consentQueue,
      userQuestions: async (request) => {
        asks += 1;
        if (!approve) return abortedAnswerer()(request);
        return { answers: [{ id: request.questions[0].id, selected: [CONSENT_APPROVE] }] };
      },
    });
    try {
      const { decision } = await fixture.run("pwsh", destructiveCall);
      assert.equal(decision.info.reason, "approval-wait-timeout");
      assert.match(decision.reason, /retry_once_to_request_approval/);
      assert.equal(asks, consentQueue ? 0 : 1);
      assert.equal(fixture.sideEffects, 0);
      assert.equal(consentQueue?.size() ?? 0, 0, "the expired ticket is no longer actionable");
      approve = true;
      const retry = fixture.run("pwsh", destructiveCall);
      if (consentQueue) {
        for (let attempts = 0; !consentQueue.size() && attempts < 100; attempts++) await setImmediate();
        const [newTicket] = consentQueue.list(fixture.root);
        assert.ok(newTicket);
        assert.equal(consentQueue.take(newTicket.id, "approve")?.action, "approve");
      }
      assert.equal((await retry).decision.kind, "allow");
      assert.equal(asks, consentQueue ? 0 : 2);
      assert.equal(fixture.sideEffects, 1);
    } finally { consentQueue?.dispose(); await fixture.cleanup(); }
  });
}
