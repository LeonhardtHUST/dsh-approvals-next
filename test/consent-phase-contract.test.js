import test from 'node:test';
import assert from 'node:assert/strict';
import { describeConsentTransition as next } from '../lib/guard/contracts/consent-phase-v1.js';

test('Consent phase requires persistence, confirmed delivery and current validation in order', () => {
  assert.equal(next('awaiting_decision', 'commit_failed'), 'awaiting_decision');
  assert.equal(next('awaiting_decision', 'commit_unverified'), 'closed');
  assert.equal(next('awaiting_decision', 'committed_with_feedback'), 'pending_delivery');
  assert.equal(next('pending_delivery', 'validation_passed'), null);
  assert.equal(next('pending_delivery', 'host_consumption_recorded'), null);
  assert.equal(next('pending_delivery', 'delivery_confirmed'), 'pending_validation');
  assert.equal(next('pending_validation', 'host_consumption_recorded'), null);
  assert.equal(next('pending_validation', 'validation_passed'), 'claimable');
  assert.equal(next('claimable', 'host_consumption_recorded'), 'consumed');
  assert.equal(next('consumed', 'host_consumption_recorded'), null);
  assert.equal(next('awaiting_decision', 'committed_without_feedback'), 'pending_validation');
});

test('Unknown delivery, expiry, restart and revocation do not reopen a stopped attempt', () => {
  assert.equal(next('pending_delivery', 'delivery_unknown'), 'closed');
  assert.equal(next('pending_delivery', 'delivery_failed'), 'closed');
  assert.equal(next('pending_validation', 'validation_failed'), 'closed');
  assert.equal(next('awaiting_decision', 'closed_without_execution'), 'closed');
  for (const phase of ['awaiting_decision', 'pending_delivery', 'pending_validation', 'claimable', 'closed']) {
    for (const event of ['caller_cancelled', 'ticket_expired', 'binding_expired', 'authority_changed',
      'policy_changed', 'owner_replaced', 'host_restarted']) assert.equal(next(phase, event), 'closed');
  }
  for (const event of ['committed_with_feedback', 'delivery_confirmed', 'validation_passed', 'host_consumption_recorded']) {
    assert.equal(next('closed', event), null);
    assert.equal(next('consumed', event), null);
  }
  assert.equal(next('consumed', 'host_restarted'), null, 'historical consumption stays consumed; no current entitlement');
});

test('Raw suggestions, decisions, receipts and inherited keys do not form phase events', () => {
  for (const event of ['permit', 'approve', 'replay_receipt', 'historic_receipt_found', 'succeeded', 'constructor', { ok: true }])
    assert.throws(() => next('awaiting_decision', event), { message: 'invalid_consent_phase' });
  assert.throws(() => next('__proto__', 'delivery_confirmed'), { message: 'invalid_consent_phase' });
});
