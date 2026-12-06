import { requireCapability } from '../capability-matrix-v1.js';

/**
 * Capability-missing evidence (plan MP09 "缺能力状态", §8 "保留不完整覆盖").
 *
 * When a backend cannot supply a capability, the review must see *why* data is absent
 * instead of a silently empty evidence list. These helpers only translate a capability
 * result into Review v2 evidence vocabulary; they never read the backend, never claim
 * verified provenance and never make the missing data look available.
 */
const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 4096;
const fail = () => { throw new TypeError('invalid_capability_evidence'); };

/** `unknown` is `blocked` (cannot establish), `unavailable` is `unavailable`. */
export function availabilityFromCapability(result) {
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') fail();
  if (result.ok === true) return Object.freeze({ availability: 'available', reason: null });
  if (result.code === 'capability_unavailable') return Object.freeze({ availability: 'unavailable', reason: 'capability_unavailable' });
  if (result.code === 'capability_unknown' || result.code === 'unknown_backend') return Object.freeze({ availability: 'blocked', reason: result.code });
  fail();
}

/**
 * Builds a Review v2 evidence item describing the missing capability. Provenance stays
 * `unverified` because nothing was observed, and completeness stays `unknown`.
 */
export function capabilityMissEvidence(matrix, { backendRef, capability, item } = {}) {
  const availability = availabilityFromCapability(requireCapability(matrix, { backendRef, capability }));
  if (!item || typeof item !== 'object' || Array.isArray(item)) fail();
  const { id: evidenceId, subject, producer, observedAt, version } = item;
  if (![evidenceId, subject, producer, observedAt, version].every(id)) fail();
  return Object.freeze({
    id: evidenceId,
    claimKind: 'capability_missing',
    subject,
    producer,
    sourceRef: `${backendRef}:${capability}`,
    observedAt,
    version,
    availability: availability.availability,
    completeness: 'unknown',
    sensitivity: 'public',
    bindingLevel: 'unbound',
    coverage: Object.freeze({ status: 'partial', covered: Object.freeze([]), missing: Object.freeze([capability]) }),
    provenance: Object.freeze({ origin: 'unverified', content: 'unknown', scope: 'unknown' }),
  });
}
