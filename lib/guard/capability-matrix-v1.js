/**
 * Evidence backend capability matrix (plan MP09: "backend能力矩阵和缺能力状态").
 *
 * A trusted adapter declares, per backend, which evidence capabilities it actually
 * has. Callers must ask before using one: an undeclared or `unknown` capability is not
 * a licence, and this module never upgrades a declaration into permission — the final
 * gate is still the guard's own validator.
 */
export const EVIDENCE_CAPABILITIES = Object.freeze([
  'inspect_path', 'read_file_range', 'inspect_script', 'inspect_env', 'inspect_execution', 'fetch_reference',
]);
const STATES = Object.freeze(['available', 'unavailable', 'unknown']);
const KINDS = Object.freeze(['local', 'remote']);
const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const fail = () => { throw new TypeError('invalid_capability_matrix'); };
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

export function createCapabilityMatrix({ protocolVersion, backends } = {}) {
  if (protocolVersion !== 1 || !Array.isArray(backends) || backends.length === 0 || backends.length > 32) fail();
  const seen = new Set();
  const matrix = new Map();
  for (const backend of backends) {
    if (!exact(backend, ['ref', 'kind', 'capabilities']) || !id(backend.ref) || seen.has(backend.ref)
      || !KINDS.includes(backend.kind) || !exact(backend.capabilities, Object.keys(backend.capabilities))) fail();
    if (Object.keys(backend.capabilities).length === 0) fail();
    const capabilities = new Map();
    for (const [capability, state] of Object.entries(backend.capabilities)) {
      if (!EVIDENCE_CAPABILITIES.includes(capability) || !STATES.includes(state)) fail();
      capabilities.set(capability, state);
    }
    seen.add(backend.ref);
    matrix.set(backend.ref, Object.freeze({ ref: backend.ref, kind: backend.kind, capabilities }));
  }
  return Object.freeze({ protocolVersion: 1, backends: matrix });
}

/**
 * `ok` requires an explicit `available` declaration from that backend. `unknown`,
 * `unavailable` and a missing entry are three distinct refusals, never a silent pass.
 */
export function requireCapability(matrix, { backendRef, capability } = {}) {
  if (!matrix || matrix.protocolVersion !== 1 || !(matrix.backends instanceof Map)) fail();
  if (!id(backendRef) || !EVIDENCE_CAPABILITIES.includes(capability)) fail();
  const backend = matrix.backends.get(backendRef);
  if (backend === undefined) return Object.freeze({ ok: false, code: 'unknown_backend' });
  const state = backend.capabilities.get(capability);
  if (state === 'available') return Object.freeze({ ok: true });
  if (state === 'unavailable') return Object.freeze({ ok: false, code: 'capability_unavailable' });
  return Object.freeze({ ok: false, code: 'capability_unknown' });
}

/** Compact, sensitive-free view for audit/UI: backend ref -> declared states only. */
export function describeCapabilityMatrix(matrix) {
  if (!matrix || matrix.protocolVersion !== 1 || !(matrix.backends instanceof Map)) fail();
  return Object.freeze(Object.fromEntries([...matrix.backends].map(([ref, backend]) => [ref, Object.freeze({
    kind: backend.kind,
    capabilities: Object.freeze(Object.fromEntries([...backend.capabilities])),
  })])));
}

/**
 * Compatibility read for a legacy boolean declaration (`cap: true/false`).
 *
 * A boolean is lossy: `false` may have meant "absent" or "unverified". It is therefore
 * read as `unavailable` (never `available`) and every upgraded entry is reported so the
 * caller can decide whether to re-declare. Nothing is invented and no capability is
 * silently promoted to available.
 */
export function upgradeLegacyCapabilityDeclarations({ backends } = {}) {
  if (!Array.isArray(backends) || backends.length === 0 || backends.length > 32) fail();
  const upgraded = [];
  const converted = backends.map((backend) => {
    if (!backend || typeof backend !== 'object' || Array.isArray(backend)
      || !exact(backend, ['ref', 'kind', 'capabilities']) || !backend.capabilities || typeof backend.capabilities !== 'object') fail();
    const capabilities = {};
    for (const [capability, value] of Object.entries(backend.capabilities)) {
      if (!EVIDENCE_CAPABILITIES.includes(capability) || typeof value !== 'boolean') fail();
      capabilities[capability] = value ? 'available' : 'unavailable';
      upgraded.push({ backendRef: backend.ref, capability, from: value, to: capabilities[capability] });
    }
    return { ref: backend.ref, kind: backend.kind, capabilities };
  });
  return Object.freeze({
    matrix: createCapabilityMatrix({ protocolVersion: 1, backends: converted }),
    upgraded: Object.freeze(upgraded.map(entry => Object.freeze(entry))),
    lossy: true,
  });
}
