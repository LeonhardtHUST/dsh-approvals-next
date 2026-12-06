import { decodeReviewRequest } from './review-v2.js';
import { comparePreparedExecution, decodePreparedExecution } from './execution-binding-v1.js';
import { validateGetRequest, validateOwnerDescription, validateResolveRequest } from './provider-v1.js';

const ticketFields = ['scope', 'interactionKey', 'hostEpoch', 'providerEpoch', 'revision', 'identity', 'bindingRef'];
const keyFields = ['hostInstanceId', 'providerInstanceId', 'requestId', 'attemptId'];
const sameScope = (left, right) => left.type === right.type && (left.type === 'global' || left.sessionId === right.sessionId);

/**
 * Relate the stored owner ticket and Review projection to a PreparedExecution comparison.
 * Inputs come from trusted adapters, except resolve (which is untrusted). Nothing is
 * authorized, reserved, consumed or dispatched by this pure comparator.
 */
export function compareInteractionContracts({ reviewWire, preparedWire, currentWire, ownerTicketWire, ownerDescription, resolve, requirements }) {
  validateOwnerDescription(ownerDescription);
  const review = decodeReviewRequest(reviewWire);
  const prepared = decodePreparedExecution(preparedWire);
  validateResolveRequest(resolve);
  let ticket;
  if (typeof ownerTicketWire !== 'string' || ownerTicketWire.length > 4096) throw new TypeError('invalid_owner_link');
  try {
    ticket = JSON.parse(ownerTicketWire);
    if (!ticket || Array.isArray(ticket) || Object.keys(ticket).length !== ticketFields.length
      || !ticketFields.every(key => Object.hasOwn(ticket, key)) || !Number.isSafeInteger(ticket.revision)
      || ticket.revision < 0 || Object.is(ticket.revision, -0)) throw new Error();
    const { scope, interactionKey, hostEpoch, providerEpoch, identity, bindingRef } = ticket;
    if (!identity || typeof identity !== 'object' || Array.isArray(identity)
      || Object.keys(identity).length !== Object.keys(prepared.identity).length
      || !Object.keys(prepared.identity).every(field => Object.hasOwn(identity, field))
      || (bindingRef !== null && (typeof bindingRef !== 'string' || !bindingRef.trim() || bindingRef.length > 256))) throw new Error();
    validateGetRequest({ scope, interactionKey, hostEpoch, providerEpoch });
  } catch { throw new TypeError('invalid_owner_link'); }

  if (ticket.hostEpoch !== prepared.hostEpoch || ticket.hostEpoch !== resolve.hostEpoch || ticket.hostEpoch !== ownerDescription.hostEpoch
    || ticket.providerEpoch !== resolve.providerEpoch || ticket.providerEpoch !== ownerDescription.providerEpoch
    || review.authority.authorityEpoch !== prepared.authorityEpoch) return 'stale_epoch';
  if (Object.keys(prepared.identity).some(field => prepared.identity[field] !== review.identity[field]
    || prepared.identity[field] !== ticket.identity[field]) || ticket.bindingRef !== prepared.bindingRef
    || ticket.interactionKey.hostInstanceId !== prepared.identity.hostInstance
    || ticket.interactionKey.hostInstanceId !== ownerDescription.hostInstanceId
    || ticket.interactionKey.providerInstanceId !== ownerDescription.providerInstanceId
    || !sameScope(ticket.scope, resolve.scope) || keyFields.some(field => ticket.interactionKey[field] !== resolve.interactionKey[field])
    || (ticket.scope.type === 'session' && ticket.scope.sessionId !== prepared.identity.session)) return 'identity_mismatch';
  if (resolve.expectedRevision !== ticket.revision) return 'revision_conflict';
  return comparePreparedExecution(preparedWire, currentWire, requirements);
}
