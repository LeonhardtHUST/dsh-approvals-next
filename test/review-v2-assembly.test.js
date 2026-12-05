import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assembleReviewRequest as assemble } from '../lib/guard/context-v2/review-assembly.js';
import { selectTranscriptGroups as select } from '../lib/guard/context-v2/projection.js';
import { validateReviewRequest } from '../lib/guard/contracts/review-v2.js';

const golden = JSON.parse(readFileSync(new URL('./fixtures/contracts/review-v2.json', import.meta.url), 'utf8'));
const meter = messages => ({ tokens: 8 + messages.length * 4, bytes: 600, tokenMethod: 'conservative_estimate' });
const source = (id, sequence, role, extra = {}) => ({ id, sequence, role, sensitivity: 'public', text: `${id} 原文`, ...extra });
const groups = () => [
  { kind: 'message', required: true, priority: 0, messages: [source('m-core', 1, 'user')] },
  { kind: 'tool_exchange', required: false, priority: 9, messages: [source('m-call', 2, 'assistant', { toolCallId: 'c-1' }), source('m-result', 3, 'tool', { toolCallId: 'c-1' })] },
];
const budget = () => ({ reviewDeadline: 1000, maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10,
  usedTokens: 12, serializedBytes: 600, maxBytes: 4096, maxRounds: 2, maxQueriesPerRound: 3, maxAttempts: 3, tokenMethod: 'conservative_estimate' });
const parts = (selection) => ({
  identity: structuredClone(golden.request.identity),
  authority: structuredClone(golden.request.authority),
  action: structuredClone(golden.request.action),
  evidence: structuredClone(golden.request.evidence),
  capabilities: structuredClone(golden.request.capabilities),
  budget: budget(),
  selection,
});

test('Assembled input passes the authoritative Review v2 validator', () => {
  const selection = select(groups(), { maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10, maxBytes: 4096 }, meter);
  const result = assemble(parts(selection));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(validateReviewRequest(result.request), result.request);
  assert.deepEqual(result.request.transcript.messages.map(message => [message.id, message.role, message.order]),
    [['m-call', 'assistant', 2], ['m-result', 'tool', 3], ['m-core', 'user', 1]].sort((a, b) => a[2] - b[2]));
  assert.deepEqual(result.request.transcript.selected, result.request.transcript.messages.map(message => message.id));
  assert.equal(result.request.transcript.messages.find(m => m.role === 'user').toolGroupRef, 'none', 'non-tool messages carry the convention sentinel');
  assert.equal(result.request.transcript.messages.find(m => m.role === 'assistant').toolGroupRef, 'c-1');
});

test('An unfittable mandatory core is reported, never assembled partially', () => {
  const selection = select(groups(), { maxMessages: 4, configuredTokens: 8, modelTokens: 200, outputReserve: 20, protocolOverhead: 10, maxBytes: 4096 }, meter);
  assert.equal(selection.status, 'context_insufficient');
  const result = assemble(parts(selection));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'context_insufficient');
  assert.equal(Object.hasOwn(result, 'request'), false);
});

test('Dropped optional history is echoed as partial coverage, never as complete', () => {
  const selection = select(groups(), { maxMessages: 1, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10, maxBytes: 4096 }, meter);
  const result = assemble(parts(selection));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.request.transcript.coverage.status, 'partial');
  assert.ok(result.request.transcript.coverage.missing.length > 0);
  assert.deepEqual(result.request.transcript.omitted, result.request.transcript.coverage.missing);
});

test('Contract violations surface as their own codes instead of a fabricated request', () => {
  const selection = select(groups(), { maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10, maxBytes: 4096 }, meter);
  const mismatched = parts(selection);
  mismatched.action = { ...mismatched.action, rawArgumentsDigest: 'other-digest' };
  assert.deepEqual(assemble(mismatched), { ok: false, code: 'IDENTITY_MISMATCH' });
  const tooMany = parts(selection);
  tooMany.budget = { ...budget(), usedTokens: 500 };
  assert.deepEqual(assemble(tooMany), { ok: false, code: 'CONTEXT_INSUFFICIENT' });
  const wrongProtocol = parts(selection);
  wrongProtocol.capabilities = { ...wrongProtocol.capabilities, outputProtocols: [] };
  assert.equal(assemble(wrongProtocol).ok, true, 'output protocol gating belongs to validateReviewStep, not assembly');
});

test('Missing parts are rejected rather than defaulted', () => {
  for (const bad of [undefined, {}, { ...parts({ status: 'selected', messages: [] }) },
    { ...parts({ status: 'selected', messages: [] }), identity: null }]) {
    assert.throws(() => assemble(bad), { message: 'invalid_review_assembly' });
  }
  const selection = select(groups(), { maxMessages: 4, configuredTokens: 200, modelTokens: 200, outputReserve: 20, protocolOverhead: 10, maxBytes: 4096 }, meter);
  const unknownRole = parts({ ...selection, messages: [{ ...selection.messages[0], sourceRole: 'root' }] });
  assert.throws(() => assemble(unknownRole), { message: 'invalid_review_assembly' });
});
