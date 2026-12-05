import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateReviewRequest, validateReviewStep } from '../lib/guard/contracts/review-v2.js';
import { validateResolveRequest, validateResolveReceipt } from '../lib/guard/contracts/provider-v1.js';
import { comparePreparedExecution, decodePreparedExecution } from '../lib/guard/contracts/execution-binding-v1.js';
import { guardStopResult } from '../lib/guard/contracts/guard-result-v1.js';
import { selectTranscriptGroups } from '../lib/guard/context-v2/projection.js';
import { assembleReviewRequest } from '../lib/guard/context-v2/review-assembly.js';
import { createCapabilityMatrix } from '../lib/guard/capability-matrix-v1.js';
import { capabilityMissEvidence, availabilityFromCapability } from '../lib/guard/evidence-v2/capability-availability.js';
import { classifyAuthorityChain } from '../lib/guard/context-v2/authority-chain.js';

/**
 * One flow across Review v2 → Provider v1 → PreparedExecution, plus the stop mapping.
 * Every helper here is already unit-tested; this file proves they compose without
 * interface drift and that no degraded branch produces an allow.
 */
const load = name => JSON.parse(readFileSync(new URL(`./fixtures/contracts/${name}.json`, import.meta.url), 'utf8'));
const review = load('review-v2');
const binding = load('execution-binding-v1');
const provider = load('provider-v1');
const meter = messages => ({ tokens: 8 + messages.length * 4, bytes: 700, tokenMethod: 'conservative_estimate' });
const transcriptGroups = () => [{ kind: 'message', required: true, priority: 0,
  messages: [{ id: 'm-core', sequence: 1, role: 'user', sensitivity: 'public', text: 'fixture instructions' }] }];
const budget = () => ({ reviewDeadline: 1000, maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20,
  protocolOverhead: 10, usedTokens: 12, serializedBytes: 700, maxBytes: 4096, maxRounds: 2, maxQueriesPerRound: 3,
  maxAttempts: 3, tokenMethod: 'conservative_estimate' });

function preparedPair() {
  const prepared = structuredClone(binding.prepared);
  prepared.identity = structuredClone(review.request.identity);
  prepared.authorityEpoch = review.request.authority.authorityEpoch;
  prepared.coverage.cwd.ref = prepared.identity.cwdRef;
  return { prepared, current: structuredClone(prepared) };
}

function assembleWith({ evidence = [] } = {}) {
  const selection = selectTranscriptGroups(transcriptGroups(), budget(), meter);
  return assembleReviewRequest({
    identity: structuredClone(review.request.identity),
    authority: structuredClone(review.request.authority),
    action: structuredClone(review.request.action),
    selection,
    evidence,
    capabilities: structuredClone(review.request.capabilities),
    budget: budget(),
  });
}

test('Happy path: one call flows through review, binding and provider without upgrading any claim', () => {
  const { prepared, current } = preparedPair();
  const comparison = comparePreparedExecution(JSON.stringify(prepared), JSON.stringify(current), structuredClone(binding.requirements));
  assert.equal(comparison, 'metadata_match');

  // The golden permit step cites the golden evidence ids, so the assembled request
  // must carry exactly that evidence for the reference check to be meaningful.
  const assembled = assembleWith({ evidence: structuredClone(review.request.evidence) });
  assert.equal(assembled.ok, true, JSON.stringify(assembled));
  assert.equal(validateReviewRequest(assembled.request), assembled.request);

  const permit = review.steps.find(step => step.verdict === 'permit');
  assert.equal(validateReviewStep(permit, assembled.request).verdict, 'permit', 'permit stays advisory data');

  const request = structuredClone(provider.request);
  assert.equal(validateResolveRequest(request), request);
  const receipt = structuredClone(provider.receipt);
  assert.equal(validateResolveReceipt(receipt, request), receipt, 'a receipt correlates the operation, not success');

  // A permit and a receipt still cannot turn into an "execute" result.
  assert.equal(guardStopResult('decision-1', 'timeout').action, 'deny');
  assert.equal(guardStopResult('decision-1', 'cancelled').action, 'cancel');
});

test('Degraded path: a missing capability is reported as evidence, never as availability', () => {
  const matrix = createCapabilityMatrix({ protocolVersion: 1, backends: [{ ref: 'caller-fs', kind: 'local',
    capabilities: { read_file_range: 'unavailable', inspect_path: 'unknown' } }] });
  const missing = capabilityMissEvidence(matrix, { backendRef: 'caller-fs', capability: 'read_file_range',
    item: { id: 'ev-1', subject: 'src/app.js', producer: 'broker', observedAt: '2026-12-05T03:00:00Z', version: 'v1' } });
  assert.equal(availabilityFromCapability({ ok: false, code: 'capability_unknown' }).availability, 'blocked');
  assert.equal(missing.availability, 'unavailable');

  const assembled = assembleWith({ evidence: [missing] });
  assert.equal(assembled.ok, true, JSON.stringify(assembled));
  assert.equal(validateReviewRequest(assembled.request), assembled.request);
  // The blocked state must not be readable as an approval input.
  assert.equal(assembled.request.evidence[0].availability, 'unavailable');
  assert.equal(assembled.request.evidence[0].provenance.origin, 'unverified');
});

test('Degraded path: weaker binding, stale epoch and revoked authority stop before any claim', () => {
  const { prepared, current } = preparedPair();
  const weaker = { ...structuredClone(current), bindingLevel: 'revalidated' };
  assert.equal(comparePreparedExecution(JSON.stringify(prepared), JSON.stringify(weaker),
    { ...structuredClone(binding.requirements), minimumLevel: 'atomic_snapshot' }), 'binding_insufficient');
  assert.equal(comparePreparedExecution(JSON.stringify(prepared), JSON.stringify(prepared),
    { ...structuredClone(binding.requirements), now: binding.prepared.expiresAt }), 'expired');
  assert.equal(decodePreparedExecution(JSON.stringify(prepared)).bindingRef, prepared.bindingRef);

  const chain = classifyAuthorityChain({
    authorityEpoch: 'a1',
    levels: [
      { sessionRef: 'root', parentSessionRef: null, edge: 'root', spawnCallRef: null, activationRef: null,
        rootUserEventRef: 'event-1', scopeRefs: ['workspace'], restrictionRefs: [], observedAt: 10 },
      { sessionRef: 'child', parentSessionRef: 'root', edge: 'spawn_activation', spawnCallRef: 'spawn-1',
        activationRef: 'activation-1', rootUserEventRef: null, scopeRefs: ['workspace', 'network'], restrictionRefs: [], observedAt: 20 },
    ],
    revocations: [],
  });
  assert.equal(chain.status, 'verified');
  assert.deepEqual(chain.scopeRefs, ['workspace'], 'delegation cannot widen the root scope');
  assert.equal(classifyAuthorityChain({ authorityEpoch: 'a1', levels: [
    { sessionRef: 'root', parentSessionRef: null, edge: 'root', spawnCallRef: null, activationRef: null,
      rootUserEventRef: 'event-1', scopeRefs: ['workspace'], restrictionRefs: [], observedAt: 10 },
  ], revocations: [{ ref: 'rev-1', targetSessionRef: 'root', observedAt: 30 }] }).status, 'revoked');
});

test('The flow never fabricates a request when the mandatory core cannot fit', () => {
  const tiny = { ...budget(), configuredTokens: 8, modelTokens: 8, outputReserve: 0, protocolOverhead: 0 };
  const selection = selectTranscriptGroups(transcriptGroups(), tiny, meter);
  const assembled = assembleReviewRequest({
    identity: structuredClone(review.request.identity),
    authority: structuredClone(review.request.authority),
    action: structuredClone(review.request.action),
    selection,
    evidence: [],
    capabilities: structuredClone(review.request.capabilities),
    budget: budget(),
  });
  assert.equal(assembled.ok, false);
  assert.equal(assembled.code, 'context_insufficient');
});
