import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { classifyReceiptCapacity, classifyReceiptRetention, resolvePayloadDigest, validateRetentionLimits } from '../lib/guard/contracts/receipt-retention-v1.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/contracts/provider-v1.json', import.meta.url), 'utf8'));
const limits = Object.freeze({ operationWindowMs: 600_000, retryWindowMs: 600_000, receiptTtlMs: 86_400_000,
  maxRecords: 1024, maxBytes: 16 * 1024 * 1024 });

test('Receipt limits must be explicit and span both operation and retry windows', () => {
  assert.equal(validateRetentionLimits(limits), limits);
  for (const patch of [{ receiptTtlMs: 1_199_999 }, { retryWindowMs: 0 }, { maxBytes: Infinity }, { maxRecords: 0 }, { global: true }])
    assert.throws(() => validateRetentionLimits({ ...limits, ...patch }), { message: 'invalid_receipt_retention' });
  const minimum = { ...limits, receiptTtlMs: 1_200_000 };
  assert.equal(validateRetentionLimits(minimum), minimum);
});

test('Receipt retention fences time rollback and never evicts active records or outbox', () => {
  const record = { committedAt: 2000, decisionTerminal: true, deliveryState: 'confirmed' };
  const cutoff = record.committedAt + limits.receiptTtlMs;
  const classify = (now, patch = {}, lastObservedAt = now) => classifyReceiptRetention(limits, { ...record, ...patch }, { now, lastObservedAt });
  assert.equal(classify(cutoff - 1), 'retain_window');
  assert.equal(classify(cutoff), 'retention_elapsed');
  assert.equal(classify(cutoff + 1, { decisionTerminal: false }), 'retain_active');
  assert.equal(classify(cutoff + 1, { deliveryState: 'pending' }), 'retain_active');
  assert.equal(classify(cutoff + 1, { deliveryState: 'unverified' }), 'retention_elapsed');
  assert.equal(classify(cutoff, {}, cutoff + 1), 'clock_unverified');
  assert.equal(classify(1999), 'clock_unverified');
});

test('Receipt capacity checks complete serialized totals and rejects rather than truncates', () => {
  assert.equal(classifyReceiptCapacity(limits, { records: 1024, bytes: limits.maxBytes }), 'within_limits');
  assert.equal(classifyReceiptCapacity(limits, { records: 1025, bytes: 1 }), 'owner_unavailable');
  assert.equal(classifyReceiptCapacity(limits, { records: 1, bytes: limits.maxBytes + 1 }), 'owner_unavailable');
  assert.throws(() => classifyReceiptCapacity(limits, { records: -1, bytes: 0 }), { message: 'invalid_receipt_retention' });
});

test('Payload digest canonicalizes object keys but preserves text, Unicode and array order', () => {
  const digest = data => resolvePayloadDigest({ ...fixture.request, data });
  const text = '  café\n';
  const canonical = `{"10":true,"2":false,"text":${JSON.stringify(text)},"values":[2,1]}`;
  const expected = `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
  const value = { text, values: [2, 1], 2: false, 10: true };
  assert.equal(digest(value), expected);
  assert.equal(digest({ values: [2, 1], 10: true, 2: false, text }), expected);
  assert.notEqual(digest({ ...value, text: text.trim() }), expected);
  assert.notEqual(digest({ ...value, text: text.normalize('NFD') }), expected);
  assert.notEqual(digest({ ...value, values: [1, 2] }), expected);
  assert.throws(() => digest({ invalid: -0 }), { code: 'invalid_request' });
});
