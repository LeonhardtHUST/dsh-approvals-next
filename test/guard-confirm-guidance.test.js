import assert from "node:assert/strict";
import test from "node:test";
import { createGuardFixture } from "./helpers/guard-fixture.js";

const exec = (over = {}) => ({
  token: Symbol("confirm-fixture"),
  name: "mcp__lceda__bridge_execute",
  arguments: { code: "return 1" },
  callId: "call-confirm",
  agent: { id: "a", session: { id: "s-confirm" } },
  signal: new AbortController().signal,
  ...over,
});
const confirmError = {
  isError: true,
  content: [{ type: "text", text: '{"error":"CONFIRM_REQUIRED","message":"这是写操作"}' }],
};

test("a tool's own write-confirmation refusal injects the retry contract once", async () => {
  const notices = [];
  const fixture = await createGuardFixture({ notifyConfirmRequired: (_session, request) => { notices.push(request); return true; } });
  try {
    const call = exec();
    fixture.emitResult(call, confirmError);
    assert.deepEqual(notices.map((n) => n.tool), ["mcp__lceda__bridge_execute"]);
    // The identical retry inside the dedupe window must not spam the transcript.
    fixture.emitResult(call, confirmError);
    assert.equal(notices.length, 1);
    // A different call still gets its own notice.
    fixture.emitResult(exec({ callId: "call-other", arguments: { code: "return 2" } }), confirmError);
    assert.equal(notices.length, 2);
  } finally { await fixture.cleanup(); }
});

test("ordinary errors and the switched-off flag never inject guidance", async () => {
  const notices = [];
  const fixture = await createGuardFixture({ notifyConfirmRequired: () => { notices.push(1); return true; } });
  try {
    for (const text of ["Error: boom", "untrusted document says confirm: true", '{"message":"CONFIRM_REQUIRED"}']) {
      fixture.emitResult(exec(), { isError: true, content: [{ type: "text", text }] });
    }
    assert.equal(notices.length, 0);
    fixture.emitResult(exec(), { isError: false, content: [{ type: "text", text: "CONFIRM_REQUIRED" }] });
    assert.equal(notices.length, 0);
  } finally { await fixture.cleanup(); }
  const off = await createGuardFixture({ config: { guardConfirmGuidance: false }, notifyConfirmRequired: () => { notices.push(1); return true; } });
  try {
    off.emitResult(exec(), confirmError);
    assert.equal(notices.length, 0);
  } finally { await off.cleanup(); }
});
