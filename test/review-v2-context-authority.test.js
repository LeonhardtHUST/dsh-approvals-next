import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAuthorityChain as classify } from '../lib/guard/context-v2/authority-chain.js';

const root = (patch = {}) => ({ sessionRef: 'root-session', parentSessionRef: null, edge: 'root',
  spawnCallRef: null, activationRef: null, rootUserEventRef: 'user-event-1',
  scopeRefs: ['workspace', 'network'], restrictionRefs: [], observedAt: 10, ...patch });
const child = (patch = {}) => ({ sessionRef: 'child-session', parentSessionRef: 'root-session', edge: 'spawn_activation',
  spawnCallRef: 'spawn-call-1', activationRef: 'activation-1', rootUserEventRef: null,
  scopeRefs: ['workspace'], restrictionRefs: ['no-network'], observedAt: 20, ...patch });
const chain = (levels = [root(), child()], patch = {}) => ({ authorityEpoch: 'authority-1', levels, revocations: [], ...patch });

test('A host user event plus spawn/activation evidence verifies the narrowed intersection', () => {
  const result = classify(chain(), { expectedAuthorityEpoch: 'authority-1' });
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.scopeRefs, ['workspace'], 'delegation can only narrow, never widen');
  assert.deepEqual(result.restrictionRefs, ['no-network']);
  assert.deepEqual(result.provenance, { origin: 'verified', content: 'unknown', scope: 'verified' });
  assert.equal(result.coverage.status, 'complete');
});

test('A forwarded sibling message never becomes a delegation edge or widens scope', () => {
  const forwarded = classify(chain([root(), child({ edge: 'message_forward', spawnCallRef: null, activationRef: null,
    scopeRefs: ['workspace', 'network', 'secrets'] })]));
  assert.equal(forwarded.status, 'unverified_scope');
  assert.deepEqual(forwarded.scopeRefs, ['workspace', 'network'], 'the extra sibling claim is intersected away');
  assert.deepEqual(forwarded.provenance, { origin: 'verified', content: 'unknown', scope: 'unverified' });
  assert.ok(forwarded.coverage.missing.includes('spawn_call_or_activation'));
});

test('Any ancestor revocation stops the whole chain instead of restoring a stale scope', () => {
  for (const targetSessionRef of ['root-session', 'child-session']) {
    const revoked = classify(chain(undefined, { revocations: [{ ref: 'revocation-1', targetSessionRef, observedAt: 30 }] }));
    assert.deepEqual({ status: revoked.status, revokedBy: revoked.revokedBy }, { status: 'revoked', revokedBy: 'revocation-1' });
    assert.equal(Object.hasOwn(revoked, 'scopeRefs'), false);
  }
  assert.equal(classify(chain(undefined, { revocations: [{ ref: 'revocation-1', targetSessionRef: 'other-session', observedAt: 30 }] })).status, 'verified');
});

test('Missing scope declarations stay partial and are never filled from the root', () => {
  const partial = classify(chain([root(), child({ scopeRefs: [] })]));
  assert.equal(partial.status, 'unverified_scope');
  assert.deepEqual(partial.scopeRefs, ['workspace', 'network']);
  assert.ok(partial.coverage.missing.includes('scope_declaration'));
  const empty = classify(chain([root({ scopeRefs: ['alpha'] }), child({ scopeRefs: ['beta'] })]));
  assert.equal(empty.status, 'unverified_scope');
  assert.deepEqual(empty.scopeRefs, []);
  assert.ok(empty.coverage.missing.includes('non_empty_scope'));
});

test('An undeclared root scope is never back-filled by a descendant claim', () => {
  const leaked = classify(chain([root({ scopeRefs: [] }),
    child({ edge: 'message_forward', spawnCallRef: null, activationRef: null, scopeRefs: ['write:prod'] })]));
  assert.equal(leaked.status, 'unverified_scope');
  assert.deepEqual(leaked.scopeRefs, [], 'a child cannot introduce scope the root never declared');
  assert.deepEqual(leaked.coverage.missing, ['spawn_call_or_activation', 'scope_declaration', 'non_empty_scope']);
  const delegatedOnly = classify(chain([root({ scopeRefs: [] }), child({ scopeRefs: ['write:prod'] })]));
  assert.equal(delegatedOnly.status, 'unverified_scope');
  assert.deepEqual(delegatedOnly.scopeRefs, []);
});

test('Chain shape, ordering and epoch must be exact before any scope is offered', () => {
  assert.deepEqual(classify(chain(), { expectedAuthorityEpoch: 'authority-2' }), { status: 'stale_epoch' });
  for (const levels of [
    [root({ edge: 'spawn_activation' })],
    [root({ parentSessionRef: 'parent' })],
    [root({ rootUserEventRef: null })],
    [root(), child({ parentSessionRef: 'other-session' })],
    [root(), child({ spawnCallRef: null })],
    [root(), child({ activationRef: '' })],
    [root(), child({ rootUserEventRef: 'forged-user-event' })],
    [root(), child({ sessionRef: 'root-session' })],
    [root(), child({ observedAt: 5 })],
    [root(), child({ scopeRefs: ['workspace', 'workspace'] })],
    [root(), { ...child(), extra: true }],
  ]) assert.throws(() => classify(chain(levels)), { message: 'invalid_authority_chain' });
  assert.throws(() => classify(chain([])), { message: 'invalid_authority_chain' });
  assert.throws(() => classify(chain(undefined, { revocations: [{ ref: 'r', targetSessionRef: 'root-session' }] })), { message: 'invalid_authority_chain' });
  assert.throws(() => classify(chain(), { expectedAuthorityEpoch: 7 }), { message: 'invalid_authority_chain' });
  assert.equal(classify(chain()).status, 'verified', 'options are optional and never relax the chain');
});

test('Classification output is frozen and cannot be replayed as a grant', () => {
  const result = classify(chain());
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.scopeRefs), true);
  assert.equal(Object.isFrozen(result.provenance), true);
  assert.throws(() => { result.scopeRefs.push('secrets'); });
  assert.equal(result.status, 'verified');
});
