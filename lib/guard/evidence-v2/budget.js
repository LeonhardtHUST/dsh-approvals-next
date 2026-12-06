/**
 * Evidence budget accountant (plan §8.3). Pure counters: no clock, no IO, no capability
 * grants. Quotas start from the plan's engineering starting points and may only be
 * **lowered** unless a caller explicitly passes `allowRaise: true`.
 *
 * Every charge is atomic: if one sub-quota would be exceeded, nothing is incremented, so
 * an exhausted budget never half-counts an operation.
 */
const KIB = 1024;
export const DEFAULT_EVIDENCE_LIMITS = Object.freeze({
  backendOps: 32,
  dirEntries: 128,
  symlinkHops: 8,
  astNodes: 50_000,
  fileBytesPerFile: 64 * KIB,
  networkRequests: 6,
  networkBytesPerItem: 128 * KIB,
  evidenceBytes: 256 * KIB,
  protocolBytes: 32 * KIB,
});
const KEYS = Object.keys(DEFAULT_EVIDENCE_LIMITS);
const isCount = value => Number.isSafeInteger(value) && value > 0 && !Object.is(value, -0);
const fail = () => { throw new TypeError('invalid_evidence_charge'); };

/** Overrides may only tighten a quota; raising needs a deliberate, explicit flag. */
export function createEvidenceLimits(overrides = {}, { allowRaise = false } = {}) {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides) || typeof allowRaise !== 'boolean') fail();
  const limits = { ...DEFAULT_EVIDENCE_LIMITS };
  for (const [key, value] of Object.entries(overrides)) {
    if (!KEYS.includes(key) || !isCount(value)) fail();
    if (value > DEFAULT_EVIDENCE_LIMITS[key] && !allowRaise) fail();
    limits[key] = value;
  }
  return Object.freeze(limits);
}

export function emptyEvidenceUsage() {
  return Object.freeze({ backendOps: 0, dirEntries: 0, symlinkHops: 0, astNodes: 0, networkRequests: 0,
    networkBytes: 0, evidenceBytes: 0, protocolBytes: 0, files: Object.freeze({}) });
}

const KINDS = Object.freeze({
  backend_op: 'backendOps',
  dir_entries: 'dirEntries',
  symlink_hop: 'symlinkHops',
  ast_nodes: 'astNodes',
  network_request: 'networkRequests',
  network_bytes: 'networkBytes',
  evidence_bytes: 'evidenceBytes',
  protocol_bytes: 'protocolBytes',
  file_bytes: 'files',
});
const LIMIT_OF = Object.freeze({
  backendOps: 'backendOps', dirEntries: 'dirEntries', symlinkHops: 'symlinkHops', astNodes: 'astNodes',
  networkRequests: 'networkRequests', networkBytes: 'networkBytesPerItem', evidenceBytes: 'evidenceBytes',
  protocolBytes: 'protocolBytes', files: 'fileBytesPerFile',
});

/**
 * `file_bytes` is scoped per file key; every other kind is a single running total.
 * Returns `{ ok: true, usage }` or `{ ok: false, exhausted: '<counter>' }`.
 */
export function chargeEvidence(usage, charge, limits) {
  if (!usage || typeof usage !== 'object' || !limits || typeof limits !== 'object') fail();
  if (!charge || typeof charge !== 'object' || Array.isArray(charge)) fail();
  for (const key of Object.keys(charge)) if (!['kind', 'amount', 'fileKey'].includes(key)) fail();
  const { kind, amount = 1, fileKey } = charge;
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) fail();
  if (!isCount(amount)) fail();
  const counter = KINDS[kind];
  const perFile = counter === 'files';
  if (perFile !== (fileKey !== undefined)) fail();
  if (perFile && (typeof fileKey !== 'string' || fileKey.trim() === '' || fileKey.length > 256)) fail();
  const limit = limits[LIMIT_OF[counter]];
  if (!isCount(limit)) fail();
  const current = perFile ? (usage.files?.[fileKey] ?? 0) : (usage[counter] ?? 0);
  if (!Number.isSafeInteger(current) || current < 0) fail();
  // Atomic: an exhausted sub-quota leaves every counter untouched.
  if (current + amount > limit) return Object.freeze({ ok: false, exhausted: perFile ? 'fileBytesPerFile' : counter });
  const next = { ...usage };
  if (perFile) next.files = Object.freeze({ ...usage.files, [fileKey]: current + amount });
  else next[counter] = current + amount;
  return Object.freeze({ ok: true, usage: Object.freeze(next) });
}

/** Convenience for a chain of charges: stops at the first exhausted quota. */
export function chargeAll(usage, charges, limits) {
  if (!Array.isArray(charges)) fail();
  let current = usage;
  for (const charge of charges) {
    const result = chargeEvidence(current, charge, limits);
    if (!result.ok) return result;
    current = result.usage;
  }
  return Object.freeze({ ok: true, usage: current });
}
