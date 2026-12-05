import { createHash } from 'node:crypto';

/**
 * Cache identity v2 (plan §17 / X07 / X16).
 *
 * Evidence, KV and exact-verdict caches must not collide across a principal, an
 * authority/policy epoch change or a different execution binding. This module only
 * derives an identity string; it stores nothing, revalidates nothing and never decides
 * whether a hit is still valid — the caller must still re-check the current epochs.
 */
const KINDS = Object.freeze(['verdict', 'evidence', 'kv']);
const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const fail = () => { throw new TypeError('invalid_cache_identity'); };

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) fail();
    return JSON.stringify(value);
  }
  if (typeof value !== 'object' || Array.isArray(value)) fail();
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail();
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

/**
 * Required fields per kind. A `verdict` identity without a binding reference would let
 * a cached allow cross an execution object, so it is refused outright rather than
 * silently defaulted.
 */
const FIELDS = Object.freeze({
  verdict: ['kind', 'principal', 'authorityEpoch', 'policyEpoch', 'bindingRef', 'callIdentity'],
  evidence: ['kind', 'principal', 'authorityEpoch', 'capabilityDigest', 'watermark'],
  kv: ['kind', 'principal', 'authorityEpoch', 'policyEpoch', 'namespace', 'key'],
});

export function cacheIdentityV2(parts) {
  if (parts === null || typeof parts !== 'object' || Array.isArray(parts)) fail();
  const { kind } = parts;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) fail();
  const fields = FIELDS[kind];
  if (Object.keys(parts).length !== fields.length || !fields.every(field => Object.hasOwn(parts, field))) fail();
  for (const field of ['principal', 'authorityEpoch', 'bindingRef', 'callIdentity', 'capabilityDigest', 'namespace', 'key']) {
    if (Object.hasOwn(parts, field) && !id(parts[field])) fail();
  }
  if (Object.hasOwn(parts, 'policyEpoch') && !id(parts.policyEpoch)) fail();
  if (Object.hasOwn(parts, 'watermark') && (!Number.isSafeInteger(parts.watermark) || parts.watermark < 0)) fail();
  const payload = canonical(parts);
  return Object.freeze({
    kind,
    digest: `sha256:${createHash('sha256').update(payload, 'utf8').digest('hex')}`,
    // The identity is deliberately unreadable in logs beyond the digest.
    fields: Object.freeze([...fields]),
  });
}

/** True only when both identities carry the same digest; never a partial comparison. */
export function sameCacheIdentity(left, right) {
  return typeof left?.digest === 'string' && typeof right?.digest === 'string'
    && left.kind === right.kind && left.digest === right.digest;
}
