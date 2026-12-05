/**
 * 全局审批收件箱（侧边栏「审批」面板）的服务端契约。
 *
 * 防的是这几类错：
 *   1. 跨会话列表泄漏了不该给浏览器的字段（签名、执行句柄、中止信号）。
 *   2. 从全局面板做的决定只取消了票据，却没有把授权绑回**原会话、原签名**。
 *   3. 未认证的 Peer（API / 非 owner / 非浏览器）也能读取或决定别的会话。
 *   4. 子智能体票据被当成会话授权（`always`）——它只对应一次活执行。
 *   5. 跨会话批准后原会话的调用仍卡在问卷里（用户不在那个会话，没人回答）。
 *   6. 会话内决定错误地唤醒「只等收件箱」的等待者，改变原有两步确认行为。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createApprovalsInboxRoute } from "../lib/guard/consent-panel.js";
import { createConsentQueue } from "../lib/guard/consent-queue.js";
import { PANEL_ACKNOWLEDGE, PANEL_STOP, waitForPanelSurvey } from "../lib/guard/consent.js";
import { allowlistSignature, createAllowlistStore } from "../lib/guard/session-allowlist.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const browserPeer = { id: "fixture-browser", principal: { kind: "owner" }, interactions: "answer" };
const browser = { browserPeer, admit: () => ({ peer: browserPeer }) };
const fixtureTool = "fixture_tool";
const exact = { path: "synthetic.txt" };

function inbox(queue, allowlist, enabled = () => true, connection = browser, diagnostics) {
  const route = createApprovalsInboxRoute({ connection, queue, allowlist, reloadConfig: async () => {}, enabled, diagnostics });
  return async (body) => route.fetch(new Request(`http://fixture.invalid${route.path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}

function ownTicket(queue, sessionId = "fixture-own", extra = {}) {
  return queue.add({ sessionId, tool: fixtureTool, signature: allowlistSignature({ name: fixtureTool, arguments: exact }), ...extra });
}

function childTicket(queue, rootId, sessionId = "fixture-child", execution = Symbol(sessionId)) {
  return queue.add({ sessionId, rootSessionId: rootId, execution, timeoutMs: 10000, tool: fixtureTool,
    signature: allowlistSignature({ name: fixtureTool, arguments: exact }) });
}

test("the global list spans sessions and exposes only the public projection", () => {
  const queue = createConsentQueue();
  const own = ownTicket(queue, "session-a");
  const child = childTicket(queue, "session-root", "session-child");
  const items = queue.listAll();
  assert.deepEqual(items.map((item) => item.id), [own.id, child.id]);
  assert.equal(items[0].sessionId, "session-a");
  assert.equal(items[1].rootSessionId, "session-root");
  assert.equal(typeof items[0].createdAt, "number");
  for (const item of items) {
    for (const leaked of ["signature", "execution", "signal"]) assert.equal(item[leaked], undefined, `${leaked} must never cross the HTTP payload`);
  }
  // 列表按会话过滤的既有入口不受影响。
  assert.deepEqual(queue.list("session-a").map((item) => item.id), [own.id]);
});

test("an inbox decision claims a grant for the ticket's own session and is never replayable", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const ticket = ownTicket(queue, "session-a");
  const route = inbox(queue, allowlist);
  const response = await route({ id: ticket.id, action: "approve" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, id: ticket.id, action: "approve" });
  const exec = { name: fixtureTool, arguments: exact };
  assert.ok(await allowlist.match("session-a", exec), "the grant binds to the ticket signature, not request data");
  assert.equal(await allowlist.match("session-a", exec), undefined, "a one-shot approval is consumed by the first match");
  assert.equal(await allowlist.match("session-a", { name: fixtureTool, arguments: { path: "other" } }), undefined,
    "the grant never widens to different arguments");
  assert.equal(queue.decision(ticket.id), "approve");
  assert.equal((await route({ id: ticket.id, action: "approve" })).status, 404, "one decision per ticket");
  assert.equal((await route({ id: ticket.id, action: "reject" })).status, 404);
});

test("an inbox rejection records a denial without creating a grant; 'always' keeps a session grant", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const rejected = ownTicket(queue, "session-r");
  const always = ownTicket(queue, "session-w", { signature: allowlistSignature({ name: fixtureTool, arguments: { path: "other" } }) });
  const route = inbox(queue, allowlist);
  assert.equal((await route({ id: rejected.id, action: "reject" })).status, 200);
  assert.equal(queue.decision(rejected.id), "reject");
  assert.deepEqual(await allowlist.list(), []);
  assert.equal((await route({ id: always.id, action: "always" })).status, 200);
  const [grant] = await allowlist.list("session-w");
  assert.equal(grant.sessionId, "session-w");
  const alwaysExec = { name: fixtureTool, arguments: { path: "other" } };
  assert.ok(await allowlist.match("session-w", alwaysExec), "an always grant matches");
  assert.ok(await allowlist.match("session-w", alwaysExec), "a session grant is not one-shot");
});

test("child tickets can be settled from the inbox but never become session grants", async () => {
  const queue = createConsentQueue();
  const allowlist = { add() { assert.fail("a child ticket must never create a session grant"); } };
  const route = inbox(queue, allowlist);
  const child = childTicket(queue, "session-root");
  assert.equal((await route({ id: child.id, action: "always" })).status, 404);
  assert.equal(queue.listAll().length, 1, "the refused 'always' leaves the ticket pending");
  assert.equal((await route({ id: child.id, action: "approve" })).status, 200);
  assert.equal(queue.consumeChild(child.id, child.execution, child.sessionId, child.signature), "approve");
  assert.equal(queue.consumeChild(child.id, child.execution, child.sessionId, child.signature), undefined);
});

test("only the admitted answering browser owner may list or decide", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const ticket = ownTicket(queue);
  for (const [admission, status] of [
    [{ rejection: 401 }, 401], [{ rejection: 403 }, 403],
    [{ peer: { ...browserPeer, interactions: "none" } }, 403],
    [{ peer: { ...browserPeer, id: "api-owner" } }, 403],
    [{ peer: { ...browserPeer, principal: { kind: "guest" } } }, 403],
  ]) {
    const route = inbox(queue, allowlist, () => true, { browserPeer, admit: () => admission });
    assert.equal((await route()).status, status);
    assert.equal((await route({ id: ticket.id, action: "approve" })).status, status);
  }
  assert.deepEqual(await allowlist.list(), []);
  assert.equal(queue.listAll().length, 1);
});

test("a disabled queue lists nothing and refuses decisions", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const ticket = ownTicket(queue);
  const route = inbox(queue, allowlist, () => false);
  assert.deepEqual(await (await route()).json(), { enabled: false, pending: [] });
  assert.equal((await route({ id: ticket.id, action: "approve" })).status, 409);
  assert.equal(queue.decision(ticket.id), undefined);
});

test("inbox decisions are written to diagnostics with the originating session", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const rows = [];
  const ticket = ownTicket(queue, "session-diag");
  const route = inbox(queue, allowlist, () => true, browser, (row) => rows.push(row));
  assert.equal((await route({ id: ticket.id, action: "reject" })).status, 200);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, "inbox-decision");
  assert.equal(rows[0].sessionId, "session-diag");
  assert.equal(rows[0].action, "reject");
});

test("the inbox list carries tickets from every session at once", async () => {
  const queue = createConsentQueue();
  const route = inbox(queue, createAllowlistStore());
  const a = ownTicket(queue, "session-a");
  const b = ownTicket(queue, "session-b", { signature: allowlistSignature({ name: fixtureTool, arguments: { path: "b" } }) });
  const child = childTicket(queue, "session-a");
  const body = await (await route()).json();
  assert.equal(body.enabled, true);
  assert.deepEqual(body.pending.map((item) => item.id).sort(), [a.id, b.id, child.id].sort());
  assert.deepEqual(body.pending.map((item) => item.sessionId).sort(), ["fixture-child", "session-a", "session-b"].sort());
});

test("waitForInboxDecision wakes on an inbox decision but never on an in-session one", async () => {
  const queue = createConsentQueue();
  const inSession = ownTicket(queue, "session-a");
  const remote = ownTicket(queue, "session-b", { signature: allowlistSignature({ name: fixtureTool, arguments: { path: "b" } }) });
  const sessionOnly = new AbortController();
  const sessionWait = queue.waitForInboxDecision(inSession.id, sessionOnly.signal);
  const remoteWait = queue.waitForInboxDecision(remote.id, new AbortController().signal);
  await queue.decideFromPanel("session-a", inSession.id, "reject", async () => true);
  await queue.decideFromInbox(remote.id, "approve", async () => true);
  assert.equal(await remoteWait, true);
  let settled = false;
  void sessionWait.then(() => { settled = true; });
  await delay(20);
  assert.equal(settled, false, "an in-session decision must not wake an inbox-only waiter");
  sessionOnly.abort();
  assert.equal(await sessionWait, false);
});

test("waitForPanelSurvey is released by an inbox decision and cancels the pending question", { timeout: 5000 }, async () => {
  const queue = createConsentQueue();
  const ticket = ownTicket(queue, "session-remote");
  let asked = 0;
  let aborted = false;
  const ctx = { get: (name) => name === "userQuestions" ? {
    ask({ signal }) {
      asked += 1;
      signal?.addEventListener("abort", () => { aborted = true; }, { once: true });
      return new Promise(() => {}); // nobody will answer this session's card
    },
  } : undefined };
  const exec = { name: fixtureTool, arguments: exact, agent: { session: { id: "session-remote", header: { cwd: "/fixture" } } } };
  const survey = waitForPanelSurvey({ ctx, exec, ticket, timeoutMs: 3000,
    inboxDecisionWait: (signal) => queue.waitForInboxDecision(ticket.id, signal),
  });
  await delay(20);
  assert.equal(asked, 1);
  const allowlist = createAllowlistStore();
  assert.equal((await inbox(queue, allowlist)({ id: ticket.id, action: "approve" })).status, 200);
  assert.equal(await survey, "acknowledged");
  assert.equal(aborted, true, "the in-session question must be cancelled once the inbox settled the call");
});

test("an inbox approval continues a call blocked in another session", { timeout: 8000 }, async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  let opened;
  const shown = new Promise((resolve) => { opened = resolve; });
  const fixture = await createGuardFixture({ approval: "never", allowlist, consentQueue: queue,
    // The operator is not looking at this session: the survey card stays unanswered.
    userQuestions: (request) => { opened(request); return new Promise(() => {}); },
  });
  try {
    const pending = fixture.run("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" });
    await shown;
    const [ticket] = queue.listAll();
    assert.ok(ticket, "the call must be queued for the panel");
    assert.equal(fixture.sideEffects, 0);
    assert.equal((await inbox(queue, allowlist)({ id: ticket.id, action: "approve" })).status, 200);
    const { decision, exec } = await pending;
    assert.equal(decision.kind, "allow");
    assert.equal(fixture.sideEffects, 1, "the inbox approval releases the original blocked call");
    assert.equal(fixture.records.at(-1).audit.consent, "approved");
    assert.equal(await allowlist.match(fixture.root, exec, fixture.root), undefined, "the one-shot grant was consumed by the original call");
  } finally { await fixture.cleanup(); }
});

test("an inbox rejection denies a call blocked in another session", { timeout: 8000 }, async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  let opened;
  const shown = new Promise((resolve) => { opened = resolve; });
  const fixture = await createGuardFixture({ approval: "never", allowlist, consentQueue: queue,
    userQuestions: (request) => { opened(request); return new Promise(() => {}); },
  });
  try {
    const pending = fixture.run("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" });
    await shown;
    const [ticket] = queue.listAll();
    assert.equal((await inbox(queue, allowlist)({ id: ticket.id, action: "reject" })).status, 200);
    const { decision } = await pending;
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.reason, "plugin-survey-rejected");
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

test("a failed grant leaves the ticket pending and records no decision", async () => {
  const queue = createConsentQueue();
  const ticket = ownTicket(queue, "session-grantless");
  const route = inbox(queue, { add: async () => undefined });
  assert.equal((await route({ id: ticket.id, action: "approve" })).status, 404);
  assert.equal(queue.decision(ticket.id), undefined, "no decision without a grant");
  assert.deepEqual(queue.listAll().map((item) => item.id), [ticket.id], "the ticket stays available for a retry");
});

test("a ticket that expires while the grant is written returns 410 and withdraws the grant", async () => {
  // 用可注入时钟推进过期，避免依赖真实计时抖动。
  let clock = 1000;
  const queue = createConsentQueue({ ttlMs: 10, now: () => clock });
  const ticket = ownTicket(queue, "session-slow-grant");
  const granted = [];
  const removed = [];
  const route = inbox(queue, {
    async list() { return []; },
    async add() { clock += 100; const grant = { id: "grant-slow" }; granted.push(grant); return grant; },
    async remove(id) { removed.push(id); },
  });
  const response = await route({ id: ticket.id, action: "approve" });
  assert.equal(response.status, 410);
  assert.equal(granted.length, 1);
  assert.deepEqual(removed, ["grant-slow"], "the one-shot grant must not outlive the ticket");
  assert.equal(queue.decision(ticket.id), undefined, "an expired ticket is not recorded as approved");
  assert.deepEqual(queue.listAll(), []);
});

test("a late expiry never withdraws a grant that already existed", async () => {
  let clock = 1000;
  const queue = createConsentQueue({ ttlMs: 10, now: () => clock });
  const ticket = ownTicket(queue, "session-existing-grant");
  const existing = { id: "grant-existing" };
  const removed = [];
  const route = inbox(queue, {
    async list() { return [existing]; },
    async add() { clock += 100; return existing; },
    async remove(id) { removed.push(id); },
  });
  const response = await route({ id: ticket.id, action: "always" });
  assert.equal(response.status, 410);
  assert.deepEqual(removed, [], "an older standing grant must survive a late expiry");
});

test("two decisions racing on one ticket: only the first is accepted", async () => {
  const queue = createConsentQueue();
  const ticket = ownTicket(queue, "session-race");
  const allowlist = createAllowlistStore();
  const route = inbox(queue, allowlist);
  const statuses = await Promise.all([route({ id: ticket.id, action: "approve" }), route({ id: ticket.id, action: "approve" })]);
  assert.deepEqual(statuses.map((response) => response.status).sort(), [200, 404]);
});

for (const selected of ["acknowledge", "stop"]) {
  test(`the session survey still completes normally next to an inbox waiter (${selected})`, async () => {
    const queue = createConsentQueue();
    const ticket = ownTicket(queue, "session-survey");
    const ctx = { get: (name) => name === "userQuestions" ? {
      ask: async () => ({ answers: [{ id: "decision-engine-panel-wait", selected: [selected === "acknowledge" ? PANEL_ACKNOWLEDGE : PANEL_STOP] }] }),
    } : undefined };
    const exec = { name: fixtureTool, arguments: exact, agent: { session: { id: "session-survey", header: { cwd: "/fixture" } } } };
    const survey = await waitForPanelSurvey({ ctx, exec, ticket, timeoutMs: 1000,
      inboxDecisionWait: (signal) => queue.waitForInboxDecision(ticket.id, signal),
    });
    assert.equal(survey, selected === "acknowledge" ? "acknowledged" : "stopped");
  });
}
