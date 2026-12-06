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


const readErrors = ['unauthorized','invalid_request','owner_unavailable','stale_epoch','revision_conflict','already_resolved','expired','unknown','resync_required','invalid_receipt','operation_conflict'];
function readFailure(v) {
  if (v?.ok !== false) return false;
  shape(v,['ok','code']); if (!readErrors.includes(v.code)) fail('invalid_response');
  return true;
}
const wireKey = v => JSON.stringify(keyFields.map(k=>v[k]));
function readItem(item, scopeValue, description) {
  validateOwnerListPage({items:[item],complete:false,watermark:0,serverTime:0},{scope:scopeValue},description);
}
export function validateGetRequest(v) {
  json(v); shape(v,['scope','interactionKey','hostEpoch','providerEpoch'],['operationId']);
  scope(v.scope); key(v.interactionKey);
  if (!id(v.hostEpoch) || !id(v.providerEpoch) || (Object.hasOwn(v,'operationId') && !id(v.operationId))) fail();
  return v;
}
function activeRead(request, description) {
  validateOwnerDescription(description);
  if (!['hostInstanceId','providerInstanceId'].every(k=>request.interactionKey[k]===description[k])
    || request.hostEpoch!==description.hostEpoch || request.providerEpoch!==description.providerEpoch) fail('stale_epoch');
}
export function validateGetResult(v, request, description) {
  validateGetRequest(request); activeRead(request,description); json(v);
  if (readFailure(v)) return v;
  if (description.canGet === false) fail('owner_unavailable');
  shape(v,['status'],['ok','item','receipt','watermark']);
  if (Object.hasOwn(v,'ok') && v.ok!==true) fail('invalid_response');
  if (Object.hasOwn(v,'watermark') && !seq(v.watermark)) fail('invalid_response');
  if (!id(v.status)) fail('invalid_response');
  if (['unknown','expired','unauthorized'].includes(v.status)) {
    if (Object.hasOwn(v,'item') || Object.hasOwn(v,'receipt')) fail('invalid_response');
    return v;
  }
  if (!['pending','terminal',...terminalStatuses].includes(v.status)
    || (!Object.hasOwn(v,'item') && !Object.hasOwn(v,'receipt'))) fail('invalid_response');
  if (Object.hasOwn(v,'item')) {
    readItem(v.item,request.scope,description);
    if (!['pending',...terminalStatuses].includes(v.item.status) || wireKey(v.item.interactionKey)!==wireKey(request.interactionKey)
      || (v.status==='pending') !== (v.item.status==='pending')
      || (!['pending','terminal'].includes(v.status) && v.status!==v.item.status)) fail('invalid_response');
  }
  if (Object.hasOwn(v,'receipt')) {
    if (!id(request.operationId)) fail('invalid_receipt');
    const r=v.receipt;
    if (v.status==='pending' || (v.status!=='terminal' && (r?.decision !== undefined
      ? v.status !== r.decision : !Object.hasOwn(v,'item')))) fail('invalid_receipt');
    validateResolveReceipt({ok:true,receipt:r,...(Object.hasOwn(v,'item')?{item:v.item}:{})},{...request,expectedRevision:r?.expectedRevision,action:r?.action,data:null});
  }
  return v;
}
export function validateSubscribeRequest(v) {
  json(v); shape(v,['scope','cursor']); scope(v.scope);
  if (!id(v.cursor) && !seq(v.cursor)) fail();
  return v;
}
/** previous is an adapter-supplied owner stream checkpoint, not an aggregate cursor. */
export function validateSubscribeBatch(v, request, description, previous) {
  validateSubscribeRequest(request); validateOwnerDescription(description); json(previous); json(v);
  shape(previous,['scope','cursor','watermark','items','hostEpoch','providerEpoch','hostInstanceId','providerInstanceId']); scope(previous.scope);
  if (!['hostEpoch','providerEpoch','hostInstanceId','providerInstanceId'].every(k=>previous[k]===description[k])) fail('stale_epoch');
  if (!seq(previous.watermark) || !Array.isArray(previous.items) || previous.items.length>1024
    || !sameScope(previous.scope,request.scope) || request.cursor!==previous.cursor) fail('resync_required');
  if (readFailure(v)) return v;
  if (description.canSubscribe===false) fail('owner_unavailable');
  shape(v,['events','watermark','serverTime'],['ok','cursor','scope']);
  if ((Object.hasOwn(v,'ok') && v.ok!==true) || !Array.isArray(v.events) || v.events.length>1024
    || !seq(v.watermark) || !Number.isFinite(v.serverTime)) fail('invalid_delta');
  if (Object.hasOwn(v,'scope')) { scope(v.scope); if (!sameScope(v.scope,request.scope)) fail('invalid_delta'); }
  if (Object.hasOwn(v,'cursor') && !id(v.cursor) && !seq(v.cursor)) fail('invalid_delta');
  const versions=new Map();
  for (const item of previous.items) {
    readItem(item,request.scope,description);
    const k=wireKey(item.interactionKey); if(versions.has(k)) fail('invalid_delta'); versions.set(k,item);
  }
  let watermark=previous.watermark;
  for (const event of v.events) {
    shape(event,['seq','type','item']);
    if (event.seq!==++watermark) fail('sequence_gap');
    if (!['upsert','terminal'].includes(event.type)) fail('invalid_delta');
    readItem(event.item,request.scope,description);
    const item=event.item, k=wireKey(item.interactionKey), old=versions.get(k);
    if ((event.type==='upsert')!==(item.status==='pending') || (old && (item.revision<old.revision
      || (old.status!=='pending' && item.status!==old.status)
      || (item.revision===old.revision && item.status!==old.status)))) fail('invalid_delta');
    versions.set(k,item);
  }
  if(v.watermark!==watermark) fail('sequence_gap');
  return v;
}
/** DE draft only: NT registry currently has no getReceipt method. No current epoch substitution. */
export function validateGetReceiptRequest(v) {
  json(v); shape(v,['protocolVersion','scope','interactionKey','originalEpoch','operationId','binding']);
  if(v.protocolVersion!==1) fail('unsupported_version');
  shape(v.originalEpoch,['hostEpoch','providerEpoch']);
  shape(v.binding,['expectedRevision','action','payloadDigest']);
  scope(v.scope); key(v.interactionKey);
  if (!id(v.originalEpoch.hostEpoch) || !id(v.originalEpoch.providerEpoch) || !id(v.operationId)
    || !seq(v.binding.expectedRevision) || !PROVIDER_ACTIONS.includes(v.binding.action)
    || typeof v.binding.payloadDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(v.binding.payloadDigest)) fail();
  return v;
}
export function validateGetReceiptResult(v, request) {
  validateGetReceiptRequest(request); json(v);
  if (readFailure(v)) return v;
  shape(v,['protocolVersion','ok','receipt','binding']); if(v.protocolVersion!==1) fail('unsupported_version');
  shape(v.binding,['expectedRevision','action','payloadDigest']);
  if (['expectedRevision','action','payloadDigest'].some(field => v.binding[field] !== request.binding[field])) fail('operation_conflict');
  validateResolveReceipt({ok:v.ok,receipt:v.receipt},{scope:request.scope,interactionKey:request.interactionKey,
    ...request.originalEpoch,operationId:request.operationId,expectedRevision:request.binding.expectedRevision,action:request.binding.action,data:null});
  return v;
}
