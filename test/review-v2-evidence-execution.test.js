import test from 'node:test';
import assert from 'node:assert/strict';
import { compareExecutionFacts, validateExecutionFacts } from '../lib/guard/evidence-v2/execution-facts.js';

const facts = (overrides = {}) => ({
  source: 'host', backendRef: 'caller-fs', hostEpoch: 'host-e1', cwdRef: 'cwd-ref', interpreterRef: 'node-ref',
  sandboxMode: 'workspace-write', permissionPresetRef: 'preset-ref', launchPlanRef: 'launch-ref', observedAt: 100, ...overrides,
});

test('Only host-sourced facts are accepted as execution facts', () => {
  assert.deepEqual(validateExecutionFacts(facts()), facts());
  for (const source of ['file', 'argument', 'script', 'model', 'user', '']) {
    assert.throws(() => validateExecutionFacts(facts({ source })), { message: 'invalid_execution_facts' }, source);
  }
});

test('Identical host observations match; any real difference names the drifting field', () => {
  assert.equal(compareExecutionFacts(facts(), facts()), 'match');
  assert.equal(compareExecutionFacts(facts(), facts({ cwdRef: 'other-cwd' })), 'drift:cwdRef');
  assert.equal(compareExecutionFacts(facts(), facts({ interpreterRef: 'other-node' })), 'drift:interpreterRef');
  assert.equal(compareExecutionFacts(facts(), facts({ sandboxMode: 'danger-full-access' })), 'drift:sandboxMode');
  assert.equal(compareExecutionFacts(facts(), facts({ launchPlanRef: 'other-launch' })), 'drift:launchPlanRef');
});

test('A different host epoch or backend is stale, not a near match', () => {
  assert.equal(compareExecutionFacts(facts(), facts({ hostEpoch: 'host-e2' })), 'stale_epoch');
  assert.equal(compareExecutionFacts(facts(), facts({ backendRef: 'remote-fs' })), 'stale_epoch');
});

test('An unknown sandbox mode makes the comparison unverified instead of equal', () => {
  assert.equal(compareExecutionFacts(facts(), facts({ sandboxMode: 'unknown' })), 'unverified');
  assert.equal(compareExecutionFacts(facts({ sandboxMode: 'unknown' }), facts({ sandboxMode: 'unknown' })), 'unverified',
    'two unknowns are not agreement');
});

test('Malformed facts are rejected rather than repaired', () => {
  for (const bad of [undefined, {}, { ...facts(), extra: 1 }, { ...facts(), cwdRef: '' }, { ...facts(), observedAt: -1 },
    { ...facts(), sandboxMode: 'god-mode' }, { ...facts(), backendRef: 7 }]) {
    assert.throws(() => validateExecutionFacts(bad), { message: 'invalid_execution_facts' });
  }
  assert.throws(() => compareExecutionFacts(facts(), facts({ source: 'file' })), { message: 'invalid_execution_facts' });
});
