import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareInteractionContracts } from '../lib/guard/contracts/interaction-link-v1.js';
import { validateReviewStep } from '../lib/guard/contracts/review-v2.js';
import { validateResolveReceipt } from '../lib/guard/contracts/provider-v1.js';

const load = name => JSON.parse(readFileSync(new URL(`./fixtures/contracts/${name}.json`, import.meta.url), 'utf8'));
const link = load('interaction-link-v1');
const reviewFixture = load('review-v2');
const bindingFixture = load('execution-binding-v1');
const providerFixture = load('provider-v1');
function fresh() {
  const review = structuredClone(reviewFixture.request);
  const prepared = { ...structuredClone(bindingFixture.prepared), identity: structuredClone(review.identity), authorityEpoch: review.authority.authorityEpoch };
  prepared.coverage.cwd.ref = prepared.identity.cwdRef;
  const scope = { type: 'session', sessionId: prepared.identity.session };
  const resolve = {
    ...structuredClone(providerFixture.request), action: 'approve', scope,
    interactionKey: structuredClone(link.ticketInteractionKey), expectedRevision: link.ticketRevision,
    hostEpoch: prepared.hostEpoch,
  };
  const ticket = {
    scope: structuredClone(scope), interactionKey: structuredClone(resolve.interactionKey), revision: link.ticketRevision,
    hostEpoch: prepared.hostEpoch, providerEpoch: resolve.providerEpoch,
    identity: structuredClone(prepared.identity), bindingRef: prepared.bindingRef,
  };
  const ownerDescription = { ...providerFixture.ownerDescription, hostInstanceId: resolve.interactionKey.hostInstanceId,
    providerInstanceId: resolve.interactionKey.providerInstanceId, hostEpoch: resolve.hostEpoch, providerEpoch: resolve.providerEpoch };
  return { review, prepared, current: structuredClone(prepared), ticket, ownerDescription, resolve, requirements: structuredClone(bindingFixture.requirements) };
}
const compare = ({ review, prepared, current, ticket, ownerDescription, resolve, requirements }) => compareInteractionContracts({
  reviewWire: JSON.stringify(review), preparedWire: JSON.stringify(prepared), currentWire: JSON.stringify(current),
  ownerTicketWire: JSON.stringify(ticket), ownerDescription, resolve, requirements,
});
const changes = {
  exact: () => {},
  'different ticket attempt': f => { f.resolve.interactionKey.attemptId = 'other-attempt'; },
  'different tool call': f => { f.ticket.identity.toolCallId = 'other-call'; },
  'different owner binding': f => { f.ticket.bindingRef = 'other-binding'; },
  'different ticket scope': f => { f.resolve.scope = { type: 'global' }; },
  'old ticket revision': f => { f.resolve.expectedRevision--; },
  'old provider epoch': f => { f.resolve.providerEpoch = 'old-provider'; },
  'provider restarted': f => { f.ownerDescription.providerEpoch = 'new-provider'; },
  'revoked authority': f => { f.current.authorityEpoch = 'revoked'; },
  'policy rotation': f => { f.current.policyEpoch = 'new-policy'; },
  'launch changed': f => { f.current.dispatchMode = 'background'; },
  'insufficient coverage': f => { f.current.coverage.env = { state: 'unknown', ref: null }; },
  'past binding deadline': f => { f.requirements.now = f.prepared.expiresAt; },
};
for (const [label, outcome] of link.cases) {
  test(`Three-way metadata link: ${label}`, () => {
    const f = fresh();
    changes[label](f);
    assert.equal(compare(f), outcome);
  });
}

test('A valid recommendation and receipt cannot repair a stale or absent owner link', () => {
  const f = fresh();
  const permit = reviewFixture.steps.find(step => step.verdict === 'permit');
  assert.equal(validateReviewStep(permit, f.review).verdict, 'permit');
  const { operationId, interactionKey, hostEpoch, providerEpoch, action, expectedRevision } = f.resolve;
  const receipt = { ok: true, operationId, interactionKey, hostEpoch, providerEpoch, action, expectedRevision,
    revision: expectedRevision + 1, decision: 'approved_once' };
  assert.equal(validateResolveReceipt(receipt, f.resolve), receipt);
  f.current.hostEpoch = 'restarted';
  assert.equal(compare(f), 'stale_epoch');
  delete f.ticket.identity;
  assert.throws(() => compare(f), { message: 'invalid_owner_link' });
});
