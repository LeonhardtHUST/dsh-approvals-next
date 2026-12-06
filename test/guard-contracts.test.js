import { validateResolveRequest, encodeResolveRequest, decodeResolveRequest, validateResolveReceipt, PROVIDER_ACTIONS } from '../lib/guard/contracts/provider-v1.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comparePreparedExecution, decodePreparedExecution } from '../lib/guard/contracts/execution-binding-v1.js';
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

const provider = JSON.parse(readFileSync(new URL('./fixtures/contracts/provider-v1.json', import.meta.url), 'utf8'));
const providerRejects = (fn, code = 'invalid_request') => assert.throws(fn, e => e.code === code);
test('Provider synthetic golden preserves full feedback and ordered multi-question data', () => {
  const r = structuredClone(provider.request);
  assert.deepEqual(decodeResolveRequest(encodeResolveRequest(r)), r);
  assert.deepEqual(validateResolveReceipt(provider.receipt, r), provider.receipt);
  assert.deepEqual(validateResolveReceipt({ok:true,receipt:provider.receipt},r).receipt,provider.receipt);
  for (const action of PROVIDER_ACTIONS) assert.equal(validateResolveRequest({...r,action}).action, action);
  assert.equal(r.data.answers[1].selected.length,0);
});
test('Provider rejects inherited/new prototype actions and client authority sources', () => {
  for (const action of ['toString','constructor','hasOwnProperty','valueOf','__proto__','custom','allow', {}, null])
    providerRejects(() => validateResolveRequest({...provider.request,action}));
  Object.prototype.syntheticProviderAction = true;
  try { providerRejects(() => validateResolveRequest({...provider.request,action:'syntheticProviderAction'})); }
  finally { delete Object.prototype.syntheticProviderAction; }
  for (const field of ['actor','grant','referenceSource','authorityEpoch','hostPermission'])
    providerRejects(() => validateResolveRequest({...provider.request,[field]:'client'}));
});
test('Provider wire rejects lossy data and getters without invoking them', () => {
  let calls=0;
  const r=structuredClone(provider.request);
  Object.defineProperty(r.data,'danger',{enumerable:true,get(){calls++;return true;}});
  providerRejects(() => validateResolveRequest(r)); assert.equal(calls,0);
  for (const data of [undefined,NaN,Infinity,-0,1n,new Date(),Array(1),Object.create({x:1}),{x:undefined}])
    providerRejects(() => validateResolveRequest({...provider.request,data}));
  providerRejects(() => decodeResolveRequest({toString(){calls++;return '{}';}}),'invalid_json');
  assert.equal(calls,0);
});
test('Provider DE optional decisions use action-specific terminal strings, not execution results', () => {
  for (const [kind, cases] of Object.entries(provider.decisionCases)) {
    for (const {action, decision} of cases) {
      const request={...provider.request,action};
      const receipt={...provider.receipt,action,decision};
      for (const result of [receipt, {ok:true,receipt}, {ok:true,receipt,decision}]) {
        if (kind === 'valid') assert.equal(validateResolveReceipt(result,request), result);
        else providerRejects(() => validateResolveReceipt(result,request),'invalid_receipt');
      }
    }
  }
  const receipt={...provider.receipt}; delete receipt.decision;
  for (const result of [receipt,{ok:true,receipt}]) assert.equal(validateResolveReceipt(result,provider.request),result);
  for (const decision of ['approved_once', {status:'pending'}, null, 'toString'])
    providerRejects(() => validateResolveReceipt({ok:true,receipt,decision},provider.request),'invalid_receipt');
  const approve={...provider.request,action:'approve'};
  providerRejects(() => validateResolveReceipt({ok:true,receipt:{...provider.receipt,action:'approve',decision:'approved_once'},decision:'approved_rule'},approve),'invalid_receipt');
  Object.prototype.syntheticDecision = true;
  try { providerRejects(() => validateResolveReceipt({...provider.receipt,decision:'syntheticDecision'},provider.request),'invalid_receipt'); }
  finally { delete Object.prototype.syntheticDecision; }
});
test('Provider attached items require a real DE terminal status string', () => {
  const item={interactionKey:provider.receipt.interactionKey,hostEpoch:provider.receipt.hostEpoch,
    providerEpoch:provider.receipt.providerEpoch,revision:provider.receipt.revision,status:'answered'};
  for (const status of ['approved_once','approved_rule','rejected','returned_for_edit','cancelled','answered','timed_out','expired']) {
    const receipt={...provider.receipt}; delete receipt.decision;
    const result={ok:true,receipt,item:{...item,status}};
    assert.equal(validateResolveReceipt(result,provider.request),result);
  }
  const matching={ok:true,receipt:provider.receipt,item:{...item,sessionId:provider.request.scope.sessionId}};
  assert.equal(validateResolveReceipt(matching,provider.request),matching);
  for (const status of ['rejected','expired','approved_once'])
    providerRejects(() => validateResolveReceipt({...matching,item:{...item,status}},provider.request),'invalid_receipt');
  for (const sessionId of ['other-session',null,{}])
    providerRejects(() => validateResolveReceipt({...matching,item:{...item,sessionId}},provider.request),'invalid_receipt');
  const noDecision={...provider.receipt}; delete noDecision.decision;
  providerRejects(() => validateResolveReceipt({ok:true,receipt:noDecision,decision:'answered',item:{...item,status:'rejected'}},provider.request),'invalid_receipt');
  const missing={...item}; delete missing.status;
  for (const bad of [missing,null,false,0,'',[], ...['pending','unknown','succeeded','toString','',{},null,1,[]].map(status=>({...item,status}))])
    providerRejects(() => validateResolveReceipt({ok:true,receipt:provider.receipt,item:bad},provider.request),'invalid_receipt');
});
test('Provider same-operation receipt correlation fences all identity/version axes', () => {
  for (const field of ['hostEpoch','providerEpoch','operationId','action','expectedRevision','revision']) {
    const receipt={...provider.receipt,[field]:field==='revision'?3:field==='expectedRevision'?2:'wrong'};
    providerRejects(() => validateResolveReceipt(receipt,provider.request),'invalid_receipt');
  }
  for (const field of Object.keys(provider.request.interactionKey)) {
    const receipt=structuredClone(provider.receipt); receipt.interactionKey[field]='wrong';
    providerRejects(() => validateResolveReceipt({ok:true,receipt},provider.request),'invalid_receipt');
  }
  for (const result of [{ok:true}, {...provider.receipt,decision:'pending'},
    {ok:true,receipt:provider.receipt,operationId:'other'},
    {ok:true,receipt:provider.receipt,revision:9},
    {ok:true,receipt:provider.receipt,item:{status:'pending',revision:4}},
    {...provider.receipt,grant:true}])
    providerRejects(() => validateResolveReceipt(result,provider.request),'invalid_receipt');
});

const binding = JSON.parse(readFileSync(new URL('./fixtures/contracts/execution-binding-v1.json', import.meta.url), 'utf8'));
const prepared = () => structuredClone(binding.prepared);
const wire = JSON.stringify;
const compareBinding = (expected, observed, options = binding.requirements) => comparePreparedExecution(wire(expected), wire(observed), options);
const rejectedBinding = (fn, code = 'invalid_binding') => assert.throws(fn, error => error.name === 'BindingContractError' && error.code === code);

test('PreparedExecution is metadata only and accepts no private handle or authorization', () => {
  const candidate = prepared();
  assert.deepEqual(decodePreparedExecution(wire(candidate)), candidate);
  assert.equal(compareBinding(candidate, prepared()), 'metadata_match');
  rejectedBinding(() => decodePreparedExecution(wire({ ...candidate, grant: true })));
  rejectedBinding(() => decodePreparedExecution(wire({ ...candidate, privateHandle: 'fixture' })));
  rejectedBinding(() => decodePreparedExecution(wire({ ...candidate, schemaVersion: 'execution-binding.v0' })), 'unsupported_binding_version');
  let coerced = false;
  rejectedBinding(() => decodePreparedExecution({ toString() { coerced = true; return wire(candidate); } }));
  assert.equal(coerced, false);
});

test('PreparedExecution rejects stale epochs, expiry and changes to the original attempt or launch', () => {
  for (const key of ['hostEpoch', 'authorityEpoch', 'policyEpoch'])
    assert.equal(compareBinding(prepared(), { ...prepared(), [key]: 'new-epoch' }), 'stale_epoch');
  assert.equal(compareBinding(prepared(), prepared(), { ...binding.requirements, now: 500 }), 'expired');
  for (const key of Object.keys(binding.prepared.identity)) {
    const candidate = prepared();
    candidate.identity[key] = key === 'attemptGeneration' ? 3 : 'changed';
    if (key === 'cwdRef') candidate.coverage.cwd.ref = candidate.identity.cwdRef;
    assert.equal(compareBinding(prepared(), candidate), 'binding_changed');
  }
  const mode = { ...prepared(), dispatchMode: 'background' };
  assert.equal(compareBinding(prepared(), mode), 'binding_changed');
  const drift = prepared(); drift.coverage.env.ref = 'changed-env-version';
  assert.equal(compareBinding(prepared(), drift), 'binding_changed');
  assert.equal(compareBinding(prepared(), { ...prepared(), bindingRef: 'another-object' }), 'binding_changed');
});

test('PreparedExecution never upgrades a weaker declaration or missing coverage', () => {
  const legacy = { ...prepared(), bindingLevel: 'unbound', bindingRef: null };
  assert.equal(compareBinding(legacy, legacy), 'binding_insufficient');
  const revalidated = { ...prepared(), bindingLevel: 'revalidated' };
  assert.equal(compareBinding(revalidated, revalidated), 'binding_insufficient');
  assert.equal(compareBinding(revalidated, revalidated, { ...binding.requirements, minimumLevel: 'revalidated' }), 'metadata_match');
  for (const required of ['dependencies', 'interpreter'])
    assert.equal(compareBinding(prepared(), prepared(), { ...binding.requirements, requiredInputs: [required] }), 'binding_insufficient');
  const unknownCwd = prepared(); unknownCwd.coverage.cwd = { state: 'unknown', ref: null };
  assert.equal(compareBinding(unknownCwd, unknownCwd, { ...binding.requirements, requiredInputs: [] }), 'binding_insufficient');
  const invalid = prepared(); invalid.coverage.env = { state: 'unknown', ref: 'unexpected-secret' };
  rejectedBinding(() => decodePreparedExecution(wire(invalid)));
  const contradictoryCwd = prepared(); contradictoryCwd.coverage.cwd.ref = 'other-cwd';
  rejectedBinding(() => decodePreparedExecution(wire(contradictoryCwd)));
  rejectedBinding(() => compareBinding(prepared(), prepared(), { ...binding.requirements, requiredInputs: ['toString'] }), 'invalid_binding_requirements');
});


const {validateOwnerDescription,validateOwnerListRequest,validateOwnerListPage,validateOwnerListSnapshot} = await import('../lib/guard/contracts/provider-v1.js');
const ownerRequest = () => ({scope:structuredClone(provider.request.scope)});
const ownerGolden = () => ({description:structuredClone(provider.ownerDescription),pages:structuredClone(provider.ownerPages)});
const listTrace = (pages, request = ownerRequest()) => pages.map((page, index) => ({
  request: index === 0 ? request : {...request, cursor: 'page-2'}, page,
}));
test('Provider owner describe and paginated snapshot synthetic golden matches NT wire', () => {
  const {description,pages}=ownerGolden(), request=ownerRequest();
  assert.equal(validateOwnerDescription(description),description);
  assert.equal(validateOwnerListPage(pages[0],request,description),pages[0]);
  const snapshot=validateOwnerListSnapshot(listTrace(pages,request),request,description);
  assert.equal(snapshot.complete,true); assert.equal(snapshot.watermark,12);
  assert.deepEqual(snapshot.items[0].data,provider.request.data);
  description.complete=false;
  assert.equal(validateOwnerListSnapshot(listTrace(pages,request),request,description).complete,false);
  description.complete=true; pages.forEach(p=>p.complete=false);
  assert.equal(validateOwnerListSnapshot(listTrace(pages,request),request,description).complete,false);
  const raw={...description}; delete raw.canGet; delete raw.canSubscribe; delete raw.feedbackChannels;
  assert.equal(validateOwnerDescription(raw),raw); // raw describe has no adapter-derived capabilities
});
test('Provider owner description rejects unknown major and malformed capabilities without inventing grants', () => {
  for (const protocolVersion of [0,2,'1',null])
    providerRejects(()=>validateOwnerDescription({...provider.ownerDescription,protocolVersion}),'unsupported_version');
  for (const patch of [{actions:['approve','approve']},{canGet:'yes'},{canSubscribe:1},{complete:null},{feedbackChannels:[{}]},{actor:'client'},{grant:true}])
    assert.throws(()=>validateOwnerDescription({...provider.ownerDescription,...patch}));
  // Other owner action names stay opaque to this reader, unlike DE resolve actions.
  assert.equal(validateOwnerDescription({...provider.ownerDescription,actions:['other-owner-action']}).actions[0],'other-owner-action');
  providerRejects(()=>validateOwnerListRequest({...ownerRequest(),actor:'client'}));
});
test('Provider owner page rejects cross owner/session/epoch and false completeness metadata', () => {
  for (const mutate of [
    p=>p.scope.sessionId='other', p=>p.items[0].sessionId='other',p=>delete p.items[0].sessionId,
    p=>p.items[0].interactionKey.hostInstanceId='other',p=>p.items[0].interactionKey.providerInstanceId='other',
    p=>p.items[0].hostEpoch='old',p=>p.items[0].providerEpoch='old',p=>p.items[0].revision=-1,
    p=>p.items[0].status={},p=>p.watermark=-1,p=>p.complete='true',p=>p.serverTime=null,
    p=>p.items.push(p.items[0]),p=>p.nextCursor='',p=>p.ok=false,
  ]) {
    const {description,pages}=ownerGolden(); mutate(pages[0]);
    providerRejects(()=>validateOwnerListPage(pages[0],ownerRequest(),description),'invalid_snapshot');
  }
  const {description,pages}=ownerGolden(); description.canSubscribe=false;
  providerRejects(()=>validateOwnerListPage(pages[0],ownerRequest(),description),'invalid_snapshot');
});
test('Provider snapshot requires one stable watermark and all pages, never partial success', () => {
  for (const mutate of [ps=>ps.pop(), ps=>ps[1].watermark++,ps=>ps[1].complete=false,
    ps=>ps[1].nextCursor='page-2',ps=>ps[1].items.push(ps[0].items[0]),ps=>delete ps[0].nextCursor]) {
    const {description,pages}=ownerGolden(); mutate(pages);
    providerRejects(()=>validateOwnerListSnapshot(listTrace(pages),ownerRequest(),description),'invalid_snapshot');
  }
  providerRejects(()=>validateOwnerListSnapshot(listTrace(provider.ownerPages),{...ownerRequest(),cursor:'page-2'},provider.ownerDescription),'invalid_snapshot');
  const {description,pages}=ownerGolden();
  delete pages[0].scope;
  const global = {scope:{type:'global'}};
  assert.equal(validateOwnerListSnapshot(listTrace(pages,global),global,description).complete,true);
});
test('Provider snapshot rejects exchanged pages from a different cursor or scope', () => {
  const {description,pages}=ownerGolden(), request=ownerRequest();
  for (const mutate of [trace=>{trace[1].request.cursor='wrong';}, trace=>{delete trace[1].request.cursor;},
    trace=>{trace[1].request.scope={type:'global'};}, trace=>{trace[0]={page:trace[0].page};}]) {
    const trace = listTrace(pages, request);
    mutate(trace);
    providerRejects(()=>validateOwnerListSnapshot(trace,request,description),'invalid_snapshot');
  }
});


const {validateGetRequest,validateGetResult,validateSubscribeRequest,validateSubscribeBatch,validateGetReceiptRequest,validateGetReceiptResult}=await import('../lib/guard/contracts/provider-v1.js');
const reads=()=>structuredClone(provider.reads);
test('Provider get/delta/history synthetic golden validates data only',()=>{
  const r=reads(), d=provider.ownerDescription;
  assert.equal(validateGetRequest(r.getRequest),r.getRequest);
  assert.equal(validateGetResult(r.getResult,r.getRequest,d),r.getResult);
  assert.equal(validateSubscribeRequest(r.subscribeRequest),r.subscribeRequest);
  assert.equal(validateSubscribeBatch(r.batch,r.subscribeRequest,d,r.previous),r.batch);
  assert.equal(validateGetReceiptRequest(r.historyRequest),r.historyRequest);
  assert.equal(validateGetReceiptResult(r.historyResult,r.historyRequest),r.historyResult);
  for(const status of ['unknown','expired','unauthorized']) assert.equal(validateGetResult({status},r.getRequest,d).status,status);
  for(const code of ['unauthorized','owner_unavailable','resync_required'])
    assert.equal(validateSubscribeBatch({ok:false,code},r.subscribeRequest,d,r.previous).code,code);
});
test('Provider get rejects wrong key/run epoch, inconsistent pending and fabricated receipts',()=>{
  for(const mutate of [r=>r.getResult.item.interactionKey.attemptId='other',r=>r.getResult.item.sessionId='other',
    r=>r.getRequest.hostEpoch='old',r=>r.getResult.item.providerEpoch='old',r=>r.getResult.status='terminal',
    r=>r.getResult.receipt=provider.receipt,r=>r.getResult.status='unknown']) {
    const r=reads();mutate(r);assert.throws(()=>validateGetResult(r.getResult,r.getRequest,provider.ownerDescription));
  }
  const r=reads();
  const result={status:'answered',receipt:provider.receipt};
  const request={...r.getRequest,operationId:'operation-1'};
  assert.equal(validateGetResult(result,request,provider.ownerDescription),result);
  const {decision: _, ...receipt}=provider.receipt;
  const terminal={status:'terminal',receipt};
  assert.equal(validateGetResult(terminal,request,provider.ownerDescription),terminal);
  for (const status of ['succeeded','toString','approved_once','answered'])
    assert.throws(()=>validateGetResult({status,receipt},request,provider.ownerDescription));
  providerRejects(()=>validateGetRequest({...r.getRequest,actor:'client'}));
});
test('Provider delta rejects gaps, regression, scope/epoch drift and terminal resurrection',()=>{
  for(const mutate of [r=>r.batch.events[0].seq++,r=>r.batch.watermark=12,r=>r.batch.events[0].type='upsert',
    r=>r.batch.events[0].item.revision=2,r=>r.batch.events[0].item.sessionId='other',
    r=>r.previous.providerEpoch='old',r=>r.previous.providerInstanceId='other',r=>r.subscribeRequest.cursor=9,r=>r.batch.events[0].item.hostEpoch='old',
    r=>{r.previous.items[0].status='answered';r.batch.events[0].type='upsert';r.batch.events[0].item.status='pending';},
    r=>{r.previous.items[0].status='rejected';r.batch.events[0].item.revision=3;},
    r=>{r.previous.items[0].status='rejected';r.batch.events[0].item.status='approved_once';}]) {
    const r=reads();mutate(r);assert.throws(()=>validateSubscribeBatch(r.batch,r.subscribeRequest,provider.ownerDescription,r.previous));
  }
  const r=reads(); r.batch.events=[];r.batch.watermark=12;
  assert.equal(validateSubscribeBatch(r.batch,r.subscribeRequest,provider.ownerDescription,r.previous),r.batch);
});
test('Provider historical receipt binds original epochs operation and payload without current authority fields',()=>{
  for(const mutate of [r=>r.historyRequest.originalEpoch.hostEpoch='other',r=>r.historyRequest.operationId='other',
    r=>r.historyResult.binding.payloadDigest='sha256:'+'b'.repeat(64),r=>r.historyRequest.binding.payloadDigest='invalid',
    r=>r.historyResult.binding.data={feedback:'not part of a receipt'},r=>r.historyResult.receipt.interactionKey.requestId='other',
    r=>r.historyResult.protocolVersion=2,r=>r.historyRequest.protocolVersion=2,
    r=>r.historyRequest.actor='client',r=>r.historyResult.grant=true]) {
    const r=reads();mutate(r);assert.throws(()=>validateGetReceiptResult(r.historyResult,r.historyRequest));
  }
  const r=reads(); const before=JSON.stringify(r);
  validateGetReceiptResult(r.historyResult,r.historyRequest);validateGetReceiptResult(r.historyResult,r.historyRequest);
  assert.equal(JSON.stringify(r),before); // no claim, waiter, replay delivery, or mutation
});
