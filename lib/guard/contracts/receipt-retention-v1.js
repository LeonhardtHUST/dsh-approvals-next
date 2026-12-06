import { createHash } from 'node:crypto';
import { validateResolveRequest } from './provider-v1.js';

const counter = n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);
const exact = (record, fields) => record && typeof record === 'object' && !Array.isArray(record)
  && Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
const fail = () => { throw new TypeError('invalid_receipt_retention'); };

/** Limits are explicit trusted adapter inputs, never inferred from an absent config. */
export function validateRetentionLimits(limits) {
  const fields = ['operationWindowMs', 'retryWindowMs', 'receiptTtlMs', 'maxRecords', 'maxBytes'];
  if (!exact(limits, fields) || !fields.every(key => counter(limits[key]) && limits[key] > 0)
    || limits.operationWindowMs > limits.receiptTtlMs - limits.retryWindowMs) fail();
  return limits;
}

/** A block/eviction hint for a trusted single writer; not authority or a deletion. */
export function classifyReceiptRetention(limits, record, observed) {
  validateRetentionLimits(limits);
  if (!exact(record, ['committedAt', 'decisionTerminal', 'deliveryState']) || !counter(record.committedAt)
    || typeof record.decisionTerminal !== 'boolean'
    || !['none', 'pending', 'confirmed', 'failed', 'unverified'].includes(record.deliveryState)
    || !exact(observed, ['now', 'lastObservedAt']) || !counter(observed.now) || !counter(observed.lastObservedAt)) fail();
  if (observed.now < observed.lastObservedAt || observed.now < record.committedAt) return 'clock_unverified';
  if (!record.decisionTerminal || record.deliveryState === 'pending') return 'retain_active';
  return observed.now - record.committedAt < limits.receiptTtlMs ? 'retain_window' : 'retention_elapsed';
}

/** Capacity after any independently justified eviction; enforce before durable commit. */
export function classifyReceiptCapacity(limits, proposed) {
  validateRetentionLimits(limits);
  if (!exact(proposed, ['records', 'bytes']) || !counter(proposed.records) || !counter(proposed.bytes)) fail();
  return proposed.records <= limits.maxRecords && proposed.bytes <= limits.maxBytes ? 'within_limits' : 'owner_unavailable';
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

/** Private operation correlation only; a digest is not identity, consent or feedback. */
export function resolvePayloadDigest(request) {
  validateResolveRequest(request);
  return `sha256:${createHash('sha256').update(canonical(request.data), 'utf8').digest('hex')}`;
}
