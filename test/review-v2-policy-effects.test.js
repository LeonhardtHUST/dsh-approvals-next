import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEffectEvidence as grade } from '../lib/guard/effect-evidence-v2.js';
import { classifyToolEffect } from '../lib/guard/effects.js';

const identity = Object.freeze({ callRef: 'call', attemptRef: 'attempt', backendRef: 'backend', bindingRef: 'binding', authorityEpoch: 'authority', policyEpoch: 'policy' });
const shell = command => ({ toolName: 'bash', args: { command } });
const snapshot = (effect, scope = 'not_applicable') => ({ ...identity, coverage: 'complete', bindingLevel: 'atomic_snapshot', effect, scope });
const classify = (input, observation) => grade(input, { expected: identity, observation });

test('Policy evidence distinguishes literal data, shell suspicion and verified privileged/removal effects', () => {
  for (const [command, printed, effect] of [['sudo fixture', "printf '%s' 'sudo fixture'", 'privileged'],
    ['rm -f fixture.log', "printf '%s' 'rm -f fixture.log'", 'destructive']]) {
    assert.equal(grade(shell(printed)).grade, 'unknown_effect');
    assert.deepEqual(grade(shell(command)), { grade: 'lexical_suspicion', effect });
    assert.deepEqual(classify(shell(command), snapshot(effect)), { grade: 'proven_effect', effect, scope: 'not_applicable' });
    assert.equal(classifyToolEffect(shell(command)).kind, effect, 'existing mandatory policy input unchanged');
  }
});

test('Policy evidence does not claim simple read syntax or incomplete shell parsing proves effect', () => {
  const plain = shell('pwd');
  const nested = shell('pwd $(fixture-command)');
  assert.deepEqual(classify(plain, snapshot('read_local')), { grade: 'proven_effect', effect: 'read_local', scope: 'not_applicable' });
  for (const input of [plain, nested]) assert.equal(grade(input).grade, 'unknown_effect');
  assert.equal(classify(nested, { ...snapshot('read_local'), coverage: 'partial' }).grade, 'unknown_effect');
});

test('Policy impact uses bound scope evidence, never a lexical path match', () => {
  const input = { toolName: 'write', args: { file_path: 'fixture/report.txt', content: 'synthetic' } };
  assert.deepEqual(grade(input), { grade: 'unknown_effect' });
  for (const scope of ['inside', 'outside'])
    assert.deepEqual(classify(input, snapshot('write_workspace', scope)), { grade: 'proven_effect', effect: 'write_workspace', scope });
  for (const key of Object.keys(identity))
    assert.equal(classify(input, { ...snapshot('write_workspace', 'inside'), [key]: 'other' }).grade, 'unknown_effect');
  assert.equal(classify(input, { ...snapshot('write_workspace', 'inside'), bindingLevel: 'revalidated' }).grade, 'unknown_effect');
  for (const scope of ['unknown', 'not_applicable'])
    assert.equal(classify(input, snapshot('write_workspace', scope)).grade, 'unknown_effect');
});

test('Tool argument fields and inherited observations cannot become policy facts', () => {
  const input = { ...shell('sudo fixture'), args: { ...shell('sudo fixture').args, observation: snapshot('read_local') } };
  assert.notEqual(grade(input).grade, 'proven_effect');
  assert.notEqual(classify(input, Object.create(snapshot('read_local'))).grade, 'proven_effect');
});
