import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCapabilityMatrix } from '../lib/guard/capability-matrix-v1.js';
import { assembleReviewRequest } from '../lib/guard/context-v2/review-assembly.js';
import { selectTranscriptGroups } from '../lib/guard/context-v2/projection.js';
import { availabilityFromCapability, capabilityMissEvidence } from '../lib/guard/evidence-v2/capability-availability.js';
import { validateReviewRequest } from '../lib/guard/contracts/review-v2.js';

const matrix = createCapabilityMatrix({
  protocolVersion: 1,
  backends: [{ ref: 'caller-fs', kind: 'local', capabilities: { read_file_range: 'unavailable', inspect_path: 'unknown', inspect_env: 'available' } }],
});
const item = { id: 'ev-miss', subject: 'src/app.js', producer: 'guard-broker', observedAt: '2026-12-05T03:00:00Z', version: 'v1' };
const golden = JSON.parse(readFileSync(new URL('./fixtures/contracts/review-v2.json', import.meta.url), 'utf8'));

test('Capability results map to the three evidence availability words, unknown stays blocked', () => {
  assert.deepEqual(availabilityFromCapability({ ok: true }), { availability: 'available', reason: null });
  assert.deepEqual(availabilityFromCapability({ ok: false, code: 'capability_unavailable' }), { availability: 'unavailable', reason: 'capability_unavailable' });
  assert.deepEqual(availabilityFromCapability({ ok: false, code: 'capability_unknown' }), { availability: 'blocked', reason: 'capability_unknown' });
  assert.deepEqual(availabilityFromCapability({ ok: false, code: 'unknown_backend' }), { availability: 'blocked', reason: 'unknown_backend' });
  for (const bad of [undefined, {}, { ok: 'yes' }, { ok: false, code: 'capability_magic' }])
    assert.throws(() => availabilityFromCapability(bad), { message: 'invalid_capability_evidence' });
});

test('Missing-capability evidence never claims verified provenance or complete coverage', () => {
  const unavailable = capabilityMissEvidence(matrix, { backendRef: 'caller-fs', capability: 'read_file_range', item });
  assert.equal(unavailable.availability, 'unavailable');
  assert.equal(unavailable.completeness, 'unknown');
  assert.equal(unavailable.bindingLevel, 'unbound');
  assert.equal(unavailable.sensitivity, 'public');
  assert.deepEqual(unavailable.provenance, { origin: 'unverified', content: 'unknown', scope: 'unknown' });
  assert.deepEqual(unavailable.coverage, { status: 'partial', covered: [], missing: ['read_file_range'] });
  assert.equal(unavailable.claimKind, 'capability_missing');
  assert.equal(Object.isFrozen(unavailable), true);

  const blocked = capabilityMissEvidence(matrix, { backendRef: 'caller-fs', capability: 'inspect_path', item });
  assert.equal(blocked.availability, 'blocked', 'an unknown capability is blocked, not reported as absent');
  assert.equal(capabilityMissEvidence(matrix, { backendRef: 'ghost', capability: 'inspect_env', item }).availability, 'blocked');
});

test('Such evidence is accepted by the authoritative Review v2 validator inside a real request', () => {
  const meter = messages => ({ tokens: 8 + messages.length * 4, bytes: 600, tokenMethod: 'conservative_estimate' });
  const selection = selectTranscriptGroups([{ kind: 'message', required: true, priority: 0,
    messages: [{ id: 'm1', sequence: 1, role: 'user', sensitivity: 'public', text: 'fixture' }] }],
  { maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10, maxBytes: 4096 }, meter);
  const result = assembleReviewRequest({
    identity: structuredClone(golden.request.identity),
    authority: structuredClone(golden.request.authority),
    action: structuredClone(golden.request.action),
    selection,
    evidence: [capabilityMissEvidence(matrix, { backendRef: 'caller-fs', capability: 'read_file_range', item })],
    capabilities: structuredClone(golden.request.capabilities),
    budget: { reviewDeadline: 1000, maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10,
      usedTokens: 12, serializedBytes: 600, maxBytes: 4096, maxRounds: 2, maxQueriesPerRound: 3, maxAttempts: 3, tokenMethod: 'conservative_estimate' },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(validateReviewRequest(result.request), result.request);
  assert.equal(result.request.evidence[0].claimKind, 'capability_missing');
});

test('Malformed evidence identity is rejected instead of defaulted', () => {
  for (const bad of [undefined, {}, { ...item, id: '' }, { ...item, subject: 5 }, { ...item, producer: ' ' }])
    assert.throws(() => capabilityMissEvidence(matrix, { backendRef: 'caller-fs', capability: 'inspect_env', item: bad }),
      { message: 'invalid_capability_evidence' });
});
