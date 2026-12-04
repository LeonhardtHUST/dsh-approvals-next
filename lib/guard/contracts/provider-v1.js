/** Unwired Provider v1 JSON boundary. Validation is neither authentication nor execution. */
export class ProviderContractError extends Error {
  constructor(code = 'invalid_request') { super(code); this.name = 'ProviderContractError'; this.code = code; }
}
const fail = code => { throw new ProviderContractError(code); };
const id = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 256;
const seq = v => Number.isSafeInteger(v) && v >= 0;
const keyFields = ['hostInstanceId', 'providerInstanceId', 'requestId', 'attemptId'];
export const PROVIDER_ACTIONS = Object.freeze(['approve', 'reject', 'return_for_edit', 'cancel', 'answer']);
// This vocabulary belongs only to the DE owner, not the generic NT registry.
const decisions = Object.freeze({
  approve: Object.freeze(['approved_once', 'approved_rule']),
  reject: Object.freeze(['rejected']),
  return_for_edit: Object.freeze(['returned_for_edit']),
  cancel: Object.freeze(['cancelled']),
  answer: Object.freeze(['answered']),
});
const terminalStatuses = Object.freeze([...Object.values(decisions).flat(), 'timed_out', 'expired']);
const validDecision = (value, action) => typeof value === 'string'
  && Object.hasOwn(decisions, action) && decisions[action].includes(value);
// Descriptors first: no getters/toJSON, custom prototypes, sparse arrays or lossy values.
function json(v, seen = new Set(), depth = 0) {
  if (depth > 64) fail();
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0)) return;
  if (typeof v !== 'object' || seen.has(v)) fail();
  const array = Array.isArray(v), proto = Object.getPrototypeOf(v);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) fail();
  seen.add(v);
  for (const k of Reflect.ownKeys(v)) {
    if (array && k === 'length') continue;
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (typeof k !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(k)
      || !d.enumerable || !Object.hasOwn(d, 'value')) fail();
    json(d.value, seen, depth + 1);
  }
  if (array && (Object.keys(v).length !== v.length || !Object.keys(v).every((k, i) => k === String(i)))) fail();
  seen.delete(v);
}
function shape(v, fields, optional = []) {
  if (!v || typeof v !== 'object' || Array.isArray(v)
    || !fields.every(k => Object.hasOwn(v, k))
    || !Object.keys(v).every(k => fields.includes(k) || optional.includes(k))) fail();
}
function key(v) { shape(v, keyFields); if (!keyFields.every(k => id(v[k]))) fail(); }
function scope(v) {
  if (v?.type === 'global') shape(v, ['type']);
  else { shape(v, ['type', 'sessionId']); if (v.type !== 'session' || !id(v.sessionId)) fail(); }
}
export function validateResolveRequest(v) {
  json(v);
  shape(v, ['scope', 'interactionKey', 'hostEpoch', 'providerEpoch', 'expectedRevision', 'operationId', 'action', 'data']);
  scope(v.scope); key(v.interactionKey);
  if (!id(v.hostEpoch) || !id(v.providerEpoch) || !seq(v.expectedRevision) || !id(v.operationId)
    || !PROVIDER_ACTIONS.includes(v.action)) fail();
  // Payload stays opaque JSON for the real owner to validate as a whole batch.
  return v;
}
export function encodeResolveRequest(v) { return JSON.stringify(validateResolveRequest(v)); }
export function decodeResolveRequest(text) {
  if (typeof text !== 'string') fail('invalid_json');
  let v; try { v = JSON.parse(text); } catch { fail('invalid_json'); }
  return validateResolveRequest(v);
}
/** Validates an owner decision acknowledgement, NEVER a tool execution success. */
export function validateResolveReceipt(result, request) {
  validateResolveRequest(request);
  try {
    json(result);
    if (!result || result.ok !== true) fail();
    const r = Object.hasOwn(result, 'receipt') ? result.receipt : result;
    shape(r, ['operationId', 'interactionKey', 'hostEpoch', 'providerEpoch', 'expectedRevision', 'revision', 'action'], ['ok', 'decision']);
    key(r.interactionKey);
    if ((Object.hasOwn(r, 'ok') && r.ok !== true)
      || !seq(r.revision) || r.revision <= request.expectedRevision) fail();
    for (const value of [r, result]) {
      if (Object.hasOwn(value, 'decision') && !validDecision(value.decision, request.action)) fail();
    }
    if (Object.hasOwn(r, 'decision') && Object.hasOwn(result, 'decision') && result.decision !== r.decision) fail();
    for (const field of ['operationId', 'hostEpoch', 'providerEpoch', 'expectedRevision', 'action']) {
      if (r[field] !== request[field] || (Object.hasOwn(result, field) && result[field] !== r[field])) fail();
    }
    for (const k of keyFields) if (r.interactionKey[k] !== request.interactionKey[k]) fail();
    if (Object.hasOwn(result, 'interactionKey')) {
      key(result.interactionKey);
      if (!keyFields.every(k => result.interactionKey[k] === request.interactionKey[k])) fail();
    }
    if (Object.hasOwn(result, 'revision') && result.revision !== r.revision) fail();
    if (result.status === 'pending') fail();
    if (Object.hasOwn(result, 'item')) {
      const item = result.item;
      if (!item || typeof item !== 'object' || Array.isArray(item)
        || !Object.hasOwn(item, 'status') || typeof item.status !== 'string' || !terminalStatuses.includes(item.status)
        || !seq(item.revision) || item.revision < r.revision
        || item.hostEpoch !== r.hostEpoch || item.providerEpoch !== r.providerEpoch) fail();
      key(item.interactionKey);
      if (!keyFields.every(k => item.interactionKey[k] === r.interactionKey[k])) fail();
      for (const value of [r, result]) {
        if (Object.hasOwn(value, 'decision') && item.status !== value.decision) fail();
      }
      if (request.scope.type === 'session' && Object.hasOwn(item, 'sessionId')
        && item.sessionId !== request.scope.sessionId) fail();
    }
    // Transport authority claims must never be treated as receipt data.
    if (['actor', 'grant'].some(k => Object.hasOwn(result, k))) fail();
    return result;
  } catch { fail('invalid_receipt'); }
}


// Owner wire, not the registry's aggregated {sources, watermark[]} projection.
export function validateOwnerDescription(v) {
  json(v);
  shape(v, ['protocolVersion','hostInstanceId','providerInstanceId','hostEpoch','providerEpoch','complete','actions'],
    ['feedbackChannels','canGet','canSubscribe']);
  if (v.protocolVersion !== 1) fail('unsupported_version');
  if (!['hostInstanceId','providerInstanceId','hostEpoch','providerEpoch'].every(k => id(v[k]))
    || typeof v.complete !== 'boolean') fail('invalid_description');
  for (const field of ['actions','feedbackChannels']) {
    if (!Object.hasOwn(v,field)) continue;
    if (!Array.isArray(v[field]) || !v[field].every(id) || new Set(v[field]).size !== v[field].length) fail('invalid_description');
  }
  for (const field of ['canGet','canSubscribe'])
    if (Object.hasOwn(v,field) && typeof v[field] !== 'boolean') fail('invalid_description');
  return v;
}
export function validateOwnerListRequest(v) {
  json(v); shape(v,['scope'],['cursor']); scope(v.scope);
  if (Object.hasOwn(v,'cursor') && v.cursor !== null && !id(v.cursor)) fail();
  return v;
}
const sameScope = (a,b) => a.type === b.type && (a.type === 'global' || a.sessionId === b.sessionId);
export function validateOwnerListPage(v, request, description) {
  validateOwnerDescription(description); validateOwnerListRequest(request); json(v);
  try {
    shape(v,['items','complete','watermark','serverTime'],['ok','scope','nextCursor','subscribeCursor']);
    if ((Object.hasOwn(v,'ok') && v.ok !== true) || !Array.isArray(v.items) || v.items.length > 1024
      || typeof v.complete !== 'boolean' || !seq(v.watermark) || !Number.isFinite(v.serverTime)) fail();
    if (Object.hasOwn(v,'scope')) { scope(v.scope); if (!sameScope(v.scope,request.scope)) fail(); }
    if (v.nextCursor != null && (!id(v.nextCursor) || v.nextCursor === request.cursor)) fail();
    if (Object.hasOwn(v,'subscribeCursor') && (!id(v.subscribeCursor) && !seq(v.subscribeCursor))) fail();
    if (Object.hasOwn(v,'subscribeCursor') && description.canSubscribe === false) fail();
    const keys = new Set();
    for (const item of v.items) {
      if (!item || Array.isArray(item) || typeof item !== 'object'
        || !['interactionKey','hostEpoch','providerEpoch','revision','status'].every(k => Object.hasOwn(item,k))) fail();
      key(item.interactionKey);
      if (!id(item.status) || !seq(item.revision)
        || !['hostInstanceId','providerInstanceId'].every(k => item.interactionKey[k] === description[k])
        || item.hostEpoch !== description.hostEpoch || item.providerEpoch !== description.providerEpoch
        || (request.scope.type === 'session' && item.sessionId !== request.scope.sessionId)) fail();
      const k = JSON.stringify(keyFields.map(field => item.interactionKey[field]));
      if (keys.has(k)) fail(); keys.add(k);
    }
    return v;
  } catch { fail('invalid_snapshot'); }
}
/** Validate an adapter-supplied request/response page chain.
 * Request cursors are compared with previous responses, never reconstructed.
 * Incomplete coverage remains incomplete; the adapter owns transport provenance and authorization.
 */
export function validateOwnerListSnapshot(exchanges, request, description) {
  validateOwnerDescription(description);
  validateOwnerListRequest(request);
  json(exchanges);
  if (request.cursor != null || !Array.isArray(exchanges) || exchanges.length < 1 || exchanges.length > 32) fail('invalid_snapshot');
  const items = new Map(), cursors = new Set();
  let cursor = null, first;
  for (const [index, exchange] of exchanges.entries()) {
    try {
      shape(exchange, ['request', 'page']);
      validateOwnerListRequest(exchange.request);
    } catch { fail('invalid_snapshot'); }
    if (!sameScope(exchange.request.scope, request.scope) || (exchange.request.cursor ?? null) !== cursor) fail('invalid_snapshot');
    const page = validateOwnerListPage(exchange.page, exchange.request, description);
    first ??= page;
    if (page.complete !== first.complete || page.watermark !== first.watermark) fail('invalid_snapshot');
    for (const item of page.items) {
      const key = JSON.stringify(keyFields.map(field => item.interactionKey[field]));
      if (items.has(key) || items.size >= 1024) fail('invalid_snapshot');
      items.set(key, item);
    }
    cursor = page.nextCursor ?? null;
    if ((index < exchanges.length - 1) !== (cursor !== null) || (cursor !== null && cursors.has(cursor))) fail('invalid_snapshot');
    if (cursor !== null) cursors.add(cursor);
  }
  return { scope: request.scope, complete: description.complete && first.complete,
    watermark: first.watermark, serverTime: first.serverTime, items: [...items.values()] };
}
