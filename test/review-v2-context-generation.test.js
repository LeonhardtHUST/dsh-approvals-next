import test from 'node:test';
import assert from 'node:assert/strict';
import { guardProjectionGeneration as guard } from '../lib/guard/context-v2/projection-generation.js';

const message = (id, projectionVersion = 'v1') => ({ id, projectionVersion, sequence: 1, text: `${id} text` });
const base = (overrides = {}) => ({ projectionVersion: 'v1', watermark: 10, replacements: [], messages: [], ...overrides });

test('A clean projection without replacements passes through unchanged', () => {
  const result = guard(base({ messages: [message('m1'), message('m2')] }));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.messages.map(entry => entry.id), ['m1', 'm2']);
  assert.deepEqual(result.stale, []);
  assert.deepEqual(result.mixed, []);
});

test('A summary plus any replaced original is refused as a mixed generation', () => {
  const result = guard(base({
    replacements: [{ summaryId: 'summary-1', replacedIds: ['m1', 'm2'] }],
    messages: [message('summary-1'), message('m1'), message('m3')],
  }));
  assert.equal(result.status, 'mixed_generation');
  assert.deepEqual(result.messages, [], 'a mixed projection must not be usable');
  assert.deepEqual(result.mixed, [{ messageId: 'm1', summaryId: 'summary-1' }]);
});

test('The replacement summary alone is the effective history', () => {
  const result = guard(base({ replacements: [{ summaryId: 'summary-1', replacedIds: ['m1', 'm2'] }],
    messages: [message('summary-1'), message('m3')] }));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.messages.map(entry => entry.id), ['summary-1', 'm3']);
  assert.deepEqual(result.missingSummaries, []);
});

test('Messages from another projection version are reported, not silently merged', () => {
  const result = guard(base({ messages: [message('m1'), message('old', 'v0')] }));
  assert.equal(result.status, 'stale_projection');
  assert.deepEqual(result.stale, ['old']);
  assert.deepEqual(result.messages, [], 'a stale projection is not a usable input');
  const withReplacement = guard(base({ projectionVersion: 'v2', replacements: [{ summaryId: 's', replacedIds: ['m1'] }],
    messages: [message('s', 'v2'), message('m1', 'v1')] }));
  assert.equal(withReplacement.status, 'mixed_generation', 'an old original beside a new summary stays mixed');
});

test('Missing summary for a declared replacement is reported without inventing one', () => {
  const result = guard(base({ replacements: [{ summaryId: 'summary-x', replacedIds: ['m1'] }], messages: [message('m2')] }));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.missingSummaries, ['summary-x']);
});

test('Malformed projection inputs are rejected instead of repaired', () => {
  for (const bad of [{}, { projectionVersion: '', watermark: 1, messages: [] },
    { projectionVersion: 'v1', watermark: -1, messages: [] }, { projectionVersion: 'v1', watermark: 1, messages: 'x' },
    { projectionVersion: 'v1', watermark: 1, messages: [], replacements: [{}] },
    { projectionVersion: 'v1', watermark: 1, messages: [], replacements: [{ summaryId: 's', replacedIds: [] }] },
    { projectionVersion: 'v1', watermark: 1, messages: [], replacements: [{ summaryId: 's', replacedIds: ['s'] }] },
    { projectionVersion: 'v1', watermark: 1, messages: [], replacements: [{ summaryId: 'a', replacedIds: ['m1'] }, { summaryId: 'b', replacedIds: ['m1'] }] },
    { projectionVersion: 'v1', watermark: 1, messages: [message('m1'), message('m1')] },
    { projectionVersion: 'v1', watermark: 1, messages: [{ id: 'm1' }] }]) {
    assert.throws(() => guard(bad), { message: 'invalid_projection_generation' });
  }
});
