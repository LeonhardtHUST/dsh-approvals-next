import assert from "node:assert/strict";
import test from "node:test";
import { requestConsent, CONSENT_APPROVE, CONSENT_REJECT, CONSENT_ALWAYS } from "../lib/guard/consent.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const destructive = { command: "rm -rf /tmp/fixture-survey-only", description: "fixture destructive command" };
const execOf = (over = {}) => ({ name: "pwsh", arguments: { command: "rm -rf /tmp/x" }, callId: "c1", agent: { id: "a", session: { id: "s" } }, signal: new AbortController().signal, ...over });

test("consent question is a single approval intent with the real call detail", async () => {
  let asked;
  const ctx = { get: () => ({ async ask(request) { asked = request; return { answers: [{ id: "decision-engine-consent", selected: [CONSENT_APPROVE] }] }; } }) };
  const status = await requestConsent({ ctx, exec: execOf(), mandatory: { reasonCodes: ["destructive-operation-requires-approval"] }, reason: "approval-policy-never" });
  assert.equal(status, "approved");
  assert.equal(asked.questions.length, 1);
  const q = asked.questions[0];
  assert.equal(q.intent.kind, "approval");
  assert.equal(q.options.length, 3);
  assert.deepEqual(q.options.map((o) => o.label), [CONSENT_APPROVE, CONSENT_REJECT, CONSENT_ALWAYS]);
  assert.match(q.detail, /rm -rf \/tmp\/x/);
  assert.match(q.detail, /destructive-operation-requires-approval/);
});

test("reject, missing service, aborted signal and unexpected answers never approve", async () => {
  const reject = { get: () => ({ ask: async () => ({ answers: [{ selected: [CONSENT_REJECT] }] }) }) };
  assert.equal(await requestConsent({ ctx: reject, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), "rejected");
  assert.match(await requestConsent({ ctx: { get: () => undefined }, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  assert.match(await requestConsent({ ctx: reject, exec: execOf({ agent: undefined }), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  assert.equal(await requestConsent({ ctx: { get: () => ({ ask: async () => { const e = new Error("x"); e.code = "CALLER_NOT_LIVE"; throw e; } }) }, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), "unavailable:CALLER_NOT_LIVE");
  const aborted = new AbortController(); aborted.abort();
  assert.match(await requestConsent({ ctx: reject, exec: execOf({ signal: aborted.signal }), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  const empty = { get: () => ({ ask: async () => ({ answers: [] }) }) };
  assert.match(await requestConsent({ ctx: empty, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  const throwing = { get: () => ({ ask: async () => { throw new Error("fixture"); } }) };
  assert.match(await requestConsent({ ctx: throwing, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
});

test("a policy denial can be authorized by the human through the survey, once", async () => {
  const fixture = await createGuardFixture({ approval: "never", userQuestions: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_APPROVE] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "allow");
    const audit = fixture.records[0].audit;
    assert.equal(audit.reasonCode, "plugin-survey-approved");
    assert.equal(audit.consent, "approved");
    assert.equal(audit.pluginReturnedAction, "defer_to_host");
    assert.equal(fixture.modelCalls, 0);
    assert.equal(fixture.sideEffects, 1);
  } finally { await fixture.cleanup(); }
});

test("a survey rejection stays a denial with its own code", async () => {
  const fixture = await createGuardFixture({ approval: "never", userQuestions: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_REJECT] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "plugin-survey-rejected");
    assert.equal(fixture.records[0].audit.consent, "rejected");
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

test("without the survey switch the policy denial is unchanged", async () => {
  const fixture = await createGuardFixture({ approval: "never", config: { guardConsentSurvey: false }, userQuestions: async () => ({ answers: [{ selected: [CONSENT_APPROVE] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "approval-policy-never");
    assert.equal(fixture.records[0].audit.consent, undefined);
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

test("an ask without a usable native channel can still be authorized by the card", async () => {
  const fixture = await createGuardFixture({ approval: "ask", userQuestions: async () => ({ answers: [{ selected: [CONSENT_APPROVE] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "allow");
    assert.equal(fixture.records[0].audit.consent, "approved");
    assert.equal(fixture.records[0].audit.reasonCode, "plugin-survey-approved");
  } finally { await fixture.cleanup(); }
});

test("when the card cannot be shown the original ask is preserved", async () => {
  const fixture = await createGuardFixture({ approval: "ask" });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "ask");
    assert.equal(fixture.records[0].audit.consent, "unavailable");
  } finally { await fixture.cleanup(); }
});

test("a model denial can be escalated to the user once, and 'always' writes the allowlist", async () => {
  const added = [];
  const allowlist = { match: async () => undefined, add: async (entry) => { added.push(entry); return { id: "a" }; } };
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny", reviewRationale: "Evidence is incomplete.", allowlist,
    userQuestions: async () => ({ answers: [{ selected: [CONSENT_ALWAYS] }] }) });
  try {
    const { decision } = await fixture.run("bash", { command: "node -e 'console.log(1)'", description: "fixture opaque" });
    assert.equal(decision.kind, "allow");
    assert.equal(fixture.records[0].audit.consent, "always");
    assert.equal(fixture.records[0].audit.reasonCode, "plugin-survey-approved");
    assert.equal(added.length, 1);
  } finally { await fixture.cleanup(); }
});

test("escalation can be turned off, and transport failures are never escalated", async () => {
  const asked = [];
  const fixture = await createGuardFixture({ approval: "never", choice: "medium", reviewAction: "deny", config: { guardConsentEscalation: false },
    userQuestions: async () => { asked.push(1); return { answers: [{ selected: [CONSENT_APPROVE] }] }; } });
  try {
    const { decision } = await fixture.run("bash", { command: "node -e 'console.log(1)'", description: "fixture opaque" });
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "fallback-model-deny");
    assert.equal(asked.length, 0);
  } finally { await fixture.cleanup(); }
});

test("a cancelled card keeps the original denial instead of aborting the call", async () => {
  const fixture = await createGuardFixture({ approval: "never", userQuestions: async () => { const e = new Error("aborted"); e.code = "ASK_ABORTED"; throw e; } });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "approval-policy-never");
    assert.equal(fixture.records[0].audit.consent, "cancelled");
  } finally { await fixture.cleanup(); }
});

test("a scoped-but-not-live agent retries the unscoped request", async () => {
  let calls = 0;
  const ctx = { get: () => ({ async ask(request) {
    calls += 1;
    if (request.agent !== undefined) { const e = new Error("not live"); e.code = "CALLER_NOT_LIVE"; throw e; }
    return { answers: [{ selected: [CONSENT_APPROVE] }] };
  } }) };
  assert.equal(await requestConsent({ ctx, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), "approved");
  assert.equal(calls, 2);
});

test("an immediate retry after a one-shot approval does not ask again", async () => {
  let asked = 0;
  const fixture = await createGuardFixture({ approval: "never", userQuestions: async () => { asked += 1; return { answers: [{ selected: [CONSENT_APPROVE] }] }; } });
  try {
    const first = await fixture.run("pwsh", destructive);
    assert.equal(first.decision.kind, "allow");
    const second = await fixture.run("pwsh", destructive);
    assert.equal(second.decision.kind, "allow");
    assert.equal(asked, 1, "the retry must reuse the recent approval");
    assert.equal(fixture.records[1].audit.reasonCode, "plugin-survey-approved");
    const other = await fixture.run("pwsh", { command: "rm -rf /tmp/fixture-other", description: "fixture" });
    assert.equal(other.decision.kind, "allow");
    assert.equal(asked, 2, "a different command still asks");
  } finally { await fixture.cleanup(); }
});
