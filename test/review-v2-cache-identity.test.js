import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheIdentityV2, sameCacheIdentity } from '../lib/guard/context-v2/cache-identity-v2.js';

const verdict = (overrides = {}) => ({ kind: 'verdict', principal: 'local:alice', authorityEpoch: 'a1', policyEpoch: 'p1',
  bindingRef: 'binding-1', callIdentity: 'call-digest-1', ...overrides });

test('A verdict identity changes with any authorization axis or the bound object', () => {
  const base = cacheIdentityV2(verdict()).digest;
  for (const patch of [{ principal: 'local:bob' }, { authorityEpoch: 'a2' }, { policyEpoch: 'p2' },
    { bindingRef: 'binding-2' }, { callIdentity: 'call-digest-2' }]) {
    assert.notEqual(cacheIdentityV2(verdict(patch)).digest, base, JSON.stringify(patch));
  }
  assert.equal(cacheIdentityV2(verdict()).digest, base, 'the same inputs stay stable');
  assert.match(base, /^sha256:[0-9a-f]{64}$/);
});

test('A verdict without a binding reference is refused instead of cached across objects', () => {
  const { bindingRef: _omitted, ...withoutBinding } = verdict();
  assert.throws(() => cacheIdentityV2(withoutBinding), { message: 'invalid_cache_identity' });
  assert.throws(() => cacheIdentityV2(verdict({ bindingRef: '' })), { message: 'invalid_cache_identity' });
});

test('Evidence and KV identities keep their own required shape and never merge', () => {
  const evidence = cacheIdentityV2({ kind: 'evidence', principal: 'local:alice', authorityEpoch: 'a1', capabilityDigest: 'cap-1', watermark: 12 });
  const kv = cacheIdentityV2({ kind: 'kv', principal: 'local:alice', authorityEpoch: 'a1', policyEpoch: 'p1', namespace: 'guard', key: 'k1' });
  assert.equal(evidence.kind, 'evidence');
  assert.notEqual(evidence.digest, kv.digest);
  assert.notEqual(cacheIdentityV2({ kind: 'evidence', principal: 'local:alice', authorityEpoch: 'a1', capabilityDigest: 'cap-1', watermark: 13 }).digest, evidence.digest);
  assert.notEqual(cacheIdentityV2({ kind: 'kv', principal: 'local:alice', authorityEpoch: 'a2', policyEpoch: 'p1', namespace: 'guard', key: 'k1' }).digest, kv.digest);
});

test('Missing, extra or malformed fields are rejected rather than defaulted', () => {
  for (const bad of [{}, { kind: 'magic' }, { kind: 'verdict' }, { ...verdict(), extra: 1 },
    { kind: 'evidence', principal: 'p', authorityEpoch: 'a1', capabilityDigest: 'c' },
    { kind: 'evidence', principal: 'p', authorityEpoch: 'a1', capabilityDigest: 'c', watermark: -1 },
    { kind: 'kv', principal: 'p', authorityEpoch: 'a1', policyEpoch: 'p1', namespace: 'n' },
    { ...verdict(), principal: ' ' }]) {
    assert.throws(() => cacheIdentityV2(bad), { message: 'invalid_cache_identity' });
  }
});

test('Comparison needs the same kind and the same digest, never a partial match', () => {
  const left = cacheIdentityV2(verdict());
  const right = cacheIdentityV2(verdict());
  assert.equal(sameCacheIdentity(left, right), true);
  assert.equal(sameCacheIdentity(left, cacheIdentityV2(verdict({ authorityEpoch: 'a2' }))), false);
  assert.equal(sameCacheIdentity(left, { kind: 'kv', digest: left.digest }), false);
  assert.equal(sameCacheIdentity(left, undefined), false);
});
