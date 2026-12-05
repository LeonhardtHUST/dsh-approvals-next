import test from 'node:test';
import assert from 'node:assert/strict';
import { CANONICAL_ARGS_VERSION, argumentsDigest, canonicalArguments, isLegacySignature, ruleSignature } from '../lib/guard/canonical-args-v2.js';

test('Object key order never changes the digest; array order and raw text always do', () => {
  const a = { command: '  echo "a b"\n', list: [2, 1], nested: { z: 1, a: 2 } };
  const b = { nested: { a: 2, z: 1 }, list: [2, 1], command: '  echo "a b"\n' };
  assert.equal(canonicalArguments(a), canonicalArguments(b));
  assert.equal(argumentsDigest(a), argumentsDigest(b));
  assert.notEqual(argumentsDigest({ ...a, list: [1, 2] }), argumentsDigest(a));
  assert.notEqual(argumentsDigest({ ...a, command: 'echo "a b"' }), argumentsDigest(a), 'leading/trailing text is preserved');
});

test('Only a verified native schema may drop the display-only description field', () => {
  const args = { command: 'fixture', description: ' 显示用说明 ' };
  const plain = argumentsDigest(args);
  const verified = argumentsDigest(args, { nativeSchemaVerified: true });
  assert.notEqual(verified, plain);
  assert.equal(verified, argumentsDigest({ command: 'fixture' }));
  assert.equal(argumentsDigest({ command: 'fixture', description: '别的说明' }, { nativeSchemaVerified: true }), verified);
  assert.throws(() => argumentsDigest(args, { nativeSchemaVerified: 'yes' }), { message: 'invalid_rule_arguments' });
});

test('Execution-affecting fields are never treated as display-only', () => {
  const base = { command: 'fixture' };
  for (const field of ['timeout', 'timeoutMs', 'workdir', 'sandbox_permissions', 'run_in_background', 'justification']) {
    assert.notEqual(argumentsDigest({ ...base, [field]: 'x' }, { nativeSchemaVerified: true }), argumentsDigest(base, { nativeSchemaVerified: true }), field);
  }
});

test('Shell rules bind the verified cwd; a missing cwd yields no signature instead of a weak one', () => {
  const args = { command: 'fixture' };
  assert.equal(ruleSignature({ tool: 'bash', args, shell: true }), null);
  assert.equal(ruleSignature({ tool: 'bash', args, executionCwd: '', shell: true }), null);
  const one = ruleSignature({ tool: 'bash', args, executionCwd: '/workspace', shell: true });
  const two = ruleSignature({ tool: 'bash', args, executionCwd: '/elsewhere', shell: true });
  assert.notEqual(one, two);
  assert.match(one, /\u0000shell-v4:[0-9a-f]{64}$/);
  assert.match(ruleSignature({ tool: 'read', args }), /\u0000args-v3:[0-9a-f]{64}$/);
  assert.equal(CANONICAL_ARGS_VERSION, 'args-v3');
});

test('Legacy entries keep their own tag and are never reinterpreted as v2 rules', () => {
  assert.equal(isLegacySignature('bash\u0000shell-v3:abc'), true);
  assert.equal(isLegacySignature('read\u0000args-v2:abc'), true);
  assert.equal(isLegacySignature(ruleSignature({ tool: 'bash', args: { command: 'x' }, executionCwd: '/w', shell: true })), false);
  assert.equal(isLegacySignature(ruleSignature({ tool: 'read', args: { file_path: 'x' } })), false);
  assert.throws(() => isLegacySignature(7), { message: 'invalid_rule_arguments' });
});

test('Non-JSON or dangerous argument shapes are rejected rather than coerced', () => {
  for (const args of [null, [], 'text', 5, { a: undefined }, { a: () => 1 }, { a: Number.NaN }, { a: Infinity }, { a: -0 },
    { nested: new Date(0) }, Object.assign(Object.create({ inherited: 1 }), { own: 1 })]) {
    assert.throws(() => argumentsDigest(args), { message: 'invalid_rule_arguments' });
  }
  const sparse = [1, , 3];
  assert.throws(() => argumentsDigest({ sparse }), { message: 'invalid_rule_arguments' });
  const cyclic = { a: 1 }; cyclic.self = cyclic;
  assert.throws(() => argumentsDigest({ cyclic }), { message: 'invalid_rule_arguments' });
  let coerced = false;
  assert.throws(() => argumentsDigest({ get trap() { coerced = true; return 1; } }), { message: 'invalid_rule_arguments' });
  assert.equal(coerced, false, 'getters are rejected by descriptor, never invoked');
  assert.throws(() => ruleSignature({ tool: '', args: {} }), { message: 'invalid_rule_arguments' });
});
