/**
 * Unified guard validator: run an ordered list of checks over one input and
 * fold every failure into a frozen, fail-closed result.
 *
 * Contract:
 * - `createUnifiedValidator(checks)` snapshots the check list; each check is
 *   `{ id, run(input) }` and `validate(input)` runs them sequentially.
 * - A check that throws yields `{ id, code: "check_threw" }` and the run
 *   continues with the next check.
 * - A check returning a non-object, or an object whose `ok` is not a boolean,
 *   yields `{ id, code: "invalid_result" }`.
 * - A failing check (`ok: false`) yields `{ id, code }` from its own `code`;
 *   a missing/blank code falls back to `"failed"`.
 * - Missing, non-array or empty `checks` is a configuration error: every
 *   `validate` call then yields exactly one `{ id: "no_checks", code:
 *   "no_checks" }` failure (fail-closed, never a silent pass).
 * - The returned result, its `failures` array and the failure entries are all
 *   frozen.
 *
 * The module is pure: no IO, no clock, no ambient state.
 */

const NO_CHECKS_FAILURE = Object.freeze({ id: "no_checks", code: "no_checks" });
const NO_CHECKS_RESULT = Object.freeze({
  ok: false,
  failures: Object.freeze([NO_CHECKS_FAILURE]),
});

function failure(id, code) {
  return Object.freeze({ id, code });
}

/**
 * A check is usable only when it carries a stable non-empty string id and a
 * callable `run`. Anything else is a configuration error, and configuration
 * errors fail closed exactly like an empty list: a malformed check must never
 * be silently skipped into a pass.
 * @param check - candidate check.
 * @returns whether the check may run.
 */
function usableCheck(check) {
  return check !== null && typeof check === "object"
    && typeof check.id === "string" && check.id.trim().length > 0
    && typeof check.run === "function";
}

export function createUnifiedValidator(checks) {
  const usable = Array.isArray(checks) && checks.length > 0 && checks.every(usableCheck);
  const list = usable ? checks.slice() : [];

  return {
    validate(input) {
      if (!usable) return NO_CHECKS_RESULT;

      const failures = [];
      for (const check of list) {
        const id = check?.id;
        let result;
        try {
          result = check.run(input);
        } catch {
          failures.push(failure(id, "check_threw"));
          continue;
        }

        if (result === null || typeof result !== "object" || typeof result.ok !== "boolean") {
          failures.push(failure(id, "invalid_result"));
          continue;
        }

        if (!result.ok) {
          const code =
            typeof result.code === "string" && result.code.trim().length > 0 ? result.code : "failed";
          failures.push(failure(id, code));
        }
      }

      return Object.freeze({
        ok: failures.length === 0,
        failures: Object.freeze(failures),
      });
    },
  };
}

/** Stable ids for the allowlist-grant predicates, in evaluation order. */
export const ALLOWLIST_GRANT_CHECK_IDS = Object.freeze(["not-child-caller", "shell-cwd-stable"]);

/**
 * The validator the allowlist exit uses.
 *
 * Both predicates previously lived inline at the exit; keeping them here lets the
 * same rules be unit-tested away from the listener without changing which calls
 * are delegated. `child` refuses subagent callers and `cwdStable` refuses a shell
 * rule whose verified cwd no longer matches the call.
 * @returns a fail-closed validator over the two grant predicates.
 */
export function createAllowlistGrantValidator() {
  return createUnifiedValidator([
    {
      id: "not-child-caller",
      // Only an explicit `false` proves the caller is not a child agent.
      run: ({ child }) => (child === false ? { ok: true } : { ok: false, code: "child-caller" }),
    },
    {
      id: "shell-cwd-stable",
      // Only an explicit `true` proves the verified cwd still matches.
      run: ({ cwdStable }) => (cwdStable === true ? { ok: true } : { ok: false, code: "cwd-changed" }),
    },
  ]);
}

/** The effect kinds the verified-local exit delegates. */
const VERIFIED_LOCAL_KINDS = Object.freeze(["read_local", "internal_message", "internal_state"]);

/** Stable ids for the verified-local predicates, in evaluation order. */
export const VERIFIED_LOCAL_CHECK_IDS = Object.freeze(["mandatory-safe", "verified-local-kind"]);

/**
 * The validator the `verified-local-operation-defer-to-host` exit uses.
 *
 * The predicate was `mandatory.status === "safe" && ["read_local",
 * "internal_message", "internal_state"].includes(effect.kind)`. Both operands are
 * passed raw so the comparison itself stays here; a missing status or kind is
 * `undefined` and therefore refused, never treated as a pass.
 * @returns a fail-closed validator over the two verified-local predicates.
 */
export function createVerifiedLocalValidator() {
  return createUnifiedValidator([
    {
      id: "mandatory-safe",
      run: ({ mandatoryStatus }) => (mandatoryStatus === "safe" ? { ok: true } : { ok: false, code: "mandatory-not-safe" }),
    },
    {
      id: "verified-local-kind",
      run: ({ effectKind }) => (VERIFIED_LOCAL_KINDS.includes(effectKind)
        ? { ok: true }
        : { ok: false, code: "effect-not-verified-local" }),
    },
  ]);
}

/** Stable ids for the bounded-destructive predicates, in evaluation order. */
export const BOUNDED_DESTRUCTIVE_CHECK_IDS = Object.freeze([
  "policy-enforcing",
  "point-mode-enforce",
  "approval-unavailable",
  "mandatory-safe",
  "destructive-effect",
  "bounded-local-exemption",
]);

/**
 * The validator the `bounded-local-destructive-defer-to-host` exit uses.
 *
 * The predicate was `enforcingPolicy && pointMode === "enforce" &&
 * context.approvalAvailable === false && mandatory.status === "safe" &&
 * effect.kind === "destructive" && effect.exemption?.kind ===
 * "bounded-local-destructive"`. Operands are passed raw and compared here; the
 * two boolean gates are strict (`=== true` / `=== false`), so a missing
 * `enforcingPolicy` or `approvalAvailable` can only refuse.
 * @returns a fail-closed validator over the six bounded-destructive predicates.
 */
export function createBoundedDestructiveValidator() {
  return createUnifiedValidator([
    {
      id: "policy-enforcing",
      run: ({ enforcingPolicy }) => (enforcingPolicy === true ? { ok: true } : { ok: false, code: "policy-not-enforcing" }),
    },
    {
      id: "point-mode-enforce",
      run: ({ pointMode }) => (pointMode === "enforce" ? { ok: true } : { ok: false, code: "point-mode-not-enforce" }),
    },
    {
      id: "approval-unavailable",
      // Only an explicit `false` proves there is no approval channel.
      run: ({ approvalAvailable }) => (approvalAvailable === false
        ? { ok: true }
        : { ok: false, code: "approval-channel-available" }),
    },
    {
      id: "mandatory-safe",
      run: ({ mandatoryStatus }) => (mandatoryStatus === "safe" ? { ok: true } : { ok: false, code: "mandatory-not-safe" }),
    },
    {
      id: "destructive-effect",
      run: ({ effectKind }) => (effectKind === "destructive" ? { ok: true } : { ok: false, code: "effect-not-destructive" }),
    },
    {
      id: "bounded-local-exemption",
      run: ({ exemptionKind }) => (exemptionKind === "bounded-local-destructive"
        ? { ok: true }
        : { ok: false, code: "exemption-not-bounded-local" }),
    },
  ]);
}

/** Stable ids for the safe-local-sandbox predicates, in evaluation order. */
export const SAFE_LOCAL_SANDBOX_CHECK_IDS = Object.freeze([
  "point-mode-enforce",
  "policy-not-observe",
  "approval-unavailable",
  "mandatory-safe",
  "workspace-write-effect",
  "canonical-inside",
]);

/**
 * The validator the `safe-local-operation-host-sandbox` exit uses.
 *
 * The predicate was `pointMode === "enforce" && config.guardPolicyMode !==
 * "observe" && context.approvalAvailable === false && mandatory.status ===
 * "safe" && effect.kind === "write_workspace" && effect.canonical === "inside"`.
 * Operands are passed raw and compared here. The policy gate keeps the original
 * **negated** comparison (`!== "observe"`), not an equality: the inline predicate
 * admitted every value except that one string, so this check must too. The
 * approval gate is strict (`=== false`), so a missing channel flag can only
 * refuse.
 * @returns a fail-closed validator over the six safe-local-sandbox predicates.
 */
export function createSafeLocalSandboxValidator() {
  return createUnifiedValidator([
    {
      id: "point-mode-enforce",
      run: ({ pointMode }) => (pointMode === "enforce" ? { ok: true } : { ok: false, code: "point-mode-not-enforce" }),
    },
    {
      id: "policy-not-observe",
      // Faithful to the inline `!== "observe"`: only that exact string refuses.
      run: ({ policyMode }) => (policyMode !== "observe" ? { ok: true } : { ok: false, code: "policy-observe" }),
    },
    {
      id: "approval-unavailable",
      // Only an explicit `false` proves there is no approval channel.
      run: ({ approvalAvailable }) => (approvalAvailable === false
        ? { ok: true }
        : { ok: false, code: "approval-channel-available" }),
    },
    {
      id: "mandatory-safe",
      run: ({ mandatoryStatus }) => (mandatoryStatus === "safe" ? { ok: true } : { ok: false, code: "mandatory-not-safe" }),
    },
    {
      id: "workspace-write-effect",
      run: ({ effectKind }) => (effectKind === "write_workspace" ? { ok: true } : { ok: false, code: "effect-not-workspace-write" }),
    },
    {
      id: "canonical-inside",
      run: ({ canonical }) => (canonical === "inside" ? { ok: true } : { ok: false, code: "canonical-not-inside" }),
    },
  ]);
}

/** Stable ids for the outside-workspace predicates, in evaluation order. */
export const OUTSIDE_WORKSPACE_CHECK_IDS = Object.freeze(["defer-outside-workspace"]);

/**
 * The validator the `outside-workspace-defer-to-host` exit uses.
 *
 * The exit was `if (deferOutsideWorkspace)`, where the flag is computed upstream
 * as a pure boolean (`config.guardDeferOutsideWorkspace !== false && …`). The
 * check demands the explicit boolean `true`: a truthy non-boolean refuses, so a
 * future refactor that leaks a non-boolean into the flag fails closed instead of
 * silently widening the delegate.
 * @returns a fail-closed validator over the single outside-workspace predicate.
 */
export function createOutsideWorkspaceValidator() {
  return createUnifiedValidator([
    {
      id: "defer-outside-workspace",
      run: ({ deferOutsideWorkspace }) => (deferOutsideWorkspace === true
        ? { ok: true }
        : { ok: false, code: "outside-workspace-not-deferred" }),
    },
  ]);
}

/** Stable ids for the mandatory-deny predicates, in evaluation order. */
export const MANDATORY_DENY_CHECK_IDS = Object.freeze(["policy-enforcing", "mandatory-deny"]);

/**
 * The validator the `mandatory-deny` exit uses.
 *
 * The inline predicate was `enforcingPolicy && mandatory.status === "deny"`.
 * `enforcingPolicy` is defined once in the listener as a strict boolean
 * (`config.guardPolicyMode !== "observe"`), so requiring `=== true` here is the
 * same comparison, while a missing flag can only refuse. The status gate is the
 * same strict string comparison, so a missing status is refused too.
 * @returns a fail-closed validator over the two mandatory-deny predicates.
 */
export function createMandatoryDenyValidator() {
  return createUnifiedValidator([
    {
      id: "policy-enforcing",
      run: ({ enforcingPolicy }) => (enforcingPolicy === true ? { ok: true } : { ok: false, code: "policy-not-enforcing" }),
    },
    {
      id: "mandatory-deny",
      run: ({ mandatoryStatus }) => (mandatoryStatus === "deny" ? { ok: true } : { ok: false, code: "mandatory-not-deny" }),
    },
  ]);
}

/** Stable ids for the mandatory-approval predicates, in evaluation order. */
export const MANDATORY_APPROVAL_CHECK_IDS = Object.freeze(["policy-enforcing", "mandatory-requires-approval"]);

/**
 * The validator the `mandatory-approval` exit uses.
 *
 * The inline predicate was `enforcingPolicy && mandatory.status ===
 * "requires_approval"`. Same reasoning as the deny validator: the policy gate is
 * strict (`=== true`) and the status gate is the original strict string
 * comparison, so a missing flag or status can only refuse.
 * @returns a fail-closed validator over the two mandatory-approval predicates.
 */
export function createMandatoryApprovalValidator() {
  return createUnifiedValidator([
    {
      id: "policy-enforcing",
      run: ({ enforcingPolicy }) => (enforcingPolicy === true ? { ok: true } : { ok: false, code: "policy-not-enforcing" }),
    },
    {
      id: "mandatory-requires-approval",
      run: ({ mandatoryStatus }) => (mandatoryStatus === "requires_approval"
        ? { ok: true }
        : { ok: false, code: "mandatory-not-requires-approval" }),
    },
  ]);
}
