/** Review v2 first slice. Pure data validation only; never an authorization API. */
export const REVIEW_VERSION = 'review.v2';
export const STEP_VERSION = 'review-step-v1';
export class ReviewContractError extends Error {
  constructor(code = 'INVALID_SCHEMA') { super(code); this.name = 'ReviewContractError'; this.code = code; }
}
const fail = (code) => { throw new ReviewContractError(code); };
const str = v => typeof v === 'string' && v.length > 0 && v.length <= 4096;
const nat = v => Number.isSafeInteger(v) && v >= 0;
const list = s => v => Array.isArray(v) && v.length <= 1024 && v.every(s);
const one = (...xs) => v => xs.includes(v);
const obj = fields => v => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === Object.keys(fields).length
  && Object.entries(fields).every(([k, s]) => Object.hasOwn(v, k) && s(v[k]));
// Inspect descriptors before accessing values. No accessors, prototypes, cycles, or non-JSON data.
function data(v, seen = new Set(), depth = 0) {
  if (depth > 64) fail();
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number' && Number.isFinite(v)) return;
  if (typeof v !== 'object' || seen.has(v)) fail();
  const proto = Object.getPrototypeOf(v);
  if (Array.isArray(v) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) fail();
  seen.add(v);
  for (const k of Reflect.ownKeys(v)) {
    if (Array.isArray(v) && k === 'length') continue;
    if (typeof k !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(k)) fail();
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d.enumerable || !Object.hasOwn(d, 'value')) fail();
    data(d.value, seen, depth + 1);
  }
  if (Array.isArray(v)) {
    const keys = Object.keys(v);
    if (keys.length !== v.length || !keys.every((k, i) => k === String(i))) fail();
  }
  seen.delete(v);
}
const strings = list(str);
const coverageShape = obj({ status: one('complete', 'partial', 'unknown'), covered: strings, missing: strings });
const coverage = v => coverageShape(v) && (v.status !== 'complete' || v.missing.length === 0);
const scope = obj({ refs: strings });
const identity = obj(Object.fromEntries(['hostInstance','root','session','actor','toolCallId','tool','schemaVersion','rawArgumentsDigest','cwdRef','receiptNonce'].map(k => [k,str]).concat([['attemptGeneration',nat]])));
const provenance = obj({ origin: one('verified','unverified'), content: one('verified','unverified','unknown'), scope: one('verified','unverified','unknown') });
const authority = obj({ principal: str, userEventRefs: strings, watermark: str, rootGoalRef: str, constraintRefs: strings,
  delegationEdges: list(obj({ parent: str, child: str, activationRef: str, scope })),
  authorizationRefs: strings, revocationRefs: strings, scope, authorityEpoch: str, coverage, provenance });
const action = obj({ rawArgumentsRef: str, rawArgumentsDigest: str, entryRef: str, argumentRefs: strings,
  redirectRefs: strings, pipelineRefs: strings, dependencyRefs: strings, parserVersion: str, unknown: strings });
const transcript = obj({ projectionVersion: str, watermark: str, messages: list(obj({ id: str, role: one('user','assistant','system','developer','tool'), sourceRef: str, order: nat, toolGroupRef: str, authorizationAnchorRefs: strings, summarySourceRefs: strings })), selected: strings, omitted: strings, truncated: strings, coverage });
const evidence = obj({ id: str, claimKind: str, subject: str, producer: str, sourceRef: str, observedAt: str, version: str,
  availability: one('available','blocked','unavailable'), completeness: one('complete','partial','unknown'),
  sensitivity: one('public','redacted'), bindingLevel: one('atomic_snapshot','revalidated','unbound'), coverage, provenance });
const budget = obj(Object.fromEntries(['reviewDeadline','maxMessages','configuredTokens','modelTokens','outputReserve','protocolOverhead','usedTokens','serializedBytes','maxBytes','maxRounds','maxQueriesPerRound','maxAttempts'].map(k => [k,nat]).concat([['tokenMethod',one('tokenizer','conservative_estimate')]])));
const request = obj({ schemaVersion: one(REVIEW_VERSION), identity, authority, action, transcript, evidence: list(evidence),
  capabilities: obj({ hostState: one('allowed','denied','unknown','confirmation_required'), evidenceQueryKinds: strings, outputProtocols: strings }), budget });
function check(v, schema) { data(v); if (!schema(v)) fail(); return v; }
export function validateReviewRequest(v) {
  check(v, request);
  if (v.identity.rawArgumentsDigest !== v.action.rawArgumentsDigest) fail('IDENTITY_MISMATCH');
  const ids = v.evidence.map(e => e.id);
  const msgs = v.transcript.messages.map(m => m.id);
  if (new Set(ids).size !== ids.length || new Set(msgs).size !== msgs.length) fail('DUPLICATE_ID');
  if (new Set(v.transcript.selected).size !== v.transcript.selected.length || v.transcript.selected.length !== msgs.length || !msgs.every(id => v.transcript.selected.includes(id))) fail('IDENTITY_MISMATCH');
  const b = v.budget;
  if (msgs.length > b.maxMessages || b.usedTokens > Math.min(b.configuredTokens, b.modelTokens - b.outputReserve - b.protocolOverhead) || b.serializedBytes > b.maxBytes) fail('CONTEXT_INSUFFICIENT');
  return v;
}
export function validateReviewStep(v, req) {
  validateReviewRequest(req);
  if (!req.capabilities.outputProtocols.includes(STEP_VERSION)) fail('CAPABILITY_UNAVAILABLE');
  const common = { schemaVersion: one(STEP_VERSION) };
  const schemas = {
    request_evidence: obj({ ...common, kind: one('request_evidence'), queries: list(obj({ kind: str, subjectRef: str })) }),
    recommend: obj({ ...common, kind: one('recommend'), verdict: one('permit','restrict'), reasonCodes: strings, evidenceRefs: strings }),
    abstain: obj({ ...common, kind: one('abstain'), missing: strings, reasonCodes: strings }),
  };
  data(v);
  if (v === null || typeof v !== 'object' || !Object.hasOwn(v, 'kind') || typeof v.kind !== 'string' || !Object.hasOwn(schemas, v.kind)) fail();
  check(v, schemas[v.kind]);
  if (v.reasonCodes && !v.reasonCodes.length) fail();
  if (v.kind === 'abstain' && !v.missing.length) fail();
  if (v.kind === 'request_evidence' && (!v.queries.length || v.queries.length > req.budget.maxQueriesPerRound || !req.budget.maxRounds || !v.queries.every(q => req.capabilities.evidenceQueryKinds.includes(q.kind)))) fail('CAPABILITY_UNAVAILABLE');
  if (v.kind === 'recommend' && v.evidenceRefs.some(id => !req.evidence.some(e => e.id === id && e.availability === 'available'))) fail('UNKNOWN_EVIDENCE');
  return v; // Includes permit, never grant/allow/execute.
}
export function validateReviewFailure(v) {
  return check(v, obj({ schemaVersion: one(REVIEW_VERSION), status: one('context_insufficient','evidence_insufficient','binding_insufficient','known_danger','policy_denied','approval_unavailable','host_state_unavailable','timeout','cancelled','unavailable','invalid_output'), reasonCodes: strings }));
}
export function decodeReviewRequest(text) {
  if (typeof text !== 'string') fail('INVALID_JSON');
  let v; try { v = JSON.parse(text); } catch { fail('INVALID_JSON'); }
  return validateReviewRequest(v);
}
export function encodeReviewRequest(v) { validateReviewRequest(v); return JSON.stringify(v); }
export function decodeReviewStep(text, req) {
  if (typeof text !== 'string') fail('INVALID_JSON');
  let v; try { v = JSON.parse(text); } catch { fail('INVALID_JSON'); }
  return validateReviewStep(v, req);
}
