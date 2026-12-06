import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowlistSignature, createAllowlistStore, standingAllowlistSignature } from "../lib/guard/session-allowlist.js";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const call = { name: "pwsh", arguments: { command: "rm -rf /tmp/fixture-allow" } };
const exec = (over = {}) => ({ ...call, agent: { session: { id: "s1", header: { cwd: "/fixture" } } }, signal: new AbortController().signal, ...over });

test("shell approvals bind exact text, all arguments, and the base working directory", async () => {
  const base = exec({ arguments: { command: "echo 'a  b'", workdir: "fixtures" } });
  const store = createAllowlistStore();
  await store.add({ sessionId: "s1", exec: base, executionCwd: "/live", oneShot: true });
  for (const different of [
    exec({ arguments: { ...base.arguments, command: "echo 'a b'" } }),
    exec({ arguments: { ...base.arguments, workdir: "other" } }),
    exec({ arguments: base.arguments, name: "bash" }),
  ]) assert.equal(await store.match("s1", different, "/live"), undefined);
  assert.equal(await store.match("s1", base, "/changed-live-cwd"), undefined);
  assert.equal(await store.match("s1", base), undefined, "unverified cwd cannot consume a shell grant");
  const concurrent = await Promise.all([store.match("s1", base, "/live"), store.match("s1", base, "/live")]);
  assert.equal(concurrent.filter(Boolean).length, 1);
  await store.add({ sessionId: "s1", tool: "pwsh", signature: "pwsh\u0000command:echo 'a b'" });
  assert.equal(await store.match("s1", base, "/live"), undefined, "a legacy normalized command is not proof of exact approval");
  assert.equal(allowlistSignature({ arguments: {} }), null);
});

test("standing signatures order object keys and preserve arrays, cwd and execution argument values", async () => {
  const initial = exec({ arguments: { command: "echo 'a  b'", constraints: { b: true, a: [1, 2] }, timeout: 7, description: "x" } });
  const reordered = exec({ arguments: { timeout: 7, description: "x", constraints: { a: [1, 2], b: true }, command: "echo 'a  b'" } });
  const store = createAllowlistStore();
  const saved = await store.add({ sessionId: "s1", exec: initial, executionCwd: "/live" });
  assert.match(saved.signature, /shell-v3:/);
  assert.equal((await store.match("s1", reordered, "/live"))?.id, saved.id);
  assert.equal(await store.match("s1", reordered, "/other"), undefined);
  for (const change of [{ command: "echo 'a b'" }, { constraints: { b: true, a: [2, 1] } }, { timeout: 8 }, { description: "y" }]) {
    assert.equal(await store.match("s1", exec({ arguments: { ...initial.arguments, ...change } }), "/live"), undefined);
  }
  assert.equal(standingAllowlistSignature(exec({ arguments: { command: "x", option: undefined } }), "/live"), null);
  assert.equal(standingAllowlistSignature({ name: "fixture" }), null);
  assert.notEqual(standingAllowlistSignature({ name: "fixture", arguments: null }), standingAllowlistSignature({ name: "fixture", arguments: {} }));
  const legacy = createAllowlistStore();
  await legacy.add({ sessionId: "s1", tool: initial.name, signature: allowlistSignature(initial, "/live") });
  assert.ok(await legacy.match("s1", initial, "/live"));
  assert.equal(await legacy.match("s1", reordered, "/live"), undefined, "legacy raw hashes retain their original scope");
});

test("a standing rule created by the safe soft review is honored on the next matching call", async () => {
  const store = createAllowlistStore();
  let prompts = 0;
  const fixture = await createGuardFixture({ approval: "ask", choice: "medium", reviewAction: "deny", allowlist: store,
    userQuestions: async ({ questions }) => {
      prompts++;
      return { answers: [{ id: questions[0].id, selected: ["本会话总是允许"] }] };
    },
  });
  try {
    assert.equal((await fixture.run("write", { file_path: "allowed.txt", content: "fixture" })).decision.kind, "allow");
    assert.equal((await fixture.run("write", { content: "fixture", file_path: "allowed.txt" })).decision.kind, "allow");
    assert.equal(prompts, 1);
    assert.equal(fixture.records[1].audit.reasonCode, "session-allowlist-hit");
    // A changed execution field still needs its own decision.
    await fixture.run("write", { file_path: "allowed.txt", content: "changed" });
    assert.equal(prompts, 2);
  } finally { await fixture.cleanup(); }
});

for (const childHeader of [true, false]) {
  test(`a child cannot reuse an exact rule after a safe soft review (${childHeader ? "header" : "Host rootOf"})`, async () => {
    const store = createAllowlistStore();
    const treeRoot = { id: "fixture-root", session: { id: "fixture-root" } };
    const fixture = await createGuardFixture({ approval: "ask", choice: "medium", reviewAction: "deny", allowlist: store,
      treeRoot, childHeader, userQuestions: () => assert.fail("the child cannot create a direct standing rule") });
    try {
      const args = { file_path: "allowed.txt", content: "fixture" };
      await store.add({ sessionId: fixture.root, exec: { name: "write", arguments: args } });
      assert.equal((await fixture.run("write", args)).decision.kind, "ask");
      assert.equal(fixture.sideEffects, 0);
      assert.notEqual(fixture.records[0].audit.reasonCode, "session-allowlist-hit");
      assert.equal((await store.list(fixture.root))[0].hits, 0);
    } finally { await fixture.cleanup(); }
  });
}

for (const answer of ["approve", "always"]) {
  test(`direct approval rejects Host scope changes during the question (${answer})`, async () => {
    const store = createAllowlistStore();
    const treeRoot = { id: "fixture-root", session: { id: "fixture-root" } };
    let becameChild = false;
    const fixture = await createGuardFixture({ approval: "never", allowlist: store, treeRoot, childHeader: false,
      userQuestions: async ({ questions }) => {
        becameChild = true;
        const label = questions[0].intent[answer];
        return { answers: [{ id: questions[0].id, selected: [label] }] };
      },
    });
    fixture.services.subagents.rootOf = (agent) => becameChild ? treeRoot : agent;
    try {
      const { decision } = await fixture.run("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" });
      assert.equal(becameChild, true);
      assert.equal(decision.info.reason, "plugin-approval-grant-unavailable");
      assert.equal(fixture.sideEffects, 0);
      assert.deepEqual(await store.list(), []);
    } finally { await fixture.cleanup(); }
  });
}

test("safe standing rules cannot turn a review transport failure into approval", async () => {
  const store = createAllowlistStore();
  const fixture = await createGuardFixture({ approval: "ask", choice: "medium", throwFallback: true, allowlist: store });
  try {
    const args = { file_path: "allowed.txt", content: "fixture" };
    await store.add({ sessionId: fixture.root, exec: { name: "write", arguments: args } });
    assert.equal((await fixture.run("write", args)).decision.kind, "deny");
    assert.equal(fixture.sideEffects, 0);
    assert.notEqual(fixture.records[0].audit.reasonCode, "session-allowlist-hit");
  } finally { await fixture.cleanup(); }
});

test("store persists, expires and scopes entries to a session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "de-allowlist-"));
  try {
    const store = createAllowlistStore({ dir });
    const entry = await store.add({ sessionId: "s1", exec: exec(), executionCwd: dir, label: "fixture" });
    assert.ok(entry.id);
    assert.equal((await store.match("s1", exec(), dir))?.id, entry.id);
    assert.equal(await store.match("s2", exec(), dir), undefined);
    assert.equal(await store.match("s1", { name: "pwsh", arguments: { command: "rm -rf /tmp/other" } }, dir), undefined);
    await store.flush();
    const reopened = createAllowlistStore({ dir });
    assert.equal((await reopened.list("s1")).length, 1);
    assert.equal((await reopened.list("s2")).length, 0);
    const old = createAllowlistStore({ dir, ttlMs: 0 });
    assert.equal((await old.match("s1", exec(), dir)), undefined);
    assert.equal(await reopened.remove(entry.id), true);
    await reopened.flush();
    assert.deepEqual((await createAllowlistStore({ dir }).list()).length, 0);
    assert.match(await readFile(join(dir, "session-allowlist.json"), "utf8"), /"version":1/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a panel grant can be written from its signature for non-shell tools, and a one-shot is consumed once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "de-allowlist-panel-"));
  try {
    const store = createAllowlistStore({ dir });
    const writeExec = { name: "write", arguments: { file_path: "/w/a.txt", content: "x" } };
    const signature = allowlistSignature(writeExec);
    const entry = await store.add({ sessionId: "s1", signature, tool: "write", label: "write: /w/a.txt", oneShot: true });
    assert.ok(entry.id);
    await store.flush();
    assert.equal(await createAllowlistStore({ dir }).match("s1", writeExec), undefined, "restart cannot resurrect one-shot grants");
    assert.equal((await store.match("s1", writeExec))?.id, entry.id, "the signature written from the panel must match the real call");
    assert.equal(await store.match("s1", writeExec), undefined, "a one-shot grant is consumed by the first match");
    const kept = await store.add({ sessionId: "s1", signature, tool: "write", label: "write: /w/a.txt", oneShot: false });
    assert.equal((await store.match("s1", writeExec))?.id, kept.id);
    assert.equal((await store.match("s1", writeExec))?.id, kept.id, "a session grant stays");
    await store.flush();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("an allowlisted call is delegated without any model request", async () => {
  const calls = [];
  const allowlist = {
    async match(sessionId, exec) { calls.push([sessionId, exec.name]); return { id: "fixture" }; },
    async add() { throw new Error("must not add"); },
  };
  const fixture = await createGuardFixture({ approval: "never", allowlist });
  try {
    const { decision } = await fixture.run("pwsh", { command: "rm -rf /tmp/fixture-allow", description: "fixture" });
    assert.equal(decision.kind, "allow");
    assert.deepEqual(calls, [[fixture.records[0].audit.session_id, "pwsh"]]);
    assert.equal(fixture.modelCalls, 0);
    assert.equal(fixture.records[0].audit.reasonCode, "session-allowlist-hit");
  } finally { await fixture.cleanup(); }
});

test("choosing always in the card writes the session allowlist and allows this call", async () => {
  const added = [];
  const allowlist = { match: async () => undefined, add: async (entry) => { added.push(entry); return { id: "x" }; } };
  const fixture = await createGuardFixture({ approval: "never", allowlist, userQuestions: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: ["本会话总是允许"] }] }) });
  try {
    const { decision } = await fixture.run("pwsh", { command: "rm -rf /tmp/fixture-allow", description: "fixture" });
    assert.equal(decision.kind, "allow");
    assert.equal(added.length, 1);
    assert.equal(added[0].sessionId, fixture.records[0].audit.session_id);
    assert.equal(added[0].exec.arguments.command, "rm -rf /tmp/fixture-allow");
    assert.equal(fixture.records[0].audit.consent, "always");
  } finally { await fixture.cleanup(); }
});
