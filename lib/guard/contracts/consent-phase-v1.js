/** Declarative approval lifecycle. No persistence, authentication, nonce or waiter. */
const table = {
  awaiting_decision: { committed_with_feedback: 'pending_delivery', committed_without_feedback: 'pending_validation',
    closed_without_execution: 'closed', commit_failed: 'awaiting_decision', commit_unverified: 'closed' },
  pending_delivery: { delivery_confirmed: 'pending_validation', delivery_unknown: 'closed', delivery_failed: 'closed' },
  pending_validation: { validation_passed: 'claimable', validation_failed: 'closed' },
  claimable: { host_consumption_recorded: 'consumed' },
  consumed: {},
  closed: {},
};
const invalidations = ['caller_cancelled', 'ticket_expired', 'binding_expired', 'authority_changed',
  'policy_changed', 'owner_replaced', 'host_restarted'];
const knownEvents = new Set([...Object.values(table).flatMap(events => Object.keys(events)), ...invalidations]);

/**
 * A valid transition is a declaration only. Event names describe authenticated and
 * verified runtime facts; this table does not establish those facts or grant execution.
 */
export function describeConsentTransition(phase, event) {
  if (typeof phase !== 'string' || !Object.hasOwn(table, phase) || typeof event !== 'string'
    || !knownEvents.has(event)) throw new TypeError('invalid_consent_phase');
  if (invalidations.includes(event)) return phase === 'consumed' ? null : 'closed';
  if (!Object.hasOwn(table[phase], event)) return null;
  return table[phase][event];
}
