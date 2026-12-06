import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinnedRangeReader } from '../lib/guard/evidence-v2/pinned-range.js';

const text = 'some safe\ntext';
const content = Buffer.from(text);
const grant = Object.freeze({ backendId: 'sandbox-fixture', kind: 'regular', sensitivity: 'public', objectRef: 'file-object', version: 'file-version', size: content.length });
function fixture(extra = {}) {
  const controller = new AbortController();
  const calls = [];
  const read = createPinnedRangeReader({ backendId: grant.backendId, files: new Map([['ref', grant], ['alias', grant]]),
    limits: { maxReads: 3, maxFileBytes: 32, maxResultBytes: 1024 }, signal: controller.signal,
    readPinnedRange: input => { calls.push(input); return { ...input, bytes: content.subarray(input.start, input.start + input.length) }; }, ...extra });
  return { read, calls, controller };
}
const q = (ref, start, length) => ({ ref, start, length });

test('Pinned-range reader exposes exact approved bytes and clear coverage without object refs', async () => {
  const { read, calls } = fixture();
  assert.deepEqual(await read(q('ref', 0, 4)), { status: 'available', ref: 'ref', version: grant.version, start: 0, end: 4, coverage: 'partial', text: 'some' });
  assert.equal((await read(q('ref', 0, 40))).coverage, 'complete');
  assert.equal(calls[1].length, content.length);
  assert.equal(calls[1].objectRef, grant.objectRef);
  assert.equal((await read(q('different-ref', 0, 1))).reason, 'not_authorized');
  assert.equal((await read({ ...q('ref', 0, 1), path: 'anything' })).reason, 'invalid_query');
  assert.equal(calls.length, 2);
});

test('Pinned-range reader rejects non-public grants, wrong backend/version and inexact IO', async () => {
  for (const patch of [{ sensitivity: 'private' }, { kind: 'fifo' }, { backendId: 'different-backend' }]) {
    assert.throws(() => fixture({ files: new Map([['ref', { ...grant, ...patch }]]) }), { message: 'invalid_range_grant' });
  }
  for (const [patch, reason] of [[{ version: 'new-version' }, 'object_unverified'],
    [{ backendId: 'wrong-backend' }, 'object_unverified'], [{ objectRef: 'replaced' }, 'object_unverified'],
    [{ start: 2 }, 'range_unverified'], [{ bytes: Buffer.from('longer') }, 'range_unverified'],
    [{ bytes: Uint8Array.of(255) }, 'backend_unavailable']]) {
    const { read } = fixture({ readPinnedRange: input => ({ ...input, bytes: content.subarray(0, 1), ...patch }) });
    assert.deepEqual(await read(q('ref', 0, 1)), { status: 'unavailable', reason });
  }
});

test('Pinned-range attempts share a file budget across concurrent aliases and failed IO', async () => {
  let calls = 0;
  const { read } = fixture({ limits: { maxReads: 2, maxFileBytes: 6, maxResultBytes: 1024 },
    readPinnedRange: () => { calls++; throw new Error('private backend failure'); } });
  const [first, second] = await Promise.all([read(q('ref', 0, 5)), read(q('alias', 0, 2))]);
  assert.deepEqual(first, { status: 'unavailable', reason: 'backend_unavailable' });
  assert.deepEqual(second, { status: 'unavailable', reason: 'budget_exhausted' });
  assert.equal(calls, 1);
  const small = fixture({ limits: { maxReads: 1, maxFileBytes: 16, maxResultBytes: 4 } });
  assert.deepEqual(await small.read(q('ref', 0, 1)), { status: 'unavailable', reason: 'budget_exhausted' });
  assert.deepEqual(await small.read(q('ref', 0, 1)), { status: 'unavailable', reason: 'budget_exhausted' });
  assert.equal(small.calls.length, 1);
});

test('Pinned-range cancellation discards late bytes even when the backend ignores the signal', async () => {
  let finish, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const { read, controller } = fixture({ readPinnedRange: input => new Promise(resolve => {
    finish = () => resolve({ ...input, bytes: content.subarray(0, 1) });
    entered();
  }) });
  const pending = read(q('ref', 0, 1));
  await started;
  controller.abort();
  assert.deepEqual(await pending, { status: 'unavailable', reason: 'cancelled' });
  finish();
  assert.equal((await read(q('ref', 0, 1))).reason, 'cancelled');
});
