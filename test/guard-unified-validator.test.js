import assert from "node:assert/strict";
import test from "node:test";
import { createUnifiedValidator } from "../lib/guard/unified-validator.js";
import {
  createBoundedDestructiveValidator,
  createMandatoryApprovalValidator,
  createMandatoryDenyValidator,
  createOutsideWorkspaceValidator,
  createSafeLocalSandboxValidator,
  createVerifiedLocalValidator,
  BOUNDED_DESTRUCTIVE_CHECK_IDS,
  MANDATORY_APPROVAL_CHECK_IDS,
  MANDATORY_DENY_CHECK_IDS,
  OUTSIDE_WORKSPACE_CHECK_IDS,
  SAFE_LOCAL_SANDBOX_CHECK_IDS,
  VERIFIED_LOCAL_CHECK_IDS,
} from "../lib/guard/unified-validator.js";

test("all checks passing yields ok with no failures", () => {
  const seen = [];
  const validator = createUnifiedValidator([
    { id: "shape", run: (input) => (seen.push(["shape", input]), { ok: true }) },
    { id: "policy", run: () => ({ ok: true }) },
  ]);

  const result = validator.validate({ tool: "read" });

  assert.deepEqual(seen, [["shape", { tool: "read" }]]);
  assert.deepEqual(result, { ok: true, failures: [] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
});

test("one failing check surfaces its id and code", () => {
  const validator = createUnifiedValidator([
    { id: "shape", run: () => ({ ok: true }) },
    { id: "policy", run: () => ({ ok: false, code: "denied" }) },
  ]);

  const result = validator.validate({});

  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, [{ id: "policy", code: "denied" }]);
});

test("multiple failures keep check order and later checks still run", () => {
  const calls = [];
  const validator = createUnifiedValidator([
    { id: "first", run: () => (calls.push("first"), { ok: false, code: "one" }) },
    { id: "middle", run: () => (calls.push("middle"), { ok: true }) },
    { id: "last", run: () => (calls.push("last"), { ok: false, code: "three" }) },
  ]);

  const result = validator.validate({});

  assert.deepEqual(calls, ["first", "middle", "last"]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, [
    { id: "first", code: "one" },
    { id: "last", code: "three" },
  ]);
});

test("a throwing check is reported as check_threw without aborting the run", () => {
  const calls = [];
  const validator = createUnifiedValidator([
    { id: "boom", run: () => { calls.push("boom"); throw new Error("exploded"); } },
    { id: "after", run: () => (calls.push("after"), { ok: true }) },
    { id: "also", run: () => (calls.push("also"), { ok: false, code: "bad" }) },
  ]);

  const result = validator.validate({});

  assert.deepEqual(calls, ["boom", "after", "also"]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, [
    { id: "boom", code: "check_threw" },
    { id: "also", code: "bad" },
  ]);
});

test("non-object results and non-boolean ok are invalid_result", () => {
  const cases = [
    ["undefined", () => undefined],
    ["null", () => null],
    ["string", () => "ok"],
    ["number", () => 1],
    ["missing-ok", () => ({ code: "denied" })],
    ["string-ok", () => ({ ok: "true" })],
    ["null-ok", () => ({ ok: null })],
  ];

  for (const [id, run] of cases) {
    const validator = createUnifiedValidator([{ id, run }]);
    const result = validator.validate({});
    assert.equal(result.ok, false, id);
    assert.deepEqual(result.failures, [{ id, code: "invalid_result" }], id);
  }
});

test("empty, unknown or non-array checks always fail closed with no_checks", () => {
  for (const checks of [[], undefined, null, {}, "checks", 0]) {
    const validator = createUnifiedValidator(checks);
    const first = validator.validate({ tool: "read" });
    const second = validator.validate(undefined);
    assert.equal(first.ok, false);
    assert.equal(second.ok, false);
    assert.deepEqual(first.failures, [{ id: "no_checks", code: "no_checks" }]);
    assert.deepEqual(second.failures, [{ id: "no_checks", code: "no_checks" }]);
  }
});

test("result, failures array and failure entries are frozen", () => {
  const passing = createUnifiedValidator([{ id: "a", run: () => ({ ok: true }) }]).validate({});
  assert.ok(Object.isFrozen(passing));
  assert.ok(Object.isFrozen(passing.failures));

  const failing = createUnifiedValidator([
    { id: "a", run: () => ({ ok: false, code: "bad" }) },
    { id: "b", run: () => { throw new Error("threw"); } },
  ]).validate({});
  const failures = failing.failures;
  assert.ok(Object.isFrozen(failing));
  assert.ok(Object.isFrozen(failures));
  assert.ok(Object.isFrozen(failures[0]));
  assert.ok(Object.isFrozen(failures[1]));
  assert.throws(() => failures.push("x"), TypeError);

  const noChecks = createUnifiedValidator([]).validate({});
  assert.ok(Object.isFrozen(noChecks));
  assert.ok(Object.isFrozen(noChecks.failures));
  assert.ok(Object.isFrozen(noChecks.failures[0]));
});

test("non-object input is passed through untouched and reported by checks", () => {
  const seen = [];
  const validator = createUnifiedValidator([
    {
      id: "shape",
      run(input) {
        seen.push(input);
        const shaped = input !== null && typeof input === "object" && !Array.isArray(input);
        return shaped ? { ok: true } : { ok: false, code: "invalid_input" };
      },
    },
  ]);

  for (const input of [null, undefined, "text", 42, [1, 2]]) {
    const result = validator.validate(input);
    assert.equal(result.ok, false);
    assert.deepEqual(result.failures, [{ id: "shape", code: "invalid_input" }]);
  }

  assert.deepEqual(seen, [null, undefined, "text", 42, [1, 2]]);
});

test("a failing check without a usable code falls back to failed", () => {
  const validator = createUnifiedValidator([
    { id: "silent", run: () => ({ ok: false }) },
    { id: "blank", run: () => ({ ok: false, code: "  " }) },
  ]);

  const result = validator.validate({});

  assert.deepEqual(result.failures, [
    { id: "silent", code: "failed" },
    { id: "blank", code: "failed" },
  ]);
  assert.ok(Object.isFrozen(result.failures[0]));
});

test("check list is snapshotted; later mutation does not change behavior", () => {
  const runs = [];
  const checks = [{ id: "a", run: () => (runs.push("a"), { ok: true }) }];
  const validator = createUnifiedValidator(checks);
  checks.push({ id: "b", run: () => (runs.push("b"), { ok: false, code: "mutated" }) });

  const result = validator.validate({});

  assert.deepEqual(runs, ["a"]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
});

test("a malformed check fails the whole validator closed instead of being skipped", () => {
  const good = { id: "good", run: () => ({ ok: true }) };
  for (const bad of [{ id: "", run: () => ({ ok: true }) }, { id: "x" }, { run: () => ({ ok: true }) }, null, { id: "x", run: 1 }]) {
    const validator = createUnifiedValidator([good, bad]);
    assert.deepEqual(validator.validate({}), { ok: false, failures: [{ id: "no_checks", code: "no_checks" }] });
  }
});

test("the configuration-error result is frozen and identical across calls", () => {
  const validator = createUnifiedValidator([]);
  const first = validator.validate({});
  const second = validator.validate({});
  assert.equal(first, second);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.failures), true);
});

test("the allowlist grant validator refuses a child caller and a moved shell cwd", async () => {
  const { createAllowlistGrantValidator, ALLOWLIST_GRANT_CHECK_IDS } = await import('../lib/guard/unified-validator.js');
  const validator = createAllowlistGrantValidator();
  assert.deepEqual([...ALLOWLIST_GRANT_CHECK_IDS], ['not-child-caller', 'shell-cwd-stable']);
  assert.deepEqual(validator.validate({ child: false, cwdStable: true }), { ok: true, failures: [] });
  assert.deepEqual(validator.validate({ child: true, cwdStable: true }),
    { ok: false, failures: [{ id: 'not-child-caller', code: 'child-caller' }] });
  assert.deepEqual(validator.validate({ child: false, cwdStable: false }),
    { ok: false, failures: [{ id: 'shell-cwd-stable', code: 'cwd-changed' }] });
  assert.deepEqual(validator.validate({ child: true, cwdStable: false }).failures.map(f => f.id),
    ['not-child-caller', 'shell-cwd-stable'], 'both refusals are reported in order');
  assert.deepEqual(validator.validate({}), { ok: false, failures: [
    { id: 'not-child-caller', code: 'child-caller' }, { id: 'shell-cwd-stable', code: 'cwd-changed' }] },
  'missing input is refused, never treated as a pass');
});

test("the verified-local validator passes every verified local kind", () => {
  const validator = createVerifiedLocalValidator();
  assert.deepEqual([...VERIFIED_LOCAL_CHECK_IDS], ["mandatory-safe", "verified-local-kind"]);
  for (const effectKind of ["read_local", "internal_message", "internal_state"]) {
    assert.deepEqual(validator.validate({ mandatoryStatus: "safe", effectKind }), { ok: true, failures: [] }, effectKind);
  }
});

test("the verified-local validator refuses one unmet condition", () => {
  const validator = createVerifiedLocalValidator();
  assert.deepEqual(validator.validate({ mandatoryStatus: "requires_approval", effectKind: "read_local" }),
    { ok: false, failures: [{ id: "mandatory-safe", code: "mandatory-not-safe" }] });
  assert.deepEqual(validator.validate({ mandatoryStatus: "safe", effectKind: "write_workspace" }),
    { ok: false, failures: [{ id: "verified-local-kind", code: "effect-not-verified-local" }] });
  assert.deepEqual(validator.validate({ mandatoryStatus: "deny", effectKind: "destructive" }).failures.map(f => f.id),
    ["mandatory-safe", "verified-local-kind"], "both refusals are reported in order");
});

test("the verified-local validator refuses missing fields instead of passing", () => {
  const validator = createVerifiedLocalValidator();
  assert.deepEqual(validator.validate({}), { ok: false, failures: [
    { id: "mandatory-safe", code: "mandatory-not-safe" },
    { id: "verified-local-kind", code: "effect-not-verified-local" }] });
  assert.deepEqual(validator.validate({ mandatoryStatus: "safe" }).failures,
    [{ id: "verified-local-kind", code: "effect-not-verified-local" }]);
  assert.deepEqual(validator.validate({ effectKind: "read_local" }).failures,
    [{ id: "mandatory-safe", code: "mandatory-not-safe" }]);
  const undef = validator.validate(undefined);
  assert.equal(undef.ok, false);
  assert.deepEqual(undef.failures.map(f => f.code), ["check_threw", "check_threw"]);
});

test("the bounded-destructive validator passes the full predicate", () => {
  const validator = createBoundedDestructiveValidator();
  assert.deepEqual([...BOUNDED_DESTRUCTIVE_CHECK_IDS], [
    "policy-enforcing", "point-mode-enforce", "approval-unavailable",
    "mandatory-safe", "destructive-effect", "bounded-local-exemption",
  ]);
  assert.deepEqual(validator.validate({
    enforcingPolicy: true,
    pointMode: "enforce",
    approvalAvailable: false,
    mandatoryStatus: "safe",
    effectKind: "destructive",
    exemptionKind: "bounded-local-destructive",
  }), { ok: true, failures: [] });
});

test("the bounded-destructive validator refuses each single unmet condition", () => {
  const validator = createBoundedDestructiveValidator();
  const passing = {
    enforcingPolicy: true,
    pointMode: "enforce",
    approvalAvailable: false,
    mandatoryStatus: "safe",
    effectKind: "destructive",
    exemptionKind: "bounded-local-destructive",
  };
  const cases = [
    ["policy-enforcing", { enforcingPolicy: false }, "policy-not-enforcing"],
    ["point-mode-enforce", { pointMode: "observe" }, "point-mode-not-enforce"],
    ["approval-unavailable", { approvalAvailable: true }, "approval-channel-available"],
    ["mandatory-safe", { mandatoryStatus: "requires_approval" }, "mandatory-not-safe"],
    ["destructive-effect", { effectKind: "write_workspace" }, "effect-not-destructive"],
    ["bounded-local-exemption", { exemptionKind: undefined }, "exemption-not-bounded-local"],
  ];

  for (const [id, patch, code] of cases) {
    assert.deepEqual(validator.validate({ ...passing, ...patch }),
      { ok: false, failures: [{ id, code }] }, id);
  }
});

test("the bounded-destructive validator refuses missing or ambiguous booleans", () => {
  const validator = createBoundedDestructiveValidator();
  const ids = ["policy-enforcing", "point-mode-enforce", "approval-unavailable",
    "mandatory-safe", "destructive-effect", "bounded-local-exemption"];

  assert.deepEqual(validator.validate({}).failures.map(f => f.id), ids,
    "no input at all refuses every predicate, never passes");
  for (const input of [
    { enforcingPolicy: undefined, pointMode: "enforce", approvalAvailable: false, mandatoryStatus: "safe", effectKind: "destructive", exemptionKind: "bounded-local-destructive" },
    { enforcingPolicy: true, pointMode: "enforce", approvalAvailable: "unknown", mandatoryStatus: "safe", effectKind: "destructive", exemptionKind: "bounded-local-destructive" },
    { enforcingPolicy: true, pointMode: "enforce", approvalAvailable: undefined, mandatoryStatus: "safe", effectKind: "destructive", exemptionKind: "bounded-local-destructive" },
  ]) {
    assert.equal(validator.validate(input).ok, false);
  }
  assert.deepEqual(validator.validate({
    enforcingPolicy: true, pointMode: "enforce", approvalAvailable: undefined,
    mandatoryStatus: "safe", effectKind: "destructive", exemptionKind: "bounded-local-destructive",
  }).failures.map(f => f.id), ["approval-unavailable"]);
});

const SAFE_LOCAL_PASSING = {
  pointMode: "enforce",
  policyMode: "enforce",
  approvalAvailable: false,
  mandatoryStatus: "safe",
  effectKind: "write_workspace",
  canonical: "inside",
};

test("the safe-local-sandbox validator passes the full predicate and freezes its ids", () => {
  const validator = createSafeLocalSandboxValidator();
  assert.deepEqual([...SAFE_LOCAL_SANDBOX_CHECK_IDS], [
    "point-mode-enforce", "policy-not-observe", "approval-unavailable",
    "mandatory-safe", "workspace-write-effect", "canonical-inside",
  ]);
  assert.equal(Object.isFrozen(SAFE_LOCAL_SANDBOX_CHECK_IDS), true);
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING }), { ok: true, failures: [] });
});

test("the safe-local-sandbox validator refuses each single unmet condition", () => {
  const validator = createSafeLocalSandboxValidator();
  const cases = [
    ["point-mode-enforce", { pointMode: "observe" }, "point-mode-not-enforce"],
    ["policy-not-observe", { policyMode: "observe" }, "policy-observe"],
    ["approval-unavailable", { approvalAvailable: true }, "approval-channel-available"],
    ["mandatory-safe", { mandatoryStatus: "requires_approval" }, "mandatory-not-safe"],
    ["workspace-write-effect", { effectKind: "destructive" }, "effect-not-workspace-write"],
    ["canonical-inside", { canonical: "outside" }, "canonical-not-inside"],
  ];

  for (const [id, patch, code] of cases) {
    assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, ...patch }),
      { ok: false, failures: [{ id, code }] }, id);
  }
});

test("the safe-local-sandbox validator refuses missing fields instead of passing", () => {
  const validator = createSafeLocalSandboxValidator();
  assert.deepEqual(validator.validate({}).failures.map(f => f.id), [
    "point-mode-enforce", "approval-unavailable", "mandatory-safe",
    "workspace-write-effect", "canonical-inside",
  ], "every missing gate refuses; only the negated policy gate is absent");
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, approvalAvailable: undefined }).failures,
    [{ id: "approval-unavailable", code: "approval-channel-available" }],
    "a missing boolean channel flag refuses, never passes");
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, canonical: undefined }).failures,
    [{ id: "canonical-inside", code: "canonical-not-inside" }]);
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, mandatoryStatus: undefined }).failures,
    [{ id: "mandatory-safe", code: "mandatory-not-safe" }]);
  // The policy gate is a faithful negation, not an equality: the inline
  // predicate was `guardPolicyMode !== "observe"`, which also admitted undefined.
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, policyMode: undefined }),
    { ok: true, failures: [] });
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, policyMode: "enforce" }).ok, true);
  assert.deepEqual(validator.validate({ ...SAFE_LOCAL_PASSING, policyMode: null }).failures, []);
});

test("the outside-workspace validator requires the explicit boolean true", () => {
  const validator = createOutsideWorkspaceValidator();
  assert.deepEqual([...OUTSIDE_WORKSPACE_CHECK_IDS], ["defer-outside-workspace"]);
  assert.equal(Object.isFrozen(OUTSIDE_WORKSPACE_CHECK_IDS), true);
  assert.deepEqual(validator.validate({ deferOutsideWorkspace: true }), { ok: true, failures: [] });
  for (const value of [false, undefined, null, 1, 0, "true", "yes", {}, []]) {
    assert.deepEqual(validator.validate({ deferOutsideWorkspace: value }), {
      ok: false,
      failures: [{ id: "defer-outside-workspace", code: "outside-workspace-not-deferred" }],
    }, String(value));
  }
  assert.deepEqual(validator.validate({}).failures,
    [{ id: "defer-outside-workspace", code: "outside-workspace-not-deferred" }],
    "a missing flag refuses");
});

test("the mandatory-deny validator passes only the enforcing deny gate", () => {
  const validator = createMandatoryDenyValidator();
  assert.deepEqual([...MANDATORY_DENY_CHECK_IDS], ["policy-enforcing", "mandatory-deny"]);
  assert.equal(Object.isFrozen(MANDATORY_DENY_CHECK_IDS), true);
  assert.deepEqual(validator.validate({ enforcingPolicy: true, mandatoryStatus: "deny" }),
    { ok: true, failures: [] });
});

test("the mandatory-deny validator refuses a policy flag that is not the boolean true", () => {
  const validator = createMandatoryDenyValidator();
  for (const value of [false, undefined, null, 1, 0, "true", "yes", {}, []]) {
    assert.deepEqual(validator.validate({ enforcingPolicy: value, mandatoryStatus: "deny" }), {
      ok: false,
      failures: [{ id: "policy-enforcing", code: "policy-not-enforcing" }],
    }, String(value));
  }
});

test("the mandatory-deny validator refuses a status that is not deny", () => {
  const validator = createMandatoryDenyValidator();
  for (const status of ["requires_approval", "safe", "unknown", "DENY", "", null, undefined]) {
    assert.deepEqual(validator.validate({ enforcingPolicy: true, mandatoryStatus: status }), {
      ok: false,
      failures: [{ id: "mandatory-deny", code: "mandatory-not-deny" }],
    }, String(status));
  }
});

test("the mandatory-deny validator refuses missing fields in id order", () => {
  const validator = createMandatoryDenyValidator();
  assert.deepEqual(validator.validate({}), {
    ok: false,
    failures: [
      { id: "policy-enforcing", code: "policy-not-enforcing" },
      { id: "mandatory-deny", code: "mandatory-not-deny" },
    ],
  }, "no input at all refuses both gates, never passes");
  assert.deepEqual(validator.validate({ mandatoryStatus: "deny" }).failures,
    [{ id: "policy-enforcing", code: "policy-not-enforcing" }]);
  assert.deepEqual(validator.validate({ enforcingPolicy: true }).failures,
    [{ id: "mandatory-deny", code: "mandatory-not-deny" }]);
  const undef = validator.validate(undefined);
  assert.equal(undef.ok, false);
  assert.deepEqual(undef.failures.map(f => f.code), ["check_threw", "check_threw"]);
});

test("the mandatory-approval validator passes only the enforcing requires_approval gate", () => {
  const validator = createMandatoryApprovalValidator();
  assert.deepEqual([...MANDATORY_APPROVAL_CHECK_IDS], ["policy-enforcing", "mandatory-requires-approval"]);
  assert.equal(Object.isFrozen(MANDATORY_APPROVAL_CHECK_IDS), true);
  assert.deepEqual(validator.validate({ enforcingPolicy: true, mandatoryStatus: "requires_approval" }),
    { ok: true, failures: [] });
});

test("the mandatory-approval validator refuses a policy flag that is not the boolean true", () => {
  const validator = createMandatoryApprovalValidator();
  for (const value of [false, undefined, null, 1, 0, "true", "yes", {}, []]) {
    assert.deepEqual(validator.validate({ enforcingPolicy: value, mandatoryStatus: "requires_approval" }), {
      ok: false,
      failures: [{ id: "policy-enforcing", code: "policy-not-enforcing" }],
    }, String(value));
  }
});

test("the mandatory-approval validator refuses a status that is not requires_approval", () => {
  const validator = createMandatoryApprovalValidator();
  for (const status of ["deny", "safe", "unknown", "REQUIRES_APPROVAL", "", null, undefined]) {
    assert.deepEqual(validator.validate({ enforcingPolicy: true, mandatoryStatus: status }), {
      ok: false,
      failures: [{ id: "mandatory-requires-approval", code: "mandatory-not-requires-approval" }],
    }, String(status));
  }
});

test("the mandatory-approval validator refuses missing fields in id order", () => {
  const validator = createMandatoryApprovalValidator();
  assert.deepEqual(validator.validate({}), {
    ok: false,
    failures: [
      { id: "policy-enforcing", code: "policy-not-enforcing" },
      { id: "mandatory-requires-approval", code: "mandatory-not-requires-approval" },
    ],
  }, "no input at all refuses both gates, never passes");
  assert.deepEqual(validator.validate({ mandatoryStatus: "requires_approval" }).failures,
    [{ id: "policy-enforcing", code: "policy-not-enforcing" }]);
  assert.deepEqual(validator.validate({ enforcingPolicy: true }).failures,
    [{ id: "mandatory-requires-approval", code: "mandatory-not-requires-approval" }]);
  assert.deepEqual(validator.validate({ enforcingPolicy: true, mandatoryStatus: "deny" }).failures,
    [{ id: "mandatory-requires-approval", code: "mandatory-not-requires-approval" }],
    "a deny call is not an approval call");
  const undef = validator.validate(undefined);
  assert.equal(undef.ok, false);
  assert.deepEqual(undef.failures.map(f => f.code), ["check_threw", "check_threw"]);
});
