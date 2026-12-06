import { EXIT_PATHS } from './exit-paths.js';

/**
 * Runtime annotation for the registered exit paths (plan §22 "所有早退分支登记").
 *
 * The static scanner in `verify-exit-paths.mjs` proves every `finish()` site is listed.
 * This module makes the *actual* exit observable in the audit record so a real decision
 * can be traced back to one registered id. It never changes an action, never throws and
 * returns `null` when a reason is not unambiguously one of the registered exits.
 */
const TABLE = {
  'session-allowlist-hit': 'session-allowlist-hit',
  'outside-workspace-defer-to-host': 'outside-workspace-defer-to-host',
  'bounded-local-destructive-defer-to-host': 'bounded-local-destructive-defer-to-host',
  'verified-local-operation-defer-to-host': 'verified-local-operation-defer-to-host',
  'safe-local-operation-host-sandbox': 'safe-local-operation-host-sandbox',
  'plugin-approval-grant-unavailable': 'plugin-approval-grant-unavailable',
  'approval-wait-timeout': 'approval-wait-timeout',
  'review-timeout': 'interrupted-review',
  'guard-exception': 'guard-exception',
  'review-cancelled': 'review-cancelled-direct',
};
const REGISTERED = new Set(EXIT_PATHS.map(entry => entry.id));

/** `kind` only disambiguates `review-cancelled`: a deny there is not a cancel exit. */
export function exitPathOf(reason, kind) {
  if (typeof reason !== 'string' || !Object.hasOwn(TABLE, reason)) return null;
  const id = TABLE[reason];
  if (id === 'review-cancelled-direct' && kind !== 'cancel') return null;
  return REGISTERED.has(id) ? id : null;
}

export const EXIT_PATH_TABLE = Object.freeze({ ...TABLE });
