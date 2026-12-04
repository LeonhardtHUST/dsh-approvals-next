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
  const reject = { get: () => ({ ask: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_REJECT] }] }) }) };
  assert.equal(await requestConsent({ ctx: reject, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), "rejected");
  assert.match(await requestConsent({ ctx: { get: () => undefined }, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  assert.match(await requestConsent({ ctx: reject, exec: execOf({ agent: undefined }), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  assert.equal(await requestConsent({ ctx: { get: () => ({ ask: async () => { const e = new Error("x"); e.code = "CALLER_NOT_LIVE"; throw e; } }) }, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), "unavailable:CALLER_NOT_LIVE");
  const aborted = new AbortController(); aborted.abort();
  assert.equal(await requestConsent({ ctx: reject, exec: execOf({ signal: aborted.signal }), mandatory: {}, reason: "approval-policy-never" }), "cancelled");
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
  const fixture = await createGuardFixture({ approval: "never", config: { guardConsentSurvey: false }, userQuestions: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_APPROVE] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "approval-policy-never");
    assert.equal(fixture.records[0].audit.consent, undefined);
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

test("an ask without a usable native channel can still be authorized by the card", async () => {
  const fixture = await createGuardFixture({ approval: "ask", userQuestions: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_APPROVE] }] }) });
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
    userQuestions: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_ALWAYS] }] }) });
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
    userQuestions: async () => { asked.push(1); return { answers: [{ id: "decision-engine-consent", selected: [CONSENT_APPROVE] }] }; } });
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
    assert.equal(decision.info.reason, "review-cancelled");
    assert.match(decision.reason, /"next":"stop"/);
    assert.equal(fixture.records[0].audit.consent, "cancelled");
  } finally { await fixture.cleanup(); }
});

test("an inactive wrapper can only retry through the live owner of the same session", async () => {
  const exec = execOf();
  const root = { ...exec.agent };
  let candidate = root;
  const owners = [];
  const ctx = { get: (name) => name === "subagents" ? { rootOf: () => candidate } : { async ask({ agent }) {
    owners.push(agent);
    if (agent === exec.agent) throw Object.assign(new Error("not live"), { code: "CALLER_NOT_LIVE" });
    return { answers: [{ id: "decision-engine-consent", selected: [CONSENT_APPROVE] }] };
  } } };
  const run = () => requestConsent({ ctx, exec, mandatory: {}, reason: "approval-policy-never" });
  assert.equal(await run(), "approved");
  candidate = { ...root, session: { ...root.session } }; // even a matching ID cannot substitute for the live object
  assert.equal(await run(), "unavailable:CALLER_NOT_LIVE");
  candidate = undefined;
  assert.equal(await run(), "unavailable:CALLER_NOT_LIVE");
  assert.deepEqual(owners, [exec.agent, root, exec.agent, exec.agent]);
});

test("approval answers must match the question and contain exactly one choice", async () => {
  const approve = { id: "decision-engine-consent", selected: [CONSENT_APPROVE] };
  for (const answers of [[{ ...approve, id: "other-question" }], [approve, approve], [{ ...approve, selected: [CONSENT_REJECT, CONSENT_APPROVE] }]]) {
    const ctx = { get: () => ({ ask: async () => ({ answers }) }) };
    assert.match(await requestConsent({ ctx, exec: execOf(), mandatory: {}, reason: "approval-policy-never" }), /^unavailable/);
  }
});

test("declining the plugin card under ask does not fall through to native approval", async () => {
  const fixture = await createGuardFixture({ approval: "ask", userQuestions: async () => ({ answers: [{ id: "decision-engine-consent", selected: [CONSENT_REJECT] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "plugin-survey-rejected");
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

const feedback = `  请保留换行、引号和代码。\n\n\`\`\`text\n"fixture"\n\`\`\`\n${"完整文本".repeat(700)}  `;

for (const { selected, kind, reason } of [
  { selected: undefined, kind: "deny", reason: "plugin-consent-returned-for-edit" },
  { selected: [CONSENT_REJECT], kind: "deny", reason: "plugin-survey-rejected" },
  { selected: [CONSENT_APPROVE], kind: "allow", reason: "plugin-survey-approved" },
]) {
  test(`queue the exact approval feedback for the caller before settling (${reason})`, async () => {
    const messages = [];
    const fixture = await createGuardFixture({ approval: "ask", injectNotice: (message) => {
      assert.equal(fixture.sideEffects, 0);
      messages.push(message);
    }, userQuestions: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected, custom: feedback }] }) });
    try {
      const { decision, exec } = await fixture.run("pwsh", destructive);
      assert.equal(decision.kind, kind);
      assert.equal(fixture.records[0].audit.reasonCode, reason);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].role, "user");
      assert.equal(messages[0].source.form, "notice");
      const [prefix, ...body] = messages[0].content[0].text.split("\n");
      assert.ok(prefix.includes(exec.callId));
      assert.equal(body.join("\n"), feedback);
      assert.equal(fixture.sideEffects, kind === "allow" ? 1 : 0);
      if (reason === "plugin-consent-returned-for-edit") assert.match(decision.reason, /"next":"correct_request"/);
      assert.ok(!JSON.stringify(fixture.records).includes("请保留换行"));
    } finally { await fixture.cleanup(); }
  });
}

test("approval with feedback fails closed if the caller's next-step inbox is unavailable", async () => {
  const fixture = await createGuardFixture({ approval: "ask", userQuestions: async ({ questions }) => ({
    answers: [{ id: questions[0].id, selected: [CONSENT_APPROVE], custom: feedback }],
  }) });
  try {
    const { decision } = await fixture.run("pwsh", destructive);
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "plugin-consent-feedback-unavailable");
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

test("a direct one-shot approval cannot authorize an unchanged retry", async () => {
  let asked = 0;
  const fixture = await createGuardFixture({ approval: "never", userQuestions: async ({ questions }) => ({
    answers: [{ id: questions[0].id, selected: [++asked === 1 ? CONSENT_APPROVE : CONSENT_REJECT] }],
  }) });
  try {
    assert.equal((await fixture.run("pwsh", destructive)).decision.kind, "allow");
    assert.equal((await fixture.run("pwsh", destructive)).decision.kind, "deny");
    assert.equal(asked, 2);
    assert.equal(fixture.sideEffects, 1);
  } finally { await fixture.cleanup(); }
});

for (const selection of [CONSENT_APPROVE, CONSENT_ALWAYS]) {
  test(`an answer to a withdrawn direct card cannot run or grant access (${selection})`, async () => {
    const controller = new AbortController();
    const added = [];
    const fixture = await createGuardFixture({ approval: "never", runSignal: controller.signal,
      allowlist: { add: async (entry) => added.push(entry) },
      userQuestions: async ({ questions }) => {
        controller.abort(new Error("caller withdrew"));
        return { answers: [{ id: questions[0].id, selected: [selection] }] };
      },
    });
    try {
      const { decision } = await fixture.run("pwsh", destructive);
      assert.equal(decision.info.reason, "review-cancelled");
      assert.equal(fixture.sideEffects, 0);
      assert.deepEqual(added, []);
    } finally { await fixture.cleanup(); }
  });
}
