import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { consentTreeOrigin, createAllowlistRoute, createConsentPanelRoute } from "../lib/guard/consent-panel.js";
import { createConsentQueue } from "../lib/guard/consent-queue.js";
import { allowlistSignature, createAllowlistStore } from "../lib/guard/session-allowlist.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const root = { id: "fixture-root", session: { id: "fixture-root" } };
const other = "fixture-other-root";

const browserPeer = { id: "fixture-browser", principal: { kind: "owner" }, interactions: "answer" };
const browser = { browserPeer, admit: () => ({ peer: browserPeer }) };

function panel(queue, allowlist, enabled = () => true, connection = browser) {
  const route = createConsentPanelRoute({ connection, queue, allowlist, reloadConfig: async () => {}, enabled });
  return async (sessionId, body) => route.fetch(new Request(`http://fixture.invalid${route.path}${sessionId === undefined ? "" : `?sessionId=${encodeURIComponent(sessionId)}`}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}

const fixtureTool = "fixture_tool";
const exact = { path: "synthetic.txt" };

test("only actor-scoped host identity can stamp a ticket with its root", () => {
  const agent = { id: "child", session: { id: "child", header: { parentSession: "unverified" } } };
  const service = { rootOf(actual) { assert.equal(actual, agent); return root; }, namesOf: () => ({ self: "worker/nested" }) };
  const host = { get: () => service };
  assert.deepEqual(consentTreeOrigin(host, agent), {}, "no actor scope: never trust a global fallback or session header");
  agent.ctx = { get: () => service };
  assert.deepEqual(consentTreeOrigin({ get() {} }, agent), { rootSessionId: root.id, requesterName: "worker/nested" });
  service.namesOf = () => { throw new Error("no name"); };
  assert.deepEqual(consentTreeOrigin({ get() {} }, agent), { rootSessionId: root.id, requesterName: undefined });
  service.rootOf = () => { throw new Error("not resident"); };
  assert.deepEqual(consentTreeOrigin({ get() {} }, agent), {});
  service.rootOf = () => ({ id: root.id, session: { id: other } });
  assert.deepEqual(consentTreeOrigin({ get() {} }, agent), {});
});

test("root panel lists only itself and its children; a child or foreign root cannot act on another child", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const fetch = panel(queue, allowlist);
  const make = (sessionId, rootSessionId) => queue.open({ sessionId, rootSessionId,
    tool: fixtureTool, signature: allowlistSignature({ name: fixtureTool, arguments: exact }) }, { timeoutMs: 10000 });
  const own = make(root.id);
  const child = make("fixture-child", root.id);
  const sibling = make("fixture-sibling", root.id);
  const foreign = make("fixture-foreign-child", other);
  const unverified = make("fixture-unverified-child");
  const list = async (viewer) => (await (await fetch(viewer)).json()).pending.map((item) => item.id);
  assert.deepEqual(await list(root.id), [own.id, child.id, sibling.id]);
  assert.deepEqual(await list(child.sessionId), [child.id]);
  assert.deepEqual(await list(other), [foreign.id]);
  assert.deepEqual(await list(unverified.sessionId), [unverified.id]);
  assert.deepEqual(await list(), [own.id, child.id, sibling.id, foreign.id, unverified.id]);
  assert.equal((await fetch(" ")).status, 400);
  for (const viewer of [other, sibling.sessionId]) {
    assert.equal((await fetch(viewer, { id: child.id, action: "reject", sessionId: root.id, rootSessionId: root.id })).status, 404);
  }
  assert.equal((await fetch(root.id, { id: foreign.id, action: "approve" })).status, 404);
  assert.equal((await fetch(root.id, { id: child.id, action: "always", sessionId: other })).status, 404);
  assert.equal((await fetch(root.id, { id: child.id, action: "approve", sessionId: other })).status, 200);
  assert.deepEqual(await child.settled, { status: "decided", action: "approve" });
  assert.deepEqual(await allowlist.list(), []);
  assert.deepEqual(await list(root.id), [own.id, sibling.id]);
  const disabled = panel(queue, allowlist, () => false);
  assert.deepEqual(await (await disabled(root.id)).json(), { enabled: false, actions: [], pending: [] });
  assert.equal((await disabled(root.id, { id: own.id, action: "approve" })).status, 409);
});

for (const action of ["approve", "reject", "cancel"]) {
  test(`live subagent: root-panel ${action} applies only to the original caller and call`, { timeout: 5000 }, async () => {
    const queue = createConsentQueue();
    const allowlist = createAllowlistStore();
    const signal = new AbortController();
    let onEnqueue;
    const enqueued = new Promise((resolve) => { onEnqueue = resolve; });
    let hostQuestions = 0;
    const fixture = await createGuardFixture({
      approval: "never", treeRoot: root, runSignal: signal.signal,
      allowlist, consentQueue: { ...queue, open: (input, options) => { const ticket = queue.open(input, options); onEnqueue(ticket); return ticket; } },
      userQuestions: async () => { hostQuestions++; throw new Error("a child must not use the host questionnaire"); },
    });
    const ownedFile = `${fixture.root}/approval-fixture.txt`;
    const args = { command: `rm -- ${ownedFile}`, description: "Synthetic approval fixture; fake tool dispatcher", workdir: ".", run_in_background: true };
    const fetch = panel(queue, allowlist);
    const pendingCall = fixture.run("bash", args);
    // If pre-execute returns early, expose that instead of waiting on an absent ticket.
    try {
      const ticket = await Promise.race([enqueued, pendingCall.then(() => null)]);
      assert.ok(ticket, "the guard must enqueue the child call");
      const response = await (await fetch(root.id)).json();
      const [card] = response.pending;
      assert.equal(card.id, ticket.id);
      assert.equal(card.sessionId, fixture.root);
      assert.equal(card.requesterName, "worker/nested");
      assert.equal(card.environment.requestedWorkdir, '"."');
      assert.equal(card.environment.background, true);
      assert.equal(fixture.sideEffects, 0, "the child is still blocked before a panel decision");
      if (action === "cancel") {
        signal.abort();
      } else {
        assert.equal((await fetch(root.id, { id: card.id, action })).status, 200);
        assert.equal((await fetch(root.id, { id: card.id, action })).status, 404, "a handled ticket is never accepted twice");
      }
      const { decision, exec } = await pendingCall;
      assert.equal(hostQuestions, 0);
      assert.deepEqual(queue.list(root.id), [], "a completed or cancelled child can no longer be approved");
      assert.equal((await fetch(root.id, { id: card.id, action: "approve" })).status, 404);
      if (action === "approve") {
        assert.equal(decision.kind, "allow");
        assert.equal(fixture.sideEffects, 1);
        assert.equal(fixture.records.at(-1).audit.consent, "approved");
        assert.equal(await allowlist.match(fixture.root, exec, fixture.root), undefined, "the original call used up the grant");
        assert.deepEqual(await allowlist.list(root.id), []);
      } else {
        assert.equal(decision.info.reason, action === "reject" ? "plugin-survey-rejected" : "review-cancelled");
        assert.equal(fixture.sideEffects, 0);
        assert.deepEqual(await allowlist.list(), []);
      }
    } finally {
      signal.abort();
      await pendingCall.catch(() => {});
      await fixture.cleanup();
    }
  });
}

for (const childHeader of [true, false]) {
  test(`an old standing grant cannot bypass a fresh child approval (${childHeader ? "child header" : "rootOf only"})`, { timeout: 3000 }, async () => {
    const queue = createConsentQueue();
    const allowlist = createAllowlistStore();
    const enrolled = Promise.withResolvers();
    const caller = new AbortController();
    const fixture = await createGuardFixture({ approval: "never", treeRoot: root, childHeader, runSignal: caller.signal, allowlist,
      consentQueue: { ...queue, open(input, options) { const ticket = queue.open(input, options); enrolled.resolve(ticket); return ticket; } } });
    const args = { command: "Remove-Item -Recurse fixture-only.txt" };
    await allowlist.add({ sessionId: fixture.root, exec: { name: "pwsh", arguments: args }, executionCwd: fixture.root });
    const call = fixture.run("pwsh", args);
    try {
      const ticket = await Promise.race([enrolled.promise, call.then(() => assert.fail("legacy grant bypassed the live child queue"))]);
      assert.equal(fixture.sideEffects, 0);
      assert.equal((await panel(queue, allowlist)(root.id, { id: ticket.id, action: "reject" })).status, 200);
      assert.equal((await call).decision.info.reason, "plugin-survey-rejected");
      assert.equal(fixture.sideEffects, 0);
      const [old] = await allowlist.list(fixture.root);
      assert.equal(old.hits, 0, "old data was neither consulted nor destructively migrated");
    } finally {
      caller.abort();
      await call.catch(() => {});
      await fixture.cleanup();
    }
  });
}

test("an unverified child is not downgraded to a legacy signature-only ticket", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const fixture = await createGuardFixture({ approval: "never", treeRoot: root, allowlist, consentQueue: queue });
  try {
    fixture.services.subagents.rootOf = () => { throw new Error("not live"); };
    const { decision } = await fixture.run("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" });
    assert.equal(decision.kind, "deny");
    assert.equal(queue.size(), 0);
    assert.equal(fixture.sideEffects, 0);
  } finally { await fixture.cleanup(); }
});

test("disposing the guard wakes a waiting child without aborting its caller", { timeout: 3000 }, async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const caller = new AbortController();
  const enrolled = Promise.withResolvers();
  const fixture = await createGuardFixture({ approval: "never", treeRoot: root, runSignal: caller.signal, allowlist,
    consentQueue: { ...queue, open(input, options) { const ticket = queue.open(input, options); enrolled.resolve(ticket); return ticket; } } });
  const call = fixture.run("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" });
  try {
    await Promise.race([enrolled.promise, call.then(() => assert.fail("expected a pending child ticket"))]);
    fixture.dispose();
    const outcome = await Promise.race([call, delay(300, null)]);
    assert.ok(outcome, "disposing the guard must wake the child rather than wait for the ticket budget");
    assert.equal(outcome.decision.kind, "deny");
    assert.equal(outcome.decision.info.reason, "review-cancelled");
    assert.equal(caller.signal.aborted, false);
    assert.equal(fixture.sideEffects, 0);
    assert.deepEqual(await allowlist.list(), []);
  } finally {
    caller.abort();
    await call.catch(() => {});
    await fixture.cleanup();
  }
});

for (const treeRoot of [root, undefined]) {
  test(`an approved ${treeRoot ? "child" : "root"} cannot dispatch if the guard unloads during the final audit`, { timeout: 3000 }, async () => {
    const queue = createConsentQueue();
    const allowlist = createAllowlistStore();
    const caller = new AbortController();
    const enrolled = Promise.withResolvers();
    const inAudit = Promise.withResolvers();
    const releaseAudit = Promise.withResolvers();
    const fixture = await createGuardFixture({ approval: "never", treeRoot, runSignal: caller.signal, allowlist,
      consentQueue: { ...queue, open(input, options) { const ticket = queue.open(input, options); enrolled.resolve(ticket); return ticket; } },
      async onDecision({ audit }) {
        if (audit.reasonCode !== "plugin-survey-approved") return;
        inAudit.resolve();
        await releaseAudit.promise;
      } });
    const call = fixture.run("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" });
    try {
      const ticket = await Promise.race([enrolled.promise, call.then(() => assert.fail("expected a pending ticket"))]);
      const approved = await panel(queue, allowlist)(treeRoot?.id ?? fixture.root, { id: ticket.id, action: "approve" });
      assert.equal(approved.status, 200);
      await Promise.race([inAudit.promise, call.then(() => assert.fail("expected the audit boundary"))]);
      fixture.dispose();
      releaseAudit.resolve();
      const { decision } = await call;
      assert.equal(decision.kind, "deny");
      assert.equal(decision.info.reason, "review-cancelled");
      const [candidate, correction] = fixture.records.map(({ audit }) => audit);
      assert.equal(candidate.childDispatch, treeRoot ? "pending-host" : undefined);
      assert.equal(correction.childDispatch, treeRoot ? "aborted-before-host" : undefined);
      assert.equal(correction.supersedesAuditId, candidate.auditId);
      assert.equal(caller.signal.aborted, false);
      assert.equal(fixture.sideEffects, 0);
    } finally {
      caller.abort();
      releaseAudit.resolve();
      await call.catch(() => {});
      await fixture.cleanup();
    }
  });
}

test("live panel tickets close on timeout or caller cancellation", async () => {
  const queue = createConsentQueue({ ttlMs: 25 });
  const input = { sessionId: "fixture-child", rootSessionId: root.id, tool: fixtureTool, signature: "synthetic" };
  const expired = queue.open(input, { timeoutMs: 100 });
  assert.deepEqual(await expired.settled, { status: "timed-out" });
  assert.equal(queue.take(expired.id, "approve"), undefined);
  const caller = new AbortController();
  const cancelled = queue.open(input, { signal: caller.signal, timeoutMs: 100 });
  caller.abort();
  assert.deepEqual(await cancelled.settled, { status: "cancelled" });
  assert.equal(queue.decision(cancelled.id), undefined);
});

test("only an admitted answering browser owner can list or decide a ticket", async () => {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const ticket = queue.open({ sessionId: root.id, tool: fixtureTool, signature: "synthetic" }, { timeoutMs: 1000 });
  const post = { id: ticket.id, action: "approve" };
  for (const [admission, status] of [
    [{ rejection: 401 }, 401], [{ rejection: 403 }, 403],
    [{ peer: { ...browserPeer, interactions: "none" } }, 403],
    [{ peer: { ...browserPeer, id: "api-owner" } }, 403],
    [{ peer: { ...browserPeer, principal: { kind: "guest" } } }, 403],
  ]) {
    const fetch = panel(queue, allowlist, () => true, { browserPeer, admit: () => admission });
    assert.equal((await fetch(root.id)).status, status);
    assert.equal((await fetch(root.id, post)).status, status);
    assert.equal((await fetch(undefined)).status, status);
    assert.equal((await fetch(undefined, post)).status, status);
  }
  assert.deepEqual(await allowlist.list(), []);
  assert.equal(queue.list(root.id).length, 1);
  assert.equal((await panel(queue, allowlist)(root.id, post)).status, 200);
});

test("same-signature child calls have independent live tickets", async () => {
  let time = 1000;
  const queue = createConsentQueue({ now: () => time, monotonicNow: () => time });
  const fetch = panel(queue, {});
  const input = { sessionId: "fixture-child", rootSessionId: root.id, tool: fixtureTool, signature: "synthetic", code: "x".repeat(2001) };
  const first = queue.open(input, { timeoutMs: 100 });
  const second = queue.open(input, { timeoutMs: 100 });
  try {
    assert.notEqual(first.id, second.id);
    const cards = (await (await fetch(root.id)).json()).pending;
    assert.equal(cards.length, 2);
    assert.ok(cards.every((card) => card.codeTruncated === true && !("signature" in card) && !("signal" in card)));
    const statuses = await Promise.all([1, 2].map(async () => (await fetch(root.id, { id: first.id, action: "approve" })).status));
    assert.deepEqual(statuses.sort(), [200, 404]);
    assert.deepEqual(await first.settled, { status: "decided", action: "approve" });
    assert.deepEqual(queue.list(root.id).map(({ id }) => id), [second.id]);
    time = second.expiresAt;
    assert.deepEqual(queue.list(root.id), []);
    // 过期票答 410（来晚了），而不是 404 那个「已结算」固定错误体——后者会让调用方
    // 以为这张票被别人批准过。
    assert.equal((await fetch(root.id, { id: second.id, action: "approve" })).status, 410);
    assert.deepEqual(await second.settled, { status: "timed-out" });
  } finally { queue.dispose(); }
});

test("global browser view forwards exact feedback once and cannot settle compatibility entries", async () => {
  const queue = createConsentQueue();
  const input = { sessionId: root.id, tool: fixtureTool, signature: "synthetic" };
  const legacy = queue.add(input);
  const ticket = queue.open(input, { timeoutMs: 1000 });
  const fetch = panel(queue, {});
  try {
    const feedback = "  return  with edits\n  保留正文  ";
    assert.deepEqual((await (await fetch()).json()).pending.map(({ id }) => id), [ticket.id]);
    assert.equal((await fetch(undefined, { id: legacy.id, action: "approve" })).status, 404);
    assert.equal((await fetch(undefined, { id: ticket.id, action: "return" })).status, 404);
    assert.equal((await fetch(undefined, { id: ticket.id, action: "return", feedback })).status, 200);
    assert.deepEqual(await ticket.settled, { status: "decided", action: "return", feedback });
    assert.equal((await fetch(undefined, { id: ticket.id, action: "return", feedback })).status, 404);
  } finally { queue.dispose(); }
});

test("an expired live ticket answers 410 instead of the settled-404 body", async () => {
  // 往返的是同一件事：过期票已经被移出队列，若答固定 404 体，调用方会以为有人批过了。
  let mono = 1000;
  const queue = createConsentQueue({ ttlMs: 25, monotonicNow: () => mono });
  const ticket = queue.open({ sessionId: "fixture-own", tool: fixtureTool, signature: "synthetic" }, { timeoutMs: 100 });
  mono += 1000; // 越过 waiter 的 deadline
  const fetch = panel(queue, createAllowlistStore());
  const late = await fetch("fixture-own", { id: ticket.id, action: "approve" });
  assert.equal(late.status, 410);
  assert.deepEqual(await late.json(), { error: "ticket expired" });
  const unknown = await fetch("fixture-own", { id: "never-existed", action: "approve" });
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: "unknown request or action" });
});

test("an expired ticket from another session is not disclosed to a foreign viewer", async () => {
  // 会话隔离：410「来晚了」本身也是信息——不能让人借它反推出别会话的票存在且已过期。
  let mono = 1000;
  const queue = createConsentQueue({ ttlMs: 25, monotonicNow: () => mono });
  const ticket = queue.open({ sessionId: "session-owner", tool: fixtureTool, signature: "synthetic" }, { timeoutMs: 100 });
  mono += 1000;
  const fetch = panel(queue, {});
  const foreign = await fetch("session-stranger", { id: ticket.id, action: "approve" });
  assert.equal(foreign.status, 404, "a foreign viewer must not learn that this ticket expired");
  assert.deepEqual(await foreign.json(), { error: "unknown request or action" });
  const owner = await fetch("session-owner", { id: ticket.id, action: "approve" });
  assert.equal(owner.status, 410, "the owning session still learns that it was too late");
  assert.deepEqual(await owner.json(), { error: "ticket expired" });
});

test("the allowlist admin surface requires the owner browser for list and delete", async () => {
  // GUARD-006：放行规则决定哪些签名免审，列举与删除都是改变授权结果的写面，
  // 不能由 API owner（或任何非本浏览器主体）静默操作。
  const removed = [];
  const allowlist = {
    list: async (sessionId) => [{ id: "rule-1", sessionId: sessionId ?? "session-x" }],
    remove: async (id) => { removed.push(id); return true; },
    clearSession: async (sessionId) => { removed.push(`session:${sessionId}`); return 2; },
  };
  const make = (connection) => createAllowlistRoute({ connection, allowlist, reloadConfig: async () => {}, enabled: () => true });
  const call = (route, method, query = "") => route.fetch(new Request(`http://fixture.invalid${route.path}${query}`, { method }));

  for (const [admission, status] of [
    [{ rejection: 401 }, 401],
    [{ rejection: 403 }, 403],
    [{ peer: { ...browserPeer, interactions: "none" } }, 403],
    [{ peer: { ...browserPeer, id: "api-owner" } }, 403],
    [{ peer: { ...browserPeer, principal: { kind: "guest" } } }, 403],
  ]) {
    const route = make({ browserPeer, admit: () => admission });
    assert.equal((await call(route, "GET")).status, status);
    assert.equal((await call(route, "DELETE", "?id=rule-1")).status, status);
  }
  assert.deepEqual(removed, [], "no un-admitted surface may delete a rule");

  const route = make(browser);
  const list = await call(route, "GET", "?sessionId=session-a");
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).entries.map((entry) => entry.id), ["rule-1"]);
  assert.equal((await call(route, "DELETE", "?id=rule-1")).status, 200);
  assert.equal((await call(route, "DELETE", "?sessionId=session-a")).status, 200);
  assert.deepEqual(removed, ["rule-1", "session:session-a"]);
  assert.equal((await call(route, "DELETE")).status, 400, "no target is a client error, not a silent success");
});
