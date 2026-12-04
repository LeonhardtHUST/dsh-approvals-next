import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateReviewRequest, validateReviewStep, validateReviewFailure, encodeReviewRequest, decodeReviewRequest, decodeReviewStep } from '../lib/guard/contracts/review-v2.js';
const vectors = JSON.parse(readFileSync(new URL('./fixtures/contracts/review-v2.json', import.meta.url), 'utf8'));
const fresh = () => structuredClone(vectors.request);
const rejects = (fn, code = 'INVALID_SCHEMA') => assert.throws(fn, e => e.code === code && e.message === code);
test('synthetic golden request round trips without normalizing provenance or unknown coverage', () => {
  const r = fresh(); assert.deepEqual(decodeReviewRequest(encodeReviewRequest(r)), r);
  assert.equal(r.authority.provenance.scope, 'unverified');
  assert.equal(r.evidence[0].provenance.content, 'unknown');
});
test('three structured steps are advisory data, permit never becomes a grant', () => {
  for (const s of vectors.steps) assert.deepEqual(decodeReviewStep(JSON.stringify(s), fresh()), s);
  const s = { ...vectors.steps[0], grant: true }; rejects(() => validateReviewStep(s, fresh()));
});
test('strict versions, fields and enums; legacy allow is not silently migrated', () => {
  for (const mutate of [r => r.schemaVersion = 'review.v1', r => r.authority.provenance.origin = 'trusted', r => r.extra = true, r => delete r.identity.receiptNonce]) {
    const r = fresh(); mutate(r); rejects(() => validateReviewRequest(r));
  }
  rejects(() => decodeReviewStep('{"action":"allow"}',fresh()));
  rejects(() => decodeReviewRequest('not JSON'), 'INVALID_JSON');
});
test('mismatched identity, duplicate IDs and missing or unavailable evidence rejected', () => {
  const r = fresh(); r.action.rawArgumentsDigest = 'different'; rejects(() => validateReviewRequest(r), 'IDENTITY_MISMATCH');
  const d = fresh(); d.evidence.push(d.evidence[0]); rejects(() => validateReviewRequest(d), 'DUPLICATE_ID');
  for (const id of ['missing','e1']) {
    const q = fresh(); q.evidence[0].availability = 'unavailable';
    rejects(() => validateReviewStep({...vectors.steps[0],evidenceRefs:[id]},q),'UNKNOWN_EVIDENCE');
  }
});
test('message, token and complete serialized byte budget declarations intersect', () => {
  for (const mutate of [b => b.maxMessages=0,b => b.configuredTokens=99,b => b.modelTokens=599,b => b.maxBytes=999]) {
    const r=fresh(); mutate(r.budget); rejects(() => validateReviewRequest(r),'CONTEXT_INSUFFICIENT');
  }
  const r=fresh(); r.budget.usedTokens=4000; assert.equal(validateReviewRequest(r),r);
});
test('query shape cannot enlarge declared capabilities or per-round quota', () => {
  const r=fresh(); r.budget.maxQueriesPerRound=0;
  rejects(() => validateReviewStep(vectors.steps[2],r),'CAPABILITY_UNAVAILABLE');
  const p=fresh(); p.capabilities.outputProtocols=[];
  rejects(() => validateReviewStep(vectors.steps[0],p),'CAPABILITY_UNAVAILABLE');
  r.budget.maxQueriesPerRound=3; r.capabilities.evidenceQueryKinds=[];
  rejects(() => validateReviewStep(vectors.steps[2],r),'CAPABILITY_UNAVAILABLE');
});
test('non JSON object inputs fail without invoking getters', () => {
  const r=fresh(); let calls=0; Object.defineProperty(r,'schemaVersion',{get(){calls++;return 'review.v2';},enumerable:true});
  rejects(() => validateReviewRequest(r)); assert.equal(calls,0);
  const cyclic=fresh(); cyclic.extra=cyclic; rejects(() => validateReviewRequest(cyclic));
});
test('step discriminant accepts only own declared string variants', () => {
  for (const kind of ['toString','constructor','hasOwnProperty','valueOf','__proto__',null,[],{}]) {
    const s={schemaVersion:'review-step-v1',kind};
    rejects(() => validateReviewStep(s,fresh()));
    rejects(() => decodeReviewStep(JSON.stringify(s),fresh()));
  }
  for (const referenceSource of ['model','plugin'])
    rejects(() => decodeReviewStep(JSON.stringify({...vectors.steps[0],referenceSource}),fresh()));
});
test('decoders reject non strings without attempting coercion', () => {
  let calls=0;
  const coercible={toString(){calls++;return JSON.stringify(vectors.request);}};
  for (const v of [coercible, fresh(), null, 1, true, [], new String('{}')]) {
    rejects(() => decodeReviewRequest(v),'INVALID_JSON');
    rejects(() => decodeReviewStep(v,fresh()),'INVALID_JSON');
  }
  assert.equal(calls,0);
});
test('JSON arrays must have every real index and no additional property', () => {
  for (const mutate of [a => {a.length=1;a.extra='e1';},a => {a.length=1;},a => {a.push('e1');a.extra='x';},a => {a.length=1;a['01']='e1';}]) {
    const r=fresh(); r.action.unknown=[]; mutate(r.action.unknown);
    rejects(() => validateReviewRequest(r));
    const s=structuredClone(vectors.steps[0]); s.evidenceRefs=[]; mutate(s.evidenceRefs);
    rejects(() => validateReviewStep(s,fresh()));
  }
});
test('arrays with a nonstandard prototype reject with a contract error', () => {
  for (const prototype of [null, Object.prototype, { every: () => true }]) {
    const r = fresh();
    Object.setPrototypeOf(r.action.unknown, prototype);
    rejects(() => validateReviewRequest(r));
    const s = structuredClone(vectors.steps[0]);
    Object.setPrototypeOf(s.evidenceRefs, prototype);
    rejects(() => validateReviewStep(s, fresh()));
  }
});
test('complete coverage cannot carry known missing references', () => {
  for (const select of [r=>r.authority.coverage,r=>r.transcript.coverage,r=>r.evidence[0].coverage]) {
    const r=fresh(); const c=select(r); c.status='complete';
    rejects(() => validateReviewRequest(r));
    c.missing=[]; assert.equal(validateReviewRequest(r),r);
  }
});
test('failures preserve distinct outcomes, never encode host execution success', () => {
  for (const status of ['context_insufficient','evidence_insufficient','binding_insufficient','known_danger','policy_denied','approval_unavailable','host_state_unavailable','timeout','cancelled','unavailable','invalid_output'])
    assert.equal(validateReviewFailure({schemaVersion:'review.v2',status,reasonCodes:['synthetic']} ).status,status);
  rejects(() => validateReviewFailure({schemaVersion:'review.v2',status:'executed',reasonCodes:[]}));
});
