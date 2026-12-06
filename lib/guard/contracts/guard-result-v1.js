/** Pure mapping for final stops and recovery. No allow, ask, grant or dispatch path. */
const failure = Object.freeze({
  context_insufficient: ['deny', 'supply_context'],
  evidence_insufficient: ['deny', 'refresh_evidence'],
  binding_insufficient: ['deny', 'use_supported_host'],
  binding_changed: ['deny', 'request_fresh_review'],
  known_danger: ['deny'],
  policy_denied: ['deny'],
  approval_unavailable: ['deny', 'use_interactive_host'],
  host_state_unavailable: ['deny', 'restore_host_state'],
  timeout: ['deny', 'request_fresh_review'],
  cancelled: ['cancel'],
  unavailable: ['deny', 'restore_host_state'],
  invalid_output: ['deny', 'request_fresh_review'],
  stale_epoch: ['deny', 'request_fresh_review'],
  expired: ['deny', 'request_fresh_review'],
  revision_conflict: ['deny', 'refresh_ticket'],
  operation_conflict: ['deny', 'refresh_ticket'],
  delivery_unverified: ['deny', 'check_delivery_status'],
  receipt_unverified: ['deny', 'check_receipt_status'],
});

/** Only trusted runtime code may classify cause and supply an opaque decisionId. */
export function guardStopResult(decisionId, cause) {
  if (typeof decisionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(decisionId)
    || typeof cause !== 'string' || !Object.hasOwn(failure, cause)) throw new TypeError('invalid_guard_stop');
  const [action, kind] = failure[cause];
  return { action, reasonCodes: [cause], decisionId, ...(kind === undefined ? {} : { recovery: { kind } }) };
}
