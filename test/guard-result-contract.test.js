import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { guardStopResult } from '../lib/guard/contracts/guard-result-v1.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/contracts/guard-result-v1.json', import.meta.url), 'utf8'));
for (const [cause, action, kind] of fixture.cases) {
  test(`GuardResult stop: ${cause}`, () => {
    assert.deepEqual(guardStopResult(fixture.decisionId, cause), {
      action, reasonCodes: [cause], decisionId: fixture.decisionId, ...(kind === null ? {} : { recovery: { kind } }),
    });
  });
}

test('GuardResult stop rejects model, receipt and inherited variants without coercion', () => {
  for (const value of ['permit', 'approve', 'succeeded', 'request_evidence', 'defer_to_host', 'toString', '__proto__',
    { toString() { assert.fail('must not coerce a cause'); } }]) {
    assert.throws(() => guardStopResult(fixture.decisionId, value), { message: 'invalid_guard_stop' });
  }
  for (const value of ['', 'path/to/thing', 'line\nbreak', { toString() { assert.fail('must not coerce an ID'); } }])
    assert.throws(() => guardStopResult(value, 'timeout'), { message: 'invalid_guard_stop' });
});

test('GuardResult does not let a consumer mutate the allowed recovery for another stop', () => {
  const one = guardStopResult(fixture.decisionId, 'delivery_unverified');
  one.reasonCodes[0] = 'approved';
  one.recovery.kind = 'resend_feedback';
  assert.deepEqual(guardStopResult(fixture.decisionId, 'delivery_unverified'), {
    action: 'deny', reasonCodes: ['delivery_unverified'], decisionId: fixture.decisionId,
    recovery: { kind: 'check_delivery_status' },
  });
});
