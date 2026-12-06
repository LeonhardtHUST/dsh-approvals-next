/** PreparedExecution metadata only. No Host handles, clock reads, grants, or execution. */
export const BINDING_VERSION = 'execution-binding.v1';
const levels = ['unbound', 'revalidated', 'atomic_snapshot'];
const inputs = ['backend', 'cwd', 'interpreter', 'entry', 'env', 'dependencies', 'launch'];
const identityFields = ['hostInstance', 'root', 'session', 'actor', 'toolCallId', 'attemptGeneration', 'tool', 'schemaVersion', 'rawArgumentsDigest', 'cwdRef', 'receiptNonce'];
const fields = ['schemaVersion', 'identity', 'hostEpoch', 'authorityEpoch', 'policyEpoch', 'bindingRef', 'bindingLevel', 'dispatchMode', 'expiresAt', 'coverage'];
const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const nat = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export class BindingContractError extends Error {
  constructor(code) { super(code); this.name = 'BindingContractError'; this.code = code; }
}
const fail = code => { throw new BindingContractError(code); };

/** Parse plain wire JSON, not a live Host object. The caller authenticates provenance separately. */
export function decodePreparedExecution(text) {
  if (typeof text !== 'string' || text.length > 16_384) fail('invalid_binding');
  let record;
  try { record = JSON.parse(text); } catch { fail('invalid_binding'); }
  if (!exact(record, fields)) fail('invalid_binding');
  if (record.schemaVersion !== BINDING_VERSION) fail('unsupported_binding_version');
  const { identity, coverage, bindingLevel, bindingRef } = record;
  if (!exact(identity, identityFields) || !identityFields.every(key => (key === 'attemptGeneration' ? nat : id)(identity[key]))
    || ![record.hostEpoch, record.authorityEpoch, record.policyEpoch].every(id)
    || !levels.includes(bindingLevel) || !['foreground', 'background'].includes(record.dispatchMode)
    || !nat(record.expiresAt) || record.expiresAt === 0 || !exact(coverage, inputs)) fail('invalid_binding');
  if (bindingLevel === 'unbound' ? bindingRef !== null : !id(bindingRef)) fail('invalid_binding');
  for (const name of inputs) {
    const field = coverage[name];
    if (!exact(field, ['state', 'ref']) || !['covered', 'unknown', 'not_applicable'].includes(field.state)
      || (field.state === 'covered' ? !id(field.ref) : field.ref !== null)) fail('invalid_binding');
  }
  if (coverage.cwd.state === 'covered' && coverage.cwd.ref !== identity.cwdRef) fail('invalid_binding');
  return record;
}

/** Compare declarations; even metadata_match is NOT a runtime grant or atomicity proof. */
export function comparePreparedExecution(expectedWire, observedWire, { now, minimumLevel, requiredInputs } = {}) {
  if (!nat(now) || !levels.includes(minimumLevel) || minimumLevel === 'unbound' || !Array.isArray(requiredInputs)
    || requiredInputs.length > inputs.length) fail('invalid_binding_requirements');
  const names = new Set(requiredInputs);
  if (names.size !== requiredInputs.length || [...names].some(name => !inputs.includes(name))) fail('invalid_binding_requirements');
  for (const core of ['backend', 'cwd', 'launch']) names.add(core);
  const expected = decodePreparedExecution(expectedWire);
  const observed = decodePreparedExecution(observedWire);
  if (['hostEpoch', 'authorityEpoch', 'policyEpoch'].some(key => expected[key] !== observed[key])) return 'stale_epoch';
  if (now >= Math.min(expected.expiresAt, observed.expiresAt)) return 'expired';
  if (identityFields.some(key => expected.identity[key] !== observed.identity[key])
    || expected.dispatchMode !== observed.dispatchMode) return 'binding_changed';
  for (const record of [expected, observed]) {
    if (levels.indexOf(record.bindingLevel) < levels.indexOf(minimumLevel)
      || [...names].some(name => record.coverage[name].state !== 'covered')) return 'binding_insufficient';
  }
  if (expected.bindingRef !== observed.bindingRef || expected.bindingLevel !== observed.bindingLevel
    || expected.expiresAt !== observed.expiresAt || inputs.some(name =>
      expected.coverage[name].state !== observed.coverage[name].state || expected.coverage[name].ref !== observed.coverage[name].ref)) return 'binding_changed';
  return 'metadata_match';
}
