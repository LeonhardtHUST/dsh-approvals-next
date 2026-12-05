/**
 * Host execution facts (plan §8.1 `inspect_execution`).
 *
 * The cwd, interpreter, sandbox mode, permission preset and launch plan must come from
 * the Host, never from a declaration found inside a file, script or tool argument. This
 * module only validates and compares such facts; it cannot observe the Host itself.
 */
const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const nat = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const fail = () => { throw new TypeError('invalid_execution_facts'); };
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const FIELDS = ['source', 'backendRef', 'hostEpoch', 'cwdRef', 'interpreterRef', 'sandboxMode', 'permissionPresetRef', 'launchPlanRef', 'observedAt'];
const ENUMS = Object.freeze({
  source: ['host'],
  sandboxMode: ['read-only', 'workspace-write', 'danger-full-access', 'unknown'],
});
const COMPARED = Object.freeze(['backendRef', 'hostEpoch', 'cwdRef', 'interpreterRef', 'sandboxMode', 'permissionPresetRef', 'launchPlanRef']);

/**
 * `source` is deliberately restricted to `host`. A record claiming `file`, `argument`
 * or `script` is rejected outright: those are exactly the untrusted declarations this
 * boundary exists to exclude.
 */
export function validateExecutionFacts(facts) {
  if (!exact(facts, FIELDS)) fail();
  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(facts[field])) fail();
  }
  for (const field of ['backendRef', 'hostEpoch', 'cwdRef', 'interpreterRef', 'permissionPresetRef', 'launchPlanRef']) {
    if (!id(facts[field])) fail();
  }
  if (!nat(facts.observedAt)) fail();
  return Object.freeze({ ...facts });
}

/**
 * Compares two host-sourced observations. `unknown` on either side is reported as
 * unverified rather than as agreement, and a different host epoch is stale, never
 * "mostly the same".
 */
export function compareExecutionFacts(expected, observed) {
  const left = validateExecutionFacts(expected);
  const right = validateExecutionFacts(observed);
  if (left.hostEpoch !== right.hostEpoch || left.backendRef !== right.backendRef) return 'stale_epoch';
  for (const field of COMPARED) {
    if (left[field] === 'unknown' || right[field] === 'unknown') return 'unverified';
  }
  for (const field of COMPARED) {
    if (left[field] !== right[field]) return `drift:${field}`;
  }
  return 'match';
}
